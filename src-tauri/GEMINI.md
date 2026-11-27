# src-tauri/
> L2 | Parent: /GEMINI.md

Member list
src/main.rs: Tauri 应用入口与全量 IPC 命令注册表（聚合 commands 与 record_commands）
src/commands.rs: 项目管理、音频导入（触发拍手对齐）、ASR 转写（串音剔除 + 口头指令处理）、声音美化、导出、模型与提词 IPC 命令
src/record_commands.rs: 录制台 IPC 命令（设备探测、起停录音与回溯开关、自动设增益试音、崩溃恢复、音效垫、拍手手动对齐）
src/clap_align.rs: 双系统多轨拍手互相关自动对齐桥接层（读前 3 分钟、处理早开机副轨的全局时间轴右移）
src/player.rs: cpal 实时音频输出流，集成 WSOLA 倍速不变调播放与 30 fps 立体声峰值电平推送
src/recorder.rs: cpal 多轨同步录音器，支持试音零写盘、60 秒回溯缓冲写入、连续削波自动降 3 dB、每 2 秒 fsync 上报安全时长与 macOS 防休眠；写入线程按停止标志带超时退出，不依赖 cpal 释放音频流
src/retro.rs: 试音监听期间每轨 60 秒内存环形缓冲，按音源拓扑校验并提取多轨等长尾巴
src/soundcheck.rs: 4 秒试音质量分析、自动设增益建议（suggest_gain / apply_suggestion）、连续削波守卫（ClipGuard）与试音回放
src/media.rs: FFmpeg 音视频解码导入、双声道拆分、多 USB 麦克风时钟漂移自动校准落盘与两遍 EBU R128 母带导出
src/follower.rs: 后台 Whisper 快速模型流式识别线程，驱动提词器跟读事件；缩短的 audio_ctx 必须对齐到 32 的倍数，否则 ggml Metal 断言会中止整个进程
src/ai.rs: LLM 逐字稿精修并发批次处理与四套播客风格 Show Notes 生成器
src/llm.rs: OpenAI 兼容 Chat Completions 客户端与 JSON 容错解析器
src/models.rs: 转写模型目录（Qwen3-ASR GGUF + Whisper ggml）：扫描本机其他软件已下载的模型原地复用（每个软件独立预算、验文件头、结果缓存一分钟），自动选择时有 Qwen 就优先，下载 Qwen 时顺带装识别程序
src/settings.rs: 本地加密权限 settings.json 持久化
src/state.rs: 全局共享项目缓存、音频内存映射资产池、回溯缓冲 Retro 与能量包络懒刷新协调器
src/store.rs: 节目目录原子读写与列表摘要扫描；默认根目录 ~/Music/泊声，首次启动把旧「乔木播客助手」目录改名迁入
src/tasks.rs: 可取消异步/阻塞后台任务管理器与节流进度事件分发
src/asr/mod.rs: ASR 引擎模块入口（align、doubao、qwen、whisper）
src/asr/whisper.rs: 本地 whisper-rs 逐字时间戳转写器；Builder 负责把识别片段拆成可剪的词（两种本机引擎共用）
src/asr/qwen.rs: 本机 Qwen3-ASR 转写：查找或安装 CrispASR 识别程序（复用 SubCast 等已装的），Qwen 出文字、最快的 Whisper 出逐字时间
src/asr/align.rs: 纯函数逐字对齐：段内最长公共子序列匹配借用参考时间，未匹配的字在锚点间按字数插值
src/asr/doubao.rs: 火山引擎豆包大模型录音文件极速版云端转写器

[PROTOCOL]: Update this header on change, then check GEMINI.md
