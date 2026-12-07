# crates/podbay-cli-protocol/
> L2 | Parent: /GEMINI.md

Member list
Cargo.toml: 极轻协议 crate 依赖（serde / serde_json / dirs），被 podbay-cli 与 src-tauri 共用
src/lib.rs: 4 字节大端长度前缀帧编解码、WireRequest/WireResponse 信封、ErrorCode 与退出码映射、Hello 握手结构、套接字路径与 release/debug 命令名隔离

[PROTOCOL]: Update this header on change, then check GEMINI.md
