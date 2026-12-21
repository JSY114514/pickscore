# -*- coding: utf-8 -*-
"""v0.40.0 文档同步（幂等）：左右手分配不交叉（按住上限 3 格 + 交叉罚 + 按 onset 分组前瞻罚）"""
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

## 2026-12-21 · v0.40.0：左右手分配「双手不交叉」

**现象**：用户反馈排谱逻辑会「随便出现双手交叉」——同一时刻左手按着的音高于右手。统计曲谱库（每 onset 时刻双手都有音在响且 max(左手) > min(右手)）：改前 c66f66 4 处、ba20ba 26 处、542ed2 4 处、531e44 0 处、06d90d 4 处、likai（你离开的事实，1704 音）17 处，最深跨 19–21 半音。根因：踏板/延音让转录出的时值极长（最长 96–128 格 = 12–16 拍），`active` 认为手指整段都按着，把右手 3 键占满，后续高音被挤去左手；`55–61` 边界音「跟上一个音」也会把一只手卡在中间，挡住后面的低音。

**`server/hands.py`**
- 新增 `HAND_HOLD_CAP = 3`：手型判断只看「最近 3 格还按着的音」（`active` 追加的结束时刻 = `start + min(dur, 3)`），长音靠踏板自然衰减，不再整段占满手位；谱面时值/试听/导出均不受影响。
- `_score` 新增**交叉罚**：此刻左手最高音 > 右手最低音（含还按着的音）`cost += 20000 + 差×500`；权重刻意小于物理硬约束（跨度 1e6 / 键数 1e5），只有实在腾不出手才允许。
- 新增**前瞻罚**：本组音符按住时间窗（≤ 3 格）内、后续 onset 组里「比本组最低音还低的明确低音（≤54）」只对左手检查、「比本组最高音还高的明确高音（≥62）」只对右手检查；到未来那一刻还按着的音 + 本组音 + 未来那组音若放不进同一只手（跨度 > span_max 或 >3 键），该未来组每组罚 60000，提前把本组音分给能接住的手。
- **踩坑记录**：① 前瞻最初逐音 15000 且不看阈值，把中等音误判成高音 → 交叉反而变多，改为阈值 + 按 onset 分组；② 中间版本在 `_score` 里把当前 `active` 的音直接并进未来组，没看这些音是否在未来时刻之前就结束了（542ed2 st1939 的 53 在 1940 结束，却挡住 1943 的低音）→ 改为逐未来 onset 只取 `end > fsj` 的按着音，交叉从 19 半音降到 2 半音、再借 60000 权重消除；③ 按住上限实测 8/6/5/4/3/2：cap 3 在 7 首曲库上交叉全部为 0（cap 4 仍余 1 处、cap 2 反而回涨），定为 3。

**`web/app.js`**：`splitHands` 逐位镜像 `HOLD_CAP = 3`（`active` 追加与前瞻 `newEnds` 都用 `Math.min(dur, 3)`）、交叉罚、按 onset 分组前瞻罚；前后端 MD5 逐位一致。

**实测**：7 首曲库（含新增 你离开的事实 / shuei 2499 音）按 3 格口径交叉全部 **0**（改前合计 55 处）；同刻每只手跨度超限只剩数学无解（全组跨度 >24 半音或 >6 个音，两只手各 12 半音 / 3 键也放不下：6e50ff 16、ec2b21 57），其余全部 ≤12。`_test_hand_span.js` 25/25（前后端 MD5 逐位一致 + 同刻跨度）；`_test_v29_hand_parity.js` 35/35；`_test_hand_span.py` 全过（口径更新：跳过数学无解、持续音冲突按 3 格口径、新增交叉=0 断言）；`_test_v29_hands.py`、`_test_hand_mode.py`、`_test_hand_collide.py`、`_test_v29_hand_parity` 全过。性能：2523 音 Python `split_hands` 约 0.19–0.46s。

---

"""

def log_fn(s):
    if "v0.40.0：左右手分配「双手不交叉」" in s:
        return s
    a = "## 2026-12-21 · v0.39.1：分享 / 取消分享秒响应"
    assert a in s
    return s.replace(a, LOG + a, 1)

rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.39.1**", "**版本 v0.40.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.39.1 变更摘要", "### 10.1 v0.20.7 → v0.40.0 变更摘要", 1)
    old = "- **手型跨度（v0.28.0；v0.34.1 收紧）**："
    if "**双手不交叉（v0.40.0）**" not in s and old in s:
        add = ("- **双手不交叉（v0.40.0）**：新增 `HAND_HOLD_CAP = 3`（手型判断只看最近 3 格还按着的音，踏板/延音的超长时值不再整段占手位）；`_score` 加交叉罚（此刻左手最高音 > 右手最低音：`20000 + 差×500`，低于物理约束 1e6/1e5）；前瞻罚看本组按住时间窗（≥3 格）内后续 onset 组里明确低音（≤54 且 <本组最低）/ 明确高音（≥62 且 >本组最高），只对对应手检查，到那一刻还按着的音 + 本组 + 未来组放不进同一只手（跨度 > span_max 或 >3 键）每组罚 60000。前端 `splitHands` 逐位镜像。7 首曲库按 3 格口径交叉合计 55 → 0，同刻跨度除数学无解外全部 ≤12。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.40.0 |" not in s:
        row = ("| v0.40.0 | 用户反馈排谱偶尔出现双手交叉 | `server/hands.py` 新增 `HAND_HOLD_CAP = 3`（长音不整段占手位）、`_score` 交叉罚（左手最高 > 右手最低 20000+差×500）、按 onset 分组前瞻罚（未来 3 格内明确低/高音接不住每组 60000）；`web/app.js` `splitHands` 逐位镜像 | 7 首曲库交叉 55 → 0（按 3 格口径）；`_test_hand_span.js` 25/25、`_test_v29_hand_parity.js` 35/35、`_test_hand_span.py` 全过、`_test_v29_hands.py` / `_test_hand_mode.py` / `_test_hand_collide.py` 全过 |\n")
        a = "| v0.39.1 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s

rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**双手不交叉（v0.40.0）**" in s:
        return s
    lines = s.split("\n")
    idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **分享秒响应（v0.39.1）**"):
            idx = i
            break
    assert idx is not None
    lines.insert(idx, "- **双手不交叉（v0.40.0）**：左右手分配加了「此刻左手最高音不高于右手最低音」的交叉罚分 + 未来 3 格前瞻（后续低音/高音接不住就提前换手），长音不再整段占手位；7 首曲库交叉从 55 处降到 0，同刻跨度仍守一个八度 / 最多 3 键，前后端逐位一致。")
    return "\n".join(lines)

rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.40.0**" in s:
        return s
    a = "- **v0.39.1**："
    assert a in s
    bullet = "- **v0.40.0**：左右手分配双手不交叉。`server/hands.py` 新增 `HAND_HOLD_CAP = 3`（手型判断按最近 3 格）、`_score` 加交叉罚（`20000 + 差×500`）与按 onset 分组前瞻罚（未来按住窗口内明确低/高音接不住每组 60000）；`web/app.js` `splitHands` 逐位镜像。7 首曲库按 3 格口径交叉 55 → 0；`_test_hand_span.js` 25/25、`_test_v29_hand_parity.js` 35/35、`_test_hand_span.py` / `_test_v29_hands.py` / `_test_hand_mode.py` / `_test_hand_collide.py` 全过。\n"
    return s.replace(a, bullet + a, 1)

rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-21 · v0.40.0" in s:
        return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.39.1 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.40.0 当前）", 1)
    block = """## 最新 · 2026-12-21 · v0.40.0 左右手分配「双手不交叉」

- **后端 `server/hands.py`**：`HAND_HOLD_CAP = 3`（`active` 追加 `start + min(dur, 3)`）；`_score` 交叉罚（左手最高 > 右手最低：`20000 + 差×500`）；前瞻罚（本组按住时间窗 `st + min(3, maxdur)` 内，后续 onset 组里 `≤54 且 < 本组最低` 只查左手、`≥62 且 > 本组最高` 只查右手；到该 onset 还按着的音 `end > fsj` + 本组 + 未来组放不进同一只手 → 每组 +60000）。
- **前端 `web/app.js`**：`splitHands` 逐位镜像 `HOLD_CAP = 3`、交叉罚、前瞻罚。
- **实测**：7 首曲库（含 你离开的事实 1704 音、shuei 2499 音）按 3 格口径交叉全部 0（改前合计 55 处）；同刻跨度超限仅剩数学无解（全组跨度 >24 或 >6 音）。`_test_hand_span.js` 25/25、`_test_v29_hand_parity.js` 35/35、`_test_hand_span.py`、`_test_v29_hands.py`、`_test_hand_mode.py`、`_test_hand_collide.py` 全过。
- **版本**：`_bump.py 0.40.0`；`_doc_v40.py` + `_md2html.py` + PDF；`_push_v40.py`。

"""
    a = "## 最新 · 2026-12-21 · v0.39.1"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-21 · v0.39.1 分享 / 取消分享秒响应", 1)
    return s

rw("server/tmp/_state_latest.md", state_fn)
print("done")