# -*- coding: utf-8 -*-
"""真实音频端到端：上传 -> 转谱 -> 曲谱库自动建档 -> 读回 -> 删掉。
   注意：engine/separate/mode/title 都走 query（前端就是这么传的），不是 form。"""
import sys, time
import requests

API = "http://127.0.0.1:8000"
WAV = r"D:\拾谱\server\tmp\_tempo_e2e.wav"
FAIL = []

def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)

before = len(requests.get(API + "/api/scores", timeout=20).json()["items"])
print("库里原有 %d 条" % before)

QS = "?engine=piano&separate=none&mode=fast&title=%E7%AB%AF%E5%88%B0%E7%AB%AF%C2%B7%E5%99%AA%E5%A3%B0%E9%97%A8"
t0 = time.time()
with open(WAV, "rb") as f:
    r = requests.post(API + "/api/transcribe" + QS,
                      files={"file": ("e2e_test.wav", f, "audio/wav")}, timeout=900)
cost = time.time() - t0
ck("转谱 200", r.status_code == 200, "%.1fs" % cost)
if r.status_code != 200:
    print(r.text[:400]); sys.exit(1)
j = r.json()
ck("有音符", len(j.get("notes") or []) > 0, "%d 音" % len(j.get("notes") or []))
ck("用的是 pino 引擎", j.get("engine") == "piano", str(j.get("engine")))
sid = j.get("scoreId") or ""
ck("返回 scoreId", bool(sid), sid)

lst = requests.get(API + "/api/scores", timeout=20).json()["items"]
it = next((x for x in lst if x["id"] == sid), None)
ck("库里出现这一条", it is not None, "共 %d 条" % len(lst))
if it:
    ck("标题走 query 生效", it["title"].startswith("端到端"), it["title"])
    ck("音符数一致", it["noteCount"] == len(j["notes"]), "%s vs %s" % (it["noteCount"], len(j["notes"])))
    ck("时长 > 0", it["audioSec"] > 0, "%.1fs" % it["audioSec"])
    ck("体积合理", 5 <= it["sizeKB"] <= 30000, "%d KB" % it["sizeKB"])

r2 = requests.get(API + "/api/scores/" + sid, timeout=60)
ck("读回 200", r2.status_code == 200)
res = r2.json().get("result") or {}
ck("读回 notes 数一致", len(res.get("notes") or []) == len(j["notes"]))
ck("读回含 abc", bool(res.get("abc")))
ck("读回含 musicxml", bool(res.get("musicxml")))
ck("读回含 jianpuSvg", bool(res.get("jianpuSvg")))

t1 = time.time()
with open(WAV, "rb") as f:
    r3 = requests.post(API + "/api/transcribe" + QS,
                       files={"file": ("e2e_test.wav", f, "audio/wav")}, timeout=300)
cost2 = time.time() - t1
ck("第二次 200", r3.status_code == 200, "%.1fs" % cost2)
ck("第二次命中缓存", r3.json().get("cached") is True, "%.1fs" % cost2)
ck("缓存也带同一 scoreId", (r3.json().get("scoreId") or "") == sid)
ck("缓存路径没有多建条目",
   len(requests.get(API + "/api/scores", timeout=20).json()["items"]) == len(lst))

requests.delete(API + "/api/scores/" + sid, timeout=20)
ck("删完回到原数量",
   len(requests.get(API + "/api/scores", timeout=20).json()["items"]) == before)

print("")
print("FAIL %d 项" % len(FAIL))
if FAIL:
    print("失败项: " + ", ".join(FAIL)); sys.exit(1)
