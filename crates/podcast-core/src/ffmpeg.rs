use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, bail};

use crate::wav::SAMPLE_RATE;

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
}
