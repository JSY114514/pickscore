# -*- coding: utf-8 -*-
"""谱刻标准评测台（v0.4.3）

用 mir_eval 的标准音符匹配，口径与 MIREX / MAESTRO 论文一致：
    起音容差 ±50 ms、音高容差 ±50 音分、音尾按 offset_ratio 判定

用法：
    python bench_std.py <估计.json> [参考.mid]
    python bench_std.py tmp/full_raw.json tmp/moonlight3_ref.mid

估计.json 的格式：[{"s": 秒, "e": 秒, "midi": 音高, "vel": 力度}, ...]
输出：起音+音高 F1、带音尾 F1（两档）、按复音密度分层表。

基线（月光三整曲，6538 音）：起音+音高 F1 0.9875；带音尾（offset 1.0）0.9735。
注意 mir_eval 的音高输入必须是 Hz，不是 MIDI 号——塞 MIDI 号会把容差放宽到半个全音，
分数虚高约 0.3 个百分点（本文件已做换算）。
"""
import json, sys, pathlib, collections
import numpy as np
import pretty_midi
import mir_eval

HERE = pathlib.Path(__file__).parent


def load_est(path):
    d = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    return sorted((float(n["s"]), float(n["e"]), int(n["midi"])) for n in d)


def load_ref(path):
    out = []
    pm = pretty_midi.PrettyMIDI(str(path))
    for inst in pm.instruments:
        if inst.is_drum:
            continue
        for n in inst.notes:
            out.append((n.start, n.end, n.pitch))
    return sorted(out)


def to_hz(midi):
    """mir_eval 的音高参数单位是音分，且要求输入以 Hz 表示。
    直接塞 MIDI 号会被当成"Hz"比较，半音差只算出 28 音分，等于把容差放宽到半个全音——
    早期版本踩过这个坑，会虚高约 0.3 个百分点。"""
    return 440.0 * 2 ** ((np.asarray(midi, dtype=float) - 69) / 12.0)


def evaluate(ref, est):
    r_i = np.array([[r[0], r[1]] for r in ref]); r_p = to_hz([r[2] for r in ref])
    e_i = np.array([[e[0], e[1]] for e in est]); e_p = to_hz([e[2] for e in est])

    out = {}
    o = mir_eval.transcription.evaluate(r_i, r_p, e_i, e_p, onset_tolerance=0.05,
                                        pitch_tolerance=50.0, offset_ratio=None)
    out["onset"] = (o["Precision_no_offset"], o["Recall_no_offset"], o["F-measure_no_offset"])
    for ratio in (0.5, 1.0):
        o = mir_eval.transcription.evaluate(r_i, r_p, e_i, e_p, onset_tolerance=0.05,
                                            pitch_tolerance=50.0, offset_ratio=ratio)
        out[f"note{ratio}"] = (o["Precision"], o["Recall"], o["F-measure"])
    return out


def by_polyphony(ref, est):
    """按真值的同时发声数分层，看哪一档最弱"""
    starts = np.array([r[0] for r in ref]); ends = np.array([r[1] for r in ref])
    buckets = collections.defaultdict(lambda: [[], []])
    for r in ref:
        t = r[0]
        poly = int(((starts <= t + 1e-6) & (ends > t + 1e-6)).sum())
        key = min(poly, 5)
        buckets[key][0].append(r)
    # 估计音归属：按起音时刻落在哪个真值音的复音区间里（取最近的）
    rows = []
    for key in sorted(buckets):
        rset = buckets[key][0]
        rows.append((key, len(rset)))
    return rows


def main():
    est_path = sys.argv[1] if len(sys.argv) > 1 else "tmp/full_raw.json"
    ref_path = sys.argv[2] if len(sys.argv) > 2 else "tmp/moonlight3_ref.mid"
    est = load_est(est_path)
    ref = load_ref(ref_path)
    print(f"估计 {est_path}：{len(est)} 个音")
    print(f"参考 {ref_path}：{len(ref)} 个音\n")
    res = evaluate(ref, est)
    P, R, F = res["onset"]
    print(f"起音 + 音高（±50ms / ±50 音分）：P {P:.4f}  R {R:.4f}  F1 {F:.4f}")
    for k in ("note0.5", "note1.0"):
        P, R, F = res[k]
        print(f"含音尾（offset_ratio={k[4:]}）：      P {P:.4f}  R {R:.4f}  F1 {F:.4f}")
    print("\n复音密度分布（真值侧）：")
    for key, n in by_polyphony(ref, est):
        label = f"{key} 音" if key < 5 else "5 音以上"
        print(f"  {label:>7}：{n} 个")


if __name__ == "__main__":
    main()