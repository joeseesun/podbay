/**
 * [INPUT]: 依赖 podcast_core::ffmpeg、mixer、wav；依赖 crate::recorder::RawTake 与 store::new_id；依赖 base64 解码封面 PNG
 * [OUTPUT]: 导出 import_voice、import_music、drift_effective_rate、finalize_take、ExportOptions、decode_png_base64、format_supports_cover、build_export_args、loudnorm_filter 与 export_audio
 * [POS]: 音频解码导入、多麦时钟漂移校准与两遍 EBU R128 母带导出层；导出 mp3 / m4a / flac 时自动写入标题、主播、播客专辑与内嵌 1:1 封面图
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Context;
use podcast_core::ffmpeg;
use podcast_core::mixer::{Mixer, render_to_wav};
use podcast_core::wav::{AudioAsset, SAMPLE_RATE, WavWriter};
use serde::Deserialize;
use serde_json::Value;

use crate::recorder::RawTake;
use crate::store;

pub struct Imported {
    pub file: String,
    pub name: String,
    pub duration: f64,
}

fn stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| "音频".into())
}

fn unique_name(prefix: &str) -> String {
    format!("{prefix}-{}.wav", store::new_id())
}

/// Decodes any audio or video file into the project as 48 kHz mono. With
/// `split`, a two-channel file (one speaker per channel, as many field
/// recorders write) becomes two tracks.
pub fn import_voice(
    ffmpeg_path: &Path,
    source: &Path,
    assets: &Path,
    split: bool,
) -> anyhow::Result<Vec<Imported>> {
    let name = stem(source);
    if !split {
        let file = unique_name("voice");
        ffmpeg::decode_to_wav(ffmpeg_path, source, &assets.join(&file), 1)?;
        let duration = AudioAsset::open(&assets.join(&file))?.duration();
        return Ok(vec![Imported {
            file,
            name,
            duration,
        }]);
    }
    let temp = assets.join(unique_name("split-tmp"));
    ffmpeg::decode_to_wav(ffmpeg_path, source, &temp, 2)?;
    let result = (|| {
        let stereo = AudioAsset::open(&temp)?;
        let mut out = Vec::new();
        for (channel, label) in [(0usize, "左"), (1usize, "右")] {
            let file = unique_name("voice");
            let mut writer = WavWriter::create(&assets.join(&file), 1, SAMPLE_RATE)?;
            let mut block = Vec::with_capacity(SAMPLE_RATE as usize);
            let frames = stereo.frames();
            let mut at = 0;
            while at < frames {
                let end = (at + SAMPLE_RATE as usize).min(frames);
                block.clear();
                block.extend((at..end).map(|frame| stereo.sample(frame, channel)));
                writer.write(&block)?;
                at = end;
            }
            writer.finish()?;
            out.push(Imported {
                file,
                name: format!("{name}（{label}）"),
                duration: stereo.duration(),
            });
        }
        Ok(out)
    })();
    let _ = std::fs::remove_file(&temp);
    result
}

pub fn import_music(ffmpeg_path: &Path, source: &Path, assets: &Path) -> anyhow::Result<Imported> {
    let file = unique_name("music");
    ffmpeg::decode_to_wav(ffmpeg_path, source, &assets.join(&file), 2)?;
    let duration = AudioAsset::open(&assets.join(&file))?.duration();
    Ok(Imported {
        file,
        name: stem(source),
        duration,
    })
}

/// Computes the effective sample rate needed to align a secondary USB device's
/// crystal clock to the primary device's recording duration. Returns `None`
/// when drift is below 2 ms or outside realistic quartz tolerance (±2%).
pub fn drift_effective_rate(
    take_frames: u64,
    nominal_rate: u32,
    reference_duration: f64,
) -> Option<(f64, f64)> {
    if reference_duration < 5.0 || take_frames == 0 || nominal_rate == 0 {
        return None;
    }
    let nominal_dur = take_frames as f64 / f64::from(nominal_rate);
    let drift_ms = (nominal_dur - reference_duration).abs() * 1000.0;
    if drift_ms < 2.0 {
        return None;
    }
    let effective = take_frames as f64 / reference_duration;
    let ratio = effective / f64::from(nominal_rate);
    if !(0.98..=1.02).contains(&ratio) {
        return None;
    }
    Some((effective, drift_ms))
}

/// Moves a raw take into the project at 48 kHz, resampling when the device ran
/// at another rate or drifted relative to the primary USB clock.
pub fn finalize_take(
    ffmpeg_path: Option<&Path>,
    take: &RawTake,
    assets: &Path,
    effective_rate: Option<f64>,
) -> anyhow::Result<Option<Imported>> {
    if take.frames < u64::from(take.rate / 10) {
        let _ = std::fs::remove_file(&take.path);
        return Ok(None);
    }
    let file = unique_name("rec");
    let target = assets.join(&file);
    if let Some(eff_rate) = effective_rate {
        let ffmpeg_path = ffmpeg_path.context("需要 ffmpeg 才能校准多麦克风时钟漂移")?;
        let filter = format!("asetrate={eff_rate:.4},aresample={SAMPLE_RATE}");
        ffmpeg::run(
            ffmpeg_path,
            [
                OsStr::new("-v"),
                OsStr::new("error"),
                OsStr::new("-i"),
                take.path.as_os_str(),
                OsStr::new("-af"),
                OsStr::new(&filter),
                OsStr::new("-ac"),
                OsStr::new("1"),
                OsStr::new("-ar"),
                OsStr::new(&SAMPLE_RATE.to_string()),
                OsStr::new("-c:a"),
                OsStr::new("pcm_f32le"),
                target.as_os_str(),
            ],
        )?;
        let _ = std::fs::remove_file(&take.path);
    } else if take.rate == SAMPLE_RATE {
        std::fs::rename(&take.path, &target)?;
    } else {
        let ffmpeg_path = ffmpeg_path.context("需要 ffmpeg 才能把录音转换为 48 kHz")?;
        ffmpeg::decode_to_wav(ffmpeg_path, &take.path, &target, 1)?;
        let _ = std::fs::remove_file(&take.path);
    }
    let duration = AudioAsset::open(&target)?.duration();
    Ok(Some(Imported {
        file,
        name: take.spec.name.clone(),
        duration,
    }))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExportOptions {
    pub path: String,
    pub format: String,
    pub normalize: bool,
    pub target_lufs: f32,
    pub stereo: bool,
    pub bitrate: u32,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub comment: String,
    /// 可选 1:1 封面 PNG（base64 或 data URL），导出 mp3 / m4a / flac 时自动嵌入音频标签
    pub cover_png_base64: Option<String>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            path: String::new(),
            format: "mp3".into(),
            normalize: true,
            target_lufs: -16.0,
            stereo: true,
            bitrate: 192,
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            comment: String::new(),
            cover_png_base64: None,
        }
    }
}

/// 解码 base64 或 data:image/png;base64,... 为 PNG 原始字节
pub fn decode_png_base64(raw: &str) -> anyhow::Result<Vec<u8>> {
    use base64::Engine;
    let clean = raw.strip_prefix("data:image/png;base64,").unwrap_or(raw).trim();
    base64::engine::general_purpose::STANDARD
        .decode(clean)
        .context("封面图片编码无效")
}

/// 判断格式是否支持内嵌封面流（WAV 仅保留文本标签）
pub fn format_supports_cover(format: &str) -> bool {
    matches!(format, "mp3" | "m4a" | "flac")
}

/// 组装 FFmpeg 音频编码、元数据与封面嵌入参数（纯函数便于单测验证）
pub fn build_export_args(
    mix: &Path,
    cover: Option<&Path>,
    output: &Path,
    filters: &[String],
    channels: u16,
    options: &ExportOptions,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-v".into(),
        "error".into(),
        "-i".into(),
        mix.to_string_lossy().into_owned(),
    ];
    let embed_cover = cover.filter(|_| format_supports_cover(options.format.as_str()));
    if let Some(cover_path) = embed_cover {
        args.extend(["-i".into(), cover_path.to_string_lossy().into_owned()]);
        args.extend(["-map".into(), "0:a".into(), "-map".into(), "1:v".into()]);
    }
    if !filters.is_empty() {
        args.push("-af".into());
        args.push(filters.join(","));
    }
    args.extend([
        "-ar".into(),
        SAMPLE_RATE.to_string(),
        "-ac".into(),
        channels.to_string(),
    ]);

    for (key, value) in [
        ("title", options.title.trim()),
        ("artist", options.artist.trim()),
        ("album", options.album.trim()),
        ("comment", options.comment.trim()),
    ] {
        if !value.is_empty() {
            args.push("-metadata".into());
            args.push(format!("{key}={value}"));
        }
    }
    args.push("-metadata".into());
    args.push("genre=Podcast".into());

    let bitrate = format!("{}k", options.bitrate.clamp(64, 320));
    match options.format.as_str() {
        "wav" => args.extend(["-c:a".into(), "pcm_s24le".into()]),
        "flac" => args.extend(["-c:a".into(), "flac".into()]),
        "m4a" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), bitrate]),
        _ => args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), bitrate]),
    }

    if embed_cover.is_some() {
        args.extend(["-c:v".into(), "png".into(), "-disposition:v".into(), "attached_pic".into()]);
        if options.format == "mp3" || !matches!(options.format.as_str(), "wav" | "flac" | "m4a") {
            args.extend([
                "-id3v2_version".into(),
                "3".into(),
                "-metadata:s:v".into(),
                "title=Album cover".into(),
                "-metadata:s:v".into(),
                "comment=Cover (front)".into(),
            ]);
        }
    }
    args.push(output.to_string_lossy().into_owned());
    args
}

fn loudnorm_stats(stderr: &str) -> Option<Value> {
    let start = stderr.rfind('{')?;
    let end = stderr[start..].find('}')? + start;
    serde_json::from_str(&stderr[start..=end]).ok()
}

fn stat(stats: &Value, key: &str) -> Option<f64> {
    stats
        .get(key)?
        .as_str()?
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
}

/// Two-pass EBU R128 normalisation in linear mode, so the whole episode gets
/// one gain change instead of a pumping dynamic one.
pub(crate) fn loudnorm_filter(
    ffmpeg_path: &Path,
    input: &Path,
    target: f32,
    true_peak: f32,
) -> anyhow::Result<Option<String>> {
    let measure = format!("loudnorm=I={target}:TP={true_peak}:LRA=11:print_format=json");
    let stderr = ffmpeg::run(
        ffmpeg_path,
        [
            OsStr::new("-i"),
            input.as_os_str(),
            OsStr::new("-af"),
            OsStr::new(&measure),
            OsStr::new("-f"),
            OsStr::new("null"),
            OsStr::new("-"),
        ],
    )?;
    let Some(stats) = loudnorm_stats(&stderr) else {
        return Ok(None);
    };
    let (Some(i), Some(tp), Some(lra), Some(thresh), Some(offset)) = (
        stat(&stats, "input_i"),
        stat(&stats, "input_tp"),
        stat(&stats, "input_lra"),
        stat(&stats, "input_thresh"),
        stat(&stats, "target_offset"),
    ) else {
        return Ok(None);
    };
    if i < -70.0 {
        return Ok(None);
    }
    Ok(Some(format!(
        "loudnorm=I={target}:TP={true_peak}:LRA=11:measured_I={i}:measured_TP={tp}:measured_LRA={lra}:measured_thresh={thresh}:offset={offset}:linear=true"
    )))
}

pub fn export_audio(
    ffmpeg_path: &Path,
    mixer: &Mixer,
    cache: &Path,
    options: &ExportOptions,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &AtomicBool,
) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(mixer.total_frames() > 0, "没有可导出的音频");
    let output = PathBuf::from(&options.path);
    anyhow::ensure!(!options.path.trim().is_empty(), "请选择导出位置");
    std::fs::create_dir_all(cache)?;
    let mix = cache.join(format!("export-{}.wav", store::new_id()));
    let cover_tmp = options
        .cover_png_base64
        .as_deref()
        .filter(|raw| !raw.trim().is_empty() && format_supports_cover(options.format.as_str()))
        .map(|raw| -> anyhow::Result<PathBuf> {
            let bytes = decode_png_base64(raw)?;
            let path = cache.join(format!("cover-{}.png", store::new_id()));
            std::fs::write(&path, bytes)?;
            Ok(path)
        })
        .transpose()?;
    let channels = if options.stereo { 2 } else { 1 };
    let result = (|| {
        render_to_wav(
            mixer,
            &mix,
            channels,
            &mut |value| progress(value * 0.6, "混音中"),
            cancel,
        )?;
        let mut filters = Vec::new();
        if options.normalize {
            progress(0.62, "测量响度");
            if let Some(filter) = loudnorm_filter(ffmpeg_path, &mix, options.target_lufs, -1.5)? {
                filters.push(filter);
            }
        }
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "已取消");
        progress(0.8, if cover_tmp.is_some() { "编码并写入封面" } else { "编码中" });
        let args = build_export_args(&mix, cover_tmp.as_deref(), &output, &filters, channels, options);
        ffmpeg::run(ffmpeg_path, &args)?;
        Ok(output.clone())
    })();
    let _ = std::fs::remove_file(&mix);
    if let Some(cover_path) = cover_tmp {
        let _ = std::fs::remove_file(&cover_path);
    }
    result
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn parses_second_pass_stats() {
        let stderr = "x\n{\n\"input_i\" : \"-24.10\",\n\"input_tp\" : \"-3.2\",\n\"input_lra\" : \"5.1\",\n\"input_thresh\" : \"-34.5\",\n\"target_offset\" : \"0.3\"\n}";
        let stats = super::loudnorm_stats(stderr).unwrap();
        assert_eq!(super::stat(&stats, "input_i"), Some(-24.1));
        assert_eq!(super::stat(&stats, "target_offset"), Some(0.3));
    }

    #[test]
    fn detects_usb_clock_drift_within_bounds() {
        let ref_dur = 3600.0;
        let frames = ((3600.12) * 48_000.0) as u64;
        let (eff, drift_ms) = super::drift_effective_rate(frames, 48_000, ref_dur).unwrap();
        assert!((drift_ms - 120.0).abs() < 1.0);
        assert!(eff > 48_000.0 && eff < 48_010.0);
        assert!(super::drift_effective_rate(48_000 * 60 + 20, 48_000, 60.0).is_none());
        assert!(super::drift_effective_rate(48_000 * 54, 48_000, 60.0).is_none());
    }

    #[test]
    fn builds_id3_cover_and_metadata_args_for_mp3_and_skips_cover_for_wav() {
        let mix = Path::new("/tmp/mix.wav");
        let cover = Path::new("/tmp/cover.png");
        let opts = super::ExportOptions {
            path: "/tmp/ep.mp3".into(),
            format: "mp3".into(),
            title: "第一期".into(),
            artist: "乔木".into(),
            album: "乔木播客".into(),
            comment: "聊产品与 AI".into(),
            ..Default::default()
        };
        let mp3_args = super::build_export_args(mix, Some(cover), Path::new("/tmp/ep.mp3"), &[], 2, &opts);
        assert!(mp3_args.contains(&"1:v".to_string()));
        assert!(mp3_args.contains(&"attached_pic".to_string()));
        assert!(mp3_args.contains(&"album=乔木播客".to_string()));
        assert!(mp3_args.contains(&"artist=乔木".to_string()));
        assert!(mp3_args.contains(&"genre=Podcast".to_string()));

        let wav_opts = super::ExportOptions { format: "wav".into(), ..opts };
        let wav_args = super::build_export_args(mix, Some(cover), Path::new("/tmp/ep.wav"), &[], 2, &wav_opts);
        assert!(!wav_args.contains(&"1:v".to_string()));
        assert!(wav_args.contains(&"album=乔木播客".to_string()));
    }
}
