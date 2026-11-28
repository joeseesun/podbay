/**
 * [INPUT]: 依赖 show 的 Show、ShowLibrary、library/load/save/create/rename/duplicate/delete/set_current/set_project_show_id/show_dir/migrate；依赖 state::AppState；依赖 store::now
 * [OUTPUT]: 导出 IPC 命令 list_shows、save_show、create_show、rename_show、duplicate_show、delete_show、show_dir、set_current_show、move_project_to_show
 * [POS]: 节目（Show）的 IPC 边界，独立于已超长的 commands.rs。迁移由 commands 的 list_projects / open_project 触发，
 *        list_shows 也触发一次，保证前端先取节目库时数据已归位。这里处理播客生命周期与节目跨播客移动
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use tauri::{AppHandle, Manager, State};

use crate::show::{self, Show, ShowLibrary};
use crate::state::AppState;
use crate::store;

type CmdResult<T> = Result<T, String>;

fn fail(error: anyhow::Error) -> String {
    format!("{error:#}")
}

/// 全部节目与当前节目。根目录还没有节目时先建好默认节目
#[tauri::command(async)]
pub fn list_shows(state: State<'_, AppState>) -> CmdResult<ShowLibrary> {
    let root = state.root();
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    show::migrate(&root).map_err(fail)?;
    show::library(&root).map_err(fail)
}

/// 只更新已存在的节目；createdAt 以磁盘为准，updatedAt 由后端写
#[tauri::command(async)]
pub fn save_show(state: State<'_, AppState>, show: Show) -> CmdResult<Show> {
    let root = state.root();
    let stored = show::load(&root, &show.id).map_err(|error| format!("找不到节目 {}: {error:#}", show.id))?;
    let name = show.name.trim();
    let next = Show {
        name: if name.is_empty() { stored.name } else { name.to_string() },
        created_at: stored.created_at,
        updated_at: store::now(),
        ..show
    };
    show::save(&root, &next).map_err(fail)?;
    Ok(next)
}

/// 新建一档节目，并设为当前节目
#[tauri::command(async)]
pub fn create_show(state: State<'_, AppState>, name: String) -> CmdResult<Show> {
    let root = state.root();
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    show::create(&root, &name).map_err(fail)
}

/// 原地重命名一档播客，不影响其他设置字段
#[tauri::command(async)]
pub fn rename_show(state: State<'_, AppState>, id: String, name: String) -> CmdResult<Show> {
    show::rename(&state.root(), &id, &name).map_err(fail)
}

/// 复制一档播客的设置模板（不复制单期音频），返回更新后的播客库
#[tauri::command(async)]
pub fn duplicate_show(state: State<'_, AppState>, id: String) -> CmdResult<ShowLibrary> {
    let root = state.root();
    show::duplicate(&root, &id).map_err(fail)?;
    show::library(&root).map_err(fail)
}

/// 删除一档播客，返回更新后的播客库。默认节目与最后一档不可删
#[tauri::command(async)]
pub fn delete_show(
    state: State<'_, AppState>,
    id: String,
    trash_episodes: bool,
) -> CmdResult<ShowLibrary> {
    let root = state.root();
    // 若有已打开的节目属于被删播客，先安全关闭避免内存缓存指向失效路径或旧 showId
    let to_close: Vec<String> = state
        .projects
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, loaded)| loaded.project.show_id == id)
        .map(|(pid, _)| pid.clone())
        .collect();
    for pid in to_close {
        state.close(&pid);
    }
    show::delete(&root, &id, trash_episodes).map_err(fail)?;
    show::library(&root).map_err(fail)
}

/// 返回播客目录路径，供「在访达中显示」使用
#[tauri::command(async)]
pub fn show_dir(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    let root = state.root();
    show::load(&root, &id).map_err(fail)?;
    let dir = show::show_dir(&root, &id);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// 切换当前节目，返回切换后的节目库
#[tauri::command(async)]
pub fn set_current_show(state: State<'_, AppState>, id: String) -> CmdResult<ShowLibrary> {
    let root = state.root();
    show::set_current(&root, &id).map_err(fail)?;
    show::library(&root).map_err(fail)
}

/// 把一期节目移动到另一档播客
#[tauri::command(async)]
pub fn move_project_to_show(
    app: AppHandle,
    project_id: String,
    show_id: String,
) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let root = state.root();
    show::load(&root, &show_id).map_err(fail)?;
    let open = state.projects.lock().unwrap().contains_key(&project_id);
    if open {
        state
            .mutate(&app, &project_id, |project| {
                project.show_id = show_id.clone();
                Ok(())
            })
            .map_err(fail)?;
    } else {
        let dir = state.project_dir(&project_id).map_err(fail)?;
        show::set_project_show_id(&root, &dir, &show_id).map_err(fail)?;
    }
    Ok(())
}
