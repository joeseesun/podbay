/**
 * [INPUT]: 依赖全部后端模块；依赖 tauri 插件 dialog 与 opener
 * [OUTPUT]: 无导出；构建 Tauri 应用，托管 AppState 与 pipeline::Runs，注册全量 IPC 命令
 * [POS]: 后端唯一入口。启动时在后台线程续跑上次被中断的流水线
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
mod ai;
mod asr;
mod commands;
mod follower;
mod llm;
mod media;
mod models;
mod pipeline;
#[cfg(test)]
mod pipeline_tests;
mod player;
mod recorder;
mod settings;
mod show;
mod show_commands;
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
            app.manage(pipeline::Runs::default());
            // 上次被杀掉时正在跑的流水线，从中断的步骤继续
            let handle = app.handle().clone();
            std::thread::spawn(move || pipeline::recover_all(&handle));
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
            show_commands::list_shows,
            show_commands::save_show,
            show_commands::create_show,
            show_commands::set_current_show,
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
            pipeline::pipeline_status,
            pipeline::pipeline_start,
            pipeline::pipeline_resume,
            pipeline::pipeline_rerun,
            pipeline::pipeline_cancel,
            pipeline::pipeline_decide_likely,
        ])
        .run(tauri::generate_context!())
        .expect("启动泊声失败");
}
