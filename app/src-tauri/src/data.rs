//! 数据根目录的唯一入口（PLAN-my49wqw0，用户 2026-12-26 裁定）。
//!
//! 规则：**一切用户数据只准落在 `C:\software\RockCore`**，不得散到 AppData 等别处造成找不到
//! 的残留（此前散点实测：%APPDATA%\com.rockcore.desktop 放桥/策略/审计、exe 旁放库、
//! 还有 AppData\Local 里两代命名遗留）。
//!
//! 优先级：
//! 1. `ROCKCORE_DATA_DIR`（端到端测试/开发重定向用，行为不变）；
//! 2. `C:\software\RockCore`（不存在则创建；创建成功即采用——装没装、装在哪都不影响数据落点）；
//! 3. `%APPDATA%\com.rockcore.desktop`（**最后兜底**，仅当 C 盘不可用时；会在 stderr
//!    如实说明"未落在 C:\software"，日志与界面路径展示都看得到，绝不静默换地方）。
use std::path::PathBuf;

/// 运行期数据根（桥端口文件、mcp-policy、审计、库与快照的兜底位置）。
pub fn data_root() -> PathBuf {
    data_root_with(
        std::env::var("ROCKCORE_DATA_DIR").ok(),
        std::env::var("APPDATA").ok(),
        PathBuf::from(r"C:\software\RockCore"),
    )
}

/// 拆开纯函数是为了能单测"兜底"分支：不注入的话测试就得真碰 C 盘，那是污染。
fn data_root_with(env_dir: Option<String>, appdata: Option<String>, fixed: PathBuf) -> PathBuf {
    if let Some(p) = env_dir.filter(|s| !s.trim().is_empty()) {
        return PathBuf::from(p);
    }
    if std::fs::create_dir_all(&fixed).is_ok() {
        return fixed;
    }
    if let Some(a) = appdata.filter(|s| !s.trim().is_empty()) {
        let dir = PathBuf::from(a).join("com.rockcore.desktop");
        // 如实报告，不静默：界面上 policy_get 的 path 字段与日志都会显示这个兜底位
        eprintln!(
            "rockcore::data：未能创建 {}，数据兜底落在 {}（用户数据本应只落 C:\\software\\RockCore）",
            fixed.display(),
            dir.display()
        );
        return dir;
    }
    PathBuf::from(".")
}

#[cfg(test)]
mod tests {
    use super::data_root_with;
    use std::path::PathBuf;

    #[test]
    fn env_重定向优先_这是测试隔离的唯一通道() {
        let got = data_root_with(
            Some("Z:/fake-test-dir".into()),
            Some("C:/Users/x/AppData/Roaming".into()),
            PathBuf::from(r"C:\software\RockCore"),
        );
        assert_eq!(got, PathBuf::from("Z:/fake-test-dir"));
    }

    #[test]
    fn 空白_env_不算重定向_不许把数据落到空路径() {
        // fixed 指向一个必然建不成的路径来走兜底分支（盘符不存在）
        let got = data_root_with(
            Some("   ".into()),
            Some("Z:/no-such-appdata".into()),
            PathBuf::from(r"Z:\definitely-not-a-drive\RockCore"),
        );
        assert_eq!(got, PathBuf::from("Z:/no-such-appdata/com.rockcore.desktop"));
    }

    #[test]
    fn 兜底顺序_fixed失败_用appdata_再没有才点号() {
        let via_appdata = data_root_with(
            None,
            Some("C:/Users/x/AppData/Roaming".into()),
            PathBuf::from(r"Z:\nope\RockCore"),
        );
        assert!(via_appdata.to_string_lossy().ends_with("com.rockcore.desktop"));
        let last_resort = data_root_with(None, None, PathBuf::from(r"Z:\nope\RockCore"));
        assert_eq!(last_resort, PathBuf::from("."));
    }
}
