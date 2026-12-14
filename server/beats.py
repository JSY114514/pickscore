"""节拍与小节跟踪 + 节拍网格量化。

旧做法是用「起音间隔的中位数」猜 BPM，再拿一个固定网格把音符往上取整。
速度一漂（真人演奏必漂），小节线就歪，音符也会被压到错误的十六分格上——
这是「听起来对、看起来错」的主要来源。

这里换成 beat_this（ISMIR 2024 / TISMIR，节拍跟踪 SOTA 量级）：
神经网络给出逐个拍点 + 强拍位置，量化以**真实拍点**为锚，
小节线由强拍直接决定，不再靠猜。
"""
from __future__ import annotations

import bisect
import math

import numpy as np
import logging
import os
import pathlib

LOG = logging.getLogger("pickscore")

_MODEL = None
_MODEL_ERR = None


def checkpoint_path() -> pathlib.Path:
    """权重固定放 models/torch，缺失时**不联网**——否则一次调用会卡几分钟。"""
    here = pathlib.Path(__file__).resolve().parent
    return here / "models" / "torch" / "beat_this-final0.ckpt"


def _model():
    global _MODEL, _MODEL_ERR
    if _MODEL is None and _MODEL_ERR is None:
        ckpt = checkpoint_path()
        if not ckpt.exists():
            _MODEL_ERR = FileNotFoundError(str(ckpt))
            LOG.warning("缺少节拍模型权重 %s，回退到起音间隔估速", ckpt)
            return None
        try:
            from beat_this.inference import File2Beats
            _MODEL = File2Beats(checkpoint_path=str(ckpt), device="cpu")
            LOG.info("beat_this 模型已加载")
        except Exception as e:          # 权重/依赖缺失时安静降级
            _MODEL_ERR = e
            LOG.warning("beat_this 不可用（%s），回退到起音间隔估速", e)
    return _MODEL


def available() -> bool:
    return _model() is not None


def track(wav_path) -> dict | None:
    """返回 {"beats", "downbeats", "bpm"} 或 None。"""
    m = _model()
    if m is None:
        return None
    try:
        beats, downbeats = m(str(wav_path))
    except Exception as e:
        LOG.warning("节拍跟踪失败：%s", e)
        return None
    beats = [float(b) for b in beats]
    downbeats = [float(d) for d in downbeats]
    if len(beats) < 8:
        return None
    diffs = sorted(beats[i + 1] - beats[i] for i in range(len(beats) - 1))
    med = diffs[len(diffs) // 2]
    if med <= 0.15 or med >= 2.0:       # 明显不是拍（模型抽风）
        return None
    return {"beats": beats, "downbeats": downbeats, "bpm": 60.0 / med}


def _meter_from(downbeats, beats):
    if len(downbeats) < 3:
        return 4
    counts = []
    for i in range(len(downbeats) - 1):
        a, b = downbeats[i], downbeats[i + 1]
        n = sum(1 for t in beats if a - 1e-3 <= t < b - 1e-3)
        if 2 <= n <= 12:
            counts.append(n)
    if not counts:
        return 4
    counts.sort()
    n = counts[len(counts) // 2]
    return n if n in (2, 3, 4, 6) else 4


def quantize(raw, info, subdiv=4):
    """把秒级原始音符吸附到拍网格。

    返回 (notes, bpm, meter)。notes 的 start/dur 单位是十六分音符，
    与前端、ABC、简谱渲染器的既有约定一致；第 0 格对齐到一个小节线，
    因此曲首的不完整小节会自然变成前置休止，而不是整首错位。
    """
    if not raw:
        return [], float(info.get("bpm") or 110.0), (4, 4)

    beats = list(info["beats"])
    downbeats = [d for d in info.get("downbeats", []) if d <= beats[-1] + 0.05]
    bpm = float(info.get("bpm") or 110.0)
    bpm = max(40.0, min(220.0, bpm))
    meter_n = _meter_from(downbeats, beats)
    bar_units = meter_n * subdiv

    # 拍长中位数，用于向前/向后补齐拍点序列
    diffs = sorted(beats[i + 1] - beats[i] for i in range(len(beats) - 1))
    med = diffs[len(diffs) // 2] if diffs else 0.5

    # 强拍相位：让「第一个真实强拍」落在小节线上（第 0 格 = 小节线）
    if downbeats:
        dbi = min(range(len(beats)), key=lambda k: abs(beats[k] - downbeats[0]))
    else:
        dbi = 0
    head_k = (-dbi) % meter_n                    # 向前补几拍相位才对得齐
    head = [beats[0] - med * (head_k - k) for k in range(head_k)] if head_k else []

    t_max = raw[-1]["e"] + 2.0
    tail = []
    t = beats[-1] + med
    while t < t_max:
        tail.append(t)
        t += med
    grid = head + beats + tail
    base = head_k                                # grid[base] 是 beats[0]

    # 1) 起音簇：0.45 个十六分为阈（用局部拍长，慢速段落不会被切碎）
    clusters = []
    for r in sorted(raw, key=lambda x: x["s"]):
        j = max(0, min(bisect.bisect_right(grid, r["s"]) - 1, len(grid) - 2))
        unit = (grid[j + 1] - grid[j]) / subdiv
        if clusters and (r["s"] - clusters[-1]["t"]) < unit * 0.45:
            clusters[-1]["notes"].append(r)
        else:
            clusters.append({"t": r["s"], "notes": [r]})

    # 1.5) 全局相位：节拍点通常比真实起音早 30~60 ms（模型的固有延迟 /
    #      MIDI 与音频的渲染延迟）。用所有起音的圆均值求出这一相移，
    #      吸附时先减掉它，否则整首谱会系统性偏半格。
    phases = []
    for c in clusters:
        j = max(0, min(bisect.bisect_right(grid, c["t"]) - 1, len(grid) - 2))
        span = grid[j + 1] - grid[j]
        if span > 0:
            phases.append((c["t"] - grid[j]) / span * subdiv)
    phi = 0.0
    if len(phases) >= 16:
        v = np.array(phases) * (2 * np.pi)
        phi = float(np.angle(np.exp(1j * v).mean()) / (2 * np.pi))
        phi = max(-0.5, min(0.5, phi))

    # 2) 簇 → 整拍格（可跨拍进位），并强制单调
    #    相移取「局部」值：逐拍统计附近起音的分数偏移，再跨 ±2 拍平滑。
    #    全局一个相移压不住速度漂移，后半段会越偏越多。
    beat_pos = []
    for c in clusters:
        j = max(0, min(bisect.bisect_right(grid, c["t"]) - 1, len(grid) - 2))
        span = grid[j + 1] - grid[j]
        f = (c["t"] - grid[j]) / span if span > 0 else 0.0
        beat_pos.append((j, f, f * subdiv))
    frac = {}
    for j, f, v in beat_pos:
        frac.setdefault(j, []).append(v - math.floor(v + 0.5))
    local = {}
    for j, vals in frac.items():
        pool = []
        for k in range(j - 2, j + 3):
            pool += frac.get(k, [])
        pool = pool or vals
        local[j] = float(np.median(pool))

    units = []
    for j, f, v in beat_pos:
        d = local.get(j, phi)
        units.append(max(0, j * subdiv + int(round(v - d))))
    for k in range(1, len(units)):
        if units[k] <= units[k - 1]:
            units[k] = units[k - 1] + 1

    # 2.5) 三连音识别：一拍里正好三个起音，位置分别在拍头、1/3、2/3 上。
    #      先扣掉「整拍的相位偏移」——拍点跟踪常把拍挪到离拍头 1/4~1/3 拍的位置，
    #      不扣的话三连音会被整体平移，判据永远不成立。
    beat_of = [j for j, f, v in beat_pos]
    pos = [j * subdiv + v for j, f, v in beat_pos]     # 连续位置（未取整）

    # 先把几乎同时的起音并成一簇（低音与旋律同一瞬间常被分成两个事件）
    merged = []
    for i, p in enumerate(pos):
        if merged and p - pos[merged[-1][-1]] <= 0.25:
            merged[-1].append(i)
        else:
            merged.append([i])
    beat_cnt = {}
    for grp in merged:
        b = beat_of[grp[0]]
        beat_cnt[b] = beat_cnt.get(b, 0) + 1

    trip_of, trip_rank = {}, {}
    trip_id = 0
    cands = []      # [(beat, [idx...])]
    used = set()
    spans = [grid[j + 1] - grid[j] for j in range(len(grid) - 1)]
    med_span = float(np.median(spans)) if spans else 0.0
    for m in range(len(merged) - 2):
        a, b_, c = merged[m], merged[m + 1], merged[m + 2]
        bb = beat_of[a[0]]
        if beat_cnt.get(bb, 0) != 3:      # 这一拍除了这三下还有别的，不判
            continue
        if a[0] in used or b_[0] in used or c[0] in used:
            continue
        if not (beat_of[b_[0]] == bb and beat_of[c[0]] in (bb, bb + 1)):
            continue
        # 拍点局部不可信（这一拍比全曲中位拍长差太多）时不做判断，
        # 否则「拍被切错」会被误当成三连音。
        if med_span > 0 and bb < len(spans) and abs(spans[bb] / med_span - 1) > 0.25:
            continue
        vv = sorted(pos[x] - bb * subdiv for x in (a[0], b_[0], c[0]))
        tmpl = (0.0, subdiv / 3.0, 2 * subdiv / 3.0)
        err = sum(abs(vv[k] - tmpl[k]) for k in range(3))
        even = abs((vv[1] - vv[0]) - (vv[2] - vv[1]))
        if (all(abs(vv[k] - tmpl[k]) <= 0.45 for k in range(3))
                and err <= 0.55 and even <= 0.3):
            cands.append((bb, [a[0], b_[0], c[0]]))
            used.update((a[0], b_[0], c[0]))

    # 跑动闸门：真三连音是成段出现的，孤零零一拍凑出来的不算。
    # 只保留「附近 ±8 拍内还有别的候选」的组，再要求整曲至少 3 组。
    keep = []
    beats_c = [b for b, _g in cands]
    for b, g in cands:
        near = sum(1 for x in beats_c if abs(x - b) <= 8) - 1
        if near >= 1:
            keep.append((b, g))
    cands = keep

    # 统计闸门：整曲只有零星一两组「像三连音」的，多半是十六分跑动里凑出来的，
    # 一律不标；真有三连音节奏型的曲子会成批出现。
    if len(cands) >= 3:
        for _b, order in cands:
            trip_id += 1
            for rank, i in enumerate(order):
                trip_of[i] = trip_id
                trip_rank[i] = rank

    # 3) 时值：按局部拍长换算成十六分，至少一格；
    #    上限只由「同一个音高的下一次起音」和小节线决定——不能按全局下一个起音截断，
    #    否则低音长音会被上方的快速跑动切成一格一格（整曲 95.7% 都成了十六分）。
    same_pitch = {}
    for k, c in enumerate(clusters):
        for r in c["notes"]:
            same_pitch.setdefault(r["midi"], []).append(units[k])
    for v in same_pitch.values():
        v.sort()

    notes, seen = [], set()
    for k, c in enumerate(clusters):
        u = units[k]
        bar_end = (u // bar_units + 1) * bar_units
        for r in c["notes"]:
            j = max(0, min(bisect.bisect_right(grid, r["s"]) - 1, len(grid) - 2))
            span = grid[j + 1] - grid[j]
            d = int(round((r["e"] - r["s"]) / span * subdiv)) if span > 0 else 1
            d = max(1, d)
            lst = same_pitch[r["midi"]]
            p = bisect.bisect_right(lst, u)
            if p < len(lst):
                d = min(d, max(1, lst[p] - u))   # 同音高被再次弹响
            d = min(d, max(1, bar_end - u))      # 不跨小节（跨小节要靠延音线，尚未实现）
            key = (u, r["midi"])
            if key in seen:
                continue
            seen.add(key)
            note = {"start": u, "dur": d, "midi": r["midi"], "vel": r.get("vel", 80)}
            if k in trip_of:
                note["trip"] = trip_of[k]
                note["tpos"] = trip_rank[k]
            notes.append(note)

    return notes, bpm, (meter_n, 4)
