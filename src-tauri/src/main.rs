//! [INPUT]: 依赖 commands、record_commands、state、player、recorder、retro、soundcheck、clap_align 等后端模块
//! [OUTPUT]: 泊声 Podbay 桌面应用入口与全量 Tauri IPC 命令注册表
//! [POS]: src-tauri 根入口，初始化全局 AppState 并挂载前端调用通道
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

mod ai;
mod asr;
mod clap_align;
mod commands;
mod follower;
mod llm;
mod media;
mod models;
#[cfg(test)]
mod pipeline_tests;
mod player;
mod record_commands;
mod recorder;
mod retro;
mod settings;
mod soundcheck;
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
            commands::import_audio,
            record_commands::list_input_devices,
            record_commands::start_recording,
            record_commands::set_record_source,
            record_commands::run_soundcheck,
            record_commands::play_soundcheck,
            record_commands::pending_recovery,
            record_commands::recover_recording,
            record_commands::pause_recording,
            record_commands::list_soundboard_pads,
            record_commands::set_soundboard_pad,
            record_commands::trigger_soundboard,
            record_commands::align_by_clap,
            commands::save_poster_png,
            record_commands::stop_recording,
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
