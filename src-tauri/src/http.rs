/**
 * [INPUT]: 依赖 reqwest 与 std::sync::OnceLock
 * [OUTPUT]: 导出全局复用 HTTP 客户端 client()（默认长连接池）与 no_redirect_client()（禁重定向，供模型发现防 SSRF）
 * [POS]: 后端全部 HTTP 请求的唯一连接池入口（llm、asr、models、ffmpeg_mgr、agents/managed 共用）。
 *        开启 TCP/HTTP2 Keep-Alive 与按主机连接池复用，消除每次调用重建 TLS/证书库与频繁断连
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::sync::OnceLock;
use std::time::Duration;

const USER_AGENT: &str = concat!("Podbay/", env!("CARGO_PKG_VERSION"), " (macOS)");

fn base_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(30))
        .tcp_keepalive_interval(Duration::from_secs(15))
        .tcp_keepalive_retries(3)
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(16)
        .user_agent(USER_AGENT)
}

/// 进程级复用的 HTTP/HTTPS 长连接池客户端
pub fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        base_builder()
            .build()
            .expect("初始化全局 HTTP 连接池失败")
    })
}

/// 禁止重定向的复用客户端（供 llm::discover 防跨站跳转泄露 API Key）
pub fn no_redirect_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        base_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .expect("初始化禁重定向 HTTP 客户端失败")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_same_pooled_client_instance() {
        assert!(std::ptr::eq(client(), client()));
        assert!(std::ptr::eq(no_redirect_client(), no_redirect_client()));
    }
}
