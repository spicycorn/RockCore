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
        .or_else(|| appdata.clone())
        .unwrap_or_else(|| PathBuf::from("."));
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
            Err(_) => continue, // 权限不足/正在被占用：跳过这一层，不影响其余目录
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let path = resolve_db_path(&app.handle().clone());
            // 有待换身的备份就先换身——必须赶在任何连接打开库文件之前做，那时文件没被占用
            if let Some(reason) = apply_pending_restore(&path) {
                app.manage::<DbState>(Err(format!("从备份恢复没有完成：{reason}")));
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
            stage_restore,
            db_sizes
        ])
        .run(tauri::generate_context!())
        .expect("RockCore 启动失败");
}
