// 自进化（热更）IPC：便携 node 上跑 guard/build，以及 deploy/rollback 与备份台账。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::Manager;
use crate::webdeploy::{app_base_dir, clear_dir, copy_dir_all, sanitize_web_id, verify_web_tree, web_integrity_note, web_ready, write_web_manifest};
use crate::webasset::{resolve_web_url};

#[derive(serde::Serialize)]
pub(crate) struct EvolveEnv {
    pub(crate) base_dir: String,
    pub(crate) web_dir: String,
    pub(crate) backups_dir: String,
    pub(crate) source_dir: String,
    pub(crate) app_dir: String,
    pub(crate) node_path: String,
    pub(crate) initial_web_dir: String,
}

pub(crate) fn evolve_env_of(app: &tauri::AppHandle) -> EvolveEnv {
    let base = app_base_dir(app);
    let runtime = app
        .path()
        .resource_dir()
        .map(|d| d.join("evolve-runtime"))
        .unwrap_or_else(|_| base.join("evolve-runtime"));
    let source_dir = runtime.join("source");
    EvolveEnv {
        base_dir: base.display().to_string(),
        web_dir: base.join("web").display().to_string(),
        backups_dir: base.join("web-backups").display().to_string(),
        app_dir: source_dir.join("app").display().to_string(),
        source_dir: source_dir.display().to_string(),
        node_path: runtime.join("node").join("node.exe").display().to_string(),
        initial_web_dir: source_dir.join("initial-web").display().to_string(),
    }
}

#[tauri::command]
pub(crate) fn evolve_env(app: tauri::AppHandle) -> EvolveEnv {
    evolve_env_of(&app)
}

#[tauri::command]
pub(crate) fn evolve_serve(app: tauri::AppHandle) -> Result<String, String> {
    resolve_web_url(&app)
        .ok_or_else(|| "还没有可用的前端（web/ 与随包种子都不可用）".to_string())
}

#[tauri::command]
pub(crate) fn evolve_reload(app: tauri::AppHandle) -> Result<String, String> {
    let url = resolve_web_url(&app)
        .ok_or_else(|| "还没有可用的前端（web/ 与随包种子都不可用）".to_string())?;
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_string())?;
    win.eval(&format!("window.location.replace('{url}')"))
        .map_err(|e| format!("跳转失败：{e}"))?;
    Ok(url)
}

#[derive(serde::Serialize)]
pub(crate) struct EvolveRun {
    pub(crate) ok: bool,
    pub(crate) code: i32,
    pub(crate) output: String,
}

fn run_evolve_node(app: &tauri::AppHandle, args: &[&str]) -> Result<EvolveRun, String> {
    use std::process::Command;
    let env = evolve_env_of(app);
    let node = PathBuf::from(&env.node_path);
    if !node.is_file() {
        return Err(format!("找不到内置 node：{}", env.node_path));
    }
    let mut cmd = Command::new(&node);
    cmd.args(args).current_dir(&env.app_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：别闪黑框
    }
    let out = cmd.output().map_err(|e| format!("启动内置 node 失败：{e}"))?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    if !err.trim().is_empty() {
        text.push('\n');
        text.push_str(&err);
    }
    // 输出截到约 20000 字符（头尾都留：错误通常在尾部）
    let trimmed: String = if text.chars().count() > 20000 {
        let chars: Vec<char> = text.chars().collect();
        let head: String = chars[..12000].iter().collect();
        let tail: String = chars[chars.len() - 7000..].iter().collect();
        format!("{head}\n…（中间省略）…\n{tail}")
    } else {
        text
    };
    Ok(EvolveRun {
        ok: out.status.success(),
        code: out.status.code().unwrap_or(-1),
        output: trimmed,
    })
}

/// 白名单构建命令（参数写死，前端只传 kind）：
///   tsc   → 源码类型检查（tsconfig.guard.json，排除测试）
///   build → vite build（产物在 source/app/dist）
///   perf  → 判定数值黄金哈希基线（失败=判定口径被动过）
#[tauri::command]
pub(crate) fn evolve_run(app: tauri::AppHandle, kind: String) -> Result<EvolveRun, String> {
    match kind.as_str() {
        "tsc" => run_evolve_node(
            &app,
            &[
                "node_modules/typescript/bin/tsc",
                "-p",
                "tsconfig.guard.json",
                "--noEmit",
            ],
        ),
        "build" => run_evolve_node(&app, &["node_modules/vite/bin/vite.js", "build"]),
        "perf" => run_evolve_node(&app, &["scripts/perfBaseline.mjs"]),
        other => Err(format!("不允许的自进化命令：{other}")),
    }
}

#[derive(serde::Serialize)]
pub(crate) struct BackupEntry {
    pub(crate) id: String,
    pub(crate) files: u32,
    pub(crate) bytes: u64,
}

fn count_files(dir: &Path) -> (u32, u64) {
    let mut files = 0u32;
    let mut bytes = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let Ok(ty) = entry.file_type() else { continue };
        if ty.is_dir() {
            let (f, b) = count_files(&entry.path());
            files += f;
            bytes += b;
        } else if ty.is_file() {
            files += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (files, bytes)
}

#[tauri::command]
pub(crate) fn evolve_backups(app: tauri::AppHandle) -> Vec<BackupEntry> {
    let env = evolve_env_of(&app);
    let dir = PathBuf::from(&env.backups_dir);
    let mut out: Vec<BackupEntry> = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return out;
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let (files, bytes) = count_files(&entry.path());
        out.push(BackupEntry { id, files, bytes });
    }
    out.sort_by(|a, b| b.id.cmp(&a.id));
    out
}

/// 把工作副本的构建产物（source/app/dist）整体换进 web/；换之前先把当前可用的 web/ 备份成
/// web-backups/<backup_id>/（backup_id 由前端给，必须只含字母数字-_）。
#[tauri::command]
pub(crate) fn evolve_deploy_web(app: tauri::AppHandle, backup_id: String) -> Result<u64, String> {
    let env = evolve_env_of(&app);
    let dist = PathBuf::from(&env.app_dir).join("dist");
    if !web_ready(&dist) {
        return Err("工作副本还没有构建产物（source/app/dist 缺失或不完整）".to_string());
    }
    let web = PathBuf::from(&env.web_dir);
    let backups = PathBuf::from(&env.backups_dir);
    if web_ready(&web) {
        let id = sanitize_web_id(&backup_id)
            .ok_or_else(|| "备份 id 不合法（只允许字母数字-_，≤40）".to_string())?;
        let target = backups.join(id);
        clear_dir(&target)?;
        copy_dir_all(&web, &target)?;
    }
    clear_dir(&web)?;
    let bytes = copy_dir_all(&dist, &web)?;
    if !web_ready(&web) {
        return Err("部署后 web/ 不完整（index.html 或 assets/ 缺失）".to_string());
    }
    // 刚换进来的这份就是当前内容：当场生成清单并立刻自证一遍（读不到的文件、锁住的写入都会在这里暴露）
    // 热更换上去的前端算**当前程序版本**：它就是用这个版本的工具链从工作副本构建出来的。
    write_web_manifest(&web, &app.package_info().version.to_string())?;
    verify_web_tree(&web).map_err(|e| format!("部署后完整性自证未通过（已换入但不可信）：{e}"))?;
    web_integrity_note(&app, "web_apply：换入成功，清单已重建且自证通过");
    Ok(bytes)
}

#[tauri::command]
pub(crate) fn evolve_restore_backup(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let env = evolve_env_of(&app);
    let id = sanitize_web_id(&id).ok_or_else(|| "备份 id 不合法".to_string())?;
    let src = PathBuf::from(&env.backups_dir).join(id);
    if !web_ready(&src) {
        return Err("这个备份不完整（缺 index.html 或 assets/）".to_string());
    }
    let web = PathBuf::from(&env.web_dir);
    clear_dir(&web)?;
    copy_dir_all(&src, &web)?;
    if !web_ready(&web) {
        return Err("回滚后 web/ 不完整".to_string());
    }
    // 回滚回来的这份应当与当初备份时写下的清单一致：先按旧账核对（能查出备份被截断/半截复制）。
    // 只有"早期备份里没有清单"这种兼容情况才补写一份，绝不拿补写掩盖真实不符。
    match verify_web_tree(&web) {
        Ok(()) => web_integrity_note(&app, &format!("web_rollback：回滚内容与备份清单一致（id={id}）")),
        Err(e) if e.starts_with("缺少 web-manifest.json") => {
            write_web_manifest(&web, &app.package_info().version.to_string())?;
            web_integrity_note(&app, &format!("web_rollback：旧备份无清单，已按回滚内容补写（id={id}）"));
        }
        Err(e) => return Err(format!("回滚后完整性自证未通过：{e}")),
    }
    Ok(())
}

/// 只保留最新 keep 个备份，旧的删掉；返回删掉的个数
#[tauri::command]
pub(crate) fn evolve_prune_backups(app: tauri::AppHandle, keep: u32) -> u32 {
    let env = evolve_env_of(&app);
    let dir = PathBuf::from(&env.backups_dir);
    let mut ids: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                ids.push(entry.file_name().to_string_lossy().to_string());
            }
        }
    }
    ids.sort_by(|a, b| b.cmp(a));
    let mut removed = 0u32;
    for id in ids.into_iter().skip(keep as usize) {
        if fs::remove_dir_all(dir.join(&id)).is_ok() {
            removed += 1;
        }
    }
    removed
}
