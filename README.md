<div align="center">
  <img src="public/icon.png" alt="泊声 Podbay" width="96" height="96" />
  <h1>泊声 Podbay</h1>
  <p><strong>中文</strong> | <a href="#english">English</a></p>
  <p><strong>全流程原生 macOS 播客制作工作台：录音、转写、文稿式精剪、AI 降噪、精选封面与一键发布包。</strong></p>
  <p>Native macOS podcast production studio: record, transcribe, text-based edit, AI denoise, curated cover studio &amp; one-click publish bundle.</p>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
    <img src="https://img.shields.io/badge/Platform-macOS-black.svg" alt="Platform: macOS" />
    <img src="https://img.shields.io/badge/Stack-Tauri%202%20%2B%20Rust%20%2B%20React%2019-orange.svg" alt="Stack: Tauri 2 + Rust + React 19" />
  </p>
</div>

```bash
git clone https://github.com/joeseesun/podbay.git
cd podbay && bun install && bun run tauri dev
```

---

## 这是什么

**泊声 Podbay** 是一款面向中文创作者与独立播客主的原生 macOS 桌面播客制作工作台。它用「一个窗口、三个台」（**录制台 → 剪辑台 → 发布台**）串联整期播客的制作链路，让你不必在录音软件、转写工具、宿主 DAW、海报工具与标签编辑器之间反复切换。

### 为什么值得用

- **删字即剪声**：基于词级时间轴的非破坏性剪辑引擎，选中口水词、口误重录或冗余段落直接删除，音频自动交叉淡化收拢。
- **开箱即用的声音医生**：内置纯 Rust 推理的 **DeepFilterNet3** 神经降噪（8 MB 模型编译进二进制）与 **RNNoise**，支持同响度「处理后 / 原声 / 去掉的杂音」三模式对比试听与真实响度限幅。
- **一档多期播客管理**：支持多档播客独立管理，每档节目拥有专属封面视觉、期号前缀、术语表、Show Notes 固定尾注与片头/片尾声音标识；侧栏支持右键原生菜单、原地重命名、复制设置与跨播客移动单集。
- **9 种现代播客封面 + 4 套出版级背景纹理 + 一键发布包**：内置 9 套克制高辨识度封面版式 × 8 套配色 × 自定义背景/强调/文字取色 × 纯色 / 背景纹理（流光丝绸、弥散光影、长虹玻璃、印刷纸纹，自动跟随当前配色生成） / 上传本地图片底图，并支持 55px 手机小图实测；导出 MP3/M4A/FLAC 时自动通过 FFmpeg 写入 ID3 元数据与 1:1 封面，还可一键打包音频 + 封面 + Show Notes + 字幕。
- **零门槛 FFmpeg 托管**：自动探测本机 FFmpeg（并可复用已安装的 SubCast 托管目录），缺失或版本过旧时可在设置中一键下载安装与校验。

---

## 核心能力一览

| 阶段 | 核心能力 | 实现方式 |
| --- | --- | --- |
| **节目库** | 多档播客切换、右键原生菜单（新建/设置/重命名/复制/访达显示/删除）、最近删除 30 天恢复、声纹画作品墙 | Tauri 原生菜单 + 本地 JSON 节目库 |
| **录制台** | 多麦自动识别与双声道拆分、无线麦单声道镜像提醒、4 秒试音体检、提词器跟读高亮、访谈提纲自动打章节、10 格音效板（数字键 1–9 / 0） | `cpal` 实时录音 + `podcast-core` 电平与波形 |
| **剪辑台** | 文稿驱动剪辑、口水词与口误重录审阅队列、AI 精修、多轨波形时间线（拆分/裁剪/吸附/补录/拍手对齐）、20 首内置配乐与说话自动闪避 | 本地 Whisper (Metal) / Qwen3-ASR / 云端转写 + 非破坏性时间线 |
| **声音医生** | DeepFilterNet3 神经降噪、RNNoise 轻量降噪、音色预设、统一响度（-16 LUFS）、真峰值限幅、三模式同响度 A/B/Noise 试听 | `deep_filter` (tract) + `cap-rnnoise` + 纯 Rust DSP |
| **发布台** | AI 多风格 Show Notes 生成与时间轴一键同步章节、9 版式封面工作室（1:1 / 3:4 / 16:9）、自定义取色与上传图片底图、MP3/M4A/FLAC 封面嵌入、一键发布包 | Canvas 2D（本地打包开源中文字体）+ FFmpeg 封装 |
| **命令行与 Agent** | 内嵌 `podbay` CLI（自动软链 `~/.local/bin/podbay`）、同用户 Unix 域套接字后台静默拉起、自动 JSON/TTY 双模输出与全流程子命令 | `podbay-cli` + `podbay-cli-protocol` + [CLI 文档](docs/CLI.md) / [Agent Skill](skills/podbay/SKILL.md) |
| **设置与运维** | 浅色「宣纸」/ 深色「碳黑」双主题、全局自定义 Tooltip、FFmpeg 托管体检与一键安装、设置 › 命令行、软件内无密钥诊断反馈（直达 GitHub Issue） | Tauri IPC + 原生标题栏联动 |

---

## 快速开始

### 直接下载安装包（macOS Apple Silicon）

通过 Homebrew 一行安装（自动链接内置 `podbay` CLI 到 `PATH`）：

```bash
brew install --cask joeseesun/tap/podbay
```

或手动下载 DMG：

- 官网直连下载（国内推荐）：https://podbay.qiaomu.ai/download/
- 固定最新 DMG 链接：https://podbay.qiaomu.ai/download/latest/Podbay-mac-apple-silicon.dmg
- GitHub Releases 镜像：https://github.com/joeseesun/podbay/releases/latest

> 安装包已通过 Apple 公证并附带票据。打开 DMG，把「泊声」拖入「应用程序」，再双击启动。

### 前置条件（从源码构建）

- **操作系统**：macOS（Apple Silicon 推荐，开启 `whisper-rs` Metal 加速；亦支持 Intel Mac）
- **工具链**：Rust（Edition 2024）、[Bun](https://bun.sh/)、Xcode Command Line Tools
- **FFmpeg（可选）**：未安装也可启动应用，可在应用内 **设置 → 通用 → FFmpeg** 一键托管安装，或运行 `brew install ffmpeg`

### 从源码运行与构建

```bash
# 1. 克隆仓库并安装前端依赖
git clone https://github.com/joeseesun/podbay.git
cd podbay
bun install

# 2. 启动完整桌面开发模式
bun run tauri dev

# 3. 打包本地 macOS .app
bun run tauri build --bundles app
```

<details>
<summary>仅前端预览、测试与安装到 /Applications</summary>

```bash
# 仅启动前端预览（使用 src/lib/devMock.ts，无需编译 Rust）
bun run dev

# 类型检查与前端单测
bun run typecheck
bun run test

# Rust 工作区单测
cargo test --workspace

# 将构建好的应用复制到「应用程序」目录
ditto target/release/bundle/macos/泊声.app /Applications/泊声.app
```

</details>

---

## 9 种现代封面版式与 4 套背景纹理

发布台内置「封面工作室」，覆盖主流播客频道的现代极简视觉体系，并实时提供 **55px 手机客户端列表小图实测**：

- **9 种版式**：`报刊网格`、`留白中轴`、`现代色带`、`瑞士网格`、`杂志特刊`、`上下分栏`、`画廊画框`、`柔和光晕`、`全幅底图`
- **8 套预设配色 + 自由取色**：温润宣纸 / 极简纯白 / 深空黑曜 / 青瓷留白 / 焦糖暗房 / 杂志丹红 / 克莱因蓝 / 复古墨绿，支持独立自定义背景色、强调色与文字色，自动适配高对比辅助色
- **全版式通用底图与 4 套出版级背景纹理**：支持 `纯色`、`背景纹理`（`流光丝绸` / `弥散光影` / `长虹玻璃` / `印刷纸纹`，自动跟随当前封面配色并结合本期节奏生成独一无二的层次）、`上传本地图片`（含 `0%–85%` 遮罩/纹理柔化滑块）
- **本地打包开源中文字体**：内置 **霞鹜文楷（LXGW WenKai）**、**思源宋体（Noto Serif SC）**、**思源黑体（Noto Sans SC）** 与 **JetBrains Mono**，离线渲染不回退系统默认字体

---

## 项目结构与技术栈

- **桌面宿主**：Tauri 2 + Rust（Edition 2024）、`cpal`、`whisper-rs` (Metal)、`reqwest`、`tokio`
- **前端界面**：React 19 + TypeScript 5.9 + Vite 7 + 纯 CSS 设计令牌（无重型 UI 框架依赖）
- **音频引擎**：纯 Rust 工作区 crate

```text
.
├── src/                      # React 前端：节目库、三台工作台（录制/剪辑/发布）、12 版式封面引擎与设置页
├── src-tauri/                # Tauri 桌面宿主：IPC 命令、录音/播放引擎、ASR/AI 调度、FFmpeg 托管与发布包封装
├── crates/podcast-core/      # 纯 Rust 音频核心：非破坏性时间线、混音、闪避、去口水词、DeepFilterNet3 降噪、限幅与字幕导出
├── crates/rnnoise/           # 嵌入式 RNNoise C/Rust 绑定（零外部运行库依赖）
└── public/                   # 应用图标与静态资源
```

---

## 来源谱系与开源协议边界

本项目主仓库采用 **[GNU AGPL-3.0](LICENSE)** 协议开源。以下组件及内置资源的版权与协议说明如下：

- **核心代码与桌面应用**：以 **GNU AGPL-3.0** 发布（见 [`LICENSE`](LICENSE)）。
- **嵌入式降噪绑定 (`crates/rnnoise`)**：源自 Cap Software 开源实现（保留原有版权声明与协议边界）。
- **神经降噪模型**：集成 [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) `v0.5.6`（纯 Rust `tract` 推理）。
- **内置 20 首背景音乐**：位于 `src-tauri/resources/music/`，各曲目来源、CC0 记录与 SHA-256 校验清单一律记录在 [`src-tauri/resources/music/NOTICE.md`](src-tauri/resources/music/NOTICE.md)。
- **内置开源字体**：LXGW WenKai（OFL）、Noto Serif SC / Noto Sans SC（OFL）、JetBrains Mono（OFL）。

---

## 实测验证

发布前已在本机 macOS 环境实际执行以下验证命令并全部通过：

| 检查项 | 命令 | 实测结果 |
| --- | --- | --- |
| TypeScript 类型检查 | `bun run typecheck` | 通过（0 错误） |
| 前端单元测试 | `bun run test` | 17 个测试文件 / 70 项测试全部通过 |
| 前端生产构建 | `bun run build` | 构建成功 |
| Rust 工作区单元测试 | `cargo test --workspace` | `podcast-core` 89 通过、`podbay` 96 通过（12 项需联网/外部依赖测试默认忽略）、`cap-rnnoise` 3 通过 |
| macOS 应用打包 | `bun run tauri build --bundles app` | 成功产出 `泊声.app` |

---

## 隐私、成本与当前限制

- **隐私边界**：录音文件、工程项目、本地降噪与本地 Whisper / Qwen3-ASR 转写全部在你的电脑本地完成，软件不内置遥测统计。仅当你主动配置并触发云端转写或云端大模型时，相关文本/音频会发送至你自己配置的 API 服务商。
- **使用成本**：软件本身免费开源；使用本地模型零额外费用；配置第三方云端转写 / LLM API 时按服务商计费。
- **当前限制**：
  - 当前以 **macOS 原生桌面体验**为主（依赖 macOS 原生标题栏、CoreAudio/`cpal`、Whisper Metal 加速），Windows / Linux 尚未完成原生适配与测试。
  - 新版本可从官网下载并手动更新。

---

## 反馈与贡献

- 发现 Bug 或有功能建议：欢迎直接在应用内打开 **设置 → 关于 → 问题反馈与建议**，或提交 [GitHub Issue](https://github.com/joeseesun/podbay/issues)。
- 希望参与代码贡献：请先阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`SECURITY.md`](SECURITY.md)。

---

## 关于作者 · 向阳乔木

我是 **向阳乔木（Joe）**，AI 产品构建者、技术写作者与开源工具创作者，专注于 AI 工作流、桌面效率工具与内容创作工具实践。

- 个人主页：[qiaomu.ai](https://qiaomu.ai)
- 博客：[blog.qiaomu.ai](https://blog.qiaomu.ai)
- 乔木推荐导航：[tuijian.qiaomu.ai](https://tuijian.qiaomu.ai/)
- X (Twitter)：[@vista8](https://x.com/vista8)
- GitHub：[@joeseesun](https://github.com/joeseesun)

如果 **泊声 Podbay** 帮你的播客省下了剪辑与做封面的时间，欢迎点一颗 **Star**，也可以关注公众号或请我喝杯咖啡：

<table>
  <tr>
    <td align="center" width="50%">
      <img src="public/wechat-qr.jpg" alt="向阳乔木推荐看 公众号二维码" width="180" /><br />
      <strong>公众号：向阳乔木推荐看</strong><br />
      <sub>AI 工具实践、工作流与开源项目更新</sub>
    </td>
    <td align="center" width="50%">
      <img src="public/reward-qr.png" alt="向阳乔木 赞赏码" width="180" /><br />
      <strong>请乔木喝杯咖啡</strong><br />
      <sub>支持泊声持续迭代与维护</sub>
    </td>
  </tr>
</table>

---

<a name="english"></a>

# English

**Podbay (泊声)** is a native macOS desktop podcast production studio built with **Tauri 2, Rust, and React 19**. It unifies the entire podcast production loop in one window with three dedicated stages: **Record → Edit → Publish**.

## Highlights

- **Text-based Non-Destructive Editing**: Edit audio like editing a document. Delete filler words, stutters, or retakes directly from the word-aligned transcript with automatic crossfades and multi-track timeline control.
- **Built-in Voice Doctor**: Pure-Rust **DeepFilterNet3** neural denoising (`tract`, model embedded) + **RNNoise**, loudness normalization (-16 LUFS), true-peak limiter, and loudness-matched `Processed / Original / Removed Noise` comparison playback.
- **Multi-Show Management**: Organize multiple shows with per-show branding, episode prefixes, glossaries, recurring Show Notes footers, native sidebar right-click menus, inline rename, and cross-show episode moves.
- **Curated Cover Studio & One-Click Publish Bundle**: 9 modern podcast cover layouts × 8 palettes + custom background/accent/text color pickers + Solid / Editorial Background Textures (`Silk Wave`, `Mesh Aura`, `Reeded Glass`, `Fine Paper` adapting dynamically to the selected palette) / Local Photo backgrounds with adjustable scrim, plus real-time 55px mobile thumbnail preview. Automatically embeds 1:1 artwork and ID3 metadata into MP3/M4A/FLAC via FFmpeg and exports a complete release bundle.
- **Managed FFmpeg Diagnostics**: Automatically discovers system or reusable FFmpeg installations and provides one-click managed download/update in Settings.

## Quick Start (macOS)

On Apple Silicon, install via Homebrew (also links the embedded `podbay` CLI):

```bash
brew install --cask joeseesun/tap/podbay
```

Or download the Apple-notarized DMG, open it, then drag Podbay into Applications. [Download Podbay](https://podbay.qiaomu.ai/en/download/)

To build from source, install these prerequisites: macOS, Rust (Edition 2024), [Bun](https://bun.sh/), Xcode Command Line Tools.

```bash
git clone https://github.com/joeseesun/podbay.git
cd podbay
bun install
bun run tauri dev
```

Build a local `.app` bundle:

```bash
bun run tauri build --bundles app
```

## Verified Checks

- `bun run typecheck` — passed
- `bun run test` — 17 test files, 70 tests passed
- `bun run build` — production bundle succeeded
- `cargo test --workspace` — `podcast-core` (89 passed), `podbay` (96 passed, 12 network/integration ignored), `cap-rnnoise` (3 passed)

## Privacy & Limitations

- Local-first by default: recordings, projects, denoising, and local Whisper/Qwen3-ASR transcription stay on your Mac with no built-in telemetry. Cloud ASR/LLM APIs are called only when you explicitly configure and invoke them.
- Currently targets **macOS**; Windows and Linux are not yet officially supported.

## License

Licensed under **GNU AGPL-3.0**. See [`LICENSE`](LICENSE) and [`src-tauri/resources/music/NOTICE.md`](src-tauri/resources/music/NOTICE.md) for third-party component and bundled audio provenance.
