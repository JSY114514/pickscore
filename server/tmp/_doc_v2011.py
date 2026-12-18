# -*- coding: utf-8 -*-
"""v0.20.11：研发日志 + README 版本记录。"""
import io

ROOT = r"D:\拾谱"
ANCHOR = "## 2026-12-18 · v0.20.10：曲谱库被批处理灌垃圾——加 `autoSave` 门槛"

NEW = """## 2026-12-18 · v0.20.11：简谱左手开关 + 技术说明书补齐到 v0.20.11

**问题一（欠账，用户拍板）**：左手低音区在简谱里只能堆下加点。实测那份 1400 音里，左手 564 个音有 519 个带下加点，最多的音要堆 3–4 个点竖排（「点墙」），而同排数字中心距的最小值正好是 15 px = `DIGIT_W`，已经到密度极限 —— 这不是排版 bug，是简谱表达复音钢琴的固有天花板。之前一直没拍板怎么处理。

**改法**：把 `render_jianpu` 早就有的 `two_staff` 参数往上透成接口字段。

- `RebuildIn.leftHand` / `PrintIn.leftHand`（默认 `True`）→ `render_jianpu(two_staff=...)`。`False` 时 `mL` 为空、`gap=0`、不画大括号，只排右手。
- 前端「左右手」组加 `jpLeftChk`「简谱含左手」，切换即调 `/api/rebuild` 重排；选择记 `localStorage.ps_jpLeft`，换歌/重开都保持。音频转录回来时若开关是关的，自动补一次重排（`setTimeout 400 ms`），否则每换一首歌开关就失效。
- 打印路径 `/api/jianpu-print` 同步认这个字段，屏幕和打印不会一个有一个没有。

**实测**（用户那份 1400 音，`1=Eb` 4/4，8 格）：双声部 626,035 字节 / 31 行 → 只右手 419,857 字节 / 17 行（67%）；休止 `0` 509 → 131；两种模式五项碰撞都是 ①0 ②0 ③0 ④0 ⑤0。

**修掉的一个真错**：只排右手时五项碰撞里 ③ 冒出 1 条 —— 弧 (465,1858)→(486,1806) 擦到和弦列最上面那个 `1` 的左上角 0.3 px。根因是 `_arc_y_at` 里「弧必须越过高它整列」的余量写的是 22 px，而 22 恰好等于数字字身高度（字顶 = 基线 − 22），等于让弧正好贴着字顶起飞。余量改 26 px 后两种模式都归零；24 个样本批检也仍然全 0，没有把别的样本顶出问题。

**问题二（欠账）**：`技术说明书.md` 停在 v0.20.6，v0.20.7 / 0.20.8 / 0.20.9 / 0.20.10 四节都没补，PDF 也是 v0.20.6 的 12 页。

**补的内容**：

- 版本行 → v0.20.11；速览的后端/前端行数改成实测的 5,798 / 4,336（原来是 5,096 / 3,561，落后好几个版本）。
- 目录树补 `scores\`、行数全部重算、`models` 77 MB → 141 MB。
- §3.1 补噪声门 `_gate_noise`（22 ms 硬门 / 45 ms + vel 45 软门）。
- 新增 §3.3.3「连音与网格判据收紧（v0.20.9）」：`detectTriplet` 容差 0.16→0.07、`detectFineGrid` 8→10、`markTuplets` 三条正交判据、`snapDur` 一律收拢，四个判据一张表，每个都写了不修的后果。
- §3.6 补「左手开关（v0.20.11）」一段，含 1400 音的实测数字。
- 新增 §3.10「曲谱库（v0.20.9）」：去重 / 写盘 / id 校验 / 入库时机，并把 `autoSave` 这个补出来的门槛单独写清楚。
- §3.8 补 rebuild 的三个开关（`scoreId` / `autoSave` / `leftHand`）与改谱一致性判据。
- §4 接口表补 `/api/scores` 三条 + `/favicon.ico`，`/api/health` 的 version 改成真实值，409 等待逻辑写清。
- §5 payload 补 `scoreId`；§6 缓存改 53.4 MB、补曲谱库 40 首；§8 已知限制加三条（左手点墙、噪声门误杀、两条路径力度量纲不同）。
- §9 加「回归套件」一整段命令清单（12 条，改简谱/量化/接口时全跑）。
- 新增 §10.1「v0.20.7 → v0.20.11 变更摘要」四行表。

**PDF**：`_md2html.py` → Edge 无头，12 页 / 913 KB → **15 页 / 1,082 KB**。

**验证**：`_test_left_api.py`（新）7/7、`_test_edit_consistency.py` 11/11、`_test_scores.py` 26/26、`_test_autosave.py` 3/3、`_midi_regress.js` 10/10、`_test_events.js` 25/25、`_test_tuplets2.js` 11/11、`_batch_collide.py` 24 样本 ①0②0③0④0⑤0 失败 0、`_test_print_pages.py` 全部装得下、`node --check app.js` 通过。

**教训**：「固有局限」不一定只能认了 —— 换一种表达（左手交给五线谱）比在简谱里硬塞更省事，代价是左右手要分开看。这类取舍应当带一个开关，让用户自己决定，而不是替他定。

---

"""

README_ANCHOR = "- **v0.20.10**：曲谱库加 `autoSave` 门槛，堵住批处理灌垃圾。"

README_NEW = """- **v0.20.11**：简谱左手开关 + 技术说明书补齐。左手低音区在简谱里只能堆下加点（1400 音里 519 个带点，最多堆 3–4 个），数字中心距已到 15 px = `DIGIT_W` 的密度极限 —— 这是简谱表达复音的固有天花板。改法是把 `render_jianpu` 早有的 `two_staff` 透成接口字段：`RebuildIn.leftHand` / `PrintIn.leftHand`（默认 `true`），前端「左右手」组加「简谱含左手」勾选，关掉只排右手、左手仍在五线谱与试听里，选择记 `localStorage` 且换歌保持。实测同一份谱 626,035 → 419,857 字节、31 → 17 行、休止 `0` 509 → 131。顺带修 `_arc_y_at` 和弦列余量 22 → 26 px（22 正好等于字身高度，只排右手时有一条弧擦着 `1` 的左上角 0.3 px）。新增 `_test_left_api.py` 7/7，两种模式五项碰撞全 0，24 样本批检全 0。技术说明书从 v0.20.6 补到 v0.20.11：新增 §3.3.3 连音判据收紧、§3.10 曲谱库、§10.1 版本摘要，§9 加 12 条回归命令清单，PDF 12 页 / 913 KB → 15 页 / 1,082 KB。
"""

p = ROOT + r"\研发日志.md"
s = io.open(p, encoding="utf-8").read()
if "v0.20.11" in s:
    print("日志: 已有 v0.20.11，跳过")
else:
    assert ANCHOR in s, "日志锚点找不到"
    s = s.replace(ANCHOR, NEW + ANCHOR, 1)
    io.open(p, "w", encoding="utf-8", newline="").write(s)
    print("日志: 写入，%d 字符" % len(s))

p = ROOT + r"\server\README.md"
s = io.open(p, encoding="utf-8").read()
if "- **v0.20.11**" in s:
    print("README: 已有 v0.20.11，跳过")
else:
    assert README_ANCHOR in s, "README 锚点找不到"
    s = s.replace(README_ANCHOR, README_NEW + README_ANCHOR, 1)
    io.open(p, "w", encoding="utf-8", newline="").write(s)
    print("README: %d 字节" % len(s.encode("utf-8")))