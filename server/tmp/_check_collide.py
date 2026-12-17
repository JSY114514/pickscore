# -*- coding: utf-8 -*-
"""简谱 SVG 碰撞检测：数字 vs 八度点、数字 vs 数字、弧 vs 数字。

坐标直接用 SVG 的 user unit（viewBox 1120 宽），判定阈值按实际字号取。
"""
import io
import re
import sys
from collections import defaultdict

PATH = sys.argv[1] if len(sys.argv) > 1 else r"D:\拾谱\server\tmp\midi_png\user_final_jianpu.svg"
SVG = io.open(PATH, encoding="utf-8").read()

# 数字：font-size="20"，text-anchor="middle"，x 是中心
digits = []
for m in re.finditer(
        r'<text x="([\d.\-]+)" y="([\d.\-]+)" font-size="20"[^>]*></text>' .replace("><", ">"),
        SVG):
    pass

# 实际写法是 <text ...>5</text>，逐个抓
for m in re.finditer(
        r'<text x="(-?[\d.]+)" y="(-?[\d.]+)" font-size="20"[^>]*>([^<]*)</text>', SVG):
    x, y, ch = float(m.group(1)), float(m.group(2)), m.group(3)
    if ch.strip():
        digits.append((x, y, ch, m.start()))

# 八度点
dots = []
for m in re.finditer(r'<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="1\.7"', SVG):
    dots.append((float(m.group(1)), float(m.group(2)), m.start()))

# 数字包围盒：中心 x，基线 y，20px 字 → 上伸 15、下伸 5
DW, DUP, DDN = 7.5, 15.0, 5.0
# 点的包围盒半径 1.7（放宽到 2.2 容差）
R = 2.2


def box_digit(x, y):
    return (x - DW, y - DUP, x + DW, y + DDN)


def box_dot(cx, cy):
    return (cx - R, cy - R, cx + R, cy + R)


def overlap(a, b, pad=0.0):
    return not (a[2] + pad <= b[0] or b[2] + pad <= a[0] or
                a[3] + pad <= b[1] or b[3] + pad <= a[1])


print("数字 %d 个，点 %d 个" % (len(digits), len(dots)))

# 1) 点压到别的数字（点自己的数字：同 x，且点在它下方或上方）
bad_dot = []
for cx, cy, _pos in dots:
    for x, y, ch, _p in digits:
        b = box_digit(x, y)
        if not overlap(box_dot(cx, cy), b):
            continue
        # 同一列且垂直相邻的点属于这个数字，不算冲突
        if abs(cx - x) < 1.0:
            continue
        bad_dot.append((cx, cy, x, y, ch))
print("① 点压到别的数字:", len(bad_dot))
for t in bad_dot[:10]:
    print("   点(%.0f,%.0f) 压 数字 %s(%.0f,%.0f)" % t)

# 2) 数字与数字水平重叠（同 y 附近、x 距离 < 字宽）
bad_dig = []
for i in range(len(digits)):
    xi, yi, ci, _ = digits[i]
    for j in range(i + 1, len(digits)):
        xj, yj, cj, _ = digits[j]
        if abs(yi - yj) > 8:          # 不同层（和弦）不比较
            continue
        if abs(xi - xj) < 11.0:       # 两字中心距 < 11 就挤
            bad_dig.append((xi, yi, ci, xj, cj))
print("② 同一水平线上数字中心距 < 11px:", len(bad_dig))
for t in bad_dig[:10]:
    print("   %s(%.0f) 与 %s(%.0f) 同高 y=%.0f" % (t[2], t[0], t[4], t[3], t[1]))

# 3) 弧穿过数字：取 path 的起点终点做直线近似，检查是否穿过任何数字 bbox
arcs = re.findall(
    r'<path d="M(-?[\d.]+) (-?[\d.]+) C[^"]*?(-?[\d.]+) (-?[\d.]+)" fill="none" '
    r'stroke="[^"]+" stroke-width="1\.[12]"', SVG)
print("弧 %d 条" % len(arcs))
bad_arc = []
for x1, y1, x2, y2 in arcs:
    x1, y1, x2, y2 = float(x1), float(y1), float(x2), float(y2)
    # 弧顶大致在两端之间、比两端高 6~9px；采样 9 个点
    for k in range(1, 9):
        t = k / 9.0
        px = x1 + (x2 - x1) * t
        # 三次贝塞尔的控制点都在两端上方 8~9，近似抛物线
        drop = 8.0 * 4 * t * (1 - t)
        py = (y1 + (y2 - y1) * t) - drop
        for x, y, ch, _p in digits:
            b = box_digit(x, y)
            if b[0] < px < b[2] and b[1] < py < b[3]:
                bad_arc.append((x1, y1, x2, y2, ch, x, y))
                break
print("③ 弧穿过数字:", len(bad_arc))
for t in bad_arc[:10]:
    print("   弧(%.0f,%.0f)->(%.0f,%.0f) 穿过 %s(%.0f,%.0f)" % t)

# 4) 八度点压在减时线上（减时线 y = 基线+8+l*4.6，点不该和它相交）
underlines = []
for m in re.finditer(
        r'<line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)" '
        r'stroke="[^"]+" stroke-width="1\.4"', SVG):
    x1, y1, x2, y2 = (float(m.group(i)) for i in range(1, 5))
    if abs(y1 - y2) < 0.01:          # 只取水平线
        underlines.append((min(x1, x2), y1, max(x1, x2), y2))
print("减时线 %d 条" % len(underlines))
bad_du = []
for cx, cy, _p in dots:
    db = box_dot(cx, cy)
    for (x1, y1, x2, y2) in underlines:
        lb = (x1, y1 - 0.7, x2, y2 + 0.7)
        # 重叠深度超过 1.5px 才算真压上；0.2px 的擦边视觉上无感
        ox = min(db[2], lb[2]) - max(db[0], lb[0])
        oy = min(db[3], lb[3]) - max(db[1], lb[1])
        if ox > 0 and oy > 1.5:
            bad_du.append((cx, cy, x1, y1, oy))
print("④ 点压在减时线上:", len(bad_du))
for t in bad_du[:10]:
    print("   点(%.0f,%.0f) 与减时线 x=%.0f.. y=%.0f" % t)

# 5) 双声部大括号是否包住内容（stroke-width=1.6 的那条 path）
braces = re.findall(
    r'<path d="M(-?[\d.]+) (-?[\d.]+) C[^"]*?(-?[\d.]+) (-?[\d.]+)" '
    r'fill="none" stroke="[^"]+" stroke-width="1\.6"', SVG)
print("大括号 %d 条" % len(braces))
all_y = [y for _x, y, _c, _p in digits] + [cy for _cx, cy, _p in dots]
bad_brace = []
for x1, y1, x2, y2 in braces:
    y1, y2 = float(y1), float(y2)
    # 归组窗口不能太宽：行与行基线只差 50~90px，±40 会把上一行的数字拉进来误报。
    # 数字基线以上最多 DIGIT_UP(15) + 几个八度点，30 足够覆盖本行。
    inside = [y for y in all_y if y1 - 30 <= y <= y2 + 30]
    if not inside:
        continue
    body = [y for y in inside if y1 <= y <= y2]
    over = [y for y in inside if y < y1 - 0.5 or y > y2 + 0.5]
    # 只报明显越界（>8px），字体上下伸本来就有几像素
    over = [y for y in over if y < y1 - 8 or y > y2 + 8]
    if over:
        bad_brace.append((y1, y2, min(over), max(over), len(over)))
print("⑤ 大括号包不住的内容:", len(bad_brace))
for t in bad_brace[:8]:
    print("   括号 %.0f..%.0f，越界 y=%.0f..%.0f（%d 个图元）" % t)

print("⑥ 检测文件:", PATH)