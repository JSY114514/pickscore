# -*- coding: utf-8 -*-
"""接口层验 leftHand：/api/rebuild 与 /api/jianpu-print 都要认。"""
import json
import re

import requests

API = "http://127.0.0.1:8000"
notes = json.load(open(r"D:\拾谱\server\tmp\midi_bad\user_notes8.json", encoding="utf-8"))
base = {"notes": notes, "bpm": 100, "keyName": "Eb", "keyFifths": -3,
        "timeSig": {"beats": 4, "unit": 4}, "title": "左手开关", "gridSubdiv": 8,
        "gridTimes": [], "autoSave": False}
FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)


r1 = requests.post(API + "/api/rebuild", json=dict(base, leftHand=True), timeout=300)
s1 = r1.json().get("jianpuSvg") or ""
r2 = requests.post(API + "/api/rebuild", json=dict(base, leftHand=False), timeout=300)
s2 = r2.json().get("jianpuSvg") or ""
ck("两个都 200", r1.status_code == 200 and r2.status_code == 200,
   "%d / %d" % (r1.status_code, r2.status_code))
ck("只右手更短", len(s2) < len(s1), "%d -> %d（%.0f%%）" % (len(s1), len(s2), 100.0 * len(s2) / max(1, len(s1))))
ck("只右手的休止 0 少一半以上", s2.count(">0<") * 2 < s1.count(">0<"),
   "%d -> %d" % (s1.count(">0<"), s2.count(">0<")))
ck("只右手没有大括号", s2.count("stroke-width=\"2\"") == 0,
   "大括号组 %d -> %d" % (s1.count('stroke-width="2"'), s2.count('stroke-width="2"')))

p1 = requests.post(API + "/api/jianpu-print", json=dict(base, leftHand=True), timeout=300)
p2 = requests.post(API + "/api/jianpu-print", json=dict(base, leftHand=False), timeout=300)
ck("打印两版都 200", p1.status_code == 200 and p2.status_code == 200,
   "%d / %d" % (p1.status_code, p2.status_code))
ck("打印只右手更短", len(p2.text) < len(p1.text),
   "%d -> %d" % (len(p1.text), len(p2.text)))
ck("打印只右手也分页", p2.text.count('class="page"') >= 1,
   "页数 %d" % p2.text.count('class="page"'))

print("FAIL %d 项" % len(FAIL))
if FAIL:
    raise SystemExit(1)