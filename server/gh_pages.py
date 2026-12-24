# -*- coding: utf-8 -*-
"""v0.37.0：把只读分享页发布到 GitHub Pages —— 手机 / 电脑拿到链接都能直接打开。

· 发布位置：仓库 gh-pages 分支  s/<token>/index.html（每个分享页一份自包含 HTML）
· 公网地址：https://jsy114514.github.io/pickscore/s/<token>/
· 凭证：环境变量 GITHUB_TOKEN，或 server/.gh_token 文件（不进 git、不外传）
· 所有函数都不抛异常：网络失败返回 (False, 原因)，调用方照常回退到本机链接 + 离线 HTML
"""
import base64
import os
import pathlib
import re
import threading
import time

import requests

BASE_DIR = pathlib.Path(__file__).resolve().parent
OWNER = "JSY114514"
REPO = "pickscore"
BRANCH = "gh-pages"
API = f"https://api.github.com/repos/{OWNER}/{REPO}"
PAGES_BASE = f"https://{OWNER.lower()}.github.io/{REPO}"
HDR_UA = "pickscore-share-publisher"

_LOCK = threading.Lock()


def _token() -> str:
    t = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if t:
        return t
    try:
        f = BASE_DIR / ".gh_token"
        if f.exists():
            return f.read_text(encoding="utf-8").strip()
    except Exception:
        pass
    return ""


def configured() -> bool:
    return bool(re.fullmatch(r"(ghp_|github_pat_)[A-Za-z0-9_]+", _token() or ""))


def public_url(tok: str) -> str:
    return f"{PAGES_BASE}/s/{tok}/" if re.fullmatch(r"[0-9a-f]{12}", tok or "") else ""


def _headers():
    return {"Authorization": "token " + _token(), "User-Agent": HDR_UA,
            "Accept": "application/vnd.github+json"}


def _api(method, url, **kw):
    kw.setdefault("timeout", (5, 25))
    return requests.request(method, url, headers=_headers(), **kw)


def _ref_exists() -> bool:
    r = _api("GET", f"{API}/git/ref/heads/{BRANCH}")
    return r.status_code == 200


def ensure_branch() -> bool:
    """没有 gh-pages 分支就建一个孤立的（只放分享页，与 main 无关）。"""
    with _LOCK:
        if _ref_exists():
            return True
        idx = ("<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>"
               "<meta name='viewport' content='width=device-width,initial-scale=1'>"
               "<title>谱刻 PICKSCORE · 分享页</title>"
               "<style>body{font-family:system-ui,sans-serif;background:#F4F1EA;color:#1A1D23;"
               "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}"
               "div{text-align:center;line-height:1.8}b{font-size:20px}small{color:#8C93A1}</style></head>"
               "<body><div><b>谱刻 PICKSCORE</b><br><small>这里是曲谱只读分享页 · 请使用完整的分享链接打开</small></div></body></html>")
        b = _api("POST", f"{API}/git/blobs",
                 json={"content": idx, "encoding": "utf-8"}).json().get("sha")
        t = _api("POST", f"{API}/git/trees",
                 json={"tree": [{"path": "index.html", "mode": "100644",
                                 "type": "blob", "sha": b}]}).json().get("sha")
        c = _api("POST", f"{API}/git/commits",
                 json={"message": "init gh-pages for 谱刻 share pages", "tree": t}).json().get("sha")
        r = _api("POST", f"{API}/git/refs", json={"ref": f"refs/heads/{BRANCH}", "sha": c})
        if r.status_code not in (200, 201, 422):
            return False
        try:
            _api("POST", f"{API}/pages", json={"source": {"branch": BRANCH, "path": "/"}})
        except Exception:
            pass
        return True


def _file_sha(tok: str):
    r = _api("GET", f"{API}/contents/s/{tok}/index.html", params={"ref": BRANCH})
    if r.status_code == 200:
        return r.json().get("sha")
    if r.status_code == 404:
        return None
    return False          # 其他错误（限流 / 网络）


def publish(tok: str, html: str):
    """把一份分享页写到 gh-pages 分支（幂等：已有就更新）。返回 (ok, err)。"""
    if not re.fullmatch(r"[0-9a-f]{12}", tok or ""):
        return False, "token 不合法"
    if not configured():
        return False, "未配置 GitHub 发布令牌（server/.gh_token）"
    if not html:
        return False, "空页面"
    try:
        if not _ref_exists():
            if not ensure_branch():
                return False, "gh-pages 分支创建失败"
        for attempt in range(2):
            sha = _file_sha(tok)
            if sha is False:
                return False, "读取远端文件失败"
            body = {"message": f"share {tok} · {time.strftime('%Y-%m-%d %H:%M')}",
                    "content": base64.b64encode(html.encode("utf-8")).decode(),
                    "branch": BRANCH}
            if sha:
                body["sha"] = sha
            r = _api("PUT", f"{API}/contents/s/{tok}/index.html", json=body)
            if r.status_code in (200, 201):
                return True, ""
            if r.status_code in (404, 409, 422) and attempt == 0:
                if r.status_code == 404:
                    ensure_branch()
                time.sleep(0.8)
                continue
            return False, f"GitHub {r.status_code}: {r.text[:120]}"
        return False, "发布重试失败"
    except Exception as e:
        return False, str(e)[:160]


def unpublish(tok: str):
    """取消分享 / 删谱：把 gh-pages 上那份页面删掉（幂等）。返回 (ok, err)。"""
    if not re.fullmatch(r"[0-9a-f]{12}", tok or ""):
        return True, ""
    if not configured():
        return False, "未配置令牌"
    try:
        for attempt in range(2):
            sha = _file_sha(tok)
            if sha is False:
                return False, "读取远端文件失败"
            if not sha:
                return True, ""            # 本来就没有
            r = _api("DELETE", f"{API}/contents/s/{tok}/index.html",
                     json={"message": f"unshare {tok}", "sha": sha, "branch": BRANCH})
            if r.status_code in (200, 204):
                return True, ""
            if r.status_code == 409 and attempt == 0:
                time.sleep(0.6)
                continue
            return False, f"GitHub {r.status_code}: {r.text[:120]}"
        return False, "删除重试失败"
    except Exception as e:
        return False, str(e)[:160]


def fetch_public(tok: str, timeout=10):
    """测试 / 自检用：取公网页面。返回 (status, text)。"""
    try:
        r = requests.get(public_url(tok), timeout=timeout)
        return r.status_code, r.text
    except Exception as e:
        return 0, str(e)


def pages_status():
    """查 GitHub Pages 是否已开启，返回 (enabled, url)。"""
    try:
        r = _api("GET", f"{API}/pages")
        if r.status_code == 200:
            return True, r.json().get("html_url") or PAGES_BASE
    except Exception:
        pass
    return False, ""