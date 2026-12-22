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
import threading

LOG = logging.getLogger("pickscore")
_TRIPDBG = bool(os.environ.get("PS_TRIPDBG"))

_MODEL = None
_MODEL_ERR = None
_MODEL_LOCK = threading.RLock()   # v0.40.1：取消后旧任务还在跑节拍时新任务可能并行进来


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
            # v0.47.0：节拍模型先用硬件规划好的线程数，避免它首次加载时按默认核数开满
            try:
                import torch
                _nt = int(os.environ.get("PS_THREADS", "0") or 0)
                if _nt > 0:
                    torch.set_num_threads(_nt)
            except Exception:
                pass
            from beat_this.inference import File2Beats
            _MODEL = File2Beats(checkpoint_path=str(ckpt), device="cpu")
            LOG.info("beat_this 模型已加载")
        except Exception as e:          # 权重/依赖缺失时安静降级
            _MODEL_ERR = e
            LOG.warning("beat_this 不可用（%s），回退到起音间隔估速", e)
    return _MODEL


def available() -> bool:
    return _model() is not None


def _audio_dur(wav_path) -> float:
    try:
        import soundfile as sf
        i = sf.info(str(wav_path))
        return float(i.frames) / float(i.samplerate)
    except Exception:
        return 0.0


def _onsets(wav_path):
    """真实的起音时刻，用来判断哪套拍点更贴合演奏。"""
    try:
        import librosa
        import soundfile as sf
        y, sr = sf.read(str(wav_path), dtype="float32", always_2d=False)
        if getattr(y, "ndim", 1) > 1:
            y = y.mean(axis=1)
        yr = librosa.resample(y, orig_sr=sr, target_sr=22050)
        oenv = librosa.onset.onset_strength(y=yr, sr=22050, hop_length=256)
        on = librosa.onset.onset_detect(onset_envelope=oenv, sr=22050, hop_length=256,
                                        backtrack=True)
        return librosa.frames_to_time(on, sr=22050, hop_length=256), oenv
    except Exception as e:
        LOG.warning("起音检测失败：%s", e)
        return np.array([]), None


def _grid_err(beats, ot) -> float:
    """起音到十六分网格的平均偏差（毫秒）。越小说明这套拍点越贴演奏。"""
    b = np.asarray(beats, dtype=float)
    if len(b) < 8 or len(ot) == 0:
        return 9999.0
    idx = np.clip(np.searchsorted(b, ot) - 1, 0, len(b) - 2)
    span = b[idx + 1] - b[idx]
    p = (idx + (ot - b[idx]) / np.maximum(span, 1e-6)) * 4.0
    e = np.abs(p - np.round(p)) * (span / 4.0) * 1000.0
    inside = (ot >= b[0]) & (ot <= b[-1])
    return float(np.mean(e[inside])) if inside.any() else 9999.0


def _quality(info, dur) -> float:
    """拍点序列的可信度：覆盖到尾、间隔规律、少漏拍。0~1，越大越好。"""
    b = np.array(info.get("beats") or [], dtype=float)
    if len(b) < 8:
        return -1.0
    d = np.diff(b)
    if len(d) == 0 or d.min() <= 0:
        return -1.0
    med = float(np.median(d))
    leak = float(np.mean(d > med * 1.8))            # 漏拍比例（间隔突然拉大）
    reg = 1.0 - min(1.0, float(np.std(d) / max(med, 1e-6)))
    cover = min(1.0, b[-1] / max(dur, 1e-6)) if dur > 1 else 1.0
    return 0.45 * cover + 0.30 * reg + 0.25 * (1.0 - leak)


def _repair(beats, dur, tail_ok=True):
    """把明显漏拍的大间隔按中位拍长补点，并把结尾补到音频结束。"""
    beats = sorted(float(b) for b in beats)
    if len(beats) < 4:
        return beats
    d = np.diff(beats)
    med = float(np.median(d))
    out = [beats[0]]
    for i in range(1, len(beats)):
        gap = beats[i] - out[-1]
        if gap > med * 1.8:                         # 漏了拍，均分补上
            n = int(round(gap / med))
            for k in range(1, n):
                out.append(out[-1] + gap / n)
        out.append(beats[i])
    if tail_ok and dur > out[-1] + med * 0.6:       # 结尾补到音频末端
        t = out[-1] + med
        while t < dur - med * 0.3:
            out.append(t)
            t += med
    return out


def _librosa_track(wav_path, dur=0.0):
    """兜底方案：librosa 动态规划拍点跟踪。对手上这类“漏拍严重”的演奏更稳。"""
    try:
        import librosa
        import soundfile as sf
        y, sr = sf.read(str(wav_path), dtype="float32", always_2d=False)
        if getattr(y, "ndim", 1) > 1:
            y = y.mean(axis=1)
        yr = librosa.resample(y, orig_sr=sr, target_sr=22050)
        oenv = librosa.onset.onset_strength(y=yr, sr=22050, hop_length=256)
        tempo, idx = librosa.beat.beat_track(onset_envelope=oenv, sr=22050,
                                             hop_length=256, trim=False, tightness=100)
        beats = librosa.frames_to_time(idx, sr=22050, hop_length=256)
        beats = [float(b) for b in beats]
        if len(beats) < 8:
            return None
        beats = _repair(beats, dur or _audio_dur(wav_path))
        meter, phase = _meter_from_accent(beats, oenv, sr=22050, hop=256)
        downbeats = beats[phase::meter] if meter else []
        d = np.diff(np.array(beats))
        return {"beats": beats, "downbeats": downbeats, "bpm": 60.0 / float(np.median(d)),
                "source": "librosa"}
    except Exception as e:
        LOG.warning("librosa 拍点跟踪失败：%s", e)
        return None


def _meter_from_accent(beats, oenv, sr=22050, hop=256):
    """没有强拍信息时，用起音强度在拍序列上的周期来判断 2/3/4/6 拍一小节。"""
    if len(beats) < 12:
        return 4, 0
    vals = []
    for t in beats:
        f = int(round(t * sr / hop))
        f = max(0, min(len(oenv) - 1, f))
        vals.append(float(oenv[f]))
    v = np.array(vals)
    best = (4, -1.0, 0)
    for m in (2, 3, 4, 6):
        if len(v) < m * 3:
            continue
        scores = []
        for p in range(m):
            idx = np.arange(p, len(v), m)
            scores.append(float(v[idx].mean()) if len(idx) >= 3 else -1.0)
        p = int(np.argmax(scores))
        others = [s for i, s in enumerate(scores) if i != p and s >= 0]
        base = float(np.median(others)) if others else 0.0
        contrast = (scores[p] - base) / max(1e-6, abs(base) + 1e-6)
        if contrast > best[1]:
            best = (m, contrast, p)
    return best[0], best[2]


def _accent_vec(raw, beats, med):
    """把原始音符落到拍序列上，返回「重音强度」向量。

    重音 = 起音个数 + 1.2×低音（midi≤55）个数。低音加倍是因为钢琴谱里
    左手低音基本都弹在小节线/强拍上，而右手旋律的起音分布很平均，单看
    起音数经常把 3/4 和 4/4 判反。
    """
    n = len(beats)
    v = np.zeros(n)
    tol = 0.35 * max(med, 1e-3)
    j = 0
    for r in sorted(raw, key=lambda x: x["s"]):
        s = r["s"]
        while j + 1 < n and abs(beats[j + 1] - s) <= abs(beats[j] - s):
            j += 1
        if abs(beats[j] - s) > tol:
            continue
        v[j] += 1.0
        if r["midi"] <= 55:
            v[j] += 1.2
    if v.std() < 1e-6:
        return None
    return (v - v.mean()) / v.std()


def _period_scores(v):
    """对 2/3/4/6 拍各求「最佳相位的强拍-弱拍对比」。"""
    n = len(v)
    out = {}
    for P in (2, 3, 4, 6):
        if n < P * 3:
            out[P] = -9.0
            continue
        best = -9.0
        for ph in range(P):
            idx = np.arange(ph, n, P)
            mask = np.ones(n, dtype=bool)
            mask[idx] = False
            c = float(v[idx].mean() - v[mask].mean()) if mask.any() else -9.0
            if c > best:
                best = c
        out[P] = best
    return out


def _six_eight_score(v):
    """6/8 必须是 3+3：一小节里第 1、第 4 拍都带重音，且都高于其余四拍。

    只看周期 6 会被「两个 3/4 小节」骗到（6 是 3 的倍数，相位天然对齐），
    所以 6 必须由这条独立判据把关，过不了就退回 3/4。
    """
    n = len(v)
    if n < 18:
        return -9.0
    best = -9.0
    for ph in range(6):
        i1, i2 = np.arange(ph, n, 6), np.arange(ph + 3, n, 6)
        if len(i1) < 3 or len(i2) < 3:
            continue
        oth = np.concatenate([np.arange(ph + o, n, 6) for o in (1, 2, 4, 5)])
        if not len(oth):
            continue
        a, b, o = float(v[i1].mean()), float(v[i2].mean()), float(v[oth].mean())
        if b < o:
            continue
        best = max(best, min(a - o, b - o))
    return best


def _bass_vec(raw, beats, med):
    """只看低音（midi≤55）的重音向量，用来交叉验「低音落在第几拍」。"""
    n = len(beats)
    v = np.zeros(n)
    tol = 0.35 * max(med, 1e-3)
    j = 0
    for r in sorted(raw, key=lambda x: x["s"]):
        s = r["s"]
        while j + 1 < n and abs(beats[j + 1] - s) <= abs(beats[j] - s):
            j += 1
        if abs(beats[j] - s) > tol or r["midi"] > 55:
            continue
        v[j] += 1.0
    if v.std() < 1e-6:
        return None
    return (v - v.mean()) / v.std()


def _meter_from_feats(raw, beats, med):
    """用音符重音分布判拍号，返回 (n, unit) 或 None（判不出）。"""
    v = _accent_vec(raw, beats, med)
    if v is None:
        return None
    s = _period_scores(v)
    s6 = _six_eight_score(v)
    body = {2: s[2], 3: s[3], 4: s[4]}
    best = max(body, key=lambda k: body[k])
    if s[2] < -8 or s[3] < -8:
        LOG.info("拍号特征：%d 拍不足，跳过（P4 %.2f）", len(v), s[4])
        return None
    LOG.info("拍号特征：%d 拍  P2 %.2f  P3 %.2f  P4 %.2f  P6(3+3) %.2f  首选 %d",
             len(v), s[2], s[3], s[4], s6, best)
    bv = _bass_vec(raw, beats, med)
    bs = None
    if bv is not None:
        bs = _period_scores(bv)
        LOG.info("低音特征：P2 %.2f  P3 %.2f  P4 %.2f  P6 %.2f",
                 bs[2], bs[3], bs[4], bs[6])
    # 4/4 前提：推翻它需要「足够强 + 赢得够多」，两条都满足才算数
    # （巴赫 BWV66.6 P3 0.32 / P4 0.25、贝多芬 op.18-4 P2 0.24 / P4 0.20
    #  这种「谁也没赢」的弱证据一律留在 4/4）
    def _strong(k, need, margin):
        return body[k] >= need and body[k] >= body[4] + margin

    cand = None
    if best == 3 and _strong(3, 0.35, 0.10):
        cand = 3
    elif best == 2 and _strong(2, 0.35, 0.12):
        cand = 2

    # 6/8 只在 3+3 成立、且明显强于 4 拍时接管
    if s6 > -8.0 and s6 >= 0.30 and s6 >= max(body[2], body[3], body[4]) + 0.10:
        if cand != 6 and (bs is None or bs[6] >= max(bs[2], bs[3], bs[4]) - 0.02):
            LOG.info("拍号：3+3 成立且最强 → 6/8")
            return 6, 8

    if cand and bs is not None:
        # 低音交叉验证：低音也指向同一个周期才算数；
        # 除非起音证据压倒性（分数 ≥0.6 且领先 ≥0.3）
        b_agree = bs[cand] >= max(bs[2], bs[3], bs[4]) - 0.02
        overwhelming = body[cand] >= 0.60 and body[cand] >= body[4] + 0.30
        if not b_agree and not overwhelming:
            LOG.info("拍号：起音指向 %d 拍但低音不同意，保守取 4/4", cand)
            return 4, 4
        LOG.info("拍号：起音+低音一致指向 %d 拍", cand)
        return cand, 4
    return 4, 4


def _fix_pulse(beats, bpm):
    """拍点八度纠正：检测 BPM 高到不像四分音符时，插值把网格加密一倍。

    beat_this 偶尔把八分音符当拍（克拉拉·舒曼波兰舞曲实测 220 BPM / 真值
    120），这时整首的音符时值都只有一半、拍号也会被算成 6 拍。插中点把
    「一拍」还原成四分音符，BPM 减半，后面的量化/拍号/时值全部回到正常刻度。
    """
    if not beats or bpm < 190.0 or len(beats) < 8:
        return beats, bpm, False
    out = []
    for i in range(len(beats) - 1):
        out.append(beats[i])
        out.append(0.5 * (beats[i] + beats[i + 1]))
    out.append(beats[-1])
    diffs = sorted(out[i + 1] - out[i] for i in range(len(out) - 1))
    med = diffs[len(diffs) // 2]
    out.append(out[-1] + med)
    return out, bpm / 2.0, True


def track(wav_path, dur=None) -> dict | None:
    """返回 {"beats", "downbeats", "bpm", "source"} 或 None。

    beat_this 在“演奏漏拍多、段落留白长”的录音上会给出稀疏拍点（实测某首
    225 秒的曲子里有 7.3 秒的空档），量化会把整段压扁。这里同时跑一遍
    librosa 的动态规划拍点，用 _quality 打分挑更可信的那套。
    """
    if dur is None:
        dur = _audio_dur(wav_path)

    cands = []
    m = _model()
    if m is not None:
        try:
            with _MODEL_LOCK:
                beats, downbeats = m(str(wav_path))
            beats = [float(b) for b in beats]
            downbeats = [float(d) for d in downbeats]
            if len(beats) >= 8:
                diffs = sorted(beats[i + 1] - beats[i] for i in range(len(beats) - 1))
                med = diffs[len(diffs) // 2]
                if 0.15 < med < 2.0:               # 明显不是拍就丢掉
                    cands.append({"beats": beats, "downbeats": downbeats,
                                  "bpm": 60.0 / med, "source": "beat_this"})
        except Exception as e:
            LOG.warning("beat_this 节拍跟踪失败：%s", e)

    info_lib = _librosa_track(wav_path, dur)
    if info_lib:
        cands.append(info_lib)

    if not cands:
        return None

    ot, _oenv = _onsets(wav_path)
    for c in cands:
        c["errMs"] = _grid_err(c["beats"], ot) if len(ot) else 9999.0
        c["cover"] = min(1.0, c["beats"][-1] / max(dur, 1e-6)) if dur > 1 else 1.0
        c["score"] = c["errMs"] + 600.0 * (1.0 - c["cover"])     # 没覆盖到的尾巴也算偏差
    cands.sort(key=lambda c: c["score"])
    # 两个候选是 2× 关系、分数又接近时，取拍点更密的那个：
    # 粗拍点永远能「解释」细拍点的音符，反过来不行。librosa 在慢速 3/4 上
    # 常把半小节当一拍（肖邦玛祖卡 94 vs 真值 189），光看平均偏差会误选它。
    if len(cands) > 1:
        a, b = cands[0], cands[1]
        ratio = a["bpm"] / max(b["bpm"], 1e-6)
        if (abs(ratio - 2.0) < 0.4 or abs(ratio - 0.5) < 0.12) and b["score"] <= a["score"] * 1.25:
            cands[0], cands[1] = b, a
    best = cands[0]
    for c in cands:
        LOG.info("候选 %s：平均偏差 %.0f ms，覆盖 %.0f%%，%d 拍，%.1f BPM",
                 c["source"], c["errMs"], 100 * c["cover"], len(c["beats"]), c["bpm"])
    LOG.info("采用 %s（%.0f ms，%d 拍，%.1f BPM）",
             best["source"], best["errMs"], len(best["beats"]), best["bpm"])

    # 选中的这套如果仍有漏拍（间隔突兀），补点后再交出去
    if best["source"] == "beat_this":
        best["beats"] = _repair(best["beats"], dur)
        if not best["downbeats"]:
            best["downbeats"] = best["beats"][::4]
    return {"beats": best["beats"], "downbeats": best["downbeats"],
            "bpm": best["bpm"], "source": best["source"],
            "errMs": best["errMs"], "oenv": _oenv}


def _meter_from(downbeats, beats, oenv=None, sr=22050, hop=256):
    """数强拍之间有几个拍，得到「每小节几拍」。

    以前取中位数：强拍漏检一个，中位数就被带偏整首。现在改众数投票，并且
    要求多数候选一致（一致率 < 0.5 说明强拍本身不可信，交回重音周期法）。
    6 拍的候选还要再分一次：6/8 是 3+3（第 4 个八分也带重音），3/4 数成
    两小节不会有这个次级重音 —— 看 oenv 在半小节处的高度决定 unit。
    """
    if len(downbeats) < 3 or len(beats) < 8:
        return 4, 4
    counts = []
    for i in range(len(downbeats) - 1):
        a, b = downbeats[i], downbeats[i + 1]
        n = sum(1 for t in beats if a - 1e-3 <= t < b - 1e-3)
        if 2 <= n <= 12:
            counts.append(n)
    if len(counts) < 2:
        return 4, 4
    tally = {}
    for n in counts:
        tally[n] = tally.get(n, 0) + 1
    n, hits = max(tally.items(), key=lambda kv: (kv[1], -kv[0]))
    agree = hits / float(len(counts))
    if agree < 0.5 or n not in (2, 3, 4, 6):
        return 4, 4
    if n == 6 and oenv is not None:
        v = []
        for t in beats:
            f = int(round(t * sr / hop))
            f = max(0, min(len(oenv) - 1, f))
            v.append(float(oenv[f]))
        v = np.asarray(v)
        p0 = min(range(len(beats)), key=lambda k: abs(beats[k] - downbeats[0])) % 6
        idx3 = np.arange(p0 + 3, len(v), 6)
        idxo = np.concatenate([np.arange(p0 + o, len(v), 6) for o in (1, 2, 4, 5)])
        if len(idx3) >= 3 and len(idxo) >= 6:
            if float(v[idx3].mean()) > 1.12 * float(np.median(v[idxo])):
                return 6, 8          # 3+3，写成 6/8
        return 3, 4                  # 没有次级重音，按 3/4 记
    return n, 4


def _quantize_once(raw, info, subdiv=4, force_meter=None):
    """把秒级原始音符吸附到拍网格（单次，按 info 里给的拍点）。

    返回 (notes, bpm, meter, tempos, grid)。notes 的 start/dur 单位是十六分音符，
    与前端、ABC、简谱渲染器的既有约定一致；第 0 格对齐到 0 秒（见下面 grid 的
    负时间裁剪），否则曲首弱起会让整首往后错几拍。
    """
    if not raw:
        return [], float(info.get("bpm") or 110.0), (4, 4), [], []

    beats = list(info["beats"])
    downbeats = [d for d in info.get("downbeats", []) if d <= beats[-1] + 0.05]
    bpm = float(info.get("bpm") or 110.0)
    bpm = max(20.0, min(300.0, bpm))

    # 拍号在「原始拍点」上判：加密后插入的中点没有起音，会把 P2 顶到最高，
    # 一旦在这里用加密网格判就必然判成 2 拍（克拉拉波兰舞曲实测 P2 1.60）。
    _dd0 = sorted(beats[i + 1] - beats[i] for i in range(len(beats) - 1))
    _med0 = _dd0[len(_dd0) // 2] if _dd0 else 0.5
    guess = None
    if not force_meter and len(raw) >= 40:
        guess = _meter_from_feats(raw, beats, _med0)

    beats, bpm, _pulse = _fix_pulse(beats, bpm)

    # 拍长中位数，用于向前/向后补齐拍点序列
    _dd = sorted(beats[i + 1] - beats[i] for i in range(len(beats) - 1))
    _med = _dd[len(_dd) // 2] if _dd else 0.5

    if force_meter:
        meter_n, meter_unit = int(force_meter[0]), int(force_meter[1])
    elif guess:
        meter_n, meter_unit = guess
    else:
        meter_n, meter_unit = _meter_from(downbeats, beats, oenv=info.get("oenv"))
    bar_units = max(4, int(round(meter_n * subdiv * 4.0 / meter_unit)))
    if not force_meter:
        LOG.info("拍号 %d/%d（网格 %d，脉冲%s）", meter_n, meter_unit, subdiv,
                 "加密" if _pulse else "原速")

    # 拍长中位数（上面已算过，这里沿用）
    diffs = _dd
    med = _med

    # 强拍相位：让「第一个真实强拍」落在小节线上（第 0 格 = 小节线）
    if downbeats:
        dbi = min(range(len(beats)), key=lambda k: abs(beats[k] - downbeats[0]))
        if _pulse:
            dbi -= dbi % 2                       # 加密后的偶数格才是真拍点
    else:
        dbi = 0
    head_k = (-dbi) % max(1, bar_units // subdiv)   # 向前补几拍相位才对得齐
    head = [beats[0] - med * (head_k - k) for k in range(head_k)] if head_k else []

    t_max = raw[-1]["e"] + 2.0
    tail = []
    t = beats[-1] + med
    while t < t_max:
        tail.append(t)
        t += med
    grid = head + beats + tail
    # 前置补齐只允许「少于一小节」：再多就是拍点跟踪把开头切坏了，宁可从头起算。
    if grid and len(grid) > 1:
        k = 0
        while k < len(grid) - 1 and grid[k + 1] < -0.001:
            k += 1
        if k >= max(1, meter_n):
            LOG.warning("曲首前置补了 %d 拍（超过一小节），从第一个真实拍点起算", k)
            grid = grid[k:]
            head_k = 0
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
    _res = []
    for j, f, v in beat_pos:
        d = local.get(j, phi)
        units.append(max(0, j * subdiv + int(round(v - d))))
        span = grid[j + 1] - grid[j] if j + 1 < len(grid) else 0.0
        if span > 0:
            _res.append(abs(v - d - round(v - d)) * span / subdiv)   # 吸附残差（秒）
    snap_err_ms = 1000.0 * float(np.mean(_res)) if _res else 9999.0
    # 只压「倒退」，不再强推「至少 +1 格」。
    # 以前写成 units[k] <= units[k-1] 就 +1，遇到 32 分音符密度的曲子（CPE 巴赫、
    # 舒伯特艺术歌曲这类一秒 13 个起音）时，同一格里挤进的簇会被逐个往后推，
    # 推挤还会一级级累积——实测整首被拉长 14%，最后 583 格超过网格总量（只有 547 格），
    # 谱面越到后面越对不上原曲。时间本身是单调的，取整只会相等不会倒退，
    # 相等就让它们落在同一格（谱面上就是一串和弦 / 一格装不下的快速音）。
    for k in range(1, len(units)):
        if units[k] < units[k - 1]:
            units[k] = units[k - 1]

    # 2.5) 三连音识别：一拍里正好三个起音，位置分别在拍头、1/3、2/3 上。
    #      先扣掉「整拍的相位偏移」——拍点跟踪常把拍挪到离拍头 1/4~1/3 拍的位置，
    #      不扣的话三连音会被整体平移，判据永远不成立。
    beat_of = [j for j, f, v in beat_pos]
    pos = [j * subdiv + v for j, f, v in beat_pos]     # 连续位置（未取整）
    if _TRIPDBG:
        print("[trip] grid[:6] %s  notes %d" % ([round(x, 3) for x in grid[:6]], len(raw)))
        for i in range(min(9, len(pos))):
            print("   c%-2d t=%.3f j=%d f=%.3f pos=%.2f"
                  % (i, clusters[i]["t"], beat_pos[i][0], beat_pos[i][1], pos[i]))

    # 先把几乎同时的起音并成一簇（低音与旋律同一瞬间常被分成两个事件）
    merged = []
    for i, p in enumerate(pos):
        if merged and p - pos[merged[-1][-1]] <= 0.25:
            merged[-1].append(i)
        else:
            merged.append([i])
    per_beat = {}
    for gi, grp in enumerate(merged):
        per_beat.setdefault(beat_of[grp[0]], []).append(gi)

    trip_of, trip_rank = {}, {}
    trip_base = {}          # 簇号 → 这一拍的拍头（十六分格），写谱时要靠它定位
    trip_band = {}          # 组号 → (低音高, 高音高)，只有这个音区里的音算三连音成员
    trip_id = 0
    cands = []      # [(beat, [簇号...])]
    spans = [grid[j + 1] - grid[j] for j in range(len(grid) - 1)]
    med_span = float(np.median(spans)) if spans else 0.0
    tmpl = (0.0, subdiv / 3.0, 2 * subdiv / 3.0)
    # 下面几条阈值原本是按「1 拍 = 4 格」写的，加密到 1/32 后必须按格数放大，
    # 否则 0.35 格从「1/10 拍」收紧成「1/20 拍」，正常的三连音一个也判不出来
    # （实测 CPE 巴赫 40 组三连音直接掉到 0）。
    f = subdiv / 4.0
    for bb in sorted(per_beat):
        gidx = per_beat[bb]
        # 三连音那一拍通常是 3 簇；低音和旋律撞在同一瞬间会并簇，带和弦时是 4 簇，
        # 所以放宽到 3–5 簇，再从里面挑最像 (0, 1/3, 2/3) 的三个（v0.13）。
        if not (3 <= len(gidx) <= 5):
            continue
        # 拍点局部不可信（这一拍比全曲中位拍长差太多）时不做判断，
        # 否则「拍被切错」会被误当成三连音。
        if med_span > 0 and bb < len(spans) and abs(spans[bb] / med_span - 1) > 0.25:
            continue
        vv = sorted((pos[merged[g][0]] - bb * subdiv, g) for g in gidx)
        if _TRIPDBG:
            print("[trip] beat %d 簇位置 %s" % (bb, [round(v[0], 2) for v in vv]))
        best = None
        for a in range(len(vv) - 2):
            for m1 in range(a + 1, len(vv) - 1):
                for m2 in range(m1 + 1, len(vv)):
                    t3 = (vv[a][0], vv[m1][0], vv[m2][0])
                    gap1, gap2 = t3[1] - t3[0], t3[2] - t3[1]
                    # 三等分：两段间隔都得接近 1/3 拍。这一条是防误判的主力 ——
                    # 十六分跑动间隔是 1/4 拍，八分是 1/2 拍，都过不去。
                    if (abs(gap1 - subdiv / 3.0) > 0.35 * f
                            or abs(gap2 - subdiv / 3.0) > 0.35 * f):
                        continue
                    # 三个音必须落在同一拍里：跨拍的那一组（1/3、2/3、下一拍头）
                    # 间隔也「等距」，不挡它就会把低音吃进三连音、整组错一格。
                    if t3[0] < -0.4 * f or t3[2] > subdiv - 0.3 * f:
                        continue
                    # 拍点跟踪常把整拍挪 1/4~1/3 拍，允许整组平移 d 再比残差
                    # （0.35 拍以内算「拍点抖了」，再大就当不是三连音）
                    d = float(np.median([t3[k] - tmpl[k] for k in range(3)]))
                    if abs(d) > 1.4 * f:
                        continue
                    err = sum(abs(t3[k] - tmpl[k] - d) for k in range(3))
                    if err <= 0.45 * f and (best is None or err < best[0]):
                        best = (err, [vv[a][1], vv[m1][1], vv[m2][1]])
        if best:
            # 组内按位置排序，pos 序号就是 1/3 拍的序号
            order = [merged[g][0] for g in best[1]]
            cands.append((bb, order))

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
            # 三连音归属的音区：拿三个簇里最高的那个音当参考，±12 半音以内才算
            # 成员。拍头常同时响一个低音（伴奏），它和旋律撞成一簇，不设音区闸门
            # 的话左手那记四分音符会被截成 8 tick，谱面上整拍塌掉。
            refs = [max(r["midi"] for r in clusters[i]["notes"]) for i in order]
            ref = float(np.median(refs))
            trip_band[trip_id] = (ref - 12.0, ref + 12.0)
            for rank, i in enumerate(order):
                trip_of[i] = trip_id
                trip_rank[i] = rank
                trip_base[i] = _b * subdiv      # 拍头（十六分格），三个音共用一个

    # 2.7) 装饰音：颤音 / 上波音 / 下波音 / 回音
    #      判据全部落在「真实的音高序列 + 真实的秒数」上，不信量化后的格子——
    #      装饰音本来就短到一格装不下，只看格子必然全糊成十六分。
    single = []                            # 单音簇：(簇号, 音高, 起点, 终点)
    for k, c in enumerate(clusters):
        if len(c["notes"]) == 1 and k not in trip_of:
            r = c["notes"][0]
            if (r["e"] - r["s"]) <= 0.30:
                single.append((k, r["midi"], r["s"], r["e"]))

    orn_head = {}      # 簇号 → 种类；被它吃掉的簇进 orn_skip
    orn_skip = set()

    def _adj(i, k):
        """第 i 个与第 i+k 个单音簇的簇号真的相邻（中间没被和弦切开）。"""
        return (i + k) < len(single) and single[i + k][0] == single[i][0] + k

    def _trill_len(i):
        """从第 i 个音起，两音交替（主-上-主-上…）连续多少个，附带检查间隔。"""
        p, q = single[i][1], single[i + 1][1]
        if q <= p or not (1 <= q - p <= 2):
            return 0
        run = 1
        while _adj(i, run):
            want = q if run % 2 else p
            if single[i + run][1] != want:
                break
            if single[i + run][2] - single[i + run - 1][2] > 0.14:
                break
            if single[i + run][3] - single[i][2] > 1.6:
                break
            run += 1
        return run

    i = 0
    while i < len(single):
        # —— 颤音：一对相邻音反复交替，至少 5 个音 ——
        run = _trill_len(i) if i + 1 < len(single) else 0
        # 5 个音是标准门槛；4 个音如果是「快得离谱」（总跨度 ≤ 0.30 s，
        # 约 13 次/秒以上）也算颤音 —— 这种速度不可能是正常的十六分跑动。
        # 以前一律要 5 个，短颤音（一两个来回就收）全被漏成普通音。
        if run >= 5 or (run == 4 and single[i + 3][2] - single[i][2] <= 0.30):
            orn_head[single[i][0]] = "trill"
            for d in range(1, run):
                orn_skip.add(single[i + d][0])
            i += run
            continue

        # —— 回音：高-主-低-主 四个音，总时长不超过 0.5 秒 ——
        if i + 3 < len(single) and _adj(i, 1) and _adj(i, 2) and _adj(i, 3):
            a1, p1, b1, p2 = (single[i][1], single[i + 1][1],
                              single[i + 2][1], single[i + 3][1])
            if ((a1 - p1) in (1, 2) and (p1 - b1) in (1, 2) and p2 == p1
                    and single[i + 3][3] - single[i][2] <= 0.50
                    and single[i + 3][2] - single[i][2] <= 0.42):
                orn_head[single[i + 1][0]] = "turn"
                orn_skip.update((single[i][0], single[i + 2][0], single[i + 3][0]))
                i += 4
                continue

        # —— 波音：主-邻音-主 三个音，总时长不超过 0.35 秒 ——
        if i + 2 < len(single) and _adj(i, 1) and _adj(i, 2):
            p1, q1, p2 = single[i][1], single[i + 1][1], single[i + 2][1]
            if (p2 == p1 and 1 <= abs(q1 - p1) <= 2
                    and single[i + 2][3] - single[i][2] <= 0.35
                    and single[i + 2][2] - single[i][2] <= 0.28):
                orn_head[single[i][0]] = "umordent" if q1 > p1 else "mordent"
                orn_skip.update((single[i + 1][0], single[i + 2][0]))
                i += 3
                continue
        i += 1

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
    grace_pend = []          # 待挂到下一个主音上的装饰音
    orn_tail = {}            # 装饰音头簇号 → 它最后一个音的簇号（时值补到这里）
    for j, (k0, _q) in enumerate(orn_head.items()):
        end = k0
        while (end + 1) < len(clusters) and (end + 1) in orn_skip:
            end += 1
        orn_tail[k0] = end
    for k, c in enumerate(clusters):
        u = units[k]
        bar_end = (u // bar_units + 1) * bar_units
        if k in orn_skip:
            continue

        # 装饰音（倚音/回音里的单音）：单个音、真实时值极短、且紧贴下一个起音。
        # 它不该占一个十六分格——占了话谱面上主音前会多出一个十六分休止，
        # 所以这里不生成音符，只记下音高，挂到下一个主音的 "gr" 上。
        if k in orn_head:
            kind = orn_head[k]
            tail = orn_tail.get(k, k)
            nxt = units[tail + 1] if tail + 1 < len(clusters) else None
            d = max(1, (nxt - u)) if nxt is not None else max(1, int(c["notes"][0]["dur"]))
            note = {"start": u, "dur": d, "midi": c["notes"][0]["midi"],
                    "vel": c["notes"][0].get("vel", 80), "orn": kind}
            if grace_pend:
                note["gr"] = list(grace_pend)
                grace_pend = []
            if (u, note["midi"]) not in seen:
                seen.add((u, note["midi"]))
                notes.append(note)
            continue

        if len(c["notes"]) == 1 and k not in trip_of:
            r0 = c["notes"][0]
            nxt = clusters[k + 1]["t"] if k + 1 < len(clusters) else None
            if ((r0["e"] - r0["s"]) <= 0.10 and nxt is not None
                    and (nxt - c["t"]) <= 0.13):
                grace_pend.append(r0["midi"])
                if len(grace_pend) > 3:
                    grace_pend.pop(0)
                continue

        for r in c["notes"]:
            j = max(0, min(bisect.bisect_right(grid, r["s"]) - 1, len(grid) - 2))
            span = grid[j + 1] - grid[j]
            d = int(round((r["e"] - r["s"]) / span * subdiv)) if span > 0 else 1
            d = max(1, d)
            lst = same_pitch[r["midi"]]
            p = bisect.bisect_right(lst, u)
            if p < len(lst):
                d = min(d, max(1, lst[p] - u))   # 同音高被再次弹响
            # 允许跨小节：以前在这里把长音截在小节线上，跨小节的持续音会变成
            # 「到小节线断掉、下一格重新起音」，试听听着就是一次多出来的弹奏。
            # 现在保留真实时长（最多 4 小节），简谱画延音弧、ABC 拆成 - 连起来。
            d = min(d, max(1, bar_units * 4))
            key = (u, r["midi"])
            if key in seen:
                continue
            seen.add(key)
            note = {"start": u, "dur": d, "midi": r["midi"], "vel": r.get("vel", 80)}
            if grace_pend:
                note["gr"] = list(grace_pend)
            if k in trip_of:
                _tid = trip_of[k]
                _lo, _hi = trip_band.get(_tid, (-999.0, 999.0))
                if not (_lo <= r["midi"] <= _hi):
                    notes.append(note)          # 伴奏低音：照原来的时值写，不进三连音
                    continue
                note["trip"] = _tid
                note["tpos"] = trip_rank[k]
                tb = trip_base.get(k, (u // subdiv) * subdiv)
                note["tb"] = tb
                # 三连音的音在 1/16 网格上没有整数格（一拍三分落在 8/9.33/10.67），
                # 直接把 start 留在取整后的格子（9/11/12）会让 ABC 和简谱逐音错位、
                # 时值也留着「到下一簇」的 9~11 格，压到下一拍上。这里统一改成
                # 拍内序号 tb+tpos、时值 1 格：显示与播放按顺序排，写谱再用 tb/tpos
                # 精确落 tick（MusicXML：tb×6 + tpos×8）。
                # 一格 = 1/subdiv 拍，三分之后每分 base 格、余数摊给最后几分：
                # subdiv=4 → 1/1/2 格，subdiv=8 → 3/3/2 格，三个音正好填满一拍。
                _b3, _r3 = subdiv // 3, subdiv - (subdiv // 3) * 3
                _rk = int(trip_rank[k])
                note["start"] = tb + _rk * _b3 + min(_rk, _r3)
                # 最后一分吃掉到拍尾剩下的格子，不然简谱会在三连音后面
                # 凭空多画一个休止「0」。
                note["dur"] = _b3 + (1 if _rk >= 3 - _r3 else 0)
            notes.append(note)
        grace_pend = []

    # grid 是拍点的真实秒数序列（含向前补齐与向后延长的部分）。
    # 单位 u（十六分格）对应 grid 的下标 u/subdiv，所以「格 → 秒」用 grid 做
    # 分段线性插值就是精确的；只给逐小节 BPM 会有约 2% 的累计误差。
    return (notes, bpm, (meter_n, meter_unit),
            _tempo_curve(beats, bpm, meter_n, meter_unit, dbi),
            [float(x) for x in grid], snap_err_ms)


def _odd32_ratio(raw, grid):
    """起音里有多少真的落在「十六分格之外」的三十二分位置上。

    吸附残差在这件事上不能用：演奏本身带 10~30 ms 的微时序（rubato、装饰音的
    抢拍），换更细的网格残差不降，一整首的"人味"把差别淹掉了 —— 实测 1/32 的
    残差反而更大。真正该问的是「这首里到底有没有 32 分音符」：把起音换算成
    32 分位置，离最近的「奇数 32 分点」（十六分格中间那半格）比离偶数点更近、
    而且贴得够紧（<0.3 格，120 BPM 下约 12 ms），就算它真的是 32 分。
    """
    if not grid or len(grid) < 3 or not raw:
        return 0.0, 0
    g = list(grid)
    tot = odd = 0
    for r in raw:
        s = float(r["s"])
        if s < g[0] or s > g[-1]:
            continue
        j = max(0, min(bisect.bisect_right(g, s) - 1, len(g) - 2))
        span = g[j + 1] - g[j]
        if span <= 0:
            continue
        p = j * 8.0 + (s - g[j]) / span * 8.0          # 32 分位置
        d_even = abs(p - round(p / 2.0) * 2.0)
        d_odd = abs(p - (round((p - 1.0) / 2.0) * 2.0 + 1.0))
        tot += 1
        if d_odd < d_even and d_odd < 0.30:
            odd += 1
    return (odd / float(tot) if tot else 0.0), tot


def quantize(raw, info, subdiv=4, refine=True):
    """量化入口：先按 1/16 格做，再看要不要加密到 1/32 格。

    v0.15.0：32 分音符密集的曲子（CPE 巴赫、舒伯特艺术歌曲、爵士织体）在
    1/16 格上被硬吸到十六分位置，谱面比实际演奏"钝"半格，试听也跟着顿。
    判据不是「残差变小」（那套会被演奏的微时序淹掉），而是直接数有多少起音
    落在十六分格之外的三十二分点上（见 _odd32_ratio）。占不到 8% 就留在 1/16：
    没有 32 分音符的曲子上强行加密，只会堆出成片的 32 分和双附点，很难看。
    """
    out = _quantize_auto(raw, info, subdiv)
    if not refine or subdiv >= 8:
        return tuple(out) + (subdiv,)
    try:
        if len(out) < 6 or not out[4]:
            return tuple(out) + (subdiv,)
        ratio, tot = _odd32_ratio(raw, out[4])
        # 双闸门：① 真的有三十二分内容 ② 换细网格不会把吸附搞坏
        #    （稀疏曲上 1/32 反而更差 —— 空拍多、插值边界多，残差会涨）
        if tot >= 120 and ratio >= 0.08:
            out2 = _quantize_auto(raw, info, subdiv * 2)
            if len(out2) >= 6 and out2[4]:
                e4 = float(out[5]) if len(out) > 5 else 9999.0
                e8 = float(out2[5]) if len(out2) > 5 else 9999.0
                if e8 <= e4 * 1.15 and len(out2[0]) >= len(out[0]) * 0.95:
                    LOG.info("网格加密 1/%d → 1/%d：奇数 32 分点 %.1f%%，残差 %.0f → %.0f ms",
                             4 * subdiv, 8 * subdiv, 100.0 * ratio, e4, e8)
                    return tuple(out2) + (subdiv * 2,)
                LOG.info("网格不加密：奇数 32 分点 %.1f%%，但残差 %.0f → %.0f ms 更差",
                         100.0 * ratio, e4, e8)
                return tuple(out) + (subdiv,)
        LOG.info("网格保持 1/%d：奇数 32 分点占 %.1f%%（%d 个音）",
                 4 * subdiv, 100.0 * ratio, tot)
    except Exception:
        traceback_log()
    return tuple(out) + (subdiv,)


def _quantize_auto(raw, info, subdiv=4):
    """按拍网格量化，并在「原拍长 / 拍长折半（速度×2）」之间选吸附更准的那个。

    节拍跟踪在慢速 3/4、玛祖卡、散板前奏这类曲子上常把半小节当成一拍，
    BPM 少一半：肖邦玛祖卡实测被记成 94 BPM（真值 189），十六分格从 80 ms
    变成 160 ms，一半的音摆不准，谱面听着也慢一倍、跟播也追不上。
    判据用「吸附残差」：把每个起音吸到最近十六分格的位移取平均（毫秒）。
    残差腰斩（<55%）才换成折半的拍长，避免把正常的慢板也翻倍。
    """
    out = _quantize_once(raw, info, subdiv)
    try:
        beats = list(info.get("beats") or [])
        if len(beats) < 8 or not out[4]:
            return out
        bpm0 = float(out[1])
        err0 = float(out[5]) if len(out) > 5 else 9999.0
        if bpm0 > 115.0 or err0 < 6.0:
            return out
        beats2 = []
        for i in range(len(beats) - 1):
            beats2.append(beats[i])
            beats2.append(0.5 * (beats[i] + beats[i + 1]))
        beats2.append(beats[-1])
        info2 = dict(info)
        info2["beats"] = beats2
        info2["bpm"] = min(300.0, bpm0 * 2.0)
        info2["oenv"] = None                # 包络是按旧拍点算的，别拿来投票
        out2 = _quantize_once(raw, info2, subdiv, force_meter=out[2])
        err2 = float(out2[5]) if len(out2) > 5 else 9999.0
        if err2 < err0 * 0.55 and len(out2[0]) >= len(out[0]) * 0.9:
            LOG.info("拍长折半：吸附残差 %.0f ms → %.0f ms，速度 %.0f → %.0f BPM",
                     err0, err2, bpm0, out2[1])
            return out2
    except Exception:
        traceback_log()
    return out


def traceback_log():
    import traceback
    LOG.warning("拍长校正失败，用原结果\n%s", traceback.format_exc())


def _tempo_curve(beats, bpm, meter_n, meter_unit, dbi=0):
    """逐小节的实际速度（每分钟四分音符数）。

    拍点是跟着演奏走的，所以小节时长本身就把 rubato 记下来了；把它换算成
    每小节 BPM，前端试听按这条曲线走，听感才和原曲的伸缩一致，而不是
    整首压成一个死数。偏差小于 2% 的归位到全局速度，免得上百个 0.3 BPM
    的抖动把曲线弄脏。
    """
    qpb = meter_n * 4.0 / meter_unit          # 每小节几个四分音符
    if qpb <= 0 or not beats:
        return []
    out = []
    i = 0
    while True:
        a = dbi + i * meter_n
        if a >= len(beats) - 1:
            break
        b = a + meter_n
        if b < len(beats):
            span = beats[b] - beats[a]
        else:                                  # 末小节拍点不够，按前面平均拍长外推
            avg = (beats[-1] - beats[0]) / max(1, len(beats) - 1)
            span = avg * meter_n
        out.append(60.0 * qpb / span if span > 0 else float(bpm))
        i += 1
    if len(out) >= 5:                          # 乐句级平滑：五点中值 + 三点加权均值
        # 三点中值只压单小节抖动，碰上「一整句渐慢」这种真走势时，
        # 每小节都在变、中值拿到的还是原值，曲线照样锯齿。
        # 先五点中值（把 ≤2 小节的毛刺整段抹平），再做一次 (1,2,1) 加权均值
        # （让台阶变斜坡），句内走平、句间过渡自然，真正的 rit./accel. 保留下来。
        sm = list(out)
        for k in range(2, len(out) - 2):
            sm[k] = float(np.median(out[k - 2:k + 3]))
        for k in range(1, len(out) - 1):
            sm[k] = (sm[k - 1] + 2.0 * sm[k] + sm[k + 1]) / 4.0
        out = sm
    elif len(out) >= 3:                        # 太短（1–4 小节）时退回三点中值
        sm = list(out)
        for k in range(1, len(out) - 1):
            sm[k] = float(np.median(out[k - 1:k + 2]))
        out = sm
    return [round(bpm if abs(x / bpm - 1) < 0.02 else max(20.0, min(300.0, x)), 1)
            for x in out]


def tempo_marks(tempos, bpm):
    """从速度曲线里挑出真正的 rit. / accel. 段落，返回 [{bar, kind, pct}]。

    谱面标这些记号的价值在于「演奏者看得出这里该慢/该快」，所以门槛不能低：
    连续 ≥3 小节单向变化、总幅度 ≥6%，才认。单小节的 ±2% 抖动是测量噪声，
    标上去整首谱都是记号，反而没人看。
    bar 是从 0 开始的小节号，pct 是相对全局速度的百分比变化（带符号）。
    """
    if not tempos or bpm <= 0:
        return []
    n = len(tempos)
    if n < 3:
        return []
    marks = []
    i = 0
    while i < n - 2:
        j = i + 1
        up = tempos[j] > tempos[i]
        while j < n and ((tempos[j] > tempos[j - 1]) if up else (tempos[j] < tempos[j - 1])):
            j += 1
        run = j - i                                   # 参与单向变化的点数
        if run >= 3:
            pct = 100.0 * (tempos[j - 1] / bpm - 1.0)
            if abs(pct) >= 6.0:
                marks.append({"bar": i, "kind": "accel" if up else "rit",
                              "pct": round(pct, 1)})
                i = j
                continue
        i += 1
    return marks
