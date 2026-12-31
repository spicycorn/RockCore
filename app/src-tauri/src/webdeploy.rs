// web/ 的替换与自校验：清单必须记 appVersion，缺了它升级后旧 web/ 会静默遮住新内置 dist。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::Manager;
use crate::paths::{dir_writable};

pub(crate) const WEB_CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self' blob:; connect-src 'self' https: http:";

/// 软件根目录（exe 同目录可写则用它；否则应用配置目录；都没有就当前目录）——与数据库位置同一口径。
pub(crate) fn app_base_dir(app: &tauri::AppHandle) -> PathBuf {
    let appdata = app.path().app_config_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    exe_dir
        .filter(|d| dir_writable(d))
        .or(appdata)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub(crate) fn web_ready(dir: &Path) -> bool {
    dir.join("index.html").is_file() && dir.join("assets").is_dir()
}

/// 完整性自证的清单文件名（放在 `web/` 里，与被校验文件同级）
pub(crate) const WEB_MANIFEST: &str = "web-manifest.json";

/// 单个文件的 SHA-256（十六进制小写）；读不到返回 None
fn sha256_of_file(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let bytes = fs::read(path).ok()?;
    let mut h = Sha256::new();
    h.update(&bytes);
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// 递归收集相对路径（以 `/` 分隔，跨平台一致）；清单自身不参与自证
fn walk_web_files(root: &Path, prefix: &str, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
        if p.is_dir() {
            walk_web_files(&p, &rel, out);
        } else if p.is_file() && rel != WEB_MANIFEST {
            out.push(rel);
        }
    }
}

/// 为 `root` 当场生成清单。播种 / 上线 / 回滚成功后立刻调用——**清单与被校验的内容同源同时产生**，
/// 否则"自证"会变成校验一份来自别处的旧账。
pub(crate) fn write_web_manifest(root: &Path, app_version: &str) -> Result<(), String> {
    let mut rels = Vec::new();
    walk_web_files(root, "", &mut rels);
    rels.sort();
    let mut map = serde_json::Map::new();
    for rel in &rels {
        let hex = sha256_of_file(&root.join(rel)).ok_or_else(|| format!("生成清单时读不到文件：{rel}"))?;
        map.insert(rel.clone(), serde_json::Value::String(hex));
    }
    // appVersion 是"这份前端属于哪个程序版本"的凭据：没有它，升级后旧的 web/ 会永远遮住新内置 dist，
    // 而且一切看起来正常（清单哈希自洽 → 自证通过）。见 resolve_web_url 的版本对齐分支。
    let doc = serde_json::json!({
        "algorithm": "sha256",
        "appVersion": app_version,
        "count": rels.len(),
        "files": map
    });
    let body = serde_json::to_vec_pretty(&doc).map_err(|e| format!("清单序列化失败：{e}"))?;
    fs::write(root.join(WEB_MANIFEST), body).map_err(|e| format!("写清单失败：{e}"))
}

/// 加载前自证（fail closed）：清单必须存在，且**双向**对得上——
/// 清单里的每个文件都读得到且哈希一致；磁盘上也不许有清单没记的文件。
/// 注意这不是防篡改（能写这个目录的人也能改清单），而是防"无声不一致"：
/// 半截热更、误删、被换掉的文件都会在这里被拒，并退回内置 dist。
pub(crate) fn verify_web_tree(root: &Path) -> Result<(), String> {
    let text = fs::read_to_string(root.join(WEB_MANIFEST))
        .map_err(|_| "缺少 web-manifest.json，无法自证前端完整性".to_string())?;
    let doc: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("web-manifest.json 解析失败：{e}"))?;
    let map = doc
        .get("files")
        .and_then(|f| f.as_object())
        .ok_or_else(|| "清单缺少 files 字段".to_string())?;
    let mut listed: Vec<String> = map.keys().cloned().collect();
    listed.sort();
    for rel in &listed {
        let got = sha256_of_file(&root.join(rel)).ok_or_else(|| format!("清单登记的文件读不到：{rel}"))?;
        if map[rel.as_str()].as_str() != Some(got.as_str()) {
            return Err(format!("哈希不符：{rel}"));
        }
    }
    let mut on_disk = Vec::new();
    walk_web_files(root, "", &mut on_disk);
    if on_disk.len() != listed.len() {
        let extra: Vec<&String> = on_disk.iter().filter(|p| !listed.iter().any(|l| l == *p)).collect();
        return Err(format!(
            "存在清单未登记的文件（共 {} 个，示例：{}）",
            extra.len(),
            extra.iter().next().map(|s| s.as_str()).unwrap_or("-")
        ));
    }
    Ok(())
}

/// 完整性判定结果落盘，方便装机后一眼看出"这次到底加载的是磁盘那份还是内置那份、为什么"
pub(crate) fn web_integrity_note(app: &tauri::AppHandle, line: &str) {
    let dir = app_base_dir(app).join("logs");
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("web-integrity.log"))
    {
        use std::io::Write;
        let _ = writeln!(f, "{line}");
    }
}

pub(crate) fn clear_dir(dir: &Path) -> Result<(), String> {
    if dir.is_dir() {
        fs::remove_dir_all(dir).map_err(|e| format!("清理目录失败（{}）：{e}", dir.display()))?;
    }
    Ok(())
}

/// 递归复制目录；返回复制出去的字节数（列备份清单与自进化面板用）
pub(crate) fn copy_dir_all(src: &Path, dst: &Path) -> Result<u64, String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败（{}）：{e}", dst.display()))?;
    let mut bytes: u64 = 0;
    let entries = fs::read_dir(src).map_err(|e| format!("读目录失败（{}）：{e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读目录项失败：{e}"))?;
        let ty = entry.file_type().map_err(|e| format!("读文件类型失败：{e}"))?;
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            bytes += copy_dir_all(&entry.path(), &to)?;
        } else if ty.is_file() {
            let n = fs::copy(entry.path(), &to)
                .map_err(|e| format!("复制文件失败（{}）：{e}", entry.path().display()))?;
            bytes += n;
        }
    }
    Ok(bytes)
}

pub(crate) fn sanitize_web_id(id: &str) -> Option<&str> {
    if id.is_empty() || id.len() > 40 {
        return None;
    }
    if id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(id)
    } else {
        None
    }
}
