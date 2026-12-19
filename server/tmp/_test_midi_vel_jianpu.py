# -*- coding: utf-8 -*-
"""验证：MIDI 转出的 notes（带 vel）走 /api/rebuild —— 力度去了哪里。

v0.25.0 起虫虫钢琴式版面的简谱不再印 p/mp/mf/f（整页重复、压字），
力度改由 MusicXML 的 <dynamics> 承载（试听也按 vel 音量）。
旧版这里断言「简谱里出现力度记号」，是 v0.25.0 之前的口径，已随规格改写：
  ① 简谱 SVG 里不得再出现力度字；
  ② notes 的 vel 原样保留（前弱后强 40 → 110）；
  ③ MusicXML 里有 <dynamics>，强弱两端分别是 p / f 系。
"""
import json
import pathlib
import re

import requests

BASE = "http://127.0.0.1:8000"
d = json.loads(pathlib.Path(r"D:\拾谱\server\tmp\midi_bad\vel_dyn_notes.json").read_text(encoding="utf-8"))
notes, sub = d["notes"], d["sub"]

payload = {
    "notes": notes,
    "bpm": 100,
    "keyName": "C",
    "keyFifths": 0,
    "timeSig": {"beats": 4, "unit": 4},
    "title": "vel_dyn",
    "pedals": [],
    "musicxml": True,
    "gridSubdiv": sub,
}

r = requests.post(f"{BASE}/api/rebuild", json=payload, timeout=120)
print("HTTP", r.status_code)
j = r.json()
svg = j.get("jianpuSvg") or ""
xml = j.get("musicxml") or ""
print("简谱 SVG 长度", len(svg), " MusicXML 长度", len(xml))

mks = re.findall(r">(pp|mp|mf|f|p)<", svg)
print("简谱力度记号:", mks)

out = pathlib.Path(r"D:\拾谱\server\tmp\midi_png\vel_dyn_jianpu.svg")
out.write_text(svg, encoding="utf-8")
print("已写", out, out.stat().st_size, "字节")

vels = sorted(set(int(n.get("vel", 0)) for n in (j.get("notes") or notes)))
dyns = re.findall(r"<dynamics>\s*<(\w+)", xml)
print("vel 取值:", vels, " MusicXML dynamics:", dyns)

ok_svg = len(mks) == 0
ok_vel = bool(vels) and min(vels) <= 45 and max(vels) >= 100
ok_xml = len(dyns) >= 2 and any(x in ("p", "pp") for x in dyns) and any(x in ("f", "ff", "mf") for x in dyns)
ok = ok_svg and ok_vel and ok_xml
print()
print("  %s 简谱不印力度字（v0.25.0 版面规格）" % ("OK " if ok_svg else "FAIL"))
print("  %s notes 的 vel 保留前弱后强" % ("OK " if ok_vel else "FAIL"))
print("  %s MusicXML 带 <dynamics> 强弱两端" % ("OK " if ok_xml else "FAIL"))
print("结论:", "通过" if ok else "失败")
raise SystemExit(0 if ok else 1)