//! RockCore 桌面壳。
//!
//! 设计约束：Rust 侧**零业务逻辑**——判定、解析、校验全部在 TypeScript 引擎中完成。
//! 这里只提供：SQLite 单连接访问（db_execute / db_select / db_transaction）、
//! 系统对话框（plugin-dialog）、以及通用文件字节读写与内置模板读取命令。
//!
//! 为什么自管 SQLite 连接、不再使用 tauri-plugin-sql：
//! plugin-sql 底层是 5 连接池，每条语句独立从池里取连接，手工 BEGIN/COMMIT
//! 可能被分到不同连接——事务会永久悬挂在某个连接上，之后任何落在这个连接上的
//! BEGIN 都会报 "cannot start a transaction within a transaction"（v1.1.0
//! 导入报错的根因）。这里改为**单连接 + 互斥锁**：
//! · 所有语句串行经过同一个连接；
//! · db_transaction 全程持锁跨 BEGIN…COMMIT，事务之间不可能交错；
//! · db_execute / db_select 直接拒绝 BEGIN/COMMIT/ROLLBACK——事务控制只能
//!   走 db_transaction，从结构上杜绝同类问题。
//!
//! 驱动选 rusqlite（同步、API 十年稳定）：sqlx 0.8 的行→JSON 转换接口不公开
//! （try_into_json 已移除、SqliteValueRef 解码方法 pub(super)），无法把任意查询
//! 结果序列化成 JSON；rusqlite 的 get_ref 直接暴露 SQLite 运行时类型，逐列转
//! JSON 干净可靠。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sql;
mod paths;
mod backup;
mod logging;
mod mcp;
mod access;
mod bridge;
mod control;
mod data;

use rusqlite::Connection;

use std::fs;

use std::sync::Mutex;
use tauri::Manager;
use sql::{Db, DbState};
use paths::{app_base_dir, resolve_db_path};
use backup::{apply_pending_restore};

/// 启动期失败的唯一出口：先把「哪一步、什么原因、日志在哪」写成可读证据，再弹原生对话框告知用户。
/// 绝不能让错误一路冒到 tauri 的 setup 包装层——它只会 panic，用户看到的只是「双击没反应」，
/// 而发布版又剥了符号，连崩溃栈都读不出任何东西。
fn report_startup_failure(app: &tauri::AppHandle, stage: &str, detail: &str) {
    let dir = app_base_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("startup-error.log");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let body = format!(
        "[{stamp}] RockCore 启动失败｜环节：{stage}｜原因：{detail}｜日志：{}\n",
        path.display()
    );
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        use std::io::Write;
        let _ = f.write_all(body.as_bytes());
    }
    eprintln!("{body}");
    let tip = format!(
        "RockCore 无法启动。\n\n环节：{stage}\n原因：{detail}\n\n详细信息已写入：\n{}\n\n把这段内容发给维护人员即可定位。",
        path.display()
    );
    use tauri_plugin_dialog::DialogExt;
    app.dialog().message(&tip).title("RockCore 启动失败").blocking_show();
}

/// 把一次 panic 写成可读证据。**只建父目录**：这里曾经错把 panic.log 自己当目录建，
/// 后面 open 必然失败，取证通道形同虚设。返回是否真的落盘。
fn append_panic_log(path: &std::path::Path, loc: &str, msg: &str) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    if fs::create_dir_all(parent).is_err() {
        return false;
    }
    match fs::OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut f) => {
            use std::io::Write;
            writeln!(f, "panic @ {loc}\n{msg}\n").is_ok()
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod panic_log_tests {
    use super::append_panic_log;
    use std::fs;

    fn tmp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("rc-panic-{}-{}", std::process::id(), name))
    }

    #[test]
    fn 目录不存在时也要落盘且_panic_log_必须是文件() {
        let base = tmp("land");
        let _ = fs::remove_dir_all(&base);
        let path = base.join("logs").join("panic.log");
        assert!(append_panic_log(&path, "src/main.rs:83", "打开数据库失败"));
        // 反例：create_dir_all 的目标若写成 panic.log 自己，这条就红（名字被目录占了）
        assert!(path.is_file(), "panic.log 没落盘：崩溃取证通道又是空的");
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("src/main.rs:83") && text.contains("打开数据库失败"), "实际：{text}");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn 两次崩溃各留一条后一次不许覆盖前一次() {
        let base = tmp("append");
        let _ = fs::remove_dir_all(&base);
        let path = base.join("logs").join("panic.log");
        assert!(append_panic_log(&path, "a.rs:1", "第一次崩"));
        assert!(append_panic_log(&path, "b.rs:2", "第二次崩"));
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(text.matches("panic @").count(), 2, "实际：{text}");
        let _ = fs::remove_dir_all(&base);
    }
}

fn main() {
    // `rockcore.exe mcp --stdio`：只跑 MCP，不建窗口、不加载 WebView。
    // 这样任何 agent（Claude Desktop / opencode / goose / DSH）一条命令就能接手，
    // 且与主程序共用同一个 rusqlite 与同一个 SQLite 文件，不会出现第二套数据访问。
    if std::env::args().any(|a| a == "mcp") {
        std::process::exit(mcp::serve());
    }
    // 界面进程 panic 时用户只会看到"窗口自己没了"：把文案与位置落到 exe 同目录 logs/panic.log，事后查得到。
    // 只加 hook：不改变 panic 之后的退出语义（不会把"会退"改成"不退"），那需要另行决策。
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let path = dir.join("logs").join("panic.log");
            std::panic::set_hook(Box::new(move |info| {
                let loc = info
                    .location()
                    .map(|l| format!("{}:{}", l.file(), l.line()))
                    .unwrap_or_else(|| "未知位置".to_string());
                let msg = info
                    .payload()
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| info.payload().downcast_ref::<&str>().map(|s| s.to_string()))
                    .unwrap_or_else(|| "非字符串 panic".to_string());
                let _ = append_panic_log(&path, &loc, &msg);
            }));
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            // 控制类 MCP 调用的通道；起不来也不影响 GUI 本身（控制类会退化成 E_APP_NOT_RUNNING）
            bridge::start(handle.clone());
            let path = resolve_db_path(&handle);
            // 有待换身的备份就先换身——必须赶在任何连接打开库文件之前做，那时文件没被占用
            if let Some(reason) = apply_pending_restore(&path) {
                app.manage::<DbState>(Err(format!("从备份恢复没有完成：{reason}")));
                // 这一支以前直接返回：不建主窗口、不写日志，用户只会看到「双击没反应」。
                // 保持不建窗口的原有行为（避免半恢复状态下写库），但必须把原因说出来。
                report_startup_failure(&handle, "从备份恢复没有完成", &reason);
                return Ok(());
            }
            // Connection::open 默认即"不存在则创建"；busy_timeout 兜底外部工具占用
            let state: DbState = (|| -> Result<Db, String> {
                let conn = Connection::open(&path)
                    .map_err(|e| format!("打开数据库失败（{}）：{e}", path.display()))?;
                conn.busy_timeout(std::time::Duration::from_secs(5))
                    .map_err(|e| format!("设置数据库超时失败：{e}"))?;
                Ok(Db {
                    conn: Mutex::new(conn),
                })
            })();
            app.manage(state);
            // 前端只有一份：随安装包的那份 dist。dev（debug_assertions）下 WebviewUrl::App
            // 由 tauri 指向 devUrl，同一行代码两种运行方式都成立。
            let window = tauri::WebviewWindowBuilder::new(&handle, "main", tauri::WebviewUrl::App("index.html".into()))
                .title("RockCore · 岩心围岩评价")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 700.0)
                .center()
                .build();
            if let Err(err) = window {
                report_startup_failure(&handle, "创建主窗口失败", &err.to_string());
                std::process::exit(1);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            paths::read_file_bytes,
            paths::write_file_bytes,
            paths::bundled_template,
            paths::list_files_in_dir,
            sql::db_execute,
            sql::db_select,
            sql::db_transaction,
            backup::backup_database,
            backup::verify_backup,
            access::audit_tail,
            bridge::mcp_resolve,
            bridge::bridge_status,
            backup::stage_restore,
            backup::db_sizes,
            paths::dsh_bundle_status,
            logging::save_front_log
        ])
        .run(tauri::generate_context!())
        .expect("RockCore 启动失败");
}
