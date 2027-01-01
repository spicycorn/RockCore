// 路径与文件能力：数据根解析、读写文件、目录列举。「数据跟随安装目录」的规则只在这一个文件里。

use crate::data::data_root;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

use tauri::Manager;

/// 目录可写探测：写一个探针文件再删除。
pub(crate) fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(".rockcore-write-test");
    match fs::OpenOptions::new().create(true).append(true).open(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 数据库文件位置：**优先软件根目录**（exe 同目录）。NSIS 卸载器只删除安装清单
/// 内的文件，运行期生成的 rockcore.db 不会被卸载删除，升级/重装数据不丢。
/// 软件根目录不可写（如装进 Program Files 且无权限）时退回应用数据目录。
/// 旧版数据库若在应用数据目录而新位置没有，则整体搬迁（含 -wal/-shm 边文件；
/// 跨盘符 rename 失败改复制，并把原文件改名 .db.bak 防止二次打开旧库）。
pub(crate) fn resolve_db_path(app: &tauri::AppHandle) -> PathBuf {
    let appdata = app.path().app_config_dir().ok();
    let dir = app_base_dir();
    if let Some(ad) = &appdata {
        let old = ad.join("rockcore.db");
        let new = dir.join("rockcore.db");
        if dir != *ad && !new.exists() && old.exists() {
            for side in ["", "-wal", "-shm"] {
                let from = PathBuf::from(format!("{}{}", old.display(), side));
                let to = PathBuf::from(format!("{}{}", new.display(), side));
                if !from.exists() {
                    continue;
                }
                if fs::rename(&from, &to).is_err()
                    && fs::copy(&from, &to).is_ok()
                {
                    let mut bak = from.clone();
                    bak.set_extension("db.bak");
                    let _ = fs::rename(&from, &bak);
                }
            }
        }
    }
    dir.join("rockcore.db")
}

/// 软件根目录：日志、备份这类运行期产物都落在这一层。exe 同目录可写就用它，
/// 否则退回 `data_root()`（装机版=安装目录，开发态=%APPDATA%\com.rockcore.desktop）。
/// 数据库位置与它同一口径，所以只有这一处判定。
pub(crate) fn app_base_dir() -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    exe_dir.filter(|d| dir_writable(d)).unwrap_or_else(data_root)
}

/// 读取任意路径的字节（前端已通过系统文件对话框取得用户明确选择的路径）。
#[tauri::command]
pub(crate) fn read_file_bytes(path: PathBuf) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))
}

/// 写入字节到任意路径（前端已通过系统另存为对话框取得用户明确选择的路径）。
#[tauri::command]
pub(crate) fn write_file_bytes(path: PathBuf, bytes: Vec<u8>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    fs::write(&path, bytes).map_err(|e| format!("写入文件失败：{e}"))
}

/// 读取随安装包附带的导入模板（打包资源目录）。
#[tauri::command]
pub(crate) fn bundled_template(app: tauri::AppHandle) -> Result<Vec<u8>, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("定位资源目录失败：{e}"))?;
    let file = dir.join("resources").join("岩心回次统计导入模板.xlsx");
    fs::read(&file).map_err(|e| format!("读取内置模板失败：{e}"))
}

/// 随包 DSH 插件包的真实落点与在场文件数：接入页要显示它、并让人一键定位。
/// 路径只能由 Tauri 自己解析（装机后是 `<安装目录>\resources\mcp-dsh-bundle`，开发态另有其位），
/// 前端不许照着 exe 位置猜。README 在场即算就绪（它是那三步的载体）。
#[tauri::command]
pub(crate) fn dsh_bundle_status(app: tauri::AppHandle) -> Result<Value, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("定位资源目录失败：{e}"))?
        .join("resources")
        .join("mcp-dsh-bundle");
    let mut files: Vec<String> = match fs::read_dir(&dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect(),
        Err(_) => Vec::new(),
    };
    files.sort();
    Ok(json!({
        "dir": dir.display().to_string(),
        "readme": dir.join("README.md").display().to_string(),
        "files": files,
        "ready": files.iter().any(|f| f == "README.md") && files.iter().any(|f| f == "cordis.patch.yml"),
    }))
}

/// 一个文件的只读信息（批量挂附件时用来列目录；不读内容，字节仍由前端按需 read_file_bytes）
#[derive(serde::Serialize)]
pub(crate) struct FileEntry {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) size: u64,
    /// 修改时间（unix 毫秒）；取不到记 0。批量挂接用它做「预览后目录没变」校验（重测 R-08）
    pub(crate) mtime_ms: i64,
}

/// 列目录结果。truncated 明确告诉界面"还有没列出来的"，绝不静默丢文件。
#[derive(serde::Serialize)]
pub(crate) struct DirListing {
    pub(crate) files: Vec<FileEntry>,
    pub(crate) truncated: bool,
}

/// 只读列出一个目录里的文件（递归可限深度）。给"把整个文件夹拖进来批量挂附件"用：
/// WebView 的拖拽事件给不了文件夹内容，必须由 Rust 侧枚举。
///
/// 递归深度与文件条数由**前端传入**（是设置项，不在 Rust 里写死业务上限）；
/// 这里只做防失控的下限保护：深度最多 16 层、max_files<=0 表示不限条数。
/// 不跟随符号链接目录（避免环），无权限的子目录直接跳过而不中断整次枚举。
#[tauri::command]
pub(crate) fn list_files_in_dir(dir: PathBuf, max_depth: i64, max_files: i64) -> Result<DirListing, String> {
    // 不存在与不可读要分开报：前端备份列表把「默认目录还不存在」映射为空清单（重测 R-06），
    // 权限问题绝不能被当成「没有备份」吞掉
    if !dir.exists() {
        return Err(format!("目录不存在：{}", dir.display()));
    }
    if !dir.is_dir() {
        return Err(format!("这不是一个目录：{}", dir.display()));
    }
    let depth = max_depth.clamp(0, 16);
    let cap: usize = if max_files <= 0 { usize::MAX } else { max_files as usize };

    let mut out: Vec<FileEntry> = Vec::new();
    let mut truncated = false;
    // 栈式遍历：条目顺序不稳定，最后统一按路径排序，保证界面每次列出的顺序一致
    let mut stack: Vec<(PathBuf, i64)> = vec![(dir, 0)];
    while let Some((current, level)) = stack.pop() {
        let entries = match fs::read_dir(&current) {
            Ok(e) => e,
            Err(err) => {
                // 根目录读不了是硬错误；子目录读不了只跳过这一层，不影响其余枚举
                if level == 0 {
                    return Err(format!("目录不可读（权限不足？）：{}：{err}", current.display()));
                }
                continue;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let meta = match entry.path().symlink_metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_dir = meta.is_dir();
            if is_dir {
                // 只对真目录递归，符号链接目录不跟（可能是环）
                if level < depth && !meta.file_type().is_symlink() {
                    stack.push((path, level + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue; // 设备文件、管道一类一律不列
            }
            let name = match path.file_name() {
                Some(n) => n.to_string_lossy().to_string(),
                None => continue,
            };
            if name.is_empty() {
                continue;
            }
            out.push(FileEntry {
                name,
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                mtime_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0),
            });
            if out.len() >= cap {
                truncated = true;
                break;
            }
        }
        if truncated {
            break;
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(DirListing { files: out, truncated })
}

// ---------------------------------------------------------------------------
// 备份与恢复（计划 8·S1/S3）
//
// 为什么不能"直接复制 rockcore.db"：库跑在 WAL 模式下，最近的写入还留在 -wal 里，
// 只拷主文件会得到一个缺最后几笔的库。VACUUM INTO 由 SQLite 自己写出一个已经合并
// WAL 的紧凑副本，一条语句、零新增依赖。
// 退路（当前没用）：rusqlite 的 backup feature（Backup::new(to, from) 加 step 循环）
// 同样能在线备份，但要在 Cargo.toml 显式开 "backup"，而开发机没有 Rust 工具链、
// 无法本机确认该版本 API 形态，所以主路选零 API 风险的 VACUUM INTO。
// 恢复也不能"就地覆盖再提示重启"：本进程的连接一直占着 rockcore.db，在自己的连接
// 还开着时覆盖库文件不安全。固定流程：校验 → 先给当前库留自动留底 → 新库写成
// .db.pending → 退出应用 → 下次启动在任何连接打开之前换身（apply_pending_restore），
// 换身后再自检一次，任一步失败就回滚到刚留的那份并把原因显示在启动界面。
// ---------------------------------------------------------------------------
