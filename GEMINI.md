# 泊声 Podbay - 全流程原生桌面播客制作工作台
Tauri 2 + Rust (Edition 2024, cpal, whisper-rs, DeepFilterNet3 0.5.6 via tract, RNNoise) + React 19 + TypeScript 5.9 + Vite 7

<directory>
src/ - React 前端：节目库 + 三台工作台（录制/剪辑/发布）、浅色默认的可换主题设计系统、SubCast 风格设置页（4 个子目录：components, lib, styles, ui——自绘下拉/开关/滑杆原语，不用原生表单控件）
src-tauri/ - Tauri 桌面宿主、IPC 命令、CLI Unix 域套接字服务端、实时录音/播放引擎、ASR 与 LLM 调度层（1 个子目录：src）
crates/podcast-core/ - 纯 Rust 音频核心库：Take/Track/VoiceClip 片段式节目模型、非破坏性时间线、混音与试听模式、闪避、变速不变调、去口水词、内置 DeepFilterNet3 降噪、真峰值限幅与字幕导出
crates/podbay-cli-protocol/ - CLI 与桌面端共用的 4 字节大端 JSON 线协议、错误/退出码与套接字路径约定
crates/podbay-cli/ - 泊声命令行客户端（podbay）：自动 JSON/终端双模输出、后台静默拉起与全流程子命令，打包进 泊声.app/Contents/Helpers/podbay
design/icon/ - 应用图标的源图与再生成脚本（AI 原图 → 数学 squircle 切边 → macOS 1024 规格）
crates/rnnoise/ - 嵌入式 RNNoise C/Rust 绑定，为人声降噪提供零外部依赖能力
docs/ - 命令行工具文档（CLI.md）
skills/ - AI Agent 技能说明书（podbay/SKILL.md）
site/ - 泊声官网（podbay.qiaomu.ai）零依赖静态站点生成器、双语页面与资源包（同步开源至 joeseesun/podbay-site）
</directory>

<config>
README.md - 开源项目主页（中英双语、功能矩阵、构建指南、协议谱系与向阳乔木名片）
LICENSE - GNU AGPL-3.0 开源协议与第三方组件声明
package.json - 前端依赖与 build/build:cli/typecheck/test/test:fast/test:gentle/test:rust:fast/test:rust:gentle 脚本
vitest.config.ts - Vitest 线程池与半核上限防卡顿配置
Cargo.toml - Rust Workspace 成员、发布优化配置与 Clippy 严格规则
app-icon.png - 1024 图标母版，`bun tauri icon app-icon.png -o src-tauri/icons` 由它生成全部尺寸
src-tauri/tauri.conf.json - 产品名「泊声」与 bundle id（ai.qiaomu.podcast，沿用以保住麦克风授权与设置）、窗口布局、macOS 原生标题栏、浅色窗口底色与打包配置
src-tauri/capabilities/default.json - 主窗口权限（含原生标题栏跟随主题的 set-theme）
.claude/launch.json - 浏览器预览用的 Vite 开发服务器（配合 lib/devMock 无后端渲染）
PRODUCT.md - 产品打磨方案：一键成片流水线、声音医生、音乐与节目包装、发布物料、灵性设计与分工验收（功能以它为准，版式以 DESIGN.md 为准）
VOICE.md - 声音专项方案：三层架构（修复/自动化/实时）、诊断与体检分、引擎实测数据、对比交互、评测体系与分工验收（取代 PRODUCT.md §3）
DESIGN.md - 界面设计方案：一个窗口三个台（录制台/剪辑台/发布台）的信息架构、版式、设计系统修订与分工验收
</config>

[PROTOCOL]: Update this header on change, then check GEMINI.md
