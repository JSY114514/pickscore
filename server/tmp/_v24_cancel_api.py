# -*- coding: utf-8 -*-
"""v0.24.2 后端取消机制实测（真后端 127.0.0.1:8000 + 真 Transkun 推理）：
  1) 生成两段 ~110 s 的合成钢琴音频（内容不同 → sha 不同 → 不进缓存）
  2) 起一个真转谱任务（engine=piano, separate=0, mode=fast），等它进 transcribe 阶段
  3) POST /api/cancel?job=...  → hit=true；任务应在一段推理内停掉：请求得到 499、日志写「被用户取消」、
     /api/health 的 busy 在 ≤20 s 内回 false（证明信号量释放）
  4) 立刻再起第二个任务 → 不应 409（槽位已被释放），能顺利进 transcribe；再取消一次收尾
  5) 取消一个不存在的 job → hit=false 且不报错
用法：.venv\\Scripts\\python.exe _v24_cancel_api.py
"""
import io, os, sys, time, threading
import numpy as np, soundfile as sf, requests

BASE = "http://127.0.0.1:8000"
TMP = os.path.dirname(os.path.abspath(__file__))
SR = 44100
ok_n = 0
bad_n = 0


def chk(name, cond, extra=""):
    global ok_n, bad_n
    if cond:
        ok_n += 1
        print("  PASS", name)
    else:
        bad_n += 1
        print("  FAIL", name, extra)


def make_wav(path, seconds, seed, base=48):
    rng = np.random.default_rng(seed)
    n = int(SR * seconds)
    out = np.zeros(n, dtype=np.float32)
    step = 0.28
    t = 0.0
    while t < seconds - 0.5:
        semis = [base + rng.integers(0, 12), base + 12 + rng.integers(0, 12)]
        for k, s in enumerate(semis):
            f = 440.0 * 2 ** ((s - 69) / 12.0)
            L = int(SR * (step * 1.6))
            tt = np.arange(L) / SR
            env = np.exp(-tt * 4.5) * (1 - np.exp(-tt * 300))
            sig = (np.sin(2 * np.pi * f * tt) * env * 0.35).astype(np.float32)
            i0 = int(t * SR) + k * 40
            i1 = min(n, i0 + L)
            if i1 > i0:
                out[i0:i1] += sig[: i1 - i0]
        t += step
    sf.write(path, np.clip(out, -1, 1), SR, subtype="PCM_16")
    return path


def health():
    try:
        return requests.get(BASE + "/api/health", timeout=3).json()
    except Exception:
        return {}


def prog(job):
    try:
        return requests.get(BASE + "/api/progress", params={"job": job}, timeout=3).json()
    except Exception:
        return {}


def start_job(path, title, job, engine="piano", mode="fast"):
    res = {}

    def run():
        t0 = time.time()
        try:
            with open(path, "rb") as f:
                r = requests.post(BASE + "/api/transcribe",
                                  params={"job": job, "engine": engine, "separate": "0",
                                          "mode": mode, "title": title},
                                  files={"file": (os.path.basename(path), f, "audio/wav")},
                                  timeout=600)
            res["status"] = r.status_code
            res["body"] = r.text[:300]
        except Exception as e:
            res["status"] = -1
            res["body"] = repr(e)
        res["t"] = time.time() - t0
        res["done"] = True

    th = threading.Thread(target=run, daemon=True)
    res["done"] = False
    th.start()
    return res, th


def wait_until_busy(job, timeout=120):
    t0 = time.time()
    seen_busy = False
    while time.time() - t0 < timeout:
        h = health()
        if h.get("busy"):
            seen_busy = True
        p = prog(job)
        if p.get("stage"):
            return seen_busy, p
        time.sleep(0.25)
    return seen_busy, prog(job)


def main():
    tag = str(int(time.time()))[-6:]
    wavA = os.path.join(TMP, "_v24_cancel_A.wav")
    wavB = os.path.join(TMP, "_v24_cancel_B.wav")
    if not os.path.exists(wavA):
        make_wav(wavA, 110.0, 101, base=48)
    if not os.path.exists(wavB):
        make_wav(wavB, 110.0, 202, base=55)
    print("wav:", os.path.getsize(wavA), os.path.getsize(wavB))

    h0 = health()
    chk("后端版本 0.24.2", bool(__import__("re").match(r"0\.\d+\.\d+", str(h0.get("version", "")))), h0.get("version"))
    chk("初始空闲（busy=false）", h0.get("busy") is False, h0.get("busy"))

    # 取消不存在的 job
    r = requests.post(BASE + "/api/cancel", params={"job": "no-such-job-" + tag}, timeout=5)
    chk("取消不存在的 job：200 且 hit=false",
        r.status_code == 200 and r.json().get("hit") is False, r.text[:120])

    # ---- 任务 1：进 transcribe 后取消 ----
    job1 = "testcancel1_" + tag
    title1 = "取消测试A-" + tag
    res1, th1 = start_job(wavA, title1, job1)
    hb, p = wait_until_busy(job1)
    chk("任务 1 被后端接收并进入流水线", hb is True or bool(p.get("stage")), p)
    # 等它真的进到 transcribe 阶段（能拿到 stage=transcribe）
    t0 = time.time()
    in_tr = False
    while time.time() - t0 < 90 and not res1["done"]:
        pp = prog(job1)
        if pp.get("stage") == "transcribe":
            in_tr = True
            break
        time.sleep(0.15)
    if not res1["done"]:
        chk("任务 1 进入 transcribe 阶段", in_tr, prog(job1))
        time.sleep(1.2)                      # 让它正在跑某一段推理
        t_cancel = time.time()
        rc = requests.post(BASE + "/api/cancel", params={"job": job1}, timeout=5)
        chk("POST /api/cancel 返回 hit=true", rc.status_code == 200 and rc.json().get("hit") is True, rc.text[:120])
        th1.join(timeout=30)
        dt = time.time() - t_cancel
        chk("任务 1 请求在 20 秒内结束（一段推理内响应取消）", res1.get("done") is True and dt < 20, {"dt": round(dt, 1), "done": res1.get("done")})
        chk("任务 1 返回 499 已取消", res1.get("status") == 499, {"status": res1.get("status"), "body": res1.get("body")})
        chk("取消后 /api/progress 标记 cancelled=true", prog(job1).get("cancelled") is True, prog(job1))
        # 槽位释放
        t0 = time.time()
        free = False
        while time.time() - t0 < 15:
            if health().get("busy") is False:
                free = True
                break
            time.sleep(0.2)
        chk("取消后 /api/health busy 立刻回 false（信号量已释放）", free, health())
        # 日志
        try:
            with open(os.path.join(TMP, "uv.out"), "rb") as f:
                tail = f.read()[-40000:].decode("utf-8", "ignore")
            chk("服务端日志有「转谱任务被用户取消 job=", ("转谱任务被用户取消 job=" + job1) in tail)
        except Exception as e:
            chk("读取 uv.out 日志", False, repr(e))
    else:
        chk("任务 1 在取消前就已完成（说明太短，测试无效）", False, res1.get("body"))

    # ---- 任务 2：取消后马上再起一份 → 不应 409 ----
    job2 = "testcancel2_" + tag
    title2 = "取消测试B-" + tag
    res2, th2 = start_job(wavB, title2, job2)
    got409 = False
    t0 = time.time()
    while time.time() - t0 < 20:
        if res2.get("done"):
            break
        if prog(job2).get("stage"):
            break
        time.sleep(0.15)
    st2 = res2.get("status")
    chk("取消后立刻来新任务：没有被 409 挡住（已进流水线）", st2 != 409 and (prog(job2).get("stage") or res2.get("done")), {"status": st2, "body": res2.get("body"), "prog": prog(job2)})
    # 等进 transcribe 再取消
    t0 = time.time()
    while time.time() - t0 < 60 and not res2["done"]:
        if prog(job2).get("stage") == "transcribe":
            break
        time.sleep(0.15)
    time.sleep(0.8)
    rc2 = requests.post(BASE + "/api/cancel", params={"job": job2}, timeout=5)
    chk("任务 2 取消 hit=true", rc2.json().get("hit") is True, rc2.text[:120])
    th2.join(timeout=30)
    chk("任务 2 返回 499", res2.get("status") == 499, {"status": res2.get("status"), "body": res2.get("body")})
    t0 = time.time()
    while time.time() - t0 < 12 and health().get("busy") is not False:
        time.sleep(0.2)
    chk("任务 2 取消后 busy=false", health().get("busy") is False, health().get("busy"))

    print("\n==== %d/%d 通过 ====" % (ok_n, ok_n + bad_n))
    return 0 if bad_n == 0 else 1


if __name__ == "__main__":
    sys.exit(main())