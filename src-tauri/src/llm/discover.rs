//! [INPUT]: 依赖 catalog 的 Protocol 与 address_allowed；依赖 reqwest 发请求
//! [OUTPUT]: 导出 DiscoveredModel、discovery_url、discover
//! [POS]: 「获取模型列表」：从服务的请求地址推出模型目录地址（/models、/api/tags、Gemini 分页），
//!        逐页读取、去重、限大小（照 Capwise 移植）。大模型与 OpenAI 兼容的转写服务共用
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
use std::collections::HashSet;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::catalog::{Protocol, address_allowed};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModel {
    pub id: String,
    pub name: Option<String>,
}

const PAGE_BYTES: usize = 1024 * 1024;
const MAX_MODELS: usize = 4096;
const MAX_PAGES: usize = 16;

/// 请求地址 → 模型目录地址。`api_base` 为真时地址本身就是 API 前缀（转写服务）
pub fn discovery_url(protocol: Protocol, endpoint: &str, api_base: bool) -> Result<reqwest::Url, String> {
    let endpoint = endpoint.trim().replace("{model-id}", "model-placeholder");
    if !address_allowed(&endpoint) {
        return Err("地址必须是 https，或本机的 http 地址。".into());
    }
    let mut url = reqwest::Url::parse(&endpoint).map_err(|_| "地址格式不对".to_string())?;
    let path = url.path().trim_end_matches('/').to_string();
    let next = if api_base {
        Some(format!("{path}/models"))
    } else {
        match protocol {
            Protocol::OpenAi => path.strip_suffix("/chat/completions").map(|prefix| format!("{prefix}/models")),
            Protocol::Anthropic => path.strip_suffix("/messages").map(|prefix| format!("{prefix}/models")),
            Protocol::Ollama => path.strip_suffix("/api/chat").map(|prefix| format!("{prefix}/api/tags")),
            Protocol::Gemini => path.rsplit_once("/models/").and_then(|(prefix, model)| {
                model
                    .strip_suffix(":generateContent")
                    .filter(|id| !id.is_empty() && !id.contains('/'))
                    .map(|_| format!("{prefix}/models"))
            }),
        }
    }
    .ok_or_else(|| "这个地址不支持自动获取模型，请手动填写模型名。".to_string())?;
    url.set_path(&next);
    url.set_query(None);
    Ok(url)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && id.bytes().all(|byte| byte.is_ascii_graphic())
}

/// 一页模型与下一页的游标
pub fn page(protocol: Protocol, value: &Value) -> Result<(Vec<DiscoveredModel>, Option<String>), String> {
    let unreadable = || "读不懂服务返回的模型列表，请手动填写模型名。".to_string();
    let rows = value
        .get(match protocol {
            Protocol::OpenAi | Protocol::Anthropic => "data",
            Protocol::Gemini | Protocol::Ollama => "models",
        })
        .and_then(Value::as_array)
        .ok_or_else(unreadable)?;
    let mut models = Vec::new();
    for row in rows.iter().take(MAX_MODELS) {
        if protocol == Protocol::Gemini
            && !row["supportedGenerationMethods"]
                .as_array()
                .is_some_and(|methods| methods.iter().any(|m| m == "generateContent"))
        {
            continue;
        }
        let id = match protocol {
            Protocol::OpenAi | Protocol::Anthropic => row["id"].as_str(),
            Protocol::Gemini => row["name"].as_str().and_then(|name| name.strip_prefix("models/")),
            Protocol::Ollama => row["model"].as_str().or_else(|| row["name"].as_str()),
        };
        let Some(id) = id.filter(|id| valid_id(id)) else { continue };
        let name = row[match protocol {
            Protocol::Anthropic => "display_name",
            Protocol::Gemini => "displayName",
            _ => "name",
        }]
        .as_str()
        .filter(|name| !name.is_empty() && name.len() <= 512 && *name != id && !name.chars().any(char::is_control))
        .map(str::to_string);
        models.push(DiscoveredModel { id: id.to_string(), name });
    }
    let cursor = match protocol {
        Protocol::Anthropic if value["has_more"].as_bool() == Some(true) => value["last_id"].as_str(),
        Protocol::Gemini => value["nextPageToken"].as_str().filter(|token| !token.is_empty()),
        _ => None,
    };
    Ok((models, cursor.map(str::to_string)))
}

async fn body(mut response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("服务拒绝了这个 Key，请检查，也可以手动填写模型名。".into());
    }
    if !status.is_success() {
        return Err(format!("获取模型失败（HTTP {}），仍可手动填写模型名。", status.as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "连接中断，请重试".to_string())? {
        if bytes.len() + chunk.len() > PAGE_BYTES {
            return Err("模型列表太大，请手动填写模型名。".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "读不懂服务返回的模型列表，请手动填写模型名。".into())
}

pub async fn discover(protocol: Protocol, url: reqwest::Url, key: &str) -> Result<Vec<DiscoveredModel>, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let mut found = Vec::new();
    let mut ids = HashSet::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let mut request = client.get(url.clone()).header(reqwest::header::USER_AGENT, concat!("Podbay/", env!("CARGO_PKG_VERSION")));
        request = match protocol {
            Protocol::Anthropic => request.header("x-api-key", key).header("anthropic-version", "2023-06-01").query(&[("limit", "100")]),
            Protocol::Gemini => request.header("x-goog-api-key", key).query(&[("pageSize", "100")]),
            _ if !key.is_empty() => request.bearer_auth(key),
            _ => request,
        };
        if let Some(cursor) = &cursor {
            request = request.query(&[(if protocol == Protocol::Anthropic { "after_id" } else { "pageToken" }, cursor)]);
        }
        let response = request.send().await.map_err(|error| {
            if error.is_timeout() { "获取模型超时，请重试".to_string() } else { "连不上这个服务，请检查地址".to_string() }
        })?;
        let (models, next) = page(protocol, &body(response).await?)?;
        for model in models {
            if ids.insert(model.id.clone()) {
                found.push(model);
            }
        }
        match next {
            Some(next) if Some(&next) != cursor.as_ref() && found.len() < MAX_MODELS => cursor = Some(next),
            _ => return Ok(found),
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn catalogue_address_from_request_address() {
        let url = |p, e, b| discovery_url(p, e, b).unwrap().to_string();
        assert_eq!(url(Protocol::OpenAi, "https://api.deepseek.com/v1/chat/completions", false), "https://api.deepseek.com/v1/models");
        assert_eq!(url(Protocol::Ollama, "http://127.0.0.1:11434/api/chat", false), "http://127.0.0.1:11434/api/tags");
        assert_eq!(
            url(Protocol::Gemini, "https://generativelanguage.googleapis.com/v1beta/models/{model-id}:generateContent", false),
            "https://generativelanguage.googleapis.com/v1beta/models"
        );
        assert_eq!(url(Protocol::OpenAi, "https://api.siliconflow.cn/v1", true), "https://api.siliconflow.cn/v1/models");
        assert!(discovery_url(Protocol::OpenAi, "https://host/other", false).is_err());
    }

    #[test]
    fn pages_read_each_protocol() {
        let (models, next) = page(Protocol::OpenAi, &json!({"data":[{"id":"a"},{"id":"b","name":"B"}]})).unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[1].name.as_deref(), Some("B"));
        assert!(next.is_none());
        let (models, next) = page(
            Protocol::Gemini,
            &json!({"models":[{"name":"models/g","supportedGenerationMethods":["generateContent"]},{"name":"models/e","supportedGenerationMethods":["embed"]}],"nextPageToken":"t"}),
        )
        .unwrap();
        assert_eq!(models, vec![DiscoveredModel { id: "g".into(), name: None }]);
        assert_eq!(next.as_deref(), Some("t"));
        let (models, _) = page(Protocol::Ollama, &json!({"models":[{"model":"qwen3:8b"}]})).unwrap();
        assert_eq!(models[0].id, "qwen3:8b");
    }
}
