# -*- coding: utf-8 -*-
"""谱刻 PICKSCORE 产品图标生成器（v0.80.0）

设计：保留原图标（薄荷绿→天蓝渐变底 + 白「刻」字），只把四角改成圆角方（squircle），
不更换图形、配色与字形。方形母版见 tools/pack_assets/icon_square_master.png。
用法：python tools/gen_icons.py
输出：
  web/icons/icon-512.png、icon-192.png（圆角透明底，PWA any / 任务栏 / 网页 favicon）
  web/icons/apple-touch-icon.png（不透明满版，iOS 自动套圆角）
  web/icons/icon-maskable-512.png、icon-maskable-192.png（不透明满版 + 安全区，Android/PWA maskable）
  tools/pack_assets/谱刻.ico（Windows 安装包 / 快捷方式）
  dist/_build/谱刻PICKSCORE/谱刻.ico（若打包目录存在则同步）
"""
import os
import pathlib

import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB_ICONS = ROOT / "web" / "icons"
PACK_ASSETS = ROOT / "tools" / "pack_assets"
PACK_DIR = ROOT / "dist" / "_build" / "谱刻PICKSCORE"
MASTER_PATH = PACK_ASSETS / "icon_square_master.png"

C_MINT = (111, 226, 196)     # 左上薄荷绿
C_BLUE = (139, 180, 254)     # 右下天蓝


def _lerp(a, b, t):
    return np.array(a, dtype=np.float32)[None, None, :] + (
        np.array(b, dtype=np.float32)[None, None, :] - np.array(a, dtype=np.float32)[None, None, :]
    ) * t[..., None]


def _bg_array(n):
    """与原图标一致的左上→右下线性渐变底（不透明）。"""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    t = (xx + yy) / (2.0 * max(1, n - 1))
    arr = _lerp(C_MINT, C_BLUE, t)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")


def _squircle_mask(n, p=5.0):
    """透明圆角遮罩：超椭圆 n=5，比普通圆角更接近系统图标 squircle 观感。"""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    c = (n - 1) / 2.0
    x = (xx - c) / c
    y = (yy - c) / c
    d = np.abs(x) ** p + np.abs(y) ** p
    m = np.clip((1 - d) * (n / 46.0), 0, 1)
    return Image.fromarray((m * 255).astype(np.uint8), "L")


def _master_rgba():
    return Image.open(MASTER_PATH).convert("RGBA")


def render_icon(size, rounded=True, scale=1.0, with_mark=True):
    """生成 PNG 图标：
    rounded=True  透明圆角 squircle；
    rounded=False 不透明满版（iOS / maskable / Android 背景）；
    scale<1 时把原图标等比缩到中心安全区，外圈用同色渐变补齐。
    """
    if with_mark:
        if scale == 1.0:
            base = _master_rgba().resize((size, size), Image.LANCZOS)
        else:
            base = _bg_array(size)
            sz = max(1, int(round(size * scale)))
            ic = _master_rgba().resize((sz, sz), Image.LANCZOS)
            off = ((size - sz) // 2, (size - sz) // 2)
            base.alpha_composite(ic, off)
    else:
        base = _bg_array(size)
    if rounded:
        base.putalpha(_squircle_mask(size, 5.0))
    return base


def _glyph_layer(n):
    """从方形母版提取透明底白「刻」字（供 Android 自适应图标前景用）。"""
    master = _master_rgba().resize((n, n), Image.LANCZOS)
    m = np.asarray(master.convert("RGB"), dtype=np.float32)
    bg = np.asarray(_bg_array(n).convert("RGB"), dtype=np.float32)
    # 白字比背景更亮：按最暗通道判断，并留 10 级阈值滤掉母版渐变自身的抖动噪点；阴影部分忽略
    m_min = np.asarray(master.convert("RGB"), dtype=np.float32).min(axis=2)
    bg_min = np.asarray(_bg_array(n).convert("RGB"), dtype=np.float32).min(axis=2)
    a = np.clip((m_min - bg_min - 10.0) / np.maximum(1.0, 255.0 - bg_min), 0.0, 1.0)
    out = np.zeros((n, n, 4), dtype=np.uint8)
    out[..., 0:3] = 255
    out[..., 3] = np.clip(a * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def render_foreground(size, scale=0.70):
    """Android 自适应图标前景：透明底只放缩到安全区的「刻」字（由系统遮罩裁切）。"""
    g = _glyph_layer(512)
    sz = max(1, int(round(size * scale)))
    g2 = g.resize((sz, sz), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    off = ((size - sz) // 2, (size - sz) // 2)
    out.alpha_composite(g2, off)
    return out


def main():
    WEB_ICONS.mkdir(parents=True, exist_ok=True)
    master = render_icon(512, rounded=True)
    master.save(WEB_ICONS / "icon-512.png", optimize=True)
    master.resize((192, 192), Image.LANCZOS).save(WEB_ICONS / "icon-192.png", optimize=True)
    # iOS / PWA maskable 必须不透明满版；maskable 标记缩到安全区
    render_icon(180, rounded=False).convert("RGB").save(WEB_ICONS / "apple-touch-icon.png", optimize=True)
    render_icon(512, rounded=False, scale=0.82).convert("RGB").save(WEB_ICONS / "icon-maskable-512.png", optimize=True)
    render_icon(192, rounded=False, scale=0.82).convert("RGB").save(WEB_ICONS / "icon-maskable-192.png", optimize=True)

    ico_paths = [PACK_ASSETS / "谱刻.ico"]
    if PACK_DIR.is_dir():
        ico_paths.append(PACK_DIR / "谱刻.ico")
    for p in ico_paths:
        p.parent.mkdir(parents=True, exist_ok=True)
        master.save(p, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons ok:", [str(p.relative_to(ROOT)) for p in [
        WEB_ICONS / "icon-512.png", WEB_ICONS / "icon-192.png", WEB_ICONS / "apple-touch-icon.png",
        WEB_ICONS / "icon-maskable-512.png", WEB_ICONS / "icon-maskable-192.png"] + ico_paths])


if __name__ == "__main__":
    main()