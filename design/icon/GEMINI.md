# design/icon/
> L2 | Parent: ../../GEMINI.md

source.png: 2048² AI 原图（白底，P + 橙点），外沿是毛糙的双层边，不能直接用
make_icon.py: 由原图生成图标。按主体包围盒内收，切掉 AI 外沿；套 n=5 超椭圆蒙版（4× 超采样抗锯齿）；加 10% 黑细描边；放到 1024 画布中央 824 区域并加 macOS 投影。另输出无投影的 `-face.png` 供应用内使用

再生成：
`python3 -I make_icon.py source.png out.png 114 1934 132 1918 85`
`out.png` → 根目录 `app-icon.png` → `bun tauri icon`；`out-face.png` 缩到 256 → `public/icon.png`

[PROTOCOL]: Update this header on change, then check GEMINI.md
