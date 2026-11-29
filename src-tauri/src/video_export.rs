/**
 * [INPUT]: 依赖 podcast_core::{ffmpeg, mixer::{MixState, Mixer}, wav::{SAMPLE_RATE, WavWriter}}、crate::{commands::CmdResult, media, state::AppState, store}；依赖 tauri::{State, ipc::{InvokeBody, Request}}
 * [OUTPUT]: 导出 ActiveExport、VideoEncoder、build_video_args、compute_envelope_and_optional_wav 与 6 个视频导出 IPC 命令（video_envelope、video_export_static、video_export_start、video_export_push、video_export_finish、video_export_cancel）
 * [POS]: 发布台「分享视频」后端渲染与高速编码管道：静态封面路径直接用 2 fps + VideoToolbox/x264 秒级封装；动态波形与逐字字幕路径由前端 Canvas 渲染 RGBA 经 Tauri 二进制裸流推入 FFmpeg 管道
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;

use anyhow::Context;
use podcast_core::ffmpeg;
use podcast_core::mixer::{MixState, Mixer};
use podcast_core::wav::{SAMPLE_RATE, WavWriter};
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::{InvokeBody, Request};

use crate::commands::CmdResult;
use crate::media;
use crate::state::AppState;
use crate::store;

const PREROLL_FRAMES: i64 = (SAMPLE_RATE / 2) as i64;
const RENDER_BLOCK: usize = SAMPLE_RATE as usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoEncoder {
    VideoToolbox,
    Libx264,
}

#[derive(Clone, Debug, Default)]
pub struct VideoMeta {
    pub title: String,
    pub artist: String,
    pub album: String,
}

pub enum VideoArgMode<'a> {
    Static {
        poster_path: &'a Path,
        audio_path: &'a Path,
    },
    Dynamic {
        width: u32,
        height: u32,
        fps: u32,
        audio_path: &'a Path,
    },
}

pub struct ActiveExport {
    pub expected_frame_bytes: usize,
    pub output_path: PathBuf,
    pub wav_path: PathBuf,
    pub sender: Option<SyncSender<Vec<u8>>>,
    pub writer: Option<JoinHandle<anyhow::Result<()>>>,
    pub stderr_thread: Option<JoinHandle<String>>,
    pub child: Option<Child>,
}

impl Drop for ActiveExport {
    fn drop(&mut self) {
        self.sender.take();
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_file(&self.wav_path);
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaticVideoRequest {
    pub project_id: String,
    pub path: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub poster_png_base64: String,
    pub normalize: bool,
    pub target_lufs: f32,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicVideoStartRequest {
    pub project_id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub start_sec: f64,
    pub end_sec: f64,
    pub normalize: bool,
    pub target_lufs: f32,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoStartResponse {
    pub job_id: String,
    pub total_frames: u32,
    pub duration: f64,
    pub envelope: Vec<f32>,
    pub encoder: String,
}

fn encoder_cache() -> &'static Mutex<Option<(PathBuf, VideoEncoder)>> {
    static CACHE: OnceLock<Mutex<Option<(PathBuf, VideoEncoder)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn detect_video_encoder(ffmpeg_path: &Path) -> VideoEncoder {
    if let Ok(guard) = encoder_cache().lock()
        && let Some((cached_path, enc)) = guard.as_ref()
        && cached_path == ffmpeg_path
    {
        return *enc;
    }
    let has_vt = Command::new(ffmpeg_path)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|out| out.status.success())
        .is_some_and(|out| String::from_utf8_lossy(&out.stdout).contains("h264_videotoolbox"));
    let enc = if has_vt {
        VideoEncoder::VideoToolbox
    } else {
        VideoEncoder::Libx264
    };
    if let Ok(mut guard) = encoder_cache().lock() {
        *guard = Some((ffmpeg_path.to_path_buf(), enc));
    }
    enc
}

pub fn build_video_args(
    mode: VideoArgMode<'_>,
    encoder: VideoEncoder,
    filters: &[String],
    meta: &VideoMeta,
    output: &Path,
) -> Vec<String> {
    let mut args = vec!["-v".into(), "error".into()];
    let is_static = matches!(mode, VideoArgMode::Static { .. });
    match mode {
        VideoArgMode::Static {
            poster_path,
            audio_path,
        } => {
            args.extend([
                "-loop".into(),
                "1".into(),
                "-framerate".into(),
                "2".into(),
                "-i".into(),
                poster_path.to_string_lossy().into_owned(),
                "-i".into(),
                audio_path.to_string_lossy().into_owned(),
            ]);
        }
        VideoArgMode::Dynamic {
            width,
            height,
            fps,
            audio_path,
        } => {
            args.extend([
                "-f".into(),
                "rawvideo".into(),
                "-pix_fmt".into(),
                "rgba".into(),
                "-s".into(),
                format!("{width}x{height}"),
                "-r".into(),
                fps.to_string(),
                "-i".into(),
                "pipe:0".into(),
                "-i".into(),
                audio_path.to_string_lossy().into_owned(),
            ]);
        }
    }

    if !filters.is_empty() {
        args.push("-af".into());
        args.push(filters.join(","));
    }

    match encoder {
        VideoEncoder::VideoToolbox => {
            let bitrate = if is_static { "2500k" } else { "5500k" };
            args.extend([
                "-c:v".into(),
                "h264_videotoolbox".into(),
                "-b:v".into(),
                bitrate.into(),
                "-allow_sw".into(),
                "1".into(),
            ]);
        }
        VideoEncoder::Libx264 => {
            args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "fast".into(), "-crf".into(), "20".into()]);
            if is_static {
                args.extend(["-tune".into(), "stillimage".into()]);
            }
        }
    }

    args.extend([
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "256k".into(),
        "-ac".into(),
        "2".into(),
        "-ar".into(),
        SAMPLE_RATE.to_string(),
        "-shortest".into(),
        "-movflags".into(),
        "+faststart".into(),
    ]);

    for (key, value) in [
        ("title", meta.title.trim()),
        ("artist", meta.artist.trim()),
        ("album", meta.album.trim()),
    ] {
        if !value.is_empty() {
            args.push("-metadata".into());
            args.push(format!("{key}={value}"));
        }
    }
    args.push("-metadata".into());
    args.push("genre=Podcast".into());
    args.push(output.to_string_lossy().into_owned());
    args
}

/// 渲染区间 `[start_sec, end_sec]` 的立体声浮点混音（可选写 WAV）与按视频帧率采样的归一化响度包络。
/// 在 `start_frame` 前预滚 0.5 秒 MixState，保证切片起点的配乐闪避平滑连续。
pub fn compute_envelope_and_optional_wav(
    mixer: &Mixer,
    wav_path: Option<&Path>,
    start_sec: f64,
    end_sec: f64,
    fps: u32,
    cancel: &AtomicBool,
) -> anyhow::Result<(Vec<f32>, f64)> {
    let total = mixer.total_frames().max(0);
    anyhow::ensure!(total > 0, "没有可导出的音频");
    let fps = fps.clamp(1, 60);
    let rate = f64::from(SAMPLE_RATE);
    let start_frame = (start_sec.max(0.0) * rate).round() as i64;
    let clamped_start = start_frame.min(total - 1).max(0);
    let raw_end = (end_sec * rate).round() as i64;
    let clamped_end = raw_end.clamp(clamped_start + 1, total);
    let slice_frames = clamped_end - clamped_start;
    let slice_duration = slice_frames as f64 / rate;
    anyhow::ensure!(slice_frames > 0, "导出区间为空");

    let mut mix_state = MixState::default();
    let preroll_start = (clamped_start - PREROLL_FRAMES).max(0);
    let mut buffer = vec![0.0f32; RENDER_BLOCK * 2];
    let mut at = preroll_start;
    while at < clamped_start {
        if cancel.load(Ordering::Relaxed) {
            anyhow::bail!("已取消");
        }
        let n = ((clamped_start - at) as usize).min(RENDER_BLOCK);
        mixer.render(at, &mut buffer[..n * 2], &mut mix_state);
        at += n as i64;
    }

    let video_frames = ((slice_frames as f64 * f64::from(fps) / rate).ceil().max(1.0)) as usize;
    let mut sum_sq = vec![0.0f64; video_frames];
    let mut counts = vec![0usize; video_frames];

    let mut writer = match wav_path {
        Some(path) => Some(WavWriter::create(path, 2, SAMPLE_RATE)?),
        None => None,
    };

    at = clamped_start;
    while at < clamped_end {
        if cancel.load(Ordering::Relaxed) {
            anyhow::bail!("已取消");
        }
        let n = ((clamped_end - at) as usize).min(RENDER_BLOCK);
        let slice = &mut buffer[..n * 2];
        mixer.render(at, slice, &mut mix_state);
        if let Some(w) = writer.as_mut() {
            w.write(slice)?;
        }
        let rel_base = at - clamped_start;
        let (pairs, _) = slice.as_chunks::<2>();
        for (i, pair) in pairs.iter().enumerate() {
            let rel_sample = rel_base + i as i64;
            let bin = ((rel_sample * i64::from(fps) / i64::from(SAMPLE_RATE)) as usize)
                .min(video_frames - 1);
            let mono = 0.5 * f64::from(pair[0] + pair[1]);
            sum_sq[bin] += mono * mono;
            counts[bin] += 1;
        }
        at += n as i64;
    }
    if let Some(w) = writer {
        w.finish()?;
    }

    let rms: Vec<f32> = sum_sq
        .into_iter()
        .zip(counts)
        .map(|(sq, count)| {
            if count == 0 {
                0.0
            } else {
                (sq / count as f64).sqrt() as f32
            }
        })
        .collect();
    Ok((normalize_envelope(&rms), slice_duration))
}

fn normalize_envelope(rms: &[f32]) -> Vec<f32> {
    if rms.is_empty() {
        return Vec::new();
    }
    let mut sorted = rms.to_vec();
    sorted.sort_by(f32::total_cmp);
    let idx = ((sorted.len() - 1) * 95) / 100;
    let peak = sorted[idx].max(0.05);
    rms.iter()
        .map(|&v| {
            let scaled = (v / peak).clamp(0.0, 1.0);
            let curved = scaled.powf(0.65);
            0.04 + 0.96 * curved
        })
        .collect()
}

fn finish_export_inner(mut job: ActiveExport) -> anyhow::Result<String> {
    job.sender.take();
    if let Some(writer) = job.writer.take() {
        writer
            .join()
            .map_err(|_| anyhow::anyhow!("视频帧写入线程异常退出"))??;
    }
    let stderr = job
        .stderr_thread
        .take()
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if let Some(mut child) = job.child.take() {
        let status = child.wait().context("等待 ffmpeg 结束失败")?;
        if !status.success() {
            let tail: String = stderr.lines().rev().take(6).collect::<Vec<_>>().join("\n");
            anyhow::bail!("视频编码失败: {tail}");
        }
    }
    let _ = std::fs::remove_file(&job.wav_path);
    Ok(job.output_path.to_string_lossy().into_owned())
}

struct DynamicSpawnSpec<'a> {
    ffmpeg_path: &'a Path,
    width: u32,
    height: u32,
    fps: u32,
    wav_path: &'a Path,
    filters: &'a [String],
    meta: &'a VideoMeta,
    output: &'a Path,
    encoder: VideoEncoder,
}

fn spawn_dynamic_ffmpeg(spec: DynamicSpawnSpec<'_>) -> anyhow::Result<ActiveExport> {
    let args = build_video_args(
        VideoArgMode::Dynamic {
            width: spec.width,
            height: spec.height,
            fps: spec.fps,
            audio_path: spec.wav_path,
        },
        spec.encoder,
        spec.filters,
        spec.meta,
        spec.output,
    );
    let mut child = Command::new(spec.ffmpeg_path)
        .args(["-hide_banner", "-y"])
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("无法启动 ffmpeg 进行视频编码")?;

    let mut stdin = child.stdin.take().context("无法获取 ffmpeg 标准输入管道")?;
    let mut stderr_pipe = child.stderr.take();
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });

    let (tx, rx) = sync_channel::<Vec<u8>>(4);
    let writer = std::thread::spawn(move || -> anyhow::Result<()> {
        for frame in rx {
            stdin.write_all(&frame).context("向 ffmpeg 写入视频帧失败")?;
        }
        stdin.flush().ok();
        drop(stdin);
        Ok(())
    });

    let expected_frame_bytes = (spec.width as usize)
        .checked_mul(spec.height as usize)
        .and_then(|px| px.checked_mul(4))
        .context("视频分辨率过大")?;

    Ok(ActiveExport {
        expected_frame_bytes,
        output_path: spec.output.to_path_buf(),
        wav_path: spec.wav_path.to_path_buf(),
        sender: Some(tx),
        writer: Some(writer),
        stderr_thread: Some(stderr_thread),
        child: Some(child),
    })
}

#[tauri::command]
pub async fn video_envelope(
    state: State<'_, AppState>,
    project_id: String,
    start_sec: f64,
    end_sec: f64,
    fps: u32,
) -> CmdResult<Vec<f32>> {
    let state_ref = state.inner();
    let mixer = state_ref.build_mixer(&project_id).map_err(|e| format!("{e:#}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let cancel = AtomicBool::new(false);
        let (env, _) =
            compute_envelope_and_optional_wav(&mixer, None, start_sec, end_sec, fps, &cancel)?;
        Ok::<_, anyhow::Error>(env)
    })
    .await
    .map_err(|e| format!("波形包络计算中断: {e}"))?
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn video_export_static(
    state: State<'_, AppState>,
    request: StaticVideoRequest,
) -> CmdResult<String> {
    let ffmpeg_path = state.ffmpeg().map_err(|e| format!("{e:#}"))?;
    let dir = state
        .project_dir(&request.project_id)
        .map_err(|e| format!("{e:#}"))?;
    let mixer = state
        .build_mixer(&request.project_id)
        .map_err(|e| format!("{e:#}"))?;

    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<String> {
        anyhow::ensure!(!request.path.trim().is_empty(), "请选择导出位置");
        let output = PathBuf::from(&request.path);
        if let Some(parent) = output.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let cache = store::cache_dir(&dir);
        std::fs::create_dir_all(&cache)?;

        let stamp = store::new_id();
        let wav_path = cache.join(format!("vslice-{stamp}.wav"));
        let poster_path = cache.join(format!("vposter-{stamp}.png"));
        let png_bytes = media::decode_png_base64(&request.poster_png_base64)?;
        std::fs::write(&poster_path, png_bytes)?;

        let result = (|| -> anyhow::Result<String> {
            let cancel = AtomicBool::new(false);
            compute_envelope_and_optional_wav(
                &mixer,
                Some(&wav_path),
                request.start_sec,
                request.end_sec,
                2,
                &cancel,
            )?;
            let mut filters = Vec::new();
            if request.normalize
                && let Some(filter) =
                    media::loudnorm_filter(&ffmpeg_path, &wav_path, request.target_lufs, -1.0)?
            {
                filters.push(filter);
            }
            let meta = VideoMeta {
                title: request.title.clone(),
                artist: request.artist.clone(),
                album: request.album.clone(),
            };
            let encoder = detect_video_encoder(&ffmpeg_path);
            let args = build_video_args(
                VideoArgMode::Static {
                    poster_path: &poster_path,
                    audio_path: &wav_path,
                },
                encoder,
                &filters,
                &meta,
                &output,
            );
            if let Err(err) = ffmpeg::run(&ffmpeg_path, &args) {
                if encoder == VideoEncoder::VideoToolbox {
                    let fallback_args = build_video_args(
                        VideoArgMode::Static {
                            poster_path: &poster_path,
                            audio_path: &wav_path,
                        },
                        VideoEncoder::Libx264,
                        &filters,
                        &meta,
                        &output,
                    );
                    ffmpeg::run(&ffmpeg_path, &fallback_args)
                        .with_context(|| format!("VideoToolbox 与 x264 均失败（{err:#}）"))?;
                } else {
                    return Err(err);
                }
            }
            Ok(output.to_string_lossy().into_owned())
        })();

        let _ = std::fs::remove_file(&wav_path);
        let _ = std::fs::remove_file(&poster_path);
        result
    })
    .await
    .map_err(|e| format!("静态视频导出任务异常: {e}"))?
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn video_export_start(
    state: State<'_, AppState>,
    request: DynamicVideoStartRequest,
) -> CmdResult<VideoStartResponse> {
    if request.width == 0 || request.height == 0 || !request.width.is_multiple_of(2) || !request.height.is_multiple_of(2) {
        return Err("视频宽高必须为正偶数".into());
    }
    if !(1..=60).contains(&request.fps) {
        return Err("帧率需在 1–60 fps 之间".into());
    }
    if request.path.trim().is_empty() {
        return Err("请选择导出位置".into());
    }
    let ffmpeg_path = state.ffmpeg().map_err(|e| format!("{e:#}"))?;
    let dir = state
        .project_dir(&request.project_id)
        .map_err(|e| format!("{e:#}"))?;
    let mixer = state
        .build_mixer(&request.project_id)
        .map_err(|e| format!("{e:#}"))?;

    let job_id = store::new_id();
    let cache = store::cache_dir(&dir);
    let wav_path = cache.join(format!("vdyn-{job_id}.wav"));
    let output = PathBuf::from(&request.path);
    let req_clone = request.clone();
    let wav_clone = wav_path.clone();

    let (active, total_frames, duration, envelope, encoder_label) =
        tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<_> {
            if let Some(parent) = output.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::create_dir_all(&cache)?;
            let cancel = AtomicBool::new(false);
            let (envelope, duration) = compute_envelope_and_optional_wav(
                &mixer,
                Some(&wav_clone),
                req_clone.start_sec,
                req_clone.end_sec,
                req_clone.fps,
                &cancel,
            )?;
            let mut filters = Vec::new();
            if req_clone.normalize
                && let Some(filter) = media::loudnorm_filter(
                    &ffmpeg_path,
                    &wav_clone,
                    req_clone.target_lufs,
                    -1.0,
                )?
            {
                filters.push(filter);
            }
            let encoder = detect_video_encoder(&ffmpeg_path);
            let meta = VideoMeta {
                title: req_clone.title,
                artist: req_clone.artist,
                album: req_clone.album,
            };
            let active = spawn_dynamic_ffmpeg(DynamicSpawnSpec {
                ffmpeg_path: &ffmpeg_path,
                width: req_clone.width,
                height: req_clone.height,
                fps: req_clone.fps,
                wav_path: &wav_clone,
                filters: &filters,
                meta: &meta,
                output: &output,
                encoder,
            })?;
            let total_frames = ((duration * f64::from(req_clone.fps)).round().max(1.0)) as u32;
            let enc_label = match encoder {
                VideoEncoder::VideoToolbox => "h264_videotoolbox",
                VideoEncoder::Libx264 => "libx264",
            };
            Ok((active, total_frames, duration, envelope, enc_label.to_string()))
        })
        .await
        .map_err(|e| format!("初始化视频导出失败: {e}"))?
        .map_err(|e| {
            let _ = std::fs::remove_file(&wav_path);
            format!("{e:#}")
        })?;

    state
        .video_exports
        .lock()
        .unwrap()
        .insert(job_id.clone(), active);

    Ok(VideoStartResponse {
        job_id,
        total_frames,
        duration,
        envelope,
        encoder: encoder_label,
    })
}

#[tauri::command]
pub async fn video_export_push(
    state: State<'_, AppState>,
    req: Request<'_>,
) -> CmdResult<()> {
    let job_id = req
        .headers()
        .get("x-job-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| "缺少 x-job-id 请求头".to_string())?;
    let bytes = match req.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => return Err("视频帧需要二进制 Raw 载荷".into()),
    };
    let (sender, expected) = {
        let guard = state.video_exports.lock().unwrap();
        let active = guard
            .get(&job_id)
            .ok_or_else(|| "视频导出任务不存在或已取消".to_string())?;
        let sender = active
            .sender
            .clone()
            .ok_or_else(|| "视频管道已关闭".to_string())?;
        (sender, active.expected_frame_bytes)
    };
    if bytes.len() != expected {
        return Err(format!(
            "视频帧字节数不匹配：期望 {expected}，收到 {}",
            bytes.len()
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        sender
            .send(bytes)
            .map_err(|_| "视频编码器已提前退出，无法继续写入帧".to_string())
    })
    .await
    .map_err(|e| format!("写入视频帧中断: {e}"))?
}

#[tauri::command]
pub async fn video_export_finish(
    state: State<'_, AppState>,
    job_id: String,
) -> CmdResult<String> {
    let active = state
        .video_exports
        .lock()
        .unwrap()
        .remove(&job_id)
        .ok_or_else(|| "找不到进行中的视频导出任务".to_string())?;
    tauri::async_runtime::spawn_blocking(move || finish_export_inner(active))
        .await
        .map_err(|e| format!("封装视频任务异常: {e}"))?
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn video_export_cancel(state: State<'_, AppState>, job_id: String) {
    if let Some(mut active) = state.video_exports.lock().unwrap().remove(&job_id) {
        let output = active.output_path.clone();
        active.sender.take();
        if let Some(mut child) = active.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_file(&active.wav_path);
        let _ = std::fs::remove_file(output);
    }
}

#[cfg(test)]
#[path = "video_export_tests.rs"]
mod tests;
