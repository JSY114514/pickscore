# -*- coding: utf-8 -*-
"""在线改谱一致性：改一个音以后，ABC / 简谱 / MusicXML 三处必须同时变，
而且 MusicXML 里的音高要和返回的 notes 一一对上（不能只改谱面不改印刷稿）。"""
import io
import json
import re
import sys
import xml.etree.ElementTree as ET

import requests

API = "http://127.0.0.1:8000"
FAIL = []

STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)


def xml_pitches(xml_text):
    """把 MusicXML 里所有 <pitch> 转成 MIDI 号。"""
    out = []
    if not xml_text:
        return out
    try:
        root = ET.fromstring(xml_text)
    except Exception:
        return out
    for p in root.iter("pitch"):
        st = p.findtext("step")
        al = p.findtext("alter") or "0"
        oc = p.findtext("octave")
        if st not in STEP or oc is None:
            continue
        out.append(12 * (int(oc) + 1) + STEP[st] + int(float(al)))
    return out


d = json.load(io.open(r"D:\拾谱\server\tmp\_q44.json", encoding="utf-8"))
notes = [{"start": n["start"], "dur": n["dur"], "midi": n["midi"], "vel": n.get("vel", 80)}
         for n in d["notes"]]

base = {
    "notes": notes,
    "bpm": d.get("bpm", 100),
    "keyName": d.get("keyName", "C"),
    "keyFifths": d.get("keyFifths", 0),
    "timeSig": d.get("timeSig", {"beats": 4, "unit": 4}),
    "title": "改谱一致性",
    "gridSubdiv": d.get("sub", 4),
    "gridTimes": [],
}

r0 = requests.post(API + "/api/rebuild", json=base, timeout=180)
ck("原稿 rebuild 200", r0.status_code == 200)
j0 = r0.json()
sid = j0.get("scoreId")

p0 = sorted(xml_pitches(j0.get("musicxml")))
n0 = sorted(n["midi"] for n in notes)
ck("原稿 MusicXML 音高数与 notes 一致", len(p0) == len(n0), "%d vs %d" % (len(p0), len(n0)))
ck("原稿 MusicXML 音高集合一致", p0 == n0,
   "" if p0 == n0 else "差异 %d 个" % len(set(p0) ^ set(n0)))

# 改第 3 个音，升 2 个半音
edited = json.loads(json.dumps(notes))
idx = 2
edited[idx]["midi"] += 2
body2 = dict(base)
body2["notes"] = edited
body2["scoreId"] = sid

r1 = requests.post(API + "/api/rebuild", json=body2, timeout=180)
ck("改音 rebuild 200", r1.status_code == 200)
j1 = r1.json()

p1 = sorted(xml_pitches(j1.get("musicxml")))
n1 = sorted(n["midi"] for n in edited)
ck("改后 MusicXML 音高数与 notes 一致", len(p1) == len(n1), "%d vs %d" % (len(p1), len(n1)))
ck("改后 MusicXML 音高集合一致", p1 == n1,
   "" if p1 == n1 else "差异 %d 个" % len(set(p1) ^ len(set(n1) and set(p1))))

ck("改后 ABC 与原稿不同", j1.get("abc") != j0.get("abc"))
ck("改后简谱与原稿不同", j1.get("jianpuSvg") != j0.get("jianpuSvg"))
ck("改后 notes 回传的是新音高", j1["notes"][idx]["midi"] == notes[idx]["midi"] + 2,
   str(j1["notes"][idx]["midi"]))

# 简谱里数字总数：改音不改时值，数字个数应该完全一样
def digits(svg):
    return len(re.findall(r'<text[^>]*>([1-7])</text>', svg or ""))

d0, d1 = digits(j0.get("jianpuSvg")), digits(j1.get("jianpuSvg"))
ck("简谱数字个数不变（只改音高不改时值）", d0 == d1, "%d vs %d" % (d0, d1))

# ABC 里那个音确实换了字母
ck("ABC 长度变化合理（只动一个音）",
   abs(len(j1.get("abc") or "") - len(j0.get("abc") or "")) <= 2,
   "%d -> %d" % (len(j0.get("abc") or ""), len(j1.get("abc") or "")))

if sid:
    requests.delete(API + "/api/scores/" + sid, timeout=20)

print("")
print("FAIL %d 项" % len(FAIL))
if FAIL:
    print("失败项: " + ", ".join(FAIL))
    sys.exit(1)