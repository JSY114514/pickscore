# -*- coding: utf-8 -*-
"""v0.46.0：生成手机 PWA 图标（192 / 512 / apple-touch-icon 180）。"""
import math
import pathlib
from PIL import Image, ImageDraw, ImageFilter

OUT = pathlib.Path(r"D:\拾谱\web\icons")
OUT.mkdir(parents=True, exist_ok=True)
S = 1024


def radial_glow(size, center, radius, color, strength):
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = im.load()
    cx, cy = center
    r2 = radius * radius
    for y in range(size):
        dy = y - cy
        for x in range(size):
            d2 = (x - cx) ** 2 + dy * dy
            if d2 < r2:
                t = 1 - math.sqrt(d2 / r2)
                a = int(255 * strength * (t ** 1.7))
                px[x, y] = (color[0], color[1], color[2], a)
    return im


def make_icon():
    # 纵向渐变底
    bg = Image.new("RGBA", (S, S), (0, 0, 0, 255))
    px = bg.load()
    for y in range(S):
        t = y / (S - 1)
        r = int(12 * (1 - t) + 5 * t)
        g = int(21 * (1 - t) + 8 * t)
        b = int(38 * (1 - t) + 15 * t)
        for x in range(S):
            px[x, y] = (r, g, b, 255)
    # 两团柔光
    bg.alpha_composite(radial_glow(S, (330, 300), 620, (111, 227, 196), 0.26))
    bg.alpha_composite(radial_glow(S, (760, 720), 520, (140, 180, 255), 0.22))

    d = ImageDraw.Draw(bg, "RGBA")
    # 细金边
    d.rounded_rectangle((54, 54, S - 54, S - 54), radius=190, outline=(245, 200, 122, 70), width=8)
    d.rounded_rectangle((78, 78, S - 78, S - 78), radius=170, outline=(255, 255, 255, 18), width=3)

    # 五线谱（斜向轻微上扬）
    staff = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(staff, "RGBA")
    for i in range(5):
        y = 300 + i * 54
        sd.line((190, y + 24, 834, y - 24), fill=(245, 200, 122, 150 if i in (0, 4) else 95), width=6 if i in (0, 4) else 4)
    staff = staff.rotate(-4, resample=Image.BICUBIC, center=(512, 408))
    bg.alpha_composite(staff)

    # 符头（椭圆旋转成音符）
    def note_head(fill, size=(176, 128), rot=20):
        h = Image.new("RGBA", (size[0] + 20, size[1] + 20), (0, 0, 0, 0))
        hd = ImageDraw.Draw(h)
        hd.ellipse((10, 14, size[0] + 10, size[1] + 14), fill=fill)
        return h.rotate(rot, resample=Image.BICUBIC, expand=True)

    head_l = note_head((111, 227, 196, 255))
    head_r = note_head((140, 180, 255, 255))
    bg.alpha_composite(head_l, (236, 610))
    bg.alpha_composite(head_r, (566, 566))

    # 符干 + 符杠
    d = ImageDraw.Draw(bg, "RGBA")
    # 左符干
    d.line((398, 660, 430, 330), fill=(245, 248, 255, 245), width=34)
    d.ellipse((412, 312, 448, 348), fill=(245, 248, 255, 245))
    # 右符干
    d.line((728, 616, 760, 286), fill=(245, 248, 255, 245), width=34)
    d.ellipse((742, 268, 778, 304), fill=(245, 248, 255, 245))
    # 粗符杠（略斜）
    d.polygon([(414, 320), (778, 274), (778, 348), (414, 394)], fill=(245, 248, 255, 245))
    # 高光
    d.line((432, 328, 760, 288), fill=(255, 255, 255, 255), width=8)

    # 底部一条旋律弧线，增加“拾谱”流动感
    pts = []
    for i in range(0, 61):
        t = i / 60
        x = 190 + t * 644
        y = 830 - math.sin(t * math.pi) * 46 - math.sin(t * math.pi * 3) * 18
        pts.append((x, y))
    d.line(pts, fill=(111, 227, 196, 150), width=10, joint="curve")

    return bg.convert("RGB")


if __name__ == "__main__":
    base = make_icon()
    base.resize((512, 512), Image.LANCZOS).save(OUT / "icon-512.png", optimize=True)
    base.resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png", optimize=True)
    base.resize((180, 180), Image.LANCZOS).save(OUT / "apple-touch-icon.png", optimize=True)
    print("icons ok", [p.name for p in OUT.iterdir()])