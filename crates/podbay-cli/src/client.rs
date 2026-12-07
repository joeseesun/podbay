/**
 * [INPUT]: 依赖 podbay_cli_protocol 帧读写与路径约定；依赖 std::os::unix::net::UnixStream；依赖 macOS `open -g -a` 后台拉起应用
 * [OUTPUT]: 导出 AppLocation、locate_app、ClientOptions、CliClient（connect_no_launch / connect_or_launch / call）
 * [POS]: podbay-cli 的传输与宿主定位层，对应 Rockshot 的 AppLocator + AppLauncher + CLIClient
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::io::ErrorKind;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use podbay_cli_protocol::{
    APP_BUNDLE_NAME, APP_PATH_ENV_KEY, CliError, ErrorCode, HelloRequest, HelloResponse,
    LAUNCHED_BY_CLI_ARG, PROTOCOL_VERSION, SOCKET_ENV_KEY, WireRequest, WireResponse, read_frame,
    resolve_socket_path, write_frame,
};
use serde_json::{Value, json};

const POLL_INTERVAL: Duration = Duration::from_millis(100);
const RUNNING_GRACE: Duration = Duration::from_secs(3);

#[derive(Clone, Debug)]
pub struct AppLocation {
    pub app_path: Option<PathBuf>,
    pub socket_path: PathBuf,
    pub is_debug: bool,
    pub embedded: bool,
}

/// 定位泊声桌面端 `.app` 与套接字：
/// 1. 若当前二进制位于 `*.app/Contents/Helpers/podbay`（沿软链接解析），永远绑定它所属的 `.app`
/// 2. 否则按 `PODBAY_APP_PATH` → `/Applications/泊声.app` → `~/Applications/泊声.app` 查找
pub fn locate_app() -> AppLocation {
    let is_debug = cfg!(debug_assertions);
    let (socket_path, _) = resolve_socket_path(is_debug);

    if let Ok(exe) = std::env::current_exe()
        && let Ok(canon) = std::fs::canonicalize(&exe)
        && let Some(bundle) = app_bundle_from_helper(&canon)
    {
        return AppLocation {
            app_path: Some(bundle),
            socket_path,
            is_debug,
            embedded: true,
        };
    }

    let mut candidates = Vec::new();
    if let Ok(env_path) = std::env::var(APP_PATH_ENV_KEY) {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    candidates.push(PathBuf::from("/Applications").join(APP_BUNDLE_NAME));
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("Applications").join(APP_BUNDLE_NAME));
    }

    let app_path = candidates.into_iter().find(|p| p.is_dir());
    AppLocation {
        app_path,
        socket_path,
        is_debug,
        embedded: false,
    }
}

fn app_bundle_from_helper(helper: &Path) -> Option<PathBuf> {
    let helpers_dir = helper.parent()?;
    if helpers_dir.file_name().and_then(|s| s.to_str()) != Some("Helpers") {
        return None;
    }
    let contents = helpers_dir.parent()?;
    if contents.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return None;
    }
    let bundle = contents.parent()?;
    if bundle.extension().and_then(|s| s.to_str()) == Some("app") {
        return Some(bundle.to_path_buf());
    }
    None
}

#[derive(Clone, Debug)]
pub struct ClientOptions {
    pub timeout: Duration,
    pub launch_timeout: Duration,
    pub no_launch: bool,
}

pub struct CliClient {
    stream: UnixStream,
    next_id: u64,
    pub hello: HelloResponse,
}

impl CliClient {
    /// 只连接已在运行的泊声，绝不拉起应用（供 doctor / version 使用）
    pub fn connect_no_launch(
        location: &AppLocation,
        timeout: Duration,
    ) -> Result<Self, CliError> {
        Self::connect_once(&location.socket_path, timeout)
    }

    /// 连接泊声；若未运行且未设 `--no-launch`，在后台拉起并等待套接字就绪
    pub fn connect_or_launch(
        location: &AppLocation,
        opts: &ClientOptions,
    ) -> Result<Self, CliError> {
        match Self::connect_once(&location.socket_path, opts.timeout) {
            Ok(client) => return Ok(client),
            Err(err) if err.code == ErrorCode::AppUnavailable => {}
            Err(err) => return Err(err),
        }

        if is_podbay_running(location) {
            if let Some(client) = poll_connect(&location.socket_path, RUNNING_GRACE, opts.timeout)? {
                return Ok(client);
            }
            return Err(CliError::with_hint(
                ErrorCode::Disabled,
                "泊声正在运行，但未开启命令行服务",
                "请在泊声「设置 › 命令行」打开命令行访问，或运行 podbay doctor 排查",
            ));
        }

        if opts.no_launch {
            return Err(CliError::with_hint(
                ErrorCode::AppUnavailable,
                "泊声未运行",
                "请先打开「泊声」应用，或去掉 --no-launch 让命令行自动在后台拉起",
            ));
        }

        let app_path = location.app_path.as_ref().ok_or_else(|| {
            CliError::with_hint(
                ErrorCode::AppUnavailable,
                "未找到「泊声.app」",
                "请把泊声安装到 /Applications/泊声.app，或设置环境变量 PODBAY_APP_PATH",
            )
        })?;

        launch_background(app_path)?;

        if let Some(client) =
            poll_connect(&location.socket_path, opts.launch_timeout, opts.timeout)?
        {
            return Ok(client);
        }

        Err(CliError::with_hint(
            ErrorCode::LaunchTimeout,
            format!("泊声在 {} 秒内未就绪", opts.launch_timeout.as_secs()),
            "请确认泊声「设置 › 命令行」已开启，或加大 --launch-timeout 重试",
        ))
    }

    fn connect_once(socket_path: &Path, timeout: Duration) -> Result<Self, CliError> {
        let stream = UnixStream::connect(socket_path).map_err(|err| match err.kind() {
            ErrorKind::NotFound | ErrorKind::ConnectionRefused => CliError::with_hint(
                ErrorCode::AppUnavailable,
                format!("无法连接泊声套接字：{}", socket_path.display()),
                "请打开「泊声」应用，或运行 podbay doctor 检查状态",
            ),
            _ => CliError::new(
                ErrorCode::AppUnavailable,
                format!("连接泊声套接字失败：{err}"),
            ),
        })?;
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

        let mut client = Self {
            stream,
            next_id: 1,
            hello: HelloResponse {
                protocol_version: String::new(),
                app_version: String::new(),
                bundle_id: String::new(),
                pid: 0,
            },
        };
        let hello_val = client.call(
            "hello",
            json!(HelloRequest {
                protocol_version: PROTOCOL_VERSION.into(),
                client_version: env!("CARGO_PKG_VERSION").into(),
            }),
        )?;
        client.hello = serde_json::from_value(hello_val).map_err(|err| {
            CliError::new(ErrorCode::Internal, format!("握手响应格式异常：{err}"))
        })?;
        Ok(client)
    }

    pub fn set_timeout(&self, timeout: Duration) {
        let _ = self.stream.set_read_timeout(Some(timeout));
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, CliError> {
        let id = self.next_id;
        self.next_id += 1;
        let req = WireRequest {
            id,
            method: method.to_string(),
            params,
        };
        write_frame(&mut self.stream, &req).map_err(|err| {
            CliError::new(ErrorCode::AppUnavailable, format!("发送请求失败：{err}"))
        })?;
        let raw = read_frame(&mut self.stream).map_err(|err| {
            if matches!(err.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) {
                CliError::with_hint(
                    ErrorCode::AppUnavailable,
                    format!("等待 {method} 响应超时"),
                    "长任务可通过 --timeout 增大超时秒数",
                )
            } else {
                CliError::new(ErrorCode::AppUnavailable, format!("读取响应失败：{err}"))
            }
        })?;
        let resp: WireResponse = serde_json::from_slice(&raw)
            .map_err(|err| CliError::new(ErrorCode::Internal, format!("响应解析失败：{err}")))?;
        if let Some(error) = resp.error {
            return Err(error);
        }
        Ok(resp.result.unwrap_or(Value::Null))
    }
}

fn poll_connect(
    socket_path: &Path,
    wait_for: Duration,
    req_timeout: Duration,
) -> Result<Option<CliClient>, CliError> {
    let deadline = Instant::now() + wait_for;
    while Instant::now() < deadline {
        std::thread::sleep(POLL_INTERVAL);
        match CliClient::connect_once(socket_path, req_timeout) {
            Ok(client) => return Ok(Some(client)),
            Err(err) if err.code == ErrorCode::AppUnavailable => continue,
            Err(err) => return Err(err),
        }
    }
    Ok(None)
}

fn is_podbay_running(location: &AppLocation) -> bool {
    let pattern = if location.is_debug {
        "target/debug/podbay"
    } else {
        "泊声.app/Contents/MacOS/podbay"
    };
    Command::new("pgrep")
        .args(["-f", pattern])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn launch_background(app_path: &Path) -> Result<(), CliError> {
    let mut cmd = Command::new("/usr/bin/open");
    cmd.args(["-g", "-a"]).arg(app_path);
    if let Ok(sock) = std::env::var(SOCKET_ENV_KEY)
        && !sock.trim().is_empty()
    {
        cmd.args(["--env", &format!("{SOCKET_ENV_KEY}={sock}")]);
    }
    cmd.args(["--args", LAUNCHED_BY_CLI_ARG]);
    let status = cmd.status().map_err(|err| {
        CliError::new(
            ErrorCode::AppUnavailable,
            format!("无法启动 {}：{err}", app_path.display()),
        )
    })?;
    if !status.success() {
        return Err(CliError::new(
            ErrorCode::AppUnavailable,
            format!("启动 {} 失败（退出码 {:?}）", app_path.display(), status.code()),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_app_bundle_from_embedded_helper_path() {
        let p = Path::new("/Applications/泊声.app/Contents/Helpers/podbay");
        assert_eq!(
            app_bundle_from_helper(p),
            Some(PathBuf::from("/Applications/泊声.app"))
        );
        let dev = Path::new("/tmp/target/debug/podbay-cli");
        assert_eq!(app_bundle_from_helper(dev), None);
    }
}
