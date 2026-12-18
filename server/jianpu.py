# -*- coding: utf-8 -*-
"""简谱渲染器：把量化后的音符排成一张能看的简谱（SVG）。

按简谱的记谱规则来，不是"数字加横线"的草稿：
  · 调号 1=X、拍号、速度在左上角
  · 八度点（上加点 / 下加点）
  · 减时线（1 条 = 八分，2 条 = 十六分），同一拍内的音连成一条，不逐音画断线
  · 附点、增时线（—）
  · 休止符 0（含整小节休止），按空隙自动补
  · 小节线、跨小节延音（拆成两段 + 延音弧）、行首小节号、曲末终止线
  · 和弦/同时按下的音纵向叠写，共用时值标记
  · 钢琴谱左右手各一行（像正式的双行简谱）
  · 力度记号 p / mp / mf / f，力度变化处才标
  · 版式：小节宽度按内容密度分配，行内按时间比例排字，左右对齐

坐标单位 px，输出一段 <svg>...</svg> 字符串。
"""
import math

DEGREE = {0: ("1", ""), 1: ("1", "#"), 2: ("2", ""), 3: ("3", "b"), 4: ("3", ""),
          5: ("4", ""), 6: ("4", "#"), 7: ("5", ""), 8: ("6", "b"), 9: ("6", ""),
          10: ("7", "b"), 11: ("7", "")}

KEY_TONIC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
             "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10,
             "Bb": 10, "B": 11}

DIGIT_W = 15.0
DIGIT_UP = 15.0      # 20px 字号的上伸
ACC_W = 7.5
DASH_W = 21.0
DOT_W = 8.0
GAP = 4.5
CHORD_GAP = 26.0
ROW_GAP = 64.0
PAD = 9.0
BAR_GAP = 7.0        # 小节线前的呼吸位：专业制谱不会让数字贴着竖线


def _tonic(key_name: str) -> int:
    k = (key_name or "C").strip()
    if k.endswith("min"):
        k = k[:-3]
    elif k.endswith("m"):
        k = k[:-1]
    return KEY_TONIC.get(k, 0)


_FLAT_LETTER = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
_SHARP_LETTER = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_FLAT_MAJOR = (1, 3, 5, 6, 8, 10)      # Db Eb F Gb Ab Bb


def _key_letter(tonic: int, key_name: str) -> str:
    """1=X 里那个字母：降号调写 Bb、升号调写 A#，别一律写成升号。

    旧写法用 13 个名字的表去索引 12 个半音，F 往上整段差一个半音（Gm 会印成 1=A），
    凡是调号带两个以上升降号的曲子，简谱左上角都是错的。
    """
    k = (key_name or "C").strip()
    base = k[:-3] if k.endswith("min") else (k[:-1] if k.endswith("m") else k)
    flat = None
    if "#" in base:
        flat = False
    elif len(base) > 1 and base[1] == "b":
        flat = True
    if flat is None:
        flat = (tonic % 12) in _FLAT_MAJOR       # 调用方已把调性换成关系大调
    return (_FLAT_LETTER if flat else _SHARP_LETTER)[tonic % 12]


def _deg(midi: int, tonic: int, base_oct=5):
    """MIDI → (数字, 变音记号, 八度层数)。1 落在 tonic + 12*base_oct。

    base_oct 从 4 改成 5：ref = tonic + 12*4 = 48 是 C3，于是中央 C（60）
    一律挂一个上加点，而前端本地简谱（renderJianpu）的基准是 C4，
    同一首曲子在两个视图里八度点不一样。钢琴右手旋律基本在 C4 以上，
    以 C4 为「1」才是简谱的常规写法。"""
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
                 "x", "w", "start", "end", "beat", "rest", "tie_from", "tie_to",
                 "vel", "trip", "tupl", "tb", "orn", "gr", "gr_step")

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
        self.rest = False
        self.tie_from = set()
        self.tie_to = set()
        self.vel = 80
        self.trip = 0
        self.tupl = 0
        self.tb = 0
        self.orn = None
        self.gr = None
        self.gr_step = 11.0            # 倚音横向间距；前一音太近时由 render 收缩


def _item_w(it):
    """一个 item 的横向占地。变音记号画在数字左边，必须计入宽度，
    否则密集段落里 ♭6 会压到前一个音上。"""
    acc = getattr(it, "accs", None) or []
    w = DIGIT_W + (DOT_W if it.dot else 0) + it.dashes * DASH_W
    if any(a for a in acc):
        w += ACC_W
    return w


def _rest_item(start, end, sub=4):
    it = _Item()
    it.rest = True
    it.start = start
    it.end = end
    it.beat = int(start // sub)
    it.digits = ["0"]
    it.accs = [""]
    it.octs = [0]
    it.under, it.dot, it.dashes = _dur_symbol((end - start) / float(sub))
    it.w = _item_w(it)
    return it


def _layout(notes, units_per_bar, tonic, rest=True, sub=4):
    """一只手 → 每小节一个 item 列表。同时按下的音合成一个和弦。

    跨小节的延音按简谱规矩拆开（两段之间画延音弧），空出来的时间补 0（休止）。
    """
    if not notes:
        return []
    total = max(n["start"] + n["dur"] for n in notes)
    bars = max(1, int(math.ceil(total / units_per_bar)))

    slots = {}
    head = {}
    tail = {}
    gr_map = {}
    tupl_map = {}
    for n in notes:
        st, en = n["start"], min(n["start"] + n["dur"], bars * units_per_bar)
        if n.get("gr") and n["start"] not in gr_map:
            gr_map[n["start"]] = n["gr"][:3]
        if n.get("tupl") and n["start"] not in tupl_map:
            tupl_map[n["start"]] = (int(n["tupl"]), int(n.get("tb") or 0))
        first = True
        while st < en:
            bar = int(st // units_per_bar)
            seg_end = min(en, (bar + 1) * units_per_bar)
            key = (bar, st)
            slots.setdefault(key, []).append((n["midi"], seg_end, n.get("vel", 80),
                                              n.get("trip", 0), n.get("orn")))
            if not first:
                head.setdefault(key, set()).add(n["midi"])
            if seg_end < n["start"] + n["dur"]:
                tail.setdefault(key, set()).add(n["midi"])
            first = False
            st = seg_end

    out = []
    for bar in range(bars):
        keys = sorted(k[1] for k in slots if k[0] == bar)
        bar_start = bar * units_per_bar
        cursor = bar_start
        items = []
        for st in keys:
            grp = slots[(bar, st)]
            if rest and st - cursor >= 1:
                items.append(_rest_item(cursor, st, sub))
            it = _Item()
            it.start = st
            it.beat = int(st // sub)
            it.end = max(e for _m, e, _v, _t, _o in grp)
            it.orn = next((o for _m, _e, _v, _t, o in grp if o), None)
            _g = gr_map.get(st)
            if _g:
                # 倚音在主音左上角，画成小号数字 + 一条小斜线（简谱惯例）
                it.gr = []
                for gm in _g:
                    gd, _gacc, goct = _deg(int(gm), tonic)
                    it.gr.append((gd + (_gacc or ""), goct))
            # 和弦音从低到高排：digits[0] 是最低音，画在 y（最下），
            # 往后每个音往上抬 CHORD_GAP。以前这里用 -z[0] 降序，
            # digits[0] 落在最高音上，于是整个和弦竖着画反了 ——
            # 实测 C4 E4 G4 渲染成 1 在上、5 在下（低音跑到高音头顶），
            # 和弦一多就看着一团乱，八度点也跟着错位。
            for m, _e, _v, _t, _o in sorted(grp, key=lambda z: z[0]):
                d, acc, octv = _deg(m, tonic)
                it.digits.append(d)
                it.accs.append(acc)
                it.octs.append(octv)
                it.midi.append(m)
            it.trip = next((t for _m, _e, _v, t, _o in grp if t), 0)
            it.tupl = tupl_map.get(st, 0)
            it.tb = it.tupl[1] if it.tupl else 0
            it.tupl = it.tupl[0] if it.tupl else 0
            it.under, it.dot, it.dashes = _dur_symbol((it.end - it.start) / float(sub))
            if it.trip:
                # 三连音按八分写一条减时线：三个音各占 1/3 拍，画两条会显得像十六分。
                # 附点也必须清掉 —— 1/3 拍落进 _dur_symbol 的兜底分支会返回「双线 + 附点」，
                # 不清的话每个三连音数字后面都挂一个点，看着像附点八分。
                it.under = 1
                it.dot = 0
                it.dashes = 0
            it.w = _item_w(it)
            it.tie_from = head.get((bar, st), set())
            it.tie_to = tail.get((bar, st), set())
            it.vel = int(sum(v for _m, _e, v, _t, _o in grp) / max(1, len(grp)))
            items.append(it)
            cursor = max(cursor, it.end)
        if rest and bar_start + units_per_bar - cursor >= 1:
            items.append(_rest_item(cursor, bar_start + units_per_bar))
        out.append(items)
    return out


def _bar_min_w(items):
    if not items:
        return DIGIT_W + 2 * PAD + BAR_GAP
    w = 2 * PAD + BAR_GAP
    for it in items:
        w += it.w
    return w + GAP * max(0, len(items) - 1)


def _pack_lines(min_ws, avail, max_bars=6, min_bars=2):
    """把小节分行。

    以前是贪心：能塞就塞，结果一行挤 6 小节、下一行只剩 1 小节，版面参差。
    现在用动态规划，代价 = 行宽与版心的相对留白的平方和（末行不计），
    再给"只有 1 小节的行"加罚，行长就均匀了。"""
    n = len(min_ws)
    if n == 0:
        return []
    INF = float("inf")
    best = [INF] * (n + 1)
    back = [0] * (n + 1)
    best[0] = 0.0
    for i in range(n):
        if best[i] == INF:
            continue
        w = 0.0
        for j in range(i, min(n, i + max_bars)):
            w += min_ws[j]
            if w > avail and j > i:
                break
            cnt = j - i + 1
            last = (j + 1 == n)
            slack = max(0.0, avail - w) / max(1.0, avail)
            cost = 0.0 if last else slack * slack
            if cnt < min_bars and not last:
                cost += 0.65
            if w > avail:
                cost += 3.0
            cost += 0.03                       # 行数少一点更紧凑
            if best[i] + cost < best[j + 1]:
                best[j + 1] = best[i] + cost
                back[j + 1] = i
    lines, k = [], n
    while k > 0:
        i = back[k]
        lines.append((i, k))
        k = i
    lines.reverse()
    return lines


def _place_bar(items, bar_x, bar_w, bar_start, upb, beat=4, beat_gap=0.62):
    """小节内落字：按时间比例排，跨拍时多给一点空隙。

    简谱讲究"按拍分组"，一拍四个十六分如果不分组，整小节就是一串等距的点，
    眼睛没法分拍。这里把每跨一拍当作多算 beat_gap 格宽度，拍内自然收紧、拍间自然分开。"""
    inner = max(1.0, bar_w - 2 * PAD - BAR_GAP)
    beats = max(1, int(round(upb / float(beat))))
    extra = beat_gap * (beats - 1)
    for it in items:
        off = max(0.0, min(upb, it.start - bar_start))
        b = int(off // beat)
        it.x = bar_x + PAD + inner * (off + beat_gap * b) / (upb + extra)
    prev = None
    for it in items:
        if prev is not None:
            need = prev.x + prev.w + GAP * 0.5
            if it.x < need:
                it.x = need
        prev = it
    # 万一压到了右边的小节线：先按比例回压，再不行才整块左移，
    # 左移不许越过本小节左边界，否则会压到上一小节的数字上。
    last = items[-1]
    over = (last.x + last.w) - (bar_x + bar_w - PAD - BAR_GAP)
    if over > 0:
        span = (items[-1].x - items[0].x) or 1.0
        squeeze = min(0.22, over / span)
        for it in items:
            it.x -= (it.x - items[0].x) * squeeze
        last = items[-1]
        over = (last.x + last.w) - (bar_x + bar_w - PAD - BAR_GAP)
        if over > 0:
            for it in items:
                it.x -= over
            if items[0].x < bar_x + 2:
                # 整体平移到左边界，保持相对间距。
                # 以前这里写 it.x = max(bar_x + 2, it.x) —— 越界的项全被压到
                # 同一个 x，整小节叠成一坨（实测用户那份有 3 处 3 和 0 完全重合）。
                # 宁可右边轻微越过小节线，也不能让字叠在一起。
                shift = bar_x + 2 - items[0].x
                for it in items:
                    it.x += shift
    return items


def _sections(mR, mL, min_gap=6, min_bars=8):
    """按织体密度切段落：密度（每小节 item 数）持续变化的地方下双小节线。

    不做「反复记号」——那要求同一段乐谱逐音重复，转录出来的复段几乎不会
    精确相同（132 小节里 125 个都不同），硬标就会误标、还得多删一遍音。
    段落线是安全的：它只标结构，不改任何音。
    """
    n = max(len(mR), len(mL))
    if n < min_bars:
        return []
    dens = []
    for i in range(n):
        c = len(mR[i]) if i < len(mR) else 0
        c += len(mL[i]) if i < len(mL) else 0
        dens.append(c)
    sm = []
    for i in range(n):
        a = dens[max(0, i - 3):i + 1]
        sm.append(sum(a) / float(len(a)))
    cuts = []
    for i in range(4, n - 4):
        left = sum(sm[i - 4:i]) / 4.0
        right = sum(sm[i:i + 4]) / 4.0
        if left < 0.6 and right < 0.6:
            continue
        ratio = (right + 0.5) / (left + 0.5)
        if (ratio > 1.45 or ratio < 0.69) and (not cuts or i - cuts[-1] >= min_gap):
            cuts.append(i)
    return cuts


def _beam_groups(items):
    """同一拍内、连续的短音连成一组减时线。"""
    groups, cur = [], []
    for it in items:
        if it.under >= 1 and not it.rest:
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


def _dyn_of(items):
    vels = [it.vel for it in items if not it.rest][:4]
    if not vels:
        return ""
    v = sum(vels) / len(vels)
    return "f" if v >= 100 else "mf" if v >= 80 else "mp" if v >= 62 else "p"


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _up_extent(it):
    """一个 item 在基线之上占多高（像素，正值向上）。力度记号靠这个躲开音符。
    高八度点长在「最上面那个音」的头上，所以必须从和弦顶部再往上数。"""
    n = max(0, len(it.digits) - 1)
    up = DIGIT_UP + n * CHORD_GAP
    octu = max(it.octs or [0])
    if octu > 0:
        up = max(up, n * CHORD_GAP + 25 + 7 * (min(octu, 3) - 1))
    if getattr(it, "orn", None):
        up = max(up, 31)
    if getattr(it, "trip", 0):
        up = max(up, 29)
    return up


def _dn_extent(it):
    """一个 item 在基线之下占多深（下加点、下划线）。

    下加点的实际落点是 cy + 26 + under*4.8，再每个点往下 7px（_draw_item 里）。
    这里以前写成 32 + 7*(n-1)，既没算 under、也没算最下面那个点的半径：
    under=3（三十二分）+ 3 个下加点时实际到 cy+54.4，而这里只报 46，
    于是左手的点和下一行的音符叠在一起 —— 用户那份 MIDI 左手有 359 个音
    要画 2~3 个下加点，叠得很明显。"""
    dn = 5.0
    if it.under:
        dn = max(dn, 8 + it.under * 4.6 + 5)
    octd = max([-o for o in (it.octs or [])] or [0])
    if octd > 0:
        base = 8 + it.under * 4.6 + 7 if it.under else 13
        dn = max(dn, base + 7 * (min(octd, 3) - 1) + 3.4)
    return dn


def _arc_y_at(it, yy, idx):
    """和弦里第 idx 个音自己的弧高。

    以前跨小节延音一律用 _arc_y（整个和弦的顶端），和弦有四五个音时弧从最高音
    头上起飞，落到下一个音的头顶，看着就像一条谁也不挨着的斜线穿过去。

    只按自己算又走到另一个极端：和弦低音的弧画在自己上方 22px，正好横穿同一列
    更高的那个音（碰撞检测实测 178 条弧穿过数字）。所以两者取更靠上的那个 ——
    弧要横着走，就必须越过高它整列，否则一定压字。"""
    idx = max(0, min(idx, len(it.digits) - 1))
    cy = yy - idx * CHORD_GAP
    o = it.octs[idx] if idx < len(it.octs) else 0
    y = cy - 22 - (7 * min(o, 3) if o > 0 else 0)
    # 和弦列要比列顶再高 4px：22 正好等于数字字身的高度，弧会擦着最上面那个
    # 数字的顶边过去（实测「只排右手」那份擦到 1 的左上角 0.3px）。
    top_y = yy - max(0, len(it.digits) - 1) * CHORD_GAP - 26
    return min(y, top_y)


def _dyn_extent(items, x0, x1):
    """力度记号横向占 [x0, x1] 时，左右两侧的重叠范围要躲多高/多深。"""
    near = [it for it in items if it.x + it.w >= x0 - 1 and it.x <= x1 + 1]
    ups = [_up_extent(it) for it in near]
    dns = [_dn_extent(it) for it in near]
    return (max(ups) if ups else DIGIT_UP), (max(dns) if dns else 5.0)


def _draw_item(it, y, ink, draw_under=True):
    x = it.x
    p = []
    for i, d in enumerate(it.digits):
        cy = y - i * CHORD_GAP
        if it.accs[i]:
            p.append(f'<text x="{x-2:.1f}" y="{cy-6:.1f}" font-size="10.5" fill="{ink}" '
                     f'text-anchor="end">{it.accs[i]}</text>')
        p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{cy:.1f}" font-size="20" fill="{ink}" '
                 f'text-anchor="middle">{d}</text>')
        octv = it.octs[i]
        if octv > 0:
            for k in range(min(octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{cy-19-k*7:.1f}" r="1.7" fill="{ink}"/>')
        elif octv < 0:
            # 减时线画在 y+8..y+8+under*4.6，下加点得落在它下面；没有减时线时
            # 紧贴数字下方 13px 就够。以前一律 +26，四分音符的点离字底 20 多像素，
            # 看着像一行谁都不属于的散点。
            base = cy + ((8 + it.under * 4.6 + 7) if it.under else 13)
            for k in range(min(-octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{base+k*7.0:.1f}" r="1.7" fill="{ink}"/>')
    if draw_under:
        for l in range(it.under):
            yy = y + 8 + l * 4.6
            p.append(f'<line x1="{x:.1f}" y1="{yy:.1f}" x2="{x+DIGIT_W:.1f}" y2="{yy:.1f}" '
                     f'stroke="{ink}" stroke-width="1.4"/>')
    grs = getattr(it, "gr", None)
    if grs:
        # 倚音：主音左上方一串小数字，带小斜线。以前简谱完全不画倚音，
        # 五线谱上有、简谱上没有，同一个音在两边对不上。
        # 起点放在主音数字中心左边，多个倚音往左排，不压到前一个音上。
        top_g = y - (len(it.digits) - 1) * CHORD_GAP
        cx0 = x + DIGIT_W / 2
        step_g = getattr(it, "gr_step", 11.0) or 11.0
        for gi, (gd, goct) in enumerate(grs):
            gx = cx0 - min(13.0, 5.0 + step_g * 0.7) - (len(grs) - 1 - gi) * step_g
            gy = top_g - 13
            p.append(f'<text x="{gx:.1f}" y="{gy:.1f}" font-size="11" fill="{ink}" '
                     f'text-anchor="middle">{gd}</text>')
            if goct > 0:
                p.append(f'<circle cx="{gx:.1f}" cy="{gy-8:.1f}" r="1.1" fill="{ink}"/>')
            elif goct < 0:
                p.append(f'<circle cx="{gx:.1f}" cy="{gy+9:.1f}" r="1.1" fill="{ink}"/>')
            # 倚音底部一条短弧，和主音分开；不画斜线，斜线一挤就跟数字糊成一团
            p.append(f'<path d="M{gx-4.5:.1f} {gy+2.4:.1f} Q{gx:.1f} {gy+5.4:.1f} {gx+4.5:.1f} {gy+2.4:.1f}" '
                     f'fill="none" stroke="{ink}" stroke-width="0.8"/>')
    orn = getattr(it, "orn", None)
    if orn:
        # 简谱的装饰音写在数字上方：tr 颤音、∿ 上波音、∼ 下波音、∽ 回音
        mark = {"trill": "tr", "umordent": "∿", "mordent": "∼", "turn": "∽"}.get(orn)
        if mark:
            top = y - (len(it.digits) - 1) * CHORD_GAP
            p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{top-25:.1f}" font-size="9.5" fill="{ink}" '
                     f'text-anchor="middle" font-style="italic">{mark}</text>')
    if it.dot:
        p.append(f'<circle cx="{x+DIGIT_W+4:.1f}" cy="{y-6:.1f}" r="2.0" fill="{ink}"/>')
    for k in range(it.dashes):
        xx = x + DIGIT_W + (DOT_W if it.dot else 0) + k * DASH_W
        p.append(f'<line x1="{xx+2:.1f}" y1="{y-6:.1f}" x2="{xx+DASH_W-7:.1f}" y2="{y-6:.1f}" '
                 f'stroke="{ink}" stroke-width="1.9"/>')
    return p


def render_jianpu(notes, bpm=100, key_name="C", time_sig=(4, 4), width=1120,
                  title="", two_staff=True, split=58, theme=None, page_height=0, sub=4,
                  chords=None, tempo_marks=None):
    """notes: [{'start':16分单位,'dur':16分单位,'midi':int,'vel':int}] → SVG 字符串。
    page_height > 0 时按该高度分页，返回 SVG 字符串列表（每页一张，A4 打印用）。"""
    theme = theme or {}
    ink = theme.get("ink", "#1A1D23")
    faint = theme.get("faint", "#A5A9B3")
    accent = theme.get("accent", "#2F5BD0")
    paper = theme.get("paper", "#FFFFFF")

    tonic = _tonic(key_name)
    if (key_name or "").strip().endswith("m") or "min" in (key_name or ""):
        tonic = (tonic + 3) % 12          # 小调按关系大调记 1=X
    beats, unit = time_sig
    upb = max(sub, int(round(beats * sub * 4.0 / unit)))

    # 速度记号：dict 走 HTTP 过来 key 是字符串，统一转 int，否则永远取不到
    _tm_map = {}
    for _k, _v in (tempo_marks or {}).items():
        try:
            _tm_map[int(_k)] = "accel." if _v == "accel" else "rit."
        except (TypeError, ValueError):
            pass

    if two_staff:
        hand = {}
        prev, prev_st = 60, None
        # 三连音先规整成「连着的三个十六分格」：量化给的是拍头 + 0/1/3 格，
        # 中间空出来的那一格会被当成休止，谱面上就多出一个「0」夹在三个音里。
        # 这里只改简谱自己用的副本，前端播放仍用原来的 trip/tpos。
        fixed = []
        for n in notes:
            if n.get("trip") and n.get("tb") is not None:
                m = dict(n)
                tpos = int(n.get("tpos") or 0)
                # 一拍 sub 格，三分之后每格 base，余数 rem 摊给最后几分：
                # sub=4 → 1/1/2，sub=8 → 3/3/2，三个音正好填满一拍。
                base, rem = sub // 3, sub - (sub // 3) * 3
                m["start"] = int(n["tb"]) + tpos * base + min(tpos, rem)
                m["dur"] = base + (1 if tpos >= 3 - rem else 0)
                fixed.append(m)
            elif n.get("tupl") and n.get("tb") is not None:
                # 五连音 / 七连音：简谱画不出 1/12 拍以下的符值，按 sub/n 均分
                # （余数摊给前几个），把一拍填满就行，视觉上有「5」/「7」标着。
                n_t = int(n["tupl"])
                tpos = int(n.get("tpos") or 0)
                base = max(1, sub // n_t)
                rem = max(0, sub - base * n_t)
                m = dict(n)
                m["start"] = int(n["tb"]) + tpos * base + min(tpos, rem)
                m["dur"] = base + (1 if tpos < rem else 0)
                fixed.append(m)
            else:
                fixed.append(n)
        notes = fixed
        for n in sorted(notes, key=lambda z: (z["start"], z["midi"])):
            m = n["midi"]
            st = n["start"]
            # 同一时刻起音的音各自按音高判，不跟上一个音。否则「左手 C3 + 右手 C4」
            # 这种八度齐奏，低音先被遍历到，C4 落进边界区就跟着 C3 进左手，
            # 右手那一拍变休止「0」，看着像丢音。
            p = prev if st != prev_st else None
            if m >= 62:
                h = 1
            elif m <= split:
                h = 2
            else:
                ref = p if p is not None else m
                h = 1 if ref >= 60 else 2
            prev, prev_st = m, st
            hand[id(n)] = h
        # 同一组三连音的音必须落在同一只手，否则会被拆到两行、标不出「3」
        tg = {}
        for n in notes:
            if n.get("trip"):
                tg.setdefault(n["trip"], []).append(n)
        for grp in tg.values():
            hs = [hand[id(n)] for n in grp]
            if len(set(hs)) > 1:
                win = 1 if hs.count(1) * 2 >= len(hs) else 2
                for n in grp:
                    hand[id(n)] = win
        right = [n for n in notes if hand[id(n)] == 1]
        left = [n for n in notes if hand[id(n)] == 2]
        right.sort(key=lambda z: (z["start"], z["midi"]))
        left.sort(key=lambda z: (z["start"], z["midi"]))
    else:
        right, left = list(notes), []

    mR = _layout(right, upb, tonic, sub=sub)
    mL = _layout(left, upb, tonic, sub=sub) if two_staff else []
    nb = max(len(mR), len(mL))
    if nb == 0:
        nb = 1
        mR = [[]]
        mL = [[]] if two_staff else []

    ml, mr = 58, 46
    avail = width - ml - mr
    min_ws = []
    for i in range(nb):
        min_ws.append(max(_bar_min_w(mR[i]) if i < len(mR) else 0.0,
                          _bar_min_w(mL[i]) if i < len(mL) else 0.0))
    lines = _pack_lines(min_ws, avail)

    # 段落：织体密度突变处下双小节线，段首标 A/B/C
    sec_start = set(x for x in _sections(mR, mL) if x > 0)
    sec_letter = {}
    for k, x in enumerate(sorted(sec_start)):
        sec_letter[x] = chr(ord("A") + k) if k < 26 else str(k + 1)

    # 每行的横向放大：内容少就摊开，内容多就贴着最小宽度走
    bar_geo = {}      # bar -> (x, w)
    for a, b in lines:
        total = sum(min_ws[a:b]) or 1.0
        scale = min(1.65, max(1.0, avail / total))
        widths = [w * scale for w in min_ws[a:b]]
        extra = avail - sum(widths)
        if extra > 0:
            widths = [w + extra / len(widths) for w in widths]
        x = ml
        for k, mi in enumerate(range(a, b)):
            bar_geo[mi] = (x, max(min_ws[mi], widths[k]))
            x += bar_geo[mi][1]

    def _line_ext(items):
        """一行里向上/向下占得最多的像素。和弦高度、八度点、减时线全算进去。"""
        if not items:
            return (DIGIT_UP, 5.0)
        return (max(_up_extent(it) for it in items),
                max(_dn_extent(it) for it in items))

    geo = []
    for a, b in lines:
        ch_pad = 18.0 if chords else 0.0               # 和弦符号要单独一层
        tm_pad = 18.0 if _tm_map else 0.0              # rit./accel. 再单独一层，别压和弦
        r_items = [it for i in range(a, b) if i < len(mR) for it in mR[i]]
        l_items = [it for i in range(a, b) if i < len(mL) for it in mL[i]]
        r_up, r_dn = _line_ext(r_items)
        l_up, l_dn = _line_ext(l_items)
        # 左手这一行有没有真实音符才算数：_layout 会给空拍补 0（休止），
        # 只按 len(l_items) 判断的话，整首都在右手区也会撑出一行空白 + 一个空括号。
        # 右手同理 —— 分声部把 59~61 的中间音按「跟着前一个音」归手，整首落在
        # 左手区时右手会整行为空，那时也要折叠成单行，别留半截空括号。
        has_r = any(not it.rest for it in r_items)
        has_l = any(not it.rest for it in l_items)
        if has_r:
            # 行顶：右手最高的东西之上留 14px
            top = max(48.0, r_up + 14) + ch_pad + tm_pad
            # 右手基线 → 左手基线：以前固定 52px，只按左手和弦高度撑，完全没算右手
            # 下加点。右手 -1 层 + 3 条减时线时深到 58px，再往上叠左手和弦（26px）
            # 必然糊在一起。改成「右手最深 + 左手最高 + 16px」，按实际谱面撑。
            gap = (r_dn + l_up + 16) if (two_staff and has_l) else 0
        else:
            top = max(48.0, l_up + 14) + ch_pad + tm_pad
            gap = 0
        geo.append((top, gap, (l_dn if has_l else 0.0), r_up, has_r, has_l))

    header_h = 96 if title else 68
    line_h = [t + g + b + (34 if g > 0 else 24) for (t, g, b, _ru, _hr, _hl) in geo]
    total_h = header_h + sum(line_h) + 36

    sig = f'1={_key_letter(tonic, key_name)}　{beats}/{unit}　速度 {int(round(bpm))}'
    cont_top = 48                          # 续页顶部留白

    # ---- 分页：按行高累加，装不下就换页 ----
    if page_height and page_height > 0:
        pages, cur, acc = [], [], header_h
        for li, h in enumerate(line_h):
            if cur and acc + h > page_height - 26:
                pages.append(cur)
                cur, acc = [], cont_top
            cur.append(li)
            acc += h
        if cur:
            pages.append(cur)
    else:
        pages = [list(range(len(lines)))]

    def emit(idxs, is_first):
        """把若干行画进一张页里，返回元素列表。"""
        buf = []
        y = header_h if is_first else cont_top
        if is_first and title:
            buf.append(f'<text x="{ml}" y="38" font-size="20" font-weight="600" fill="{ink}">{_esc(title)}</text>')
        if is_first:
            buf.append(f'<text x="{ml}" y="{header_h-22}" font-size="13.5" fill="{faint}">{_esc(sig)}</text>')
        else:
            buf.append(f'<text x="{ml}" y="24" font-size="12.5" fill="{faint}">{_esc(title or "")}（续）</text>')
        for li in idxs:
            a, b = lines[li]
            # 声部有无要按「这一行」取：以前直接用 geo 循环遗留的 has_r/has_l，
            # 那是最后一行的值，把整份谱所有行都按最后一行处理了。
            top, gap, bot, r_up, has_r, has_l = geo[li]
            yr = y + top
            yl = yr + gap
            if two_staff and gap > 0:
                # 谱表大括号要包住这一行所有实际内容。以前写死 yr-30 / yl+26，
                # 右手叠三个下加点时最低到 yl+58，括号短了一截、点露在括号外面。
                # 左手整行没音（单声部曲子）时也不画，否则括号指着一行空白。
                y0, y1 = yr - r_up - 6, yl + bot + 10
                mid = (y0 + y1) / 2
                k = min(26, (y1 - y0) / 4)
                buf.append(
                    f'<path d="M{ml-9} {y0:.1f} C{ml-21} {y0+k*0.6:.1f}, {ml-23} {mid-k*0.5:.1f}, {ml-12} {mid:.1f} '
                    f'C{ml-23} {mid+k*0.5:.1f}, {ml-21} {y1-k*0.6:.1f}, {ml-9} {y1:.1f}" '
                    f'fill="none" stroke="{ink}" stroke-width="1.6"/>')

            buf.append(f'<text x="{ml-34}" y="{((yr-30)+(yl+22))/2+4:.1f}" font-size="10.5" fill="{faint}" text-anchor="end">{a+1}</text>')

            # 一行里只排真正有音的那一侧。以前无条件遍历 mR / mL：左手整行只有
            # 补出来的休止符时 gap=0，那些 0 会叠在右手数字上（实测 3 处 3 和 0
            # 完全同坐标）；右手整行为空时又反过来，小节号 / 力度全落在一个不
            # 存在的"上声部"上，一个字都不画。
            rows = []
            if has_r:
                rows.append((mR, yr, "top"))
            if has_l:
                rows.append((mL, yl, "top" if not has_r else "bot"))
            for ms, yy, side in rows:
                carry = {}
                dyn_state = ""
                for mi in range(a, min(b, len(ms))):
                    items = ms[mi]
                    if not items:
                        continue
                    bar_x, bar_w = bar_geo[mi]
                    bar_start = mi * upb
                    _place_bar(items, bar_x, bar_w, bar_start, upb, beat=sub)
                    last_bar = mi == len(ms) - 1
                    is_sec = mi in sec_start and side == "top"

                    # 三连音：组内三个音等距排开，上方标一个小 3
                    trips = {}
                    for it in items:
                        if it.trip:
                            trips.setdefault(it.trip, []).append(it)
                    trip_marks = []
                    for g in trips.values():
                        if len(g) < 3:
                            continue
                        g.sort(key=lambda z: z.x)
                        x0, x1 = g[0].x, g[-1].x
                        step = (x1 - x0) / (len(g) - 1)
                        for k, it in enumerate(g):
                            it.x = x0 + step * k
                        trip_marks.append((x0, x1))

                    # 五连音 / 七连音：同拍同组的音等距排开，上方标小 5 / 7
                    tupls = {}
                    for it in items:
                        if it.tupl:
                            tupls.setdefault((it.tupl, it.tb), []).append(it)
                    tupl_marks = []
                    for key, g in tupls.items():
                        n_t = key[0]
                        if len(g) < n_t:
                            continue
                        g.sort(key=lambda z: z.x)
                        x0, x1 = g[0].x, g[-1].x
                        step = (x1 - x0) / max(1, len(g) - 1)
                        for k, it in enumerate(g):
                            it.x = x0 + step * k
                        tupl_marks.append((x0, x1, n_t))

                    # 倚音避让：前一个音压得太近就收窄间距，免得小数字叠在一起
                    prev_right = -1e9
                    for it in items:
                        if it.gr:
                            room = (it.x + DIGIT_W / 2) - prev_right
                            n_g = max(1, len(it.gr))
                            it.gr_step = max(5.5, min(11.0, (room - 5.0) / n_g))
                        prev_right = it.x + DIGIT_W

                    # 力度记号：上声部往上让、下声部往下让，各自躲开自己这一行的
                    # 上加点 / 下加点 / 和弦 / 装饰音 / 三连音（v0.11.1 修遮挡）
                    d_now = _dyn_of(items)
                    dyn_y = None
                    it0 = next((z for z in items if not z.rest), None)
                    if d_now and d_now != dyn_state and it0 is not None:
                        dw = max(11.0, 7.8 * len(d_now))
                        ups, dns = _dyn_extent(items, it0.x, it0.x + dw)
                        if side == "top":
                            dyn_y = min(yy - 34.0, yy - ups - 9.0)
                        else:
                            dyn_y = max(yy + 34.0, yy + dns + 17.0)
                        buf.append(f'<text x="{it0.x:.1f}" y="{dyn_y:.1f}" font-size="14.5" '
                                   f'font-style="italic" font-weight="600" fill="{accent}" '
                                   f'opacity=".92">{d_now}</text>')
                        dyn_state = d_now

                    # 和弦符号：按格定位，画在上声部小节头的上方（v0.15 新增）
                    if chords and side == "top":
                        for c in chords:
                            try:
                                cs = float(c.get("start") or 0)
                            except Exception:
                                continue
                            cb = int(cs // upb)
                            if cb != mi or not (c.get("label") or ""):
                                continue
                            cx = bar_x + (cs - cb * upb) / float(upb) * bar_w + 2.0
                            cy = yy - 50.0 if not is_sec else yy - 50.0
                            buf.append(f'<text x="{cx:.1f}" y="{cy:.1f}" font-size="12.5" '
                                       f'font-weight="600" fill="{accent}" opacity=".95">'
                                       f'{_esc(c["label"])}</text>')

                    if is_sec:
                        ly = (dyn_y - 15.0) if dyn_y is not None else (yy - 38.0)
                        if chords:
                            ly -= 14.0
                        buf.append(f'<text x="{bar_x:.1f}" y="{ly:.1f}" font-size="13" '
                                   f'font-weight="700" fill="{accent}" opacity=".9">'
                                   f'{sec_letter.get(mi, "")}</text>')

                    # 速度记号：标在渐慢/渐快**开始**那一小节的左上，与 ABC/MusicXML 对齐
                    if side == "top" and mi in _tm_map:
                        buf.append(f'<text x="{bar_x:.1f}" y="{yy-62:.1f}" '
                                   f'font-size="12" font-style="italic" fill="{accent}" '
                                   f'opacity=".9">{_tm_map[mi]}</text>')

                    # 跨小节延音：上一小节末尾 → 本小节首音
                    first = items[0]
                    for m in first.tie_from:
                        if m in carry and m in first.midi:
                            x1, y1 = carry[m]
                            a2 = first.midi.index(m)
                            x2 = first.x + DIGIT_W / 2
                            y2 = _arc_y_at(first, yy, a2)
                            buf.append(f'<path d="M{x1:.1f} {y1:.1f} C{x1+10:.1f} {y1-9:.1f}, '
                                       f'{x2-10:.1f} {y2-9:.1f}, {x2:.1f} {y2:.1f}" fill="none" '
                                       f'stroke="{accent}" stroke-width="1.2" opacity=".85"/>')

                    beams = {id(g[0]): g for g in _beam_groups(items)}
                    inbeam = {id(it) for g in beams.values() for it in g}
                    for it in items:
                        buf.extend(_draw_item(it, yy, ink, draw_under=id(it) not in inbeam))
                    for g in beams.values():
                        x1, x2 = g[0].x, g[-1].x + DIGIT_W
                        level = min(it.under for it in g)
                        for l in range(level):
                            yy2 = yy + 8 + l * 4.6
                            buf.append(f'<line x1="{x1:.1f}" y1="{yy2:.1f}" x2="{x2:.1f}" y2="{yy2:.1f}" '
                                       f'stroke="{ink}" stroke-width="1.4"/>')

                    for tx1, tx2 in trip_marks:
                        mx = (tx1 + tx2) / 2 + DIGIT_W / 2
                        buf.append(f'<text x="{mx:.1f}" y="{yy-27:.1f}" font-size="11" font-style="italic" '
                                   f'fill="{accent}" text-anchor="middle" opacity=".9">3</text>')

                    for tx1, tx2, n_t in tupl_marks:
                        mx = (tx1 + tx2) / 2 + DIGIT_W / 2
                        buf.append(f'<text x="{mx:.1f}" y="{yy-27:.1f}" font-size="11" font-style="italic" '
                                   f'fill="{accent}" text-anchor="middle" opacity=".9">{n_t}</text>')

                    # 小节内相邻同音的延音弧
                    for i1 in range(1, len(items)):
                        pv, cu = items[i1 - 1], items[i1]
                        if pv.rest or cu.rest or pv.end != cu.start:
                            continue
                        for m in set(pv.midi) & set(cu.midi):
                            a1 = pv.midi.index(m)
                            a2 = cu.midi.index(m)
                            x1 = pv.x + DIGIT_W / 2
                            x2 = cu.x + DIGIT_W / 2
                            y1 = _arc_y_at(pv, yy, a1)
                            y2 = _arc_y_at(cu, yy, a2)
                            buf.append(f'<path d="M{x1:.1f} {y1:.1f} C{x1+7:.1f} {y1-8:.1f}, '
                                       f'{x2-7:.1f} {y2-8:.1f}, {x2:.1f} {y2:.1f}" fill="none" '
                                       f'stroke="{accent}" stroke-width="1.1" opacity=".8"/>')

                    carry = {}
                    last = items[-1]
                    if not last.rest:
                        for m in last.tie_to:
                            if m in last.midi:
                                a1 = last.midi.index(m)
                                carry[m] = (last.x + DIGIT_W - 2, _arc_y_at(last, yy, a1))

                    # 小节线
                    bx = bar_x + bar_w
                    h0, h1 = yy - 30, yy + 20
                    if last_bar:
                        buf.append(f'<line x1="{bx-6:.1f}" y1="{h0:.1f}" x2="{bx-6:.1f}" y2="{h1:.1f}" '
                                   f'stroke="{ink}" stroke-width="1.1"/>')
                        buf.append(f'<line x1="{bx-1:.1f}" y1="{h0:.1f}" x2="{bx-1:.1f}" y2="{h1:.1f}" '
                                   f'stroke="{ink}" stroke-width="3.2"/>')
                    elif (mi + 1) in sec_start:
                        for dx in (0.0, 5.0):
                            buf.append(f'<line x1="{bx-dx:.1f}" y1="{h0:.1f}" x2="{bx-dx:.1f}" '
                                       f'y2="{h1:.1f}" stroke="{ink}" stroke-width="1.2"/>')
                    else:
                        buf.append(f'<line x1="{bx:.1f}" y1="{h0:.1f}" x2="{bx:.1f}" y2="{h1:.1f}" '
                                   f'stroke="{ink}" stroke-width="1.1" opacity=".85"/>')
            y += line_h[li]
        return buf

    # ---- 组装每页 SVG ----
    def wrap(buf, h):
        head = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{h:.0f}" '
                f'viewBox="0 0 {width} {h:.0f}" font-family="Georgia,\'Times New Roman\',serif">'
                f'<rect width="{width}" height="{h:.0f}" fill="{paper}"/>')
        return head + "\n".join(buf) + '</svg>'

    if not (page_height and page_height > 0):
        elements = emit(list(range(len(lines))), True)
        body_h = cont_top + sum(line_h) if not lines else header_h + sum(line_h) + 36
        return wrap(elements, max(body_h, total_h))

    svgs = []
    n = len(pages)
    for pi, idxs in enumerate(pages):
        buf = emit(idxs, pi == 0)
        buf.append(f'<text x="{width - ml:.1f}" y="{page_height - 14:.1f}" font-size="10.5" '
                   f'fill="{faint}" text-anchor="end">{pi + 1} / {n}</text>')
        svgs.append(wrap(buf, page_height))
    return svgs
