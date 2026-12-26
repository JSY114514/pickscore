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

import hands as HM

DEGREE = {0: ("1", ""), 1: ("1", "#"), 2: ("2", ""), 3: ("3", "b"), 4: ("3", ""),
          5: ("4", ""), 6: ("4", "#"), 7: ("5", ""), 8: ("6", "b"), 9: ("6", ""),
          10: ("7", "b"), 11: ("7", "")}

KEY_TONIC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
             "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10,
             "Bb": 10, "B": 11}

DIGIT_W = 15.0
DIGIT_UP = 15.0      # 20px 字号的上伸
ACC_W = 9.0          # 变音记号 ♭/♯/♮ 画在数字左上（12.5px），比旧版更大更清楚
ARP_W = 8.0          # v0.42.0：宽和弦的琶音波浪线画在数字左侧，占位同变音记号
DASH_W = 22.0
DOT_W = 7.0
GAP = 4.0
CHORD_GAP = 22.0     # 和弦层距（v0.25.0 专业简谱：26 → 22，和弦列更紧凑，整行不再被撑高）
ROW_GAP = 64.0
PAD = 8.0
BAR_GAP = 6.0        # 小节线前的呼吸位：专业制谱不会让数字贴着竖线
# v0.25.0：字体改无衬线粗体（Helvetica / Arial / 苹方 / 微软雅黑），像虫虫钢琴那种出版简谱；
# 旧版是 Georgia 衬线，数字又细又散，看着像草稿。
FONT = "'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"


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
    __slots__ = ("digits", "accs", "octs", "midi", "fings", "nids", "under", "dot", "dashes",
                 "x", "w", "start", "end", "beat", "rest", "tie_from", "tie_to",
                 "vel", "trip", "tupl", "tb", "orn", "gr", "gr_step", "voice", "lyric", "arp")

    def __init__(self):
        self.voice = 0                 # v0.39.0：同一只手一行内的声部号（0 = 旋律 / 主声部）
        self.lyric = None              # v0.39.0：对齐到这一列音的歌词（None = 无）
        self.digits = []
        self.accs = []
        self.octs = []
        self.midi = []
        self.fings = []                # v0.35.0：每层音的指法 1..5（0 = 不标）
        self.nids = []                 # v0.36.0：每层音在 notes 里的下标（-1 = 无，画成 data-n 供点谱改音）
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
        self.arp = False               # v0.42.0：宽和弦（>手型上限）标琶音滚奏


def _item_w(it):
    """一个 item 的横向占地。变音记号画在数字左边，必须计入宽度，
    否则密集段落里 ♭6 会压到前一个音上。

    v0.26.1：it.x 改为「含变音记号的盒子左缘」，数字本体从 x + _acc_pad(it) 起画，
    盒子里所有内容都在 [x, x+w] 内，排版的间距计算才不会漏掉下一个音的 ♭。"""
    acc = getattr(it, "accs", None) or []
    w = DIGIT_W + (DOT_W if it.dot else 0) + it.dashes * DASH_W
    if any(a for a in acc):
        w += ACC_W
    if getattr(it, "arp", False):
        w += ARP_W
    return w


def _acc_pad(it):
    acc = getattr(it, "accs", None) or []
    pad = ACC_W if any(a for a in acc) else 0.0
    if getattr(it, "arp", False):
        pad += ARP_W          # 琶音波浪线占在数字左侧
    return pad


def _digit_x(it):
    """数字本体（不含变音记号）的左缘。"""
    return it.x + _acc_pad(it)


def _center(it):
    """数字本体中心 x（延音弧 / 连音记号 / 对位都以这个为准）。"""
    return _digit_x(it) + DIGIT_W / 2


# ---- 和弦行距（v0.26.1）：按每层八度点自适应，点不再压在数字上 ----
DOT_STEP = 6.2
DOT_R = 1.7


def _oct_dn(it, i):
    if i < 0 or i >= len(it.octs):
        return 0
    return min(max(-int(it.octs[i] or 0), 0), 3)


def _oct_up(it, i):
    if i < 0 or i >= len(it.octs):
        return 0
    return min(max(int(it.octs[i] or 0), 0), 3)


def _dots_up_h(k):
    """k 个上加点从基线算起占多高。"""
    return 0.0 if k <= 0 else 17.0 + DOT_STEP * (k - 1) + DOT_R


def _dots_dn_h(it, i):
    """第 i 层 k 个下加点从该层基线算起占多深（只考虑点本身）。"""
    k = _oct_dn(it, i)
    if k <= 0:
        return 0.0
    base = (8 + it.under * 4.6 + 6) if (it.under and i == 0) else 12.5
    return base + DOT_STEP * (k - 1) + DOT_R


def _finger_at(it, i):
    """第 i 层音的指法编号（1..5）；没标 / 无效 = 0。"""
    f = getattr(it, "fings", None) or []
    if i < 0 or i >= len(f):
        return 0
    try:
        v = int(f[i] or 0)
    except Exception:
        v = 0
    return v if 1 <= v <= 5 else 0


FINGER_FS = 9.5       # 指法小数字字号（主数字 20）
FINGER_TOP = 8.0      # 指法小数字从基线到字顶的高度（约字号 ×0.85）


def _finger_ext(it, i):
    """第 i 层数字基线 → 该层指法小数字字顶的高度；没标 = 0。"""
    if not _finger_at(it, i):
        return 0.0
    k = _oct_up(it, i)
    base = _dots_up_h(k) if k > 0 else 17.0
    return base + 2.5 + FINGER_TOP


def _finger_gap(it):
    """该 item 顶层有没有指法小字；有就返回它额外占的高度（给倚音 / 装饰音 / 连音号 / 延音弧让位）。"""
    if not _finger_at(it, _top_layer(it)):
        return 0.0
    k = _oct_up(it, _top_layer(it))
    base = _dots_up_h(k) if k > 0 else 17.0
    return base + 2.5 + FINGER_TOP - max(DIGIT_UP, _dots_up_h(k))


def _row_gap(it, i):
    """第 i 层（低）与 i+1 层（高）之间的行距。
    下层的上加点 + 上层的下加点都要放进这段空隙，否则旧版 22px 的固定行距
    会让上层数字的下加点直接压进下层数字里（v0.25.0 最明显的遮挡）。
    v0.35.0：下层标了指法小数字也要算进来，不然会顶到上层数字。"""
    low_top = max(DIGIT_UP, _dots_up_h(_oct_up(it, i)), _finger_ext(it, i)) + 3.0
    up_bot = max(2.0, _dots_dn_h(it, i + 1)) + 3.0
    return max(CHORD_GAP, low_top + up_bot)


def _layer_off(it, i):
    """第 i 层比最低层高多少像素。"""
    return sum(_row_gap(it, k) for k in range(max(0, i)))


def _layer_y(it, yy, i):
    return yy - _layer_off(it, i)


def _top_layer(it):
    return max(0, len(it.digits) - 1)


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


VOICE_MAX = 3       # v0.39.0：同一只手一小节内最多拆几个声部（超过的并进最后一个声部）
VOICE_GAP = 12.0    # 声部之间的垂直间距（上一个声部的下伸 → 下一个声部的上伸）


def _layout(notes, units_per_bar, tonic, rest=True, sub=4, span_max=12,
            max_voices=VOICE_MAX):
    """一只手 → 每小节一个 item 列表。同时按下的音合成一个和弦。

    跨小节的延音按简谱规矩拆开（两段之间画延音弧），空出来的时间补 0（休止）。

    v0.39.0 多声部：同一只手一小节里如果出现「按住不放的长音」和「后起的音」时间重叠，
    以前会把它们首尾顺排 —— 长音占完宽度，后起的音被挤到后面，看着像下一拍才弹，
    节奏全错。现在按起止时间把重叠的起音列贪心分进不同声部（最多 VOICE_MAX 个），
    每个声部有自己的完整时间线 + 各自的 0 休止，列对齐由 _place_bar 统一按时间算。

    v0.76.0 合谱两行：max_voices=1 时同一只手只排一行（双手合谱 = 右手一行 + 左手一行）。
    重叠的后起音不再另开第三行；同一时刻的多个音仍并成和弦（纵向叠写），
    前一个音若与下一音重叠，显示时值收束到下一音起音（保留全部音高 / 起音 / 编辑下标）。
    """
    if not notes:
        return []
    total = max(n["start"] + n["dur"] for n in notes)
    bars = max(1, int(math.ceil(total / units_per_bar)))

# ---- v0.39.0：按「音符段」分声部 ----
    # 先把每个音按小节线切成段，记下它是不是延音的续段（head）/ 要不要延续（tail）。
    # 注意 head / tail 按 (小节, 起音, 音高) 记：同一刻可能有多个音，其中一个在延续。
    segs = [[] for _ in range(bars)]     # 每小节: [st, en, midi, vel, trip, orn, finger, nid]
    head, tail = set(), set()
    gr_map = {}
    tupl_map = {}
    for n in notes:
        st0, en0 = n["start"], min(n["start"] + n["dur"], bars * units_per_bar)
        if n.get("gr") and n["start"] not in gr_map:
            gr_map[n["start"]] = n["gr"][:3]
        if n.get("tupl") and n["start"] not in tupl_map:
            tupl_map[n["start"]] = (int(n["tupl"]), int(n.get("tb") or 0))
        first = True
        st = st0
        while st < en0:
            bar = int(st // units_per_bar)
            seg_end = min(en0, (bar + 1) * units_per_bar)
            # v0.35.0：指法只标在起音那一段，跨小节延音的后半段不重复标（0 = 不标）
            fng = int(n.get("_finger") or 0) if first else 0
            # v0.36.0：带上这个音在 notes 里的下标；跨小节延音的续段不重复标（first 之后 -1）
            nid = int(n.get("_nid", -1)) if first else -1
            if not first:
                head.add((bar, st, n["midi"]))
            if seg_end < n["start"] + n["dur"]:
                tail.add((bar, st, n["midi"]))
            segs[bar].append([st, seg_end, n["midi"], n.get("vel", 80),
                              n.get("trip", 0), n.get("orn"), fng, nid])
            first = False
            st = seg_end

    def _mk_item(st, en, vi, segs_, bar):
        """一个起音列（同刻的一个和弦 / 单音）→ _Item。"""
        it = _Item()
        it.start = st
        it.beat = int(st // sub)
        it.end = en
        it.voice = vi
        it.orn = next((g[5] for g in segs_ if g[5]), None)
        _g = gr_map.get(st)
        if _g:
            # 倚音在主音左上角，画成小号数字 + 一条小斜线（简谱惯例）
            it.gr = []
            for gm in _g:
                gd, _gacc, goct = _deg(int(gm), tonic)
                it.gr.append((gd + (_gacc or ""), goct))
        # 和弦音从低到高排：digits[0] 是最低音，画在 y（最下），
        # 往后每个音往上抬 CHORD_GAP。（旧的 -z[0] 降序会把和弦画反）
        for g in sorted(segs_, key=lambda z: z[2]):
            m = g[2]
            d, acc, octv = _deg(m, tonic)
            it.digits.append(d)
            it.accs.append(acc)
            it.octs.append(octv)
            it.midi.append(m)
            it.fings.append(g[6])
            it.nids.append(g[7])
        it.trip = next((g[4] for g in segs_ if g[4]), 0)
        it.arp = bool(len(it.midi) > 1 and max(it.midi) - min(it.midi) > span_max)
        _tp = tupl_map.get(st, 0)
        it.tb = _tp[1] if _tp else 0
        it.tupl = _tp[0] if _tp else 0
        it.under, it.dot, it.dashes = _dur_symbol((it.end - it.start) / float(sub))
        if it.trip:
            # 三连音按八分写一条减时线：三个音各占 1/3 拍，画两条会显得像十六分。
            # 附点也必须清掉 —— 1/3 拍落进 _dur_symbol 的兜底分支会返回「双线 + 附点」。
            it.under = 1
            it.dot = 0
            it.dashes = 0
        it.w = _item_w(it)
        it.tie_from = {m for m in it.midi if (bar, st, m) in head}
        it.tie_to = {m for m in it.midi if (bar, st, m) in tail}
        it.vel = int(sum(g[3] for g in segs_) / max(1, len(segs_)))
        return it

    mv = max(1, min(int(max_voices or 1), VOICE_MAX))

    def _tiny_gap(a, b):
        # v0.60.0：32 分（乃至更短）的微休止不印。音频转谱里音符时值来自
        # 真实触键长短，断奏 / 量化取整常在两个音之间留下 1/8 拍的小缝；
        # 印成「0」会让谱面到处是碎休止，读者会以为漏了半拍。
        # 只清理小于 1/4 拍（十六分休止）的空隙；十六分 / 八分休止照常印。
        return (b - a) / float(max(1, sub)) < 0.25 - 1e-9

    out = []
    prev_voice = {}          # 上一小节末尾 tie_to 的音 → 它所在的声部（延音跨小节保持同一行声部）
    prev_kept_tail = set()   # v0.76.0：单声部收束后，上一小节真正延续到下一小节的音高
    for bar in range(bars):
        bar_start = bar * units_per_bar
        bar_end = bar_start + units_per_bar

        # 同音同起音的重复段先并成一段（取最长），否则会被劈成两个声部
        dedup = {}
        for sg in segs[bar]:
            key = (sg[0], sg[2])
            if key in dedup:
                if sg[1] > dedup[key][1]:
                    dedup[key][1] = sg[1]
            else:
                dedup[key] = list(sg)

        # 按「同起同止」聚成和弦簇 —— 和弦必须整体进同一个声部，
        # 不然 C-E-G 三个音会被拆到三行去。
        clusters = {}
        for sg in sorted(dedup.values(), key=lambda z: (z[0], -z[2], -z[1])):
            clusters.setdefault((sg[0], sg[1]), []).append(sg)
        clist = []
        for (st, en), grp in clusters.items():
            clist.append({"st": st, "en": en, "segs": grp, "hi": max(g[2] for g in grp)})
        # 延续音（tie_from）优先留在上一小节它所在的声部：先把延续簇定好声部，
        # 同一起音的新音（哪怕音更高）不许抢它的声部，否则延音弧两端基线不一致会成折线。
        for c in clist:
            c["hint"] = None
            for g in c["segs"]:
                m = g[2]
                if (bar, c["st"], m) in head and prev_voice.get(m) is not None:
                    c["hint"] = prev_voice[m]
                    break
        # 同一起音：延续簇先行；其余高音（旋律）先占声部 0；同一簇内按时值长的先排
        clist.sort(key=lambda c: (c["st"], 0 if c["hint"] is not None else 1, -c["hi"], -c["en"]))

        if mv <= 1:
            # v0.76.0：单声部收束。按起音时刻并列（同刻多音 = 和弦列），
            # 前一个音若压到后一个音的起音，显示时值截到后一个音起音处；
            # 起音、音高、data-n 全部保留，只让这一只手稳定占一行。
            by_st = {}
            for c in clist:
                cur = by_st.get(c["st"])
                if cur is None:
                    by_st[c["st"]] = {"st": c["st"], "en": c["en"], "segs": list(c["segs"])}
                else:
                    cur["segs"].extend(c["segs"])
                    cur["en"] = max(cur["en"], c["en"])
            cols = [by_st[k] for k in sorted(by_st.keys())]
            for ci, col in enumerate(cols):
                lim = cols[ci + 1]["st"] if ci + 1 < len(cols) else bar_end
                if col["en"] > lim:
                    col["en"] = lim
                if col["en"] <= col["st"]:
                    col["en"] = min(bar_end, col["st"] + 1)
            vitems = []
            cursor = bar_start
            for col in cols:
                if rest and col["st"] - cursor >= 1 and not _tiny_gap(cursor, col["st"]):
                    r = _rest_item(cursor, col["st"], sub)
                    r.voice = 0
                    vitems.append(r)
                it = _mk_item(col["st"], col["en"], 0, col["segs"], bar)
                # 上一小节被收束掉的延音，下一小节不能再画「接回」弧
                if it.tie_from:
                    it.tie_from = {m for m in it.tie_from if m in prev_kept_tail}
                if it.tie_to and col["en"] < bar_end - 1e-6:
                    it.tie_to = set()
                vitems.append(it)
                cursor = max(cursor, col["en"])
            if rest and bar_end - cursor >= 1 and not _tiny_gap(cursor, bar_end):
                r = _rest_item(cursor, bar_end, sub)
                r.voice = 0
                vitems.append(r)
            last = next((x for x in reversed(vitems) if not x.rest), None)
            prev_kept_tail = set()
            if last is not None and last.end >= bar_end - 1e-6:
                prev_kept_tail = {m for m in (last.tie_to or ()) if m in last.midi}
            prev_voice = {m: 0 for m in prev_kept_tail}
            items = vitems
            items.sort(key=lambda z: (z.start, z.voice))
            out.append(items)
            continue

        neg = -1e9
        v_ends = []
        voices = {}
        for c in clist:
            st, en = c["st"], c["en"]
            hint = c["hint"]
            vi = None
            if hint is not None and hint < mv:
                he = v_ends[hint] if hint < len(v_ends) else neg
                if he <= st + 1e-6:
                    vi = hint
            if vi is None:
                for k, e in enumerate(v_ends):
                    if e <= st + 1e-6:
                        vi = k
                        break
            if vi is None:
                if len(v_ends) < mv:
                    vi = len(v_ends)
                    v_ends.append(en)
                else:
                    vi = len(v_ends) - 1      # 超过 mv：并进最后一个声部（并成和弦列）
            while len(v_ends) <= vi:
                v_ends.append(neg)
            v_ends[vi] = max(v_ends[vi], en)
            voices.setdefault(vi, []).append(c)

        items = []
        nxt_prev = {}
        for vi in sorted(voices.keys()):
            cols = []
            for c in sorted(voices[vi], key=lambda z: (z["st"], -z["hi"])):
                if cols and cols[-1]["st"] == c["st"]:
                    cols[-1]["segs"].extend(c["segs"])
                    cols[-1]["en"] = max(cols[-1]["en"], c["en"])
                else:
                    cols.append({"st": c["st"], "en": c["en"], "segs": list(c["segs"])})
            cursor = bar_start
            vitems = []
            for c in cols:
                if rest and c["st"] - cursor >= 1 and not _tiny_gap(cursor, c["st"]):
                    r = _rest_item(cursor, c["st"], sub)
                    r.voice = vi
                    vitems.append(r)
                vitems.append(_mk_item(c["st"], c["en"], vi, c["segs"], bar))
                cursor = max(cursor, c["en"])
            if rest and bar_end - cursor >= 1 and not _tiny_gap(cursor, bar_end):
                r = _rest_item(cursor, bar_end, sub)
                r.voice = vi
                vitems.append(r)
            items.extend(vitems)
            last = next((x for x in reversed(vitems) if not x.rest), None)   # 末尾的 0 休止不算
            if last is not None and len(last.digits) == 1:
                for m in (last.tie_to or ()):
                    if m in last.midi:
                        nxt_prev[m] = vi
        prev_voice = nxt_prev
        prev_kept_tail = set()       # 多声部沿用旧逻辑，不参与单声部收束过滤
        # 平铺顺序：同一起音时刻声部号小的在前；否则按时间
        items.sort(key=lambda z: (z.start, z.voice))
        out.append(items)
    return out


def _bar_min_w(items):
    if not items:
        return DIGIT_W + 2 * PAD + BAR_GAP
    w = 2 * PAD + BAR_GAP
    for it in items:
        w += it.w
    return w + GAP * max(0, len(items) - 1)


def _pack_lines(min_ws, avail, max_bars=6, min_bars=2, break_before=None):
    """把小节分行（v0.60.0 微调）。

    DP 代价 = 行宽与版心的相对留白的平方和（末行的基础留白不计），再给
    "只有 1 小节的行" 加罚，行长就均匀了。
    新增两条出版惯例：
      · break_before 里的小节（段落起点）优先另起一行（小幅奖励，挤不下时仍可不断）；
      · 多行排版时末行不单独留 1 小节（孤行罚 0.55）。"""
    n = len(min_ws)
    if n == 0:
        return []
    bb = set(break_before or ())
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
            if last and n > max_bars and cnt < min_bars:
                cost += 0.55
            if (j + 1) in bb and not last:
                cost = max(0.0, cost - 0.10)      # 段落起点另起一行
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
    """小节内落字（v0.60.0 重写）。

    简谱讲究「按拍分组」：每跨一拍多算 beat_gap 格宽度，拍内收紧、拍间分开。
    先按时间比例出自然位置 → 连音列（三连音 / 五连音 / 七连音）等距化 →
    再用前推 + 右端回压把列间距压到「不重叠」的硬约束。

    旧版在连音等距化之后直接 `squeeze = min(0.22, over/span)` 均匀回缩，
    会把相邻列的间距压到小于数字宽度：实测 CPE 巴赫、肖邦玛祖卡出现
    「0」与数字重叠 / 完全同坐标，三连音中音被拽回压在 32 分休止上。
    现在任何回缩都保留 widths + GAP*0.75 的最小占位，宁可行尾略微越线
    （含变音记号的盒子本来就留了余量），也绝不让两个字叠在一起。"""
    inner = max(1.0, bar_w - 2 * PAD - BAR_GAP)
    beats = max(1, int(round(upb / float(beat))))
    extra = beat_gap * (beats - 1)

    by_t = {}
    for it in items:
        by_t.setdefault(it.start, []).append(it)
    starts = sorted(by_t)
    if not starts:
        return items
    idx_of = {t: i for i, t in enumerate(starts)}

    # 1) 时间比例的自然位置（列盒左缘）
    xs = []
    for t in starts:
        off = max(0.0, min(upb, t - bar_start))
        b = int(off // beat)
        xs.append(bar_x + PAD + inner * (off + beat_gap * b) / (upb + extra))

    # 2) 连音列等距化（在碰撞求解之前做，列位置统一写回，同刻各声部仍严格对齐）
    def _equalize(groups):
        for idxs in groups:
            if len(idxs) < 2:
                continue
            x0, x1 = xs[idxs[0]], xs[idxs[-1]]
            step = (x1 - x0) / float(len(idxs) - 1)
            for k, ci in enumerate(idxs):
                xs[ci] = x0 + step * k

    trip_groups, tupl_groups = {}, {}
    for it in items:
        if getattr(it, "trip", 0):
            trip_groups.setdefault((it.voice, it.trip), set()).add(it.start)
        if getattr(it, "tupl", 0) and int(it.tupl) > 1:
            tupl_groups.setdefault((it.voice, it.tupl, it.tb), set()).add(it.start)
    _equalize([[idx_of[t] for t in sorted(ts)] for ts in trip_groups.values()
               if len(ts) >= 3])
    _equalize([[idx_of[t] for t in sorted(ts)] for (vk, nt, tb), ts in tupl_groups.items()
               if len(ts) >= nt])

    # 3) 不重叠硬约束：前推 → 左移 / 右端回压；只有数学上塞不下才允许极轻微越线
    widths = [max(it.w for it in by_t[t]) for t in starts]
    G = GAP * 0.75
    left0 = bar_x + PAD
    right = bar_x + bar_w - PAD - BAR_GAP
    for i in range(1, len(xs)):
        need = xs[i - 1] + widths[i - 1] + G
        if xs[i] < need:
            xs[i] = need
    over = xs[-1] + widths[-1] - right
    if over > 0:
        slack = xs[0] - left0
        if slack > 0:
            sh = min(slack, over)
            xs = [x - sh for x in xs]
            over -= sh
    if over > 0:
        xs[-1] = right - widths[-1]
        for i in range(len(xs) - 2, -1, -1):
            xs[i] = min(xs[i], xs[i + 1] - G - widths[i])
        if xs[0] < left0:
            cur = left0
            for i in range(len(xs)):
                xs[i] = cur
                cur += widths[i] + G

    for ci, t in enumerate(starts):
        for it in by_t[t]:
            it.x = xs[ci]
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


def _beam_runs(items):
    """减时线的连法（v0.25.0 专业简谱重做）：

      · 第一层（八分线）：同一小节里「时间上首尾相接」的短音连成一条长线 ——
        跨拍不断。出版简谱里整小节连续八分 / 十六分就是一条通长的减时线，
        旧版按拍每两三个音断一次，看着像一堆短横杠，很业余。
      · 第二 / 三层：按拍分组断线（同一拍内、首尾相接的 under≥2 / ≥3 才连），
        这样十六分音符还能一眼看出拍子在哪。
      · 休止符 0 的减时线也在这条链里（0 跟前后音共用一条线，不孤立）。

    返回 [(level, x1, x2)]，level 0 = 最上面那条线（y+8），1 = 第二条（y+12.6）…"""
    runs = []
    n = len(items)
    i = 0
    while i < n:
        it = items[i]
        if it.under >= 1:
            j = i
            while j + 1 < n and items[j + 1].under >= 1 \
                    and abs(items[j + 1].start - items[j].end) < 1e-6:
                j += 1
            runs.append((0, _digit_x(items[i]), _digit_x(items[j]) + DIGIT_W))
            i = j + 1
        else:
            i += 1
    for lv in (1, 2):
        i = 0
        while i < n:
            it = items[i]
            if it.under >= lv + 1:
                j = i
                while j + 1 < n and items[j + 1].under >= lv + 1 \
                        and items[j + 1].beat == it.beat \
                        and abs(items[j + 1].start - items[j].end) < 1e-6:
                    j += 1
                runs.append((lv, _digit_x(items[i]), _digit_x(items[j]) + DIGIT_W))
                i = j + 1
            else:
                i += 1
    return runs


def _dyn_of(items):
    vels = [it.vel for it in items if not it.rest][:4]
    if not vels:
        return ""
    v = sum(vels) / len(vels)
    return "f" if v >= 100 else "mf" if v >= 80 else "mp" if v >= 62 else "p"


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _text_w(s, fs=12.5):
    """粗略估算一段西文 / 和弦符号在 fs 字号下的渲染宽度（px）。
    用于和弦符号层的避让：12.5px 粗体下大写 / 数字约 0.60em，小写窄字母（i l j）约 0.28em，
    m / w 约 0.84em，空格 0.28em，♭/♯/°/7/# 等按 0.5em。宁宽勿窄。"""
    w = 0.0
    for ch in str(s):
        if ch in "iljI.,:;'|!() ":
            w += 0.28
        elif ch in "mwMW":
            w += 0.84
        elif ch.isupper() or ch.isdigit():
            w += 0.64
        elif ch in "♭♯°#":
            w += 0.55
        else:
            w += 0.54
    return w * fs


def _up_extent(it):
    """一个 item 在基线之上占多高（像素，正值向上）。
    高八度点长在「最上面那个音」的头上；v0.26.1 起行距自适应，
    高度 = 最上层偏移 _layer_off + 该层数字 / 八度点 / 倚音 / 装饰音。"""
    n = _top_layer(it)
    off = _layer_off(it, n)
    up = off + DIGIT_UP
    ot = _oct_up(it, n)
    if ot > 0:
        up = max(up, off + _dots_up_h(ot))
    if getattr(it, "gr", None):
        up = max(up, off + 26)
    if getattr(it, "orn", None):
        up = max(up, off + 30)
    if getattr(it, "trip", 0):
        up = max(up, off + 27)
    # v0.35.0：顶层指法小数字在数字 / 八度点之上；倚音 / 装饰音 / 连音号还要再让它 10px
    fe = _finger_ext(it, n)
    if fe > 0:
        up = max(up, off + fe)
    fg = _finger_gap(it)
    if fg > 0:
        if getattr(it, "gr", None):
            up = max(up, off + 26 + fg)
        if getattr(it, "orn", None):
            up = max(up, off + 30 + fg)
        if getattr(it, "trip", 0):
            up = max(up, off + 27 + fg)
    return up


def _dn_extent(it):
    """一个 item 在基线之下占多深（下加点、下划线）。
    带减时线的下加点在所有线之下 8 + under*4.6 + 6 起，每个点再往下 6.2px，半径 1.7。
    其余层的下加点都落在行与行之间的空隙里（由 _row_gap 让位），不参与基线以下深度。"""
    dn = 5.0
    if it.under:
        dn = max(dn, 8 + it.under * 4.6 + 2)
    if _oct_dn(it, 0) > 0:
        dn = max(dn, _dots_dn_h(it, 0))
    return dn


def _tie_y(it, yy, layer):
    """延音弧端点的高度：该层数字顶上 2px；顶上的数字带八度点时抬到最上面那个点之上，
    否则弧会压在点上。layer = 0 是最下面那个音。"""
    cy = _layer_y(it, yy, layer)
    o = _oct_up(it, layer)
    top = 17.0
    if o > 0:
        top = max(top, _dots_up_h(o))
    fe = _finger_ext(it, layer)
    if fe > 0:
        top = max(top, fe)          # 有指法小数字时弧从它上面过，不压字
    return cy - top - 2.0


def _tie_path(x1, y1, x2, y2):
    """同音延音小弧：从上一音中心顶到下一音中心顶，贴着自己那一层走。
    v0.80.0：旧版拱高 6~13px，跨度一长（跨小节/整拍）就变成横跨半行的大弧；
    再加上指法小字只在一端有，端点一高一低触发「桥形」分支，弧顶被抬到和弦层上。
    现在拱高收紧到 5~8px（可见拱高约 4~6px），调用方用 min(y1,y2) 把两端拉平。"""
    span = max(1.0, abs(x2 - x1))
    dy = abs(y2 - y1)
    if dy > 7.0:
        # 兜底：真正的跨层延音（和弦顶音 ↔ 单个音，端点差由调用方兜底），保持桥形
        h = max(4.0, min(8.0, span * 0.18))
        ytop = min(y1, y2) - h
        return (f'M{x1:.1f} {y1:.1f} C{x1 + span * 0.35:.1f} {ytop:.1f}, '
                f'{x2 - span * 0.35:.1f} {ytop:.1f}, {x2:.1f} {y2:.1f}')
    h = max(5.0, min(8.0, span * 0.18))
    return (f'M{x1:.1f} {y1:.1f} C{x1 + span * 0.28:.1f} {y1 - h:.1f}, '
            f'{x2 - span * 0.28:.1f} {y2 - h:.1f}, {x2:.1f} {y2:.1f}')


def _dyn_extent(items, x0, x1):
    """力度记号横向占 [x0, x1] 时，左右两侧的重叠范围要躲多高/多深。"""
    near = [it for it in items if it.x + it.w >= x0 - 1 and it.x <= x1 + 1]
    ups = [_up_extent(it) for it in near]
    dns = [_dn_extent(it) for it in near]
    return (max(ups) if ups else DIGIT_UP), (max(dns) if dns else 5.0)


def _draw_item(it, y, ink, draw_under=True, accent=None, color=None):
    x = _digit_x(it)
    fa = accent or ink
    fc = color or ink
    p = []
    for i, d in enumerate(it.digits):
        cy = _layer_y(it, y, i)
        if it.accs[i]:
            p.append(f'<text x="{x-1.0:.1f}" y="{cy-7.0:.1f}" font-size="12.5" font-weight="500" fill="{fc}" '
                     f'text-anchor="end">{it.accs[i]}</text>')
        _nid = it.nids[i] if i < len(it.nids) else -1
        _dn = f' data-n="{_nid}"' if _nid >= 0 else ''
        p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{cy:.1f}" font-size="20" font-weight="600" fill="{fc}" '
                 f'text-anchor="middle"{_dn}>{d}</text>')
        fv = _finger_at(it, i)
        if fv:
            # v0.35.0：指法小数字——居中标在该层数字（及其八度点）正上方，accent 色，和主数字一眼分得开
            fy = cy - (_dots_up_h(it.octs[i]) if it.octs[i] > 0 else 17.0) - 2.5
            p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{fy:.1f}" font-size="{FINGER_FS:g}" font-weight="700" '
                     f'fill="{fa}" fill-opacity=".92" text-anchor="middle">{fv}</text>')
        octv = it.octs[i]
        if octv > 0:
            for k in range(min(octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{cy-17-k*DOT_STEP:.1f}" r="{DOT_R}" fill="{fc}"/>')
        elif octv < 0:
            # 减时线画在 y+8..y+8+under*4.6（只在最低层下面），最低层的下加点得落在它下面；
            # 上面各层的下加点就紧贴自己那层数字下方 12.5px，行距已按点的个数撑开
            if i == 0:
                base = cy + ((8 + it.under * 4.6 + 6) if it.under else 12.5)
            else:
                base = cy + 12.5
            for k in range(min(-octv, 3)):
                p.append(f'<circle cx="{x+DIGIT_W/2:.1f}" cy="{base+k*DOT_STEP:.1f}" r="{DOT_R}" fill="{fc}"/>')
    if getattr(it, "arp", False):
        # v0.42.0：宽和弦（同手跨度 > 手型上限）左侧画竖向琶音波浪线 —— 表示滚奏，
        # 不是要一只手同时摁住 11 度；x 已由 _acc_pad 让出 ARP_W 的位置。
        xw = x - (ACC_W if any(it.accs) else 0.0) - ARP_W / 2.0
        yt = _layer_y(it, y, _top_layer(it)) - 18.0
        yb = y + 2.0
        segn = max(4, int((yb - yt) / 5.0))
        pts = [f'M{xw:.1f} {yt:.1f}']
        for k in range(segn):
            yy0 = yt + (yb - yt) * (k + 0.5) / segn
            dx = 1.9 if (k % 2 == 0) else -1.9
            pts.append(f'L{xw + dx:.1f} {yy0:.1f}')
        pts.append(f'L{xw:.1f} {yb:.1f}')
        p.append(f'<path d="{" ".join(pts)}" fill="none" stroke="{fc}" '
                 f'stroke-width="1.15" stroke-linejoin="round" opacity=".82"/>')
    if draw_under:
        for l in range(it.under):
            yy = y + 8 + l * 4.6
            p.append(f'<line x1="{x:.1f}" y1="{yy:.1f}" x2="{x+DIGIT_W:.1f}" y2="{yy:.1f}" '
                     f'stroke="{fc}" stroke-width="1.4"/>')
    grs = getattr(it, "gr", None)
    if grs:
        # 倚音：主音左上方一串小数字。以前简谱完全不画倚音，
        # 五线谱上有、简谱上没有，同一个音在两边对不上。
        top_g = _layer_y(it, y, _top_layer(it))
        fg0 = _finger_gap(it)               # v0.35.0：顶层标了指法就把倚音再往上让
        cx0 = x + DIGIT_W / 2
        step_g = getattr(it, "gr_step", 11.0) or 11.0
        for gi, (gd, goct) in enumerate(grs):
            gx = cx0 - min(13.0, 5.0 + step_g * 0.7) - (len(grs) - 1 - gi) * step_g
            gy = top_g - 13 - fg0
            p.append(f'<text x="{gx:.1f}" y="{gy:.1f}" font-size="11" fill="{fc}" '
                     f'text-anchor="middle">{gd}</text>')
            if goct > 0:
                p.append(f'<circle cx="{gx:.1f}" cy="{gy-8:.1f}" r="1.1" fill="{fc}"/>')
            elif goct < 0:
                p.append(f'<circle cx="{gx:.1f}" cy="{gy+9:.1f}" r="1.1" fill="{fc}"/>')
            # 倚音底部一条短弧，和主音分开；不画斜线，斜线一挤就跟数字糊成一团
            p.append(f'<path d="M{gx-4.5:.1f} {gy+2.4:.1f} Q{gx:.1f} {gy+5.4:.1f} {gx+4.5:.1f} {gy+2.4:.1f}" '
                     f'fill="none" stroke="{fc}" stroke-width="0.8"/>')
    orn = getattr(it, "orn", None)
    if orn:
        # 简谱的装饰音写在数字上方：tr 颤音、∿ 上波音、∼ 下波音、∽ 回音
        mark = {"trill": "tr", "umordent": "∿", "mordent": "∼", "turn": "∽"}.get(orn)
        if mark:
            top = _layer_y(it, y, _top_layer(it))
            p.append(f'<text x="{x+DIGIT_W/2:.1f}" y="{top-24-_finger_gap(it):.1f}" font-size="9.5" fill="{fc}" '
                     f'text-anchor="middle" font-style="italic">{mark}</text>')
    if it.dot:
        p.append(f'<circle cx="{x+DIGIT_W+3.5:.1f}" cy="{y-6:.1f}" r="2.0" fill="{fc}"/>')
    for k in range(it.dashes):
        xx = x + DIGIT_W + (DOT_W if it.dot else 0) + k * DASH_W
        p.append(f'<line x1="{xx+2:.1f}" y1="{y-6:.1f}" x2="{xx+DASH_W-6:.1f}" y2="{y-6:.1f}" '
                 f'stroke="{fc}" stroke-width="1.9"/>')
    return p


def _voice_offsets(items):
    """v0.39.0：一行里各声部（voice 0..V-1）基线的下移量，以及整行（含所有声部）的
    (顶高, 总深)。每个声部自己的上下伸照旧由 _up_extent / _dn_extent 算，
    声部之间按「上一个有声部的最大深度 + 下一个有声部的最高点 + VOICE_GAP」排开；
    该行里完全没出现的声部号（比如只挂着一个延续音的声部 1 单独出现）不占高度。"""
    if not items:
        return [0.0], DIGIT_UP, 5.0
    vc = max(int(getattr(it, "voice", 0) or 0) for it in items) + 1
    ups = [None] * vc
    dns = [None] * vc
    for it in items:
        vi = int(getattr(it, "voice", 0) or 0)
        u, d = _up_extent(it), _dn_extent(it)
        ups[vi] = u if ups[vi] is None else max(ups[vi], u)
        dns[vi] = d if dns[vi] is None else max(dns[vi], d)
    offs = [0.0] * vc
    cur = 0.0
    prev_dn = None
    top_up = 0.0
    total_dn = 5.0
    for i in range(vc):
        if ups[i] is None:
            offs[i] = cur
            continue
        if prev_dn is not None:
            cur += prev_dn + ups[i] + VOICE_GAP
        offs[i] = cur
        top_up = max(top_up, ups[i] - cur)
        total_dn = max(total_dn, cur + dns[i])
        prev_dn = dns[i]
    return offs, top_up, total_dn


# ---------- v0.39.0 歌词 ----------
_CJK_RE = None


def _parse_lyrics(s):
    """歌词字符串 → token 列表（一个 token 对一个音 / 一列音）。

    规则（和出版简谱的写法一致）：
      · 空白分词；中文（含日文假名 / 韩文）连写时按「一个字一个 token」自动拆开
      · 拉丁词里的 `-` 当音节分隔（Hel-lo → Hel / lo），单独一个 `-` / `—` / `–` = 延音线
        （这个音不换字，下面画一条「—」）
      · `_` = 这个音不唱（跳过，不占字）
    """
    import re
    cjk = r"\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af"
    toks = []
    for raw in str(s or "").replace("\u3000", " ").split():
        if raw in ("_", "-", "—", "–", "－"):
            toks.append("_" if raw == "_" else "-")
            continue
        if raw in ("|", "/"):
            toks.append("|")            # 小节线：重新对齐到下一小节的第一个音
            continue
        for part in re.findall(r"[%s]|[^\s%s]+" % (cjk, cjk), raw):
            if len(part) == 1 or any(ord(c) >= 0x2E80 for c in part):
                toks.append(part)       # 中文/假名/韩文已按单字切好，直通
            elif "-" in part and not part.startswith("-") and not part.endswith("-"):
                toks.extend([x for x in part.split("-") if x])   # Hel-lo → Hel / lo
            else:
                toks.append(part)
    return toks


def _assign_lyrics(bars, tokens):
    """把歌词 token 按顺序对齐到旋律声部（每条谱表 voice 0 的非休止列，含和弦列顶音）。

    `|` 作为小节线：遇到后把游标直接推进到下一小节的第一个音，方便一段歌词对不齐时手动纠偏。
    返回实际对上的 token 数。"""
    if not tokens:
        return 0
    ti = 0
    n_tok = len(tokens)
    for items in bars:
        # 本小节 voice 0 的起音列（和弦列算一个）
        cols = [it for it in items if not it.rest and int(getattr(it, "voice", 0) or 0) == 0]
        j = 0
        while j < len(cols):
            # 游标停在 `|`：小节线之前如果本小节已经对了字（j>0），说明后面的字要从
            # 下一小节第一个音重新对齐 → 结束本小节；若本小节还没开始（j==0）就吃掉它继续。
            if ti < n_tok and tokens[ti] == "|":
                ti += 1
                if j > 0:
                    break
                continue
            if ti >= n_tok:
                return ti
            t = tokens[ti]
            ti += 1
            if t != "_":
                cols[j].lyric = "—" if t == "-" else t      # 「-」= 不换字，画延音线
            j += 1
    return ti


def _lyric_w(s, fs=13.5):
    """歌词字宽估算（用于相邻字不重叠）。"""
    if not s:
        return 0.0
    w = 0.0
    for ch in str(s):
        if ord(ch) >= 0x2E80:
            w += 1.0
        elif ch in "ilI.,:;'!| ":
            w += 0.3
        elif ch in "mwMW":
            w += 0.85
        else:
            w += 0.56
    return w * fs


# ---------- v0.39.0 反复 / 跳房子 / D.S. / Coda 记号 ----------
JUMP_TEXT = {
    "segno": "", "coda": "", "toCoda": "To Coda",
    "ds": "D.S.", "dsCoda": "D.S. al Coda", "dc": "D.C.", "dcFine": "D.C. al Fine",
    "fine": "Fine", "text": "",
}


def _norm_marks(marks, nb):
    """把前端 / API 传来的曲式记号规整成 (rep_start, rep_end, voltas, jumps)。

    marks 形如::

        {"repeat": [{"start": 0, "end": 7}, ...],          # 0 基小节下标：start 小节左边画反复开始线，end 小节右边画反复结束线
         "volta":  [{"start": 8, "end": 11, "label": "1."}, ...],
         "jumps":  [{"bar": 16, "kind": "dsCoda"}, {"bar": 0, "kind": "segno"}, ...]}

    repeat 也接受 [[0, 7], ...] 的二元组写法；volta 的 label 缺省按 1. / 2. 顺排。
    越界 / 脏数据一律忽略（排版器不能因为一个坏记号整张图挂掉）。"""
    rep_s, rep_e, voltas, jumps = set(), set(), [], []
    if not isinstance(marks, dict) or nb <= 0:
        return rep_s, rep_e, voltas, jumps

    def _int(v):
        try:
            return int(v)
        except Exception:
            return None

    for r in (marks.get("repeat") or [])[:64]:
        if isinstance(r, (list, tuple)) and len(r) >= 2:
            a, b = _int(r[0]), _int(r[1])
        elif isinstance(r, dict):
            a, b = _int(r.get("start", r.get("from"))), _int(r.get("end", r.get("to")))
        else:
            continue
        if a is None or b is None:
            continue
        a = max(0, min(nb - 1, a))
        b = max(0, min(nb - 1, b))
        if b < a:
            a, b = b, a
        rep_s.add(a)
        rep_e.add(b)

    for k, v in enumerate((marks.get("volta") or [])[:32]):
        if not isinstance(v, dict):
            continue
        a, b = _int(v.get("start", v.get("from"))), _int(v.get("end", v.get("to")))
        if a is None or b is None:
            continue
        a = max(0, min(nb - 1, a))
        b = max(0, min(nb - 1, b))
        if b < a:
            a, b = b, a
        lab = str(v.get("label") or "").strip()[:6] or ("%d." % (k + 1))
        voltas.append({"start": a, "end": b, "label": lab})
    voltas.sort(key=lambda z: (z["start"], z["end"]))

    for j in (marks.get("jumps") or [])[:64]:
        if not isinstance(j, dict):
            continue
        bar = _int(j.get("bar"))
        if bar is None or bar < 0 or bar >= nb:
            continue
        kind = str(j.get("kind") or j.get("type") or "text").strip()
        if kind not in JUMP_TEXT:
            kind = "text"
        txt = str(j.get("text") or "").strip()[:24]
        if kind == "text" and not txt:
            continue
        jumps.append({"bar": bar, "kind": kind, "text": txt or JUMP_TEXT.get(kind, "")})
    jumps.sort(key=lambda z: (z["bar"], z["kind"]))
    return rep_s, rep_e, voltas, jumps


def _lane_specs(has_chords, has_tm, has_volta, has_jump):
    """系统上方各层（和弦 / 速度·段落 / 跳房子 / 跳转记号）从系统顶往上叠多高。
    返回 (总高度, {层名: 该层基线距系统顶的像素})。
    v0.80.0：和弦层抬到 11px，给延音弧（贴指法上方 + 拱高约 6px）留出呼吸位，不再压到和弦符号。"""
    d = {}
    off = 11.0
    if has_chords:
        d["chord"] = off
        off += 14.0
    if has_tm:
        d["tm"] = off + 1.0
        off += 15.0
    if has_volta:
        d["volta_line"] = off + 8.0
        d["volta_txt"] = off + 4.0
        off += 22.0
    if has_jump:
        d["jump"] = off + 11.0
        off += 18.0
    return off, d


def _segno(buf, cx, cy, ink):
    """Segno 记号（𝄋 的矢量画法：S 形曲线 + 斜杠 + 两点）。"""
    p = (f'M{cx + 3.2:.1f} {cy - 4.6:.1f} C{cx - 2.6:.1f} {cy - 7.2:.1f} {cx - 4.4:.1f} {cy - 1.8:.1f} {cx:.1f} {cy:.1f} '
         f'C{cx + 4.4:.1f} {cy + 1.8:.1f} {cx + 2.6:.1f} {cy + 7.2:.1f} {cx - 3.2:.1f} {cy + 4.6:.1f}')
    buf.append(f'<path d="{p}" fill="none" stroke="{ink}" stroke-width="1.5" stroke-linecap="round"/>')
    buf.append(f'<line x1="{cx + 5.2:.1f}" y1="{cy - 7.4:.1f}" x2="{cx - 5.2:.1f}" y2="{cy + 7.4:.1f}" '
               f'stroke="{ink}" stroke-width="1.2"/>')
    for dx, dy in ((-4.6, -5.2), (4.6, 5.2)):
        buf.append(f'<circle cx="{cx + dx:.1f}" cy="{cy + dy:.1f}" r="1.25" fill="{ink}"/>')


def _coda_sym(buf, cx, cy, ink):
    """Coda 记号（𝄌 的矢量画法：圆 + 十字，十字伸出圆外）。"""
    buf.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="4.4" fill="none" stroke="{ink}" stroke-width="1.4"/>')
    buf.append(f'<line x1="{cx - 7.2:.1f}" y1="{cy:.1f}" x2="{cx + 7.2:.1f}" y2="{cy:.1f}" stroke="{ink}" stroke-width="1.3"/>')
    buf.append(f'<line x1="{cx:.1f}" y1="{cy - 7.2:.1f}" x2="{cx:.1f}" y2="{cy + 7.2:.1f}" stroke="{ink}" stroke-width="1.3"/>')


def _repeat_sign(buf, x, kind, ink, sys_top, sys_bot, centers):
    """反复小节线。kind='start'：粗线在左、细线在右、两点在内侧（右）；
    kind='end'：两点在内侧（左）、细线在右、粗线在右外侧。
    centers = 每个谱表行的「数字中部」y（两点分列其上下）。"""
    if kind == "start":
        thick_x, thin_x, dot_x = x - 5.0, x - 0.4, x + 5.0
    else:
        dot_x, thin_x, thick_x = x - 5.0, x + 0.4, x + 5.0
    buf.append(f'<line x1="{thick_x:.1f}" y1="{sys_top:.1f}" x2="{thick_x:.1f}" y2="{sys_bot:.1f}" '
               f'stroke="{ink}" stroke-width="3.4"/>')
    buf.append(f'<line x1="{thin_x:.1f}" y1="{sys_top:.1f}" x2="{thin_x:.1f}" y2="{sys_bot:.1f}" '
               f'stroke="{ink}" stroke-width="1.1"/>')
    for cy in centers:
        for dy in (-3.6, 3.6):
            buf.append(f'<circle cx="{dot_x:.1f}" cy="{cy + dy:.1f}" r="1.8" fill="{ink}"/>')


def render_jianpu(notes, bpm=100, key_name="C", time_sig=(4, 4), width=1120,
                  title="", two_staff=True, split=58, theme=None, page_height=0, sub=4,
                  chords=None, tempo_marks=None, hand="both", bars_per_line=0,
                  hand_span=0, finger=False, lyrics="", marks=None, hands=None,
                  ensemble=1, hand_hint=True):
    """notes: [{'start':16分单位,'dur':16分单位,'midi':int,'vel':int}] → SVG 字符串。
    page_height > 0 时按该高度分页，返回 SVG 字符串列表（每页一张，A4 打印用）。

    hand（v0.21.0）：both = 双手合谱 / right = 右手分谱 / left = 左手分谱。
    right / left 出的是单行谱，只排那一只手的音（不是把全部音挤成一行）。
    旧的 two_staff=False 仍等价于 right，v0.20.11 的调用方不用改。
    finger（v0.35.0）：True = 每个音在数字上方标指法 1–5（hands.assign_fingers，
    右手 1 拇指→5 小指，左手反过来；遵循手型跨度与 1·3·5 指法习惯）。
    lyrics（v0.39.0）：歌词字符串，按规则拆 token 对齐到旋律声部（见 _parse_lyrics）。
    marks（v0.39.0）：反复线 / 跳房子 / D.S.·Coda 等曲式记号（见 _norm_marks）。
    ensemble（v0.78.0）：1（默认）= 严格按五线谱双行翻译，每只手 1 行；2 / 3 = 用户主动
    开启「多手联弹」后每手最多拆 2 / 3 行（单行分谱同样适用）。
    """
    # v0.36.0：给每个音记下它在 notes 里的下标，画进 SVG 的 data-n，
    # 前端点简谱上的数字就能直接选中那个音去改（不用再切到五线谱）。
    notes = [dict(n, _nid=i) for i, n in enumerate(notes or [])]
    theme = theme or {}
    ink = theme.get("ink", "#1A1D23")
    faint = theme.get("faint", "#A5A9B3")
    accent = theme.get("accent", "#2F5BD0")
    paper = theme.get("paper", "#FFFFFF")
    # v0.80.0：左手深蓝、左右手同时落键（合手）橙色，并在两行之间铺淡色对齐条；
    # hand_hint=False 时整张谱仍为纯黑（兼容黑白打印和只想看纯黑谱的用户）。
    hand_hint = bool(hand_hint)
    left_ink = theme.get("left_ink", "#1E3A5F") if hand_hint else ink
    joint_ink = theme.get("joint_ink", "#C2410C") if hand_hint else ink

    if hand not in ("both", "right", "left"):
        hand = "both"
    if hand == "both" and not two_staff:
        hand = "right"                     # 兼容旧调用：two_staff=False 就是单行右手
    two_staff = (hand == "both")
    if hand != "both":
        _suf = "右手分谱" if hand == "right" else "左手分谱"
        title = ((title or "").strip() + " · " + _suf) if (title or "").strip() else _suf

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

    # ---- 分左右手（always）：合谱与分谱用的是同一套判据，分谱才能和合谱逐音对得上 ----
    # v0.21.0：判据统一走 hands.split_hands（与五线谱 ABC / MusicXML / 前端试听同一份），
    # 旧的 split=58 参数保留只为签名兼容，不再参与判定。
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
    # v0.48.0 性能：调用方（/api/rebuild、转谱、改名）可以在外面只跑一次 split_hands，
    # 把结果按原下标传进来，逐位一致；不传时照旧自己算，保持单独调用兼容。
    _hs = hands if (hands is not None and len(hands) == len(notes)) else HM.split_hands(notes, hand_span=hand_span)
    # v0.35.0：自动指法标注。按当前左右手归属 + 手型跨度算 1..5 指；
    # 拷一份带 _finger 的副本再分左右手，绝不改调用方的 notes。关着（默认）时布局与旧版逐像素一致。
    if finger:
        _fins = HM.assign_fingers(notes, hand_span=hand_span, hands=_hs)
        notes = [dict(n, _finger=int(_fins[i] or 0)) for i, n in enumerate(notes)]
    right = [n for n, h in zip(notes, _hs) if h == 1]
    left = [n for n, h in zip(notes, _hs) if h == 2]
    right.sort(key=lambda z: (z["start"], z["midi"]))
    left.sort(key=lambda z: (z["start"], z["midi"]))
    if hand == "right":
        left = []
    elif hand == "left":
        right, left = left, []

    _span = HM.norm_span(hand_span)       # v0.42.0：宽和弦赶琶音（简谱 / ABC / XML 同一判据）
    try:
        _ens = int(ensemble or 1)
    except (TypeError, ValueError):
        _ens = 1
    _ens = max(1, min(VOICE_MAX, _ens))
    # v0.78.0：默认严格 1 行/手（双手合谱 = 右手一行 + 左手一行，单手分谱 = 一行）；
    # 只有用户在独立「多手联弹」板块主动选择 2/3 行时才拆多声部。
    _vmax = 1 if _ens <= 1 else _ens
    mR = _layout(right, upb, tonic, sub=sub, span_max=_span, max_voices=_vmax)
    mL = _layout(left, upb, tonic, sub=sub, span_max=_span, max_voices=_vmax) if two_staff else []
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
    # 段落：织体密度突变处下双小节线，段首标 A/B/C（先算出来，分行时优先在段首另起一行）
    sec_start = set(x for x in _sections(mR, mL) if x > 0)
    lines = _pack_lines(min_ws, avail, break_before=sec_start)
    # v0.27.0：每行固定 N 小节（0 = 自动按版心动态平衡）。
    # 出版简谱常是一行固定几小节，整首看下来对齐得像格纸；但密集小节挤不下时
    # 自动退成更少的小节，宁可这一行少几小节，也不让它冲出右版心。
    try:
        _bpl = int(bars_per_line or 0)
    except (TypeError, ValueError):
        _bpl = 0
    if 1 <= _bpl <= 32 and len(min_ws) > _bpl:
        fixed_lines, _i = [], 0
        _n = len(min_ws)
        while _i < _n:
            _j = min(_n, _i + _bpl)
            while _j > _i + 1 and sum(min_ws[_i:_j]) > avail:
                _j -= 1
            fixed_lines.append((_i, _j))
            _i = _j
        lines = fixed_lines

    # 段首字母 A/B/C（sec_start 已在分行前算好）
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

    # ---- v0.39.0：曲式记号 + 歌词（先规整好，排版各层都要用） ----
    rep_s, rep_e, voltas, jumps = _norm_marks(marks, nb)
    # v0.60.0：和弦按小节归桶（只留带标签的），系统上方的和弦文字层按行按需加高
    chord_bars = set()
    chord_by_bar = {}
    for c in (chords or []):
        try:
            cs = float(c.get("start") or 0)
            label = str(c.get("label") or "")
        except Exception:
            continue
        if not label:
            continue
        cb = int(cs // upb)
        if 0 <= cb < nb:
            chord_bars.add(cb)
            chord_by_bar.setdefault(cb, []).append(c)
    _lyr_tokens = _parse_lyrics(lyrics) if lyrics else []
    if _lyr_tokens:
        # 歌词对到旋律：双手 / 右手分谱对右手，只有左手分谱时对左手（都取 voice 0 非休止列）
        _mel = mR if any(any(not it.rest for it in _bar) for _bar in mR) else mL
        _assign_lyrics(_mel, _lyr_tokens)

    geo = []
    for a, b in lines:
        r_items = [it for i in range(a, b) if i < len(mR) for it in mR[i]]
        l_items = [it for i in range(a, b) if i < len(mL) for it in mL[i]]
        r_voff, r_up, r_dn = _voice_offsets(r_items)
        l_voff, l_up, l_dn = _voice_offsets(l_items)
        # 左手这一行有没有真实音符才算数：_layout 会给空拍补 0（休止），
        # 只按 len(l_items) 判断会把整首右手区撑出一行空白 + 一个空括号。
        has_r = any(not it.rest for it in r_items)
        has_l = any(not it.rest for it in l_items)
        line_voltas = [v for v in voltas if v["start"] <= b - 1 and v["end"] >= a]
        line_jumps = [j for j in jumps if a <= j["bar"] < b]
        # v0.60.0：文字层只给真正有内容的那一行加高。旧版 has_ch / has_tm 看的是
        # 全曲 bool，只要有和弦 / rit.，每一行都白留 14~30px，页数白白变多。
        has_ch = any(mi in chord_bars for mi in range(a, b))
        has_tm = (any(a <= x < b for x in sec_start)
                  or any(a <= x < b for x in _tm_map))
        # 系统上方各层（和弦 / 速度与段落 / 跳房子 / 跳转记号）按需加高，绝不压到数字
        off_up, lanes = _lane_specs(has_ch, has_tm, bool(line_voltas), bool(line_jumps))
        lead = 8.0 + off_up
        if has_r:
            # 行顶 → 右手（声部 0）基线：系统上方文字层 + 本行最高内容 + 8px 呼吸位
            top = lead + r_up + 8
            # 右手基线 → 左手基线：右手最深（含各声部）+ 左手最高 + 16px（比 v0.79 收紧 2px，
            # 同时保证字形上下沿 ≥14.3px 的防重叠阈值）
            gap = (r_dn + l_up + 16) if (two_staff and has_l) else 0
        else:
            top = lead + l_up + 8
            gap = 0
        # 行底：双谱表看左手；单行谱（左右手分谱 / 整行只有一只手）看这行自己的下伸
        if two_staff and has_l:
            bot = l_dn
        elif has_r:
            bot = r_dn
        elif has_l:
            bot = l_dn
        else:
            bot = 0.0
        has_lyr = any(it.lyric is not None for it in r_items) or any(it.lyric is not None for it in l_items)
        geo.append({"top": top, "gap": gap, "bot": bot, "r_up": r_up, "has_r": has_r, "has_l": has_l,
                    "l_up": l_up, "r_voff": r_voff, "l_voff": l_voff, "lanes": lanes,
                    "voltas": line_voltas, "jumps": line_jumps, "has_lyr": has_lyr,
                    # v0.80.0 修：合手起音集合 / 对齐条必须取「当前这一系统」的音符对象；
                    # 旧代码 emit() 里引用了 geo 循环泄漏的最后一个系统 r_items/l_items，
                    # 让每个系统的对齐条都拿最后一系统的 onset、在未排版 x=0 处计算 → 全部叠到谱面最左缘。
                    "r_items": r_items, "l_items": l_items})

    header_h = 94 if title else 68
    line_h = [g["top"] + g["gap"] + g["bot"] + (22 if g["gap"] > 0 else 18)
              + (26 if g["has_lyr"] else 0) for g in geo]
    total_h = header_h + sum(line_h) + 32

    sig = (f'1={_key_letter(tonic, key_name)}　{beats}/{unit}　♩={int(round(bpm))}')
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

    dyn_carry = {"r": "", "l": ""}     # 力度状态跨行延续：同一档不在每行开头重复标
    # v0.39.0：跨行延音弧的「线尾悬空」状态：rk -> {(voice, midi): (x, y) 或 None}
    # (x, y) = 上一行末尾这个音的位置；None = 已经从线尾画出去、等下一行开头接回来。
    tie_carry = {"r": {}, "l": {}}

    def emit(idxs, is_first):
        """把若干行画进一张页里，返回元素列表。v0.25.0：虫虫钢琴式专业简谱版式 ——
        标题居中 + 「简 谱」副题 + 1=X 4/4 ♩= 左对齐；每个系统（右手行 + 左手行）
        小节线贯穿整高、左端大括号 + 小节号 (n)；延音弧贴层小弧；和弦列紧凑。
        v0.39.0：同手多声部各占一行并按时间列对齐；跨行延音弧「线尾出、行首入」；
        歌词行对齐旋律；反复小节线 / 跳房子 / Segno / Coda / D.S. / D.C. / Fine。"""
        buf = []
        y = header_h if is_first else cont_top
        if is_first and title:
            fs = 21 if len(title) <= 18 else 18.5
            buf.append(f'<text x="{width/2:.1f}" y="40" font-size="{fs}" font-weight="700" fill="{ink}" '
                       f'text-anchor="middle">{_esc(title)}</text>')
            buf.append(f'<text x="{width/2:.1f}" y="59" font-size="10.5" fill="{faint}" text-anchor="middle" '
                       f'letter-spacing="3">简　谱{" · 多手联弹（每手 %d 行）" % _ens if _ens > 1 else ""}</text>')
        if is_first:
            buf.append(f'<text x="{ml}" y="{header_h-12}" font-size="12.5" fill="{ink}" fill-opacity=".72">'
                       f'{_esc(sig)}</text>')
            _legend = "橙=合手 · 蓝=左手 · 谱刻 PICKSCORE" if (hand_hint and two_staff) else "谱刻 PICKSCORE"
            buf.append(f'<text x="{width-mr:.0f}" y="{header_h-12}" font-size="10" fill="{faint}" '
                       f'text-anchor="end" letter-spacing="{0.4 if (hand_hint and two_staff) else 1}">{_legend}</text>')
        else:
            buf.append(f'<text x="{ml}" y="24" font-size="12.5" fill="{faint}">{_esc(title or "")}（续）</text>')
        for li in idxs:
            a, b = lines[li]
            g = geo[li]
            top, gap, bot = g["top"], g["gap"], g["bot"]
            r_up, has_r, has_l, l_up = g["r_up"], g["has_r"], g["has_l"], g["l_up"]
            r_voff, l_voff, lanes = g["r_voff"], g["l_voff"], g["lanes"]
            r_items, l_items = g.get("r_items", []), g.get("l_items", [])
            yr = y + top
            yl = yr + gap
            two_rows = bool(two_staff and has_r and has_l and gap > 0)
            # ---- 系统上下边界：小节线 / 大括号贯穿整组谱表 ----
            if has_r:
                sys_top = yr - r_up - 10
            else:
                sys_top = yl - l_up - 10
            if two_staff and has_l:
                sys_bot = yl + bot + 6
            elif has_r:
                sys_bot = yr + bot + 6
            else:
                sys_bot = yl + bot + 6
            if two_rows:
                mid = (sys_top + sys_bot) / 2
                k = min(26, (sys_bot - sys_top) / 4)
                buf.append(
                    f'<path d="M{ml-9} {sys_top:.1f} C{ml-21} {sys_top+k*0.6:.1f}, {ml-23} {mid-k*0.5:.1f}, {ml-12} {mid:.1f} '
                    f'C{ml-23} {mid+k*0.5:.1f}, {ml-21} {sys_bot-k*0.6:.1f}, {ml-9} {sys_bot:.1f}" '
                    f'fill="none" stroke="{ink}" stroke-width="1.6"/>')
            # 行首小节号 (n) 与系统左边界竖线（该小节是反复开始就改画反复开始线）
            rows_center = []
            if has_r:
                rows_center.append(yr - 6.0)
            if has_l:
                rows_center.append(yl - 6.0)
            buf.append(f'<text x="{ml-28}" y="{sys_top+12:.1f}" font-size="10.5" fill="{faint}" '
                       f'text-anchor="end">({a+1})</text>')
            if a in rep_s:
                _repeat_sign(buf, ml, "start", ink, sys_top, sys_bot, rows_center)
            else:
                buf.append(f'<line x1="{ml-1:.1f}" y1="{sys_top:.1f}" x2="{ml-1:.1f}" y2="{sys_bot:.1f}" '
                           f'stroke="{ink}" stroke-width="1.1" opacity=".85"/>')
            # ---- 小节线（贯穿整个系统；旧版只在单行 yy-30..yy+20 画一小截，和弦一高就悬半空） ----
            for mi in range(a, b):
                bx, bw = bar_geo[mi]
                rx = bx + bw
                if mi == nb - 1 and mi not in rep_e:
                    # 只有全曲最后一小节才画终止线（细 + 粗）；以前每行末尾都画，像每行都结束了
                    buf.append(f'<line x1="{rx-7:.1f}" y1="{sys_top:.1f}" x2="{rx-7:.1f}" y2="{sys_bot:.1f}" '
                               f'stroke="{ink}" stroke-width="1.1"/>')
                    buf.append(f'<line x1="{rx-2:.1f}" y1="{sys_top:.1f}" x2="{rx-2:.1f}" y2="{sys_bot:.1f}" '
                               f'stroke="{ink}" stroke-width="3.2"/>')
                elif mi in rep_e:
                    _repeat_sign(buf, rx, "end", ink, sys_top, sys_bot, rows_center)
                elif (mi + 1) in rep_s:
                    _repeat_sign(buf, rx, "start", ink, sys_top, sys_bot, rows_center)
                elif (mi + 1) in sec_start:
                    for dx in (0.0, 4.5):
                        buf.append(f'<line x1="{rx-dx:.1f}" y1="{sys_top:.1f}" x2="{rx-dx:.1f}" y2="{sys_bot:.1f}" '
                                   f'stroke="{ink}" stroke-width="1.2"/>')
                else:
                    buf.append(f'<line x1="{rx:.1f}" y1="{sys_top:.1f}" x2="{rx:.1f}" y2="{sys_bot:.1f}" '
                               f'stroke="{ink}" stroke-width="1.1" opacity=".85"/>')

            # 一行里只排真正有音的那一侧（理由见 v0.21 注释：空的一行只有补出来的 0，会叠字）
            rows = []
            if has_r:
                rows.append((mR, yr, "top", "r", r_voff))
            if has_l:
                rows.append((mL, yl, "top" if not has_r else "bot", "l", l_voff))
            # v0.80.0：合手（左右手同时落键）起音集合。只有双手都有音、且开着提示色时生效。
            joint_onsets = set()
            if two_staff and hand_hint and has_r and has_l:
                r_on = set(it.start for it in r_items if not it.rest)
                l_on = set(it.start for it in l_items if not it.rest)
                joint_onsets = r_on & l_on
            joint_bg = []
            bg_idx = len(buf)
            chord_y = sys_top - lanes.get("chord", 7.0)        # 和弦符号基线（贴系统顶）
            tm_y = sys_top - lanes.get("tm", 22.0)             # 段落字母 / 速度记号再上一层
            lyr_items = []                                     # (item, 该声部基线)
            for ms, yy, side, rk, voff in rows:
                carry = dict(tie_carry.get(rk) or {})
                dyn_state = dyn_carry[rk]
                chord_right = -1e9                             # 本行已画和弦符号的最右端（避让用）
                for mi in range(a, min(b, len(ms))):
                    items = ms[mi]
                    if not items:
                        continue
                    bar_x, bar_w = bar_geo[mi]
                    bar_start = mi * upb
                    _place_bar(items, bar_x, bar_w, bar_start, upb, beat=sub)
                    is_sec = mi in sec_start and side == "top"

                    # 按声部拆开（v0.39.0：同一只手一行内的多声部）
                    vg = {}
                    for it in items:
                        vg.setdefault(int(getattr(it, "voice", 0) or 0), []).append(it)
                    vkeys = sorted(vg.keys())

                    # 三连音 / 五连音七连音：位置已由 _place_bar 在碰撞求解前等距化
                    # （v0.60.0）。这里只收集分组、画上方小数字 —— 以前在这里事后
                    # 挪 x，会把中音拽回去压在别的列（休止 / 另一个声部）上。
                    trip_marks = []
                    tupl_marks = []
                    for vi in vkeys:
                        vitems = vg[vi]
                        trips = {}
                        for it in vitems:
                            if it.trip:
                                trips.setdefault(it.trip, []).append(it)
                        for grp in trips.values():
                            if len(grp) < 3:
                                continue
                            grp.sort(key=lambda z: z.x)
                            trip_marks.append((vi, grp))
                        tupls = {}
                        for it in vitems:
                            if it.tupl:
                                tupls.setdefault((it.tupl, it.tb), []).append(it)
                        for key, grp in tupls.items():
                            n_t = key[0]
                            if len(grp) < n_t:
                                continue
                            grp.sort(key=lambda z: z.x)
                            tupl_marks.append((vi, n_t, grp))

                    # 倚音避让：前一个音压得太近就收窄间距，免得小数字叠在一起
                    prev_right = -1e9
                    for it in sorted(items, key=lambda z: z.x):
                        if it.gr:
                            room = _center(it) - prev_right
                            n_g = max(1, len(it.gr))
                            it.gr_step = max(5.5, min(11.0, (room - 5.0) / n_g))
                        prev_right = _digit_x(it) + DIGIT_W
                    dyn_state = ""

                    # 和弦符号：画在系统上方一层；v0.60.0 改为吸附到实际音符列的中心
                    # （旧版按小节内比例算 x，和按拍分组 / 避让后的数字对不上，和弦会飘）。
                    if side == "top" and mi in chord_by_bar:
                        col_pts = {}
                        for it in items:
                            if it.rest:
                                continue
                            if it.start not in col_pts or int(getattr(it, "voice", 0) or 0) == 0:
                                col_pts[it.start] = _center(it)
                        pts = sorted(col_pts.items())
                        for c in chord_by_bar[mi]:
                            try:
                                cs = float(c.get("start") or 0)
                            except Exception:
                                continue
                            label = str(c.get("label") or "")
                            if not label:
                                continue
                            target = None
                            if pts:
                                if cs <= pts[0][0]:
                                    target = pts[0][1]
                                elif cs >= pts[-1][0]:
                                    target = pts[-1][1]
                                else:
                                    for k in range(1, len(pts)):
                                        t0, x0 = pts[k - 1]
                                        t1, x1 = pts[k]
                                        if t0 <= cs <= t1:
                                            r = 0.0 if t1 == t0 else (cs - t0) / float(t1 - t0)
                                            target = x0 + (x1 - x0) * r
                                            break
                            if target is None:
                                target = bar_x + PAD + (cs - bar_start) / float(upb) * (bar_w - 2 * PAD)
                            cw = _text_w(label, 12.5)
                            cx = target - cw / 2.0
                            if cx < bar_x + 2.0:
                                cx = bar_x + 2.0
                            if cx < chord_right + 7.0:
                                cx = chord_right + 7.0
                            if cx + cw > width - mr:
                                right_cx = width - mr - cw
                                cx = right_cx if right_cx >= chord_right + 7.0 else chord_right + 7.0
                            chord_right = cx + cw
                            buf.append(f'<text x="{cx:.1f}" y="{chord_y:.1f}" font-size="12.5" '
                                       f'font-weight="600" fill="{ink}" fill-opacity=".82">'
                                       f'{_esc(label)}</text>')

                    if is_sec:
                        buf.append(f'<text x="{bar_x:.1f}" y="{tm_y:.1f}" font-size="12.5" '
                                   f'font-weight="700" fill="{accent}" opacity=".9">'
                                   f'{sec_letter.get(mi, "")}</text>')

                    # 速度记号：标在渐慢/渐快**开始**那一小节的左上，与 ABC/MusicXML 对齐
                    if side == "top" and mi in _tm_map:
                        ty = tm_y - (14 if is_sec else 0)
                        buf.append(f'<text x="{bar_x:.1f}" y="{ty:.1f}" '
                                   f'font-size="12" font-style="italic" fill="{ink}" '
                                   f'fill-opacity=".75">{_tm_map[mi]}</text>')

                    # ---- 跨小节 / 跨行延音：上一段落 → 本小节首音（按声部各连各的） ----
                    for vi in vkeys:
                        vitems = vg[vi]
                        first = vitems[0]
                        if first.tie_from and not first.rest and len(first.digits) == 1 and first.midi:
                            m = first.midi[0]
                            key = (vi, m)
                            if m in first.tie_from and key not in carry:
                                # 声部号可能跨小节变化（上一行是声部 1、这一小节只剩一个声部）
                                alt = next((k for k in carry if k[1] == m), None)
                                if alt is not None:
                                    key = alt
                            if key in carry and m in first.tie_from:
                                yyv = yy + voff[vi]
                                x2 = _center(first)
                                y2 = _tie_y(first, yyv, 0)
                                pv = carry[key]
                                if pv is None:
                                    # v0.39.0：从上一行线尾悬空过来的 → 从行首接回这个音
                                    x1, y1 = ml + 2.0, y2
                                else:
                                    x1, y1 = pv
                                # v0.80.0：两端取同一高度（min=更高的一侧），避免指法/八度点只在一端
                                # 时弧被拉成斜桥、顶到和弦层
                                ty = min(y1, y2)
                                buf.append(f'<path d="{_tie_path(x1, ty, x2, ty)}" fill="none" '
                                           f'stroke="{ink}" stroke-width="1.2" opacity=".8"/>')

                    # 数字本体 + 减时线（每个声部各画各的基线）
                    for vi in vkeys:
                        yyv = yy + voff[vi]
                        vitems = vg[vi]
                        for it in vitems:
                            _ci = ink
                            if hand_hint:
                                if (not it.rest) and it.start in joint_onsets:
                                    _ci = joint_ink
                                elif rk == "l":
                                    _ci = left_ink
                            buf.extend(_draw_item(it, yyv, _ci, draw_under=False, accent=accent))
                            if it.lyric is not None and not it.rest:
                                lyr_items.append((it, yyv))
                        for lv, bx1, bx2 in _beam_runs(vitems):
                            yy2 = yyv + 8 + lv * 4.6
                            buf.append(f'<line x1="{bx1:.1f}" y1="{yy2:.1f}" x2="{bx2:.1f}" y2="{yy2:.1f}" '
                                       f'stroke="{ink}" stroke-width="1.4"/>')

                    for vi, grp in trip_marks:
                        mx = (_center(grp[0]) + _center(grp[-1])) / 2
                        xa, xb = _center(grp[0]), _center(grp[-1])
                        yt2 = yy + voff[vi] - max(_up_extent(z) for z in grp) - 6.5
                        # v0.80.0：连音组改为「括号 + 居中数字」，数字不再压在弧线上
                        buf.append(f'<path d="M{xa:.1f} {yt2+3.2:.1f} L{xa:.1f} {yt2:.1f} L{xb:.1f} {yt2:.1f} '
                                   f'L{xb:.1f} {yt2+3.2:.1f}" fill="none" stroke="{accent}" stroke-width="0.9" opacity=".72"/>')
                        buf.append(f'<text x="{mx:.1f}" y="{yt2-3.0:.1f}" font-size="11.5" font-weight="700" '
                                   f'fill="{accent}" text-anchor="middle" opacity=".95">3</text>')

                    for vi, n_t, grp in tupl_marks:
                        mx = (_center(grp[0]) + _center(grp[-1])) / 2
                        xa, xb = _center(grp[0]), _center(grp[-1])
                        yt2 = yy + voff[vi] - max(_up_extent(z) for z in grp) - 6.5
                        buf.append(f'<path d="M{xa:.1f} {yt2+3.2:.1f} L{xa:.1f} {yt2:.1f} L{xb:.1f} {yt2:.1f} '
                                   f'L{xb:.1f} {yt2+3.2:.1f}" fill="none" stroke="{accent}" stroke-width="0.9" opacity=".72"/>')
                        buf.append(f'<text x="{mx:.1f}" y="{yt2-3.0:.1f}" font-size="11.5" font-weight="700" '
                                   f'fill="{accent}" text-anchor="middle" opacity=".95">{n_t}</text>')

                    # 小节内延音弧（v0.26.1）：只给「单音旋律」画，同一路声部内相邻同音。
                    for vi in vkeys:
                        vitems = vg[vi]
                        yyv = yy + voff[vi]
                        for i1 in range(1, len(vitems)):
                            pv, cu = vitems[i1 - 1], vitems[i1]
                            if pv.rest or cu.rest or pv.end != cu.start:
                                continue
                            if len(pv.digits) != 1 or len(cu.digits) != 1:
                                continue
                            if pv.midi[0] != cu.midi[0]:
                                continue
                            x1 = _center(pv)
                            x2 = _center(cu)
                            y1 = _tie_y(pv, yyv, 0)
                            y2 = _tie_y(cu, yyv, 0)
                            ty = min(y1, y2)
                            buf.append(f'<path d="{_tie_path(x1, ty, x2, ty)}" fill="none" '
                                       f'stroke="{ink}" stroke-width="1.1" opacity=".8"/>')

                    carry = {}
                    for vi in vkeys:
                        vitems = vg[vi]
                        last = vitems[-1]
                        if not last.rest and len(last.digits) == 1:
                            yyv = yy + voff[vi]
                            for m in (last.tie_to or ()):
                                if m in last.midi:
                                    carry[(vi, m)] = (_center(last), _tie_y(last, yyv, 0))
                # ---- 本行结束：还没落地的延音弧从线尾画出去，等下一行开头接回来（v0.39.0） ----
                x_out = width - mr - 3.0
                for key, pv in list(carry.items()):
                    if pv is None:
                        continue
                    x1, y1 = pv
                    if x1 < x_out - 6.0:
                        buf.append(f'<path d="{_tie_path(x1, y1, x_out, y1)}" fill="none" '
                                   f'stroke="{ink}" stroke-width="1.2" opacity=".8"/>')
                    carry[key] = None
                tie_carry[rk] = carry
                dyn_carry[rk] = dyn_state

            # v0.80.0：合手起音处的淡色对齐条（画在数字下面，纯色打印也还能看出列）
            if joint_onsets:
                jp_x = {}
                for it in r_items + l_items:
                    if (not it.rest) and it.start in joint_onsets:
                        jp_x.setdefault(it.start, []).append(_center(it))
                for _t, _xs in jp_x.items():
                    _cx = sum(_xs) / len(_xs)
                    joint_bg.append(
                        f'<rect x="{_cx-6.5:.1f}" y="{sys_top+1:.1f}" width="13" height="{max(4.0, sys_bot-sys_top-2):.1f}" '
                        f'rx="6.5" fill="{joint_ink}" opacity=".10"/>')
                buf[bg_idx:bg_idx] = joint_bg

            # ---- 跳房子（volta 括号：第 1. / 2. 遍） ----
            if g["voltas"]:
                lv_y = sys_top - lanes.get("volta_line", 30.0)
                tx_y = sys_top - lanes.get("volta_txt", 26.0)
                for v in g["voltas"]:
                    s0 = max(v["start"], a)
                    e0 = min(v["end"], b - 1)
                    if s0 > e0:
                        continue
                    x1 = bar_geo[s0][0] + 1.5
                    x2 = bar_geo[e0][0] + bar_geo[e0][1] - 1.5
                    buf.append(f'<path d="M{x1:.1f} {lv_y + 7:.1f} L{x1:.1f} {lv_y:.1f} L{x2:.1f} {lv_y:.1f} '
                               f'L{x2:.1f} {lv_y + 7:.1f}" fill="none" stroke="{ink}" stroke-width="1.15"/>')
                    if v["start"] >= a:      # 跨行时只在第一段标「1.」/「2.」
                        buf.append(f'<text x="{x1 + 4:.1f}" y="{tx_y:.1f}" font-size="12" font-weight="700" '
                                   f'fill="{ink}">{_esc(v["label"])}</text>')
            # ---- 跳转记号：Segno / Coda / To Coda / D.S. / D.S. al Coda / D.C. / D.C. al Fine / Fine ----
            if g["jumps"]:
                jy = sys_top - lanes.get("jump", 58.0)     # 文字基线；符号中心再高 3.8
                for jm in g["jumps"]:
                    jx = bar_geo[jm["bar"]][0] + 6.0
                    kind = jm["kind"]
                    tx = jx
                    if kind == "segno":
                        _segno(buf, jx + 6.0, jy - 3.8, ink)
                        tx = jx + 16.0
                    elif kind in ("coda", "toCoda"):
                        _coda_sym(buf, jx + 6.0, jy - 3.8, ink)
                        tx = jx + 16.0
                    if jm["text"]:
                        buf.append(f'<text x="{tx:.1f}" y="{jy:.1f}" font-size="11" font-weight="700" '
                                   f'font-style="italic" fill="{ink}" fill-opacity=".9">{_esc(jm["text"])}</text>')

            # ---- 歌词（v0.39.0）：系统下方一行，居中贴住旋律那一列，相邻字不叠 ----
            if lyr_items:
                lyr_base = sys_bot + 18.0
                edge_r = width - mr + 6.0
                placed_right = -1e9
                for it, _yyv in sorted(lyr_items, key=lambda z: _center(z[0])):
                    txt = str(it.lyric)
                    w = _lyric_w(txt, 13.5)
                    cx = _center(it)
                    left = cx - w / 2.0
                    if left < placed_right:
                        left = placed_right
                    if left + w > edge_r:
                        left = edge_r - w
                    placed_right = left + w
                    cx = left + w / 2.0
                    op = ".60" if txt == "—" else ".86"
                    buf.append(f'<text x="{cx:.1f}" y="{lyr_base:.1f}" font-size="13.5" font-weight="500" '
                               f'fill="{ink}" fill-opacity="{op}" text-anchor="middle">{_esc(txt)}</text>')
            y += line_h[li]
        return buf

    # ---- 组装每页 SVG ----
    def wrap(buf, h):
        _jp_layout = ("ensemble-%d" % _ens) if _ens > 1 else "std-v2"
        head = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{h:.0f}" '
                f'viewBox="0 0 {width} {h:.0f}" data-jp-layout="{_jp_layout}" data-jp-arc="v3" data-jp-joint="v2" font-family="{FONT}">'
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
