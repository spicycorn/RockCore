//! 数据根目录的唯一入口。
//!
//! 口径（用户 2026-12-28 裁定：安装位置由用户自选，数据跟随安装目录）：
//! 1. `ROCKCORE_DATA_DIR` —— 端到端测试/开发重定向，最高优先；
//! 2. **exe 所在目录**（仅当其中存在 `.rc-installed` 标记，即由安装器摆放的装机版）——
//!    数据与软件同进同退，卸载即清，装在哪个盘都跟着走；
//! 3. `%APPDATA%\com.rockcore.desktop` —— 开发态（cargo run / 单测）与异常兜底，
//!    走这里会在 stderr 如实说明，绝不静默。
//!
//! 一次性迁移：旧过渡版本把数据固定在 C:\software\RockCore。装机版首次启动时若
//! 安装目录没有库而旧根有库，按**白名单**把自家文件搬进安装目录——白名单之外的
//! 文件一个字节不碰（防误伤他人放进该目录的东西）。搬完旧根自然无库，探测幂等。
use std::path::{Path, PathBuf};

/// 装机版标记：安装器写入、卸载器删除。exe 目录认这个标记才当数据根，
/// 免得开发态（target/debug）把数据写进构建缓存。
pub const INSTALL_MARK: &str = ".rc-installed";

/// 迁移白名单：只搬自家数据，其余在场文件一律不动。
pub const MIGRATE_WHITELIST: &[&str] = &[
    "rockcore.db",
    "rockcore.db-wal",
    "rockcore.db-shm",
    "mcp-bridge.json",
    "mcp-policy.json",
    "mcp-audit.jsonl",
    "mcp-backups",
    "mcp-snapshots",
    "web",
    "web-backups",
    "logs",
];

/// 旧过渡数据根（只作迁移来源，不再是落点）。
fn legacy_root() -> PathBuf {
    PathBuf::from(r"C:\software\RockCore")
}

/// 运行期数据根。
pub fn data_root() -> PathBuf {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    let root = data_root_with(
        std::env::var("ROCKCORE_DATA_DIR").ok(),
        exe_dir,
        std::env::var("APPDATA").ok(),
    );
    migrate_legacy_into(&root, &legacy_root());
    root
}

/// 纯决策部分拆开供单测：不注入的话测试就得真碰系统目录，那是污染。
fn data_root_with(env_dir: Option<String>, exe_dir: Option<PathBuf>, appdata: Option<String>) -> PathBuf {
    if let Some(p) = env_dir.filter(|s| !s.trim().is_empty()) {
        return PathBuf::from(p);
    }
    if let Some(dir) = exe_dir.filter(|d| d.join(INSTALL_MARK).is_file()) {
        return dir;
    }
    if let Some(a) = appdata.filter(|s| !s.trim().is_empty()) {
        let dir = PathBuf::from(a).join("com.rockcore.desktop");
        // 如实报告，不静默：界面上的路径展示与日志都看得到
        eprintln!(
            "rockcore::data：非装机版或安装目录缺 {INSTALL_MARK} 标记，数据落在 {}（装机版应随安装目录）",
            dir.display()
        );
        return dir;
    }
    PathBuf::from(".")
}

/// 旧根 → 新根的一次性搬运（幂等：旧根无库即无事发生）。
fn migrate_legacy_into(target: &Path, legacy: &Path) {
    if target == legacy || !legacy.join("rockcore.db").is_file() || target.join("rockcore.db").exists() {
        return;
    }
    let mut moved = Vec::new();
    for name in MIGRATE_WHITELIST {
        let from = legacy.join(name);
        if !from.exists() {
            continue;
        }
        let to = target.join(name);
        if to.exists() {
            continue; // 目标已有同名：不覆盖，宁可留在旧根由用户处置
        }
        let done = if from.is_dir() {
            std::fs::create_dir_all(target).is_ok() && std::fs::rename(&from, &to).is_ok()
        } else {
            std::fs::create_dir_all(target).is_ok() && std::fs::rename(&from, &to).is_ok()
        };
        if done {
            moved.push(*name);
        }
    }
    if !moved.is_empty() {
        eprintln!(
            "rockcore::data：已从旧数据根 {} 迁入 {} 项（{}），旧根剩余文件不再由本软件管理",
            legacy.display(),
            moved.len(),
            moved.join(", ")
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn env_重定向优先_这是测试隔离的唯一通道() {
        let got = data_root_with(
            Some("Z:/fake-test-dir".into()),
            Some(PathBuf::from("C:/installed")),
            Some("C:/Users/x/AppData/Roaming".into()),
        );
        assert_eq!(got, PathBuf::from("Z:/fake-test-dir"));
    }

    #[test]
    fn 装机版数据根是exe目录_跟随安装位置() {
        let dir = std::env::temp_dir().join(format!("rc-data-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(INSTALL_MARK), "test").unwrap();
        let got = data_root_with(None, Some(dir.clone()), Some("C:/Users/x/AppData/Roaming".into()));
        assert_eq!(got, dir);
        // 反例核心：exe 目录可用时绝不返回 C:\software\RockCore
        assert!(!got.to_string_lossy().contains("software"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 开发态无标记_exe目录不算数_落appdata并如实报() {
        let dir = std::env::temp_dir().join(format!("rc-nodev-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // 没有 .rc-installed 标记 → 不许把数据写进这个目录（模拟 target/debug）
        let got = data_root_with(None, Some(dir.clone()), Some("C:/Users/x/AppData/Roaming".into()));
        assert_eq!(got, PathBuf::from("C:/Users/x/AppData/Roaming/com.rockcore.desktop"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 空白env不算重定向_没appdata才落点号() {
        let got = data_root_with(Some("   ".into()), None, None);
        assert_eq!(got, PathBuf::from("."));
    }

    #[test]
    fn 迁移只搬白名单_外来文件一个字节不碰() {
        let base = std::env::temp_dir().join(format!("rc-mig-{}", std::process::id()));
        let legacy = base.join("legacy");
        let target = base.join("target");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("rockcore.db"), b"db").unwrap();
        std::fs::write(legacy.join("mcp-audit.jsonl"), b"audit").unwrap();
        std::fs::write(legacy.join("别人的重要文件.docx"), b"foreign").unwrap();
        migrate_legacy_into(&target, &legacy);
        assert!(target.join("rockcore.db").is_file());
        assert!(target.join("mcp-audit.jsonl").is_file());
        // 白名单外：原地留在旧根，一步没挪
        assert!(legacy.join("别人的重要文件.docx").is_file());
        assert!(!target.join("别人的重要文件.docx").exists());
        // 幂等：再跑一次无事发生（旧根已无库）
        migrate_legacy_into(&target, &legacy);
        assert!(!legacy.join("rockcore.db").exists());
        // 目标已有库：不搬不覆盖
        std::fs::write(legacy.join("rockcore.db"), b"ghost").unwrap();
        migrate_legacy_into(&target, &legacy);
        assert_eq!(std::fs::read(target.join("rockcore.db")).unwrap(), b"db");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn 旧根无库_迁移无事发生() {
        let base = std::env::temp_dir().join(format!("rc-nomig-{}", std::process::id()));
        let legacy = base.join("legacy");
        let target = base.join("target");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        migrate_legacy_into(&target, &legacy);
        assert_eq!(std::fs::read_dir(&target).unwrap().count(), 0);
        std::fs::remove_dir_all(&base).ok();
    }
}
