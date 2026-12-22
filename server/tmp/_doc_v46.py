# -*- coding: utf-8 -*-
"""v0.46.0 文档同步（幂等）：手机 PWA 离线版（安卓 + iPhone 通用）+ 本地曲库。"""
import io, os
ROOT = r"D:\拾谱"


def rw(name, fn):
    p = os.path.join(ROOT, name)
    s = io.open(p, encoding="utf-8").read()
    t = fn(s)
    if t != s:
        io.open(p, "w", encoding="utf-8", newline="\n").write(t)
        print("[改]", name)
    else:
        print("[同]", name)


LOG = """---

## 2026-12-22 · v0.46.0：手机 PWA 离线版（安卓 + iPhone 通用）+ 本机曲谱库

**目标**：用户要求「手机安卓和苹果也做了」「直接写一套能在手机上跑的，和手机 app 差不多」。选定 PWA（安卓 Chrome / Edge 与 iPhone Safari 共用），部署到 GitHub Pages 后加到主屏幕即为独立窗口 App，不依赖电脑后端。

**实现（`web/` 纯静态，无后端模式自动启用）**
- **PWA 外壳**：新增 `web/manifest.webmanifest`（`display: standalone`、`scope: ./`、主题色 `#070A12`、三档图标）与 `web/icons/`（`icon-192.png` / `icon-512.png` / `apple-touch-icon.png`，深蓝底 + 五线谱 + 薄荷/天蓝双符头）；`index.html` 加 manifest、apple-touch-icon、iOS / Android Web App meta。
- **Service Worker**：新增 `web/sw.js`（缓存名 `pickscore-pwa-v0.46.0`），预缓存 app 壳、abcjs、Verovio、图标；导航请求网络优先、失败回退缓存 `index.html`；静态资源缓存优先并后台更新；不拦截 `/api/`、`/s/` 分享页。首次打开后断网仍可看谱 / 试听 / 跟弹。
- **安装入口**：导航栏新增 `#btnInstall`「安装 App」；安卓 Chrome / Edge 捕获 `beforeinstallprompt` 直接弹原生安装框；iPhone / iPad 给「Safari 分享 → 添加到主屏幕」步骤；独立窗口下 `body.standalone` 隐藏宣传 Hero、适配刘海与底部安全区。
- **本机曲谱库（IndexedDB `pickscore_pwa/scores`）**：`localSaveCurrent()` 在无后端时把 MIDI / 本地识别结果自动存本机（`loc...` id，保留首次创建时间）；曲谱库 `loadHist / openHistScore / startRenameHist / delHistScore` 走本地分支，支持列表、搜索 / 日期筛选、打开、改名、删除，刷新与断网后仍在；离线模式隐藏分享按钮和引擎选择，版本标签显示「v0.46.0 · 手机离线版」。
- **入口细节**：`finish()` 仅在 `BACKEND_OK === false` 时自动保存本地；MIDI 解析后静态模式不再空打 `/api/rebuild`；`shareCurrentScore()` 在离线分支给出「导出简谱长图」提示而非请求后端。
- **能力边界（诚实降级）**：手机 PWA 本地能做 MIDI 精确转谱、本地音频粗略识别、简谱 / 五线谱查看、试听、跟弹练习与本机曲库；完整复音音频转录、专业改谱重排、后端打印和分享链接仍需要电脑 / 云端 FastAPI 后端。

**测试**：新增 `server/tmp/_v46_pwa_test.js`（Edge headless + CDP，静态服务器 8787 无后端）25/25：静态资源 / manifest 可读、识别离线模式与安装入口、Service Worker 接管、MIDI 本地解析并自动存本地曲库、曲库只显示打开 / 改名 / 删除、改名生效、刷新后 IndexedDB 持久化、打开还原谱面、断网重载仍启动、恢复网络可读、删除、390 宽无横向溢出且安装按钮可见、独立窗口隐藏 Hero、零页面异常。后端模式回归 `_v45_practice2_test.js` 18/18、`_v29_features_test.js` 45/45；`node --check web/app.js` / `web/sw.js` 通过；health `0.46.0`。

---

"""


def log_fn(s):
    if "v0.46.0：手机 PWA 离线版" in s:
        return s
    a = "## 2026-12-22 · v0.45.0："
    assert a in s
    return s.replace(a, LOG + a, 1)


rw("研发日志.md", log_fn)

PWA_SPEC = """### 3.17 手机 PWA 离线版与本地曲库（v0.46.0）

**定位**：安卓 Chrome / Edge 与 iPhone Safari 通用的一套 PWA，部署在 GitHub Pages 子目录 `/pickscore/app/`；加到主屏幕后以 `display: standalone` 独立窗口运行（隐藏宣传 Hero、适配刘海与底部安全区）。

**文件与缓存**
- `web/manifest.webmanifest`：`id/start_url: ./index.html`、`scope: ./`、主题色 `#070A12`、`icon-192` / `icon-512`（any maskable）/ `apple-touch-icon`（180）。
- `web/sw.js`：缓存名 `pickscore-pwa-v0.46.0`；安装时预缓存壳页面、`style.css?v=`、`app.js?v=`、abcjs、Verovio、图标；`fetch` 不拦截 `/api/`、`/s/`、`/pick/`；导航请求网络优先、断网回退缓存 `index.html`，静态资源缓存优先并后台回写。
- `web/index.html`：接入 manifest、`apple-touch-icon`、`apple-mobile-web-app-capable` / `status-bar-style` / `title`、`mobile-web-app-capable`；导航栏 `#btnInstall`。

**前端模式切换**
- `probeBackend()` 探测 `api/health`：有后端 → 原有全功能 + 版本标签「v0.46.0 · 本地后端」；无后端 → `BACKEND_OK=false`，标签「v0.46.0 · 手机离线版」，`initPwa()` 注册 Service Worker、绑定安装按钮（安卓 `beforeinstallprompt` 原生弹框；iOS 提示分享菜单路径）。
- 本地 MIDI 与原样静态链路：`parseMidi → midiToUnitNotes → finish` 本地渲染 ABC + 简谱；`finish()` 在离线模式自动 `localSaveCurrent()`；静态模式跳过 `/api/rebuild` 空请求。
- **IndexedDB 本机曲库** `pickscore_pwa/scores`（keyPath `id`）：blob 结构 `{id,title,createdAt,updatedAt,result}`，`result` 保存 `abc/notes/bpm/keyName/keyFifths/timeSig/gridSubdiv/totalUnits/hand/barsPerLine/handSpan/finger/lyrics/marks/chords/pedals/tempos/gridTimes`；`loadHist/openHistScore/startRenameHist/delHistScore` 在 `BACKEND_OK===false` 时走 `localLoadHist/localOpenHistScore/_localGet/_localPut/_localDelete`，列表搜索与日期筛选直接复用 `_histMeta` 字段。离线模式隐藏分享按钮（`shareCurrentScore` 提示改用简谱长图）。
- **降级边界**：手机 PWA 不运行 Python / torch / demucs，完整复音音频转录、专业改谱重排、A4 打印、公网分享链接仍需本地或云端后端；本地音频走浏览器内粗略单声部识别兜底。

**验证**：`_v46_pwa_test.js` 25/25（静态 8787 + Edge headless/CDP，含 Service Worker、离线重载、IndexedDB 持久化、390 宽、零异常）；后端模式 `_v45_practice2_test.js` 18/18、`_v29_features_test.js` 45/45 回归通过。

"""


def spec_fn(s):
    s = s.replace("**版本 v0.45.0**", "**版本 v0.46.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.45.0 变更摘要", "### 10.1 v0.20.7 → v0.46.0 变更摘要", 1)
    if "### 3.17 手机 PWA 离线版与本地曲库" not in s:
        anchor = "## 4. API 参考"
        assert anchor in s
        s = s.replace(anchor, PWA_SPEC + anchor, 1)
    old = "- **跟弹练习 2.0（v0.45.0）**："
    if "**手机 PWA 离线版（v0.46.0）**" not in s and old in s:
        add = ("- **手机 PWA 离线版（v0.46.0）**：新增 `manifest.webmanifest`、`sw.js`、`icons/` 与导航 `#btnInstall`；无后端时 `probeBackend` 标记「手机离线版」，注册 Service Worker 预缓存 app 壳与 vendor，支持断网启动；`localSaveCurrent` 把 MIDI / 本地识别结果写入 IndexedDB `pickscore_pwa/scores`，曲谱库离线分支支持打开 / 改名 / 删除 / 搜索与日期筛选；独立窗口隐藏 Hero 并适配安全区。测试 `_v46_pwa_test.js` 25/25。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.46.0 |" not in s:
        row = ("| v0.46.0 | 手机 PWA 离线版（安卓 + iOS 通用）+ 本机曲库 | `web/manifest.webmanifest`、`web/sw.js`、`web/icons/*`；`web/index.html` 加 manifest / iOS meta / `#btnInstall`；`web/style.css` 加 `.btn-install` 与 standalone 规则；`web/app.js` 加 IndexedDB 本地曲库（`localSaveCurrent/localLoadHist/localOpenHistScore` 等）、离线分支与 `initPwa()` | `_v46_pwa_test.js` 25/25、`_v45_practice2_test.js` 18/18、`_v29_features_test.js` 45/45 |\n")
        a = "| v0.45.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s


rw("技术说明书.md", spec_fn)


def readme_fn(s):
    if "**手机 PWA 离线版（v0.46.0）**" in s:
        return s
    lines = s.split("\n")
    idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **跟弹练习 2.0（v0.45.0）**"):
            idx = i + 1
            break
    assert idx is not None
    lines.insert(idx, "- **手机 PWA 离线版（v0.46.0）**：安卓 + iPhone 通用，用浏览器打开 <https://jsy114514.github.io/pickscore/app/> 后「安装 App / 添加到主屏幕」即成为桌面独立窗口应用；离线可用本地 MIDI 转谱、简谱 / 五线谱查看、试听、跟弹练习和本机曲谱库（IndexedDB，支持搜索 / 日期筛选 / 改名 / 删除）；完整复音音频转谱与专业改谱仍需电脑后端。")
    return "\n".join(lines)


rw("README.md", readme_fn)


def sreadme_fn(s):
    if "**v0.46.0**" in s:
        return s
    a = "- **v0.45.0**："
    assert a in s
    bullet = "- **v0.46.0**：手机 PWA 离线版。新增 manifest / Service Worker / 图标 / 安装按钮，GitHub Pages `/pickscore/app/` 可直接装到安卓与 iPhone 主屏幕；无后端时 MIDI 本地转谱、试听、跟弹与本机曲库（IndexedDB）可用，断网也能启动。`_v46_pwa_test.js` 25/25。\n"
    return s.replace(a, bullet + a, 1)


rw("server/README.md", sreadme_fn)


def state_fn(s):
    if "## 最新 · 2026-12-22 · v0.46.0" in s:
        return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.45.0 当前）",
                  "# 拾谱 PICKSCORE · 上下文检查点（v0.46.0 当前）", 1)
    block = """## 最新 · 2026-12-22 · v0.46.0 手机 PWA 离线版（安卓 + iPhone）+ 本机曲库

- **目标**：手机安卓 / 苹果都能像 App 一样本地打开使用（选定 PWA，不依赖电脑后端）。
- **新增文件**：`web/manifest.webmanifest`、`web/sw.js`（缓存 `pickscore-pwa-v0.46.0`）、`web/icons/icon-192.png` / `icon-512.png` / `apple-touch-icon.png`、`server/tmp/_gen_pwa_icons.py`、`server/tmp/_v46_pwa_test.js`。
- **index/style**：`index.html` 接入 manifest、apple-touch-icon、iOS / Android Web App meta、导航 `#btnInstall`；`style.css` 加 `.btn-install`、手机端保留安装按钮、standalone 隐藏 Hero 与安全区适配。
- **app.js**：`probeBackend` 无后端标「v0.46.0 · 手机离线版」；`initPwa` 注册 SW + 安装引导；IndexedDB `pickscore_pwa/scores` 本机曲库（`localSaveCurrent/localLoadHist/localOpenHistScore`、`_localGet/_localPut/_localDelete`）；`finish` 离线自动保存、静态跳过 `/api/rebuild`；曲谱库离线分支支持打开 / 改名 / 删除，隐藏分享；`shareCurrentScore` 离线提示导出简谱长图。
- **边界**：手机 PWA 不能跑 Python/torch 重型复音音频转录，完整转谱 / 专业改谱 / 打印 / 分享链接仍需电脑后端；本地支持 MIDI 精确转谱、本地音频粗略识别、试听、跟弹、本机曲库。
- **部署**：GitHub Pages `gh-pages` 分支 `/app/` 路径（`https://jsy114514.github.io/pickscore/app/`），根落地页更新为手机版入口。
- **测试**：`_v46_pwa_test.js` 25/25（静态 8787）；`_v45_practice2_test.js` 18/18、`_v29_features_test.js` 45/45 回归；`node --check` app.js/sw.js；health 0.46.0。
- **版本**：`_bump.py 0.46.0`；`_doc_v46.py` + PDF；`_push_v46.py` + `_publish_pwa_v46.py`。

"""
    a = "## 最新 · 2026-12-22 · v0.45.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-22 · v0.45.0", 1)
    return s


rw("server/tmp/_state_latest.md", state_fn)
print("done")