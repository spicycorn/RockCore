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

use rusqlite::types::{ToSql, Value as SqlValue, ValueRef as SqlValueRef};
use rusqlite::{params_from_iter, Connection, OpenFlags};

// 对外 MCP 服务（stdio）。授权判定、审计都在这一个文件里，见 docs/MCP对接说明.md。
mod mcp;

// 「接入 AI」设置块的后端（PLAN-my49wqw0 起只剩权限档与审计；检测/自检已按用户裁定删除）。
mod access;

// 内部回环桥：让外部 MCP 进程把「控制软件」类调用交给正在运行的前端执行（只监听 127.0.0.1）。
mod bridge;

// MCP 侧的控制类转发：清单来自前端注册表，权限档与备份前置在服务端把关。
mod control;

/// 用户数据根的唯一入口：库兜底、桥、策略、审计都走它——
/// 口径：装机版数据在安装目录（.rc-installed 标记），开发态走 %APPDATA% 兜底（见 data.rs）。
mod data;
use data::data_root;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use tauri::Manager;

/// 应用数据库：单连接 + 互斥锁（锁跨整个命令/事务，天然串行）。
struct Db {
    conn: Mutex<Connection>,
}

/// setup 阶段的打开结果；失败时把原因透传给前端（initError 界面可见），不让应用闪退。
type DbState = Result<Db, String>;

/// 事务语句（前端 repos 层构造）。
#[derive(Deserialize)]
struct Stmt {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

/// JSON 参数 → SQLite 动态绑定值：null→NULL，整数→INTEGER，小数→REAL，其余→TEXT。
fn to_sql_values(params: &[Value]) -> Vec<SqlValue> {
    params
        .iter()
        .map(|p| match p {
            Value::Null => SqlValue::Null,
            Value::Bool(b) => SqlValue::Integer(*b as i64),
            Value::Number(n) => match n.as_i64() {
                Some(i) => SqlValue::Integer(i),
                None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
            },
            Value::String(s) => SqlValue::Text(s.clone()),
            other => SqlValue::Text(other.to_string()),
        })
        .collect()
}

fn as_params(binds: &[SqlValue]) -> Vec<&dyn ToSql> {
    binds.iter().map(|v| v as &dyn ToSql).collect()
}

/// 拒绝裸事务控制语句：事务只能由 db_transaction 发起（防"事务套事务"复发的硬约束）。
fn check_no_tx_control(sql: &str) -> Result<(), String> {
    let word: String = sql
        .trim_start()
        .chars()
        .take_while(|c| c.is_alphabetic())
        .collect::<String>()
        .to_ascii_uppercase();
    if matches!(word.as_str(), "BEGIN" | "COMMIT" | "ROLLBACK" | "END") {
        return Err("事务控制语句不能单独执行：请通过 db_transaction 提交整组语句".to_string());
    }
    Ok(())
}

/// 取连接锁；锁中毒（前一条语句 panic）时取回内值继续——单用户桌面应用，
/// panic 后重试比永久不可用更符合用户预期。锁内不做任何 await，future 保持 Send。
fn lock<'a>(state: &'a tauri::State<'a, DbState>) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    match &**state {
        Ok(db) => Ok(db.conn.lock().unwrap_or_else(PoisonError::into_inner)),
        Err(e) => Err(format!("数据库不可用：{e}")),
    }
}

/// 执行一条语句（自动提交）。返回 { lastInsertId, rowsAffected }。
#[tauri::command]
async fn db_execute(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
) -> Result<Value, String> {
    check_no_tx_control(&sql)?;
    let conn = lock(&state)?;
    let binds = to_sql_values(&params);
    let affected = conn
        .execute(&sql, params_from_iter(as_params(&binds)))
        .map_err(|e| format!("SQL 执行失败：{e}（语句：{}）", sql.trim()))?;
    Ok(serde_json::json!({
        "lastInsertId": conn.last_insert_rowid(),
        "rowsAffected": affected,
    }))
}

/// 查询。行以 JSON 对象数组返回（列名→值，按 SQLite 运行时类型映射）。
#[tauri::command]
async fn db_select(
    state: tauri::State<'_, DbState>,
    sql: String,
    params: Vec<Value>,
) -> Result<Vec<Value>, String> {
    check_no_tx_control(&sql)?;
    let conn = lock(&state)?;
    let binds = to_sql_values(&params);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("查询准备失败：{e}（语句：{}）", sql.trim()))?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt
        .query(params_from_iter(as_params(&binds)))
        .map_err(|e| format!("查询失败：{e}（语句：{}）", sql.trim()))?;
    let mut out = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|e| format!("查询失败：{e}（语句：{}）", sql.trim()))?
    {
        let mut map = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            let v = match row
                .get_ref(i)
                .map_err(|e| format!("读取列 {name} 失败：{e}"))?
            {
                SqlValueRef::Null => Value::Null,
                SqlValueRef::Integer(n) => serde_json::json!(n),
                SqlValueRef::Real(f) => serde_json::json!(f),
                // 本库 schema 无 BLOB 列；TEXT/BLOB 统一按 UTF-8 宽松解码兜底
                SqlValueRef::Text(s) | SqlValueRef::Blob(s) => {
                    Value::String(String::from_utf8_lossy(s).into_owned())
                }
            };
            map.insert(name.clone(), v);
        }
        out.push(Value::Object(map));
    }
    Ok(out)
}

/// 单事务执行一组语句：全程持有连接锁，BEGIN…COMMIT 之间不会有任何其他语句插入，
/// 任一失败整体回滚。返回最后一条 INSERT 的自增 id（无 INSERT 时为 0）。
#[tauri::command]
async fn db_transaction(
    state: tauri::State<'_, DbState>,
    statements: Vec<Stmt>,
) -> Result<i64, String> {
    let conn = lock(&state)?;
    if statements.is_empty() {
        return Ok(0);
    }
    conn.execute("BEGIN IMMEDIATE", [])
        .map_err(|e| format!("开启事务失败：{e}"))?;
    let mut last_id: i64 = 0;
    for st in &statements {
        let binds = to_sql_values(&st.params);
        match conn.execute(&st.sql, params_from_iter(as_params(&binds))) {
            Ok(_) => {
                let lid = conn.last_insert_rowid();
                if lid > 0 {
                    last_id = lid;
                }
            }
            Err(e) => {
                let _ = conn.execute("ROLLBACK", []);
                return Err(format!("事务执行失败，已整体回滚：{e}（语句：{}）", st.sql.trim()));
            }
        }
    }
    if let Err(e) = conn.execute("COMMIT", []) {
        let _ = conn.execute("ROLLBACK", []);
        return Err(format!("提交事务失败：{e}"));
    }
    Ok(last_id)
}

/// 目录可写探测：写一个探针文件再删除。
fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(".rockcore-write-test");
    match fs::OpenOptions::new().create(true).append(true).open(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 数据库文件位置：**优先软件根目录**（exe 同目录）。NSIS 卸载器只删除安装清单
/// 内的文件，运行期生成的 rockcore.db 不会被卸载删除，升级/重装数据不丢。
/// 软件根目录不可写（如装进 Program Files 且无权限）时退回应用数据目录。
/// 旧版数据库若在应用数据目录而新位置没有，则整体搬迁（含 -wal/-shm 边文件；
/// 跨盘符 rename 失败改复制，并把原文件改名 .db.bak 防止二次打开旧库）。
fn resolve_db_path(app: &tauri::AppHandle) -> PathBuf {
    let appdata = app.path().app_config_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dir = exe_dir
        .filter(|d| dir_writable(d))
        // 兜底走 data_root()——装机版数据在安装目录（.rc-installed 标记），开发态走 APPDATA
        .unwrap_or_else(data_root);
    if let Some(ad) = &appdata {
        let old = ad.join("rockcore.db");
        let new = dir.join("rockcore.db");
        if dir != *ad && !new.exists() && old.exists() {
            for side in ["", "-wal", "-shm"] {
                let from = PathBuf::from(format!("{}{}", old.display(), side));
                let to = PathBuf::from(format!("{}{}", new.display(), side));
                if !from.exists() {
                    continue;
                }
                if fs::rename(&from, &to).is_err()
                    && fs::copy(&from, &to).is_ok()
                {
                    let mut bak = from.clone();
                    bak.set_extension("db.bak");
                    let _ = fs::rename(&from, &bak);
                }
            }
        }
    }
    dir.join("rockcore.db")
}

/// 读取任意路径的字节（前端已通过系统文件对话框取得用户明确选择的路径）。
#[tauri::command]
fn read_file_bytes(path: PathBuf) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))
}

/// 写入字节到任意路径（前端已通过系统另存为对话框取得用户明确选择的路径）。
#[tauri::command]
fn write_file_bytes(path: PathBuf, bytes: Vec<u8>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    fs::write(&path, bytes).map_err(|e| format!("写入文件失败：{e}"))
}

/// 读取随安装包附带的导入模板（打包资源目录）。
#[tauri::command]
fn bundled_template(app: tauri::AppHandle) -> Result<Vec<u8>, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("定位资源目录失败：{e}"))?;
    let file = dir.join("resources").join("岩心回次统计导入模板.xlsx");
    fs::read(&file).map_err(|e| format!("读取内置模板失败：{e}"))
}

/// 一个文件的只读信息（批量挂附件时用来列目录；不读内容，字节仍由前端按需 read_file_bytes）
#[derive(serde::Serialize)]
struct FileEntry {
    name: String,
    path: String,
    size: u64,
    /// 修改时间（unix 毫秒）；取不到记 0。批量挂接用它做「预览后目录没变」校验（重测 R-08）
    mtime_ms: i64,
}

/// 列目录结果。truncated 明确告诉界面"还有没列出来的"，绝不静默丢文件。
#[derive(serde::Serialize)]
struct DirListing {
    files: Vec<FileEntry>,
    truncated: bool,
}

/// 只读列出一个目录里的文件（递归可限深度）。给"把整个文件夹拖进来批量挂附件"用：
/// WebView 的拖拽事件给不了文件夹内容，必须由 Rust 侧枚举。
///
/// 递归深度与文件条数由**前端传入**（是设置项，不在 Rust 里写死业务上限）；
/// 这里只做防失控的下限保护：深度最多 16 层、max_files<=0 表示不限条数。
/// 不跟随符号链接目录（避免环），无权限的子目录直接跳过而不中断整次枚举。
#[tauri::command]
fn list_files_in_dir(dir: PathBuf, max_depth: i64, max_files: i64) -> Result<DirListing, String> {
    // 不存在与不可读要分开报：前端备份列表把「默认目录还不存在」映射为空清单（重测 R-06），
    // 权限问题绝不能被当成「没有备份」吞掉
    if !dir.exists() {
        return Err(format!("目录不存在：{}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("这不是一个目录：{}", dir.display()));
    }
    let depth = max_depth.clamp(0, 16);
    let cap: usize = if max_files <= 0 { usize::MAX } else { max_files as usize };

    let mut out: Vec<FileEntry> = Vec::new();
    let mut truncated = false;
    // 栈式遍历：条目顺序不稳定，最后统一按路径排序，保证界面每次列出的顺序一致
    let mut stack: Vec<(PathBuf, i64)> = vec![(dir, 0)];
    while let Some((current, level)) = stack.pop() {
        let entries = match fs::read_dir(&current) {
            Ok(e) => e,
            Err(err) => {
                // 根目录读不了是硬错误；子目录读不了只跳过这一层，不影响其余枚举
                if level == 0 {
                    return Err(format!("目录不可读（权限不足？）：{}：{err}", current.display()));
                }
                continue;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let meta = match entry.path().symlink_metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_dir = meta.is_dir();
            if is_dir {
                // 只对真目录递归，符号链接目录不跟（可能是环）
                if level < depth && !meta.file_type().is_symlink() {
                    stack.push((path, level + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue; // 设备文件、管道一类一律不列
            }
            let name = match path.file_name() {
                Some(n) => n.to_string_lossy().to_string(),
                None => continue,
            };
            if name.is_empty() {
                continue;
            }
            out.push(FileEntry {
                name,
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                mtime_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0),
            });
            if out.len() >= cap {
                truncated = true;
                break;
            }
        }
        if truncated {
            break;
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(DirListing { files: out, truncated })
}

// ---------------------------------------------------------------------------
// 备份与恢复（计划 8·S1/S3）
//
// 为什么不能"直接复制 rockcore.db"：库跑在 WAL 模式下，最近的写入还留在 -wal 里，
// 只拷主文件会得到一个缺最后几笔的库。VACUUM INTO 由 SQLite 自己写出一个已经合并
// WAL 的紧凑副本，一条语句、零新增依赖。
// 退路（当前没用）：rusqlite 的 backup feature（Backup::new(to, from) 加 step 循环）
// 同样能在线备份，但要在 Cargo.toml 显式开 "backup"，而开发机没有 Rust 工具链、
// 无法本机确认该版本 API 形态，所以主路选零 API 风险的 VACUUM INTO。
// 恢复也不能"就地覆盖再提示重启"：本进程的连接一直占着 rockcore.db，在自己的连接
// 还开着时覆盖库文件不安全。固定流程：校验 → 先给当前库留自动留底 → 新库写成
// .db.pending → 退出应用 → 下次启动在任何连接打开之前换身（apply_pending_restore），
// 换身后再自检一次，任一步失败就回滚到刚留的那份并把原因显示在启动界面。
// ---------------------------------------------------------------------------

/// 一个库文件的体检结果（备份完成时、恢复前校验时都用它）。
#[derive(Serialize)]
struct DbInfo {
    path: String,
    size_bytes: u64,
    sqlite_version: String,
    schema_version: i64,
    table_count: i64,
    integrity: String,
}

/// 只读打开一个库文件做体检。打不开 / integrity_check 不是 ok，调用方必须拦下。
fn inspect_db(path: &Path) -> Result<DbInfo, String> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("打开失败（{}）：{e}", path.display()))?;
    let integrity = conn
        .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
        .unwrap_or_else(|e| format!("检查失败：{e}"));
    let schema_version = conn
        .query_row("PRAGMA schema_version", [], |r| r.get::<_, i64>(0))
        .unwrap_or(-1);
    let sqlite_version = conn
        .query_row("SELECT sqlite_version()", [], |r| r.get::<_, String>(0))
        .unwrap_or_default();
    let table_count = conn
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0);
    let size_bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok(DbInfo {
        path: path.display().to_string(),
        size_bytes,
        sqlite_version,
        schema_version,
        table_count,
        integrity,
    })
}

/// 文件名后缀只允许数字、字母与短横：前端传来的时间戳不能拼出意外的文件名。
fn safe_stamp(stamp: &str) -> String {
    let s: String = stamp
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(32)
        .collect();
    if s.is_empty() {
        "manual".to_string()
    } else {
        s
    }
}

fn pending_path(db: &Path) -> PathBuf {
    PathBuf::from(format!("{}.pending", db.display()))
}

fn pending_meta(db: &Path) -> PathBuf {
    PathBuf::from(format!("{}.pending.meta", db.display()))
}

/// 用某个连接把库紧凑地写到目标路径（WAL 内容一并合并进去）。目标已存在先删掉：
/// 这是用户在"另存为"里明确选定的路径，覆盖是预期语义。
fn vacuum_into(conn: &Connection, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        fs::remove_file(dest).map_err(|e| format!("覆盖旧副本失败：{e}"))?;
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let dest_text = dest.to_string_lossy().to_string();
    conn.execute("VACUUM INTO ?1", rusqlite::params![dest_text])
        .map_err(|e| format!("写备份失败：{e}"))?;
    Ok(())
}

/// 一键备份：当前库（含 WAL 里还没落盘的写入）写成用户指定位置的单文件备份。
#[tauri::command]
fn backup_database(state: tauri::State<DbState>, dest: PathBuf) -> Result<DbInfo, String> {
    let conn = lock(&state)?;
    vacuum_into(&conn, &dest)?;
    drop(conn);
    inspect_db(&dest)
}

/// 校验一个备份文件能不能用：能否打开、完整性、表数量。界面据此决定要不要恢复。
#[tauri::command]
fn verify_backup(path: PathBuf) -> Result<DbInfo, String> {
    inspect_db(&path)
}

/// 主库与 -wal/-shm 的体积、是否已有待换身的备份。业务计数在 TS 侧查（表名在那边）。
#[tauri::command]
fn db_sizes(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let db = resolve_db_path(&app);
    let size = |p: PathBuf| fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
    let main_b = size(db.clone());
    let wal_b = size(PathBuf::from(format!("{}-wal", db.display())));
    let shm_b = size(PathBuf::from(format!("{}-shm", db.display())));
    Ok(serde_json::json!({
        "dbPath": db.display().to_string(),
        "mainBytes": main_b,
        "walBytes": wal_b,
        "shmBytes": shm_b,
        "totalBytes": main_b + wal_b + shm_b,
        "pendingRestore": pending_path(&db).exists(),
    }))
}

/// 恢复第一步：校验 → 给当前库留自动留底 → 新库写成待换身文件。
/// 真正的覆盖发生在下次启动（见 apply_pending_restore），因为此刻本进程还占着旧库。
#[tauri::command]
fn stage_restore(
    state: tauri::State<DbState>,
    app: tauri::AppHandle,
    src: PathBuf,
    stamp: String,
) -> Result<serde_json::Value, String> {
    // ① 先校验来源：坏文件绝不进入后面任何一步
    let info = inspect_db(&src)?;
    if info.integrity != "ok" {
        return Err(format!("备份文件完整性检查未通过（{}），已终止恢复", info.integrity));
    }
    if info.table_count == 0 {
        return Err("这个文件里没有任何表，不像 RockCore 的库，已终止恢复".to_string());
    }
    let db = resolve_db_path(&app);
    if src == db {
        return Err("要恢复的文件就是当前正在使用的库，已终止".to_string());
    }
    // ② 给当前库留自动留底（这一步失败就停在这里，什么都没改）
    let stamp_s = safe_stamp(&stamp);
    let safety = PathBuf::from(format!("{}.pre-restore-{}.db", db.display(), stamp_s));
    {
        let conn = lock(&state)?;
        vacuum_into(&conn, &safety)?;
    }
    // ③ 新库写成待换身文件，并留一份说明（下次启动按它换身与回滚）
    let pending = pending_path(&db);
    fs::copy(&src, &pending).map_err(|e| format!("写入待换身文件失败：{e}"))?;
    fs::write(pending_meta(&db), format!("{}\n{}\n", safety.display(), stamp_s))
        .map_err(|e| format!("写入待换身说明失败：{e}"))?;
    Ok(serde_json::json!({
        "pendingPath": pending.display().to_string(),
        "safetyPath": safety.display().to_string(),
        "sourceSizeBytes": info.size_bytes,
        "tableCount": info.table_count,
    }))
}

/// 把三件套（主库 / -wal / -shm）改名让位；返回「原位 → 让位位置」清单，回滚按它还原。
fn rename_side_files(db: &Path, aside: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut moved = Vec::new();
    for side in ["", "-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{}", db.display(), side));
        if !from.exists() {
            continue;
        }
        let target = PathBuf::from(format!("{}{}", aside.display(), side));
        if fs::rename(&from, &target).is_ok() {
            moved.push((from, target));
        }
    }
    moved
}

/// 回滚：删掉换进去的东西，再把让位清单改回原位。
fn restore_aside(db: &Path, moved: Vec<(PathBuf, PathBuf)>) {
    for side in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{}", db.display(), side)));
    }
    for (origin, target) in moved {
        let _ = fs::rename(&target, &origin);
    }
}

/// 启动最前面执行：把上次排队的恢复真正落地。返回 Some(原因) 表示没成（已尽力回滚）。
/// 此时还没有任何连接打开库文件，所以改名与替换都是安全的。
fn apply_pending_restore(db: &Path) -> Option<String> {
    let pending = pending_path(db);
    if !pending.exists() {
        return None;
    }
    let meta = pending_meta(db);
    let text = fs::read_to_string(&meta).unwrap_or_default();
    let mut lines = text.lines();
    let safety = lines.next().unwrap_or("").to_string();
    let stamp_s = safe_stamp(lines.next().unwrap_or("manual"));
    let hint = if safety.is_empty() {
        String::new()
    } else {
        format!("（恢复前的库已留底在 {safety}）")
    };
    // ① 再校验一次：从排队到启动这段时间里文件也可能被动过
    let info = match inspect_db(&pending) {
        Ok(i) => i,
        Err(e) => {
            let _ = fs::remove_file(&pending);
            let _ = fs::remove_file(&meta);
            return Some(format!("待恢复的文件读不了：{e}，当前库照常使用"));
        }
    };
    if info.integrity != "ok" {
        let _ = fs::remove_file(&pending);
        let _ = fs::remove_file(&meta);
        return Some(format!(
            "待恢复的文件完整性检查未通过（{}），已放弃恢复，当前库照常使用",
            info.integrity
        ));
    }
    // ② 当前库改名让位（原地再留一份，回滚只用它）
    let aside = PathBuf::from(format!("{}.pre-restore-{}.replaced", db.display(), stamp_s));
    let moved = rename_side_files(db, &aside);
    // ③ 换身：优先改名，跨盘符等情况下退回复制 + 删除
    let swapped = fs::rename(&pending, db).or_else(|_| fs::copy(&pending, db).and_then(|_| fs::remove_file(&pending)));
    if swapped.is_err() {
        restore_aside(db, moved);
        let _ = fs::remove_file(&meta);
        return Some(format!(
            "换身失败，已回滚到恢复前的库{hint}；待恢复文件仍保留在 {}",
            pending.display()
        ));
    }
    for side in ["-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{}", db.display(), side)));
    }
    // ④ 换身后的库再自检一次，不过就立刻回滚
    match Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) {
        Ok(c) => {
            let check = c
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap_or_else(|e| format!("检查失败：{e}"));
            drop(c);
            if check == "ok" {
                let _ = fs::remove_file(&meta);
                return None;
            }
            restore_aside(db, moved);
            let _ = fs::remove_file(&meta);
            Some(format!("恢复后的库自检未通过（{check}），已回滚到恢复前的库{hint}"))
        }
        Err(e) => {
            restore_aside(db, moved);
            let _ = fs::remove_file(&meta);
            Some(format!("恢复后的库打不开（{e}），已回滚到恢复前的库{hint}"))
        }
    }
}

// ─────────────────────── 阶段 5：自进化（前端热更运行时）───────────────────────
// 前端有两个来源，按优先级：可写目录下的 `web/`（经**应用自注册的 `rockcore` 协议**读盘返回，
// 窗口用 `WebviewUrl::CustomProtocol` 指向它），以及内置 dist（`WebviewUrl::App`，打进 exe）。
// 原先在 127.0.0.1 随机端口起手搓 TCP 静态服务、再用 `WebviewUrl::External` 加载的做法已删除：
// 那条路在 Tauri 2 里必然是远程来源，而且多开一个本机端口没有必要性。
// `web/` 缺失时用随包种子（evolve-runtime/source/initial-web）播种；播种也失败就回退内置 dist。
// **加载前必须过完整性自证**（见 verify_web_tree）：清单缺失或任一文件哈希不符 → 不加载磁盘这份，
// 回退内置 dist 并写日志（fail closed）。清单在播种 / 上线 / 回滚成功后由本进程当场生成。
// AI 改的是 source/app 工作副本；门禁（guard_run）全绿且 build_frontend 成功后，
// evolve_deploy_web 把该工作副本构建出的 dist 整体换进 web/（先把旧 web/ 备份到 web-backups/<id>/），
// evolve_reload 让主窗口重新加载该协议地址；evolve_restore_backup / evolve_prune_backups 负责回滚。

const WEB_CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self' blob:; connect-src 'self' https: http:";
/// 软件根目录（exe 同目录可写则用它；否则应用配置目录；都没有就当前目录）——与数据库位置同一口径。
fn app_base_dir(app: &tauri::AppHandle) -> PathBuf {
    let appdata = app.path().app_config_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    exe_dir
        .filter(|d| dir_writable(d))
        .or(appdata)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn web_ready(dir: &Path) -> bool {
    dir.join("index.html").is_file() && dir.join("assets").is_dir()
}

/// 完整性自证的清单文件名（放在 `web/` 里，与被校验文件同级）
const WEB_MANIFEST: &str = "web-manifest.json";

/// 单个文件的 SHA-256（十六进制小写）；读不到返回 None
fn sha256_of_file(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let bytes = fs::read(path).ok()?;
    let mut h = Sha256::new();
    h.update(&bytes);
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// 递归收集相对路径（以 `/` 分隔，跨平台一致）；清单自身不参与自证
fn walk_web_files(root: &Path, prefix: &str, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
        if p.is_dir() {
            walk_web_files(&p, &rel, out);
        } else if p.is_file() && rel != WEB_MANIFEST {
            out.push(rel);
        }
    }
}

/// 为 `root` 当场生成清单。播种 / 上线 / 回滚成功后立刻调用——**清单与被校验的内容同源同时产生**，
/// 否则"自证"会变成校验一份来自别处的旧账。
fn write_web_manifest(root: &Path, app_version: &str) -> Result<(), String> {
    let mut rels = Vec::new();
    walk_web_files(root, "", &mut rels);
    rels.sort();
    let mut map = serde_json::Map::new();
    for rel in &rels {
        let hex = sha256_of_file(&root.join(rel)).ok_or_else(|| format!("生成清单时读不到文件：{rel}"))?;
        map.insert(rel.clone(), serde_json::Value::String(hex));
    }
    // appVersion 是"这份前端属于哪个程序版本"的凭据：没有它，升级后旧的 web/ 会永远遮住新内置 dist，
    // 而且一切看起来正常（清单哈希自洽 → 自证通过）。见 resolve_web_url 的版本对齐分支。
    let doc = serde_json::json!({
        "algorithm": "sha256",
        "appVersion": app_version,
        "count": rels.len(),
        "files": map
    });
    let body = serde_json::to_vec_pretty(&doc).map_err(|e| format!("清单序列化失败：{e}"))?;
    fs::write(root.join(WEB_MANIFEST), body).map_err(|e| format!("写清单失败：{e}"))
}

/// 加载前自证（fail closed）：清单必须存在，且**双向**对得上——
/// 清单里的每个文件都读得到且哈希一致；磁盘上也不许有清单没记的文件。
/// 注意这不是防篡改（能写这个目录的人也能改清单），而是防"无声不一致"：
/// 半截热更、误删、被换掉的文件都会在这里被拒，并退回内置 dist。
fn verify_web_tree(root: &Path) -> Result<(), String> {
    let text = fs::read_to_string(root.join(WEB_MANIFEST))
        .map_err(|_| "缺少 web-manifest.json，无法自证前端完整性".to_string())?;
    let doc: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("web-manifest.json 解析失败：{e}"))?;
    let map = doc
        .get("files")
        .and_then(|f| f.as_object())
        .ok_or_else(|| "清单缺少 files 字段".to_string())?;
    let mut listed: Vec<String> = map.keys().cloned().collect();
    listed.sort();
    for rel in &listed {
        let got = sha256_of_file(&root.join(rel)).ok_or_else(|| format!("清单登记的文件读不到：{rel}"))?;
        if map[rel.as_str()].as_str() != Some(got.as_str()) {
            return Err(format!("哈希不符：{rel}"));
        }
    }
    let mut on_disk = Vec::new();
    walk_web_files(root, "", &mut on_disk);
    if on_disk.len() != listed.len() {
        let extra: Vec<&String> = on_disk.iter().filter(|p| !listed.iter().any(|l| l == *p)).collect();
        return Err(format!(
            "存在清单未登记的文件（共 {} 个，示例：{}）",
            extra.len(),
            extra.iter().next().map(|s| s.as_str()).unwrap_or("-")
        ));
    }
    Ok(())
}

/// 完整性判定结果落盘，方便装机后一眼看出"这次到底加载的是磁盘那份还是内置那份、为什么"
fn web_integrity_note(app: &tauri::AppHandle, line: &str) {
    let dir = app_base_dir(app).join("logs");
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("web-integrity.log"))
    {
        use std::io::Write;
        let _ = writeln!(f, "{line}");
    }
}

fn clear_dir(dir: &Path) -> Result<(), String> {
    if dir.is_dir() {
        fs::remove_dir_all(dir).map_err(|e| format!("清理目录失败（{}）：{e}", dir.display()))?;
    }
    Ok(())
}

/// 递归复制目录；返回复制出去的字节数（列备份清单与自进化面板用）
fn copy_dir_all(src: &Path, dst: &Path) -> Result<u64, String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败（{}）：{e}", dst.display()))?;
    let mut bytes: u64 = 0;
    let entries = fs::read_dir(src).map_err(|e| format!("读目录失败（{}）：{e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读目录项失败：{e}"))?;
        let ty = entry.file_type().map_err(|e| format!("读文件类型失败：{e}"))?;
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            bytes += copy_dir_all(&entry.path(), &to)?;
        } else if ty.is_file() {
            let n = fs::copy(entry.path(), &to)
                .map_err(|e| format!("复制文件失败（{}）：{e}", entry.path().display()))?;
            bytes += n;
        }
    }
    Ok(bytes)
}

fn sanitize_web_id(id: &str) -> Option<&str> {
    if id.is_empty() || id.len() > 40 {
        return None;
    }
    if id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(id)
    } else {
        None
    }
}

#[derive(serde::Serialize)]
struct EvolveEnv {
    base_dir: String,
    web_dir: String,
    backups_dir: String,
    source_dir: String,
    app_dir: String,
    node_path: String,
    initial_web_dir: String,
}

fn evolve_env_of(app: &tauri::AppHandle) -> EvolveEnv {
    let base = app_base_dir(app);
    let runtime = app
        .path()
        .resource_dir()
        .map(|d| d.join("evolve-runtime"))
        .unwrap_or_else(|_| base.join("evolve-runtime"));
    let source_dir = runtime.join("source");
    EvolveEnv {
        base_dir: base.display().to_string(),
        web_dir: base.join("web").display().to_string(),
        backups_dir: base.join("web-backups").display().to_string(),
        app_dir: source_dir.join("app").display().to_string(),
        source_dir: source_dir.display().to_string(),
        node_path: runtime.join("node").join("node.exe").display().to_string(),
        initial_web_dir: source_dir.join("initial-web").display().to_string(),
    }
}

/// web/ 缺失或损坏时，用随包种子的前端播种（资源 evolve-runtime/source/initial-web）
fn seed_web_if_needed(app: &tauri::AppHandle) -> bool {
    let env = evolve_env_of(app);
    let web = PathBuf::from(&env.web_dir);
    if web_ready(&web) {
        return true;
    }
    let seed = PathBuf::from(&env.initial_web_dir);
    if !web_ready(&seed) {
        return false;
    }
    let _ = clear_dir(&web);
    if !(copy_dir_all(&seed, &web).is_ok() && web_ready(&web)) {
        return false;
    }
    // 刚播下的这份就是当前内容，当场生成清单（不依赖出包时的旧账）
    write_web_manifest(&web, &app.package_info().version.to_string()).is_ok()
}

/// 读清单里登记的程序版本；缺字段/读不到返回 None（老版本包遗留也算 None）
fn web_manifest_app_version(root: &Path) -> Option<String> {
    let text = fs::read_to_string(root.join(WEB_MANIFEST)).ok()?;
    let doc: serde_json::Value = serde_json::from_str(&text).ok()?;
    doc.get("appVersion")?.as_str().map(|s| s.to_string())
}

/// 用随包种子重铺 `web/`：程序升级后，磁盘上那份旧前端必须被当前版本的种子顶掉。
/// 与首次播种同一条路（清空 → 复制 → 当场按实际落盘内容生成清单），铺不动就返回 false，
/// 由调用方回退内置 dist —— **绝不允许"铺一半继续用旧的"**。
fn restock_web_from_seed(app: &tauri::AppHandle) -> bool {
    let env = evolve_env_of(app);
    let seed = PathBuf::from(&env.initial_web_dir);
    let web = PathBuf::from(&env.web_dir);
    if !web_ready(&seed) {
        return false;
    }
    if clear_dir(&web).is_err() {
        return false;
    }
    if !(copy_dir_all(&seed, &web).is_ok() && web_ready(&web)) {
        return false;
    }
    write_web_manifest(&web, &app.package_info().version.to_string()).is_ok() && verify_web_tree(&web).is_ok()
}

fn mime_of(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 把请求路径解析到 web 根目录下的一个**普通文件**；目录回落 `index.html`。
///
/// 这里是热更前端唯一的路径校验入口（原来手搓 HTTP 服务里的那份已合并进来），
/// 避免两处规则各写一遍、日后漂移出一条能逃逸的。
/// 拒绝：`..`、反斜杠（Windows 下可能拼出绝对路径）、以及 web 根之外的任何东西。
fn web_asset(root: &Path, request_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(request_path);
    if decoded.contains("..") || decoded.contains('\\') {
        return None;
    }
    let rel = decoded.trim_start_matches('/');
    let rel_final = if rel.is_empty() || rel.ends_with('/') {
        format!("{rel}index.html")
    } else {
        rel.to_string()
    };
    let file = root.join(rel_final);
    file.is_file().then_some(file)
}

/// 统一的响应组装：带上与 `tauri.conf.json` 同源的 CSP，且一律不缓存——
/// 缓存会让「热更是否生效、回滚是否退干净」变成不可判定的事。
fn web_response(status: u16, content_type: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let mut resp = Response::new(body);
    *resp.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, content_type.parse().expect("静态 content-type 常量"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        WEB_CSP.parse().expect("WEB_CSP 是合法头值"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    resp
}

/// 自定义协议名。热更后的前端一律经它加载，**不再开回环 HTTP 端口**。
///
/// 为什么必须换掉 `http://127.0.0.1:<port>`：Tauri 2 把非本地来源判为远程来源，
/// 远程来源只能使用 `capabilities` 里显式列出的权限；本应用的自定义命令
/// （`db_execute` 等约 24 条）都不在其中，于是换上前端后立刻 `Command not allowed by ACL`、
/// 界面卡在「初始化失败」。而**应用自己注册的协议属于本地来源**，
/// 因此不需要往能力表里加任何一条授权（这是刻意的安全边界，不是省事）。
const WEB_SCHEME: &str = "rockcore";

/// 各平台 WebView 真正认的形态（Tauri 文档：macOS/iOS/Linux 用 `<scheme>://localhost`，
/// Windows/Android 由 WebView 以 `http://<scheme>.localhost` 呈现自定义协议）。
fn web_base_url() -> String {
    if cfg!(any(windows, target_os = "android")) {
        format!("http://{WEB_SCHEME}.localhost")
    } else {
        format!("{WEB_SCHEME}://localhost")
    }
}

/// 自定义协议的根目录（可写 web/）
fn web_root_of(app: &tauri::AppHandle) -> PathBuf {
    PathBuf::from(evolve_env_of(app).web_dir)
}

/// 热更前端的入口 URL；`web/` 不可用且播种也失败时返回 None → 调用方回退内置 dist
fn resolve_web_url(app: &tauri::AppHandle) -> Option<String> {
    let web = web_root_of(app);
    if !web_ready(&web) && !seed_web_if_needed(app) {
        web_integrity_note(app, "回退内置 dist：web/ 不可用且随包种子也不可用");
        return None;
    }
    // 加载前自证：对不上就不用这份、回退内置 dist（宁可旧，不可来路不明）
    if let Err(reason) = verify_web_tree(&web) {
        web_integrity_note(app, &format!("回退内置 dist：完整性自证未通过 —— {reason}"));
        return None;
    }
    // 版本对齐：磁盘这份前端必须属于**当前这个程序版本**。清单缺 appVersion（老包遗留）
    // 或与程序版本不一致（升级后残留的旧前端）→ 用随包种子重铺；铺不动就回退内置 dist。
    // 不这么做的话，升级后旧 web/ 会永远遮住 exe 里新的内置 dist，而且哈希自洽、一切"看着正常"。
    let want = app.package_info().version.to_string();
    let have = web_manifest_app_version(&web);
    if have.as_deref() != Some(want.as_str()) {
        web_integrity_note(
            app,
            &format!("web/ 前端版本 {:?} 与程序版本 {want} 不一致 → 用随包种子重铺", have),
        );
        if !restock_web_from_seed(app) {
            web_integrity_note(app, &format!("重铺失败（随包种子不可用）→ 回退内置 dist（不用版本落后的 web/）"));
            return None;
        }
        if let Err(reason) = verify_web_tree(&web) {
            web_integrity_note(app, &format!("重铺后自证未通过 → 回退内置 dist：{reason}"));
            return None;
        }
        web_integrity_note(app, &format!("已重铺为程序版本 {want} 的随包前端"));
    }
    web_integrity_note(app, "使用 web/ 这份前端（完整性自证通过）");
    Some(format!("{}/index.html", web_base_url()))
}

#[tauri::command]
fn evolve_env(app: tauri::AppHandle) -> EvolveEnv {
    evolve_env_of(&app)
}

#[tauri::command]
fn evolve_serve(app: tauri::AppHandle) -> Result<String, String> {
    resolve_web_url(&app)
        .ok_or_else(|| "还没有可用的前端（web/ 与随包种子都不可用）".to_string())
}

#[tauri::command]
fn evolve_reload(app: tauri::AppHandle) -> Result<String, String> {
    let url = resolve_web_url(&app)
        .ok_or_else(|| "还没有可用的前端（web/ 与随包种子都不可用）".to_string())?;
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_string())?;
    win.eval(&format!("window.location.replace('{url}')"))
        .map_err(|e| format!("跳转失败：{e}"))?;
    Ok(url)
}

#[derive(serde::Serialize)]
struct EvolveRun {
    ok: bool,
    code: i32,
    output: String,
}

fn run_evolve_node(app: &tauri::AppHandle, args: &[&str]) -> Result<EvolveRun, String> {
    use std::process::Command;
    let env = evolve_env_of(app);
    let node = PathBuf::from(&env.node_path);
    if !node.is_file() {
        return Err(format!("找不到内置 node：{}", env.node_path));
    }
    let mut cmd = Command::new(&node);
    cmd.args(args).current_dir(&env.app_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：别闪黑框
    }
    let out = cmd.output().map_err(|e| format!("启动内置 node 失败：{e}"))?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    if !err.trim().is_empty() {
        text.push('\n');
        text.push_str(&err);
    }
    // 输出截到约 20000 字符（头尾都留：错误通常在尾部）
    let trimmed: String = if text.chars().count() > 20000 {
        let chars: Vec<char> = text.chars().collect();
        let head: String = chars[..12000].iter().collect();
        let tail: String = chars[chars.len() - 7000..].iter().collect();
        format!("{head}\n…（中间省略）…\n{tail}")
    } else {
        text
    };
    Ok(EvolveRun {
        ok: out.status.success(),
        code: out.status.code().unwrap_or(-1),
        output: trimmed,
    })
}

/// 白名单构建命令（参数写死，前端只传 kind）：
///   tsc   → 源码类型检查（tsconfig.guard.json，排除测试）
///   build → vite build（产物在 source/app/dist）
///   perf  → 判定数值黄金哈希基线（失败=判定口径被动过）
#[tauri::command]
fn evolve_run(app: tauri::AppHandle, kind: String) -> Result<EvolveRun, String> {
    match kind.as_str() {
        "tsc" => run_evolve_node(
            &app,
            &[
                "node_modules/typescript/bin/tsc",
                "-p",
                "tsconfig.guard.json",
                "--noEmit",
            ],
        ),
        "build" => run_evolve_node(&app, &["node_modules/vite/bin/vite.js", "build"]),
        "perf" => run_evolve_node(&app, &["scripts/perfBaseline.mjs"]),
        other => Err(format!("不允许的自进化命令：{other}")),
    }
}

#[derive(serde::Serialize)]
struct BackupEntry {
    id: String,
    files: u32,
    bytes: u64,
}

fn count_files(dir: &Path) -> (u32, u64) {
    let mut files = 0u32;
    let mut bytes = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let Ok(ty) = entry.file_type() else { continue };
        if ty.is_dir() {
            let (f, b) = count_files(&entry.path());
            files += f;
            bytes += b;
        } else if ty.is_file() {
            files += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (files, bytes)
}

#[tauri::command]
fn evolve_backups(app: tauri::AppHandle) -> Vec<BackupEntry> {
    let env = evolve_env_of(&app);
    let dir = PathBuf::from(&env.backups_dir);
    let mut out: Vec<BackupEntry> = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return out;
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let (files, bytes) = count_files(&entry.path());
        out.push(BackupEntry { id, files, bytes });
    }
    out.sort_by(|a, b| b.id.cmp(&a.id));
    out
}

/// 把工作副本的构建产物（source/app/dist）整体换进 web/；换之前先把当前可用的 web/ 备份成
/// web-backups/<backup_id>/（backup_id 由前端给，必须只含字母数字-_）。
#[tauri::command]
fn evolve_deploy_web(app: tauri::AppHandle, backup_id: String) -> Result<u64, String> {
    let env = evolve_env_of(&app);
    let dist = PathBuf::from(&env.app_dir).join("dist");
    if !web_ready(&dist) {
        return Err("工作副本还没有构建产物（source/app/dist 缺失或不完整）".to_string());
    }
    let web = PathBuf::from(&env.web_dir);
    let backups = PathBuf::from(&env.backups_dir);
    if web_ready(&web) {
        let id = sanitize_web_id(&backup_id)
            .ok_or_else(|| "备份 id 不合法（只允许字母数字-_，≤40）".to_string())?;
        let target = backups.join(id);
        clear_dir(&target)?;
        copy_dir_all(&web, &target)?;
    }
    clear_dir(&web)?;
    let bytes = copy_dir_all(&dist, &web)?;
    if !web_ready(&web) {
        return Err("部署后 web/ 不完整（index.html 或 assets/ 缺失）".to_string());
    }
    // 刚换进来的这份就是当前内容：当场生成清单并立刻自证一遍（读不到的文件、锁住的写入都会在这里暴露）
    // 热更换上去的前端算**当前程序版本**：它就是用这个版本的工具链从工作副本构建出来的。
    write_web_manifest(&web, &app.package_info().version.to_string())?;
    verify_web_tree(&web).map_err(|e| format!("部署后完整性自证未通过（已换入但不可信）：{e}"))?;
    web_integrity_note(&app, "web_apply：换入成功，清单已重建且自证通过");
    Ok(bytes)
}

#[tauri::command]
fn evolve_restore_backup(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let env = evolve_env_of(&app);
    let id = sanitize_web_id(&id).ok_or_else(|| "备份 id 不合法".to_string())?;
    let src = PathBuf::from(&env.backups_dir).join(id);
    if !web_ready(&src) {
        return Err("这个备份不完整（缺 index.html 或 assets/）".to_string());
    }
    let web = PathBuf::from(&env.web_dir);
    clear_dir(&web)?;
    copy_dir_all(&src, &web)?;
    if !web_ready(&web) {
        return Err("回滚后 web/ 不完整".to_string());
    }
    // 回滚回来的这份应当与当初备份时写下的清单一致：先按旧账核对（能查出备份被截断/半截复制）。
    // 只有"早期备份里没有清单"这种兼容情况才补写一份，绝不拿补写掩盖真实不符。
    match verify_web_tree(&web) {
        Ok(()) => web_integrity_note(&app, &format!("web_rollback：回滚内容与备份清单一致（id={id}）")),
        Err(e) if e.starts_with("缺少 web-manifest.json") => {
            write_web_manifest(&web, &app.package_info().version.to_string())?;
            web_integrity_note(&app, &format!("web_rollback：旧备份无清单，已按回滚内容补写（id={id}）"));
        }
        Err(e) => return Err(format!("回滚后完整性自证未通过：{e}")),
    }
    Ok(())
}

/// 只保留最新 keep 个备份，旧的删掉；返回删掉的个数
#[tauri::command]
fn evolve_prune_backups(app: tauri::AppHandle, keep: u32) -> u32 {
    let env = evolve_env_of(&app);
    let dir = PathBuf::from(&env.backups_dir);
    let mut ids: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                ids.push(entry.file_name().to_string_lossy().to_string());
            }
        }
    }
    ids.sort_by(|a, b| b.cmp(a));
    let mut removed = 0u32;
    for id in ids.into_iter().skip(keep as usize) {
        if fs::remove_dir_all(dir.join(&id)).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// 前端诊断日志。刻意只接受文本行：落盘路径在这里固定拼出来，调用方无法指定目录或文件名，
/// 所以不存在"前端传个 ../ 写到别处"的口子。每条压成一行（内嵌换行换成 ⏎ 标记，方便按行 grep）、
/// 单条按字符数截断、单文件超上限就把旧的转成 front.prev.log 再从头写（不是悄悄丢，也不是无限涨）。
/// 任何失败只返回 false —— 记日志绝不该把业务带崩。
const FRONT_LOG_MAX_LINES: usize = 200;
const FRONT_LOG_MAX_LINE_CHARS: usize = 4000;
const FRONT_LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;

fn flatten_log_line(raw: &str) -> String {
    let flat = raw
        .replace("\r\n", " ⏎ ")
        .replace('\n', " ⏎ ")
        .replace('\r', " ⏎ ");
    if flat.chars().count() <= FRONT_LOG_MAX_LINE_CHARS {
        return flat;
    }
    let cut: String = flat.chars().take(FRONT_LOG_MAX_LINE_CHARS).collect();
    format!("{cut} …（单条已截断）")
}

#[tauri::command]
fn save_front_log(app: tauri::AppHandle, lines: Vec<String>) -> bool {
    let dir = app_base_dir(&app).join("logs");
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("建日志目录失败（{}）：{e}", dir.display());
        return false;
    }
    let path = dir.join("front.log");
    let mut payload = String::new();
    for raw in lines.into_iter().take(FRONT_LOG_MAX_LINES) {
        payload.push_str(&flatten_log_line(&raw));
        payload.push('\n');
    }
    if payload.is_empty() {
        return true;
    }
    let existing = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if existing.saturating_add(payload.len() as u64) > FRONT_LOG_MAX_BYTES {
        let prev = dir.join("front.prev.log");
        let _ = fs::remove_file(&prev);
        if fs::rename(&path, &prev).is_err() {
            return false;
        }
    }
    match fs::OpenOptions::new().create(true).append(true).open(&path) {
        Ok(mut f) => {
            use std::io::Write;
            f.write_all(payload.as_bytes()).is_ok()
        }
        Err(e) => {
            eprintln!("写前端日志失败（{}）：{e}", path.display());
            false
        }
    }
}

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
            read_file_bytes,
            write_file_bytes,
            bundled_template,
            list_files_in_dir,
            db_execute,
            db_select,
            db_transaction,
            backup_database,
            verify_backup,
            access::policy_get,
            access::policy_set,
            access::audit_tail,
            bridge::mcp_resolve,
            bridge::bridge_status,
            stage_restore,
            db_sizes,
            evolve_env,
            evolve_serve,
            evolve_reload,
            evolve_run,
            evolve_backups,
            evolve_deploy_web,
            evolve_restore_backup,
            evolve_prune_backups,
            save_front_log
        ])
        .run(tauri::generate_context!())
        .expect("RockCore 启动失败");
}
