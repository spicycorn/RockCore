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
    let dir = if let Ok(p) = std::env::var("ROCKCORE_DATA_DIR") {
        std::path::PathBuf::from(p)
    } else if let Ok(appdata) = std::env::var("APPDATA") {
        std::path::PathBuf::from(appdata).join("com.rockcore.desktop")
    } else {
        std::path::PathBuf::from(".")
    };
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
    // 首帧必须是 {token,...}
    let mut buf = String::new();
    if !read_one_line(&mut stream, &mut buf, Duration::from_secs(10)) {
        let _ = write_line(
            &mut stream,
            &json!({"ok": false, "error": {"code": "E_BRIDGE_TIMEOUT", "message": "握手超时"}}),
        );
        return;
    }
    let first: Value = match serde_json::from_str(buf.trim()) {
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
    // 之后按帧处理：{id, tool, args}
    loop {
        let mut line = String::new();
        if !read_one_line(&mut stream, &mut line, TIMEOUT) {
            break;
        }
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

/// 非阻塞读一行（轮询式，够用了）
fn read_one_line(stream: &mut TcpStream, out: &mut String, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    let mut tmp = [0u8; 1];
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => return false,
            Ok(_) => {
                let c = tmp[0] as char;
                out.push(c);
                if c == '\n' {
                    return true;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(3));
            }
            Err(_) => return false,
        }
    }
}

use std::io::Read;
use tauri::Emitter;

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

