/**
 * [INPUT]: 依赖 podcast_core::model::Project；依赖 dirs 定位系统「音乐」目录
 * [OUTPUT]: 导出 default_root、create/load/save/list、write_atomic 与 assets_dir/cache_dir 等节目目录工具
 * [POS]: 节目在磁盘上的唯一读写层。state.rs 在用户未设目录时回落到 default_root
 *        default_root 负责改名迁移：旧根目录只改名，不复制，失败则继续用旧目录
 *        write_atomic 是磁盘写入的唯一做法，show.rs 的 show.json 也走它
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};

use podcast_core::model::Project;
use serde::Serialize;

pub const PROJECT_FILE: &str = "project.json";

/* ============================== 节目根目录 ============================== */

const ROOT_NAME: &str = "泊声";
/// 改名前（乔木播客助手时期）的根目录名，只用于一次性迁移
const LEGACY_ROOT_NAME: &str = "乔木播客助手";

pub fn default_root() -> PathBuf {
    let base = dirs::audio_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    resolve_root(&base)
}

/// 新目录不存在而旧目录存在时，把旧目录改名为新目录。
/// 改名失败（如跨卷、权限）时继续使用旧目录，绝不在旁边新建空目录。
fn resolve_root(base: &Path) -> PathBuf {
    let root = base.join(ROOT_NAME);
    let legacy = base.join(LEGACY_ROOT_NAME);
    if root.exists() || !legacy.is_dir() {
        return root;
    }
    match std::fs::rename(&legacy, &root) {
        Ok(()) => root,
        Err(_) => legacy,
    }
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

pub fn create(root: &Path, name: &str, show_id: &str) -> anyhow::Result<(Project, PathBuf)> {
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
        show_id: show_id.to_string(),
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
    write_atomic(&dir.join(PROJECT_FILE), &serde_json::to_vec(project)?)
}

/// 先写同目录的 `.tmp`，再改名覆盖。改名在同一卷内是原子的：
/// 进程中途被杀，磁盘上要么是旧文件，要么是新文件，不会是半截。
pub fn write_atomic(target: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let mut temp = target.as_os_str().to_owned();
    temp.push(".tmp");
    std::fs::write(&temp, bytes)?;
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
    pub show_id: String,
}

/// 一个节目目录的摘要；目录里没有 project.json 或读不出就是 None
pub fn summary(dir: &Path) -> Option<ProjectSummary> {
    let project = load(dir).ok()?;
    Some(ProjectSummary {
        duration: project.session_duration(),
        tracks: project.tracks.len(),
        transcribed: project.takes.iter().any(|take| !take.words.is_empty()),
        id: dir.file_name()?.to_string_lossy().into_owned(),
        show_id: project.show_id,
        name: project.name,
        created_at: project.created_at,
        updated_at: project.updated_at,
    })
}

/// 节目库根目录下的全部节目。`.trash` 等没有 project.json 的目录自然被跳过
pub fn list(root: &Path) -> Vec<ProjectSummary> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<ProjectSummary> = entries
        .flatten()
        .filter(|entry| entry.path().join(PROJECT_FILE).is_file())
        .filter_map(|entry| summary(&entry.path()))
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("podbay-root-{tag}-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn legacy_root_moves_to_new_name() {
        let base = scratch("move");
        std::fs::create_dir_all(base.join(LEGACY_ROOT_NAME).join("p1")).unwrap();
        let root = resolve_root(&base);
        assert_eq!(root, base.join(ROOT_NAME));
        assert!(root.join("p1").is_dir());
        assert!(!base.join(LEGACY_ROOT_NAME).exists());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn existing_new_root_wins_and_legacy_is_untouched() {
        let base = scratch("keep");
        std::fs::create_dir_all(base.join(ROOT_NAME)).unwrap();
        std::fs::create_dir_all(base.join(LEGACY_ROOT_NAME)).unwrap();
        assert_eq!(resolve_root(&base), base.join(ROOT_NAME));
        assert!(base.join(LEGACY_ROOT_NAME).is_dir());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn fresh_install_uses_new_name_without_creating_it() {
        let base = scratch("fresh");
        assert_eq!(resolve_root(&base), base.join(ROOT_NAME));
        assert!(!base.join(ROOT_NAME).exists());
        std::fs::remove_dir_all(base).unwrap();
    }
}
