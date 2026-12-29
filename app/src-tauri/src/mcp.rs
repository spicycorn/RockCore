//! RockCore 对外 MCP 服务（stdio，JSON-RPC 2.0，一行一帧）。
//!
//! 为什么放在 Rust 侧：与主程序同一个二进制、同一套 rusqlite，零额外运行时，
//! 也不会在仓库里长出第二套数据访问逻辑。权威说明见 `docs/MCP对接说明.md`。
//!
//! 三条铁律（防止后来的人破坏）：
//! 1. **stdout 只能有协议帧**，诊断与日志一律走 stderr，否则所有 MCP 客户端都解析失败；
//! 2. **授权只在这里判**（`mcp-policy.json`），且**不提供任何让 agent 自己改档的工具**；
//! 3. 任何失败都返回 `isError: true` 的结构化结果，**绝不 panic**（panic 等于掐断 stdio）。

use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OpenFlags, Row, ToSql};
use serde_json::{json, Map, Value};
use std::io::{BufRead, Write};
use std::path::PathBuf;

pub const SERVER_NAME: &str = "rockcore";
pub const SERVER_VERSION: &str = "0.1.0";
/// 服务端支持的 MCP 协议版本（客户端请求别的值时按它自己传的回去）。
const PROTOCOL: &str = "2024-11-05";

/// 一次 MCP 会话内的状态：写类工具的「已备份」前置**按会话计**（文档写明了），
/// 所以它就是 serve 循环里的一个局部可变值，不需要跨线程原子量。
#[derive(Default)]
pub struct Session {
    pub backup_ok: bool,
}

// ───────────────────────── 权限策略（人写，agent 只读） ─────────────────────────

#[derive(Debug, Clone)]
pub struct Policy {
    pub mode: String,
    pub require_backup: Vec<String>,
    pub path: Option<PathBuf>,
}

fn rank(mode: &str) -> u8 {
    match mode {
        "data" => 1,
        "code" => 2,
        _ => 0,
    }
}

fn default_require_backup() -> Vec<String> {
    ["import_commit", "segment_update", "recompute"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// 查找顺序：`ROCKCORE_MCP_POLICY` → 数据目录里的 `mcp-policy.json`；
/// **都读不到就按最保守的 read 档跑**（安全默认值，不是遗漏）。
pub fn load_policy() -> Policy {
    if let Ok(p) = std::env::var("ROCKCORE_MCP_POLICY") {
        let path = PathBuf::from(&p);
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Some(pol) = parse_policy(&text, Some(path)) {
                return pol;
            }
        }
    }
    for dir in data_dirs() {
        let path = dir.join("mcp-policy.json");
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Some(pol) = parse_policy(&text, Some(path)) {
                return pol;
            }
        }
    }
    Policy {
        mode: "read".into(),
        require_backup: default_require_backup(),
        path: None,
    }
}

/// 策略找不到时的可操作提示：把找过的路径全列出来。
fn policy_search_note() -> String {
    let mut tries: Vec<String> = Vec::new();
    if let Ok(p) = std::env::var("ROCKCORE_MCP_POLICY") {
        tries.push(p);
    }
    for d in data_dirs() {
        tries.push(d.join("mcp-policy.json").display().to_string());
    }
    format!("未找到策略文件，按最安全的 read 档运行。已尝试：{}", tries.join(" ; "))
}

fn parse_policy(text: &str, path: Option<PathBuf>) -> Option<Policy> {
    let v: Value = serde_json::from_str(text).ok()?;
    let mode = v.get("mode")?.as_str()?.to_string();
    if !matches!(mode.as_str(), "read" | "data" | "code") {
        return None;
    }
    let require_backup = v
        .get("requireBackup")
        .and_then(|r| r.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_else(default_require_backup);
    Some(Policy {
        mode,
        require_backup,
        path,
    })
}

/// 每个工具要求的最低档。**没有 mode_set**：改档只能人在软件侧或策略文件里做。
fn required_mode(tool: &str) -> u8 {
    match tool {
        "import_commit" | "segment_update" | "recompute" => rank("data"),
        // 备份任何档都放行：它是写类操作的安全前置，挡住它等于挡住安全路径
        _ => rank("read"),
    }
}

// ───────────────────────── 数据库访问（复用主程序口径） ─────────────────────────

/// `ROCKCORE_DB` 显式指定（端到端测试就靠它指向副本）→ exe 同目录 → 数据目录。
fn db_path() -> PathBuf {
    if let Ok(p) = std::env::var("ROCKCORE_DB") {
        return PathBuf::from(p);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let cand = dir.join("rockcore.db");
            if cand.exists() {
                return cand;
            }
        }
    }
    for dir in data_dirs() {
        let cand = dir.join("rockcore.db");
        if cand.exists() {
            return cand;
        }
    }
    PathBuf::from("rockcore.db")
}

fn data_dirs() -> Vec<PathBuf> {
    // 搜索顺序＝新→旧：当前数据根（见 data.rs）→ 旧版 AppData 位（只读兼容）
    let mut out = vec![crate::data::data_root()];
    if let Ok(appdata) = std::env::var("APPDATA") {
        // 与 tauri 的 app_config_dir 对齐（identifier 见 tauri.conf.json）
        out.push(PathBuf::from(appdata).join("com.rockcore.desktop"));
    }
    out
}

fn open_ro() -> Result<Connection, String> {
    let p = db_path();
    Connection::open_with_flags(&p, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| format!("E_DB_OPEN｜只读打开数据库失败（{}）：{e}", p.display()))
}

fn open_rw() -> Result<Connection, String> {
    let p = db_path();
    Connection::open(&p).map_err(|e| format!("E_DB_OPEN｜打开数据库失败（{}）：{e}", p.display()))
}

fn cell(v: SqlValue) -> Value {
    match v {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(i) => json!(i),
        SqlValue::Real(f) => json!(f),
        SqlValue::Text(t) => json!(t),
        SqlValue::Blob(b) => json!({ "binaryBytes": b.len() }),
    }
}

fn select_all(conn: &Connection, sql: &str, args: &[&dyn ToSql]) -> Result<Vec<Map<String, Value>>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| format!("E_SQL｜{e}"))?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(args).map_err(|e| format!("E_SQL｜{e}"))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| format!("E_SQL｜{e}"))? {
        out.push(row_to_map(row, &names).map_err(|e| format!("E_SQL｜{e}"))?);
    }
    Ok(out)
}

fn row_to_map(row: &Row, names: &[String]) -> Result<Map<String, Value>, rusqlite::Error> {
    let mut m = Map::new();
    for (i, name) in names.iter().enumerate() {
        let v: SqlValue = row.get(i)?;
        m.insert(name.clone(), cell(v));
    }
    Ok(m)
}

fn limit_of(args: &Value, def: u32) -> u32 {
    args.get("limit").and_then(|v| v.as_u64()).map(|n| n.min(500) as u32).unwrap_or(def)
}
fn offset_of(args: &Value) -> u32 {
    args.get("offset").and_then(|v| v.as_u64()).unwrap_or(0) as u32
}
fn need_id(args: &Value) -> Result<i64, String> {
    args.get("id")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| "E_PARAM｜缺少必需参数 id（整数）".to_string())
}

/// 表列名白名单校验：只允许 PATCH 真实存在的列，杜绝拼错字段静默生效与注入面。
fn columns_of(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let rows = select_all(conn, &format!("PRAGMA table_info({table})"), &[])?;
    Ok(rows
        .iter()
        .filter_map(|r| r.get("name").and_then(|n| n.as_str()).map(String::from))
        .collect())
}

// ───────────────────────── 工具表 ─────────────────────────

fn tool_specs() -> Vec<Value> {
    let s = |name: &str, desc: &str, mode: &str, schema: Value| {
        json!({
            "name": name,
            "description": format!("{desc}（需要 {mode} 档）"),
            "inputSchema": schema
        })
    };
    let empty = json!({ "type": "object", "properties": {}, "additionalProperties": false });
    let page = |extra: Value| {
        json!({ "type": "object", "properties": {
            "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
            "offset": { "type": "integer", "minimum": 0 },
            "id": extra
        }, "additionalProperties": false })
    };
    vec![
        s("capability_list", "列出全部工具与各自所需权限档", "read", empty.clone()),
        s("mode_get", "读当前权限档与策略文件路径（agent 不能改档）", "read", empty.clone()),
        s("version_get", "软件与数据库版本信息", "read", empty.clone()),
        s("db_health", "库健康：表数、SQLite 版本、体积、integrity_check", "read", empty.clone()),
        s("logs_read", "读启动/运行日志尾部（含 startup-error.log）", "read",
          json!({ "type": "object", "properties": { "lines": { "type": "integer", "minimum": 1, "maximum": 500 } }, "additionalProperties": false })),
        s("project_list", "项目列表", "read", page(json!({ "type": "integer" }))),
        s("borehole_list", "钻孔列表（可按项目过滤）", "read",
          json!({ "type": "object", "properties": { "projectId": { "type": "integer" }, "limit": { "type": "integer" }, "offset": { "type": "integer" } }, "additionalProperties": false })),
        s("segments_get", "分段与岩性（分页）", "read",
          json!({ "type": "object", "properties": { "id": { "type": "integer", "description": "钻孔 id" }, "limit": { "type": "integer" }, "offset": { "type": "integer" } }, "required": ["id"], "additionalProperties": false })),
        s("stats_get", "统计原行 + 各表计数", "read",
          json!({ "type": "object", "properties": { "id": { "type": "integer", "description": "可选：钻孔 id" } }, "additionalProperties": false })),
        s("backup_now", "立即在线备份（VACUUM INTO），写类工具的安全前置", "read",
          json!({ "type": "object", "properties": { "dest": { "type": "string" } }, "additionalProperties": false })),
        s("segment_update", "修改一个分段（PATCH 只接受真实存在的列）", "data",
          json!({ "type": "object", "properties": { "id": { "type": "integer" }, "patch": { "type": "object" } }, "required": ["id", "patch"], "additionalProperties": false })),
    ]
}

// ───────────────────────── 调用实现 ─────────────────────────

fn call_tool(name: &str, args: &Value, policy: &Policy, session: &mut Session) -> Result<Value, String> {
    // 控制类工具：转给正在运行的前端执行。清单由前端注册表给出；软件没在跑就返回
    // E_APP_NOT_RUNNING，绝不挂住、也不假装成功。权限档/备份前置在服务端判定，不信前端。
    if let Some(r) = crate::control::try_forward(name, args, &policy.mode, session.backup_ok) {
        return r;
    }
    match name {
        // 与 tools/list 同源（含前端注册表）；档位/备份口径与闸门实际行为一致
        "capability_list" => Ok(json!({
            "mode": policy.mode,
            "tools": crate::control::merge_tools(tool_specs()).iter().map(|t| {
                let name = t["name"].as_str().unwrap_or("");
                let declared_backup = t.get("requiresBackup").and_then(|b| b.as_bool()).unwrap_or(false);
                json!({
                    "name": name,
                    "requiresMode": t.get("requiredMode").and_then(|m| m.as_str()).unwrap_or(if required_mode(name) >= 1 { "data" } else { "read" }),
                    "requiresBackup": policy.require_backup.iter().any(|r| r == name) || declared_backup,
                })
            }).collect::<Vec<_>>()
        })),
        "mode_get" => Ok(json!({
            "mode": policy.mode,
            "policyPath": policy.path.as_ref().map(|p| p.display().to_string()).unwrap_or_else(policy_search_note),
            "requireBackup": policy.require_backup,
            "backupDoneThisSession": session.backup_ok,
            "note": "权限档只能由人在软件侧或 mcp-policy.json 里修改；本服务不提供任何改档工具"
        })),
        "version_get" => {
            let conn = open_ro()?;
            let sqlite: String = conn
                .query_row("SELECT sqlite_version()", [], |r| r.get(0))
                .map_err(|e| format!("E_SQL｜{e}"))?;
            Ok(json!({ "app": SERVER_VERSION, "sqlite": sqlite, "dbPath": db_path().display().to_string() }))
        }
        "db_health" => {
            let conn = open_ro()?;
            let tables = select_all(&conn, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name", &[])?;
            let integrity: String = conn
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .unwrap_or_else(|e| format!("check-failed: {e}"));
            let size = std::fs::metadata(db_path()).map(|m| m.len()).unwrap_or(0);
            Ok(json!({ "tables": tables, "tableCount": tables.len(), "integrity": integrity, "sizeBytes": size }))
        }
        "logs_read" => {
            let n = args.get("lines").and_then(|v| v.as_u64()).unwrap_or(80).min(500) as usize;
            let mut files = Vec::new();
            for dir in data_dirs() {
                for f in ["startup-error.log", "mcp-audit.jsonl"] {
                    let p = dir.join(f);
                    if p.exists() {
                        files.push(p);
                    }
                }
            }
            if let Some(p) = files.get(0) {
                let text = std::fs::read_to_string(p).unwrap_or_default();
                let tail: Vec<&str> = text.lines().rev().take(n).collect();
                return Ok(json!({ "path": p.display().to_string(), "tail": tail }));
            }
            Ok(json!({ "path": null, "tail": [], "note": "暂无日志文件" }))
        }
        "project_list" => {
            let conn = open_ro()?;
            let items = select_all(&conn, "SELECT * FROM projects ORDER BY rowid DESC LIMIT ?1 OFFSET ?2", &[&limit_of(args, 50), &offset_of(args)])?;
            Ok(json!({ "items": items }))
        }
        "borehole_list" => {
            let conn = open_ro()?;
            let items = match args.get("projectId").and_then(|v| v.as_i64()) {
                Some(pid) => select_all(
                    &conn,
                    "SELECT * FROM boreholes WHERE project_id=?1 ORDER BY rowid LIMIT ?2 OFFSET ?3",
                    &[&pid, &limit_of(args, 200), &offset_of(args)],
                )?,
                None => select_all(&conn, "SELECT * FROM boreholes ORDER BY rowid LIMIT ?1 OFFSET ?2", &[&limit_of(args, 200), &offset_of(args)])?,
            };
            Ok(json!({ "items": items }))
        }
        "segments_get" => {
            let conn = open_ro()?;
            let hole = need_id(args)?;
            let items = select_all(
                &conn,
                "SELECT * FROM segments WHERE borehole_id=?1 ORDER BY depth_start LIMIT ?2 OFFSET ?3",
                &[&hole, &limit_of(args, 300), &offset_of(args)],
            )?;
            Ok(json!({ "holeId": hole, "items": items }))
        }
        "stats_get" => {
            let conn = open_ro()?;
            let counts = select_all(
                &conn,
                "SELECT 'projects' t, count(*) n FROM projects UNION ALL SELECT 'boreholes', count(*) FROM boreholes UNION ALL SELECT 'segments', count(*) FROM segments UNION ALL SELECT 'run_stats', count(*) FROM run_stats",
                &[],
            )?;
            // run_stats 按 batch_id 归属，不按钻孔；带 id 时顺着 batch 反查该孔的回次统计
            let rows = match args.get("id").and_then(|v| v.as_i64()) {
                Some(b) => select_all(
                    &conn,
                    "SELECT rs.* FROM run_stats rs JOIN import_batches ib ON ib.id = rs.batch_id WHERE ib.borehole_id=?1 LIMIT 200",
                    &[&b],
                )?,
                None => select_all(&conn, "SELECT * FROM run_stats ORDER BY rowid DESC LIMIT 50", &[])?,
            };
            Ok(json!({ "counts": counts, "runStats": rows }))
        }
        "backup_now" => {
            let conn = open_rw()?;
            let dest = match args.get("dest").and_then(|v| v.as_str()) {
                Some(d) => PathBuf::from(d),
                None => {
                    let dir = db_path().parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."));
                    let backups = dir.join("mcp-backups");
                    std::fs::create_dir_all(&backups).map_err(|e| format!("E_BACKUP｜建备份目录失败：{e}"))?;
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    backups.join(format!("rockcore-{stamp}.db"))
                }
            };
            let dest_text = dest.display().to_string();
            conn.execute("VACUUM INTO ?1", rusqlite::params![dest_text.as_str()])
                .map_err(|e| format!("E_BACKUP｜在线备份失败：{e}"))?;
            let bytes = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            let check = Connection::open_with_flags(&dest, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
                .and_then(|c| c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)));
            let verified = check.map(|v| v == "ok").unwrap_or(false);
            if !verified {
                return Err(format!("E_BACKUP｜备份已写出但自检未通过：{}", dest.display()));
            }
            session.backup_ok = true;
            Ok(json!({ "path": dest.display().to_string(), "bytes": bytes, "verified": true }))
        }
        "segment_update" => {
            let conn = open_rw()?;
            let seg_id = need_id(args)?;
            let patch = args.get("patch").and_then(|v| v.as_object()).ok_or("E_PARAM｜patch 必须是对象")?;
            if patch.is_empty() {
                return Err("E_PARAM｜patch 不能为空".to_string());
            }
            let cols = columns_of(&conn, "segments")?;
            let mut sets: Vec<String> = Vec::new();
            let mut binds: Vec<Box<dyn ToSql>> = Vec::new();
            for (k, v) in patch {
                if k == "id" || !cols.iter().any(|c| c == k) {
                    return Err(format!("E_PARAM｜`{k}` 不是 segments 的真实列名，拒绝写入（防拼错静默生效）"));
                }
                sets.push(format!("{k}=?"));
                binds.push(match v {
                    Value::Null => Box::new(None::<String>),
                    Value::Bool(b) => Box::new(*b),
                    Value::Number(n) if n.is_i64() => Box::new(n.as_i64().unwrap()),
                    Value::Number(n) => Box::new(n.as_f64().unwrap_or(0.0)),
                    Value::String(t) => Box::new(t.clone()),
                    other => Box::new(other.to_string()),
                });
            }
            binds.push(Box::new(seg_id));
            let refs: Vec<&dyn ToSql> = binds.iter().map(|b| b.as_ref()).collect();
            let sql = format!("UPDATE segments SET {} WHERE id=?", sets.join(","));
            let changed = conn.execute(&sql, refs.as_slice()).map_err(|e| format!("E_SQL｜{e}"))?;
            if changed == 0 {
                return Err(format!("E_NOT_FOUND｜segments 里没有 id={seg_id}"));
            }
            let after = select_all(&conn, "SELECT * FROM segments WHERE id=?1", &[&seg_id])?;
            Ok(json!({ "updated": true, "segment": after.first() }))
        }
        other => Err(format!("E_PARAM｜未知工具：{other}")),
    }
}

// ───────────────────────── 授权闸门 + 审计 ─────────────────────────

fn gate(name: &str, args: &Value, policy: &Policy, session: &Session) -> Result<(), String> {
    if rank(&policy.mode) < required_mode(name) {
        let need = if required_mode(name) >= 2 { "code" } else { "data" };
        return Err(format!(
            "E_MODE｜当前权限档为 {}，`{name}` 需要 {need} 档。权限档只能由用户在 RockCore「设置 → 接入 AI」或 {} 里修改（改完立即生效，无需重连），AI 无法自行提权。",
            policy.mode,
            policy.path.as_ref().map(|p| p.display().to_string()).unwrap_or_else(policy_search_note)
        ));
    }
    if policy.require_backup.iter().any(|r| r == name) && !session.backup_ok {
        return Err(format!(
            "E_NO_BACKUP｜`{name}` 要求本会话先成功备份。请先调用 backup_now（任何档都放行）。当前权限档：{}。",
            policy.mode
        ));
    }
    let _ = args;
    Ok(())
}

fn audit(name: &str, args: &Value, outcome: &str, ms: u128, policy: &Policy) {
    let dir = data_dirs().first().cloned().unwrap_or_else(|| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&dir);
    let line = json!({
        "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        "tool": name,
        "argsSummary": summarize(args),
        "outcome": outcome,
        "ms": ms,
        "mode": policy.mode
    });
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("mcp-audit.jsonl")) {
        let _ = f.write_all(format!("{line}\n").as_bytes());
    }
}

/// 参数摘要：只留键名与短值，避免把整份数据或密钥写进日志。
fn summarize(args: &Value) -> String {
    match args.as_object() {
        Some(map) => map
            .iter()
            .map(|(k, v)| format!("{k}={}", trunc(&v.to_string())))
            .collect::<Vec<_>>()
            .join(","),
        None => trunc(&args.to_string()),
    }
}

fn trunc(s: &str) -> String {
    const N: usize = 48;
    if s.chars().count() <= N {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(N).collect::<String>())
    }
}

// ───────────────────────── stdio 循环 ─────────────────────────

fn ok(id: &Value, result: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}
fn rpc_err(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}
fn emit(out: &mut impl Write, v: &Value) {
    if let Ok(text) = serde_json::to_string(v) {
        let _ = out.write_all(format!("{text}\n").as_bytes());
        let _ = out.flush();
    }
}

fn handle_call(id: &Value, params: &Value, policy: &Policy, session: &mut Session) -> Value {
    let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    let started = std::time::Instant::now();
    let outcome: Result<Value, String> = gate(&name, &args, policy, session).and_then(|_| call_tool(&name, &args, policy, session));
    let ms = started.elapsed().as_millis();
    match outcome {
        Ok(v) => {
            audit(&name, &args, "ok", ms, policy);
            ok(
                id,
                &json!({ "content": [{ "type": "text", "text": v.to_string() }], "structuredContent": v, "isError": false }),
            )
        }
        Err(msg) => {
            audit(&name, &args, &trunc(&msg), ms, policy);
            let code = msg.split('｜').next().unwrap_or("E_ERR").to_string();
            ok(
                id,
                &json!({
                    "content": [{ "type": "text", "text": msg.clone() }],
                    "structuredContent": { "code": code, "message": msg },
                    "isError": true
                }),
            )
        }
    }
}

pub fn serve() -> i32 {
    // 只为启动日志读一次；每次 tools/call 都重读策略（文件小），切档即生效无需重连
    let boot_policy = load_policy();
    eprintln!(
        "[mcp] RockCore MCP 启动｜权限档={}｜库={}｜策略={}",
        boot_policy.mode,
        db_path().display(),
        boot_policy.path.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "<默认 read>".to_string())
    );
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let mut session = Session::default();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                emit(&mut out, &rpc_err(&Value::Null, -32700, &format!("E_JSON｜JSON 解析失败：{e}")));
                continue;
            }
        };
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        // 通知没有 id，也不该有响应
        if req.get("id").is_none() {
            continue;
        }
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let params = req.get("params").cloned().unwrap_or(json!({}));
        let resp = match method.as_str() {
            "initialize" => ok(
                &id,
                &json!({
                    "protocolVersion": params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or(PROTOCOL),
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": SERVER_NAME, "version": SERVER_VERSION }
                }),
            ),
            "ping" => ok(&id, &json!({})),
            // 控制类工具由前端注册表在运行时提供；软件没开时只列数据类（描述里会写明）
            "tools/list" => ok(&id, &json!({ "tools": crate::control::merge_tools(tool_specs()) })),
            "tools/call" => handle_call(&id, &params, &load_policy(), &mut session),
            "" => rpc_err(&id, -32600, "E_PARAM｜缺少 method"),
            other => rpc_err(&id, -32601, &format!("E_METHOD｜不支持的方法：{other}")),
        };
        emit(&mut out, &resp);
    }
    eprintln!("[mcp] stdin 结束，MCP 服务退出");
    0
}

// ───────────────────────── 工具表安全线单测 ─────────────────────────
// 工具表出现重名时，严格的 MCP 客户端会**整表拒收**——一个坏名字让全部工具消失；
// 声明了却没实现的工具则是对外的空头承诺。名字唯一、实现真实，是这张表的生存线。
#[cfg(test)]
mod tool_table_tests {
    use super::*;

    fn declared_names() -> Vec<String> {
        tool_specs()
            .iter()
            .map(|t| t["name"].as_str().unwrap_or_default().to_string())
            .collect()
    }

    #[test]
    fn tool_names_are_unique_within_rust_table() {
        let names = declared_names();
        let mut sorted = names.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(names.len(), sorted.len(), "Rust 工具表出现重名：{:?}", names);
        // 防空转假绿：声明数掉出已知区间说明这张表被动过手脚而不是被修好
        assert!((10..=13).contains(&names.len()), "Rust 工具表 {} 条，不在已知区间 10-13", names.len());
    }

    #[test]
    fn zombie_placeholders_stay_removed() {
        // 曾以占位形式挂在表里的名字全部禁止回潮：真实现要么在桥层（同名=撞表），要么根本没有
        let banned = [
            "recompute",
            "import_commit",
            "batch_apply",
            "export_report",
            "validate_import",
            "classification_table_get",
            "template_get",
        ];
        let names = declared_names();
        for b in banned {
            assert!(!names.iter().any(|n| n == b), "占位工具 `{b}` 不得回到 Rust 工具表");
        }
    }
}

#[cfg(test)]
mod policy_hotreload_tests {
    use super::*;

    #[test]
    fn policy_file_change_visible_on_next_load() {
        let dir = std::env::temp_dir().join("rc-policy-hot-test");
        let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("p.json");
        std::env::set_var("ROCKCORE_MCP_POLICY", &f);
        // 连切 10 次：load_policy 无缓存，每次都是文件现状
        for i in 0..10u32 {
            let want = if i % 2 == 0 { "data" } else { "code" };
            std::fs::write(&f, format!(r#"{{"mode":"{want}","requireBackup":[]}}"#)).unwrap();
            assert_eq!(load_policy().mode, want, "第 {i} 次切档没读到新值");
        }
        std::fs::remove_file(&f).ok();
        std::env::remove_var("ROCKCORE_MCP_POLICY");
    }

    #[test]
    fn serve_loop_passes_fresh_policy_per_call() {
        // 文本锁：曾经 serve 在循环外读一次 policy 造成"切档要重连"（测评 P0-01）。
        // 这里钉住 tools/call 每次现读，防止改回缓存形态。
        let src = include_str!("mcp.rs");
        assert!(src.contains("handle_call(&id, &params, &load_policy()"), "tools/call 必须每次现读策略（P0-01 回归锁）");
    }

    #[test]
    fn capability_list_same_source_as_tools_list() {
        let mut session = Session::default();
        let pol = load_policy();
        let caps = call_tool("capability_list", &json!({}), &pol, &mut session).unwrap();
        let mut a: Vec<String> = caps["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        let mut b: Vec<String> = crate::control::merge_tools(tool_specs()).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        a.sort();
        b.sort();
        assert_eq!(a, b, "capability_list 与 tools/list 工具集不一致（测评 P2-01 回归锁）");
        assert!(!a.is_empty());
    }
}
