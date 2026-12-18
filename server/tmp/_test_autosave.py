# -*- coding: utf-8 -*-
"""验 autoSave 门槛：不带 autoSave 的 rebuild 不许往库里塞东西。"""
import requests

API = "http://127.0.0.1:8000"
N0 = [{"start": 0.0, "dur": 1.0, "midi": 60, "vel": 80},
      {"start": 1.0, "dur": 1.0, "midi": 62, "vel": 80},
      {"start": 2.0, "dur": 1.0, "midi": 64, "vel": 80},
      {"start": 3.0, "dur": 1.0, "midi": 65, "vel": 80}]


def cnt():
    return len(requests.get(API + "/api/scores", timeout=20).json()["items"])


def rb(**kw):
    body = {"notes": N0, "bpm": 100, "keyName": "C", "timeSig": {"beats": 4, "unit": 4},
            "title": "batch_probe", "gridSubdiv": 4, "gridTimes": []}
    body.update(kw)
    r = requests.post(API + "/api/rebuild", json=body, timeout=180)
    return r.status_code, (r.json() if r.status_code == 200 else {})


a = cnt()
sc, j = rb()
b = cnt()
print("OK   no autoSave 不建档       %d -> %d" % (a, b) if b == a
      else "FAIL no autoSave 却建档了    %d -> %d" % (a, b))

sc, j = rb(autoSave=True)
c = cnt()
sid = j.get("scoreId", "")
print("OK   autoSave=True 建档        %d -> %d  id=%s" % (b, c, sid[:8]) if c == b + 1
      else "FAIL autoSave=True 没建档     %d -> %d (%d)" % (b, c, sc))

if sid:
    rb(autoSave=True, scoreId=sid, notes=N0[:2])
    d = cnt()
    print("OK   带 scoreId 只更新         %d -> %d" % (c, d) if d == c
          else "FAIL 带 scoreId 却多了条目    %d -> %d" % (c, d))
    requests.delete(API + "/api/scores/" + sid, timeout=20)
    print("     清理完毕，现 %d 条" % cnt())