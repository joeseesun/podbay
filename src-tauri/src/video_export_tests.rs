/**
 * [INPUT]: 依赖 crate::video_export 内部构件及 podcast_core::{ffmpeg, mixer::Mixer, model::{Project, Take, Track, VoiceClip}, timeline, wav::write_wav}
 * [OUTPUT]: 无导出；覆盖视频 FFmpeg 参数组装、音频切片预滚与响度包络归一化、真实 MP4 编码及 ffprobe 流特征校验单测
 * [POS]: src-tauri/src/video_export.rs 的配套单元测试模块，保持主模块 <= 800 行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;

use podcast_core::ffmpeg;
use podcast_core::mixer::Mixer;
use podcast_core::model::{Project, Take, Track, VoiceClip};
use podcast_core::timeline;
use podcast_core::wav::{SAMPLE_RATE, write_wav};

use super::{
    DynamicSpawnSpec, VideoArgMode, VideoEncoder, VideoMeta, build_video_args,
    compute_envelope_and_optional_wav, detect_video_encoder, finish_export_inner,
    spawn_dynamic_ffmpeg,
};

#[test]
fn builds_static_and_dynamic_ffmpeg_args() {
    let meta = VideoMeta {
        title: "第一期".into(),
        artist: "乔木".into(),
        album: "泊声播客".into(),
    };
    let static_args = build_video_args(
        VideoArgMode::Static {
            poster_path: Path::new("/tmp/p.png"),
            audio_path: Path::new("/tmp/a.wav"),
        },
        VideoEncoder::Libx264,
        &["loudnorm=I=-14".into()],
        &meta,
        Path::new("/tmp/out.mp4"),
    );
    assert!(static_args.contains(&"-loop".into()));
    assert!(static_args.contains(&"stillimage".into()));
    assert!(static_args.contains(&"yuv420p".into()));
    assert!(static_args.contains(&"+faststart".into()));

    let dyn_args = build_video_args(
        VideoArgMode::Dynamic {
            width: 1080,
            height: 1920,
            fps: 30,
            audio_path: Path::new("/tmp/a.wav"),
        },
        VideoEncoder::VideoToolbox,
        &[],
        &meta,
        Path::new("/tmp/dyn.mp4"),
    );
    assert!(dyn_args.contains(&"rawvideo".into()));
    assert!(dyn_args.contains(&"1080x1920".into()));
    assert!(dyn_args.contains(&"h264_videotoolbox".into()));
    assert!(dyn_args.contains(&"256k".into()));
}

#[test]
fn slice_envelope_and_wav_respects_range_and_normalizes() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("voice.wav");
    let mut samples = vec![0.0f32; SAMPLE_RATE as usize * 2];
    for (i, s) in samples.iter_mut().enumerate() {
        let t = i as f32 / SAMPLE_RATE as f32;
        *s = if t >= 0.8 {
            (t * 440.0 * std::f32::consts::TAU).sin() * 0.4
        } else {
            0.0
        };
    }
    write_wav(&src, &samples, 1, SAMPLE_RATE).unwrap();
    let asset = std::sync::Arc::new(podcast_core::wav::AudioAsset::open(&src).unwrap());
    let project = Project {
        takes: vec![Take {
            id: "t1".into(),
            asset: "v".into(),
            duration: 2.0,
            ..Take::default()
        }],
        tracks: vec![Track {
            id: "row".into(),
            voice_clips: vec![VoiceClip {
                id: "c1".into(),
                take: "t1".into(),
                start: 0.0,
                source_out: 2.0,
                ..VoiceClip::default()
            }],
            ..Track::default()
        }],
        ..Project::default()
    };
    let tl = timeline::compute(&project, None);
    let mixer = Mixer::build(&project, &tl, &|_| Some(asset.clone()));
    let wav = dir.path().join("slice.wav");
    let cancel = AtomicBool::new(false);
    let (env, dur) =
        compute_envelope_and_optional_wav(&mixer, Some(&wav), 0.7, 1.7, 30, &cancel).unwrap();
    assert!((dur - 1.0).abs() < 0.01);
    assert_eq!(env.len(), 30);
    assert!(env.iter().all(|&v| (0.04..=1.0).contains(&v)));
    assert!(env[25] > env[0] + 0.3);
    let written = podcast_core::wav::AudioAsset::open(&wav).unwrap();
    assert!((written.duration() - 1.0).abs() < 0.01);
}

#[test]
fn encodes_real_mp4_when_ffmpeg_is_installed() {
    let Some(ffmpeg_path) = ffmpeg::find_ffmpeg() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let wav = dir.path().join("tone.wav");
    let out = dir.path().join("smoke.mp4");
    let mut stereo = vec![0.0f32; SAMPLE_RATE as usize]; // 0.5s stereo
    let (pairs, _) = stereo.as_chunks_mut::<2>();
    for (i, frame) in pairs.iter_mut().enumerate() {
        let v = ((i as f32 / SAMPLE_RATE as f32) * 330.0 * std::f32::consts::TAU).sin() * 0.25;
        frame[0] = v;
        frame[1] = v;
    }
    write_wav(&wav, &stereo, 2, SAMPLE_RATE).unwrap();

    let encoder = detect_video_encoder(&ffmpeg_path);
    let meta = VideoMeta::default();
    let active = spawn_dynamic_ffmpeg(DynamicSpawnSpec {
        ffmpeg_path: &ffmpeg_path,
        width: 320,
        height: 240,
        fps: 30,
        wav_path: &wav,
        filters: &[],
        meta: &meta,
        output: &out,
        encoder,
    })
    .unwrap();
    let tx = active.sender.clone().unwrap();
    let mut frame = vec![0u8; 320 * 240 * 4];
    let (pixels, _) = frame.as_chunks_mut::<4>();
    for (idx, px) in pixels.iter_mut().enumerate() {
        px[0] = (idx % 255) as u8;
        px[1] = 80;
        px[2] = 140;
        px[3] = 255;
    }
    for _ in 0..15 {
        tx.send(frame.clone()).unwrap();
    }
    drop(tx);
    let result = finish_export_inner(active);
    assert!(result.is_ok(), "ffmpeg encode failed: {result:?}");
    let bytes = std::fs::metadata(&out).unwrap().len();
    assert!(bytes > 1024, "mp4 too small: {bytes}");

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
                "stream=codec_name,pix_fmt,channels",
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
