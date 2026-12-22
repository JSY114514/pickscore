# -*- coding: utf-8 -*-
"""v0.46.0：把手机 PWA 发布到 GitHub Pages（gh-pages 分支 /app/），并更新根落地页。"""
import base64
import hashlib
import pathlib
import sys
import time

import requests

ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
OWNER, REPO, BRANCH = "JSY114514", "pickscore", "gh-pages"
API = f"https://api.github.com/repos/{OWNER}/{REPO}/contents"
PAGES = f"https://{OWNER.lower()}.github.io/{REPO}"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-pwa-publish",
       "Accept": "application/vnd.github+json"}

MAP = [
    ("web/index.html", "app/index.html"),
    ("web/app.js", "app/app.js"),
    ("web/style.css", "app/style.css"),
    ("web/manifest.webmanifest", "app/manifest.webmanifest"),
    ("web/sw.js", "app/sw.js"),
    ("web/vendor/abcjs-basic-min.js", "app/vendor/abcjs-basic-min.js"),
    ("web/vendor/verovio-toolkit-wasm.js", "app/vendor/verovio-toolkit-wasm.js"),
    ("web/icons/icon-192.png", "app/icons/icon-192.png"),
    ("web/icons/icon-512.png", "app/icons/icon-512.png"),
    ("web/icons/apple-touch-icon.png", "app/icons/apple-touch-icon.png"),
]

LANDING = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#070A12">
<title>拾谱 PICKSCORE · 把声音变成谱子</title>
<link rel="manifest" href="./app/manifest.webmanifest">
<link rel="icon" type="image/png" href="./app/icons/icon-192.png">
<link rel="apple-touch-icon" href="./app/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="拾谱">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:#070A12;color:#E9EEF9;
  font-family:"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  display:flex;align-items:center;justify-content:center;padding:28px 18px;line-height:1.7}
body::before{content:"";position:fixed;inset:0;z-index:-1;
  background:radial-gradient(700px 480px at 16% 4%,rgba(111,227,196,.18),transparent 62%),
             radial-gradient(640px 460px at 88% 96%,rgba(140,180,255,.18),transparent 62%)}
.box{width:min(560px,100%);text-align:center}
.logo{width:108px;height:108px;border-radius:26px;box-shadow:0 18px 48px rgba(0,0,0,.45);margin-bottom:18px}
h1{font-family:"Noto Serif SC",Georgia,"Songti SC",serif;font-size:30px;letter-spacing:.05em;margin:0 0 4px}
h1 em{font-style:normal;color:#6B7891;font-size:12px;letter-spacing:.22em;margin-left:6px}
.sub{color:#93A0B8;font-size:14px;margin:0 0 26px}
.btn{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:15px 20px;border-radius:16px;
  font-size:16px;font-weight:600;text-decoration:none;transition:transform .16s,background .2s}
.btn:active{transform:scale(.985)}
.main{background:linear-gradient(135deg,#6FE3C4,#8CB4FF);color:#08101D;box-shadow:0 12px 34px rgba(111,227,196,.24)}
.tips{margin:18px 0 22px;padding:14px 16px;border:1px solid rgba(255,255,255,.09);border-radius:14px;
  background:rgba(255,255,255,.045);text-align:left;font-size:13px;color:#A9B6CC}
.tips b{color:#DDF7F0}
.tips p{margin:4px 0}
.foot{font-size:12px;color:#5D6A84}
.foot a{color:#8CB4FF;text-decoration:none}
</style>
</head>
<body>
<div class="box">
  <img class="logo" src="./app/icons/icon-512.png" alt="拾谱">
  <h1>拾谱<em>PICKSCORE</em></h1>
  <p class="sub">把声音变成谱子 · 手机端 App 已就绪</p>
  <a class="btn main" href="./app/">打开拾谱手机版</a>
  <div class="tips">
    <p><b>安卓：</b>用 Chrome / Edge 打开手机版 → 点页面右上角「安装 App」或浏览器菜单「安装应用」。</p>
    <p><b>iPhone / iPad：</b>用 Safari 打开手机版 → 点底部「分享」→ 选「添加到主屏幕」。</p>
    <p><b>离线：</b>首次打开后即可离线看谱、试听、跟弹；本地 MIDI 转谱与本机曲库都不上传云端。</p>
  </div>
  <div class="foot">分享页链接格式：<code>pickscore/s/&lt;token&gt;/</code><br>
  电脑完整版源码：<a href="https://github.com/JSY114514/pickscore">github.com/JSY114514/pickscore</a></div>
</div>
</body>
</html>
"""


def get_sha(path):
    r = requests.get(f"{API}/{path}", headers=HDR, params={"ref": BRANCH}, timeout=30)
    if r.status_code == 200:
        return r.json().get("sha")
    if r.status_code == 404:
        return None
    raise RuntimeError(f"取 sha 失败 {path}: {r.status_code} {r.text[:160]}")


def put_file(dest, data, message):
    b64 = base64.b64encode(data).decode()
    for attempt in range(4):
        sha = get_sha(dest)
        body = {"message": message, "content": b64, "branch": BRANCH}
        if sha:
            body["sha"] = sha
        try:
            r = requests.put(f"{API}/{dest}", headers=HDR, json=body, timeout=180)
        except Exception as e:
            print(f"  ~ {dest} PUT 断连 {type(e).__name__}，稍后回读…")
            time.sleep(2)
            continue
        if r.status_code in (200, 201):
            return r.json()["content"]["sha"]
        if r.status_code in (409, 422) and attempt < 3:
            time.sleep(1.2)
            continue
        raise RuntimeError(f"推 {dest} 失败 {r.status_code}: {r.text[:240]}")
    raise RuntimeError(f"推 {dest} 重试耗尽")


def main():
    ok, bad = 0, []
    # 1) PWA 静态文件 → /app/
    for src_rel, dest in MAP:
        p = ROOT / src_rel
        if not p.exists():
            bad.append(f"缺文件 {src_rel}")
            continue
        try:
            sha = put_file(dest, p.read_bytes(), f"v0.46.0 PWA: {dest}")
            ok += 1
            print("  ✓ %-40s %s  %d KB" % (dest, (sha or "")[:8], p.stat().st_size // 1024))
        except Exception as e:
            bad.append(f"{dest}: {e}")
            print("  ✗ " + dest + "  " + str(e)[:160])
    # 2) 根落地页 → 手机版入口
    try:
        sha = put_file("index.html", LANDING.encode("utf-8"), "v0.46.0: 根落地页改为手机 PWA 入口")
        ok += 1
        print("  ✓ index.html (落地页)  %s" % (sha or "")[:8])
    except Exception as e:
        bad.append(f"index.html: {e}")
        print("  ✗ index.html " + str(e)[:160])

    print(f"\n成功 {ok} / {len(MAP) + 1}")
    if bad:
        print("失败：")
        for b in bad:
            print("  - " + b)
        sys.exit(1)

    # 3) 等 Pages 生效并校验
    print("\n等待 GitHub Pages 生效…")
    check = [PAGES + "/app/manifest.webmanifest", PAGES + "/app/sw.js", PAGES + "/app/index.html"]
    for target in check:
        got = False
        for i in range(30):
            try:
                r = requests.get(target, headers={"Cache-Control": "no-cache"}, timeout=20)
                if r.status_code == 200 and len(r.content) > 100:
                    got = True
                    print(f"  ✓ {target}  {r.status_code}  {len(r.content)} 字节")
                    break
            except Exception:
                pass
            time.sleep(2)
        if not got:
            print(f"  ! 暂未取到 {target}（Pages 可能仍在构建，稍后再看）")
    print("\n手机版地址：" + PAGES + "/app/")


if __name__ == "__main__":
    main()