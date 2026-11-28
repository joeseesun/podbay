//! [INPUT]: 依赖 doubao 的切段函数与逐字识别；依赖 align::Segment；依赖 llm::backoff / error_message / address_allowed；依赖 settings::Endpoint
//! [OUTPUT]: 导出 Service、SERVICES、DOUBAO_BASE、service、key_for（转写 Key 没填时沿用 AI 里同一家的）、recognize_segments、test
//! [POS]: 云端转写服务目录与请求（照 Capwise `asr_cloud.rs` 移植）。泊声按字剪辑：豆包直接给逐字时间，走 doubao；
//!        其他服务只给文字或句子时间，这里只负责切段、上传、拿回 Segment，逐字时间由 commands 用本机 Whisper 对齐补上
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use base64::Engine;
use podcast_core::wav::pcm16_wav_bytes;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::align::Segment;
use super::doubao::{plan_chunks, silence_midpoints};
use crate::llm::{address_allowed, backoff, error_message};
use crate::settings::Endpoint;

pub const DOUBAO_BASE: &str = "https://openspeech.bytedance.com/api/v3";
const SAMPLE_RATE: usize = 16_000;
const CONCURRENCY: usize = 3;
const RETRIES: u32 = 3;
const PROMPT_BUDGET: usize = 220;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    /// 火山引擎豆包语音，自带逐字时间
    Doubao,
    /// POST {base}/audio/transcriptions，multipart 上传
    OpenAiTranscriptions,
    /// POST {base}/chat/completions，音频放在 input_audio
    ChatAudio,
    /// DeepSeek：POST {base}/tools/asr，multipart 只有 file，单次 ≤ 120 秒 / 8 MiB，只回文字
    DeepSeek,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub id: &'static str,
    pub name: &'static str,
    pub note: &'static str,
    pub protocol: Protocol,
    pub base_url: &'static str,
    pub models: &'static [&'static str],
    /// 与 models 一一对应的中文名；为空就直接显示模型 id
    pub model_labels: &'static [&'static str],
    pub key_url: Option<&'static str>,
    /// 设置 › AI 里同一家服务商的 id：转写没单独填 Key 时沿用那边的
    pub llm_key: Option<&'static str>,
    pub needs_key: bool,
    /// 服务自己给逐字时间；否则用本机 Whisper 补
    pub word_times: bool,
    /// 热词作为 prompt 传给服务（Whisper 系只读 prompt 的结尾）
    #[serde(skip)]
    prompt_hints: bool,
    #[serde(skip)]
    chunk_target: f64,
    #[serde(skip)]
    chunk_max: f64,
}

const fn openai_style(id: &'static str, name: &'static str, note: &'static str, base_url: &'static str, models: &'static [&'static str], key_url: Option<&'static str>) -> Service {
    Service { id, name, note, protocol: Protocol::OpenAiTranscriptions, base_url, models, model_labels: &[], key_url, llm_key: None, needs_key: true, word_times: false, prompt_hints: false, chunk_target: 20.0, chunk_max: 40.0 }
}

pub static SERVICES: &[Service] = &[
    Service {
        id: "doubao",
        name: "豆包语音",
        note: "中文准、自带逐字时间，只需 API Key。录音文件识别 2.0、极速版、流式识别 2.0 开通哪个用哪个。",
        protocol: Protocol::Doubao,
        base_url: DOUBAO_BASE,
        models: &["auto", "volc.seedasr.auc", "volc.bigasr.auc_turbo", "volc.seedasr.sauc.duration", "volc.seedasr.sauc.concurrent"],
        model_labels: &["自动（按 Key 开通的资源）", "录音文件识别 2.0", "极速版", "流式识别 2.0 · 小时版", "流式识别 2.0 · 并发版"],
        key_url: Some("https://console.volcengine.com/speech/new/setting/apikeys"),
        llm_key: None,
        needs_key: true,
        word_times: true,
        prompt_hints: false,
        chunk_target: 300.0,
        chunk_max: 540.0,
    },
    Service {
        protocol: Protocol::DeepSeek,
        llm_key: Some("deepseek"),
        chunk_target: 60.0,
        chunk_max: 110.0,
        ..openai_style("deepseek", "DeepSeek", "中文准、自动识别语种，和大模型共用一个 Key。只回文字，逐字时间由本机 Whisper 对齐。", "https://api.deepseek.com/v1", &["deepseek-asr"], Some("https://platform.deepseek.com/api_keys"))
    },
    Service { llm_key: Some("siliconflow"), ..openai_style("siliconflow", "硅基流动", "可选 Qwen3-ASR、SenseVoice 等云端语音模型。", "https://api.siliconflow.cn/v1",
        &["Qwen/Qwen3-ASR-1.7B", "FunAudioLLM/SenseVoiceSmall", "XingChenAGI/XingChenASR-V3.2"], Some("https://cloud.siliconflow.cn/account/ak")) },
    Service { chunk_target: 18.0, chunk_max: 28.0, llm_key: Some("zhipu"), ..openai_style("glm", "智谱 GLM", "长录音会自动分段识别再合并。", "https://open.bigmodel.cn/api/paas/v4", &["glm-asr-2512"], Some("https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys")) },
    Service { llm_key: Some("stepfun"), ..openai_style("stepfun", "阶跃星辰", "Step ASR，费用按服务商规则计算。", "https://api.stepfun.com/v1", &["stepaudio-2.5-asr", "step-asr"], Some("https://platform.stepfun.com/interface-key")) },
    Service { protocol: Protocol::ChatAudio, llm_key: Some("mimo"), ..openai_style("mimo", "小米 MiMo", "支持粤语、吴语、闽南语、四川话。", "https://api.xiaomimimo.com/v1", &["mimo-v2.5-asr"], Some("https://platform.xiaomimimo.com/")) },
    Service { prompt_hints: true, llm_key: Some("groq"), ..openai_style("groq", "Groq（Whisper）", "速度很快，返回句子时间。", "https://api.groq.com/openai/v1", &["whisper-large-v3-turbo", "whisper-large-v3"], Some("https://console.groq.com/keys")) },
    Service { prompt_hints: true, llm_key: Some("openai"), ..openai_style("openai", "OpenAI", "whisper-1 返回句子时间。", "https://api.openai.com/v1", &["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"], Some("https://platform.openai.com/api-keys")) },
    Service { needs_key: false, ..openai_style("local-server", "本机服务（OpenAI 兼容）", "你在本机跑的识别服务，如 mlx-qwen3-asr，音频不离开这台电脑。", "http://127.0.0.1:8765/v1", &["Qwen/Qwen3-ASR-0.6B", "whisper-1"], None) },
    Service { needs_key: false, ..openai_style("custom", "自定义（OpenAI 兼容）", "任何兼容 /audio/transcriptions 的服务。", "", &[], None) },
];

pub fn service(id: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|service| service.id == id)
}

/// 转写用的 Key：转写里单独填的优先，没填就沿用 设置 › AI 里同一家的
pub fn key_for<'a>(settings: &'a crate::settings::Settings, service: &Service) -> &'a str {
    let own = settings.asr_services.key(service.id);
    if !own.is_empty() {
        return own;
    }
    service.llm_key.map_or("", |id| settings.llm_services.key(id))
}

impl Service {
    /// 只向已知会返回句子时间的模型要 verbose_json，别的模型要了可能报错
    fn wants_segments(&self, model: &str) -> bool {
        self.id == "groq" || (self.id == "openai" && model == "whisper-1")
    }
}

/* ============================== 回复整理 ============================== */

/// 去掉 SenseVoice 的 <|标签|> 与表情，压掉多余空白
fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<|") {
        out.push_str(&rest[..start]);
        rest = rest[start..].find("|>").map_or("", |end| &rest[start + end + 2..]);
    }
    out.push_str(rest);
    out.chars()
        .filter(|c| !matches!(*c as u32, 0x1F300..=0x1FAFF | 0x2600..=0x27BF | 0xFE0F))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Qwen3-ASR 会回 `language Chinese<asr_text>…`
fn asr_text(reply: &str) -> &str {
    reply.split_once("<asr_text>").map_or(reply, |(_, text)| text).trim_end_matches("</asr_text>")
}

/// 没有时间的整段文字：按句号切开，按字数摊到这段音频上
fn spread(text: &str, start: f64, end: f64) -> Vec<Segment> {
    let mut sentences: Vec<String> = Vec::new();
    let mut current = String::new();
    for c in text.chars() {
        current.push(c);
        if "。！？!?；;".contains(c) {
            sentences.push(std::mem::take(&mut current));
        }
    }
    if !current.trim().is_empty() {
        sentences.push(current);
    }
    let total: usize = sentences.iter().map(|s| s.chars().count()).sum::<usize>().max(1);
    let span = (end - start).max(0.0);
    let mut at = start;
    sentences
        .into_iter()
        .map(|text| {
            let length = span * text.chars().count() as f64 / total as f64;
            let segment = Segment { start: at, end: at + length, text: text.trim().to_string() };
            at += length;
            segment
        })
        .filter(|segment| !segment.text.is_empty())
        .collect()
}

#[derive(Deserialize)]
struct Transcription {
    #[serde(default)]
    text: String,
    segments: Option<Vec<TimedSegment>>,
}

#[derive(Deserialize)]
struct TimedSegment {
    start: f64,
    end: f64,
    #[serde(default)]
    text: String,
}

/* ============================== 请求 ============================== */

struct Request<'a> {
    service: &'static Service,
    endpoint: &'a Endpoint,
    key: &'a str,
    prompt: &'a str,
}

enum Failure {
    Retry(String),
    Fatal(String),
}

async fn send_once(client: &reqwest::Client, request: &Request<'_>, wav: &[u8], start: f64, end: f64) -> Result<Vec<Segment>, Failure> {
    let Request { service, endpoint, key, prompt } = *request;
    let base = endpoint.base_url.trim().trim_end_matches('/');
    let name = service.name;
    let builder = match service.protocol {
        Protocol::Doubao => return Err(Failure::Fatal("豆包走逐字识别，不经过这里".into())),
        Protocol::DeepSeek => {
            let file = reqwest::multipart::Part::bytes(wav.to_vec())
                .file_name("chunk.wav")
                .mime_str("audio/wav")
                .map_err(|error| Failure::Fatal(error.to_string()))?;
            client.post(format!("{base}/tools/asr")).multipart(reqwest::multipart::Form::new().part("file", file))
        }
        Protocol::OpenAiTranscriptions => {
            let segments = service.wants_segments(&endpoint.model);
            let file = reqwest::multipart::Part::bytes(wav.to_vec())
                .file_name("chunk.wav")
                .mime_str("audio/wav")
                .map_err(|error| Failure::Fatal(error.to_string()))?;
            let mut form = reqwest::multipart::Form::new()
                .text("model", endpoint.model.trim().to_string())
                .text("response_format", if segments { "verbose_json" } else { "json" });
            if segments {
                form = form.text("timestamp_granularities[]", "segment");
            }
            if !prompt.is_empty() {
                form = form.text("prompt", prompt.to_string());
            }
            client.post(format!("{base}/audio/transcriptions")).multipart(form.part("file", file))
        }
        Protocol::ChatAudio => {
            let audio = base64::engine::general_purpose::STANDARD.encode(wav);
            client.post(format!("{base}/chat/completions")).json(&json!({
                "model": endpoint.model.trim(),
                "messages": [{ "role": "user", "content": [{ "type": "input_audio", "input_audio": { "data": format!("data:audio/wav;base64,{audio}") } }] }],
                "asr_options": { "language": "auto" },
                "stream": false,
            }))
        }
    };
    let builder = if key.is_empty() { builder } else { builder.bearer_auth(key) };
    let response = builder.timeout(REQUEST_TIMEOUT).send().await.map_err(|error| Failure::Retry(error.to_string()))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let retry_after = response.headers().get("Retry-After").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<f64>().ok());
        let detail = error_message(&response.text().await.unwrap_or_default());
        if status == 401 || status == 403 {
            return Err(Failure::Fatal(format!("{name} 拒绝了这个 API Key，请检查")));
        }
        if status == 402 || ["quota", "balance", "insufficient", "额度", "余额", "欠费"].iter().any(|w| detail.to_lowercase().contains(w)) {
            return Err(Failure::Fatal(format!("{name} 额度不足：{detail}")));
        }
        let message = format!("{name} 识别失败（{status}）：{detail}");
        if status == 429 || status >= 500 {
            if let Some(seconds) = retry_after {
                tokio::time::sleep(backoff(0, Some(seconds))).await;
            }
            return Err(Failure::Retry(message));
        }
        return Err(Failure::Fatal(message));
    }
    let unreadable = || Failure::Fatal(format!("读不懂 {name} 的返回"));
    match service.protocol {
        Protocol::OpenAiTranscriptions => {
            let parsed: Transcription = response.json().await.map_err(|_| unreadable())?;
            Ok(match parsed.segments.filter(|segments| !segments.is_empty()) {
                Some(segments) => segments
                    .into_iter()
                    .map(|segment| Segment { start: start + segment.start, end: start + segment.end.max(segment.start), text: tidy(&segment.text) })
                    .filter(|segment| !segment.text.is_empty())
                    .collect(),
                None => spread(&tidy(&parsed.text), start, end),
            })
        }
        Protocol::DeepSeek => {
            let value: Value = response.json().await.map_err(|_| unreadable())?;
            Ok(spread(&tidy(value["text"].as_str().unwrap_or_default()), start, end))
        }
        _ => {
            let value: Value = response.json().await.map_err(|_| unreadable())?;
            let text = value.pointer("/choices/0/message/content").and_then(Value::as_str).unwrap_or_default();
            Ok(spread(&tidy(asr_text(text)), start, end))
        }
    }
}

async fn with_retry(client: &reqwest::Client, request: &Request<'_>, samples: &[f32], start: f64) -> anyhow::Result<Vec<Segment>> {
    let wav = pcm16_wav_bytes(samples, SAMPLE_RATE as u32);
    let end = start + samples.len() as f64 / SAMPLE_RATE as f64;
    let mut last = String::new();
    for attempt in 0..=RETRIES {
        match send_once(client, request, &wav, start, end).await {
            Ok(segments) => return Ok(segments),
            Err(Failure::Fatal(message)) => bail!(message),
            Err(Failure::Retry(message)) => {
                last = message;
                if attempt < RETRIES {
                    tokio::time::sleep(backoff(attempt, None)).await;
                }
            }
        }
    }
    bail!("连不上 {}：{last}", request.service.name)
}

/// Whisper 只读 prompt 的结尾，所以留最后几个热词
fn prompt(service: &Service, hints: &[String]) -> String {
    if !service.prompt_hints {
        return String::new();
    }
    let joined = hints.iter().map(|h| h.trim()).filter(|h| !h.is_empty()).collect::<Vec<_>>().join(", ");
    let chars: Vec<char> = joined.chars().collect();
    chars[chars.len().saturating_sub(PROMPT_BUDGET)..].iter().collect()
}

fn check(service: &Service, endpoint: &Endpoint, key: &str) -> anyhow::Result<()> {
    if !address_allowed(&endpoint.base_url) {
        bail!("{} 的地址必须是 https，或本机的 http 地址", service.name);
    }
    if endpoint.model.trim().is_empty() && service.protocol != Protocol::DeepSeek {
        bail!("请先给 {} 选一个模型", service.name);
    }
    if service.needs_key && key.trim().is_empty() {
        bail!("请先填写 {} 的 API Key（转写里填，或在 设置 › AI 里配好同一家）", service.name);
    }
    Ok(())
}

/// 16 kHz 单声道音频切在停顿处，几段并发上传，拿回会话时间轴上的文字段
pub async fn recognize_segments(
    service: &'static Service,
    endpoint: Endpoint,
    key: String,
    hints: &[String],
    samples: Arc<Vec<f32>>,
    progress: impl Fn(f32) + Send + Sync + 'static,
    cancelled: impl Fn() -> bool + Send + Sync + 'static,
) -> anyhow::Result<Vec<Segment>> {
    check(service, &endpoint, &key)?;
    let total = samples.len() as f64 / SAMPLE_RATE as f64;
    let chunks = plan_chunks(&silence_midpoints(&samples), total, service.chunk_target, service.chunk_max);
    let count = chunks.len();
    let prompt = Arc::new(prompt(service, hints));
    let shared = Arc::new((endpoint, key));
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build()?;
    let semaphore = Arc::new(tokio::sync::Semaphore::new(CONCURRENCY));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let progress = Arc::new(progress);
    let cancelled = Arc::new(cancelled);
    let mut set = tokio::task::JoinSet::new();
    for (index, (start, end)) in chunks.into_iter().enumerate() {
        let (samples, prompt, shared, client, semaphore, done, progress, cancelled) =
            (samples.clone(), prompt.clone(), shared.clone(), client.clone(), semaphore.clone(), done.clone(), progress.clone(), cancelled.clone());
        set.spawn(async move {
            let _permit = semaphore.acquire().await.context("并发控制失败")?;
            anyhow::ensure!(!cancelled(), "已取消");
            let from = (start * SAMPLE_RATE as f64) as usize;
            let to = ((end * SAMPLE_RATE as f64) as usize).min(samples.len());
            let request = Request { service, endpoint: &shared.0, key: shared.1.trim(), prompt: &prompt };
            let segments = with_retry(&client, &request, &samples[from..to], start).await?;
            let finished = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            progress(finished as f32 / count as f32);
            Ok::<_, anyhow::Error>((index, segments))
        });
    }
    let mut pieces = Vec::with_capacity(count);
    while let Some(joined) = set.join_next().await {
        pieces.push(joined.context("识别任务异常退出")??);
    }
    pieces.sort_by_key(|(index, _)| *index);
    Ok(pieces.into_iter().flat_map(|(_, segments)| segments).collect())
}

/// 「测试」：发两秒 440 Hz 正弦波，能拿到回复就算通。返回一句给人看的结果
pub async fn test(service: &'static Service, endpoint: &Endpoint, key: &str) -> anyhow::Result<String> {
    check(service, endpoint, key)?;
    let started = std::time::Instant::now();
    if service.protocol == Protocol::Doubao {
        let resource = super::doubao::probe(&endpoint.base_url, key, &endpoint.model).await?;
        return Ok(format!("可用 · {resource} · {} 毫秒", started.elapsed().as_millis()));
    }
    let tone: Vec<f32> = (0..SAMPLE_RATE * 2)
        .map(|index| (index as f32 * 440.0 * std::f32::consts::TAU / SAMPLE_RATE as f32).sin() * 0.2)
        .collect();
    let client = reqwest::Client::new();
    let request = Request { service, endpoint, key: key.trim(), prompt: "" };
    with_retry(&client, &request, &tone, 0.0).await?;
    Ok(format!("可用 · {} 毫秒", started.elapsed().as_millis()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_ids_unique_and_addresses_valid() {
        let mut ids: Vec<_> = SERVICES.iter().map(|s| s.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), SERVICES.len());
        assert!(SERVICES.iter().filter(|s| !s.base_url.is_empty()).all(|s| address_allowed(s.base_url)));
        assert!(ids.iter().all(|id| *id != "local"));
    }

    #[test]
    fn untimed_text_spreads_by_sentence() {
        let segments = spread("你好。今天聊播客！", 10.0, 19.0);
        assert_eq!(segments.len(), 2);
        assert!((segments[0].start - 10.0).abs() < 1e-9);
        assert!((segments[1].end - 19.0).abs() < 1e-9);
        assert!(segments[0].end <= segments[1].start + 1e-9);
    }

    #[test]
    fn replies_lose_tags_and_language_prefix() {
        assert_eq!(tidy("<|zh|><|NEUTRAL|>你好 😀 世界"), "你好 世界");
        assert_eq!(asr_text("language Chinese<asr_text>你好</asr_text>"), "你好");
    }

    #[test]
    fn whisper_prompt_keeps_last_terms() {
        let groq = service("groq").unwrap();
        assert_eq!(prompt(groq, &["泊声".into(), " DeepSeek ".into()]), "泊声, DeepSeek");
        assert_eq!(prompt(service("glm").unwrap(), &["泊声".into()]), "");
    }
}
