//! MCP 审计的读取入口：设置页「AI 做过什么」那张表。
//!
//! 这里**没有权限档**：AI 能做的只有两类——读数据、改数据。判定口径（阈值、判级表、
//! F.0.2 定名规则）在工具表里压根没有写入口，改软件的工具整条退出了，
//! 所以「提权」没有对象，也就没有人需要在这里改档。
//! 唯一的硬前置写在 `control.rs`：会改数据的工具必须先在本次会话里成功备份过。
//!
//! 审计只追加：写它的是 `mcp.rs`，这里只读尾部若干行。

use serde_json::{json, Value};

#[tauri::command]
pub fn audit_tail(lines: u32) -> Value {
    let path = crate::data::data_root().join("mcp-audit.jsonl");
    if !path.exists() {
        return json!({ "path": path.display().to_string(), "items": [] });
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return json!({ "path": path.display().to_string(), "items": [] });
    };
    // 取尾部 n 行原始记录，跳过解析不了的坏行，再倒回时间正序
    // （Lines 不是精确长度迭代器，不能连着两次 rev，所以这里显式 reverse）
    let mut items: Vec<Value> = Vec::new();
    for line in text.lines().rev().take(lines as usize) {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        items.push(json!({
            "at": v.get("at"),
            "tool": v.get("tool"),
            "outcome": v.get("outcome"),
            "ms": v.get("ms")
        }));
    }
    items.reverse();
    json!({ "path": path.display().to_string(), "items": items })
}
