/**
 * [INPUT]: 依赖 podcast_core::fillers::DEFAULT_FILLERS 作口水词默认表；依赖 llm 的服务商目录与 asr::cloud 的豆包地址做迁移；依赖 serde 落盘
 * [OUTPUT]: 导出 Settings、Endpoint、ServiceStore、AgentConnection/AgentModel、ProcessingDefaults（默认处理，出厂保留原声，row_template 给新行）、PipelinePolicy、DialogSettings/DialogStyle（和 AI 对谈：名字、音色、五种风格预设、可选单独 Key）与 load/save/migrate
 * [POS]: 应用级设置的唯一读写层，写在数据目录的 settings.json（0600 权限）。大模型与云端转写都按服务 id 存地址、模型与 Key；
 *        旧版单一大模型配置与豆包 App ID 读入时迁移一次（认地址靠 llm::provider_for_address）。PipelinePolicy 由 pipeline 读取
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use podcast_core::enhance::EnhanceOptions;
use podcast_core::fillers::DEFAULT_FILLERS;
use podcast_core::model::Track;
use serde::{Deserialize, Serialize};

/* ============================== AI 服务的配置 ============================== */

/// 一个服务的地址与模型。地址是完整请求地址（大模型）或 API 前缀（转写）
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Endpoint {
    pub base_url: String,
    pub model: String,
}

/// 按服务 id 存的地址与 Key。出现在 endpoints 里的服务就是「已添加」
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceStore {
    pub endpoints: BTreeMap<String, Endpoint>,
    pub keys: BTreeMap<String, String>,
}

impl ServiceStore {
    pub fn endpoint(&self, id: &str) -> Option<&Endpoint> {
        self.endpoints.get(id)
    }

    pub fn key(&self, id: &str) -> &str {
        self.keys.get(id).map_or("", |key| key.trim())
    }
}

/// 本机 AI 助手（ACP）的一个模型
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentModel {
    pub id: String,
    pub name: String,
}

/// 已连接的本机 AI 助手：怎么启动它、它报上来的模型
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentConnection {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub models: Vec<AgentModel>,
    /// 用户给这个助手选的模型；空串表示用助手自己的默认模型
    pub model: String,
}

impl AgentConnection {
    /// 换上新读到的模型列表；原来选的模型不在了就回到「助手默认模型」（空串）。
    /// 不默认选列表第一个：Codex 用 ChatGPT 账号登录时，列表里的模型不一定都能调
    pub fn update_models(&mut self, mut models: Vec<AgentModel>) {
        models.retain(|model| !model.id.trim().is_empty());
        if !models.iter().any(|model| model.id == self.model) {
            self.model = String::new();
        }
        self.models = models;
    }
}

/// 旧版单一大模型配置。只在读入时迁移，不再写出
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyLlm {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

/// 旧版豆包配置。只迁移 API Key，App ID / Access Token 已不再支持
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyDoubao {
    pub api_key: String,
}

/// 「默认处理」：新录音、新音轨与转写后的自动动作。设置 › 剪辑 里改，所有入口共用
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessingDefaults {
    /// 录完或导入人声后自动整理（对齐、降噪美化、转写、精简）
    pub auto_transcribe: bool,
    /// 新录音自动降噪美化；关掉后一键整理跳过「声音修复」
    pub auto_enhance: bool,
    /// 新音轨默认播放处理后的声音；false 时默认用原声
    pub use_enhanced: bool,
    /// 新音轨的处理处方：降噪力度、音色、响度目标等
    pub enhance: EnhanceOptions,
    /// 音乐在有人说话时自动压低
    pub duck: bool,
    pub duck_db: f32,
    /// 转写完成后自动跑一遍 AI 精修（需要配好大模型）
    pub auto_ai_review: bool,
}

impl Default for ProcessingDefaults {
    fn default() -> Self {
        Self {
            auto_transcribe: true,
            // 默认保留原声：不自动降噪美化，新行成片用原声。要处理的人在「默认处理」或「声音」标签里自己开
            auto_enhance: false,
            use_enhanced: false,
            enhance: EnhanceOptions::default(),
            duck: true,
            duck_db: -14.0,
            auto_ai_review: false,
        }
    }
}

impl ProcessingDefaults {
    /// 新建一行人声时拷贝的模板
    pub fn row_template(&self) -> Track {
        Track {
            use_enhanced: self.use_enhanced,
            enhance: self.enhance,
            duck: self.duck,
            duck_db: self.duck_db,
            ..Track::default()
        }
    }
}

/// 一键成片的分级自动策略（PRODUCT.md §2.2）
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelinePolicy {
    /// 「较确定」修改是否自动执行。None = 还没问过用户，首次出现时问一次
    pub auto_likely: Option<bool>,
    /// 静音长于它（秒）算「确定」可剪的长静音
    pub long_pause: f64,
    /// 长静音缩短后保留的秒数
    pub pause_keep: f64,
}

impl Default for PipelinePolicy {
    fn default() -> Self {
        Self {
            auto_likely: None,
            long_pause: 2.0,
            pause_keep: 0.5,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub projects_dir: Option<String>,
    /// 用户手动指定的 FFmpeg 路径；为空时按自动探测链（托管版 → SubCast → Homebrew → PATH）查找
    pub ffmpeg_path: Option<String>,
    /// "local" 用本机模型；其他值是云端转写服务的 id（asr::cloud::SERVICES）
    pub asr_engine: String,
    pub whisper_model: Option<String>,
    pub language: String,
    pub verbatim: bool,
    pub hints: Vec<String>,
    pub fillers: Vec<String>,
    /// 云端转写服务的地址、模型与 Key
    pub asr_services: ServiceStore,
    /// 大模型服务的地址、模型与 Key
    pub llm_services: ServiceStore,
    /// 默认大模型：服务 id，或本机助手 "acp:{助手}:{模型}"
    pub llm_default: Option<String>,
    pub agents: Vec<AgentConnection>,
    /// 用户断开过的助手，不再自动连接
    pub agents_disconnected: Vec<String>,
    #[serde(skip_serializing)]
    pub llm: Option<LegacyLlm>,
    #[serde(skip_serializing)]
    pub doubao: Option<LegacyDoubao>,
    pub hf_mirror: bool,
    pub pipeline: PipelinePolicy,
    pub defaults: ProcessingDefaults,
    pub dialog: DialogSettings,
    /// 允许命令行工具（podbay）通过本机套接字操控泊声；默认开启
    #[serde(default = "default_true")]
    pub cli_enabled: bool,
    /// 用户主动在设置里卸载命令行链接后置 true，下次启动不再自动补装
    #[serde(default)]
    pub cli_link_opt_out: bool,
}

/// 「和 AI 对谈」的一种主持风格：名字 + 提示词，用户可改、可新建
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogStyle {
    pub id: String,
    pub name: String,
    pub prompt: String,
}

fn default_true() -> bool {
    true
}

/// 「和 AI 对谈」：AI 叫什么、用哪个音色、默认哪种风格；Key 留空就用转写里豆包的 Key
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogSettings {
    pub bot_name: String,
    pub voice: String,
    pub style: String,
    pub styles: Vec<DialogStyle>,
    pub key: String,
    #[serde(default = "default_true")]
    pub prep: bool,
    #[serde(default = "default_true")]
    pub director: bool,
}

impl Default for DialogSettings {
    fn default() -> Self {
        let style = |id: &str, name: &str, prompt: &str| DialogStyle { id: id.into(), name: name.into(), prompt: prompt.into() };
        Self {
            bot_name: "小泊".into(),
            voice: "zh_female_vv_uranus_bigtts".into(),
            style: "warm".into(),
            styles: vec![
                style("warm", "温和访谈", "温和、真诚、有好奇心。多鼓励嘉宾讲具体经历和感受，适时共情，让嘉宾放松地说下去。"),
                style("sharp", "犀利追问", "直接、敏锐。抓住嘉宾观点里模糊或矛盾的地方追问，要数据、要例子、要反例，但始终尊重嘉宾。"),
                style("partner", "知识型搭档", "像懂行的同行搭档。适度补充背景知识和相关案例，再把问题抛回给嘉宾，帮听众把概念讲明白。"),
                style("casual", "轻松闲聊", "轻松、幽默、接地气。像朋友聊天，可以开玩笑、聊题外话，但会自然地把话题拉回主线。"),
                style("review", "深度复盘", "冷静、有结构。按时间线或因果帮嘉宾复盘一件事：起因、决策、转折、结果和教训，每一步都问「当时为什么这么想」。"),
            ],
            key: String::new(),
            prep: true,
            director: true,
        }
    }
}

impl DialogSettings {
    pub fn style_prompt(&self) -> String {
        self.styles
            .iter()
            .find(|style| style.id == self.style)
            .or_else(|| self.styles.first())
            .map(|style| style.prompt.clone())
            .unwrap_or_default()
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            projects_dir: None,
            ffmpeg_path: None,
            asr_engine: "local".into(),
            whisper_model: None,
            language: "zh".into(),
            verbatim: true,
            hints: Vec::new(),
            fillers: DEFAULT_FILLERS
                .iter()
                .map(|word| (*word).to_string())
                .collect(),
            asr_services: ServiceStore::default(),
            llm_services: ServiceStore::default(),
            llm_default: None,
            agents: Vec::new(),
            agents_disconnected: Vec::new(),
            llm: None,
            doubao: None,
            hf_mirror: false,
            pipeline: PipelinePolicy::default(),
            defaults: ProcessingDefaults::default(),
            dialog: DialogSettings::default(),
            cli_enabled: true,
            cli_link_opt_out: false,
        }
    }
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("settings.json")
}

pub fn load(data_dir: &Path) -> Settings {
    let mut settings: Settings = std::fs::read(path(data_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    migrate(&mut settings);
    settings
}

/// 旧版配置并入按服务存的新结构：大模型按地址认出服务商，认不出记为「自定义」；
/// 豆包只带走 API Key；旧引擎名 whisper 改成 local。迁移后旧字段不再写出
pub fn migrate(settings: &mut Settings) {
    if let Some(old) = settings.llm.take()
        && settings.llm_services.endpoints.is_empty()
        && !old.base_url.trim().is_empty()
    {
        let id = crate::llm::provider_for_address(&old.base_url).unwrap_or("custom");
        let base_url = crate::llm::normalize_address(id, &old.base_url);
        settings.llm_services.endpoints.insert(
            id.into(),
            Endpoint {
                base_url,
                model: old.model.trim().into(),
            },
        );
        if !old.api_key.trim().is_empty() {
            settings.llm_services.keys.insert(id.into(), old.api_key.trim().into());
        }
        if settings.llm_default.is_none() {
            settings.llm_default = Some(id.into());
        }
    }
    if let Some(old) = settings.doubao.take()
        && !old.api_key.trim().is_empty()
        && !settings.asr_services.keys.contains_key("doubao")
    {
        settings.asr_services.keys.insert("doubao".into(), old.api_key.trim().into());
        settings.asr_services.endpoints.entry("doubao".into()).or_insert_with(|| Endpoint {
            base_url: crate::asr::cloud::DOUBAO_BASE.into(),
            model: crate::asr::doubao::AUTO.into(),
        });
    }
    // 旧版豆包只有极速版（bigmodel）：改成自动，按 Key 开通的资源选
    if let Some(doubao) = settings.asr_services.endpoints.get_mut("doubao")
        && !crate::asr::doubao::Resource::ALL.iter().any(|resource| resource.id() == doubao.model)
    {
        doubao.model = crate::asr::doubao::AUTO.into();
    }
    if settings.asr_engine == "whisper" || settings.asr_engine.is_empty() {
        settings.asr_engine = "local".into();
    }
}

pub fn save(data_dir: &Path, settings: &Settings) -> anyhow::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let target = path(data_dir);
    let temp = target.with_extension("json.tmp");
    std::fs::write(&temp, serde_json::to_vec_pretty(settings)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(temp, target)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_deepseek_key_moves_into_its_provider() {
        let mut settings: Settings = serde_json::from_str(
            r#"{"asrEngine":"whisper","llm":{"baseUrl":"https://api.deepseek.com/v1","apiKey":"sk-1","model":"deepseek-chat"},"doubao":{"apiKey":"dk","appId":"x"}}"#,
        )
        .unwrap();
        migrate(&mut settings);
        let endpoint = settings.llm_services.endpoint("deepseek").unwrap();
        assert_eq!(endpoint.base_url, "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(endpoint.model, "deepseek-chat");
        assert_eq!(settings.llm_services.key("deepseek"), "sk-1");
        assert_eq!(settings.llm_default.as_deref(), Some("deepseek"));
        assert_eq!(settings.asr_services.key("doubao"), "dk");
        assert_eq!(settings.asr_engine, "local");
        let written = serde_json::to_string(&settings).unwrap();
        assert!(!written.contains("\"llm\":") && !written.contains("appId"));
    }

    #[test]
    fn unknown_address_becomes_custom() {
        let mut settings = Settings {
            llm: Some(LegacyLlm {
                base_url: "https://example.com/v1".into(),
                api_key: String::new(),
                model: "m".into(),
            }),
            ..Settings::default()
        };
        migrate(&mut settings);
        assert!(settings.llm_services.endpoint("custom").is_some());
    }

    #[test]
    fn dialog_prep_and_director_default_true_and_preserve_false() {
        let legacy: Settings = serde_json::from_str(r#"{"dialog":{"botName":"小泊"}}"#).unwrap();
        assert!(legacy.dialog.prep);
        assert!(legacy.dialog.director);

        let disabled: Settings = serde_json::from_str(r#"{"dialog":{"prep":false,"director":false}}"#).unwrap();
        assert!(!disabled.dialog.prep);
        assert!(!disabled.dialog.director);
    }
}
