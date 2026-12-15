# -*- coding: utf-8 -*-
"""和弦估计（不训练，纯信号 + 模板 + Viterbi）。

为什么自己写：`madmom` / `chord-extractor` 在 Windows 上没有轮子（要 Cython + 编译器），
且 Chordino 是 GPL 传染，接进来会让整个项目跟着走 GPL。这里只依赖已有的 librosa，
算法是教科书那一套：CQT 色度 → 拍同步聚合 → 和弦模板打分 → Viterbi 平滑。

输出统一用「16 分音符单位」定位（和 notes 的 start 同一坐标系），前端/谱面都好对齐。
"""
import numpy as np

# (后缀, 音程, 模板权重倍数)：三和弦优先，四音和弦轻微降权，避免把三和弦判成七和弦
QUALITIES = [
    ("",     [0, 4, 7],           1.00),
    ("m",    [0, 3, 7],           1.00),
    ("7",    [0, 4, 7, 10],       0.90),
    ("m7",   [0, 3, 7, 10],       0.90),
    ("maj7", [0, 4, 7, 11],       0.88),
    ("sus4", [0, 5, 7],           0.92),
    ("dim",  [0, 3, 6],           0.90),
    ("m7b5", [0, 3, 6, 10],       0.84),
    ("aug",  [0, 4, 8],           0.85),
]

PC_NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
PC_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

HOP = 512
SR = 22050


def pc_name(pc, flat=True):
    return (PC_NAMES_FLAT if flat else PC_NAMES_SHARP)[int(pc) % 12]


def _templates():
    """24~132 个模板向量：和弦音 1.0，五度/八度泛音补一点点，非和弦音做惩罚项。"""
    out = []
    for suffix, ivs, w in QUALITIES:
        for root in range(12):
            v = np.zeros(12, dtype=np.float32)
            for k, iv in enumerate(ivs):
                v[(root + iv) % 12] = 1.0 if k else 1.12      # 根音略重
            out.append((root, suffix, ivs, w, v))
    return out


TEMPLATES = _templates()


def beat_chroma(wav_path, beats):
    """按拍聚合色度：(拍数, 12) 的 L2 归一化矩阵，外加调音偏移。"""
    import librosa

    y, sr = librosa.load(str(wav_path), sr=SR, mono=True)
    tuning = float(librosa.estimate_tuning(y=y, sr=sr))
    ch = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP,
                                   bins_per_octave=36, n_chroma=12,
                                   tuning=tuning, norm=2)
    times = np.arange(ch.shape[1]) * HOP / float(sr)
    rows = []
    for i in range(len(beats) - 1):
        a, b = float(beats[i]), float(beats[i + 1])
        sel = (times >= a) & (times < b)
        if not sel.any():
            rows.append(np.zeros(12, dtype=np.float32))
        else:
            rows.append(np.median(ch[:, sel], axis=1))     # 中位数：不被起音尖峰带偏
    m = np.array(rows, dtype=np.float32) if rows else np.zeros((0, 12), dtype=np.float32)
    n = np.linalg.norm(m, axis=1, keepdims=True)
    fn = np.linalg.norm(ch, axis=0, keepdims=True)          # 逐帧归一，供时间一致性检查
    chn = (ch / np.maximum(fn, 1e-6)).astype(np.float32)
    return m / np.maximum(n, 1e-6), tuning, chn, times


def _score_segments(chroma):
    """每个拍段 × 每个模板的相似度，已扣非和弦音惩罚。"""
    nseg = chroma.shape[0]
    sc = np.zeros((nseg, len(TEMPLATES)), dtype=np.float32)
    for j, (root, suffix, ivs, w, v) in enumerate(TEMPLATES):
        inside = (chroma * v).sum(axis=1)                    # 命中和弦音
        outside = chroma.sum(axis=1) - inside                 # 其余能量
        sc[:, j] = (inside - 1.15 * np.maximum(outside, 0.0)) * w
    return sc


def _viterbi(sc, stay_bonus=0.22, change_pen=0.10):
    """模板跳变做惩罚：和弦不会一拍一换，同和弦优先延续。"""
    nseg, nc = sc.shape
    dp = np.full((nseg, nc), -1e9, dtype=np.float32)
    bk = np.zeros((nseg, nc), dtype=np.int32)
    dp[0] = sc[0]
    for t in range(1, nseg):
        best_prev = int(np.argmax(dp[t - 1]))
        for c in range(nc):
            stay = dp[t - 1][c] + stay_bonus
            move = dp[t - 1][best_prev] - change_pen
            if stay >= move:
                dp[t][c] = sc[t][c] + stay
                bk[t][c] = c
            else:
                dp[t][c] = sc[t][c] + move
                bk[t][c] = best_prev
    path = [int(np.argmax(dp[-1]))]
    for t in range(nseg - 1, 0, -1):
        path.append(int(bk[t][path[-1]]))
    path.reverse()
    return path


CORE_IVS = {"": [0, 4, 7], "m": [0, 3, 7], "7": [0, 4, 7], "maj7": [0, 4, 7],
            "m7": [0, 3, 7], "sus4": [0, 5, 7], "dim": [0, 3, 6],
            "m7b5": [0, 3, 6], "dim7": [0, 3, 6], "6": [0, 4, 7], "m6": [0, 3, 7],
            "aug": [0, 4, 8]}
EXT_IV = {"7": 10, "maj7": 11, "m7": 10, "m7b5": 10, "dim7": 9, "6": 9, "m6": 9}
# 降级表：扩展音证据不够就退回三和弦
DOWN = {"7": "", "maj7": "", "m7": "m", "m7b5": "m", "dim7": "dim", "6": "", "m6": "m"}


def _refine_quality(seg_chroma, root, quality, ratio=0.60, frames=None, support=0.55):
    """七和弦的扩展音要有证据，否则退回三和弦。

    钢琴泛音里第 7 泛音正好是小七度，泛音一多，三和弦就会被判成七和弦；
    真实录音踩踏板还会把上一个和弦的尾音拖进来。所以两条闸门：
      ① 幅度：扩展音色度 ≥ 三和弦里最弱那个音的 ratio 倍；
      ② 时间：在这段里至少 support 比例的分析帧都听得见它（排除一声尾音）。
    """
    if quality not in EXT_IV:
        if quality == "sus4":
            # 挂四和弦要"有三音的地方没有三音"：三音（大三或小三）只要够响，
            # 就说明那是普通三和弦，4 音只是经过音或踏板残留。
            third_max = max(float(seg_chroma[(root + 4) % 12]),
                            float(seg_chroma[(root + 3) % 12]))
            fourth = float(seg_chroma[(root + 5) % 12])
            if third_max > 0.65 * max(fourth, 1e-6):
                return "" if third_max >= float(seg_chroma[(root + 3) % 12]) else "m"
        return quality
    core = [seg_chroma[(root + iv) % 12] for iv in CORE_IVS[quality]]
    ext = float(seg_chroma[(root + EXT_IV[quality]) % 12])
    if ext < ratio * min(core):
        return DOWN.get(quality, quality)
    if frames is not None and len(frames):
        cidx = [(root + iv) % 12 for iv in CORE_IVS[quality]]
        eidx = (root + EXT_IV[quality]) % 12
        base = frames[:, cidx].mean(axis=1)
        on = frames[:, eidx] >= (ratio * 0.75) * np.maximum(base, 1e-6)
        if float(on.mean()) < support:
            return DOWN.get(quality, quality)
    return quality


def _merge(path, min_len=1):
    """把连续同模板合成段，并吃掉过短的孤立段（判错的单拍片段往往夹在两个同和弦之间）。"""
    segs = []
    i = 0
    while i < len(path):
        j = i
        while j + 1 < len(path) and path[j + 1] == path[i]:
            j += 1
        segs.append([i, j, path[i]])
        i = j + 1
    changed = True
    while changed and len(segs) > 2:
        changed = False
        for k, s in enumerate(segs):
            if (s[1] - s[0] + 1) < min_len and 0 < k < len(segs) - 1:
                if segs[k - 1][2] == segs[k + 1][2]:
                    segs[k - 1][1] = segs[k + 1][1]
                    del segs[k:k + 2]
                    changed = True
                    break
    out = []
    for a, b, t in segs:
        if out and out[-1][2] == t:
            out[-1][1] = b
        else:
            out.append([a, b, t])
    return out


def estimate(wav_path, beats, units_per_beat=4, minim=1, flat=True, root_hint=None):
    """返回 [{start, dur, root, quality, label, conf}]，坐标是 16 分音符单位。

    beats: 绝对秒数的拍点列表（来自 beats.track / 量化网格）。
    minim: 最短保留的拍数（1 = 允许一拍一个和弦）。
    """
    beats = [float(b) for b in beats]
    if len(beats) < 2:
        return [], {}
    chroma, tuning, frames, times = beat_chroma(wav_path, beats)
    if chroma.shape[0] == 0:
        return [], {}
    sc = _score_segments(chroma)
    path = _viterbi(sc)
    segs = _merge(path, min_len=minim)

    out = []
    for a, b, t in segs:
        root, suffix, ivs, w, v = TEMPLATES[t]
        seg_chroma = chroma[a:b + 1].mean(axis=0)
        seg_frames = None
        if frames is not None:
            sel = (times >= beats[a]) & (times < beats[b + 1])
            if sel.any():
                seg_frames = frames[:, sel].T          # 帧 × 12
        suffix = _refine_quality(seg_chroma, root, suffix, frames=seg_frames)
        conf = float(sc[a:b + 1, t].mean())
        nm = pc_name(root, flat)
        out.append({
            "start": int(a * units_per_beat),
            "dur": int((b - a + 1) * units_per_beat),
            "root": int(root),
            "quality": suffix,
            "label": nm + suffix,
            "step": nm[0],
            "alter": 1 if nm.endswith("#") else (-1 if nm.endswith("b") else 0),
            "kind": _KIND.get(suffix, "major"),
            "conf": round(conf, 4),
        })
    info = {"tuning": round(tuning, 3), "segments": len(out),
            "meanConf": round(float(np.mean([c["conf"] for c in out])) if out else 0.0, 4)}
    return out, info


def to_musicxml(notes, chords):
    """把和弦符号写进已经排好的 MusicXML 文本。

    做法：MusicXML 里的音符按顺序出现，这里按「单位位置」重建一个累加时间轴，
    数到和弦起点就把 <harmony> 插到那个音符前面。不改动其它任何节点。
    """
    import re

    if not chords:
        return notes
    xml = notes
    # 逐个 <measure> 统计已走过的时值（用 <duration>），找到每个 unit 的入口
    unit_of = {}          # 单位槽位 → 第几个 <note> 之前插入
    pos = 0
    idx = 0
    starts = sorted({(c["start"], i) for i, c in enumerate(chords)})
    ci = 0
    out_parts = []
    last = 0
    for m in re.finditer(r"<note\b.*?</note>", xml, flags=re.S):
        block = m.group(0)
        while ci < len(starts) and starts[ci][0] <= pos:
            chord = chords[starts[ci][1]]
            out_parts.append((m.start(), _harmony_xml(chord)))
            ci += 1
        d = re.search(r"<duration>(\d+)</duration>", block)
        if d:
            pos += int(d.group(1)) / 6.0        # TPQ 24：十六分 = 6 tick
    if not out_parts:
        return xml
    buf = []
    p = 0
    for at, frag in out_parts:
        buf.append(xml[p:at])
        buf.append(frag)
        p = at
    buf.append(xml[p:])
    return "".join(buf)


_KIND = {"": "major", "m": "minor", "7": "dominant", "m7": "minor-seventh",
         "maj7": "major-seventh", "sus4": "suspended-fourth", "dim": "diminished",
         "m7b5": "half-diminished", "dim7": "diminished-seventh", "6": "major-sixth",
         "m6": "minor-sixth", "aug": "augmented"}


def _harmony_xml(chord):
    pc = int(chord["root"]) % 12
    flat = "b" in chord["label"]
    names = PC_NAMES_FLAT if flat else PC_NAMES_SHARP
    nm = names[pc]
    step, alter = nm[0], (1 if nm.endswith("#") else (-1 if nm.endswith("b") else 0))
    kind = _KIND.get(chord["quality"], "major")
    return ('<harmony><root><root-step>%s</root-step>%s</root>'
            '<kind>%s</kind></harmony>'
            % (step, ("<root-alter>%d</root-alter>" % alter) if alter else "", kind))