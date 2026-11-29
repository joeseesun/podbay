//! [INPUT]: 依赖 record_commands::begin_recording / stop_recording（开录与放弃）、state::AppState（tap、dialog 槽位、设置）、show::load（播客名与定位）、
//!          settings::DialogSettings、llm::target / target_label、media::finalize_take、asr::align::segments_to_words、store
//! [OUTPUT]: 导出 Tauri 命令 start_dialog、dialog_commit、dialog_preview（音色试听，生成一次后缓存），Handle（AppState 里正在进行的对谈），finish 与 Finished（交给 stop_recording 收尾）
//! [POS]: 「和 AI 对谈」的入口（第一期：AI 当主持人、豆包端到端实时语音全双工 + 第一层开录前强模型备课 + 第二层对谈中后台导演实时提词）。
//!        start_dialog 先校验豆包 Key 与并发守卫，再按需在后台采集同播客往期文稿让默认大模型生成采访提纲，写进初始人设并连上豆包开录；
//!        同时挂上后台导演循环，在嘉宾说完一段后读文稿并通过 session.update 悄悄更新人设。未配大模型或备课失败时自动平滑降级。
//!        停止不另设命令：stop_recording 先调 finish 收 AI 音轨，再收麦克风，一次 mutate 放进两行。
//!        finish 先 block_in_place 交出工作线程、再在普通线程里等对谈任务（命令跑在异步运行时的工作线程上，直接等会死锁）；排查日志写 数据目录/logs/dialog.log。
//!        子模块：protocol（事件形状）、director（备课与后台导演）、speaker（放音即时钟）、session（编排与重连）
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

mod director;
mod protocol;
mod session;
mod speaker;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use podcast_core::model::Take;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;

use crate::asr::align::segments_to_words;
use crate::commands::{CmdResult, OrFail};
use crate::record_commands::{self, RecordRequest};
use crate::recorder::{RawTake, SourceSpec};
use crate::state::AppState;
use crate::{media, store};

use director::{DirectorConfig, PrepInput};
use protocol::Brief;
use session::{Command, Config, Feed, Outcome};
use speaker::Speaker;

/// 防止备课十几秒期间重复点击「开始对谈」
static STARTING: AtomicBool = AtomicBool::new(false);

struct StartingGuard;

impl StartingGuard {
    fn acquire() -> Result<Self, String> {
        if STARTING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Err("正在准备对谈，请稍候…".into());
        }
        Ok(Self)
    }
}

impl Drop for StartingGuard {
    fn drop(&mut self) {
        STARTING.store(false, Ordering::SeqCst);
    }
}

/// 正在进行的对谈
pub struct Handle {
    commands: mpsc::UnboundedSender<Command>,
    task: tauri::async_runtime::JoinHandle<anyhow::Result<Outcome>>,
    bot: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogRequest {
    record: RecordRequest,
    topic: String,
}

/// 按需备课 → 连上豆包 → 开录 → 开始放音 → AI 说开场白。返回录音起点（同 start_recording）
#[tauri::command]
pub async fn start_dialog(app: AppHandle, request: DialogRequest) -> CmdResult<f64> {
    let _guard = StartingGuard::acquire()?;
    let state = app.state::<AppState>();
    if state.dialog.lock().unwrap().is_some() {
        return Err("已经在和 AI 对谈".into());
    }
    if request.topic.trim().is_empty() {
        return Err("先写一句这期想聊的主题".into());
    }
    let settings = state.settings();
    let dialog = &settings.dialog;
    let key = dialog_key(&settings)?;
    let style = dialog.style_prompt();
    let project_id = request.record.project_id().to_string();
    let root = state.root();
    let (show_id, current_script) = state
        .snapshot(&project_id)
        .ok()
        .map(|(project, _, _)| (project.show_id, project.script))
        .unwrap_or_default();
    // 这期所属播客：名字、定位、主播。读不到就不提
    let show = crate::show::load(&root, &show_id).unwrap_or_default();
    let guest = protocol::guest_name(request.record.first_name().unwrap_or_default(), &show.hosts);
    let log = Log::open(&state.data_dir);

    let llm_label = crate::llm::target_label(&settings);
    let outline = if dialog.prep && let Some(label) = llm_label.as_deref() {
        let _ = app.emit(
            "dialog-event",
            Feed::State { state: "preparing", message: Some(format!("正在用 {label} 备课，整理采访提纲…")) },
        );
        let root_for_past = root.clone();
        let show_for_past = show_id.clone();
        let exclude_id = project_id.clone();
        let past = tokio::task::spawn_blocking(move || director::collect_past_episodes(&root_for_past, &show_for_past, &exclude_id))
            .await
            .unwrap_or_default();
        let prep_input = PrepInput {
            show: &show,
            guest: &guest,
            bot: &dialog.bot_name,
            style: &style,
            topic: &request.topic,
            script: &current_script,
            past: &past,
        };
        match director::prepare(&settings, &prep_input).await {
            Ok(outline) => {
                log.write(&format!("prep ok ({label}, {} chars, {} past episodes)", outline.chars().count(), past.len()));
                let _ = app.emit("dialog-event", Feed::Outline { text: outline.clone() });
                let _ = app.emit("dialog-event", Feed::State { state: "preparing", message: Some("备课完成，正在连接豆包…".into()) });
                Some(outline)
            }
            Err(error) => {
                log.write(&format!("prep failed ({label}): {error:#}"));
                let _ = app.emit("dialog-event", Feed::State { state: "preparing", message: Some("备课未成功，直接连接豆包…".into()) });
                None
            }
        }
    } else {
        let _ = app.emit("dialog-event", Feed::State { state: "preparing", message: Some("正在连接豆包…".into()) });
        None
    };

    let brief = Brief {
        bot: &dialog.bot_name,
        guest: &guest,
        show: &show.name,
        about: &show.description,
        topic: &request.topic,
        style: &style,
    };
    let director = (dialog.director && llm_label.is_some()).then(|| DirectorConfig {
        settings: settings.clone(),
        topic: request.topic.clone(),
        style: style.clone(),
        outline: outline.clone(),
    });
    let config = Config {
        key,
        voice: dialog.voice.clone(),
        instructions: protocol::instructions(&brief, outline.as_deref()),
        opening: protocol::opening(&brief),
        director,
    };
    let (socket, session_id) = session::connect(&config, None).await.or_fail()?;

    let offset = record_commands::begin_recording(&app, request.record)?;
    let started = (|| {
        let dir = state.project_dir(&project_id)?;
        let cache = store::cache_dir(&dir);
        std::fs::create_dir_all(&cache)?;
        Speaker::start(&cache.join(format!("dialog-{}.wav", store::new_id())))
    })();
    let speaker = match started {
        Ok(speaker) => speaker,
        Err(error) => {
            let _ = record_commands::stop_recording(app.clone(), Some(true));
            return Err(format!("{error:#}"));
        }
    };
    let (mic_tx, mic_rx) = mpsc::unbounded_channel();
    state.tap.listen(Some(mic_tx));
    let (commands, command_rx) = mpsc::unbounded_channel();
    let emitter = app.clone();
    let emit = move |feed| match feed {
        session::Feed::Log(line) => log.write(&line),
        feed => {
            let _ = emitter.emit("dialog-event", feed);
        }
    };
    let task = tauri::async_runtime::spawn(session::run(emit, config, socket, session_id, speaker, mic_rx, command_rx));
    *state.dialog.lock().unwrap() = Some(Handle { commands, task, bot: dialog.bot_name.trim().to_string() });
    Ok(offset)
}

/// 对谈用的豆包 Key：AI 对谈里单独填的优先，留空用转写里豆包的
fn dialog_key(settings: &crate::settings::Settings) -> Result<String, String> {
    let key = Some(settings.dialog.key.trim())
        .filter(|key| !key.is_empty())
        .unwrap_or_else(|| settings.asr_services.key("doubao"))
        .to_string();
    if key.is_empty() {
        return Err("还没有豆包 API Key：在 设置 › 转写 配好豆包，或在 设置 › AI 对谈 单独填一个".into());
    }
    Ok(key)
}

/// 试听一个音色：让它说一句自我介绍。第一次真去豆包生成（几百 token），存进 数据目录/cache/voice-preview/，之后直接读。
/// 返回 data:audio/wav;base64,… 给前端直接播
#[tauri::command]
pub async fn dialog_preview(app: AppHandle, voice: String) -> CmdResult<String> {
    use base64::Engine as _;
    if voice.is_empty() || !voice.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("音色 id 不合法".into());
    }
    let state = app.state::<AppState>();
    let dir = state.data_dir.join("cache").join("voice-preview");
    let path = dir.join(format!("{voice}.wav"));
    if !path.exists() {
        let settings = state.settings();
        let line = format!("大家好，我是{}，欢迎收听今天的节目。", settings.dialog.bot_name.trim());
        let config = Config {
            key: dialog_key(&settings)?,
            voice: voice.clone(),
            instructions: "你是播客主持人。".into(),
            opening: line,
            director: None,
        };
        let samples = session::speak_once(&config).await.or_fail()?;
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        std::fs::write(&path, pcm16_wav(&samples, protocol::OUTPUT_RATE)).map_err(|error| error.to_string())?;
    }
    let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
    Ok(format!("data:audio/wav;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// 单声道 16 位 PCM WAV（WebView 都能播；浮点 WAV 不一定）
fn pcm16_wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

/// 空格：我说完了，AI 马上接话
#[tauri::command]
pub fn dialog_commit(state: tauri::State<'_, AppState>) -> CmdResult<()> {
    if let Some(handle) = state.dialog.lock().unwrap().as_ref() {
        let _ = handle.commands.send(Command::Commit);
    }
    Ok(())
}

/// 一场对谈停下后的结果，交给 stop_recording 放进时间线或丢掉
pub struct Finished {
    bot: String,
    outcome: Result<Outcome, String>,
}

/// stop_recording 调用：停掉 AI、写完 AI 音轨。没有在对谈时返回 None
pub fn finish(state: &AppState) -> Option<Finished> {
    let handle = state.dialog.lock().unwrap().take()?;
    state.tap.listen(None);
    let _ = handle.commands.send(Command::Stop);
    // stop_recording 跑在 Tauri 异步运行时的工作线程上。直接 block_on 会 panic；只把等待挪到别的线程也不行：
    // 对谈任务可能就排在这个工作线程的本地槽里（别的线程偷不走），工作线程一卡，对谈任务永远轮不到 → 停止卡死。
    // block_in_place 先把这个工作线程手上的任务交给别的线程，再去等
    let task = handle.task;
    let wait = move || std::thread::spawn(move || tauri::async_runtime::block_on(task)).join();
    let joined = match tokio::runtime::Handle::try_current().map(|runtime| runtime.runtime_flavor()) {
        Ok(tokio::runtime::RuntimeFlavor::MultiThread) => tokio::task::block_in_place(wait),
        _ => wait(),
    };
    let outcome = match joined {
        Ok(Ok(Ok(outcome))) => Ok(outcome),
        Ok(Ok(Err(error))) => Err(format!("{error:#}")),
        Ok(Err(error)) => Err(format!("{error}")),
        Err(_) => Err("对谈任务异常退出".into()),
    };
    Some(Finished { bot: handle.bot, outcome })
}

/// 数据目录/logs/dialog.log：每场对谈的连接、事件与结束原因，排查「AI 突然不说话」用。超过 2 MB 从头写
struct Log(Option<std::sync::Mutex<std::fs::File>>);

impl Log {
    fn open(data_dir: &Path) -> Self {
        let dir = data_dir.join("logs");
        let path = dir.join("dialog.log");
        let fresh = std::fs::metadata(&path).is_ok_and(|meta| meta.len() > 2_000_000);
        let file = std::fs::create_dir_all(&dir).ok().and_then(|_| {
            std::fs::OpenOptions::new().create(true).append(!fresh).write(true).truncate(fresh).open(&path).ok()
        });
        Self(file.map(std::sync::Mutex::new))
    }

    fn write(&self, line: &str) {
        use std::io::Write as _;
        if let Some(file) = &self.0
            && let Ok(mut file) = file.lock()
        {
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
            let _ = writeln!(file, "{at} {line}");
        }
    }
}

impl Finished {
    pub fn discard(&self) {
        if let Ok(outcome) = &self.outcome {
            let _ = std::fs::remove_file(&outcome.wav);
        }
    }

    /// AI 音轨挪进素材目录，配好文稿；AI 没开口或出错时返回 None（麦克风照常收）
    pub fn import(self, assets: &Path) -> anyhow::Result<Option<Take>> {
        let outcome = match self.outcome {
            Ok(outcome) => outcome,
            Err(error) => {
                eprintln!("dialog ended with error: {error}");
                return Ok(None);
            }
        };
        if outcome.segments.is_empty() {
            let _ = std::fs::remove_file(&outcome.wav);
            return Ok(None);
        }
        let raw = RawTake {
            index: 0,
            device_index: 0,
            path: outcome.wav,
            rate: speaker::FILE_RATE,
            frames: outcome.frames,
            spec: SourceSpec { device: String::new(), channel: None, name: self.bot.clone(), gain_db: 0.0, muted: false },
        };
        let Some(item) = media::finalize_take(None, &raw, assets, None)? else { return Ok(None) };
        Ok(Some(Take {
            id: store::new_id(),
            name: self.bot,
            asset: item.file,
            duration: item.duration,
            words: segments_to_words(&outcome.segments, &[]),
            language: Some("zh".into()),
            ..Take::default()
        }))
    }
}

#[cfg(test)]
mod tests {
    use crate::asr::align::{Segment, segments_to_words};

    /// AI 的话没有逐字时间：按字数铺满它在 AI 音轨里的起止，剪辑和墨迹跟随才能用
    #[test]
    fn ai_words_spread_across_their_segment() {
        let segments = [Segment { start: 2.0, end: 6.0, text: "大家好，欢迎收听本期节目。".into() }];
        let words = segments_to_words(&segments, &[]);
        assert!(words.len() >= 4);
        for pair in words.windows(2) {
            assert!(pair[0].end <= pair[1].start + 1e-9);
        }
        assert!(words.iter().all(|word| word.start < word.end && word.start >= 2.0 && word.end <= 6.0 + 1e-9));
        assert!(words.first().unwrap().start < 2.5 && words.last().unwrap().end > 5.5);
    }
}
