# -*- coding: utf-8 -*-
"""v0.41.0 文档同步（幂等）：排谱大优化（连贯双手）+ 转谱任务队列。"""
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

## 2026-12-21 · v0.41.0：排谱大优化（连贯双手）+ 转谱任务队列

**一、排谱大优化（`server/hands.py` + 前端 `splitHands`）**

用户反馈：旧版排谱会出现「左手刚在低音区，突然飙到最高音」的跨手大跳，双手根本转不过来；音少时也不一定非要一只手弹完，拆成两只手更好弹；自己还是 8 度手（极限 9 度），没到「一个八度内随便弹都流畅」的水平。

- `split_hands` 从逐时刻贪心打分改为 **beam search（束宽 12）整段前瞻**：状态记录两只手各自的手位中心与还在按住的音，整首回溯最优路径，不再只看眼前一组。
- **舒适跨度收紧到 8 半音（6 度）**：同刻 / 按住并集跨度超过 8 半音按平方重罚（90）；物理硬上限仍是 12 半音（一个八度）与 5 键硬上限（3 键软罚 900/键）。8 度双音 / 8 度三和弦现在会拆给两只手（如 D4-G4-D5 → 左·右·右），10 度三和弦 → 左 2 右 1；窄手型仍保持整手。
- **手位移动代价**：一只手距上一组中心 5 半音内免费，超出部分平方罚（8/半音²）；一次移动超过 12 半音再叠加平方重罚（300/半音²），彻底压住低音→最高音的硬跳，大跨度旋律自然分给两手轮流接。
- 双手不交叉（20000 + 500×半音）、按住音参与跨度与交叉检查、音区归属（58 分界，每半音 30）、原归属切换 10、未来 3 格前瞻 60000 全部保留；三连音整组同手，若组内有手动锁定音则其余未锁定音跟随锁定手，手动锁定永不被改写。
- 前端 `splitHands` 使用同一套整数代价、同一束宽与并列规则，与后端逐位一致。
- **曲库诊断（7 首）**：同刻跨度超限合计 238 处 → 0；双手交叉 0；短间隔大跳（≤2 拍内 >12 半音）显著下降：c66f66 50→27（最大 33→19）、ba20ba 1→0（最大 18→11）、531e44 111→约 80（最大 63→31）、06d90d 121→约 80（最大 63→31）、6e50ff 86→约 65（最大 35→26）、ec2b21 216→约 60–90（最大不变 24）。

**二、转谱任务队列（`web/app.js` / `index.html` / `style.css`）**

- 新拖入的音频不再顶掉正在转的那份，而是排到队尾；文件选择与拖拽都支持一次多份。
- 进度条下方新增任务队列面板 `#jobQueue`：正在转的行显示「正在转谱 + 停止」；排队行显示「⋮⋮ 手柄 + 序号 + 文件名 + 排队中 + 取消」。
- 排队项可按住 `⋮⋮` 拖动调整顺序（Pointer Events，鼠标 / 触摸通用，只排未开始的任务）；点某个排队项的「取消」只精准移除那一项，不碰正在跑的任务与后端任务；取消正在跑的会自动开始下一项；队列清空自动隐藏。
- 每项入队时固化当时的引擎 / 分离 / 模式设置；后端 409 等待、取消即中止等 v0.24.2 / v0.40.1 行为全部保留。

**三、测试**

- 新增 `server/tmp/_v41_queue_test.js`（Edge headless + CDP 真页面 + 真后端）：12/12 通过 —— 一次选 3 份音频第 1 份在转后 2 份入队可见、拖动排队项顺序互换且不影响运行项、精准取消排队项（DOM / JOB / 后端 busy 与进度均不受影响）、取消正在跑的自动开始下一项、全部取消后队列隐藏且后端空闲、曲谱库数量不变、无 JS 异常。
- 更新 `server/tmp/_v24_cancel_test.js` 第 4 步为队列新行为并重跑：29/29 通过。
- 排谱回归：`_test_hand_span.py` / `_test_hand_span.js` 25/25、`_test_v29_hands.py`、`_test_v29_hand_parity.js` 35/35、`_test_hand_mode.py`、`_test_hand_collide.py` 全过；7 首曲库前后端 MD5 逐位一致。

---

"""

def log_fn(s):
    if "v0.41.0：排谱大优化（连贯双手）+ 转谱任务队列" in s:
        return s
    a = "## 2026-12-21 · v0.40.1：取消转谱即时生效"
    assert a in s
    return s.replace(a, LOG + a, 1)

rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.40.1**", "**版本 v0.41.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.40.1 变更摘要", "### 10.1 v0.20.7 → v0.41.0 变更摘要", 1)
    old = "- **取消即时生效（v0.40.1）**："
    if "**排谱大优化（v0.41.0）**" not in s and old in s:
        add = ("- **排谱大优化（v0.41.0）**：`hands.py:split_hands` 改为束宽 12 的 beam search，状态含双手手位中心与按住音，整段回溯最优；舒适跨度收紧到 8 半音（6 度）平方重罚、物理硬上限仍为 12 半音与 5 键（3 键软罚 900/键）；手位移动 5 半音内免费、超出平方罚（8/半音²），超 12 半音叠加 300/半音² 重罚；保留不交叉、按住并集、前瞻、音区与归属罚，三连音整组同手且手动锁定优先；前端 `splitHands` 同一套整数代价逐位一致。曲库 7 首同刻跨度超限 238→0、交叉 0、短间隔大跳显著下降。\n"
               "- **转谱任务队列（v0.41.0）**：新音频入队不顶掉正在转的（文件选择 / 拖拽支持多份）；`#jobQueue` 显示正在转（停止）与排队中（取消、⋮⋮ 拖拽手柄）任务；`cancelQueuedItem` 精准移除单个排队项不碰运行任务；取消运行项后自动 pump 下一项；队列清空自动隐藏。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.41.0 |" not in s:
        row = ("| v0.41.0 | 用户反馈排谱低音→高音大跳、音少也硬塞一手、需要任务队列可见可拖可精准取消 | `hands.py` beam search 连贯排谱（舒适跨度 8、手位移动 / 大跳重罚、8 度宽手型优先拆手）；前端 `splitHands` 同步；`app.js`/`index.html`/`style.css` 新增转谱队列面板、多文件入队、拖拽排序、精准取消排队项 | `_v41_queue_test.js` 12/12、`_v24_cancel_test.js` 29/29、排谱回归全过（`_test_hand_span` 25/25、`_test_v29_hand_parity` 35/35、`_test_hand_mode`、`_test_hand_collide`） |\n")
        a = "| v0.40.1 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s

rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**排谱大优化（v0.41.0）**" in s:
        return s
    lines = s.split("\n")
    idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **取消即时生效（v0.40.1）**"):
            idx = i
            break
    assert idx is not None
    lines.insert(idx, "- **排谱大优化（v0.41.0）**：排谱改为整段束搜索，一只手不会再刚在低音区突然飙去最高音；舒服跨度收紧到 6 度内，8 度双音 / 三和弦会优先拆给两只手，大跨度旋律自然两手轮流接（一个八度硬上限与不交叉仍保留）；实测 7 首曲库同刻跨度超限 238→0。")
    lines.insert(idx + 1, "- **转谱任务队列（v0.41.0）**：一次拖入 / 选择多份音频会依次排队，顶部显示「正在转谱 + 排队中」列表；排队项可按 ⋮⋮ 拖动调整顺序、可单独取消而不影响正在转的那份；取消正在转的会自动开始下一项。")
    return "\n".join(lines)

rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.41.0**" in s:
        return s
    a = "- **v0.40.1**："
    assert a in s
    bullet = "- **v0.41.0**：排谱大优化（连贯双手）+ 转谱任务队列。`hands.py:split_hands` 改束宽 12 beam search（手位中心移动代价：5 半音免费、超出平方罚，超 12 半音重罚；舒适跨度 8 半音平方罚，物理极限仍 12 半音 / 5 键；三连音整组同手且手动锁优先），前端 `splitHands` 逐位一致；7 首曲库同刻跨度超限 238→0、交叉 0。前端新增多文件入队、`#jobQueue` 任务列表（正在转 + 排队中）、排队项 ⋮⋮ 拖拽排序、精准取消排队项、取消运行项自动 pump 下一项。测试：`_v41_queue_test.js` 12/12、`_v24_cancel_test.js` 29/29、`_test_hand_span` 25/25、`_test_v29_hand_parity` 35/35、`_test_hand_mode` / `_test_hand_collide` 全过。\n"
    return s.replace(a, bullet + a, 1)

rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-21 · v0.41.0" in s:
        return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.40.1 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.41.0 当前）", 1)
    block = """## 最新 · 2026-12-21 · v0.41.0 排谱大优化（连贯双手）+ 转谱任务队列

- **后端 `server/hands.py`**：`split_hands` 改为 beam search（`HAND_BEAM=12`），状态 `(cost, serial, pos1, pos2, act1, act2, nodeId)` 整段回溯；`HAND_COMFORT_CAP=8` / `HAND_COMFORT_W=90`（同刻 / 按住并集超舒服区平方罚），`HAND_KEYS_W=900`（>3 键软罚）/ `HAND_KEYS_HARD=5`，`HAND_MOVE_FREE=5` / `HAND_MOVE_W=8` / `HAND_LEAP_SAFE=12` / `HAND_LEAP_W=300`，`HAND_REG_W=30`，物理硬上限 `HAND_SPAN_MAX=12`、交叉 20000+500×、前瞻 60000；三连音整组同手，组内锁定音优先、手动锁永不被改写。
- **前端 `web/app.js`**：`splitHands` 同一套整数代价与束宽（7 首曲库 MD5 前后端一致）；新增转谱队列 `JOB.queue` / `JOB.running`、`enqueueAudioFile` / `pumpQueue` / `runAudioItem` / `renderQueue` / `cancelQueuedItem` / `initJobQueueUI`、指针拖拽排序（仅 queued 行 `.qhandle`）、`handleFiles` 多文件异步入队、`handleFile` 音频早路由入队。`index.html` 新增 `#jobQueue`、`fileInput multiple`；`style.css` 追加队列样式与 ≤640px 适配。
- **实测**：`_v41_queue_test.js` 12/12；`_v24_cancel_test.js`（第 4 步更新为队列新行为）29/29；`_test_hand_span.py` / `.js` 25/25；`_test_v29_hands.py`、`_test_v29_hand_parity.js` 35/35、`_test_hand_mode.py`、`_test_hand_collide.py` 全过。
- **版本**：`_bump.py 0.41.0`；`_doc_v41.py` + `_md2html.py` + PDF；`_push_v41.py`。

"""
    a = "## 最新 · 2026-12-21 · v0.40.1"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-21 · v0.40.1", 1)
    return s

rw("server/tmp/_state_latest.md", state_fn)
print("done")