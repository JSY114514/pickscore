# -*- coding: utf-8 -*-
"""v0.39.0 API 端到端：/api/rebuild、/api/jianpu-print 透传 lyrics / marks 并持久化到曲谱库。"""
import json
import sys
import urllib.request

BASE = "http://127.0.0.1:8000"
OK = 0
BAD = []


def chk(name, cond, extra=""):
    global OK
    if cond:
        OK += 1
        print("  OK   " + name)
    else:
        BAD.append(name)
        print("  FAIL " + name + ("  " + str(extra)[:200] if extra else ""))


def post(path, payload, raw=False):
    req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode("utf-8"),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        b = r.read().decode("utf-8")
    return b if raw else json.loads(b)


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def dele(path):
    req = urllib.request.Request(BASE + path, method="DELETE")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


notes = [{"start": b * 16 + q * 4, "dur": 4, "midi": m, "vel": 90}
         for b in range(4) for q, m in enumerate([72, 74, 76, 74])]
lyr = "夜 空 中 最 亮 - 的 星 - 光 照 亮 我 的 梦 - -"
marks = {"repeat": [{"start": 0, "end": 1}], "volta": [{"start": 2, "end": 3, "label": "1."}],
         "jumps": [{"bar": 0, "kind": "segno"}, {"bar": 2, "kind": "toCoda"}, {"bar": 3, "kind": "dsCoda"}]}
base = {"notes": notes, "bpm": 100, "keyName": "C", "timeSig": {"beats": 4, "unit": 4}, "gridSubdiv": 4}

print("[1] /api/rebuild 透传 lyrics / marks（不建档）")
j = post("/api/rebuild", dict(base, title="v39 接口测试", lyrics=lyr, marks=marks))
svg = j.get("jianpuSvg") or ""
chk("rebuild ok", j.get("ok") is True)
chk("返回 lyrics 原样", j.get("lyrics") == lyr, j.get("lyrics"))
chk("返回 marks 原样", j.get("marks") == marks, j.get("marks"))
chk("简谱里出现歌词「夜」「亮」", ">夜</text>" in svg and ">亮</text>" in svg)
chk("歌词延音「—」", ">—</text>" in svg)
chk("跳房子 1. 标签", ">1.</text>" in svg)
chk("D.S. al Coda 文字", ">D.S. al Coda</text>" in svg)
chk("To Coda 文字", ">To Coda</text>" in svg)
chk("反复小节线（粗线）", 'stroke-width="3.4"' in svg)
chk("Segno 记号", 'stroke-width="1.5" stroke-linecap="round"' in svg)

print("[2] 不带 lyrics / marks 的旧调用照常工作")
j2 = post("/api/rebuild", dict(base, title="v39 旧调用"))
chk("旧调用 ok", j2.get("ok") is True and j2.get("lyrics") == "" and j2.get("marks") == {})
chk("旧调用简谱没有歌词字", ">夜</text>" not in (j2.get("jianpuSvg") or ""))

print("[3] 建档 + 持久化 + 再次重排更新")
j3 = post("/api/rebuild", dict(base, title="v39 临时测试档", lyrics=lyr, marks=marks, autoSave=True))
sid = j3.get("scoreId") or ""
chk("autoSave 建档拿到 scoreId", bool(sid), j3.get("scoreId"))
try:
    blob = get("/api/scores/" + sid)
    res = blob.get("result") or {}
    chk("库里存了 lyrics", res.get("lyrics") == lyr)
    chk("库里存了 marks", res.get("marks") == marks)
    lyr2 = "月 亮"
    marks2 = {"volta": [{"start": 1, "end": 2, "label": "2."}]}
    j4 = post("/api/rebuild", dict(base, title="v39 临时测试档", scoreId=sid, lyrics=lyr2, marks=marks2))
    chk("带 scoreId 重排 ok", j4.get("ok") is True and j4.get("scoreId") == sid)
    blob2 = get("/api/scores/" + sid)
    res2 = blob2.get("result") or {}
    chk("库里 lyrics 已更新", res2.get("lyrics") == lyr2, res2.get("lyrics"))
    chk("库里 marks 已更新", res2.get("marks") == marks2, res2.get("marks"))
    chk("库里 SVG 已带新歌词", ">月</text>" in (res2.get("jianpuSvg") or ""))
    # 改名也要保留歌词与记号
    post("/api/scores/%s/rename" % sid, {"title": "v39 改名后"})
    blob3 = get("/api/scores/" + sid)
    res3 = blob3.get("result") or {}
    chk("改名后 SVG 仍带歌词 / 跳房子", ">月</text>" in (res3.get("jianpuSvg") or "") and ">2.</text>" in (res3.get("jianpuSvg") or ""))
finally:
    try:
        dele("/api/scores/" + sid)
        chk("清理临时测试档", True)
    except Exception as e:
        chk("清理临时测试档", False, e)

print("[4] /api/jianpu-print 打印版也带歌词 / 记号")
html = post("/api/jianpu-print", dict(base, title="v39 打印", lyrics=lyr, marks=marks), raw=True)
chk("打印 HTML 有歌词", ">夜</text>" in html and ">亮</text>" in html)
chk("打印 HTML 有跳房子 / D.S.", ">1.</text>" in html and ">D.S. al Coda</text>" in html)
chk("打印分页 .page", 'class="page"' in html)

print("\n==== 通过 %d，失败 %d ====" % (OK, len(BAD)))
if BAD:
    print("失败项：", BAD)
sys.exit(1 if BAD else 0)