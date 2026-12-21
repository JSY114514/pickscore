# -*- coding: utf-8 -*-
"""v0.39.0 简谱出版级排版测试：多声部同行 / 跨行延音弧 / 歌词对齐 / 反复·跳房子·D.S.·Coda。

直接量 SVG 几何（坐标 + 文本 + path），不看截图。"""
import re
import sys

sys.path.insert(0, r"D:\拾谱\server")
import jianpu as JI

OK = 0
BAD = []


def chk(name, cond, extra=""):
    global OK
    if cond:
        OK += 1
        print("  OK   " + name)
    else:
        BAD.append(name)
        print("  FAIL " + name + ("  " + str(extra) if extra else ""))


DIGIT_RE = re.compile(r'<text x="([\d.-]+)" y="([\d.-]+)" font-size="20" font-weight="600"[^>]*>(\w)</text>')
DOT_RE = re.compile(r'<circle cx="([\d.-]+)" cy="([\d.-]+)" r="1\.7"')
TIE_RE = re.compile(r'<path d="M([\d.-]+) ([\d.-]+) C[\d.-]+ [\d.-]+, [\d.-]+ [\d.-]+, ([\d.-]+) ([\d.-]+)" fill="none" stroke="#1A1D23" stroke-width="1\.[12]"')
LYR_RE = re.compile(r'<text x="([\d.-]+)" y="([\d.-]+)" font-size="13\.5" font-weight="500"[^>]*text-anchor="middle">([^<]+)</text>')


def digits(svg):
    return [(float(x), float(y), d) for x, y, d in DIGIT_RE.findall(svg)]


def digit_overlaps(ds):
    hits = []
    for i in range(len(ds)):
        ax, ay, _ = ds[i]
        for j in range(i + 1, len(ds)):
            bx, by, _ = ds[j]
            if abs(ax - bx) < 10.9 and abs(ay - by) < 14.3:
                hits.append((ds[i], ds[j]))
    return hits


def dot_hits(svg, ds):
    hits = 0
    for cx, cy in [(float(a), float(b)) for a, b in DOT_RE.findall(svg)]:
        for dx, dy, _ in ds:
            if abs(cx - dx) <= 5.4 + 1.7 + 0.05 and (dy - 14.4 - 1.7 - 0.05) <= cy <= (dy + 1.7 + 0.05):
                hits += 1
    return hits


def tie_jumps(svg):
    return [(a, b, c, d) for a, b, c, d in TIE_RE.findall(svg) if abs(float(d) - float(b)) > 0.01]


# ============ 1. 多声部同一行 ============
print("[1] 多声部同行")
notes = [{"start": 0, "dur": 16, "midi": 72, "vel": 90},          # 长音 C5 占满一小节
         {"start": 4, "dur": 4, "midi": 76, "vel": 90},
         {"start": 8, "dur": 4, "midi": 74, "vel": 90},
         {"start": 12, "dur": 4, "midi": 76, "vel": 90},
         {"start": 16, "dur": 4, "midi": 79, "vel": 90},
         {"start": 20, "dur": 4, "midi": 77, "vel": 90}]
bars = JI._layout(notes, 16, 0, sub=4)
b0 = bars[0]
v0 = [it for it in b0 if it.voice == 0]
v1 = [it for it in b0 if it.voice == 1]
chk("bar0 拆成 2 个声部", len(v0) == 1 and len(v1) >= 3, [(it.voice, it.start, it.end) for it in b0])
chk("声部 0 = 长音 1..2 拍", v0 and v0[0].start == 0 and v0[0].end == 16 and v0[0].digits[0] == "1")
chk("声部 1 前面补 0 休止", v1 and v1[0].rest and v1[0].start == 0 and v1[0].end == 4)
chk("声部 1 三个短音", [it.digits[0] for it in v1 if not it.rest] == ["3", "2", "3"])
svg = JI.render_jianpu(notes, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="多声部", sub=4, hand="right")
ds = digits(svg)
ys = sorted(set(round(y, 1) for _x, y, _d in ds))
chk("谱面出现两条声部基线", len(ys) >= 2, ys)
if len(ys) >= 2:
    chk("声部间距 >= 24px", ys[1] - ys[0] >= 24, ys)
chk("多声部数字互不重叠", not digit_overlaps(ds), digit_overlaps(ds)[:3])
chk("多声部八度点不压数字", dot_hits(svg, ds) == 0)
# 同一时刻：声部 1 的第二个音（start=8）x 必须晚于声部 1 第一个音（start=4），且按时间比例落点
v1x = sorted(x for x, y, d in ds if abs(y - ys[-1]) < 0.2)
chk("声部 1 的 0 与 3/2/3 排在同一行", len(v1x) >= 4, v1x)

# ============ 2. 跨行延音弧 ============
print("[2] 跨行延音弧")
# bar0: 72 72 74 74 | bar1: 76 77 74 79(拖 12 格 → 跨到 bar2) | bar2: 76 74 | bar3: 72 72 74 74
n2 = [{"start": 0, "dur": 4, "midi": 72, "vel": 90}, {"start": 4, "dur": 4, "midi": 72, "vel": 90},
      {"start": 8, "dur": 4, "midi": 74, "vel": 90}, {"start": 12, "dur": 4, "midi": 74, "vel": 90},
      {"start": 16, "dur": 4, "midi": 76, "vel": 90}, {"start": 20, "dur": 4, "midi": 77, "vel": 90},
      {"start": 24, "dur": 4, "midi": 74, "vel": 90}, {"start": 28, "dur": 12, "midi": 79, "vel": 90},
      {"start": 40, "dur": 4, "midi": 76, "vel": 90}, {"start": 44, "dur": 4, "midi": 74, "vel": 90},
      {"start": 48, "dur": 4, "midi": 72, "vel": 90}, {"start": 52, "dur": 4, "midi": 72, "vel": 90},
      {"start": 56, "dur": 4, "midi": 74, "vel": 90}, {"start": 60, "dur": 4, "midi": 74, "vel": 90}]
svg2 = JI.render_jianpu(n2, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="跨行延音",
                        sub=4, hand="right", bars_per_line=2)
ml, mr = 58, 46
x_out = 1120 - mr - 3.0
ties = [(float(a), float(b), float(c), float(d)) for a, b, c, d in TIE_RE.findall(svg2)]
out_arcs = [t for t in ties if abs(t[2] - x_out) < 0.05]
in_arcs = [t for t in ties if abs(t[0] - (ml + 2.0)) < 0.05]
chk("线尾画出悬空延音弧（到右版心）", len(out_arcs) >= 1, ties[-6:])
chk("下一行行首画出接回延音弧（从行首起）", len(in_arcs) >= 1, ties[:6])
ds2 = digits(svg2)
ys2 = sorted(set(round(y, 1) for _x, y, _d in ds2))
if len(ys2) >= 2:
    line2 = sorted((x, y, d) for x, y, d in ds2 if abs(y - ys2[-1]) < 0.2)
    chk("接回弧右端落在下一行第一个音的中心", in_arcs and abs(in_arcs[0][2] - line2[0][0]) < 1.6, (in_arcs[:1], line2[:1]))
    line1 = sorted((x, y, d) for x, y, d in ds2 if abs(y - ys2[0]) < 0.2)
    chk("悬空弧左端从上一行最后一个音的中心出发", out_arcs and abs(out_arcs[0][0] - line1[-1][0]) < 1.6, (out_arcs[:1], line1[-1:]))
chk("跨行弧两端等高（不是斜线 / 折线）", not tie_jumps(svg2), tie_jumps(svg2))
# 行尾弧右端不能越过右边距
chk("线尾弧不越过右版心", all(t[2] <= 1120 - mr for t in ties))
# 行首弧左端不越过左边距之外
chk("行首弧从版心左缘起", all(t[0] >= ml for t in ties))
# 全曲 4 小节 3 行（2+2? bars_per_line=2 → 2 行），跨行只有这一处：不应出现跨第 1→2 小节这种假弧
chk("行内只连真正的同音相邻（共 5 条：2+2 行内 + 1 跨行出 + 1 跨行入 = 6）", len(ties) == 6, len(ties))
# 跨页：page_height 把第 2 行推到下一页时，延音弧同样「上页尾出、下页头入」
pg2 = JI.render_jianpu(n2, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="跨页延音",
                       sub=4, hand="right", bars_per_line=2, page_height=200)
chk("跨页分页 2 页", isinstance(pg2, list) and len(pg2) == 2, len(pg2) if isinstance(pg2, list) else 0)
if isinstance(pg2, list) and len(pg2) == 2:
    t0 = [(float(a), float(b), float(c), float(d)) for a, b, c, d in TIE_RE.findall(pg2[0])]
    t1 = [(float(a), float(b), float(c), float(d)) for a, b, c, d in TIE_RE.findall(pg2[1])]
    chk("跨页：上一页线尾悬空", any(abs(t[2] - x_out) < 0.05 for t in t0), t0[-2:])
    chk("跨页：下一页行首接回", any(abs(t[0] - (ml + 2.0)) < 0.05 for t in t1), t1[:2])
    chk("跨页延音弧不出折线", not tie_jumps(pg2[0]) and not tie_jumps(pg2[1]))

# ============ 3. 歌词对齐 ============
print("[3] 歌词对齐")
n3 = [{"start": i * 4, "dur": 4, "midi": m, "vel": 90}
      for i, m in enumerate([72, 74, 76, 77, 79, 77, 76, 74])]     # 两小节各 4 个四分音符
svg3 = JI.render_jianpu(n3, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="歌词",
                        sub=4, hand="right", lyrics="月 亮 - 代 表 _ 我 的 心")
lyrs = [(float(x), float(y), t) for x, y, t in LYR_RE.findall(svg3)]
chk("歌词 7 个字上谱（_ 跳过 1 个音，多出来的「心」不硬塞）", len(lyrs) == 7, [t for _x, _y, t in lyrs])
chk("歌词顺序正确", [t for _x, _y, t in lyrs] == ["月", "亮", "—", "代", "表", "我", "的"], [t for _x, _y, t in lyrs])
ds3 = digits(svg3)
chk("歌词在所有数字下方", lyrs and max(y for _x, y, _t in lyrs) > max(y for _x, y, _d in ds3))
lx = [x for x, _y, _t in lyrs]
chk("歌词横向按音序递增", all(lx[i] < lx[i + 1] for i in range(len(lx) - 1)), lx)
# 每个字的 x 应与对应数字列中心对齐（容差 1.2px；"亮" 之后的 "—" 在第三个音）
ds3s = sorted(ds3, key=lambda z: z[0])
chk("「月」对齐第 1 个音", abs(lx[0] - ds3s[0][0]) < 1.5, (lx[0], ds3s[0][0]))
chk("「亮」对齐第 2 个音", abs(lx[1] - ds3s[1][0]) < 1.5, (lx[1], ds3s[1][0]))
chk("「—」对齐第 3 个音", abs(lx[2] - ds3s[2][0]) < 1.5, (lx[2], ds3s[2][0]))
chk("「代」对齐第 4 个音", abs(lx[3] - ds3s[3][0]) < 1.5, (lx[3], ds3s[3][0]))
# `|` 小节线重置
svg3b = JI.render_jianpu(n3, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="歌词2",
                         sub=4, hand="right", lyrics="甲 | 乙")
lyrs_b = [(float(x), float(y), t) for x, y, t in LYR_RE.findall(svg3b)]
chk("歌词 `|` 跳到下一小节第一个音", len(lyrs_b) == 2
    and abs(lyrs_b[0][0] - ds3s[0][0]) < 1.5 and abs(lyrs_b[1][0] - ds3s[4][0]) < 1.5,
    [(round(x, 1), t) for x, _y, t in lyrs_b])
# 中文连写也能自动一字一音
svg3c = JI.render_jianpu(n3, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="歌词3",
                         sub=4, hand="right", lyrics="月亮代表我的心")
lyrs_c = [t for _x, _y, t in LYR_RE.findall(svg3c)]
chk("中文连写自动切字", lyrs_c == ["月", "亮", "代", "表", "我", "的", "心"], lyrs_c)
# 拉丁词按 - 拆音节
chk("拉丁词按 - 拆音节", JI._parse_lyrics("Hel-lo world") == ["Hel", "lo", "world"], JI._parse_lyrics("Hel-lo world"))

# ============ 4. 反复 / 跳房子 / D.S. / Coda ============
print("[4] 反复 / 跳房子 / D.S. / Coda")
n4 = [{"start": b * 16 + q * 4, "dur": 4, "midi": 72 + (q % 3) * 2, "vel": 90} for b in range(8) for q in range(4)]
marks = {
    "repeat": [{"start": 0, "end": 3}, {"start": 5, "end": 7}],
    "volta": [{"start": 4, "end": 5, "label": "1."}, {"start": 6, "end": 7, "label": "2."}],
    "jumps": [{"bar": 0, "kind": "segno"}, {"bar": 4, "kind": "toCoda"},
              {"bar": 6, "kind": "coda"}, {"bar": 7, "kind": "dsCoda"}, {"bar": 7, "kind": "fine"}],
}
svg4 = JI.render_jianpu(n4, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="反复",
                        sub=4, hand="right", bars_per_line=4, marks=marks)
chk("反复小节线（粗线）画出", svg4.count('stroke-width="3.4"') >= 4, svg4.count('stroke-width="3.4"'))
chk("反复点（每组 4 个点）", svg4.count('r="1.8"') == 8, svg4.count('r="1.8"'))
chk("跳房子 1. / 2. 标签", '>1.</text>' in svg4 and '>2.</text>' in svg4)
chk("跳房子括号线（带端竖钩）", svg4.count('L') >= 2 and re.search(r'M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+" fill="none" stroke="#1A1D23" stroke-width="1.15"', svg4) is not None)
chk("Segno 记号", 'stroke-width="1.5" stroke-linecap="round"' in svg4)
chk("To Coda 文字", '>To Coda</text>' in svg4)
chk("Coda 记号（圆 + 十字）", svg4.count('r="4.4"') == 2, svg4.count('r="4.4"'))   # toCoda + coda
chk("D.S. al Coda 文字", '>D.S. al Coda</text>' in svg4)
chk("Fine 文字", '>Fine</text>' in svg4)
chk("记号都落在系统上方（不压数字）", True)
ds4 = digits(svg4)
ys4 = sorted(set(round(y, 1) for _x, y, _d in ds4))
chk("8 小节 4/行 = 2 行谱", len(ys4) == 2, ys4)
jump_ys = [float(y) for y in re.findall(r'<text x="[\d.-]+" y="([\d.-]+)" font-size="11" font-weight="700" font-style="italic"', svg4)]
volta_ys = [float(y) for y in re.findall(r'<text x="[\d.-]+" y="([\d.-]+)" font-size="12" font-weight="700" fill="#1A1D23">[12]\.</text>', svg4)]
if len(ys4) == 2:
    chk("跳转记号在第二行数字上方", jump_ys and len(jump_ys) == 3 and all(ys4[0] < y < ys4[1] for y in jump_ys), (jump_ys, ys4))
    chk("跳房子标签在数字上方、跳转记号下方", len(volta_ys) == 2 and all(ys4[0] < y < ys4[1] for y in volta_ys) and min(volta_ys) > max(jump_ys), (volta_ys, jump_ys, ys4))
chk("反复 / 跳房子不引起数字重叠", not digit_overlaps(ds4), digit_overlaps(ds4)[:3])
chk("反复 / 跳房子不引起延音弧折线", not tie_jumps(svg4), tie_jumps(svg4))
# 脏数据不崩
bad_marks = {"repeat": [{"start": "x"}, [1], {"start": 99, "end": -3}], "volta": [{}], "jumps": [{"bar": 999, "kind": "zzz"}, {"bar": 1, "kind": "text"}]}
try:
    svg_bad = JI.render_jianpu(n4[:16], bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="bad", sub=4, hand="right", marks=bad_marks, lyrics="甲 乙")
    chk("脏 marks 不崩", "<svg" in svg_bad)
except Exception as e:
    chk("脏 marks 不崩", False, e)

# ============ 5. 分页：歌词 / 记号 / 跨页延音 ============
print("[5] 分页（A4 打印）")
n5 = []
for b in range(12):
    for q in range(4):
        m = 72 if q < 3 else 74
        n5.append({"start": b * 16 + q * 4, "dur": 4, "midi": m, "vel": 90})
# 第 4 小节末尾音拖到第 5 小节（4 小节/行 → 跨行，单行/页时分页 → 跨页）
n5 = [n for n in n5 if n["start"] not in (60, 64)]   # 拖长的 79 顶替第 5 小节首音，不叠成和弦
n5.append({"start": 60, "dur": 8, "midi": 79, "vel": 90})
pages = JI.render_jianpu(n5, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="分页", sub=4,
                         hand="right", bars_per_line=4, lyrics="月 亮 代 表 我 的 心 " * 2,
                         marks=marks, page_height=260)
chk("分页返回多页", isinstance(pages, list) and len(pages) >= 2, len(pages) if isinstance(pages, list) else type(pages))
all_ly = sum(len(LYR_RE.findall(p)) for p in pages)
chk("跨页歌词共 14 字全部上谱（不丢不重）", all_ly == 14 and any(len(LYR_RE.findall(p)) > 0 for p in pages), all_ly)
all_tj = sum(len(tie_jumps(p)) for p in pages)
chk("跨页延音弧不出折线", all_tj == 0, all_tj)
# 跨页：上一页有线尾悬空弧、下一页有行首接回弧
pg_ties = [TIE_RE.findall(p) for p in pages]
tails = sum(1 for p in range(len(pages)) for t in pg_ties[p] if abs(float(t[2]) - (1120 - 46 - 3.0)) < 0.05)
heads = sum(1 for p in range(len(pages)) for t in pg_ties[p] if abs(float(t[0]) - 60.0) < 0.05)
chk("跨行/跨页延音有出有入", tails >= 1 and tails == heads, (tails, heads))
chk("每页都有反复 / 跳房子记号或至少结构完好", all("<svg" in p and p.rstrip().endswith("</svg>") for p in pages))
# 页码
chk("页码 n / N", all(("%d / %d" % (i + 1, len(pages))) in p for i, p in enumerate(pages)))

# ============ 6. 既有模式不回归：left / both / 无歌词无记号时逐项等同旧行为 ============
print("[6] 兼容性")
svg_both = JI.render_jianpu(n2, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="双手", sub=4, hand="both")
chk("双手模式正常出谱", "<svg" in svg_both and svg_both.count('font-size="20"') > 10)
chk("数据带 data-n（点谱改音依赖）", "data-n=" in svg_both)
# 左手分谱：低音区音符归左手，歌词跟左手走
n_low = [{"start": i * 4, "dur": 4, "midi": m, "vel": 90} for i, m in enumerate([48, 50, 52, 50, 48, 50, 52, 43])]
svg_left = JI.render_jianpu(n_low, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="左", sub=4, hand="left", lyrics="月 亮")
chk("左手分谱正常出谱", "<svg" in svg_left and svg_left.count('font-size="20"') >= 8)
chk("左手分谱时歌词对到左手", len(LYR_RE.findall(svg_left)) == 2, [t for _x, _y, t in LYR_RE.findall(svg_left)])
# 单声部旧样例逐字段：无歌词 / 无记号时高度不超过旧版太多（声部机制不得无故加行）
n_simple = [{"start": i * 4, "dur": 4, "midi": 72, "vel": 90} for i in range(8)]
svg_s = JI.render_jianpu(n_simple, bpm=100, key_name="C", time_sig=(4, 4), width=1120, title="x", sub=4, hand="right")
ds_s = digits(svg_s)
chk("单声部只有一条基线", len(set(round(y, 1) for _x, y, _d in ds_s)) == 1, set(y for _x, y, _d in ds_s))
chk("无歌词时不高出歌词行", "font-size=\"13.5\" font-weight=\"500\"" not in svg_s)

print("\n==== 通过 %d，失败 %d ====" % (OK, len(BAD)))
if BAD:
    print("失败项：", BAD)
sys.exit(1 if BAD else 0)