/**
 * [INPUT]: 依赖 std::process 调用外部 ffmpeg；依赖 serde_json 解析 loudnorm JSON；依赖 crate::wav::SAMPLE_RATE
 * [OUTPUT]: 导出 find_ffmpeg、run、decode_to_wav、decode_f32、measure_loudness、parse_version、probe_version
 * [POS]: 纯 Rust 核心层的 FFmpeg 调用与版本探测边界。应用层的托管安装、多软件复用与缓存位于 src-tauri/src/ffmpeg_mgr.rs
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, bail};

use crate::wav::SAMPLE_RATE;

/// 从 `ffmpeg -version` 首行解析版本号（如 `7.1.1`、`6.1`）与主版本号
pub fn parse_version(output: &str) -> (Option<String>, Option<u32>) {
    let Some(first) = output.lines().next() else {
        return (None, None);
    };
    let rest = first
        .strip_prefix("ffmpeg version ")
        .unwrap_or(first)
        .trim();
    let token = rest.split_whitespace().next().unwrap_or("");
    if token.is_empty() {
        return (None, None);
    }
    let clean = token.trim_start_matches('n').trim_start_matches('v');
    let major = clean
        .split('.')
        .next()
        .and_then(|part| part.parse::<u32>().ok());
    (Some(token.to_string()), major)
}

/// 探测给定 FFmpeg 可执行文件是否可正常运行及版本信息
pub fn probe_version(ffmpeg: &Path) -> Option<(String, Option<u32>, bool)> {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-version"])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let (ver, major) = parse_version(&stdout);
    let has_mp3 = stdout.contains("--enable-libmp3lame") || stdout.contains("libmp3lame");
    Some((ver.unwrap_or_else(|| "未知".into()), major, has_mp3))
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("PODCAST_FFMPEG").map(PathBuf::from)
        && path.is_file()
    {
        return Some(path);
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for name in [
            "ffmpeg",
            "ffmpeg-aarch64-apple-darwin",
            "ffmpeg-x86_64-apple-darwin",
        ] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for candidate in [
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Some(path);
        }
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join("ffmpeg"))
            .find(|path| path.is_file())
    })
}

pub fn run<I, S>(ffmpeg: &Path, args: I) -> anyhow::Result<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-y"])
        .args(args)
        .stdin(Stdio::null())
        .output()
        .context("无法启动 ffmpeg")?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        let tail: String = stderr.lines().rev().take(6).collect::<Vec<_>>().join("\n");
        bail!("ffmpeg 失败: {tail}");
    }
    Ok(stderr)
}

/// Any audio or video file to 48 kHz float WAV with `channels` channels.
pub fn decode_to_wav(
    ffmpeg: &Path,
    input: &Path,
    output: &Path,
    channels: u16,
) -> anyhow::Result<()> {
    run(
        ffmpeg,
        [
            OsStr::new("-v"),
            OsStr::new("error"),
            OsStr::new("-i"),
            input.as_os_str(),
            OsStr::new("-vn"),
            OsStr::new("-ac"),
            OsStr::new(&channels.to_string()),
            OsStr::new("-ar"),
            OsStr::new(&SAMPLE_RATE.to_string()),
            OsStr::new("-c:a"),
            OsStr::new("pcm_f32le"),
            output.as_os_str(),
        ],
    )?;
    Ok(())
}

pub fn decode_f32(ffmpeg: &Path, input: &Path, rate: u32) -> anyhow::Result<Vec<f32>> {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-i"])
        .arg(input)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            &rate.to_string(),
            "-f",
            "f32le",
            "-",
        ])
        .stdin(Stdio::null())
        .output()
        .context("无法启动 ffmpeg")?;
    if !output.status.success() {
        bail!(
            "ffmpeg 解码失败: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    Ok(output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|bytes| f32::from_le_bytes(*bytes))
        .collect())
}

/// Integrated loudness (LUFS) of `input` after `filter`, or `None` for silence.
pub fn measure_loudness(ffmpeg: &Path, input: &Path, filter: &str) -> anyhow::Result<Option<f32>> {
    let chain = if filter.is_empty() {
        "loudnorm=print_format=json".to_string()
    } else {
        format!("{filter},loudnorm=print_format=json")
    };
    let stderr = run(
        ffmpeg,
        [
            OsStr::new("-i"),
            input.as_os_str(),
            OsStr::new("-af"),
            OsStr::new(&chain),
            OsStr::new("-f"),
            OsStr::new("null"),
            OsStr::new("-"),
        ],
    )?;
    Ok(parse_loudnorm(&stderr))
}

fn parse_loudnorm(stderr: &str) -> Option<f32> {
    let start = stderr.rfind('{')?;
    let end = stderr[start..].find('}')? + start;
    let value: serde_json::Value = serde_json::from_str(&stderr[start..=end]).ok()?;
    value
        .get("input_i")?
        .as_str()?
        .parse::<f32>()
        .ok()
        .filter(|value| value.is_finite() && *value > -70.0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_loudnorm_json() {
        let stderr = "[Parsed_loudnorm_0 @ 0x1]\n{\n\t\"input_i\" : \"-23.41\",\n\t\"input_tp\" : \"-5.0\"\n}\n";
        assert_eq!(super::parse_loudnorm(stderr), Some(-23.41));
        assert_eq!(super::parse_loudnorm("{\"input_i\" : \"-inf\"}"), None);
    }

    #[test]
    fn parses_ffmpeg_version_header() {
        assert_eq!(
            super::parse_version("ffmpeg version 7.1.1 Copyright (c) 2000-2024"),
            (Some("7.1.1".into()), Some(7))
        );
        assert_eq!(
            super::parse_version("ffmpeg version n6.1.2-4-g12345"),
            (Some("n6.1.2-4-g12345".into()), Some(6))
        );
        assert_eq!(
            super::parse_version("ffmpeg version N-118200-gabcdef"),
            (Some("N-118200-gabcdef".into()), None)
        );
    }
}
