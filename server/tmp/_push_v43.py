# -*- coding: utf-8 -*-
"""推 v0.43.0：整体项目优化（谱库缓存 / 智能 GZip / 版本脚本 / 文案口径）。"""
import base64, hashlib, pathlib, sys, time, requests
ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
OWNER, REPO, BRANCH = "JSY114514", "pickscore", "main"
API = f"https://api.github.com/repos/{OWNER}/{REPO}/contents"
RAW = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/{BRANCH}/"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-push", "Accept": "application/vnd.github+json"}
FILES = [
    "server/main.py", "web/index.html",
    "README.md", "技术说明书.md", "技术说明书.pdf", "研发日志.md", "server/README.md",
    "server/tmp/_state_latest.md", "server/tmp/_bump.py", "server/tmp/_test_perf_cache.py",
    "server/tmp/_doc_v43.py", "server/tmp/_push_v43.py",
]
MSG = """v0.43.0：整体项目优化（谱库缓存 / 智能 GZip / 版本脚本 / 文案口径）

- server/main.py：/api/scores 元信息缓存（按 mtime/size 失效）；score_save 去重走缓存；单谱接口直接回原文件字节；_SmartGZipMiddleware 压缩 JSON 且跳过 /api/sample/* wav
- web/index.html：preconnect 字体域名；能力边界文案同步当前排谱口径
- server/tmp/_bump.py：精确替换当前版本号，不再污染历史注释
- 测试：_test_perf_cache.py 11/11、_v34_search_test.js 15/15、_test_hand_mode.py、_test_arp.py 16/16
"""
def sha_of(path):
    r = requests.get(f"{API}/{path}", headers=HDR, params={"ref": BRANCH}, timeout=30)
    if r.status_code == 200: return r.json().get("sha")
    if r.status_code == 404: return None
    raise RuntimeError(f"取 sha 失败 {path}: {r.status_code} {r.text[:200]}")
def put(path, sha, data_b64):
    body = {"message": MSG if not sha else f"{MSG.splitlines()[0]} · {path}", "content": data_b64, "branch": BRANCH}
    if sha: body["sha"] = sha
    for attempt in range(4):
        try:
            r = requests.put(f"{API}/{path}", headers=HDR, json=body, timeout=180)
        except Exception as e:
            print(f"  ~ {path} PUT 断连（{type(e).__name__}），回读校验…")
            time.sleep(2)
            try:
                raw = requests.get(RAW + requests.utils.quote(path), timeout=60).content
                if hashlib.sha256(raw).hexdigest() == hashlib.sha256(base64.b64decode(data_b64)).hexdigest():
                    return sha_of(path)
            except Exception: pass
            if attempt >= 3: raise
            time.sleep(1.5); body["sha"] = sha_of(path); continue
        if r.status_code in (200, 201): return r.json()["content"]["sha"]
        if r.status_code in (409, 422) and attempt < 3:
            time.sleep(1.5); body["sha"] = sha_of(path); continue
        raise RuntimeError(f"推 {path} 失败 {r.status_code}: {r.text[:300]}")
    raise RuntimeError(f"推 {path} 重试耗尽")
def main():
    ok, bad, shas = 0, [], {}
    for rel in FILES:
        p = ROOT / rel
        if not p.exists():
            bad.append(rel + "（文件不存在）"); print("  ✗ 缺文件 " + rel); continue
        try:
            sha = sha_of(rel); b64 = base64.b64encode(p.read_bytes()).decode(); new = put(rel, sha, b64)
            ok += 1; shas[rel] = (new, hashlib.sha256(p.read_bytes()).hexdigest())
            print("  ✓ %-42s %s  %d KB" % (rel, (new or "")[:8], p.stat().st_size // 1024))
        except Exception as e:
            bad.append(rel + "：" + str(e)); print("  ✗ " + rel + "  " + str(e)[:160])
    print(f"\n成功 {ok} / {len(FILES)}")
    if bad:
        print("失败："); [print("  - " + b) for b in bad]; sys.exit(1)
    mismatch = 0
    for rel, (sha, h) in shas.items():
        got = sha_of(rel); raw_ok = True
        if rel.endswith((".pdf", "web/app.js")):
            try:
                raw = requests.get(RAW + requests.utils.quote(rel), timeout=90).content
                raw_ok = hashlib.sha256(raw).hexdigest() == h
            except Exception: raw_ok = False
        if got != sha or not raw_ok:
            mismatch += 1; print("  ! 回读不一致 " + rel + (" (sha)" if got != sha else " (raw)"))
    print("回读校验：%d / %d 一致" % (len(shas) - mismatch, len(shas)))
    sys.exit(1 if mismatch else 0)
main()
