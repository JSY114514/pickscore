# -*- coding: utf-8 -*-
"""v0.44.0 文档同步（幂等）：跟弹练习（电脑键盘 / 88 键点击 + 实时评分）。"""
import io, os
ROOT = r"D:\拾谱"
def rw(name, fn):
    p = os.path.join(ROOT, name)
    s = io.open(p, encoding="utf-8").read(); t = fn(s)
    if t != s: io.open(p, "w", encoding="utf-8", newline="\n").write(t); print("[改]", name)
    else: print("[同]", name)

LOG = """---

## 2026-12-22 · v0.44.0：跟弹练习（电脑键盘 / 88 键点击 + 实时评分）

**目标**：对齐虫虫钢琴等对手的「跟弹练习」——不只是看谱听歌，还能自己在键盘上跟着弹、实时知道自己弹得准不准。

**实现（纯前端，`web/app.js` §7.6.1 + `web/index.html` + `web/style.css`）**
- 试听键盘标题栏新增「跟弹练习」勾选框（`#practiceChk`，localStorage `ps_practiceOn` 记忆）；打开后自动确保 88 键键盘可见，键盘上方出现常驻 HUD（`#prBar`）：准确率 / 完美 / 不错 / 漏 / 错 / 连击 / 当前电脑键盘八度 / 「重来」。
- **电脑键盘映射**（`e.code`，不受中文输入法 / 键盘布局影响）：`Z S X D C V G B H N J M` = 起始八度 C–B，`Q 2 W 3 E R 5 T 6 Y 7 U` = 高一个八度 C–B，`I 9 O 0 P` 到 E；`[` / `]` 整体降 / 升八度（默认 oct=3 → C3–E5）。输入框 / 下拉 / 改谱面板 / 分享弹窗打开时不抢键；长按 repeat 不重复计分。
- **评分口径**：以本次试听排程 `synth.keyEvs`（和发声、试听键盘亮键同一份，已按起播点 / A–B 段 / 分谱 / 独奏过滤）为任务表；按下键时找同音高最近的未判定音：偏差 ≤ 50 ms = 完美，≤ 150 ms = 不错，过了 150 ms 没按 = 漏，按了不对的音 = 错；错 / 漏清空连击；准确率 = (完美 + 0.65×不错) / (完美 + 不错 + 漏 + 错)。
- **交互**：电脑按键或鼠标 / 触摸点 88 键都会用当前音色试音（`pianoTap`）+ 键帽金色按下反馈 + 实时评分；暂停时 AudioContext 冻结，评分也暂停；每轮播放开始自动清零（A–B 循环 / 重来同理）；中途打开练习只统计当前时刻之后的音，不追认已播过的音。
- 手机端 HUD 自动换行并隐藏键位说明，不影响 390 / 430 宽排版。

**测试**：新增 `server/tmp/_v44_practice_test.js`（Edge headless + CDP 真页面）14/14 通过：UI 默认关闭 / 打开自动亮键盘 / 默认键域 C3–E5 / 八度切换 / 键位映射 / 四音真播放按拍全中（4 完美 0 漏错、连击 4、准确率 100%）/ 按错清零 / 漏音判定 / 重来清零重播 / 暂停不计分 / 全程无页面异常。`node --check app.js` 通过，既有 `_test_perf_cache.py` 11/11 仍然通过。

---

"""
def log_fn(s):
    if "v0.44.0：跟弹练习" in s: return s
    a = "## 2026-12-22 · v0.43.0："
    assert a in s
    return s.replace(a, LOG + a, 1)
rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.43.0**", "**版本 v0.44.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.43.0 变更摘要", "### 10.1 v0.20.7 → v0.44.0 变更摘要", 1)
    old = "- **整体项目优化（v0.43.0）**："
    if "**跟弹练习（v0.44.0）**" not in s and old in s:
        add = ("- **跟弹练习（v0.44.0）**：试听键盘新增「跟弹练习」模式：电脑键盘（Z–M 低八度 / Q–U 高八度 / `[ ]` 换八度）或点 88 键跟着试听弹，实时判定完美（±50 ms）/ 不错（±150 ms）/ 漏 / 错并统计连击与准确率，HUD 常驻键盘上方；暂停冻结评分，重来一键重播清零，设置 localStorage 记忆。纯前端，不依赖后端。测试 `_v44_practice_test.js` 14/14。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.44.0 |" not in s:
        row = ("| v0.44.0 | 追赶对手：跟弹练习（听谱 + 自己弹 + 实时评分） | `web/app.js` 新增 §7.6.1 练习模块（`PR_KEYMAP`/`practiceArm`/`practicePress`/`practiceTick`/`practiceReset`）；`index.html` 加 `#practiceChk` + `#prBar` HUD；`style.css` 加 HUD 与手机适配；`followStart` 接 `practiceTick` | `_v44_practice_test.js` 14/14、`node --check app.js`、`_test_perf_cache.py` 11/11 |\n")
        a = "| v0.43.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s
rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**跟弹练习（v0.44.0）**" in s: return s
    lines = s.split("\n"); idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **整体项目优化（v0.43.0）**"): idx = i; break
    assert idx is not None
    lines.insert(idx, "- **跟弹练习（v0.44.0）**：试听键盘旁勾上「跟弹练习」，跟着试听用电脑键盘（Z–M 低八度 / Q–U 高八度，`[ ]` 换八度）或直接点 88 键弹奏，实时判定完美 / 不错 / 漏 / 错，统计连击与准确率；暂停冻结评分，「重来」一键从头再练。")
    return "\n".join(lines)
rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.44.0**" in s: return s
    a = "- **v0.43.0**："
    assert a in s
    bullet = "- **v0.44.0**：跟弹练习。试听键盘新增「跟弹练习」开关，电脑键盘 / 点击 88 键跟着试听弹，`synth.keyEvs` 同源任务表 ±50 ms 完美 / ±150 ms 不错 / 漏 / 错，HUD 实时显示准确率、连击、八度，支持 `[ ]` 换八度、重来、暂停冻结评分。`_v44_practice_test.js` 14/14。\n"
    return s.replace(a, bullet + a, 1)
rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-22 · v0.44.0" in s: return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.43.0 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.44.0 当前）", 1)
    block = """## 最新 · 2026-12-22 · v0.44.0 跟弹练习（电脑键盘 / 88 键点击 + 实时评分）

- **目标**：对齐虫虫钢琴的跟弹练习，听完自己弹并实时打分。
- **前端**：`web/app.js` 新增 §7.6.1（在 vkbInit 之后、瀑布流之前）：`PR_KEYMAP`（KeyZ..KeyM=0..11，KeyQ..KeyU=12..23，KeyI..KeyP=24..28）、`practice` 状态、`practiceArm/practiceSkipTo/practicePress/practiceTick/practiceReset/practiceSetOn/practiceInit`；`vkbArm` 调 `practiceArm`，`vkbInit` 调 `practiceInit`，`pianoTick` 旁新增 `practiceTick`，`vkb` pointerdown 调 `practicePress`。
- **UI**：`web/index.html` `#vkbWrap` 加 `#practiceChk` 与 `#prBar`（准确率/完美/不错/漏/错/连击/八度/提示/重来）；`web/style.css` 加 `.prbar` 与手机适配。
- **判定**：`synth.keyEvs` 过滤独奏/静音手后排序；±50 ms 完美、±150 ms 不错、超时漏、错音错；准确率=(完美+0.65×不错)/总数；暂停冻结；每轮 `vkbArm` 重置；中途开启跳过已播音。
- **测试**：`_v44_practice_test.js` 14/14；`node --check app.js`；`_test_perf_cache.py` 11/11。
- **版本**：`_bump.py 0.44.0`；`_doc_v44.py` + `_md2html.py` + PDF；`_push_v44.py`。

"""
    a = "## 最新 · 2026-12-22 · v0.43.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-22 · v0.43.0", 1)
    return s
rw("server/tmp/_state_latest.md", state_fn)
print("done")
