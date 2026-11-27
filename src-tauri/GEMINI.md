# src-tauri/
> L2 | Parent: /GEMINI.md

Member list
src/main.rs: Tauri 应用入口与全量 IPC 命令注册表
src/commands.rs: 前端 IPC 命令实现（项目管理、崩溃恢复、单轨控音、试音体检、自定义音效垫、海报 PNG 导出、倍速、多风格文案）
src/player.rs: cpal 实时音频输出流，集成 WSOLA 倍速不变调播放与 30 fps 立体声峰值电平推送
src/recorder.rs: cpal 多轨同步录音器，支持试音零写盘、定时头同步防丢档、macOS 防休眠、音效垫事件记录与 4 秒试音分析回放
src/media.rs: FFmpeg 音视频解码导入、双声道拆分、多 USB 麦克风时钟漂移自动校准落盘与两遍 EBU R128 母带导出
src/follower.rs: 后台 Whisper 快速模型流式识别线程，驱动提词器跟读事件；缩短的 audio_ctx 必须对齐到 32 的倍数，否则 ggml Metal 断言会中止整个进程
src/ai.rs: LLM 逐字稿精修并发批次处理与四套播客风格 Show Notes 生成器
src/llm.rs: OpenAI 兼容 Chat Completions 客户端与 JSON 容错解析器
src/models.rs: Whisper GGML 模型目录探测、自动优先级解析与断点安全下载器
src/settings.rs: 本地加密权限 settings.json 持久化
src/state.rs: 全局共享项目缓存、音频内存映射资产池与能量包络懒刷新协调器
src/store.rs: 节目目录原子读写与列表摘要扫描；默认根目录 ~/Music/泊声，首次启动把旧「乔木播客助手」目录改名迁入
src/tasks.rs: 可取消异步/阻塞后台任务管理器与节流进度事件分发
src/asr/mod.rs: ASR 引擎模块入口
src/asr/whisper.rs: 本地 whisper-rs 逐字时间戳转写器
src/asr/doubao.rs: 火山引擎豆包大模型录音文件极速版云端转写器

[PROTOCOL]: Update this header on change, then check GEMINI.md
