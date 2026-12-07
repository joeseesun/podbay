# podbay 命令行工具

`podbay` 让 AI Agent、终端脚本和创作者无需点击界面，直接通过命令行操控「泊声 Podbay」——管理多档播客与单期节目、导入与拍手对齐音轨、录音、本地/云端转写、声音医生降噪美化、运行一键成片流水线、生成 AI Show Notes / 封面文案，并导出母带音频、字幕与发布包。

工具随应用内嵌在 `泊声.app/Contents/Helpers/podbay`。

## 架构与原理

```mermaid
flowchart LR
    A["终端 / AI Agent"] --> B["podbay (CLI)"]
    B -->|"Unix 套接字 + 4B 大端 JSON 帧"| C["泊声.app CliServer"]
    C --> D["cli::router"]
    D --> E["AppState / commands / pipeline / recorder"]
    E --> F["~/Music/泊声 (节目库与音频资产)"]
```

- **瘦客户端设计**：`podbay` 是极轻的纯 Rust 二进制（无 WebView/模型体积），所有重活与硬件权限（麦克风授权、FFmpeg、本地模型、AI 密钥、运行中的内存 `AppState`）留在泊声桌面端，打开着界面时改动会实时同步到窗口。
- **后台静默拉起**：泊声未运行时，CLI 会自动用 `open -g -a 泊声.app --args --launched-by-cli` 在后台拉起（主窗口保持隐藏，不打断终端），等待套接字就绪；传入 `--no-launch` 可关闭自动拉起。
- **同用户安全边界**：套接字目录权限 `0700`、套接字权限 `0600`，每个连接都会经 `getpeereid` 校验必须属于当前 macOS 用户。

## 安装方式

| 方式 | 说明 |
| --- | --- |
| 首次启动（默认） | 正式版 `泊声.app` 放在 `/Applications` 时，自动软链 `~/.local/bin/podbay`（无需管理员密码） |
| 设置 › 命令行 | 支持一键「安装到 ~/.local/bin」与「卸载命令链接」（卸载只删指向本应用的软链，且不再自动补装） |
| 直接调用 | 始终可直接执行 `/Applications/泊声.app/Contents/Helpers/podbay` |

开发构建（`debug_assertions`）自动使用 `podbay-debug` 命令名与 `podbay-debug.sock` 套接字，与正式安装的 `/Applications/泊声.app` 完全隔离。

## 命令一览

| 命令 | 作用 |
| --- | --- |
| `podbay status` | 查看泊声版本、FFmpeg/ASR/AI 就绪状态、播客与节目数、当前录音与任务数 |
| `podbay doctor` | 检查 CLI 路径、PATH、应用包、套接字连通性与引擎状态；**绝不拉起泊声** |
| `podbay version` | 输出 CLI 与泊声桌面端版本；**绝不拉起泊声**，不可达时以退出码 5 结束 |
| `podbay show list` | 列出全部播客并标注当前播客 |
| `podbay show create <NAME>` | 新建一档播客并设为当前 |
| `podbay show use <SHOW>` | 切换当前播客（支持 ID、精确名或唯一前缀） |
| `podbay show rename <SHOW> <NEW_NAME>` | 重命名播客 |
| `podbay show delete <SHOW> [--trash-episodes]` | 删除播客（默认节目不可删） |
| `podbay project list [--show <SHOW>]` | 列出节目（`ep` 为 `project` 别名） |
| `podbay project info <PROJECT>` | 查看节目详情（时长、音轨、录音、字数、章节、流水线状态） |
| `podbay project create <NAME> [--show <SHOW>]` | 新建一期节目 |
| `podbay project rename <PROJECT> <NEW_NAME>` | 重命名节目 |
| `podbay project move <PROJECT> --show <SHOW>` | 移动节目到另一档播客 |
| `podbay project delete <PROJECT>` | 移入「最近删除」（保留 30 天） |
| `podbay project path <PROJECT>` | 输出节目目录磁盘路径 |
| `podbay import <PROJECT> <FILE>... [--kind voice\|music] [--track ID] [--at SEC] [--split-channels]` | 导入音频/视频素材（多轨人声自动触发拍手互相关对齐） |
| `podbay align <PROJECT>` | 手动执行多轨拍手互相关对齐 |
| `podbay devices` | 列出可用音频输入设备（标出默认/蓝牙/虚拟设备） |
| `podbay record start <PROJECT> [--device NAME] [--name SPEAKER] [--channel N] [--gain DB] [--duration S] [--detach]` | 开始录音（默认附加等待 Ctrl-C 或 `--duration` 后自动保存；`--detach` 后台录） |
| `podbay record stop [--discard]` | 停止当前录音并落盘（或 `--discard` 丢弃） |
| `podbay record status` | 查看当前是否在录音 |
| `podbay transcribe <PROJECT> [--track ID]... [--engine local\|doubao\|...]` | 转写人声、剔除串音、标注口水词与口头指令 |
| `podbay enhance <PROJECT> [--track ID] [--mode isolate\|deep] [--timbre natural\|warm\|clear] [--strength 0..1] [--lufs -16] [--no-denoise] [--deess]` | 运行声音医生降噪、电平骑手、音色与响度对齐 |
| `podbay fillers <PROJECT>` | 重新运行规则口水词标注 |
| `podbay pipeline status\|start\|resume\|rerun\|cancel <PROJECT>` | 查看与操控一键成片流水线（`align → repair → transcribe → trim → package`） |
| `podbay ai review <PROJECT> [--track ID]...` | 运行 AI 逐字稿精修 |
| `podbay ai notes <PROJECT> [--style xiaoyuzhou\|deep\|social\|brief] [-o PATH] [--force]` | 生成 Show Notes（写入节目并可选落盘） |
| `podbay ai cover-copy <PROJECT>` | 提取封面文案候选与高光切片 |
| `podbay export audio <PROJECT> -o PATH [--format mp3\|m4a\|wav\|flac] [--bitrate 192] [--lufs -16] [--no-normalize] [--mono] [--cover PNG] [--force]` | 导出两遍 EBU R128 母带音频（含 ID3 元数据与 1:1 封面） |
| `podbay export transcript <PROJECT> [-o PATH] [--format txt\|md\|srt\|vtt\|chapters] [--force]` | 导出逐字稿/字幕/章节（省略 `-o` 或传 `-` 时直接输出到 stdout） |
| `podbay export bundle <PROJECT> -o DIR [...]` | 一键导出发布包目录 |
| `podbay models list\|download <ID>` | 列出或下载本机转写模型（Qwen3-ASR / Whisper） |

`<PROJECT>` 支持传精确 ID、精确/唯一前缀节目名，或直接传 `latest` 指向最近更新的一期节目。

### 全局选项与环境变量

| 选项 / 环境变量 | 含义 |
| --- | --- |
| `--json` | 即使在终端中也强制输出 JSON（TTY 下缩进美化，非 TTY 下单行紧凑） |
| `--timeout S` | 单次请求超时秒数（常规命令默认 30 秒，导入/转写/美化/流水线/导出等长任务默认 1800 秒） |
| `--launch-timeout S` | 自动后台拉起泊声时的等待超时秒数，默认 15 秒 |
| `--no-launch` | 泊声未运行时直接报错，不自动拉起 |
| `PODBAY_APP_PATH` | 指定泊声 `.app` 路径（开发调试用；内嵌二进制永远绑定自身所属 `.app`） |
| `PODBAY_SOCKET` | 覆盖 Unix 套接字路径（测试或极长用户目录路径时使用） |

### 输出与退出码

- stdout 非终端（管道或 Agent 调用）默认输出 JSON；终端输出简洁可读行。错误一律写到 stderr，JSON 格式为 `{"error":{"code":"...","message":"...","hint":"..."}}`。

| 退出码 | 错误码 | 含义 |
| --- | --- | --- |
| `0` | — | 成功 |
| `1` | `internal` | 内部错误或后台任务失败 |
| `2` | `invalidArguments` | 参数错误、同名歧义，或输出文件已存在且未传 `--force` |
| `3` | `permissionDenied`, `dependencyMissing` | 缺少 FFmpeg、转写模型/密钥、AI 配置或麦克风权限 |
| `4` | `targetNotFound` | 播客、节目、音轨、设备、文件或进行中录音不存在 |
| `5` | `appUnavailable`, `launchTimeout`, `disabled`, `busy`, `versionMismatch`, `unknownMethod` | 泊声未运行/未就绪、命令行已关闭、正在录音/跑流水线或协议不兼容 |
| `6` | `cancelled` | 任务或操作已取消 |
| `7` | `notAuthorized` | 未授权 |

## 典型端到端示例

```bash
# 新建节目 → 导入双人多轨录音（自动拍手对齐）→ 一键成片 → 生成 Show Notes → 导出成片与字幕
podbay project create "EP.42 AI 工作流复盘"
podbay import latest ./host.wav ./guest.wav
podbay pipeline start latest --auto-likely
podbay ai notes latest --style xiaoyuzhou -o ./ep42-notes.md
podbay export audio latest -o ./ep42.mp3 --lufs -16 --cover ./cover.png
podbay export transcript latest --format srt -o ./ep42.srt
```
