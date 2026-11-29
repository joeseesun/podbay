/**
 * [INPUT]: 依赖 crate::settings::AgentConnection；依赖 crate::agents::{AcpProcess, chat, chat_candidates, connect, detect_in, models_from_session, node_version_paths, probe, search_paths}
 * [OUTPUT]: 无导出；覆盖 ACP 握手/权限拒绝/模型提取、多候选同进程重试切换、Codex 登录边界与本地实装适配器调试单测
 * [POS]: src-tauri/src/agents/mod.rs 的配套单元测试模块
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use serde_json::json;

use super::*;

#[test]
fn agent_errors_in_reply_text_become_failures() {
    let text = "Warning: Model metadata for `gpt-6.2-sol` not found.\n\n{\"type\":\"error\",\"status\":400,\"error\":{\"type\":\"invalid_request_error\",\"message\":\"The 'gpt-6.2-sol' model is not supported\"}}";
    assert_eq!(
        clean_reply(text).unwrap_err(),
        "The 'gpt-6.2-sol' model is not supported"
    );
    assert_eq!(clean_reply("Warning: x\n\n大家好").unwrap(), "大家好");
    assert_eq!(clean_reply("正文\nWarning: 保留").unwrap(), "正文\nWarning: 保留");
}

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
async fn chat_candidates_switches_past_five_rejected_models_in_single_process() {
    let (_dir, connection) = mock_agent(
        r#"
import json,os,sys
init_count=0
sess_idx=0
cur_model=''
models=['m0','m1','m2','m3','m4','m5','m6']
for line in sys.stdin:
    m=json.loads(line); method=m.get('method'); p=m.get('params',{}); result={}
    if method=='initialize':
        init_count += 1
        assert init_count == 1
        result={'protocolVersion':1}
    elif method=='session/new':
        sess_idx += 1
        cur_model=''
        result={'sessionId':f's{sess_idx}','configOptions':[{'id':'model','category':'model','options':[{'value':x,'name':x} for x in models]}]}
    elif method=='session/set_config_option':
        cur_model=p['value']
    elif method=='session/prompt':
        if cur_model in ('', 'm0', 'm1', 'm2', 'm3', 'm4'):
            msg={'type':'error','error':{'message':f"The '{cur_model or 'm0'}' model is not supported when using Codex with a ChatGPT account."}}
            text=json.dumps(msg)
        else:
            text='ok-from-' + cur_model
        print(json.dumps({'method':'session/update','params':{'sessionId':f's{sess_idx}','update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':text}}}}),flush=True)
        result={'stopReason':'end_turn'}
    print(json.dumps({'jsonrpc':'2.0','id':m['id'],'result':result}),flush=True)
"#,
    );
    let reply = chat_candidates(&connection, &["m0".into()], 12, "sys", "usr")
        .await
        .unwrap();
    assert_eq!(reply.model, "m5");
    assert_eq!(reply.text, "ok-from-m5");
    assert_eq!(reply.models.len(), 7);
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
    let agent = detect_in(preset, &search_paths(), Path::new("/nonexistent"))
        .expect("adapter must be installed");
    let models = probe(&agent).await.unwrap();
    eprintln!(
        "models: {:?}",
        models.iter().map(|m| &m.id).collect::<Vec<_>>()
    );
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
    let agent = detect_in(preset, &search_paths(), Path::new("/nonexistent"))
        .expect("adapter must be installed");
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
