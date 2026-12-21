# -*- coding: utf-8 -*-
"""v0.40.1 取消转谱「即时生效」实测（真后端 127.0.0.1:8000 + 真 Transkun / UVR 子进程）：
  1) 取消不存在的 job：200 hit=false（兼容旧口径）
  2) 取消早于任务登记（上传还没进到后端）：先 cancel 再发 transcribe → 任务一到就 499，
     不进 Transkun / 不保存曲谱（修「点了取消没反应」）
  3) 正在转谱时取消：/api/health busy 立刻回 false（槽位立即归还，不等旧线程）；旧请求 ≤25s 返回 499
  4) 取消后立刻起新任务：不被 409 挡住（不用等上一份跑完），新任务可正常进入 transcribe，再取消收尾
  5) 排队中（409）的新任务被取消：同时把正在占槽的上一份也停掉（修「排队时点取消，上一份还在跑」）
  6) 声部分离（UVR 子进程）时取消：子进程立刻被杀、busy 立刻 false、请求 ≤10s 返回 499
用法：.venv\\Scripts\\python.exe _v401_cancel_fast_test.py
"""
import glob
import os
import sys
import threading
import time

import requests

BASE = "http://127.0.0.1:8000"
TMP = os.path.dirname(os.path.abspath(__file__))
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


def start_job(path, title, job, engine="piano", mode="fast", separate="0"):
    res = {"done": False}

    def run():
        t0 = time.time()
        try:
            with open(path, "rb") as f:
                r = requests.post(BASE + "/api/transcribe",
                                  params={"job": job, "engine": engine, "separate": separate,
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
    res["th"] = th
    th.start()
    return res


def wait_idle(timeout=3.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if health().get("busy") is False:
            return time.time() - t0
        time.sleep(0.05)
    return None


def wait_stage(job, stage, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        p = prog(job)
        if p.get("stage") == stage:
            return True
        time.sleep(0.12)
    return False


def count_scores():
    try:
        r = requests.get(BASE + "/api/scores", timeout=5).json()
        return len(r.get("items") or r.get("scores") or (r if isinstance(r, list) else []))
    except Exception:
        return -1


def uv_tail(n=80000):
    try:
        with open(os.path.join(TMP, "uv.out"), "rb") as f:
            return f.read()[-n:].decode("utf-8", "ignore")
    except Exception:
        return ""


def sep_procs():
    out = []
    try:
        import subprocess
        p = subprocess.run(["powershell", "-NoProfile", "-Command",
                            "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
                            "Where-Object { $_.CommandLine -match 'sep_worker' } | "
                            "Select-Object -ExpandProperty ProcessId"],
                           capture_output=True, text=True, timeout=15)
        out = [x.strip() for x in p.stdout.splitlines() if x.strip()]
    except Exception:
        pass
    return out


def main():
    tag = str(int(time.time()))[-6:]
    wavA = os.path.join(TMP, "_v24_cancel_A.wav")
    wavB = os.path.join(TMP, "_v24_cancel_B.wav")
    if not os.path.exists(wavA) or not os.path.exists(wavB):
        print("缺少 _v24_cancel_A.wav / _v24_cancel_B.wav，先跑 _v24_cancel_api.py 生成")
        return 2

    h0 = health()
    chk("后端在线且空闲", h0.get("ok") is True and h0.get("busy") is False, h0.get("version"))
    n_scores0 = count_scores()

    # 1) 不存在的 job（空闲）：hit=false
    r = requests.post(BASE + "/api/cancel", params={"job": "nosuch-" + tag}, timeout=5)
    d = r.json() if r.status_code == 200 else {}
    chk("取消不存在的 job：200 且 hit=false", r.status_code == 200 and d.get("hit") is False, r.text[:120])

    # 2) 取消早于任务登记（任务还在上传 / 解析请求体）
    job_pre = "pre_" + tag
    rp = requests.post(BASE + "/api/cancel", params={"job": job_pre}, timeout=5)
    chk("任务未登记前先取消：200（记成待登记取消）", rp.status_code == 200, rp.text[:120])
    res_pre = start_job(wavA, "取消早到测试-" + tag, job_pre)
    res_pre["th"].join(timeout=30)
    chk("先取消后到达的任务：快速返回 499（不进推理）",
        res_pre.get("done") and res_pre.get("status") == 499 and res_pre.get("t", 99) < 20,
        {"status": res_pre.get("status"), "t": round(res_pre.get("t", -1), 2), "body": res_pre.get("body")})
    wait_idle(2)

    # 3) 转谱进行中取消 → 槽位立刻归还 + 旧请求 ≤25s 停
    job_a = "fa_" + tag
    res_a = start_job(wavA, "取消快速测试A-" + tag, job_a)
    ok_tr = wait_stage(job_a, "transcribe", 90)
    chk("任务 A 进入 transcribe 阶段", ok_tr, prog(job_a))
    time.sleep(0.4)
    t_c = time.time()
    rc = requests.post(BASE + "/api/cancel", params={"job": job_a}, timeout=5)
    dt_resp = time.time() - t_c
    chk("取消接口命中 hit=true", rc.status_code == 200 and rc.json().get("hit") is True,
        {"dt": round(dt_resp, 3), "body": rc.text[:160]})
    dt_idle = wait_idle(1.0)
    chk("取消后 /api/health busy 立刻回 false（≤0.5s，槽位立即归还）",
        dt_idle is not None and dt_idle <= 0.5, {"dt_idle": dt_idle})
    # 4) 立刻起新任务 B（此时 A 的推理线程可能还在收尾）→ 不应 409
    job_b = "fb_" + tag
    res_b = start_job(wavB, "取消快速测试B-" + tag, job_b)
    t0 = time.time()
    ok_b = False
    got409 = False
    while time.time() - t0 < 30:
        if res_b.get("done"):
            got409 = (res_b.get("status") == 409)
            break
        if prog(job_b).get("stage"):
            ok_b = True
            break
        time.sleep(0.12)
    chk("取消后立即拖新文件：不撞 409，直接进流水线", ok_b and not got409,
        {"status": res_b.get("status"), "prog": prog(job_b), "body": res_b.get("body")})
    ok_b2 = wait_stage(job_b, "transcribe", 90)
    chk("新任务 B 正常进入 transcribe 阶段（旧任务收尾不干扰）", ok_b2, prog(job_b))
    # 等 A 收尾
    res_a["th"].join(timeout=30)
    chk("旧任务 A 在 25 秒内真正结束并返回 499",
        res_a.get("done") and res_a.get("status") == 499, {"status": res_a.get("status"), "body": res_a.get("body")})
    chk("取消 A 不保存曲谱（曲库数量未增加）", count_scores() == n_scores0,
        {"before": n_scores0, "now": count_scores()})
    # 取消 B 收尾
    rcb = requests.post(BASE + "/api/cancel", params={"job": job_b}, timeout=5)
    chk("取消 B hit=true", rcb.status_code == 200 and rcb.json().get("hit") is True, rcb.text[:120])
    wait_idle(1.0)
    res_b["th"].join(timeout=30)
    chk("新任务 B 取消后返回 499", res_b.get("status") == 499, {"status": res_b.get("status")})
    wait_idle(3)
    chk("取消后不带 job 的空闲校验：曲库未多存", count_scores() == n_scores0,
        {"before": n_scores0, "now": count_scores()})
    tail = uv_tail()
    chk("日志有 A 被取消记录", ("转谱任务被用户取消 job=" + job_a) in tail)

    # 5) 排队中（409）的新任务取消 → 正在占槽的上一份也停
    job_c = "fc_" + tag
    res_c = start_job(wavA, "排队取消C-" + tag, job_c)
    chk("任务 C 进入 transcribe", wait_stage(job_c, "transcribe", 90), prog(job_c))
    time.sleep(0.3)
    job_d = "fd_" + tag
    res_d = start_job(wavB, "排队取消D-" + tag, job_d)
    res_d["th"].join(timeout=15)
    chk("任务 D 撞 409（后端忙）", res_d.get("status") == 409, {"status": res_d.get("status"), "body": res_d.get("body")})
    t_c2 = time.time()
    rd = requests.post(BASE + "/api/cancel", params={"job": job_d}, timeout=5)
    dd = rd.json() if rd.status_code == 200 else {}
    chk("取消排队中的 D：接口把正在跑的 C 也停了（stopped 或 hit）",
        rd.status_code == 200 and (dd.get("stopped") == job_c or dd.get("hit") is True), rd.text[:160])
    dt_idle2 = wait_idle(1.0)
    chk("排队取消后槽位立刻归还（≤0.5s）", dt_idle2 is not None and dt_idle2 <= 0.5, {"dt_idle": dt_idle2})
    res_c["th"].join(timeout=30)
    chk("被连带停掉的 C 返回 499", res_c.get("status") == 499, {"status": res_c.get("status")})
    wait_idle(3)

    # 6) 声部分离（UVR 子进程）时取消 → 子进程被杀
    job_e = "fe_" + tag
    res_e = start_job(wavA, "分离取消E-" + tag, job_e, separate="vocals")
    ok_sep = wait_stage(job_e, "separate", 60)
    chk("任务 E 进入 separate 阶段", ok_sep, prog(job_e))
    time.sleep(0.8)
    t_c3 = time.time()
    re_ = requests.post(BASE + "/api/cancel", params={"job": job_e}, timeout=5)
    chk("取消分离任务 hit=true", re_.status_code == 200 and re_.json().get("hit") is True, re_.text[:120])
    dt_idle3 = wait_idle(1.0)
    chk("分离取消后槽位立刻归还（≤0.5s）", dt_idle3 is not None and dt_idle3 <= 0.5, {"dt_idle": dt_idle3})
    res_e["th"].join(timeout=12)
    chk("分离任务 E 在 10 秒内返回 499（子进程被 kill）",
        res_e.get("done") and res_e.get("status") == 499 and time.time() - t_c3 < 10,
        {"status": res_e.get("status"), "dt": round(time.time() - t_c3, 1), "body": res_e.get("body")})
    time.sleep(0.5)
    left = sep_procs()
    chk("取消后没有残留 sep_worker 子进程", len(left) == 0, left)
    chk("最终后端空闲", wait_idle(3) is not None, health().get("busy"))

    print("\n==== %d/%d 通过 ====" % (ok_n, ok_n + bad_n))
    return 0 if bad_n == 0 else 1


if __name__ == "__main__":
    sys.exit(main())