//! Local Whisper transcription with word times. Parameters follow Capwise
//! `transcription.rs` (`process_with_whisper`); text is rebuilt from token
//! bytes so a CJK character split across two tokens is not lost.
use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, anyhow};
use podcast_core::fillers::{is_cjk, is_punctuation};
use podcast_core::model::Word;
use podcast_core::snap::{Loudness, SNAP, snap_to_pauses};
use whisper_rs::{
    DtwMode, DtwModelPreset, DtwParameters, FullParams, SamplingStrategy, WhisperContext,
    WhisperContextParameters,
};

/// Plain decoder token times drift by seconds across pauses; DTW aligns each
/// token against the audio instead. Presets are per architecture, so a
/// quantized build of a known model uses the same one.
fn dtw_preset(model: &Path) -> Option<DtwModelPreset> {
    let name = model.file_name()?.to_str()?.to_lowercase();
    let en = name.contains(".en.") || name.contains("-en.");
    Some(match () {
        _ if name.contains("tiny") => {
            if en {
                DtwModelPreset::TinyEn
            } else {
                DtwModelPreset::Tiny
            }
        }
        _ if name.contains("base") => {
            if en {
                DtwModelPreset::BaseEn
            } else {
                DtwModelPreset::Base
            }
        }
        _ if name.contains("small") => {
            if en {
                DtwModelPreset::SmallEn
            } else {
                DtwModelPreset::Small
            }
        }
        _ if name.contains("medium") => {
            if en {
                DtwModelPreset::MediumEn
            } else {
                DtwModelPreset::Medium
            }
        }
        _ if name.contains("large-v1") => DtwModelPreset::LargeV1,
        _ if name.contains("large-v2") => DtwModelPreset::LargeV2,
        _ if name.contains("turbo") => DtwModelPreset::LargeV3Turbo,
        _ if name.contains("large") => DtwModelPreset::LargeV3,
        _ => return None,
    })
}

pub const RATE: u32 = 16_000;

pub struct Options<'a> {
    pub language: &'a str,
    pub hints: &'a [String],
    pub verbatim: bool,
}

fn prompt(language: &str, hints: &[String], verbatim: bool) -> Option<String> {
    let hints: Vec<&str> = hints
        .iter()
        .map(|hint| hint.trim())
        .filter(|hint| !hint.is_empty())
        .collect();
    let mut parts = Vec::new();
    match language {
        "zh" => {
            if !hints.is_empty() {
                parts.push(format!("专有名词：{}。", hints.join("、")));
            }
            parts.push(if verbatim {
                "嗯，呃，以下是普通话播客的逐字稿。".to_string()
            } else {
                "以下是普通话播客的逐字稿。".to_string()
            });
        }
        _ => {
            if !hints.is_empty() {
                parts.push(format!(
                    "Preferred spellings, names, and capitalization for this transcript: {}.",
                    hints.join("; ")
                ));
            }
            if verbatim && language == "en" {
                parts.push("So, um, I think, uh, we should start.".to_string());
            }
        }
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

fn boost(samples: &[f32]) -> Vec<f32> {
    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt();
    let gain = if rms > 1e-5 && rms < 0.05 {
        (0.08 / rms).min(10.0)
    } else {
        1.0
    };
    samples
        .iter()
        .map(|s| (s * gain).clamp(-1.0, 1.0))
        .collect()
}

fn detect_language(context: &WhisperContext, samples: &[f32]) -> anyhow::Result<String> {
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_language(Some("auto"));
    params.set_detect_language(true);
    let mut state = context.create_state()?;
    let window = samples.len().min(30 * RATE as usize);
    state.full(params, &samples[..window])?;
    let id = state.full_lang_id_from_state()?;
    whisper_rs::get_lang_str(id)
        .map(str::to_string)
        .ok_or_else(|| anyhow!("无法识别语言"))
}

/// 把识别片段拆成可剪的词：中文一字一词，拉丁字母按词，标点并入前一个词。
/// Qwen3-ASR 的文字也经由它拆分，保证两种引擎的词粒度一致。
#[derive(Default)]
pub(crate) struct Builder {
    pub(crate) words: Vec<Word>,
    pub(crate) open_latin: bool,
}

impl Builder {
    pub(crate) fn piece(&mut self, text: &str, start: f64, end: f64) {
        let visible = text.chars().filter(|c| !c.is_whitespace()).count().max(1);
        let step = (end - start).max(0.0) / visible as f64;
        let mut at = start;
        for c in text.chars() {
            if c.is_whitespace() {
                self.open_latin = false;
                continue;
            }
            let (from, to) = (at, at + step);
            at = to;
            if is_punctuation(c) || (c.is_ascii_punctuation() && c != '\'' && c != '-') {
                if let Some(last) = self.words.last_mut() {
                    last.text.push(c);
                }
                self.open_latin = false;
            } else if is_cjk(c) {
                self.open_latin = false;
                self.words.push(Word {
                    text: c.to_string(),
                    start: from,
                    end: to,
                    ..Word::default()
                });
            } else if self.open_latin
                && let Some(last) = self.words.last_mut()
            {
                last.text.push(c);
                last.end = to;
            } else {
                self.words.push(Word {
                    text: c.to_string(),
                    start: from,
                    end: to,
                    ..Word::default()
                });
                self.open_latin = true;
            }
        }
    }
}

fn is_special(bytes: &[u8]) -> bool {
    bytes.starts_with(b"[_") || bytes.starts_with(b"<|")
}

unsafe extern "C" fn should_abort(data: *mut c_void) -> bool {
    // SAFETY: `data` points at the AtomicBool borrowed by `transcribe`, which
    // outlives the `state.full` call that invokes this callback.
    unsafe { (*(data as *const AtomicBool)).load(Ordering::Relaxed) }
}

pub fn transcribe(
    model: &Path,
    samples: &[f32],
    options: Options<'_>,
    progress: impl FnMut(i32) + 'static,
    cancel: &AtomicBool,
) -> anyhow::Result<(Vec<Word>, String)> {
    let path = model.to_str().context("模型路径无效")?;
    let mut context_params = WhisperContextParameters::default();
    context_params.use_gpu(true);
    if let Some(preset) = dtw_preset(model) {
        context_params.dtw_parameters(DtwParameters {
            mode: DtwMode::ModelPreset {
                model_preset: preset,
            },
            ..DtwParameters::default()
        });
    }
    let context = WhisperContext::new_with_params(path, context_params)
        .map_err(|error| anyhow!("加载 Whisper 模型失败: {error}"))?;
    let samples = boost(samples);
    let language = if options.language == "auto" {
        detect_language(&context, &samples)?
    } else {
        options.language.to_string()
    };
    let mut params = FullParams::new(SamplingStrategy::BeamSearch {
        beam_size: 5,
        patience: 1.0,
    });
    params.set_translate(false);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_token_timestamps(true);
    params.set_language(Some(&language));
    let initial = prompt(&language, options.hints, options.verbatim);
    if let Some(initial) = &initial {
        params.set_initial_prompt(initial);
    }
    params.set_progress_callback_safe(progress);
    // SAFETY: the callback only reads the AtomicBool, which lives until this
    // function returns, after `state.full` has finished.
    unsafe {
        params.set_abort_callback(Some(should_abort));
        params.set_abort_callback_user_data(cancel as *const AtomicBool as *mut c_void);
    }
    let mut state = context.create_state()?;
    let result = state.full(params, &samples);
    if cancel.load(Ordering::Relaxed) {
        anyhow::bail!("已取消");
    }
    result.map_err(|error| anyhow!("Whisper 转写失败: {error}"))?;

    let mut builder = Builder::default();
    let segments = state.full_n_segments()?;
    for segment in 0..segments {
        let tokens = state.full_n_tokens(segment)?;
        let mut raw: Vec<(Vec<u8>, i64, i64)> = Vec::new();
        for token in 0..tokens {
            let id = state.full_get_token_id(segment, token)?;
            let bytes = context.token_to_cstr(id)?.to_bytes();
            if is_special(bytes) {
                continue;
            }
            let data = state.full_get_token_data(segment, token)?;
            raw.push((bytes.to_vec(), data.t0, data.t1));
        }
        let mut pending: Vec<u8> = Vec::new();
        let mut pending_start = 0.0;
        for (bytes, start, t1) in &raw {
            let start = *start as f64 / 100.0;
            let end = (*t1 as f64 / 100.0).max(start);
            if pending.is_empty() {
                pending_start = start;
            }
            pending.extend_from_slice(bytes);
            match std::str::from_utf8(&pending) {
                Ok(text) => {
                    builder.piece(text, pending_start, end.max(pending_start));
                    pending.clear();
                }
                Err(error) if error.error_len().is_none() => {}
                Err(_) => {
                    let text = String::from_utf8_lossy(&pending).replace('\u{FFFD}', "");
                    builder.piece(&text, pending_start, end.max(pending_start));
                    pending.clear();
                }
            }
        }
        builder.open_latin = false;
    }
    let mut words = builder.words;
    words.retain(|word| !word.text.trim().is_empty());
    for index in 1..words.len() {
        if words[index].start < words[index - 1].start {
            words[index].start = words[index - 1].start;
        }
        if words[index].end < words[index].start {
            words[index].end = words[index].start;
        }
    }
    let loudness = Loudness::new(&samples, RATE);
    snap_to_pauses(&mut words, &loudness, SNAP);
    Ok((words, language))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_cjk_and_keeps_latin_words() {
        let mut builder = Builder::default();
        builder.piece("大家好，", 0.0, 0.8);
        builder.piece(" Hello", 0.8, 1.0);
        builder.piece(" world", 1.0, 1.2);
        builder.piece("!", 1.2, 1.2);
        let texts: Vec<&str> = builder
            .words
            .iter()
            .map(|word| word.text.as_str())
            .collect();
        assert_eq!(texts, ["大", "家", "好，", "Hello", "world!"]);
        assert!((builder.words[1].start - 0.2).abs() < 1e-9);
    }
}
