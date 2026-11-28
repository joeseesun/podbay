/**
 * [INPUT]: 依赖 podcast_core::ffmpeg 的 probe_version；依赖 dirs 定位系统 Application Support；依赖 reqwest / tokio / tempfile 与 crate::tasks::TaskCtx
 * [OUTPUT]: 导出 FfmpegStatus、resolve、status、clear_cache 与 async install（支持进度、取消、多源回退、清除 macOS quarantine 标记与冒烟校验）
 * [POS]: 应用层 FFmpeg 托管与体检模块（参考 SubCast 的 CrispASR 与 Capwise 的 managed binary 范式）。
 *        查找顺序：环境变量 PODCAST_FFMPEG → 用户自定义路径 → App 内置 sidecar → 泊声托管目录 → 复用其他应用（如 SubCast）已装副本 → Homebrew / PATH。
 *        体检结果按 (路径, mtime) 缓存，避免重复启动子进程
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use anyhow::{Context, anyhow};
use futures_util::StreamExt;
use podcast_core::ffmpeg;
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use crate::tasks::TaskCtx;

/// 低于此主版本时提醒用户升级
pub const MIN_MAJOR_VERSION: u32 = 6;
const MANAGED_DIR: &str = "ffmpeg-managed";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub path: Option<String>,
    pub version: Option<String>,
    /// 来源标签：自定义 / 内置 / 泊声托管 / SubCast / Homebrew / 系统
    pub source: Option<String>,
    /// "ok" | "outdated" | "missing"
    pub status: String,
    /// 可执行建议（例如版本过旧或 Intel 转译版提示）
    pub hint: Option<String>,
    /// 当前系统是否支持软件内一键安装
    pub can_install: bool,
    /// 当前是否正在使用泊声托管版
    pub managed: bool,
}

#[derive(Clone)]
struct Located {
    path: PathBuf,
    source: String,
    managed: bool,
}

#[derive(Clone)]
struct CachedProbe {
    modified: Option<SystemTime>,
    version: String,
    major: Option<u32>,
    has_mp3: bool,
}

static PROBE_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedProbe>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, CachedProbe>> {
    PROBE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn clear_cache() {
    cache().lock().unwrap().clear();
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

pub fn managed_binary(data_dir: &Path) -> PathBuf {
    data_dir.join("bin").join(MANAGED_DIR).join("ffmpeg")
}

/// 扫描其他桌面软件（如 SubCast）数据目录下的 bin/ffmpeg，原地复用不重复占磁盘
fn find_reused(own_data_dir: &Path) -> Option<Located> {
    let support = dirs::data_dir()?;
    let entries = std::fs::read_dir(&support).ok()?;
    let mut candidates: Vec<(bool, String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let app_dir = entry.path();
        if app_dir == own_data_dir || !app_dir.is_dir() {
            continue;
        }
        let app_name = entry.file_name().to_string_lossy().into_owned();
        let is_subcast = app_name.to_lowercase().contains("subcast");
        for rel in ["bin/ffmpeg", "ffmpeg", "bin/ffmpeg/ffmpeg"] {
            let p = app_dir.join(rel);
            if is_executable(&p) {
                let label = if is_subcast { "SubCast".into() } else { app_name.clone() };
                candidates.push((!is_subcast, label, p));
                break;
            }
        }
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    candidates.into_iter().next().map(|(_, source, path)| Located {
        path,
        source,
        managed: false,
    })
}

fn locate(data_dir: &Path, custom: Option<&str>) -> Option<Located> {
    // 1. 环境变量
    if let Some(env_path) = std::env::var_os("PODCAST_FFMPEG").map(PathBuf::from)
        && is_executable(&env_path)
    {
        return Some(Located {
            path: env_path,
            source: "环境变量".into(),
            managed: false,
        });
    }
    // 2. 用户在设置里手动指定的路径
    if let Some(raw) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if is_executable(&p) {
            return Some(Located {
                path: p,
                source: "自定义".into(),
                managed: false,
            });
        }
    }
    // 3. 应用内置 sidecar
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for name in ["ffmpeg", "ffmpeg-aarch64-apple-darwin", "ffmpeg-x86_64-apple-darwin"] {
            let candidate = dir.join(name);
            if is_executable(&candidate) {
                return Some(Located {
                    path: candidate,
                    source: "内置".into(),
                    managed: false,
                });
            }
        }
    }
    // 4. 泊声自有托管版
    let managed = managed_binary(data_dir);
    if is_executable(&managed) {
        return Some(Located {
            path: managed,
            source: "泊声托管".into(),
            managed: true,
        });
    }
    // 5. 复用本机其他应用（优先 SubCast）
    if let Some(reused) = find_reused(data_dir) {
        return Some(reused);
    }
    // 6. Homebrew 与系统 PATH
    for (candidate, label) in [
        ("/opt/homebrew/bin/ffmpeg", "Homebrew"),
        ("/usr/local/bin/ffmpeg", "Homebrew"),
        ("/usr/bin/ffmpeg", "系统"),
    ] {
        let p = PathBuf::from(candidate);
        if is_executable(&p) {
            return Some(Located {
                path: p,
                source: label.into(),
                managed: false,
            });
        }
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join("ffmpeg"))
            .find(|p| is_executable(p))
            .map(|path| Located {
                path,
                source: "系统 PATH".into(),
                managed: false,
            })
    })
}

fn probe_cached(path: &Path) -> Option<CachedProbe> {
    let modified = std::fs::metadata(path).ok().and_then(|m| m.modified().ok());
    if let Some(hit) = cache().lock().unwrap().get(path).cloned()
        && hit.modified == modified
    {
        return Some(hit);
    }
    let (version, major, has_mp3) = ffmpeg::probe_version(path)?;
    let entry = CachedProbe {
        modified,
        version,
        major,
        has_mp3,
    };
    cache().lock().unwrap().insert(path.to_path_buf(), entry.clone());
    Some(entry)
}

/// 供音频导入与导出调用：返回当前可用的 FFmpeg 路径
pub fn resolve(data_dir: &Path, custom: Option<&str>) -> Option<PathBuf> {
    locate(data_dir, custom).map(|loc| loc.path)
}

/// 供界面展示：返回路径、版本号、来源与健康建议
pub fn status(data_dir: &Path, custom: Option<&str>) -> FfmpegStatus {
    let can_install = cfg!(target_os = "macos");
    let Some(loc) = locate(data_dir, custom) else {
        return FfmpegStatus {
            path: None,
            version: None,
            source: None,
            status: "missing".into(),
            hint: Some("导入外部音视频与导出成片需要 FFmpeg，可一键安装到泊声数据目录。".into()),
            can_install,
            managed: false,
        };
    };
    let path_str = loc.path.to_string_lossy().into_owned();
    let Some(probe) = probe_cached(&loc.path) else {
        return FfmpegStatus {
            path: Some(path_str),
            version: None,
            source: Some(loc.source),
            status: "outdated".into(),
            hint: Some("找到了 FFmpeg 但无法正常执行，建议一键安装泊声托管版修复。".into()),
            can_install,
            managed: loc.managed,
        };
    };

    let mut hints: Vec<&str> = Vec::new();
    let mut outdated = false;
    if probe.major.is_some_and(|m| m < MIN_MAJOR_VERSION) {
        outdated = true;
        hints.push("当前版本低于 6.0，建议更新以保证响度标准化与封面写入正常");
    }
    if !probe.has_mp3 {
        outdated = true;
        hints.push("当前构建缺少 MP3 编码器（libmp3lame），建议切换泊声托管版");
    }
    if cfg!(all(target_os = "macos", target_arch = "aarch64"))
        && path_str.starts_with("/usr/local/")
    {
        hints.push("当前为 Intel 转译版，切换 Apple Silicon 原生托管版导出速度更快");
    }

    FfmpegStatus {
        path: Some(path_str),
        version: Some(probe.version),
        source: Some(loc.source),
        status: if outdated { "outdated".into() } else { "ok".into() },
        hint: (!hints.is_empty()).then(|| hints.join("；")),
        can_install,
        managed: loc.managed,
    }
}

/* ============================== 一键安装与更新 ============================== */

enum ArchiveKind {
    Zip,
    GzBinary,
}

struct DownloadSource {
    label: &'static str,
    url: &'static str,
    kind: ArchiveKind,
}

fn download_sources() -> Vec<DownloadSource> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        vec![
            DownloadSource {
                label: "Martin Riedl (Apple Silicon 最新正式版)",
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip",
                kind: ArchiveKind::Zip,
            },
            DownloadSource {
                label: "GitHub ffmpeg-static (6.1.1 备用源)",
                url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz",
                kind: ArchiveKind::GzBinary,
            },
        ]
    } else if cfg!(target_os = "macos") {
        vec![
            DownloadSource {
                label: "Martin Riedl (Intel macOS 最新正式版)",
                url: "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip",
                kind: ArchiveKind::Zip,
            },
            DownloadSource {
                label: "GitHub ffmpeg-static (6.1.1 备用源)",
                url: "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64.gz",
                kind: ArchiveKind::GzBinary,
            },
        ]
    } else {
        Vec::new()
    }
}

async fn download_one(source: &DownloadSource, stage: &Path, ctx: &TaskCtx) -> anyhow::Result<PathBuf> {
    ctx.progress(0.05, &format!("连接下载源：{}", source.label));
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .user_agent("Podbay/0.1 (macOS)")
        .build()?;
    let response = client
        .get(source.url)
        .send()
        .await
        .with_context(|| format!("无法连接 {}", source.label))?
        .error_for_status()
        .with_context(|| format!("下载源返回错误：{}", source.label))?;

    let total = response.content_length().unwrap_or(0);
    let archive_name = match source.kind {
        ArchiveKind::Zip => "ffmpeg.zip",
        ArchiveKind::GzBinary => "ffmpeg.gz",
    };
    let archive = stage.join(archive_name);
    let mut file = tokio::fs::File::create(&archive).await?;
    let mut stream = response.bytes_stream();
    let mut received = 0u64;
    while let Some(chunk) = stream.next().await {
        anyhow::ensure!(!ctx.cancelled(), "已取消安装");
        let chunk = chunk.context("下载中断")?;
        received += chunk.len() as u64;
        anyhow::ensure!(received <= 200 * 1024 * 1024, "安装包体积异常");
        file.write_all(&chunk).await?;
        if total > 0 {
            let pct = (received as f32 / total as f32).clamp(0.0, 1.0);
            ctx.progress(
                0.05 + pct * 0.75,
                &format!("下载 FFmpeg（{:.1} / {:.1} MB）", received as f64 / 1_048_576.0, total as f64 / 1_048_576.0),
            );
        } else {
            ctx.progress(0.4, &format!("下载 FFmpeg（{:.1} MB）", received as f64 / 1_048_576.0));
        }
    }
    file.flush().await?;
    drop(file);

    ctx.progress(0.84, "正在解压并校验 FFmpeg");
    let extract_dir = stage.join("out");
    tokio::fs::create_dir_all(&extract_dir).await?;
    let bin_path = extract_dir.join("ffmpeg");
    let archive_owned = archive.clone();
    let extract_owned = extract_dir.clone();
    let bin_owned = bin_path.clone();
    let kind_is_zip = matches!(source.kind, ArchiveKind::Zip);

    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        if kind_is_zip {
            let status = Command::new("/usr/bin/unzip")
                .args(["-oq"])
                .arg(&archive_owned)
                .arg("-d")
                .arg(&extract_owned)
                .status()
                .context("无法调用系统 unzip")?;
            anyhow::ensure!(status.success(), "解压 ffmpeg.zip 失败");
        } else {
            let output = Command::new("/usr/bin/gunzip")
                .arg("-c")
                .arg(&archive_owned)
                .output()
                .context("无法调用系统 gunzip")?;
            anyhow::ensure!(output.status.success(), "解压 ffmpeg.gz 失败");
            std::fs::write(&bin_owned, output.stdout)?;
        }
        Ok(())
    })
    .await
    .context("解压任务异常退出")??;

    // 兼容 zip 内可能包了一层子目录的情况
    let found = if bin_path.is_file() {
        bin_path
    } else {
        find_binary_recursive(&extract_dir, "ffmpeg", 3).context("压缩包内未找到 ffmpeg 可执行文件")?
    };

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&found, std::fs::Permissions::from_mode(0o755))?;
    }
    // 清除 macOS Gatekeeper 隔离属性，避免运行时被拦截
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("/usr/bin/xattr")
            .args(["-d", "com.apple.quarantine"])
            .arg(&found)
            .output();
    }

    ctx.progress(0.92, "正在执行冒烟验证");
    let check_path = found.clone();
    let verified = tokio::task::spawn_blocking(move || ffmpeg::probe_version(&check_path))
        .await
        .context("验证任务异常退出")?;
    anyhow::ensure!(verified.is_some(), "下载的 FFmpeg 无法通过版本自检");
    Ok(found)
}

fn find_binary_recursive(dir: &Path, name: &str, depth: usize) -> Option<PathBuf> {
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let p = entry.path();
        if p.is_dir() && depth > 0 {
            if let Some(hit) = find_binary_recursive(&p, name, depth - 1) {
                return Some(hit);
            }
        } else if p.is_file() && p.file_name().is_some_and(|n| n == name) {
            return Some(p);
        }
    }
    None
}

/// 下载并原子安装 FFmpeg 到 `<data_dir>/bin/ffmpeg-managed/ffmpeg`
pub async fn install(data_dir: &Path, ctx: &TaskCtx) -> anyhow::Result<FfmpegStatus> {
    let sources = download_sources();
    anyhow::ensure!(!sources.is_empty(), "当前系统暂不支持一键安装 FFmpeg");
    let bin_root = data_dir.join("bin");
    tokio::fs::create_dir_all(&bin_root).await?;
    let stage = tempfile::tempdir_in(&bin_root)?;

    let mut last_err: Option<anyhow::Error> = None;
    let mut ready_bin: Option<PathBuf> = None;
    for source in &sources {
        anyhow::ensure!(!ctx.cancelled(), "已取消安装");
        match download_one(source, stage.path(), ctx).await {
            Ok(bin) => {
                ready_bin = Some(bin);
                break;
            }
            Err(err) => {
                if ctx.cancelled() {
                    return Err(err);
                }
                last_err = Some(err);
            }
        }
    }
    let ready_bin = ready_bin.ok_or_else(|| last_err.unwrap_or_else(|| anyhow!("所有下载源均失败")))?;

    let target_dir = bin_root.join(MANAGED_DIR);
    let backup_dir = bin_root.join(format!("{MANAGED_DIR}.bak"));
    let _ = tokio::fs::remove_dir_all(&backup_dir).await;
    if target_dir.exists() {
        tokio::fs::rename(&target_dir, &backup_dir).await?;
    }
    tokio::fs::create_dir_all(&target_dir).await?;
    let final_bin = target_dir.join("ffmpeg");
    if let Err(err) = tokio::fs::rename(&ready_bin, &final_bin).await {
        let _ = tokio::fs::remove_dir_all(&target_dir).await;
        if backup_dir.exists() {
            let _ = tokio::fs::rename(&backup_dir, &target_dir).await;
        }
        return Err(err.into());
    }
    let _ = tokio::fs::remove_dir_all(&backup_dir).await;
    clear_cache();
    ctx.progress(1.0, "FFmpeg 安装完成");
    Ok(status(data_dir, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_managed_binary_when_present() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = managed_binary(tmp.path());
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, b"#!/bin/sh\necho 'ffmpeg version 7.1.1 --enable-libmp3lame'\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let info = status(tmp.path(), None);
        assert_eq!(info.status, "ok");
        assert_eq!(info.source.as_deref(), Some("泊声托管"));
        assert_eq!(info.version.as_deref(), Some("7.1.1"));
        assert!(info.managed);
    }

    #[test]
    fn detects_outdated_ffmpeg_version() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = managed_binary(tmp.path());
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, b"#!/bin/sh\necho 'ffmpeg version 4.4.2 --enable-libmp3lame'\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let info = status(tmp.path(), None);
        assert_eq!(info.status, "outdated");
        assert!(info.hint.unwrap_or_default().contains("6.0"));
    }
}
