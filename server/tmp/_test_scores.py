# -*- coding: utf-8 -*-
"""曲谱库端到端自测：建 / 列 / 读 / 改 / 删，外加越界与坏 id 防护。"""
import io
import json
import sys

import requests

API = "http://127.0.0.1:8000"
FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)


d = json.load(io.open(r"D:\拾谱\server\tmp\_q44.json", encoding="utf-8"))
notes = [{"start": n["start"], "dur": n["dur"], "midi": n["midi"], "vel": n.get("vel", 80)}
         for n in d["notes"]]
print("输入音符 %d 个" % len(notes))

body = {
    "notes": notes,
    "bpm": d.get("bpm", 100),
    "keyName": d.get("keyName", "C"),
    "keyFifths": d.get("keyFifths", 0),
    "timeSig": d.get("timeSig", {"beats": 4, "unit": 4}),
    "title": "自测·四四拍",
    "autoSave": True,
    "gridSubdiv": d.get("sub", 4),
    "gridTimes": [],
}

# 1) 首次 rebuild 应该建出一条
before = len(requests.get(API + "/api/scores", timeout=20).json()["items"])
r = requests.post(API + "/api/rebuild", json=body, timeout=180)
ck("rebuild 200", r.status_code == 200, "got %d" % r.status_code)
j = r.json()
sid = j.get("scoreId") or ""
ck("返回 scoreId", bool(sid), sid)
ck("返回 musicxml", bool(j.get("musicxml")))
ck("返回 jianpuSvg", bool(j.get("jianpuSvg")))

lst = requests.get(API + "/api/scores", timeout=20).json()["items"]
ck("库里多了一条", len(lst) == before + 1, "%d -> %d" % (before, len(lst)))
it = next((x for x in lst if x["id"] == sid), None)
ck("列表里能按 id 找到", it is not None)
if it:
    ck("音符数一致", it["noteCount"] == len(notes), "%s vs %s" % (it["noteCount"], len(notes)))
    ck("调性写对", it["keyName"] == body["keyName"], it["keyName"])
    ck("单条体积合理", 1 <= it["sizeKB"] <= 20000, "%d KB" % it["sizeKB"])

# 2) 读回完整内容
r2 = requests.get(API + "/api/scores/" + sid, timeout=30)
ck("读回 200", r2.status_code == 200)
blob = r2.json()
res = blob.get("result") or {}
ck("读回音符数", len(res.get("notes") or []) == len(notes))
ck("读回含 abc", bool(res.get("abc")))
ck("读回含 abcMap", bool(res.get("abcMap")))
ck("读回含 jianpuSvg", bool(res.get("jianpuSvg")))
ck("读回含 musicxml", bool(res.get("musicxml")))
ck("读回元信息 title", blob.get("title") == "自测·四四拍", str(blob.get("title")))

# 3) 改一个音：同一条更新，不新增
body2 = json.loads(json.dumps(body))
body2["scoreId"] = sid
body2["notes"][0]["midi"] += 1
r3 = requests.post(API + "/api/rebuild", json=body2, timeout=180)
ck("改谱 200", r3.status_code == 200)
ck("改谱 scoreId 不变", r3.json().get("scoreId") == sid)
lst2 = requests.get(API + "/api/scores", timeout=20).json()["items"]
ck("改谱不新增条目", len(lst2) == len(lst), "%d vs %d" % (len(lst2), len(lst)))
r4 = requests.get(API + "/api/scores/" + sid, timeout=30)
ck("改后读回第一个音变了",
   r4.json()["result"]["notes"][0]["midi"] == notes[0]["midi"] + 1,
   str(r4.json()["result"]["notes"][0]["midi"]))

# 4) 防护
ck("坏 id 400", requests.get(API + "/api/scores/..%2Fetc%2Fpasswd", timeout=10).status_code in (400, 404))
ck("不存在 404", requests.get(API + "/api/scores/nosuchid123", timeout=10).status_code == 404)
ck("超长 id 拒绝", requests.get(API + "/api/scores/" + "a" * 100, timeout=10).status_code in (400, 404))

# 5) 删除
r5 = requests.delete(API + "/api/scores/" + sid, timeout=20)
ck("删除 200", r5.status_code == 200)
lst3 = requests.get(API + "/api/scores", timeout=20).json()["items"]
ck("删完回到原数量", len(lst3) == before, "%d vs %d" % (len(lst3), before))
ck("删完再读 404", requests.get(API + "/api/scores/" + sid, timeout=10).status_code == 404)

print("")
print("FAIL %d 项" % len(FAIL))
if FAIL:
    print("失败项: " + ", ".join(FAIL))
    sys.exit(1)
