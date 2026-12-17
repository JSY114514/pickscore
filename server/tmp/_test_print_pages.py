# -*- coding: utf-8 -*-
"""A4 分页打印专项：调 /api/jianpu-print，检查每页内容是否装得下 page_height。

历史坑：line_h 一改，分页就可能某页溢出。这里按页算「最后一行底部 y」，
和 page_height 比，超了就报出来。
"""
import io
import json
import pathlib
import re
import sys

import requests

TMP = pathlib.Path(r"D:\拾谱\server\tmp")
notes = json.loads((TMP / "midi_bad" / "user_notes8.json").read_text(encoding="utf-8"))
key = json.loads((TMP / "midi_bad" / "user_key.json").read_text(encoding="utf-8"))

CASES = [
    ("用户那份 Eb/8格", notes, "Eb", 8, 133),
]
# 再加几个稀疏样本，确认多页不会串
for name, sub, bpm in (("waltz_34_D", 4, 120), ("sixteenth_44", 4, 100)):
    p = TMP / "midi_test" / (name + ".mid")
    if p.exists():
        r = __import__("subprocess").run(
            ["node", str(TMP / "_midi2notes.js"), str(p), str(sub)],
            capture_output=True, text=True, encoding="utf-8")
        if r.returncode == 0:
            d = json.loads(r.stdout)
            CASES.append((name, d["notes"], d["keyName"], sub, bpm))

for label, ns, kn, sub, bpm in CASES:
    body = {"notes": ns, "bpm": bpm, "keyName": kn,
            "timeSig": {"beats": 4, "unit": 4}, "title": label,
            "gridSubdiv": sub, "chords": [], "tempoMarks": {}}
    r = requests.post("http://127.0.0.1:8000/api/jianpu-print", json=body, timeout=300)
    if r.status_code != 200:
        print("%-16s ✗ HTTP %d %s" % (label, r.status_code, r.text[:120]))
        continue
    html = r.text or ""
    svgs = re.findall(r'<svg[^>]*height="([\d.]+)"[^>]*>(.*?)</svg>', html, re.S)
    print("=== %s：%d 页" % (label, len(svgs)))
    bad = 0
    for pi, (h, body_svg) in enumerate(svgs):
        h = float(h)
        ys = [float(y) for y in
              re.findall(r'<text x="-?[\d.]+" y="(-?[\d.]+)" font-size="20"', body_svg)]
        ys += [float(y) for y in re.findall(r'cy="(-?[\d.]+)"', body_svg)]
        ys += [float(y) for y in re.findall(r'y2="(-?[\d.]+)"', body_svg)]
        if not ys:
            continue
        bottom = max(ys)
        over = bottom - (h - 10)
        flag = "✓" if over <= 0 else "✗ 溢出 %.0fpx" % over
        if over > 0:
            bad += 1
        print("   第 %d 页 高 %.0f  内容最低 y=%.0f  %s" % (pi + 1, h, bottom, flag))
    print("   结论:", "全部装得下" if bad == 0 else "%d 页溢出" % bad)
    (TMP / "midi_png" / ("print_%s.html" % label.replace("/", "_"))).write_text(html, encoding="utf-8")
print("\n打印 HTML 已存 tmp\\midi_png\\print_*.html")