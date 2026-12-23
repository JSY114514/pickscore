# -*- coding: utf-8 -*-
"""从 web/icons/icon-512.png 生成 Android 启动图标与启动图（配色 #070A12）。"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(os.path.dirname(ROOT), "web", "icons", "icon-512.png")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
BG = (7, 10, 18, 255)
icon = Image.open(SRC).convert("RGBA")

# 1) 传统 mipmap 图标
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
    # 自适应前景 108dp，图形放在中心 62% 安全区
    canvas_px = int(108 * k)
    fg = Image.new("RGBA", (canvas_px, canvas_px), (0, 0, 0, 0))
    inner = int(canvas_px * 0.62)
    small = icon.resize((inner, inner), Image.LANCZOS)
    fg.paste(small, ((canvas_px - inner) // 2, (canvas_px - inner) // 2), small)
    fg.save(os.path.join(folder, "ic_launcher_foreground.png"))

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