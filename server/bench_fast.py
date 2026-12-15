"""快速评测：只取一段音频跑转录，秒级出指标，用于逐项改动的回归对比。

指标两层：
  note F1  —— ±80 ms 起音匹配（衡量声学识别本身）
  grid err —— 量化后的位置换算回秒，与真值的偏差（衡量谱面/节奏是否对）

用法：
  .venv\\Scripts\\python.exe bench_fast.py clean 60 90
     条件  起点秒  时长秒
"""
import json
import pathlib
import subprocess
import sys
import time

import numpy as np
import pretty_midi
import soundfile as sf

import main

REF = pathlib.Path("tmp/moonlight3_ref.mid")
SRC = pathlib.Path("tmp/moonlight3.wav")   # 与真值 MIDI 同一演奏；_orig 是另一个版本，不能当真值
OUT = pathlib.Path("tmp/bf")
OUT.mkdir(parents=True, exist_ok=True)
FFMPEG = main.ffmpeg_exe()


def ref_notes():
    pm = pretty_midi.PrettyMIDI(str(REF))
    ns = []
    for inst in pm.instruments:
        for n in inst.notes:
            ns.append((n.start, n.end, n.pitch))
    ns.sort()
    return ns


def make_clip(cond, t0, dur):
    """从原始真录音里裁一段，并按条件劣化。"""
    dst = OUT / f"{cond}_{int(t0)}_{int(dur)}.wav"
    x, sr = sf.read(str(SRC), dtype="float32", always_2d=True)
    mono = x.mean(axis=1)
    a = int(t0 * sr)
    b = min(len(mono), int((t0 + dur) * sr))
    seg = mono[a:b].copy()

    if cond == "phone":
        rng = np.random.default_rng(7)
        noise = rng.normal(0, 1, len(seg)).astype("float32")
        noise = np.convolve(noise, np.ones(48) / 48, mode="same")
        rms = np.sqrt((seg ** 2).mean())
        noise *= rms / (np.sqrt((noise ** 2).mean()) + 1e-9) / (10 ** (12 / 20))
        seg = np.tanh((seg + noise) * 1.6) / 1.6
        seg = np.clip(seg, -0.98, 0.98)
    elif cond == "reverb":
        rng = np.random.default_rng(11)
        n = int(1.8 * sr)
        ir = rng.normal(0, 1, n).astype("float32") * np.exp(-np.arange(n) / (0.35 * sr))
        ir[0] = 1.0
        from scipy.signal import fftconvolve
        seg = fftconvolve(seg, ir / np.abs(ir).sum())[:len(seg)]

    sf.write(str(dst), seg, sr)
    if cond == "lofi":
        dst2 = OUT / f"{cond}_{int(t0)}_{int(dur)}_l.wav"
        subprocess.run([FFMPEG, "-y", "-i", str(dst), "-af",
                        "highpass=f=120,lowpass=f=6000", "-ar", "22050", "-b:a", "64k",
                        str(dst2)], capture_output=True)
        dst2.replace(dst)
    return dst, seg


def score_many(ref, est, tol=0.08):
    """起音 + 音高匹配（贪心，双向），返回 P/R/F1 与匹配对。"""
    est = sorted(est)
    used = set()
    pairs = []
    for (rs, re_, rp) in ref:
        best, bd = None, 1e9
        for i, (es, ee, ep) in enumerate(est):
            if i in used or ep != rp:
                continue
            d = abs(es - rs)
            if d < bd:
                bd, best = d, i
        if best is not None and bd <= tol:
            used.add(best)
            pairs.append((rs, est[best][0], rp))
    p = len(pairs) / max(1, len(est))
    r = len(pairs) / max(1, len(ref))
    f1 = 2 * p * r / max(1e-9, p + r)
    return p, r, f1, pairs


def main_():
    cond = sys.argv[1] if len(sys.argv) > 1 else "clean"
    t0 = float(sys.argv[2]) if len(sys.argv) > 2 else 0.0
    dur = float(sys.argv[3]) if len(sys.argv) > 3 else 60.0

    clip, seg = make_clip(cond, t0, dur)
    truth = [n for n in ref_notes() if t0 - 0.05 <= n[0] < t0 + dur - 0.2]
    ref = [(s - t0, e - t0, p) for (s, e, p) in truth]

    t = time.time()
    raw, adur, cost, pedals = main.transcribe_piano(clip)
    t_tr = time.time() - t

    raw = main.refine_onsets(raw, clip)
    raw = main.clean_raw(raw)
    est = [(r["s"], r["e"], r["midi"]) for r in raw]
    p, r, f1, pairs = score_many(ref, est)

    # 量化质量：用真实拍点（无 beat_this 时退到固定网格）
    q_err = None
    q_bpm = None
    q_within = None
    try:
        import beats as BEAT
        info = BEAT.track(clip)
        qnotes, q_bpm, meter, f1q, q_err, q_within = None, None, None, None, None, None
        if info:
            _q = BEAT.quantize(raw, info)   # v0.9.0 起返回 5 元组（多了 tempos、grid）
            qnotes, q_bpm, meter = _q[0], _q[1], _q[2]
            grid, sub = info["beats"], 4

            def unit_of(t):
                j = max(0, min(np.searchsorted(grid, t) - 1, len(grid) - 2))
                return j * sub + (t - grid[j]) / (grid[j + 1] - grid[j]) * sub

            ru = np.array([unit_of(t[0]) for t in ref])
            eu = np.array(sorted(n["start"] for n in qnotes), dtype=float)

            def near(v):
                i = np.searchsorted(eu, v)
                lo = eu[max(0, i - 1)]
                hi = eu[min(len(eu) - 1, i)]
                return min(abs(v - lo), abs(v - hi))

            best = None
            for s in np.arange(-1.0, 1.01, 0.01):
                c = np.median([near(r + s) for r in ru[:300]])
                if best is None or c < best[1]:
                    best = (s, c)
            s = best[0]
            errs = np.array([near(r + s) for r in ru])
            q_err = float(np.median(errs)) * (60.0 / q_bpm / 4.0)     # 换算成秒
            q_within = round(float((errs < 1.0).mean()), 4)           # 落在正确格位（±1 个十六分）
            f1q = round(1.0 - float((errs >= 1.0).mean()), 4)
    except Exception as e:
        import traceback; traceback.print_exc()
        q_bpm, f1q, meter = None, None, None
        q_within = None

    res = {
        "cond": cond, "t0": t0, "dur": dur,
        "ref_notes": len(ref), "est_notes": len(est),
        "P": round(p, 4), "R": round(r, 4), "F1": round(f1, 4),
        "F1_quant": round(f1q, 4) if f1q is not None else None,
        "beat_bpm": round(q_bpm, 1) if q_bpm else None,
        "meter": meter,
        "grid_med_err_ms": round(q_err * 1000, 1) if q_err is not None else None,
        "grid_within_half": q_within,
        "transcribe_s": round(t_tr, 1),
    }
    print(json.dumps(res, ensure_ascii=False))
    (OUT / "last.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")


main_()
