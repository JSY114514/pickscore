# -*- coding: utf-8 -*-
"""谱刻 PICKSCORE · 自动版本检查 + 自动发布最新版

默认（无参数）：检查并自动修正版本号 → 按需自动构建 Windows 安装包/便携版
→ 推送 main → 同步手机 PWA 到 gh-pages → 建 tag/Release 并上传最新版安装包。

常用：
  python tools/release.py --check        # 只检查版本一致性/远端发布状态，不改文件
  python tools/release.py --no-upload    # 只推源码和构建，不传大体积安装包
  python tools/release.py --rebuild      # 强制重新打包 Windows 安装包
  python tools/release.py --rebuild --force-upload   # 强制重打并重传 Release 资源
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import hashlib
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time
from typing import Iterable

import requests

ROOT = pathlib.Path(__file__).resolve().parents[1]
SERVER = ROOT / "server"
WEB = ROOT / "web"
DIST = ROOT / "dist"
BUILD = DIST / "_build"
PACK_DIR = BUILD / "谱刻PICKSCORE"
TOOLS7Z = DIST / "_tools" / "7Zip" / "7z.exe"
ISCC = DIST / "_tools" / "InnoSetup" / "ISCC.exe"

OWNER, REPO = "JSY114514", "pickscore"
API = f"https://api.github.com/repos/{OWNER}/{REPO}"
PAGES = f"https://{OWNER.lower()}.github.io/{REPO}"
HDR_BASE = {
    "User-Agent": "pickscore-auto-release",
    "Accept": "application/vnd.github+json",
}

PWA_MAP = [
    ("web/index.html", "app/index.html"),
    ("web/app.js", "app/app.js"),
    ("web/style.css", "app/style.css"),
    ("web/manifest.webmanifest", "app/manifest.webmanifest"),
    ("web/sw.js", "app/sw.js"),
    ("web/hw.js", "app/hw.js"),
    ("web/detect-worker.js", "app/detect-worker.js"),
    ("web/bp-worker.js", "app/bp-worker.js"),
    ("web/hft-worker.js", "app/hft-worker.js"),
    ("web/vendor/abcjs-basic-min.js", "app/vendor/abcjs-basic-min.js"),
    ("web/vendor/qrcode.min.js", "app/vendor/qrcode.min.js"),
    ("web/vendor/verovio-toolkit-wasm.js", "app/vendor/verovio-toolkit-wasm.js"),
    ("web/icons/icon-192.png", "app/icons/icon-192.png"),
    ("web/icons/icon-512.png", "app/icons/icon-512.png"),
    ("web/icons/icon-maskable-192.png", "app/icons/icon-maskable-192.png"),
    ("web/icons/icon-maskable-512.png", "app/icons/icon-maskable-512.png"),
    ("web/icons/apple-touch-icon.png", "app/icons/apple-touch-icon.png"),
    ("web/fonts/DMSerifDisplay-Italic.ttf", "app/fonts/DMSerifDisplay-Italic.ttf"),
    ("web/fonts/OFL-DMSerifDisplay.txt", "app/fonts/OFL-DMSerifDisplay.txt"),
]
# v0.68.0：手机离线复音识别（ORT WASM + Basic Pitch 模型）与离线真实音色样本，
# 目录内所有文件递归同步到 gh-pages 的 app/ 下（Capacitor 的 webDir=../web 会自动带上）。
PWA_DIRS = [
    # v0.80.0：app.js 拆出的功能模块（听歌 / 工程包 / 可疑体检 / 更新记录等）必须随 gh-pages 同步
    ("web/modules", "app/modules"),
    ("web/vendor/ort", "app/vendor/ort"),
    ("web/vendor/bp", "app/vendor/bp"),
    # v0.68.2：本地高精度复音模型（hFT-Transformer）与 WebGPU 运行时
    ("web/vendor/hft", "app/vendor/hft"),
    ("web/vendor/ort-webgpu", "app/vendor/ort-webgpu"),
    ("web/samples", "app/samples"),
]


def pwa_map_entries():
    items = list(PWA_MAP)
    for src_dir, dest_dir in PWA_DIRS:
        base = ROOT / src_dir
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and not p.name.startswith("."):
                rel = str(p.relative_to(ROOT)).replace("\\", "/")
                sub = str(p.relative_to(base)).replace("\\", "/")
                items.append((rel, dest_dir + "/" + sub))
    return items


def log(msg: str, color: str | None = None) -> None:
    print(msg, flush=True)


def read_token(arg_token: str | None = None) -> str:
    if arg_token:
        return arg_token.strip()
    env = (os.environ.get("GITHUB_TOKEN") or "").strip()
    if env:
        return env
    for p in (ROOT / ".gh_token", SERVER / ".gh_token"):
        if p.exists():
            t = p.read_text(encoding="utf-8-sig").strip()
            if t:
                return t
    raise SystemExit("未找到 GitHub Token：请设置 GITHUB_TOKEN，或放到 server/.gh_token")


class GitHub:
    def __init__(self, token: str):
        self.s = requests.Session()
        self.s.headers.update(HDR_BASE)
        self.s.headers["Authorization"] = f"token {token}"

    def req(self, method: str, url: str, *, retries: int = 5, timeout: int = 90, **kw):
        last = None
        for attempt in range(1, retries + 1):
            try:
                r = self.s.request(method, url, timeout=timeout, **kw)
                if r.status_code in (429, 500, 502, 503, 504):
                    last = RuntimeError(f"{r.status_code} {r.text[:160]}")
                    time.sleep(min(2 * attempt, 10))
                    continue
                return r
            except requests.RequestException as e:
                last = e
                log(f"  网络失败({attempt}/{retries}) {method} {url}: {type(e).__name__}")
                time.sleep(min(2 * attempt, 10))
        raise RuntimeError(f"{method} {url} 失败: {last}")

    def json(self, method: str, path_or_url: str, **kw):
        url = path_or_url if path_or_url.startswith("http") else API + path_or_url
        r = self.req(method, url, **kw)
        if r.status_code >= 400:
            raise RuntimeError(f"{method} {url} -> {r.status_code}: {r.text[:260]}")
        return r.json() if r.text else {}

    def ref_sha(self, branch: str) -> tuple[str, str]:
        ref = self.json("GET", f"/git/ref/heads/{branch}")
        head = ref["object"]["sha"]
        commit = self.json("GET", f"/git/commits/{head}")
        return head, commit["tree"]["sha"]

    def remote_tree(self, branch: str) -> tuple[str, str, dict[str, str]]:
        head, tree_sha = self.ref_sha(branch)
        tree = self.json("GET", f"/git/trees/{tree_sha}?recursive=1")
        blobs = {x["path"]: x["sha"] for x in tree.get("tree", []) if x.get("type") == "blob"}
        return head, tree_sha, blobs


# ---------------- 版本检查与自动修正 ----------------

def local_version() -> str:
    src = (SERVER / "main.py").read_text(encoding="utf-8")
    m = re.search(r'CACHE_VERSION\s*=\s*"([0-9]+(?:\.[0-9]+)+)"', src)
    if not m:
        raise SystemExit("server/main.py 缺少 CACHE_VERSION")
    return m.group(1)


def _sub_once(text: str, pattern: str, repl: str, flags: int = 0) -> str:
    return re.sub(pattern, repl, text, count=1, flags=flags)


def artifact_stats(ver: str) -> dict | None:
    setup = DIST / f"谱刻PICKSCORE-v{ver}-Windows安装包.exe"
    portable = DIST / f"谱刻PICKSCORE-v{ver}-Windows便携版.exe"
    if not (setup.exists() and portable.exists()):
        return None
    mb = setup.stat().st_size / (1024 * 1024)
    extract_gb = 1.3
    try:
        total = sum(p.stat().st_size for p in PACK_DIR.rglob("*") if p.is_file())
        if total > 0:
            extract_gb = round(total / (1024 ** 3), 1)
    except Exception:
        pass
    apk = DIST / f"谱刻PICKSCORE-v{ver}-Android.apk"
    apk_mb = round(apk.stat().st_size / (1024 * 1024), 1) if apk.exists() else 0
    return {"setup": setup, "portable": portable, "mb": mb, "gb": extract_gb,
            "apk": apk if apk.exists() else None, "apk_mb": apk_mb}


def check_versions(ver: str) -> list[str]:
    issues: list[str] = []
    main = (SERVER / "main.py").read_text(encoding="utf-8")
    for label, pat in [
        # v0.80.0：匹配完整版本串（含 -dev 后缀），避免把 0.80.0-dev 的前缀误判成 0.80.0
        ("main.py FastAPI version", r'FastAPI\([^\n]*?version="([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)"'),
        ("main.py health version", r'"version"\s*:\s*"([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)"'),
    ]:
        m = re.search(pat, main)
        if not m or m.group(1) != ver:
            issues.append(f"{label} = {m.group(1) if m else '缺失'}（应为 {ver}）")
    idx = (WEB / "index.html").read_text(encoding="utf-8")
    vtoken = r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?"
    idx_vers = set(re.findall(rf'\?v=({vtoken})', idx))
    idx_vers |= set(re.findall(rf'id="verTag"[^>]*>v?({vtoken})', idx))
    idx_vers |= set(re.findall(rf'谱刻 PICKSCORE · v?({vtoken})', idx))
    if idx_vers and idx_vers != {ver}:
        issues.append(f"web/index.html 版本 = {sorted(idx_vers)}（应为 {ver}）")
    sw = (WEB / "sw.js").read_text(encoding="utf-8")
    m = re.search(rf"pickscore-pwa-v({vtoken})", sw)
    if not m or m.group(1) != ver:
        issues.append(f"web/sw.js 缓存版本 = {m.group(1) if m else '缺失'}（应为 {ver}）")
    sw_vers = set(re.findall(rf'\?v=({vtoken})', sw))
    if sw_vers and sw_vers != {ver}:
        issues.append(f"web/sw.js 资源版本 = {sorted(sw_vers)}（应为 {ver}）")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    m = re.search(rf"## 下载安装（v({vtoken})）", readme)
    if not m or m.group(1) != ver:
        issues.append(f"README 下载区版本 = {m.group(1) if m else '缺失'}（应为 {ver}）")
    # 音色样本 manifest 的版本号也跟随发布版本
    try:
        mp = WEB / "samples" / "manifest.json"
        if mp.exists():
            m = re.search(r'"version"\s*:\s*"([^"]+)"', mp.read_text(encoding="utf-8"))
            if not m or m.group(1) != ver:
                issues.append(f"web/samples/manifest.json 版本 = {m.group(1) if m else '缺失'}（应为 {ver}）")
    except OSError:
        pass
    # v0.80.0：移动端工程版本号也纳入发布前检查（APK 版本号/版本名漏改会导致覆盖安装失败或商店升级异常）
    try:
        gradle = (ROOT / "mobile/android/app/build.gradle").read_text(encoding="utf-8")
        m = re.search(r'versionName\s+"([^"]+)"', gradle)
        if not m or m.group(1) != ver:
            issues.append(f"Android versionName = {m.group(1) if m else '缺失'}（应为 {ver}）")
        want_code = int(ver.split(".")[0]) * 10000 + int(ver.split(".")[1]) * 100 + int(ver.split(".")[2])
        m = re.search(r'versionCode\s+(\d+)', gradle)
        if not m or int(m.group(1)) != want_code:
            issues.append(f"Android versionCode = {m.group(1) if m else '缺失'}（应为 {want_code}）")
        m = re.search(r'"version"\s*:\s*"([^"]+)"', (ROOT / "mobile/package.json").read_text(encoding="utf-8"))
        if not m or m.group(1) != ver:
            issues.append(f"mobile/package.json 版本 = {m.group(1) if m else '缺失'}（应为 {ver}）")
    except OSError as e:
        issues.append(f"移动端版本检查失败：{e}")
    # 文档提醒（不阻塞）
    for doc, label in [("研发日志.md", "研发日志"), ("技术说明书.md", "技术说明书")]:
        p = ROOT / doc
        if p.exists() and f"v{ver}" not in p.read_text(encoding="utf-8", errors="ignore"):
            issues.append(f"提示：{label} 尚未出现 v{ver} 字样")
    return issues


def sync_versions(ver: str, *, stats: dict | None = None, quiet: bool = False) -> list[str]:
    """把派生版本号与下载链接统一成 canonical ver；返回修改的文件。"""
    changed: list[str] = []

    def save_if(rel: str, old: str, new: str):
        if old != new:
            (ROOT / rel).write_text(new, encoding="utf-8")
            changed.append(rel)

    vtoken_old = r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?"
    # main.py：所有版本字符串统一（兼容 -dev 开发后缀）
    rel = "server/main.py"
    old = (ROOT / rel).read_text(encoding="utf-8")
    new = old
    new = re.sub(rf'(FastAPI\([^\n]*?version="){vtoken_old}(")', rf"\g<1>{ver}\g<2>", new)
    new = re.sub(rf'("version"\s*:\s*"){vtoken_old}(")', rf"\g<1>{ver}\g<2>", new)
    new = re.sub(rf"(谱刻后端 v){vtoken_old}", rf"\g<1>{ver}", new)
    new = re.sub(rf"(谱刻后端 ){vtoken_old}( 启动)", rf"\g<1>{ver}\g<2>", new)
    save_if(rel, old, new)

    # web/index.html
    rel = "web/index.html"
    old = (ROOT / rel).read_text(encoding="utf-8")
    new = old
    new = re.sub(rf"(\?v=){vtoken_old}", rf"\g<1>{ver}", new)
    new = re.sub(rf'(id="verTag"[^>]*>v?){vtoken_old}', rf"\g<1>{ver}", new)
    new = re.sub(rf"(谱刻 PICKSCORE · v?){vtoken_old}", rf"\g<1>{ver}", new)
    save_if(rel, old, new)

    # web/sw.js
    rel = "web/sw.js"
    old = (ROOT / rel).read_text(encoding="utf-8")
    new = re.sub(rf"pickscore-pwa-v{vtoken_old}", f"pickscore-pwa-v{ver}", old)
    new = re.sub(rf"(\?v=){vtoken_old}", rf"\g<1>{ver}", new)
    save_if(rel, old, new)

    try:
        rel = "web/samples/manifest.json"
        if (ROOT / rel).exists():
            old = (ROOT / rel).read_text(encoding="utf-8")
            new = re.sub(r'("version"\s*:\s*")[^"]+(")', rf"\g<1>{ver}\g<2>", old, count=1)
            save_if(rel, old, new)
    except OSError:
        pass

    # mobile 工程版本（v0.80.0：避免 APK 版本号与发布版本不一致）
    try:
        rel = "mobile/package.json"
        old = (ROOT / rel).read_text(encoding="utf-8")
        new = re.sub(r'("version"\s*:\s*")[^"]+(")', rf"\g<1>{ver}\g<2>", old, count=1)
        save_if(rel, old, new)
        rel = "mobile/android/app/build.gradle"
        old = (ROOT / rel).read_text(encoding="utf-8")
        parts = [int(x) for x in ver.split(".")[:3]]
        code = parts[0] * 10000 + parts[1] * 100 + parts[2]
        new = re.sub(r"versionCode\s+\d+", f"versionCode {code}", old, count=1)
        new = re.sub(r'versionName\s+"[^"]+"', f'versionName "{ver}"', new, count=1)
        save_if(rel, old, new)
    except OSError:
        pass

    # README 下载区
    rel = "README.md"
    old = (ROOT / rel).read_text(encoding="utf-8")
    new = old
    m = re.search(rf"(## 下载安装（v)[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(）.*?)(?=\n## |\Z)", new, flags=re.S)
    if m:
        section = m.group(0)
        section = re.sub(rf"v{vtoken_old}", f"v{ver}", section)
        if stats:
            mb_txt = str(int(round(stats["mb"])))
            gb_txt = f"{stats['gb']:.1f}"
            section = re.sub(r"约 [0-9]+(?:\.[0-9]+)? MB", f"约 {mb_txt} MB", section)
            section = re.sub(r"解压后约 [0-9.]+ GB", f"解压后约 {gb_txt} GB", section)
            if stats.get("apk"):
                apk_mb = stats["apk"].stat().st_size / 1048576
                code = int(ver.split(".")[0]) * 10000 + int(ver.split(".")[1]) * 100 + int(ver.split(".")[2])
                section = re.sub(r"（[0-9.]+ MB，versionCode \d+）", f"（{apk_mb:.2f} MB，versionCode {code}）", section)
        new = new[:m.start()] + section + new[m.end():]
    save_if(rel, old, new)

    # 打包目录里的使用说明（若已存在）
    note = PACK_DIR / "使用说明.txt"
    if note.exists():
        old = note.read_text(encoding="utf-8")
        new = re.sub(rf"v{vtoken_old}", f"v{ver}", old)
        if stats:
            new = re.sub(r"解压后约 [0-9.]+ GB", f"解压后约 {stats['gb']:.1f} GB", new)
            new = re.sub(r"约 [0-9]+(?:\.[0-9]+)? GB", f"约 {stats['gb']:.1f} GB", new)
        if new != old:
            note.write_text(new, encoding="utf-8")
            changed.append("dist/_build/谱刻PICKSCORE/使用说明.txt")
    if changed and not quiet:
        log("已自动同步版本信息：" + "、".join(changed))
    return changed


# ---------------- 推送 main ----------------

def collect_local_files() -> dict[str, pathlib.Path]:
    out: dict[str, pathlib.Path] = {}
    skip_root_dirs = {
        ".git", ".venv", "dist", "曲谱", "maestro", "node_modules", "__pycache__",
        "tmp", "logs", "models", "bin", "_debug", "_ref", "cache", "mobile_npm_cache",
    }
    skip_names = {
        ".gh_token", "tmp_jianpu.html", "full_jianpu_preview.html", "Thumbs.db",
        "desktop.ini", "settings.json", "_move.log", "local.properties", "keystore.properties",
    }
    # 注意：web/vendor 下的 .onnx 是前端离线模型（Basic Pitch / hFT），必须随源码一起推送，
    # 只跳过根目录下的大模型权重（由 skip_root_dirs 的 models / _ref 控制）。
    skip_ext = {".pyc", ".pth", ".pt", ".log", ".err", ".out", ".exe", ".7z",
                ".apk", ".aab", ".jks", ".keystore"}

    def allowed(rel_parts: list[str], name: str) -> bool:
        if name in skip_names or name.startswith(".gh_token"):
            return False
        if pathlib.Path(name).suffix.lower() in skip_ext:
            return False
        if rel_parts and rel_parts[0] in skip_root_dirs:
            return False
        # mobile 只推 Capacitor 工程源码与配置，不推 node_modules / Gradle 缓存 / 构建产物 /
        # cap sync 复制进去的网页副本 / 本机签名密钥
        if rel_parts and rel_parts[0] == "mobile":
            bad_parts = {"node_modules", ".gradle", "build", "Pods", ".cxx", "captures",
                         "xcuserdata", "keystore"}
            if any(x in bad_parts for x in rel_parts):
                return False
            if len(rel_parts) >= 2 and rel_parts[1] in {"android", "ios"} and name in {
                "capacitor.config.json", "capacitor.plugins.json", "config.xml",
            }:
                return False
            rel_s = "/".join(rel_parts)
            for pref in ("mobile/android/app/src/main/assets/public",
                         "mobile/android/app/src/main/assets/capacitor.config.json",
                         "mobile/android/app/src/main/assets/capacitor.plugins.json",
                         "mobile/android/app/src/main/res/xml/config.xml",
                         "mobile/android/capacitor-cordova-android-plugins",
                         "mobile/ios/App/App/public", "mobile/ios/App/App/capacitor",
                         "mobile/ios/App/App/config.xml",
                         "mobile/ios/capacitor-cordova-ios-plugins", "mobile/ios/App/CapApp-SPM/.build"):
                if rel_s == pref or rel_s.startswith(pref + "/"):
                    return False
        # server 目录只推源码与文档，不推 .venv/tmp/模型/缓存/本地数据
        if rel_parts and rel_parts[0] == "server":
            if len(rel_parts) >= 2 and rel_parts[1] in {
                ".venv", "tmp", "logs", "models", "bin", "_debug", "_ref", "cache",
                "scores", "shares", "__pycache__",
            }:
                return False
            if len(rel_parts) == 1 and (name.startswith("_") or name == ".gh_token"):
                return False
        if len(rel_parts) >= 2 and rel_parts[0] == "tools" and "node_modules" in rel_parts:
            return False
        return True

    for p in ROOT.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(ROOT)
        parts = list(rel.parts[:-1])
        if not allowed(parts, p.name):
            continue
        out["/".join(rel.parts)] = p
    return out


def git_blob_sha(path: pathlib.Path) -> str:
    data = path.read_bytes()
    h = hashlib.sha1()
    h.update(f"blob {len(data)}\0".encode())
    h.update(data)
    return h.hexdigest()


def push_main(gh: GitHub, ver: str) -> str:
    head, tree_sha, remote = gh.remote_tree("main")
    files = collect_local_files()
    entries = []
    uploaded = 0
    for rel, path in sorted(files.items()):
        try:
            sha = git_blob_sha(path)
        except OSError as e:
            log(f"  跳过不可读文件 {rel}: {e}")
            continue
        if remote.get(rel) == sha:
            continue
        data = path.read_bytes()
        if len(data) > 95 * 1024 * 1024:
            log(f"  跳过超过 95MB 的单文件 {rel}（{len(data)/1048576:.0f} MB）")
            continue
        blob = gh.json("POST", "/git/blobs", json={
            "content": base64.b64encode(data).decode(), "encoding": "base64"
        })
        entries.append({"path": rel, "mode": "100644", "type": "blob", "sha": blob["sha"]})
        uploaded += 1
        log(f"  + {rel}")
    if not entries:
        log("main 已是最新（无需提交）")
        return head
    tree = gh.json("POST", "/git/trees", json={"base_tree": tree_sha, "tree": entries})
    commit = gh.json("POST", "/git/commits", json={
        "message": f"v{ver} 自动发布：同步最新版（{uploaded} 个文件）",
        "tree": tree["sha"], "parents": [head],
    })
    r = gh.req("PATCH", f"{API}/git/refs/heads/main", json={
        "sha": commit["sha"], "force": False
    })
    if r.status_code >= 400:
        raise RuntimeError(f"更新 main 失败 {r.status_code}: {r.text[:240]}")
    log(f"已推送 main：{uploaded} 个文件，提交 {commit['sha'][:7]}")
    return commit["sha"]


# ---------------- PWA 同步 ----------------

def publish_pwa(gh: GitHub, ver: str) -> None:
    """把手机 PWA 资源同步到 gh-pages。

    v0.77.0：新增 390 个音色样本后，逐文件 GET + PUT Contents API 需要 780+ 次请求、
    单次发布拖到 30 分钟以上；改为 Git Data API 批量提交（blob → tree → commit → ref），
    一次提交同步全部差异文件，语义与逐文件一致且可重入。
    """
    r = gh.req("GET", f"{API}/git/ref/heads/gh-pages")
    if r.status_code == 404:
        log("gh-pages 分支不存在，跳过手机 PWA 同步")
        return
    if r.status_code >= 400:
        raise RuntimeError(f"读取 gh-pages 失败: {r.status_code}")
    head, tree_sha, remote = gh.remote_tree("gh-pages")
    entries = []
    changed = 0
    for src_rel, dest in pwa_map_entries():
        src = ROOT / src_rel
        if not src.exists():
            log(f"  PWA 跳过缺失文件 {src_rel}")
            continue
        local_sha = git_blob_sha(src)
        if remote.get(dest) == local_sha:
            continue
        data = src.read_bytes()
        if len(data) > 95 * 1024 * 1024:
            log(f"  PWA 跳过超过 95MB 的单文件 {dest}（{len(data)/1048576:.0f} MB）")
            continue
        blob = gh.json("POST", "/git/blobs", json={
            "content": base64.b64encode(data).decode(), "encoding": "base64"
        })
        entries.append({"path": dest, "mode": "100644", "type": "blob", "sha": blob["sha"]})
        changed += 1
        log(f"  PWA + {dest}")
    if not entries:
        log("手机 PWA 已最新")
        return
    tree = gh.json("POST", "/git/trees", json={"base_tree": tree_sha, "tree": entries})
    commit = gh.json("POST", "/git/commits", json={
        "message": f"v{ver} 自动同步手机 PWA（{changed} 个文件）",
        "tree": tree["sha"], "parents": [head],
    })
    pr = gh.req("PATCH", f"{API}/git/refs/heads/gh-pages", json={
        "sha": commit["sha"], "force": False
    })
    if pr.status_code >= 400:
        raise RuntimeError(f"更新 gh-pages 失败 {pr.status_code}: {pr.text[:200]}")
    log(f"手机 PWA 已同步 {changed} 个文件（提交 {commit['sha'][:7]}）")
    # v0.70.2：APK 增至 49 MB 后 Contents API / Git Data API 均 422（输入过大），
    # 改为在 Release 里同时上传固定名资源 pickscore-android.apk，
    # 网页与 App 内下载统一指向 releases/latest/download/pickscore-android.apk（见 publish_release）。


# ---------------- 构建 Windows 安装包 / 便携版 ----------------

def needs_build(ver: str, force: bool = False) -> tuple[bool, str]:
    setup = DIST / f"谱刻PICKSCORE-v{ver}-Windows安装包.exe"
    portable = DIST / f"谱刻PICKSCORE-v{ver}-Windows便携版.exe"
    if force:
        return True, "--rebuild"
    if not (setup.exists() and portable.exists()):
        return True, "当前版本安装包不存在"
    exe_mtime = min(setup.stat().st_mtime, portable.stat().st_mtime)
    latest_src = 0.0
    latest_name = ""
    for base in (WEB,):
        for p in base.rglob("*"):
            if p.is_file() and p.stat().st_mtime > latest_src:
                latest_src, latest_name = p.stat().st_mtime, str(p.relative_to(ROOT))
    for p in SERVER.glob("*.py"):
        if p.name.startswith("_") or p.name.startswith("bench"):
            continue
        if p.stat().st_mtime > latest_src:
            latest_src, latest_name = p.stat().st_mtime, str(p.relative_to(ROOT))
    if latest_src > exe_mtime:
        return True, f"源码更新更晚（{latest_name}）"
    return False, "安装包已是最新"


def render_iss(tpl_name: str, ver: str, stats_gb: float) -> pathlib.Path:
    tpl = (ROOT / "tools" / tpl_name).read_text(encoding="utf-8")
    outbase = (f"谱刻PICKSCORE-v{ver}-Windows安装包" if "portable" not in tpl_name
               else f"谱刻PICKSCORE-v{ver}-Windows便携版")
    repl = {
        "{{VERSION}}": ver,
        "{{OUTBASE}}": outbase,
        "{{EXTRACT_GB}}": f"{stats_gb:.1f}",
        "{{NEED_APP_MB}}": "2200",
        "{{NEED_TMP_MB}}": "700",
    }
    for k, v in repl.items():
        tpl = tpl.replace(k, v)
    dest = BUILD / tpl_name.replace(".tpl", "")
    dest.write_text(tpl, encoding="utf-8-sig")
    return dest


def build_windows(ver: str) -> dict:
    if not PACK_DIR.exists():
        raise SystemExit(
            f"未找到打包目录 {PACK_DIR}。请先保留 dist/_build/谱刻PICKSCORE 运行环境后再自动构建。"
        )
    for exe in (TOOLS7Z, ISCC):
        if not exe.exists():
            raise SystemExit(f"缺少构建工具：{exe}")
    log("开始自动构建 Windows 安装包（约 5–8 分钟）…")

    # 1) 把最新 web 与 server 代码同步进打包目录
    web_dst = PACK_DIR / "web"
    if web_dst.exists():
        shutil.rmtree(web_dst)
    shutil.copytree(WEB, web_dst)
    srv_dst = PACK_DIR / "server"
    srv_dst.mkdir(parents=True, exist_ok=True)
    for p in SERVER.glob("*.py"):
        if p.name.startswith("_") or p.name.startswith("bench"):
            continue
        shutil.copy2(p, srv_dst / p.name)
    # v0.67.1：清掉打包目录里历史遗留的开发/测试脚本与日志，安装包里不带开发杂物
    for q in list(srv_dst.iterdir()):
        if q.is_file() and (q.name.startswith("_") or q.name.startswith("bench")):
            q.unlink(missing_ok=True)
    stale_bat = srv_dst / "启动.bat"
    if stale_bat.exists():
        stale_bat.unlink()
    for extra in ("README.md", "requirements.txt"):
        if (SERVER / extra).exists():
            shutil.copy2(SERVER / extra, srv_dst / extra)
    # v0.67.1：使用说明与启动脚本以 tools/pack_assets 为源（修掉乱码与过时的手机端说明）
    pack_assets = ROOT / "tools" / "pack_assets"
    for legacy in ("启动拾谱.bat", "拾谱.ico", "拾谱启动器.exe"):
        q = PACK_DIR / legacy
        if q.exists():
            q.unlink()
    if pack_assets.is_dir():
        for name in ("使用说明.txt", "启动谱刻.bat", "创建桌面快捷方式.bat", "谱刻.ico", "谱刻启动器.exe"):
            srcp = pack_assets / name
            if srcp.exists():
                shutil.copy2(srcp, PACK_DIR / name)
    # v0.64.0：手机连接电脑后端需要监听局域网（0.0.0.0）。
    # 启动脚本是 GBK/UTF-8 混合历史文件，直接按字节替换 ASCII 参数最稳妥。
    for bat in (PACK_DIR / "启动谱刻.bat", srv_dst / "启动.bat"):
        if bat.exists():
            raw = bat.read_bytes()
            raw = raw.replace(b"--host 127.0.0.1", b"--host 0.0.0.0")
            bat.write_bytes(raw)
    for d in ("cache", "logs", "scores", "shares", "tmp", "bin"):
        q = srv_dst / d
        if q.exists():
            shutil.rmtree(q)
        q.mkdir(parents=True, exist_ok=True)
    # 清理 __pycache__ / pyc
    for q in PACK_DIR.rglob("__pycache__"):
        if q.is_dir():
            shutil.rmtree(q, ignore_errors=True)
    for q in PACK_DIR.rglob("*.pyc"):
        q.unlink(missing_ok=True)

    # 2) 体积估算（解压后）
    total = sum(p.stat().st_size for p in PACK_DIR.rglob("*") if p.is_file())
    gb = round(total / (1024 ** 3), 1)

    # 3) 更新使用说明里的版本与体积
    note = PACK_DIR / "使用说明.txt"
    if note.exists():
        txt = note.read_text(encoding="utf-8")
        txt = re.sub(r"v[0-9]+\.[0-9]+\.[0-9]+", f"v{ver}", txt)
        txt = re.sub(r"解压后约 [0-9.]+ GB", f"解压后约 {gb:.1f} GB", txt)
        txt = re.sub(r"约 [0-9]+(?:\.[0-9]+)? GB", f"约 {gb:.1f} GB", txt)
        note.write_text(txt, encoding="utf-8")

    # 4) 7z 归档（从打包目录内部打包，避免多套一层）
    archive = BUILD / "PICKSCORE.7z"
    if archive.exists():
        archive.unlink()
    items = [p.name for p in PACK_DIR.iterdir() if p.name != "服务器"]
    log("7z 压缩中…")
    with open(BUILD / "7z_pack.log", "wb") as logf:
        subprocess.run(
            [str(TOOLS7Z), "a", "-t7z", "-mx=5", "-mmt=16", str(archive), *items],
            cwd=str(PACK_DIR), stdout=logf, stderr=subprocess.STDOUT, check=True,
        )
    log(f"7z 归档完成：{archive.stat().st_size / 1048576:.2f} MB")

    # 5) 生成 iss 并编译两个安装包
    results = {}
    for tpl, label in (("installer.iss.tpl", "安装包"), ("portable.iss.tpl", "便携版")):
        iss = render_iss(tpl, ver, gb)
        log(f"编译 {label}…")
        with open(BUILD / f"iscc_{label}.log", "wb") as logf:
            subprocess.run(
                [str(ISCC), str(iss)], cwd=str(BUILD),
                stdout=logf, stderr=subprocess.STDOUT, check=True,
            )
        exe = DIST / f"谱刻PICKSCORE-v{ver}-Windows{label}.exe"
        if not exe.exists():
            raise RuntimeError(f"编译后未找到 {exe}")
        results[label] = exe
        log(f"完成 {label}：{exe.name}（{exe.stat().st_size / 1048576:.2f} MB）")
    return results


# ---------------- Release & 上传 ----------------

def release_body(ver: str, stats: dict) -> str:
    mb = int(round(stats["mb"]))
    gb = f"{stats['gb']:.1f}"
    apk_mb = stats.get("apk_mb") or 0
    apk_line = f"约 {apk_mb:.1f} MB" if apk_mb else "待构建"
    return f"""## 谱刻 PICKSCORE v{ver}

> 自动发布 · {time.strftime('%Y-%m-%d %H:%M')}（UTC+8）

### 下载
- **Windows 一键安装包（推荐）**：`PICKSCORE-v{ver}-Windows-Setup.exe`（约 {mb} MB，解压后约 {gb} GB）。
- **Windows 便携一键启动版**：`PICKSCORE-v{ver}-Windows-Portable.exe`（约 {mb} MB，不写注册表、不带卸载器）。
- **安卓原生 App（APK）**：`PICKSCORE-v{ver}-Android.apk`（{apk_line}，直接安装到安卓手机，不是网页快捷方式）。
- **iPhone / iPad 与网页版**：<{PAGES}/app/>（iPhone 用 Safari「添加到主屏幕」；iOS 原生工程已随源码提供，需在 macOS + Xcode 上构建签名）。

### 说明
- Android APK 内置完整离线版，断网也能看谱 / 专业谱面 / 试听 / 跟弹 / 用本机曲谱库；支持 WebGPU 的机型默认用 Sony hFT-Transformer 做本地高精度复音识别（长曲或无 WebGPU 自动回退 Basic Pitch），本地识别和导入 MIDI 都能在手机上直接生成并排版专业谱面。
- **连接电脑（局域网 / 出门流量）**：局域网 HTTP 访问默认关闭；先在同一 Wi-Fi 的电脑端点「手机连接」→「开启局域网连接」，再用手机 App「连接电脑」扫码或打开弹窗里的局域网地址即可（关闭开关立即撤销局域网访问）。出门没有 Wi-Fi 时，在电脑端点「远程连接」开启 Cloudflare 官方加密隧道，再用 App 扫二维码即可经流量连接电脑，解锁电脑算力转谱、改谱、指法、分谱和专业谱面。远程通道只允许 Cloudflare 官方隧道（自动校验签名，绝不回退到第三方中转），一次性令牌仅在本机生成，支持随时关闭；电脑端追加 CORS 白名单、Origin/CSRF 校验、代理头 fail-closed、安全响应头与限流防爆破。
- **v0.80.0 听歌模式与后台播放**：曲谱库可一键直接播放（独立全屏听歌播放器：上一首 / 下一首、列表循环 / 单曲循环 / 随机、定时关闭、进度拖动、音量与倍速、记住播放位置）。修复听歌总时长公式（不再把网格格数当秒）、暂停后当前时长归零、播放中切音色误切下一首、未选单曲循环却卡单曲、主试听循环 / A–B 段干扰听歌等；Android 原生新增 `PlaybackService` 前台服务 + 系统 `MediaSession` + 常驻通知栏 / 锁屏控制与播放 WakeLock（Java 编译通过、浏览器 mock 回归 21/21；**本机无安卓真机，锁屏 / 通知栏 / 1 小时后台 / 蓝牙来电尚未真机复验**）。
- **v0.80.0 音色与试听**：弦乐 / 小提琴 / 大提琴 / 管风琴 / 长笛 / 单簧管 6 种持续音色重新渲染 5.0 秒真实样本（720 个离线 MP3 共约 24.2 MB），加入独立长收尾 / 短音跳过慢起音 / 低湿声包络，解决延音糊成一片与“突突突”断句；分享页试听改用真实钢琴采样（不再用三角波合成主音）。
- **v0.80.0 改谱与谱面**：改谱瀑布流方向改为自上而下掉落并补画倚音小条（虚线 + 音名，点击选中主音）；改谱小键盘对齐真实 88 键（每八度 2+3 黑键、A0–C8 边界、当前音自动在窗口内高亮）；五线谱和弦点哪个音只红哪个音、体检清单只标红当前一个音，简谱悬停不再变色；本地 127.0.0.1 不再被旧 Service Worker 缓存卡住。
- **v0.80.0 简谱与排版**：延音弧重做（跨小节 / 带指法弧不再抬成斜桥大拱，两端等高贴层小弧 v3）；修复简谱每系统左缘的橙色幽灵对齐条（`data-jp-joint="v2"`，旧缓存自动重排）；宽和弦手锁放宽 + 同手宽和弦自动琶音识别，非琶音同手同刻 ≤12 半音，《溯》可疑音符体检 169 → 0；手机 320 / 390 宽度顶栏按钮不溢出，触屏关闭毛玻璃并跳过离屏绘制。
- **v0.80.0 其他体验**：产品图标保留原图形与配色、仅改圆角 squircle 并同步三端；改谱自动草稿恢复 + 120 步撤销重做；`.pks` 工程包导出 / 导入；资源护栏（低内存 / 磁盘 503、取消即释放槽位、孤儿任务清理）；MIDI 全局连接状态胶囊 + 独立「MIDI 音色扩展」虚拟音源（88 键采样全覆盖、加载进度）；分享页 / 曲谱库 / 手机离线专业谱面继续保留。
- **v0.80.0 已知限制（如实说明）**：① 安卓原生后台播放 / 蓝牙 MIDI / 扫码等本机无真机，只完成 Java 编译、Manifest 校验与浏览器 mock 测试，真机行为待安装后复验；② 手机快速滑动分块渲染优化已加离屏跳过 / 绘制隔离 / 关触屏毛玻璃，仍需真机复验；③ MIDI 低延迟目前为 Web 侧 `interactive` 通道 + 延迟诊断 + 延迟优先，原生的 AAudio / Oboe / WASAPI 独立音源与有线 ≤20ms 实测基准尚未实现；④ 简谱整体版式大改与 `app.js` 主体拆分留待后续专项。
- 试听音色扩到 24 种（8 台真实钢琴逐键实录 + 电钢 / 羽管键琴 / 管风琴 / 竖琴 / 小提琴 / 大提琴 / 长笛 / 单簧管 / 颤音琴 / 弦乐 / 古筝 / 八音盒等），PWA 与 APK 内置 720 个离线样本（约 24.2 MB），断网可切换。
- 安卓 App 新增原生 MIDI 桥接：支持 BLE 蓝牙 MIDI 键盘直连与 USB / 系统 MIDI 键盘（首次连接需授权蓝牙 / 定位）；试音、改谱、跟弹评分与 88 键高亮链路与网页版一致。
- **简谱版式（v0.78.0）**：正常简谱严格按五线谱大谱表翻译——右手一行 + 左手一行（单手分谱一行），不再自动排成 3 / 4 行的多手联弹；需要多声部拆行时点简谱工具栏的「多手联弹」独立面板，由用户自己选择「每手 2 行 / 每手 3 行」，选择会记住并随曲谱保存。旧曲谱库里缓存的 3 / 4 行简谱打开时自动按标准双行重排；打印 / 导出同步当前版式。
- **在线改谱体验（v0.79.0）**：① 五线谱和弦点哪个音就选中哪个音（面板标题与和弦 chip 同步高亮），不再总落到最低音；② 屏幕琴键自动跟随当前选中音所在的两个八度并高亮当前音 / 同拍和弦音；③ 改谱面板可按住标题栏（`⠿` 手柄）拖动，桌面与手机都不再挡住要改的音符，拖动后继续点其它音保持位置，面板限制在视口内并可内部滚动；④ 「＋加音」不再写死 +12 半音，点一下后在屏幕琴键或 MIDI 键盘上按哪个音就加哪个单音的当前拍音（重复音高会提示，连音组继承组号）；「＋插单音」后面有休止就直接填进休止、其他音不动，紧邻下一音才顺延；⑤ 删掉音后面板关闭时右下角出现「↶ 撤销」悬浮按钮，`Ctrl/⌘+Z` 撤销、`Ctrl/⌘+Shift+Z` / `Ctrl+Y` 重做随时可用，并修掉在途重排旧回执覆盖刚撤销状态导致「撤回无效」的竞态。验证：`_v079_edit_test.js` 28/28（真后端 + Chromium headless，含 390px 手机面板与延迟回执竞态）。
- Windows 安装包已内置 Python 3.11、模型与 ffmpeg，无需另装环境；目标盘建议预留 2 GB。
- 源码与完整文档：<https://github.com/{OWNER}/{REPO}>
"""


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_release(gh: GitHub, ver: str, body: str) -> dict:
    tag = f"v{ver}"
    r = gh.req("GET", f"{API}/releases/tags/{tag}")
    if r.status_code == 200:
        rel = r.json()
        if rel.get("body") != body or rel.get("name") != f"v{ver}":
            rel = gh.json("PATCH", f"/releases/{rel['id']}", json={
                "name": f"v{ver}", "body": body, "make_latest": "true",
            })
        return rel
    if r.status_code != 404:
        raise RuntimeError(f"查询 Release 失败 {r.status_code}: {r.text[:200]}")
    # 建 tag（若不存在）
    tr = gh.req("GET", f"{API}/git/ref/tags/{tag}")
    if tr.status_code == 404:
        head, _ = gh.ref_sha("main")
        gh.json("POST", "/git/refs", json={"ref": f"refs/tags/{tag}", "sha": head})
    log(f"新建 Release {tag}")
    return gh.json("POST", "/releases", json={
        "tag_name": tag, "target_commitish": "main", "name": f"v{ver}",
        "body": body, "draft": False, "prerelease": False, "make_latest": "true",
    })


def upload_asset(gh: GitHub, upload_url: str, file: pathlib.Path, name: str, sha: str) -> None:
    upload_url = upload_url.split("{", 1)[0]
    size_mb = file.stat().st_size / 1048576
    for attempt in range(1, 4):
        try:
            with open(file, "rb") as f:
                r = requests.post(
                    upload_url, params={"name": name},
                    headers={
                        "Authorization": gh.s.headers["Authorization"],
                        "User-Agent": HDR_BASE["User-Agent"],
                        "Accept": "application/vnd.github+json",
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(file.stat().st_size),
                    },
                    data=f, timeout=(30, 3600),
                )
            if r.status_code in (201, 200):
                digest = (r.json().get("digest") or "")
                if digest and digest != f"sha256:{sha}":
                    raise RuntimeError(f"上传后 digest 不一致: {digest}")
                log(f"  ✓ 上传 {name}（{size_mb:.1f} MB）")
                return
            log(f"  上传 {name} 失败 {r.status_code}（{attempt}/3）: {r.text[:160]}")
        except Exception as e:
            log(f"  上传 {name} 异常（{attempt}/3）: {type(e).__name__}: {e}")
        time.sleep(5 * attempt)
    raise RuntimeError(f"上传 {name} 连续失败")


def publish_release(gh: GitHub, ver: str, stats: dict, *, force_upload=False, no_upload=False) -> bool:
    tag = f"v{ver}"
    body = release_body(ver, stats)
    rel = ensure_release(gh, ver, body)
    desired = [
        (stats["setup"], f"PICKSCORE-v{ver}-Windows-Setup.exe"),
        (stats["portable"], f"PICKSCORE-v{ver}-Windows-Portable.exe"),
    ]
    if stats.get("apk"):
        desired.append((stats["apk"], f"PICKSCORE-v{ver}-Android.apk"))
        # 固定名副本：releases/latest/download/pickscore-android.apk 跨版本稳定直链
        desired.append((stats["apk"], "pickscore-android.apk"))
    existing = {a["name"]: a for a in rel.get("assets", [])}
    to_upload = []
    for local, asset_name in desired:
        sha = sha256_file(local)
        cur = existing.get(asset_name)
        if (cur and cur.get("state") == "uploaded"
                and cur.get("digest") == f"sha256:{sha}" and not force_upload):
            log(f"Release 资源已是最新：{asset_name}")
            continue
        if cur:
            gh.req("DELETE", f"{API}/releases/assets/{cur['id']}")
            log(f"已删除旧资源 {asset_name}")
        to_upload.append((local, asset_name, sha))
    if not to_upload:
        return True
    if no_upload:
        log("--no-upload：跳过上传 Release 安装包")
        return True
    log(f"开始上传 {len(to_upload)} 个 Release 资源（大文件约 10 分钟）…")
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
        futs = [ex.submit(upload_asset, gh, rel["upload_url"], p, n, s)
                for p, n, s in to_upload]
        for fut in futs:
            fut.result()
    return True


# ---------------- 检查模式 ----------------

def run_check(gh: GitHub | None, ver: str) -> int:
    log(f"本地版本：v{ver}")
    issues = check_versions(ver)
    if issues:
        log("版本检查发现问题：")
        for x in issues:
            log("  ! " + x)
    else:
        log("版本一致性：通过（main.py / index.html / sw.js / README 全部一致）")
    stats = artifact_stats(ver)
    if stats:
        log(f"本地安装包：Setup {stats['mb']:.1f} MB、Portable、解压约 {stats['gb']:.1f} GB")
    else:
        log("本地安装包：当前版本尚未构建")
    need, why = needs_build(ver)
    log(f"是否需要重建：{'是（' + why + '）' if need else '否（' + why + '）'}")

    if gh:
        try:
            rr = gh.req("GET", f"{API}/releases/latest")
            if rr.status_code == 200:
                latest = rr.json()
                log(f"GitHub 最新 Release：{latest.get('tag_name')}")
            elif rr.status_code == 404:
                log("GitHub 最新 Release：暂无")
            r = gh.req("GET", f"{API}/releases/tags/v{ver}")
            if r.status_code == 200:
                rel = r.json()
                names = {a["name"]: a for a in rel.get("assets", [])}
                for local_name, asset_name in (
                    (stats["setup"] if stats else None, f"PICKSCORE-v{ver}-Windows-Setup.exe"),
                    (stats["portable"] if stats else None, f"PICKSCORE-v{ver}-Windows-Portable.exe"),
                    (stats.get("apk") if stats else None, f"PICKSCORE-v{ver}-Android.apk"),
                ):
                    a = names.get(asset_name)
                    if not a:
                        log(f"  Release 资源缺失：{asset_name}")
                        issues.append(f"Release 缺少 {asset_name}")
                    elif local_name and a.get("digest") != f"sha256:{sha256_file(local_name)}":
                        log(f"  Release 资源哈希不一致：{asset_name}")
                        issues.append(f"Release 资源哈希不一致：{asset_name}")
                    else:
                        log(f"  Release 资源正常：{asset_name}（{a.get('size', 0)/1048576:.1f} MB）")
            else:
                log(f"v{ver} 的 Release 尚未创建")
                issues.append(f"缺少 Release v{ver}")
            # main 差异 count
            head, _, remote = gh.remote_tree("main")
            files = collect_local_files()
            diff = sum(1 for rel, p in files.items() if remote.get(rel) != git_blob_sha(p))
            log(f"main 待推送文件：{diff} 个")
        except Exception as e:
            log(f"远端检查失败：{type(e).__name__}: {e}")
            issues.append("远端检查失败")
    hard = [x for x in issues if not x.startswith("提示：")]
    return 1 if hard else 0


# ---------------- 主流程 ----------------

def main() -> int:
    ap = argparse.ArgumentParser(description="谱刻 PICKSCORE 自动版本检查与发布")
    ap.add_argument("--check", action="store_true", help="只检查，不修改/不推送")
    ap.add_argument("--no-upload", action="store_true", help="不向 Release 上传安装包")
    ap.add_argument("--rebuild", action="store_true", help="强制重新构建安装包")
    ap.add_argument("--force-upload", action="store_true", help="即使哈希一致也重新上传 Release 资源")
    ap.add_argument("--no-pwa", action="store_true", help="跳过 gh-pages 手机 PWA 同步")
    ap.add_argument("--no-push", action="store_true", help="不推送 main")
    ap.add_argument("--token", default="", help="GitHub Token（默认读 env / .gh_token）")
    args = ap.parse_args()

    ver = local_version()

    if args.check:
        gh = None
        try:
            gh = GitHub(read_token(args.token))
        except SystemExit as e:
            log(str(e))
        return run_check(gh, ver)

    gh = GitHub(read_token(args.token))
    log(f"=== 谱刻自动发布 v{ver} ===")

    # 1) 先同步代码里的版本号（不含体积）
    sync_versions(ver)

    # 2) 需要时自动构建
    need, why = needs_build(ver, force=args.rebuild)
    if need:
        log(f"触发自动打包：{why}")
        build_windows(ver)
    else:
        log(f"跳过打包：{why}")

    # 3) 构建后再同步体积/下载链接到 README 与使用说明
    stats = artifact_stats(ver)
    if stats:
        sync_versions(ver, stats=stats)

    # 4) 推 main
    if not args.no_push:
        log("同步源码到 GitHub main…")
        push_main(gh, ver)
    else:
        log("--no-push：跳过 main 推送")

    # 5) 同步手机 PWA
    if not args.no_pwa:
        log("同步手机 PWA（gh-pages /app/）…")
        publish_pwa(gh, ver)

    # 6) 发布 Release + 上传最新版
    if not stats:
        log("当前版本没有本地安装包，跳过 Release 上传")
        return 1
    log("检查/发布 GitHub Release…")
    publish_release(gh, ver, stats, force_upload=args.force_upload, no_upload=args.no_upload)

    log("")
    log(f"完成：源码已同步，Release v{ver}：https://github.com/{OWNER}/{REPO}/releases/tag/v{ver}")
    log(f"手机 PWA：{PAGES}/app/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())