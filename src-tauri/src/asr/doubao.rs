//! Volcano Engine (Doubao) "flash" recognition. Request shape, chunking at
//! pauses and the response mapping are ported from Capwise `asr_cloud.rs`.
//! 只用新版控制台的 API Key；热词经 corpus.context 传给豆包。
//! silence_midpoints / plan_chunks 也供 cloud 的其他服务切段用。
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use base64::Engine;
use podcast_core::fillers::{is_cjk, is_punctuation};
use podcast_core::model::Word;
use podcast_core::wav::pcm16_wav_bytes;
use serde::Deserialize;
use serde_json::json;


const RESOURCE: &str = "volc.bigasr.auc_turbo";
const CONTEXT_BUDGET: usize = 800;
const OK: &str = "20000000";
const SILENT: &str = "20000003";
const SAMPLE_RATE: usize = 16_000;
const FRAMES_PER_SECOND: usize = 50;
const CHUNK_MIN: f64 = 4.0;
const CHUNK_TARGET: f64 = 300.0;
const CHUNK_MAX: f64 = 540.0;
const SILENCE_SECONDS: f64 = 0.15;
const CONCURRENCY: usize = 3;
const RETRIES: u32 = 3;

fn decibels(power: f32) -> f32 {
    10.0 * power.max(1e-12).log10()
}

/// Midpoints (seconds) of the pauses in 16 kHz mono audio. "Quiet" is relative
/// to this recording: its mean level minus 13 dB, kept within -45..-22 dB.
pub(crate) fn silence_midpoints(samples: &[f32]) -> Vec<f64> {
    let frame = SAMPLE_RATE / FRAMES_PER_SECOND;
    if samples.len() < frame {
        return Vec::new();
    }
    let mean_power = samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32;
    let threshold = (decibels(mean_power) - 13.0).clamp(-45.0, -22.0);
    let min_frames = (SILENCE_SECONDS * FRAMES_PER_SECOND as f64).ceil() as usize;
    let seconds_per_frame = 1.0 / FRAMES_PER_SECOND as f64;
    let mut mids = Vec::new();
    let mut run_start = None;
    let levels = samples
        .chunks(frame)
        .map(|chunk| decibels(chunk.iter().map(|s| s * s).sum::<f32>() / chunk.len() as f32));
    for (index, level) in levels.chain(std::iter::once(f32::INFINITY)).enumerate() {
        match (level < threshold, run_start) {
            (true, None) => run_start = Some(index),
            (false, Some(start)) => {
                if index - start >= min_frames {
                    mids.push((start + index) as f64 / 2.0 * seconds_per_frame);
                }
                run_start = None;
            }
            _ => {}
        }
    }
    mids
}

pub(crate) fn plan_chunks(mids: &[f64], total: f64, target: f64, maximum: f64) -> Vec<(f64, f64)> {
    let mut chunks = Vec::new();
    let mut start = 0.0;
    while total - start > maximum {
        let cut = mids
            .iter()
            .copied()
            .filter(|mid| (start + CHUNK_MIN..=start + maximum).contains(mid))
            .min_by(|a, b| {
                (a - (start + target))
                    .abs()
                    .total_cmp(&(b - (start + target)).abs())
            })
            .unwrap_or(start + maximum);
        chunks.push((start, cut));
        start = cut;
    }
    if total - start >= 0.3 || chunks.is_empty() {
        chunks.push((start, total));
    }
    chunks
}

#[derive(Debug, Deserialize)]
struct Utterance {
    start_time: f64,
    end_time: f64,
    #[serde(default)]
    text: String,
    #[serde(default)]
    words: Vec<RawWord>,
}

#[derive(Debug, Deserialize)]
struct RawWord {
    start_time: f64,
    end_time: f64,
    #[serde(default)]
    text: String,
}

#[derive(Debug, Deserialize)]
struct Response {
    result: Option<ResultBody>,
}

#[derive(Debug, Default, Deserialize)]
struct ResultBody {
    #[serde(default)]
    utterances: Vec<Utterance>,
}

fn utterance_words(utterance: &Utterance, offset: f64) -> Vec<Word> {
    let seconds = |ms: f64| offset + ms / 1000.0;
    let mut words: Vec<Word> = utterance
        .words
        .iter()
        .filter(|word| word.start_time >= 0.0 && !word.text.trim().is_empty())
        .map(|word| Word {
            text: word.text.trim().to_string(),
            start: seconds(word.start_time),
            end: seconds(word.end_time.max(word.start_time)),
            ..Word::default()
        })
        .collect();
    if words.is_empty() {
        let pieces: Vec<char> = utterance
            .text
            .chars()
            .filter(|c| !c.is_whitespace() && !is_punctuation(*c))
            .collect();
        let (start, end) = (seconds(utterance.start_time), seconds(utterance.end_time));
        let step = (end - start) / pieces.len().max(1) as f64;
        return pieces
            .iter()
            .enumerate()
            .map(|(index, c)| Word {
                text: c.to_string(),
                start: start + step * index as f64,
                end: start + step * (index + 1) as f64,
                ..Word::default()
            })
            .collect();
    }
    let mut rest = utterance.text.as_str();
    for index in 0..words.len() {
        let Some(found) = rest.find(words[index].text.as_str()) else {
            continue;
        };
        if index > 0 {
            let marks: String = rest[..found]
                .chars()
                .filter(|c| is_punctuation(*c))
                .collect();
            words[index - 1].text.push_str(&marks);
        }
        rest = &rest[found + words[index].text.len()..];
    }
    if let Some(last) = words.last_mut() {
        let marks: String = rest.chars().filter(|c| is_punctuation(*c)).collect();
        last.text.push_str(&marks);
    }
    let _ = is_cjk;
    words
}

/// 豆包的 corpus.context：用户要保住的人名与术语，按预算截断
fn context(hints: &[String]) -> String {
    let mut text = String::new();
    for term in hints.iter().map(|term| term.trim()).filter(|term| !term.is_empty()) {
        if text.chars().count() + term.chars().count() + 1 > CONTEXT_BUDGET {
            break;
        }
        if !text.is_empty() {
            text.push('、');
        }
        text.push_str(term);
    }
    if text.is_empty() {
        return String::new();
    }
    json!({ "context_type": "dialog_ctx", "context_data": [{ "text": text }] }).to_string()
}

async fn recognize(
    client: &reqwest::Client,
    request: &Request,
    wav: &[u8],
) -> Result<Vec<Utterance>, (bool, String)> {
    let audio = base64::engine::general_purpose::STANDARD.encode(wav);
    let mut options = json!({ "model_name": "bigmodel", "enable_itn": true, "enable_punc": true, "show_utterances": true });
    if !request.context.is_empty() {
        options["corpus"] = json!({ "context": request.context });
    }
    let request = client
        .post(format!("{}/auc/bigmodel/recognize/flash", request.base.trim_end_matches('/')))
        .header("X-Api-Key", request.key.trim())
        .header("X-Api-Resource-Id", RESOURCE)
        .header("X-Api-Request-Id", uuid::Uuid::new_v4().to_string())
        .header("X-Api-Sequence", "-1")
        .timeout(Duration::from_secs(300))
        .json(&json!({
            "user": { "uid": "qiaomu-podcast" },
            "audio": { "data": audio },
            "request": options
        }));
    let response = request
        .send()
        .await
        .map_err(|error| (true, error.to_string()))?;
    let status = response.status();
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string()
    };
    let code = header("X-Api-Status-Code");
    let message = header("X-Api-Message");
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err((
            status.is_server_error(),
            format!("HTTP {status} {message} {body}"),
        ));
    }
    if code == SILENT {
        return Ok(Vec::new());
    }
    if !code.is_empty() && code != OK {
        return Err((
            code.starts_with("55"),
            format!("豆包识别失败 {code}: {message}"),
        ));
    }
    let parsed: Response = response
        .json()
        .await
        .map_err(|error| (false, format!("无法解析豆包返回: {error}")))?;
    Ok(parsed.result.unwrap_or_default().utterances)
}

struct Request {
    base: String,
    key: String,
    context: String,
}

/// 16 kHz 单声道音频 → 带逐字时间的词。base 是 API 前缀（…/api/v3）
pub async fn transcribe(
    base: &str,
    key: &str,
    hints: &[String],
    samples: Vec<f32>,
    progress: impl Fn(f32) + Send + Sync + 'static,
    cancelled: impl Fn() -> bool + Send + Sync + 'static,
) -> anyhow::Result<Vec<Word>> {
    if key.trim().is_empty() {
        bail!("请先在 设置 › 转写 里填写豆包语音的 API Key");
    }
    let total = samples.len() as f64 / SAMPLE_RATE as f64;
    let chunks = plan_chunks(&silence_midpoints(&samples), total, CHUNK_TARGET, CHUNK_MAX);
    let samples = Arc::new(samples);
    let settings = Arc::new(Request { base: base.into(), key: key.into(), context: context(hints) });
    let client = reqwest::Client::new();
    let semaphore = Arc::new(tokio::sync::Semaphore::new(CONCURRENCY));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let progress = Arc::new(progress);
    let cancelled = Arc::new(cancelled);
    let count = chunks.len();
    let mut set = tokio::task::JoinSet::new();
    for (index, (start, end)) in chunks.into_iter().enumerate() {
        let samples = samples.clone();
        let settings = settings.clone();
        let client = client.clone();
        let semaphore = semaphore.clone();
        let done = done.clone();
        let progress = progress.clone();
        let cancelled = cancelled.clone();
        set.spawn(async move {
            let _permit = semaphore.acquire().await.context("并发控制失败")?;
            let from = (start * SAMPLE_RATE as f64) as usize;
            let to = ((end * SAMPLE_RATE as f64) as usize).min(samples.len());
            let wav = pcm16_wav_bytes(&samples[from..to], SAMPLE_RATE as u32);
            let mut last = String::new();
            for attempt in 0..=RETRIES {
                if cancelled() {
                    bail!("已取消");
                }
                match recognize(&client, &settings, &wav).await {
                    Ok(utterances) => {
                        let words: Vec<Word> = utterances
                            .iter()
                            .flat_map(|utterance| utterance_words(utterance, start))
                            .collect();
                        let finished = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                        progress(finished as f32 / count as f32);
                        return Ok((index, words));
                    }
                    Err((false, message)) => bail!(message),
                    Err((true, message)) => {
                        last = message;
                        if attempt < RETRIES {
                            tokio::time::sleep(Duration::from_millis(800 * 2u64.pow(attempt)))
                                .await;
                        }
                    }
                }
            }
            bail!("连接豆包语音失败: {last}")
        });
    }
    let mut pieces = Vec::with_capacity(count);
    while let Some(joined) = set.join_next().await {
        pieces.push(joined.context("识别任务异常退出")??);
    }
    pieces.sort_by_key(|(index, _)| *index);
    Ok(pieces.into_iter().flat_map(|(_, words)| words).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_cut_at_pauses() {
        let chunks = plan_chunks(&[100.0, 290.0, 310.0, 600.0], 900.0, 300.0, 540.0);
        assert_eq!(chunks[0], (0.0, 290.0));
        assert!(chunks.iter().all(|(start, end)| end - start <= 540.0));
        assert_eq!(chunks.last().unwrap().1, 900.0);
    }

    #[test]
    fn maps_words_with_offset_and_punctuation() {
        let utterance = Utterance {
            start_time: 0.0,
            end_time: 1000.0,
            text: "呃，你好。".into(),
            words: vec![
                RawWord {
                    start_time: 0.0,
                    end_time: 200.0,
                    text: "呃".into(),
                },
                RawWord {
                    start_time: 400.0,
                    end_time: 600.0,
                    text: "你".into(),
                },
                RawWord {
                    start_time: 600.0,
                    end_time: 800.0,
                    text: "好".into(),
                },
            ],
        };
        let words = utterance_words(&utterance, 10.0);
        assert_eq!(words[0].text, "呃，");
        assert_eq!(words[2].text, "好。");
        assert!((words[1].start - 10.4).abs() < 1e-9);
    }
}
