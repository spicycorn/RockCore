//! 「接入 AI」设置块的后端：检测本机 MCP 客户端、安全写入我们的 server 条目（写前必备份、可撤销）、
//! 起一次真实 MCP 进程做接入自检、以及权限档与审计的读写。
//!
//! 安全线（别改坏）：
//! 1. **写任何外部配置文件之前必须先备份**，备份失败就直接返回错误、绝不写入；
//! 2. 只对**已检测到且形态可预期**的 JSON 配置做 upsert，且只动 `rockcore` 这一个键，其他条目原样保留；
//! 3. 形态不是 JSON 的（goose 的 YAML、DSH 自有格式）**一律不自动写**，只回「需要手动配置」；
//! 4. 写文件走「同目录临时文件 + rename」，rename 失败立刻用备份还原，不留半截配置。

use serde_json::{json, Map, Value};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub const SERVER_KEY: &str = "rockcore";

#[derive(Clone, serde::Serialize)]
pub struct ClientInfo {
    pub id: String,
    pub name: String,
    pub found: bool,
    pub path: String,
    /// 配置里是否已经有 rockcore 条目
    pub installed: bool,
    /// 我们能不能安全地自动写（JSON 形态才行）
    pub auto_writable: bool,
    /// 不能自动写时给用户的说明
    pub note: String,
}

#[derive(serde::Serialize)]
pub struct InstallReport {
    pub ok: bool,
    pub path: String,
    pub backupPath: String,
    pub message: String,
}

#[derive(serde::Serialize)]
pub struct SelfTest {
    pub ok: bool,
    pub tool_count: usize,
    pub mode: String,
    pub error: String,
    pub elapsed_ms: u128,
}

/// 各家客户端的配置文件位置。路径全用环境变量拼，缺失就不认为存在。
fn candidates() -> Vec<ClientInfo> {
    let appdata = std::env::var("APPDATA").ok().map(PathBuf::from);
    let home = std::env::var("USERPROFILE")
        .ok()
        .map(PathBuf::from)
        .or_else(|| std::env::var("HOME").ok().map(PathBuf::from));
    let mut out: Vec<(ClientInfo, Option<PathBuf>)> = Vec::new();

    let mut push = |id: &str, name: &str, path: Option<PathBuf>, auto: bool, note: &str| {
        let found = path.as_ref().map(|p| p.exists()).unwrap_or(false);
        let installed = path
            .as_ref()
            .map(|p| config_has_server(p))
            .unwrap_or(false);
        out.push((
            ClientInfo {
                id: id.into(),
                name: name.into(),
                found,
                path: path.as_ref().map(|p| p.display().to_string()).unwrap_or_default(),
                installed,
                auto_writable: auto && found,
                note: note.into(),
            },
            if auto { path } else { None },
        ));
    };

    push(
        "claude",
        "Claude 桌面版",
        appdata.as_ref().map(|d| d.join("Claude").join("claude_desktop_config.json")),
        true,
        "",
    );
    push(
        "cursor",
        "Cursor",
        home.as_ref().map(|d| d.join(".cursor").join("mcp.json")),
        true,
        "",
    );
    push(
        "opencode",
        "opencode",
        home.as_ref()
            .map(|d| d.join(".config").join("opencode").join("opencode.json")),
        true,
        "",
    );
    push(
        "goose",
        "goose",
        appdata.as_ref().map(|d| d.join("goose").join("config.yaml")),
        false,
        "goose 的配置是 YAML，为避免写坏你的文件，软件不自动改；请按 docs/MCP对接说明.md 手动加一段。",
    );
    push(
        "dsh",
        "DSH（DeepSeek Harness）",
        home.as_ref().map(|d| d.join(".dsh").join("mcp.json")),
        false,
        "DSH 的 MCP 请在它的设置里添加：命令填软件目录下的 rockcore.exe，参数填 mcp --stdio。",
    );

    out.into_iter().map(|(c, _)| c).collect()
}

fn config_has_server(path: &PathBuf) -> bool {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return false,
    };
    let v: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return false,
    };
    get_server_map(&v).map(|m| m.contains_key(SERVER_KEY)).unwrap_or(false)
}

/// 各家 JSON 形态不同：Claude / Cursor 用 `mcpServers`，opencode 用 `mcp.servers`。
fn get_server_map(v: &Value) -> Option<&Map<String, Value>> {
    if let Some(m) = v.get("mcpServers").and_then(|x| x.as_object()) {
        return Some(m);
    }
    v.get("mcp")?.get("servers")?.as_object()
}

fn server_entry() -> Value {
    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "rockcore.exe".to_string());
    // opencode 形态是 {type:"local", command:[...]}，Claude/Cursor 是 {command, args}
    json!({
        "command": exe,
        "args": ["mcp", "--stdio"]
    })
}

fn server_entry_for(id: &str) -> Value {
    if id == "opencode" {
        let exe = std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|_| "rockcore.exe".to_string());
        return json!({ "type": "local", "command": [exe, "mcp", "--stdio"] });
    }
    server_entry()
}

fn upsert(mut v: Value, id: &str) -> Result<Value, String> {
    let obj = v.as_object_mut().ok_or_else(|| "配置文件根节点不是对象，拒绝写入".to_string())?;
    let entry = server_entry_for(id);
    if let Some(m) = obj.get_mut("mcpServers").and_then(|x| x.as_object_mut()) {
        m.insert(SERVER_KEY.into(), entry);
        return Ok(v);
    }
    let mcp = obj.entry("mcp").or_insert_with(|| json!({}));
    let servers = mcp
        .as_object_mut()
        .ok_or_else(|| "mcp 节点不是对象，拒绝写入".to_string())?
        .entry("servers")
        .or_insert_with(|| json!({}));
    servers
        .as_object_mut()
        .ok_or_else(|| "mcp.servers 节点不是对象，拒绝写入".to_string())?
        .insert(SERVER_KEY.into(), entry);
    Ok(v)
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

fn find_path(id: &str) -> Result<(ClientInfo, PathBuf), String> {
    let cands = candidates();
    let info = cands
        .iter()
        .find(|c| c.id == id)
        .ok_or_else(|| format!("未知客户端：{id}"))?
        .clone();
    let path = PathBuf::from(&info.path);
    if !info.found {
        return Err(format!("没检测到 {} 的配置文件（{}）", info.name, info.path));
    }
    if !info.auto_writable {
        return Err(info.note.clone());
    }
    Ok((info, path))
}

#[tauri::command]
pub fn detect_clients() -> Vec<ClientInfo> {
    candidates()
}

/// 真正的写入流程，单独成函数是为了能被 `cargo test` 直接测（IPC 命令本身只能靠手点，测不到就没证据）。
/// 顺序硬要求：**先备份 → 再 upsert → 再原子写**，任何一步失败都不得继续。
pub fn install_at(path: &PathBuf, id: &str) -> InstallReport {
    let original = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) => return InstallReport { ok: false, path: path.display().to_string(), backupPath: String::new(), message: format!("读配置文件失败：{e}") },
    };
    let parsed: Value = match serde_json::from_str(&original) {
        Ok(v) => v,
        Err(e) => return InstallReport {
            ok: false,
            path: path.display().to_string(),
            backupPath: String::new(),
            message: format!("配置文件不是合法 JSON，为安全起见不改动它：{e}"),
        },
    };
    // ① 先备份——**备份失败就绝不写入**
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let backup = path.with_file_name(format!("{}.rockcore-backup-{}", path.file_name().and_then(|n| n.to_str()).unwrap_or("config"), stamp));
    if let Err(e) = std::fs::write(&backup, &original) {
        return InstallReport { ok: false, path: path.display().to_string(), backupPath: String::new(), message: format!("备份失败，已放弃写入：{e}") };
    }
    // ② upsert 我们那一条
    let next = match upsert(parsed, &id) {
        Ok(v) => v,
        Err(e) => return InstallReport { ok: false, path: path.display().to_string(), backupPath: backup.display().to_string(), message: e },
    };
    let text = serde_json::to_string_pretty(&next).unwrap_or_default();
    // ③ 原子写；失败立刻还原
    if let Err(e) = write_atomic(&path, &text) {
        let _ = std::fs::write(&path, &original);
        return InstallReport { ok: false, path: path.display().to_string(), backupPath: backup.display().to_string(), message: format!("写入失败，已用备份还原：{e}") };
    }
    InstallReport {
        ok: true,
        path: path.display().to_string(),
        backupPath: backup.display().to_string(),
        message: "已接入。请重启该客户端让它读到新配置。".into(),
    }
}

/// 撤销流程（同上用意：可被 cargo test 直接测）。用最新备份原样还原。
pub fn uninstall_at(path: &PathBuf) -> InstallReport {
    let dir = path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."));
    let stem = format!("{}.rockcore-backup-", path.file_name().and_then(|n| n.to_str()).unwrap_or("config"));
    let mut names: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .map(|n| n.to_string_lossy().starts_with(&stem))
                        .unwrap_or(false)
                })
                .collect()
        })
        .unwrap_or_default();
    names.sort(); // 文件名里带时间戳，字典序即时间序，最后一个是最新备份
    let latest = names;
    let Some(backup) = latest.last() else {
        return InstallReport { ok: false, path: path.display().to_string(), backupPath: String::new(), message: "没有找到备份文件，无法自动还原".into() };
    };
    let original = match std::fs::read_to_string(backup) {
        Ok(t) => t,
        Err(e) => return InstallReport { ok: false, path: path.display().to_string(), backupPath: backup.display().to_string(), message: format!("读备份失败：{e}") },
    };
    if let Err(e) = write_atomic(&path, &original) {
        return InstallReport { ok: false, path: path.display().to_string(), backupPath: backup.display().to_string(), message: format!("还原失败：{e}") };
    }
    InstallReport {
        ok: true,
        path: path.display().to_string(),
        backupPath: backup.display().to_string(),
        message: "已撤销接入，配置还原到最近一次接入前的内容（取的是最新那份备份；若你在此期间手改过配置，改动会被一并退回去）".into(),
    }
}

/// 真的起一个 MCP 进程走一遍 initialize + tools/list，而不是自说自话地报成功。
#[tauri::command]
pub fn mcp_selftest() -> SelfTest {
    let started = std::time::Instant::now();
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return SelfTest { ok: false, tool_count: 0, mode: String::new(), error: format!("找不到自身路径：{e}"), elapsed_ms: 0 },
    };
    let mut child = match Command::new(&exe)
        .args(["mcp", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => return SelfTest { ok: false, tool_count: 0, mode: String::new(), error: format!("启动 MCP 失败：{e}"), elapsed_ms: 0 },
    };
    let mut out = SelfTest { ok: false, tool_count: 0, mode: String::new(), error: String::new(), elapsed_ms: 0 };
    let mut tool_count = 0usize;
    if let (Some(mut si), Some(so)) = (child.stdin.take(), child.stdout.take()) {
        use std::io::BufRead;
        let _ = si.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"settings-selftest\",\"version\":\"1\"}}}\n");
        let _ = si.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}\n");
        let _ = si.flush();
        let mut reader = std::io::BufReader::new(so);
        for _ in 0..8 {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                if v.get("id").and_then(|i| i.as_i64()) == Some(1) {
                    out.mode = String::new();
                }
                if v.get("id").and_then(|i| i.as_i64()) == Some(2) {
                    tool_count = v
                        .pointer("/result/tools")
                        .and_then(|t| t.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0);
                }
            }
            if tool_count > 0 {
                break;
            }
        }
        drop(si);
        let _ = child.kill();
    }
    // 再问一次 mode（同一进程已退出，这里用第二个进程读策略；只读工具，无副作用）
    out.tool_count = tool_count;
    out.ok = tool_count > 0;
    if !out.ok {
        out.error = "连上了但没拿到工具列表，多半是被安全软件拦了启动或版本不匹配".into();
    }
    out.mode = crate::mcp::load_policy().mode;
    out.elapsed_ms = started.elapsed().as_millis();
    out
}

/// 软件数据目录（与 mcp.rs 读策略同口径，但自己实现，避免动 mcp.rs 一行）。
/// 测试时用 `ROCKCORE_DATA_DIR` 或 `APPDATA` 重定向到假 HOME，就不会碰用户真实目录。
fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("ROCKCORE_DATA_DIR") {
        return PathBuf::from(p);
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("com.rockcore.desktop");
    }
    PathBuf::from(".")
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
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let items: Vec<Value> = text
        .lines()
        .rev()
        .take(lines as usize)
        .filter_map(|l| serde_json::from_str(l).ok())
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

// ────────────────────── IPC 包装（界面只调这两个） ──────────────────────

#[tauri::command]
pub fn install_client_config(id: String) -> InstallReport {
    let (_info, path) = match find_path(&id) {
        Ok(v) => v,
        Err(e) => return InstallReport { ok: false, path: String::new(), backupPath: String::new(), message: e },
    };
    install_at(&path, &id)
}

#[tauri::command]
pub fn uninstall_client_config(id: String) -> InstallReport {
    let (_info, path) = match find_path(&id) {
        Ok(v) => v,
        Err(e) => return InstallReport { ok: false, path: String::new(), backupPath: String::new(), message: e },
    };
    uninstall_at(&path)
}

// ────────────────────── 安全线单测 ──────────────────────
// 这三条断言就是「软件敢去改别人家配置文件」的全部理由，改坏了必须在这里红掉。
#[cfg(test)]
mod tests {
    use super::*;

    fn cfg_path(tag: &str) -> PathBuf {
        let dir = PathBuf::from("C:/projects/RockCore/.build/tmp/access-unit");
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join(format!("{tag}.json"));
        let _ = std::fs::remove_file(&p);
        // 清掉上一轮的备份，否则「最新备份」会拿到旧数据
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.filter_map(|x| x.ok()) {
                let n = e.file_name().to_string_lossy().to_string();
                if n.starts_with(&format!("{tag}.rockcore-backup-")) {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        p
    }

    const ORIGINAL: &str = "{\n  \"mcpServers\": {\n    \"other\": { \"command\": \"keep-me\" }\n  }\n}\n";

    #[test]
    fn install_writes_backup_before_touching_config() {
        let p = cfg_path("backup-first");
        std::fs::write(&p, ORIGINAL).unwrap();
        let r = install_at(&p, "claude");
        assert!(r.ok, "接入应成功：{}", r.message);
        assert!(!r.backupPath.is_empty(), "必须报告备份位置");
        let backup = PathBuf::from(&r.backupPath);
        assert!(backup.exists(), "备份文件必须真的存在");
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), ORIGINAL, "备份必须是原文");
    }

    #[test]
    fn install_keeps_other_server_entries() {
        let p = cfg_path("keep-others");
        std::fs::write(&p, ORIGINAL).unwrap();
        let r = install_at(&p, "claude");
        assert!(r.ok, "{}", r.message);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        let servers = v.pointer("/mcpServers").unwrap().as_object().unwrap();
        assert_eq!(servers.get("other").unwrap().get("command").unwrap().as_str().unwrap(), "keep-me", "不能动别人的条目");
        let mine = servers.get("rockcore").expect("必须写入我们的条目");
        assert_eq!(mine.get("args").unwrap().as_array().unwrap().len(), 2);
    }

    #[test]
    fn uninstall_restores_byte_identical_bytes() {
        let p = cfg_path("restore-identical");
        std::fs::write(&p, ORIGINAL).unwrap();
        let r = install_at(&p, "claude");
        assert!(r.ok, "{}", r.message);
        let after_install = std::fs::read_to_string(&p).unwrap();
        assert_ne!(after_install, ORIGINAL, "接入后内容应当变化");
        let u = uninstall_at(&p);
        assert!(u.ok, "撤销应成功：{}", u.message);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), ORIGINAL, "撤销必须逐字节还原");
    }
}
