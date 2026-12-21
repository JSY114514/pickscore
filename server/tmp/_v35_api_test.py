# -*- coding: utf-8 -*-
"""v0.35.0 API 回归：指法标注（rebuild / print）+ 曲谱分享全生命周期。"""
import json, sys, urllib.request, urllib.error

BASE = "http://127.0.0.1:8000"
PASS = 0
FAIL = 0


def ck(cond, msg):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok  " + msg)
    else:
        FAIL += 1
        print("FAIL  " + msg)


def req(method, path, body=None, raw=False):
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            b = resp.read()
            if raw:
                return resp.status, dict(resp.headers), b.decode("utf-8", "replace")
            return resp.status, dict(resp.headers), json.loads(b.decode("utf-8"))
    except urllib.error.HTTPError as e:
        b = e.read().decode("utf-8", "replace")
        if raw:
            return e.code, dict(e.headers), b
        try:
            return e.code, dict(e.headers), json.loads(b)
        except Exception:
            return e.code, dict(e.headers), {"detail": b}


# 1) 取一份真实曲谱的 notes 当测试素材（只读，不改原谱）
st, _, lst = req("GET", "/api/scores")
ck(st == 200 and lst.get("ok"), "曲谱库列表可读")
sid0 = lst["items"][0]["id"]
st, _, blob = req("GET", "/api/scores/" + sid0)
res0 = blob.get("result") or {}
notes = res0.get("notes") or []
ck(len(notes) > 20, "测试素材音符数 %d" % len(notes))
sub = 12 if int(res0.get("gridSubdiv") or 4) >= 12 else (8 if int(res0.get("gridSubdiv") or 4) >= 8 else 4)
payload = {
    "notes": notes, "bpm": res0.get("bpm") or 100, "keyName": res0.get("keyName") or "C",
    "timeSig": res0.get("timeSig") or {"beats": 4, "unit": 4}, "title": "__测试指法__",
    "chords": res0.get("chords") or [], "gridTimes": res0.get("gridTimes") or [],
    "tempoMarks": res0.get("tempoMarks") or {}, "gridSubdiv": sub, "hand": "both",
    "handSpan": 12, "scoreId": "", "autoSave": False,
}

# 2) rebuild：finger=True / False
st, _, j = req("POST", "/api/rebuild", dict(payload, finger=True))
ck(st == 200 and j.get("ok"), "rebuild finger=True 成功")
ck(j.get("finger") is True, "rebuild 回执 finger=True")
svg_on = j.get("jianpuSvg") or ""
n_finger = svg_on.count('fill-opacity=".92"')
ck(n_finger > 0, "简谱 SVG 含指法标注 (%d 个)" % n_finger)
starts = set(n["start"] for n in notes)
ck(starts.__len__() <= n_finger <= len(notes),
   "指法标注数(%d) 在起音事件数(%d) 与音符总数(%d) 之间（和弦每个音各标一指）" % (n_finger, len(starts), len(notes)))
st, _, j2 = req("POST", "/api/rebuild", dict(payload, finger=False))
ck(st == 200 and j2.get("finger") is False, "rebuild finger=False 成功且回执 False")
ck('fill-opacity=".92"' not in (j2.get("jianpuSvg") or ""), "关闭指法后 SVG 无指法小字")
ck(len(j2.get("jianpuSvg") or "") < len(svg_on), "开启指法 SVG 更大")
for hm in ("right", "left"):
    st, _, jh = req("POST", "/api/rebuild", dict(payload, finger=True, hand=hm))
    ck(st == 200 and (jh.get("jianpuSvg") or "").count('fill-opacity=".92"') > 0,
       "分谱 %s + 指法正常" % hm)

# 3) print 带指法
st, _, html = req("POST", "/api/jianpu-print", dict(payload, finger=True), raw=True)
ck(st == 200 and 'fill-opacity=".92"' in html, "打印页含指法标注")
st, _, html0 = req("POST", "/api/jianpu-print", dict(payload, finger=False), raw=True)
ck(st == 200 and 'fill-opacity=".92"' not in html0, "打印页关指法无标注")

# 4) 建档 → 分享全生命周期
part = notes[:80]
st, _, js = req("POST", "/api/rebuild", dict(payload, notes=part, finger=True, autoSave=True,
                                             title="__测试分享__"))
sid = js.get("scoreId") or ""
ck(st == 200 and bool(sid), "autoSave 建成临时曲谱 %s" % sid)
try:
    st, _, sh = req("POST", "/api/scores/%s/share" % sid)
    tok = (sh or {}).get("token") or ""
    ck(st == 200 and sh.get("ok") and len(tok) == 12, "POST share 返回 12 位 token")
    ck(sh.get("path") == "/s/" + tok, "返回 path=/s/token")
    st, _, sh2 = req("POST", "/api/scores/%s/share" % sid)
    ck(sh2.get("token") == tok, "重复点分享是同一个 token（幂等）")

    st, _, l2 = req("GET", "/api/scores")
    it = next((x for x in l2.get("items", []) if x["id"] == sid), None)
    ck(it is not None and it.get("shared") is True, "曲谱库列表标记 shared=True")

    st, _, pub = req("GET", "/api/share/" + tok)
    ck(st == 200 and pub.get("ok") and pub.get("title") == "__测试分享__", "分享数据接口可读")
    ck(pub.get("token") == tok, "分享数据接口带 token")
    ck(len(pub.get("notes") or []) == len(part), "分享数据含全部音符 %d" % len(part))
    ck('fill-opacity=".92"' in (pub.get("jianpuSvg") or ""), "分享数据简谱带指法")
    ck("audioSha1" not in pub and "scoreId" not in pub, "分享数据不含内部字段")
    ck((pub.get("abc") or "").startswith("X:"), "分享数据含五线谱 ABC")

    st, hdr, page = req("GET", "/s/" + tok, raw=True)
    ck(st == 200 and "text/html" in (hdr.get("content-type") or hdr.get("Content-Type") or ""), "分享页 HTML 200")
    ck("__测试分享__" in page and "只读分享页" in page and 'id="playBtn"' in page, "分享页含曲名/只读标记/播放器")
    ck(page.count("<svg") >= 1 and 'fill-opacity=".92"' in page, "分享页内嵌简谱 SVG（带指法）")
    ck("data-v=\"staff\"" in page or 'data-v="staff"' in page, "分享页有五线谱切换")
    ck("Modify" not in page and "/api/scores" not in page, "分享页不暴露曲谱库写入接口")

    st, hdr, page_dl = req("GET", "/s/%s?dl=1" % tok, raw=True)
    cd = hdr.get("content-disposition") or hdr.get("Content-Disposition") or ""
    ck(st == 200 and "attachment" in cd and "filename*=UTF-8''" in cd, "?dl=1 作为离线 HTML 下载")
    ck("__测试分享__" in page_dl and 'id="playBtn"' in page_dl, "离线文件自包含内容")

    # 改名 / 重排后分享仍有效且内容跟着更新
    st, _, rn = req("PATCH", "/api/scores/" + sid, {"title": "__测试分享改名__"})
    ck(st == 200 and rn.get("title") == "__测试分享改名__", "改名成功")
    st, _, page2 = req("GET", "/s/" + tok, raw=True)
    ck(st == 200 and "__测试分享改名__" in page2 and 'fill-opacity=".92"' in page2, "改名后分享页同步新曲名且指法保留")
    st, _, rb = req("POST", "/api/rebuild", dict(payload, notes=part, finger=False,
                                                 scoreId=sid, autoSave=False, title="__测试分享改名__"))
    ck(st == 200, "对已分享曲谱重排（关指法）成功")
    st, _, blob2 = req("GET", "/api/scores/" + sid)
    ck(bool(blob2.get("share", {}).get("token")), "重排后 blob 里的 share token 仍保留")
    st, _, page3 = req("GET", "/s/" + tok, raw=True)
    ck(st == 200 and 'fill-opacity=".92"' not in page3, "重排关掉指法后分享页跟着更新")

    # 取消分享 → 链接立刻失效
    st, _, un = req("DELETE", "/api/scores/%s/share" % sid)
    ck(st == 200 and un.get("shared") is False, "DELETE share 成功")
    st, _, _ = req("GET", "/s/" + tok, raw=True)
    ck(st == 404, "取消分享后分享页 404")
    st, _, _ = req("GET", "/api/share/" + tok)
    ck(st == 404, "取消分享后数据接口 404")
    st, _, l3 = req("GET", "/api/scores")
    it3 = next((x for x in l3.get("items", []) if x["id"] == sid), None)
    ck(it3 is not None and it3.get("shared") is False, "取消后列表 shared=False")

    # 再次分享 → 新 token，旧 token 仍失效
    st, _, sh3 = req("POST", "/api/scores/%s/share" % sid)
    tok2 = (sh3 or {}).get("token") or ""
    ck(len(tok2) == 12 and tok2 != tok, "重新分享生成新 token")
    st, _, _ = req("GET", "/s/" + tok, raw=True)
    ck(st == 404, "旧 token 保持失效")
    st, _, _ = req("GET", "/s/" + tok2, raw=True)
    ck(st == 200, "新 token 可访问")
finally:
    # 收尾：删临时曲谱 → 它的分享链接应自动失效
    st, _, _ = req("DELETE", "/api/scores/" + sid)
    ck(st == 200, "删除临时曲谱")
    try:
        if 'tok2' in dir() and tok2:
            st, _, _ = req("GET", "/s/" + tok2, raw=True)
            ck(st == 404, "删谱后分享链接自动 404")
    except Exception as e:
        ck(False, "删谱后校验异常 %s" % e)

st, _, _ = req("GET", "/s/" + "0" * 12, raw=True)
ck(st == 404, "不存在的 token 404")
st, _, _ = req("GET", "/s/not-a-token", raw=True)
ck(st == 404, "非法 token 404")

print("\n%d / %d 通过" % (PASS, PASS + FAIL))
sys.exit(1 if FAIL else 0)