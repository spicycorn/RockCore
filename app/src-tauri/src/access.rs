//! 「接入 AI」设置块的后端（PLAN-my49wqw0 起）：**只剩权限档与审计**。
//!
//! 2026-12-26 用户裁定删掉「自动检测客户端 / 一键写入配置 / 接入自检」三件套：
//! 扫盘检测识别不准本机 AI 智能体，`mcp_selftest` 还会真起一个 MCP 子进程，
//! 实测把设置界面卡住——"帮不懂 MCP 的用户"反而成了最不可靠的路径。
//! 取而代之：界面给说明书式引导（`docs/AI接入说明书.md` 同源），配置由用户亲手贴。
//!
//! 不变的边界：**权限档只能由人在这个界面改**，AI 侧没有任何改档工具；
//! 审计只追加、只供查看。

use serde_json::{json, Value};
use std::path::PathBuf;

/// 软件数据目录：口径唯一真源在 `data.rs`（PLAN-my49wqw0 起不再各处自拼默认路径）。
/// 测试时用 `ROCKCORE_DATA_DIR` 重定向到假目录，就不会碰真实数据根。
fn data_dir() -> PathBuf {
    crate::data::data_root()
}

#[tauri::command]
pub fn policy_get() -> Value {
    let p = crate::mcp::load_policy();
    json!({
        "mode": p.mode,
        "path": p.path.as_ref().map(|x| x.display().to_string()).unwrap_or_else(|| "未找到策略文件（当前按最保守的 read 运行）".into()),
        "note": "权限档只能由你在软件里改；AI 侧没有任何改档的工具"
    })
}

#[tauri::command]
pub fn policy_set(mode: String) -> Result<Value, String> {
    if !matches!(mode.as_str(), "read" | "data" | "code") {
        return Err("无效权限档".into());
    }
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("建目录失败：{e}"))?;
    let path = dir.join("mcp-policy.json");
    // 保留用户手改过的 requireBackup：只有首次或原本没有时才写默认值，
    // 否则每次在界面切档都会把用户自己加的"必须先备份"清单冲掉
    let existing: Option<Value> = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok());
    let require = existing
        .as_ref()
        .and_then(|v| v.get("requireBackup").cloned())
        .unwrap_or_else(|| json!(["import_commit", "segment_update", "batch_apply", "recompute", "export_report"]));
    let mut doc = existing.unwrap_or_else(|| json!({}));
    if let Some(obj) = doc.as_object_mut() {
        obj.insert("mode".into(), json!(mode));
        obj.insert("requireBackup".into(), require);
    }
    let text = serde_json::to_string_pretty(&doc).map_err(|e| format!("序列化失败：{e}"))?;
    write_atomic(&path, &text)?;
    Ok(json!({ "ok": true, "mode": mode, "path": path.display().to_string() }))
}

#[tauri::command]
pub fn audit_tail(lines: u32) -> Value {
    let dir = data_dir();
    let path = dir.join("mcp-audit.jsonl");
    if !path.exists() {
        return json!({ "path": path.display().to_string(), "items": [] });
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return json!({ "path": path.display().to_string(), "items": [] });
    };
    let all: Vec<&str> = text.lines().collect();
    let items: Vec<Value> = all
        .iter()
        .rev()
        .take(lines as usize)
        .filter_map(|l| serde_json::from_str(l).ok())
        .rev()
        .map(|v: Value| {
            json!({
                "at": v.get("at"),
                "tool": v.get("tool"),
                "outcome": v.get("outcome"),
                "ms": v.get("ms"),
                "mode": v.get("mode")
            })
        })
        .collect();
    json!({ "path": path.display().to_string(), "items": items })
}

fn write_atomic(path: &PathBuf, text: &str) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.rockcore-tmp", path.extension().and_then(|e| e.to_str()).unwrap_or("json")));
    std::fs::write(&tmp, text).map_err(|e| format!("写临时文件失败：{e}"))?;
    match std::fs::rename(&tmp, path) {
        Ok(_) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(format!("替换配置失败：{e}"))
        }
    }
}
