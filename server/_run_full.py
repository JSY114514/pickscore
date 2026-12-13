import sys, time, pathlib, json
sys.path.insert(0, ".")
import main
t = time.time()
r = main.transcribe(pathlib.Path("tmp/moonlight3.wav"), title="贝多芬 月光奏鸣曲 第三乐章", engine="auto", separate=0)
print("elapsed", round(time.time()-t,1), flush=True)
print("quantizer", r["quantizer"], "bpm", r["bpm"], "key", r["keyName"], "ts", r["timeSig"], "notes", len(r["notes"]), "pedals", r["pedalCount"], flush=True)
pathlib.Path("tmp/full_jianpu.svg").write_text(r["jianpuSvg"] or "", encoding="utf-8")
pathlib.Path("tmp/full.xml").write_text(r.get("musicxml") or "", encoding="utf-8")
pathlib.Path("tmp/full.abc").write_text(r["abc"], encoding="utf-8")
json.dump(r["notes"], open("tmp/full_notes.json","w"))
print("saved", flush=True)
