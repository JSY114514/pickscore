# -*- coding: utf-8 -*-
"""谱刻的可调参数与日志，全集中在这里。
改参数不要去动 main.py：改 settings.json（不存在就用默认值），或者直接改下面的 DEFAULTS。
"""
import json
import logging
import logging.handlers
import os
import pathlib
import sys

BASE_DIR = pathlib.Path(__file__).resolve().parent      # ...\谱刻\server
ROOT_DIR = BASE_DIR.parent                              # ...\谱刻
TMP = BASE_DIR / "tmp"
LOG_DIR = BASE_DIR / "logs"
CACHE_DIR = BASE_DIR / "cache"                          # 所有模型权重都落这儿
for _d in (TMP, LOG_DIR, CACHE_DIR):
    _d.mkdir(parents=True, exist_ok=True)

DEFAULTS = {
    # 音频
    "max_seconds": 0,          # 0 = 不截断。整首处理，长曲子就是慢，但不再砍尾巴
    "sample_rate": 44100,

    # 转录
    "seg_size": 16,            # Transkun 上下文（秒），模型训练就是这个值，别改小
    "seg_hop": 12,             # 每段步长，8→12 省 1/3 算力
    "engine": "auto",          # auto | piano | basic
    "quantize_block": 8.0,     # 量化分块（秒），块内一个局部速度，块间重锚
    "min_density_piano": 0.25, # 音符密度低于这个就判为"不像钢琴"，回退通用引擎
    "use_beat_tracker": True,  # 用 beat_this 的拍点/强拍做量化与小节线；关掉就退回起音间隔估速
    "sustain_k": 1.0,          # 音尾校正系数。1.0 = 关闭。实测调到 0.6 只让最松的 offset_ratio=1.0 好看，0.2/0.5 口径反而掉到 0.70/0.81（见 精度审计.md），保持关闭

    # 噪声门：转录模型会把踏板咔哒、触键杂音也判成音，短到十几毫秒。
    # 留下来谱面就多一个音，试听像错音。真音符再快也有 30 ms 以上。
    "noise_gate": {
        "hard_dur": 0.022,     # 短于这个不管多响都丢（爆音）
        "soft_dur": 0.045,     # 短于这个、且力度低于 soft_vel 也丢
        "soft_vel": 45,
    },

    # 分离
    "separator": "auto",       # auto | piano | vocals | none
    "sep_model": "UVR-MDX-NET-Inst_HQ_3.onnx",   # 2-stem：去人声
    "demucs_model": "htdemucs_6s",               # 6-stem：drums/bass/other/vocals/guitar/piano
    "demucs_shifts": 1,        # 1 = 快；2 更稳但慢一倍

    # 记谱
    "time_signature": "auto",   # auto = 从重音周期推；也可写死 "4/4"
    "jianpu_width": 1120,       # 简谱排版宽度（px）
    "journal": ["png", "svg"],  # 预留：曲谱导出格式

    # 运行（v0.47.0：0 = 自动按硬件探测规划；显式数字 = 手动覆盖）
    "threads": 0,              # 0 = 自动（物理核×1.5，上限 8；4C8T → 6）
    "processes": 0,            # 0 = 自动（按内存决定并行重任务槽位；8GB → 1）
    "log_level": "INFO",
    "keep_tmp": False,         # True 保留临时文件，排错时用

    # 接口与安全
    "max_upload_mb": 300,      # 单次上传上限；手机录音十分钟 wav 约 50 MB，够用
    "max_url_download_mb": 200,# 链接下载上限，防一个链接把硬盘灌满
    "allow_private_hosts": False,  # 允许解析到内网/本机地址（默认关，防 SSRF）
    "single_job": False,       # 兼容旧配置：true = 强制单任务（等价 processes=1）；false = 自动
    "lan_enabled": False,      # v0.74.0：默认拒绝局域网直连；电脑端「手机连接」里显式开启（写回 settings.json）
    "cors_origins": "https://jsy114514.github.io,https://localhost,capacitor://localhost,http://localhost:8000,http://127.0.0.1:8000,http://localhost:5173,http://127.0.0.1:5173",  # v0.72.0：明确白名单（不再用 *），只放行官方 PWA / App / 本地开发端口
    "tmp_keep_days": 2,        # 启动时清理 tmp 里超过 N 天的残留目录
}

SETTINGS_PATH = BASE_DIR / "settings.json"


def load():
    """默认值 ← settings.json ← 环境变量 PICKSCOPE_* 。返回最终配置。"""
    cfg = dict(DEFAULTS)
    if SETTINGS_PATH.exists():
        try:
            cfg.update(json.loads(SETTINGS_PATH.read_text(encoding="utf-8")))
        except Exception as e:                        # 配置文件坏了不能把服务带崩
            print(f"[config] settings.json 读取失败，用默认值：{e}")
    for k in list(cfg):
        env = os.environ.get("PICKSCOPE_" + k.upper())
        if env not in (None, ""):
            try:
                cfg[k] = type(DEFAULTS[k])(env) if not isinstance(DEFAULTS[k], bool) else env.lower() in ("1", "true", "yes")
            except Exception:
                cfg[k] = env
    # v0.47.0：硬件探测 → 自动匹配推理线程数与并行重任务槽位
    try:
        import hardware as HWMOD
        hw = HWMOD.detect()
        threads_over = int(cfg.get("threads") or 0)
        procs_over = int(cfg.get("processes") or 0)
        if cfg.get("single_job") and not procs_over:
            procs_over = 1
        plan = HWMOD.plan(hw, threads_over, procs_over)
        plan["overrideThreads"] = threads_over
        plan["overrideProcesses"] = int(cfg.get("processes") or 0) if cfg.get("single_job") else procs_over
        HWMOD.apply_env(plan["threads"])
        cfg["threads"] = plan["threads"]
        cfg["processes"] = plan["processes"]
        cfg["ffmpeg_threads"] = plan["ffmpegThreads"]
        cfg["hardware"] = hw
        cfg["runtime"] = plan
    except Exception as _e:                      # 探测失败不能拖垮服务，退回保守值
        print(f"[config] 硬件探测失败，使用保守值：{_e}")
        if not cfg.get("threads"):
            cfg["threads"] = max(2, min(6, (os.cpu_count() or 4) // 2))
        if not cfg.get("processes"):
            cfg["processes"] = 1
        cfg["ffmpeg_threads"] = max(1, int(cfg["threads"]) // 2)
        cfg["hardware"] = {"cpuLogical": os.cpu_count() or 4, "cpuPhysical": 0,
                           "memTotalGB": 0, "memAvailGB": 0,
                           "os": "unknown", "arch": "", "cpuName": "Unknown CPU"}
        cfg["runtime"] = {"threads": cfg["threads"], "processes": cfg["processes"],
                          "ffmpegThreads": cfg["ffmpeg_threads"],
                          "threadsSource": "fallback", "processesSource": "fallback",
                          "overrideThreads": int(cfg.get("threads") or 0),
                          "overrideProcesses": int(cfg.get("processes") or 0),
                          "safeThreads": max(1, min(8, (os.cpu_count() or 4) - 1)),
                          "safeProcesses": 1,
                          "cappedThreads": False, "cappedProcesses": False,
                          "reason": "硬件探测失败，保守值"}
    return cfg


def save_setting(key: str, value) -> None:
    """更新 settings.json 里的单个键，保留其他配置（用于界面开关，如 lan_enabled）。"""
    data = {}
    if SETTINGS_PATH.exists():
        try:
            old = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                data = old
        except Exception:
            data = {}
    data[str(key)] = value
    tmp = SETTINGS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(SETTINGS_PATH)
    CFG[str(key)] = value


def save_runtime_overrides(threads: int, processes: int) -> None:
    """把界面选择的线程数 / 进程数写回 settings.json（0 = 自动）。
    只改这两个键，保留 settings.json 里用户/历史写入的其他配置。"""
    data = {}
    if SETTINGS_PATH.exists():
        try:
            old = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(old, dict):
                data = old
        except Exception:
            data = {}
    data["threads"] = int(threads)
    data["processes"] = int(processes)
    tmp = SETTINGS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(SETTINGS_PATH)


CFG = load()


def setup_logging():
    """同时写控制台和 logs/pickscore.log（2 MB × 3 份轮转），长期跑不怕日志撑爆。"""
    level = getattr(logging, str(CFG.get("log_level", "INFO")).upper(), logging.INFO)
    root = logging.getLogger()
    if root.handlers:                                  # 重复 import 不重复挂 handler
        root.setLevel(level)
        return root
    root.setLevel(level)
    fmt = logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s", "%Y-%m-%d %H:%M:%S")

    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(fmt)
    root.addHandler(sh)

    fh = logging.handlers.RotatingFileHandler(
        LOG_DIR / "pickscore.log", maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8")
    fh.setFormatter(fmt)
    root.addHandler(fh)
    return root


