# 贡献指南 · Contributing to 泊声 Podbay

欢迎向 **泊声 Podbay** 提交问题反馈、使用建议与代码改进。

## 提交 Issue

- **Bug 反馈**：优先使用 [Bug Report](.github/ISSUE_TEMPLATE/bug_report.yml) 模板，或直接在应用内 **设置 → 关于 → 问题反馈与建议** 填写并点击「生成诊断报告并打开 GitHub Issue」（自动附带不含 API Key 的版本、架构与 FFmpeg 状态）。
- **功能建议**：使用 [Feature Request](.github/ISSUE_TEMPLATE/feature_request.yml) 模板，说明播客制作场景、痛点与期望交互。

## 本地开发环境

### 依赖要求

- macOS（Apple Silicon 或 Intel）
- [Rust](https://rustup.rs/)（支持 Edition 2024）
- [Bun](https://bun.sh/)（或 Node.js + 包管理器）
- Xcode Command Line Tools（用于编译 `whisper-rs` Metal 后端与 Tauri macOS 原生桥接）
- FFmpeg（可直接在应用内 **设置 → 通用 → FFmpeg** 一键托管安装，或通过 `brew install ffmpeg` 安装）

### 常用命令

```bash
# 安装前端依赖
bun install

# 仅前端开发模式（使用 lib/devMock，无需启动 Rust 后端）
bun run dev

# 启动完整 Tauri 桌面开发模式
bun run tauri dev

# 类型检查与前端单测
bun run typecheck
bun run test

# Rust 核心与宿主单测
cargo test --workspace

# 打包 macOS .app
bun run tauri build --bundles app
```

## Pull Request 规范

1. 从 `main` 切出独立分支（如 `feat/cover-presets`、`fix/ffmpeg-probe`），不要直接向 `main` 推送未审核变更。
2. 保持改动聚焦，单文件建议控制在 800 行以内，遵循项目既有代码风格（前端 TypeScript 严格模式，Rust 通过 workspace Clippy 规则）。
3. 如涉及核心逻辑或纯函数，补充对应单测，并确保提交前以下检查全部通过：
   - `bun run typecheck`
   - `bun run test`
   - `cargo test --workspace`
4. 如有新增或重命名源码模块，请同步更新对应目录的 `GEMINI.md` 索引与文件头注释。
5. 本项目采用 **GNU AGPL-3.0** 协议，提交代码即表示同意以相同协议开源贡献内容。
