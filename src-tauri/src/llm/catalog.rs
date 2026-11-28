//! [INPUT]: 依赖 reqwest::Url 解析地址；依赖 serde 把目录序列化给前端
//! [OUTPUT]: 导出 Protocol、Group、Provider、PROVIDERS、provider、provider_for_address、normalize_address、address_allowed
//! [POS]: 大模型服务商目录（照 Capwise `llm.rs` 移植，去掉账号登录类）。地址存完整请求地址：
//!        OpenAI 兼容是 …/chat/completions，Anthropic 是 …/messages，Gemini 带 {model-id} 槽，Ollama 是 …/api/chat
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// `/chat/completions`，绝大多数服务都讲这一种
    OpenAi,
    Anthropic,
    Gemini,
    Ollama,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    /// 一个 Key 用多家模型
    Relay,
    Provider,
    /// 跑在这台电脑上，不需要 Key
    Local,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: &'static str,
    pub name: &'static str,
    pub group: Group,
    pub protocol: Protocol,
    pub base_url: &'static str,
    pub key_url: Option<&'static str>,
    pub models: &'static [&'static str],
}

impl Provider {
    pub fn needs_key(&self) -> bool {
        self.group != Group::Local
    }
}

const fn openai(
    id: &'static str,
    name: &'static str,
    group: Group,
    base_url: &'static str,
    key_url: Option<&'static str>,
    models: &'static [&'static str],
) -> Provider {
    Provider { id, name, group, protocol: Protocol::OpenAi, base_url, key_url, models }
}

/// 中转在前（一个 Key 多家模型），再是各家官方，最后是本机服务与自定义
pub static PROVIDERS: &[Provider] = &[
    openai("tokendance", "词元跳动", Group::Relay, "https://tokendance.space/gateway/v1/chat/completions", Some("https://tokendance.space/keys"), &["deepseek-v4-flash", "qwen3.8-flash", "kimi-k3"]),
    openai("siliconflow", "硅基流动", Group::Relay, "https://api.siliconflow.cn/v1/chat/completions", Some("https://cloud.siliconflow.cn/account/ak"), &["deepseek-ai/deepseek-v4-flash", "deepseek-ai/deepseek-v4-pro"]),
    openai("openrouter", "OpenRouter", Group::Relay, "https://openrouter.ai/api/v1/chat/completions", Some("https://openrouter.ai/settings/keys"), &[]),
    openai("opencode-go", "OpenCode Go", Group::Relay, "https://opencode.ai/zen/go/v1/chat/completions", Some("https://opencode.ai/auth"), &["deepseek-v4.1-flash", "glm-5.3-flash", "kimi-k3"]),
    openai("deepseek", "DeepSeek", Group::Provider, "https://api.deepseek.com/v1/chat/completions", Some("https://platform.deepseek.com/api_keys"), &["deepseek-flash", "deepseek-v4-pro"]),
    openai("moonshot-cn", "Kimi", Group::Provider, "https://api.moonshot.cn/v1/chat/completions", Some("https://platform.moonshot.cn/console/api-keys"), &["kimi-k3", "kimi-k2.6"]),
    openai("qwen-cn", "通义千问", Group::Provider, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", Some("https://bailian.console.aliyun.com/?apiKey=1"), &[]),
    openai("doubao", "豆包（火山方舟）", Group::Provider, "https://ark.cn-beijing.volces.com/api/v3/chat/completions", Some("https://ai.volcengine.com/console/apikey"), &[]),
    openai("zhipu", "智谱 GLM", Group::Provider, "https://open.bigmodel.cn/api/paas/v4/chat/completions", Some("https://open.bigmodel.cn/usercenter/apikeys"), &[]),
    openai("minimax-cn", "MiniMax", Group::Provider, "https://api.minimaxi.com/v1/chat/completions", Some("https://platform.minimaxi.com/user-center/basic-information/interface-key"), &[]),
    openai("stepfun", "阶跃星辰", Group::Provider, "https://api.stepfun.com/v1/chat/completions", Some("https://platform.stepfun.com/interface-key"), &[]),
    openai("qianfan", "百度千帆", Group::Provider, "https://qianfan.baidubce.com/v2/chat/completions", Some("https://console.bce.baidu.com/iam/#/iam/apikey/list"), &[]),
    openai("hunyuan", "腾讯混元", Group::Provider, "https://api.hunyuan.cloud.tencent.com/v1/chat/completions", Some("https://console.cloud.tencent.com/hunyuan/api-key"), &[]),
    openai("mimo", "小米 MiMo", Group::Provider, "https://api.xiaomimimo.com/v1/chat/completions", Some("https://platform.xiaomimimo.com/"), &[]),
    openai("openai", "OpenAI", Group::Provider, "https://api.openai.com/v1/chat/completions", Some("https://platform.openai.com/api-keys"), &["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol"]),
    Provider { id: "anthropic", name: "Anthropic", group: Group::Provider, protocol: Protocol::Anthropic, base_url: "https://api.anthropic.com/v1/messages", key_url: Some("https://console.anthropic.com/settings/keys"), models: &["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] },
    Provider { id: "google-gemini", name: "Google Gemini", group: Group::Provider, protocol: Protocol::Gemini, base_url: "https://generativelanguage.googleapis.com/v1beta/models/{model-id}:generateContent", key_url: Some("https://aistudio.google.com/app/apikey"), models: &["gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.1-pro-preview"] },
    openai("xai", "xAI", Group::Provider, "https://api.x.ai/v1/chat/completions", Some("https://console.x.ai"), &["grok-4.5", "grok-4.3"]),
    openai("mistral", "Mistral", Group::Provider, "https://api.mistral.ai/v1/chat/completions", Some("https://console.mistral.ai/api-keys"), &[]),
    openai("groq", "Groq", Group::Provider, "https://api.groq.com/openai/v1/chat/completions", Some("https://console.groq.com/keys"), &[]),
    openai("perplexity", "Perplexity", Group::Provider, "https://api.perplexity.ai/chat/completions", Some("https://www.perplexity.ai/settings/api"), &["sonar", "sonar-pro"]),
    openai("nvidia", "NVIDIA", Group::Provider, "https://integrate.api.nvidia.com/v1/chat/completions", Some("https://build.nvidia.com/settings/api-keys"), &[]),
    openai("together", "Together AI", Group::Provider, "https://api.together.xyz/v1/chat/completions", Some("https://api.together.xyz/settings/api-keys"), &[]),
    openai("fireworks", "Fireworks AI", Group::Provider, "https://api.fireworks.ai/inference/v1/chat/completions", Some("https://fireworks.ai/account/api-keys"), &[]),
    openai("cerebras", "Cerebras", Group::Provider, "https://api.cerebras.ai/v1/chat/completions", Some("https://cloud.cerebras.ai/"), &[]),
    Provider { id: "ollama", name: "Ollama", group: Group::Local, protocol: Protocol::Ollama, base_url: "http://127.0.0.1:11434/api/chat", key_url: None, models: &["qwen3.5", "gemma4", "gpt-oss:20b"] },
    openai("lmstudio", "LM Studio", Group::Local, "http://127.0.0.1:1234/v1/chat/completions", None, &[]),
    openai("magpie", "Magpie", Group::Local, "http://127.0.0.1:3425/v1/chat/completions", Some("https://github.com/yetone/magpie"), &[]),
    openai("custom", "自定义（OpenAI 兼容）", Group::Provider, "", None, &[]),
];

pub fn provider(id: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|provider| provider.id == id)
}

/// 地址只允许 https，或本机 / 局域网的 http（Ollama、LM Studio 这类）
pub fn address_allowed(address: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(address.trim().replace("{model-id}", "m").as_str()) else {
        return false;
    };
    match url.scheme() {
        "https" => url.host_str().is_some(),
        "http" => match url.host() {
            Some(url::Host::Domain(host)) => host == "localhost" || host.ends_with(".local"),
            Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        },
        _ => false,
    }
}

/// 补上大家粘贴 base URL 时漏掉的路径：`https://host/v1` 变成 `https://host/v1/chat/completions`
pub fn normalize_address(id: &str, address: &str) -> String {
    let address = address.trim();
    let protocol = provider(id).map_or(Protocol::OpenAi, |provider| provider.protocol);
    let Ok(mut url) = reqwest::Url::parse(address) else {
        return address.to_string();
    };
    let path = url.path().trim_end_matches('/').to_string();
    let versioned = path.rsplit('/').next().is_some_and(|last| {
        last.len() > 1 && last.starts_with('v') && last[1..].bytes().all(|byte| byte.is_ascii_digit())
    });
    let next = match protocol {
        Protocol::OpenAi if versioned => format!("{path}/chat/completions"),
        Protocol::Anthropic if path.is_empty() => "/v1/messages".to_string(),
        Protocol::Anthropic if versioned => format!("{path}/messages"),
        Protocol::Ollama if path.is_empty() => "/api/chat".to_string(),
        _ => return address.to_string(),
    };
    url.set_path(&next);
    url.to_string()
}

/// 旧版只存了一个 base URL：按「主机 + 路径前缀」认出是哪家服务商
pub fn provider_for_address(address: &str) -> Option<&'static str> {
    let wanted = normalize_address("custom", address);
    PROVIDERS
        .iter()
        .filter(|provider| !provider.base_url.is_empty())
        .find(|provider| provider.base_url.trim_end_matches('/') == wanted.trim_end_matches('/'))
        .map(|provider| provider.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_addresses_valid() {
        let mut ids: Vec<_> = PROVIDERS.iter().map(|provider| provider.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), PROVIDERS.len());
        assert!(PROVIDERS.iter().filter(|p| !p.base_url.is_empty()).all(|p| address_allowed(p.base_url)));
    }

    #[test]
    fn addresses_get_their_request_path() {
        assert_eq!(normalize_address("deepseek", "https://api.deepseek.com/v1/"), "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(normalize_address("anthropic", "https://api.anthropic.com"), "https://api.anthropic.com/v1/messages");
        assert_eq!(normalize_address("ollama", "http://127.0.0.1:11434"), "http://127.0.0.1:11434/api/chat");
        assert_eq!(provider_for_address("https://api.deepseek.com/v1"), Some("deepseek"));
        assert_eq!(provider_for_address("https://example.com/v1"), None);
    }

    #[test]
    fn only_https_or_local_http() {
        assert!(address_allowed("http://192.168.1.4:8080/v1/chat/completions"));
        assert!(!address_allowed("http://example.com/v1"));
        assert!(!address_allowed("ftp://host"));
    }
}
