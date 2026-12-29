//! 内部回环桥：让外部 MCP 进程能把「控制软件」类调用交给**正在运行的 GUI 前端**执行。
//!
//! 为什么要有它：控制类动作的真实实现都在前端（store action / lib 函数）。如果在 Rust 里
//! 重写一遍导入、重算、导出，就会出现第二套口径——那正是最危险的漂移。
//!
//! 安全边界（不许放宽）：
//! 1. 只绑定 `127.0.0.1`，端口由系统随机分配，绝不监听 0.0.0.0、绝不跨机；
//! 2. 每个连接第一帧必须带上令牌；令牌是每次启动随机生成，只写进当前用户数据目录的文件；
//! 3. 调用有超时；前端没接/超时都返回结构化错误，绝不让调用方永久挂起；
//! 4. 退出时删除端口文件；MCP 侧发现 pid 不存活即视为控制类不可用（E_APP_NOT_RUNNING）。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const BRIDGE_EVENT: &str = "mcp:invoke";
const TIMEOUT: Duration = Duration::from_secs(120);

type Pending = Mutex<HashMap<u64, Sender<Value>>>;
static PENDING: OnceLock<Pending> = OnceLock::new();
static PORT_FILE: OnceLock<std::path::PathBuf> = OnceLock::new();

fn pending() -> &'static Pending {
    PENDING.get_or_init(|| Pending::new(HashMap::new()))
}

/// 端口文件位置（与 access.rs / mcp.rs 的数据目录口径一致）
fn port_file() -> std::path::PathBuf {
    if let Some(p) = PORT_FILE.get() {
        return p.clone();
    }
    // 口径唯一真源在 data.rs（ROCKCORE_DATA_DIR → 安装目录 → AppData 兜底）
    let dir = crate::data::data_root();
    let p = dir.join("mcp-bridge.json");
    let _ = PORT_FILE.set(p.clone());
    p
}

fn random_token() -> String {
    // 不需要密码学强度到那个级别，但也别用可预测的值：混合时间、地址与两次读取
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let a = &t as *const _ as usize;
    let mut s = format!("{:x}{:x}{:x}", t, a, rand_probe());
    if s.len() < 24 {
        s.push_str(&"0".repeat(24 - s.len()));
    }
    s
}

fn rand_probe() -> u128 {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    // 用纳秒小数部分再搅一次，避免同秒启动时碰撞
    (d.subsec_nanos() as u128) ^ ((d.subsec_micros() as u128) << 16) ^ (d.subsec_millis() as u128).wrapping_mul(0x9e3779b9)
}

/// 非阻塞地把一行写进对端（带轮询超时，避免半连接把 GUI 线程挂住）
fn write_line(stream: &mut TcpStream, v: &Value) -> Result<(), String> {
    let bytes = format!("{}\n", v);
    let mut off = 0;
    let deadline = Instant::now() + TIMEOUT;
    while off < bytes.len() {
        match stream.write(&bytes.as_bytes()[off..]) {
            Ok(n) => off += n,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return Err("对端写入超时".into());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(e) => return Err(format!("写入失败：{e}")),
        }
    }
    Ok(())
}

fn handle_conn(mut stream: TcpStream, token: String, app: tauri::AppHandle) {
    let _ = stream.set_nonblocking(true);
    let first = match read_frame_line(&mut stream, Duration::from_secs(10)) {
        Ok(Some(s)) => s,
        Ok(None) => return,
        Err(m) => {
            let _ = write_line(&mut stream, &json!({ "ok": false, "error": { "code": "E_BRIDGE_FRAME", "message": m } }));
            return;
        }
    };
    let first: Value = match serde_json::from_str(first.trim()) {
        Ok(v) => v,
        Err(_) => return,
    };
    if first.get("token").and_then(|t| t.as_str()) != Some(token.as_str()) {
        let _ = write_line(
            &mut stream,
            &json!({"ok": false, "error": {"code": "E_BRIDGE_AUTH", "message": "令牌不匹配"}}),
        );
        return;
    }
    loop {
        let line = match read_frame_line(&mut stream, TIMEOUT) {
            Ok(Some(s)) => s,
            Ok(None) => break,
            Err(m) => {
                let _ = write_line(
                    &mut stream,
                    &json!({ "id": 0, "ok": false, "error": { "code": "E_BRIDGE_FRAME", "message": m } }),
                );
                break;
            }
        };
        let req: Value = match serde_json::from_str(line.trim()) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let id = req.get("id").and_then(|i| i.as_u64()).unwrap_or(0);
        let tool = req.get("tool").and_then(|t| t.as_str()).unwrap_or("").to_string();
        let args = req.get("args").cloned().unwrap_or_else(|| json!({}));
        let (tx, rx) = channel::<Value>();
        if let Ok(mut m) = pending().lock() {
            m.insert(id, tx);
        }
        // 广播给前端（前端只挂一个监听，注册表在 mcpOps.ts）
        let _ = app.emit(
            BRIDGE_EVENT,
            json!({ "id": id, "tool": tool, "args": args }),
        );
        let reply = match rx.recv_timeout(TIMEOUT) {
            Ok(v) => v,
            Err(_) => json!({
                "ok": false,
                "error": {
                    "code": "E_FRONTEND_TIMEOUT",
                    "message": "界面没有在规定时间内回应（可能正忙或该工具未注册）"
                }
            }),
        };
        if let Ok(mut m) = pending().lock() {
            m.remove(&id);
        }
        let mut out = reply;
        if let Some(obj) = out.as_object_mut() {
            obj.insert("id".into(), json!(id));
        }
        if write_line(&mut stream, &out).is_err() {
            break;
        }
    }
}

/// 读一行帧：按字节累积到换行再整体按 UTF-8 解码。
/// 绝不能逐字节 `as char`——多字节中文会被拆坏（测评 P0-02 的根因）。
/// Ok(None)＝对端关闭；Err＝超时或非 UTF-8。
fn read_frame_line(stream: &mut TcpStream, timeout: Duration) -> Result<Option<String>, String> {
    let deadline = Instant::now() + timeout;
    let mut buf: Vec<u8> = Vec::new();
    let mut tmp = [0u8; 1];
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => return Ok(None),
            Ok(_) => {
                buf.push(tmp[0]);
                if tmp[0] == b'\n' {
                    return match String::from_utf8(buf) {
                        Ok(s) => Ok(Some(s)),
                        Err(e) => Err(format!(
                            "帧不是合法 UTF-8（{} 字节，第 {} 字节起非法）",
                            e.as_bytes().len(),
                            e.utf8_error().valid_up_to()
                        )),
                    };
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return Err("读对端超时".into());
                }
                std::thread::sleep(Duration::from_millis(3));
            }
            Err(_) => return Ok(None),
        }
    }
}

use std::io::Read;
use tauri::Emitter;

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    // 返回一个已连好的 (server_side, client_side)
    fn tcp_pair() -> (TcpStream, TcpStream) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let client = TcpStream::connect(addr).unwrap();
        let (server, _) = l.accept().unwrap();
        let _ = server.set_nonblocking(true); // 与 handle_conn 的真实路径一致
        (server, client)
    }

    #[test]
    fn chinese_frame_survives_roundtrip() {
        let (mut server, mut client) = tcp_pair();
        std::thread::spawn(move || {
            client.write_all("{\"args\":{\"name\":\"测试项目※（全角）\"}}\n".as_bytes()).unwrap();
        });
        let got = read_frame_line(&mut server, Duration::from_secs(2)).unwrap().unwrap();
        let v: serde_json::Value = serde_json::from_str(got.trim()).unwrap();
        assert_eq!(v["args"]["name"].as_str().unwrap(), "测试项目※（全角）");
    }

    #[test]
    fn multi_byte_char_split_across_tcp_reads_is_fine() {
        let (mut server, mut client) = tcp_pair();
        std::thread::spawn(move || {
            let bytes = "{\"a\":\"中文\"}\n".as_bytes();
            let cut = 9; // 刻意从「中」的三字节中间断开
            client.write_all(&bytes[..cut]).unwrap();
            std::thread::sleep(Duration::from_millis(40));
            client.write_all(&bytes[cut..]).unwrap();
        });
        let got = read_frame_line(&mut server, Duration::from_secs(2)).unwrap().unwrap();
        assert!(got.contains("中文"));
    }

    #[test]
    fn invalid_utf8_frame_is_structured_error_not_mojibake() {
        let (mut server, mut client) = tcp_pair();
        std::thread::spawn(move || {
            client.write_all(&[0x7B, 0xFF, 0xFE, 0x7D, b'\n']).unwrap();
        });
        let err = read_frame_line(&mut server, Duration::from_secs(2)).unwrap_err();
        assert!(err.contains("UTF-8"), "实际：{err}");
    }

    #[test]
    fn half_frame_without_newline_times_out() {
        let (mut server, mut client) = tcp_pair();
        std::thread::spawn(move || {
            client.write_all(b"{\"unclosed").unwrap();
            // 不发送换行并保活，逼 server 端走超时分支
            std::thread::sleep(Duration::from_millis(900));
        });
        let err = read_frame_line(&mut server, Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("超时"), "实际：{err}");
    }
}

/// 启动回环桥。只应被 GUI 启动时调用一次。
pub fn start(app: tauri::AppHandle) {
    let listener = match TcpListener::bind(("127.0.0.1", 0)) {
        Ok(l) => l,
        Err(_) => return, // 起不来就不起：控制类会退化成 E_APP_NOT_RUNNING，不能让软件因此起不来
    };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let token = random_token();
    let file = port_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(
        &file,
        json!({ "port": port, "token": token, "pid": std::process::id() }).to_string(),
    );
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(s) => {
                    let _ = s.set_nonblocking(true);
                    let tk = token.clone();
                    let app2 = app.clone();
                    std::thread::spawn(move || handle_conn(s, tk, app2));
                }
                Err(_) => break,
            }
        }
    });
}

/// 前端把执行结果交回来（由 mcpOps.ts 调这个命令）
#[tauri::command]
pub fn mcp_resolve(id: u64, ok: bool, result: Value, error: Value) -> bool {
    let payload = if ok {
        json!({ "ok": true, "result": result })
    } else {
        json!({ "ok": false, "error": error })
    };
    if let Ok(mut m) = pending().lock() {
        if let Some(tx) = m.remove(&id) {
            return tx.send(payload).is_ok();
        }
    }
    false
}

/// 供界面/自检读取：桥是否在跑（不发网络包，只看端口文件与 pid）
#[tauri::command]
pub fn bridge_status() -> Value {
    let file = port_file();
    if !file.exists() {
        return json!({ "running": false, "reason": "端口文件不存在" });
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap_or_default()).unwrap_or(json!({}));
    json!({
        "running": true,
        "host": "127.0.0.1",
        "port": v.get("port"),
        "pid": v.get("pid"),
        "file": file.display().to_string()
    })
}
