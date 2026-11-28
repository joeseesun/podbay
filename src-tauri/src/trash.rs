/**
 * [INPUT]: 依赖 store 的 summary / PROJECT_FILE；依赖 state::AppState 的 root、close；依赖 chrono 记删除时间
 * [OUTPUT]: 导出 IPC 命令 delete_project、list_trash、restore_project、purge_project、empty_trash，与纯函数 trash_dir、expired
 * [POS]: 节目库的「最近删除」。删除只是把节目目录挪进根目录下的 .trash/，附一个 deleted_at 文件；
 *        恢复挪回原处，彻底删除才真正删掉文件。超过 30 天的在列出时自动清掉。store::list 不看 .trash，所以已删的节目不进列表
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::commands::{CmdResult, OrFail};
use crate::state::AppState;
use crate::store::{self, ProjectSummary};

const TRASH: &str = ".trash";
const STAMP: &str = "deleted_at";
pub const KEEP_DAYS: i64 = 30;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedProject {
    #[serde(flatten)]
    pub summary: ProjectSummary,
    pub deleted_at: String,
}

pub fn trash_dir(root: &Path) -> PathBuf {
    root.join(TRASH)
}

/// id 只能是一个普通目录名，防止 ../ 越界
fn valid_id(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\'])
}

/// 删除时间早于 now 减保留天数
pub fn expired(deleted_at: &str, now: chrono::DateTime<chrono::Utc>) -> bool {
    chrono::DateTime::parse_from_rfc3339(deleted_at.trim())
        .is_ok_and(|time| now.signed_duration_since(time) > chrono::Duration::days(KEEP_DAYS))
}

/// 把 root/id 挪进 .trash/id，并记下删除时间
pub fn move_to_trash(root: &Path, id: &str) -> anyhow::Result<()> {
    anyhow::ensure!(valid_id(id), "节目 id 无效");
    let source = root.join(id);
    anyhow::ensure!(source.join(store::PROJECT_FILE).is_file(), "找不到这期节目");
    let trash = trash_dir(root);
    std::fs::create_dir_all(&trash)?;
    let target = trash.join(id);
    if target.exists() {
        std::fs::remove_dir_all(&target)?;
    }
    std::fs::rename(&source, &target)?;
    std::fs::write(target.join(STAMP), chrono::Utc::now().to_rfc3339())?;
    Ok(())
}

pub fn list(root: &Path) -> Vec<TrashedProject> {
    let trash = trash_dir(root);
    let Ok(entries) = std::fs::read_dir(&trash) else {
        return Vec::new();
    };
    let now = chrono::Utc::now();
    let mut out: Vec<TrashedProject> = entries
        .flatten()
        .filter_map(|entry| {
            let dir = entry.path();
            let deleted_at = std::fs::read_to_string(dir.join(STAMP)).unwrap_or_default();
            if expired(&deleted_at, now) {
                let _ = std::fs::remove_dir_all(&dir);
                return None;
            }
            Some(TrashedProject { summary: store::summary(&dir)?, deleted_at: deleted_at.trim().to_string() })
        })
        .collect();
    out.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    out
}

pub fn restore(root: &Path, id: &str) -> anyhow::Result<()> {
    anyhow::ensure!(valid_id(id), "节目 id 无效");
    let source = trash_dir(root).join(id);
    anyhow::ensure!(source.is_dir(), "最近删除里没有这期节目");
    let target = root.join(id);
    anyhow::ensure!(!target.exists(), "节目库里已有同名目录，无法恢复");
    let _ = std::fs::remove_file(source.join(STAMP));
    std::fs::rename(source, target)?;
    Ok(())
}

pub fn purge(root: &Path, id: &str) -> anyhow::Result<()> {
    anyhow::ensure!(valid_id(id), "节目 id 无效");
    let dir = trash_dir(root).join(id);
    if dir.is_dir() {
        std::fs::remove_dir_all(dir)?;
    }
    Ok(())
}

/* ============================== IPC ============================== */

/// 删除 = 移到「最近删除」，30 天内可恢复
#[tauri::command(async)]
pub fn delete_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.close(&id);
    move_to_trash(&state.root(), &id).or_fail()
}

#[tauri::command(async)]
pub fn list_trash(state: State<'_, AppState>) -> Vec<TrashedProject> {
    list(&state.root())
}

#[tauri::command(async)]
pub fn restore_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    restore(&state.root(), &id).or_fail()
}

/// 彻底删除一期：文件真的删掉，不能恢复
#[tauri::command(async)]
pub fn purge_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    purge(&state.root(), &id).or_fail()
}

#[tauri::command(async)]
pub fn empty_trash(state: State<'_, AppState>) -> CmdResult<()> {
    let trash = trash_dir(&state.root());
    if trash.is_dir() {
        std::fs::remove_dir_all(trash).or_fail_io()?;
    }
    Ok(())
}

trait OrFailIo<T> {
    fn or_fail_io(self) -> CmdResult<T>;
}

impl<T> OrFailIo<T> for std::io::Result<T> {
    fn or_fail_io(self) -> CmdResult<T> {
        self.map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delete_restore_and_purge_round_trip() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let dir = root.join("p1");
        std::fs::create_dir_all(&dir).unwrap();
        store::save(&dir, &podcast_core::model::Project::default()).unwrap();
        move_to_trash(root, "p1").unwrap();
        assert!(store::list(root).is_empty());
        assert_eq!(list(root).len(), 1);
        restore(root, "p1").unwrap();
        assert_eq!(store::list(root).len(), 1);
        assert!(list(root).is_empty());
        move_to_trash(root, "p1").unwrap();
        purge(root, "p1").unwrap();
        assert!(list(root).is_empty() && !root.join("p1").exists());
        assert!(move_to_trash(root, "../x").is_err());
    }

    #[test]
    fn old_entries_expire() {
        let now = chrono::Utc::now();
        assert!(expired(&(now - chrono::Duration::days(31)).to_rfc3339(), now));
        assert!(!expired(&(now - chrono::Duration::days(2)).to_rfc3339(), now));
        assert!(!expired("", now));
    }
}
