//! [INPUT]: 依赖 settings 的 AgentConnection / AgentModel；依赖 tokio 子进程与 tempfile 临时工作目录；依赖 managed 免装 Node 的适配器
//! [OUTPUT]: 导出 PRESETS、detect_all、prepare、probe、connect、chat
//! [POS]: 本机 AI 助手（ACP 协议：Claude Code、Codex、Gemini CLI、Kimi 等）的唯一客户端，照 Capwise `local_agents.rs` 移植。
//!        每次对话起一个子进程：initialize → session/new（尽量进 plan 模式）→ 选模型 → session/prompt，只收本会话的文字。
//!        不给文件与终端能力，权限请求一律拒绝；进程组随对象销毁一起结束。连接列表存在 Settings.agents，由 ai_commands 读写
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
mod managed;

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

pub use crate::settings::{AgentConnection, AgentModel};

mod tr {
    pub const NOT_FOUND: &str = "这台电脑上没找到这个助手";
    pub const INVALID_COMMAND: &str = "助手的启动命令无效";
    pub const LAUNCH_FAILED: &str = "无法启动助手，请检查安装和启动命令";
    pub const PROTOCOL_ERROR: &str = "助手返回了不支持的 ACP 响应，请检查适配器版本";
    pub const DISCONNECTED: &str = "助手在完成请求前断开了连接";
    pub const LOGIN_REQUIRED: &str = "请先在这个助手的命令行里登录，再重新连接";
    pub const TIMEOUT: &str = "助手响应超时，请重试";
    pub const CANCELLED: &str = "助手取消了这次请求";
    pub const EMPTY_REPLY: &str = "助手没有返回文字";
    pub const MODEL_MISSING: &str = "助手里没有这个模型了，请在设置里重新选";
    pub const AGENT_FAILED: &str = "助手调用模型失败";
    pub const PREPARE_FAILED: &str = "无法准备助手，请检查网络后重试";
}

pub struct AgentPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub commands: &'static [&'static str],
    pub args: &'static [&'static str],
}

pub const PRESETS: &[AgentPreset] = &[
    AgentPreset {
        id: "claude",
        name: "Claude Code",
        commands: &["claude-agent-acp"],
        args: &[],
    },
    AgentPreset {
        id: "codex",
        name: "Codex",
        commands: &["codex-acp"],
        args: &[],
    },
    AgentPreset {
        id: "gemini",
        name: "Gemini CLI",
        commands: &["gemini"],
        args: &["--acp", "--approval-mode", "plan"],
    },
    AgentPreset {
        id: "opencode",
        name: "OpenCode",
        commands: &["opencode"],
        args: &["acp"],
    },
    AgentPreset {
        id: "qwen",
        name: "Qwen Code",
        commands: &["qwen"],
        args: &["--acp", "--approval-mode", "plan"],
    },
    AgentPreset {
        id: "kimi",
        name: "Kimi CLI",
        commands: &["kimi", "kimi-cli"],
        args: &["acp"],
    },
    AgentPreset {
        id: "cursor",
        name: "Cursor",
        commands: &["cursor-agent"],
        args: &["acp"],
    },
    AgentPreset {
        id: "cline",
        name: "Cline",
        commands: &["cline"],
        args: &["--acp"],
    },
    AgentPreset {
        id: "auggie",
        name: "Auggie",
        commands: &["auggie"],
        args: &["--acp"],
    },
    AgentPreset {
        id: "grok",
        name: "Grok",
        commands: &["grok"],
        args: &["--no-auto-update", "agent", "stdio"],
    },
    AgentPreset {
        id: "hermes",
        name: "Hermes",
        commands: &["hermes"],
        args: &["acp"],
    },
    AgentPreset {
        id: "openclaw",
        name: "OpenClaw",
        commands: &["openclaw"],
        args: &["acp"],
    },
];

fn search_paths() -> Vec<PathBuf> {
    let mut paths: Vec<_> = std::env::var_os("PATH")
        .map(|v| std::env::split_paths(&v).collect())
        .unwrap_or_default();
    paths.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        paths.extend(
            [
                ".local/bin",
                ".bun/bin",
                ".npm-global/bin",
                ".volta/bin",
                ".local/share/mise/shims",
                ".local/share/pnpm",
                "Library/pnpm",
                ".opencode/bin",
                ".kimi-code/bin",
                ".grok/bin",
                ".cargo/bin",
            ]
            .map(|p| home.join(p)),
        );
        let nvm = std::env::var_os("NVM_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".nvm"));
        let fnm = std::env::var_os("FNM_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("Library/Application Support/fnm"));
        for (versions, bin) in [
            (nvm.join("versions/node"), "bin"),
            (fnm.join("node-versions"), "installation/bin"),
            (
                home.join(".local/share/fnm/node-versions"),
                "installation/bin",
            ),
        ] {
            paths.extend(node_version_paths(&versions, bin));
        }
    }
    paths.extend(
        ["PNPM_HOME", "FNM_MULTISHELL_PATH"]
            .into_iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from),
    );
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| p.is_absolute() && seen.insert(p.clone()));
    paths
}

fn node_version_paths(directory: &Path, bin: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut versions: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let version = entry.file_name().to_str()?.strip_prefix('v')?.to_owned();
            let mut components = version.split('.');
            let version = [
                components.next()?.parse::<u32>().ok()?,
                components.next()?.parse().ok()?,
                components.next()?.parse().ok()?,
            ];
            Some((version, entry.path().join(bin)))
        })
        .collect();
    versions.sort_unstable_by_key(|(version, _)| std::cmp::Reverse(*version));
    versions.into_iter().map(|(_, path)| path).collect()
}

fn executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

impl AgentPreset {
    fn connection(&self, command: PathBuf) -> AgentConnection {
        AgentConnection {
            id: self.id.into(),
            name: self.name.into(),
            command: command.to_string_lossy().into_owned(),
            args: self.args.iter().map(|v| (*v).to_owned()).collect(),
            models: vec![],
            model: String::new(),
        }
    }

    pub fn can_prepare(&self) -> bool {
        managed::available(self)
    }
}

fn detect_in(preset: &AgentPreset, paths: &[PathBuf], data_dir: &Path) -> Option<AgentConnection> {
    paths
        .iter()
        .flat_map(|path| {
            preset
                .commands
                .iter()
                .map(move |command| path.join(command))
        })
        .find(|path| executable(path))
        .map(|path| preset.connection(path))
        .or_else(|| managed::cached(preset, data_dir))
}


/// 在这台电脑上找各家助手（PATH、Homebrew、nvm 等常见位置，以及泊声自己装的适配器）
pub fn detect_all(data_dir: &Path) -> Vec<AgentConnection> {
    let paths = search_paths();
    PRESETS.iter().filter_map(|preset| detect_in(preset, &paths, data_dir)).collect()
}

/// 找不到就为 Claude Code / Codex 自动装一份适配器（自带 Node，不碰系统环境）
pub async fn prepare(id: &str, data_dir: &Path) -> Result<AgentConnection, String> {
    let preset = PRESETS.iter().find(|preset| preset.id == id).ok_or_else(|| tr::NOT_FOUND.to_owned())?;
    if let Some(connection) = detect_in(preset, &search_paths(), data_dir) {
        return Ok(connection);
    }
    managed::install(preset, data_dir).await
}

#[derive(Debug)]
enum AcpRequestError {
    LoginRequired,
    Other(String),
}

impl From<&str> for AcpRequestError {
    fn from(message: &str) -> Self {
        Self::Other(message.into())
    }
}

impl From<String> for AcpRequestError {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

impl From<AcpRequestError> for String {
    fn from(error: AcpRequestError) -> Self {
        match error {
            AcpRequestError::LoginRequired => tr::LOGIN_REQUIRED.into(),
            AcpRequestError::Other(message) => message,
        }
    }
}

struct AcpProcess {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    workspace: tempfile::TempDir,
    next_id: u64,
    session: String,
    response: String,
    model_config: Option<String>,
}

impl Drop for AcpProcess {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.child.id() {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
        let _ = self.child.start_kill();
    }
}

impl AcpProcess {
    fn launch(connection: &AgentConnection) -> Result<Self, String> {
        let command_path = Path::new(&connection.command);
        if !command_path.is_absolute()
            || !executable(command_path)
            || connection.args.len() > 64
            || connection
                .args
                .iter()
                .any(|a| a.len() > 4096 || a.contains('\0'))
        {
            return Err(tr::INVALID_COMMAND.into());
        }
        let workspace =
            tempfile::tempdir().map_err(|_| tr::LAUNCH_FAILED.to_owned())?;
        let mut command = Command::new(command_path);
        command
            .args(&connection.args)
            .current_dir(workspace.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Ok(paths) = std::env::join_paths(
            command_path
                .parent()
                .map(Path::to_path_buf)
                .into_iter()
                .chain(search_paths()),
        ) {
            command.env("PATH", paths);
        }
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command
            .spawn()
            .map_err(|_| tr::LAUNCH_FAILED.to_owned())?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| tr::LAUNCH_FAILED.to_owned())?;
        let output = BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| tr::LAUNCH_FAILED.to_owned())?,
        );
        Ok(Self {
            child,
            input,
            output,
            workspace,
            next_id: 0,
            session: String::new(),
            response: String::new(),
            model_config: None,
        })
    }

    async fn write(&mut self, value: Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(&value)
            .map_err(|_| tr::PROTOCOL_ERROR.to_owned())?;
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| tr::DISCONNECTED.to_owned())?;
        self.input
            .flush()
            .await
            .map_err(|_| tr::DISCONNECTED.to_owned())
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, AcpRequestError> {
        self.next_id += 1;
        let id = self.next_id;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        let mut packet_count = 0;
        loop {
            let mut line = Vec::new();
            let count = (&mut self.output)
                .take(2_097_153)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| tr::DISCONNECTED.to_owned())?;
            if count == 0 {
                return Err(tr::DISCONNECTED.into());
            }
            packet_count += 1;
            if count > 2_097_152 || packet_count > 20_000 {
                return Err(tr::PROTOCOL_ERROR.into());
            }
            let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if let Some(method) = message.get("method").and_then(Value::as_str) {
                if let Some(request_id) = message.get("id") {
                    if method == "session/request_permission" {
                        self.write(json!({"jsonrpc":"2.0","id":request_id,"result":{"outcome":{"outcome":"cancelled"}}})).await?;
                    } else {
                        self.write(json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Unsupported client operation"}})).await?;
                    }
                } else if method == "session/update" {
                    let params = &message["params"];
                    if params["sessionId"].as_str() == Some(self.session.as_str())
                        && params["update"]["sessionUpdate"] == "agent_message_chunk"
                        && params["update"]["content"]["type"] == "text"
                        && let Some(text) = params["update"]["content"]["text"].as_str()
                    {
                        if self.response.len() + text.len() > 262_144 {
                            return Err(tr::PROTOCOL_ERROR.into());
                        }
                        self.response.push_str(text);
                    }
                }
                continue;
            }
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                return Err(if error["code"] == -32000 || error["code"] == -32001 {
                    AcpRequestError::LoginRequired
                } else {
                    tr::PROTOCOL_ERROR.into()
                });
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| tr::PROTOCOL_ERROR.into());
        }
    }

    async fn initialize(
        &mut self,
        connection: &AgentConnection,
        allow_browser_login: bool,
    ) -> Result<Vec<AgentModel>, String> {
        let initialized = self.request("initialize", json!({"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false},"clientInfo":{"name":"podbay","title":"泊声","version":"0.1.0"}})).await?;
        if initialized["protocolVersion"] != 1 {
            return Err(tr::PROTOCOL_ERROR.into());
        }
        if connection.id == "grok" {
            let cached = initialized["authMethods"]
                .as_array()
                .is_some_and(|methods| methods.iter().any(|m| m["id"] == "cached_token"));
            if cached {
                self.request(
                    "authenticate",
                    json!({"methodId":"cached_token","_meta":{"headless":true}}),
                )
                .await?;
            }
        }
        let request = json!({"cwd":self.workspace.path(),"mcpServers":[]});
        let session = match self.request("session/new", request.clone()).await {
            Err(AcpRequestError::LoginRequired)
                if allow_browser_login
                    && connection.id == "codex"
                    && initialized["authMethods"]
                        .as_array()
                        .is_some_and(|methods| {
                            methods.iter().any(|method| {
                                method["id"] == "chat-gpt"
                                    && method["type"].as_str().is_none_or(|kind| kind == "agent")
                            })
                        }) =>
            {
                self.request("authenticate", json!({"methodId":"chat-gpt"}))
                    .await?;
                self.request("session/new", request).await?
            }
            result => result?,
        };
        self.session = session["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| tr::PROTOCOL_ERROR.to_owned())?
            .into();
        if session["modes"]["availableModes"]
            .as_array()
            .is_some_and(|modes| modes.iter().any(|m| m["id"] == "plan"))
        {
            self.request(
                "session/set_mode",
                json!({"sessionId":self.session,"modeId":"plan"}),
            )
            .await?;
        }
        let (config, models) = models_from_session(&session);
        self.model_config = config;
        Ok(models)
    }
}

fn models_from_session(session: &Value) -> (Option<String>, Vec<AgentModel>) {
    if let Some(config) = session["configOptions"].as_array().and_then(|options| {
        options
            .iter()
            .find(|option| option["category"] == "model" || option["id"] == "model")
    }) {
        let options = config["options"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|v| {
                v["options"]
                    .as_array()
                    .map(|group| group.iter().collect::<Vec<_>>())
                    .unwrap_or_else(|| vec![v])
            });
        let models = options
            .filter_map(|v| {
                Some(AgentModel {
                    id: v["value"].as_str()?.into(),
                    name: v["name"].as_str().or_else(|| v["value"].as_str())?.into(),
                })
            })
            .take(1024)
            .collect();
        (config["id"].as_str().map(str::to_owned), models)
    } else {
        (
            None,
            session["models"]["availableModels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| {
                    Some(AgentModel {
                        id: v["modelId"].as_str()?.into(),
                        name: v["name"].as_str().or_else(|| v["modelId"].as_str())?.into(),
                    })
                })
                .take(1024)
                .collect(),
        )
    }
}

/// 只读模型、不弹浏览器登录：自动连接用
pub async fn probe(connection: &AgentConnection) -> Result<Vec<AgentModel>, String> {
    probe_with_login(connection, false).await
}

pub async fn connect(connection: &AgentConnection) -> Result<Vec<AgentModel>, String> {
    probe_with_login(connection, connection.id == "codex").await
}

async fn probe_with_login(
    connection: &AgentConnection,
    allow_browser_login: bool,
) -> Result<Vec<AgentModel>, String> {
    let duration = if allow_browser_login { 300 } else { 35 };
    tokio::time::timeout(Duration::from_secs(duration), async {
        let mut process = AcpProcess::launch(connection)?;
        process.initialize(connection, allow_browser_login).await
    })
    .await
    .map_err(|_| tr::TIMEOUT.to_owned())?
}

pub async fn chat(
    connection: &AgentConnection,
    model: &str,
    system: &str,
    user: &str,
) -> Result<String, String> {
    tokio::time::timeout(Duration::from_secs(180), async {
        let mut process = AcpProcess::launch(connection)?;
        let models = process.initialize(connection, false).await?;
        if !model.is_empty() {
            if !models.iter().any(|m| m.id == model) { return Err(tr::MODEL_MISSING.to_owned()); }
            if let Some(config) = &process.model_config {
                process.request("session/set_config_option", json!({"sessionId":process.session,"configId":config,"value":model})).await?;
            } else {
                process.request("session/set_model", json!({"sessionId":process.session,"modelId":model})).await?;
            }
        }
        let result = process.request("session/prompt", json!({"sessionId":process.session,"prompt":[{"type":"text","text":format!("{system}\n\n{user}") }]})).await?;
        if result["stopReason"] == "cancelled" { return Err(tr::CANCELLED.into()); }
        let reply = clean_reply(&process.response).map_err(|detail| {
            if model.is_empty() { format!("{}：{detail}", tr::AGENT_FAILED) } else { format!("{}（模型 {model}）：{detail}。可以在 设置 › AI 里给这个助手换个模型，或选「助手默认模型」", tr::AGENT_FAILED) }
        })?;
        if reply.is_empty() { return Err(tr::EMPTY_REPLY.into()); }
        Ok(reply)
    }).await.map_err(|_| tr::TIMEOUT.to_owned())?
}

/// 助手把模型报错当普通文字回过来（如 Codex 的 `{"type":"error",…}`），还会夹带「Warning: …」提示行。
/// 去掉提示行；正文里出现错误 JSON 就当失败，取出它的 message
pub fn clean_reply(text: &str) -> Result<String, String> {
    if let Some(start) = text.find(r#"{"type":"error""#) {
        let tail = &text[start..];
        let end = tail.rfind('}').map_or(tail.len(), |end| end + 1);
        let message = serde_json::from_str::<Value>(&tail[..end])
            .ok()
            .and_then(|value| value["error"]["message"].as_str().or_else(|| value["message"].as_str()).map(str::to_string))
            .unwrap_or_else(|| tail.chars().take(200).collect());
        return Err(message);
    }
    let kept: Vec<&str> = text.lines().skip_while(|line| line.trim_start().starts_with("Warning:") || line.trim().is_empty()).collect();
    Ok(kept.join("\n").trim().to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn agent_errors_in_reply_text_become_failures() {
        let text = "Warning: Model metadata for `gpt-6.2-sol` not found.\n\n{\"type\":\"error\",\"status\":400,\"error\":{\"type\":\"invalid_request_error\",\"message\":\"The 'gpt-6.2-sol' model is not supported\"}}";
        assert_eq!(super::clean_reply(text).unwrap_err(), "The 'gpt-6.2-sol' model is not supported");
        assert_eq!(super::clean_reply("Warning: x\n\n大家好").unwrap(), "大家好");
        assert_eq!(super::clean_reply("正文\nWarning: 保留").unwrap(), "正文\nWarning: 保留");
    }

    use super::*;
    #[cfg(unix)]
    fn mock_agent(body: &str) -> (tempfile::TempDir, AgentConnection) {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("agent.py");
        std::fs::write(&script, body).unwrap();
        let connection = AgentConnection {
            id: "test".into(),
            name: "Test agent".into(),
            command: "/usr/bin/python3".into(),
            args: vec![script.to_string_lossy().into_owned()],
            models: vec![],
            model: String::new(),
        };
        (dir, connection)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn acp_roundtrip_negotiates_models_denies_tools_and_collects_only_own_session() {
        let (_dir, connection) = mock_agent(
            r#"
import json,sys
for line in sys.stdin:
    m=json.loads(line); method=m.get('method'); p=m.get('params',{}); result={}
    if method=='initialize':
        assert not p['clientCapabilities']['terminal']
        assert not p['clientCapabilities']['fs']['writeTextFile']
        result={'protocolVersion':1}
    elif method=='session/new':
        assert p['mcpServers']==[]
        result={'sessionId':'s','configOptions':[{'id':'model','category':'model','options':[{'value':'a','name':'A'}]}]}
    elif method=='session/set_config_option':
        assert p['value']=='a'
    elif method=='session/prompt':
        print(json.dumps({'jsonrpc':'2.0','id':'permission','method':'session/request_permission','params':{}}),flush=True)
        answer=json.loads(sys.stdin.readline())
        assert answer['result']['outcome']['outcome']=='cancelled'
        print(json.dumps({'jsonrpc':'2.0','id':'file','method':'fs/read_text_file','params':{}}),flush=True)
        answer=json.loads(sys.stdin.readline())
        assert answer['error']['code']==-32601
        for session,text in [('wrong','ignore'),('s','hello'),('s',' world')]:
            print(json.dumps({'method':'session/update','params':{'sessionId':session,'update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':text}}}}),flush=True)
        result={'stopReason':'end_turn'}
    print(json.dumps({'jsonrpc':'2.0','id':m['id'],'result':result}),flush=True)
"#,
        );
        assert_eq!(probe(&connection).await.unwrap()[0].id, "a");
        assert_eq!(
            chat(&connection, "a", "system", "user").await.unwrap(),
            "hello world"
        );
        assert!(
            chat(&connection, "missing", "system", "user")
                .await
                .is_err()
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_browser_login_is_only_attempted_during_explicit_connection() {
        let (_dir, mut connection) = mock_agent(
            r#"
import json,sys
authenticated=False
for line in sys.stdin:
    m=json.loads(line)
    method=m['method']
    reply={'jsonrpc':'2.0','id':m['id']}
    if method=='initialize':
        reply['result']={'protocolVersion':1,'authMethods':[{'id':'chat-gpt','type':'agent'}]}
    elif method=='session/new':
        if authenticated:
            reply['result']={'sessionId':'s'}
        else:
            reply['error']={'code':-32000,'message':'Authentication required'}
    elif method=='authenticate':
        assert m['params']['methodId']=='chat-gpt'
        authenticated=True
        reply['result']={}
    print(json.dumps(reply),flush=True)
"#,
        );
        connection.id = "codex".into();
        assert!(probe(&connection).await.is_err());
        assert!(connect(&connection).await.unwrap().is_empty());
    }

    #[test]
    fn node_paths_rank_newer_major_versions_first() {
        let dir = tempfile::tempdir().unwrap();
        for version in ["v9.2.0", "v22.1.0", "v24.1.2", "v24.1.10", "cache"] {
            std::fs::create_dir(dir.path().join(version)).unwrap();
        }
        assert_eq!(
            node_version_paths(dir.path(), "bin"),
            ["v24.1.10", "v24.1.2", "v22.1.0", "v9.2.0"]
                .map(|version| dir.path().join(version).join("bin"))
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dropping_acp_session_stops_owned_child() {
        let (_dir, connection) = mock_agent("import time; time.sleep(60)");
        let process = AcpProcess::launch(&connection).unwrap();
        let pid = process.child.id().unwrap() as i32;
        drop(process);
        for _ in 0..50 {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("ACP child survived cancellation");
    }

    /// PODBAY_TEST_AGENT=codex [PODBAY_TEST_MODEL=…] cargo test installed_adapter_chat -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn installed_adapter_chat() {
        let id = std::env::var("PODBAY_TEST_AGENT").unwrap();
        let model = std::env::var("PODBAY_TEST_MODEL").unwrap_or_default();
        let preset = PRESETS.iter().find(|p| p.id == id).unwrap();
        let agent = detect_in(preset, &search_paths(), Path::new("/nonexistent")).expect("adapter must be installed");
        let models = probe(&agent).await.unwrap();
        eprintln!("models: {:?}", models.iter().map(|m| &m.id).collect::<Vec<_>>());
        match chat(&agent, &model, "只回复“连接成功”。", "ping").await {
            Ok(reply) => eprintln!("reply: {reply}"),
            Err(error) => eprintln!("error: {error}"),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn installed_adapter_probe() {
        let id = std::env::var("PODBAY_TEST_AGENT").unwrap();
        let preset = PRESETS.iter().find(|p| p.id == id).unwrap();
        let agent = detect_in(preset, &search_paths(), Path::new("/nonexistent")).expect("adapter must be installed");
        let models = probe(&agent).await.unwrap();
        eprintln!("ACP probe {}: {} models", agent.name, models.len());
    }

    #[test]
    fn reads_grouped_config_models_and_legacy_models() {
        let (config, models) = models_from_session(
            &json!({"configOptions":[{"id":"pick-model","category":"model","options":[{"group":"A","options":[{"value":"a","name":"Model A"}]},{"value":"b","name":"Model B"}]}]}),
        );
        assert_eq!(config.as_deref(), Some("pick-model"));
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["a", "b"]
        );
        let (_, models) = models_from_session(
            &json!({"models":{"availableModels":[{"modelId":"legacy","name":"Legacy"}]}}),
        );
        assert_eq!(models[0].id, "legacy");
    }
}
