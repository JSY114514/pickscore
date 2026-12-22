# -*- coding: utf-8 -*-
"""v0.42.0 文档同步（幂等）：宽和弦自动琶音（滚奏）+ 三连音跨度保护。"""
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

## 2026-12-22 · v0.42.0：宽和弦自动琶音（滚奏）+ 三连音跨度保护

用户反馈：「有些地方还是反人类，没有人会是 11 度手吧。」

诊断（7 首曲库全量扫描）后确认两类来源：
- **同刻多音簇，两只 12 半音手数学上覆盖不了**：`6e50ff` 15 处（如 `43,55,59,71,74` 最小最大跨度 15，最优切分仍有一只手 15–17+ 半音）、`ec2b21` 52 处（如 `46,53,61,78` 最优分法左 46,53,61 跨 15）。这类不是排谱失误，而是钢琴谱里的「宽和弦」——专业写法是标琶音（滚奏），不删音、不要求一只手同时按住 11 度。
- **三连音后处理无条件整组同手**：某些三连音归并后会把同刻音簇并到一只手，制造本来可避免的超限手型。

实现：
- `server/hands.py` 新增 `arp_chords(notes, hand_span, hands)`：按「同手 + 同起音时刻」分桶，跨度 > 当前手型上限（默认 12 半音）即判为需琶音和弦，简谱 / ABC / MusicXML 共用这一份判据。
- `server/hands.py:split_hands` 第 4 步三连音归并前校验每个受影响起音时刻的同手跨度，若归并会制造 > 上限的手型就整体回滚（手动锁定仍永不被改写）；前端 `splitHands` 同步同一逻辑。
- `server/jianpu.py`：`_Item` 增加 `arp`，`_layout` 按 `span_max` 标记；`_acc_pad / _item_w` 为波浪线让出 8px；`_draw_item` 在宽和弦数字左侧画竖向琶音波浪线。
- `server/main.py`：`build_abc` 的 `token_of` 对跨度 > 手型上限的同刻和弦加 `!arpeggio!`（abcjs 原生支持）。
- `server/xml_gen.py`：`build_score_xml` 对同类和弦首个音加 `<arpeggiate/>`（MusicXML 标准琶音记号，Verovio 可渲染）。
- `web/index.html`：手型跨度提示更新，说明宽和弦自动标琶音。
- 实测：`6e50ff` 16 组、`ec2b21` 57 组宽和弦，三端标记逐一覆盖；其余 5 首 0 组。`_test_arp.py` 16/16、`_test_hand_span.py/.js` 25/25 全过。

---

"""
def log_fn(s):
    if "v0.42.0：宽和弦自动琶音" in s:
        return s
    a = "## 2026-12-21 · v0.41.0："
    assert a in s
    return s.replace(a, LOG + a, 1)
rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.41.0**", "**版本 v0.42.0**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.41.0 变更摘要", "### 10.1 v0.20.7 → v0.42.0 变更摘要", 1)
    old = "- **排谱大优化（v0.41.0）**："
    if "**宽和弦自动琶音（v0.42.0）**" not in s and old in s:
        add = ("- **宽和弦自动琶音（v0.42.0）**：新增 `hands.arp_chords` 统一识别同手同刻跨度 > 手型上限的宽和弦（如 4–6 音挤一拍、两只 12 半音手数学上无法覆盖）：简谱画竖向琶音波浪线、ABC 加 `!arpeggio!`、MusicXML 加 `<arpeggiate/>`，不删音、不要求单手硬撑 11 度；`split_hands` 三连音整组归并前校验起音时刻跨度，会超限则回滚；前端 `splitHands` 同步。测试 `_test_arp.py` 16/16。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.42.0 |" not in s:
        row = ("| v0.42.0 | 用户反馈谱面仍有反人类的 11 度手型 | `hands.py` 新增 `arp_chords` 宽和弦判据；`split_hands` 三连音归并跨度回滚；`jianpu.py` 波浪线、`main.py` ABC `!arpeggio!`、`xml_gen.py` `<arpeggiate/>`；前端 `splitHands` 同步；`index.html` 提示更新 | `_test_arp.py` 16/16、`_test_hand_span.py/.js` 25/25 |\n")
        a = "| v0.41.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s
rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**宽和弦自动琶音（v0.42.0）**" in s:
        return s
    lines = s.split("\n")
    idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **排谱大优化（v0.41.0）**"):
            idx = i; break
    assert idx is not None
    lines.insert(idx, "- **宽和弦自动琶音（v0.42.0）**：同刻多音簇拆给两只手后仍有单手必超一个八度（11 度手）时，不再硬塞也不删音——简谱画竖向琶音波浪线、五线谱标琶音记号，按滚奏依次弹出；三连音归并也不会再制造超限手型。")
    return "\n".join(lines)
rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.42.0**" in s:
        return s
    a = "- **v0.41.0**："
    assert a in s
    bullet = "- **v0.42.0**：宽和弦自动琶音（滚奏）+ 三连音跨度保护。`hands.arp_chords` 统一识别同手同刻跨度 > 手型上限（12 半音）的宽和弦：简谱左侧画竖向波浪线、ABC 加 `!arpeggio!`、MusicXML 加 `<arpeggiate/>`；`split_hands` 三连音整组归并前校验跨度，会制造超限手型则回滚（前端 `splitHands` 同步）；`6e50ff` 16 组、`ec2b21` 57 组宽和弦三端标记全覆盖，`_test_arp.py` 16/16、`_test_hand_span.py/.js` 25/25。\n"
    return s.replace(a, bullet + a, 1)
rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-22 · v0.42.0" in s:
        return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.41.0 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.42.0 当前）", 1)
    block = """## 最新 · 2026-12-22 · v0.42.0 宽和弦自动琶音（滚奏）+ 三连音跨度保护

- **根因**：同刻多音簇在两只 12 半音手下数学上覆盖不了（`6e50ff` 15 处、`ec2b21` 52 处，最优切分仍有单手 15–17+ 半音）；三连音后处理无条件整组同手也可能制造超限手型。
- **`server/hands.py`**：新增 `arp_chords(notes, hand_span=0, hands=None)`，按同手同起音分桶、跨度 > `norm_span` 即返回下标组；`split_hands` 第 4 步三连音归并后校验受影响起音时刻同手跨度，超限回滚（手动锁定不变）。
- **三端渲染**：`jianpu.py` `_Item.arp` + `_layout(span_max)` + `_acc_pad/_item_w` 让位 `ARP_W=8` + `_draw_item` 左侧竖向波浪线；`main.py:build_abc token_of` 加 `!arpeggio!`；`xml_gen.py:build_score_xml` 首个音加 `<arpeggiate/>`。
- **前端**：`web/app.js splitHands` 第 4 步同步跨度回滚；`web/index.html` 手型提示更新 v0.42.0。
- **测试**：`_test_arp.py` 16/16（合成判据 + 三连音回滚 + 曲库三端计数），`_test_hand_span.py/.js` 25/25 前后端逐位一致。
- **版本**：`_bump.py 0.42.0`；`_doc_v42.py` + `_md2html.py` + PDF。

"""
    a = "## 最新 · 2026-12-21 · v0.41.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-21 · v0.41.0", 1)
    return s
rw("server/tmp/_state_latest.md", state_fn)
print("done")
