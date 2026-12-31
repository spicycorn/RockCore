// 库体检、备份与分阶段恢复。恢复走「暂存 → 下次启动应用」两步，中途断电也能自己接上。

use rusqlite::{Connection, OpenFlags};

use serde::Serialize;

use std::fs;
use std::path::{Path, PathBuf};


use crate::sql::{DbState, lock};
use crate::paths::{resolve_db_path};

/// 一个库文件的体检结果（备份完成时、恢复前校验时都用它）。
#[derive(Serialize)]
pub(crate) struct DbInfo {
    pub(crate) path: String,
    pub(crate) size_bytes: u64,
    pub(crate) sqlite_version: String,
    pub(crate) schema_version: i64,
    pub(crate) table_count: i64,
    pub(crate) integrity: String,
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
pub(crate) fn backup_database(state: tauri::State<DbState>, dest: PathBuf) -> Result<DbInfo, String> {
    let conn = lock(&state)?;
    vacuum_into(&conn, &dest)?;
    drop(conn);
    inspect_db(&dest)
}

/// 校验一个备份文件能不能用：能否打开、完整性、表数量。界面据此决定要不要恢复。
#[tauri::command]
pub(crate) fn verify_backup(path: PathBuf) -> Result<DbInfo, String> {
    inspect_db(&path)
}

/// 主库与 -wal/-shm 的体积、是否已有待换身的备份。业务计数在 TS 侧查（表名在那边）。
#[tauri::command]
pub(crate) fn db_sizes(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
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
pub(crate) fn stage_restore(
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
pub(crate) fn apply_pending_restore(db: &Path) -> Option<String> {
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
