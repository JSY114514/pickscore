# -*- coding: utf-8 -*-
"""上传 v0.46.0 便携版 Release 资源（ASCII 资源名，避免 GitHub 去掉中文后重名）。"""
import pathlib, time, requests
ROOT = pathlib.Path(r"D:\拾谱")
TOKEN = (ROOT / "server" / ".gh_token").read_text(encoding="utf-8").strip()
API = "https://api.github.com/repos/JSY114514/pickscore"
HDR = {"Authorization": f"token {TOKEN}", "User-Agent": "pickscore-release", "Accept": "application/vnd.github+json"}
NAME = "PICKSCORE-v0.46.0-Windows-Portable.exe"
PATH = ROOT / "dist" / "拾谱PICKSCORE-v0.46.0-Windows便携版.exe"
BODY = """## 拾谱 PICKSCORE v0.46.0

### 下载
- **Windows 一键安装包（推荐）**：`PICKSCORE-v0.46.0-Windows-Setup.exe`（约 900 MB）——双击安装，默认装到 `D:\\拾谱PICKSCORE`（可改），自动创建桌面/开始菜单快捷方式与卸载项，完成页可勾选立即启动；内置 Python 3.11、模型与 ffmpeg，无需另装环境。
- **Windows 便携一键启动版**：`PICKSCORE-v0.46.0-Windows-Portable.exe`（约 900 MB）——双击选目录解压（默认 `D:\\拾谱PICKSCORE便携版`），不写注册表、不带卸载器；整个文件夹可拷走，之后双击 `启动拾谱.bat`。
- **手机（安卓 / iPhone）**：打开 https://jsy114514.github.io/pickscore/app/ ，安卓 Chrome 点「安装 App」，iPhone Safari 分享 →「添加到主屏幕」。
- 系统要求：Windows 10/11 x64；解压后约 3.6 GB，目标盘建议预留 6 GB。

### v0.46.0 更新
- 手机 PWA 离线版（安卓 + iPhone 通用）+ 本机 IndexedDB 曲谱库（MIDI 转谱、查看、试听、跟弹、搜索/日期筛选/改名/删除）
- Windows 安装包 / 便携版：内置完整运行环境、模型、ffmpeg，一键启动本地后端
- 完整功能：音频 / MIDI 转五线谱 + 简谱、专业改谱、左右手分谱、试听 / 88 键 / 瀑布流、跟弹练习 2.0、公网分享页、歌词/反复标记编辑
"""
rel = requests.get(f"{API}/releases/tags/v0.46.0", headers=HDR, timeout=30).json()
requests.patch(f"{API}/releases/{rel['id']}", headers=HDR, json={"body": BODY}, timeout=30)
for a in rel.get("assets", []):
    if a["name"] == NAME and a.get("state") == "uploaded":
        print("asset exists:", NAME, a["browser_download_url"]); raise SystemExit(0)
    if a["name"] == NAME:
        requests.delete(f"{API}/releases/assets/{a['id']}", headers=HDR, timeout=30)
size = PATH.stat().st_size
print(f"uploading {NAME} ({size/1024/1024:.1f} MB) …", flush=True)
t0 = time.time()
with open(PATH, "rb") as f:
    r = requests.post(f"https://uploads.github.com/repos/JSY114514/pickscore/releases/{rel['id']}/assets",
                      headers={**HDR, "Content-Type": "application/octet-stream"},
                      params={"name": NAME}, data=f, timeout=(30, 3600))
if r.status_code != 201:
    raise RuntimeError(f"upload failed {r.status_code}: {r.text[:300]}")
a = r.json()
print(f"uploaded in {time.time()-t0:.0f}s: {a['name']} {a['browser_download_url']}", flush=True)
rel = requests.get(f"{API}/releases/tags/v0.46.0", headers=HDR, timeout=30).json()
for a in rel.get("assets", []):
    print(" -", a["name"], a["size"], a["state"], a["browser_download_url"])