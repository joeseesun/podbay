//! [INPUT]: 依赖 tokio-tungstenite（WebSocket）、futures_util；依赖 protocol（事件形状）、director（后台导演循环）、speaker（放音与 AI 音轨）、asr::align::Segment；动态经 emit 回调交给调用方（mod.rs 推 dialog-event，测试里收集）
//! [OUTPUT]: 导出 Config、Feed（推给前端的事件，含 Outline / Cue）、Outcome（停下后交给录音收尾的东西）、connect、run 与 speak_once（只说一句，音色试听）
//! [POS]: dialog 模块的编排层，一场对谈一个 tokio 任务。三路输入（+ 可选后台导演提词）在一个 select 里：麦克风（recorder 的 Tap 转发，16 kHz）、
//!        服务端事件、前端命令（让 AI 接话 / 停止）以及后台导演（在 AI 没开口时经 session.update 悄悄更新人设）。
//!        断线时带上会话 id 重连，服务端接着前 20 轮聊（使用已包含最新导演提示的 config.instructions）；重连期间麦克风声音丢弃，录音不受影响。
//!        AI 说话时（加 600 ms 尾巴）发给豆包的是静音：外放时 AI 听不见自己、不会把自己打断；代价是 AI 说话时插不了话。
//!        动态与排查日志（Feed::Log）都经 emit 回调交出
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use serde::Serialize;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use super::director::{self, DirectorConfig, DirectorMessage, DirectorSnapshot, Turn, Who};
use super::protocol::{self, FRAME_SAMPLES, Incoming};
use super::speaker::Speaker;
use crate::asr::align::Segment;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub struct Config {
    pub key: String,
    pub voice: String,
    pub instructions: String,
    pub opening: String,
    pub director: Option<DirectorConfig>,
}

/// 推给录制台的对谈动态
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Feed {
    /// preparing / listening / user / ai / reconnecting / ended
    State { state: &'static str, message: Option<String> },
    User { text: String, done: bool },
    Ai { text: String, done: bool },
    Outline { text: String },
    Cue { text: String },
    Tokens { total: u64 },
    /// 排查用的一行日志：mod.rs 写进 数据目录/logs/dialog.log，不发给前端
    #[serde(skip)]
    Log(String),
}

/// AI 说完后再挡这么久的麦克风：外放的尾音和房间混响也别让 AI 听见
const ECHO_TAIL: Duration = Duration::from_millis(600);
/// WebSocket 心跳探测周期与无响应超时，及时发现 Wi-Fi 假死连接
const PING_INTERVAL: Duration = Duration::from_secs(15);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(40);
/// 重连最大次数与重连窗口内保留的最近麦克风语音（2 秒 @ 16 kHz）
const MAX_RECONNECT_ATTEMPTS: u32 = 6;
const RECONNECT_BUFFER_SAMPLES: usize = 32_000;

fn reconnect_delay(attempt: u32) -> Duration {
    let base_ms = 500u64.saturating_mul(1u64 << attempt.saturating_sub(1).min(4)).min(8_000);
    let jitter_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| (d.subsec_millis() % 400) as u64);
    Duration::from_millis(base_ms + jitter_ms)
}

pub enum Command {
    /// 用户说完了，让 AI 马上接话
    Commit,
    Stop,
}

pub struct Outcome {
    pub wav: PathBuf,
    pub frames: u64,
    /// AI 每段话在 AI 音轨里的起止与文字
    pub segments: Vec<Segment>,
}

/// 连上并开好会话，返回 socket 与会话 id
pub async fn connect(config: &Config, resume: Option<&str>) -> anyhow::Result<(Socket, String)> {
    let mut request = protocol::URL.into_client_request()?;
    let mut key = HeaderValue::from_str(config.key.trim()).map_err(|_| anyhow::anyhow!("豆包 API Key 含有无效字符"))?;
    key.set_sensitive(true);
    request.headers_mut().insert("x-api-key", key);
    request.headers_mut().insert("x-api-request-id", HeaderValue::from_str(&uuid::Uuid::new_v4().to_string())?);
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::connect_async(request))
        .await
        .map_err(|_| anyhow::anyhow!("连接豆包实时语音超时"))?
        .map_err(|error| match error {
            tokio_tungstenite::tungstenite::Error::Http(response) => match response.status().as_u16() {
                401 => anyhow::anyhow!("豆包拒绝了这个 API Key"),
                403 => anyhow::anyhow!("这个 API Key 没有开通「端到端实时语音大模型」，请到火山引擎控制台开通"),
                status => anyhow::anyhow!("豆包实时语音连接失败（{status}）"),
            },
            other => anyhow::anyhow!("连不上豆包实时语音：{other}"),
        })?;
    socket.send(Message::text(protocol::session_create(&config.instructions, &config.voice, resume))).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let message = tokio::time::timeout_at(deadline, socket.next())
            .await
            .map_err(|_| anyhow::anyhow!("豆包实时语音没有回应"))?
            .ok_or_else(|| anyhow::anyhow!("豆包实时语音断开了"))??;
        if let Message::Text(text) = message {
            match protocol::parse(&text) {
                Incoming::Created { session_id } => return Ok((socket, session_id)),
                Incoming::Error { code, message } => anyhow::bail!("豆包实时语音：{message}（{code}）"),
                _ => {}
            }
        }
    }
}

/// 只说一句：连上、念 `config.opening`、收齐这段声音就关。音色试听用
pub async fn speak_once(config: &Config) -> anyhow::Result<Vec<f32>> {
    let (mut socket, _) = connect(config, None).await?;
    socket.send(Message::text(protocol::say(&config.opening))).await?;
    let mut samples = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let message = tokio::time::timeout_at(deadline, socket.next())
            .await
            .map_err(|_| anyhow::anyhow!("豆包没有在 15 秒内说完"))?
            .ok_or_else(|| anyhow::anyhow!("豆包实时语音断开了"))??;
        let Message::Text(text) = message else { continue };
        match protocol::parse(&text) {
            Incoming::AiAudio(chunk) => samples.extend(chunk),
            Incoming::AiAudioDone { .. } | Incoming::ResponseDone { .. } if !samples.is_empty() => break,
            Incoming::Error { code, message } => anyhow::bail!("豆包实时语音：{message}（{code}）"),
            _ => {}
        }
    }
    let _ = socket.send(Message::text(protocol::close())).await;
    let _ = socket.close(None).await;
    anyhow::ensure!(!samples.is_empty(), "豆包没有返回声音");
    Ok(samples)
}

/// 一场对谈从开场白到停止。`socket` 是已经开好会话的连接
pub async fn run(
    emit: impl Fn(Feed) + Send + 'static,
    mut config: Config,
    socket: Socket,
    mut session_id: String,
    speaker: Speaker,
    mut mic: mpsc::UnboundedReceiver<Vec<f32>>,
    mut commands: mpsc::UnboundedReceiver<Command>,
) -> anyhow::Result<Outcome> {
    let (mut sink, mut stream) = socket.split();
    let mut texts: HashMap<String, String> = HashMap::new();
    let mut partial: HashMap<String, String> = HashMap::new();
    let mut scripted = Some(config.opening.clone());
    let mut carry: Vec<f32> = Vec::new();
    let mut tokens = 0u64;
    let base_instructions = config.instructions.clone();
    let mut turns: Vec<Turn> = Vec::new();
    let started_at = tokio::time::Instant::now();
    let mut pending_user_chars = 0usize;
    let mut ai_speaking = false;
    let mut pending_update: Option<String> = None;

    let (dir_tx, mut dir_rx) = mpsc::unbounded_channel::<DirectorMessage>();
    let (trigger_tx, director_task) = if let Some(dir_cfg) = config.director.take() {
        let (tx, rx) = tokio::sync::watch::channel::<Option<DirectorSnapshot>>(None);
        let task = tokio::spawn(director::run_loop(dir_cfg, rx, dir_tx));
        emit(Feed::Log("background director started".into()));
        (Some(tx), Some(task))
    } else {
        drop(dir_tx);
        (None, None)
    };
    let mut director_active = director_task.is_some();

    // AI 在说话（加一小段尾巴）时，发给豆包的是静音而不是麦克风：外放时 AI 不会听见自己、把自己打断。
    // 代价是 AI 说话时用户插不了话；麦克风的录音本身不受影响
    let mut ai_until = tokio::time::Instant::now();
    let (mut mic_chunks, mut frames_sent, mut gated, mut events) = (0u64, 0u64, 0u64, 0u64);
    let mut report = tokio::time::interval(Duration::from_secs(10));
    report.tick().await;
    let mut ping = tokio::time::interval(PING_INTERVAL);
    ping.tick().await;
    let mut last_rx = tokio::time::Instant::now();
    sink.send(Message::text(protocol::say(&config.opening))).await?;
    emit(Feed::Log(format!("session {session_id} started, opening sent")));
    emit(Feed::State { state: "listening", message: None });

    'session: loop {
        let mut trigger_reconnect = false;
        tokio::select! {
            _ = report.tick() => {
                emit(Feed::Log(format!("mic chunks {mic_chunks}, frames sent {frames_sent} (gated {gated}), events {events}")));
            }
            _ = ping.tick() => {
                if last_rx.elapsed() > HEARTBEAT_TIMEOUT {
                    emit(Feed::Log("heartbeat timeout, reconnecting".into()));
                    trigger_reconnect = true;
                } else if let Err(error) = sink.send(Message::Ping(Vec::new().into())).await {
                    emit(Feed::Log(format!("ping send failed: {error}")));
                    trigger_reconnect = true;
                }
            }
            msg = dir_rx.recv(), if director_active => match msg {
                Some(DirectorMessage::Cue { action, cue }) => {
                    let next = protocol::with_director_cue(&base_instructions, &cue);
                    config.instructions = next.clone();
                    emit(Feed::Cue { text: cue.clone() });
                    emit(Feed::Log(format!("director cue ({action}): {cue}")));
                    if ai_speaking {
                        pending_update = Some(next);
                    } else if let Err(error) = sink.send(Message::text(protocol::session_update(&next))).await {
                        emit(Feed::Log(format!("session.update failed: {error}")));
                    } else {
                        emit(Feed::Log("session.update sent".into()));
                    }
                }
                Some(DirectorMessage::Log(line)) => emit(Feed::Log(line)),
                None => director_active = false,
            },
            chunk = mic.recv() => {
                let Some(chunk) = chunk else {
                    emit(Feed::Log("mic channel closed".into()));
                    break 'session;
                };
                if mic_chunks == 0 {
                    emit(Feed::Log(format!("first mic chunk: {} samples", chunk.len())));
                }
                mic_chunks += 1;
                carry.extend(chunk);
                if speaker.busy() {
                    ai_until = tokio::time::Instant::now() + ECHO_TAIL;
                }
                let silent = tokio::time::Instant::now() < ai_until;
                while carry.len() >= FRAME_SAMPLES {
                    let mut frame: Vec<f32> = carry.drain(..FRAME_SAMPLES).collect();
                    if silent {
                        frame.fill(0.0);
                        gated += 1;
                    }
                    if let Err(error) = sink.send(Message::text(protocol::append(&frame))).await {
                        emit(Feed::Log(format!("send failed: {error}")));
                        break;
                    }
                    frames_sent += 1;
                }
            }
            command = commands.recv() => match command {
                Some(Command::Commit) => { let _ = sink.send(Message::text(protocol::commit())).await; }
                Some(Command::Stop) => {
                    emit(Feed::Log("stop requested".into()));
                    let _ = sink.send(Message::text(protocol::close())).await;
                    // 最多等 3 秒 session.closed，再不回就直接走
                    let wait = tokio::time::sleep(Duration::from_secs(3));
                    tokio::pin!(wait);
                    loop {
                        tokio::select! {
                            _ = &mut wait => break,
                            message = stream.next() => match message {
                                Some(Ok(Message::Text(text))) => if protocol::parse(&text) == Incoming::Closed { break },
                                Some(Ok(_)) => {}
                                _ => break,
                            },
                        }
                    }
                    break 'session;
                }
                None => break 'session,
            },
            message = stream.next() => {
                let event = match message {
                    Some(Ok(Message::Text(text))) => {
                        last_rx = tokio::time::Instant::now();
                        events += 1;
                        let event = protocol::parse(&text);
                        if !matches!(event, Incoming::AiAudio(_) | Incoming::AiTextDelta { .. } | Incoming::UserPartial(_)) {
                            emit(Feed::Log(format!("event {}", text.chars().take(300).collect::<String>())));
                        }
                        event
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        last_rx = tokio::time::Instant::now();
                        let _ = sink.send(Message::Pong(payload)).await;
                        continue;
                    }
                    Some(Ok(Message::Pong(_))) => {
                        last_rx = tokio::time::Instant::now();
                        continue;
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => {
                        emit(Feed::Log(format!("connection lost: {message:?}")));
                        trigger_reconnect = true;
                        Incoming::Other
                    }
                    Some(Ok(_)) => {
                        last_rx = tokio::time::Instant::now();
                        continue;
                    }
                };
                if !trigger_reconnect {
                match event {
                    Incoming::UserStarted => emit(Feed::State { state: "user", message: None }),
                    Incoming::UserPartial(text) => emit(Feed::User { text, done: false }),
                    Incoming::UserDone(text) => {
                        emit(Feed::User { text: text.clone(), done: true });
                        emit(Feed::State { state: "listening", message: None });
                        if !text.trim().is_empty() {
                            let elapsed_secs = started_at.elapsed().as_secs();
                            turns.push(Turn { who: Who::User, text: text.clone(), at_secs: elapsed_secs });
                            pending_user_chars += text.chars().filter(|c| !c.is_whitespace()).count();
                            if let Some(tx) = &trigger_tx
                                && director::should_trigger(&text, pending_user_chars)
                            {
                                pending_user_chars = 0;
                                let _ = tx.send(Some(DirectorSnapshot { turns: turns.clone(), elapsed_secs }));
                            }
                        }
                    }
                    Incoming::AiAudioStarted { response_id, scripted: is_scripted } => {
                        ai_speaking = true;
                        if is_scripted && let Some(text) = scripted.take() {
                            if !text.trim().is_empty() {
                                turns.push(Turn { who: Who::Ai, text: text.clone(), at_secs: started_at.elapsed().as_secs() });
                            }
                            texts.insert(response_id.clone(), text.clone());
                            emit(Feed::Ai { text, done: true });
                        }
                        speaker.begin(&response_id);
                        emit(Feed::State { state: "ai", message: None });
                    }
                    Incoming::AiAudio(samples) => speaker.push(samples),
                    Incoming::AiAudioDone { response_id } => {
                        speaker.end(&response_id);
                        ai_speaking = false;
                        if let Some(next) = pending_update.take() {
                            if let Err(error) = sink.send(Message::text(protocol::session_update(&next))).await {
                                emit(Feed::Log(format!("session.update failed: {error}")));
                            } else {
                                emit(Feed::Log("session.update sent (flushed)".into()));
                            }
                        }
                    }
                    Incoming::AiTextDelta { response_id, delta } => {
                        let text = partial.entry(response_id).or_default();
                        text.push_str(&delta);
                        emit(Feed::Ai { text: text.clone(), done: false });
                    }
                    Incoming::AiTextDone { response_id, text } => {
                        if !text.trim().is_empty() {
                            turns.push(Turn { who: Who::Ai, text: text.clone(), at_secs: started_at.elapsed().as_secs() });
                        }
                        emit(Feed::Ai { text: text.clone(), done: true });
                        texts.insert(response_id, text);
                    }
                    Incoming::ResponseDone { tokens: used } => {
                        tokens += used;
                        emit(Feed::Tokens { total: tokens });
                        ai_speaking = false;
                        if let Some(next) = pending_update.take() {
                            if let Err(error) = sink.send(Message::text(protocol::session_update(&next))).await {
                                emit(Feed::Log(format!("session.update failed: {error}")));
                            } else {
                                emit(Feed::Log("session.update sent (flushed)".into()));
                            }
                        }
                    }
                    Incoming::Canceled => {
                        ai_speaking = false;
                        if let Some(next) = pending_update.take() {
                            if let Err(error) = sink.send(Message::text(protocol::session_update(&next))).await {
                                emit(Feed::Log(format!("session.update failed: {error}")));
                            } else {
                                emit(Feed::Log("session.update sent (flushed)".into()));
                            }
                        }
                    }
                    Incoming::Updated => emit(Feed::Log("session.updated confirmed".into())),
                    Incoming::Error { code, message } => {
                        emit(Feed::State { state: "listening", message: Some(format!("{message}（{code}）")) });
                    }
                    _ => {}
                }
                }
            }
        }
        if trigger_reconnect {
            // 断线或心跳超时：带上会话 id 指数退避重连（最多 6 次），重连窗口保留最近 2 秒麦克风缓冲不丢尾音
            emit(Feed::State { state: "reconnecting", message: Some("连接断了，正在重连…".into()) });
            speaker.clear();
            let mut reconnected = None;
            let mut tail_buf: std::collections::VecDeque<f32> = std::collections::VecDeque::with_capacity(RECONNECT_BUFFER_SAMPLES);
            let push_tail = |buf: &mut std::collections::VecDeque<f32>, chunk: Vec<f32>| {
                buf.extend(chunk);
                while buf.len() > RECONNECT_BUFFER_SAMPLES {
                    buf.pop_front();
                }
            };
            for attempt in 1..=MAX_RECONNECT_ATTEMPTS {
                let wait = tokio::time::sleep(reconnect_delay(attempt));
                tokio::pin!(wait);
                loop {
                    tokio::select! {
                        _ = &mut wait => break,
                        Some(chunk) = mic.recv() => push_tail(&mut tail_buf, chunk),
                        Some(Command::Stop) = commands.recv() => break 'session,
                    }
                }
                let attempt_connect = connect(&config, Some(&session_id));
                tokio::pin!(attempt_connect);
                loop {
                    tokio::select! {
                        result = &mut attempt_connect => match result {
                            Ok(pair) => { reconnected = Some(pair); break; }
                            Err(error) => {
                                emit(Feed::Log(format!("reconnect {attempt}/{MAX_RECONNECT_ATTEMPTS} failed: {error:#}")));
                                break;
                            }
                        },
                        Some(chunk) = mic.recv() => push_tail(&mut tail_buf, chunk),
                        Some(Command::Stop) = commands.recv() => break 'session,
                    }
                }
                if reconnected.is_some() {
                    break;
                }
            }
            let Some((socket, id)) = reconnected else {
                emit(Feed::State { state: "ended", message: Some("重连失败，AI 先离开了；录音还在继续".into()) });
                drop(mic);
                while let Some(command) = commands.recv().await {
                    if matches!(command, Command::Stop) { break; }
                }
                break 'session;
            };
            session_id = id;
            (sink, stream) = socket.split();
            last_rx = tokio::time::Instant::now();
            ai_speaking = false;
            pending_update = None;
            carry.clear();
            carry.extend(tail_buf);
            emit(Feed::State { state: "listening", message: Some("AI 重新连上了".into()) });
        }
    }

    drop(trigger_tx);
    if let Some(handle) = director_task {
        handle.abort();
    }

    // 放完队列里剩下的半句不等了：停下就是停下
    speaker.clear();
    let (wav, frames, marks) = tokio::task::spawn_blocking(move || speaker.stop()).await??;
    let mut segments: Vec<Segment> = marks
        .into_iter()
        .filter_map(|(id, (start, end))| {
            let text = texts.remove(&id).or_else(|| partial.remove(&id))?;
            let end = end.unwrap_or(start);
            (!text.trim().is_empty() && end > start).then_some(Segment { start, end, text })
        })
        .collect();
    segments.sort_by(|a, b| a.start.total_cmp(&b.start));
    emit(Feed::Log(format!("session ended: {} AI segments, {:.1}s AI audio", segments.len(), frames as f64 / 48_000.0)));
    emit(Feed::State { state: "ended", message: None });
    Ok(Outcome { wav, frames, segments })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真连豆包试听一个音色：DIALOG_KEY=… cargo test live_speak_once -- --ignored
    #[tokio::test]
    #[ignore]
    async fn live_speak_once() {
        let config = Config {
            key: std::env::var("DIALOG_KEY").expect("DIALOG_KEY"),
            voice: "zh_male_shenyeboke_uranus_bigtts".into(),
            instructions: "你是播客主持人。".into(),
            opening: "大家好，我是小泊，欢迎收听今天的节目。".into(),
            director: None,
        };
        let samples = speak_once(&config).await.unwrap();
        eprintln!("preview {:.1}s", samples.len() as f64 / 24_000.0);
        assert!(samples.len() > 24_000, "至少一秒");
    }

    /// 真连豆包探测 session.update 是否返回 session.updated：DIALOG_KEY=… cargo test live_session_update -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_session_update() {
        let config = Config {
            key: std::env::var("DIALOG_KEY").expect("DIALOG_KEY"),
            voice: "zh_female_vv_uranus_bigtts".into(),
            instructions: "你是播客主持人。".into(),
            opening: "你好".into(),
            director: None,
        };
        let (mut socket, session_id) = connect(&config, None).await.unwrap();
        eprintln!("connected session {session_id}");
        socket.send(Message::text(protocol::session_update("你是播客主持人，下一轮追问具体故事。"))).await.unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let mut confirmed = false;
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(Ok(Message::Text(text)))) = tokio::time::timeout_at(deadline, socket.next()).await {
                eprintln!("recv: {text}");
                match protocol::parse(&text) {
                    Incoming::Updated => {
                        confirmed = true;
                        break;
                    }
                    Incoming::Error { code, message } => panic!("session.update error {code}: {message}"),
                    _ => {}
                }
            } else {
                break;
            }
        }
        let _ = socket.send(Message::text(protocol::close())).await;
        assert!(confirmed, "未收到 session.updated 确认");
    }

    /// 真连豆包：DIALOG_KEY=… DIALOG_WAV=一段 16 kHz 单声道人声 cargo test live_dialog -- --ignored --nocapture
    /// 会从默认输出设备放出 AI 的声音
    #[tokio::test]
    #[ignore]
    async fn live_dialog_round_trip() {
        let key = std::env::var("DIALOG_KEY").expect("DIALOG_KEY");
        let wav = std::env::var("DIALOG_WAV").expect("DIALOG_WAV");
        // 16 kHz 单声道 int16 WAV：找到 data 块直接读
        let bytes = std::fs::read(&wav).unwrap();
        let data = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
        let speech: Vec<f32> = bytes[data..].as_chunks::<2>().0.iter().map(|p| f32::from(i16::from_le_bytes(*p)) / 32768.0).collect();
        let brief = super::super::protocol::Brief { bot: "小泊", guest: "乔木", show: "", about: "", topic: "怎么坚持输出", style: "温和" };
        let config = Config {
            key,
            voice: "zh_female_vv_uranus_bigtts".into(),
            instructions: protocol::instructions(&brief, None),
            opening: protocol::opening(&brief),
            director: None,
        };
        let (socket, id) = connect(&config, None).await.unwrap();
        let out = std::env::temp_dir().join("dialog-live-test.wav");
        let speaker = Speaker::start(&out).unwrap();
        let (mic_tx, mic_rx) = mpsc::unbounded_channel();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let feed = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = feed.clone();
        let task = tokio::spawn(run(move |f| sink.lock().unwrap().push(f), config, socket, id, speaker, mic_rx, cmd_rx));
        // 等开场白放完，再按真实节奏说一句，最后静音等 AI 回答
        let silence = vec![0.0f32; 320];
        let mut clock = tokio::time::interval(Duration::from_millis(20));
        for _ in 0..(12_000 / 20) {
            clock.tick().await;
            mic_tx.send(silence.clone()).unwrap();
        }
        for frame in speech.chunks(320) {
            clock.tick().await;
            mic_tx.send(frame.to_vec()).unwrap();
        }
        for _ in 0..(15_000 / 20) {
            clock.tick().await;
            mic_tx.send(silence.clone()).unwrap();
        }
        cmd_tx.send(Command::Stop).unwrap();
        let outcome = task.await.unwrap().unwrap();
        for f in feed.lock().unwrap().iter().filter(|f| matches!(f, Feed::User { done: true, .. } | Feed::Ai { done: true, .. } | Feed::Tokens { .. })) {
            eprintln!("{f:?}");
        }
        for segment in &outcome.segments {
            eprintln!("AI {:.2}–{:.2}s {}", segment.start, segment.end, segment.text);
        }
        eprintln!("AI file {} frames ≈ {:.1}s", outcome.frames, outcome.frames as f64 / 48_000.0);
        assert!(outcome.segments.len() >= 2, "开场白 + 至少一次回应");
        assert!(outcome.frames as f64 / 48_000.0 > 25.0, "AI 文件按放音时钟写，含静音");
    }
}
