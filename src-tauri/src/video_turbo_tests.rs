/**
 * [INPUT]: 依赖 crate::video_turbo（plan_chunks、blend_sprite_rgba、execute_turbo_job、TurboJob 等）及 podcast_core::{ffmpeg, wav::write_wav}
 * [OUTPUT]: 无导出；覆盖分片调度、局部字幕贴图 alpha 合成、真实 1080×1920 @ 30fps（450 帧）极速多核编码基准与 ffprobe 验证
 * [POS]: src-tauri/src/video_turbo.rs 的配套单元测试模块
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use podcast_core::ffmpeg;
use podcast_core::wav::{SAMPLE_RATE, write_wav};

use super::{
    CaptionSprite, TurboJob, TurboProgressSpec, TurboWaveformSpec, blend_sprite_rgba,
    execute_turbo_job, plan_chunks,
};

#[test]
fn plans_chunks_by_duration_and_cores() {
    let short = plan_chunks(120, 30, 8, true);
    assert_eq!(short.chunks, vec![0..120]);

    let quality = plan_chunks(450, 30, 8, false);
    assert_eq!(quality.chunks, vec![0..450]);

    let turbo = plan_chunks(450, 30, 10, true);
    assert_eq!(turbo.chunks.len(), 3);
    assert_eq!(turbo.chunks[0].start, 0);
    assert_eq!(turbo.chunks[turbo.chunks.len() - 1].end, 450);
    assert_eq!(turbo.chunks.iter().map(|r| r.len()).sum::<usize>(), 450);
}

#[test]
fn blends_transparent_caption_sprite_cleanly() {
    let mut dst = vec![100u8; 8 * 8 * 4];
    for px in dst.as_chunks_mut::<4>().0 {
        px[3] = 255;
    }
    let sprite = CaptionSprite {
        start_frame: 0,
        end_frame: 10,
        x: 2,
        y: 2,
        w: 2,
        h: 2,
        rgba: vec![
            200, 0, 0, 128, 255, 0, 0, 255, //
            0, 0, 0, 0, 0, 200, 0, 255,
        ],
    };
    blend_sprite_rgba(&mut dst, 8, 8, &sprite);
    let idx_blend = (2 * 8 + 2) * 4;
    assert!((dst[idx_blend] as i32 - 150).abs() <= 2);
    let idx_solid = (2 * 8 + 3) * 4;
    assert_eq!(&dst[idx_solid..idx_solid + 4], &[255, 0, 0, 255]);
    let idx_transparent = (3 * 8 + 2) * 4;
    assert_eq!(&dst[idx_transparent..idx_transparent + 4], &[100, 100, 100, 255]);
}

#[test]
fn turbo_encodes_real_1080p_mp4() {
    let Some(ffmpeg_path) = ffmpeg::find_ffmpeg() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let wav = dir.path().join("audio.wav");
    let out = dir.path().join("turbo.mp4");
    let total_samples = SAMPLE_RATE as usize * 15; // 15s stereo
    let mut stereo = vec![0.0f32; total_samples * 2];
    for (i, frame) in stereo.as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let v = ((i as f32 / SAMPLE_RATE as f32) * 330.0 * std::f32::consts::TAU).sin() * 0.2;
        frame[0] = v;
        frame[1] = v;
    }
    write_wav(&wav, &stereo, 2, SAMPLE_RATE).unwrap();

    let w = 1080u32;
    let h = 1920u32;
    let mut base_rgba = vec![240u8; (w * h * 4) as usize];
    for px in base_rgba.as_chunks_mut::<4>().0 {
        px[0] = 246;
        px[1] = 242;
        px[2] = 233;
        px[3] = 255;
    }
    let sprite_rgba = vec![180u8; 600 * 120 * 4];
    let job = TurboJob {
        ffmpeg_path: ffmpeg_path.clone(),
        output_path: out.clone(),
        temp_dir: dir.path().to_path_buf(),
        wav_path: wav,
        audio_filters: Vec::new(),
        width: w,
        height: h,
        fps: 30,
        total_frames: 450,
        duration: 15.0,
        turbo: true,
        title: "Turbo Benchmark".into(),
        artist: "Podbay".into(),
        album: "Test".into(),
        waveform: Some(TurboWaveformSpec {
            x: 96,
            center_y: 1200,
            width: 888,
            max_bar_height: 96,
            bar_count: 36,
            accent: [184, 67, 46, 255],
            muted: [24, 22, 19, 70],
        }),
        progress: Some(TurboProgressSpec {
            x: 96,
            y: 1520,
            width: 888,
            accent: [184, 67, 46, 255],
            track: [24, 22, 19, 40],
            text: [107, 100, 90, 255],
        }),
        envelope: (0..450)
            .map(|i| 0.2 + 0.7 * (i as f32 * 0.15).sin().abs())
            .collect(),
        base_rgba,
        sprites: vec![CaptionSprite {
            start_frame: 0,
            end_frame: 450,
            x: 240,
            y: 1320,
            w: 600,
            h: 120,
            rgba: sprite_rgba,
        }],
        cancel: Arc::new(AtomicBool::new(false)),
    };

    let t0 = Instant::now();
    execute_turbo_job(&job, &|_, _| {}).unwrap();
    let elapsed = t0.elapsed();
    eprintln!(
        "TURBO 1080x1920 30fps 15s (450 frames) elapsed: {:.2}s, size: {} KB",
        elapsed.as_secs_f64(),
        std::fs::metadata(&out).unwrap().len() / 1024
    );

    let probe_bin = ffmpeg_path
        .parent()
        .map(|d| d.join("ffprobe"))
        .filter(|p| p.is_file())
        .or_else(|| {
            Path::new("/opt/homebrew/bin/ffprobe")
                .is_file()
                .then(|| "/opt/homebrew/bin/ffprobe".into())
        });
    if let Some(ffprobe) = probe_bin {
        let probe = Command::new(ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,pix_fmt,channels:format=duration",
                "-of",
                "default=nw=1",
            ])
            .arg(&out)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let text = String::from_utf8_lossy(&probe.stdout);
        assert!(text.contains("codec_name=h264"), "probe: {text}");
        assert!(text.contains("pix_fmt=yuv420p"), "probe: {text}");
        assert!(text.contains("codec_name=aac"), "probe: {text}");
        assert!(text.contains("channels=2"), "probe: {text}");
    }
}
