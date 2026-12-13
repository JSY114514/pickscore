import sys, time, json, pathlib
sys.path.insert(0, ".")
import main
t = time.time()
r = main.transcribe(pathlib.Path("tmp/bf/clean_60_60.wav"), title="月光三 60s", engine="auto", separate=0)
print("elapsed", round(time.time()-t,1))
for k in ("engine","quantizer","bpm","keyName","timeSig","totalUnits","pedalCount","sections","elapsed"):
    print(k, r.get(k))
print("notes", len(r["notes"]), "abc bytes", len(r["abc"]), "xml", (r.get("musicxml") or "")[:40], "jianpu", bool(r.get("jianpuSvg")))
pathlib.Path("tmp/smoke2_jianpu.svg").write_text(r["jianpuSvg"] or "", encoding="utf-8")
pathlib.Path("tmp/smoke2.xml").write_text(r.get("musicxml") or "", encoding="utf-8")
print("bars", r["totalUnits"]/ (r["timeSig"]["beats"]*4))
