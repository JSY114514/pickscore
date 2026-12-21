# -*- coding: utf-8 -*-
"""左右手判据 —— 全站唯一一份（v0.21.0 起统一；v0.28.0 起带手型跨度；v0.29.0 起可手动锁定）。

以前三处各写各的：`main.hand_of`（五线谱 ABC / MusicXML 用）、
`jianpu.render_jianpu` 里内联的一份（简谱用）、前端 `e.midi >= 58`（试听音量用）。
三套在 55–61 这段边界音上判得不一样 —— 用户那份 1400 音里有 12 个音两只手
归属不同。以前只是「五线谱和简谱长得略不一样」；做了左右手分谱以后，
「右手分谱」在五线谱和简谱里音符数就对不上了，必须统一。

规则：
  · 基准分界：≥ 62（D4 及以上）→ 右手；≤ 54（升 F3 及以下）→ 左手；
    55–61 边界区：跟随上一个音的归属；全曲第一个音按 58（降 B3）分。
    同一时刻起音的音各自按音高判（不跟上一个），否则「左手 C3 + 右手 C4」
    这种八度齐奏会把 C4 带进左手，右手那一拍变空白休止。
  · 手型跨度（v0.28.0；v0.29.0 可调；v0.34.1 起上限收紧为一个八度）：
    用户习惯 1·3·5 指法（拇指 / 中指 / 小指）—— 一只手最多跨一个八度（12 个半音），
    同时最多按住 3 个键。同一时刻 / 和这只手还在按住的音合起来跨度 > 12 或键数 > 3
    都记重罚（必须拆）；舒服跨度取 hand_span - 2（默认 10 = 7 度内）。
    手型跨度 hand_span 是「极限」半音数（默认 12 = 一个八度），前端可选 8 / 10 / 12。
    · 同一时刻的一组音，基准判法会把整组塞进一只手（比如 G3+G5、A1+A2+A3、
      E2+A3 全给了左手）—— 实际根本够不着。这里按音高排序枚举分界点
      （低的一截给左手、高的一截给右手），每只手的「同刻跨度」超过上限
      记重罚（必须拆）；同时参考上一刻还在按住的音（时值还没结束的）——
      新音和这只手正按住的音合起来超过上限也罚，尽量不把音塞给腾不出
      来的那只手。
    · 拆完之后尽量保持原来的归属（切换一次只罚 10），并优先在音高缝隙最大
      的地方下刀；音域仍按 58 附近分：左手弹 58 以上、右手弹 58 以下都有
      轻微罚分（每半音 5）。普通单音、正常和弦的基准判法本来就是最优解，
      原样不动。
  · 手动锁定（v0.29.0）：音符带 fixHand=1（右手）/ 2（左手）时，分谱必须
    尊重这个归属，不再自动改；但它仍按自己的音高/时值参与「同刻、按住」
    跨度检查，逼着周围的自由音避开够不着的手。fixHand 缺省 / 0 = 自动。
  · 同一组三连音必须落在同一只手，否则分到两只手后谁都标不出「3」
    （整组多数服从；平票归右）。手动锁定的音不被整组规则改写。
  · 双手不交叉（v0.40.0）：某一时刻左手正在响的最高音高过右手正在响的最低音
    （含两只手还在按住的音）＝ 交叉，按交叉半音数重罚（20000 + 500×半音）。
    权重低于物理约束（跨度 1e6 / 键数 1e5），实在腾不出手时才允许交叉，否则
    重排分界 / 改归属把交叉消掉。前端 `splitHands` 同一套整数代价逐位一致。
"""

HAND_SPLIT = 58
HAND_SPAN_MAX = 12      # 默认极限一个八度（12 半音）：1·3·5 指法，同刻 / 同时按住跨度上限
HAND_SPAN_COMFORT = 10  # 默认舒服的 7 度（10 半音）
HAND_SPAN_MIN = 8
HAND_SPAN_LIMIT = 12    # v0.34.1：上限收紧为一个八度，不允许再选更大的手型
HAND_MAX_KEYS = 3       # v0.34.1：1·3·5 指法，一只手同时最多按住 3 个键
HAND_HOLD_CAP = 3       # v0.40.0：物理按住时长上限（格）。踏板 / 延音造成的十几拍长音不算「手指还按着」，
                        # 否则它会一直占着手位，把后面的音挤到另一只手去 → 双手交叉。


def norm_span(hand_span=0):
    """把传入的手型跨度归一到 8..12 半音（最多一个八度）；空 / 非法 / <=0 → 默认 12。"""
    try:
        s = int(hand_span or 0)
    except Exception:
        s = 0
    if s <= 0:
        return HAND_SPAN_MAX
    return max(HAND_SPAN_MIN, min(HAND_SPAN_LIMIT, s))


def fix_of(note):
    """音符的手动锁定：1 = 右手，2 = 左手，0 = 自动（未锁定）。"""
    try:
        fh = int(note.get("fixHand") or 0)
    except Exception:
        fh = 0
    return fh if fh in (1, 2) else 0


def hand_of(midi, prev=None):
    """单个音分左右手：1 = 右手，2 = 左手。prev 是上一个音的归属。"""
    if midi >= 62:
        return 1
    if midi <= 54:
        return 2
    return prev or (1 if midi >= HAND_SPLIT else 2)


def split_hands(notes, hand_span=HAND_SPAN_MAX):
    """整首 notes → 与 notes 等长的列表（1 = 右，2 = 左，按原下标）。

    先按老规则逐音给出基准归属，再按「同一时刻起音的一组」检查手型跨度：
    只有基准判法超出一只手的跨度（同刻 > hand_span 半音，或和这只手还在按住的音
    合起来 > hand_span 半音）时，才在组内按音高重新分界（低音给左手、高音给右手）。
    代价全部是整数，和前端的 JS 版逐位一致。

    音符带 fixHand=1/2 时强制按手动归属，不参与自动改动；但仍参与跨度约束。

    三连音成组判：一组里少数服从多数（平票归右），整组改写（手动锁定的音除外）。
    """
    span_max = norm_span(hand_span)
    comfort = max(0, span_max - 2)
    n = len(notes)
    hs = [0] * n
    order = sorted(range(n), key=lambda i: (notes[i]["start"], notes[i]["midi"]))

    # 1) 基准归属（老规则原样保留：边界音跟随上一个，同刻各自判；手动锁定直接采用）
    base = [0] * n
    prev, prev_st = None, None
    for i in order:
        st = notes[i]["start"]
        p = prev if st != prev_st else None
        fh = fix_of(notes[i])
        prev = fh if fh else hand_of(notes[i]["midi"], p)
        prev_st = st
        base[i] = prev

    # 2) 按起音时刻分组，逐组做跨度检查与拆分
    groups = {}
    for i in order:
        groups.setdefault(notes[i]["start"], []).append(i)
    active = {1: [], 2: []}          # 每只手还在按住的音：(结束时刻, midi)
    for st in sorted(groups):
        for h in (1, 2):
            active[h] = [(e, m) for (e, m) in active[h] if e > st]
        idx = sorted(groups[st], key=lambda i: (notes[i]["midi"], i))
        m = len(idx)
        # v0.40.0 前瞻：本组音符按着的时间窗（上限 HAND_HOLD_CAP）内，后面「比本组还低」的明确低音
        # （≤54）/「比本组还高」的明确高音（≥62）。如果现在把音塞给某只手、待会这只手就接不住
        # 这些音（跨度 / 键数超限），它们会被迫换到另一只手 → 双手交叉；提前罚分避开。
        _glo = notes[idx[0]]["midi"]
        _ghi = notes[idx[-1]]["midi"]
        _win_end = st + min(HAND_HOLD_CAP, max(notes[i].get("dur", 0) for i in idx))
        fut_low, fut_high = {}, {}
        for jn in notes:
            sj = jn["start"]
            if st < sj < _win_end:
                mj = jn["midi"]
                if mj <= 54 and mj < _glo:
                    fut_low.setdefault(sj, []).append(mj)
                elif mj >= 62 and mj > _ghi:
                    fut_high.setdefault(sj, []).append(mj)
        fut_low = [(k, fut_low[k]) for k in sorted(fut_low)]
        fut_high = [(k, fut_high[k]) for k in sorted(fut_high)]

        def _span(a):
            return (a[-1] - a[0]) if len(a) > 1 else 0

        def _uspan(a, act):
            """新音（已按音高升序）+ 这只手还在按住的音的合并跨度。"""
            if not a:
                if len(act) < 2:
                    return 0
                ms = [mm for _, mm in act]
                return max(ms) - min(ms)
            mn, mx = a[0], a[-1]
            for _, mm in act:
                if mm < mn:
                    mn = mm
                if mm > mx:
                    mx = mm
            return mx - mn

        def _ext(a, act):
            """这只手此刻（新音 + 还按住的音）的最低 / 最高音；没音返回 (None, None)。"""
            lo = a[0] if a else None
            hi = a[-1] if a else None
            for _, mm in act:
                if lo is None or mm < lo:
                    lo = mm
                if hi is None or mm > hi:
                    hi = mm
            return lo, hi

        def _score(cand):
            new1, new2 = [], []
            for i, h in zip(idx, cand):
                (new1 if h == 1 else new2).append(notes[i]["midi"])
            s1, s2 = _span(new1), _span(new2)
            hard = max(0, s1 - span_max) + max(0, s2 - span_max)
            a1 = _uspan(new1, active[1])
            a2 = _uspan(new2, active[2])
            k1 = len(new1) + len(active[1])
            k2 = len(new2) + len(active[2])
            cost = (hard * 1000000
                    + (max(0, a1 - span_max) + max(0, a2 - span_max)) * 1000000
                    + (max(0, k1 - HAND_MAX_KEYS) + max(0, k2 - HAND_MAX_KEYS)) * 100000
                    + (max(0, s1 - comfort) + max(0, s2 - comfort)) * 4)
            # v0.40.0：双手不交叉 —— 此刻左手最高音高过右手最低音（含两只手还在按住的音）按交叉半音数
            # 重罚；权重刻意小于物理约束（跨度 1e6 / 键数 1e5），只有实在腾不出手时才允许交叉。
            _rl, _ = _ext(new1, active[1])
            _, _lh = _ext(new2, active[2])
            if _rl is not None and _lh is not None and _lh > _rl:
                cost += 20000 + (_lh - _rl) * 500
            # v0.40.0 前瞻罚：到未来那一刻还按着的音 + 未来那组明确低/高音放不进同一只手 → 提前避开
            _new_ends = {}
            for _k2, (_i2, _h2) in enumerate(zip(idx, cand)):
                _new_ends[_k2] = notes[_i2]["start"] + min(notes[_i2].get("dur", 0), HAND_HOLD_CAP)
            for _side, _acth, _want in ((fut_low, active[2], 2), (fut_high, active[1], 1)):
                if not _side:
                    continue
                for _fsj, _grp in _side:
                    _ms = [mm for (e, mm) in _acth if e > _fsj]
                    for _k2, _h2 in enumerate(cand):
                        if _h2 == _want and _new_ends[_k2] > _fsj:
                            _ms.append(notes[idx[_k2]]["midi"])
                    _m2 = _ms + list(_grp)
                    if (max(_m2) - min(_m2) > span_max) or (len(_m2) > HAND_MAX_KEYS):
                        cost += 60000
            for i, h in zip(idx, cand):
                mid = notes[i]["midi"]
                cost += (max(0, HAND_SPLIT - mid) * 5 if h == 1 else max(0, mid - HAND_SPLIT) * 5)
                if base[i] != h:
                    cost += 10
            return cost

        def _apply_locks(cand):
            """把手动锁定的音强制写回候选方案（未锁定的保持候选值）。"""
            out = list(cand)
            for k, i in enumerate(idx):
                fh = fix_of(notes[i])
                if fh:
                    out[k] = fh
            return out

        bc = [base[i] for i in idx]
        best, best_c = _score(bc), bc
        # 枚举分界：前 cut 个（较低的音）给左手，其余给右手；锁定音覆盖候选
        for cut in range(m + 1):
            cand = _apply_locks([2] * cut + [1] * (m - cut))
            c = _score(cand)
            if 0 < cut < m:
                c -= notes[idx[cut]]["midi"] - notes[idx[cut - 1]]["midi"]   # 缝隙越大越优先在这切
            if c < best:
                best, best_c = c, cand
        for i, h in zip(idx, best_c):
            hs[i] = h
            active[h].append((notes[i]["start"] + min(notes[i].get("dur", 0), HAND_HOLD_CAP), notes[i]["midi"]))

    # 3) 三连音整组同手（手动锁定的音不动）
    tg = {}
    for i, nn in enumerate(notes):
        if nn.get("trip"):
            tg.setdefault(nn["trip"], []).append(i)
    for grp in tg.values():
        vals = [hs[i] for i in grp]
        if len(set(vals)) > 1:
            win = 1 if vals.count(1) * 2 >= len(vals) else 2
            for i in grp:
                if not fix_of(notes[i]):
                    hs[i] = win
    return hs


# ---------------------------------------------------------------------------
# v0.35.0：自动指法标注（1–5 指）
# ---------------------------------------------------------------------------
def _clamp_finger(f):
    return max(1, min(5, int(f)))


def _chord_positions(midis):
    """一组同时按下的音 → 每音在手型里的位置 0..4（0 = 该手最低侧，4 = 最高侧）。

    位置再换算成手指：右手 pos+1（低=拇指 1 → 高=小指 5），左手 5-pos（低=小指 5 → 高=拇指 1）。
    单音不在这里处理（走旋律步进）。双音／三和弦按跨度比例分：
      · 三和弦（根-三度-五度，跨度 7 半音）→ 0, round(3/7*4)=2, 4 → 右手 1·3·5，左手 5·3·1；
      · 双音三度 (4 半音) → 0,2 → 1·3；五度／八度 → 0,4 → 1·5。
    """
    m = len(midis)
    if m <= 0:
        return []
    if m == 1:
        return [2]
    if m == 2:
        d = midis[1] - midis[0]
        step = int(d / 2.2 + 0.5)
        step = max(1, min(4, step))
        return [0, step]
    lo, hi = midis[0], midis[-1]
    span = max(1, hi - lo)
    pos = [int((mm - lo) * 4.0 / span + 0.5) for mm in midis]
    # 保证严格递增、且都在 0..4（最多 5 个位置；一只手最多 3 键，normally 不会超）
    out = []
    for k, p in enumerate(pos):
        p = max(p, out[-1] + 1 if out else 0)
        remain = (m - 1 - k)
        p = min(p, 4 - remain)
        out.append(max(0, p))
    return out


def assign_fingers(notes, hand_span=HAND_SPAN_MAX):
    """整首 notes → 等长列表，每个音的手指编号 1..5（与 notes 原下标一一对应）。

    设计口径（贴合用户的 1·3·5 指法与一个八度手型）：
      · 左右手分工完全复用 split_hands（全站唯一判据，不另起一套）；
      · 单音旋律：以上一个音为锚点按音程步进（约 2 个半音挪一指，级进 1 指、
        三度 2 指…），超出 1..5 就折返（上行用尽小指 → 下一音换拇指 = 穿指；
        下行用尽拇指 → 下一音换小指 = 跨指），同音反复保持同一指；
      · 同一时刻的和弦：按上面 _chord_positions 的比例映射，三和弦自然得到 1·3·5；
      · 和弦之后的单音：取和弦里离它最近的那个音当锚点继续步进，旋律在
        高音 / 低音都能接得上；
      · 左手镜像：该手最低音侧是小指 5、最高侧是拇指 1（与钢琴记谱一致）。
    """
    n = len(notes)
    fingers = [0] * n
    if n == 0:
        return fingers
    hs = split_hands(notes, hand_span=hand_span)
    order = sorted(range(n), key=lambda i: (notes[i]["start"], notes[i]["midi"]))

    for h in (1, 2):
        idxs = [i for i in order if hs[i] == h]
        if not idxs:
            continue
        # 按起音时刻分组
        events = []
        cur_st = None
        for i in idxs:
            st = notes[i]["start"]
            if st != cur_st:
                events.append([])
                cur_st = st
            events[-1].append(i)
        anchor = None          # [(midi, finger)] 上一个事件的音
        for ev in events:
            ev_sorted = sorted(ev, key=lambda i: (notes[i]["midi"], i))
            midis = [int(notes[i]["midi"]) for i in ev_sorted]
            m = len(ev_sorted)
            if m == 1:
                mid = midis[0]
                if anchor is None:
                    # 首音：放在手型的自然起点（右手从拇指起、左手从小指起？）
                    # 用中间指 3 当「手位中心」，低音区仍从 1（左：5）起更符合从低到高的音阶习惯。
                    if h == 1:
                        f0 = 1 if mid <= 64 else (3 if mid <= 76 else 5)
                    else:
                        f0 = 5 if mid <= 55 else (3 if mid <= 67 else 1)
                    f0 = _clamp_finger(f0)
                    fingers[ev_sorted[0]] = f0
                    anchor = [(mid, f0)]
                    continue
                # 找最近的和弦/单音锚点
                am, af = min(anchor, key=lambda z: abs(z[0] - mid))
                delta = mid - am
                if delta == 0:
                    f = af
                else:
                    steps = max(1, int(abs(delta) / 2.0 + 0.5))
                    if delta > 0:
                        f = af + steps
                    else:
                        f = af - steps
                    # 折返：0 → 5, 6 → 1（穿指 / 跨指，始终留在 1..5）
                    f = ((f - 1) % 5) + 1
                fingers[ev_sorted[0]] = f
                anchor = [(mid, f)]
            else:
                pos = _chord_positions(midis)
                cur = []
                for k, i in enumerate(ev_sorted):
                    f = (pos[k] + 1) if h == 1 else (5 - pos[k])
                    fingers[i] = _clamp_finger(f)
                    cur.append((midis[k], fingers[i]))
                anchor = cur
    return fingers