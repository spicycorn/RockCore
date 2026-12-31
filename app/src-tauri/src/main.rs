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
mod webdeploy;
mod webasset;
mod evolve;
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
use paths::{resolve_db_path};
use backup::{apply_pending_restore};
use webdeploy::{app_base_dir};
use webasset::{WEB_SCHEME, mime_of, resolve_web_url, web_asset, web_response, web_root_of};

fn evolve_window(
    app: &tauri::AppHandle,
    external: Option<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let url = match external {
        // CustomProtocol 而不是 External：External 会被判成远程来源（见 WEB_SCHEME 注释）
        Some(url) => tauri::WebviewUrl::CustomProtocol(tauri::Url::parse(&url)?),
        None => tauri::WebviewUrl::App("index.html".into()),
    };
    tauri::WebviewWindowBuilder::new(app, "main", url)
        .title("RockCore · 岩心围岩评价")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1100.0, 700.0)
        .center()
        .build()?;
    Ok(())
}

/// 启动期失败的唯一出口：先把「哪一步、什么原因、日志在哪」写成可读证据，再弹原生对话框告知用户。
/// 绝不能让错误一路冒到 tauri 的 setup 包装层——它只会 panic，用户看到的只是「双击没反应」，
/// 而发布版又剥了符号，连崩溃栈都读不出任何东西。
fn report_startup_failure(app: &tauri::AppHandle, stage: &str, detail: &str) {
    let dir = app_base_dir(app).join("logs");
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

fn main() {
    // `rockcore.exe mcp --stdio`：只跑 MCP，不建窗口、不加载 WebView。
    // 这样任何 agent（Claude Desktop / opencode / goose / DSH）一条命令就能接手，
    // 且与主程序共用同一个 rusqlite 与同一个 SQLite 文件，不会出现第二套数据访问。
    if std::env::args().any(|a| a == "mcp") {
        std::process::exit(mcp::serve());
    }
    // 定位"GUI 在 web_apply 之后自行退出"用：把 panic 的文案与位置落到 exe 同目录 logs/panic.log。
    // 只加 hook：不改变 panic 之后的退出语义（不会把"会退"改成"不退"），那需要另行决策。
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let path = dir.join("logs").join("panic.log");
            std::panic::set_hook(Box::new(move |info| {
                let _ = fs::create_dir_all(&path);
                if let Some(parent) = path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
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
                if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
                    use std::io::Write;
                    let _ = writeln!(f, "panic @ {loc}\n{msg}\n");
                }
            }));
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // 热更后的前端从这个协议加载（本地来源），不再依赖回环 HTTP 服务
        .register_uri_scheme_protocol(WEB_SCHEME, move |ctx, request| {
            let root = web_root_of(ctx.app_handle());
            let target = request.uri().path();
            match web_asset(&root, target) {
                None => web_response(400, "text/plain; charset=utf-8", b"bad path".to_vec()),
                Some(file) => match fs::read(&file) {
                    Ok(bytes) => web_response(200, mime_of(&file), bytes),
                    Err(_) => web_response(500, "text/plain; charset=utf-8", b"read failed".to_vec()),
                },
            }
        })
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
            // 阶段 5：release 下优先用可写 web/（缺失时先用随包种子播种），不可用就回退内置 dist；
            // dev（debug_assertions）始终走 devUrl（WebviewUrl::App("index.html")）。
            let external = if cfg!(debug_assertions) {
                None
            } else {
                resolve_web_url(&handle)
            };
            if let Err(err) = evolve_window(&handle, external) {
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
            access::policy_get,
            access::policy_set,
            access::audit_tail,
            bridge::mcp_resolve,
            bridge::bridge_status,
            backup::stage_restore,
            backup::db_sizes,
            evolve::evolve_env,
            evolve::evolve_serve,
            evolve::evolve_reload,
            evolve::evolve_run,
            evolve::evolve_backups,
            evolve::evolve_deploy_web,
            evolve::evolve_restore_backup,
            evolve::evolve_prune_backups,
            logging::save_front_log
        ])
        .run(tauri::generate_context!())
        .expect("RockCore 启动失败");
}
