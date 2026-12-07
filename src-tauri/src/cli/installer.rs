/**
 * [INPUT]: 依赖 podbay_cli_protocol 的 command_name / default_link_path；依赖 dirs 定位用户主目录；依赖 std::os::unix::fs 创建符号链接
 * [OUTPUT]: 导出 InstallState、CliInstallInfo、current_info、install、uninstall、auto_install_if_eligible 与 path_export_line
 * [POS]: 参照 Rockshot 的 CLIToolInstaller，将内嵌在 泊声.app/Contents/Helpers/podbay 的命令行工具无密码软链到 ~/.local/bin/podbay（Debug 构建为 podbay-debug）。
 *        只建或删指向本应用的符号链接，绝不覆盖普通文件或其他软件的命令，也不在 DMG / AppTranslocation 临时位置创建会失效的链接
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};

use podbay_cli_protocol::{command_name, default_link_path};
use serde::Serialize;

pub const PATH_EXPORT_LINE: &str = r#"export PATH="$HOME/.local/bin:$PATH""#;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InstallState {
    NotInstalled,
    Installed,
    PointsElsewhere { destination: String },
    BlockedByFile,
    TemporaryLocation,
    BinaryMissing,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInstallInfo {
    pub command_name: String,
    pub link_path: String,
    pub binary_path: Option<String>,
    pub socket_path: String,
    pub in_path: bool,
    pub is_debug: bool,
    pub state: InstallState,
    pub cli_enabled: bool,
    pub server_running: bool,
    pub path_export_line: String,
}

pub const fn is_debug_build() -> bool {
    cfg!(debug_assertions)
}

/// 定位当前应用随附的 CLI 二进制：
/// 1. macOS `.app` 包内的 `Contents/Helpers/podbay`（正式打包路径）
/// 2. 与当前可执行文件同目录的 `podbay-cli`（cargo / tauri dev 开发构建路径）
pub fn helper_binary_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    resolve_helper_from_exe(&exe)
}

fn resolve_helper_from_exe(exe: &Path) -> Option<PathBuf> {
    // 典型路径：.../泊声.app/Contents/MacOS/podbay → .../泊声.app/Contents/Helpers/podbay
    if let Some(macos_dir) = exe.parent() {
        if macos_dir.file_name().and_then(|s| s.to_str()) == Some("MacOS")
            && let Some(contents) = macos_dir.parent()
        {
            let bundled = contents.join("Helpers").join("podbay");
            if bundled.is_file() {
                return Some(bundled);
            }
        }
        // 开发模式：target/debug/podbay 旁的 target/debug/podbay-cli
        let sibling = macos_dir.join("podbay-cli");
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    None
}

/// 若当前进程运行在 `.app` 包内，返回 `.app` 目录路径
pub fn current_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos = exe.parent()?;
    if macos.file_name().and_then(|s| s.to_str()) != Some("MacOS") {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return None;
    }
    let bundle = contents.parent()?;
    if bundle.extension().and_then(|s| s.to_str()) == Some("app") {
        return Some(bundle.to_path_buf());
    }
    None
}

/// DMG 挂载卷或 AppTranslocation 沙箱路径在重启/推出后会失效，禁止创建软链接
pub fn is_temporary_location(path: &Path) -> bool {
    let text = path.to_string_lossy();
    text.starts_with("/Volumes/") || text.contains("/AppTranslocation/")
}

pub fn link_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/tmp"));
    default_link_path(&home, is_debug_build())
}

pub fn is_local_bin_in_path() -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let target = home.join(".local").join("bin");
    let target_canon = std::fs::canonicalize(&target).unwrap_or(target.clone());
    let Ok(path_var) = std::env::var("PATH") else {
        return false;
    };
    std::env::split_paths(&path_var).any(|entry| {
        entry == target || std::fs::canonicalize(&entry).ok().as_ref() == Some(&target_canon)
    })
}

pub fn inspect_state(link: &Path, helper: Option<&Path>) -> InstallState {
    let Some(helper) = helper else {
        return InstallState::BinaryMissing;
    };
    if is_temporary_location(helper) {
        return InstallState::TemporaryLocation;
    }
    let Ok(meta) = std::fs::symlink_metadata(link) else {
        return InstallState::NotInstalled;
    };
    if !meta.file_type().is_symlink() {
        return InstallState::BlockedByFile;
    }
    let Ok(raw_dest) = std::fs::read_link(link) else {
        return InstallState::PointsElsewhere {
            destination: String::new(),
        };
    };
    let resolved_dest = resolve_symlink_target(link, &raw_dest);
    let resolved_helper = std::fs::canonicalize(helper).unwrap_or_else(|_| helper.to_path_buf());
    if resolved_dest == resolved_helper {
        InstallState::Installed
    } else {
        InstallState::PointsElsewhere {
            destination: raw_dest.to_string_lossy().into_owned(),
        }
    }
}

fn resolve_symlink_target(link: &Path, raw_dest: &Path) -> PathBuf {
    let joined = if raw_dest.is_absolute() {
        raw_dest.to_path_buf()
    } else {
        link.parent().unwrap_or_else(|| Path::new("/")).join(raw_dest)
    };
    std::fs::canonicalize(&joined).unwrap_or(joined)
}

/// 允许替换的旧链接：悬空链接，或指向另一个泊声副本的链接
pub fn is_replaceable_destination(dest: &str) -> bool {
    let path = Path::new(dest);
    if !path.exists() {
        return true;
    }
    dest.contains("/泊声.app/Contents/Helpers/podbay")
        || dest.contains("/Podbay.app/Contents/Helpers/podbay")
        || dest.ends_with("/podbay-cli")
}

pub fn current_info(cli_enabled: bool, server_running: bool) -> CliInstallInfo {
    let is_debug = is_debug_build();
    let link = link_path();
    let helper = helper_binary_path();
    let state = inspect_state(&link, helper.as_deref());
    let (socket, _) = podbay_cli_protocol::resolve_socket_path(is_debug);
    CliInstallInfo {
        command_name: command_name(is_debug).into(),
        link_path: link.to_string_lossy().into_owned(),
        binary_path: helper.map(|p| p.to_string_lossy().into_owned()),
        socket_path: socket.to_string_lossy().into_owned(),
        in_path: is_local_bin_in_path(),
        is_debug,
        state,
        cli_enabled,
        server_running,
        path_export_line: PATH_EXPORT_LINE.into(),
    }
}

pub fn install() -> anyhow::Result<PathBuf> {
    let helper = helper_binary_path().ok_or_else(|| {
        anyhow::anyhow!("当前应用包内未找到命令行程序（开发模式请先运行 cargo build -p podbay-cli）")
    })?;
    install_to(&link_path(), &helper)
}

pub fn install_to(link: &Path, helper: &Path) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(
        !is_temporary_location(helper),
        "请先把「泊声」拖入「应用程序」文件夹，再安装命令行工具"
    );
    anyhow::ensure!(helper.is_file(), "找不到命令行程序：{}", helper.display());
    match inspect_state(link, Some(helper)) {
        InstallState::Installed => return Ok(link.to_path_buf()),
        InstallState::BlockedByFile => {
            anyhow::bail!("{} 已存在普通文件或目录，为保护你的文件未覆盖", link.display());
        }
        InstallState::PointsElsewhere { destination } if !is_replaceable_destination(&destination) => {
            anyhow::bail!(
                "{} 当前指向其他程序（{}），请先手动处理后再安装",
                link.display(),
                destination
            );
        }
        _ => {}
    }

    if let Some(parent) = link.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::symlink_metadata(link).is_ok() {
        std::fs::remove_file(link)?;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(helper, link)?;
    #[cfg(not(unix))]
    anyhow::bail!("当前平台暂不支持自动创建符号链接");
    Ok(link.to_path_buf())
}

pub fn uninstall() -> anyhow::Result<bool> {
    let Some(helper) = helper_binary_path() else {
        return Ok(false);
    };
    uninstall_from(&link_path(), &helper)
}

pub fn uninstall_from(link: &Path, helper: &Path) -> anyhow::Result<bool> {
    if inspect_state(link, Some(helper)) != InstallState::Installed {
        return Ok(false);
    }
    std::fs::remove_file(link)?;
    Ok(true)
}

/// 正式版装在 `/Applications` 且用户未主动卸载时，启动时静默补装一次 `~/.local/bin/podbay`
pub fn auto_install_if_eligible(cli_enabled: bool, opt_out: bool) {
    if !cli_enabled || opt_out || is_debug_build() {
        return;
    }
    let Some(bundle) = current_app_bundle() else {
        return;
    };
    if !bundle.starts_with("/Applications") || is_temporary_location(&bundle) {
        return;
    }
    let Some(helper) = helper_binary_path() else {
        return;
    };
    let link = link_path();
    if matches!(
        inspect_state(&link, Some(&helper)),
        InstallState::NotInstalled | InstallState::PointsElsewhere { .. }
    ) {
        let _ = install_to(&link, &helper);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("podbay-cli-inst-{tag}-{}", store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn install_and_uninstall_roundtrip() {
        let dir = scratch("roundtrip");
        let helper = dir.join("podbay-cli");
        std::fs::write(&helper, b"bin").unwrap();
        let link = dir.join("bin").join("podbay");

        assert_eq!(inspect_state(&link, Some(&helper)), InstallState::NotInstalled);
        install_to(&link, &helper).unwrap();
        assert_eq!(inspect_state(&link, Some(&helper)), InstallState::Installed);
        assert!(uninstall_from(&link, &helper).unwrap());
        assert_eq!(inspect_state(&link, Some(&helper)), InstallState::NotInstalled);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_to_overwrite_regular_file_or_unrelated_tool() {
        let dir = scratch("guard");
        let helper = dir.join("podbay-cli");
        std::fs::write(&helper, b"bin").unwrap();

        let blocked = dir.join("blocked");
        std::fs::write(&blocked, b"user file").unwrap();
        assert_eq!(inspect_state(&blocked, Some(&helper)), InstallState::BlockedByFile);
        assert!(install_to(&blocked, &helper).is_err());

        let other = dir.join("other-tool");
        std::fs::write(&other, b"other").unwrap();
        let occupied = dir.join("occupied");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&other, &occupied).unwrap();
        assert!(matches!(
            inspect_state(&occupied, Some(&helper)),
            InstallState::PointsElsewhere { .. }
        ));
        assert!(install_to(&occupied, &helper).is_err());
        assert!(!uninstall_from(&occupied, &helper).unwrap());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn detects_temporary_dmg_location() {
        assert!(is_temporary_location(Path::new("/Volumes/泊声/泊声.app")));
        assert!(is_temporary_location(Path::new("/private/var/folders/x/AppTranslocation/y/泊声.app")));
        assert!(!is_temporary_location(Path::new("/Applications/泊声.app")));
    }
}
