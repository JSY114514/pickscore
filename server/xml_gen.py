"""直接从「已量化音符」生成钢琴大谱表 MusicXML（v0.11.0 起）。

不再走 MIDI → music21 → MusicXML 那条链。原因是 music21 把同一声部里同时发声的音
写成前后串行：既不加 <chord/>，也不加 <backup>，于是整小节时值被撑长。实测这首曲子
133 小节里有 12 节超出四拍（第 4 小节写到 16 拍、第 5 小节 14.5 拍……），整份谱面的
时间轴比真实演奏长 36%。

后果不止是印出来难看：前端要靠「谱面毫秒 → 真实秒」换算来定位高亮，谱面时间一虚长，
换算系数就系统性偏错，而且是逐小节不均匀的 —— 表现出来就是「显示弹到哪里的和试听
对不上，有时候快有时候慢」。

这里按音符数组的十六分格自己排时间：每个小节严格等于 bar_len，跨小节用延音线拆，
同起点成和弦，三连音按 1/3 拍精确写，圆滑线、装饰音、倚音、力度、踏板全部自己生成。
"""

TPQ = 24                       # 每四分音符的 ticks；16 分 = 6，三连八分 = 8，都整除
_UNIT = TPQ // 4               # 一个十六分格 = 6 ticks

PC_NAME = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B']
PC_NAME_FLAT = ['C', '_D', 'D', '_E', 'E', 'F', '_G', 'G', '_A', 'A', '_B', 'B']
_DEG = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}

ORN_XML = {'trill': 'trill-mark', 'umordent': 'inverted-mordent',
           'mordent': 'mordent', 'turn': 'turn'}

DYN = ((30, 'pp'), (45, 'p'), (58, 'mp'), (72, 'mf'), (92, 'f'), (10 ** 6, 'ff'))

# 时值表：ticks -> (type, dots, tuplet)；tuplet=3 表示三连音（3 个占 2 个的位置）
_TH = {96: ('whole', 0, 0), 72: ('half', 1, 0), 48: ('half', 0, 0),
       36: ('quarter', 1, 0), 32: ('half', 0, 3), 24: ('quarter', 0, 0),
       18: ('eighth', 1, 0), 16: ('quarter', 0, 3), 12: ('eighth', 0, 0),
       9: ('16th', 1, 0), 8: ('eighth', 0, 3), 6: ('16th', 0, 0),
       4: ('16th', 0, 3), 3: ('32nd', 0, 0), 2: ('32nd', 0, 3)}


def units_per_bar(time_sig, sub=4):
    """一小节多少格。sub=4 → 1/16 格；sub=8 → 1/32 格（32 分密度的曲子用）。"""
    beats, unit = (time_sig or (4, 4))
    beats = max(1, int(beats))
    unit = 8 if int(unit) == 8 else 4
    return max(sub, int(round(beats * sub * 4.0 / unit)))


def spell(midi, key_sig=None, flat=False):
    """MIDI → (step, alter, octave)。和 ABC 那边同一套拼法，调号里的升降写本位字母。"""
    key_sig = key_sig or {}
    midi = int(midi)
    pc = midi % 12
    name = (PC_NAME_FLAT if flat else PC_NAME)[pc]
    letter = name[-1]
    if name.startswith(('^', '_')) and key_sig.get(letter):
        name = letter
    for l in key_sig:
        d = _DEG[l]
        if (d + 1) % 12 == pc or (d - 1) % 12 == pc:
            name = l
            break
    alter = 1 if name.startswith('^') else (-1 if name.startswith('_') else 0)
    step = name[-1]
    octave = (midi - alter - _DEG[step]) // 12 - 1
    return step, alter, octave


# 合法时值（ticks）：整、附点。这个 Verovio 构建**按 <type>+<dot/> 算长度**，
# 不看 <duration>（2026-12 用 8 个时值的对照实验确认，<time-modification> 会被
# 正确识别并按 3/2 缩放，见 _group_events 的说明）。所以这里只允许「能被 type
# 精确表达」的时值：6 的倍数（外加 3）。
_LEGAL = [96, 72, 48, 36, 24, 18, 12, 9, 8, 6, 3]
_COINS = _LEGAL   # 8 = 三连音八分（time-modification 3:2），必须能单独成段


def _type_info(ticks):
    ticks = max(1, int(ticks))
    if ticks in _TH:
        return _TH[ticks]
    best = min(_TH, key=lambda k: abs(k - ticks))
    return _TH[best]


def decompose(ticks):
    """把任意 tick 数拆成若干合法时值，按顺序连（延音线）起来。

    贪心会漏：7 = 6 + 1 就拆不出来，所以这里用最小张数的动态规划。
    拆不准会让小节时值差一两 tick，而 Verovio 是按 type 累计时间的，
    差一点就逐节漂 —— 宁可多一条延音线，也不能让时间轴歪。
    """
    ticks = max(0, int(round(ticks)))
    if ticks <= 0:
        return []
    # 8 / 16 / 32 这些三连音时值本身就是合法写法（配 <time-modification>），
    # 以前一律先按 3 的倍数向下取整，会把三连八分（8）压成十六分（6），
    # 一拍的 8+8+8 变成 6+6+6，小节就短了 6 tick。这里先认表里有的值。
    if ticks in _TH:
        return [ticks]
    INF = 10 ** 9
    dp = [INF] * (ticks + 1)
    back = [0] * (ticks + 1)
    dp[0] = 0
    for t in range(2, ticks + 1):
        for c in _COINS:
            if c <= t and dp[t - c] + 1 < dp[t]:
                dp[t] = dp[t - c] + 1
                back[t] = c
    if dp[ticks] >= INF:                      # 拆不出来（只剩 1 tick 这种），向下取整兜底
        ticks = max(3, (ticks // 3) * 3)
        if ticks in _TH:
            return [ticks]
        dp = [INF] * (ticks + 1)
        back = [0] * (ticks + 1)
        dp[0] = 0
        for t in range(2, ticks + 1):
            for c in _COINS:
                if c <= t and dp[t - c] + 1 < dp[t]:
                    dp[t] = dp[t - c] + 1
                    back[t] = c
        if dp[ticks] >= INF:
            return [ticks]
    out, t = [], ticks
    while t > 0:
        out.append(back[t])
        t -= back[t]
    out.sort(reverse=True)
    return out


def _accidental_tag(step, alter, key_sig):
    """临时记号：调号已给出的升降，本位字母上不写记号。"""
    key_alter = 1 if key_sig.get(step) else 0
    if alter == key_alter:
        return ''
    tag = {2: 'double-sharp', 1: 'sharp', 0: 'natural',
           -1: 'flat', -2: 'flat-flat'}.get(alter)
    return '<accidental>%s</accidental>' % tag if tag else ''


def _dybucket(v):
    for lim, tag in DYN:
        if v < lim:
            return tag
    return 'ff'


def _sec_to_units(sec, bpm, grid_times, sub=4):
    """真实秒 → 格子。有拍点网格就按网格插值（自由速度也准），否则按恒定 BPM。"""
    if grid_times and len(grid_times) > 2:
        import bisect
        g = grid_times
        if sec <= g[0]:
            return 0.0
        if sec >= g[-1]:
            return float(sub) * (len(g) - 1)
        i = bisect.bisect_left(g, sec)
        if i <= 0:
            return 0.0
        t0, t1 = g[i - 1], g[i]
        f = (sec - t0) / max(1e-6, t1 - t0)
        return float(sub) * (i - 1 + f)
    return sec / max(1e-6, 60.0 / bpm / float(sub))


def _group_events(notes, hands, sub=4):
    """按手分轨，同一格上同时起的音并成和弦。

    三连音（v0.13.0）：量化网格是 1/16 拍，一拍三分的三个音不落在整数格上，
    所以位置不从 start 反推，而用 beats.py 给的 tb（拍头）+ tpos（第几分）：
    tick = tb×6 + tpos×8，时值固定 8（= 八分 + <time-modification>3/2）。
    这样一拍 8+8+8 = 24 tick，与四分音符恰好相等，小节线不会往回缩。
    """
    ev = {1: {}, 2: {}}
    U = TPQ // sub                   # 一格多少 tick：1/16 → 6，1/32 → 3
    TPT = TPQ // 3                   # 一拍三分里的一分 = 1/12 拍 = 8 tick
    for i, n in enumerate(notes):
        h = int(hands[i] or 1)
        st = float(n['start'])
        du = float(max(1, n['dur']))
        tp = n.get('trip')
        tpos = int(n.get('tpos') or 0)
        tl = n.get('tupl')                       # 5 / 7：五连音、七连音
        if tl and n.get('tb') is not None:
            # 五连音 / 七连音：n 个音占满一拍。一拍 = TPQ = 24 tick，
            # 位置按 round(tpos * 24 / n) 铺（5 → 0/5/10/14/19，7 → 0/3/7/10/14/17/21），
            # 最后一个音收在拍尾，整拍 tick 收支正好闭合。
            n_t = int(tl)
            base = int(round(float(n['tb']) * U))
            key = base + int(round(tpos * TPQ / float(n_t)))
            end = base + TPQ if tpos >= n_t - 1 else \
                  base + int(round((tpos + 1) * TPQ / float(n_t)))
        elif tp and n.get('tb') is not None:
            # 三连音：位置 = 拍头 + pos×8，时值固定 8 tick（八分 + time-modification 3/2）。
            # 不能用「十六分格 × 6」算——一拍三分的三个音在 1/16 网格上不落整数格，
            # 硬取整会变成 0/6/18，这一拍少掉 6 tick，全曲小节线就往回缩。
            key = int(round(float(n['tb']) * U)) + tpos * TPT
            end = key + TPT
        else:
            key = int(round(st * U))
            end = key + max(U, int(round(du * U)))
        e = ev[h].get(key)
        if e is None:
            ev[h][key] = {'tick': key, 'end': end,
                          'midis': [int(n['midi'])],
                          'vel': [int(n.get('vel', 80))],
                          'orn': n.get('orn') or None,
                          'trip': tp or 0, 'tpos': tpos if tp else -1,
                          'tupl': int(tl) if tl else 0,
                          'tuptpos': tpos if tl else -1,
                          'gr': [int(x) for x in (n.get('gr') or [])[:4]]}
        else:
            if int(n['midi']) not in e['midis']:
                e['midis'].append(int(n['midi']))
            e['vel'].append(int(n.get('vel', 80)))
            e['end'] = max(e['end'], end)
            # 三连音拍上常有一只手的长音和连音的第一个音同时响：先来的可能是
            # 普通音，靠它决定事件就丢了 tuplet 括号，整拍塌成 6 tick 的十六分。
            # 合并时以三连音信息为准。
            if tp and not e.get('trip'):
                e['trip'] = tp
                e['tpos'] = tpos
                e['end'] = end
            if n.get('orn') and not e['orn']:
                e['orn'] = n['orn']
            for m in (n.get('gr') or [])[:4]:
                if int(m) not in e['gr']:
                    e['gr'].append(int(m))
    for h in (1, 2):
        seq = [ev[h][k] for k in sorted(ev[h])]
        # ① 三连音必须占满 8 tick（1/12 拍，八分 + time-modification 3:2）。
        #    32 分格是 3 tick、三连音是 8 tick，两套相位不同，紧跟其后的普通音
        #    会落进三连音内部（相隔 5 tick 这种）。以前直接按「不叠」把三连音
        #    截短到 5 tick，decompose 拆不出 5（合法时值里没有），只能兜底成 3，
        #    于是小节的 tick 收支就少了 1~2 —— 实测 34 小节里 3 小节变成
        #    4.04 / 4.13 / 3.92。这里改成让后一个音往后让位。
        for i, e in enumerate(seq):
            if not e.get('trip'):
                continue
            e['end'] = e['tick'] + TPT
            if i + 1 < len(seq) and seq[i + 1]['tick'] < e['end']:
                d = e['end'] - seq[i + 1]['tick']
                seq[i + 1]['tick'] += d
                seq[i + 1]['end'] += d
        # ①-b 让位之后顺序可能反了（后一个音被推到再后一个音之后），
        #     不重排的话下面「同轨不许叠」会拿错邻居，两轨真的叠在一起，
        #     小节 tick 收支多出 3~9 tick，跟播和谱面就一起歪。
        seq.sort(key=lambda e: e['tick'])
        # ② 单声部化 + 最短时值
        for i, e in enumerate(seq):
            mn = TPT if e.get('trip') else U      # 三连音的最小单位是 1/3 拍
            if i + 1 < len(seq):                  # 同轨不许叠
                e['end'] = min(e['end'], seq[i + 1]['tick'])
            e['end'] = max(e['tick'] + mn, min(e['end'], e['tick'] + 96))
        # ③ 消掉 1~2 tick 的缝：这点缝印成休止是垃圾，补一个 32 分休止又会
        #    把小节撑长，所以把后一个音往前挪进来（最多 2 tick ≈ 10 ms）。
        for i in range(1, len(seq)):
            if seq[i - 1].get('trip'):
                continue
            gap = seq[i]['tick'] - seq[i - 1]['end']
            if 0 < gap < U:
                seq[i]['tick'] -= gap
                seq[i]['end'] = max(seq[i]['tick'] + 1, seq[i]['end'] - gap)
        ev[h] = seq
    return ev


def _slur_chains(seq, max_gap=None, max_step=5, max_len=8, min_len=3, sub=4):
    """和 ABC 那边同一套乐句判据：级进、相接、3–8 个音；和弦不参与。"""
    if max_gap is None:
        max_gap = 6 * (TPQ // sub)
    chains, i, n = [], 0, len(seq)
    while i < n:
        e = seq[i]
        if len(e['midis']) > 1:
            i += 1
            continue
        ch = [i]
        j = i + 1
        while j < n and len(ch) < max_len:
            a, b = seq[ch[-1]], seq[j]
            if len(b['midis']) > 1:
                break
            if b['tick'] <= a['tick'] or b['tick'] - a['tick'] > max_gap:
                break
            if abs(b['midis'][0] - a['midis'][0]) > max_step:
                break
            ch.append(j)
            j += 1
        if len(ch) >= min_len:
            chains.append(ch)
            i = j
        else:
            i += 1
    return chains


def _harmony_xml(c):
    """和弦符号 → <harmony>（语义，不打印）+ <words>（真正看得见的那一行）。

    为什么不用 <harmony> 直接显示：Verovio 把根音、升降号、性质拆成三段文字，
    升降号画的是 SMuFL 私用区字形（U+E26x）。这条链路里没有 Leipzig 字体时，
    这些字就变成豆腐块，整块和弦符号糊成「F ▯ m」—— 实测 CPE 巴赫那张谱面
    第一小节整个是乱码感。改成普通文字后，任何字体、任何导出工具都不会掉字。

    也试过再补一个 <harmony print-object="no"> 留语义，但 Verovio 不理这个属性，
    照样画第二行，谱面上就出现「AMaj7 / Amaj7」双行叠字 —— 干脆只留一行文字。
    """
    label = c.get("label") or ""
    return ('<direction placement="above"><direction-type><words>%s</words>'
            '</direction-type><staff>1</staff></direction>'
            % label.replace("&", "&amp;").replace("<", "&lt;").replace('"', ""))


def _rest_xml(ticks, staff):
    t, dots, tup = _type_info(ticks)
    body = ['<rest/>', '<duration>%d</duration>' % int(ticks), '<voice>1</voice>',
            '<type>%s</type>' % t]
    if dots:
        body.append('<dot/>' * dots)
    if tup:
        body.append('<time-modification><actual-notes>%d</actual-notes>'
                    '<normal-notes>2</normal-notes></time-modification>' % tup)
    body.append('<staff>%d</staff>' % staff)
    return '<note>' + ''.join(body) + '</note>'


def _note_xml(step, alter, octave, ticks, staff, tie_stop=False, tie_start=False,
              notations='', grace=False, chord=False, acc='', tupl=None):
    """tupl = 5 或 7 时走五连音 / 七连音写法：统一印十六分符头，
    <time-modification> 5:4 / 7:4 让 Verovio 缩回真实长度（5×4.8 = 7×3.43 = 24 tick = 一拍）。
    这个 Verovio 构建按 <type>+<dot/> 算时值、不看 <duration>，所以 type 必须给 16th。"""
    if tupl:
        t, dots, tup = '16th', 0, None
    else:
        t, dots, tup = _type_info(ticks)
    body = []
    if grace:
        body.append('<grace slash="yes"/>')
    if chord:
        body.append('<chord/>')
    body.append('<pitch><step>%s</step>%s<octave>%d</octave></pitch>'
                % (step, '<alter>%d</alter>' % alter if alter else '', octave))
    if not grace:
        body.append('<duration>%d</duration>' % int(ticks))
    if tie_stop:
        body.append('<tie type="stop"/>')
    if tie_start:
        body.append('<tie type="start"/>')
    body.append('<voice>1</voice>')
    body.append('<type>%s</type>' % t)
    if dots:
        body.append('<dot/>' * dots)
    if acc:
        body.append(acc)
    if tupl:
        body.append('<time-modification><actual-notes>%d</actual-notes>'
                    '<normal-notes>4</normal-notes><normal-type>16th</normal-type>'
                    '</time-modification>' % int(tupl))
    elif tup:
        body.append('<time-modification><actual-notes>%d</actual-notes>'
                    '<normal-notes>2</normal-notes></time-modification>' % tup)
    body.append('<staff>%d</staff>' % staff)
    if notations:
        body.append('<notations>%s</notations>' % notations)
    return '<note>' + ''.join(body) + '</note>'


def build_score_xml(notes, time_sig=(4, 4), fifths=0, bpm=148, pedals=None,
                    grid_times=None, title='', flat=False, hands=None,
                    dyn=True, pedal_marks=True, chords=None, sub=4, tempo_marks=None,
                    hand=None, hand_span=0):
    """音符数组 → 一份时间轴严格的钢琴大谱表 MusicXML（字符串）。

    sub 是「一拍分几格」：4 = 十六分格（默认），8 = 三十二分格。
    TPQ 24 下 32 分正好 3 tick，三连音仍是 8 tick，全是整数，不会把时间轴拆碎。

    hand（v0.21.0）：both = 双谱表（默认）；right / left = 分谱，只出那一只手的
    单谱表（右手 G 谱号 / 左手 F 谱号，<staves>1</staves>），力度、踏板、
    和弦、速度记号、圆滑线照常保留。左右手判据统一走 hands.split_hands。
    """
    if not notes:
        return ''
    from main import sig_letters        # 延迟导入，避免循环引用
    import hands as HM

    hm = (hand or "").strip().lower()
    if hm not in ("both", "right", "left"):
        hm = "both"
    single = hm in ("right", "left")
    sel = 1 if hm == "right" else (2 if hm == "left" else 0)   # 分谱选中的手号
    if single:
        _suf = "右手分谱" if hm == "right" else "左手分谱"
        title = ((title or "").strip() + " · " + _suf) if (title or "").strip() else _suf

    U = TPQ // sub                    # 一格 tick 数
    key_sig = {l: True for l in sig_letters(fifths)}
    bpb = units_per_bar(time_sig, sub)
    bar_ticks = bpb * U

    if hands is None:
        hands = HM.split_hands(notes, hand_span=hand_span)

    ev = _group_events(notes, hands, sub=sub)
    _arp_span = HM.norm_span(hand_span)      # v0.42.0：>手型上限的同刻和弦标琶音
    end_unit = 0.0
    for h in (1, 2):
        for e in ev[h]:
            end_unit = max(end_unit, e['end'] / float(U))
    for n in notes:
        end_unit = max(end_unit, float(n['start']) + float(n['dur']))
    bars = max(1, int((end_unit + bpb - 1) // bpb))

    # 圆滑线：逐手算乐句链，开闭成对；号数全曲唯一，两手同号会配错
    num = 1
    for h in (1, 2):
        for ch in _slur_chains(ev[h], sub=sub):
            ev[h][ch[0]]['slur_s'] = num
            ev[h][ch[-1]]['slur_e'] = num
            num += 1

    # 踏板：秒 → 格 → (小节, 小节内 tick)
    ped_at = {}
    if pedal_marks and pedals:
        for p in pedals:
            for typ, sec in (('start', p.get('s')), ('stop', p.get('e'))):
                if sec is None:
                    continue
                u = _sec_to_units(float(sec), bpm, grid_times, sub)
                b = int(u // bpb)
                # 踏板位置对齐到十六分格：记号差几毫秒看不出来，但故意落在
                # 非整格上会把小节里的空隙切碎，休止符时值凑不整，时间轴就漂了
                off = int(round((u - b * bpb))) * U
                if b < 0:
                    continue
                if b >= bars:
                    b, off = bars - 1, bar_ticks - U
                if off >= bar_ticks:
                    off = bar_ticks - U
                ped_at.setdefault(b, {}).setdefault(off, []).append(typ)

    _ped_staff = 1 if single else 2          # 分谱只有一轨，踏板记号跟着落到第 1 轨

    def pedal_dir(types):
        out = ''
        for t in types:
            out += ('<direction placement="below"><direction-type>'
                    '<pedal type="%s" line="yes"/></direction-type>'
                    '<staff>%d</staff></direction>' % (t, _ped_staff))
        return out

    # 和弦符号：按 16 分格定位到 (小节, 小节内 tick)，和踏板同一套坐标
    chord_at = {}
    for c in (chords or []):
        try:
            u = float(c["start"])
            b = int(u // bpb)
            if b < 0 or b >= bars:
                continue
            off = int(round((u - b * bpb))) * U
            chord_at.setdefault(b, {}).setdefault(off, []).append(c)
        except Exception:
            continue

    # 每小节每轨的「已切好」段，跨小节自动带延音线
    seg = {1: {}, 2: {}}
    for h in (1, 2):
        for e in ev[h]:
            rem = e['end'] - e['tick']
            t = e['tick']
            first = True
            while rem > 0:
                b = t // bar_ticks
                off = t - b * bar_ticks
                take = min(rem, bar_ticks - off) or (bar_ticks - off)
                # 五连音 / 七连音的一个音本来就不是合法时值（5 tick），
                # 这里再吸附一次会把它拆成 3+3 两个音符，一个音变两个、
                # 时值还不对。整块原样保留，长度由 <time-modification> 还原。
                if take not in _LEGAL and not e.get('tupl'):
                    take = max([c for c in _LEGAL if c <= take] or [3])
                seg[h].setdefault(b, {}).setdefault(off, []).append({
                    'ticks': take, 'ev': e, 'first': first,
                    'last': rem - take <= 0,
                    'tie_s': rem - take > 0, 'tie_e': not first})
                t += take
                rem -= take
                first = False

    # 段落时值统一成「能拆成音符」的合法值（三连音 8 tick、32 分 3 tick …），
    # 否则 decompose 拆不出 5 这种会兜底掉 2 tick，小节就短了。
    # 之后把每小节每轨的收支一次性对平：只改一个「非三连音」的时值。
    for h in (1, 2):
        for b in sorted(seg[h]):
            offmap = seg[h][b]
            if not offmap:
                continue
            for off in offmap:
                grp = offmap[off]
                if len(grp) > 1:
                    # 同一格上的多个事件必须合成一个和弦，否则会先后各写一遍，
                    # 一小节直接多出十几 tick（跟播和谱面一起歪）。
                    base = grp[0]
                    midis = set()
                    mx = 0
                    trip = False
                    for it in grp:
                        midis.update(it['ev']['midis'])
                        mx = max(mx, it['ticks'])
                        trip = trip or bool(it['ev'].get('trip'))
                    base['ev'] = dict(base['ev'], midis=sorted(midis))
                    if trip:
                        base['ev'].setdefault('trip', True)
                    base['ticks'] = mx
                    for it in grp[1:]:
                        it['ticks'] = 0          # 置零，下面统一剔除
                for it in offmap[off]:
                    if it['ticks'] <= 0:
                        continue
                    t = it['ticks']
                    if t in _LEGAL or it['ev'].get('tupl'):
                        continue
                    lo = max([c for c in _LEGAL if c <= t] or [3])
                    hi = min([c for c in _LEGAL if c >= t] or [lo])
                    it['ticks'] = lo if (t - lo) <= (hi - t) else hi
            # 小节撑不撑满看的是「最后一个音的终点」：中间的空隙会印成休止，
            # 不影响收支；只有收尾那一下多/少 tick 才会让小节的时值不对。
            cur_end, tot = 0, 0
            for off in sorted(offmap):
                mx = max(it['ticks'] for it in offmap[off])
                cur_end = max(cur_end, off + mx)
                tot += mx
            if __import__('os').environ.get('PS_XML_DEBUG') and cur_end != bar_ticks:
                print('[xml] 小节 %d 轨 %d 收尾 %d (差 %+d) 音符和 %d' %
                      (b + 1, h, cur_end, bar_ticks - cur_end, tot),
                      [(o, sum(i['ticks'] for i in offmap[o])) for o in sorted(offmap)])
            diff = bar_ticks - cur_end
            if diff == 0 or abs(diff) > 9:
                continue
            done = False
            for off in sorted(offmap, reverse=True):
                for it in reversed(offmap[off]):
                    nv = it['ticks'] + diff
                    if it['ev'].get('trip') or it['ev'].get('tupl') or nv not in _LEGAL:
                        continue
                    # 只能拉「收尾那个音」到小节末尾。拉中间的音会盖住下一个音的起点：
                    # 写 XML 时 cursor 已经越过下一个 off，末尾又补一次休止 → 小节超长。
                    # （实测 114 小节：18+72=90 差 6，72→78 不合法，老代码退而把 18→24，
                    #   结果 24+72+6 = 102 tick。）
                    if off + nv != bar_ticks:
                        continue
                    it['ticks'] = nv
                    done = True
                    break
                if done:
                    break

    out = ['<?xml version="1.0" encoding="utf-8"?>',
           '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" '
           '"http://www.musicxml.org/dtds/partwise.dtd">',
           '<score-partwise version="4.0">',
           '<work><work-title>%s</work-title></work>' % _esc(title or '未命名'),
           '<identification><encoding><software>谱刻 PICKSCORE</software>'
           '</encoding></identification>',
           '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part>'
           '</part-list>',
           '<part id="P1">']

    last_dyn = None
    # key 从 JSON 来时是字符串，统一成 int，否则 .get(b) 永远落空
    _tm_map = {}
    for _k, _v in (tempo_marks or {}).items():
        try:
            _tm_map[int(_k)] = _v
        except (TypeError, ValueError):
            pass
    for b in range(bars):
        out.append('<measure number="%d">' % (b + 1))
        if b == 0:
            beats, unit = (time_sig or (4, 4))
            unit = 8 if int(unit) == 8 else 4
            if single:
                _st = '<staves>1</staves>' + (
                    '<clef number="1"><sign>G</sign><line>2</line></clef>' if sel == 1
                    else '<clef number="1"><sign>F</sign><line>4</line></clef>')
            else:
                _st = ('<staves>2</staves>'
                       '<clef number="1"><sign>G</sign><line>2</line></clef>'
                       '<clef number="2"><sign>F</sign><line>4</line></clef>')
            out.append('<attributes><divisions>%d</divisions>'
                       '<key><fifths>%d</fifths></key>'
                       '<time><beats>%d</beats><beat-type>%d</beat-type></time>'
                       '%s'
                       '</attributes>' % (TPQ, int(fifths), int(beats), int(unit), _st))
            # v0.60.0：速度记号同时写 <sound tempo="..."/>，MuseScore / Verovio /
            # DAW 导入时才能读到真实速度（以前只有「♩ = N」文字，机读等于没速度）。
            out.append('<direction placement="above"><direction-type>'
                       '<words font-weight="bold">&#119135; = %d</words>'
                       '</direction-type><sound tempo="%d"/></direction>'
                       % (int(bpm), int(bpm)))

        # 乐句级速度记号：rit. / accel. 只在该句起点标一次，
        # 由 beats.tempo_marks 提前判出来（连续 ≥3 小节单向、总幅度 ≥6%）。
        _tm = _tm_map.get(b)
        if _tm:
            # 小节头如果被和弦 <harmony> 占着，就挪到第 2 拍错开——
            # Verovio 这个构建不认 words 的 default-y / relative-y，只能靠水平让位。
            # 本小节头没有和弦就别挪，留在小节头才符合「从这里开始渐慢」的语义。
            _has_ch = bool((chord_at.get(b) or {}).get(0))
            out.append('<direction placement="above"><direction-type>'
                       '<words font-style="italic">%s</words>'
                       '</direction-type>%s<staff>1</staff></direction>'
                       % ("accel." if _tm == "accel" else "rit.",
                          ('<offset>%d</offset>' % TPQ) if _has_ch else ''))

        # 力度：双谱表看第 1 轨；分谱看选中的那一手
        if dyn:
            _dseg = seg[sel] if single else seg[1]
            vels = [it['ev']['vel'][0] for off in sorted(_dseg.get(b, {}))
                    for it in _dseg.get(b, {})[off]]
            if vels:
                d = _dybucket(sum(vels) / len(vels))
                if d != last_dyn:
                    last_dyn = d
                    out.append('<direction placement="below"><direction-type>'
                               '<dynamics><%s/></dynamics></direction-type>'
                               '<staff>1</staff></direction>' % d)

        for h in ((sel,) if single else (1, 2)):
            sn = 1 if single else h          # 写进 XML 的谱表号：分谱只有第 1 轨
            items = seg[h].get(b, {})
            if not items and (single or h == 2):
                out.append('<note><rest measure="yes"/><duration>%d</duration>'
                           '<voice>1</voice><type>whole</type><staff>%d</staff></note>'
                           % (bar_ticks, sn))
                continue
            offs = set(items)
            if h == 1 or single:
                offs |= set(ped_at.get(b, {}))
                offs |= set(chord_at.get(b, {}))
            cursor = 0
            for off in sorted(offs):
                if __import__('os').environ.get('PS_XML_DEBUG') and b == 15 and h == 1:
                    print('[dbg] bar16 off=%d items=%s cursor=%d' %
                          (off, [(it['ticks'], it['first'], it['ev']['midis']) for it in (items.get(off) or [])], cursor))
                if cursor < off:
                    # 空隙写成休止符，不用 <forward>：一来谱面本来就该印休止，
                    # 二来 Verovio 的 <forward> 不计入小节起点，会让时间轴逐节漂。
                    for rk in decompose(off - cursor):
                        out.append(_rest_xml(rk, sn))
                    cursor = off
                if (h == 1 or single) and off in ped_at.get(b, {}):
                    out.append(pedal_dir(ped_at[b][off]))
                if (h == 1 or single) and off in chord_at.get(b, {}):
                    for c in chord_at[b][off]:
                        out.append(_harmony_xml(c))
                grp = items.get(off) or []
                for k, it in enumerate(grp):
                    e = it['ev']
                    first = it['first']
                    head = []                     # 只写在第一块上
                    if first and e.get('slur_s'):
                        head.append('<slur type="start" number="%d"/>' % e['slur_s'])
                    if first and e.get('orn') in ORN_XML:
                        head.append('<ornaments><%s/></ornaments>' % ORN_XML[e['orn']])
                    # 三连音括号：拍头画开始，第三分画收尾
                    if first and e.get('trip') and int(e.get('tpos', -1)) == 0:
                        head.append('<tuplet type="start" number="1" bracket="yes"/>')
                    if first and e.get('tupl') and int(e.get('tuptpos', -1)) == 0:
                        head.append('<tuplet type="start" number="1" bracket="yes"/>')
                    elif first and e.get('tupl') and \
                            0 < int(e.get('tuptpos', -1)) < int(e.get('tupl')) - 1:
                        head.append('<tuplet type="continue" number="1"/>')
                    tail = []                     # 只写在最后一块上
                    if it['last'] and e.get('slur_e'):
                        tail.append('<slur type="stop" number="%d"/>' % e['slur_e'])
                    if it['last'] and e.get('trip') and int(e.get('tpos', -1)) == 2:
                        tail.append('<tuplet type="stop" number="1"/>')
                    if it['last'] and e.get('tupl') and \
                            int(e.get('tuptpos', -1)) == int(e.get('tupl')) - 1:
                        tail.append('<tuplet type="stop" number="1"/>')
                    # 倚音：无时值，写在主音前面
                    if first and k == 0 and e.get('gr'):
                        for gm in e['gr']:
                            st, al, oc = spell(gm, key_sig, flat)
                            out.append(_note_xml(st, al, oc, 12, sn, grace=True))
                    midis = sorted(e['midis'])
                    _is_arp = bool(len(midis) > 1 and max(midis) - min(midis) > _arp_span)
                    if _is_arp:
                        head.append('<arpeggiate/>')
                    # 五连音 / 七连音整块输出：decompose 会把 5 tick 拆成 3+2（带延音线），
                    # 那就成了两个十六分而不是一个五连音音符。
                    chunks = [it['ticks']] if e.get('tupl') else decompose(it['ticks'])
                    if not chunks:
                        continue
                    for ci, ck in enumerate(chunks):
                        tie_stop = ci > 0 or it['tie_e']
                        tie_start = ci < len(chunks) - 1 or it['tie_s']
                        for mi, midi in enumerate(midis):
                            st, al, oc = spell(midi, key_sig, flat)
                            nt = ''
                            if tie_stop:
                                nt += '<tied type="stop"/>'
                            if tie_start:
                                nt += '<tied type="start"/>'
                            if mi == 0:
                                if ci == 0:
                                    nt += ''.join(head)
                                if ci == len(chunks) - 1:
                                    nt += ''.join(tail)
                            out.append(_note_xml(st, al, oc, ck, sn,
                                                 tie_stop=tie_stop, tie_start=tie_start,
                                                 notations=nt, chord=(mi > 0),
                                                 acc=_accidental_tag(st, al, key_sig),
                                                 tupl=e.get('tupl') or None))
                    cursor = max(cursor, off + sum(chunks))
            if cursor < bar_ticks:
                for rk in decompose(bar_ticks - cursor):
                    out.append(_rest_xml(rk, sn))
            elif cursor > bar_ticks and __import__('os').environ.get('PS_XML_DEBUG'):
                print('[xml_gen] 小节 %d 轨 %d 溢出 %d tick' % (b + 1, h, cursor - bar_ticks))
            if h == 1 and not single:
                # 第 2 轨一律接回来：哪怕这一小节左手全休，也要占满自己的时间轴，
                # 否则两轨时值相加会把小节撑成两倍（v0.10 的 12 节超长就是这么来的）
                # 分谱只有一轨，不需要 backup。
                out.append('<backup><duration>%d</duration></backup>' % bar_ticks)
        out.append('</measure>')
    out.append('</part>')
    out.append('</score-partwise>')
    return '\n'.join(out)


def _esc(s):
    return (str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'))