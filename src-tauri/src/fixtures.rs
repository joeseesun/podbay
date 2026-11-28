//! [INPUT]: 依赖 podcast_core::model 的 Project/Take/Track/VoiceClip/Word
//! [OUTPUT]: 导出 one_take：一行一段录音的测试节目
//! [POS]: src-tauri 单元测试的共用夹具（仅 cfg(test) 编译）。录音 id 由调用方给出，行 id 固定为 "row"
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use podcast_core::model::{Project, Take, Track, VoiceClip, Word};

/// 一行一段录音：录音 id = `take_id`，从录音时间 `start` 开始，长度取最后一个字的结束再加 1 秒
pub fn one_take(take_id: &str, words: Vec<Word>, start: f64) -> Project {
    let duration = words.iter().map(|word| word.end).fold(0.0, f64::max) + 1.0;
    Project {
        takes: vec![Take {
            id: take_id.into(),
            asset: "a.wav".into(),
            duration,
            words,
            ..Take::default()
        }],
        tracks: vec![Track {
            id: "row".into(),
            voice_clips: vec![VoiceClip {
                id: "clip".into(),
                take: take_id.into(),
                start,
                source_out: duration,
                ..VoiceClip::default()
            }],
            ..Track::default()
        }],
        ..Project::default()
    }
}
