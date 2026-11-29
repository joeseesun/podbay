/**
 * [INPUT]: 依赖 podcast_core::ffmpeg、crate::{commands::CmdResult, media, state::AppState, store, video_export::compute_envelope_and_optional_wav}；依赖 tauri::{AppHandle, Emitter, State, ipc::{InvokeBody, Request}}
 * [OUTPUT]: 导出 TurboJob、TurboStartRequest、TurboStartResponse、plan_chunks、blend_sprite_rgba 与 5 个极速视频导出 IPC 命令（video_turbo_start、video_turbo_set_base、video_turbo_add_sprite、video_turbo_run、video_turbo_cancel）
 * [POS]: 借鉴 Capwise 多分段并行 libx264 极速架构的视频原生合成与编码层：前端只传 1 张全分辨率底图 + 若干字幕局部小贴图，全部帧的声波柱/进度条/字幕 alpha 合成与分段多核编码在 Rust 原生并行完成
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::io::{BufWriter, Read, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use anyhow::Context;
use podcast_core::ffmpeg;
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, State};

use crate::commands::CmdResult;
use crate::media;
use crate::state::AppState;
use crate::store;
use crate::video_export::compute_envelope_and_optional_wav;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurboWaveformSpec {
    pub x: i32,
    pub center_y: i32,
    pub width: i32,
    pub max_bar_height: i32,
    pub bar_count: usize,
    pub accent: [u8; 4],
    pub muted: [u8; 4],
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurboProgressSpec {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub accent: [u8; 4],
    pub track: [u8; 4],
    pub text: [u8; 4],
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurboStartRequest {
    pub project_id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub start_sec: f64,
    pub end_sec: f64,
    pub normalize: bool,
    pub target_lufs: f32,
    /// `"turbo"`（多分段并行 veryfast）或 `"quality"`（单段中速高质量）
    #[serde(default)]
    pub mode: String,
    pub waveform: Option<TurboWaveformSpec>,
    pub progress: Option<TurboProgressSpec>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurboStartResponse {
    pub job_id: String,
    pub total_frames: u32,
    pub duration: f64,
    pub envelope: Vec<f32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TurboProgressEvent {
    job_id: String,
    progress: f32,
    message: String,
}

#[derive(Clone, Debug)]
pub struct CaptionSprite {
    pub start_frame: u32,
    pub end_frame: u32,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub rgba: Vec<u8>,
}

pub struct TurboJob {
    pub ffmpeg_path: PathBuf,
    pub output_path: PathBuf,
    pub temp_dir: PathBuf,
    pub wav_path: PathBuf,
    pub audio_filters: Vec<String>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub total_frames: u32,
    pub duration: f64,
    pub turbo: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub waveform: Option<TurboWaveformSpec>,
    pub progress: Option<TurboProgressSpec>,
    pub envelope: Vec<f32>,
    pub base_rgba: Vec<u8>,
    pub sprites: Vec<CaptionSprite>,
    pub cancel: Arc<AtomicBool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChunkPlan {
    pub chunks: Vec<Range<u32>>,
    pub threads_per_chunk: usize,
}

/// 参照 Capwise Turbo 策略拆段：长片段拆为 2–4 个连续分片并行编码 libx264，吃满多核 CPU
pub fn plan_chunks(total_frames: u32, fps: u32, cores: usize, turbo: bool) -> ChunkPlan {
    let cores = cores.max(2);
    let min_split = fps.max(1).saturating_mul(8);
    let count = if turbo && total_frames >= min_split {
        (cores / 3).clamp(1, 4)
    } else {
        1
    };
    let threads_per_chunk = (cores / count).max(2);
    let len = total_frames / count as u32;
    let rem = total_frames % count as u32;
    let mut start = 0u32;
    let mut chunks = Vec::with_capacity(count);
    for i in 0..count as u32 {
        let end = start + len + u32::from(i < rem);
        if end > start {
            chunks.push(start..end);
        }
        start = end;
    }
    ChunkPlan {
        chunks,
        threads_per_chunk,
    }
}

#[inline]
fn blend_pixel(dst: &mut [u8], src: [u8; 4]) {
    let a = u16::from(src[3]);
    if a == 0 {
        return;
    }
    if a == 255 {
        dst.copy_from_slice(&src);
        return;
    }
    let inv = 255 - a;
    dst[0] = ((u16::from(src[0]) * a + u16::from(dst[0]) * inv + 127) / 255) as u8;
    dst[1] = ((u16::from(src[1]) * a + u16::from(dst[1]) * inv + 127) / 255) as u8;
    dst[2] = ((u16::from(src[2]) * a + u16::from(dst[2]) * inv + 127) / 255) as u8;
    dst[3] = 255;
}

/// 把局部透明字幕 RGBA 贴图按直通 alpha 合成到全分辨率帧缓冲区
pub fn blend_sprite_rgba(dst: &mut [u8], dst_w: u32, dst_h: u32, sprite: &CaptionSprite) {
    let dw = dst_w as i32;
    let dh = dst_h as i32;
    let x0 = sprite.x.max(0);
    let y0 = sprite.y.max(0);
    let x1 = (sprite.x + sprite.w as i32).min(dw);
    let y1 = (sprite.y + sprite.h as i32).min(dh);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let dst_stride = dst_w as usize * 4;
    let src_stride = sprite.w as usize * 4;
    for dy in y0..y1 {
        let sy = (dy - sprite.y) as usize;
        let sx0 = (x0 - sprite.x) as usize;
        let count = (x1 - x0) as usize;
        let d_row = &mut dst[dy as usize * dst_stride + x0 as usize * 4..][..count * 4];
        let s_row = &sprite.rgba[sy * src_stride + sx0 * 4..][..count * 4];
        let (d_px, _) = d_row.as_chunks_mut::<4>();
        let (s_px, _) = s_row.as_chunks::<4>();
        for (dp, sp) in d_px.iter_mut().zip(s_px.iter()) {
            let a = sp[3];
            if a == 255 {
                *dp = *sp;
            } else if a > 0 {
                blend_pixel(dp, *sp);
            }
        }
    }
}

#[derive(Clone, Copy)]
struct FillRect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    r: f32,
}

fn fill_rounded_rect_rgba(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    rect: FillRect,
    color: [u8; 4],
) {
    let FillRect { x, y, w, h, r } = rect;
    if w <= 0 || h <= 0 || color[3] == 0 {
        return;
    }
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + w).min(dst_w as i32);
    let y1 = (y + h).min(dst_h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let radius = r.clamp(0.0, (w.min(h) as f32) * 0.5);
    let stride = dst_w as usize * 4;
    let fx0 = x as f32;
    let fy0 = y as f32;
    let fx1 = (x + w) as f32;
    let fy1 = (y + h) as f32;

    for py in y0..y1 {
        let cy = py as f32 + 0.5;
        let in_y_mid = cy >= fy0 + radius && cy <= fy1 - radius;
        let row = &mut dst[py as usize * stride..];
        if in_y_mid {
            let solid_l = (x as f32 + radius).ceil().max(x0 as f32) as i32;
            let solid_r = (fx1 - radius).floor().min(x1 as f32) as i32;
            let (left_end, right_start) = if solid_l < solid_r {
                (solid_l, solid_r)
            } else {
                (x1, x1)
            };
            for px in x0..left_end {
                blend_pixel(&mut row[px as usize * 4..px as usize * 4 + 4], color);
            }
            if color[3] == 255 {
                let (chunks, _) = row[left_end as usize * 4..right_start as usize * 4].as_chunks_mut::<4>();
                chunks.fill(color);
            } else {
                for px in left_end..right_start {
                    blend_pixel(&mut row[px as usize * 4..px as usize * 4 + 4], color);
                }
            }
            for px in right_start..x1 {
                blend_pixel(&mut row[px as usize * 4..px as usize * 4 + 4], color);
            }
            continue;
        }
        let ref_y = if cy < fy0 + radius {
            fy0 + radius
        } else {
            fy1 - radius
        };
        let dy = cy - ref_y;
        for px in x0..x1 {
            let cx = px as f32 + 0.5;
            let dx = if cx < fx0 + radius {
                (fx0 + radius) - cx
            } else if cx > fx1 - radius {
                cx - (fx1 - radius)
            } else {
                0.0
            };
            if dx == 0.0 {
                blend_pixel(&mut row[px as usize * 4..px as usize * 4 + 4], color);
            } else {
                let dist = (dx * dx + dy * dy).sqrt();
                let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let mut c = color;
                    c[3] = (f32::from(color[3]) * cov).round() as u8;
                    blend_pixel(&mut row[px as usize * 4..px as usize * 4 + 4], c);
                }
            }
        }
    }
}

fn draw_waveform_bars_rgba(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    wf: &TurboWaveformSpec,
    envelope: &[f32],
    frame_idx: usize,
) {
    let count = wf.bar_count.max(12);
    let slot_w = wf.width as f32 / count as f32;
    let bar_w = (slot_w * 0.56).floor().max(4.0) as i32;
    let radius = bar_w as f32 * 0.5;
    let half = (count / 2) as i32;

    for i in 0..count {
        let offset = i as i32 - half;
        let sample_idx = if envelope.is_empty() {
            0
        } else {
            (frame_idx as i32 + ((offset as f32) * 0.7).round() as i32)
                .clamp(0, envelope.len() as i32 - 1) as usize
        };
        let raw = if envelope.is_empty() {
            0.16 + 0.25 * (i as f32 * 0.45).sin().abs()
        } else {
            envelope[sample_idx]
        };
        let edge_weight =
            1.0 - (f32::from(offset.unsigned_abs() as u16) / f32::from((half + 1) as u16)).powf(1.8) * 0.48;
        let h = ((wf.max_bar_height as f32) * raw * edge_weight).round().max(6.0) as i32;
        let bx = (wf.x as f32 + i as f32 * slot_w + (slot_w - bar_w as f32) * 0.5).round() as i32;
        let by = wf.center_y - h / 2;
        let dist = offset.abs() as f32 / (half.max(1) as f32);
        let color = if dist < 0.35 { wf.accent } else { wf.muted };
        fill_rounded_rect_rgba(dst, dst_w, dst_h, FillRect { x: bx, y: by, w: bar_w, h, r: radius }, color);
    }
}

const DIGIT_BITMAPS: [[u8; 7]; 11] = [
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110], // 0
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110], // 1
    [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111], // 2
    [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110], // 3
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010], // 4
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110], // 5
    [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110], // 6
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000], // 7
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110], // 8
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100], // 9
    [0b00000, 0b00100, 0b00100, 0b00000, 0b00100, 0b00100, 0b00000], // :
];

fn draw_clock_rgba(dst: &mut [u8], dst_w: u32, dst_h: u32, x: i32, y: i32, secs: u32, color: [u8; 4]) {
    let mins = secs / 60;
    let rem = secs % 60;
    let text = format!("{mins:02}:{rem:02}");
    let scale = 2;
    let mut cx = x;
    for ch in text.chars() {
        let idx = match ch {
            '0'..='9' => (ch as u8 - b'0') as usize,
            ':' => 10,
            _ => continue,
        };
        let rows = DIGIT_BITMAPS[idx];
        for (ry, bits) in rows.iter().enumerate() {
            for rx in 0..5 {
                if (bits & (1 << (4 - rx))) != 0 {
                    let rect = FillRect { x: cx + rx * scale, y: y + (ry as i32) * scale, w: scale, h: scale, r: 0.4 };
                    fill_rounded_rect_rgba(dst, dst_w, dst_h, rect, color);
                }
            }
        }
        cx += 6 * scale + 1;
    }
}

fn draw_progress_rgba(
    dst: &mut [u8],
    dst_w: u32,
    dst_h: u32,
    prog: &TurboProgressSpec,
    frame_idx: usize,
    fps: u32,
    duration: f64,
) {
    let rel_time = frame_idx as f64 / f64::from(fps.max(1));
    let ratio = if duration > 0.0 {
        (rel_time / duration).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let bar_h = 6;
    fill_rounded_rect_rgba(dst, dst_w, dst_h, FillRect { x: prog.x, y: prog.y, w: prog.width, h: bar_h, r: 3.0 }, prog.track);
    if ratio > 0.0 {
        let fill_w = ((prog.width as f64 * ratio).round() as i32).max(bar_h);
        fill_rounded_rect_rgba(dst, dst_w, dst_h, FillRect { x: prog.x, y: prog.y, w: fill_w, h: bar_h, r: 3.0 }, prog.accent);
    }
    draw_clock_rgba(dst, dst_w, dst_h, prog.x, prog.y + 16, rel_time.floor().max(0.0) as u32, prog.text);
}

fn encode_chunk(
    job: &TurboJob,
    range: Range<u32>,
    threads: usize,
    chunk_path: &Path,
    done_counter: &AtomicUsize,
    on_tick: &(dyn Fn(usize) + Sync),
) -> anyhow::Result<()> {
    let preset = if job.turbo { "veryfast" } else { "medium" };
    let crf = if job.turbo { "21" } else { "18" };
    let size = format!("{}x{}", job.width, job.height);
    let gop = (job.fps.max(1) * 2).to_string();
    let fps_str = job.fps.to_string();
    let threads_str = threads.to_string();

    let mut child = Command::new(&job.ffmpeg_path)
        .args([
            "-hide_banner",
            "-y",
            "-v",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &size,
            "-r",
            &fps_str,
            "-i",
            "pipe:0",
            "-c:v",
            "libx264",
            "-preset",
            preset,
            "-crf",
            crf,
            "-threads",
            &threads_str,
            "-pix_fmt",
            "yuv420p",
            "-g",
            &gop,
            "-bf",
            "0",
            "-video_track_timescale",
            "90000",
            "-an",
        ])
        .arg(chunk_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("无法启动并行视频编码子进程")?;

    let mut stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(p) = stderr_pipe.as_mut() {
            let _ = p.read_to_string(&mut s);
        }
        s
    });

    let write_res = (|| -> anyhow::Result<()> {
        let stdin = child.stdin.take().context("无法获取编码子进程输入")?;
        let mut writer = BufWriter::with_capacity(1024 * 1024, stdin);
        let mut frame_buf = job.base_rgba.clone();
        for frame_idx in range {
            if job.cancel.load(Ordering::Relaxed) {
                anyhow::bail!("已取消");
            }
            frame_buf.copy_from_slice(&job.base_rgba);
            if let Some(wf) = &job.waveform {
                draw_waveform_bars_rgba(&mut frame_buf, job.width, job.height, wf, &job.envelope, frame_idx as usize);
            }
            for sprite in &job.sprites {
                if frame_idx >= sprite.start_frame && frame_idx < sprite.end_frame {
                    blend_sprite_rgba(&mut frame_buf, job.width, job.height, sprite);
                }
            }
            if let Some(prog) = &job.progress {
                draw_progress_rgba(&mut frame_buf, job.width, job.height, prog, frame_idx as usize, job.fps, job.duration);
            }
            writer.write_all(&frame_buf).context("写入编码帧失败")?;
            let done = done_counter.fetch_add(1, Ordering::Relaxed) + 1;
            if done.is_multiple_of(12) || done == job.total_frames as usize {
                on_tick(done);
            }
        }
        writer.flush()?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let stderr_text = stderr_handle.join().unwrap_or_default();
    write_res?;
    if !status.success() {
        anyhow::bail!("分片编码失败: {}", stderr_text.trim());
    }
    Ok(())
}

pub fn execute_turbo_job(
    job: &TurboJob,
    on_progress: &(dyn Fn(f32, &str) + Sync),
) -> anyhow::Result<String> {
    let expected = (job.width as usize) * (job.height as usize) * 4;
    anyhow::ensure!(job.base_rgba.len() == expected, "极速渲染缺少底图");
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    let plan = plan_chunks(job.total_frames, job.fps, cores, job.turbo);
    let chunk_paths: Vec<PathBuf> = (0..plan.chunks.len())
        .map(|i| job.temp_dir.join(format!("chunk-{i}.mp4")))
        .collect();
    let done = AtomicUsize::new(0);
    let total = job.total_frames.max(1) as f32;

    std::thread::scope(|scope| -> anyhow::Result<()> {
        let mut handles = Vec::with_capacity(plan.chunks.len());
        for (idx, range) in plan.chunks.iter().cloned().enumerate() {
            let chunk_path = &chunk_paths[idx];
            let done_ref = &done;
            handles.push(scope.spawn(move || {
                encode_chunk(job, range, plan.threads_per_chunk, chunk_path, done_ref, &|n| {
                    let ratio = (n as f32 / total).clamp(0.0, 1.0);
                    on_progress(0.3 + ratio * 0.58, &format!("并行合成编码 {n}/{} 帧", job.total_frames));
                })
            }));
        }
        for handle in handles {
            handle
                .join()
                .map_err(|_| anyhow::anyhow!("视频编码线程异常退出"))??;
        }
        Ok(())
    })?;

    anyhow::ensure!(!job.cancel.load(Ordering::Relaxed), "已取消");
    on_progress(0.92, "正在极速无损合流封装 MP4…");
    mux_chunks_and_audio(job, &chunk_paths)?;
    Ok(job.output_path.to_string_lossy().into_owned())
}

fn mux_chunks_and_audio(job: &TurboJob, chunk_paths: &[PathBuf]) -> anyhow::Result<()> {
    if let Some(parent) = job.output_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut args: Vec<String> = vec!["-v".into(), "error".into()];
    if chunk_paths.len() == 1 {
        args.extend(["-i".into(), chunk_paths[0].to_string_lossy().into_owned()]);
    } else {
        let list_path = job.temp_dir.join("chunks.txt");
        let list_body: String = chunk_paths
            .iter()
            .map(|p| format!("file '{}'\n", p.to_string_lossy().replace('\'', "'\\''")))
            .collect();
        std::fs::write(&list_path, list_body)?;
        args.extend([
            "-f".into(),
            "concat".into(),
            "-safe".into(),
            "0".into(),
            "-i".into(),
            list_path.to_string_lossy().into_owned(),
        ]);
    }
    args.extend(["-i".into(), job.wav_path.to_string_lossy().into_owned()]);
    if !job.audio_filters.is_empty() {
        args.push("-af".into());
        args.push(job.audio_filters.join(","));
    }
    args.extend(
        ["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ac", "2", "-ar", "48000", "-shortest", "-movflags", "+faststart"]
            .into_iter()
            .map(String::from),
    );
    for (k, v) in [("title", job.title.trim()), ("artist", job.artist.trim()), ("album", job.album.trim())] {
        if !v.is_empty() {
            args.push("-metadata".into());
            args.push(format!("{k}={v}"));
        }
    }
    args.push("-metadata".into());
    args.push("genre=Podcast".into());
    args.push(job.output_path.to_string_lossy().into_owned());
    ffmpeg::run(&job.ffmpeg_path, &args)?;
    Ok(())
}

fn parse_header<T: std::str::FromStr>(req: &Request<'_>, name: &str) -> Result<T, String> {
    req.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<T>().ok())
        .ok_or_else(|| format!("缺少或非法的 {name} 请求头"))
}

#[tauri::command]
pub async fn video_turbo_start(
    state: State<'_, AppState>,
    request: TurboStartRequest,
) -> CmdResult<TurboStartResponse> {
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
    let dir = state.project_dir(&request.project_id).map_err(|e| format!("{e:#}"))?;
    let mixer = state.build_mixer(&request.project_id).map_err(|e| format!("{e:#}"))?;

    let job_id = store::new_id();
    let temp_dir = store::cache_dir(&dir).join(format!("vturbo-{job_id}"));
    let wav_path = temp_dir.join("audio.wav");
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_bg = cancel.clone();
    let req_clone = request.clone();
    let wav_clone = wav_path.clone();
    let temp_clone = temp_dir.clone();
    let ffmpeg_clone = ffmpeg_path.clone();

    let (envelope, duration, audio_filters) = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<_> {
        std::fs::create_dir_all(&temp_clone)?;
        let (env, dur) = compute_envelope_and_optional_wav(
            &mixer,
            Some(&wav_clone),
            req_clone.start_sec,
            req_clone.end_sec,
            req_clone.fps,
            &cancel_bg,
        )?;
        let mut filters = Vec::new();
        if req_clone.normalize
            && let Some(filter) = media::loudnorm_filter(&ffmpeg_clone, &wav_clone, req_clone.target_lufs, -1.0)?
        {
            filters.push(filter);
        }
        Ok((env, dur, filters))
    })
    .await
    .map_err(|e| format!("初始化极速导出失败: {e}"))?
    .map_err(|e| {
        let _ = std::fs::remove_dir_all(&temp_dir);
        format!("{e:#}")
    })?;

    let total_frames = ((duration * f64::from(request.fps)).round().max(1.0)) as u32;
    let job = TurboJob {
        ffmpeg_path,
        output_path: PathBuf::from(&request.path),
        temp_dir,
        wav_path,
        audio_filters,
        width: request.width,
        height: request.height,
        fps: request.fps,
        total_frames,
        duration,
        turbo: request.mode != "quality",
        title: request.title,
        artist: request.artist,
        album: request.album,
        waveform: request.waveform,
        progress: request.progress,
        envelope: envelope.clone(),
        base_rgba: Vec::new(),
        sprites: Vec::new(),
        cancel,
    };
    state.turbo_exports.lock().unwrap().insert(job_id.clone(), job);

    Ok(TurboStartResponse {
        job_id,
        total_frames,
        duration,
        envelope,
    })
}

#[tauri::command]
pub async fn video_turbo_set_base(state: State<'_, AppState>, req: Request<'_>) -> CmdResult<()> {
    let job_id = req
        .headers()
        .get("x-job-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "缺少 x-job-id 请求头".to_string())?;
    let bytes = match req.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => return Err("底图需要二进制 Raw 载荷".into()),
    };
    let mut guard = state.turbo_exports.lock().unwrap();
    let job = guard.get_mut(job_id).ok_or_else(|| "找不到导出任务".to_string())?;
    let expected = job.width as usize * job.height as usize * 4;
    if bytes.len() != expected {
        return Err(format!("底图尺寸不匹配：期望 {expected}，收到 {}", bytes.len()));
    }
    job.base_rgba = bytes;
    Ok(())
}

#[tauri::command]
pub async fn video_turbo_add_sprite(state: State<'_, AppState>, req: Request<'_>) -> CmdResult<()> {
    let job_id = req
        .headers()
        .get("x-job-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "缺少 x-job-id 请求头".to_string())?;
    let start_frame = parse_header::<u32>(&req, "x-start-frame")?;
    let end_frame = parse_header::<u32>(&req, "x-end-frame")?;
    let x = parse_header::<i32>(&req, "x-x")?;
    let y = parse_header::<i32>(&req, "x-y")?;
    let w = parse_header::<u32>(&req, "x-w")?;
    let h = parse_header::<u32>(&req, "x-h")?;
    let bytes = match req.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => return Err("字幕贴图需要二进制 Raw 载荷".into()),
    };
    if bytes.len() != w as usize * h as usize * 4 {
        return Err("字幕贴图字节数不匹配".into());
    }
    let mut guard = state.turbo_exports.lock().unwrap();
    let job = guard.get_mut(job_id).ok_or_else(|| "找不到导出任务".to_string())?;
    job.sprites.push(CaptionSprite {
        start_frame,
        end_frame,
        x,
        y,
        w,
        h,
        rgba: bytes,
    });
    Ok(())
}

#[tauri::command]
pub async fn video_turbo_run(app: AppHandle, state: State<'_, AppState>, job_id: String) -> CmdResult<String> {
    let job = state
        .turbo_exports
        .lock()
        .unwrap()
        .remove(&job_id)
        .ok_or_else(|| "找不到进行中的极速导出任务".to_string())?;
    let temp_dir = job.temp_dir.clone();
    let jid = job_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        execute_turbo_job(&job, &|progress, message| {
            let _ = app.emit(
                "video-export-progress",
                TurboProgressEvent {
                    job_id: jid.clone(),
                    progress,
                    message: message.to_string(),
                },
            );
        })
    })
    .await
    .map_err(|e| format!("极速视频导出中断: {e}"))?;
    let _ = std::fs::remove_dir_all(temp_dir);
    res.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn video_turbo_cancel(state: State<'_, AppState>, job_id: String) {
    if let Some(job) = state.turbo_exports.lock().unwrap().remove(&job_id) {
        job.cancel.store(true, Ordering::Relaxed);
        let _ = std::fs::remove_dir_all(&job.temp_dir);
    }
}

#[cfg(test)]
#[path = "video_turbo_tests.rs"]
mod tests;
