# -*- coding: utf-8 -*-
"""v0.29.0 API 测试：/api/rebuild 与 /api/jianpu-print 透传 handSpan / fixHand，不写曲谱库。"""
import sys
import requests

B = "http://127.0.0.1:8000"
ok = bad = 0


def chk(name, cond, extra=None):
    global ok, bad
    if cond:
        ok += 1
        print("  PASS", name)
    else:
        bad += 1
        print("  FAIL", name, extra if extra is not None else "")


base = {
    "bpm": 100, "keyName": "C", "keyFifths": 0,
    "timeSig": {"beats": 4, "unit": 4}, "title": "v29-test",
    "chords": [], "tempoMarks": {}, "gridSubdiv": 4, "hand": "both",
    "barsPerLine": 0, "scoreId": "", "autoSave": False,
}

# 1) 手动锁定持久化 + handSpan 回传
ns_fix = [
    {"start": 0, "dur": 4, "midi": 70, "vel": 80, "fixHand": 2},
    {"start": 4, "dur": 4, "midi": 64, "vel": 80, "fixHand": 1},
]
r = requests.post(B + "/api/rebuild", json=dict(base, notes=ns_fix, handSpan=16), timeout=60).json()
chk("rebuild 返回 handSpan=16", r.get("handSpan") == 16, r.get("handSpan"))
chk("rebuild 保留 fixHand", [n.get("fixHand") for n in r.get("notes", [])] == [2, 1],
    [n.get("fixHand") for n in r.get("notes", [])])
toks = [t for t in (r.get("abcMap") or {}).get("tokens", []) if 0 in t.get("n", [])]
chk("rebuild 的 ABC 按手动锁定落左手声部", bool(toks) and toks[0]["v"] == 2, toks)

# 2) handSpan 不同 → ABC 不同（合成 16 半音双音）
ns_span = [{"start": 0, "dur": 16, "midi": 38, "vel": 80}, {"start": 0, "dur": 16, "midi": 54, "vel": 80}]
r14 = requests.post(B + "/api/rebuild", json=dict(base, notes=ns_span, handSpan=14), timeout=60).json()
r16 = requests.post(B + "/api/rebuild", json=dict(base, notes=ns_span, handSpan=16), timeout=60).json()
chk("handSpan=14 拆手 / 16 同手：ABC 不同", r14.get("abc") != r16.get("abc"))
chk("handSpan 缺省为 14", requests.post(B + "/api/rebuild", json=dict(base, notes=ns_span), timeout=60).json().get("handSpan") == 14)

# 3) 简谱打印接口接受 handSpan + fixHand
p = requests.post(B + "/api/jianpu-print", json=dict(
    notes=ns_fix, bpm=100, keyName="C", timeSig={"beats": 4, "unit": 4},
    title="v29-print", gridSubdiv=4, chords=[], tempoMarks={}, hand="both",
    barsPerLine=0, handSpan=16, width=1120), timeout=60)
chk("jianpu-print 接受 handSpan + fixHand", p.status_code == 200 and 'class="page"' in p.text, p.status_code)

print("\n结果：%d/%d 通过" % (ok, ok + bad))
sys.exit(1 if bad else 0)