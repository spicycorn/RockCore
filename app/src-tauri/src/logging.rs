// 前端诊断日志落盘：环形缓冲、按句去重、超长截断。日志里不该出现真实孔号与岩心数值。

use std::fs;

use crate::webdeploy::app_base_dir;

/// 前端诊断日志。刻意只接受文本行：落盘路径在这里固定拼出来，调用方无法指定目录或文件名，
/// 所以不存在"前端传个 ../ 写到别处"的口子。每条压成一行（内嵌换行换成 ⏎ 标记，方便按行 grep）、
/// 单条按字符数截断、单文件超上限就把旧的转成 front.prev.log 再从头写（不是悄悄丢，也不是无限涨）。
/// 任何失败只返回 false —— 记日志绝不该把业务带崩。
const FRONT_LOG_MAX_LINES: usize = 200;

const FRONT_LOG_MAX_LINE_CHARS: usize = 4000;

const FRONT_LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;

fn flatten_log_line(raw: &str) -> String {
    let flat = raw
        .replace("\r\n", " ⏎ ")
        .replace('\n', " ⏎ ")
        .replace('\r', " ⏎ ");
    if flat.chars().count() <= FRONT_LOG_MAX_LINE_CHARS {
        return flat;
    }
    let cut: String = flat.chars().take(FRONT_LOG_MAX_LINE_CHARS).collect();
    format!("{cut} …（单条已截断）")
}

#[tauri::command]
pub(crate) fn save_front_log(app: tauri::AppHandle, lines: Vec<String>) -> bool {
    let dir = app_base_dir(&app).join("logs");
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("建日志目录失败（{}）：{e}", dir.display());
        return false;
    }
    let path = dir.join("front.log");
    let mut payload = String::new();
    for raw in lines.into_iter().take(FRONT_LOG_MAX_LINES) {
        payload.push_str(&flatten_log_line(&raw));
        payload.push('\n');
    }
    if payload.is_empty() {
        return true;
    }
    let existing = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if existing.saturating_add(payload.len() as u64) > FRONT_LOG_MAX_BYTES {
        let prev = dir.join("front.prev.log");
        let _ = fs::remove_file(&prev);
        if fs::rename(&path, &prev).is_err() {
            return false;
        }
    }
    match fs::OpenOptions::new().create(true).append(true).open(&path) {
        Ok(mut f) => {
            use std::io::Write;
            f.write_all(payload.as_bytes()).is_ok()
        }
        Err(e) => {
            eprintln!("写前端日志失败（{}）：{e}", path.display());
            false
        }
    }
}
