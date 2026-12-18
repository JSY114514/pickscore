# -*- coding: utf-8 -*-
"""用户那份 1400 音：三种分谱模式的简谱五项碰撞检测，并落盘 SVG 供截图。"""
import json
import pathlib
import sys

import requests

import re

DW, DUP, DDN, R = 7.5, 15.0, 5.0, 1.7


def box_digit(x, y):
    return (x - DW, y - DUP, x + DW, y + DDN)


def check(svg):
    """返回 (①点压字, ②字挤字, ③弧穿字, ④点压线, ⑤括号漏包, 明细)"""
    digits = []
    for m in re.finditer(r'<text x="(-?[\d.]+)" y="(-?[\d.]+)" font-size="20"[^>]*>([^<]*)</text>', svg):
        if m.group(3).strip():
            digits.append((float(m.group(1)), float(m.group(2)), m.group(3)))
    dots = [(float(a), float(b)) for a, b in
            re.findall(r'<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="1\.7"', svg)]
    arcs = re.findall(r'<path d="M(-?[\d.]+) (-?[\d.]+) C[^"]*?(-?[\d.]+) (-?[\d.]+)" fill="none" '
                      r'stroke="[^"]+" stroke-width="1\.[12]"', svg)
    ulines = []
    for m in re.finditer(r'<line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)" '
                         r'stroke="[^"]+" stroke-width="1\.4"', svg):
        x1, y1, x2, y2 = (float(m.group(i)) for i in range(1, 5))
        if abs(y1 - y2) < 0.01:
            ulines.append((min(x1, x2), y1, max(x1, x2)))
    braces = re.findall(r'<path d="M(-?[\d.]+) (-?[\d.]+) C[^"]*?(-?[\d.]+) (-?[\d.]+)" '
                        r'fill="none" stroke="[^"]+" stroke-width="1\.6"', svg)

    det = []

    # ① 点压到别的数字
    n1 = 0
    for cx, cy in dots:
        db = (cx - R, cy - R, cx + R, cy + R)
        for x, y, ch in digits:
            if abs(cx - x) < 1.0:
                continue
            b = box_digit(x, y)
            if db[0] < b[2] and b[0] < db[2] and db[1] < b[3] and b[1] < db[3]:
                n1 += 1
                det.append("①点(%.0f,%.0f)压%s(%.0f,%.0f)" % (cx, cy, ch, x, y))
                break

    # ② 同高数字中心距 <11
    n2 = 0
    for i in range(len(digits)):
        xi, yi, ci = digits[i]
        for j in range(i + 1, len(digits)):
            xj, yj, cj = digits[j]
            if abs(yi - yj) <= 8 and abs(xi - xj) < 11.0:
                n2 += 1
                det.append("②%s(%.0f)与%s(%.0f)中心距%.1f" % (ci, xi, cj, xj, abs(xi - xj)))

    # ③ 弧穿数字
    n3 = 0
    for x1, y1, x2, y2 in arcs:
        x1, y1, x2, y2 = float(x1), float(y1), float(x2), float(y2)
        hit = False
        for k in range(1, 9):
            t = k / 9.0
            px = x1 + (x2 - x1) * t
            py = (y1 + (y2 - y1) * t) - 8.0 * 4 * t * (1 - t)
            for x, y, ch in digits:
                b = box_digit(x, y)
                if b[0] < px < b[2] and b[1] < py < b[3]:
                    n3 += 1
                    det.append("③弧(%.0f,%.0f)->(%.0f,%.0f)穿%s(%.0f,%.0f)" % (x1, y1, x2, y2, ch, x, y))
                    hit = True
                    break
            if hit:
                break

    # ④ 点压减时线（重叠 >1.5px 才算）
    n4 = 0
    for cx, cy in dots:
        db = (cx - R, cy - R, cx + R, cy + R)
        for (x1, y1, x2) in ulines:
            lb = (x1, y1 - 0.7, x2, y1 + 0.7)
            ox = min(db[2], lb[2]) - max(db[0], lb[0])
            oy = min(db[3], lb[3]) - max(db[1], lb[1])
            if ox > 0 and oy > 1.5:
                n4 += 1
                det.append("④点(%.0f,%.0f)压线y=%.0f" % (cx, cy, y1))
                break

    # ⑤ 大括号漏包
    n5 = 0
    ys = [y for _x, y, _c in digits] + [cy for _cx, cy in dots]
    for x1, y1, x2, y2 in braces:
        y1, y2 = float(y1), float(y2)
        near = [y for y in ys if y1 - 40 <= y <= y2 + 40]
        if not near:
            continue
        over = [y for y in near if y < y1 - 8 or y > y2 + 8]
        if over:
            n5 += len(over)
            det.append("⑤括号%.0f..%.0f 越界%.0f..%.0f(%d)" % (y1, y2, min(over), max(over), len(over)))

    return n1, n2, n3, n4, n5, det



API = "http://127.0.0.1:8000"
OUT = pathlib.Path(r"D:\拾谱\server\tmp\midi_png")
notes = json.load(open(r"D:\拾谱\server\tmp\midi_bad\user_notes8.json", encoding="utf-8"))
base = {"notes": notes, "bpm": 100, "keyName": "Eb", "keyFifths": -3,
        "timeSig": {"beats": 4, "unit": 4}, "title": "13441875254438003", "gridSubdiv": 8,
        "gridTimes": [], "autoSave": False}
bad = 0
for h in ("both", "right", "left"):
    r = requests.post(API + "/api/rebuild", json=dict(base, hand=h), timeout=300)
    svg = r.json().get("jianpuSvg") or ""
    (OUT / ("jp_v21_%s.svg" % h)).write_text(svg, encoding="utf-8")
    n1, n2, n3, n4, n5, det = check(svg)
    tot = n1 + n2 + n3 + n4 + n5
    bad += tot
    print("%-6s %s  ①%d ②%d ③%d ④%d ⑤%d  %d 字" % (h, "✓" if tot == 0 else "✗", n1, n2, n3, n4, n5, len(svg)))
    for d in det[:5]:
        print("      " + d)
print("FAIL total =", bad)
if bad:
    raise SystemExit(1)