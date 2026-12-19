# -*- coding: utf-8 -*-
"""v0.25.0：把曲谱库里 4 条旧记录里存着的 jianpuSvg 用新版专业简谱重新渲染一遍。
只改 result.jianpuSvg（渲染缓存），其它字段原样写回；updatedAt 不改。"""
import glob
import json
import sys

sys.path.insert(0, r"D:\拾谱\server")
import jianpu as JI

for fp in sorted(glob.glob(r"D:\拾谱\server\scores\*.json")):
    with open(fp, encoding="utf-8") as f:
        d = json.load(f)
    r = d.get("result") or {}
    notes = r.get("notes")
    if not notes:
        print("skip(no notes)", fp)
        continue
    ts = d.get("timeSig") or {"beats": 4, "unit": 4}
    time_sig = (ts.get("beats", 4), ts.get("unit", 4))
    svg = JI.render_jianpu(
        notes,
        bpm=float(d.get("bpm") or 120),
        key_name=d.get("keyName") or "C",
        time_sig=time_sig,
        width=1120,
        title=d.get("title") or "",
        sub=r.get("gridSubdiv") or 4,
        chords=r.get("chords") or {},
        tempo_marks=r.get("tempoMarks") or {},
        hand=r.get("hand") or "both",
    )
    old = len(r.get("jianpuSvg") or "")
    r["jianpuSvg"] = svg
    d["result"] = r
    with open(fp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    print(d["id"], d["title"][:24], "svg", old, "->", len(svg))
print("done")