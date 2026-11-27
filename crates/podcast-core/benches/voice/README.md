# 泊声 Podbay · 听感基准集（P0-B）

用于对比人声增强管线在 10 类典型播客劣化场景下的客观指标，并生成严格对齐到 **−16.0 LUFS** 的对比样本供盲听。

## 一条命令运行

在仓库根目录执行：

```bash
cargo run --release -p podcast-core --example voice_bench
```

运行后会完成以下动作：

1. 使用固定随机种子（`SEED = 20261127`）与 macOS `say`（`Tingting` / `Meijia`）合成 10 段 48 kHz 单声道测试录音及干净参考；
2. 逐个检查候选方案，不可用的候选会自动跳过并在表格中注明原因（不报错中断）；
3. 将所有可用候选输出统一响度到 `−16.0 LUFS`，导出对比样本与完整指标报告：
   - 对比样本：`crates/podcast-core/benches/voice/out/samples/<用例>/<候选>.wav`（含 `reference.wav`）
   - Markdown 报告：`crates/podcast-core/benches/voice/out/report.md`
   - JSON 报告：`crates/podcast-core/benches/voice/out/report.json`

`out/` 与该目录下的所有 `.wav` 产物已在 `.gitignore` 中忽略，不入库；基线实测结论见 [BASELINE.md](./BASELINE.md)。

## 前置依赖

- **macOS `say`**：内置中文音色 `Tingting` 与 `Meijia`
- **FFmpeg**：用于解码 `say` 音频与 `enhance.rs` 整形管线（自动探测或通过 `PODCAST_FFMPEG` 指定路径）
- **DeepFilterNet3（可选）**：安装 `deep-filter` 到 `PATH` 或设置 `DEEP_FILTER_BIN=/path/to/deep-filter` 后自动参与评测；未安装时自动跳过

## 常用参数

```bash
# 只跑指定用例或候选
cargo run --release -p podcast-core --example voice_bench -- --only 01-aircon,02-reverb --candidate bypass,baseline

# 接入真实录音目录（<名>.wav 可选配 <名>.ref.wav 作为参考）
cargo run --release -p podcast-core --example voice_bench -- --real /path/to/real-wavs

# 仅跑真实录音，不生成 10 段合成语料
cargo run --release -p podcast-core --example voice_bench -- --no-synth --real /path/to/real-wavs

# 运行基准数学库（DSP 与指标）单测
cargo test -p podcast-core --example voice_bench
```

## 10 段测试语料

| 用例 ID | 场景 | 构造要点 |
|---|---|---|
| `01-aircon` | 空调底噪 | 粉红 + 棕噪声（3 kHz 低通），SNR 12 dB，输入 −23 LUFS |
| `02-reverb` | 空旷房间混响 | 直达声 + 6 条早期反射（6–41 ms）+ RT60 0.9 s 衰减尾，卷积干声 |
| `03-laptop` | 笔记本麦 | 1.2 ms 桌面梳状反射 + 250 Hz–7 kHz 带限 + 2.5 kHz 箱音 + 风扇声与 185 Hz 啸叫，输入 −30 LUFS |
| `04-bluetooth` | 蓝牙耳机窄带 | 300 Hz–3.4 kHz 窄带 + 8 kHz 降采样 + μ-law 8 bit 量化 |
| `05-plosive` | 喷麦 | 每句句首与句中注入 80 ms 低频瞬态冲击（150 Hz 低通噪声 + 40 Hz 正弦，峰值 0.8 FS） |
| `06-levels` | 两人音量悬殊 | 主持人（Tingting）与嘉宾（Meijia）交替，嘉宾比主持人低 15 dB，叠 −70 dB 底噪 |
| `07-clipping` | 削波 | 干净人声过载 12 dB（峰值 4.0）后硬削波至 ±1.0 |
| `08-hum` | 电源哼声 | 50 Hz 基频 + 2–8 次谐波（奇次谐波 ×1.5），SNR 22 dB |
| `09-sibilance` | 齿音重 | 6.5 kHz +12 dB 峰值 EQ（Q 1.2）+ 9 kHz +4 dB 高架 |
| `10-clean` | 干净专业麦 | 干净人声 + SNR 60 dB 粉红底噪，检验不产生可闻劣化 |

## 指标口径

- **实时倍率（`realtime`）**：音频时长 / 处理耗时（`1 小时单轨 ≤ 2 分钟` 对应 `≥ 30.0x`）
- **残余底噪（`noiseFloorDb`）**：归一后在参考静音帧（低于 −60 dBFS 且距语音 ≥ 100 ms）测得的 RMS 电平；无参考时取 20 ms 帧 10% 分位
- **估计 SNR（`snrDb`）**：20 ms 帧电平 95% 分位 − 10% 分位
- **削波数（`clips`）**：在响度归一前的原始输出上统计连续 `|x| >= 0.999` 的事件次数
- **失真指标**：有干净参考时先经 ±20 ms 互相关对齐延迟（`lagMs`），再计算尺度不变信噪失真比 **SI-SDR**（越高越好）与 ≤ 8 kHz 语音活跃帧平均对数谱距离 **LSD**（越低越好）
- **电平起伏（`spreadDb`）**：400 ms K 加权活跃块响度的 90% − 10% 分位（越低越平稳）

[PROTOCOL]: Update this header on change, then check GEMINI.md
