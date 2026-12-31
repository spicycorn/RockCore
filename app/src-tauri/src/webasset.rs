// 内置前端的装载与补货：自定义协议取 web/ 资源；seed 丢了要能自己补回来。

use std::fs;
use std::path::{Path, PathBuf};

use crate::webdeploy::{WEB_CSP, WEB_MANIFEST, clear_dir, copy_dir_all, verify_web_tree, web_integrity_note, web_ready, write_web_manifest};
use crate::evolve::{evolve_env_of};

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

pub(crate) fn mime_of(path: &Path) -> &'static str {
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
pub(crate) fn web_asset(root: &Path, request_path: &str) -> Option<PathBuf> {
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
pub(crate) fn web_response(status: u16, content_type: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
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
pub(crate) const WEB_SCHEME: &str = "rockcore";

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
pub(crate) fn web_root_of(app: &tauri::AppHandle) -> PathBuf {
    PathBuf::from(evolve_env_of(app).web_dir)
}

/// 热更前端的入口 URL；`web/` 不可用且播种也失败时返回 None → 调用方回退内置 dist
pub(crate) fn resolve_web_url(app: &tauri::AppHandle) -> Option<String> {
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
