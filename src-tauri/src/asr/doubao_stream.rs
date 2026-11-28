//! [INPUT]: 依赖 doubao 的 Request、Resource、Failure、Utterance、ResultBody；依赖 tokio-tungstenite 建 WebSocket
//! [OUTPUT]: 导出 recognize（一段 WAV 走流式识别 2.0，返回带逐字时间的句子）与二进制帧工具 packet / decode
//! [POS]: 豆包「流式识别 2.0」（sauc/bigmodel_nostream）。只开通了流式资源的新版 Key 靠它转写录音文件（照 Capwise 移植）。
//!        帧格式：4 字节头（版本 1、头长 1、消息类型、标志、序列化、压缩）+ 可选序列号 + 4 字节长度 + 负载；
//!        先发 JSON 配置，再按 200 毫秒一帧发 WAV，最后一帧带结束标志，等服务端的最终结果帧
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use serde::Deserialize;
use serde_json::json;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error, Message};

use super::doubao::{Failure, Request, Resource, ResultBody, Utterance};

const SAMPLE_RATE: usize = 16_000;
/// 一帧 200 毫秒的 16 位单声道音频
const FRAME_BYTES: usize = SAMPLE_RATE * 2 / 5;
/// 两帧之间至少隔 100 毫秒：约两倍实时，服务端不会判为过快
const FRAME_GAP: Duration = Duration::from_millis(100);
const MAX_REPLY: usize = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20 * 60);

/// 组一帧：版本 1、头长 1（4 字节）；serialization 1 = JSON，0 = 原始字节
pub fn packet(message_type: u8, flags: u8, serialization: u8, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![0x11, message_type << 4 | flags, serialization << 4, 0];
    bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    bytes.extend_from_slice(payload);
    bytes
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Results {
    One(ResultBody),
    Many(Vec<ResultBody>),
}

impl Results {
    fn merge(self) -> ResultBody {
        match self {
            Self::One(result) => result,
            Self::Many(results) => {
                let mut merged = ResultBody::default();
                for result in results {
                    merged.text.push_str(&result.text);
                    merged.utterances.extend(result.utterances);
                }
                merged
            }
        }
    }
}

#[derive(Deserialize)]
struct Reply {
    code: Option<u64>,
    result: Option<Results>,
}

/// 解析服务端一帧：(是否最终帧, 结果)。错误帧（类型 15）与非 0 / 20000000 的 code 都是错误
pub fn decode(bytes: &[u8]) -> Result<(bool, Option<ResultBody>), String> {
    let header = bytes.get(..4).ok_or("帧头不完整")?;
    let mut cursor = usize::from(header[0] & 15) * 4;
    let kind = header[1] >> 4;
    let flags = header[1] & 15;
    let read = |cursor: &mut usize| -> Result<u32, String> {
        let value = bytes.get(*cursor..*cursor + 4).ok_or("帧长度不完整")?;
        *cursor += 4;
        Ok(u32::from_be_bytes(value.try_into().map_err(|_| "帧长度无效")?))
    };
    if kind == 9 && flags & 1 != 0 {
        read(&mut cursor)?;
    }
    let error_code = if kind == 15 { Some(read(&mut cursor)?) } else { None };
    let length = read(&mut cursor)? as usize;
    let payload = bytes.get(cursor..cursor + length).ok_or("帧负载不完整")?;
    if let Some(code) = error_code {
        return Err(format!("{code} {}", String::from_utf8_lossy(payload)));
    }
    if kind != 9 {
        return Ok((false, None));
    }
    if payload.is_empty() {
        return Ok((flags & 2 != 0, None));
    }
    let reply: Reply = serde_json::from_slice(payload).map_err(|_| "读不懂流式识别的返回".to_string())?;
    if let Some(code) = reply.code.filter(|code| !matches!(code, 0 | 20_000_000)) {
        return Err(code.to_string());
    }
    Ok((flags & 2 != 0, reply.result.map(Results::merge)))
}

pub(crate) async fn recognize(request: &Request, resource: Resource, wav: &[u8]) -> Result<Vec<Utterance>, Failure> {
    tokio::time::timeout(TIMEOUT, stream(request, resource, wav))
        .await
        .map_err(|_| Failure::Fatal("豆包流式识别超时".into()))?
}

async fn stream(request: &Request, resource: Resource, wav: &[u8]) -> Result<Vec<Utterance>, Failure> {
    let base = request.base.trim().trim_end_matches('/');
    let (scheme, rest) = base.split_once("://").ok_or_else(|| Failure::Fatal("豆包地址无效".into()))?;
    let ws = if scheme.eq_ignore_ascii_case("https") { "wss" } else { "ws" };
    let mut upgrade = format!("{ws}://{rest}/sauc/bigmodel_nostream")
        .into_client_request()
        .map_err(|_| Failure::Fatal("豆包地址无效".into()))?;
    let request_id = uuid::Uuid::new_v4().to_string();
    for (name, value) in [
        ("x-api-key", request.key.trim()),
        ("x-api-resource-id", resource.id()),
        ("x-api-request-id", request_id.as_str()),
        ("x-api-sequence", "-1"),
    ] {
        let mut value = value.parse::<HeaderValue>().map_err(|_| Failure::Fatal("API Key 含有无效字符".into()))?;
        value.set_sensitive(name == "x-api-key");
        upgrade.headers_mut().insert(name, value);
    }
    let config = WebSocketConfig { max_message_size: Some(MAX_REPLY), max_frame_size: Some(MAX_REPLY), ..Default::default() };
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async_with_config(upgrade, Some(config), true))
        .await
        .map_err(|_| Failure::Retry("连接豆包流式识别超时".into()))?
        .map_err(|error| match error {
            Error::Http(response) => {
                let status = response.status().as_u16();
                let body = response.body().as_ref().map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default();
                if status == 403 && (body.contains("not granted") || body.is_empty()) {
                    Failure::NotGranted
                } else if status == 401 {
                    Failure::Fatal("豆包语音拒绝了这个 API Key".into())
                } else if status == 429 || status >= 500 {
                    Failure::Retry(format!("豆包流式识别暂时不可用（{status}）"))
                } else {
                    Failure::Fatal(format!("豆包流式识别失败（{status} {body}）"))
                }
            }
            _ => Failure::Retry("豆包流式识别握手失败".into()),
        })?;

    let mut options = json!({ "model_name": "bigmodel", "enable_itn": true, "enable_punc": true, "show_utterances": true, "result_type": "full" });
    if !request.context.is_empty() {
        options["corpus"] = json!({ "context": request.context });
    }
    let setup = json!({
        "user": { "uid": "podbay" },
        "audio": { "format": "wav", "codec": "raw", "rate": SAMPLE_RATE, "bits": 16, "channel": 1 },
        "request": options
    });
    let lost = || Failure::Retry("豆包流式识别连接中断".into());
    let mut audio = wav.chunks(FRAME_BYTES).peekable();
    let mut next = Some(packet(1, 0, 1, setup.to_string().as_bytes()));
    let mut last_sent = false;
    let mut latest: Option<ResultBody> = None;
    loop {
        let sent_at = tokio::time::Instant::now();
        if let Some(frame) = next.take() {
            socket.send(Message::Binary(frame)).await.map_err(|_| lost())?;
        }
        let reply = loop {
            match socket.next().await {
                Some(Ok(Message::Binary(data))) => break decode(&data),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => socket.flush().await.map_err(|_| lost())?,
                Some(Ok(Message::Close(_))) | None => return Err(lost()),
                Some(Ok(_)) => continue,
                Some(Err(_)) => return Err(lost()),
            }
        };
        let (final_frame, result) = match reply {
            Ok(reply) => reply,
            Err(code) if code.starts_with("20000003") => return Ok(Vec::new()),
            Err(code) if code.starts_with("45000030") => return Err(Failure::NotGranted),
            Err(code) if code.starts_with("55") => return Err(Failure::Retry(format!("豆包流式识别失败 {code}"))),
            Err(code) => return Err(Failure::Fatal(format!("豆包流式识别失败 {code}"))),
        };
        if result.is_some() {
            latest = result;
        }
        if final_frame && last_sent {
            let _ = socket.close(None).await;
            return Ok(latest.map(|result| result.utterances).unwrap_or_default());
        }
        if let Some(bytes) = audio.next() {
            last_sent = audio.peek().is_none();
            next = Some(packet(2, if last_sent { 2 } else { 0 }, 0, bytes));
            tokio::time::sleep_until(sent_at + FRAME_GAP).await;
        } else if !last_sent {
            return Err(Failure::Fatal("没有可发送的音频".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let frame = packet(9, 2, 1, br#"{"result":{"text":"hi","utterances":[{"text":"hi","start_time":10,"end_time":80,"words":[{"text":"hi","start_time":20,"end_time":70}]}]}}"#);
        let (final_frame, result) = decode(&frame).unwrap();
        assert!(final_frame);
        assert_eq!(result.unwrap().utterances.len(), 1);
        let many = packet(9, 0, 1, br#"{"result":[{"text":"a","utterances":[]},{"text":"b","utterances":[]}]}"#);
        assert_eq!(decode(&many).unwrap().1.unwrap().text, "ab");
        let mut error = vec![0x11, 0xF0, 0x10, 0];
        error.extend_from_slice(&45_000_030u32.to_be_bytes());
        error.extend_from_slice(&2u32.to_be_bytes());
        error.extend_from_slice(b"no");
        assert!(decode(&error).unwrap_err().starts_with("45000030"));
        assert_eq!(&packet(2, 2, 0, b"x")[..4], &[0x11, 0x22, 0, 0]);
    }
}
