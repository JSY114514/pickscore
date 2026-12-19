# -*- coding: utf-8 -*-
"""v0.26.1 简谱遮挡 / 延音弧几何自检（不看截图，直接量 SVG 坐标）。

检查四类：
  ① 八度点（r=1.7 圆）与任何数字字形重叠（旧版固定 22px 行距，上层数字的下加点会压进下层数字）
  ② 变音记号（♭/♯）与别的数字（或别的记号）重叠
  ③ 同列数字行距不够（上/下数字字形相压）
  ④ 小节内延音弧两端不等高（锯齿）——修复后只对单音旋律画弧，y1 必须 == y2
"""
import glob
import json
import re
import sys

sys.path.insert(0, r"D:\拾谱\server")
import jianpu as JI

DIGIT_RE = re.compile(r'<text x="([\d.-]+)" y="([\d.-]+)" font-size="20" font-weight="600"[^>]*>(\w)</text>')
ACC_RE = re.compile(r'<text x="([\d.-]+)" y="([\d.-]+)" font-size="12.5"[^>]*text-anchor="end">([^<]+)</text>')
DOT_RE = re.compile(r'<circle cx="([\d.-]+)" cy="([\d.-]+)" r="1\.7"')
GRDOT_RE = re.compile(r'<circle cx="([\d.-]+)" cy="([\d.-]+)" r="1\.1"')
TIE_RE = re.compile(r'<path d="M([\d.-]+) ([\d.-]+) C[\d.-]+ [\d.-]+, [\d.-]+ [\d.-]+, ([\d.-]+) ([\d.-]+)" fill="none" stroke="#1A1D23" stroke-width="1\.[12]"')


def boxes(svg):
    # 20px 粗体数字：字高（cap height）≈14.4，半宽 ≈5.4；12.5px ♭/♯ 以 end 锚在 x，宽 ≈6.4 高 ≈9.6
    digits = [(float(x), float(y)) for x, y, _d in DIGIT_RE.findall(svg)]
    accs = [(float(x), float(y)) for x, y, _a in ACC_RE.findall(svg)]
    dots = [(float(x), float(y)) for x, y in DOT_RE.findall(svg)]
    gdots = [(float(x), float(y)) for x, y in GRDOT_RE.findall(svg)]
    ties = [(float(a), float(b), float(c), float(d)) for a, b, c, d in TIE_RE.findall(svg)]
    return digits, accs, dots, gdots, ties


def dot_hits_digit(dots, digits, pad=0.05):
    hits = []
    for cx, cy in dots:
        for dx, dy in digits:
            if abs(cx - dx) <= 5.4 + 1.7 + pad and (dy - 14.4 - 1.7 - pad) <= cy <= (dy + 1.7 + pad):
                hits.append((cx, cy, dx, dy))
    return hits


def acc_hits_digit(accs, digits, pad=0.05):
    hits = []
    for ax, ay in accs:
        for dx, dy in digits:
            # 记号盒 x∈[ax-6.4, ax]，y∈[ay-9.6, ay+0.5]；数字盒 x∈[dx-5.4, dx+5.4]，y∈[dy-14.4, dy]
            if (ax - 6.4) <= dx + 5.4 + pad and ax >= dx - 5.4 - pad \
                    and (ay - 9.6) <= dy + pad and ay + 0.5 >= dy - 14.4 - pad:
                hits.append((ax, ay, dx, dy))
    return hits


def digit_hits_digit(digits):
    hits = []
    n = len(digits)
    for i in range(n):
        ax, ay = digits[i]
        for j in range(i + 1, n):
            bx, by = digits[j]
            if abs(ax - bx) < 10.9 and abs(ay - by) < 14.3:
                hits.append((ax, ay, bx, by))
    return hits


def tie_jumps(ties):
    return [(a, b, c, d) for a, b, c, d in ties if abs(d - b) > 0.01]


CHORD_RE = re.compile(r'<text x="([\d.-]+)" y="([\d.-]+)" font-size="12\.5" font-weight="600" fill="#1A1D23" fill-opacity="\.82">([^<]+)</text>')


def chord_hits(svg):
    """和弦符号（系统上方一层）同行是否重叠：按 _text_w 估宽，间距 < 4px 记一次。"""
    rows = {}
    hits = 0
    for x, y, label in CHORD_RE.findall(svg):
        rows.setdefault(round(float(y), 1), []).append((float(x), label))
    for y, arr in rows.items():
        arr.sort()
        for (x1, l1), (x2, _l2) in zip(arr, arr[1:]):
            if x1 + JI._text_w(l1, 12.5) > x2 + 4.0:
                hits += 1
    return hits


def check(svg, tag):
    digits, accs, dots, gdots, ties = boxes(svg)
    r = {
        "dot×digit": dot_hits_digit(dots, digits),
        "acc×digit": acc_hits_digit(accs, digits),
        "digit×digit": digit_hits_digit(digits),
        "tie_jump": tie_jumps(ties),
    }
    ch = [chord_hits(svg)] if chord_hits(svg) else []
    if ch:
        r["chord×chord"] = ch
    bad = {k: len(v) for k, v in r.items() if v}
    print(("  ✗ " if bad else "  ✓ ") + tag + "  digits=%d dots=%d ties=%d" % (len(digits), len(dots), len(ties))
          + ("  " + str(bad) if bad else ""))
    return bad


def main():
    total_bad, n = 0, 0
    for fp in sorted(glob.glob(r"D:\拾谱\server\scores\*.json")):
        d = json.load(open(fp, encoding="utf-8"))
        rr = d.get("result") or {}
        notes = rr.get("notes")
        if not notes:
            continue
        ts = d.get("timeSig") or {"beats": 4, "unit": 4}
        for hand in ("both", "right", "left"):
            svg = JI.render_jianpu(notes, bpm=float(d.get("bpm") or 120), key_name=d.get("keyName") or "C",
                                   time_sig=(ts["beats"], ts["unit"]), width=1120, title=d.get("title") or "",
                                   sub=rr.get("gridSubdiv") or 4, chords=rr.get("chords") or {},
                                   tempo_marks=rr.get("tempoMarks") or {}, hand=hand)
            bad = check(svg, "%s %s" % (d["id"][-6:], hand))
            total_bad += sum(bad.values())
            n += 1

    # 合成用例：三音和弦（上中下各带 1/2/3 个下加点 + 上加点）+ 带 ♭ 的密集列 + 单音同音弧
    synth = []
    t = 0
    for k in range(8):
        for m, o in ((36 + k, 0), (48 + k, 0), (60 + k, 0)):
            synth.append({"start": t + k, "dur": 1, "midi": 33 + (k % 3) * 12 + k, "vel": 80})
        t += 1
    chords = [{"start": 0, "dur": 1, "midi": 33, "vel": 80}, {"start": 0, "dur": 1, "midi": 45, "vel": 80},
              {"start": 0, "dur": 1, "midi": 57, "vel": 80},
              {"start": 2, "dur": 1, "midi": 34, "vel": 80}, {"start": 2, "dur": 1, "midi": 46, "vel": 80},
              {"start": 4, "dur": 1, "midi": 59, "vel": 80},
              {"start": 6, "dur": 1, "midi": 64, "vel": 80}, {"start": 6, "dur": 1, "midi": 70, "vel": 80}]
    svg = JI.render_jianpu(chords, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="synth", sub=4)
    bad = check(svg, "synth 和弦")
    total_bad += sum(bad.values())
    n += 1
    print("用例 %d 个，失败 %d" % (n, total_bad))
    sys.exit(1 if total_bad else 0)


main()