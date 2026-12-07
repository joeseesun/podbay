/**
 * [INPUT]: 依赖 cli::server 的 Unix 域套接字监听、cli::installer 的 PATH 链接管理、AppState 与 settings
 * [OUTPUT]: 导出 CliServer 托管状态、start_if_enabled / sync_enabled / stop 生命周期方法，以及前端设置页使用的 cli_status / cli_install / cli_uninstall 三个 Tauri IPC 命令
 * [POS]: 泊声桌面端 CLI 模块入口，在 main.rs setup 阶段托管并随 cli_enabled 开关启停，首次启动按条件自动软链 ~/.local/bin/podbay
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
pub mod handlers;
pub mod installer;
pub mod router;
pub mod server;

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::commands::{CmdResult, OrFail};
use crate::settings;
use crate::state::AppState;

use self::installer::CliInstallInfo;
use self::server::SocketServer;

#[derive(Default)]
pub struct CliServer {
    active: Mutex<Option<SocketServer>>,
}

impl CliServer {
    pub fn is_running(&self) -> bool {
        self.active.lock().unwrap().is_some()
    }

    /// 依据设置开关启停 Unix 域套接字服务
    pub fn sync_enabled(&self, app: &AppHandle, enabled: bool) {
        let mut slot = self.active.lock().unwrap();
        if !enabled {
            if let Some(mut srv) = slot.take() {
                srv.stop();
            }
            return;
        }
        if slot.is_some() {
            return;
        }
        let (path, manages_dir) = podbay_cli_protocol::resolve_socket_path(installer::is_debug_build());
        match SocketServer::start(app.clone(), path.clone(), manages_dir) {
            Ok(srv) => {
                *slot = Some(srv);
            }
            Err(err) => {
                eprintln!("[cli] 启动监听失败 ({}): {err:#}", path.display());
            }
        }
    }

    pub fn stop(&self) {
        if let Some(mut srv) = self.active.lock().unwrap().take() {
            srv.stop();
        }
    }
}

/// 应用启动时调用：按需自动安装 ~/.local/bin/podbay 并启动套接字服务
pub fn boot(app: &AppHandle) {
    let state = app.state::<AppState>();
    let current = state.settings();
    installer::auto_install_if_eligible(current.cli_enabled, current.cli_link_opt_out);
    if let Some(cli) = app.try_state::<CliServer>() {
        cli.sync_enabled(app, current.cli_enabled);
    }
}

#[tauri::command(async)]
pub fn cli_status(app: AppHandle) -> CliInstallInfo {
    let cli_enabled = app.state::<AppState>().settings().cli_enabled;
    let running = app
        .try_state::<CliServer>()
        .is_some_and(|cli| cli.is_running());
    installer::current_info(cli_enabled, running)
}

#[tauri::command(async)]
pub fn cli_install(app: AppHandle) -> CmdResult<CliInstallInfo> {
    installer::install().or_fail()?;
    let state = app.state::<AppState>();
    {
        let mut current = state.settings.lock().unwrap();
        if current.cli_link_opt_out {
            current.cli_link_opt_out = false;
            let _ = settings::save(&state.data_dir, &current);
        }
    }
    Ok(cli_status(app))
}

#[tauri::command(async)]
pub fn cli_uninstall(app: AppHandle) -> CmdResult<CliInstallInfo> {
    installer::uninstall().or_fail()?;
    let state = app.state::<AppState>();
    {
        let mut current = state.settings.lock().unwrap();
        if !current.cli_link_opt_out {
            current.cli_link_opt_out = true;
            let _ = settings::save(&state.data_dir, &current);
        }
    }
    Ok(cli_status(app))
}
