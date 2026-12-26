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
  · 双手连贯排谱（v0.41.0）：
    - 物理极限仍是一个八度（12 半音），但「舒服跨度」收紧到 8 半音（6 度内）软约束重罚。
    - 「舒服跨度」8 半音（6 度内），同刻 / 按住并集跨度超过舒服区按平方重罚：
      用户还没到「八度内随便弹都流畅」的水平，能在两只手之间拆开的宽手型优先拆开。
    - 手位移动代价：每只手记住上一次弹的音组中心，下一组离得越远罚越重（5 半音内免费，
      超出部分平方计费）。一只手不会刚在低音区又突然飙到最高音；跨度大的单音旋律会
      自然分给两只手轮流接，而不是硬塞给一只手硬跳。
    - 用 beam search（束宽 12）做整段前瞻，而不是每个时刻只看眼前一组音；
      绝对不交叉、物理跨度 / 3 键上限仍是硬约束（权重远高于移动代价）。
    前端 `splitHands` 同一套整数代价、同一束宽逐位一致。
  · 宽和弦琶音（v0.42.0）：同刻多音簇在两只 12 半音手下数学上覆盖不了时（例如 4–6 个音
    挤一拍，最优切分仍有一只手 15–17 半音），不删音、不硬塞，统一用 `arp_chords`
    识别并让简谱 / ABC / MusicXML 标琶音（滚奏）；三连音整组归并前也校验跨度，宁可
    拆手也不制造超限手型。
"""

import threading
from collections import OrderedDict

HAND_SPLIT = 58
HAND_SPAN_MAX = 12      # 物理极限一个八度（12 半音）；舒适区靠 HAND_COMFORT_CAP 软约束控制
HAND_SPAN_MIN = 8
HAND_SPAN_LIMIT = 12    # 上限一个八度
HAND_MAX_KEYS = 3       # 1·3·5 指法：一只手舒服按 3 个键
HAND_KEYS_W = 900       # v0.41.0：超过 3 键每多 1 键的软罚（4 键和弦比硬拆去另一只手大跳容易得多）
HAND_KEYS_HARD = 5      # v0.41.0：一只手物理极限 5 键，超过重罚
HAND_HOLD_CAP = 3       # 物理按住时长上限（格）：踏板 / 延音长音不算手指一直按着
HAND_COMFORT_CAP = 8    # v0.41.0：舒服跨度上限 6 度（8 半音），超过按平方重罚
HAND_COMFORT_W = 90     # 舒服跨度每超 1 半音的平方权重
HAND_MOVE_FREE = 5      # v0.41.0：手位移动 4 度（5 半音）内免费
HAND_MOVE_W = 8         # 超出免费区的移动距离平方权重
HAND_LEAP_SAFE = 12     # v0.41.0：一只手一次移动超过一个八度（12 半音）重罚（双手会转不过来）
HAND_LEAP_W = 300       # 超过 12 半音部分平方权重
HAND_REG_W = 30         # 越界音区罚（右弹 58 以下 / 左弹 58 以上，每半音）
HAND_BEAM = 12          # v0.41.0：束搜索宽度（前后端一致）


def norm_span(hand_span=0):
    """把传入的手型跨度归一到 8..12 半音；空 / 非法 / <=0 → 默认 12（物理极限八度；舒适区由软约束控制）。"""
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


# v0.48.0 性能：同一份音符只算一次（按影响分谱的 5 个字段做精确签名，LRU 16 条）。
# 改指法 / 歌词 / 每行小节数 / 切分谱模式时 notes 没变，以前每次都重跑 beam search（长曲 200 ms）；
# 前端已同口径缓存，后端也缓存后接口/打印/改名都直接命中。
_HANDS_CACHE = OrderedDict()
_HANDS_CACHE_LOCK = threading.Lock()
_HANDS_CACHE_KEEP = 16


def _hands_sig(notes, span_max):
    parts = [str(span_max), str(len(notes))]
    for nn in notes:
        parts.append("%s|%s|%s|%s|%s" % (
            nn.get("start"), nn.get("midi"), nn.get("dur"),
            int(nn.get("fixHand") or 0), nn.get("trip") or 0))
    return ";".join(parts)


def split_hands(notes, hand_span=HAND_SPAN_MAX):
    """整首 notes → 与 notes 等长的列表（1 = 右，2 = 左，按原下标）。

    v0.41.0 连贯排谱：按起音时刻逐组做 beam search（束宽 HAND_BEAM），状态记录
    两只手各自的手位中心（上一组音的中心）和还按着的音。代价全部整数：
      · 物理硬约束：同刻 / 按住并集跨度 > span_max → 1e6/半音；并集键数 > 3 → 1e5/键；
      · 舒服跨度：超过 comfort（≤8 半音）平方罚 × 90（宽手型能拆就拆）；
      · 双手不交叉：左手最高 > 右手最低 → 20000 + 500×半音；
      · 手位移动：距该手上一组中心 5 半音内免费，超出平方罚 × 8（防止一只手
        刚在低音区又突然飙高音；单音大跨度旋律自然分给两手轮流接）；
      · 音区归属：右手弹 58 以下 / 左手弹 58 以上每半音 30；原基准归属切换 10；
      · 前瞻罚：未来 3 格内明确低 / 高音若被本组占住手接不住 → 每组 60000。
    音符带 fixHand=1/2 时强制按手动归属；三连音整组同手（手动锁定不被覆盖）。
    代价全部是整数，和前端 `splitHands` 逐位一致（同束宽、同稳定并列规则）。
    """
    span_max = norm_span(hand_span)
    comfort = max(4, min(span_max - 2, HAND_COMFORT_CAP))
    n = len(notes)
    hs = [0] * n
    if n == 0:
        return hs
    _sig = _hands_sig(notes, span_max)
    with _HANDS_CACHE_LOCK:
        _hit = _HANDS_CACHE.get(_sig)
        if _hit is not None:
            _HANDS_CACHE.move_to_end(_sig)
            return list(_hit)
    order = sorted(range(n), key=lambda i: (notes[i]["start"], notes[i]["midi"], i))

    # 1) 基准归属（边界音跟随上一个；同刻各自判；手动锁定直接采用）
    base = [0] * n
    prev, prev_st = None, None
    for i in order:
        st = notes[i]["start"]
        p = prev if st != prev_st else None
        fh = fix_of(notes[i])
        prev = fh if fh else hand_of(notes[i]["midi"], p)
        prev_st = st
        base[i] = prev

    # 2) 按起音时刻分组（有序）
    group_list = []
    cur_st = None
    for i in order:
        st = notes[i]["start"]
        if st != cur_st:
            group_list.append((st, []))
            cur_st = st
        group_list[-1][1].append(i)
    for gi in range(len(group_list)):
        group_list[gi] = (
            group_list[gi][0],
            sorted(group_list[gi][1], key=lambda i: (notes[i]["midi"], i)),
        )
    onsets = [g[0] for g in group_list]

    def _move_cost(prev_c, c):
        if prev_c is None:
            return 0
        d = abs(c - prev_c)
        ex = d - HAND_MOVE_FREE
        c1 = ex * ex * HAND_MOVE_W if ex > 0 else 0
        ex2 = d - HAND_LEAP_SAFE
        if ex2 > 0:
            c1 += ex2 * ex2 * HAND_LEAP_W
        return c1

    # 节点表：重建每组的归属（beam 里共享父节点，不整段复制）
    node_parent = [-1]
    node_items = [()]

    # 状态：(cost, serial, pos1, pos2, act1, act2, node_id)
    # act 为已按 (end, midi) 排序的 tuple
    states = [(0, 0, None, None, (), (), 0)]
    serial = 0

    for gi, (st, idx) in enumerate(group_list):
        m = len(idx)
        midis = [notes[i]["midi"] for i in idx]
        ends = [st + min(notes[i].get("dur", 0), HAND_HOLD_CAP) for i in idx]
        fixes = [fix_of(notes[i]) for i in idx]
        glo, ghi = midis[0], midis[-1]
        maxdur = max(notes[i].get("dur", 0) for i in idx)
        win_end = st + min(HAND_HOLD_CAP, maxdur)
        # 未来按住时间窗内（只扫后面的起音组，窗口最多 3 格）的明确低 / 高音
        fut_low_map, fut_high_map = {}, {}
        gj = gi + 1
        while gj < len(group_list) and onsets[gj] < win_end:
            sj, jidx = group_list[gj]
            for j in jidx:
                mj = notes[j]["midi"]
                if mj <= 54 and mj < glo:
                    fut_low_map.setdefault(sj, []).append(mj)
                elif mj >= 62 and mj > ghi:
                    fut_high_map.setdefault(sj, []).append(mj)
            gj += 1
        fut_low = [(k, fut_low_map[k]) for k in sorted(fut_low_map)]
        fut_high = [(k, fut_high_map[k]) for k in sorted(fut_high_map)]

        # 候选：基准 + 各分界点（低的一截给左手，高的给右手），锁定音覆盖；去重
        raw_cands = [tuple(base[i] for i in idx)]
        for cut in range(m + 1):
            raw_cands.append(tuple(2 if k < cut else 1 for k in range(m)))
        seen = set()
        cands = []
        for cand in raw_cands:
            cc = list(cand)
            for k in range(m):
                if fixes[k]:
                    cc[k] = fixes[k]
            ct = tuple(cc)
            if ct in seen:
                continue
            seen.add(ct)
            cands.append((ct, all(fixes[k] == 0 for k in range(m)) and 0 < sum(1 for q in ct if q == 2) < m))

        # v0.80.0 修：如果本组里有手动锁定，而所有尊重锁定的切法都会让单手同刻跨度超过
        # 手型上限（例如 46+53+61(锁右)+78 这种宽和弦），放宽本组锁定，改选「最大同手跨度最小」
        # 的切分；单音 / 正常和弦里锁定完全不变，其它组的手动锁定也不受影响。
        if any(fixes):
            def _cand_max_span(ct):
                mx = 0
                for hh in (1, 2):
                    vals = [midis[k] for k in range(m) if ct[k] == hh]
                    if len(vals) > 1:
                        sp = vals[-1] - vals[0]
                        if sp > mx:
                            mx = sp
                return mx
            if min(_cand_max_span(ct) for ct, _ in cands) > span_max:
                for raw in [tuple(base[i] for i in idx)] + [tuple(2 if k < cut else 1 for k in range(m)) for cut in range(m + 1)]:
                    if raw in seen:
                        continue
                    seen.add(raw)
                    cands.append((raw, 0))

        # v0.48.0 性能：把只和候选有关、与 beam 状态无关的代价先算好。
        # 以前每个 (状态 × 候选) 都重新切 new1/new2、算跨度、循环 m 算音区/原归属，
        # 长曲（2500 音）单次 split_hands 要 350 ms；下面算法逐项等价，只减少重复。
        cand_objs = []
        for cand, gap_bonus in cands:
            new1 = tuple(midis[k] for k in range(m) if cand[k] == 1)
            new2 = tuple(midis[k] for k in range(m) if cand[k] == 2)
            s1 = (new1[-1] - new1[0]) if len(new1) > 1 else 0
            s2 = (new2[-1] - new2[0]) if len(new2) > 1 else 0
            o1 = max(0, s1 - comfort)
            o2 = max(0, s2 - comfort)
            hard = max(0, s1 - span_max) + max(0, s2 - span_max)
            c_new = hard * 1000000 + (o1 * o1 + o2 * o2) * HAND_COMFORT_W
            c_reg = 0
            for k in range(m):
                mid = midis[k]
                if cand[k] == 1:
                    c_reg += max(0, HAND_SPLIT - mid) * HAND_REG_W
                else:
                    c_reg += max(0, mid - HAND_SPLIT) * HAND_REG_W
                if base[idx[k]] != cand[k]:
                    c_reg += 10
            if gap_bonus:
                gap = 0
                for k in range(m - 1):
                    if cand[k] == 2 and cand[k + 1] == 1:
                        gap = max(gap, midis[k + 1] - midis[k])
                c_reg -= gap
            c1 = (new1[0] + new1[-1]) // 2 if new1 else None
            c2 = (new2[0] + new2[-1]) // 2 if new2 else None
            items = tuple((idx[k], cand[k]) for k in range(m))
            cand_objs.append((cand, new1, new2, len(new1), len(new2), c_new, c_reg, c1, c2, items))

        expanded = []
        for cost0, _ser, pos1, pos2, act1, act2, nid in states:
            # 过期按住音先清掉（end <= st 不再按着）
            a1p = tuple(x for x in act1 if x[0] > st)
            a2p = tuple(x for x in act2 if x[0] > st)
            k1a, k2a = len(a1p), len(a2p)
            # 两种「当前组按不住」的提前量：并集跨度 / 键数
            for cand, new1, new2, l1, l2, c_new, c_reg, c1, c2, items in cand_objs:
                if new1:
                    lo, hi = new1[0], new1[-1]
                    for _, mm in a1p:
                        if mm < lo:
                            lo = mm
                        elif mm > hi:
                            hi = mm
                    a1 = hi - lo
                else:
                    if k1a < 2:
                        a1 = 0
                    else:
                        a1 = max(mm for _, mm in a1p) - min(mm for _, mm in a1p)
                if new2:
                    lo, hi = new2[0], new2[-1]
                    for _, mm in a2p:
                        if mm < lo:
                            lo = mm
                        elif mm > hi:
                            hi = mm
                    a2 = hi - lo
                else:
                    if k2a < 2:
                        a2 = 0
                    else:
                        a2 = max(mm for _, mm in a2p) - min(mm for _, mm in a2p)
                k1, k2 = l1 + k1a, l2 + k2a
                ahard = max(0, a1 - span_max) + max(0, a2 - span_max)
                keys = max(0, k1 - HAND_MAX_KEYS) + max(0, k2 - HAND_MAX_KEYS)
                keyhard = max(0, k1 - HAND_KEYS_HARD) + max(0, k2 - HAND_KEYS_HARD)
                uo1 = max(0, a1 - comfort)
                uo2 = max(0, a2 - comfort)
                cost = (cost0 + c_new + c_reg
                        + ahard * 1000000 + keyhard * 100000 + keys * HAND_KEYS_W
                        + (uo1 * uo1 + uo2 * uo2) * (HAND_COMFORT_W // 2))
                # 双手不交叉（含两只手还按住的音）
                rlo = new1[0] if new1 else None
                rhi = new1[-1] if new1 else None
                for _, mm in a1p:
                    if rlo is None or mm < rlo:
                        rlo = mm
                    if rhi is None or mm > rhi:
                        rhi = mm
                llo = new2[0] if new2 else None
                lhi = new2[-1] if new2 else None
                for _, mm in a2p:
                    if llo is None or mm < llo:
                        llo = mm
                    if lhi is None or mm > lhi:
                        lhi = mm
                if rlo is not None and lhi is not None and lhi > rlo:
                    cost += 20000 + (lhi - rlo) * 500
                # 前瞻罚：未来那一刻还按着 + 本组 + 未来组放不进同一只手
                for side, acth, want in ((fut_low, a2p, 2), (fut_high, a1p, 1)):
                    if not side:
                        continue
                    for fsj, grp in side:
                        lo, hi, cnt = None, None, 0
                        for (e, mm) in acth:
                            if e > fsj:
                                if lo is None or mm < lo:
                                    lo = mm
                                if hi is None or mm > hi:
                                    hi = mm
                                cnt += 1
                        for k in range(m):
                            if cand[k] == want and ends[k] > fsj:
                                mm = midis[k]
                                if lo is None or mm < lo:
                                    lo = mm
                                if hi is None or mm > hi:
                                    hi = mm
                                cnt += 1
                        for mm in grp:
                            if lo is None or mm < lo:
                                lo = mm
                            if hi is None or mm > hi:
                                hi = mm
                            cnt += 1
                        if (hi - lo > span_max) or (cnt > HAND_KEYS_HARD):
                            cost += 60000
                # 手位移动
                if c1 is not None:
                    cost += _move_cost(pos1, c1)
                    npos1 = c1
                else:
                    npos1 = pos1
                if c2 is not None:
                    cost += _move_cost(pos2, c2)
                    npos2 = c2
                else:
                    npos2 = pos2
                # 新状态
                na1 = list(a1p)
                na2 = list(a2p)
                for k in range(m):
                    if cand[k] == 1:
                        na1.append((ends[k], midis[k]))
                    else:
                        na2.append((ends[k], midis[k]))
                na1.sort()
                na2.sort()
                serial += 1
                # v0.48.0：节点表只给最终留下的 ≤BEAM 个状态建，丢弃的分支不再建节点。
                expanded.append((cost, serial, npos1, npos2, tuple(na1), tuple(na2), nid, items))

        # 去重（相同手位 + 相同按住音集合只留最便宜的那个），再取前 HAND_BEAM
        expanded.sort(key=lambda z: (z[0], z[1]))
        kept, seen_sig = [], set()
        for stt in expanded:
            sig = (stt[2], stt[3], stt[4], stt[5])
            if sig in seen_sig:
                continue
            seen_sig.add(sig)
            node_id = len(node_parent)
            node_parent.append(stt[6])
            node_items.append(stt[7])
            kept.append((stt[0], stt[1], stt[2], stt[3], stt[4], stt[5], node_id))
            if len(kept) >= HAND_BEAM:
                break
        states = kept

    # 3) 回溯最优路径
    best = min(states, key=lambda z: (z[0], z[1]))
    nid = best[6]
    while nid > 0:
        for i, h in node_items[nid]:
            hs[i] = h
        nid = node_parent[nid]

    # 4) 三连音整组同手（手动锁定的音不动）
    #    v0.42.0：整组归并前校验「同刻和弦跨度」——如果并到同一只手会让该手在这一刻
    #    超过手型上限（比如三连音里某个音本来和另一只手的宽和弦不沾边，硬并过去变成
    #    11 度手），就不做这次归并，宁可三连音分在两只手也不制造够不着的手型。
    #    v0.48.0 性能：旧版每处理一组三连音都全表扫 notes（O(组数×音数)），
    #    长曲里几百组三连音能吃掉上百毫秒；这里按起音时刻建索引，只查受影响的那几个时刻。
    _sp = norm_span(hand_span)
    tg = {}
    for i, nn in enumerate(notes):
        if nn.get("trip"):
            tg.setdefault(nn["trip"], []).append(i)
    if tg:
        by_onset = {}
        for i, nn in enumerate(notes):
            onset = int(nn.get("start", 0))
            by_onset.setdefault(onset, []).append(i)

        def _bad_at(onset):
            ids = by_onset.get(onset) or ()
            for h in (1, 2):
                lo, hi, cnt = None, None, 0
                for j in ids:
                    if hs[j] == h:
                        mm = int(notes[j].get("midi", 0))
                        if lo is None or mm < lo:
                            lo = mm
                        if hi is None or mm > hi:
                            hi = mm
                        cnt += 1
                if cnt > 1 and hi - lo > _sp:
                    return True
            return False

        for grp in tg.values():
            vals = [hs[i] for i in grp]
            # v0.41.0：组里有手动锁定的音 → 未锁定的音跟随锁定音的手（锁右就整组右，锁左就整组左），
            # 避免三连音被拆成两只手后标不出「3」；锁定音本身绝不被改写。
            locked = [hs[i] for i in grp if fix_of(notes[i])]
            if locked:
                win = 1 if locked.count(1) * 2 >= len(locked) else 2
                old = [(i, hs[i]) for i in grp]
                for i in grp:
                    if not fix_of(notes[i]):
                        hs[i] = win
                if any(_bad_at(int(notes[i].get("start", 0))) for i in grp):
                    for i, v in old:
                        hs[i] = v
            elif len(set(vals)) > 1:
                win = 1 if vals.count(1) * 2 >= len(vals) else 2
                old = [(i, hs[i]) for i in grp]
                for i in grp:
                    hs[i] = win
                if any(_bad_at(int(notes[i].get("start", 0))) for i in grp):
                    for i, v in old:
                        hs[i] = v
    with _HANDS_CACHE_LOCK:
        _HANDS_CACHE[_sig] = tuple(hs)
        _HANDS_CACHE.move_to_end(_sig)
        while len(_HANDS_CACHE) > _HANDS_CACHE_KEEP:
            _HANDS_CACHE.popitem(last=False)
    return hs


def arp_chords(notes, hand_span=0, hands=None):
    """v0.42.0：需要标琶音（滚奏）的同手同刻和弦 —— 返回 [[音在 notes 里的下标...], ...]。

    两只手各自都受手型上限（一个八度）约束；转谱里 4–6 个音挤在同一拍时，数学上
    两只 12 半音的手覆盖不了（例如 [46,53,61,78] 最优分法也必有一只手 15 半音）。
    这种和弦不是排谱失误，而是钢琴谱里的「宽和弦」——专业写法是标琶音：几个音
    快速依次弹出，而不是要求一只手同时摁住 11 度。这里统一识别，简谱 / ABC /
    MusicXML 三套谱面共用同一份判据。"""
    sp = norm_span(hand_span)
    n = len(notes or [])
    if n == 0:
        return []
    hs = hands if (hands is not None and len(hands) == n) else split_hands(notes, hand_span=hand_span)
    buckets = {}
    for i, nn in enumerate(notes):
        h = hs[i]
        if h not in (1, 2):
            continue
        try:
            st = int(round(float(nn.get("start", 0))))
        except Exception:
            st = 0
        buckets.setdefault((h, st), []).append(i)
    out = []
    for (h, st), ids in sorted(buckets.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        ms = []
        for i in ids:
            try:
                ms.append(int(round(float(notes[i].get("midi", 0)))))
            except Exception:
                pass
        if len(ids) > 1 and len(ms) == len(ids) and max(ms) - min(ms) > sp:
            out.append(ids)
    return out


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


def assign_fingers(notes, hand_span=HAND_SPAN_MAX, hands=None):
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
    hs = hands if (hands is not None and len(hands) == n) else split_hands(notes, hand_span=hand_span)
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