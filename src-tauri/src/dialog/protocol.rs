//! [INPUT]: 依赖 serde_json 与 base64
//! [OUTPUT]: 导出 Incoming（服务端事件的精简形状）、parse、各个客户端事件的构造函数、instructions 与 opening
//! [POS]: dialog 模块的纯函数层：豆包端到端实时语音（全双工 Seeduplex，wss …/duplex/realtime/dialogue）的 JSON 事件。
//!        字段名以 2026-11 真机探测为准：AI 音频在 response.output_audio.delta 的 `delta`（Base64，pcm_s16le 24 kHz），
//!        用户文字在 input_audio_transcription.delta 的 `delta`（累计全文）与 .completed 的 `text`，AI 文字在 output_text.done 的 `text`。
//!        不碰网络和声卡，session.rs 收发、这里只管形状，所以能单测
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use base64::Engine as _;
use serde_json::{Value, json};

pub const URL: &str = "wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue";
/// 文档固定值
const MODEL: &str = "1.2.6.1";
/// 麦克风：16 kHz、单声道、int16，每 20 毫秒一包
pub const INPUT_RATE: u32 = 16_000;
pub const FRAME_SAMPLES: usize = 320;
/// AI 的声音：24 kHz、单声道、int16
pub const OUTPUT_RATE: u32 = 24_000;

/// 服务端事件里 dialog 用得到的部分；其余事件归 Other
#[derive(Debug, PartialEq)]
pub enum Incoming {
    Created { session_id: String },
    /// 听到用户开口（第一个字）
    UserStarted,
    /// 用户这句话到目前为止的全文
    UserPartial(String),
    /// 用户这句话说完（模型判断）
    UserDone(String),
    AiAudioStarted { response_id: String, scripted: bool },
    /// AI 声音片段（已解成 -1..1 的浮点）
    AiAudio(Vec<f32>),
    AiAudioDone { response_id: String },
    AiTextDelta { response_id: String, delta: String },
    AiTextDone { response_id: String, text: String },
    ResponseDone { tokens: u64 },
    Canceled,
    Closed,
    Error { code: String, message: String },
    Other,
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

pub fn parse(raw: &str) -> Incoming {
    let Ok(event) = serde_json::from_str::<Value>(raw) else { return Incoming::Other };
    let response_id = || text(&event, "response_id");
    match event.get("type").and_then(Value::as_str).unwrap_or_default() {
        "session.created" => Incoming::Created {
            session_id: event.pointer("/session/id").and_then(Value::as_str).unwrap_or_default().to_string(),
        },
        "conversation.item.input_audio_transcription.started" => Incoming::UserStarted,
        "conversation.item.input_audio_transcription.delta" => Incoming::UserPartial(text(&event, "delta")),
        "conversation.item.input_audio_transcription.completed" => Incoming::UserDone(text(&event, "text")),
        "response.output_audio.started" => Incoming::AiAudioStarted {
            response_id: response_id(),
            scripted: text(&event, "tts_type") == "chat_tts_text",
        },
        "response.output_audio.delta" => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(text(&event, "delta"))
                .unwrap_or_default();
            Incoming::AiAudio(bytes.chunks_exact(2).map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0).collect())
        }
        "response.output_audio.done" => Incoming::AiAudioDone { response_id: response_id() },
        "response.output_text.delta" => Incoming::AiTextDelta { response_id: response_id(), delta: text(&event, "delta") },
        "response.output_text.done" => Incoming::AiTextDone { response_id: response_id(), text: text(&event, "text") },
        "response.done" => Incoming::ResponseDone {
            tokens: event.pointer("/response/usage/total_tokens").and_then(Value::as_u64).unwrap_or(0),
        },
        "response.canceled" => Incoming::Canceled,
        "session.closed" => Incoming::Closed,
        "error" => Incoming::Error {
            code: event
                .pointer("/error/code")
                .or_else(|| event.get("status_code"))
                .or_else(|| event.get("code"))
                .map(|code| code.as_str().map_or_else(|| code.to_string(), str::to_string))
                .unwrap_or_default(),
            message: event
                .pointer("/error/message")
                .or_else(|| event.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("豆包实时语音出错")
                .to_string(),
        },
        _ => Incoming::Other,
    }
}

/// 开会话；`resume` 是上一次的会话 id，断线重连时带上，服务端接着前 20 轮聊
pub fn session_create(instructions: &str, voice: &str, resume: Option<&str>) -> String {
    let mut session = json!({
        "model": MODEL,
        "instructions": instructions,
        "audio": {
            "input": { "format": { "type": "pcm", "rate": INPUT_RATE } },
            "output": { "format": { "type": "pcm_s16le", "rate": OUTPUT_RATE }, "voice": voice },
        },
    });
    if let Some(id) = resume.filter(|id| !id.is_empty()) {
        session["id"] = json!(id);
    }
    json!({ "type": "session.create", "session": session }).to_string()
}

/// 一包麦克风声音：浮点 → int16 小端 → Base64
pub fn append(samples: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(samples.len() * 2);
    for sample in samples {
        bytes.extend_from_slice(&((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    json!({ "type": "input_audio_buffer.append", "audio": base64::engine::general_purpose::STANDARD.encode(bytes) }).to_string()
}

/// 让 AI 原样说出这段话（开场白）
pub fn say(text: &str) -> String {
    json!({ "type": "speech_text_buffer.commit", "text": text }).to_string()
}

/// 用户这句说完了，AI 马上接话
pub fn commit() -> String {
    json!({ "type": "input_audio_buffer.commit" }).to_string()
}

/// 用户插话：停掉 AI 正在说的
pub fn cancel() -> String {
    json!({ "type": "response.cancel" }).to_string()
}

pub fn close() -> String {
    json!({ "type": "session.close" }).to_string()
}

/// 一期对谈的固定信息
pub struct Brief<'a> {
    pub bot: &'a str,
    /// 嘉宾（就是用户）怎么称呼；空 = 不点名
    pub guest: &'a str,
    pub show: &'a str,
    /// 播客的一句话定位，可以为空
    pub about: &'a str,
    pub topic: &'a str,
    /// 风格预设的提示词（用户可改）
    pub style: &'a str,
}

/// 嘉宾称呼：音轨名是「主持人」「嘉宾」这类默认标签时不当人名用，改用播客的第一位主播，再没有就不点名
pub fn guest_name(track: &str, hosts: &[String]) -> String {
    let track = track.trim();
    let generic = track.is_empty()
        || ["主持人", "嘉宾", "人声", "主播"].contains(&track)
        || track.starts_with("音轨")
        || track.starts_with("人声 ");
    if !generic {
        return track.to_string();
    }
    hosts.iter().map(|host| host.trim()).find(|host| !host.is_empty()).unwrap_or_default().to_string()
}

/// 系统提示：身份 + 本期 + 风格 + 播客对谈的硬规则。风格只改语气，硬规则保证「一次一问、把时间留给嘉宾」
pub fn instructions(brief: &Brief) -> String {
    let show = if brief.show.trim().is_empty() { String::new() } else { format!("播客《{}》的", brief.show.trim()) };
    let guest = if brief.guest.trim().is_empty() { "一位嘉宾".to_string() } else { format!("嘉宾「{}」", brief.guest.trim()) };
    let about = if brief.about.trim().is_empty() { String::new() } else { format!("节目定位：{}\n", brief.about.trim()) };
    format!(
        "你是{show}主持人「{bot}」，正在和{guest}录一期播客。{about}本期主题：{topic}。\n\n\
         风格：{style}\n\n\
         对谈规则：\n\
         - 用口语化的中文，像真实的播客主持人一样自然地说话。\n\
         - 每次只说一两句话、只问一个问题，把大部分时间留给嘉宾。\n\
         - 先接住嘉宾刚说的内容（复述要点、追问细节、要例子），再推进；一个点聊透了就换个角度或进入下一个话题。\n\
         - 不长篇说教，不列清单，不说「作为 AI」。\n\
         - 这期节目会聊一到两个小时，节奏从容，适时小结和过渡；嘉宾说要结束时，做一个简短的总结并感谢收听。",
        bot = brief.bot.trim(),
        topic = brief.topic.trim(),
        style = brief.style.trim(),
    )
}

/// 开场白：AI 第一句话，原样说出来
pub fn opening(brief: &Brief) -> String {
    let show = if brief.show.trim().is_empty() { "本期节目".to_string() } else { format!("《{}》", brief.show.trim()) };
    let guest = brief.guest.trim();
    // 主题可能是几句背景：开场只念第一句
    let topic = brief.topic.trim().split(['。', '\n', '！', '？']).next().unwrap_or_default().trim();
    let (invite, greet) = if guest.is_empty() {
        ("一位嘉宾".to_string(), "先请你跟大家打个招呼".to_string())
    } else {
        (guest.to_string(), format!("{guest}，先跟大家打个招呼"))
    };
    format!(
        "大家好，欢迎收听{show}，我是{bot}。今天我们请到了{invite}，一起聊聊{topic}。{greet}，简单介绍一下自己吧？",
        bot = brief.bot.trim(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_events_seen_on_the_wire() {
        assert_eq!(
            parse(r#"{"type":"session.created","event_id":"event_1","session":{"id":"abc"}}"#),
            Incoming::Created { session_id: "abc".into() }
        );
        assert_eq!(
            parse(r#"{"type":"conversation.item.input_audio_transcription.completed","text":"你好","item_id":"1"}"#),
            Incoming::UserDone("你好".into())
        );
        assert_eq!(
            parse(r#"{"type":"response.output_audio.started","response_id":"r1","tts_type":"chat_tts_text"}"#),
            Incoming::AiAudioStarted { response_id: "r1".into(), scripted: true }
        );
        assert_eq!(
            parse(r#"{"type":"response.done","response":{"usage":{"total_tokens":119}}}"#),
            Incoming::ResponseDone { tokens: 119 }
        );
        // 两个采样：0 与 -32768
        assert_eq!(parse(r#"{"type":"response.output_audio.delta","delta":"AAAAgA=="}"#), Incoming::AiAudio(vec![0.0, -1.0]));
        assert_eq!(parse("not json"), Incoming::Other);
    }

    #[test]
    fn session_create_carries_voice_and_resume_id() {
        let fresh: Value = serde_json::from_str(&session_create("提示", "zh_female_vv_uranus_bigtts", None)).unwrap();
        assert_eq!(fresh.pointer("/session/audio/output/voice").unwrap(), "zh_female_vv_uranus_bigtts");
        assert!(fresh.pointer("/session/id").is_none());
        let resumed: Value = serde_json::from_str(&session_create("提示", "v", Some("s1"))).unwrap();
        assert_eq!(resumed.pointer("/session/id").unwrap(), "s1");
    }

    #[test]
    fn brief_fills_prompt_and_opening() {
        let brief = Brief { bot: "小泊", guest: "乔木", show: "", about: "", topic: "个人品牌。想聊聊怎么开始", style: "温和" };
        let prompt = instructions(&brief);
        assert!(prompt.contains("主持人「小泊」") && prompt.contains("嘉宾「乔木」") && prompt.contains("本期主题：个人品牌"));
        assert_eq!(
            opening(&brief),
            "大家好，欢迎收听本期节目，我是小泊。今天我们请到了乔木，一起聊聊个人品牌。乔木，先跟大家打个招呼，简单介绍一下自己吧？"
        );
        let anonymous = Brief { guest: "", show: "AI 时代", ..brief };
        assert!(opening(&anonymous).contains("今天我们请到了一位嘉宾") && opening(&anonymous).contains("《AI 时代》"));
        assert!(instructions(&anonymous).contains("正在和一位嘉宾录"));
    }

    #[test]
    fn generic_track_labels_are_not_names() {
        let hosts = vec!["乔木".to_string()];
        assert_eq!(guest_name("主持人", &hosts), "乔木");
        assert_eq!(guest_name("音轨 2", &[]), "");
        assert_eq!(guest_name("向阳", &hosts), "向阳");
    }
}
