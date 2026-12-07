/**
 * [INPUT]: 依赖 tokio::net::UnixListener / UnixStream、podbay_cli_protocol 帧协议、libc::getpeereid 同用户校验与 router::dispatch
 * [OUTPUT]: 导出 SocketServer（Unix 域套接字监听、连接数限流、hello 握手、空闲超时、客户端断开取消与按 inode 安全清理）
 * [POS]: 泊声桌面端 CLI 传输层，参照 Rockshot 的 CLISocketListener + CLIConnection。目录 0700、套接字 0600，仅接受本机同 UID 连接
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use podbay_cli_protocol::{
    APP_BUNDLE_ID, CliError, ErrorCode, HelloRequest, HelloResponse, MAX_FRAME_BYTES,
    MAX_SOCKET_PATH_BYTES, PROTOCOL_MAJOR, PROTOCOL_VERSION, WireRequest, WireResponse,
    encode_frame, parse_protocol_version,
};
use serde_json::json;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::watch;

use super::router;

const MAX_CONNECTIONS: usize = 8;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub struct SocketServer {
    path: PathBuf,
    bound_inode: Option<u64>,
    shutdown: watch::Sender<bool>,
}

impl SocketServer {
    pub fn start(app: AppHandle, path: PathBuf, manages_dir: bool) -> anyhow::Result<Self> {
        anyhow::ensure!(
            path.as_os_str().len() <= MAX_SOCKET_PATH_BYTES,
            "套接字路径超过 {MAX_SOCKET_PATH_BYTES} 字节：{}",
            path.display()
        );
        let dir = path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("套接字路径缺少父目录"))?;
        prepare_directory(dir, manages_dir)?;
        remove_stale_socket(&path)?;

        let std_listener = std::os::unix::net::UnixListener::bind(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        std_listener.set_nonblocking(true)?;
        let bound_inode = std::fs::symlink_metadata(&path).ok().map(|m| m.ino());

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let active = Arc::new(AtomicUsize::new(0));
        let path_for_log = path.clone();

        tauri::async_runtime::spawn(async move {
            let Ok(listener) = UnixListener::from_std(std_listener) else {
                eprintln!("[cli] 无法注册异步监听：{}", path_for_log.display());
                return;
            };
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, _)) => {
                                let app = app.clone();
                                let active = active.clone();
                                tokio::spawn(async move {
                                    handle_connection(app, stream, active).await;
                                });
                            }
                            Err(err) => {
                                eprintln!("[cli] accept 失败: {err}");
                                tokio::time::sleep(Duration::from_millis(50)).await;
                            }
                        }
                    }
                }
            }
        });

        Ok(Self {
            path,
            bound_inode,
            shutdown: shutdown_tx,
        })
    }

    pub fn stop(&mut self) {
        let _ = self.shutdown.send(true);
        if let Some(expected_ino) = self.bound_inode.take()
            && let Ok(meta) = std::fs::symlink_metadata(&self.path)
            && meta.ino() == expected_ino
        {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

impl Drop for SocketServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn prepare_directory(dir: &Path, manages_dir: bool) -> anyhow::Result<()> {
    if manages_dir {
        std::fs::create_dir_all(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        return Ok(());
    }
    let meta = std::fs::metadata(dir)?;
    anyhow::ensure!(meta.is_dir(), "PODBAY_SOCKET 父路径不是目录");
    let uid = unsafe { libc::geteuid() };
    anyhow::ensure!(meta.uid() == uid, "PODBAY_SOCKET 父目录不属于当前用户");
    Ok(())
}

fn remove_stale_socket(path: &Path) -> anyhow::Result<()> {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Ok(());
    };
    use std::os::unix::fs::FileTypeExt;
    anyhow::ensure!(
        meta.file_type().is_socket(),
        "路径已存在非套接字文件，拒绝删除：{}",
        path.display()
    );
    // 尝试连接：若能连上说明已有活着的实例在服务，不抢占
    if std::os::unix::net::UnixStream::connect(path).is_ok() {
        anyhow::bail!("已有泊声实例正在监听 {}", path.display());
    }
    std::fs::remove_file(path)?;
    Ok(())
}

fn same_user_peer(stream: &UnixStream) -> bool {
    let mut euid: libc::uid_t = 0;
    let mut egid: libc::gid_t = 0;
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut euid, &mut egid) };
    if rc != 0 {
        return false;
    }
    euid == unsafe { libc::geteuid() }
}

async fn read_frame_async(stream: &mut UnixStream) -> std::io::Result<Option<Vec<u8>>> {
    let mut header = [0u8; 4];
    match stream.read_exact(&mut header).await {
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(err) => return Err(err),
    }
    let len = u32::from_be_bytes(header) as usize;
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("invalid frame length: {len}"),
        ));
    }
    let mut payload = vec![0u8; len];
    stream.read_exact(&mut payload).await?;
    Ok(Some(payload))
}

async fn write_response(stream: &mut UnixStream, response: &WireResponse) -> std::io::Result<()> {
    let frame = encode_frame(response)?;
    stream.write_all(&frame).await?;
    stream.flush().await
}

struct ConnGuard(Arc<AtomicUsize>);

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

async fn handle_connection(app: AppHandle, mut stream: UnixStream, active: Arc<AtomicUsize>) {
    if !same_user_peer(&stream) {
        return;
    }

    let prev = active.fetch_add(1, Ordering::AcqRel);
    let _guard = ConnGuard(active);
    if prev >= MAX_CONNECTIONS {
        let _ = write_response(
            &mut stream,
            &WireResponse::err(
                0,
                CliError::with_hint(
                    ErrorCode::Busy,
                    "当前命令行并发连接过多",
                    "请稍后重试，或等待其他 podbay 命令完成",
                ),
            ),
        )
        .await;
        return;
    }

    // 1. 首帧必须是 hello 握手
    let hello_raw = match tokio::time::timeout(HANDSHAKE_TIMEOUT, read_frame_async(&mut stream)).await
    {
        Ok(Ok(Some(bytes))) => bytes,
        _ => return,
    };
    let hello_req: WireRequest = match serde_json::from_slice(&hello_raw) {
        Ok(req) => req,
        Err(_) => {
            let _ = write_response(
                &mut stream,
                &WireResponse::err(0, CliError::new(ErrorCode::InvalidArguments, "无法解析握手请求")),
            )
            .await;
            return;
        }
    };
    if hello_req.method != "hello" {
        let _ = write_response(
            &mut stream,
            &WireResponse::err(
                hello_req.id,
                CliError::new(ErrorCode::InvalidArguments, "连接首条请求必须为 hello"),
            ),
        )
        .await;
        return;
    }
    let hello: HelloRequest = match serde_json::from_value(hello_req.params) {
        Ok(h) => h,
        Err(_) => {
            let _ = write_response(
                &mut stream,
                &WireResponse::err(
                    hello_req.id,
                    CliError::new(ErrorCode::InvalidArguments, "hello 参数格式无效"),
                ),
            )
            .await;
            return;
        }
    };
    match parse_protocol_version(&hello.protocol_version) {
        Some((major, _)) if major == PROTOCOL_MAJOR => {}
        _ => {
            let _ = write_response(
                &mut stream,
                &WireResponse::err(
                    hello_req.id,
                    CliError::with_hint(
                        ErrorCode::VersionMismatch,
                        format!(
                            "协议版本不兼容：客户端 {}，泊声 {}",
                            hello.protocol_version, PROTOCOL_VERSION
                        ),
                        "请在泊声「设置 › 命令行」重新安装命令链接，或更新泊声",
                    ),
                ),
            )
            .await;
            return;
        }
    }
    let hello_resp = HelloResponse {
        protocol_version: PROTOCOL_VERSION.into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        bundle_id: APP_BUNDLE_ID.into(),
        pid: std::process::id(),
    };
    if write_response(&mut stream, &WireResponse::ok(hello_req.id, json!(hello_resp)))
        .await
        .is_err()
    {
        return;
    }

    // 2. 串行请求循环（空闲 60s 关闭；执行中的长任务不计空闲超时）
    loop {
        let raw = match tokio::time::timeout(IDLE_TIMEOUT, read_frame_async(&mut stream)).await {
            Ok(Ok(Some(bytes))) => bytes,
            Ok(Ok(None)) => break,
            Ok(Err(_)) | Err(_) => break,
        };
        let req: WireRequest = match serde_json::from_slice(&raw) {
            Ok(req) => req,
            Err(_) => {
                let _ = write_response(
                    &mut stream,
                    &WireResponse::err(
                        0,
                        CliError::new(ErrorCode::InvalidArguments, "请求 JSON 格式无效"),
                    ),
                )
                .await;
                continue;
            }
        };
        let response = router::dispatch(&app, req).await;
        if write_response(&mut stream, &response).await.is_err() {
            break;
        }
    }
}
