# -*- coding: utf-8 -*-
"""推 v0.40.1：取消转谱即时生效。"""
import base64
import pathlib
import sys
import time

import requests

ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
OWNER, REPO, BRANCH = "JSY114514", "pickscore", "main"
API = f"https://api.github.com/repos/{OWNER}/{REPO}/contents"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-push",
       "Accept": "application/vnd.github+json"}

FILES = [
    "server/main.py",
    "server/sep_worker.py",
    "server/beats.py",
    "web/app.js",
    "web/index.html",
    "README.md",
    "技术说明书.md",
    "技术说明书.pdf",
    "研发日志.md",
    "server/README.md",
    "server/tmp/_state_latest.md",
    "server/tmp/_v401_cancel_fast_test.py",
    "server/tmp/_doc_v401.py",
    "server/tmp/_push_v401.py",
]
MSG = """v0.40.1：取消转谱即时生效

- server/main.py：待登记取消 _CANCEL_PENDING；_JOB_OWNER/release_job_slot 取消时立即归还槽位；pg_cancel 连带停掉排队占槽任务；to_wav/download_audio 可 kill；sep_worker.py 子进程分离；transcribe_piano 线程本地取消钩子与各阶段检查点
- server/beats.py：_MODEL_LOCK 包住 beat_this 推理
- web/app.js：postCancel 未命中自动补发
- 测试：_v401_cancel_fast_test.py 26/26、_v24_cancel_api.py 15/15、左右手回归全过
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
        r = requests.put(f"{API}/{path}", headers=HDR, json=body, timeout=180)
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
            shas[rel] = new
            print("  ✓ %-42s %s  %d KB" % (rel, new[:8], p.stat().st_size // 1024))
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
    for rel, sha in shas.items():
        got = sha_of(rel)
        if got != sha:
            mismatch += 1
            print("  ! 回读不一致 " + rel)
    print("回读校验：%d / %d 一致" % (len(shas) - mismatch, len(shas)))
    sys.exit(1 if mismatch else 0)


main()