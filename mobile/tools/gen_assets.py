# -*- coding: utf-8 -*-
"""从 web/icons/icon-512.png 生成 Android 启动图标与启动图（v0.68.5）。

图标：与主按钮一致的渐变色底 + 白色「拾」；
自适应图标（Android 8+）背景用渐变位图、前景只放「拾」字形，避免再次套一层圆角方块。
"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(os.path.dirname(ROOT), "web", "icons", "icon-512.png")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
BG = (7, 10, 18, 255)
C1 = (111, 227, 196)
C2 = (140, 180, 255)
icon = Image.open(SRC).convert("RGBA")
FONT_CANDIDATES = [
    r"C:\Windows\Fonts\Noto Sans SC Bold (TrueType).otf",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
]


def pick_font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def gradient_bg(size):
    bg = Image.new("RGB", (size, size), C1)
    px = bg.load()
    denom = 2 * (size - 1)
    for y in range(size):
        for x in range(size):
            t = (x + y) / denom
            px[x, y] = (
                int(C1[0] + (C2[0] - C1[0]) * t),
                int(C1[1] + (C2[1] - C1[1]) * t),
                int(C1[2] + (C2[2] - C1[2]) * t),
            )
    return bg


def glyph_canvas(size, ratio=0.42, shadow=True):
    """透明底 + 居中白色「拾」（自适应图标前景）。"""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    f = pick_font(int(size * ratio))
    tmp = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    bb = d.textbbox((0, 0), "拾", font=f)
    w, h = bb[2] - bb[0], bb[3] - bb[1]
    x = (size - w) // 2 - bb[0]
    y = (size - h) // 2 - bb[1]
    if shadow:
        sh = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.text((x, y + max(2, int(size * 0.010))), "拾", font=f, fill=(18, 45, 105, 100))
        sh = sh.filter(ImageFilter.GaussianBlur(max(1, int(size * 0.014))))
        canvas.alpha_composite(sh)
    ImageDraw.Draw(canvas).text((x, y), "拾", font=f, fill=(255, 255, 255, 255))
    return canvas


# 1) 传统 mipmap 图标 + 自适应图层
DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for d, k in DENS.items():
    px = int(48 * k)
    folder = os.path.join(RES, "mipmap-" + d)
    os.makedirs(folder, exist_ok=True)
    im = icon.resize((px, px), Image.LANCZOS)
    im.save(os.path.join(folder, "ic_launcher.png"))
    # 圆形 legacy 图标
    rnd = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    mask = Image.new("L", (px * 4, px * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, px * 4 - 1, px * 4 - 1), fill=255)
    mask = mask.resize((px, px), Image.LANCZOS)
    rnd.paste(im, (0, 0), mask)
    rnd.save(os.path.join(folder, "ic_launcher_round.png"))
    # 自适应图标 108dp：渐变背景 + 居中「拾」字形
    canvas_px = int(108 * k)
    gradient_bg(canvas_px).save(os.path.join(folder, "ic_launcher_bg.png"))
    glyph_canvas(canvas_px).save(os.path.join(folder, "ic_launcher_foreground.png"))

# 2) 启动图（深色底 + 居中图标 + 名称）
def font(size, bold=False):
    for p in (r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
              r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf"):
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()

SPLASH = {
    "drawable": (480, 320),
    "drawable-port-mdpi": (320, 480), "drawable-port-hdpi": (480, 800),
    "drawable-port-xhdpi": (720, 1280), "drawable-port-xxhdpi": (960, 1600),
    "drawable-port-xxxhdpi": (1280, 1920),
    "drawable-land-mdpi": (480, 320), "drawable-land-hdpi": (800, 480),
    "drawable-land-xhdpi": (1280, 720), "drawable-land-xxhdpi": (1600, 960),
    "drawable-land-xxxhdpi": (1920, 1280),
}
for folder, (w, h) in SPLASH.items():
    out = os.path.join(RES, folder)
    os.makedirs(out, exist_ok=True)
    im = Image.new("RGBA", (w, h), BG)
    dr = ImageDraw.Draw(im)
    m = min(w, h)
    s = int(m * 0.34)
    ic = icon.resize((s, s), Image.LANCZOS)
    x = (w - s) // 2
    y = int(h * 0.5 - s * 0.62)
    im.paste(ic, (x, y), ic)
    title = "拾谱 PICKSCORE"
    f1 = font(max(16, int(m * 0.052)), True)
    bb = dr.textbbox((0, 0), title, font=f1)
    dr.text(((w - (bb[2] - bb[0])) // 2, y + s + int(m * 0.05)), title, font=f1, fill=(236, 241, 250, 255))
    sub = "把声音变成谱子"
    f2 = font(max(11, int(m * 0.028)))
    bb2 = dr.textbbox((0, 0), sub, font=f2)
    dr.text(((w - (bb2[2] - bb2[0])) // 2, y + s + int(m * 0.13)), sub, font=f2, fill=(122, 214, 190, 255))
    im.convert("RGB").save(os.path.join(out, "splash.png"))
print("assets generated")