# -*- coding: utf-8 -*-
"""v0.43.0 文档同步（幂等）：整体项目优化（谱库缓存 / GZip / 版本脚本 / 文档口径）。"""
import io, os
ROOT = r"D:\拾谱"
def rw(name, fn):
    p = os.path.join(ROOT, name)
    s = io.open(p, encoding="utf-8").read()
    t = fn(s)
    if t != s:
        io.open(p, "w", encoding="utf-8", newline="\n").write(t); print("[改]", name)
    else:
        print("[同]", name)

LOG = """---

## 2026-12-22 · v0.43.0：整体项目优化（性能 / 工程化 / 文档一致性）

围绕「整体再优化一遍」，从后端热路径、传输体积、工程脚本和界面口径四处做了收口：

**一、后端性能**
- `/api/scores` 曲谱库列表新增元信息缓存 `_SCORE_META_CACHE`（按 `(mtime_ns, size)` 失效，改名 / 改谱 / 删谱后立刻反映；`score_save` 的音频指纹去重也改走该缓存，不再每次解析全库 JSON）。实测 7 首库：185 ms → 冷 150 ms / 热 **7 ms**，库越大收益越明显。
- `/api/scores/{sid}` 直接返回原文件字节（不再 `json.loads` + `JSONResponse` 重新序列化 1.4 MB），传输交给 GZip。
- 新增 `_SmartGZipMiddleware`：谱库 / 重建等 JSON 响应（≥1 KB）启用 gzip 6，单谱 1,475,721 B → **108,268 B**（约 1/13.6）；音色样本 `/api/sample/*` 是浏览器反复请求的 wav，显式跳过压缩，保持原样缓存。
- 前端字体域名加 `preconnect`，减少外部字体握手延迟。

**二、工程化**
- 重写 `server/tmp/_bump.py`：以前对 `main.py` / `index.html` 全文 `str.replace`，会把注释里历史版本号一并改成新版本（代码史全乱）；现在只精确替换文档首行、`CACHE_VERSION`、FastAPI version、健康检查 version、启动日志、静态资源 `?v=`、页脚版本号，历史注释不再被误改。
- 清理本轮调试残留（Edge 临时目录 / 截图 / 运行日志），`tmp` 夹具保留。

**三、界面文案口径**
- 首页「怎么做的 → 还干不了什么」里「左右手分工靠音高阈值」是早期描述，更新为当前真实口径：一个八度手型 / 不交叉 / 整段连贯排谱 + 手动锁定与分谱 + 宽和弦自动琶音；其余真实短板（长颤音、表情术语、自由速度、抖音风控）保留。

**四、测试**
- 新增 `server/tmp/_test_perf_cache.py` 11/11：元信息缓存命中 / 文件改动后失效 / 删除返回 None、列表热请求 <100 ms、单谱 gzip 生效且解压后与磁盘原文件逐字节一致、音色样本不压缩。
- 回归：`_v34_search_test.js` 15/15、`_test_hand_mode.py`、`_test_arp.py` 16/16，健康 `0.43.0 / pianoWarm=ready`。

---

"""
def log_fn(s):
    if "v0.43.0：整体项目优化" in s: return s
    a = "## 2026-12-22 · v0.42.0："
    assert a in s
    return s.replace(a, LOG + a, 1)
rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.42.0**", "**版本 v0.43.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.42.0 变更摘要", "### 10.1 v0.20.7 → v0.43.0 变更摘要", 1)
    old = "- **宽和弦自动琶音（v0.42.0）**："
    if "**整体项目优化（v0.43.0）**" not in s and old in s:
        add = ("- **整体项目优化（v0.43.0）**：`/api/scores` 元信息按 `(mtime_ns, size)` 缓存（实测 185 ms → 热 7 ms），`score_save` 去重走缓存；`/api/scores/{sid}` 直接回原文件字节；`_SmartGZipMiddleware` 对 ≥1 KB JSON 启用 gzip（单谱 1.45 MB → 108 KB），`/api/sample/*` wav 跳过压缩；`_bump.py` 改精确替换避免污染历史版本注释；首页能力边界文案同步当前排谱口径。测试 `_test_perf_cache.py` 11/11、`_v34_search_test.js` 15/15。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.43.0 |" not in s:
        row = ("| v0.43.0 | 整体项目优化（响应速度 / 传输体积 / 工程脚本 / 文案口径） | `main.py` 元信息缓存 + 单谱直出字节 + 智能 GZip（wav 跳过）；`score_save` 去重缓存；`index.html` preconnect + 文档口径更新；`_bump.py` 精确替换 | `_test_perf_cache.py` 11/11、`_v34_search_test.js` 15/15、`_test_hand_mode.py`、`_test_arp.py` 16/16 |\n")
        a = "| v0.42.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s
rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**整体项目优化（v0.43.0）**" in s: return s
    lines = s.split("\n"); idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **宽和弦自动琶音（v0.42.0）**"): idx = i; break
    assert idx is not None
    lines.insert(idx, "- **整体项目优化（v0.43.0）**：曲谱库列表加元信息缓存（185 ms → 热 7 ms），单谱接口直出原文件字节并启用 GZip（1.45 MB → 108 KB，音色样本 wav 不压缩）；版本脚本改为精确替换不再污染历史注释；首页能力边界文案同步当前排谱口径。")
    return "\n".join(lines)
rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.43.0**" in s: return s
    a = "- **v0.42.0**："
    assert a in s
    bullet = "- **v0.43.0**：整体项目优化。`/api/scores` 元信息缓存（按 mtime/size 失效，实测 185 ms → 热 7 ms）、`score_save` 去重走缓存；`/api/scores/{sid}` 直接回原文件字节；`_SmartGZipMiddleware` 压缩 JSON（1.45 MB → 108 KB）且跳过 `/api/sample/*` wav；`_bump.py` 精确替换保留历史注释；首页能力边界文案更新。测试 `_test_perf_cache.py` 11/11、`_v34_search_test.js` 15/15。\n"
    return s.replace(a, bullet + a, 1)
rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-22 · v0.43.0" in s: return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.42.0 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.43.0 当前）", 1)
    block = """## 最新 · 2026-12-22 · v0.43.0 整体项目优化（性能 / 工程化 / 文档口径）

- **后端性能**：`main.py` 新增 `_SCORE_META_CACHE`（key=路径，value=((mtime_ns,size), meta)，持有 `_SCORE_META_LOCK`），`_score_meta` 命中缓存直接返回副本；`api_scores` 清僵尸项；`score_save` 音频去重改用 `_score_meta`；`api_score_get` 返回 `Response(p.read_bytes(), media_type="application/json; charset=utf-8")`。
- **传输压缩**：`_SmartGZipMiddleware(GZipMiddleware)`，≥1 KB 响应 gzip(level=6)，`/api/sample/` 直接透传不压缩；实测单谱 1,475,721 B → 108,268 B。
- **前端**：`web/index.html` 加 `preconnect` 字体域名；「还干不了什么」文案更新为当前排谱口径。
- **工程化**：`server/tmp/_bump.py` 重写为精确正则（仅 5 处 main.py + 4 处 index.html 当前版本引用），不再改历史注释。
- **测试**：`_test_perf_cache.py` 11/11（含 gzip 字节还原校验）、`_v34_search_test.js` 15/15、`_test_hand_mode.py`、`_test_arp.py` 16/16；健康 `0.43.0`。
- **文档**：`_doc_v43.py` + `_md2html.py` + PDF；`_push_v43.py`。

"""
    a = "## 最新 · 2026-12-22 · v0.42.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-22 · v0.42.0", 1)
    return s
rw("server/tmp/_state_latest.md", state_fn)
print("done")
