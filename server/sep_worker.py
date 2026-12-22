# -*- coding: utf-8 -*-
"""v0.40.1：声部分离子进程（Demucs 6-stem / UVR 2-stem）。

单独放一个进程跑，是为了「取消」能真正立刻停：Demucs 的 apply_model 和 UVR 的
separate 都是一次性的长调用，线程里没法打断；父进程（main.py）轮询取消标记，
用户一点取消就 kill 掉这个子进程，槽位立刻归还。

用法（main.py 内部调用，不对外）：
  python sep_worker.py piano  <wav> <outdir>
  python sep_worker.py vocals <wav> <outdir>
成功时最后一行输出：__RESULT__ <输出文件绝对路径>
"""
import json
import pathlib
import sys
import urllib.request

BASE_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))
import config as CFGMOD  # noqa: E402

CFG = CFGMOD.CFG
SEP_MODEL = CFG["sep_model"]
DEMUCS_MODEL = CFG["demucs_model"]

UVR_MANIFEST_URL = ("https://raw.githubusercontent.com/TRvlvr/application_data/"
                    "main/filelists/download_checks.json")
UVR_MIRROR = "https://ghfast.top/"


def _ensure_uvr_manifest(models: pathlib.Path) -> None:
    manifest = models / "download_checks.json"
    if manifest.is_file() and manifest.stat().st_size > 1024:
        return
    for url in (UVR_MIRROR + UVR_MANIFEST_URL, UVR_MANIFEST_URL):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                data = r.read()
            json.loads(data.decode("utf-8"))
            manifest.write_bytes(data)
            print("已补齐 UVR 模型清单 %d 字节" % len(data), file=sys.stderr)
            return
        except Exception as e:
            print("UVR 清单获取失败 %s: %s" % (url.split("/")[2], e), file=sys.stderr)
    raise RuntimeError("拿不到 UVR 模型清单（download_checks.json），"
                       "人声分离无法启动；请检查网络或手动把清单放到 "
                       f"{manifest}")


def separate_instrumental(wav_path: pathlib.Path, outdir: pathlib.Path) -> pathlib.Path:
    from audio_separator.separator import Separator

    models = BASE_DIR / "models" / "uvr"
    models.mkdir(parents=True, exist_ok=True)
    _ensure_uvr_manifest(models)
    sep = Separator(model_file_dir=str(models), output_dir=str(outdir),
                    output_single_stem="Instrumental", sample_rate=44100)
    sep.load_model(model_filename=SEP_MODEL)
    out_files = sep.separate(str(wav_path))
    for f in out_files:
        p = pathlib.Path(f)
        if not p.is_absolute():
            p = outdir / p.name
        if "Instrumental" in p.name:
            return p
    if not out_files:
        raise RuntimeError("人声分离没有输出")
    p = pathlib.Path(out_files[0])
    return p if p.is_absolute() else outdir / p.name


def separate_piano(wav_path: pathlib.Path, outdir: pathlib.Path) -> pathlib.Path:
    import torch
    import numpy as np
    from demucs.apply import apply_model
    from demucs.pretrained import get_model
    import soundfile as sf
    import soxr

    # v0.47.0：分离子进程沿用主进程按硬件规划的线程数，避免 Demucs 自己开满所有核
    try:
        torch.set_num_threads(max(1, int(CFG.get("threads") or 1)))
    except Exception:
        pass
    model = get_model(DEMUCS_MODEL)
    model.eval()
    audio, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    if sr != model.samplerate:
        audio = soxr.resample(audio, sr, model.samplerate)
    wav = torch.from_numpy(audio.T)
    ref = wav.mean(0)
    wav = (wav - ref.mean()) / (ref.std() + 1e-8)
    with torch.no_grad():
        stems = apply_model(model, wav[None], shifts=CFG["demucs_shifts"], split=True,
                            progress=False)[0]
    stems = stems * ref.std() + ref.mean()
    idx = model.sources.index("piano")
    piano = stems[idx].numpy().T
    out = outdir / "piano_stem.wav"
    sf.write(str(out), piano, model.samplerate)
    return out


def main():
    if len(sys.argv) < 4:
        raise SystemExit("用法: sep_worker.py <piano|vocals> <wav> <outdir>")
    mode = sys.argv[1].strip().lower()
    wav = pathlib.Path(sys.argv[2])
    outdir = pathlib.Path(sys.argv[3])
    if mode == "piano":
        out = separate_piano(wav, outdir)
    elif mode in ("vocals", "instrumental"):
        out = separate_instrumental(wav, outdir)
    else:
        raise SystemExit("未知分离模式: " + mode)
    print("__RESULT__ " + str(pathlib.Path(out).resolve()))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("ERROR: %s: %s" % (type(e).__name__, e), file=sys.stderr)
        sys.exit(1)