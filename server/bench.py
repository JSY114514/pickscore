"""拾谱评测台：生成退化音频 → 跑转录 → 对真值算指标。

用法：
  .venv\\Scripts\\python.exe bench.py            # 跑全部条件
  .venv\\Scripts\\python.exe bench.py clean      # 只跑某个条件
"""
import json
import pathlib
import subprocess
import sys
import time

import mir_eval
import numpy as np
import pretty_midi
import soundfile as sf

import main

REF = pathlib.Path("tmp/moonlight3_ref.mid")
SRC = pathlib.Path("tmp/moonlight3_orig.wav")
OUT = pathlib.Path("tmp/bench")
OUT.mkdir(parents=True, exist_ok=True)

FFMPEG = main.ffmpeg_exe()


def ref_intervals():
    pm = pretty_midi.PrettyMIDI(str(REF))
    onsets, offsets, pitches = [], [], []
    for inst in pm.instruments:
        for n in inst.notes:
            onsets.append(n.start)
            offsets.append(n.end)
            pitches.append(pretty_midi.note_number_to_hz(n.pitch))
    order = np.argsort(onsets)
    return np.array(onsets)[order], np.array(offsets)[order], np.array(pitches)[order]


def make_variants():
    """从一个干净录音派生几种"真实世界"劣化版本。"""
    x, sr = sf.read(str(SRC), dtype="float32", always_2d=True)
    mono = x.mean(axis=1)
    out = {}

    # 1) 干净
    p = OUT / "clean.wav"
    sf.write(str(p), mono, sr)
    out["clean"] = p

    # 2) 手机外录：房间噪声 + 高频衰减 + 轻微削波
    rng = np.random.default_rng(7)
    noise = rng.normal(0, 1, len(mono)).astype("float32")
    noise = np.convolve(noise, np.ones(48) / 48, mode="same")      # 粉噪近似
    snr_db = 12.0
    sig_rms = np.sqrt((mono ** 2).mean())
    noise *= sig_rms / (np.sqrt((noise ** 2).mean()) + 1e-9) / (10 ** (snr_db / 20))
    phone = mono + noise
    phone = np.tanh(phone * 1.6) / 1.6                              # 轻微非线性
    phone = np.clip(phone, -0.98, 0.98)
    p = OUT / "phone.wav"
    sf.write(str(p), phone, sr)
    out["phone"] = p

    # 3) 大厅混响：指数衰减 IR 卷积
    ir_len = int(sr * 1.8)
    t = np.arange(ir_len) / sr
    ir = rng.normal(0, 1, ir_len) * np.exp(-t * 2.2)
    ir[0] = 1.0
    ir /= np.sqrt((ir ** 2).sum())
    wet = np.convolve(mono, ir, mode="same").astype("float32")
    wet = wet / (np.abs(wet).max() + 1e-9) * 0.95
    p = OUT / "reverb.wav"
    sf.write(str(p), wet, sr)
    out["reverb"] = p

    # 4) 低码率 mp3 + 低切
    p = OUT / "lofi.wav"
    cmd = [FFMPEG, "-y", "-loglevel", "error", "-i", str(SRC),
           "-af", "highpass=f=120,lowpass=f=6000", "-ac", "1", "-ar", "22050",
           "-b:a", "64k", str(OUT / "lofi.mp3")]
    subprocess.run(cmd, check=True)
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(OUT / "lofi.mp3"),
                    "-ar", str(sr), str(p)], check=True)
    out["lofi"] = p

    # 5) 快节奏（时间压缩 8%，考察节拍跟踪）
    p = OUT / "faster.wav"
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(SRC),
                    "-filter:a", "atempo=1.08", "-ar", str(sr), str(p)], check=True)
    out["faster"] = p
    return out


def score(name, wav_path, r_int, r_off, r_hz, engine="piano"):
    t0 = time.time()
    wav = main.to_wav(wav_path, OUT / f"{name}_44k.wav")
    shift = main.trim_lead_silence(wav)
    raw, dur, cost, pedals = main.transcribe_piano(wav)
    el = time.time() - t0
    if not raw:
        print(f"{name:8s} 没有识别出音符")
        return None
    onsets = np.array([n["s"] + shift for n in raw])
    offs = np.array([n["e"] + shift for n in raw])
    hz = np.array([440.0 * 2 ** ((n["midi"] - 69) / 12) for n in raw])
    order = np.argsort(onsets)
    onsets, offs, hz = onsets[order], offs[order], hz[order]

    row = {"case": name, "notes": len(raw), "sec": round(el, 1), "pedals": len(pedals)}
    for tol in (0.05, 0.08):
        p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(
            r_int, r_hz, (onsets, offs), hz, onset_tolerance=tol,
            offset_ratio=None, pitch_tolerance=50.0)
        row[f"P{tol}"] = round(p, 4)
        row[f"R{tol}"] = round(r, 4)
        row[f"F{tol}"] = round(f, 4)
    print(json.dumps(row, ensure_ascii=False))
    return row


def main_run(only=None):
    r_int, r_off, r_hz = ref_intervals()
    print(f"真值音符 {len(r_hz)}")
    variants = make_variants()
    rows = []
    for name, p in variants.items():
        if only and name != only:
            continue
        r = score(name, p, r_int, r_off, r_hz)
        if r:
            rows.append(r)
    if len(rows) > 1:
        print("\n=== 汇总")
        print(f"{'条件':10s}{'音符':>7s}{'P@80':>8s}{'R@80':>8s}{'F@80':>8s}{'F@50':>8s}{'耗时':>8s}")
        for r in rows:
            print(f"{r['case']:10s}{r['notes']:7d}{r['P0.08']:8.3f}{r['R0.08']:8.3f}"
                  f"{r['F0.08']:8.3f}{r['F0.05']:8.3f}{r['sec']:8.1f}")
    json.dump(rows, open(OUT / "bench_result.json", "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main_run(sys.argv[1] if len(sys.argv) > 1 else None)