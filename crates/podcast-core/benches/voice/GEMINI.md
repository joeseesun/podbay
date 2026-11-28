# crates/podcast-core/benches/voice/
> L2 | Parent: /crates/podcast-core/GEMINI.md

Member list
main.rs: `voice_bench` 听感基准总控入口（参数解析、语料生成、候选运行与跳过说明、−16 LUFS 样本导出、Markdown/JSON 报告生成）
corpus.rs: 固定种子（`SEED = 20261127`）10 段播客劣化测试集生成器（macOS `say` 合成 + 10 类劣化）与真实录音目录接入器
candidates.rs: 可插拔候选管线接口（`Candidate` trait）与注册表（Bypass / RNNoise / `enhance.rs` 默认与去齿音 / 进程内 DeepFilterNet3 不设上限与 40 dB 上限两档）
dsp.rs: 纯 Rust 基准数值基座（SplitMix64 随机源、RBJ 双二阶滤波、基 2 FFT 与卷积、ITU-R BS.1770-4 K 加权响度）
metrics.rs: 对齐与客观打分层（±20 ms 互相关延迟估计、削波计数、残余底噪、95%−10% 盲估 SNR、SI-SDR、≤8 kHz LSD、活跃块起伏）
README.md: 一条命令运行手册、参数说明、10 段语料表与指标口径
lab/: VOICE.md §2 实测用的实验工具（系统语音隔离离线渲染命令行、单通道 WPE 去混响脚本），不参与构建
BASELINE.md: 现有管线实测基线数据与 DeepFilterNet3 Rust 实现（`deep_filter` / `tract` / 许可证 / 体积）选型调研

[PROTOCOL]: Update this header on change, then check GEMINI.md
