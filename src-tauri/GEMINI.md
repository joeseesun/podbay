# src-tauri/
> L2 | Parent: /GEMINI.md

Member list
src/fixtures.rs: 单元测试共用夹具 one_take（一行一段录音），仅 cfg(test) 编译
src/main.rs: Tauri 应用入口与全量 IPC 命令注册表（聚合 commands、record_commands、show_commands、ai_commands、trash、video_export、video_turbo、compose、pipeline 与 cli）；托管 AppState、pipeline::Runs 与 cli::CliServer，启动时按需软链 ~/.local/bin/podbay 并启动 Unix 套接字监听、处理 --launched-by-cli 静默后台拉起与 macOS Reopen 恢复窗口、续跑中断的流水线、自动连接本机 AI 助手
src/cli/mod.rs: 桌面端 CLI 模块入口，托管 CliServer 启停与设置页 cli_status / cli_install / cli_uninstall IPC 命令
src/cli/installer.rs: 将内嵌的 泊声.app/Contents/Helpers/podbay（开发模式为 target/debug/podbay-cli）无密码软链到 ~/.local/bin/podbay（Debug 为 podbay-debug），只建删指向本应用的链接
src/cli/server.rs: Unix 域套接字异步监听（0700 目录、0600 套接字、getpeereid 同用户校验、hello 握手、最多 8 并发、按 bound_inode 安全清理）
src/cli/router.rs: CLI RPC 方法路由器，把方法名映射到 handlers 并将业务错误统一编码为 CliError
src/cli/handlers.rs: 全量 CLI 业务处理器（system/show/project/import/align/record/transcribe/enhance/fillers/pipeline/ai/export/models），复用 AppState 与后台 Tasks::wait，连接断开时自动取消长任务
src/commands.rs: 前端 IPC 命令实现（项目管理、导入触发拍手对齐、转写与串音剔除/口头指令、声纹画特征与缓存、海报 PNG 导出、倍速、整轨变速缓存 prepare_track_speed、多风格文案、AI 封面文案与高光切片 ai_cover_copy、自动补全播客元数据的母带导出 export_audio 与一键发布包 export_publish_bundle）；list_projects / open_project 触发旧节目迁移，转写（一个录音文件一个任务；本机或 transcribe_cloud）与 enhance_voice（美化一段录音并写回 Take，并同步所属变速轨的变速缓存）以 pub(crate) 开放给流水线；import_audio 可把人声插入指定行的播放头处；set_monitor 切换试听模式。录制命令已拆出
src/video_export.rs: 发布台「分享视频」MP4 导出管道：音频切片渲染（含 0.5s 预滚防闪避跳变）与每帧响度包络采样、两遍 EBU R128 (−14/-16 LUFS, −1 dBTP) 响度对齐与静态高清图 MP4 编码（2 fps + VideoToolbox/x264）
src/video_export_tests.rs: video_export 配套单测（FFmpeg 参数、音频切片包络与真实 MP4 编码及 ffprobe 流特征校验）
src/video_turbo.rs: 借鉴 Capwise 多分段并行极速架构的视频原生合成与编码层：前端仅传 1 张全分辨率 RGBA 底图 + 字幕变化帧小贴图，Rust 原生合成声波柱/进度条/字幕并按长度拆 2–4 段并行 libx264 编码后无损合流封装
src/video_turbo_tests.rs: video_turbo 配套单测（多核拆段策略、Alpha 贴图合成与 1080×1920 30fps 15 秒实测导出及 ffprobe 校验）
src/record_commands.rs: 录制台 IPC 命令（设备探测、起停录音与回溯开关、自动设增益试音、崩溃恢复、音效 10 格的换音频/改名/试听、拍手手动对齐）；每路音源录完成为一段 Take，经 place_take 放到指定行或同名行；begin_recording 是开录的唯一实现（和 AI 对谈也用），stop_recording 先收对谈的 AI 音轨
src/clap_align.rs: 双系统多轨拍手互相关自动对齐桥接层（按行对齐：用行内第一段录音互相关，整行片段一起挪；读前 3 分钟、处理早开机副轨的全局时间轴右移）
src/show.rs: 节目（Show，一档节目）的唯一读写层：<根目录>/shows/<id>/show.json 存播客名、简介定位、主播、封面风格与版式、期号前缀、固定 Show Notes 尾注、声音标识、口播模板、术语表；shows/current.txt 记当前播客；提供 create/rename/duplicate/delete/set_project_show_id 与 migrate/adopt（按 JSON 值只改 showId，保留未知字段）
src/ai_commands.rs: 设置 › AI / 转写的后端：服务目录、获取模型列表、测试连接（本机助手走多候选回退并写回可用模型）、本机助手检测/自动连接/选模型/断开；助手连接只由这里写，save_settings 保留它们
src/trash.rs: 「最近删除」：删除把节目目录挪进根目录 .trash/ 并记删除时间，可恢复或彻底删除，30 天后列出时自动清理
src/agents/mod.rs: 本机 AI 助手（ACP 协议）客户端，照 Capwise 移植：预设、PATH/nvm 等位置检测、子进程 handshake→session/new→选模型→prompt，支持同进程多候选切换（chat_candidates），拒绝文件/终端/权限请求；clean_reply 把夹在回复里的模型报错识别为失败
src/agents/tests.rs: 本机 AI 助手单元测试（ACP 握手、权限拒绝、同进程超 4 次多候选切换、Codex 显式登录与本地实装适配器调试）
src/agents/managed.rs: Apple 芯片上为 Claude Code / Codex 装自带 Node 的 ACP 适配器（固定版本、校验 SHA-256、隔离 npm 环境）
src/dialog/mod.rs: 「和 AI 对谈」入口（AI 当主持人、豆包端到端实时语音全双工 + 开录前按需备课 + 后台导演实时提词）：start_dialog 带并发守卫、先校验豆包 Key 再调 director::prepare 备课并连豆包开录（复用 begin_recording），同时开始放音，两边 t=0 对齐；dialog_commit 让 AI 马上接话；dialog_preview 让某个音色说一句自我介绍（session::speak_once），存进 cache/voice-preview/ 后直接读；停止走 stop_recording，经 finish（在普通线程里等任务，异步运行时里不能 block_on）收 AI 音轨（48 kHz、带文稿、单独一行、不降噪）。嘉宾称呼由 guest_name 从音轨名或播客主播推出
src/dialog/director.rs: 「和 AI 对谈」的两层智能大脑：第一层开录前扫描同播客往期文稿（最多 5 期）与 Show Notes，调大模型生成采访提纲（3–5 条主线、深问题、避坑点）；第二层对谈中在嘉宾说完一段后读一遍文稿（长对谈自动切为累计备忘 + 最近原话），输出单条耳麦提词交给 session 经 session.update 悄悄更新人设
src/dialog/protocol.rs: 豆包全双工 Seeduplex 的 JSON 事件纯函数（wss …/api/v3/duplex/realtime/dialogue，支持 session.create / session.update / session.updated；只用 X-Api-Key；字段名以真机探测为准）、真人感系统提示（身份 + 本期 + 播客定位 + 风格 + 真人追问规则 + 4 组好坏对照示例 + 可选备课提纲）、导演耳麦拼接 with_director_cue 与开场白
src/dialog/speaker.rs: 放音即时钟：声卡回调按硬件节奏从队列取 24 kHz 样本（没有就补静音），原样升到 48 kHz 写 AI 音轨，所以 AI 文件与麦克风文件按时间对齐；记每段回复的起止；插话时 clear
src/dialog/session.rs: 一场对谈一个 tokio 任务：select 麦克风（Tap 转发的 16 kHz，按 20 ms 包发）、服务端事件、前端命令、WebSocket 15s Ping/Pong 假死探测与后台导演提词（AI 未开口时经 session.update 更新人设，AI 在说时暂存并在说完后冲刷）；AI 说话时（加 600 ms 尾巴）发静音不发麦克风，外放时 AI 不会听见自己；断线或心跳超时带会话 id 抖动指数退避重连最多 6 次，重连窗口保留 2 秒麦克风尾音缓冲不丢话，重连中也能停止；排查日志经 Feed::Log 写 logs/dialog.log；动态经 emit 回调推 dialog-event；带真连豆包的 #[ignore] 端到端与 session.update 探针测试
src/compose.rs: ai_compose 命令：按稿子或提纲两套系统提示，带上当前播客名、主播与术语表，一问一答不进任务队列
src/http.rs: 进程级复用的全局 reqwest HTTP/2 长连接池（client / no_redirect_client），开启 TCP/HTTP2 Keep-Alive 与主机连接复用，供 llm、asr、models、ffmpeg_mgr、agents/managed 共用
src/ffmpeg_mgr.rs: FFmpeg 托管探测、体检与一键安装/更新层（环境变量 → 自定义路径 → 内置 → 泊声托管 → 复用 SubCast 等其他应用 → Homebrew/PATH）；按 (路径, mtime) 缓存版本与编码器体检，安装自动清 macOS quarantine 属性并冒烟校验
src/show_commands.rs: 播客 IPC 命令（list_shows、save_show、create_show、rename_show、duplicate_show、delete_show、show_dir、set_current_show、move_project_to_show），独立于 commands.rs
src/player.rs: cpal 实时音频输出流，集成 WSOLA 倍速不变调播放与 30 fps 立体声峰值电平推送
src/recorder.rs: cpal 多轨同步录音器，支持试音零写盘、60 秒回溯缓冲写入、连续削波自动降 3 dB、每 2 秒 fsync 上报安全时长与 macOS 防休眠；写入线程按停止标志带超时退出，不依赖 cpal 释放音频流；Tap 可 listen 把一路 16 kHz 声音实时转发（和 AI 对谈）
src/retro.rs: 试音监听期间每轨 60 秒内存环形缓冲，按音源拓扑校验并提取多轨等长尾巴
src/channel_probe.rs: probe_input_channels：自动配音轨前听设备 0.8 秒，报告每个声道是否数字静音、是否与前面的声道相同（系统报的声道数不可信，虚拟声卡也会冒充麦）
src/soundcheck.rs: 4 秒试音质量分析、自动设增益建议（suggest_gain / apply_suggestion）、连续削波守卫（ClipGuard）与试音回放
src/media.rs: FFmpeg 音视频解码导入、双声道拆分、多 USB 麦克风时钟漂移自动校准落盘与两遍 EBU R128 母带导出（公开 loudnorm_filter 给视频导出共用；支持 MP3 / M4A / FLAC 写入播客 ID3 元数据与内嵌 1:1 封面 PNG）
src/follower.rs: 后台 Whisper 快速模型流式识别线程，驱动提词器跟读事件；缩短的 audio_ctx 必须对齐到 32 的倍数，否则 ggml Metal 断言会中止整个进程
src/ai.rs: LLM 逐字稿精修并发批次处理、四套播客风格 Show Notes 生成器与零手填封面文案/高光切片提取器 cover_copy
src/llm/mod.rs: 所有大模型调用的唯一入口 chat（及带候选回退的 chat_agent_with_fallback / working_model）：按默认模型走云端服务商（四种协议，退避重试）或本机助手（同进程最多尝试 12 个模型）；助手的模型被拒时依次换模型并记住调通的；target_label 返回友好模型展示名；chat_provider 供测试
src/llm/catalog.rs: 大模型服务商目录（中转 / 服务商 / 本机，28 家，照 Capwise）、地址补全与 https/本机 http 校验
src/llm/discover.rs: 「获取模型列表」：请求地址推出 /models、/api/tags 或 Gemini 分页地址，读取去重
src/models.rs: 转写模型目录（Qwen3-ASR GGUF + Whisper ggml）：扫描本机其他软件已下载的模型原地复用（SubCast 与 Application Support 优先、不扫「下载」等受隐私保护的文件夹、每个软件独立预算、验文件头、结果缓存一分钟，超时且没找到不缓存），自动选择时有 Qwen 就优先，下载 Qwen 时顺带装识别程序
src/music_library.rs: 内置 Capwise 20 首商用配乐曲库（resources/music/*.mp3）：分类清单、字节流试听与一键解码加入节目时间线（自动开启人声压低音乐）
src/settings.rs: settings.json（0600）持久化；大模型与云端转写按服务 id 存地址/模型/Key，默认模型与本机助手连接也在这里；旧版单一配置与豆包 App ID 读入时迁移；ProcessingDefaults 存「默认处理」（自动整理、自动降噪、新音轨用处理后/原声与处方、配乐闪避、自动 AI 精修；出厂默认保留原声：不自动降噪、新行用原声），row_template 是新人声行的模板；PipelinePolicy 存分级自动策略；DialogSettings 存和 AI 对谈的名字、音色、五种可改的主持风格、备课与导演开关（prep / director 默认开启）与可选单独 Key（留空用转写里豆包的 Key）
src/state.rs: 全局共享项目缓存（非打开后台/CLI 项目按 LRU 最多常驻 2 个，超限自动淘汰并释放 mmap 音频资产）、音频内存映射资产池（支持 cache/speed/ 变速缓存解析与 speed_lock 串行化的 ensure_speed_assets 渲染）、回溯缓冲 Retro、能量包络懒刷新协调器与 video_exports/turbo_exports 并发任务表；commit 是回写 Project 的唯一入口，空 show_id / cover_copy 沿用原值；提供 remember_agent_model / sync_working_agent_model 持久化调通的模型；持有播放器的试听模式（不落盘），build_mixer 导出前强制补齐变速缓存并固定成片；dialog 槽位放正在进行的对谈
src/store.rs: 节目目录原子读写与列表摘要扫描（摘要带 showId，借助 .index.json 按 mtime+size 跳过未改动节目的全量 JSON 解析）；write_atomic 是全部 JSON 落盘的唯一做法（同目录 .tmp + 改名）；默认根目录 ~/Music/泊声，首次启动把旧「乔木播客助手」目录改名迁入
src/tasks.rs: 可取消异步/阻塞后台任务管理器、节流进度事件分发与供 CLI 服务端使用的终态订阅 Tasks::subscribe
src/pipeline/mod.rs: 一键成片流水线（PRODUCT.md §2.1、§2.2）的模块入口与六个 IPC 命令（status/start/resume/rerun/cancel/decide_likely）
src/pipeline/plan.rs: 纯状态机与节目目录 pipeline.json 原子落盘：步骤顺序、开始/重跑/取消/失败/续跑规则与每步的修复方法；残留的「运行中」= 进程被杀，重开时回到待运行；两步之间取消 = 下一步记为已取消
src/pipeline/run.rs: 执行层：一步 = 一个 kind 为 pipeline 的后台任务，跑完写盘、发 pipeline 事件、起下一步；失败消息 = 原因 + 修复方法；不调用 LLM；对齐只核对，转写复用 commands 的三条转写路径；声音修复逐段录音调 enhance_voice（处方取所在行），单段失败记进结果不中断；包装是空步骤
src/pipeline/edits.rs: 每处修改的形状（三级置信度、一句话理由、字词或区间落点）与非破坏执行/收回；字词落点核对原文，重新转写后不误删
src/pipeline/trim.rs: 规则精简分级：独立「呃」「嗯」、≥2 秒静音、对上前缀的重录 = 确定；口吃与说一半重说 = 较确定；口头禅与 AI 标记 = 需判断。重跑先收回上次修改，用户恢复过的不再自动剪
src/pipeline/retake.rs: 口误重录识别，前端 lib/retakes.ts 的 Rust 移植（两边算法必须一致）
src/asr/mod.rs: ASR 引擎模块入口（align、cloud、doubao、qwen、whisper）
src/asr/cloud.rs: 云端转写服务目录（豆包、DeepSeek、硅基流动、智谱、阶跃、MiMo、Groq、OpenAI、本机服务、自定义），key_for 让同一家服务沿用 AI 里的 Key与切段上传；非豆包服务只回文字段，逐字时间由 commands 用本机 Whisper 对齐
src/asr/whisper.rs: 本地 whisper-rs 逐字时间戳转写器；Builder 负责把识别片段拆成可剪的词（两种本机引擎共用）
src/asr/qwen.rs: 本机 Qwen3-ASR 转写：查找或安装 CrispASR 识别程序（复用 SubCast 等已装的），Qwen 出文字、最快的 Whisper 出逐字时间
src/asr/align.rs: 纯函数逐字对齐：段内最长公共子序列匹配借用参考时间，未匹配的字在锚点间按字数插值；segments_to_words 供 Qwen 与云端服务共用
src/asr/doubao.rs: 豆包语音：只用 API Key，按 Key 开通的资源自动选（录音文件识别 2.0 提交+查询、极速版、流式 2.0），试通的记住；热词走 corpus.context，自带逐字时间；切段函数也供 cloud 用
src/asr/doubao_stream.rs: 豆包流式识别 2.0（WebSocket sauc/bigmodel_nostream）的二进制帧收发，照 Capwise 移植

[PROTOCOL]: Update this header on change, then check GEMINI.md
