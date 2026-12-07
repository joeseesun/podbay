/**
 * [INPUT]: 依赖 serde / serde_json 编解码线协议；依赖 dirs 计算默认应用支持目录
 * [OUTPUT]: 导出 PROTOCOL_VERSION、WireRequest、WireResponse、CliError、ErrorCode、HelloRequest/HelloResponse、帧读写函数（read_frame / write_frame）与路径/命名常量（socket_path / command_name / LAUNCHED_BY_CLI_ARG）
 * [POS]: 泊声 CLI 客户端（podbay-cli）与桌面宿主（src-tauri/src/cli）共用的唯一协议边界，保证双方帧格式、退出码与套接字路径严格一致
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/* ============================== 协议常量 ============================== */

pub const PROTOCOL_VERSION: &str = "1.0";
pub const PROTOCOL_MAJOR: u32 = 1;
pub const APP_BUNDLE_ID: &str = "ai.qiaomu.podcast";
pub const APP_BUNDLE_NAME: &str = "泊声.app";
pub const LAUNCHED_BY_CLI_ARG: &str = "--launched-by-cli";
pub const SOCKET_ENV_KEY: &str = "PODBAY_SOCKET";
pub const APP_PATH_ENV_KEY: &str = "PODBAY_APP_PATH";

/// 单帧最大字节数（8 MiB，足够容纳长节目的逐字稿与项目详情）
pub const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;
/// macOS sockaddr_un.sun_path 上限为 104 字节（含 NUL）
pub const MAX_SOCKET_PATH_BYTES: usize = 103;

/// 当前编译形态对应的 CLI 命令名：正式版 `podbay`，开发构建 `podbay-debug`
pub const fn command_name(is_debug: bool) -> &'static str {
    if is_debug {
        "podbay-debug"
    } else {
        "podbay"
    }
}

/// 解析协议版本号主/次版本（如 `"1.0"` → `(1, 0)`）
pub fn parse_protocol_version(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor))
}

/* ============================== 套接字路径 ============================== */

/// 计算 Unix 域套接字位置。
/// 优先 `PODBAY_SOCKET`；否则落到 `~/Library/Application Support/ai.qiaomu.podcast/cli/<name>.sock`；
/// 若路径超过 103 字节则回落到临时目录。第二个返回值表示该目录是否归泊声托管（需维护 0700）。
pub fn resolve_socket_path(is_debug: bool) -> (PathBuf, bool) {
    if let Ok(override_path) = std::env::var(SOCKET_ENV_KEY) {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return (PathBuf::from(trimmed), false);
        }
    }
    let file = if is_debug {
        "podbay-debug.sock"
    } else {
        "podbay.sock"
    };
    let primary = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("/tmp"))
        .join(APP_BUNDLE_ID)
        .join("cli")
        .join(file);
    if primary.as_os_str().len() <= MAX_SOCKET_PATH_BYTES {
        return (primary, true);
    }
    let fallback = std::env::temp_dir().join("podbay-cli").join(file);
    (fallback, true)
}

/// CLI 工具软链接的目标路径（`~/.local/bin/podbay` 或 `~/.local/bin/podbay-debug`）
pub fn default_link_path(home: &Path, is_debug: bool) -> PathBuf {
    home.join(".local")
        .join("bin")
        .join(command_name(is_debug))
}

/* ============================== 错误码与退出码 ============================== */

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    Internal,
    InvalidArguments,
    PermissionDenied,
    DependencyMissing,
    TargetNotFound,
    AppUnavailable,
    LaunchTimeout,
    Disabled,
    Busy,
    VersionMismatch,
    UnknownMethod,
    Cancelled,
    NotAuthorized,
}

impl ErrorCode {
    /// 参考 Rockshot 的稳定退出码契约：
    /// 1 内部/任务失败 · 2 参数/目标冲突 · 3 权限或依赖缺失 · 4 目标不存在 · 5 服务不可用/忙/未开 · 6 已取消 · 7 未授权
    pub const fn exit_code(self) -> i32 {
        match self {
            Self::Internal => 1,
            Self::InvalidArguments => 2,
            Self::PermissionDenied | Self::DependencyMissing => 3,
            Self::TargetNotFound => 4,
            Self::AppUnavailable
            | Self::LaunchTimeout
            | Self::Disabled
            | Self::Busy
            | Self::VersionMismatch
            | Self::UnknownMethod => 5,
            Self::Cancelled => 6,
            Self::NotAuthorized => 7,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Internal => "internal",
            Self::InvalidArguments => "invalidArguments",
            Self::PermissionDenied => "permissionDenied",
            Self::DependencyMissing => "dependencyMissing",
            Self::TargetNotFound => "targetNotFound",
            Self::AppUnavailable => "appUnavailable",
            Self::LaunchTimeout => "launchTimeout",
            Self::Disabled => "disabled",
            Self::Busy => "busy",
            Self::VersionMismatch => "versionMismatch",
            Self::UnknownMethod => "unknownMethod",
            Self::Cancelled => "cancelled",
            Self::NotAuthorized => "notAuthorized",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

impl CliError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            hint: None,
        }
    }

    pub fn with_hint(
        code: ErrorCode,
        message: impl Into<String>,
        hint: impl Into<String>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            hint: Some(hint.into()),
        }
    }
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for CliError {}

/* ============================== 线协议信封 ============================== */

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireRequest {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireResponse {
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<CliError>,
}

impl WireResponse {
    pub fn ok(id: u64, result: Value) -> Self {
        Self {
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: u64, error: CliError) -> Self {
        Self {
            id,
            result: None,
            error: Some(error),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloRequest {
    pub protocol_version: String,
    pub client_version: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloResponse {
    pub protocol_version: String,
    pub app_version: String,
    pub bundle_id: String,
    pub pid: u32,
}

/* ============================== 4 字节大端帧编解码 ============================== */

pub fn encode_frame<T: Serialize>(value: &T) -> io::Result<Vec<u8>> {
    let payload = serde_json::to_vec(value)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame exceeds {MAX_FRAME_BYTES} bytes"),
        ));
    }
    let len = (payload.len() as u32).to_be_bytes();
    let mut out = Vec::with_capacity(4 + payload.len());
    out.extend_from_slice(&len);
    out.extend_from_slice(&payload);
    Ok(out)
}

pub fn write_frame<W: Write, T: Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    let frame = encode_frame(value)?;
    writer.write_all(&frame)?;
    writer.flush()
}

pub fn read_frame<R: Read>(reader: &mut R) -> io::Result<Vec<u8>> {
    let mut header = [0u8; 4];
    reader.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header) as usize;
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid frame length: {len}"),
        ));
    }
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    Ok(buf)
}

/* ============================== 单元测试 ============================== */

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn frame_roundtrip_preserves_envelope() {
        let req = WireRequest {
            id: 7,
            method: "system.status".into(),
            params: json!({"verbose": true}),
        };
        let mut buf = Vec::new();
        write_frame(&mut buf, &req).unwrap();
        let mut cursor = io::Cursor::new(buf);
        let raw = read_frame(&mut cursor).unwrap();
        let decoded: WireRequest = serde_json::from_slice(&raw).unwrap();
        assert_eq!(decoded.id, 7);
        assert_eq!(decoded.method, "system.status");
        assert_eq!(decoded.params["verbose"], true);
    }

    #[test]
    fn rejects_zero_or_oversized_frame_length() {
        let mut zero = io::Cursor::new(0u32.to_be_bytes());
        assert!(read_frame(&mut zero).is_err());

        let too_big = ((MAX_FRAME_BYTES as u32) + 1).to_be_bytes();
        let mut big = io::Cursor::new(too_big);
        assert!(read_frame(&mut big).is_err());
    }

    #[test]
    fn parses_protocol_version_strictly() {
        assert_eq!(parse_protocol_version("1.0"), Some((1, 0)));
        assert_eq!(parse_protocol_version("2.15"), Some((2, 15)));
        assert_eq!(parse_protocol_version("1"), None);
        assert_eq!(parse_protocol_version("1.0.0"), None);
        assert_eq!(parse_protocol_version("x.y"), None);
    }

    #[test]
    fn exit_codes_match_contract() {
        assert_eq!(ErrorCode::Internal.exit_code(), 1);
        assert_eq!(ErrorCode::InvalidArguments.exit_code(), 2);
        assert_eq!(ErrorCode::PermissionDenied.exit_code(), 3);
        assert_eq!(ErrorCode::DependencyMissing.exit_code(), 3);
        assert_eq!(ErrorCode::TargetNotFound.exit_code(), 4);
        assert_eq!(ErrorCode::AppUnavailable.exit_code(), 5);
        assert_eq!(ErrorCode::Disabled.exit_code(), 5);
        assert_eq!(ErrorCode::Busy.exit_code(), 5);
        assert_eq!(ErrorCode::Cancelled.exit_code(), 6);
        assert_eq!(ErrorCode::NotAuthorized.exit_code(), 7);
    }

    #[test]
    fn command_name_isolates_debug_from_release() {
        assert_eq!(command_name(false), "podbay");
        assert_eq!(command_name(true), "podbay-debug");
    }
}
