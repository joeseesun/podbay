# 安全政策 · Security Policy

## 支持的版本

当前仅对 `main` 分支及最新发布的版本提供安全修复。

## 隐私与本地数据边界

- 泊声 Podbay 默认在本地完成录音、多轨剪辑、DeepFilterNet3 / RNNoise 降噪与本地 Whisper / Qwen3-ASR 转写，原始音频与节目工程文件保存在用户本机数据目录。
- 仅当用户主动配置云端转写或云端大模型 API Key 并触发对应功能时，才会向用户配置的接口发送所需文本或音频片段。
- 应用内「设置 → 关于 → 问题反馈」自动生成的诊断文本**不包含**任何 API Key、Token 或录音内容。

## 漏洞上报

如发现涉及凭据泄露、命令注入、任意文件读写或依赖安全漏洞的问题：

1. **请勿在公开 Issue 中直接披露未修复的利用细节。**
2. 请通过 GitHub 仓库的 **Security → Advisories → Report a vulnerability**（私有漏洞报告）提交，或联系维护者（GitHub `@joeseesun` / X `@vista8`）。
3. 请尽量提供复现步骤、影响范围与环境版本（macOS 版本、泊声版本），我们会在确认后尽快评估并发布修复。
