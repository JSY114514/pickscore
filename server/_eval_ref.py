"""对参考 MIDI（真值）评测：音符级 P/R/F1 + 节奏形态相似度 + 小节数。

用法： python _eval_ref.py tmp\moonlight3_ref.mid tmp\moonlight3_q.json [--offset 0]
notes json 里每条要有 start/dur/midi（量化后的十六分单位），bpm 取自 json 或参数。
"""
import sys, json, math, bisect, collections
import pretty_midi


def merge_onsets(times, tol=0.02):
    out = []
    for t in sorted(times):
        if not out or t - out[-1] > tol:
            out.append(t)
    return out


def delta_hist(onsets, lo=1, hi=8):
    os_ = merge_onsets(onsets)
    h = collections.Counter()
    for a, b in zip(os_, os_[1:]):
        d = int(round(b - a))
        if lo <= d <= hi:
            h[d] += 1
    tot = sum(h.values()) or 1
    return {k: v / tot for k, v in h.items()}


def cosine(a, b):
    keys = sorted(set(a) | set(b))
    num = sum(a.get(k, 0) * b.get(k, 0) for k in keys)
    da = math.sqrt(sum(a.get(k, 0) ** 2 for k in keys))
    db = math.sqrt(sum(b.get(k, 0) ** 2 for k in keys))
    return num / (da * db or 1)


def f1(ours, ref, tol):
    rmap = {}
    for t, p in ref:
        rmap.setdefault(p, []).append(t)
    for p in rmap:
        rmap[p].sort()
    used, tp = set(), 0
    for t, p in ours:
        lst = rmap.get(p)
        if not lst:
            continue
        i = bisect.bisect_left(lst, t - tol)
        bd, best = 1e9, None
        while i < len(lst) and lst[i] <= t + tol:
            if (p, lst[i]) not in used and abs(lst[i] - t) < bd:
                bd, best = abs(lst[i] - t), lst[i]
            i += 1
        if best is not None:
            used.add((p, best))
            tp += 1
    P = tp / max(1, len(ours))
    R = tp / max(1, len(ref))
    return P, R, 2 * P * R / max(1e-9, P + R)


def main(mid_path, json_path, offset=0.0):
    m = pretty_midi.PrettyMIDI(mid_path)
    ref = sorted([(n.start, n.pitch) for i in m.instruments for n in i.notes])

    d = json.load(open(json_path, encoding="utf-8"))
    notes = d["notes"] if isinstance(d, dict) else d
    bpm = d.get("bpm", 160) if isinstance(d, dict) else 160
    unit = 60.0 / bpm / 4.0
    # 原始事件（有 s 字段，单位秒）直接比时间；量化结果（有 start 字段）只能比形态
    is_raw = "s" in notes[0]
    if is_raw:
        ours = sorted((n["s"] - offset, n.get("midi", n.get("p"))) for n in notes)
    else:
        ours = None

    print("参考音符 %d ｜ 我们 %d%s" % (len(ref), len(ours) if ours else len(notes),
                                       "" if is_raw else "（量化后）"))
    if ours:
        for tol in (0.03, 0.05, 0.08, 0.1):
            P, R, F = f1(ours, ref, tol)
            print("  ±%3d ms  P %.3f  R %.3f  F1 %.3f" % (tol * 1000, P, R, F))

    # 节奏形态：把两边都换成「相邻起音间隔（十六分格）」的分布
    ours_d = delta_hist([(n["s"] if is_raw else n["start"]) for n in notes])
    tc = m.get_tempo_changes()
    tps, temps = tc[0], tc[1]

    def beat_of(t):
        b = 0.0
        for k in range(len(tps)):
            a = tps[k]
            bb = tps[k + 1] if k + 1 < len(tps) else 1e9
            if t > a:
                b += (min(t, bb) - a) * temps[k] / 60.0
        return b

    ref_d = delta_hist([beat_of(n.start) * 4 for i in m.instruments for n in i.notes])
    print("节奏形态相似度（余弦） %.3f" % cosine(ours_d, ref_d))
    print("  一格占比 我们 %.1f%% / 参考 %.1f%%" % (100 * ours_d.get(1, 0), 100 * ref_d.get(1, 0)))

    end = max((n["start"] + n["dur"]) for n in notes) if not is_raw else 0
    print("小节 %d ｜ 谱面时长 %.1f s ｜ 参考时长 %.1f s" % (
        round(end / 16), end * unit, ref[-1][0]))


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    off = 0.0
    for a in sys.argv[1:]:
        if a.startswith("--offset="):
            off = float(a.split("=")[1])
    main(args[0], args[1], off)

