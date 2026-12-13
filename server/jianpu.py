# -*- coding: utf-8 -*-
"""简谱渲染器：把量化后的音符排成一张能看的简谱（SVG）。

不是"数字加横线"那种草稿，是按简谱的记谱规则来的：
  · 调号 1=X、拍号、速度在左上角
  · 八度点（上加点 / 下加点）
  · 减时线（1 条 = 八分，2 条 = 十六分），同一拍内的音连成一条，不逐音画断线
  · 附点、增时线（—）
  · 小节线、自动按宽度换行、行首括号
  · 和弦/同时按下的音纵向叠写，共用时值标记
  · 钢琴谱左右手各一行（像正式的双行简谱）
  · 同音相连画延音弧

坐标单位 px，输出一段 <svg>...</svg> 字符串。
"""
import math

DEGREE = {0: ("1", ""), 1: ("1", "#"), 2: ("2", ""), 3: ("3", "b"), 4: ("3", ""),
          5: ("4", ""), 6: ("4", "#"), 7: ("5", ""), 8: ("6", "b"), 9: ("6", ""),
          10: ("7", "b"), 11: ("7", "")}

KEY_TONIC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
             "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10,
             "Bb": 10, "B": 11}

DIGIT_W = 20.0
DASH_W = 22.0
DOT_W = 9.0
GAP = 8.0
CHORD_GAP = 25.0
ROW_GAP = 66.0


def _tonic(key_name: str) -> int:
    k = (key_name or "C").strip()
    if k.endswith("min"):
        k = k[:-3]
    elif k.endswith("m"):
        k = k[:-1]
    return KEY_TONIC.get(k, 0)


def _deg(midi: int, tonic: int, base_oct=4):
    """MIDI → (数字, 变音记号, 八度层数)。1 落在 tonic + 12*base_oct。"""
    ref = tonic + 12 * base_oct
    semi = midi - ref
    octv = int(math.floor(semi / 12.0))
    rem = semi - 12 * octv
    d, acc = DEGREE[rem % 12]
    return d, acc, octv


def _dur_symbol(beats: float):
    """时值（四分音符=1 拍）→ (减时线层数, 附点, 增时线根数)。"""
    whole = int(math.floor(beats + 1e-6))
    frac = beats - whole
    if whole >= 1:
        return 0, (1 if abs(frac - 0.5) < 1e-6 else 0), max(0, whole - 1)
    if abs(frac - 0.5) < 1e-6:
        return 1, 0, 0
    if abs(frac - 0.25) < 1e-6:
        return 2, 0, 0
    if abs(frac - 0.75) < 1e-6:
        return 1, 1, 0
    if abs(frac - 0.375) < 1e-6:
        return 2, 1, 0
    return 2, 1, 0


class _Item:
    __slots__ = ("digits", "accs", "octs", "midi", "under", "dot", "dashes",
                 "x", "w", "start", "end", "beat")

    def __init__(self):
        self.digits = []
        self.accs = []
        self.octs = []
        self.midi = []
        self.under = 0
        self.dot = 0
        self.dashes = 0
        self.x = 0.0
        self.w = 0.0
        self.start = 0
        self.end = 0
        self.beat = 0


def _layout(notes, units_per_bar, tonic):
    """一只手 → 每小节一个 item 列表。同时按下的音合成一个和弦。"""
    if not notes:
        return []
    bars = int(math.ceil(max(n["start"] + n["dur"] for n in notes) / units_per_bar)) or 1
    measures = [[] for _ in range(bars)]
    for n in notes:
        measures[min(bars - 1, int(n["start"] // units_per_bar))].append(n)

    out = []
    for ns in measures:
        by_start = {}
        for n in ns:
            by_start.setdefault(n["start"], []).append(n)
        items = []
        for st in sorted(by_start):
            grp = by_start[st]
            it = _Item()
            it.start = st
            it.beat = int(st // 4)
            it.end = st + max(g["dur"] for g in grp)
            for g in sorted(grp, key=lambda z: -z["midi"]):
                d, acc, octv = _deg(g["midi"], tonic)
                it.digits.append(d)
                it.accs.append(acc)
                it.octs.append(octv)
                it.midi.append(g["midi"])
            it.under, it.dot, it.dashes = _dur_symbol((it.end - it.start) / 4.0)
            w = DIGIT_W + (DOT_W if it.dot else 0) + it.dashes * DASH_W
            it.w = w + GAP
            items.append(it)
        out.append(items)
    return out


def _measure_w(ms):
    return sum(it.w for it in ms) + 16.0


def _wrap(mR, mL, width):
    n = max(len(mR), len(mL))
    lines, cur, cur_w = [], 0, 0.0
    for i in range(n):
        w = max(_measure_w(mR[i]) if i < len(mR) else 0.0,
                _measure_w(mL[i]) if i < len(mL) else 0.0)
        if cur < i and cur_w + w > width:
            lines.append((cur, i))
            cur, cur_w = i, 0.0
        cur_w += w
    if cur < n:
        lines.append((cur, n))
    return lines


def _beam_groups(items):
    """同一拍内、连续的短音连成一组减时线（按简谱的规矩，不是每个音画一小段）。"""
    groups, cur = [], []
    for it in items:
        if it.under >= 1:
            if cur and it.beat == cur[-1].beat:
                cur.append(it)
            else:
                if len(cur) > 1:
                    groups.append(cur)
                cur = [it]
        else:
            if len(cur) > 1:
                groups.append(cur)
            cur = []
    if len(cur) > 1:
        groups.append(cur)
    return groups


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _draw_item(it, y, ink, draw_under=True):
    x = it.x
    p = []
    for i, d in enumerate(it.digits):
        cy = y - i * CHORD_GAP
        if it.accs[i]:
            p.append(f'<text x="{x-3:.1f}" y="{cy-6:.1f}" font-size="11" fill="{ink}" '
                     f'text-anchor="end">{it.accs[i]}</text>')
        p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{cy:.1f}" font-size="21" fill="{ink}" '
                 f'text-anchor="middle">{d}</text>')
        octv = it.octs[i]
        if octv > 0:
            for k in range(min(octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{cy-15-k*7:.1f}" r="1.8" fill="{ink}"/>')
        elif octv < 0:
            base = cy + 17 + (it.under * 5 if draw_under else 10)
            for k in range(min(-octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{base+k*7:.1f}" r="1.8" fill="{ink}"/>')
    if draw_under:
        for l in range(it.under):
            yy = y + 9 + l * 5
            p.append(f'<line x1="{x:.1f}" y1="{yy:.1f}" x2="{x+DIGIT_W:.1f}" y2="{yy:.1f}" '
                     f'stroke="{ink}" stroke-width="1.5"/>')
    if it.dot:
        p.append(f'<circle cx="{x+DIGIT_W+5:.1f}" cy="{y-6:.1f}" r="2.1" fill="{ink}"/>')
    for k in range(it.dashes):
        xx = x + DIGIT_W + (DOT_W if it.dot else 0) + k * DASH_W
        p.append(f'<line x1="{xx+3:.1f}" y1="{y-6:.1f}" x2="{xx+DASH_W-7:.1f}" y2="{y-6:.1f}" '
                 f'stroke="{ink}" stroke-width="2"/>')
    return p


def render_jianpu(notes, bpm=100, key_name="C", time_sig=(4, 4), width=1120,
                  title="", two_staff=True, split=58, theme=None):
    """notes: [{'start':16分单位,'dur':16分单位,'midi':int}] → SVG 字符串。"""
    theme = theme or {}
    ink = theme.get("ink", "#1A1D23")
    faint = theme.get("faint", "#A5A9B3")
    accent = theme.get("accent", "#2F5BD0")
    paper = theme.get("paper", "#FFFFFF")

    tonic = _tonic(key_name)
    if (key_name or "").strip().endswith("m") or "min" in (key_name or ""):
        tonic = (tonic + 3) % 12          # 小调按关系大调记 1=X，这是简谱的写法
    beats, unit = time_sig
    upb = max(1, int(round(beats * 16 / unit)))

    if two_staff:
        right, left = [], []
        prev = 60
        for n in sorted(notes, key=lambda z: (z["start"], z["midi"])):
            m = n["midi"]
            h = 1 if m >= 62 else (2 if m <= split else (1 if prev >= 62 else 2))
            prev = m
            (right if h == 1 else left).append(n)
    else:
        right, left = list(notes), []

    mR = _layout(right, upb, tonic)
    mL = _layout(left, upb, tonic) if two_staff else []
    lines = _wrap(mR, mL, width - 96)

    def stack(ms, a, b):
        return max([len(it.digits) for m in ms[a:b] for it in m] or [1])

    # 每行的纵向空间：上面要给和弦叠写留地方，两只手之间也要留
    geo = []
    for a, b in lines:
        hR = stack(mR, a, b)
        hL = stack(mL, a, b) if two_staff else 1
        top = (hR - 1) * CHORD_GAP + 30
        gap = max(38, ROW_GAP - 26 + (hL - 1) * CHORD_GAP) if two_staff else 0
        geo.append((top, gap, (hL - 1) * CHORD_GAP))

    header_h = 92 if title else 64
    line_h = [t + g + bot + 34 for (t, g, bot) in geo]
    total_h = header_h + sum(line_h) + 40
    ml = 62

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{total_h:.0f}" '
           f'viewBox="0 0 {width} {total_h:.0f}" font-family="Georgia,\'Times New Roman\',serif">',
           f'<rect width="{width}" height="{total_h:.0f}" fill="{paper}"/>']
    if title:
        out.append(f'<text x="{ml}" y="36" font-size="20" font-weight="600" fill="{ink}">{_esc(title)}</text>')

    letters = "C C# D D# E F F# G G# A A# B".split()
    sig = f'1={letters[tonic % 12]}　{beats}/{unit}　速度 {int(round(bpm))}'
    out.append(f'<text x="{ml}" y="{header_h-20}" font-size="14" fill="{faint}">{_esc(sig)}</text>')

    y = header_h
    for li, (a, b) in enumerate(lines):
        top, gap, bot = geo[li]
        yr = y + top
        yl = yr + gap
        if two_staff:
            y0, y1 = yr - 30, yl + 26
            mid = (y0 + y1) / 2
            k = min(26, (y1 - y0) / 4)
            out.append(
                f'<path d="M{ml-10} {y0} C{ml-22} {y0+k*0.6}, {ml-24} {mid-k*0.5}, {ml-13} {mid} '
                f'C{ml-24} {mid+k*0.5}, {ml-22} {y1-k*0.6}, {ml-10} {y1}" '
                f'fill="none" stroke="{ink}" stroke-width="1.6"/>')

        for ms, yy in ((mR, yr), (mL, yl)):
            if not two_staff and ms is mL:
                continue
            x = ml
            for mi in range(a, min(b, len(ms))):
                items = ms[mi]
                last_bar = mi == len(ms) - 1
                if mi == a:
                    out.append(f'<text x="{ml+2}" y="{yy-32}" font-size="10.5" fill="{faint}">{mi+1}</text>')
                for it in items:
                    it.x = x
                    x += it.w
                beams = {id(g[0]): g for g in _beam_groups(items)}
                inbeam = {id(it) for g in beams.values() for it in g}
                for it in items:
                    out.extend(_draw_item(it, yy, ink, draw_under=id(it) not in inbeam))
                for g in beams.values():
                    x1, x2 = g[0].x, g[-1].x + DIGIT_W
                    level = min(it.under for it in g)
                    for l in range(level):
                        yy2 = yy + 9 + l * 5
                        out.append(f'<line x1="{x1:.1f}" y1="{yy2:.1f}" x2="{x2:.1f}" y2="{yy2:.1f}" '
                                   f'stroke="{ink}" stroke-width="1.5"/>')
                # 小节线
                h0, h1 = yy - 28, yy + 20
                if last_bar:
                    out.append(f'<line x1="{x+4:.1f}" y1="{h0:.1f}" x2="{x+4:.1f}" y2="{h1:.1f}" '
                               f'stroke="{ink}" stroke-width="1.1"/>')
                    out.append(f'<line x1="{x+9:.1f}" y1="{h0:.1f}" x2="{x+9:.1f}" y2="{h1:.1f}" '
                               f'stroke="{ink}" stroke-width="3.4"/>')
                else:
                    out.append(f'<line x1="{x:.1f}" y1="{h0:.1f}" x2="{x:.1f}" y2="{h1:.1f}" '
                               f'stroke="{ink}" stroke-width="1.1" opacity=".85"/>')
                x += 16

                # 同音、首尾相接 → 延音弧（画在本小节内相邻两个音之间）
                for i1 in range(1, len(items)):
                    pv, cu = items[i1 - 1], items[i1]
                    if pv.end != cu.start:
                        continue
                    for m in set(pv.midi) & set(cu.midi):
                        a1 = pv.midi.index(m)
                        a2 = cu.midi.index(m)
                        x1 = pv.x + DIGIT_W / 2
                        x2 = cu.x + DIGIT_W / 2
                        y1 = yy - a1 * CHORD_GAP - 22
                        y2 = yy - a2 * CHORD_GAP - 22
                        out.append(f'<path d="M{x1:.1f} {y1:.1f} C{x1+7:.1f} {y1-8:.1f}, '
                                   f'{x2-7:.1f} {y2-8:.1f}, {x2:.1f} {y2:.1f}" fill="none" '
                                   f'stroke="{accent}" stroke-width="1.1" opacity=".8"/>')
        y += line_h[li]

    out.append('</svg>')
    return "\n".join(out)