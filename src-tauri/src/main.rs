/**
 * [INPUT]: 依赖 commands 模块的全部 IPC 命令、state::AppState 与 Tauri 对话框/打开插件
 * [OUTPUT]: 应用桌面进程入口 main
 * [POS]: Tauri 桌面宿主总装入口：初始化插件与全局状态，并向前端暴露全量 IPC 命令注册表
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
mod ai;
mod asr;
mod commands;
mod follower;
mod llm;
mod media;
mod models;
#[cfg(test)]
mod pipeline_tests;
mod player;
mod recorder;
mod settings;
mod state;
mod store;
mod tasks;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let state = state::AppState::new(app.handle())?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::get_settings,
            commands::save_settings,
            commands::list_projects,
            commands::create_project,
            commands::open_project,
            commands::close_project,
            commands::update_project,
            commands::delete_project,
            commands::project_dir,
            commands::asset_peaks,
            commands::voiceprint,
            commands::import_audio,
            commands::list_input_devices,
            commands::start_recording,
            commands::set_record_source,
            commands::run_soundcheck,
            commands::play_soundcheck,
            commands::pending_recovery,
            commands::recover_recording,
            commands::pause_recording,
            commands::list_soundboard_pads,
            commands::set_soundboard_pad,
            commands::trigger_soundboard,
            commands::save_poster_png,
            commands::stop_recording,
            commands::play,
            commands::pause_playback,
            commands::seek,
            commands::set_playback_speed,
            commands::playback_status,
            commands::cancel_task,
            commands::detect_fillers,
            commands::transcribe,
            commands::ai_review,
            commands::ai_show_notes,
            commands::enhance_track,
            commands::export_audio,
            commands::export_transcript,
            commands::list_models,
            commands::rescan_models,
            commands::download_model,
            commands::test_llm,
            commands::start_prompter,
            commands::update_prompter,
            commands::stop_prompter,
        ])
        .run(tauri::generate_context!())
        .expect("启动泊声失败");
}
