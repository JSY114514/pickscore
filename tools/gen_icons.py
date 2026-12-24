# -*- coding: utf-8 -*-
"""拾谱 PICKSCORE 产品图标生成器（v0.69.0）

设计：与主按钮一致的 135° 薄荷绿 → 天蓝渐变底，单一白色「拾」字。
用法：python tools/gen_icons.py
输出：
  web/icons/icon-512.png、icon-192.png、apple-touch-icon.png
  tools/pack_assets/拾谱.ico（Windows 安装包 / 快捷方式）
  dist/_build/拾谱PICKSCORE/拾谱.ico（若打包目录存在则同步）
"""
import os
import pathlib
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB_ICONS = ROOT / "web" / "icons"
PACK_ASSETS = ROOT / "tools" / "pack_assets"
PACK_DIR = ROOT / "dist" / "_build" / "拾谱PICKSCORE"

# 与 web/style.css 主按钮 .btn.primary 一致
C1 = (111, 227, 196)   # --mint #6FE3C4
C2 = (140, 180, 255)   # --blue #8CB4FF
TEXT = (255, 255, 255)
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


def gradient_bg(size, c1=C1, c2=C2):
    """135deg 线性渐变：左上 -> 右下。"""
    bg = Image.new("RGB", (size, size), c1)
    px = bg.load()
    denom = 2 * (size - 1)
    for y in range(size):
        for x in range(size):
            t = (x + y) / denom
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
            )
    return bg


def draw_glyph(canvas, size, glyph_ratio=0.61, shadow=True, fill=TEXT):
    """在 RGBA 画布中央绘制白色「拾」，带极轻阴影保证小尺寸可读。"""
    f = pick_font(int(size * glyph_ratio))
    tmp = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    bb = d.textbbox((0, 0), "拾", font=f)
    w, h = bb[2] - bb[0], bb[3] - bb[1]
    x = (size - w) // 2 - bb[0]
    y = (size - h) // 2 - bb[1]
    if shadow:
        sh = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.text((x, y + max(2, int(size * 0.010))), "拾", font=f, fill=(18, 45, 105, 105))
        sh = sh.filter(ImageFilter.GaussianBlur(max(2, int(size * 0.017))))
        canvas.alpha_composite(sh)
    d2 = ImageDraw.Draw(canvas)
    d2.text((x, y), "拾", font=f, fill=fill + (255,))
    return canvas


def make_icon(size):
    bg = gradient_bg(size).convert("RGBA")
    return draw_glyph(bg, size).convert("RGB")


def main():
    WEB_ICONS.mkdir(parents=True, exist_ok=True)
    master = make_icon(1024)
    master.resize((512, 512), Image.LANCZOS).save(WEB_ICONS / "icon-512.png", optimize=True)
    master.resize((192, 192), Image.LANCZOS).save(WEB_ICONS / "icon-192.png", optimize=True)
    master.resize((180, 180), Image.LANCZOS).save(WEB_ICONS / "apple-touch-icon.png", optimize=True)

    ico_paths = [PACK_ASSETS / "拾谱.ico"]
    if PACK_DIR.is_dir():
        ico_paths.append(PACK_DIR / "拾谱.ico")
    for p in ico_paths:
        p.parent.mkdir(parents=True, exist_ok=True)
        master.save(p, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons ok:", [str(p.relative_to(ROOT)) for p in [WEB_ICONS / "icon-512.png", WEB_ICONS / "icon-192.png", WEB_ICONS / "apple-touch-icon.png"] + ico_paths])


if __name__ == "__main__":
    main()