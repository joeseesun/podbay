# src-tauri/
> L2 | Parent: /GEMINI.md

Member list
src/main.rs: Tauri 应用入口与全量 IPC 命令注册表
src/commands.rs: 前端 IPC 命令实现（项目管理、崩溃恢复、单轨控音、试音体检、自定义音效垫、海报 PNG 导出、倍速、多风格文案）；list_projects 与 open_project 触发旧节目迁移，create_project 把新一期归入当前节目
src/show.rs: 节目（Show，一档节目）的唯一读写层：<根目录>/shows/<id>/show.json 存节目名、主播、封面风格、声音标识、口播模板、术语表；shows/current.txt 记当前节目；migrate/adopt 按 JSON 值只改 showId，把无主或指向已删节目的期归入默认节目，幂等且保留未知字段
src/show_commands.rs: 节目 IPC 命令（list_shows、save_show、create_show、set_current_show），独立于 commands.rs
src/player.rs: cpal 实时音频输出流，集成 WSOLA 倍速不变调播放与 30 fps 立体声峰值电平推送
src/recorder.rs: cpal 多轨同步录音器，支持试音零写盘、定时头同步防丢档、macOS 防休眠、音效垫事件记录与 4 秒试音分析回放；写入线程按停止标志带超时退出，不依赖 cpal 释放音频流
src/media.rs: FFmpeg 音视频解码导入、双声道拆分、多 USB 麦克风时钟漂移自动校准落盘与两遍 EBU R128 母带导出
src/follower.rs: 后台 Whisper 快速模型流式识别线程，驱动提词器跟读事件；缩短的 audio_ctx 必须对齐到 32 的倍数，否则 ggml Metal 断言会中止整个进程
src/ai.rs: LLM 逐字稿精修并发批次处理与四套播客风格 Show Notes 生成器
src/llm.rs: OpenAI 兼容 Chat Completions 客户端与 JSON 容错解析器
src/models.rs: 转写模型目录（Qwen3-ASR GGUF + Whisper ggml）：扫描本机其他软件已下载的模型原地复用（每个软件独立预算、验文件头、结果缓存一分钟），自动选择时有 Qwen 就优先，下载 Qwen 时顺带装识别程序
src/settings.rs: 本地加密权限 settings.json 持久化
src/state.rs: 全局共享项目缓存、音频内存映射资产池与能量包络懒刷新协调器；commit 是回写 Project 的唯一入口，空 show_id 沿用原归属
src/store.rs: 节目目录原子读写与列表摘要扫描（摘要带 showId）；write_atomic 是全部 JSON 落盘的唯一做法（同目录 .tmp + 改名）；默认根目录 ~/Music/泊声，首次启动把旧「乔木播客助手」目录改名迁入
src/tasks.rs: 可取消异步/阻塞后台任务管理器与节流进度事件分发
src/asr/mod.rs: ASR 引擎模块入口（align、doubao、qwen、whisper）
src/asr/whisper.rs: 本地 whisper-rs 逐字时间戳转写器；Builder 负责把识别片段拆成可剪的词（两种本机引擎共用）
src/asr/qwen.rs: 本机 Qwen3-ASR 转写：查找或安装 CrispASR 识别程序（复用 SubCast 等已装的），Qwen 出文字、最快的 Whisper 出逐字时间
src/asr/align.rs: 纯函数逐字对齐：段内最长公共子序列匹配借用参考时间，未匹配的字在锚点间按字数插值
src/asr/doubao.rs: 火山引擎豆包大模型录音文件极速版云端转写器

[PROTOCOL]: Update this header on change, then check GEMINI.md
