# -*- coding: utf-8 -*-
"""v0.35.0 指法标注碰撞检测：指法小字 vs 主数字 / 八度点 / 减时线 / 延音弧 / 其它指法字。
覆盖用户 1400 音样本 + 和弦/八度点/倚音/装饰音/连音 合成样本 × 简谱三模式 × 开/关指法。"""
import json, pathlib, re, requests

API = "http://127.0.0.1:8000"
DIG_RE = re.compile(r'<text x="(-?[\d.]+)" y="(-?[\d.]+)" font-size="20"[^>]*>([^<]*)</text>')
FING_RE = re.compile(r'<text x="(-?[\d.]+)" y="(-?[\d.]+)" font-size="9\.5"[^>]*fill-opacity="\.92"[^>]*>([1-5])</text>')
DOT_RE = re.compile(r'<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="1\.7"')
UL_RE = re.compile(r'<line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)" stroke="[^"]+" stroke-width="1\.4"')
ARC_RE = re.compile(r'<path d="M(-?[\d.]+) (-?[\d.]+) C[^"]*?(-?[\d.]+) (-?[\d.]+)" fill="none" stroke="[^"]+" stroke-width="1\.[12]"')


def overlap(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def check(svg):
    digits = [(float(x), float(y), ch) for x, y, ch in DIG_RE.findall(svg) if ch.strip()]
    fingers = [(float(x), float(y), ch) for x, y, ch in FING_RE.findall(svg)]
    dots = [(float(x), float(y)) for x, y in DOT_RE.findall(svg)]
    ulines = [(float(a), float(b), float(c)) for a, b, c, d in UL_RE.findall(svg) if abs(float(b) - float(d)) < 0.01]
    arcs = [(float(a), float(b), float(c), float(d)) for a, b, c, d in ARC_RE.findall(svg)]
    det = []
    # 指法框：宽 ~10（3 位数 9.5px 字宽约 5.3 + 余量），基线 y，字顶 y-8，字底 y+1
    fbox = lambda x, y: (x - 5.0, y - 8.5, x + 5.0, y + 1.0)
    # ① 指法 vs 主数字（主数字框沿用 _test_hand_collide 口径：中心 ±7.5，顶 y-15，底 y+5）
    n1 = 0
    for fx, fy, fc in fingers:
        b = fbox(fx, fy)
        for x, y, ch in digits:
            d = (x - 7.5, y - 15.0, x + 7.5, y + 5.0)
            if overlap(b, d):
                n1 += 1
                det.append("①指法%s(%.0f,%.0f)压数字%s(%.0f,%.0f)" % (fc, fx, fy, ch, x, y))
                break
    # ② 指法 vs 八度点
    n2 = 0
    for fx, fy, fc in fingers:
        b = fbox(fx, fy)
        for cx, cy in dots:
            db = (cx - 1.7, cy - 1.7, cx + 1.7, cy + 1.7)
            if overlap(b, db):
                n2 += 1
                det.append("②指法%s(%.0f,%.0f)压八度点(%.0f,%.0f)" % (fc, fx, fy, cx, cy))
                break
    # ③ 指法 vs 指法
    n3 = 0
    for i in range(len(fingers)):
        xi, yi, ci = fingers[i]
        for j in range(i + 1, len(fingers)):
            xj, yj, cj = fingers[j]
            if abs(xi - xj) < 8.0 and abs(yi - yj) < 9.0:
                n3 += 1
                det.append("③指法%s(%.0f,%.0f)压指法%s(%.0f,%.0f)" % (ci, xi, yi, cj, xj, yj))
    # ④ 指法 vs 减时线
    n4 = 0
    for fx, fy, fc in fingers:
        b = fbox(fx, fy)
        for x1, yy, x2 in ulines:
            lb = (x1, yy - 0.9, x2, yy + 0.9)
            if overlap(b, lb):
                n4 += 1
                det.append("④指法%s(%.0f,%.0f)压减时线(%.0f,%.0f)" % (fc, fx, fy, x1, yy))
                break
    # ⑤ 延音弧穿指法（按二次拱近似：端点 + 中点抬 8*4*t(1-t)）
    n5 = 0
    for x1, y1, x2, y2 in arcs:
        hit = False
        for k in range(1, 10):
            t = k / 10.0
            px = x1 + (x2 - x1) * t
            py = (y1 + (y2 - y1) * t) - 6.0 * 4 * t * (1 - t)
            for fx, fy, fc in fingers:
                if overlap((px - 0.5, py - 0.5, px + 0.5, py + 0.5), fbox(fx, fy)):
                    n5 += 1
                    det.append("⑤弧(%.0f,%.0f)->(%.0f,%.0f)穿指法%s(%.0f,%.0f)" % (x1, y1, x2, y2, fc, fx, fy))
                    hit = True
                    break
            if hit:
                break
    return len(fingers), n1, n2, n3, n4, n5, det


def rebuild(notes, **kw):
    base = {"notes": notes, "bpm": 100, "keyName": "C", "keyFifths": 0,
            "timeSig": {"beats": 4, "unit": 4}, "title": "指法碰撞", "gridSubdiv": 8,
            "gridTimes": [], "autoSave": False, "handSpan": 12, "finger": True}
    base.update(kw)
    r = requests.post(API + "/api/rebuild", json=base, timeout=300)
    r.raise_for_status()
    return r.json().get("jianpuSvg") or ""


# 合成：和弦 / 八度点（高 + 低）/ 三连音 / 倚音 / 装饰音 / 跨小节延音 / 密集十六分
syn = []
t = 0
mel = [60, 62, 64, 65, 67, 69, 71, 72, 74, 72, 69, 67, 65, 64, 62, 60]
for m in mel:
    syn.append({"start": t, "dur": 4, "midi": m, "vel": 80}); t += 4
for ch in [(60, 64, 67), (48, 55), (65, 69, 72), (36, 48), (84, 88), (72, 84)]:
    for m in ch:
        syn.append({"start": t, "dur": 4, "midi": m, "vel": 80})
    t += 4
for m in [84, 86, 88, 89, 36, 38, 40, 41]:
    syn.append({"start": t, "dur": 2, "midi": m, "vel": 80}); t += 2
syn.append({"start": t, "dur": 8, "midi": 67, "vel": 80}); t += 8
syn.append({"start": t, "dur": 8, "midi": 67, "vel": 80}); t += 8
# 倚音 + 装饰音 + 三连音 + 密集十六分
syn.append({"start": t, "dur": 8, "midi": 72, "vel": 80, "gr": [71, 70]})
syn.append({"start": t, "dur": 8, "midi": 60, "vel": 80, "orn": "trill"})
t += 8
for k in range(3):
    syn.append({"start": t, "dur": 2, "midi": [64, 67, 72][k], "vel": 80, "trip": 1, "tpos": k, "tb": t})
t += 8
for k in range(16):
    syn.append({"start": t + k, "dur": 1, "midi": [72, 74, 76, 77, 79, 81, 83, 84][k % 8], "vel": 80})
t += 16
for k in range(3):
    syn.append({"start": t, "dur": 2, "midi": [48, 55, 60][k], "vel": 80, "trip": 2, "tpos": k, "tb": t})

user = json.load(open(r"D:\拾谱\server\tmp\midi_bad\user_notes8.json", encoding="utf-8"))

cases = [("synth", syn), ("user1400", user)]
bad = 0
for name, notes in cases:
    for hand in ("both", "right", "left"):
        svg = rebuild(notes, hand=hand, finger=True)
        nf, n1, n2, n3, n4, n5, det = check(svg)
        tot = n1 + n2 + n3 + n4 + n5
        bad += tot
        print("%-9s %-5s 指法%4d  ①%d ②%d ③%d ④%d ⑤%d  %s" % (
            name, hand, nf, n1, n2, n3, n4, n5, "✓" if tot == 0 else "✗"))
        for d in det[:6]:
            print("      " + d)
        if nf == 0:
            print("      ✗ 没有指法标注")
            bad += 1
print("FAIL total =", bad)
raise SystemExit(1 if bad else 0)