use std::path::{Path, PathBuf};

use podcast_core::model::Project;
use serde::Serialize;

pub const PROJECT_FILE: &str = "project.json";

pub fn default_root() -> PathBuf {
    dirs::audio_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("乔木播客助手")
}

pub fn assets_dir(dir: &Path) -> PathBuf {
    dir.join("assets")
}

pub fn cache_dir(dir: &Path) -> PathBuf {
    dir.join("cache")
}

pub fn now() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

pub fn create(root: &Path, name: &str) -> anyhow::Result<(Project, PathBuf)> {
    let id = format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        &new_id()[..4]
    );
    let dir = root.join(&id);
    std::fs::create_dir_all(assets_dir(&dir))?;
    let now = now();
    let project = Project {
        id,
        name: if name.trim().is_empty() {
            format!("新节目 {}", chrono::Local::now().format("%m-%d %H:%M"))
        } else {
            name.trim().to_string()
        },
        created_at: now.clone(),
        updated_at: now,
        ..Project::default()
    };
    save(&dir, &project)?;
    Ok((project, dir))
}

pub fn load(dir: &Path) -> anyhow::Result<Project> {
    let bytes = std::fs::read(dir.join(PROJECT_FILE))?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn save(dir: &Path, project: &Project) -> anyhow::Result<()> {
    let target = dir.join(PROJECT_FILE);
    let temp = dir.join("project.json.tmp");
    std::fs::write(&temp, serde_json::to_vec(project)?)?;
    std::fs::rename(temp, target)?;
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub duration: f64,
    pub tracks: usize,
    pub transcribed: bool,
}

pub fn list(root: &Path) -> Vec<ProjectSummary> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<ProjectSummary> = entries
        .flatten()
        .filter(|entry| entry.path().join(PROJECT_FILE).is_file())
        .filter_map(|entry| {
            let project = load(&entry.path()).ok()?;
            Some(ProjectSummary {
                duration: project.session_duration(),
                tracks: project.tracks.len(),
                transcribed: project.tracks.iter().any(|track| !track.words.is_empty()),
                id: entry.file_name().to_string_lossy().into_owned(),
                name: project.name,
                created_at: project.created_at,
                updated_at: project.updated_at,
            })
        })
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}
