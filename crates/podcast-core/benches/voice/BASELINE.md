# 泊声 Podbay · 听感基准基线与 DeepFilterNet3 调研（P0-B）

> 依据：`crates/podcast-core/benches/voice/` 实测输出（2026-11-27）与 `Rikorose/DeepFilterNet` 上游仓库/crates.io 核查。
> 复现命令：`cargo run --release -p podcast-core --example voice_bench`
> [PROTOCOL]: Update this header on change, then check GEMINI.md

## 1. 测试环境与参数

- **硬件与系统**：Apple M5 Pro，macOS 27.0.1，Rust 1.99.1，FFmpeg 9.0.1
- **语料参数**：固定种子 `SEED = 20261127`，干净源指纹 `e07f1f4337e31726`（macOS `say` `Tingting` + `Meijia`）
- **统一响度**：所有对比样本与客观指标均归一至 `−16.0 LUFS`（削波数在归一前原始输出上统计）
- **DeepFilterNet3 状态**：本机未安装 `deep-filter` 二进制，基准自动跳过 `dfn3` 与 `dfn3-chain` 并在报告注明原因

## 2. 候选状态

| 候选 ID | 说明 | 状态 |
|---|---|---|
| `bypass` | 原始输入（仅响度对齐，锚点） | 运行 |
| `rnnoise` | RNNoise 单独（强度 1.0，快速档） | 运行 |
| `baseline` | 现有管线（`enhance.rs` 默认档） | 运行 |
| `baseline-deess` | 现有管线 + 去齿音 | 运行 |
| `dfn3` | DeepFilterNet3 单独 | 跳过（未找到 `deep-filter` 可执行文件，需从 v0.5.6 Release 下载并放入 `PATH` 或设 `DEEP_FILTER_BIN`） |
| `dfn3-chain` | DeepFilterNet3 + 现有整形段（高通/压缩/限幅） | 跳过（同上） |

## 3. 候选汇总均值（10 段合成语料）

| 候选 | 用例 | 平均倍率 | 最低倍率 | 残余底噪 | 估计 SNR | 总削波 | SI-SDR | LSD | 起伏 | 延迟 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `bypass` | 10 | 124658.1x | 88553.8x | -58.7 dB | 51.6 dB | 12883 | 12.72 dB | 9.28 dB | 8.5 dB | 2.23 ms |
| `rnnoise` | 10 | 54.9x | 41.6x | -80.6 dB | 83.1 dB | 8199 | 7.15 dB | 8.07 dB | 8.7 dB | 0.40 ms |
| `baseline` | 10 | 13.8x | 5.5x | -69.4 dB | 59.4 dB | 0 | 0.50 dB | 8.41 dB | 6.8 dB | 0.35 ms |
| `baseline-deess` | 10 | 13.1x | 4.3x | -69.2 dB | 59.5 dB | 0 | 0.59 dB | 8.54 dB | 6.8 dB | 0.34 ms |

## 4. 逐用例实测基线数据

| 用例 | 候选 | 倍率 | 残余底噪 | 估计 SNR | 削波 | SI-SDR | LSD | 起伏 | 延迟 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `01-aircon` 空调底噪 | `bypass` | 142995.5x | -27.1 dB | 16.0 dB | 0 | 10.89 dB | 15.70 dB | 10.5 dB | 0.00 ms |
| `01-aircon` 空调底噪 | `rnnoise` | 49.8x | -74.3 dB | 87.7 dB | 0 | 15.40 dB | 8.70 dB | 5.7 dB | 0.00 ms |
| `01-aircon` 空调底噪 | `baseline` | 16.3x | -43.6 dB | 31.3 dB | 0 | 5.42 dB | 10.58 dB | 5.6 dB | -0.02 ms |
| `01-aircon` 空调底噪 | `baseline-deess` | 15.5x | -43.6 dB | 31.3 dB | 0 | 5.44 dB | 10.58 dB | 5.6 dB | -0.02 ms |
| `02-reverb` 空旷房间混响 | `bypass` | 88553.8x | -33.4 dB | 28.2 dB | 0 | -21.53 dB | 16.31 dB | 7.3 dB | 18.21 ms |
| `02-reverb` 空旷房间混响 | `rnnoise` | 60.5x | -28.3 dB | 45.3 dB | 0 | -24.91 dB | 20.68 dB | 19.1 dB | 0.00 ms |
| `02-reverb` 空旷房间混响 | `baseline` | 10.8x | -25.2 dB | 24.6 dB | 0 | -21.89 dB | 16.88 dB | 7.9 dB | -0.02 ms |
| `02-reverb` 空旷房间混响 | `baseline-deess` | 14.3x | -25.2 dB | 24.6 dB | 0 | -21.89 dB | 16.88 dB | 7.9 dB | -0.02 ms |
| `03-laptop` 笔记本麦 | `bypass` | 88668.8x | -34.1 dB | 23.4 dB | 0 | -8.65 dB | 18.65 dB | 14.1 dB | 2.04 ms |
| `03-laptop` 笔记本麦 | `rnnoise` | 51.8x | -62.9 dB | 89.4 dB | 0 | -8.26 dB | 9.77 dB | 7.5 dB | 2.02 ms |
| `03-laptop` 笔记本麦 | `baseline` | 14.2x | -46.9 dB | 35.1 dB | 0 | -7.01 dB | 12.68 dB | 6.1 dB | 1.96 ms |
| `03-laptop` 笔记本麦 | `baseline-deess` | 14.8x | -46.9 dB | 35.1 dB | 0 | -7.01 dB | 12.68 dB | 6.1 dB | 1.96 ms |
| `04-bluetooth` 蓝牙耳机窄带 | `bypass` | 99683.3x | -58.2 dB | 47.4 dB | 0 | -4.36 dB | 17.85 dB | 6.9 dB | 2.06 ms |
| `04-bluetooth` 蓝牙耳机窄带 | `rnnoise` | 61.7x | -83.3 dB | 89.2 dB | 0 | -4.11 dB | 18.31 dB | 6.9 dB | 1.94 ms |
| `04-bluetooth` 蓝牙耳机窄带 | `baseline` | 15.6x | -70.8 dB | 60.0 dB | 0 | -1.53 dB | 17.75 dB | 5.9 dB | 1.75 ms |
| `04-bluetooth` 蓝牙耳机窄带 | `baseline-deess` | 11.9x | -70.8 dB | 60.0 dB | 0 | -1.53 dB | 17.75 dB | 5.9 dB | 1.75 ms |
| `05-plosive` 喷麦 | `bypass` | 128677.0x | -87.2 dB | 87.4 dB | 0 | 5.21 dB | 0.54 dB | 5.4 dB | 0.00 ms |
| `05-plosive` 喷麦 | `rnnoise` | 52.2x | -100.0 dB | 87.6 dB | 0 | 17.72 dB | 1.92 dB | 5.9 dB | 0.00 ms |
| `05-plosive` 喷麦 | `baseline` | 14.0x | -96.7 dB | 87.6 dB | 0 | 5.57 dB | 2.12 dB | 5.5 dB | -0.02 ms |
| `05-plosive` 喷麦 | `baseline-deess` | 12.7x | -96.7 dB | 87.6 dB | 0 | 5.60 dB | 2.12 dB | 5.5 dB | -0.02 ms |
| `06-levels` 两人音量悬殊 | `bypass` | 96760.9x | -63.0 dB | 51.8 dB | 0 | 44.57 dB | 5.17 dB | 17.2 dB | 0.00 ms |
| `06-levels` 两人音量悬殊 | `rnnoise` | 50.6x | -98.2 dB | 88.2 dB | 0 | 18.65 dB | 4.04 dB | 17.0 dB | 0.00 ms |
| `06-levels` 两人音量悬殊 | `baseline` | 16.1x | -76.3 dB | 66.1 dB | 0 | 5.04 dB | 5.86 dB | 14.6 dB | -0.02 ms |
| `06-levels` 两人音量悬殊 | `baseline-deess` | 13.5x | -76.2 dB | 66.0 dB | 0 | 5.05 dB | 5.94 dB | 14.5 dB | -0.02 ms |
| `07-clipping` 削波 | `bypass` | 134497.7x | -85.0 dB | 87.8 dB | 12883 | 11.54 dB | 9.49 dB | 5.8 dB | 0.00 ms |
| `07-clipping` 削波 | `rnnoise` | 53.0x | -100.0 dB | 88.0 dB | 8199 | 11.16 dB | 7.46 dB | 6.3 dB | 0.00 ms |
| `07-clipping` 削波 | `baseline` | 14.5x | -98.9 dB | 87.5 dB | 0 | 4.50 dB | 7.85 dB | 5.8 dB | -0.02 ms |
| `07-clipping` 削波 | `baseline-deess` | 13.5x | -98.0 dB | 88.1 dB | 0 | 4.77 dB | 8.84 dB | 5.7 dB | -0.08 ms |
| `08-hum` 电源哼声 | `bypass` | 165804.4x | -37.0 dB | 24.7 dB | 0 | 20.88 dB | 2.75 dB | 5.7 dB | 0.00 ms |
| `08-hum` 电源哼声 | `rnnoise` | 59.5x | -65.6 dB | 87.7 dB | 0 | 18.07 dB | 2.52 dB | 5.8 dB | 0.00 ms |
| `08-hum` 电源哼声 | `baseline` | 15.9x | -53.0 dB | 41.1 dB | 0 | 5.60 dB | 2.50 dB | 5.5 dB | -0.02 ms |
| `08-hum` 电源哼声 | `baseline-deess` | 15.7x | -53.0 dB | 41.1 dB | 0 | 5.62 dB | 2.50 dB | 5.5 dB | -0.02 ms |
| `09-sibilance` 齿音重 | `bypass` | 150103.0x | -87.3 dB | 86.5 dB | 0 | 9.81 dB | 5.38 dB | 6.6 dB | 0.00 ms |
| `09-sibilance` 齿音重 | `rnnoise` | 68.0x | -100.0 dB | 86.5 dB | 0 | 8.81 dB | 5.39 dB | 6.6 dB | 0.00 ms |
| `09-sibilance` 齿音重 | `baseline` | 14.8x | -97.2 dB | 86.7 dB | 0 | 3.67 dB | 5.67 dB | 6.1 dB | -0.10 ms |
| `09-sibilance` 齿音重 | `baseline-deess` | 14.7x | -96.3 dB | 87.0 dB | 0 | 4.23 dB | 5.94 dB | 5.6 dB | -0.10 ms |
| `10-clean` 干净专业麦 | `bypass` | 150836.3x | -74.9 dB | 62.8 dB | 0 | 58.89 dB | 0.94 dB | 5.8 dB | 0.00 ms |
| `10-clean` 干净专业麦 | `rnnoise` | 41.6x | -93.1 dB | 81.3 dB | 0 | 18.99 dB | 1.86 dB | 5.8 dB | 0.00 ms |
| `10-clean` 干净专业麦 | `baseline` | 5.5x | -85.8 dB | 73.7 dB | 0 | 5.62 dB | 2.20 dB | 5.5 dB | -0.02 ms |
| `10-clean` 干净专业麦 | `baseline-deess` | 4.3x | -85.8 dB | 73.7 dB | 0 | 5.64 dB | 2.20 dB | 5.5 dB | -0.02 ms |

## 5. 基线问题定位（对照 PRODUCT.md §3.1 与 §3.4）

1. **吞吐未达 `≥ 30x` 验收线**：`rnnoise` 纯 Rust 达到 **54.9x**（最低 41.6x），但 `baseline` 平均仅 **13.8x**（最低 5.5x，1 小时音频约需 4.3–10.9 分钟）。原因是 `enhance.rs` 每条轨串行拉起 3 次 `ffmpeg` 进程（两遍 `loudnorm` 测量 + `acompressor` + `aresample=192000,alimiter,aresample=48000`）。P1-A 应把响度测量、EQ、压缩与过采样限幅尽量收进纯 Rust DSP。
2. **混响完全无解且反向恶化**：`02-reverb` 上 `rnnoise` 与 `baseline` 的残余底噪分别从 −33.4 dB 恶化到 −28.3 dB 与 −25.2 dB，`rnnoise` 电平起伏从 7.3 dB 暴涨到 19.1 dB（RNNoise 把停顿处的混响尾音当作噪声门控抽吸，压缩器又抬高尾音）。
3. **固定 `strength = 0.85` 留 15% 残噪，同时伤及干净信号**：`01-aircon` 上 `rnnoise` 将底噪从 −27.1 dB 压到 −74.3 dB，而 `baseline` 因混入 15% 干声（约 −16.5 dB），底噪仅停在 −43.6 dB；`08-hum` 同理残余 −53.0 dB（应改用诊断驱动的陷波滤波）。另一方面，`10-clean` 上 `rnnoise` 使 LSD 从 0.94 dB 升至 1.86 dB、`baseline` 升至 2.20 dB（`baseline` SI-SDR 跌至 5.62 dB，部分来自 80 Hz 二阶高通相移与 2:1 压缩改变波形，但也说明高强度降噪会改动干净人声频谱）。
4. **多人音量悬殊压缩不动**：`06-levels`（15 dB 差）下 `baseline` 仅把活跃块起伏从 17.2 dB 降到 14.6 dB，证实需要「按语音段自动音量骑行」，而不是靠单段 2:1 压缩硬压。
5. **去齿音预设需改自适应**：`09-sibilance` 上开启固定 `deesser` 虽把 SI-SDR 从 3.67 dB 提到 4.23 dB、起伏从 6.1 dB 降到 5.6 dB，但 LSD 从 5.67 dB 略升到 5.94 dB。
6. **延迟对齐正常**：`rnnoise` 为 0.00 ms、`baseline` 为 −0.02 ms（1 采样以内），证明现有 `DELAY_SAMPLES` 延迟补偿与 FFmpeg 采样对齐正确。

## 6. DeepFilterNet3 Rust 实现与许可证调研

### 6.1 上游官方实现（`Rikorose/DeepFilterNet`）

- **Crate 与结构**：位于仓库 `libDF/`（package `deep_filter`，library `df`，CLI 二进制 `deep-filter`）。
- **许可证**：代码与 `models/` 下全部预训练权重均采用 **`MIT OR Apache-2.0` 双许可**（根目录 `LICENSE-MIT` / `LICENSE-APACHE`），与本项目 `AGPL-3.0` 完全兼容。
- **crates.io 版本现状（重要）**：crates.io 上发布的 `deep_filter` 最高仅为 **`0.2.5`**（早期模型时代），DeepFilterNet3 仅存在于 GitHub 主线（Release `v0.5.6` / Cargo `0.5.7-pre`），尚未推上 crates.io。若直接集成，需通过 Git tag（如 `v0.5.6`）或 vendoring 引入，并注意其依赖锁定。
- **推理后端与依赖**：启用 `tract` feature 时，采用纯 Rust 引擎 **`tract-core` / `tract-onnx` / `tract-pulse` / `tract-hir`（`^0.21.4`）**，搭配 `ndarray ^0.15`、`rubato 0.14`、`rustfft ^6.1`、`realfft ^3.1`、`flate2`、`tar`、`rust-ini`。无需 Python、PyTorch 或 C++ ONNX Runtime。
- **模型体积与二进制体积**：
  - `models/DeepFilterNet3_onnx.tar.gz`：**7,983,136 bytes（约 7.61 MiB / 7.98 MB）**，约 200 万参数，含 `enc.onnx`、`erb_dec.onnx`、`df_dec.onnx`、`config.ini`。
  - 低延迟版 `models/DeepFilterNet3_ll_onnx.tar.gz`：**36,359,660 bytes（约 34.7 MiB / 36.4 MB）**。
  - 官方 v0.5.6 预编译单文件 CLI：`deep-filter-0.5.6-aarch64-apple-darwin` 为 **27.88 MB**，`x86_64-apple-darwin` 为 **29.93 MB**（内嵌模型与 `tract`）。
- **按需加载能力**：`DfParams::new(tar_file)` 支持从磁盘 `.tar.gz` 加载模型。集成时应关闭 `default-model` feature（避免 `include_bytes!` 将 8 MB 模型打进主程序），改用 `default-features = false, features = ["tract"]` 在首次使用时按需下载，契合 PRODUCT.md §12 的包体积约束。
- **实时性与延迟特征**：原生 48 kHz、`hop_size = 480`（10 ms）、`fft_size = 960`；自带 `conv_lookahead.max(df_lookahead)` 前瞻（约 30–40 ms），离线 CLI 通过 `-D` 补偿对齐；公开基准单线程 CPU RTF 约 0.10–0.19（5x–10x 实时），明显慢于 RNNoise（54.9x），Apple Silicon 上能否达到 PRODUCT.md §3.4「1 小时单轨 ≤ 2 分钟（≥ 30x）」需实测确认，因此 RNNoise 仍应保留用于录音实时监听。

### 6.2 社区 Rust 替代封装（供备选参考）

| Crate | crates.io 版本 | 许可证 | 体积 / 特点 | 风险 |
|---|---|---|---|---|
| `deep-filter-rt` | `0.2.0` | `MIT OR Apache-2.0` | 8.04 MB，从 `deep_filter` 拆出仅保留 `tract` 推理与内嵌 DFN3 模型 | 第三方个人维护（`gitlab.com/chpio/voice-filter`），模型强制内嵌 |
| `hush-vani` | `0.1.2` | `Apache-2.0` | 2.41 MB，纯 Rust 手写矩阵内核 + `rustfft`，零 `tract`/ONNX 依赖，内嵌 Weya AI `hush` fp16 量化权重 | 并非原版 DeepFilterNet3 权重；SIMD 仅针对 x86_64 AVX2 优化，Apple Silicon ARM64 回退路径实测吞吐未知 |

### 6.3 选型结论与下一步（交给 P1-A）

1. **许可证与集成路径可行**：DeepFilterNet3（`MIT/Apache-2.0`）与 `tract` 纯 Rust 推理路线完全可行，建议采用 `df`（`tract` feature + 关闭 `default-model`）或外部进程按需加载 `DeepFilterNet3_onnx.tar.gz`（7.98 MB）。
2. **混响仍需独立方案**：DeepFilterNet3 主攻噪声抑制而非强混响消除，预计 `02-reverb` 仅靠 DFN3 仍无法彻底解决，P1-A 需单独评估去混响算法（如 WPE / 谱衰减去尾音）并与 DFN3 联合跑本基准集。
3. **P1-A 启动前置动作**：先下载官方 `deep-filter-0.5.6-aarch64-apple-darwin` 跑通 `DEEP_FILTER_BIN=... cargo run --release -p podcast-core --example voice_bench`，补齐 `dfn3` / `dfn3-chain` 的 10 段实测指标与盲听对比，再决定最终模型与参数。

[PROTOCOL]: Update this header on change, then check GEMINI.md
