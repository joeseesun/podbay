/**
 * [INPUT]: 依赖 show 的 Show、ShowLibrary、library/load/save/create/set_current/migrate；依赖 state::AppState 的 root；依赖 store::now
 * [OUTPUT]: 导出 IPC 命令 list_shows、save_show、create_show、set_current_show
 * [POS]: 节目（Show）的 IPC 边界，独立于已超长的 commands.rs。迁移由 commands 的 list_projects / open_project 触发，
 *        list_shows 也触发一次，保证前端先取节目库时数据已归位。这里只读写节目本身与当前节目
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use tauri::State;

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

/// 切换当前节目，返回切换后的节目库
#[tauri::command(async)]
pub fn set_current_show(state: State<'_, AppState>, id: String) -> CmdResult<ShowLibrary> {
    let root = state.root();
    show::set_current(&root, &id).map_err(fail)?;
    show::library(&root).map_err(fail)
}
