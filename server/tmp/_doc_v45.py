# -*- coding: utf-8 -*-
"""v0.45.0 文档同步（幂等）：跟弹练习 2.0（最佳成绩 + 错音重练 + A–B 循环衔接）。"""
import io, os
ROOT = r"D:\拾谱"
def rw(name, fn):
    p = os.path.join(ROOT, name)
    s = io.open(p, encoding="utf-8").read(); t = fn(s)
    if t != s: io.open(p, "w", encoding="utf-8", newline="\n").write(t); print("[改]", name)
    else: print("[同]", name)

LOG = """---

## 2026-12-22 · v0.45.0：跟弹练习 2.0（最佳成绩落盘 + 错音重练 + A–B 循环）

**目标**：把 v0.44.0 的「能弹能打分」补成能复盘、能重复练的练习闭环——每首曲记住最好成绩，漏音后不用整首重来。

**实现（纯前端，`web/app.js` §7.6.1 + `web/index.html` + `web/style.css`）**
- **最佳成绩**：新增 `ps_practice_best`（localStorage，key 优先 `id:<scoreId>`，未建档曲用 `标题+音符数+首尾音指纹`），记录 `acc / combo / runs / lastAcc / at`；每完成一轮（全部音判定完毕，含超时漏音）自动 `practiceFinish()` → 准确率更高（或同分连击更高）才刷新最佳，同曲遍数累加；HUD 新增「最佳」项（`#prBest`，格式 `100% · 4连`，title 里显示遍数与最近一次成绩），换曲 / 从曲谱库打开新谱自动刷新（`practiceScoreChanged` 挂在 `renderScore`）。
- **错音重练**：`practiceTick` 记录每个超时漏音的时刻 `missedT`；本轮完成且有漏音时 HUD 显示「错音重练」（`#prRetryMiss`），点击 `practiceRetryMiss()` 从第一个漏音处 `playNoteSequence({from: firstMissT})` 重新起播，只带这一处往后的音（`practiceArm` 自动清零本轮统计），不用整首重来。
- **完成提示**：本轮结束显示 `本轮完成 · 准确率 xx% · 最大连击 x [· 漏 n] [· 新纪录]`，全对绿色反馈；HUD 的「重来」仍保留从头重播。
- **A–B 循环**：沿用 v0.44 每遍起播 `vkbArm → practiceArm` 的清零逻辑；每一遍单独计分并一起争最佳，循环重开后当轮清零、最佳保留（用 2 小节 8 音实测）。
- 手机端 HUD 自动换行：`#prBest` 浅蓝显示，操作按钮收进 `.pr-acts`，≤640px 隐藏键位说明、按钮靠右。

**测试**：新增 `server/tmp/_v45_practice2_test.js`（Edge headless + CDP 真页面）18/18：HUD 初始状态 / 4 音全对 100% 落盘并提示新纪录 / 第二遍漏 1 音最佳不被覆盖且遍数=2 / 错音重练从 0.5s 第 2 音起只带 3 音 / 换曲最佳 -- 与换回恢复 / 刷新页面持久化 / A–B 8 音循环首遍记录 8 连、重开清零且最佳保留 / 零页面异常。`_v44_practice_test.js` 14/14 回归通过，`node --check web/app.js` 通过。

---
"""
def log_fn(s):
    if "v0.45.0：跟弹练习 2.0" in s: return s
    a = "## 2026-12-22 · v0.44.0："
    assert a in s
    return s.replace(a, LOG + a, 1)
rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.44.0**", "**版本 v0.45.0**", 1)
    s = s.replace("最后更新 2026-12-21", "最后更新 2026-12-22", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.44.0 变更摘要", "### 10.1 v0.20.7 → v0.45.0 变更摘要", 1)
    old = "- **整体项目优化（v0.43.0）**："
    if "**跟弹练习 2.0（v0.45.0）**" not in s and old in s:
        add = ("- **跟弹练习 2.0（v0.45.0）**：`practiceFinish()` 在一轮全部判定完毕后自动结算，`ps_practice_best` 按曲保存最佳准确率 / 最大连击 / 完成遍数（`scoreId` 优先，未建档曲用标题+首尾音指纹），HUD 增加 `#prBest`；`practiceTick` 记录超时漏音 `missedT`，完成后 `#prRetryMiss`「错音重练」从第一个漏音处 `from: firstMissT` 重播；A–B 循环每遍单独计分、最佳跨遍保留；`renderScore` 调 `practiceScoreChanged` 刷新换谱后的最佳显示。测试 `_v45_practice2_test.js` 18/18。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.45.0 |" not in s:
        row = ("| v0.45.0 | 跟弹练习 2.0：最佳成绩落盘 + 错音重练 + A–B 循环复盘 | `web/app.js` §7.6.1 增加 `practiceStoreKey/practiceAccuracy/practiceLoadBest/practiceSaveBest/practiceFinish/practiceRetryMiss/practiceScoreChanged`，`practice` 状态加 `best/done/skipped/finished/missedT`；`index.html` 加 `#prBest` 与 `#prRetryMiss`；`style.css` 加 `.pr-acts` 与 `#prBest`；`renderScore` 挂 `practiceScoreChanged` | `_v45_practice2_test.js` 18/18、`_v44_practice_test.js` 14/14、`node --check app.js` |\n")
        a = "| v0.44.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s
rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**跟弹练习 2.0（v0.45.0）**" in s: return s
    lines = s.split("\n"); idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **跟弹练习（v0.44.0）**"): idx = i + 1; break
    assert idx is not None
    lines.insert(idx, "- **跟弹练习 2.0（v0.45.0）**：每首曲自动记录最佳准确率 / 最大连击 / 完成遍数（localStorage，刷新/换曲不丢）；一轮结束后给出结算提示，有漏音时可点「错音重练」从第一个漏音处接着练；A–B 循环每一遍单独计分、最佳保留。")
    return "\n".join(lines)
rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.45.0**" in s: return s
    a = "- **v0.44.0**："
    assert a in s
    bullet = "- **v0.45.0**：跟弹练习 2.0。每首曲最佳成绩（准确率 / 连击 / 遍数）存 localStorage，完成后自动结算并提示新纪录；漏音后出现「错音重练」从首个漏音处重播（只练后续音）；A–B 循环每遍单独计分、最佳保留。`_v45_practice2_test.js` 18/18。\n"
    return s.replace(a, bullet + a, 1)
rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-22 · v0.45.0" in s: return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.44.0 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.45.0 当前）", 1)
    block = """## 最新 · 2026-12-22 · v0.45.0 跟弹练习 2.0（最佳成绩 + 错音重练 + A–B 循环）

- **目标**：把 follow 跟弹从“能打分”补成“能复盘、能重复练”。
- **前端**：`web/app.js` §7.6.1 增 `practiceStoreKey / practiceAccuracy / practiceLoadBest / practiceSaveBest / practiceFinish / practiceRetryMiss / practiceScoreChanged`；`practice` 加 `best/done/skipped/finished/missedT`；`renderScore` 两处调 `practiceScoreChanged` 刷新换谱后的最佳。
- **交互**：`ps_practice_best`（localStorage）按曲保存 `acc/combo/runs/lastAcc/at`（`id:<scoreId>` 优先，未建档用标题+音符指纹）；完成后提示准确率/最大连击/漏/新纪录；有漏音显示 `#prRetryMiss`「错音重练」从首个漏音 `from` 重播；A–B 循环每遍单独计分、最佳保留。
- **UI**：`web/index.html` 加 `#prBest`、`#prRetryMiss`、`.pr-acts`；`web/style.css` 加 `#prBest` 浅蓝、`.pr-acts` 与手机端按钮靠右。
- **测试**：`_v45_practice2_test.js` 18/18；`_v44_practice_test.js` 14/14；`node --check web/app.js`。
- **版本**：`_bump.py 0.45.0`；`_doc_v45.py` + `_md2html.py` + PDF；`_push_v45.py`。

"""
    a = "## 最新 · 2026-12-22 · v0.44.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-22 · v0.44.0", 1)
    return s
rw("server/tmp/_state_latest.md", state_fn)
print("done")