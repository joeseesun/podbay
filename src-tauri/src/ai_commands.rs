/**
 * [INPUT]: 依赖 llm 的服务商目录、discover 与 chat_provider；依赖 asr::cloud 的转写服务目录与 test；依赖 agents 的检测、准备与连接；
 *          依赖 settings 落盘与 AppState.settings
 * [OUTPUT]: 导出 IPC 命令 ai_catalog、discover_models、test_llm、test_asr、detect_agents、connect_agent、prepare_agent、disconnect_agent
 * [POS]: 设置页「AI」「转写」两个分区的后端。目录是静态数据，地址与 Key 由前端经 save_settings 存；
 *        这里只做需要后端的事：联网取模型列表、测试连接、启动本机助手。改助手连接后直接落盘并返回新的 Settings
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use serde::Serialize;
use tauri::State;

use crate::agents::{self, AgentConnection};
use crate::asr::cloud;
use crate::commands::{CmdResult, OrFail};
use crate::llm::{self, discover};
use crate::settings::{self, Endpoint, Settings};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPresetInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// 没装也能一键「获取并连接」（自带 Node 的适配器）
    pub can_prepare: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCatalog {
    pub llm: &'static [llm::Provider],
    pub asr: &'static [cloud::Service],
    pub agents: Vec<AgentPresetInfo>,
}

#[tauri::command]
pub fn ai_catalog() -> AiCatalog {
    AiCatalog {
        llm: llm::catalog::PROVIDERS,
        asr: cloud::SERVICES,
        agents: agents::PRESETS
            .iter()
            .map(|preset| AgentPresetInfo { id: preset.id, name: preset.name, can_prepare: preset.can_prepare() })
            .collect(),
    }
}

/// 「获取模型列表」。kind 为 "asr" 时地址是 API 前缀（…/v1）
#[tauri::command]
pub async fn discover_models(kind: String, id: String, base_url: String, key: String) -> CmdResult<Vec<discover::DiscoveredModel>> {
    let (protocol, api_base) = if kind == "asr" {
        let service = cloud::service(&id).ok_or("不认识的转写服务")?;
        if service.protocol == cloud::Protocol::Doubao {
            return Err("豆包语音不提供模型列表".into());
        }
        (llm::Protocol::OpenAi, true)
    } else {
        let provider = llm::provider(&id).ok_or("不认识的服务商")?;
        if provider.needs_key() && key.trim().is_empty() {
            return Err("请先填写 API Key，再获取模型".into());
        }
        (provider.protocol, false)
    };
    let url = discover::discovery_url(protocol, &base_url, api_base)?;
    discover::discover(protocol, url, key.trim()).await
}

/// 用已保存的配置跑一次最短对话。id 可以是服务商，也可以是 acp:{助手}:{模型}
#[tauri::command]
pub async fn test_llm(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    let settings = state.settings();
    let (system, user) = ("你是连通性测试。只回复“连接成功”。", "ping");
    if let Some(rest) = id.strip_prefix("acp:") {
        let (agent, model) = rest.split_once(':').unwrap_or((rest, ""));
        let connection = settings.agents.iter().find(|c| c.id == agent).ok_or("这个助手还没连接")?;
        return agents::chat(connection, model, system, user).await;
    }
    let provider = llm::provider(&id).ok_or("不认识的服务商")?;
    let endpoint = settings.llm_services.endpoint(&id).cloned().unwrap_or_default();
    llm::chat_provider(provider, &endpoint, settings.llm_services.key(&id), system, user, false).await.or_fail()
}

/// 发两秒测试音，返回耗时毫秒
#[tauri::command]
pub async fn test_asr(state: State<'_, AppState>, id: String) -> CmdResult<u64> {
    let settings = state.settings();
    let service = cloud::service(&id).ok_or("不认识的转写服务")?;
    let endpoint = settings.asr_services.endpoint(&id).cloned().unwrap_or_else(|| Endpoint {
        base_url: service.base_url.into(),
        model: service.models.first().copied().unwrap_or_default().into(),
    });
    cloud::test(service, &endpoint, settings.asr_services.key(&id)).await.map(|ms| ms as u64).or_fail()
}

/// 这台电脑上能找到的助手（含已连接的）
#[tauri::command]
pub async fn detect_agents(state: State<'_, AppState>) -> CmdResult<Vec<AgentConnection>> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || agents::detect_all(&data_dir)).await.map_err(|error| error.to_string())
}

fn store_connection(state: &AppState, connection: AgentConnection) -> CmdResult<Settings> {
    let mut settings = state.settings();
    settings.agents_disconnected.retain(|id| *id != connection.id);
    settings.agents.retain(|old| old.id != connection.id);
    settings.agents.push(connection);
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// 连接一个已装好的助手：启动它、读模型列表、存下来。Codex 首次连接允许浏览器登录 ChatGPT
#[tauri::command]
pub async fn connect_agent(state: State<'_, AppState>, id: String) -> CmdResult<Settings> {
    let data_dir = state.data_dir.clone();
    let wanted = id.clone();
    let mut connection = tauri::async_runtime::spawn_blocking(move || agents::detect_all(&data_dir).into_iter().find(|c| c.id == wanted))
        .await
        .map_err(|error| error.to_string())?
        .ok_or("这台电脑上没找到这个助手")?;
    connection.models = agents::connect(&connection).await?;
    store_connection(&state, connection)
}

/// 没装的 Claude Code / Codex：先装适配器再连接
#[tauri::command]
pub async fn prepare_agent(state: State<'_, AppState>, id: String) -> CmdResult<Settings> {
    let mut connection = agents::prepare(&id, &state.data_dir).await?;
    connection.models = agents::connect(&connection).await?;
    store_connection(&state, connection)
}

#[tauri::command]
pub fn disconnect_agent(state: State<'_, AppState>, id: String) -> CmdResult<Settings> {
    let mut settings = state.settings();
    settings.agents.retain(|old| old.id != id);
    if !settings.agents_disconnected.contains(&id) {
        settings.agents_disconnected.push(id.clone());
    }
    if settings.llm_default.as_deref().is_some_and(|chosen| chosen.starts_with(&format!("acp:{id}:")) || chosen == format!("acp:{id}")) {
        settings.llm_default = None;
    }
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}
