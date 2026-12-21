# -*- coding: utf-8 -*-
"""v0.37.0 公网分享页测试（真发真删，走 GitHub Pages）。

1) 建一份临时谱 → 分享 → 返回 publicUrl = https://jsy114514.github.io/pickscore/s/<tok>/
2) 公网地址 200：页面自带简谱 SVG、播放器、内嵌 abcjs（无外部 CDN 依赖）、无 127.0.0.1
3) 改名 → 公网页自动更新成新曲名；再改回
4) 改谱（/api/rebuild 改一个音高）→ 公网页跟着变
5) 取消分享 → 公网地址 404；本机 /s/<tok> 也 404；临时谱删掉
"""
import json, time, urllib.request, urllib.error, sys

BASE = "http://127.0.0.1:8000"
P = F = 0

def chk(name, ok, extra=None):
    global P, F
    if ok: P += 1
    else: F += 1
    print("  " + ("PASS" if ok else "FAIL") + " " + name + (("  " + json.dumps(extra, ensure_ascii=False)) if extra is not None else ""))

def req(method, url, obj=None, timeout=30):
    data = json.dumps(obj).encode() if obj is not None else None
    r = urllib.request.Request(url, data=data, method=method,
                               headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            try: return resp.status, json.loads(raw)
            except Exception: return resp.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try: return e.code, json.loads(raw)
        except Exception: return e.code, raw

def wait_pub(url, pred, timeout=150):
    t0 = time.time(); last = (0, "")
    while time.time() - t0 < timeout:
        try:
            st, txt = req("GET", url + "?_=" + str(int(time.time())), timeout=15)
            last = (st, txt if isinstance(txt, str) else "")
            if pred(st, last[1]): return True, last
        except Exception as e:
            last = (0, str(e))
        time.sleep(5)
    return False, last

# ---------- 1. 建临时谱 ----------
notes = [{"start": i * 4, "dur": 4, "midi": m, "vel": 80} for i, m in enumerate([60, 62, 64, 65, 67])]
st, j = req("POST", BASE + "/api/rebuild", {
    "notes": notes, "bpm": 100, "keyName": "C", "timeSig": {"beats": 4, "unit": 4},
    "title": "v37临时测试谱", "autoSave": True, "finger": True, "hand": "both", "handSpan": 12})
chk("建临时谱成功", st == 200 and j.get("ok") and j.get("scoreId"), {"st": st, "sid": j.get("scoreId") if isinstance(j, dict) else None})
sid = j.get("scoreId")
if not sid:
    print("无法继续"); sys.exit(1)

try:
    # ---------- 2. 分享 → 公网 ----------
    st, sh = req("POST", BASE + f"/api/scores/{sid}/share")
    tok = sh.get("token", "") if isinstance(sh, dict) else ""
    pub = sh.get("publicUrl", "") if isinstance(sh, dict) else ""
    chk("POST share：published=true、返回公网链接", st == 200 and sh.get("published") is True and pub == "https://jsy114514.github.io/pickscore/s/%s/" % tok, sh)
    if not pub: raise SystemExit(1)
    ok, (pst, phtml) = wait_pub(pub, lambda s, t: s == 200 and "v37临时测试谱" in t, 150)
    chk("公网地址 200 且能打开（首屏含曲名）", ok, {"status": pst, "len": len(phtml) if isinstance(phtml, str) else 0})
    chk("公网页含简谱 SVG（data-n 点谱标记）", isinstance(phtml, str) and "<svg" in phtml and "data-n=" in phtml)
    chk("公网页含试听播放器", isinstance(phtml, str) and 'id="playBtn"' in phtml and "只读分享页" in phtml)
    chk("公网页内嵌 abcjs（五线谱不靠外网 CDN）", isinstance(phtml, str) and "abcjs_basic" in phtml)
    chk("公网页无本机 / 私网地址", isinstance(phtml, str) and "127.0.0.1" not in phtml and "localhost" not in phtml)
    st, api = req("GET", BASE + f"/api/share/{tok}")
    chk("/api/share/{tok} 带 publicUrl", st == 200 and api.get("publicUrl") == pub, {"st": st, "pub": api.get("publicUrl") if isinstance(api, dict) else None})
    st, loc = req("GET", BASE + f"/s/{tok}")
    chk("本机 /s/{tok} 仍是 200 且也内嵌了 abcjs", st == 200 and isinstance(loc, str) and "abcjs_basic" in loc)

    # ---------- 3. 改名 → 公网页同步 ----------
    st, rn = req("PATCH", BASE + f"/api/scores/{sid}", {"title": "v37改名后的曲名"})
    chk("改名成功", st == 200 and rn.get("title") == "v37改名后的曲名", {"st": st})
    ok, (pst, phtml) = wait_pub(pub, lambda s, t: s == 200 and "v37改名后的曲名" in t, 150)
    chk("改名后公网分享页自动更新", ok, {"status": pst})
    # 改回
    st, rn = req("PATCH", BASE + f"/api/scores/{sid}", {"title": "v37临时测试谱"})
    ok, _ = wait_pub(pub, lambda s, t: s == 200 and "v37临时测试谱" in t, 150)
    chk("改回原名后公网页也回来", ok)

    # ---------- 4. 改谱 → 公网页同步 ----------
    st, j2 = req("POST", BASE + "/api/rebuild", {
        "notes": [{"start": 0, "dur": 4, "midi": 74, "vel": 80}] + notes[1:],
        "bpm": 100, "keyName": "C", "timeSig": {"beats": 4, "unit": 4},
        "title": "v37临时测试谱", "scoreId": sid, "finger": True, "hand": "both", "handSpan": 12})
    chk("改谱 rebuild 成功", st == 200 and j2.get("ok"), {"st": st})
    ok, (pst, phtml) = wait_pub(pub, lambda s, t: s == 200 and 'x="' in t and "data-n=" in t and ("♭" in t or "♯" in t or "7" in t), 150)
    # 简谱首音从 1 改成 7（G→D 改 A→?）：直接比对本机新版与本机旧版的差异更麻烦，换成检查服务器文件里的 svg 片段出现在公网页里
    st, blob = req("GET", BASE + f"/api/scores/{sid}")
    svg = ((blob.get("result") or blob) or {}).get("jianpuSvg", "") if isinstance(blob, dict) else ""
    key = 'data-n="0"' if 'data-n="0"' in svg else 'data-n='
    _, pubhtml = req("GET", pub + "?_=" + str(int(time.time())))
    # 用 notes[0] 的新音高（74）检查：原谱首音 60 改成 74 后，重排后的公网页内容应与本机 SVG 同步（比较简谱 SVG 的哈希片段）
    import hashlib
    h_local = hashlib.sha1((svg or "").encode()).hexdigest()[:10]
    i0 = pubhtml.find("<svg"); i1 = pubhtml.find("</svg>")
    svg_pub = pubhtml[i0:i1 + 6] if i0 >= 0 and i1 > 0 else ""
    h_pub = hashlib.sha1(svg_pub.encode()).hexdigest()[:10]
    ok, _ = wait_pub(pub, lambda s, t: s == 200 and hashlib.sha1((t[t.find("<svg"):t.find("</svg>") + 6] if "<svg" in t else "").encode()).hexdigest()[:10] == h_local, 150)
    chk("改谱后公网页的简谱 SVG 与后端重排结果一致", ok, {"local": h_local, "pub": h_pub})

    # ---------- 5. 取消分享 → 公网 404 ----------
    st, un = req("DELETE", BASE + f"/api/scores/{sid}/share")
    chk("取消分享成功", st == 200 and un.get("shared") is False, {"st": st})
    st, _ = req("GET", BASE + f"/s/{tok}")
    chk("取消分享后本机 /s/{tok} 404", st == 404, {"st": st})
    ok, (pst, _) = wait_pub(pub, lambda s, t: s == 404, 150)
    chk("取消分享后公网地址 404（页面已删）", ok, {"status": pst})
finally:
    st, _ = req("DELETE", BASE + f"/api/scores/{sid}")
    print("  临时谱清理:", st)

print("\n==== %d/%d 通过 ====" % (P, P + F))
sys.exit(1 if F else 0)