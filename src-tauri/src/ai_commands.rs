/**
 * [INPUT]: 依赖 llm 的服务商目录、discover 与 chat_provider；依赖 asr::cloud 的转写服务目录与 test；依赖 agents 的检测、准备与连接；
 *          依赖 settings 落盘与 AppState.settings
 * [OUTPUT]: 导出 IPC 命令 ai_catalog、discover_models、test_llm、test_asr、detect_agents、auto_connect_agents、connect_agent、prepare_agent、disconnect_agent；
 *           set_agent_model；另导出 auto_connect 供启动时在后台跑一次。助手连接（agents / agentsDisconnected）只由这里的命令写，
 *           save_settings 不覆盖它们，避免设置页的旧快照冲掉后台刚连上的助手
 * [POS]: 设置页「AI」「转写」两个分区的后端。目录是静态数据，地址与 Key 由前端经 save_settings 存；
 *        这里只做需要后端的事：联网取模型列表、测试连接（acp 助手走多候选回退并写回可用模型）、启动本机助手。改助手连接后直接落盘并返回新的 Settings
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
        if matches!(service.protocol, cloud::Protocol::Doubao | cloud::Protocol::DeepSeek) {
            return Err(format!("{} 不提供模型列表", service.name));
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
        let model = if model.is_empty() { connection.model.as_str() } else { model };
        let reply = llm::chat_agent_with_fallback(connection, model, system, user).await?;
        state.remember_agent_model(agent, &reply.model, Some(reply.models));
        if !reply.model.is_empty() && reply.model != model {
            return Ok(format!("已自动切到可用模型 {}：{}", reply.model, reply.text));
        }
        return Ok(reply.text);
    }
    let provider = llm::provider(&id).ok_or("不认识的服务商")?;
    let endpoint = settings.llm_services.endpoint(&id).cloned().unwrap_or_default();
    llm::chat_provider(provider, &endpoint, settings.llm_services.key(&id), system, user, false).await.or_fail()
}

/// 发两秒测试音，返回一句结果（豆包会说明试通的是哪个资源）
#[tauri::command]
pub async fn test_asr(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    let settings = state.settings();
    let service = cloud::service(&id).ok_or("不认识的转写服务")?;
    let endpoint = settings.asr_services.endpoint(&id).cloned().unwrap_or_else(|| Endpoint {
        base_url: service.base_url.into(),
        model: service.models.first().copied().unwrap_or_default().into(),
    });
    cloud::test(service, &endpoint, cloud::key_for(&settings, service)).await.or_fail()
}

/// 这台电脑上能找到的助手（含已连接的）
#[tauri::command]
pub async fn detect_agents(state: State<'_, AppState>) -> CmdResult<Vec<AgentConnection>> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || agents::detect_all(&data_dir)).await.map_err(|error| error.to_string())
}

/// 存一个刚连上的助手：保留用户原来选的模型（还在列表里的话），新连接默认用列表第一个
fn store_connection(state: &AppState, mut connection: AgentConnection, models: Vec<agents::AgentModel>) -> CmdResult<Settings> {
    let mut settings = state.settings();
    if let Some(old) = settings.agents.iter().find(|old| old.id == connection.id) {
        connection.model = old.model.clone();
    }
    connection.update_models(models);
    settings.agents_disconnected.retain(|id| *id != connection.id);
    settings.agents.retain(|old| old.id != connection.id);
    settings.agents.push(connection);
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// 自动连接：本机找得到、还没连接、用户也没断开过的助手，逐个静默连上（不弹浏览器登录，失败就跳过）
pub async fn auto_connect(state: &AppState) -> Settings {
    let data_dir = state.data_dir.clone();
    let detected = tauri::async_runtime::spawn_blocking(move || agents::detect_all(&data_dir)).await.unwrap_or_default();
    let settings = state.settings();
    let pending: Vec<_> = detected
        .into_iter()
        .filter(|agent| !settings.agents_disconnected.contains(&agent.id) && !settings.agents.iter().any(|saved| saved.id == agent.id))
        .collect();
    let mut latest = settings;
    for connection in pending {
        match agents::probe(&connection).await {
            Ok(models) => {
                if let Ok(next) = store_connection(state, connection, models) {
                    latest = next;
                }
            }
            Err(error) => eprintln!("auto connect {} skipped: {error}", connection.id),
        }
    }
    latest
}

#[tauri::command]
pub async fn auto_connect_agents(state: State<'_, AppState>) -> CmdResult<Settings> {
    Ok(auto_connect(&state).await)
}

/// 连接一个已装好的助手：启动它、读模型列表、存下来。Codex 首次连接允许浏览器登录 ChatGPT
#[tauri::command]
pub async fn connect_agent(state: State<'_, AppState>, id: String) -> CmdResult<Settings> {
    let data_dir = state.data_dir.clone();
    let wanted = id.clone();
    let connection = tauri::async_runtime::spawn_blocking(move || agents::detect_all(&data_dir).into_iter().find(|c| c.id == wanted))
        .await
        .map_err(|error| error.to_string())?
        .ok_or("这台电脑上没找到这个助手")?;
    let models = agents::connect(&connection).await?;
    store_connection(&state, connection, models)
}

/// 没装的 Claude Code / Codex：先装适配器再连接
#[tauri::command]
pub async fn prepare_agent(state: State<'_, AppState>, id: String) -> CmdResult<Settings> {
    let connection = agents::prepare(&id, &state.data_dir).await?;
    let models = agents::connect(&connection).await?;
    store_connection(&state, connection, models)
}

/// 给已连接的助手换模型
#[tauri::command]
pub fn set_agent_model(state: State<'_, AppState>, id: String, model: String) -> CmdResult<Settings> {
    let mut settings = state.settings();
    let connection = settings.agents.iter_mut().find(|c| c.id == id).ok_or("这个助手还没连接")?;
    if !model.is_empty() && !connection.models.iter().any(|m| m.id == model) {
        return Err("助手里没有这个模型".into());
    }
    connection.model = model;
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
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
