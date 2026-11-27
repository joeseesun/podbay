# 从 AI 原图裁出干净图面，套数学 squircle 蒙版，输出 macOS 规格 1024 图标。用法见 design/icon/GEMINI.md
import sys
import numpy as np
from PIL import Image, ImageFilter, ImageChops

src, out = sys.argv[1], sys.argv[2]
# 主体包围盒与内收量：x0 x1 y0 y1 inset
x0, x1, y0, y1, INSET = map(int, sys.argv[3:8])
CANVAS, BODY = 1024, 824
SS = 4  # 蒙版超采样倍数

im = Image.open(src).convert("RGB")
# 去掉 AI 画出的毛糙双层外沿：从图标主体包围盒向内收 INSET
side = min(x1 - x0, y1 - y0) - 2 * INSET
cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
crop = im.crop((cx - side // 2, cy - side // 2, cx + side // 2, cy + side // 2))
face = crop.resize((BODY, BODY), Image.LANCZOS).convert("RGBA")

def squircle(size, n=5.0):
    s = size * SS
    t = (np.arange(s) + 0.5) / s * 2 - 1
    xx, yy = np.meshgrid(t, t)
    m = (np.abs(xx) ** n + np.abs(yy) ** n) <= 1
    return Image.fromarray((m * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)

mask = squircle(BODY)
face.putalpha(mask)

# 细描边：让白色图标在浅色背景上也有清晰轮廓
inner = mask.filter(ImageFilter.MinFilter(3))
ring = ImageChops.subtract(mask, inner).point(lambda v: int(v * 0.10))
edge = Image.new("RGBA", (BODY, BODY), (0, 0, 0, 0))
edge.putalpha(ring)
face = Image.alpha_composite(face, edge)

canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
off = (CANVAS - BODY) // 2
# macOS 模板投影：向下 12px，模糊 14px，30% 黑
sh = Image.new("L", (CANVAS, CANVAS), 0)
sh.paste(mask.point(lambda v: int(v * 0.30)), (off, off + 12))
sh = sh.filter(ImageFilter.GaussianBlur(14))
shadow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
shadow.putalpha(sh)
canvas = Image.alpha_composite(canvas, shadow)
canvas.alpha_composite(face, (off, off))
canvas.save(out)

# 应用内品牌标记：不带阴影与留白的满版 squircle
face.save(out.replace(".png", "-face.png"))
