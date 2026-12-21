# -*- coding: utf-8 -*-
"""v0.40.1 文档同步（幂等）：取消转谱即时生效"""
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

## 2026-12-21 · v0.40.1：取消转谱即时生效

**现象**：用户反馈「点了取消还要等好久，甚至没取消」。排查出四类漏洞：
1. 上传 / 解析请求体期间后端还没进入 `api_transcribe`，`PROG` 里没有这个 job，`/api/cancel` 返回 hit=false 把取消直接丢掉 → 任务随后照常跑完整首。前端之前的取消请求又是 fire-and-forget，失败也不补发。
2. 旧 `pg_cancel` 只打标记，单任务槽位（`_JOB_SEM`）要等旧线程跑到下一个检查点（Transkun 一段 16 秒音频推理要几秒，Demucs/UVR 一次性长调用根本中断不了）才释放，期间重拖文件只能撞 409 排队「正在停止上一份」。
3. 排队中（409）被取消时，新任务不在 `PROG` 里，而真正占槽的上一份根本没被取消。
4. 取消后立刻开新任务，旧的 `transcribe_piano` 在 finally 里还原共享模型的 `transcribeFrames` 钩子，会覆盖新任务的取消钩子 / 旧取消误伤新任务；beat_this 共享模型并发推理也不安全。

**`server/main.py`**
- 新增 `_JOB_OWNER` / `_JOB_LOCK`：`guard_job(job=...)` 把当前占槽的 job id 记下来；`release_job_slot(job)` 取消时**立即归还** `_JOB_SEM` 并清空 `_JOB_START`，旧线程 finally 发现 owner 不是自己就不再重复释放。
- 新增 `_CANCEL_PENDING`（待登记取消，保留 600 秒）：任务还没登记时 `_mark_cancel` 存入待登记表，`pg_set` 一登记就落到 `rec["cancel"]`；`pg_cancelled(job)` 同时看任务记录与待登记表。
- `pg_cancel(job)` 返回 `(hit, released, stopped)`；job 未命中且未释放槽位但占槽的是实名 job 时，连带取消并释放占槽的上一份（解决排队 409 取消不生效）。`/api/cancel` 返回 `{ok, job, hit, slot, stopped}`。空闲时取消不存在的 job 仍 `hit=false`。
- `to_wav` / `download_audio` 改为 Popen 轮询取消标记，取消即 kill 子进程抛 `JobCancelled`；下载日志写 `dl.log`，超过 300 秒报超时。
- 新建 `server/sep_worker.py`：Demucs（`piano`）/ UVR（`vocals`）声部分离移到子进程执行，`main.py` 的 `_run_sep_worker` 轮询取消并 kill 子进程，成功最后一行输出 `__RESULT__ <路径>`，stderr 落 `sep_<mode>.err`。
- `transcribe_piano` 改为线程安全的取消钩子：只装一次 `transcribeFrames` 包装，通过 `threading.local()` 读当前线程的取消回调，旧任务收尾不影响新任务。
- `transcribe()` 在 Transkun 前后、beat 跟踪、量化、调性、和弦等各阶段加取消检查点；`api_transcribe` / `api_from_url` 在解码后、分离后、转谱返回后以及保存曲谱 / 缓存前检查取消，被取消的结果不落盘。

**`server/beats.py`**：`_MODEL_LOCK`（RLock）包住 beat_this 共享模型推理，避免取消后新旧任务并发调同一模型。

**`web/app.js`**：`postCancel(job, tries)` 用 `POST` + `keepalive`，未命中每 300ms 补发（最多 8 次；网络错误 400ms 重试 3 次），覆盖「点取消时任务还在上传 / 还没登记」的情况；`cancelActiveJob` 改为调它。

**实测**：新测试 `_v401_cancel_fast_test.py` 26/26 通过（空闲取消不存在 job hit=false；先取消后到达的任务快速 499 不进推理；转谱中取消槽位 ≤0.5s 归还、旧请求 ≤25s 返回 499 且不保存曲谱；取消后立即拖新文件不撞 409；排队 409 被取消连带停掉占槽任务；UVR 分离阶段取消子进程被 kill、≤10s 返回 499、无残留 sep_worker 进程）。回归 `_v24_cancel_api.py` 15/15、`_test_hand_mode.py` / `_test_hand_collide.py` / `_test_v29_hands.py` / `_test_hand_span.py` 全过。

---
"""

def log_fn(s):
    if "v0.40.1：取消转谱即时生效" in s:
        return s
    a = "## 2026-12-21 · v0.40.0：左右手分配「双手不交叉」"
    assert a in s
    return s.replace(a, LOG + "\n" + a, 1)

rw("研发日志.md", log_fn)

def spec_fn(s):
    s = s.replace("**版本 v0.40.0**", "**版本 v0.40.1**", 1)
    s = s.replace("### 10.1 v0.20.7 → v0.40.0 变更摘要", "### 10.1 v0.20.7 → v0.40.1 变更摘要", 1)
    old = "- **双手不交叉（v0.40.0）**："
    if "**取消即时生效（v0.40.1）**" not in s and old in s:
        add = ("- **取消即时生效（v0.40.1）**：`/api/cancel` 支持待登记取消（任务未进 `PROG` 也记住，`pg_set` 登记时落到记录）；`_JOB_OWNER` + `release_job_slot` 取消时立即归还单任务槽位，`guard_job` finally 只释放自己的；排队 409 被取消时连带停掉占槽任务；`to_wav` / `download_audio` 与声部分离（新建 `server/sep_worker.py` 子进程）都能被 kill 中断；`transcribe_piano` 取消钩子改 `threading.local()` 线程安全；`beats.py` 加 `_MODEL_LOCK`；`transcribe` 各阶段与保存前检查取消；前端 `postCancel` 未命中自动补发 8 次。\n")
        s = s.replace(old, add + old, 1)
    if "| v0.40.1 |" not in s:
        row = ("| v0.40.1 | 用户反馈取消转谱要等很久甚至不生效 | `server/main.py` 新增 `_CANCEL_PENDING` 待登记取消、`_JOB_OWNER`/`release_job_slot` 立即归还槽位、`pg_cancel` 返回 `(hit,released,stopped)` 并连带停占槽任务、可取消的 `to_wav`/`download_audio`、`sep_worker.py` 子进程分离、`transcribe_piano` 线程本地取消钩子、多处取消检查点；`beats.py` `_MODEL_LOCK`；`web/app.js` `postCancel` 补发 | `_v401_cancel_fast_test.py` 26/26、`_v24_cancel_api.py` 15/15、左右手回归全过 |\n")
        a = "| v0.40.0 |"
        assert a in s
        s = s.replace(a, row + a, 1)
    return s

rw("技术说明书.md", spec_fn)

def readme_fn(s):
    if "**取消即时生效（v0.40.1）**" in s:
        return s
    lines = s.split("\n")
    idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("- **双手不交叉（v0.40.0）**"):
            idx = i
            break
    assert idx is not None
    lines.insert(idx, "- **取消即时生效（v0.40.1）**：点取消后台任务立刻停、槽位立刻归还，误选后能马上重拖新文件不撞 409；上传 / 排队阶段点的取消也会记住并生效（排队被取消会连带停掉占槽那份）；分离子进程可直接 kill，被取消的任务不会再偷偷保存进曲谱库。")
    return "\n".join(lines)

rw("README.md", readme_fn)

def sreadme_fn(s):
    if "**v0.40.1**" in s:
        return s
    a = "- **v0.40.0**："
    assert a in s
    bullet = "- **v0.40.1**：取消转谱即时生效。`main.py` 新增待登记取消 `_CANCEL_PENDING`、`_JOB_OWNER`/`release_job_slot` 立即归还槽位、`pg_cancel` 连带停掉排队占槽任务、可取消 `to_wav`/`download_audio`、新建 `sep_worker.py` 子进程分离、`transcribe_piano` 线程本地取消钩子与多处检查点、`api_cancel` 返回 `{ok,job,hit,slot,stopped}`；`beats.py` 加 `_MODEL_LOCK`；`web/app.js` `postCancel` 未命中补发。`_v401_cancel_fast_test.py` 26/26、`_v24_cancel_api.py` 15/15 回归全过。\n"
    return s.replace(a, bullet + a, 1)

rw("server/README.md", sreadme_fn)

def state_fn(s):
    if "## 最新 · 2026-12-21 · v0.40.1" in s:
        return s
    s = s.replace("# 拾谱 PICKSCORE · 上下文检查点（v0.40.0 当前）", "# 拾谱 PICKSCORE · 上下文检查点（v0.40.1 当前）", 1)
    block = """## 最新 · 2026-12-21 · v0.40.1 取消转谱即时生效

- **后端 `server/main.py`**：`_CANCEL_PENDING` 待登记取消（未进 `PROG` 先记，`pg_set` 登记时落到 `rec["cancel"]`）；`_JOB_OWNER`/`_JOB_LOCK`/`release_job_slot` 取消时立即归还 `_JOB_SEM`；`guard_job(job=...)` finally 仅释放自己的；`pg_cancel` 返回 `(hit,released,stopped)`，排队 409 被取消时连带停占槽任务；`api_cancel` 返回 `{ok,job,hit,slot,stopped}`；`to_wav`/`download_audio` Popen 轮询取消即 kill；新建 `server/sep_worker.py`（Demucs/UVR 子进程），`_run_sep_worker` 轮询取消并解析 `__RESULT__`；`transcribe_piano` 用 `threading.local()` 线程安全取消钩子；`transcribe` 各阶段与保存前检查取消，被取消不落盘。
- **后端 `server/beats.py`**：`_MODEL_LOCK`（RLock）包住 beat_this 推理。
- **前端 `web/app.js`**：`postCancel(job, tries)` POST keepalive + 未命中 300ms 补发 ×8（网络错误 ×3）。
- **实测**：`_v401_cancel_fast_test.py` 26/26、`_v24_cancel_api.py` 15/15、`_test_hand_mode.py` / `_test_hand_collide.py` / `_test_v29_hands.py` / `_test_hand_span.py` 全过。
- **版本**：`_bump.py 0.40.1`；`_doc_v401.py` + `_md2html.py` + PDF；`_push_v401.py`。

"""
    a = "## 最新 · 2026-12-21 · v0.40.0"
    assert a in s
    s = s.replace(a, block + "## 上一版 · 2026-12-21 · v0.40.0", 1)
    return s

rw("server/tmp/_state_latest.md", state_fn)
print("done")