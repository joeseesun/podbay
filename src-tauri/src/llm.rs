//! OpenAI-compatible chat completions (DeepSeek, Kimi, Qwen, Doubao Ark,
//! OpenRouter, Ollama and the like).
use std::time::Duration;

use anyhow::{Context, bail};
use serde_json::{Value, json};

use crate::settings::LlmSettings;

fn endpoint(base: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    }
}

pub async fn chat(
    settings: &LlmSettings,
    system: &str,
    user: &str,
    json_mode: bool,
) -> anyhow::Result<String> {
    if settings.base_url.trim().is_empty() || settings.model.trim().is_empty() {
        bail!("请先在设置中填写大模型的接口地址和模型名");
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .build()?;
    let mut body = json!({
        "model": settings.model.trim(),
        "temperature": 0.2,
        "stream": false,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    });
    if json_mode {
        body["response_format"] = json!({"type": "json_object"});
    }
    for attempt in 0..3 {
        let mut request = client.post(endpoint(&settings.base_url)).json(&body);
        if !settings.api_key.trim().is_empty() {
            request = request.bearer_auth(settings.api_key.trim());
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) if attempt < 2 => {
                eprintln!("llm request failed: {error}");
                tokio::time::sleep(Duration::from_millis(1000 * (attempt + 1))).await;
                continue;
            }
            Err(error) => return Err(error).context("无法连接大模型接口"),
        };
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if status.as_u16() == 400
            && json_mode
            && body.get("response_format").is_some()
            && text.contains("response_format")
        {
            if let Some(object) = body.as_object_mut() {
                object.remove("response_format");
            }
            continue;
        }
        if (status.as_u16() == 429 || status.is_server_error()) && attempt < 2 {
            tokio::time::sleep(Duration::from_millis(2000 * (attempt + 1))).await;
            continue;
        }
        if !status.is_success() {
            let snippet: String = text.chars().take(300).collect();
            bail!("大模型接口返回 {status}: {snippet}");
        }
        let value: Value = serde_json::from_str(&text).context("大模型返回的不是 JSON")?;
        let content = value["choices"][0]["message"]["content"]
            .as_str()
            .context("大模型返回为空")?;
        return Ok(content.to_string());
    }
    bail!("大模型接口多次失败")
}

/// The first JSON object in a reply, tolerating code fences and prose.
pub fn parse_object(reply: &str) -> anyhow::Result<Value> {
    let start = reply.find('{').context("回复中没有 JSON")?;
    let end = reply.rfind('}').context("回复中没有 JSON")?;
    anyhow::ensure!(end > start, "回复中没有 JSON");
    serde_json::from_str(&reply[start..=end]).context("无法解析大模型返回的 JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_endpoint_and_parses_fenced_json() {
        assert_eq!(
            endpoint("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            endpoint("http://x/chat/completions"),
            "http://x/chat/completions"
        );
        let value = parse_object("```json\n{\"changes\":[]}\n```").unwrap();
        assert!(value["changes"].as_array().unwrap().is_empty());
    }
}
