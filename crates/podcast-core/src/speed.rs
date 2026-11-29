//! [INPUT]: 依赖 ffmpeg（优先高质量 atempo 变速）、stretch::TimeStretcher（无 ffmpeg 时纯 Rust 回退）与 wav::{AudioAsset, SAMPLE_RATE, WavWriter}
//! [OUTPUT]: 导出 MIN_SPEED、MAX_SPEED、normalize_speed、is_normal_speed、cache_key、parse_cache_key、cache_filename 与 render_speed_wav
//! [POS]: podcast-core 的非破坏性整轨倍速原语：统一前后端倍速范围、缓存命名与离线变速不变调渲染，保证播放试听与最终导出使用同一音频源
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::ffi::OsStr;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::Context;

use crate::ffmpeg;
use crate::stretch::TimeStretcher;
use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

pub const MIN_SPEED: f32 = 0.5;
pub const MAX_SPEED: f32 = 2.0;

const SPEED_KEY_PREFIX: &str = "__speed_";
static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(1);

/// 规整倍率：限幅在 [0.5, 2.0]，量化到两位小数，极接近 1.0 时归 1.0。
pub fn normalize_speed(speed: f32) -> f32 {
    if !speed.is_finite() {
        return 1.0;
    }
    let clamped = speed.clamp(MIN_SPEED, MAX_SPEED);
    let rounded = (clamped * 100.0).round() / 100.0;
    if (rounded - 1.0).abs() < 0.005 {
        1.0
    } else {
        rounded
    }
}

pub fn is_normal_speed(speed: f32) -> bool {
    (normalize_speed(speed) - 1.0).abs() < 0.005
}

fn speed_percent(speed: f32) -> u32 {
    (normalize_speed(speed) * 100.0).round() as u32
}

/// 混音器 lookup 使用的虚拟缓存键：`__speed_{pct}x__{asset}`
pub fn cache_key(asset: &str, speed: f32) -> String {
    format!("{SPEED_KEY_PREFIX}{}x__{asset}", speed_percent(speed))
}

/// 解析虚拟缓存键，返回 `(百分比整数, 原文件名)`
pub fn parse_cache_key(key: &str) -> Option<(u32, &str)> {
    let rest = key.strip_prefix(SPEED_KEY_PREFIX)?;
    let (pct_str, asset) = rest.split_once("x__")?;
    let pct: u32 = pct_str.parse().ok()?;
    if asset.is_empty() {
        return None;
    }
    Some((pct, asset))
}

/// 磁盘缓存文件名：`{pct}x-{asset}`
pub fn cache_filename(asset: &str, speed: f32) -> String {
    format!("{}x-{asset}", speed_percent(speed))
}

/// 离线渲染变速不变调 WAV 到 `output`（原子写临时文件再重命名）。
/// 优先调用 FFmpeg `atempo`，未提供或不可用时自动使用内置 WSOLA。
pub fn render_speed_wav(
    ffmpeg_path: Option<&Path>,
    input: &Path,
    output: &Path,
    speed: f32,
) -> anyhow::Result<()> {
    let speed = normalize_speed(speed);
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if is_normal_speed(speed) {
        std::fs::copy(input, output)?;
        return Ok(());
    }
    let seq = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = output.with_extension(format!("speedtmp.{}.{seq}.wav", std::process::id()));
    let _ = std::fs::remove_file(&tmp);

    if let Some(ff) = ffmpeg_path {
        let filter = format!("atempo={speed:.2}");
        let res = ffmpeg::run(
            ff,
            [
                OsStr::new("-v"),
                OsStr::new("error"),
                OsStr::new("-i"),
                input.as_os_str(),
                OsStr::new("-af"),
                OsStr::new(&filter),
                OsStr::new("-ar"),
                OsStr::new(&SAMPLE_RATE.to_string()),
                OsStr::new("-c:a"),
                OsStr::new("pcm_f32le"),
                tmp.as_os_str(),
            ],
        );
        if res.is_ok() {
            std::fs::rename(&tmp, output)
                .with_context(|| format!("写入变速缓存失败: {}", output.display()))?;
            return Ok(());
        }
        let _ = std::fs::remove_file(&tmp);
    }

    if let Err(err) = render_wsola(input, &tmp, speed) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    std::fs::rename(&tmp, output)
        .with_context(|| format!("写入变速缓存失败: {}", output.display()))?;
    Ok(())
}

fn render_wsola(input: &Path, output: &Path, speed: f32) -> anyhow::Result<()> {
    let asset = AudioAsset::open(input)?;
    let channels = asset.channels().clamp(1, 2);
    let mut stretcher = TimeStretcher::new(speed);
    let mut writer = WavWriter::create(output, channels, SAMPLE_RATE)?;
    let frames = asset.frames();
    let chunk = 4096usize;
    let mut in_stereo = Vec::with_capacity(chunk * 2);
    let mut out_stereo = vec![0.0f32; chunk * 4];
    let mut out_mono = Vec::with_capacity(chunk * 2);

    let mut pos = 0usize;
    while pos < frames {
        let n = (frames - pos).min(chunk);
        in_stereo.clear();
        for i in 0..n {
            let f = pos + i;
            if channels == 1 {
                let s = asset.sample(f, 0);
                in_stereo.push(s);
                in_stereo.push(s);
            } else {
                in_stereo.push(asset.sample(f, 0));
                in_stereo.push(asset.sample(f, 1));
            }
        }
        stretcher.push_interleaved(&in_stereo);
        write_drained(&mut stretcher, &mut out_stereo, &mut out_mono, channels, &mut writer)?;
        pos += n;
    }

    // 尾部补零刷新滞留缓冲（TimeStretcher 无显式 flush，按 0.5*WINDOW 推静音尾窗）
    let tail_zeros = vec![0.0f32; 4096 * 2];
    stretcher.push_interleaved(&tail_zeros);
    write_drained(&mut stretcher, &mut out_stereo, &mut out_mono, channels, &mut writer)?;
    writer.finish()?;
    Ok(())
}

fn write_drained(
    stretcher: &mut TimeStretcher,
    out_stereo: &mut [f32],
    out_mono: &mut Vec<f32>,
    channels: u16,
    writer: &mut WavWriter,
) -> anyhow::Result<()> {
    loop {
        let read_frames = stretcher.pop_interleaved(out_stereo);
        if read_frames == 0 {
            break;
        }
        if channels == 1 {
            out_mono.clear();
            for pair in out_stereo[..read_frames * 2].as_chunks::<2>().0 {
                out_mono.push((pair[0] + pair[1]) * 0.5);
            }
            writer.write(out_mono)?;
        } else {
            writer.write(&out_stereo[..read_frames * 2])?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::write_wav;
    use std::f32::consts::TAU;

    #[test]
    fn speed_normalization_and_cache_key_roundtrip() {
        assert_eq!(normalize_speed(f32::NAN), 1.0);
        assert_eq!(normalize_speed(0.2), 0.5);
        assert_eq!(normalize_speed(3.5), 2.0);
        assert_eq!(normalize_speed(1.003), 1.0);
        assert!(is_normal_speed(1.0));
        assert!(!is_normal_speed(1.25));

        let key = cache_key("take-1.wav", 1.25);
        assert_eq!(key, "__speed_125x__take-1.wav");
        assert_eq!(parse_cache_key(&key), Some((125, "take-1.wav")));
        assert_eq!(parse_cache_key("take-1.wav"), None);
        assert_eq!(cache_filename("take-1.wav", 1.25), "125x-take-1.wav");
    }

    #[test]
    fn wsola_speed_render_scales_duration() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.wav");
        let dst = dir.path().join("dst.wav");
        let total = SAMPLE_RATE as usize * 2;
        let samples: Vec<f32> = (0..total)
            .map(|i| 0.3 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin())
            .collect();
        write_wav(&src, &samples, 1, SAMPLE_RATE).unwrap();

        render_speed_wav(None, &src, &dst, 1.5).unwrap();
        let out = AudioAsset::open(&dst).unwrap();
        let expected = (total as f64 / 1.5) as isize;
        assert!(
            (out.frames() as isize - expected).abs() < 6000,
            "got {} frames, expected ~{expected}",
            out.frames()
        );
    }

    #[test]
    fn concurrent_speed_renders_to_same_output_succeed() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.wav");
        let dst = dir.path().join("dst.wav");
        let total = SAMPLE_RATE as usize;
        let samples: Vec<f32> = (0..total)
            .map(|i| 0.25 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin())
            .collect();
        write_wav(&src, &samples, 1, SAMPLE_RATE).unwrap();

        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..4)
                .map(|_| {
                    let s = &src;
                    let d = &dst;
                    scope.spawn(move || render_speed_wav(None, s, d, 1.25))
                })
                .collect();
            for handle in handles {
                handle.join().unwrap().unwrap();
            }
        });

        let out = AudioAsset::open(&dst).unwrap();
        assert!(out.frames() > 0);
    }
}
