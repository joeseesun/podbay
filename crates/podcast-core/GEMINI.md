# crates/podcast-core/
> L2 | Parent: /GEMINI.md

Member list
Cargo.toml: Crate 依赖（含 git 固定到 v0.5.6 的 deep_filter，tract 推理，模型编进二进制）与 `voice_bench` 听感基准示例入口配置
src/lib.rs: 核心库模块导出清单
src/model.rs: 节目数据模型：Take（一次录音：素材、文稿、处理结果）、Track（一行：名字、音量、静音、美化处方）、VoiceClip（Take 放在行上的一段，start 为录音时间）、音乐 Clip（start 为成片时间）、停顿规则与章节标记；Project::place_take 负责录音落点（指定行 → 同名行 → 新行）；place_take 放新录音时把它占的时间从手动剪切里扣掉（补录要能被听到）
src/timeline.rs: 非破坏性编辑决策表（EDL）计算与剪辑/录音时间双向映射；merged_words 经 VoiceClip 把 Take 的字放到录音时间轴上
src/mixer.rs: 48 kHz 实时多轨混音器，内置 10 ms 剪辑交叉淡化与背景音乐侧链人声闪避；Monitor 试听模式（成片 / 同响度原声 / 被拿掉的声音），导出固定成片；任何一行都可同时有录音片段（进人声总线，按 VoiceClip 选素材、乘片段音量与淡入淡出）与音乐片段（进音乐总线、按这一行闪避）；只看静音与音量，没有独奏与声像
src/stretch.rs: 纯 Rust WSOLA 变速不变调立体声时间伸缩器，支撑 0.5x–2.5x 清晰人声倍速播放
src/enhance.rs: 人声美化烘焙链（底噪达标则不降噪 → DeepFilterNet3 / 回落 RNNoise → 音色 EQ → 起伏超 8 dB 才骑行 → 软压缩 → BS.1770 响度对齐 → 4 倍过采样真峰值 −1 dBTP 限幅），返回 EnhanceReport 实测结果
src/dfn.rs: DeepFilterNet3 进程内流式降噪（逐 hop 推理、延迟补偿、逐采样等长）、底噪实测与「目标底噪 → 衰减上限」映射
src/transcript.rs: 逐字稿分段、SRT/WebVTT 字幕及小宇宙/Apple Podcasts 章节时间轴导出
src/voiceprint.rs: 声纹画确定性特征提取（96 分箱能量、主说话人、24 分箱音高分布与交替统计）
src/cuts.rs: 字词与口水词边界防切字保护剪辑规划
src/fillers.rs: 中英文口水词、叠词与语气词规则检测器
src/disfluency.rs: 口吃、重复与半句重说启发式分析器
src/bleed.rs: 多轨同室录音串音能量比剔除器；同一个字两条音轨同一时刻都有时只留响的那条（一样响留靠前的），单声道接收器把同一份混音给了两条也能去重
src/clap.rs: 双系统录音三级由粗到细互相关对齐纯函数（align_by_clap，误差 < 1 ms）
src/spoken.rs: 转写后口头指令识别纯函数（「这段重来」「这里剪掉」「标个重点」生成标记并置删指令词）
src/energy.rs: 多轨人声能量包络与真实静音区间分析
src/snap.rs: 剪辑边界静音吸附器
src/peaks.rs: 200 点/秒有符号波形峰值概览生成器
src/prompter.rs: 提词器语音流模糊对齐定位器
src/sfx.rs: 10 款内置 48 kHz 立体声播客音效合成器（开场和弦/转场/叮咚/掌声/轻快提示/木鱼/包袱鼓点/嗖一下/叮铃铃/小鼓滚奏），对应快捷键 1–9、0
src/ffmpeg.rs: FFmpeg 路径探测、解码与两遍 EBU R128 响度测量封装
src/wav.rs: 内存映射 48 kHz 浮点 WAV 读写器，支持录音中定时 sync_header 与 sync_to_disk（fsync）防崩溃损坏
benches/voice/GEMINI.md: 听感基准集模块地图（10 段劣化语料、可插拔候选、客观指标、实测基线与 DFN3 调研）

[PROTOCOL]: Update this header on change, then check GEMINI.md
