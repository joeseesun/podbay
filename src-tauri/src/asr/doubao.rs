//! Volcano Engine (Doubao) "flash" recognition. Request shape, chunking at
//! pauses and the response mapping are ported from Capwise `asr_cloud.rs`.
//! 只用新版控制台的 API Key；热词经 corpus.context 传给豆包。
//! Key 开通的资源各不相同：2.0 标准版（提交 + 查询）、极速版、流式 2.0（doubao_stream）依次试，
//! 试通的记下来，下次直接用。全都没开通时报出试过哪些。
//! silence_midpoints / plan_chunks 也供 cloud 的其他服务切段用。
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, bail};
use base64::Engine;
use podcast_core::fillers::{is_cjk, is_punctuation};
use podcast_core::model::Word;
use podcast_core::wav::pcm16_wav_bytes;
use serde::Deserialize;
use serde_json::json;


const CONTEXT_BUDGET: usize = 800;
const OK: &str = "20000000";
const PROCESSING: &str = "20000001";
const QUEUED: &str = "20000002";
const SILENT: &str = "20000003";
const NOT_GRANTED: &str = "45000030";
const STANDARD_TIMEOUT: Duration = Duration::from_secs(20 * 60);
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
pub(crate) struct Utterance {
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
pub(crate) struct Response {
    result: Option<ResultBody>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ResultBody {
    #[serde(default)]
    pub(crate) text: String,
    #[serde(default)]
    pub(crate) utterances: Vec<Utterance>,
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

/* ============================== 资源：Key 开通了哪个就用哪个 ============================== */

/// 豆包语音的四种计费资源。新版控制台的 Key 往往只开通其中一两个
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resource {
    /// 录音文件识别 2.0 标准版：提交 + 查询，base64 音频直传
    Standard,
    /// 录音文件识别 1.0 极速版：一次请求出结果（已从控制台下线，老用户可用）
    Flash,
    /// 流式识别 2.0 小时版：WebSocket 边传边识别
    StreamDuration,
    /// 流式识别 2.0 并发版
    StreamConcurrent,
}

impl Resource {
    pub const ALL: [Resource; 4] = [Resource::Standard, Resource::Flash, Resource::StreamDuration, Resource::StreamConcurrent];

    pub fn id(self) -> &'static str {
        match self {
            Self::Standard => "volc.seedasr.auc",
            Self::Flash => "volc.bigasr.auc_turbo",
            Self::StreamDuration => "volc.seedasr.sauc.duration",
            Self::StreamConcurrent => "volc.seedasr.sauc.concurrent",
        }
    }

    /// 设置里的「模型」：填了某个资源 id 就只用它；auto 或旧值按顺序试
    pub fn candidates(model: &str) -> Vec<Resource> {
        match Self::ALL.into_iter().find(|resource| resource.id() == model.trim()) {
            Some(resource) => vec![resource],
            None => Self::ALL.to_vec(),
        }
    }
}

pub const AUTO: &str = "auto";

/// 各 Key 上次试通的资源，下次直接用，不再逐个试
static RESOLVED: Mutex<Option<HashMap<String, Resource>>> = Mutex::new(None);

fn remembered(key: &str) -> Option<Resource> {
    RESOLVED.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|map| map.get(key).copied())
}

fn remember(key: &str, resource: Option<Resource>) {
    let mut guard = RESOLVED.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    match resource {
        Some(resource) => map.insert(key.to_string(), resource),
        None => map.remove(key),
    };
}

pub(crate) enum Failure {
    /// 这个 Key 没开通这个资源（45000030 / 403）：换下一个资源
    NotGranted,
    Retry(String),
    Fatal(String),
}

pub(crate) struct Request {
    pub base: String,
    pub key: String,
    pub context: String,
}

fn request_options(context: &str) -> serde_json::Value {
    let mut options = json!({ "model_name": "bigmodel", "enable_itn": true, "enable_punc": true, "show_utterances": true });
    if !context.is_empty() {
        options["corpus"] = json!({ "context": context });
    }
    options
}

fn header(response: &reqwest::Response, name: &str) -> String {
    response.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or_default().to_string()
}

/// 豆包把结果码放在响应头里：先看 HTTP 状态，再看 X-Api-Status-Code
fn classify(status: reqwest::StatusCode, code: &str, message: &str) -> Option<Failure> {
    if code == NOT_GRANTED || (status.as_u16() == 403 && message.contains("not granted")) {
        return Some(Failure::NotGranted);
    }
    if status.as_u16() == 401 || (status.as_u16() == 403) {
        return Some(Failure::Fatal(format!("豆包语音拒绝了这个 API Key（{code} {message}）")));
    }
    if status.is_server_error() || status.as_u16() == 429 || code.starts_with("55") {
        return Some(Failure::Retry(format!("豆包语音暂时不可用（{} {code} {message}）", status.as_u16())));
    }
    if !status.is_success() {
        return Some(Failure::Fatal(format!("豆包识别失败（{} {code} {message}）", status.as_u16())));
    }
    None
}

fn signed(builder: reqwest::RequestBuilder, request: &Request, resource: Resource, request_id: &str) -> reqwest::RequestBuilder {
    builder
        .header("X-Api-Key", request.key.trim())
        .header("X-Api-Resource-Id", resource.id())
        .header("X-Api-Request-Id", request_id)
}

/// 极速版：一次请求出结果
async fn flash(client: &reqwest::Client, request: &Request, wav: &[u8]) -> Result<Vec<Utterance>, Failure> {
    let audio = base64::engine::general_purpose::STANDARD.encode(wav);
    let id = uuid::Uuid::new_v4().to_string();
    let response = signed(client.post(format!("{}/auc/bigmodel/recognize/flash", request.base.trim_end_matches('/'))), request, Resource::Flash, &id)
        .header("X-Api-Sequence", "-1")
        .timeout(Duration::from_secs(300))
        .json(&json!({ "user": { "uid": "podbay" }, "audio": { "data": audio }, "request": request_options(&request.context) }))
        .send()
        .await
        .map_err(|error| Failure::Retry(error.to_string()))?;
    let (code, message) = (header(&response, "X-Api-Status-Code"), header(&response, "X-Api-Message"));
    if let Some(failure) = classify(response.status(), &code, &message) {
        return Err(failure);
    }
    if code == SILENT {
        return Ok(Vec::new());
    }
    if !code.is_empty() && code != OK {
        return Err(Failure::Fatal(format!("豆包识别失败 {code}: {message}")));
    }
    let parsed: Response = response.json().await.map_err(|error| Failure::Fatal(format!("读不懂豆包的返回: {error}")))?;
    Ok(parsed.result.unwrap_or_default().utterances)
}

/// 2.0 标准版：提交后按 X-Api-Request-Id 轮询查询。音频以 base64 放在 audio.data（实测可用，文档只写了 url）
async fn standard(client: &reqwest::Client, request: &Request, wav: &[u8], cancelled: &(dyn Fn() -> bool + Send + Sync)) -> Result<Vec<Utterance>, Failure> {
    let base = request.base.trim_end_matches('/').to_string();
    let audio = base64::engine::general_purpose::STANDARD.encode(wav);
    let id = uuid::Uuid::new_v4().to_string();
    let response = signed(client.post(format!("{base}/auc/bigmodel/submit")), request, Resource::Standard, &id)
        .header("X-Api-Sequence", "-1")
        .timeout(Duration::from_secs(300))
        .json(&json!({
            "user": { "uid": "podbay" },
            "audio": { "data": audio, "format": "wav", "codec": "raw", "rate": SAMPLE_RATE, "bits": 16, "channel": 1 },
            "request": request_options(&request.context)
        }))
        .send()
        .await
        .map_err(|error| Failure::Retry(error.to_string()))?;
    let (code, message) = (header(&response, "X-Api-Status-Code"), header(&response, "X-Api-Message"));
    if let Some(failure) = classify(response.status(), &code, &message) {
        return Err(failure);
    }
    if !code.is_empty() && code != OK {
        return Err(Failure::Fatal(format!("豆包提交失败 {code}: {message}")));
    }
    let logid = header(&response, "X-Tt-Logid");
    let started = std::time::Instant::now();
    let mut wait = Duration::from_millis(800);
    loop {
        if cancelled() {
            return Err(Failure::Fatal("已取消".into()));
        }
        if started.elapsed() > STANDARD_TIMEOUT {
            return Err(Failure::Fatal("豆包识别超时，请稍后重试".into()));
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 3 / 2).min(Duration::from_secs(4));
        let mut query = signed(client.post(format!("{base}/auc/bigmodel/query")), request, Resource::Standard, &id).timeout(Duration::from_secs(60)).json(&json!({}));
        if !logid.is_empty() {
            query = query.header("X-Tt-Logid", &logid);
        }
        let response = match query.send().await {
            Ok(response) => response,
            Err(_) => continue,
        };
        let (code, message) = (header(&response, "X-Api-Status-Code"), header(&response, "X-Api-Message"));
        if let Some(failure) = classify(response.status(), &code, &message) {
            return Err(failure);
        }
        match code.as_str() {
            OK => {
                let parsed: Response = response.json().await.map_err(|error| Failure::Fatal(format!("读不懂豆包的返回: {error}")))?;
                return Ok(parsed.result.unwrap_or_default().utterances);
            }
            PROCESSING | QUEUED => continue,
            SILENT => return Ok(Vec::new()),
            _ => return Err(Failure::Fatal(format!("豆包识别失败 {code}: {message}"))),
        }
    }
}

async fn recognize(client: &reqwest::Client, request: &Request, resource: Resource, wav: &[u8], cancelled: &(dyn Fn() -> bool + Send + Sync)) -> Result<Vec<Utterance>, Failure> {
    match resource {
        Resource::Standard => standard(client, request, wav, cancelled).await,
        Resource::Flash => flash(client, request, wav).await,
        Resource::StreamDuration | Resource::StreamConcurrent => super::doubao_stream::recognize(request, resource, wav).await,
    }
}

/// 一段音频：可重试的失败退避重试；没开通原样上报，由上层换资源
async fn recognize_with_retry(client: &reqwest::Client, request: &Request, resource: Resource, wav: &[u8], cancelled: &(dyn Fn() -> bool + Send + Sync)) -> Result<Vec<Utterance>, Failure> {
    let mut last = String::new();
    for attempt in 0..=RETRIES {
        if cancelled() {
            return Err(Failure::Fatal("已取消".into()));
        }
        match recognize(client, request, resource, wav, cancelled).await {
            Err(Failure::Retry(message)) => {
                last = message;
                if attempt < RETRIES {
                    tokio::time::sleep(Duration::from_millis(800 * 2u64.pow(attempt))).await;
                }
            }
            other => return other,
        }
    }
    Err(Failure::Fatal(format!("连接豆包语音失败: {last}")))
}

fn not_granted_message(tried: &[Resource]) -> String {
    let names: Vec<&str> = tried
        .iter()
        .map(|resource| match resource {
            Resource::Standard => "录音文件识别 2.0（标准版）",
            Resource::Flash => "录音文件识别极速版",
            Resource::StreamDuration => "流式识别 2.0（小时版）",
            Resource::StreamConcurrent => "流式识别 2.0（并发版）",
        })
        .collect();
    format!("这个 API Key 没有开通：{}。请在火山引擎「豆包语音」控制台开通其中一个", names.join("、"))
}

/// 16 kHz 单声道音频 → 带逐字时间的词。base 是 API 前缀（…/api/v3），model 是资源 id 或 auto。
/// 第一段依次试候选资源，试通后其余段并发用同一个资源，并记住给下次
#[allow(clippy::too_many_arguments)]
pub async fn transcribe(
    base: &str,
    key: &str,
    model: &str,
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
    let request = Arc::new(Request { base: base.into(), key: key.into(), context: context(hints) });
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build()?;
    let cancelled: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(cancelled);
    let progress = Arc::new(progress);
    let count = chunks.len();
    let wav_of = |(start, end): (f64, f64)| {
        let from = (start * SAMPLE_RATE as f64) as usize;
        let to = ((end * SAMPLE_RATE as f64) as usize).min(samples.len());
        pcm16_wav_bytes(&samples[from..to], SAMPLE_RATE as u32)
    };

    // 第一段：定下资源
    let mut candidates = Resource::candidates(model);
    if let Some(known) = remembered(key).filter(|known| candidates.contains(known)) {
        candidates.retain(|resource| *resource != known);
        candidates.insert(0, known);
    }
    let first = wav_of(chunks[0]);
    let mut tried = Vec::new();
    let mut resolved = None;
    for resource in candidates {
        tried.push(resource);
        match recognize_with_retry(&client, &request, resource, &first, cancelled.as_ref()).await {
            Ok(utterances) => {
                resolved = Some((resource, utterances));
                break;
            }
            Err(Failure::NotGranted) => continue,
            Err(Failure::Fatal(message) | Failure::Retry(message)) => bail!(message),
        }
    }
    let Some((resource, first_utterances)) = resolved else {
        remember(key, None);
        bail!(not_granted_message(&tried));
    };
    remember(key, Some(resource));
    progress(1.0 / count as f32);
    let mut pieces = vec![(0usize, first_utterances.iter().flat_map(|u| utterance_words(u, chunks[0].0)).collect::<Vec<Word>>())];

    // 其余段并发
    let semaphore = Arc::new(tokio::sync::Semaphore::new(CONCURRENCY));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(1));
    let mut set = tokio::task::JoinSet::new();
    for (index, chunk) in chunks.iter().copied().enumerate().skip(1) {
        let wav = wav_of(chunk);
        let (request, client, semaphore, done, progress, cancelled) = (request.clone(), client.clone(), semaphore.clone(), done.clone(), progress.clone(), cancelled.clone());
        set.spawn(async move {
            let _permit = semaphore.acquire().await.context("并发控制失败")?;
            let utterances = match recognize_with_retry(&client, &request, resource, &wav, cancelled.as_ref()).await {
                Ok(utterances) => utterances,
                Err(Failure::NotGranted) => bail!(not_granted_message(&[resource])),
                Err(Failure::Fatal(message) | Failure::Retry(message)) => bail!(message),
            };
            let words: Vec<Word> = utterances.iter().flat_map(|u| utterance_words(u, chunk.0)).collect();
            let finished = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            progress(finished as f32 / count as f32);
            Ok::<_, anyhow::Error>((index, words))
        });
    }
    while let Some(joined) = set.join_next().await {
        pieces.push(joined.context("识别任务异常退出")??);
    }
    pieces.sort_by_key(|(index, _)| *index);
    Ok(pieces.into_iter().flat_map(|(_, words)| words).collect())
}

/// 「测试连接」：两秒测试音走一遍完整流程，返回试通的资源
pub async fn probe(base: &str, key: &str, model: &str) -> anyhow::Result<&'static str> {
    let tone: Vec<f32> = (0..SAMPLE_RATE * 2).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / SAMPLE_RATE as f32).sin() * 0.2).collect();
    transcribe(base, key, model, &[], tone, |_| {}, || false).await?;
    Ok(remembered(key).map_or("", |resource| match resource {
        Resource::Standard => "录音文件识别 2.0",
        Resource::Flash => "极速版",
        Resource::StreamDuration => "流式识别 2.0（小时版）",
        Resource::StreamConcurrent => "流式识别 2.0（并发版）",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// DOUBAO_KEY=… DOUBAO_WAV=16k 单声道 wav [DOUBAO_MODEL=资源 id] cargo test real_key -- --ignored --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs DOUBAO_KEY and DOUBAO_WAV"]
    async fn real_key_transcribes() {
        let key = std::env::var("DOUBAO_KEY").unwrap();
        let model = std::env::var("DOUBAO_MODEL").unwrap_or_else(|_| AUTO.into());
        let samples = podcast_core::wav::AudioAsset::open(std::path::Path::new(&std::env::var("DOUBAO_WAV").unwrap())).unwrap().mono_samples();
        let words = transcribe(super::super::cloud::DOUBAO_BASE, &key, &model, &[], samples, |_| {}, || false).await.unwrap();
        let text: String = words.iter().map(|w| w.text.as_str()).collect();
        eprintln!("{:?} {text}", remembered(&key));
        assert!(!words.is_empty());
    }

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
