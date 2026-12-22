# -*- coding: utf-8 -*-
"""v0.43.0 性能与缓存回归：曲谱库元信息缓存 / 修改后失效 / 单谱原样返回 /
GZip 压缩 / 音色样本不压缩（避免每次试听重复压缩）。"""
import sys, json, os, time, pathlib, tempfile, urllib.request, gzip
sys.path.insert(0, r"D:\拾谱\server")
import main as M
ok = fail = 0
def chk(name, cond, detail=""):
    global ok, fail
    if cond: ok += 1; print("  OK   " + name, detail)
    else: fail += 1; print("  FAIL " + name, detail)

# 1) _score_meta 缓存与失效
tmp = pathlib.Path(r"D:\拾谱\server\tmp\_perf_meta_test.json")
tmp.write_text(json.dumps({"title":"甲","noteCount":3,"createdAt":100,"updatedAt":200}, ensure_ascii=False), encoding="utf-8")
m1 = M._score_meta(tmp)
chk("首次解析元信息", m1 and m1["title"] == "甲" and m1["noteCount"] == 3, str(m1))
m2 = M._score_meta(tmp)
chk("二次命中缓存且内容一致", m2 == m1)
time.sleep(0.02)
tmp.write_text(json.dumps({"title":"乙乙","noteCount":4,"createdAt":100,"updatedAt":300}, ensure_ascii=False), encoding="utf-8")
m3 = M._score_meta(tmp)
chk("文件改动后缓存失效（改名/改谱立即反映）", m3 and m3["title"] == "乙乙" and m3["noteCount"] == 4, str(m3))
tmp.unlink()
chk("文件删除后返回 None", M._score_meta(tmp) is None)

# 2) API：曲谱列表连续请求（热缓存 < 100ms 量级）
base = "http://127.0.0.1:8000"
def get_json(path):
    with urllib.request.urlopen(base + path, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))
t0 = time.perf_counter(); j1 = get_json("/api/scores"); t1 = time.perf_counter()
t2 = time.perf_counter(); j2 = get_json("/api/scores"); t3 = time.perf_counter()
chk("曲谱列表正常返回", j1.get("ok") and len(j1.get("items") or []) >= 1, f"n={len(j1.get('items') or [])}")
chk("曲谱列表热请求明显更快（<100ms）", (t3 - t2) < 0.1, f"cold={int((t1-t0)*1000)}ms warm={int((t3-t2)*1000)}ms")
chk("两次列表内容一致", j1["items"] == j2["items"])

# 3) 单谱响应：GZip 压缩且解压后 JSON 与原文件一致
sid = j1["items"][0]["id"]
req = urllib.request.Request(base + "/api/scores/" + sid, headers={"Accept-Encoding": "gzip"})
with urllib.request.urlopen(req, timeout=60) as r:
    raw = r.read()
    enc = r.headers.get("Content-Encoding")
    ctype = r.headers.get("Content-Type", "")
    wire_len = int(r.headers.get("Content-Length") or len(raw))
data = gzip.decompress(raw) if enc == "gzip" else raw
obj = json.loads(data.decode("utf-8"))
orig = (pathlib.Path(r"D:\拾谱\server\scores") / (sid + ".json")).read_bytes()
chk("单谱接口 Content-Type 为 JSON", "application/json" in ctype, ctype)
chk("单谱接口 GZip 压缩生效", enc == "gzip", f"enc={enc} wire={wire_len} raw={len(orig)}")
chk("解压内容与原文件字节一致", data == orig)

# 4) 音色样本接口不压缩
req2 = urllib.request.Request(base + "/api/sample/piano/60", headers={"Accept-Encoding": "gzip"})
with urllib.request.urlopen(req2, timeout=20) as r2:
    enc2 = r2.headers.get("Content-Encoding")
    ct2 = r2.headers.get("Content-Type", "")
chk("音色样本不套 GZip 且类型 audio/wav", enc2 is None and "audio/wav" in ct2, f"enc={enc2} ct={ct2}")

print(f"\n结果：{ok}/{ok+fail} 通过")
sys.exit(1 if fail else 0)
