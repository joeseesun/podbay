//! [INPUT]: 依赖 settings 的 Settings / Endpoint / ServiceStore；依赖 catalog 的服务商目录；依赖 agents 的本机助手对话
//! [OUTPUT]: 导出 chat（按默认模型发一次对话）、chat_provider（指定服务商，测试连接用）、target、target_label、parse_object、backoff；
//!           转出 catalog 与 discover 的公开项
//! [POS]: 所有大模型调用的唯一入口。本机助手的模型被拒时依次换模型（agent_chat），调通的记在内存里。ai.rs、compose.rs、dialog/director.rs 只调 chat，不关心默认的是云端服务商还是本机助手（acp:{助手}:{模型}）。
//!        请求格式按协议分四种（OpenAI 兼容 / Anthropic / Gemini / Ollama），429 与 5xx 退避重试（照 Capwise 移植）
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
pub mod catalog;
pub mod discover;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail};
use serde_json::{Value, json};

pub use catalog::{Protocol, Provider, address_allowed, normalize_address, provider, provider_for_address};

use crate::settings::{Endpoint, Settings};

const RETRIES: u32 = 3;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);

/// 默认模型的来源
pub enum Target<'a> {
    Provider(&'static Provider, &'a Endpoint, &'a str),
    Agent { agent: &'a str, model: &'a str },
}

/// 服务商配好了：地址合法、模型非空、需要 Key 的填了 Key
pub fn ready(settings: &Settings, id: &str) -> bool {
    let (Some(provider), Some(endpoint)) = (provider(id), settings.llm_services.endpoint(id)) else {
        return false;
    };
    address_allowed(&endpoint.base_url)
        && !endpoint.model.trim().is_empty()
        && (!provider.needs_key() || !settings.llm_services.key(id).is_empty())
}

/// 选中的默认模型；没选或选的不可用时，退到第一个配好的服务商
pub fn target(settings: &Settings) -> Option<Target<'_>> {
    if let Some(chosen) = settings.llm_default.as_deref() {
        if let Some(rest) = chosen.strip_prefix("acp:") {
            let (agent, chosen_model) = rest.split_once(':').unwrap_or((rest, ""));
            if let Some(connection) = settings.agents.iter().find(|connection| connection.id == agent) {
                let model = if chosen_model.is_empty() { connection.model.as_str() } else { chosen_model };
                return Some(Target::Agent { agent, model });
            }
        } else if ready(settings, chosen) {
            return Some(Target::Provider(provider(chosen)?, settings.llm_services.endpoint(chosen)?, settings.llm_services.key(chosen)));
        }
    }
    settings.llm_services.endpoints.keys().find(|id| ready(settings, id)).and_then(|id| {
        Some(Target::Provider(provider(id)?, settings.llm_services.endpoint(id)?, settings.llm_services.key(id)))
    })
}

/// 当前默认大模型的友好展示名；未配置时返回 None
pub fn target_label(settings: &Settings) -> Option<String> {
    match target(settings)? {
        Target::Provider(provider, ..) => Some(provider.name.to_string()),
        Target::Agent { agent, .. } => {
            let name = settings
                .agents
                .iter()
                .find(|connection| connection.id == agent)
                .map(|connection| connection.name.trim())
                .filter(|name| !name.is_empty())
                .unwrap_or(agent);
            Some(name.to_string())
        }
    }
}

/// 用默认模型对话一次。json_mode 只是提示，回复仍按文本返回，由调用方 parse_object
pub async fn chat(settings: &Settings, system: &str, user: &str, json_mode: bool) -> anyhow::Result<String> {
    match target(settings).context("请先在 设置 › AI 里添加一个大模型，或连接本机 AI 助手")? {
        Target::Provider(provider, endpoint, key) => chat_provider(provider, endpoint, key, system, user, json_mode).await,
        Target::Agent { agent, model } => {
            let connection = settings.agents.iter().find(|connection| connection.id == agent).context("这个本机助手已断开")?;
            agent_chat(connection, model, system, user).await.map_err(anyhow::Error::msg)
        }
    }
}

/* ============================== 本机助手：模型调不动时换一个 ============================== */

/// 每个助手上次调通的模型：下次先用它
static WORKING_MODEL: std::sync::Mutex<Option<std::collections::HashMap<String, String>>> = std::sync::Mutex::new(None);
const MODEL_ATTEMPTS: usize = 4;

/// 报错说的是模型本身不能用（账号不支持、目录里没有），换模型有意义
fn model_rejected(error: &str) -> bool {
    let lower = error.to_lowercase();
    lower.contains("model") && ["not supported", "not_found", "not found", "not_in_accessible", "does not exist", "unsupported"].iter().any(|w| lower.contains(w))
}

/// 先用记住的或选中的模型；被拒就依次试助手默认模型与它列出的其他模型，调通的记下来。
/// Codex 用 ChatGPT 账号登录时，它自己配置的默认模型也可能调不动，所以不能只退回默认
async fn agent_chat(connection: &crate::settings::AgentConnection, chosen: &str, system: &str, user: &str) -> Result<String, String> {
    let remembered = WORKING_MODEL.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|map| map.get(&connection.id).cloned());
    let mut order: Vec<String> = Vec::new();
    for candidate in remembered.into_iter().chain([chosen.to_string(), String::new()]).chain(connection.models.iter().map(|m| m.id.clone())) {
        if !order.contains(&candidate) {
            order.push(candidate);
        }
    }
    let mut first_error = None;
    for model in order.into_iter().take(MODEL_ATTEMPTS) {
        match crate::agents::chat(connection, &model, system, user).await {
            Ok(reply) => {
                WORKING_MODEL.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Default::default).insert(connection.id.clone(), model);
                return Ok(reply);
            }
            Err(error) if model_rejected(&error) => {
                first_error.get_or_insert(error);
            }
            Err(error) => return Err(first_error.unwrap_or(error)),
        }
    }
    Err(first_error.unwrap_or_else(|| "助手没有可用的模型".into()))
}

fn jitter() -> f64 {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.subsec_nanos());
    f64::from(nanos % 1000) / 1000.0
}

/// 第 attempt 次重试前等多久：服务给了 Retry-After 就听它的，否则指数退避，最多 30 秒
pub fn backoff(attempt: u32, retry_after: Option<f64>) -> Duration {
    let wait = retry_after.filter(|seconds| *seconds > 0.0).unwrap_or(2f64.powi(attempt as i32) + jitter());
    Duration::from_secs_f64(wait.min(30.0))
}

/// Magpie 接受任意 token，但必须带一个
fn effective_key<'a>(provider: &Provider, key: &'a str) -> &'a str {
    if key.is_empty() && provider.id == "magpie" { "magpie" } else { key }
}

fn request(client: &reqwest::Client, provider: &Provider, endpoint: &Endpoint, key: &str, system: &str, user: &str, json_mode: bool) -> reqwest::RequestBuilder {
    let model = endpoint.model.trim();
    let url = endpoint.base_url.trim().replace("{model-id}", model);
    let messages = json!([{ "role": "system", "content": system }, { "role": "user", "content": user }]);
    let builder = match provider.protocol {
        Protocol::OpenAi => {
            let mut payload = json!({ "model": model, "messages": messages, "stream": false });
            if json_mode && provider.id == "deepseek" {
                payload["response_format"] = json!({ "type": "json_object" });
            }
            client.post(url).json(&payload)
        }
        Protocol::Ollama => client.post(url).json(&json!({ "model": model, "messages": messages, "stream": false })),
        Protocol::Anthropic => {
            return client.post(url).header("x-api-key", key).header("anthropic-version", "2023-06-01").json(&json!({
                "model": model, "max_tokens": 8192, "system": system,
                "messages": [{ "role": "user", "content": user }],
            }));
        }
        Protocol::Gemini => {
            return client.post(url).header("x-goog-api-key", key).json(&json!({
                "systemInstruction": { "parts": [{ "text": system }] },
                "contents": [{ "role": "user", "parts": [{ "text": user }] }],
            }));
        }
    };
    let key = effective_key(provider, key);
    if key.is_empty() { builder } else { builder.bearer_auth(key) }
}

fn reply_text(protocol: Protocol, value: &Value) -> Option<String> {
    let pointer = match protocol {
        Protocol::OpenAi => "/choices/0/message/content",
        Protocol::Ollama => "/message/content",
        Protocol::Anthropic => "/content/0/text",
        Protocol::Gemini => "/candidates/0/content/parts/0/text",
    };
    value.pointer(pointer).and_then(Value::as_str).map(str::to_string)
}

/// 服务自己的错误信息，读不出就取正文开头
pub fn error_message(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            let error = value.get("error");
            error.and_then(|e| e.get("message")).or(error).or_else(|| value.get("message")).and_then(Value::as_str).map(str::to_string)
        })
        .unwrap_or_else(|| body.chars().take(160).collect())
}

/// 用指定服务商对话一次
pub async fn chat_provider(provider: &Provider, endpoint: &Endpoint, key: &str, system: &str, user: &str, json_mode: bool) -> anyhow::Result<String> {
    if !address_allowed(&endpoint.base_url) {
        bail!("{} 的地址必须是 https，或本机的 http 地址", provider.name);
    }
    if endpoint.model.trim().is_empty() {
        bail!("请先给 {} 选一个模型", provider.name);
    }
    if provider.needs_key() && key.is_empty() {
        bail!("请先填写 {} 的 API Key", provider.name);
    }
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build()?;
    let name = provider.name;
    let mut last = String::new();
    for attempt in 0..=RETRIES {
        let sent = request(&client, provider, endpoint, key, system, user, json_mode)
            .header(reqwest::header::USER_AGENT, concat!("Podbay/", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => {
                last = error.to_string();
                if attempt < RETRIES {
                    tokio::time::sleep(backoff(attempt, None)).await;
                }
                continue;
            }
        };
        let status = response.status().as_u16();
        let retry_after = response.headers().get("Retry-After").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<f64>().ok());
        let body = response.text().await.unwrap_or_default();
        if (200..300).contains(&status) {
            let value: Value = serde_json::from_str(&body).with_context(|| format!("{name} 返回的不是 JSON"))?;
            return reply_text(provider.protocol, &value).with_context(|| format!("{name} 返回为空"));
        }
        let detail = error_message(&body);
        if status == 401 || status == 403 {
            bail!("{name} 拒绝了这个 API Key，请检查是否填对、是否有权限");
        }
        if status == 402 || detail.to_lowercase().contains("insufficient") || detail.contains("余额") {
            bail!("{name} 额度不足：{detail}");
        }
        last = format!("{name} 返回 {status}：{detail}");
        if (status == 429 || status >= 500) && attempt < RETRIES {
            tokio::time::sleep(backoff(attempt, retry_after)).await;
            continue;
        }
        bail!(last);
    }
    bail!("连不上 {name}：{last}")
}

/// 回复里第一个 JSON 对象，容忍代码围栏与前后说明
pub fn parse_object(reply: &str) -> anyhow::Result<Value> {
    let start = reply.find('{').context("回复中没有 JSON")?;
    let end = reply.rfind('}').context("回复中没有 JSON")?;
    serde_json::from_str(&reply[start..=end]).context("回复中的 JSON 不完整")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{AgentConnection, Endpoint};

    fn configured(id: &str, key: &str) -> Settings {
        let mut settings = Settings::default();
        settings.llm_services.endpoints.insert(id.into(), Endpoint { base_url: provider(id).unwrap().base_url.into(), model: "m".into() });
        if !key.is_empty() {
            settings.llm_services.keys.insert(id.into(), key.into());
        }
        settings
    }

    #[test]
    fn default_falls_back_to_first_ready_provider() {
        let mut settings = configured("deepseek", "");
        assert!(target(&settings).is_none());
        settings.llm_services.keys.insert("deepseek".into(), "k".into());
        settings.llm_default = Some("missing".into());
        assert!(matches!(target(&settings), Some(Target::Provider(p, _, "k")) if p.id == "deepseek"));
        let local = configured("ollama", "");
        assert!(matches!(target(&local), Some(Target::Provider(p, _, "")) if p.id == "ollama"));
    }

    #[test]
    fn agent_default_needs_a_connection() {
        let mut settings = configured("deepseek", "k");
        settings.llm_default = Some("acp:claude:sonnet".into());
        assert!(matches!(target(&settings), Some(Target::Provider(..))));
        settings.agents.push(AgentConnection { id: "claude".into(), model: "opus".into(), ..AgentConnection::default() });
        assert!(matches!(target(&settings), Some(Target::Agent { agent: "claude", model: "sonnet" })));
        settings.llm_default = Some("acp:claude".into());
        assert!(matches!(target(&settings), Some(Target::Agent { agent: "claude", model: "opus" })));
    }

    /// 本机装了 Codex 时：cargo test codex_switches_model -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "needs a local Codex"]
    async fn codex_switches_model() {
        let mut codex = crate::agents::detect_all(std::path::Path::new("/nonexistent")).into_iter().find(|a| a.id == "codex").unwrap();
        codex.models = crate::agents::connect(&codex).await.unwrap();
        let reply = agent_chat(&codex, "gpt-6.2-sol", "只回复“连接成功”。", "ping").await;
        eprintln!("{reply:?} via {:?}", WORKING_MODEL.lock().unwrap().as_ref().and_then(|m| m.get("codex").cloned()));
        assert!(reply.is_ok());
    }

    #[test]
    fn only_model_errors_trigger_a_switch() {
        assert!(model_rejected("The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account."));
        assert!(model_rejected("model_not_found"));
        assert!(!model_rejected("请先在这个助手的命令行里登录"));
    }

    #[test]
    fn replies_read_per_protocol() {
        assert_eq!(reply_text(Protocol::Anthropic, &json!({"content":[{"text":"hi"}]})).as_deref(), Some("hi"));
        assert_eq!(reply_text(Protocol::Ollama, &json!({"message":{"content":"yo"}})).as_deref(), Some("yo"));
        assert_eq!(error_message(r#"{"error":{"message":"bad key"}}"#), "bad key");
    }

    #[test]
    fn target_label_describes_provider_or_agent() {
        let empty = Settings::default();
        assert_eq!(target_label(&empty), None);

        let ds = configured("deepseek", "k");
        assert_eq!(target_label(&ds).as_deref(), Some("DeepSeek"));

        let agent = Settings {
            llm_default: Some("acp:claude".into()),
            agents: vec![AgentConnection {
                id: "claude".into(),
                name: "Claude Code".into(),
                ..AgentConnection::default()
            }],
            ..Settings::default()
        };
        assert_eq!(target_label(&agent).as_deref(), Some("Claude Code"));
    }
}
