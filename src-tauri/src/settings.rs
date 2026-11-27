/**
 * [INPUT]: 依赖 podcast_core::fillers::DEFAULT_FILLERS 作口水词默认表；依赖 serde 落盘
 * [OUTPUT]: 导出 Settings、DoubaoSettings、LlmSettings、PipelinePolicy 与 load/save
 * [POS]: 应用级设置的唯一读写层，写在数据目录的 settings.json（0600 权限）。PipelinePolicy 由 pipeline 读取
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};

use podcast_core::fillers::DEFAULT_FILLERS;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubaoSettings {
    pub api_key: String,
    pub app_id: String,
    pub access_token: String,
    pub resource_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmSettings {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl Default for LlmSettings {
    fn default() -> Self {
        Self {
            base_url: "https://api.deepseek.com/v1".into(),
            api_key: String::new(),
            model: "deepseek-chat".into(),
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
    pub asr_engine: String,
    pub whisper_model: Option<String>,
    pub language: String,
    pub verbatim: bool,
    pub hints: Vec<String>,
    pub fillers: Vec<String>,
    pub doubao: DoubaoSettings,
    pub llm: LlmSettings,
    pub hf_mirror: bool,
    pub pipeline: PipelinePolicy,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            projects_dir: None,
            asr_engine: "whisper".into(),
            whisper_model: None,
            language: "zh".into(),
            verbatim: true,
            hints: Vec::new(),
            fillers: DEFAULT_FILLERS
                .iter()
                .map(|word| (*word).to_string())
                .collect(),
            doubao: DoubaoSettings::default(),
            llm: LlmSettings::default(),
            hf_mirror: false,
            pipeline: PipelinePolicy::default(),
        }
    }
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("settings.json")
}

pub fn load(data_dir: &Path) -> Settings {
    std::fs::read(path(data_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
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
