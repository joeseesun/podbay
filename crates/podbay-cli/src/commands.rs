/**
 * [INPUT]: 依赖 cli_args 的参数结构、client 的 CliClient / locate_app、output 的 OutputMode 与格式化原语
 * [OUTPUT]: 导出 run（执行全量 CLI 子命令并返回退出码或结构化 CliError）
 * [POS]: podbay-cli 命令调度与终端渲染层，负责把子命令映射为 RPC 请求、管理附加模式录音信号循环以及实现零拉起的 doctor / version 体检
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use podbay_cli_protocol::{CliError, ErrorCode, command_name};
use serde_json::{Value, json};

use crate::cli_args::*;
use crate::client::{AppLocation, CliClient, ClientOptions, locate_app};
use crate::output::{OutputMode, format_bytes, format_duration};

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

extern "C" fn handle_signal(_sig: libc::c_int) {
    INTERRUPTED.store(true, Ordering::SeqCst);
}

fn install_signal_handlers() {
    INTERRUPTED.store(false, Ordering::SeqCst);
    unsafe {
        libc::signal(libc::SIGINT, handle_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGTERM, handle_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGHUP, handle_signal as *const () as libc::sighandler_t);
    }
}

fn abs_path(raw: &str) -> String {
    let p = Path::new(raw);
    if p.is_absolute() {
        return raw.to_string();
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(p))
        .unwrap_or_else(|_| PathBuf::from(raw))
        .to_string_lossy()
        .into_owned()
}

pub fn run(cli: Cli, out: OutputMode) -> Result<(), CliError> {
    let location = locate_app();
    let default_timeout = if is_long_command(&cli.command) { 1800 } else { 30 };
    let opts = ClientOptions {
        timeout: Duration::from_secs(cli.timeout.unwrap_or(default_timeout)),
        launch_timeout: Duration::from_secs(cli.launch_timeout),
        no_launch: cli.no_launch,
    };

    match cli.command {
        Command::Doctor => return run_doctor(&location, out),
        Command::Version => return run_version(&location, out),
        _ => {}
    }

    let mut client = CliClient::connect_or_launch(&location, &opts)?;

    match cli.command {
        Command::Doctor | Command::Version => unreachable!(),
        Command::Status => {
            let val = client.call("system.status", json!({}))?;
            if out.json {
                out.print_value(&val);
            } else {
                print_status_human(&val);
            }
        }
        Command::Show { action } => run_show(&mut client, action, out)?,
        Command::Project { action } => run_project(&mut client, action, out)?,
        Command::Import(args) => {
            let files: Vec<String> = args.files.iter().map(|f| abs_path(f)).collect();
            let kind = match args.kind.to_lowercase().as_str() {
                "voice" => "voice",
                "music" => "music",
                other => {
                    return Err(CliError::new(
                        ErrorCode::InvalidArguments,
                        format!("未知音轨类型 {other}，可选 voice 或 music"),
                    ));
                }
            };
            let val = client.call(
                "import.audio",
                json!({
                    "project": args.project,
                    "paths": files,
                    "kind": kind,
                    "trackId": args.track,
                    "at": args.at,
                    "splitChannels": args.split_channels,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                let added = val["addedTracks"].as_array().map_or(0, Vec::len);
                let aligned = val["aligned"].as_array().map_or(0, Vec::len);
                println!(
                    "已导入 {} 条音轨至节目 {}{}",
                    added,
                    val["projectId"].as_str().unwrap_or(""),
                    if aligned > 0 {
                        format!("（拍手自动对齐 {aligned} 条）")
                    } else {
                        String::new()
                    }
                );
            }
        }
        Command::Align { project } => {
            let val = client.call("align.clap", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("拍手对齐完成（节目 {}）", val["projectId"].as_str().unwrap_or(""));
            }
        }
        Command::Devices => {
            let val = client.call("record.devices", json!({}))?;
            if out.json {
                out.print_value(&val);
            } else if let Some(list) = val["devices"].as_array() {
                if list.is_empty() {
                    println!("未找到音频输入设备");
                } else {
                    for d in list {
                        let mark = if d["isDefault"].as_bool().unwrap_or(false) { "*" } else { " " };
                        let name = d["name"].as_str().unwrap_or("");
                        let ch = d["channels"].as_u64().unwrap_or(0);
                        let rate = d["sampleRate"].as_u64().unwrap_or(0);
                        let mut tags = Vec::new();
                        if d["isBluetooth"].as_bool().unwrap_or(false) {
                            tags.push("蓝牙");
                        }
                        if d["isVirtual"].as_bool().unwrap_or(false) {
                            tags.push("虚拟");
                        }
                        let suffix = if tags.is_empty() {
                            String::new()
                        } else {
                            format!("  [{}]", tags.join("/"))
                        };
                        println!("{mark} {name}  ({ch}ch, {rate} Hz){suffix}");
                    }
                }
            }
        }
        Command::Record { action } => run_record(&mut client, action, out)?,
        Command::Transcribe(args) => {
            let val = client.call(
                "transcribe.run",
                json!({
                    "project": args.project,
                    "trackIds": args.tracks,
                    "engine": args.engine,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "转写完成：{} 字（剔除串音 {} 字，口头指令 {} 处）",
                    val["words"].as_u64().unwrap_or(0),
                    val["crosstalk"].as_u64().unwrap_or(0),
                    val["spoken"].as_u64().unwrap_or(0)
                );
            }
        }
        Command::Enhance(args) => {
            let val = client.call(
                "enhance.run",
                json!({
                    "project": args.project,
                    "trackId": args.track,
                    "mode": args.mode,
                    "timbre": args.timbre,
                    "strength": args.strength,
                    "targetLufs": args.lufs,
                    "denoise": if args.no_denoise { Some(false) } else { None },
                    "deess": if args.deess { Some(true) } else { None },
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                let count = val["tracks"].as_array().map_or(0, Vec::len);
                println!("声音美化完成：已处理 {count} 条人声音轨");
            }
        }
        Command::Fillers { project } => {
            let val = client.call("fillers.detect", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "口水词检测完成：标出 {} 处待审词",
                    val["fillers"].as_u64().unwrap_or(0)
                );
            }
        }
        Command::Pipeline { action } => run_pipeline(&mut client, action, out)?,
        Command::Ai { action } => run_ai(&mut client, action, out)?,
        Command::Export { action } => run_export(&mut client, action, out)?,
        Command::Models { action } => run_models(&mut client, action, out)?,
    }
    Ok(())
}

fn is_long_command(cmd: &Command) -> bool {
    matches!(
        cmd,
        Command::Import(_)
            | Command::Transcribe(_)
            | Command::Enhance(_)
            | Command::Pipeline { .. }
            | Command::Ai { .. }
            | Command::Export { .. }
            | Command::Models {
                action: ModelsAction::Download { .. }
            }
    )
}

/* ============================== doctor / version / status ============================== */

fn run_version(location: &AppLocation, out: OutputMode) -> Result<(), CliError> {
    let cli_ver = env!("CARGO_PKG_VERSION");
    match CliClient::connect_no_launch(location, Duration::from_secs(5)) {
        Ok(client) => {
            let val = json!({
                "cliVersion": cli_ver,
                "appVersion": client.hello.app_version,
                "protocolVersion": client.hello.protocol_version,
                "pid": client.hello.pid,
            });
            if out.json {
                out.print_value(&val);
            } else {
                println!("podbay CLI {cli_ver}");
                println!(
                    "泊声 App {} (protocol {}, pid {})",
                    client.hello.app_version, client.hello.protocol_version, client.hello.pid
                );
            }
            Ok(())
        }
        Err(err) => {
            let val = json!({
                "cliVersion": cli_ver,
                "appVersion": Value::Null,
                "reachable": false,
            });
            if out.json {
                out.print_value(&val);
            } else {
                println!("podbay CLI {cli_ver}");
                eprintln!("泊声桌面端未运行或不可达");
            }
            Err(err)
        }
    }
}

fn run_doctor(location: &AppLocation, out: OutputMode) -> Result<(), CliError> {
    let exe = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().into_owned());
    let cmd = command_name(location.is_debug);
    let in_path = std::env::var("PATH").ok().is_some_and(|path| {
        std::env::split_paths(&path).any(|dir| dir.join(cmd).exists())
    });

    let mut checks = Vec::new();
    let mut all_ok = true;

    checks.push(json!({
        "name": "cliBinary",
        "ok": exe.is_some(),
        "detail": exe.clone().unwrap_or_default(),
    }));
    if !in_path {
        all_ok = false;
    }
    checks.push(json!({
        "name": "path",
        "ok": in_path,
        "detail": if in_path { format!("{cmd} 已在 PATH 中") } else { format!("{cmd} 不在 PATH 中，请将 ~/.local/bin 加入 PATH") },
    }));

    let app_ok = location.app_path.is_some();
    if !app_ok {
        all_ok = false;
    }
    checks.push(json!({
        "name": "appBundle",
        "ok": app_ok,
        "detail": location
            .app_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "未找到 /Applications/泊声.app".into()),
    }));

    let mut status_val = Value::Null;
    match CliClient::connect_no_launch(location, Duration::from_secs(5)) {
        Ok(mut client) => {
            checks.push(json!({
                "name": "socket",
                "ok": true,
                "detail": format!("已连接 {} (App {}, pid {})", location.socket_path.display(), client.hello.app_version, client.hello.pid),
            }));
            match client.call("system.status", json!({})) {
                Ok(st) => {
                    let ff_ok = st["ffmpeg"]["ready"].as_bool().unwrap_or(false);
                    let asr_ok = st["asr"]["ready"].as_bool().unwrap_or(false);
                    let llm_ok = st["llm"]["ready"].as_bool().unwrap_or(false);
                    if !ff_ok {
                        all_ok = false;
                    }
                    checks.push(json!({
                        "name": "ffmpeg",
                        "ok": ff_ok,
                        "detail": st["ffmpeg"]["path"].as_str().unwrap_or("未安装 FFmpeg"),
                    }));
                    checks.push(json!({
                        "name": "asr",
                        "ok": asr_ok,
                        "detail": format!("引擎 {}", st["asr"]["engine"].as_str().unwrap_or("local")),
                    }));
                    checks.push(json!({
                        "name": "llm",
                        "ok": llm_ok,
                        "detail": st["llm"]["target"].as_str().unwrap_or("未配置大模型（可选）"),
                    }));
                    status_val = st;
                }
                Err(err) => {
                    all_ok = false;
                    checks.push(json!({ "name": "status", "ok": false, "detail": err.message }));
                }
            }
        }
        Err(err) => {
            all_ok = false;
            checks.push(json!({
                "name": "socket",
                "ok": false,
                "detail": format!("{}（{}）", location.socket_path.display(), err.message),
            }));
        }
    }

    let report = json!({
        "ok": all_ok,
        "cliVersion": env!("CARGO_PKG_VERSION"),
        "commandName": cmd,
        "embedded": location.embedded,
        "socketPath": location.socket_path.to_string_lossy(),
        "checks": checks,
        "status": status_val,
    });

    if out.json {
        out.print_value(&report);
    } else {
        for item in report["checks"].as_array().unwrap() {
            let mark = if item["ok"].as_bool().unwrap_or(false) { "✓" } else { "✗" };
            println!(
                "{mark} {:<10} {}",
                item["name"].as_str().unwrap_or(""),
                item["detail"].as_str().unwrap_or("")
            );
        }
    }
    if all_ok {
        Ok(())
    } else {
        Err(CliError::new(
            ErrorCode::AppUnavailable,
            "部分检查未通过，请按上述提示修复",
        ))
    }
}

fn print_status_human(val: &Value) {
    println!("泊声 App      {}", val["appVersion"].as_str().unwrap_or(""));
    println!("节目目录      {}", val["projectsDir"].as_str().unwrap_or(""));
    println!(
        "FFmpeg        {}",
        if val["ffmpeg"]["ready"].as_bool().unwrap_or(false) {
            val["ffmpeg"]["version"].as_str().unwrap_or("就绪")
        } else {
            "未就绪"
        }
    );
    println!(
        "转写引擎      {} ({})",
        val["asr"]["engine"].as_str().unwrap_or("local"),
        if val["asr"]["ready"].as_bool().unwrap_or(false) { "就绪" } else { "未配置" }
    );
    println!(
        "AI 模型       {}",
        val["llm"]["target"].as_str().unwrap_or("未配置")
    );
    println!(
        "播客 / 节目   {} 档播客 · {} 期节目",
        val["showsCount"].as_u64().unwrap_or(0),
        val["projectsCount"].as_u64().unwrap_or(0)
    );
    if let Some(rec) = val["recording"].as_object() {
        println!(
            "录音中        节目 {} · {}",
            rec.get("projectId").and_then(Value::as_str).unwrap_or(""),
            format_duration(rec.get("elapsedSeconds").and_then(Value::as_f64).unwrap_or(0.0))
        );
    }
}

/* ============================== 子命令分发 ============================== */

fn run_show(client: &mut CliClient, action: ShowAction, out: OutputMode) -> Result<(), CliError> {
    match action {
        ShowAction::List => {
            let val = client.call("show.list", json!({}))?;
            if out.json {
                out.print_value(&val);
            } else {
                let current = val["currentId"].as_str().unwrap_or("");
                if let Some(list) = val["shows"].as_array() {
                    for s in list {
                        let id = s["id"].as_str().unwrap_or("");
                        let mark = if id == current { "*" } else { " " };
                        println!("{mark} {id:<14} {}", s["name"].as_str().unwrap_or(""));
                    }
                }
            }
        }
        ShowAction::Create { name } => {
            let val = client.call("show.create", json!({ "name": name }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已新建播客：{} ({})",
                    val["show"]["name"].as_str().unwrap_or(""),
                    val["show"]["id"].as_str().unwrap_or("")
                );
            }
        }
        ShowAction::Use { show } => {
            let val = client.call("show.use", json!({ "show": show }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已切换当前播客：{} ({})",
                    val["show"]["name"].as_str().unwrap_or(""),
                    val["show"]["id"].as_str().unwrap_or("")
                );
            }
        }
        ShowAction::Rename { show, name } => {
            let val = client.call("show.rename", json!({ "show": show, "name": name }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("已改名为：{}", val["show"]["name"].as_str().unwrap_or(""));
            }
        }
        ShowAction::Delete {
            show,
            trash_episodes,
        } => {
            let val = client.call(
                "show.delete",
                json!({ "show": show, "trashEpisodes": trash_episodes }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已删除播客：{}（影响 {} 期节目）",
                    val["deletedName"].as_str().unwrap_or(""),
                    val["affectedEpisodes"].as_u64().unwrap_or(0)
                );
            }
        }
    }
    Ok(())
}

fn run_project(
    client: &mut CliClient,
    action: ProjectAction,
    out: OutputMode,
) -> Result<(), CliError> {
    match action {
        ProjectAction::List { show } => {
            let val = client.call("project.list", json!({ "show": show }))?;
            if out.json {
                out.print_value(&val);
            } else if let Some(list) = val["projects"].as_array() {
                if list.is_empty() {
                    println!("还没有节目");
                } else {
                    for p in list {
                        let id = p["id"].as_str().unwrap_or("");
                        let name = p["name"].as_str().unwrap_or("");
                        let dur = format_duration(p["duration"].as_f64().unwrap_or(0.0));
                        let tr = if p["transcribed"].as_bool().unwrap_or(false) { "已转写" } else { "未转写" };
                        println!("{id}  {dur:>8}  {tr}  {name}");
                    }
                }
            }
        }
        ProjectAction::Info { project } => {
            let val = client.call("project.info", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("{} ({})", val["name"].as_str().unwrap_or(""), val["id"].as_str().unwrap_or(""));
                println!("目录          {}", val["dir"].as_str().unwrap_or(""));
                println!(
                    "成片 / 录音   {} / {}",
                    format_duration(val["outputDuration"].as_f64().unwrap_or(0.0)),
                    format_duration(val["sessionDuration"].as_f64().unwrap_or(0.0))
                );
                println!(
                    "音轨 / 字数   {} 条音轨 · {} 字",
                    val["tracks"].as_array().map_or(0, Vec::len),
                    val["totalWords"].as_u64().unwrap_or(0)
                );
            }
        }
        ProjectAction::Create { name, show } => {
            let val = client.call("project.create", json!({ "name": name, "show": show }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已新建节目：{} ({})",
                    val["name"].as_str().unwrap_or(""),
                    val["id"].as_str().unwrap_or("")
                );
            }
        }
        ProjectAction::Rename { project, name } => {
            let val = client.call("project.rename", json!({ "project": project, "name": name }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("已改名为：{}", val["name"].as_str().unwrap_or(""));
            }
        }
        ProjectAction::Move { project, show } => {
            let val = client.call("project.move", json!({ "project": project, "show": show }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已移动「{}」至播客「{}」",
                    val["name"].as_str().unwrap_or(""),
                    val["showName"].as_str().unwrap_or("")
                );
            }
        }
        ProjectAction::Delete { project } => {
            let val = client.call("project.delete", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("已移入最近删除：{}", val["deletedName"].as_str().unwrap_or(""));
            }
        }
        ProjectAction::Path { project } => {
            let val = client.call("project.path", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("{}", val["path"].as_str().unwrap_or(""));
            }
        }
    }
    Ok(())
}

fn run_record(
    client: &mut CliClient,
    action: RecordAction,
    out: OutputMode,
) -> Result<(), CliError> {
    match action {
        RecordAction::Start(args) => {
            let started = client.call(
                "record.start",
                json!({
                    "project": args.project,
                    "device": args.device,
                    "name": args.name,
                    "channel": args.channel,
                    "gainDb": args.gain,
                    "at": args.at,
                    "trackId": args.track,
                }),
            )?;
            if args.detach {
                if out.json {
                    out.print_value(&started);
                } else {
                    println!(
                        "已开始后台录音（设备：{}，节目：{}）；稍后运行 podbay record stop 结束",
                        started["device"].as_str().unwrap_or(""),
                        started["projectId"].as_str().unwrap_or("")
                    );
                }
                return Ok(());
            }

            install_signal_handlers();
            let started_at = Instant::now();
            if !out.json {
                eprintln!(
                    "正在录音（设备：{}）… 按 Ctrl-C 停止{}",
                    started["device"].as_str().unwrap_or(""),
                    args.duration
                        .map(|d| format!("（或 {d:.0} 秒后自动停止）"))
                        .unwrap_or_default()
                );
            }
            loop {
                if INTERRUPTED.load(Ordering::SeqCst) {
                    break;
                }
                if let Some(limit) = args.duration
                    && started_at.elapsed().as_secs_f64() >= limit
                {
                    break;
                }
                std::thread::sleep(Duration::from_millis(250));
                if let Ok(st) = client.call("record.status", json!({}))
                    && !st["active"].as_bool().unwrap_or(false)
                {
                    if out.json {
                        out.print_value(&json!({ "saved": true, "stoppedExternally": true }));
                    } else {
                        println!("录音已在泊声窗口内停止");
                    }
                    return Ok(());
                }
            }
            client.set_timeout(Duration::from_secs(120));
            let stopped = client.call("record.stop", json!({ "discard": false }))?;
            if out.json {
                out.print_value(&stopped);
            } else {
                println!(
                    "录音已保存（节目 {}，总时长 {}）",
                    stopped["projectId"].as_str().unwrap_or(""),
                    format_duration(stopped["outputDuration"].as_f64().unwrap_or(0.0))
                );
            }
        }
        RecordAction::Stop { discard } => {
            client.set_timeout(Duration::from_secs(120));
            let val = client.call("record.stop", json!({ "discard": discard }))?;
            if out.json {
                out.print_value(&val);
            } else if discard {
                println!("已丢弃当前录音");
            } else {
                println!(
                    "录音已保存（节目 {}，总时长 {}）",
                    val["projectId"].as_str().unwrap_or(""),
                    format_duration(val["outputDuration"].as_f64().unwrap_or(0.0))
                );
            }
        }
        RecordAction::Status => {
            let val = client.call("record.status", json!({}))?;
            if out.json {
                out.print_value(&val);
            } else if let Some(rec) = val["recording"].as_object() {
                println!(
                    "正在录音：节目 {} · {} · {}",
                    rec.get("projectId").and_then(Value::as_str).unwrap_or(""),
                    format_duration(rec.get("elapsedSeconds").and_then(Value::as_f64).unwrap_or(0.0)),
                    if rec.get("paused").and_then(Value::as_bool).unwrap_or(false) {
                        "已暂停"
                    } else {
                        "录制中"
                    }
                );
            } else {
                println!("当前没有进行中的录音");
            }
        }
    }
    Ok(())
}

fn run_pipeline(
    client: &mut CliClient,
    action: PipelineAction,
    out: OutputMode,
) -> Result<(), CliError> {
    let val = match action {
        PipelineAction::Status { project } => client.call("pipeline.status", json!({ "project": project }))?,
        PipelineAction::Start {
            project,
            no_wait,
            auto_likely,
        } => client.call(
            "pipeline.start",
            json!({
                "project": project,
                "wait": !no_wait,
                "autoLikely": if auto_likely { Some(true) } else { None },
            }),
        )?,
        PipelineAction::Resume { project, no_wait } => {
            client.call("pipeline.resume", json!({ "project": project, "wait": !no_wait }))?
        }
        PipelineAction::Rerun {
            project,
            step,
            no_wait,
        } => client.call(
            "pipeline.rerun",
            json!({ "project": project, "step": step, "wait": !no_wait }),
        )?,
        PipelineAction::Cancel { project } => {
            let val = client.call("pipeline.cancel", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("已发送取消请求");
            }
            return Ok(());
        }
    };
    if out.json {
        out.print_value(&val);
    } else if let Some(steps) = val["pipeline"]["steps"].as_array() {
        for s in steps {
            println!(
                "{:<12} {:<10} {}",
                s["id"].as_str().unwrap_or(""),
                s["status"].as_str().unwrap_or(""),
                s["message"].as_str().unwrap_or("")
            );
        }
    } else {
        println!("该节目尚未运行过一键成片流水线");
    }
    Ok(())
}

fn run_ai(client: &mut CliClient, action: AiAction, out: OutputMode) -> Result<(), CliError> {
    match action {
        AiAction::Review { project, tracks } => {
            let val = client.call("ai.review", json!({ "project": project, "trackIds": tracks }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "AI 精修完成：标删 {} 处，修正错字 {} 处",
                    val["hidden"].as_u64().unwrap_or(0),
                    val["rewritten"].as_u64().unwrap_or(0)
                );
            }
        }
        AiAction::Notes {
            project,
            style,
            output,
            force,
        } => {
            let output_abs = output.as_deref().map(abs_path);
            let val = client.call(
                "ai.notes",
                json!({
                    "project": project,
                    "style": style,
                    "output": output_abs,
                    "force": force,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else if let Some(path) = val["path"].as_str() {
                println!("Show Notes 已写入 {path}");
            } else {
                println!("{}", val["notes"].as_str().unwrap_or(""));
            }
        }
        AiAction::CoverCopy { project } => {
            let val = client.call("ai.coverCopy", json!({ "project": project }))?;
            if out.json {
                out.print_value(&val);
            } else if let Some(options) = val["coverCopy"]["options"].as_array() {
                for (idx, opt) in options.iter().enumerate() {
                    println!(
                        "{}. {} — {}",
                        idx + 1,
                        opt["title"].as_str().unwrap_or(""),
                        opt["subtitle"].as_str().unwrap_or("")
                    );
                }
            }
        }
    }
    Ok(())
}

fn run_export(
    client: &mut CliClient,
    action: ExportAction,
    out: OutputMode,
) -> Result<(), CliError> {
    match action {
        ExportAction::Audio(args) => {
            let val = client.call(
                "export.audio",
                json!({
                    "project": args.project,
                    "output": abs_path(&args.output),
                    "format": args.format,
                    "normalize": !args.no_normalize,
                    "targetLufs": args.lufs,
                    "stereo": !args.mono,
                    "bitrate": args.bitrate,
                    "title": args.title,
                    "artist": args.artist,
                    "album": args.album,
                    "comment": args.comment,
                    "cover": args.cover.as_deref().map(abs_path),
                    "force": args.force,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                println!(
                    "已导出 {} ({})",
                    val["path"].as_str().unwrap_or(""),
                    format_bytes(val["bytes"].as_u64().unwrap_or(0))
                );
            }
        }
        ExportAction::Transcript(args) => {
            let output_abs = args
                .output
                .as_deref()
                .map(|s| if s == "-" { "-".into() } else { abs_path(s) });
            let val = client.call(
                "export.transcript",
                json!({
                    "project": args.project,
                    "output": output_abs,
                    "format": args.format,
                    "force": args.force,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else if let Some(content) = val["content"].as_str() {
                print!("{content}");
                if !content.ends_with('\n') {
                    println!();
                }
            } else {
                println!(
                    "已导出 {} ({})",
                    val["path"].as_str().unwrap_or(""),
                    format_bytes(val["bytes"].as_u64().unwrap_or(0))
                );
            }
        }
        ExportAction::Bundle(args) => {
            let val = client.call(
                "export.bundle",
                json!({
                    "project": args.project,
                    "parentDir": abs_path(&args.output),
                    "format": args.format,
                    "normalize": !args.no_normalize,
                    "targetLufs": args.lufs,
                    "stereo": !args.mono,
                    "bitrate": args.bitrate,
                    "cover": args.cover.as_deref().map(abs_path),
                    "includeAudio": !args.no_audio,
                    "includeNotes": !args.no_notes,
                    "includeSrt": !args.no_srt,
                    "includeChapters": !args.no_chapters,
                    "includeTranscript": !args.no_transcript,
                }),
            )?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("发布包已就绪：{}", val["path"].as_str().unwrap_or(""));
                if let Some(files) = val["files"].as_array() {
                    for f in files {
                        println!("  - {}", f.as_str().unwrap_or(""));
                    }
                }
            }
        }
    }
    Ok(())
}

fn run_models(
    client: &mut CliClient,
    action: ModelsAction,
    out: OutputMode,
) -> Result<(), CliError> {
    match action {
        ModelsAction::List => {
            let val = client.call("models.list", json!({}))?;
            if out.json {
                out.print_value(&val);
            } else if let Some(list) = val["models"].as_array() {
                for m in list {
                    let installed = m["path"].is_string();
                    let mark = if installed { "✓" } else { " " };
                    let source = m["source"]
                        .as_str()
                        .map(|s| format!("  [{s}]"))
                        .unwrap_or_default();
                    println!(
                        "{mark} {:<24} {}{source}",
                        m["id"].as_str().unwrap_or(""),
                        m["name"].as_str().unwrap_or("")
                    );
                }
            }
        }
        ModelsAction::Download { id } => {
            let val = client.call("models.download", json!({ "id": id }))?;
            if out.json {
                out.print_value(&val);
            } else {
                println!("模型已下载：{}", val["path"].as_str().unwrap_or(""));
            }
        }
    }
    Ok(())
}
