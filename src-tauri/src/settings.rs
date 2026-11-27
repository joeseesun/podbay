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
