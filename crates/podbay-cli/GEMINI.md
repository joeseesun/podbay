# crates/podbay-cli/
> L2 | Parent: /GEMINI.md

Member list
Cargo.toml: 轻量命令行客户端 crate（clap + serde_json + podbay-cli-protocol + libc，无异步运行时和 GUI 依赖）
src/main.rs: 二进制入口、参数解析失败转退出码 2 与 JSON 错误输出
src/cli_args.rs: 全量 clap 子命令与选项定义（status / doctor / version / show / project / import / align / devices / record / transcribe / enhance / fillers / pipeline / ai / export / models）
src/client.rs: 应用包定位（内嵌 Helpers/podbay → PODBAY_APP_PATH → /Applications/泊声.app）、Unix 域套接字连接、hello 握手与后台自动拉起（open -g -a --args --launched-by-cli）
src/commands.rs: 子命令执行分发、附加模式录音信号循环（SIGINT/SIGTERM/SIGHUP 与 --duration）、doctor 零拉起体检与终端格式化输出
src/output.rs: TTY/非 TTY 自动 JSON 切换（std::io::IsTerminal）、pretty/compact JSON 与错误 stderr 输出、时长与体积格式化

[PROTOCOL]: Update this header on change, then check GEMINI.md
