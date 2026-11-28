# src-tauri/
> L2 | Parent: /GEMINI.md

Member list
src/fixtures.rs: 单元测试共用夹具 one_take（一行一段录音），仅 cfg(test) 编译
src/main.rs: Tauri 应用入口与全量 IPC 命令注册表（聚合 commands、record_commands、show_commands、compose 与 pipeline）；托管 AppState 与 pipeline::Runs，启动时在后台续跑上次被中断的流水线
src/commands.rs: 前端 IPC 命令实现（项目管理、导入触发拍手对齐、转写与串音剔除/口头指令、声纹画特征与缓存、海报 PNG 导出、倍速、多风格文案）；list_projects / open_project 触发旧节目迁移，转写（一个录音文件一个任务）与 enhance_voice（美化一段录音并写回 Take）以 pub(crate) 开放给流水线；import_audio 可把人声插入指定行的播放头处；set_monitor 切换试听模式。录制命令已拆出
src/record_commands.rs: 录制台 IPC 命令（设备探测、起停录音与回溯开关、自动设增益试音、崩溃恢复、音效 10 格的换音频/改名/试听、拍手手动对齐）；每路音源录完成为一段 Take，经 place_take 放到指定行或同名行
src/clap_align.rs: 双系统多轨拍手互相关自动对齐桥接层（按行对齐：用行内第一段录音互相关，整行片段一起挪；读前 3 分钟、处理早开机副轨的全局时间轴右移）
src/show.rs: 节目（Show，一档节目）的唯一读写层：<根目录>/shows/<id>/show.json 存节目名、主播、封面风格、声音标识、口播模板、术语表；shows/current.txt 记当前节目；migrate/adopt 按 JSON 值只改 showId，把无主或指向已删节目的期归入默认节目，幂等且保留未知字段
src/compose.rs: ai_compose 命令：按稿子或提纲两套系统提示，带上当前播客名、主播与术语表，一问一答不进任务队列
src/show_commands.rs: 节目 IPC 命令（list_shows、save_show、create_show、set_current_show），独立于 commands.rs
src/player.rs: cpal 实时音频输出流，集成 WSOLA 倍速不变调播放与 30 fps 立体声峰值电平推送
src/recorder.rs: cpal 多轨同步录音器，支持试音零写盘、60 秒回溯缓冲写入、连续削波自动降 3 dB、每 2 秒 fsync 上报安全时长与 macOS 防休眠；写入线程按停止标志带超时退出，不依赖 cpal 释放音频流
src/retro.rs: 试音监听期间每轨 60 秒内存环形缓冲，按音源拓扑校验并提取多轨等长尾巴
src/soundcheck.rs: 4 秒试音质量分析、自动设增益建议（suggest_gain / apply_suggestion）、连续削波守卫（ClipGuard）与试音回放
src/media.rs: FFmpeg 音视频解码导入、双声道拆分、多 USB 麦克风时钟漂移自动校准落盘与两遍 EBU R128 母带导出
src/follower.rs: 后台 Whisper 快速模型流式识别线程，驱动提词器跟读事件；缩短的 audio_ctx 必须对齐到 32 的倍数，否则 ggml Metal 断言会中止整个进程
src/ai.rs: LLM 逐字稿精修并发批次处理与四套播客风格 Show Notes 生成器
src/llm.rs: OpenAI 兼容 Chat Completions 客户端与 JSON 容错解析器
src/models.rs: 转写模型目录（Qwen3-ASR GGUF + Whisper ggml）：扫描本机其他软件已下载的模型原地复用（每个软件独立预算、验文件头、结果缓存一分钟），自动选择时有 Qwen 就优先，下载 Qwen 时顺带装识别程序
src/music_library.rs: 内置 Capwise 20 首商用配乐曲库（resources/music/*.mp3）：分类清单、字节流试听与一键解码加入节目时间线（自动开启人声压低音乐）
src/settings.rs: 本地加密权限 settings.json 持久化；PipelinePolicy 存分级自动策略（较确定级是否自动、长静音阈值与保留时长）
src/state.rs: 全局共享项目缓存、音频内存映射资产池、回溯缓冲 Retro 与能量包络懒刷新协调器；commit 是回写 Project 的唯一入口，空 show_id 沿用原归属；持有播放器的试听模式（不落盘），导出混音器固定成片
src/store.rs: 节目目录原子读写与列表摘要扫描（摘要带 showId）；write_atomic 是全部 JSON 落盘的唯一做法（同目录 .tmp + 改名）；默认根目录 ~/Music/泊声，首次启动把旧「乔木播客助手」目录改名迁入
src/tasks.rs: 可取消异步/阻塞后台任务管理器与节流进度事件分发
src/pipeline/mod.rs: 一键成片流水线（PRODUCT.md §2.1、§2.2）的模块入口与六个 IPC 命令（status/start/resume/rerun/cancel/decide_likely）
src/pipeline/plan.rs: 纯状态机与节目目录 pipeline.json 原子落盘：步骤顺序、开始/重跑/取消/失败/续跑规则与每步的修复方法；残留的「运行中」= 进程被杀，重开时回到待运行；两步之间取消 = 下一步记为已取消
src/pipeline/run.rs: 执行层：一步 = 一个 kind 为 pipeline 的后台任务，跑完写盘、发 pipeline 事件、起下一步；失败消息 = 原因 + 修复方法；不调用 LLM；对齐只核对，转写复用 commands 的三条转写路径；声音修复逐段录音调 enhance_voice（处方取所在行），单段失败记进结果不中断；包装是空步骤
src/pipeline/edits.rs: 每处修改的形状（三级置信度、一句话理由、字词或区间落点）与非破坏执行/收回；字词落点核对原文，重新转写后不误删
src/pipeline/trim.rs: 规则精简分级：独立「呃」「嗯」、≥2 秒静音、对上前缀的重录 = 确定；口吃与说一半重说 = 较确定；口头禅与 AI 标记 = 需判断。重跑先收回上次修改，用户恢复过的不再自动剪
src/pipeline/retake.rs: 口误重录识别，前端 lib/retakes.ts 的 Rust 移植（两边算法必须一致）
src/asr/mod.rs: ASR 引擎模块入口（align、doubao、qwen、whisper）
src/asr/whisper.rs: 本地 whisper-rs 逐字时间戳转写器；Builder 负责把识别片段拆成可剪的词（两种本机引擎共用）
src/asr/qwen.rs: 本机 Qwen3-ASR 转写：查找或安装 CrispASR 识别程序（复用 SubCast 等已装的），Qwen 出文字、最快的 Whisper 出逐字时间
src/asr/align.rs: 纯函数逐字对齐：段内最长公共子序列匹配借用参考时间，未匹配的字在锚点间按字数插值
src/asr/doubao.rs: 火山引擎豆包大模型录音文件极速版云端转写器

[PROTOCOL]: Update this header on change, then check GEMINI.md
