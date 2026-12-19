# -*- coding: utf-8 -*-
"""把曲谱库条目的简谱 SVG 导出成可截图的 HTML（调试视觉用）。"""
import json, re, sys, pathlib

OUT = pathlib.Path(r"D:\拾谱\server\tmp")
for sid in sys.argv[1:]:
    d = json.loads(pathlib.Path(rf"D:\拾谱\server\scores\{sid}.json").read_text(encoding="utf-8"))
    r = d["result"]
    svg = r["jianpuSvg"]
    m = re.search(r'width="(\d+)" height="(\d+)"', svg)
    print(sid, m.groups() if m else None, len(svg), "notes", len(r.get("notes") or []))
    html = ('<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff">'
            + svg + "</body>")
    (OUT / f"_jp_{sid[-6:]}.html").write_text(html, encoding="utf-8")
    # 重排一份当前代码的最新渲染（库里存的可能是旧版渲染）
    sys.path.insert(0, r"D:\拾谱\server")
    import jianpu
    ts = r.get("timeSig") or {"beats": 4, "unit": 4}
    svg2 = jianpu.render_jianpu(r["notes"], bpm=r.get("bpm", 100), key_name=r.get("keyName", "C"),
                                time_sig=(ts["beats"], ts["unit"]), width=1120,
                                title=d.get("title", ""), chords=r.get("chords"),
                                tempo_marks=r.get("tempoMarks") or {}, hand=r.get("hand") or "both", sub=4)
    m2 = re.search(r'width="(\d+)" height="(\d+)"', svg2)
    print("  fresh", m2.groups() if m2 else None, len(svg2))
    html2 = ('<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff">'
             + svg2 + "</body>")
    (OUT / f"_jpnew_{sid[-6:]}.html").write_text(html2, encoding="utf-8")