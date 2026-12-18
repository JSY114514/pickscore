# -*- coding: utf-8 -*-
"""v0.21.0 左右手分谱：接口层三模式（both/right/left）+ 兼容 + 一致性。"""
import json
import re
import sys

import requests

sys.path.insert(0, r"D:\拾谱\server")
import hands as HM  # noqa: E402

API = "http://127.0.0.1:8000"
notes = json.load(open(r"D:\拾谱\server\tmp\midi_bad\user_notes8.json", encoding="utf-8"))
base = {"notes": notes, "bpm": 100, "keyName": "Eb", "keyFifths": -3,
        "timeSig": {"beats": 4, "unit": 4}, "title": "分谱测试", "gridSubdiv": 8,
        "gridTimes": [], "autoSave": False}
FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)


def bar_ticks(xml):
    """统计每个 <measure> 的时值（不含 backup / 倚音 / 和弦走 <chord/> 的复用走时）。"""
    out = []
    for m in re.finditer(r"<measure\b.*?</measure>", xml, re.S):
        blk = m.group(0)
        tot = 0
        for n in re.finditer(r"<note\b[^>]*>(.*?)</note>", blk, re.S):
            inner = n.group(1)
            if "<grace" in inner or "<chord" in inner:
                continue
            d = re.search(r"<duration>(\d+)</duration>", inner)
            if d:
                tot += int(d.group(1))
        out.append(tot)
    return out


R = {}
for h in ("both", "right", "left"):
    r = requests.post(API + "/api/rebuild", json=dict(base, hand=h), timeout=300)
    R[h] = r.json() if r.status_code == 200 else {}
    ck("rebuild %s 200" % h, r.status_code == 200, str(r.status_code))
    ck("rebuild %s 回传 hand" % h, R[h].get("hand") == h, str(R[h].get("hand")))

hm_notes = HM.split_hands(notes)
n_right = sum(1 for x in hm_notes if x == 1)
n_left = sum(1 for x in hm_notes if x == 2)
print("  hands: right=%d left=%d total=%d" % (n_right, n_left, len(notes)))

svg = {h: R[h].get("jianpuSvg") or "" for h in R}
abc = {h: R[h].get("abc") or "" for h in R}
xml = {h: R[h].get("musicxml") or "" for h in R}
ck("both 是双声部", "V:2" in abc["both"] and "V:2" not in abc["right"] and "V:2" not in abc["left"])
ck("right 单高音谱号", "V:1 clef=treble" in abc["right"] and "clef=bass" not in abc["right"])
ck("left 单低音谱号", "V:1 clef=bass" in abc["left"] and "clef=treble" not in abc["left"])
ck("right T 带右手分谱", "右手分谱" in abc["right"].split("\n")[1])
ck("left T 带左手分谱", "左手分谱" in abc["left"].split("\n")[1])
ck("right 简谱标题带右手分谱", "右手分谱" in svg["right"])
ck("left 简谱标题带左手分谱", "左手分谱" in svg["left"])
ck("both 简谱标题不带分谱后缀", "右手分谱" not in svg["both"] and "左手分谱" not in svg["both"])
for h in ("right", "left"):
    ck("简谱 %s 比 both 短" % h, len(svg[h]) < len(svg["both"]),
       "%d vs %d (%.1f%%)" % (len(svg[h]), len(svg["both"]), 100.0 * len(svg[h]) / len(svg["both"])))
    ck("简谱 %s 无大括号" % h, svg[h].count('stroke-width="2"') == 0,
       str(svg[h].count('stroke-width="2"')))
ck("right+left 简谱字节和≈both", 0.75 < (len(svg["right"]) + len(svg["left"])) / len(svg["both"]) < 1.25,
   "%.2f" % ((len(svg["right"]) + len(svg["left"])) / len(svg["both"])))

# abcMap tokens：right 只能包含右手音，left 只能包含左手音，both 两者都含
SETS = {"both": set(range(len(notes))),
        "right": {i for i, h in enumerate(hm_notes) if h == 1},
        "left": {i for i, h in enumerate(hm_notes) if h == 2}}
for h in ("both", "right", "left"):
    toks = (R[h].get("abcMap") or {}).get("tokens") or []
    vs = set(t.get("v") for t in toks)
    idx = set()
    for t in toks:
        idx.update(t.get("n") or [])
    ck("abcMap %s 声部集合" % h, (vs == {1, 2} if h == "both" else vs == {1}), str(vs))
    ck("abcMap %s 只含本手音" % h, idx <= SETS[h], "越界 %d" % len(idx - SETS[h]))
    ck("abcMap %s 覆盖本手音" % h, idx == SETS[h],
       "覆盖 %d / 应 %d" % (len(idx), len(SETS[h])))

# MusicXML：单谱表 / 双谱表 / 小节时值
ck("xml both 双谱表", "<staves>2</staves>" in xml["both"] and "<staves>2</staves>" not in xml["right"] and "<staves>2</staves>" not in xml["left"])
ck("xml right 高音谱号", "<sign>G</sign>" in xml["right"])
ck("xml left 低音谱号", "<sign>F</sign>" in xml["left"])
for h in ("both", "right", "left"):
    bt = bar_ticks(xml[h])
    exp = 192 if h == "both" else 96
    bad = [(i + 1, t) for i, t in enumerate(bt) if t != exp]
    ck("xml %s 小节收支 %d tick" % (h, exp), len(bad) == 0, "bars=%d bad=%s" % (len(bt), bad[:6]))

# 老字段兼容：leftHand=False == right
r0 = requests.post(API + "/api/rebuild", json=dict(base, leftHand=False), timeout=300).json()
ck("leftHand=False 等价 right", r0.get("hand") == "right" and len(r0.get("jianpuSvg") or "") == len(svg["right"]),
   "hand=%s svg=%d" % (r0.get("hand"), len(r0.get("jianpuSvg") or "")))
r0b = requests.post(API + "/api/rebuild", json=dict(base, hand="left", leftHand=True), timeout=300).json()
ck("hand=left 优先于 leftHand=True", r0b.get("hand") == "left")
r0c = requests.post(API + "/api/rebuild", json=dict(base), timeout=300).json()
ck("不传 hand 默认 both", r0c.get("hand") == "both")

# 打印接口三模式
for h in ("both", "right", "left"):
    p = requests.post(API + "/api/jianpu-print", json=dict(base, hand=h), timeout=300)
    t = p.text or ""
    ck("print %s 200" % h, p.status_code == 200, str(p.status_code))
    ck("print %s 有分页" % h, 'class="page"' in t, "pages=%d" % t.count('class="page"'))
    ck("print %s 长度" % h, (len(t) < 400000 if h != "both" else len(t) > 500000), str(len(t)))
    if h == "right":
        ck("print right 标题后缀", "右手分谱" in t[:3000])
        pr = len(t)
    if h == "left":
        ck("print left 标题后缀", "左手分谱" in t[:3000])
        ck("print left 也分页多于 1", t.count('class="page"') >= 2, "pages=%d" % t.count('class="page"'))

print("FAIL %d 项" % len(FAIL))
if FAIL:
    raise SystemExit(1)