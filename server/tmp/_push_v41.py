# -*- coding: utf-8 -*-
"""推 v0.41.0：排谱大优化（连贯双手）+ 转谱任务队列。"""
import base64
import hashlib
import pathlib
import sys
import time

import requests

ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
OWNER, REPO, BRANCH = "JSY114514", "pickscore", "main"
API = f"https://api.github.com/repos/{OWNER}/{REPO}/contents"
RAW = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/{BRANCH}/"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-push",
       "Accept": "application/vnd.github+json"}

FILES = [
    "server/hands.py",
    "server/main.py",
    "web/app.js",
    "web/index.html",
    "web/style.css",
    "README.md",
    "技术说明书.md",
    "技术说明书.pdf",
    "研发日志.md",
    "server/README.md",
    "server/tmp/_state_latest.md",
    "server/tmp/_v41_queue_test.js",
    "server/tmp/_v24_cancel_test.js",
    "server/tmp/_test_hand_span.py",
    "server/tmp/_test_hand_span.js",
    "server/tmp/_test_v29_hands.py",
    "server/tmp/_doc_v41.py",
    "server/tmp/_push_v41.py",
]
MSG = """v0.41.0：排谱大优化（连贯双手）+ 转谱任务队列

- server/hands.py：split_hands 改束宽 12 beam search（手位中心移动代价、舒服跨度 8 半音、超八度大跳重罚、不交叉、三连音锁定优先）
- web/app.js：splitHands 逐位一致；多文件入队、任务队列面板、拖拽排序、精准取消排队项、自动 pump 下一项
- web/index.html / web/style.css：任务队列 UI 与移动端适配
- 测试：_v41_queue_test.js 12/12、_v24_cancel_test.js 29/29、排谱回归全过
"""

def sha_of(path):
    r = requests.get(f"{API}/{path}", headers=HDR,
                     params={"ref": BRANCH}, timeout=30)
    if r.status_code == 200:
        return r.json().get("sha")
    if r.status_code == 404:
        return None
    raise RuntimeError(f"取 sha 失败 {path}: {r.status_code} {r.text[:200]}")


def put(path, sha, data_b64):
    body = {"message": MSG if not sha else f"{MSG.splitlines()[0]} · {path}",
            "content": data_b64, "branch": BRANCH}
    if sha:
        body["sha"] = sha
    for attempt in range(4):
        try:
            r = requests.put(f"{API}/{path}", headers=HDR, json=body, timeout=180)
        except Exception as e:
            # 大文件 PUT 有时服务端已成功但读取响应超时/断连：回读 raw 比对后视为成功
            print(f"  ~ {path} PUT 断连（{type(e).__name__}），回读校验…")
            time.sleep(2)
            try:
                raw = requests.get(RAW + requests.utils.quote(path), timeout=60).content
                if hashlib.sha256(raw).hexdigest() == hashlib.sha256(base64.b64decode(data_b64)).hexdigest():
                    return sha_of(path)
            except Exception:
                pass
            if attempt >= 3:
                raise
            time.sleep(1.5)
            body["sha"] = sha_of(path)
            continue
        if r.status_code in (200, 201):
            return r.json()["content"]["sha"]
        if r.status_code in (409, 422) and attempt < 3:
            time.sleep(1.5)
            body["sha"] = sha_of(path)
            continue
        raise RuntimeError(f"推 {path} 失败 {r.status_code}: {r.text[:300]}")
    raise RuntimeError(f"推 {path} 重试耗尽")


def main():
    ok, bad, shas = 0, [], {}
    for rel in FILES:
        p = ROOT / rel
        if not p.exists():
            bad.append(rel + "（文件不存在）")
            print("  ✗ 缺文件 " + rel)
            continue
        try:
            sha = sha_of(rel)
            b64 = base64.b64encode(p.read_bytes()).decode()
            new = put(rel, sha, b64)
            ok += 1
            shas[rel] = (new, hashlib.sha256(p.read_bytes()).hexdigest())
            print("  ✓ %-42s %s  %d KB" % (rel, (new or "")[:8], p.stat().st_size // 1024))
        except Exception as e:
            bad.append(rel + "：" + str(e))
            print("  ✗ " + rel + "  " + str(e)[:160])
    print("")
    print("成功 %d / %d" % (ok, len(FILES)))
    if bad:
        print("失败：")
        for b in bad:
            print("  - " + b)
        sys.exit(1)
    mismatch = 0
    for rel, (sha, h) in shas.items():
        got = sha_of(rel)
        raw_ok = True
        if rel.endswith((".pdf", "web/app.js", "技术说明书.pdf")):
            # 大文件用 raw 内容 sha256 再核一次
            try:
                raw = requests.get(RAW + requests.utils.quote(rel), timeout=90).content
                raw_ok = hashlib.sha256(raw).hexdigest() == h
            except Exception:
                raw_ok = False
        if got != sha or not raw_ok:
            mismatch += 1
            print("  ! 回读不一致 " + rel + (" (sha)" if got != sha else " (raw)"))
    print("回读校验：%d / %d 一致" % (len(shas) - mismatch, len(shas)))
    sys.exit(1 if mismatch else 0)


main()