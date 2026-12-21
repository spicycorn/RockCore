//! MCP 侧的「控制软件」转发：把控制类调用送到正在运行的 GUI 前端的回环桥去执行。
//!
//! 设计要点（别改坏）：
//! - 控制类工具的**清单由前端注册表提供**（`__list__`），不在 Rust 里再抄一份名字，
//!   否则两边会漂；软件没运行时 tools/list 就只列数据类工具，直接调用控制类会得到
//!   `E_APP_NOT_RUNNING` 而不是挂住或假成功。
//! - 权限档与备份前置在这里按前端声明的 `requiredMode` / `requiresBackup` **在服务端**把关，
//!   前端返回什么都不作数（前端可以被改，服务端判定不能信它）。

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static CACHE: OnceLock<Mutex<Option<Vec<Value>>>> = OnceLock::new();

fn rank(mode: &str) -> u8 {
    match mode {
        "read" => 0,
        "data" => 1,
        "code" => 2,
        _ => 9,
    }
}

fn port_file() -> Option<std::path::PathBuf> {
    let dir = if let Ok(p) = std::env::var("ROCKCORE_DATA_DIR") {
        std::path::PathBuf::from(p)
    } else if let Ok(appdata) = std::env::var("APPDATA") {
        std::path::PathBuf::from(appdata).join("com.rockcore.desktop")
    } else {
        return None;
    };
    Some(dir.join("mcp-bridge.json"))
}

/// 连一次桥：成功返回 (socket, token)。连不上就 None（＝软件没在跑，或端口文件过期）。
fn connect() -> Option<(TcpStream, String)> {
    let file = port_file()?;
    let text = std::fs::read_to_string(&file).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let port = v.get("port")?.as_u64()? as u16;
    let token = v.get("token")?.as_str()?.to_string();
    let mut stream = TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port).parse().ok()?,
        Duration::from_millis(600),
    )
    .ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(130)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let hello = json!({ "token": token }).to_string();
    if stream.write_all(format!("{}\n", hello).as_bytes()).is_err() {
        return None;
    }
    Some((stream, token))
}

/// 一次请求一帧、一答一帧。返回 None 表示桥不可用。
fn rpc(tool: &str, args: &Value) -> Option<Value> {
    let (mut stream, _token) = connect()?;
    let frame = json!({ "id": 1, "tool": tool, "args": args }).to_string();
    if stream.write_all(format!("{}\n", frame).as_bytes()).is_err() {
        return None;
    }
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.contains(&b'\n') {
                    break;
                }
            }
            Err(_) => return None,
        }
    }
    let line = String::from_utf8_lossy(&buf).lines().next().unwrap_or("").to_string();
    serde_json::from_str(&line).ok()
}

/// 前端注册表里的控制类工具清单（同一次进程内缓存一次，避免 tools/list 反复往返）
fn registry() -> Vec<Value> {
    if let Ok(g) = CACHE.get_or_init(|| Mutex::new(None)).lock() {
        if let Some(list) = g.as_ref() {
            return list.clone();
        }
    }
    let got = rpc("__list__", &json!({}))
        .and_then(|v| v.get("result").and_then(|r| r.as_array().cloned()))
        .unwrap_or_default();
    if !got.is_empty() {
        if let Ok(mut g) = CACHE.get_or_init(|| Mutex::new(None)).lock() {
            *g = Some(got.clone());
        }
    }
    got
}

/// 合并进 tools/list：控制类工具标注「需要软件在运行」（tool_specs 给的是 Vec，这里就收 Vec）
pub fn merge_tools(base: Vec<Value>) -> Vec<Value> {
    let mut tools = base;
    for spec in registry() {
        let mut s = spec.clone();
        if let Some(obj) = s.as_object_mut() {
            let desc = obj.get("description").and_then(|d| d.as_str()).unwrap_or("").to_string();
            obj.insert(
                "description".into(),
                json!(format!("{}（需要 RockCore 正在运行；由界面真实动作执行）", desc)),
            );
        }
        tools.push(s);
    }
    tools
}

/// 由 mcp.rs 直连 SQLite 实现的工具，**永不转发**到前端。
/// 前端注册表里若出现同名，视为注册表写错并忽略，避免把只读查询误路由到界面。
const DATA_TOOLS: [&str; 12] = [
    "capability_list",
    "mode_get",
    "version_get",
    "db_health",
    "logs_read",
    "project_list",
    "project_get",
    "borehole_list",
    "segments_get",
    "stats_get",
    "backup_now",
    "segment_update",
];

fn is_data_tool(name: &str) -> bool {
    DATA_TOOLS.contains(&name)
}

fn lookup(name: &str) -> Option<Value> {
    if is_data_tool(name) {
        return None;
    }
    registry().into_iter().find(|t| t.get("name").and_then(|n| n.as_str()) == Some(name))
}

/// 数据类工具名（这些绝不转发）。由调用方给出的已知集合判断，这里保守取反：
/// 只要前端注册表里有同名条目，就当成控制类。
pub fn try_forward(name: &str, args: &Value, mode: &str, backup_ok: bool) -> Option<Result<Value, String>> {
    // 数据类工具由 mcp.rs 直连 SQLite 处理，这里必须**先**放行，绝不能进入下面的兜底分支
    // （真实翻过一次：兜底分支把 version_get 也报成了 E_APP_NOT_RUNNING）。
    if is_data_tool(name) {
        return None;
    }
    let spec = match lookup(name) {
        Some(s) => s,
        None => {
            // 数据类工具已在 mcp.rs 里处理过，走到这里说明它不是内置只读工具。
            // 控制类清单只有软件在运行时才拿得到，所以先探桥再定性：
            // 连不上＝控制类不可用（E_APP_NOT_RUNNING），连得上但清单里没有＝名字写错（E_UNKNOWN_CONTROL）。
            // 绝不能悄悄 fallthrough 成"未知工具"，那样 agent 会以为是拼写问题而反复重试。
            return Some(Err(if registry().is_empty() {
                format!(
                    "E_APP_NOT_RUNNING｜`{name}` 不是内置只读工具。控制类工具需要 RockCore 正在运行（界面开着）才能列出并执行；只想查数据可用只读工具，无需开界面。"
                )
            } else {
                format!("E_UNKNOWN_CONTROL｜`{name}` 不在前端注册表里；用 tools/list 可看到当前可用的控制类工具。")
            }));
        }
    };
    let need = spec.get("requiredMode").and_then(|m| m.as_str()).unwrap_or("data");
    if rank(mode) < rank(need) {
        return Some(Err(format!(
            "E_MODE｜`{name}` 需要 {} 档，当前是 {} 档。权限档只能由人在软件「设置 → 接入 AI」里改，AI 无法自行提权。",
            need, mode
        )));
    }
    let wants_backup = spec.get("requiresBackup").and_then(|b| b.as_bool()).unwrap_or(false);
    if wants_backup && !backup_ok {
        return Some(Err(
            "E_BACKUP_REQUIRED｜该动作会改数据，请先调用 backup_now（本次会话内有效）。".into(),
        ));
    }
    match rpc(name, args) {
        Some(v) if v.get("ok").and_then(|b| b.as_bool()) == Some(true) => {
            Some(Ok(v.get("result").cloned().unwrap_or_else(|| json!({ "ok": true }))))
        }
        Some(v) => {
            let err = v.get("error").cloned().unwrap_or_else(|| json!({ "code": "E_FRONTEND", "message": "前端返回失败" }));
            Some(Err(format!(
                "{}｜{}",
                err.get("code").and_then(|c| c.as_str()).unwrap_or("E_FRONTEND"),
                err.get("message").and_then(|m| m.as_str()).unwrap_or("前端执行失败")
            )))
        }
        None => Some(Err(format!(
            "E_APP_NOT_RUNNING｜`{name}` 是控制软件的动作，需要 RockCore 正在运行（界面开着）。若只想查数据，用只读工具即可，无需启动界面。"
        ))),
    }
}

// ────────────────────── 回归测试 ──────────────────────
// 这两条钉住真实翻过的车：兜底分支曾把只读工具 version_get 也报成 E_APP_NOT_RUNNING。
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_tools_are_never_forwarded() {
        for n in ["version_get", "segments_get", "backup_now", "mode_get"] {
            assert!(
                try_forward(n, &json!({}), "data", true).is_none(),
                "`{n}` 是数据类工具，绝不该被转发或报错"
            );
        }
    }

    #[test]
    fn unknown_name_without_bridge_reports_app_not_running() {
        std::env::set_var("ROCKCORE_DATA_DIR", "C:/projects/RockCore/.build/tmp/control-unit-empty");
        match try_forward("ui_state", &json!({}), "data", true) {
            Some(Err(m)) => assert!(m.contains("E_APP_NOT_RUNNING"), "实际：{m}"),
            other => panic!("桥不存在时应返回 E_APP_NOT_RUNNING，实际：{other:?}"),
        }
    }
}
