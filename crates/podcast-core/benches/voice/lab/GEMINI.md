# benches/voice/lab/

> L2 | Parent: ../GEMINI.md

VOICE.md §2 实测用的两个一次性实验工具。它们不参与构建，只用于复现数据与给 V1-B、V2-A 起步。

Member list
iso.swift: 系统语音隔离（音频单元 `aufx/vois/appl`）离线渲染命令行。`swiftc -O iso.swift -o iso`；`./iso in.wav out.wav <模式 0 高质量|1 标准> <干湿比>`；`./iso --params` 列出参数。已补偿音频单元延迟（高质量 4440 采样，标准 2705 采样）
run_wpe.py: 单通道 WPE 去混响实验。`uv run --with nara_wpe --with soundfile --with scipy --with numpy python run_wpe.py in.wav out.wav <抽头数> <延迟>`

复现方法：把处理后的 `<名>.wav` 与 `<名>.ref.wav` 放进同一目录，再用
`cargo run --release -p podcast-core --example voice_bench -- --no-synth --real <目录> --candidate bypass --out <输出目录>`
按基准集的同一套指标打分。

[PROTOCOL]: Update this header on change, then check GEMINI.md
