/**
 * [INPUT]: 依赖全部后端模块（commands、music_library、record_commands、show_commands、pipeline、state 等）；依赖 tauri 插件 dialog 与 opener
 * [OUTPUT]: 无导出；构建 Tauri 应用，托管 AppState 与 pipeline::Runs，注册全量 IPC 命令
 * [POS]: 后端唯一入口。启动时在后台线程续跑上次被中断的流水线
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
mod agents;
mod ai;
mod ai_commands;
mod asr;
mod channel_probe;
mod clap_align;
mod cli;
mod commands;
mod compose;
mod dialog;
mod ffmpeg_mgr;
mod follower;
mod http;
mod llm;
mod media;
mod models;
mod music_library;
mod pipeline;
#[cfg(test)]
mod fixtures;
#[cfg(test)]
mod pipeline_tests;
mod player;
mod record_commands;
mod recorder;
mod retro;
mod settings;
mod show;
mod show_commands;
mod soundcheck;
mod state;
mod store;
mod tasks;
mod trash;
mod video_export;
mod video_turbo;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let state = state::AppState::new(app.handle())?;
            app.manage(state);
            app.manage(pipeline::Runs::default());
            app.manage(cli::CliServer::default());
            // 若由命令行后台拉起（--launched-by-cli），启动时保持主窗口隐藏，避免打断终端
            let launched_by_cli = std::env::args()
                .any(|arg| arg == podbay_cli_protocol::LAUNCHED_BY_CLI_ARG);
            if launched_by_cli
                && let Some(win) = app.get_webview_window("main")
            {
                let _ = win.hide();
            }
            cli::boot(app.handle());
            // 上次被杀掉时正在跑的流水线，从中断的步骤继续
            let handle = app.handle().clone();
            std::thread::spawn(move || pipeline::recover_all(&handle));
            // 本机 AI 助手默认连上：找得到、没被用户断开过的，后台静默连接
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<state::AppState>();
                ai_commands::auto_connect(&state).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::ffmpeg_status,
            commands::install_ffmpeg,
            commands::get_settings,
            commands::save_settings,
            commands::list_projects,
            commands::create_project,
            commands::open_project,
            commands::close_project,
            commands::update_project,
            commands::patch_project,
            trash::delete_project,
            trash::list_trash,
            trash::restore_project,
            trash::purge_project,
            trash::empty_trash,
            commands::rename_project,
            commands::project_dir,
            show_commands::list_shows,
            show_commands::save_show,
            show_commands::create_show,
            show_commands::rename_show,
            show_commands::duplicate_show,
            show_commands::delete_show,
            show_commands::show_dir,
            show_commands::set_current_show,
            show_commands::move_project_to_show,
            commands::asset_peaks,
            commands::voiceprint,
            commands::import_audio,
            music_library::list_builtin_music,
            music_library::builtin_music_audio,
            music_library::add_builtin_music,
            record_commands::list_input_devices,
            channel_probe::probe_input_channels,
            record_commands::start_recording,
            dialog::start_dialog,
            dialog::dialog_commit,
            dialog::dialog_preview,
            record_commands::set_record_source,
            record_commands::run_soundcheck,
            record_commands::play_soundcheck,
            record_commands::pending_recovery,
            record_commands::recover_recording,
            record_commands::pause_recording,
            record_commands::list_soundboard_pads,
            record_commands::set_soundboard_pad,
            record_commands::set_soundboard_name,
            record_commands::preview_soundboard,
            record_commands::trigger_soundboard,
            record_commands::align_by_clap,
            commands::save_poster_png,
            record_commands::stop_recording,
            commands::play,
            commands::pause_playback,
            commands::seek,
            commands::set_monitor,
            commands::set_playback_speed,
            commands::prepare_track_speed,
            commands::playback_status,
            commands::cancel_task,
            commands::detect_fillers,
            commands::transcribe,
            commands::ai_review,
            commands::ai_show_notes,
            commands::ai_cover_copy,
            compose::ai_compose,
            commands::enhance_track,
            commands::export_audio,
            commands::export_publish_bundle,
            commands::export_transcript,
            video_export::video_envelope,
            video_export::video_export_static,
            video_export::video_export_start,
            video_export::video_export_push,
            video_export::video_export_finish,
            video_export::video_export_cancel,
            video_turbo::video_turbo_start,
            video_turbo::video_turbo_set_base,
            video_turbo::video_turbo_add_sprite,
            video_turbo::video_turbo_run,
            video_turbo::video_turbo_cancel,
            commands::list_models,
            commands::rescan_models,
            commands::download_model,
            ai_commands::ai_catalog,
            ai_commands::discover_models,
            ai_commands::test_llm,
            ai_commands::test_asr,
            ai_commands::detect_agents,
            ai_commands::auto_connect_agents,
            ai_commands::set_agent_model,
            ai_commands::connect_agent,
            ai_commands::prepare_agent,
            ai_commands::disconnect_agent,
            commands::start_prompter,
            commands::update_prompter,
            commands::stop_prompter,
            pipeline::pipeline_status,
            pipeline::pipeline_start,
            pipeline::pipeline_resume,
            pipeline::pipeline_rerun,
            pipeline::pipeline_cancel,
            pipeline::pipeline_decide_likely,
            cli::cli_status,
            cli::cli_install,
            cli::cli_uninstall,
        ])
        .build(tauri::generate_context!())
        .expect("构建泊声失败")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(cli) = app.try_state::<cli::CliServer>() {
                    cli.stop();
                }
            }
            _ => {}
        });
}
