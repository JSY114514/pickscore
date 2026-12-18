# -*- coding: utf-8 -*-
"""v0.21.0 多轮实测：22 个测试 MIDI × 3 种左右手模式 → /api/rebuild → 简谱五项碰撞。"""
import json
import pathlib
import re
import subprocess
import sys

import requests

TMP = pathlib.Path(r"D:\拾谱\server\tmp")
SARGS = TMP / "_midi2notes.js"
API = "http://127.0.0.1:8000/api/rebuild"

src = (TMP / "_batch_collide.py").read_text(encoding="utf-8")
i = src.index("DW, DUP"); j = src.index("def run_one")
ns = {"re": re}
exec(src[i:j], ns)
check = ns["check"]

files = sorted((TMP / "midi_test").glob("*.mid")) + sorted((TMP / "midi_bad").glob("*.mid"))
print("待测 %d 个文件 × 3 模式\n" % len(files))
tot = {h: [0, 0, 0, 0, 0] for h in ("both", "right", "left")}
fails = []
n_ok = 0
for f in files:
    r = subprocess.run(["node", str(SARGS), str(f), "4"], capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        print("%-22s 跳过（解析失败）" % f.name)
        continue
    data = json.loads(r.stdout)
    line = []
    for h in ("both", "right", "left"):
        body = {"notes": data["notes"], "bpm": data["bpm"], "keyName": data["keyName"],
                "keyFifths": data["keyFifths"], "timeSig": data["timeSig"], "title": f.stem,
                "pedals": [], "chords": [], "gridTimes": [], "gridSubdiv": data["sub"],
                "tempoMarks": {}, "hand": h}
        resp = requests.post(API, json=body, timeout=300)
        if resp.status_code != 200:
            fails.append((f.name, h, "HTTP %d" % resp.status_code))
            line.append("%s:HTTP%d" % (h, resp.status_code))
            continue
        svg = resp.json().get("jianpuSvg") or ""
        n1, n2, n3, n4, n5, det = check(svg)
        for k, v in enumerate((n1, n2, n3, n4, n5)):
            tot[h][k] += v
        s = n1 + n2 + n3 + n4 + n5
        if s:
            fails.append((f.name, h, det[:2]))
            line.append("%s:%d" % (h, s))
        else:
            n_ok += 1
    print("%-22s %s" % (f.name, " ".join(line) if line else "both/right/left ✓"))
print("\n各模式汇总：")
for h in ("both", "right", "left"):
    print("  %-6s ①%d ②%d ③%d ④%d ⑤%d" % (h, *tot[h]))
print("通过格 %d，失败 %d" % (n_ok, len(fails)))
for x in fails[:10]:
    print("  FAIL", x)
sys.exit(0 if not fails else 1)