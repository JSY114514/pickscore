# -*- coding: utf-8 -*-
"""批量：所有测试 MIDI → /api/rebuild → 简谱 SVG → 五项碰撞检测。

任一文件的任一项不为 0 就单独报出来，最后给汇总。
"""
import io
import json
import pathlib
import re
import subprocess
import sys

import requests

TMP = pathlib.Path(r"D:\拾谱\server\tmp")
OUT = TMP / "midi_png" / "batch"
OUT.mkdir(parents=True, exist_ok=True)

SARGS = TMP / "_midi2notes.js"
API = "http://127.0.0.1:8000/api/rebuild"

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


def run_one(mid, sub=4):
    r = subprocess.run(["node", str(SARGS), str(mid), str(sub)],
                       capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        return None, "解析失败: " + (r.stderr or "")[:200]
    data = json.loads(r.stdout)
    body = {"notes": data["notes"], "bpm": data["bpm"],
            "keyName": data["keyName"], "keyFifths": data["keyFifths"],
            "timeSig": data["timeSig"], "title": mid.stem,
            "pedals": [], "chords": [], "gridTimes": [],
            "gridSubdiv": data["sub"], "tempoMarks": {}}
    resp = requests.post(API, json=body, timeout=300)
    if resp.status_code != 200:
        return None, "HTTP %d: %s" % (resp.status_code, resp.text[:160])
    svg = resp.json().get("jianpuSvg") or ""
    if not svg:
        return None, "简谱为空（后端渲染异常）"
    return svg, None


files = sorted((TMP / "midi_test").glob("*.mid")) + sorted((TMP / "midi_bad").glob("*.mid"))
print("待测 %d 个文件\n" % len(files))
tot = [0, 0, 0, 0, 0]
fails = []
for f in files:
    svg, err = run_one(f)
    if err:
        # 纯鼓等被拒绝属预期
        if "鼓轨" in err or "SMPTE" in err:
            print("%-22s 跳过（%s）" % (f.name, "鼓轨拒绝" if "鼓轨" in err else "SMPTE 拒绝"))
            continue
        print("%-22s ✗ %s" % (f.name, err))
        fails.append((f.name, err))
        continue
    (OUT / (f.stem + ".svg")).write_text(svg, encoding="utf-8")
    n1, n2, n3, n4, n5, det = check(svg)
    for i, v in enumerate((n1, n2, n3, n4, n5)):
        tot[i] += v
    flag = "✓" if (n1 + n2 + n3 + n4 + n5) == 0 else "✗"
    print("%-22s %s  ①%d ②%d ③%d ④%d ⑤%d   %d 字" % (f.name, flag, n1, n2, n3, n4, n5, len(svg)))
    for d in det[:3]:
        print("      " + d)

print("\n汇总 ①%d ②%d ③%d ④%d ⑤%d   失败 %d" % (tot[0], tot[1], tot[2], tot[3], tot[4], len(fails)))
sys.exit(0 if (sum(tot) == 0 and not fails) else 1)