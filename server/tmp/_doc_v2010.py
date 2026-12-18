# -*- coding: utf-8 -*-
"""v0.20.10：日志 + README 版本记录。"""
import io

ROOT = r"D:\拾谱"

LOG_ANCHOR = "## 2026-12-18 · v0.20.9：曲谱库 + 识别精度的三处收紧"

LOG_NEW = """## 2026-12-18 · v0.20.10：曲谱库被批处理灌垃圾——加 `autoSave` 门槛

**问题**：v0.20.9 的曲谱库上线后跑真实音频端到端，`GET /api/scores` 返回 **22 条**，全是 `midi_bad` / `midi_test` 的文件名（`vel_dyn`、`vel0_off`、`sysex`、`same_note_retrig`、`running`、`mixed_drum`、`fmt1_tempo`、`13441875254438003` 1400 音 1185 KB 那条等）。

**根因**：`api_rebuild` 末尾的「没有 `scoreId` 就自动建一条」逻辑把「用户刚传了一份 MIDI」和「批处理跑 24 个样本」当成同一件事。`_batch_collide.py` 24 次、`_test_print_pages.py` 若干次、`_test_edit_consistency.py` 全部触发建档。真实用户点一次「看示例」或改谱重排也会往库里塞。

**改法**：
- `RebuildIn` 加 `autoSave: bool = False`，注释写明只有「用户刚传了一份 MIDI」才允许自动建档，改谱重排 / 批处理 / 打印预览都不许往库里塞东西。
- `api_rebuild` 的自动建档条件从 `elif not _sid and notes:` 改成 `elif body.autoSave and not _sid and notes:`。
- 前端 `rebuildScore(msg, silent)` 加第三参数 `autoSave`，body 多发一个 `autoSave: !!autoSave`；只有 `handleFile` 的 MIDI 分支 `rebuildScore(null, true, true)` 传 true，改谱三处调用（拍号、撤销、改音）都不传，默认 false。
- 音频路径不受影响：它走 `api_transcribe` → `score_save`，自动建档本来就该发生。
- `_test_scores.py` 的 body 补 `"autoSave": True`，否则 26 项全挂。

**清理**：`server/scores/` 里 22 条垃圾删掉 21 条，只留 `13441875254438003`（1400 音那份是真曲谱）。

**验证**：
- 新写 `_test_autosave.py` 3 项：不带 `autoSave` 不建档（1→1）、带 `autoSave` 建档（1→2）、带 `scoreId` 只更新不新增（2→2）→ 3/3。
- `_batch_collide.py` 24 个样本跑完，库里条目数 **1 → 1，变化 0**（修前会 +24）。
- `_test_scores.py` 26/26、`_test_edit_consistency.py` 11/11、`_test_e2e_audio.py` 19/19、`_test_noise_gate.py` 10/10、`_test_rebuild_tempo.py` 7/7、`_test_jianpu_tempo.py` 12/12、`_midi_regress.js` 10/10、`_test_events.js` 25/25、`_test_tuplets2.js` 11/11、`_test_bad_midi.js` 0 FAIL。
- 用户那份 1400 音重检五项碰撞：①0 ②0 ③0 ④0 ⑤0，弧 178 条 / 减时线 2211 条 / 大括号 31 条。

**教训**：「自动保存」这类副作用不能挂在通用的重排接口上，必须由调用方显式声明意图。测试跑得越勤，这个坑暴露得越快，也越容易在生产里踩到。

---

"""

README_ANCHOR = "- **v0.20.9**：曲谱库 + 识别精度三处收紧。"

README_NEW = """- **v0.20.10**：曲谱库加 `autoSave` 门槛，堵住批处理灌垃圾。`api_rebuild` 原来「无 `scoreId` 就自动建档」，结果 `_batch_collide.py` 跑 24 个样本、打印预览、改谱重排全都往库里塞东西，实测一次跑完整套测试库里多出 22 条 `midi_bad` / `midi_test` 的垃圾条目。改成 `RebuildIn.autoSave: bool = False`，只有前端 `handleFile` 的 MIDI 分支显式传 `autoSave: true` 才建档，改谱三处调用一律不传；音频路径走 `api_transcribe` 不受影响。清掉库里的 21 条垃圾，新增 `_test_autosave.py` 3/3 验证三种情形，`_batch_collide.py` 跑完库里 1→1 变化 0。
"""

# 日志
p = ROOT + r"\研发日志.md"
s = io.open(p, encoding="utf-8").read()
if "v0.20.10" in s:
    print("日志: 已有 v0.20.10，跳过（%d 字符）" % len(s))
else:
    assert LOG_ANCHOR in s, "日志锚点找不到"
    s = s.replace(LOG_ANCHOR, LOG_NEW + LOG_ANCHOR, 1)
    io.open(p, "w", encoding="utf-8", newline="").write(s)
    print("日志: 写入，%d 字符" % len(s))

# README
p = ROOT + r"\server\README.md"
s = io.open(p, encoding="utf-8").read()
assert README_ANCHOR in s, "README 锚点找不到"
assert "- **v0.20.10**" not in s, "README 里已有 v0.20.10 条目"
s = s.replace(README_ANCHOR, README_NEW + README_ANCHOR, 1)
io.open(p, "w", encoding="utf-8", newline="").write(s)
print("README: %d 字节" % len(s.encode("utf-8")))