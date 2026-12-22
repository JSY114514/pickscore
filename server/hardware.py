# -*- coding: utf-8 -*-
"""v0.47.0：硬件探测与自适应并发规划（电脑端）。

只依赖标准库：
  · CPU：逻辑核 / 物理核 / 型号
  · 内存：总量 / 可用
  · 运行规划：Transkun 推理线程数 threads、可并行重任务槽位数 processes

经验基线（见研发日志 2026-12-16 实测）：
  · 4C8T i5-10210U / 8GB：2 线程 64.7s、4 线程 36.6s、6 线程 31.6s、8 线程不升反降
    → 物理核 × 1.5、上限 8，4C8T 正好落到 6。
  · 单个重任务峰值 RSS ≈ 1.4 GB：8GB 机器只能 1 个；16GB 可 2 个；32GB+ 可 3 个。
  · 显式环境变量 PS_THREADS / PICKSCOPE_THREADS / PICKSCOPE_PROCESSES 优先。
"""
from __future__ import annotations

import ctypes
import os
import pathlib
import platform
import shutil
import subprocess
import sys

_THREAD_ENV_KEYS = (
    "OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS",
    "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS",
)


def _win_mem():
    try:
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]
        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(st)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return st.ullTotalPhys / 1024 ** 3, st.ullAvailPhys / 1024 ** 3
    except Exception:
        pass
    return None


def _linux_mem():
    try:
        info = {}
        for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
            k, _, v = line.partition(":")
            info[k.strip()] = float(v.strip().split()[0]) / 1024 / 1024  # kB -> GB
        total = info.get("MemTotal")
        avail = info.get("MemAvailable", info.get("MemFree"))
        if total:
            return total, (avail if avail is not None else total * 0.6)
    except Exception:
        pass
    return None


def _mac_mem():
    try:
        total = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], timeout=2).strip())
        return total / 1024 ** 3, total / 1024 ** 3 * 0.65
    except Exception:
        return None


def _mem_gb():
    if sys.platform.startswith("win"):
        r = _win_mem()
    elif sys.platform == "darwin":
        r = _mac_mem()
    else:
        r = _linux_mem()
    return r or (8.0, 4.0)


def _win_physical_cores():
    try:
        k32 = ctypes.windll.kernel32
        length = ctypes.c_ulong(0)
        k32.GetLogicalProcessorInformationEx(0, None, ctypes.byref(length))
        if length.value <= 0:
            return None
        buf = ctypes.create_string_buffer(length.value)
        if not k32.GetLogicalProcessorInformationEx(0, buf, ctypes.byref(length)):
            return None
        n, off, cores = length.value, 0, 0
        while off + 8 <= n:
            rel = int.from_bytes(buf.raw[off:off + 4], "little")
            size = int.from_bytes(buf.raw[off + 4:off + 8], "little")
            if size <= 0:
                break
            if rel == 0:          # RelationProcessorCore
                cores += 1
            off += size
        return cores or None
    except Exception:
        return None


def _physical_cores(logical: int) -> int:
    if sys.platform.startswith("win"):
        c = _win_physical_cores()
        if c:
            return max(1, c)
    elif sys.platform.startswith("linux"):
        try:
            pairs = set()
            phys_id = core_id = None
            for line in pathlib.Path("/proc/cpuinfo").read_text().splitlines():
                if line.startswith("physical id"):
                    phys_id = line.split(":")[1].strip()
                elif line.startswith("core id"):
                    core_id = line.split(":")[1].strip()
                elif line.strip() == "" and phys_id is not None and core_id is not None:
                    pairs.add((phys_id, core_id)); phys_id = core_id = None
            if pairs:
                return len(pairs)
        except Exception:
            pass
    elif sys.platform == "darwin":
        try:
            return int(subprocess.check_output(["sysctl", "-n", "hw.physicalcpu"], timeout=2).strip())
        except Exception:
            pass
    # 没有证据时按常见超线程 2× 估，保守取一半，再至少 1
    return max(1, logical // 2 if logical >= 4 else logical)


def _cpu_name() -> str:
    try:
        if sys.platform.startswith("win"):
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                return str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).strip()
        if sys.platform.startswith("linux"):
            for line in pathlib.Path("/proc/cpuinfo").read_text().splitlines():
                if line.lower().startswith("model name"):
                    return line.split(":", 1)[1].strip()
        if sys.platform == "darwin":
            return subprocess.check_output(
                ["sysctl", "-n", "machdep.cpu.brand_string"], timeout=2
            ).decode(errors="ignore").strip()
    except Exception:
        pass
    return platform.processor() or platform.machine() or "Unknown CPU"


def detect() -> dict:
    logical = max(1, os.cpu_count() or 4)
    physical = _physical_cores(logical)
    mem_total, mem_avail = _mem_gb()
    try:
        disk = shutil.disk_usage(str(pathlib.Path(__file__).resolve().parent))
        disk_free = round(disk.free / 1024 ** 3, 1)
    except Exception:
        disk_free = 0.0
    return {
        "os": platform.system() or sys.platform,
        "arch": platform.machine() or "",
        "cpuName": _cpu_name(),
        "cpuLogical": int(logical),
        "cpuPhysical": int(physical),
        "memTotalGB": round(float(mem_total), 1),
        "memAvailGB": round(float(mem_avail), 1),
        "diskFreeGB": disk_free,
    }


MAX_THREADS = 8      # 推理线程上限（v0.49.0 也作为界面手动选择的合法范围）
MAX_PROCESSES = 4    # 并行重任务槽位上限


def plan(hw: dict | None = None, threads_override: int = 0,
         processes_override: int = 0, use_env: bool = True) -> dict:
    """按硬件与实测曲线给出推理线程数 / 并行重任务槽位数。
    use_env=False：运行时用户重新选择「自动 / 手动」时忽略启动时的 PS_THREADS。"""
    hw = hw or detect()
    logical = max(1, int(hw.get("cpuLogical") or 4))
    physical = max(1, int(hw.get("cpuPhysical") or logical // 2 or 1))
    mem_total = float(hw.get("memTotalGB") or 8.0)
    mem_avail = float(hw.get("memAvailGB") or mem_total * 0.5)

    # 物理核 × 1.5（实测 4C8T → 6 最优），上限 8，且给界面/音频留至少 1 个逻辑核
    threads = int(round(physical * 1.5))
    if logical >= 4:
        threads = min(threads, logical - 1)
    else:
        threads = min(threads, logical)
    if logical <= 2:
        threads = max(1, logical)
    # 低内存机器别让线程把本就紧张的内存带宽/缓存打爆
    if mem_total < 6.0:
        threads = min(threads, max(1, physical))
    if 0 < mem_avail < 1.2:
        threads = min(threads, 2)
    threads = max(1, min(MAX_THREADS, threads))
    threads_source = "auto"

    env_threads = 0
    if use_env and os.environ.get("PS_THREADS_AUTO") != "1":
        try:
            env_threads = int(os.environ.get("PS_THREADS", "0") or 0)
        except ValueError:
            env_threads = 0
    if threads_override and threads_override > 0:
        threads, threads_source = int(threads_override), "config"
    elif env_threads > 0:
        threads, threads_source = env_threads, "PS_THREADS"

    # 并行重任务槽位：每个任务峰值约 1.4 GB，留 2 GB 给系统与前端
    procs = 1
    if mem_total >= 30.0 and mem_avail >= 12.0 and physical >= 8:
        procs = 3
    elif mem_total >= 15.5 and (mem_avail >= 7.0 or mem_total >= 24.0) and physical >= 4:
        procs = 2
    procs_source = "auto"
    if processes_override and processes_override > 0:
        procs, procs_source = int(processes_override), "config"
    procs = max(1, min(MAX_PROCESSES, procs))

    ffmpeg_threads = max(1, min(4, threads // 2 or 1))
    return {
        "threads": int(threads),
        "processes": int(procs),
        "ffmpegThreads": int(ffmpeg_threads),
        "threadsSource": threads_source,
        "processesSource": procs_source,
        "reason": (f"{physical}C{logical}T / {mem_total:.1f}GB（可用 {mem_avail:.1f}GB）"
                   f" → 推理 {threads} 线程 / {procs} 个并行任务槽"),
    }


def apply_env(threads: int, force: bool = False) -> None:
    """在 import torch / onnxruntime 之前统一限制底层数学库线程，避免各库各自开满。
    force=True：运行时用户手动改线程数，覆盖已有环境变量并标记为程序自动写入。"""
    t = str(max(1, int(threads)))
    for k in _THREAD_ENV_KEYS:
        if force or not os.environ.get(k):
            os.environ[k] = t
    # 子进程（sep_worker / beats）与主进程用同一套规划；启动时显式 PS_THREADS 保留
    if force or not os.environ.get("PS_THREADS"):
        os.environ["PS_THREADS"] = t
        os.environ["PS_THREADS_AUTO"] = "1"


def summary(hw: dict, runtime: dict) -> str:
    return (f"{hw.get('os','')} {hw.get('arch','')} · {hw.get('cpuName','CPU')} "
            f"({hw.get('cpuPhysical')}C{hw.get('cpuLogical')}T) · "
            f"内存 {hw.get('memTotalGB')}GB（可用 {hw.get('memAvailGB')}GB） · "
            f"推理线程 {runtime.get('threads')} · 并行进程 {runtime.get('processes')}")