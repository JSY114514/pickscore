# -*- coding: utf-8 -*-
import os
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(ROOT), "tools"))
import gen_icons as GI  # noqa: E402
ASSETS = os.path.join(ROOT, "ios", "App", "App", "Assets.xcassets")
BG = (7, 10, 18)

# iOS AppIcon 1024x1024（不透明满版，不透明无 alpha；由系统套圆角）
ic = GI.render_icon(1024, rounded=False).convert("RGB")
ic.save(os.path.join(ASSETS, "AppIcon.appiconset", "AppIcon-512@2x.png"))

# 启动图 2732x2732
W = 2732
im = Image.new("RGB", (W, W), BG)
dr = ImageDraw.Draw(im)
s = 760
ic2 = GI.render_icon(s, rounded=True)
x = (W - s) // 2
y = int(W * 0.5 - s * 0.62)
im.paste(ic2, (x, y), ic2)
def font(size, bold=False):
    for p in (r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
              r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf"):
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()
f1 = font(132, True)
t = "谱刻 PICKSCORE"
bb = dr.textbbox((0, 0), t, font=f1)
dr.text(((W - (bb[2] - bb[0])) // 2, y + s + 120), t, font=f1, fill=(236, 241, 250))
f2 = font(72)
t2 = "把声音变成谱子"
bb2 = dr.textbbox((0, 0), t2, font=f2)
dr.text(((W - (bb2[2] - bb2[0])) // 2, y + s + 300), t2, font=f2, fill=(122, 214, 190))
for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
    im.save(os.path.join(ASSETS, "Splash.imageset", name))
print("ios assets ok")