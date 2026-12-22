# -*- coding: utf-8 -*-
"""替换 v0.46.0 Release 的 Windows 安装包 / 便携版资源为精简优化版。"""
import pathlib, sys, time, requests
ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
API = "https://api.github.com/repos/JSY114514/pickscore"
UPLOAD = "https://uploads.github.com/repos/JSY114514/pickscore/releases"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-release", "Accept": "application/vnd.github+json"}
MAP = {
    "setup": (ROOT / "dist" / "拾谱PICKSCORE-v0.46.0-Windows安装包.exe", "PICKSCORE-v0.46.0-Windows-Setup.exe"),
    "portable": (ROOT / "dist" / "拾谱PICKSCORE-v0.46.0-Windows便携版.exe", "PICKSCORE-v0.46.0-Windows-Portable.exe"),
}
BODY = """## 拾谱 PICKSCORE v0.46.0

### 下载（2026-12-22 安装包精简优化版，约 416 MB）
- **Windows 一键安装包（推荐）**：`PICKSCORE-v0.46.0-Windows-Setup.exe`（约 416 MB，解压后约 1.3 GB）——双击安装，默认装到 `D:\\拾谱PICKSCORE`（可改，目标盘建议预留 2 GB），自动创建桌面/开始菜单快捷方式与卸载项，完成页可勾选立即启动；内置 Python 3.11、模型与 ffmpeg，无需另装环境。
- **Windows 便携一键启动版**：`PICKSCORE-v0.46.0-Windows-Portable.exe`（约 416 MB）——双击选目录解压（默认 `D:\\拾谱PICKSCORE便携版`），不写注册表、不带卸载器；整个文件夹可拷走，之后双击 `启动拾谱.bat`。
- **手机（安卓 / iPhone）**：打开 https://jsy114514.github.io/pickscore/app/ ，安卓 Chrome 点「安装 App」，iPhone Safari 分享 →「添加到主屏幕」。
- 系统要求：Windows 10/11 x64；安装/解压时显示进度窗，安装前自动检查磁盘空间。

### 本次安装包优化
- 裁剪未使用的 TensorFlow 栈、torch 静态库、OpenCV、测试数据、缓存与重复 ffmpeg：解压体积 3.60 GB → 1.31 GB，安装包 896 MB → 416 MB
- 交互安装显示 7z 解压进度窗；安装前检查目标盘 ≥2.2 GB、临时盘 ≥700 MB；解压后校验关键文件
- 功能保留：音频 / MIDI 转五线谱 + 简谱、专业改谱、左右手分谱、试听 / 88 键 / 瀑布流、跟弹练习 2.0、公网分享页、歌词/反复标记编辑、basic-pitch ONNX 引擎
"""
rel = requests.get(f"{API}/releases/tags/v0.46.0", headers=HDR, timeout=30).json()
requests.patch(f"{API}/releases/{rel['id']}", headers=HDR, json={"body": BODY}, timeout=30)
key = sys.argv[1]
path, name = MAP[key]
# 删除同名旧资源（等待删除完成）
for a in rel.get("assets", []):
    if a["name"] == name:
        r = requests.delete(f"{API}/releases/assets/{a['id']}", headers=HDR, timeout=60)
        print("deleted old", a["id"], r.status_code, flush=True)
size = path.stat().st_size
print(f"uploading {name} ({size/1024/1024:.1f} MB) …", flush=True)
t0 = time.time()
for attempt in range(3):
    try:
        with open(path, "rb") as f:
            r = requests.post(f"{UPLOAD}/{rel['id']}/assets",
                              headers={**HDR, "Content-Type": "application/octet-stream"},
                              params={"name": name}, data=f, timeout=(30, 3600))
        if r.status_code == 201:
            a = r.json(); print(f"uploaded in {time.time()-t0:.0f}s: {a['name']} {a['browser_download_url']}", flush=True); break
        print("failed", r.status_code, r.text[:200], flush=True)
    except Exception as e:
        print("exception", type(e).__name__, e, flush=True)
    time.sleep(5)
else:
    raise SystemExit(1)
rel = requests.get(f"{API}/releases/tags/v0.46.0", headers=HDR, timeout=30).json()
for a in rel.get("assets", []):
    print(" -", a["name"], a["size"], a["state"], a.get("digest"), flush=True)
