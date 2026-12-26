# -*- coding: utf-8 -*-
"""
谱刻后端 v0.80.0
两条引擎，自动选路：
  piano  —— Transkun v2（半 CRF 事件级钢琴转录，MAESTRO v3 onset+offset F1 0.983）
  basic  —— basic-pitch（通用单声部 / 轻复音，兜底）
链路：文件/链接 → ffmpeg 抽音轨(44.1k 单声道) → 引擎转录 → 反推速度 → 量化 → ABC / MusicXML

启动：  .venv\\Scripts\\python.exe -m uvicorn main:app --port 8000
"""
import sys, os, pathlib, subprocess, tempfile, shutil, time, threading, traceback, importlib.util
import contextlib, ipaddress, socket, re, hashlib, json, secrets
from collections import OrderedDict
from urllib.parse import urlparse, quote
import urllib.request

from fastapi import FastAPI, UploadFile, File, HTTPException, Response, Request
from fastapi.responses import RedirectResponse, JSONResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel

import hands as HM                    # 左右手判据：全站唯一一份（ABC / MusicXML / 简谱 / 分谱）
import gh_pages as GHP                # v0.42.0：分享页发布到 GitHub Pages（公网可看）
import remote as REM_MOD              # v0.72.0：远程连接（加密隧道 + 令牌鉴权）

BASE_DIR = pathlib.Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
TMP = BASE_DIR / "tmp"
TMP.mkdir(exist_ok=True)
CACHE_DIR = BASE_DIR / "cache"          # 同一份音频 + 同一套参数，第二次直接秒出
CACHE_DIR.mkdir(exist_ok=True)
CACHE_VERSION = "0.80.0"           # 0.80.0：简谱合手对齐条/延音弧 v3/宽和弦琶音与左右手放宽，旧缓存统一重排


def _code_stamp() -> str:
    """渲染与量化相关源码的指纹，自动进缓存键。

    以前只认 CACHE_VERSION 一个字串，改完 beats.py 忘了改版本号，就会拿旧缓存
    回放旧结果（本轮踩过：三连音改完仍返回 0 组）。现在任何一处改动都会让
    缓存失效，不用靠人记着升版本。
    """
    h = hashlib.sha1()
    # chords.py 决定和弦、config.py 决定简谱宽度等排版参数，改了同样要重算
    for name in ("beats.py", "xml_gen.py", "jianpu.py", "hands.py", "chords.py", "config.py", "main.py"):
        p = BASE_DIR / name
        try:
            st = p.stat()
            h.update(("%s|%d|%d;" % (name, st.st_mtime_ns, st.st_size)).encode())
        except OSError:
            h.update(("%s|?;" % name).encode())
    return h.hexdigest()[:8]


CODE_STAMP = _code_stamp()


def _cache_key(audio_sha1: str, engine: str, separate: str, mode: str,
               title: str = "") -> str:
    m = hashlib.sha1()
    m.update(f"{audio_sha1}|{engine}|{separate}|{mode}|{CACHE_VERSION}|{CODE_STAMP}|{title}"
             .encode("utf-8"))
    return m.hexdigest()[:24]


def cache_get(key: str):
    p = CACHE_DIR / f"{key}.json"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        traceback.print_exc()
        return None


def cache_put(key: str, result: dict):
    try:
        p = CACHE_DIR / f"{key}.json"
        p.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        # 只留最近 120 份，别把磁盘塞满
        files = sorted(CACHE_DIR.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
        for f in files[120:]:
            f.unlink(missing_ok=True)
    except Exception:
        traceback.print_exc()


# ------------------------------------------------------------
# 曲谱库：转出来的谱自动留一份，随时能翻回去看、改、导出。
# 缓存（cache/）是按「音频指纹 + 参数」算哈希当文件名，改一行代码就全失效，
# 只适合秒回同一份结果，不适合当历史。这里是按人看得懂的时间命名，
# 同一个音频重转会覆盖各自那一条，不会越堆越多。
# ------------------------------------------------------------
SCORE_DIR = BASE_DIR / "scores"
SCORE_DIR.mkdir(exist_ok=True)
SCORE_KEEP = 40


def score_save(result: dict, title: str = "", audio_sha1: str = "", sid: str = "") -> str:
    now = time.time()
    if not sid and audio_sha1:
        for p in SCORE_DIR.glob("*.json"):
            m = _score_meta(p)
            if m and m.get("audioSha1") == audio_sha1:
                sid = p.stem
                break
    if not sid:
        sid = time.strftime("%Y%m%d-%H%M%S-") + hashlib.sha1(
            (audio_sha1 or str(now)).encode()).hexdigest()[:6]
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,64}", sid):
        raise ValueError("score id 不合法")
    p = SCORE_DIR / (sid + ".json")
    old = {}
    if p.exists():
        try:
            old = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            old = {}
    blob = {
        "id": sid,
        "title": (title or result.get("title") or "").strip() or "未命名",
        "createdAt": old.get("createdAt") or now,
        "updatedAt": now,
        "audioSha1": audio_sha1,
        "noteCount": len(result.get("notes") or []),
        "audioSec": result.get("audioSec") or 0,
        "bpm": result.get("bpm") or 0,
        "keyName": result.get("keyName") or "",
        "timeSig": result.get("timeSig") or {},
        "engine": result.get("engine") or "",
        "result": result,
    }
    if old.get("share"):
        blob["share"] = old["share"]          # v0.42.0：重排 / 重新保存不能把已有的分享 token 冲掉
    tmp_p = p.with_suffix(".tmp")
    tmp_p.write_text(json.dumps(blob, ensure_ascii=False), encoding="utf-8")
    tmp_p.replace(p)
    files = sorted(SCORE_DIR.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    for f in files[SCORE_KEEP:]:
        try:
            f.unlink()
            _share_drop_sid(f.stem)           # 被挤掉的旧谱，它的分享链接一并失效
        except OSError:
            pass
    return sid


_SCORE_META_CACHE = {}                 # path str -> (mtime_ns, size, meta)
_SCORE_META_LOCK = threading.Lock()


def _score_meta(p: pathlib.Path):
    """曲谱库列表用的轻量元信息；按 (mtime_ns, size) 缓存，文件没变就不再解析整份 1 MB JSON。"""
    try:
        st = p.stat()
    except OSError:
        return None
    ck = p.as_posix()
    stamp = (st.st_mtime_ns, st.st_size)
    with _SCORE_META_LOCK:
        hit = _SCORE_META_CACHE.get(ck)
    if hit and hit[0] == stamp:
        return dict(hit[1])
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        meta = {
            "id": p.stem,
            "title": d.get("title") or "未命名",
            "createdAt": round(d.get("createdAt") or 0, 1),
            "updatedAt": round(d.get("updatedAt") or d.get("createdAt") or 0, 1),
            "noteCount": d.get("noteCount") or 0,
            "audioSec": d.get("audioSec") or 0,
            "bpm": d.get("bpm") or 0,
            "keyName": d.get("keyName") or "",
            "timeSig": d.get("timeSig") or {},
            "engine": d.get("engine") or "",
            "sizeKB": round(st.st_size / 1024),
            "audioSha1": d.get("audioSha1") or "",
            "shared": bool(d.get("share")),   # v0.42.0：曲谱库列表显示「已分享」标记
        }
        with _SCORE_META_LOCK:
            _SCORE_META_CACHE[ck] = (stamp, dict(meta))
        return dict(meta)
    except Exception:
        with _SCORE_META_LOCK:
            _SCORE_META_CACHE.pop(ck, None)
        return None


def _score_path(sid: str) -> pathlib.Path:
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,64}", sid or ""):
        raise HTTPException(status_code=400, detail="谱 id 不合法")
    p = SCORE_DIR / (sid + ".json")
    if not p.exists():
        raise HTTPException(status_code=404, detail="没有这条谱，可能已经被删了")
    return p

import config as CFGMOD                                   # 所有可调参数都在 config.py
import hardware as HWMOD                                  # v0.49.0：运行时手动选择线程/进程
CFG = CFGMOD.CFG
LOG = CFGMOD.setup_logging().getChild("pipeline")

MAX_SECONDS = CFG["max_seconds"]        # 0 = 不截断。整首处理，慢但不砍尾巴
SEG_SIZE = CFG["seg_size"]              # Transkun 每段覆盖秒数（模型训练配置，改小会掉准确率）
SEG_HOP = CFG["seg_hop"]                # 每段前进步长，8→12 可省 1/3 算力
SEP_MODEL = CFG["sep_model"]            # 人声/伴奏分离，2-stem，CPU 可跑
DEMUCS_MODEL = CFG["demucs_model"]      # 6-stem，能单独把钢琴轨拿出来的就是它

app = FastAPI(title="谱刻 API", version="0.80.0")

REMOTE = REM_MOD.RemoteAccess(BASE_DIR)

# v0.72.0：远程连接安全闸门 + 通用安全响应头（默认拒绝 / fail-closed）。
# 安全模型（向 Apple 级看齐）：
#   1) 本机回环 + 同源页面 + X-PS-Control 才能操作远程开关；任何外部网页（含 CORS 白名单站点）都不行。
#   2) 远端判定不是只看当前隧道域名：只要 Host 不是本机/局域网、或带任何反代头，就一律要求令牌；
#      隧道进程异常残留 / 后端重启后无活动令牌 => 403，不会出现「孤儿隧道裸奔」。
#   3) 所有 /api/* 写操作校验 Origin 白名单，拦住恶意网页对 127.0.0.1 的 CSRF；CORS 不再使用通配符。
#   4) 远程请求额外带 HSTS、no-store；所有响应带 nosniff / 禁 iframe / no-referrer / Permissions-Policy。
# 必须放在 CORSMiddleware 之前注册，让 401/429 也带 CORS 头，手机端能读到明确错误。
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    "X-Permitted-Cross-Domain-Policies": "none",
    "Permissions-Policy": "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), serial=()",
}

# 允许跨域调用本机后端的站点：官方 PWA + Capacitor App + 本地开发端口。
# 配置文件里即使写了 "*" 也绝不放开通配符，统一回落到这份白名单。
_SAFE_CORS_ORIGINS = [
    "https://jsy114514.github.io",
    "https://localhost",
    "capacitor://localhost",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
def _cors_allowlist():
    raw = str(CFG.get("cors_origins") or "").strip()
    if not raw or raw == "*":
        return list(_SAFE_CORS_ORIGINS)
    vals = []
    for x in raw.split(","):
        x = x.strip().rstrip("/")
        if x and x != "*" and x not in vals:
            vals.append(x)
    return vals or list(_SAFE_CORS_ORIGINS)
_CORS_ORIGINS = _cors_allowlist()
_PROXY_HEADERS = ("cf-connecting-ip", "cf-ray", "cf-visitor", "x-forwarded-for",
                  "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded",
                  "true-client-ip", "via")
_LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")


def _host_only(v) -> str:
    h = (v or "").strip().lower()
    if h.startswith("["):
        i = h.find("]")
        return h[1:i] if i > 0 else h
    return h.split(":")[0]


def _host_is_local(host: str) -> bool:
    h = (host or "").strip().strip("[]").lower()
    if not h:
        return False
    if h in _LOOPBACK_HOSTS:
        return True
    try:
        ip = ipaddress.ip_address(h)
        if ip.is_loopback or ip.is_private or ip.is_link_local:
            return True
    except ValueError:
        pass
    try:
        if h in _lan_ipv4s():
            return True
    except Exception:
        pass
    try:
        hn = socket.gethostname().lower()
        if h == hn or h == hn + ".local":
            return True
    except Exception:
        pass
    return False


def _origin_allowed(request: Request) -> bool:
    """浏览器请求来源校验：同源 / 白名单站点 / 当前隧道的 HTTPS 同源。"""
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    if not origin:
        return True                      # 非浏览器客户端（curl / 原生）没有 Origin
    try:
        o = urlparse(origin)
    except Exception:
        return False
    if not o.scheme or not o.netloc:
        return False                     # file:// 的 Origin: null 一律拒绝
    req_host = (request.headers.get("host") or "").strip().lower()
    if o.scheme in ("http", "https") and o.netloc.lower() == req_host:
        return True
    if origin in _CORS_ORIGINS:
        return True
    th = REMOTE.host()
    if th and o.scheme == "https" and (o.hostname or "").lower() == th:
        return True
    return False


def _is_local_control(request: Request) -> bool:
    """远程开关只允许本机回环页面调用：回环 Host + 回环客户端 + 无任何反代头 + 本机 Origin + 控制头。"""
    try:
        host = _host_only(request.headers.get("host"))
        client = request.client.host if request.client else ""
        if any(request.headers.get(k) for k in _PROXY_HEADERS):
            return False
        if host not in _LOOPBACK_HOSTS or client not in ("127.0.0.1", "::1"):
            return False
        # 浏览器自定义控制头：跨站表单无法附带，跨站 fetch 会先触发预检（且外部 Origin 不在白名单）。
        if (request.headers.get("x-ps-control") or "").strip() != "local":
            return False
        sfs = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sfs and sfs not in ("same-origin", "none"):
            return False
        origin = (request.headers.get("origin") or "").strip()
        if origin:
            o = urlparse(origin)
            if o.scheme != "http" or (o.hostname or "").lower() not in ("127.0.0.1", "localhost"):
                return False
            req_port = request.url.port or 8000
            if (o.port or 80) != int(req_port):
                return False
        return True
    except Exception:
        return False


def _apply_security_headers(resp, path: str, remote: bool) -> None:
    for k, v in _SECURITY_HEADERS.items():
        resp.headers.setdefault(k, v)
    if remote:
        resp.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if path.startswith("/api/") and not path.startswith("/api/sample/"):
        resp.headers["Cache-Control"] = "no-store"


def _sec_error(status: int, detail: str, remote: bool = False, auth: bool = False) -> JSONResponse:
    h = dict(_SECURITY_HEADERS)
    if remote:
        h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if status == 401 or auth:
        h["WWW-Authenticate"] = "Bearer"
    return JSONResponse(status_code=status, content={"ok": False, "detail": detail, "remoteAuth": bool(auth)}, headers=h)


def _is_local_client(request: Request) -> bool:
    """请求是否来自本机回环客户端（v0.74.0 局域网默认关闭判据）。"""
    try:
        client = (request.client.host if request.client else "") or ""
        if client in ("127.0.0.1", "::1", "localhost", "testclient"):
            return True
        return ipaddress.ip_address(client.split("%")[0]).is_loopback
    except Exception:
        return False


@app.middleware("http")
async def _remote_security_gate(request: Request, call_next):
    path = request.url.path or "/"
    method = request.method.upper()
    # 1) 远程 / 局域网开关接口：只允许本机桌面页面（Origin + X-PS-Control + 回环，全部满足）
    if path.startswith("/api/remote") or path.startswith("/api/lan"):
        if not _is_local_control(request):
            _rctx = (not _host_is_local(_host_only(request.headers.get("host")))) or any(request.headers.get(k) for k in _PROXY_HEADERS)
            return _sec_error(403, "连接开关只允许在本机电脑操作", remote=_rctx)
        resp = await call_next(request)
        _apply_security_headers(resp, path, remote=False)
        return resp

    # 2) 远端通道判定：fail-closed。Host 非本机/局域网，或带任何反代头，都视为外网请求。
    req_host = _host_only(request.headers.get("host"))
    thost = REMOTE.host()
    proxy_hdr = any(request.headers.get(k) for k in _PROXY_HEADERS)
    is_remote = (not _host_is_local(req_host)) or proxy_hdr or (bool(thost) and req_host == thost)
    if is_remote:
        if method != "OPTIONS":
            # 远程隧道不开放远程开关、接口文档 / OpenAPI
            if path in ("/openapi.json", "/docs", "/redoc") or path.startswith("/docs/") or path.startswith("/redoc/"):
                return _sec_error(403, "远程访问不开放接口文档", remote=True)
            protected = (path.startswith("/api/") and not path.startswith("/api/sample/")) or path.startswith("/s/")
            if protected:
                if path.startswith("/api/") and not _origin_allowed(request):
                    return _sec_error(403, "请求来源不被允许", remote=True)
                ok, reason, code = REMOTE.verify(request)
                if not ok:
                    return _sec_error(code, reason, remote=True, auth=True)
        resp = await call_next(request)
        _apply_security_headers(resp, path, remote=True)
        return resp

    # 3) 本机 / 局域网直连：v0.74.0 默认只允许本机回环；局域网（手机 Wi-Fi 直连）
    #    必须在电脑端「手机连接」里显式开启并持久化，关闭后下一次请求立即 403。
    if not _is_local_client(request) and not bool(CFG.get("lan_enabled")):
        return _sec_error(403, "局域网访问已关闭：请在电脑端「手机连接」里开启")
    if path.startswith("/api/") and method != "OPTIONS" and not _origin_allowed(request):
        return _sec_error(403, "请求来源不被允许")
    resp = await call_next(request)
    _apply_security_headers(resp, path, remote=False)
    return resp

# v0.72.0：CORS 明确白名单（禁止通配符），只放行官方 PWA / Capacitor App / 本地开发端口。
app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=["Content-Type", "X-PS-Token", "X-PS-Control", "Authorization", "Range"],
    expose_headers=["Content-Disposition", "Content-Range", "Accept-Ranges", "Content-Length"],
)
# 谱库 JSON 单条约 1–2 MB（五线谱 + 简谱 SVG + MusicXML 全在里面），压缩后浏览器 /
# 手机加载快一个数量级；小于 1 KB 的进度 / 健康接口不压缩。
# 音色样本是浏览器反复请求的二进制 wav，不压缩（省 CPU，也让浏览器按原样缓存）。
class _SmartGZipMiddleware(GZipMiddleware):
    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and str(scope.get("path", "")).startswith("/api/sample/"):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)


app.add_middleware(_SmartGZipMiddleware, minimum_size=1024, compresslevel=6)

# v0.61.0：静态资源缓存策略。
# vendor 下 abcjs / verovio 合计近 8 MB 且随版本换文件名不会原地变，首次加载后一年内直接拿缓存；
# 入口页与 app.js / style.css / sw.js 必须每次回源校验（ETag / 304），保证升级后刷新即生效。
@app.middleware("http")
async def _static_cache_headers(request: Request, call_next):
    resp = await call_next(request)
    try:
        p = request.url.path or ""
        # v0.61.1：只给成功响应加长缓存；404 / 500 带 immutable 会被浏览器记一年，补文件后也拿不到
        if resp.status_code in (200, 304):
            if p.startswith("/vendor/"):
                resp.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
            elif p in ("/", "/index.html", "/app.js", "/style.css", "/hw.js", "/sw.js",
                       "/manifest.webmanifest", "/detect-worker.js") or p.startswith("/modules/"):
                resp.headers.setdefault("Cache-Control", "no-cache")
    except Exception:
        pass
    return resp

# v0.64.0：Chrome PNA 预检（公网 HTTPS 页面访问局域网后端）要求显式放行
@app.middleware("http")
async def _private_network_cors(request: Request, call_next):
    resp = await call_next(request)
    if request.headers.get("access-control-request-private-network") and _origin_allowed(request):
        resp.headers.setdefault("Access-Control-Allow-Private-Network", "true")
        resp.headers.setdefault("Vary", "Access-Control-Request-Private-Network")
    return resp

# v0.64.0：本机局域网 IPv4 地址（手机同一 Wi-Fi 直接打开完整电脑版）
_LAN_CACHE = {"t": 0.0, "ips": []}


def _lan_ipv4s():
    now = time.time()
    if now - float(_LAN_CACHE.get("t") or 0) < 30 and _LAN_CACHE.get("ips"):
        return list(_LAN_CACHE["ips"])
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                ips.append(ip)
        finally:
            s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    _LAN_CACHE["t"] = now
    _LAN_CACHE["ips"] = ips
    return list(ips)


def _lan_urls(request=None):
    port = 8000
    try:
        if request is not None and request.url.port:
            port = int(request.url.port)
    except Exception:
        pass
    if port in (0, 80, 443):
        port = 8000
    return [f"http://{ip}:{port}" for ip in _lan_ipv4s()]

# v0.47.0：并行重任务槽位按硬件自动规划（8GB→1，16GB→2，32GB+→3；上限 4）
JOB_SLOTS = max(1, int(CFG.get("processes") or 1))
_JOB_SEM = threading.Semaphore(JOB_SLOTS)
_JOB_ACTIVE = {}                           # owner -> 开始时间；支持多槽位
_JOB_KIND = {}                             # v0.76.0：owner -> 任务类型（transcribe / from-url），刷新后恢复用
_JOB_START = [0.0]                         # 最老任务开始时间，用来识别卡死的僵尸任务 / busySec
_JOB_OWNER = [None]                        # 兼容旧字段：记录最近占槽的 owner
_JOB_LOCK = threading.Lock()
_JOB_STALE = 900                           # 超过 15 分钟仍不释放，判定为僵尸并接管
# v0.61.0：/api/rebuild 渲染结果 LRU。同一份谱面参数（切回双手 / 重开打印 / 自动保存重发）
# 命中时直接跳过 split_hands + ABC + 简谱 + MusicXML 四段重算（长曲约 0.5–0.8 s）。
_REBUILD_CACHE = OrderedDict()
_REBUILD_CACHE_MAX = 8
# 以前是 2400 秒（40 分钟）。实测卡死一次要等 40 分钟才自愈，期间所有请求全是 409，
# 用户看到的就是「一直报错」。最长一首歌转谱约 5~6 分钟，15 分钟足够兜住。
_LOG = CFGMOD.setup_logging().getChild("api")


# ------------------------------------------------------------
# 转谱流水线进度：前端带一个 job id 过来，这里记录当前阶段，
# 前端每 450 ms 拉一次 /api/progress 就能看到走到哪一步。
# 只存内存，进程重启即清空，不落盘。
# ------------------------------------------------------------
PROG = {}
PROG_LOCK = threading.Lock()
PROG_MAX = 40
# v0.42.0：取消早于任务登记（上传/解析请求体期间 PROG 里还没有这个 job）也要记住，
# 否则那一下「取消」会直接丢掉，后面任务照常跑完整首 —— 用户看到的就是「点了取消没反应」。
_CANCEL_PENDING = {}          # job -> ts
_CANCEL_KEEP = 600            # 10 分钟后清掉没兑现的取消标记


def _prune_cancel_pending_locked():
    cut = time.time() - _CANCEL_KEEP
    if len(_CANCEL_PENDING) > 200 or any(t < cut for t in _CANCEL_PENDING.values()):
        for k in [k for k, t in _CANCEL_PENDING.items() if t < cut]:
            _CANCEL_PENDING.pop(k, None)
        if len(_CANCEL_PENDING) > 500:
            for k in list(_CANCEL_PENDING)[:200]:
                _CANCEL_PENDING.pop(k, None)


def pg_set(job, stage, label, extra=None):
    if not job:
        return
    with PROG_LOCK:
        rec = PROG.get(job) or {"t0": time.time()}
        if job in _CANCEL_PENDING:
            rec["cancel"] = True
            _CANCEL_PENDING.pop(job, None)      # 已落到任务记录上，后续看 rec["cancel"]
        rec["stage"] = stage
        rec["label"] = label
        rec["t"] = time.time()
        if extra:
            cur = rec.get("extra") or {}
            cur.update({k: v for k, v in extra.items() if v is not None})
            rec["extra"] = cur
        if len(PROG) > PROG_MAX:
            for k in sorted(PROG, key=lambda x: PROG[x].get("t0", 0))[:PROG_MAX // 2]:
                PROG.pop(k, None)
        PROG[job] = rec


@app.get("/api/progress")
def api_progress(job: str = ""):
    with _JOB_LOCK:
        _act = bool(job) and job in _JOB_ACTIVE
    with PROG_LOCK:
        r = PROG.get(job)
        if not r:
            return {"ok": True, "stage": "", "label": "", "elapsed": 0, "extra": {}, "active": _act}
        return {"ok": True, "stage": r.get("stage", ""), "label": r.get("label", ""),
                "elapsed": round(time.time() - r.get("t0", time.time()), 1),
                "cancelled": bool(r.get("cancel")),   # v0.42.0：用户已点取消
                "active": _act,                       # v0.76.0：刷新后判断旧任务是否仍在跑
                "extra": r.get("extra") or {}}


# ------------------------------------------------------------
# 取消正在跑的任务（v0.42.0）：误选了文件 / 想换一首，不用等上一份跑完。
# 标记挂在 PROG 的同一个 job 记录上；流水线在各个阶段之间、以及 Transkun
# 每段推理之前看一眼就停。停掉后 guard_job 的 finally 立刻释放信号量。
# ------------------------------------------------------------
class JobCancelled(BaseException):
    """用户点了「取消」。故意继承 BaseException 而不是 Exception：
    转谱流水线里有不少 `except Exception: 换个引擎重试` 的兜底，
    继承 Exception 会被沿途吞掉，变成「取消了又换引擎从头再跑」。"""


def _mark_cancel(job):
    """在任务记录（或待登记表）上打取消标记；返回是否命中已有任务记录。"""
    if not job:
        return False
    now = time.time()
    with PROG_LOCK:
        _prune_cancel_pending_locked()
        rec = PROG.get(job)
        if rec:
            rec["cancel"] = True
            return True
        _CANCEL_PENDING[job] = now
        return False


def _resize_job_slots(new_slots):
    """运行时改并行槽位：往信号量补/收许可。JOB_SLOTS 是准入上限，调小不会打断正在跑的任务。"""
    global JOB_SLOTS
    ns = max(1, min(int(HWMOD.MAX_PROCESSES), int(new_slots or 1)))
    with _JOB_LOCK:
        old = int(JOB_SLOTS)
        if ns == old:
            return old
        JOB_SLOTS = ns
        diff = ns - old
        if diff > 0:
            for _ in range(diff):
                try:
                    _JOB_SEM.release()
                except ValueError:
                    pass
        elif diff < 0:
            for _ in range(-diff):
                if not _JOB_SEM.acquire(blocking=False):
                    break
    return ns


def release_job_slot(job):
    """v0.42.0/v0.47.0：取消时立刻归还槽位，不等旧线程跑到下一个检查点，
    这样误选文件后马上重拖正确文件不会撞 409 / 干等上一份跑完。支持多槽位。"""
    if not job:
        return False
    with _JOB_LOCK:
        if job not in _JOB_ACTIVE:
            return False
        _JOB_ACTIVE.pop(job, None)
        _JOB_KIND.pop(job, None)
        if _JOB_OWNER[0] == job:
            _JOB_OWNER[0] = next(reversed(_JOB_ACTIVE), None) if _JOB_ACTIVE else None
        _JOB_START[0] = min(_JOB_ACTIVE.values()) if _JOB_ACTIVE else 0.0
        try:
            _JOB_SEM.release()
        except ValueError:
            pass
        return True


def pg_cancel(job):
    hit = _mark_cancel(job)
    released = release_job_slot(job)
    stopped = None
    if job and not hit and not released and JOB_SLOTS <= 1:
        # 单槽位时：排队中被取消（新任务拿 409 时还没有 PROG 记录）→ 把正占着槽位的那一份也停掉。
        # 多槽位时不误伤其它并行任务，只取消自己 / 登记的 job。
        with _JOB_LOCK:
            owner = _JOB_OWNER[0]
        if owner and owner != job and isinstance(owner, str) and not owner.startswith("anon:"):
            _mark_cancel(owner)
            if release_job_slot(owner):
                stopped = owner
    return hit, released, stopped


def pg_cancelled(job):
    if not job:
        return False
    with PROG_LOCK:
        r = PROG.get(job)
        if r and r.get("cancel"):
            return True
        return job in _CANCEL_PENDING


@app.post("/api/cancel")
def api_cancel(job: str = ""):
    hit, released, stopped = pg_cancel(job)
    LOG.info("取消任务 job=%s hit=%s slot=%s stopped=%s", job, hit, released, stopped)
    return {"ok": True, "job": job, "hit": bool(hit or released or stopped),
            "slot": released, "stopped": stopped}


def _active_jobs_public():
    """v0.76.0：当前占用槽位的任务摘要，供刷新页面 / 重开 PWA 后重新接上进度与取消。
    只暴露任务 id、类型、已跑秒数和当前阶段，不含文件名等隐私信息。"""
    now = time.time()
    with _JOB_LOCK:
        items = list(_JOB_ACTIVE.items())
        kinds = dict(_JOB_KIND)
    with PROG_LOCK:
        recs = {k: {"stage": v.get("stage", ""), "label": v.get("label", "")}
                for k, v in PROG.items()}
    out = []
    for oid, t0 in items:
        rec = recs.get(oid) or {}
        out.append({
            "id": str(oid),
            "kind": kinds.get(oid, ""),
            "elapsed": round(max(0.0, now - (t0 or now)), 1),
            "stage": rec.get("stage", ""),
            "label": rec.get("label", ""),
        })
    out.sort(key=lambda x: x["elapsed"], reverse=True)
    return out


@contextlib.contextmanager
def guard_job(name="任务", job=None):
    """并行重任务槽位控制：按硬件自动决定同时跑 1 / 2 / 3 个（见 hardware.py）。
    拿不到槽位直接 409，而不是把内存打满。

    v0.42.0：槽位记录占用的 job id（`_JOB_OWNER`）；取消时 `release_job_slot` 可
    立刻归还，旧线程 finally 发现 owner 已不是自己就不再重复 release。
    v0.47.0：支持多槽位 `_JOB_ACTIVE`，僵尸任务只接管最老的那一个。"""
    owner = job or ("anon:%s:%s" % (name, threading.get_ident()))
    with _JOB_LOCK:
        # 先按 JOB_SLOTS 计数判断（运行时调小槽位后，信号量可能还残留旧许可，不能超发）
        if len(_JOB_ACTIVE) < JOB_SLOTS:
            got = True
            try:
                _JOB_SEM.acquire(blocking=False)   # 同步信号量计数，失败也不拦（准入以 JOB_SLOTS 为准）
            except Exception:
                pass
        else:
            got = False
        if not got and _JOB_ACTIVE:
            oldest = min(_JOB_ACTIVE, key=_JOB_ACTIVE.get)
            age = time.time() - (_JOB_ACTIVE[oldest] or time.time())
            if age > _JOB_STALE:                       # 客户端中途断开会让任务挂住，别让整站瘫掉
                LOG.warning("上一个任务已挂 %.0f 分钟，判定僵尸，接管槽位", age / 60.0)
                _JOB_ACTIVE.pop(oldest, None)
                _JOB_KIND.pop(oldest, None)
                got = len(_JOB_ACTIVE) < JOB_SLOTS
                if got:
                    try:
                        _JOB_SEM.release()
                    except ValueError:
                        pass
        if not got:
            age = time.time() - (_JOB_START[0] or time.time())
            raise HTTPException(
                status_code=409,
                detail="后端 %d 个任务槽都满了（已跑 %.0f 秒），等其中一个结束或取消再来"
                       % (JOB_SLOTS, age))
        now = time.time()
        _JOB_ACTIVE[owner] = now
        _JOB_KIND[owner] = str(name or "任务")
        _JOB_OWNER[0] = owner
        _JOB_START[0] = min(_JOB_ACTIVE.values())
    try:
        yield
    finally:
        with _JOB_LOCK:
            if owner in _JOB_ACTIVE:
                _JOB_ACTIVE.pop(owner, None)
                _JOB_KIND.pop(owner, None)
                if _JOB_OWNER[0] == owner:
                    _JOB_OWNER[0] = next(reversed(_JOB_ACTIVE), None) if _JOB_ACTIVE else None
                _JOB_START[0] = min(_JOB_ACTIVE.values()) if _JOB_ACTIVE else 0.0
                try:
                    _JOB_SEM.release()
                except ValueError:
                    pass


def _safe_suffix(name, default=".bin"):
    """只保留字母数字后缀，最长 8 位，防奇怪文件名带进路径。"""
    suf = pathlib.Path(name or "").suffix.lower()
    if re.fullmatch(r"\.[a-z0-9]{1,8}", suf or ""):
        return suf
    return default


def _host_allowed(host):
    """链接下载前的地址检查：默认不许指向内网/本机，防 SSRF。"""
    if CFG.get("allow_private_hosts", False):
        return True
    if not host:
        return False
    try:
        infos = socket.getaddrinfo(host, None)
    except Exception:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


_TMP_DIR_RE = re.compile(r"^tmp[a-z0-9_]{8}$")   # tempfile.mkdtemp 生成的目录名


def _cleanup_old_tmp(days=None):
    """启动时清掉 tmp 里过期的残留目录，长期用不会越积越大。

    只清 mkdtemp 残留（`tmp` + 8 位随机串）：以前是「tmp 下所有超期目录一律删」，
    但回归夹具目录（midi_test / midi_bad / midi_png / stress / _uvrtest / abcjs_test）
    也住在 tmp 里，只要 2 天没被写入，下次重启就被当垃圾整目录删掉。
    """
    days = CFG.get("tmp_keep_days", 2) if days is None else days
    if not days or days <= 0:
        return 0
    cut = time.time() - days * 86400
    n = 0
    for d in TMP.iterdir() if TMP.exists() else []:
        try:
            if d.is_dir() and _TMP_DIR_RE.match(d.name) and d.stat().st_mtime < cut:
                shutil.rmtree(d, ignore_errors=True)
                n += 1
        except Exception:
            pass
    if n:
        _LOG.info("清理 tmp 残留目录 %d 个（早于 %d 天）", n, days)
    return n


@app.on_event("startup")
def _on_start():
    _LOG.info("谱刻后端 0.80.0 启动，tmp=%s", TMP)
    try:
        import hardware as HWMOD
        hw, rt = CFG.get("hardware") or {}, CFG.get("runtime") or {}
        _LOG.info("硬件自动匹配：%s", HWMOD.summary(hw, rt))
    except Exception:
        _LOG.info("运行规划：threads=%s processes=%s", CFG.get("threads"), CFG.get("processes"))
    _cleanup_old_tmp()
    # 冷启动预热：piano 模型是懒加载的，第一次点「开始」要干等 15~20 s。
    # 这里起个后台线程先把权重读进内存，用户上传的时候已经就绪。
    def _warm():
        # loading 标志给 /api/health 用：冷启动那 45~60 秒里，前端能区分
        # 「正在加载」和「没在加载」，不会误以为模型坏了。
        _PIANO["loading"] = True
        try:
            get_piano_model()
            # 试过在这里加一次 16s dummy 推理来吃掉「首轮慢 53%」的开销，
            # 实测无效：预热推理后首次真实转录 81.0s，反比不预热的 75.0s 更慢，
            # 还把启动到 ready 从 40s 拖到 54s。已回滚，别再试这条路。
            _LOG.info("piano 模型预热完成")
        except Exception as e:
            _LOG.warning("piano 预热失败：%s", e)
        finally:
            _PIANO["loading"] = False
    threading.Thread(target=_warm, name="warmup", daemon=True).start()


# ============================================================
# 工具
# ============================================================
def ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def _put_ffmpeg_on_path():
    """audio-separator / yt-dlp 这些库直接 subprocess 调 `ffmpeg`，
    而我们用的是 imageio-ffmpeg 自带的二进制（文件名带版本号），
    所以在 server\\bin 里做一个叫 ffmpeg.exe 的硬链接，再把该目录塞进 PATH。"""
    try:
        exe = ffmpeg_exe()
        if not os.path.isfile(exe):
            return
        bindir = BASE_DIR / "bin"
        bindir.mkdir(exist_ok=True)
        shim = bindir / "ffmpeg.exe"
        if not shim.exists():
            try:
                os.link(exe, shim)          # 硬链接，不占额外空间
            except Exception:
                shutil.copy2(exe, shim)
        p = os.environ.get("PATH", "")
        if str(bindir) not in p.split(os.pathsep):
            os.environ["PATH"] = str(bindir) + os.pathsep + p
    except Exception:
        pass


_put_ffmpeg_on_path()


def to_wav(src: pathlib.Path, dst: pathlib.Path, cancel=None) -> pathlib.Path:
    cmd = [ffmpeg_exe(), "-y", "-threads", str(CFG.get("ffmpeg_threads") or 1),
           "-i", str(src), "-vn", "-ac", "1", "-ar", str(CFG["sample_rate"])]
    if MAX_SECONDS and MAX_SECONDS > 0:            # 0 = 整首，不加 -t
        cmd += ["-t", str(MAX_SECONDS)]
    cmd += ["-f", "wav", str(dst)]
    if cancel is None:
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return dst
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    while proc.poll() is None:
        if cancel():
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=5)
            except Exception:
                pass
            raise JobCancelled()
        time.sleep(0.1)
    if proc.returncode != 0:
        raise subprocess.CalledProcessError(proc.returncode, cmd)
    return dst


def trim_lead_silence(wav_path: pathlib.Path, thresh=0.02, keep=0.03) -> float:
    """切掉开头静音。现场录音常带几百毫秒甚至几秒空白，
    不切的话所有时间点整体后移，谱面第一小节的拍点就全是错的。返回切掉的秒数。"""
    import numpy as np, soundfile as sf

    x, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak <= 0:
        return 0.0
    loud = np.where(np.abs(x).max(axis=1) > max(thresh * peak, 0.005))[0]
    if not len(loud):
        return 0.0
    cut = int(max(0, loud[0] - keep * sr))
    if cut < int(0.15 * sr):
        return 0.0
    sf.write(str(wav_path), x[cut:], sr)
    return cut / sr


# ============================================================
# 引擎一：Transkun v2（钢琴专用，权重随 pip 包自带）
# ============================================================
_PIANO = {"model": None, "loading": False}
_PIANO_LOCK = threading.Lock()


def get_piano_model():
    """进程内常驻，第一次调用约 15~20 秒，之后每次直接推理。"""
    with _PIANO_LOCK:
        if _PIANO["model"] is None:
            import torch, moduleconf, transkun
            pkg = pathlib.Path(transkun.__file__).parent
            cm = moduleconf.parseFromFile(str(pkg / "pretrained" / "2.0.conf"))
            TK = cm["Model"].module.TransKun
            conf = cm["Model"].config
            ck = torch.load(str(pkg / "pretrained" / "2.0.pt"), map_location="cpu")
            model = TK(conf=conf).to("cpu")
            model.load_state_dict(ck.get("best_state_dict", ck.get("state_dict")), strict=False)
            model.eval()
            torch.set_grad_enabled(False)
            # 线程数：v0.47.0 起由 hardware.py 按 CPU 物理核 / 逻辑核 / 内存 / 实测曲线
            # 自动规划（4C8T → 6；上限 8；低内存自动收紧），也可用 CFG.threads / PS_THREADS 覆盖。
            _nt = max(1, int(CFG.get("threads") or 1))
            try:
                torch.set_num_threads(_nt)
            except Exception:
                pass
            LOG.info("Transkun 推理线程数 = %d（cpu=%sC%sT, 内存=%sGB, 来源=%s）",
                     _nt, (CFG.get("hardware") or {}).get("cpuPhysical"),
                     (CFG.get("hardware") or {}).get("cpuLogical"),
                     (CFG.get("hardware") or {}).get("memTotalGB"),
                     (CFG.get("runtime") or {}).get("threadsSource", "auto"))
            _PIANO["model"] = model
        return _PIANO["model"]


def _gate_noise(raw: list) -> list:
    """噪声门：两个模型都会在踏板咔哒、触键杂音、气声上给出一个「音」，
    往往只有十几毫秒、力度也低。这些进了谱面就是多出来的一个音，试听
    听着像错音；量化的时候还会把邻居的时值切短。真音符再快也有 30 ms 以上。

    只扔「短到离谱」和「又短又弱」的，正常断奏（60 ms、力度 80）不动。
    """
    g = CFG.get("noise_gate") or {}
    hard = float(g.get("hard_dur", 0.022))
    soft = float(g.get("soft_dur", 0.045))
    svel = int(g.get("soft_vel", 45))
    keep = []
    for r in raw:
        d = r["e"] - r["s"]
        v = int(r.get("vel", 80) or 80)
        if d < hard:
            continue
        if d < soft and v < svel:
            continue
        keep.append(r)
    return keep


_TF_PATCH_LOCK = threading.Lock()
_TF_CANCEL_TLS = threading.local()   # 每个线程自己的取消回调（v0.42.0：取消后新旧任务可能短暂并行）


def _install_tf_cancel(model):
    """给 Transkun 实例的 transcribeFrames 装一次线程安全的取消钩子：
    每段推理开始前看「当前线程」的取消回调。以前是直接改实例方法、finally 里还原，
    取消后立刻开新任务时会互相覆盖（把新任务的取消钩子还原掉 / 让旧任务的取消误伤新任务）。"""
    with _TF_PATCH_LOCK:
        if getattr(model, "_pick_tf_cancel_wrapped", False):
            return
        _orig_tf = model.transcribeFrames

        def _tf_cancel_aware(*a, **kw):
            cb = getattr(_TF_CANCEL_TLS, "cb", None)
            if cb is not None and cb():
                raise JobCancelled()
            return _orig_tf(*a, **kw)

        model.transcribeFrames = _tf_cancel_aware
        model._pick_tf_cancel_wrapped = True


def transcribe_piano(wav_path: pathlib.Path, seg: int = None, hop: int = None, cancel=None):
    """返回 (raw_events, audio_seconds)。raw_events: [{s,e,midi,vel}]，单位秒。

    seg/hop 默认用配置里的 16/12；精修模式会再跑一遍 16/8（官方默认重叠更大），
    两次结果互补后并集去重，实测音符 F1 能再抬一点点（见 精度审计.md）。

    cancel（v0.24.2/v0.42.0）：`cancel()` 为真时在「下一段推理之前」抛 JobCancelled。
    transkun 的 model.transcribe 内部是按段循环（每段 16 s 窗口一次前向），
    没法从外面喊停 —— 取消钩子装在 transcribeFrames 上：每段开始前看标记，
    粒度 = 一段推理（几秒），模型与权重不动；钩子只装一次，按线程读回调。"""
    import numpy as np, soundfile as sf, torch

    seg = SEG_SIZE if seg is None else seg
    hop = SEG_HOP if hop is None else hop
    model = get_piano_model()
    if cancel is not None and cancel():
        raise JobCancelled()
    audio, sr = sf.read(str(wav_path), dtype="float32")
    if cancel is not None and cancel():
        raise JobCancelled()
    if audio.ndim == 1:
        audio = audio.reshape(-1, 1)
    if sr != 44100:
        import soxr
        audio = soxr.resample(audio, sr, 44100)
    if cancel is not None and cancel():
        raise JobCancelled()
    dur = audio.shape[0] / 44100.0

    if cancel is not None:
        _install_tf_cancel(model)
        _TF_CANCEL_TLS.cb = cancel
    t0 = time.time()
    try:
        with torch.inference_mode():
            events = model.transcribe(torch.from_numpy(audio),
                                      stepInSecond=hop,
                                      segmentSizeInSecond=seg)
    finally:
        if cancel is not None:
            _TF_CANCEL_TLS.cb = None
    if cancel is not None and cancel():
        raise JobCancelled()
    cost = time.time() - t0

    raw = []
    pedals = []
    for e in events:
        if e.pitch <= 0:            # 负 pitch 是踏板：-64 延音、-67 弱音
            if e.pitch == -64 and e.end > e.start:
                pedals.append({"s": float(e.start), "e": float(e.end)})
            continue
        if e.end <= e.start:
            continue
        raw.append({"s": float(e.start), "e": float(e.end),
                    "midi": int(e.pitch), "vel": int(getattr(e, "velocity", 80))})

    # 音尾校正：Transkun 判的结束时刻跟的是声音衰减，比琴键释放系统性地晚。
    # 两首真值曲上实测：乘 0.6 让带音尾 F1 从 0.974/0.914 抬到 0.987/0.965，
    # 记谱时值吻合率也从 87.2% 到 88.6%（只有 3% 的长音时值会变短）。系数在 config.py。
    sk = float(CFG.get("sustain_k", 1.0) or 1.0)
    if sk != 1.0:
        for r in raw:
            r["e"] = r["s"] + (r["e"] - r["s"]) * sk
    raw = _gate_noise(raw)
    raw.sort(key=lambda x: (x["s"], x["midi"]))
    pedals.sort(key=lambda x: x["s"])
    return raw, dur, cost, pedals


def merge_runs(base, extra, tol=0.05):
    """两遍转录的结果合并：base 全留，extra 里 base 没有的音（同音高、起音差 ≤ tol）补进来。

    精修模式用。实测（月光三整曲，mir_eval 标准口径）：
      单遍 16/12 → F1 0.9906；单遍 16/8 → 0.9903；合并后 → 0.9910。
    收益很小但方向稳定，且不会引入新的错音（补进来的音都有另一遍做支撑）。
    """
    import bisect
    idx = {}
    for n in base:
        idx.setdefault(n["midi"], []).append(n["s"])
    for k in idx:
        idx[k].sort()

    added = []
    for n in extra:
        ts = idx.get(n["midi"], ())
        j = bisect.bisect_left(ts, n["s"])
        near = ts[max(0, j - 1):j + 1]
        if any(abs(t - n["s"]) <= tol for t in near):
            continue
        if any(abs(a["s"] - n["s"]) <= tol for a in added if a["midi"] == n["midi"]):
            continue
        added.append(dict(n))

    out = list(base) + added
    out.sort(key=lambda x: (x["s"], x["midi"]))
    return out, len(added)


# ============================================================
# 引擎二：basic-pitch（通用兜底）
# ============================================================
def transcribe_basic(wav_path: pathlib.Path, cancel=None):
    from basic_pitch.inference import predict
    from basic_pitch import FilenameSuffix, build_icassp_2022_model_path

    if cancel is not None and cancel():
        raise JobCancelled()
    t0 = time.time()
    # v0.74.0：固定走随包的 nmp.onnx + onnxruntime，不依赖 TensorFlow/Keras。
    # basic-pitch 0.4.0 在 Windows 会声明安装 tensorflow 2.15，但那条路径在 NumPy 2 下不可用，
    # 而且 TF/Keras 2.15 带来大量模型加载类 CVE；显式指定 ONNX 模型后可直接移除 TF 运行时。
    model_path = build_icassp_2022_model_path(FilenameSuffix.onnx)
    _, midi_data, _ = predict(str(wav_path), model_or_model_path=model_path)
    cost = time.time() - t0
    if cancel is not None and cancel():
        raise JobCancelled()

    raw = []
    for inst in midi_data.instruments:
        for nt in inst.notes:
            raw.append({"s": float(nt.start), "e": float(nt.end),
                        "midi": int(nt.pitch), "vel": int(getattr(nt, "velocity", 80))})
    raw = _gate_noise(raw)
    raw.sort(key=lambda x: (x["s"], x["midi"]))
    end = max([r["e"] for r in raw], default=0.0)
    return raw, end, cost, []


# ============================================================
# 记谱：音符 → ABC
# ============================================================
PC_NAME = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B']
PC_NAME_ALL = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
PC_NAME_FLAT = ['C', '_D', 'D', '_E', 'E', 'F', '_G', 'G', '_A', 'A', '_B', 'B']
_DEG = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}

# 装饰音 → ABC 装饰记号（abcjs 都能画）。区分上下波音：
# 上波音（主-高-主）是 !uppermordent!，下波音（主-低-主）是 !mordent!。
ORN_TAG = {'trill': '!trill!', 'umordent': '!uppermordent!',
           'mordent': '!mordent!', 'turn': '!turn!'}

# 24 个调全部枚举：主音音级 → (调名, 五度数)。五度数为负是降号调。
# 以前只有 7 个升号调，F / Bb / Eb / Ab / Db 这些降号调一律落回 C 大调，
# 于是这些曲子谱头看着是 C、每个降号音还得单独写临时记号；小调的调号也
# 取的是关系大调，降号小调（Cm / Gm / Fm / Bbm / Ebm）同样全错。
MAJOR_KEYS = {
    0: ('C', 0),   7: ('G', 1),   2: ('D', 2),   9: ('A', 3),
    4: ('E', 4),   11: ('B', 5),  6: ('F#', 6),
    5: ('F', -1),  10: ('Bb', -2), 3: ('Eb', -3), 8: ('Ab', -4), 1: ('Db', -5),
}
MINOR_KEYS = {
    9: ('Am', 0),  4: ('Em', 1),  11: ('Bm', 2),  6: ('F#m', 3),
    1: ('C#m', 4), 8: ('G#m', 5),
    2: ('Dm', -1), 7: ('Gm', -2),  0: ('Cm', -3),  5: ('Fm', -4),
    10: ('Bbm', -5), 3: ('Ebm', -6),
}
_SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B']
_FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F']


def sig_letters(fifths):
    """调号里的升降音字母：五度数为正取升号序，为负取降号序。"""
    n = int(fifths)
    if n >= 0:
        return _SHARP_ORDER[:n]
    return _FLAT_ORDER[:-n]


def key_of(root, is_minor):
    """(调名, 五度数) —— 24 个调都在这两张表里，查不到退回 C。"""
    return (MINOR_KEYS if is_minor else MAJOR_KEYS).get(int(root) % 12,
                                                      ('Cm' if is_minor else 'C',
                                                       -3 if is_minor else 0))


NAME_FIFTHS = {}
for _tbl in (MAJOR_KEYS, MINOR_KEYS):
    for _v in _tbl.values():
        NAME_FIFTHS[_v[0]] = int(_v[1])


def fifths_of(key_name):
    """调名 → 五度数。前端/第三方只给调名、没给 keyFifths 时兜底：
    否则在线改谱会写出 <fifths>0</fifths>，谱面调号凭空消失、音符全靠临时记号。"""
    k = (key_name or "C").strip()
    if k in NAME_FIFTHS:
        return NAME_FIFTHS[k]
    if k.endswith("min"):
        return NAME_FIFTHS.get(k[:-3] + "m", 0)
    return 0


MAJ_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
MIN_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]


def detect_key(notes):
    """返回 (主音音级, 是否小调)。大调、小调两套轮廓各算一遍，
    再用「低音主音权重」纠偏 —— 光看音高分布会把属音当主音（月光三 → G# 小调）。"""
    hist = [0.0] * 12
    for n in notes:
        hist[n["midi"] % 12] += max(n["dur"], 1)
    total = sum(hist) or 1.0

    # 每 0.5 秒窗口里最低的那个音，近似低音线
    bass = [0.0] * 12
    win = {}
    for n in notes:
        k = int(n["start"] // 2)
        if k not in win or n["midi"] < win[k]:
            win[k] = n["midi"]
    for m in win.values():
        bass[m % 12] += 1
    bass_total = sum(bass) or 1.0

    best, best_score = (0, False), -1e18
    rank = []
    for r in range(12):
        maj = sum(hist[(i + r) % 12] * MAJ_PROFILE[i] for i in range(12)) / total
        mnr = sum(hist[(i + r) % 12] * MIN_PROFILE[i] for i in range(12)) / total
        maj += 1.6 * (bass[r] / bass_total)
        mnr += 1.6 * (bass[r] / bass_total)
        rank.append((maj, r, False))
        rank.append((mnr, r, True))
        if maj > best_score:
            best, best_score = (r, False), maj
        if mnr > best_score:
            best, best_score = (r, True), mnr

    # 属音容易盖过主音（月光三会被判成 G# 小调）。若前两名几乎同分，
    # 用「开头那个低音」当主音 —— 曲子几乎都是从主和弦起手。
    rank.sort(reverse=True)
    open_low = min((n["midi"] for n in notes if n["start"] <= 48), default=None)
    if open_low is not None and len(rank) > 1 and rank[0][0] - rank[1][0] < 0.05 * rank[0][0]:
        for sc, r, mnr in rank[:4]:
            if r == open_low % 12:
                return (r, mnr)
    return best


def key_from_music21(notes, bpm):
    """让 music21 用 Krumhansl-Schmuckler 判调，比纯音高直方图稳（能避开把属音当主音）。"""
    try:
        import pretty_midi
        from music21 import converter

        unit = 60.0 / bpm / 4.0
        pm = pretty_midi.PrettyMIDI(initial_tempo=float(bpm), resolution=480)
        inst = pretty_midi.Instrument(program=0, name="Piano")
        for n in notes:
            inst.notes.append(pretty_midi.Note(
                velocity=max(1, min(127, n.get("vel", 80))),
                pitch=int(n["midi"]),
                start=n["start"] * unit,
                end=(n["start"] + n["dur"]) * unit))
        pm.instruments.append(inst)
        with tempfile.TemporaryDirectory() as td:
            p = pathlib.Path(td) / "k.mid"
            pm.write(str(p))
            k = converter.parse(str(p)).analyze("key")
            return int(k.tonic.pitchClass), k.mode == "minor"
    except Exception:
        return None


def midi_to_abc(midi: int, key_sig: dict, flat=False) -> str:
    """音高 → ABC 音名。flat=True（降号调）时用降号拼法，
    否则 Eb 会被写成 D#、Bb 写成 A#，谱面一看就不是人写的。"""
    pc = midi % 12
    name = (PC_NAME_FLAT if flat else PC_NAME)[pc]
    letter = name[-1]
    if name.startswith(('^', '_')) and key_sig.get(letter):
        name = letter               # 调号里已经带了这个升降，音名写本位
    # 调号里的升降音要写成「本位字母」：F# 大调的 E#（=F）、Ebm 的 Cb（=B）
    # 这类音，以前会被写成 F 加临时升号、或直接写成 B，音高对但谱面不通。
    for _l in key_sig:
        _d = _DEG[_l]
        if (_d + 1) % 12 == pc or (_d - 1) % 12 == pc:
            name = _l
            break
    octave = midi // 12 - 1
    s = name
    if octave >= 5:
        s = s.lower() + "'" * (octave - 5)
    elif octave <= 3:
        s = s + "," * (4 - octave)
    return s


def build_abc(notes, title='未命名', key_name='C', key_sig=None, bpm=100,
              time_sig=(4, 4), flat=False, dyn=True, hands=None, trace=False,
              pedals=None, chords=None, sub=4, tempo_marks=None, hand=None,
              hand_span=0):
    """按制谱规矩出 ABC：钢琴大谱表（高音 + 低音谱号）、两轨小节严格对齐。

    v0.8.0 起改成双声部。以前是单声部，左手那些 A1–G2 的音全挂在同一个高音
    谱号下面，要五六条加线才写得下 —— 音高对，但没有任何制谱师会这么印。
    现在按音高分两只手（边界区跟着上一个音走，避免同一只手来回跳），
    各自单声部化、各自补齐休止，两轨小节数与小节内格数完全一致。

    hand（v0.42.0）：both = 大谱表；right / left = 分谱，只出一条声部
    （右手高音谱号 / 左手低音谱号），力度、踏板、和弦、速度记号照常标。
    左右手判据用 hands.split_hands，和 MusicXML、简谱同一份。

    力度不靠猜：每个小节取起音的平均 velocity 分六档（pp/p/mp/mf/f/ff），
    档位变了才在小节头写一次，不然每小节都印一个符号，比不写更乱。

    trace=True 时连「谱面上第几个音对应 notes 里第几号」一起返回，
    前端点音符改错音就靠这张表定位 —— 靠音高猜会撞上同一小节里的同音反复。
    """
    key_sig = key_sig or {}
    beats, unit = (time_sig or (4, 4))
    beats = max(1, int(beats))
    unit = 8 if int(unit) == 8 else 4
    bar_len = max(sub, int(round(beats * sub * 4.0 / unit)))

    order = sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"]))
    ordered = [notes[i] for i in order]
    if hands is None:
        _hs = HM.split_hands(notes, hand_span=hand_span)   # 按原下标；这里要按 order 取
        hands = [_hs[i] for i in order]

    # 圆滑线：按乐句判据自动标（v0.10.0），不认识的段落就不标，不做满篇弧线
    slur_open, slur_close = slur_sets(notes, order, hands, bar_len)

    # 小节力度：小节内起音的平均力度 → 六档
    DYN = ((30, 'pp'), (45, 'p'), (58, 'mp'), (72, 'mf'), (92, 'f'), (10 ** 6, 'ff'))

    def bucket(v):
        for lim, tag in DYN:
            if v < lim:
                return tag
        return 'ff'

    bar_vel = {}
    for n in ordered:
        bar_vel.setdefault(int(n["start"]) // bar_len, []).append(n.get("vel", 80))
    bar_tag = dict((k, bucket(sum(v) / float(len(v)))) for k, v in bar_vel.items())

    # 踏板：Transkun 给的区间是秒，换算成小节；记在低音谱表下面（Ped. / *）
    pedal_mark = {}
    if pedals:
        unit_s = 60.0 / float(bpm) / 4.0
        downs, ups = set(), set()
        for pd in pedals:
            try:
                downs.add(int(round(float(pd["s"]) / unit_s)) // bar_len)
                ups.add(int(round(float(pd["e"]) / unit_s)) // bar_len)
            except Exception:
                continue
        # 每个「踩下」都标 Ped.，但「松开」只在真的空了整整一小节时才标 * ——
        # 逐小节 Ped. 和 * 交替印，一页能挤八个记号，比不标还乱。
        for b in sorted(downs):
            pedal_mark.setdefault(b, []).append("Ped.")
        for b in sorted(ups):
            if b in downs or (b + 1) in downs:
                continue
            pedal_mark.setdefault(b, []).append("*")

    end_unit = max([int(n["start"]) + int(n["dur"]) for n in ordered], default=0)
    total_bars = max(1, (end_unit + bar_len - 1) // bar_len)
    trail = []

    def token_of(g):
        if len(g["midis"]) == 1:
            tok = midi_to_abc(g["midis"][0], key_sig, flat)
        else:
            tok = "[" + "".join(midi_to_abc(m, key_sig, flat) for m in sorted(g["midis"])) + "]"
            # v0.42.0：同刻和弦跨度超过手型上限 → 标琶音（滚奏），不要求单手硬撑 11 度
            if max(g["midis"]) - min(g["midis"]) > HM.norm_span(hand_span):
                tok = "!arpeggio!" + tok
        if g.get("gr"):                       # 倚音：无时值，写在主音前面
            tok = "{" + "".join(midi_to_abc(m, key_sig, flat) for m in g["gr"]) + "}" + tok
        if g.get("orn"):                      # 颤音 / 波音 / 回音
            tok = ORN_TAG.get(g["orn"], "") + tok
        return tok

    def dstr(d):
        d = int(max(1, d))
        return "" if d == 1 else str(d)

    # 乐句级速度记号（{小节号(0基): 'rit'|'accel'}），render 闭包要用。
    # 走 HTTP 过来时 key 是字符串（JSON 只有字符串键），这里统一成 int，
    # 否则 tmarks.get(2) 永远是 None，谱面上一个记号都不出来。
    tmarks = {}
    for _k, _v in (tempo_marks or {}).items():
        try:
            tmarks[int(_k)] = _v
        except (TypeError, ValueError):
            pass

    def render(hand_id, voice, solo=False):
        """solo=True：分谱单声部 —— 踏板、力度、速度记号都标在这一条上。"""
        grouped, index = [], {}
        for k, n in enumerate(ordered):
            if hands[k] != hand_id:
                continue
            st0 = int(n["start"])
            gr = list(n.get("gr") or [])
            if st0 not in index:
                index[st0] = len(grouped)
                grouped.append({"start": st0, "dur": max(1, int(n["dur"])),
                                "midis": [n["midi"]], "gr": gr, "orn": n.get("orn"),
                                "trip": n.get("trip"), "tpos": n.get("tpos"),
                                "tb": n.get("tb"), "tupl": n.get("tupl"),
                                "idxs": [order[k]]})
            else:
                g = grouped[index[st0]]
                if n["midi"] not in g["midis"]:
                    g["midis"].append(n["midi"])
                g["dur"] = max(g["dur"], int(n["dur"]))
                g["idxs"].append(order[k])
                if n.get("orn") and not g.get("orn"):
                    g["orn"] = n["orn"]
                if n.get("trip") and not g.get("trip"):
                    g["trip"], g["tpos"], g["tb"] = n.get("trip"), n.get("tpos"), n.get("tb")
                for m in gr:
                    if m not in g["gr"]:
                        g["gr"].append(m)
        # 这一轨的单声部化：同一只手同一时刻只能有一个事件
        for i, g in enumerate(grouped):
            if i + 1 < len(grouped):
                g["dur"] = max(1, min(g["dur"], grouped[i + 1]["start"] - g["start"]))
            g["dur"] = min(g["dur"], bar_len * 4)
        for i, g in enumerate(grouped):
            if i == 0 or not g.get("gr"):
                continue
            prev = grouped[i - 1]
            if g["start"] - (prev["start"] + prev["dur"]) == 1:
                prev["dur"] += 1

        out = []
        st = {"cursor": 0, "cur_bar": 0, "bars_line": 0, "last": None, "dyn": None,
              "tok": {}, "ped": set()}

        def close_bars(upto_bar):
            while st["cur_bar"] < upto_bar:
                out.append("|")
                st["cur_bar"] += 1
                # 乐句级速度记号只标在高音轨（voice 1）的句首，否则两行谱各标一次
                _mk = (tmarks or {}).get(st["cur_bar"]) if tmarks else None
                if _mk and voice == 1:
                    out.append('"%s"' % ("accel." if _mk == "accel" else "rit."))
                st["bars_line"] += 1
                st["last"] = ("bar", 0, 0, 0)
                if st["bars_line"] >= 4:
                    out.append("\n")
                    st["bars_line"] = 0

        def ped_prefix(bar_i):
            if (voice != 2 and not solo) or bar_i in st["ped"] or not pedal_mark.get(bar_i):
                return ""
            st["ped"].add(bar_i)
            return "".join('"_%s"' % m for m in pedal_mark[bar_i])

        # 和弦符号：只写在第一轨（高音谱表上方），写两遍会上下各一排在谱面打架
        chord_at = {}
        if chords and (voice == 1 or solo):
            for c in chords:
                chord_at.setdefault(int(c["start"]), c.get("label") or "")

        def chord_prefix(unit):
            if voice != 1 and not solo:
                return ""
            lab = chord_at.get(int(unit))
            if not lab:
                return ""
            return '"%s"' % lab

        def dyn_prefix(bar_i):
            # 力度只写在低音谱表下面：两条轨各写一遍，谱面上就会出现上下两排 p/mf
            if not dyn or (voice != 2 and not solo):
                return ""
            tag = bar_tag.get(bar_i)
            if tag and tag != st["dyn"]:
                st["dyn"] = tag
                return "!" + tag + "!"
            return ""

        def next_tok(bar_i):
            t = st["tok"].get(bar_i, 0)
            st["tok"][bar_i] = t + 1
            return t

        def flush_gap(upto):
            while st["cursor"] < upto:
                close_bars(st["cursor"] // bar_len)
                bar_end = (st["cursor"] // bar_len + 1) * bar_len
                piece = max(1, min(upto, bar_end) - st["cursor"])
                if out and not (st["last"] and st["last"][0] == "gap" and st["last"][2] == st["cursor"]):
                    out.append(" ")
                out.append(chord_prefix(st["cursor"]) + ped_prefix(st["cursor"] // bar_len)
                           + dyn_prefix(st["cursor"] // bar_len)
                           + "z" + dstr(piece))
                next_tok(st["cursor"] // bar_len)
                st["cursor"] += piece
                st["last"] = ("gap", st["cursor"] - piece, st["cursor"], piece)

        # 三连音：同一拍的三分音收成一组，写成 (3:2:2，三个音各按八分书写，
        # 实际的 2/3 缩放交给 ABC —— 一拍正好落回 4 个十六分格，小节不会被撑长。
        trip_at = {}
        for _gi, _g in enumerate(grouped):
            if _g.get("trip") and _g.get("tb") is not None:
                trip_at.setdefault(int(_g["tb"]), {})[int(_g.get("tpos") or 0)] = _gi
        trip_done = set()

        # 五连音 / 七连音：同一拍的 n 个音写成 (n:4:n，每个音按十六分书写（sub//4 格），
        # abcjs 按 4/n 缩放，n 个正好把一拍（sub 格）占满。7 先查，5 后查，互斥。
        tupl_at = {}
        for _gi, _g in enumerate(grouped):
            if _g.get("tupl") and _g.get("tb") is not None:
                tupl_at.setdefault((int(_g["tb"]), int(_g["tupl"])), {})[
                    int(_g.get("tpos") or 0)] = _gi
        tupl_done = set()

        gi = 0
        while gi < len(grouped):
            g = grouped[gi]
            tb = int(g["tb"]) if g.get("tb") is not None else None
            # ---- 五连音 / 七连音 ----
            handled = False
            if tb is not None and g.get("tupl"):
                for _n in (7, 5):
                    key = (tb, _n)
                    mem = tupl_at.get(key)
                    if not mem or key in tupl_done:
                        continue
                    if set(mem) != set(range(_n)):
                        continue
                    vs = sorted(mem.values())
                    if vs != list(range(vs[0], vs[-1] + 1)):
                        continue
                    tupl_done.add(key)
                    s0 = tb
                    if s0 > st["cursor"]:
                        flush_gap(s0)
                        st["cursor"] = s0
                    close_bars(s0 // bar_len)
                    if out:
                        out.append(" ")
                    out.append("(%d:4:%d" % (_n, _n))
                    for t in range(_n):
                        gg = grouped[mem[t]]
                        pref = ((chord_prefix(s0) + ped_prefix(s0 // bar_len)
                                 + dyn_prefix(s0 // bar_len)) if t == 0 else "")
                        sl_o = "(" if any(x in slur_open for x in gg["idxs"]) else ""
                        sl_c = ")" if any(x in slur_close for x in gg["idxs"]) else ""
                        out.append(" " + pref + sl_o + token_of(gg) + str(max(1, sub // 4)) + sl_c)
                        if trace:
                            trail.append({"v": voice, "b": s0 // bar_len,
                                          "t": next_tok(s0 // bar_len),
                                          "n": list(gg["idxs"]), "c": 0})
                        else:
                            next_tok(s0 // bar_len)
                    st["last"] = ("note", s0, s0 + sub, sub)
                    st["cursor"] = max(st["cursor"], s0 + sub)
                    gi = vs[-1] + 1
                    handled = True
                    break
            if handled:
                continue
            mem = trip_at.get(tb) if tb is not None else None
            contig = (mem and set(mem) == {0, 1, 2}
                      and sorted(mem.values()) == list(range(min(mem.values()),
                                                             max(mem.values()) + 1)))
            if contig and tb not in trip_done:
                trip_done.add(tb)
                s0 = tb
                if s0 > st["cursor"]:
                    flush_gap(s0)
                    st["cursor"] = s0
                close_bars(s0 // bar_len)
                if out:
                    out.append(" ")
                out.append("(3:2:2")
                for t in (0, 1, 2):
                    gg = grouped[mem[t]]
                    pref = ((chord_prefix(s0) + ped_prefix(s0 // bar_len)
                             + dyn_prefix(s0 // bar_len)) if t == 0 else "")
                    # 圆滑线照常开闭：三连音里的音也可能是乐句的头或尾，
                    # 漏掉就会出现只有 ( 没有 ) 的半截弧，ABC 直接报错
                    sl_o = "(" if any(x in slur_open for x in gg["idxs"]) else ""
                    sl_c = ")" if any(x in slur_close for x in gg["idxs"]) else ""
                    out.append(" " + pref + sl_o + token_of(gg) + str(sub // 2) + sl_c)
                    if trace:
                        trail.append({"v": voice, "b": s0 // bar_len,
                                      "t": next_tok(s0 // bar_len),
                                      "n": list(gg["idxs"]), "c": 0})
                    else:
                        next_tok(s0 // bar_len)
                st["last"] = ("note", s0, s0 + sub, sub)
                st["cursor"] = max(st["cursor"], s0 + sub)
                gi = max(mem.values()) + 1
                continue
            s0, en = g["start"], g["start"] + g["dur"]
            if s0 > st["cursor"]:
                flush_gap(s0)
                st["cursor"] = s0
            tok = token_of(g)
            first = True
            while s0 < en:
                close_bars(s0 // bar_len)
                bar_end = (s0 // bar_len + 1) * bar_len
                piece = max(1, min(en, bar_end) - s0)
                tie = s0 + piece < en
                # 符杠规则按格数写：同一拍内、且两头都不长过八分（sub/2 格）才连杠
                beam = (st["last"] is not None and st["last"][0] == "note"
                        and st["last"][2] == s0 and st["last"][1] // sub == s0 // sub
                        and st["last"][3] <= sub // 2 and piece <= sub // 2)
                if out and not beam:
                    out.append(" ")
                sl_open = "(" if (first and any(x in slur_open for x in g["idxs"])) else ""
                sl_close = ")" if ((not tie) and any(x in slur_close for x in g["idxs"])) else ""
                out.append(chord_prefix(s0) + ped_prefix(s0 // bar_len)
                           + dyn_prefix(s0 // bar_len) + sl_open + tok
                           + dstr(piece) + ("-" if tie else "") + sl_close)
                if trace:
                    trail.append({"v": voice, "b": s0 // bar_len,
                                  "t": next_tok(s0 // bar_len), "n": list(g["idxs"]),
                                  "c": 0 if first else 1})
                else:
                    next_tok(s0 // bar_len)
                st["last"] = ("note", s0, s0 + piece, piece)
                st["cursor"] = max(st["cursor"], en)
                s0 += piece
                first = False
            gi += 1

        # 两轨都必须收在同一个终点：空格补到全曲最后一小节的末尾
        flush_gap(total_bars * bar_len)
        return "".join(out)

    if unit == 8:
        q = "Q:3/8=" + str(int(round(bpm * 1.5)))
    else:
        q = "Q:1/4=" + str(int(round(bpm)))
    hm = (hand or "").strip().lower()
    if hm not in ("both", "right", "left"):
        hm = "both"
    if hm == "both":
        head = ["X:1", "T:" + title, "M:%d/%d" % (beats, unit), "L:1/%d" % (4 * sub), q, "K:" + key_name,
                "%%score {1 2}", "V:1 clef=treble", "V:2 clef=bass"]
        body = ["V:1", render(1, 1), "V:2", render(2, 2)]
    else:
        suf = "右手分谱" if hm == "right" else "左手分谱"
        tt = ((title or "").strip() + " · " + suf) if (title or "").strip() else suf
        head = ["X:1", "T:" + tt, "M:%d/%d" % (beats, unit), "L:1/%d" % (4 * sub), q,
                "K:" + key_name, "V:1 clef=" + ("treble" if hm == "right" else "bass")]
        # 分谱只有一个声部，voice 传 1（和弦/速度记号挂在它上面），solo 让力度踏板也跟着出
        body = ["V:1", render(1 if hm == "right" else 2, 1, solo=True)]
    abc = "\n".join(head + body)
    if trace:
        return abc, {"bars": total_bars, "barLen": bar_len, "tokens": trail}
    return abc


# ============================================================
# 转录主流程
# ============================================================
def estimate_bpm(raw) -> int:
    """
    网格拟合反推速度：找让所有音符起点/时长最接近十六分音符整数倍的那个 BPM。
    """
    if not raw:
        return 100
    best_err, best_bpm = 1e18, 100
    for bpm in range(70, 181):
        unit = 60.0 / bpm / 4.0
        err = 0.0
        for r in raw:
            err += abs(r["s"] / unit - round(r["s"] / unit))
            d = (r["e"] - r["s"]) / unit
            err += abs(d - max(1, round(d)))
        err += abs(bpm - 102) * 0.04 * len(raw)   # 轻微偏向中速，压住 70/140 的八度歧义
        if err < best_err:
            best_err, best_bpm = err, bpm
    return best_bpm


def clean_raw(raw):
    """只剔除物理上不可能的越界音（合成器/噪声误判）。
    早期版本还过滤了「太短」「太轻」的音，那是拿合成音频调的，
    在真实钢琴录音上会误杀大量真音——用参考 MIDI 一比，召回率直接掉 6 个点。"""
    out = [r for r in raw if 21 <= r["midi"] <= 108 and r["e"] - r["s"] >= 0.015]
    return out


def split_sections(raw, gap=1.0):
    """按长休止切段。长曲子里速度会飘，分段各自跟速比整曲一个 BPM 稳得多。"""
    if not raw:
        return []
    secs, cur = [], [raw[0]]
    for r in raw[1:]:
        if r["s"] - cur[-1]["s"] > gap:
            secs.append(cur)
            cur = [r]
        else:
            cur.append(r)
    secs.append(cur)
    return secs


def onset_clusters(sec, unit):
    """起点相近的音并成一个起音簇（和弦落在同一簇）。"""
    cl = []
    for r in sorted(sec, key=lambda x: x["s"]):
        if cl and (r["s"] - cl[-1]["t"]) < unit * 0.45:
            cl[-1]["notes"].append(r)
        else:
            cl.append({"t": r["s"], "notes": [r]})
    return cl


def estimate_bpm_ioi(sec):
    """用起音间隔中位数反推速度：假定最常见的间隔是十六分音符。"""
    ts = sorted(r["s"] for r in sec)
    c = []
    for t in ts:
        if not c or t - c[-1] > 0.04:
            c.append(t)
    if len(c) < 12:
        return None, 1.0
    iois = [c[i + 1] - c[i] for i in range(len(c) - 1)]
    iois = [x for x in iois if 0.045 <= x <= 1.2]
    if len(iois) < 8:
        return None, 1.0
    m = sorted(iois)[len(iois) // 2]
    bpm = 60.0 / (4.0 * m)
    while bpm < 60:
        bpm *= 2
    while bpm > 200:
        bpm /= 2
    unit = 60.0 / bpm / 4.0
    t0 = c[0]
    res = [abs((t - t0) / unit - round((t - t0) / unit)) for t in c[:3000]]
    return bpm, sum(res) / len(res)


def quantize_abs(sec, bpm, offset=0):
    """绝对时间锚定量化：每句以句首为零点取整到十六分格，误差不会累积。"""
    unit = 60.0 / bpm / 4.0
    cl = onset_clusters(sec, unit)
    if not cl:
        return [], offset
    t0 = cl[0]["t"]
    us = [max(0, int(round((c["t"] - t0) / unit))) for c in cl]
    for i in range(1, len(us)):          # 强制单调，防止取整后倒退
        if us[i] <= us[i - 1]:
            us[i] = us[i - 1] + 1

    notes, seen = [], set()
    for i, c in enumerate(cl):
        u = us[i] + offset
        nxt = (us[i + 1] + offset) if i + 1 < len(us) else None
        for r in c["notes"]:
            d = max(1, int(round((r["e"] - r["s"]) / unit)))
            if nxt is not None:
                d = min(d, max(1, nxt - u))
            k = (u, r["midi"])
            if k in seen:
                continue
            seen.add(k)
            notes.append({"start": u, "dur": d, "midi": r["midi"],
                          "vel": r.get("vel", 80)})
    return notes, us[-1] + offset + 1


def quantize_track(raw, block=8.0, default_bpm=110.0):
    """按 8 秒小块跟速量化，每块都用真实时间重新锚定。
    长曲里速度会漂，锚定一次跑到底必然越走越偏；分块重新锚定能把
    漂移限制在一小块之内，块内用本块估的速度，块间用实际起音时间对齐。"""
    if not raw:
        return [], default_bpm

    notes = []
    cursor = 0                      # 已用掉的十六分单位
    last_t = raw[0]["s"]
    bpms = []
    i, n = 0, len(raw)

    # 整曲先定一个基准速度，块内只允许 ±6% 的浮动：
    # 小块的间隔中位数很容易被装饰音带偏，浮动大了会整体压拍。
    g_bpm, g_res = estimate_bpm_ioi(raw)
    if g_bpm is None or g_res > 0.45:
        g_bpm = default_bpm
    g_bpm = max(60.0, min(200.0, g_bpm))

    while i < n:
        t_end = raw[i]["s"] + block
        j = i
        while j < n and raw[j]["s"] < t_end:
            j += 1
        blk = raw[i:j]
        i = j

        bpm, res = estimate_bpm_ioi(blk) if len(blk) >= 6 else (None, 1.0)
        if bpm is None or res > 0.33:
            bpm = g_bpm
        bpm = max(0.94 * g_bpm, min(1.06 * g_bpm, bpm))
        bpm = max(60.0, min(200.0, bpm))
        bpms.append(bpm)
        unit = 60.0 / bpm / 4.0

        cl = onset_clusters(blk, unit)
        if not cl:
            continue
        # 原点用上一块最后一个音，块内相对取整 → 漂移不跨块累积
        base_u = cursor if notes else 0
        us = [max(0, int(round((c["t"] - last_t) / unit))) for c in cl]
        for k in range(1, len(us)):
            if us[k] <= us[k - 1]:
                us[k] = us[k - 1] + 1
        if notes and us[0] < 1:
            us[0] = 1
        us = [u + base_u for u in us]

        seen = set()
        for k, c in enumerate(cl):
            u = us[k]
            nxt = us[k + 1] if k + 1 < len(us) else None
            for r in c["notes"]:
                d = max(1, int(round((r["e"] - r["s"]) / unit)))
                if nxt is not None:
                    d = min(d, max(1, nxt - u))
                key = (u, r["midi"])
                if key in seen:
                    continue
                seen.add(key)
                notes.append({"start": u, "dur": d, "midi": r["midi"],
                              "vel": r.get("vel", 80)})

        cursor = max(u for u in us)
        last_t = max(cl, key=lambda c: c["t"])["t"]

    bpms.sort()
    return notes, (bpms[len(bpms) // 2] if bpms else default_bpm)


def quantize_sections(raw, default_bpm=110):
    """对外接口：整曲跟速量化 + 一张粗粒度速度表（给前端展示用）。"""
    notes, bpm = quantize_track(raw, block=8.0, default_bpm=default_bpm)
    if not notes:
        return [], [], default_bpm

    tempo_map = []
    if raw:
        t0 = raw[0]["s"]
        unit_global = 60.0 / bpm / 4.0
        t = t0
        while t < raw[-1]["s"] + 30.0:
            seg = [r for r in raw if t <= r["s"] < t + 30.0]
            if len(seg) >= 6:
                b, _ = estimate_bpm_ioi(seg)
                if b:
                    while b < 0.75 * bpm:      # 小块容易判成一半速度，纠正回来
                        b *= 2
                    while b > 1.45 * bpm:
                        b /= 2
                    tempo_map.append({
                        "start": int(round((t - t0) / unit_global / 16.0) * 16),
                        "bpm": int(round(b))})
            t += 30.0
    return notes, tempo_map, bpm


def build_musicxml(notes, bpm, path_stem: pathlib.Path, pedals=None, two_staff=True, fifths=0,
                   time_sig=(4, 4), grid_times=None, title='', flat=False, legacy=False,
                   chords=None, sub=4, tempo_marks=None, hand=None, hand_span=0,
                   hands=None):
    """音符数组 → 钢琴大谱表 MusicXML。

    v0.11.0 起直接用 xml_gen 按十六分格自己排时间，不再走 MIDI → music21。
    旧链路（legacy=True）留着做对照：它会把同一声部里同时发声的音写成串行，
    小节时值虚长、整曲时间轴比真实演奏长 36%，跟播定位跟着系统性偏快。

    hand（v0.42.0）：both / right / left —— 分谱只出单手单谱表（右手高音谱号 /
    左手低音谱号），Verovio 专业谱面与 MusicXML 导出跟着一起变。
    """
    if not legacy:
        try:
            import xml_gen
            return xml_gen.build_score_xml(notes, time_sig=time_sig, fifths=fifths,
                                           bpm=bpm, pedals=pedals or [],
                                           grid_times=grid_times, title=title,
                                           flat=flat, chords=chords, sub=sub,
                                           tempo_marks=tempo_marks, hand=hand,
                                           hand_span=hand_span, hands=hands)
        except Exception:
            traceback.print_exc()

    import pretty_midi
    from music21 import converter

    unit = 60.0 / bpm / 4.0
    pm = pretty_midi.PrettyMIDI(initial_tempo=float(bpm), resolution=480)
    inst = pretty_midi.Instrument(program=0, name="Piano")
    for n in notes:
        inst.notes.append(pretty_midi.Note(
            velocity=max(1, min(127, n.get("vel", 80))),
            pitch=int(n["midi"]),
            start=n["start"] * unit,
            end=(n["start"] + n["dur"]) * unit,
        ))
    pm.instruments.append(inst)
    mid = path_stem.with_suffix(".mid")
    xml = path_stem.with_suffix(".musicxml")
    pm.write(str(mid))
    score = converter.parse(str(mid))
    score.write("musicxml", fp=str(xml))
    text = xml.read_text(encoding="utf-8", errors="ignore")
    mid.unlink(missing_ok=True)
    xml.unlink(missing_ok=True)

    if two_staff:
        try:
            upb = max(1, int(round(int(time_sig[0]) * 16.0 / max(1, int(time_sig[1])))))
            text = to_grand_staff(text, notes, pedals or [], bpm, fifths=fifths, upb=upb)
        except Exception:
            traceback.print_exc()
    return text


def hand_of(midi, prev=None):
    """分左右手（v0.42.0 起实现在 hands.py，全站唯一一份）。"""
    return HM.hand_of(midi, prev)




_NAME2PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}


def xml_midi_of(block):
    """从 <note> 块里还原 MIDI 音高。"""
    import re
    m = re.search(r"<step>([A-G])</step>", block)
    if not m:
        return None
    pc = _NAME2PC[m.group(1)]
    a = re.search(r"<alter>(-?\d+)</alter>", block)
    if a:
        pc += int(a.group(1))
    o = re.search(r"<octave>(\d+)</octave>", block)
    if not o:
        return None
    return (int(o.group(1)) + 1) * 12 + pc


def xml_note_index(xml_text):
    """扫一遍 MusicXML，给出 {note 块在文中的起始偏移: (十六分格起点, MIDI)}。

    连奏链是在「音符数组」上算的，而 <note> 块的书写顺序可能和时值顺序不同
    （music21 会按声部/和弦重排），所以不能靠「同一音高第几次出现」对照 ——
    那样会出现「slur 1 无法结束」的错配。这里自己累加小节内位置 + 处理
    <chord/> / <backup> / <forward>，得到每个块真正的起点。
    """
    import re
    out = {}
    div = 1
    mbase = 0.0          # 已过小节的累计长度（十六分格），否则每小节都会从 0 重算
    for mm in re.finditer(r"<measure\b[^>]*>(.*?)</measure>", xml_text, re.S):
        body = mm.group(1)
        base = mm.start(1)
        pos = 0
        prev = 0
        pmax = 0
        for tok in re.finditer(
                r"<divisions>(\d+)</divisions>"
                r"|<backup>.*?<duration>(\d+)</duration>.*?</backup>"
                r"|<forward>.*?<duration>(\d+)</duration>.*?</forward>"
                r"|<note\b.*?</note>", body, re.S):
            if tok.group(1):
                div = max(1, int(tok.group(1)))
                continue
            if tok.group(2):
                pos -= int(tok.group(2))
                continue
            if tok.group(3):
                pos += int(tok.group(3))
                continue
            blk = tok.group(0)
            if "<grace" in blk:
                continue
            dm = re.search(r"<duration>(\d+)</duration>", blk)
            dur = int(dm.group(1)) if dm else 0
            chord = "<chord" in blk
            onset = prev if chord else pos
            mi = xml_midi_of(blk)
            if mi is not None:
                out[base + tok.start()] = (mbase + onset * 4.0 / div, mi)
            prev = onset
            if not chord:
                pos += dur
                if pos > pmax:
                    pmax = pos
        mbase += pmax * 4.0 / div
    return out


def slur_tags_from_xml(xml_text, split=58, max_gap=6, max_step=5, max_len=8, min_len=3):
    """直接从 MusicXML 自身的音符序列算圆滑线，返回 {note 块偏移: [<slur/>...]}。

    为什么不在「音符数组」上算完再对照：MusicXML 里同一音高会出现多次，
    music21 还会按声部/延音拆分重排，靠音高+次数对照必然错配（Verovio 会报
    slur 无法结束）。这里用文件自己的顺序，开闭天然成对。
    """
    idx = xml_note_index(xml_text)
    items = []
    for off, (st, mi) in idx.items():
        blk = None
        items.append([st, mi, off])
    items.sort(key=lambda x: (x[0], x[1], x[2]))
    # 同一起点视为和弦，整体跳过（和弦不参与连奏，避免满篇弧线）
    seq, i, n = [], 0, len(items)
    while i < n:
        j = i
        while j + 1 < n and abs(items[j + 1][0] - items[i][0]) < 0.6:
            j += 1
        if j == i:
            seq.append(items[i])
        i = j + 1
    hands = [1 if it[1] >= split else 0 for it in seq]
    tags = {}
    k, N = 0, len(seq)
    while k < N:
        run = [k]
        while len(run) < max_len and run[-1] + 1 < N:
            a, b = seq[run[-1]], seq[run[-1] + 1]
            if hands[run[-1]] != hands[run[-1] + 1]:
                break
            if b[0] - a[0] > max_gap or abs(b[1] - a[1]) > max_step:
                break
            run.append(run[-1] + 1)
        if len(run) >= min_len:
            tags.setdefault(seq[run[0]][2], []).append('<slur type="start" number="1"/>')
            tags.setdefault(seq[run[-1]][2], []).append('<slur type="stop" number="1"/>')
            k = run[-1] + 1
        else:
            k += 1
    return tags

def hands_of(notes, hand_span=0):
    """按时间顺序给每个音定左右手（和 build_abc / 简谱 / MusicXML 同一份 hands.split_hands）。"""
    order = sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"]))
    return order, HM.split_hands(notes, hand_span=hand_span)


def legato_chains(notes, order, hands, bar_len, max_gap=6, max_step=5, max_len=8, min_len=3):
    """从「同一只手、音高相近、时值相接」的走向里推圆滑线（phrase slur）。

    为什么不给每个相邻音都画弧：量化 + 单声部化之后相邻音几乎全连，
    那样满篇弧线，比不画更难读（v0.8.0 的结论）。这里的判据是
      · 相邻两音起点间隔 ≤ max_gap 个十六分格（约 0.6 s）
      · 音高跨度 ≤ max_step 个半音（级进或小跳，大跳换弓）
      · 一条链 3–8 个音，最多跨一条小节线
      · 和弦不参与（同一时刻多个音，画弧会穿过符头）
    够得上这几条的一段，就是一个乐句，画一条弧不会错。
    """
    chains = []
    for h in (1, 2):
        seq = [(i, notes[i]) for i in order if hands[i] == h]
        seq.sort(key=lambda t: (t[1]["start"], t[1]["midi"]))
        starts = [t[1]["start"] for t in seq]
        i = 0
        while i < len(seq) - 1:
            cur_idx, cur = seq[i]
            # 和弦（同一起点有别的音）直接跳过，链从单音起
            chord = False
            for j in range(max(0, i - 3), min(len(seq), i + 4)):
                if j != i and abs(seq[j][1]["start"] - cur["start"]) < 1:
                    chord = True
                    break
            if chord:
                i += 1
                continue
            # 三连音本身已经有一条连音符括号，再叠圆滑线会画成两层弧
            if cur.get("trip"):
                i += 1
                continue
            chain = [seq[i]]
            j = i + 1
            while j < len(seq) and len(chain) < max_len:
                a = chain[-1][1]
                b = seq[j][1]
                if b.get("trip"):
                    break
                if b["start"] <= a["start"]:
                    break
                if b["start"] - a["start"] > max_gap:
                    break
                if abs(b["midi"] - a["midi"]) > max_step:
                    break
                if b["start"] // bar_len > chain[0][1]["start"] // bar_len + 1:
                    break
                chain.append(seq[j])
                j += 1
            if len(chain) >= min_len:
                chains.append([t[0] for t in chain])
                i = j
            else:
                i += 1
    return chains


def slur_sets(notes, order, hands, bar_len):
    """把连奏链换成「这几号音符开头画 ( 」「那几号收 )」两个集合。"""
    opens, closes = set(), set()
    for ch in legato_chains(notes, order, hands, bar_len):
        opens.add(ch[0])
        closes.add(ch[-1])
    return opens, closes


def fix_metronome(xml_text, bpm=None):
    """把 <metronome> 换成 "♩ = 148" 的文字记号。

    Verovio 渲染 <metronome> 时符头字形会掉成方框，用 Bravura 的四分音符字符
    （U+1D15F）写进 <words> 反而稳定，MuseScore 也认。
    """
    import re

    def rep(m):
        blk = m.group(0)
        pm = re.search(r"<per-minute>([\d.]+)</per-minute>", blk)
        v = pm.group(1) if pm else (str(int(bpm)) if bpm else "")
        if not v:
            return ""
        v = ("%.0f" % float(v))
        return ('<direction-type><words font-weight="bold">&#119135; = %s</words></direction-type>' % v)

    return re.sub(r"<direction-type>\s*<metronome[^>]*>.*?</metronome>\s*</direction-type>",
                  rep, xml_text, flags=re.S)

def to_grand_staff(xml_text, notes, pedals, bpm, split=58, fifths=None, upb=16):
    """把单谱表 MusicXML 改成钢琴大谱表，并写入踏板记号。

    MusicXML 允许一个 part 有两行谱：<staves>2</staves> 加每个 note 的 <staff>。
    这里按音高逐个贴 staff，再把第一个 <attributes> 里的单谱号换成两个带 number 的谱号。
    """
    import re

    # 1) 每个音分配 staff（和 notes 顺序一致：music21 按 pitch 排序输出，改用音高查表）
    staff_of = {}
    prev = None
    for n in sorted(notes, key=lambda x: (x["start"], x["midi"])):
        s = hand_of(n["midi"], prev)
        staff_of.setdefault(n["midi"], s)
        prev = s

    # 1.4) 圆滑线：直接从 MusicXML 自身序列生成，开闭天然成对
    slur_at = slur_tags_from_xml(xml_text, split=split) if xml_text else {}

    # 1.5) 装饰音：MusicXML 用 <ornaments>
    orn_plan, _cnt = {}, {}
    for n in sorted(notes, key=lambda x: (x["start"], x["midi"])):
        k = _cnt.get(n["midi"], 0)
        _cnt[n["midi"]] = k + 1
        if n.get("orn"):
            orn_plan[(n["midi"], k)] = n["orn"]

    # 2) 逐音插入 <staff>
    note_re = re.compile(r"<note\b.*?</note>", re.S)
    orn_seen = {}

    def midi_of(block):
        m = re.search(r"<step>([A-G])</step>", block)
        if not m:
            return None
        pc = _NAME2PC[m.group(1)]
        a = re.search(r"<alter>(-?\d+)</alter>", block)
        if a:
            pc += int(a.group(1))
        o = re.search(r"<octave>(\d+)</octave>", block)
        if not o:
            return None
        return (int(o.group(1)) + 1) * 12 + pc

    def add_staff(block):
        midi = midi_of(block)
        if midi is None:
            return block
        s = staff_of.get(midi, 1 if midi >= split else 2)
        tag = "<staff>%d</staff>" % s
        if "<staff>" in block:
            return block
        for anchor in ("<beam", "<notations", "<lyric", "<play"):
            i = block.find(anchor)
            if i > 0:
                return block[:i] + tag + block[i:]
        return block.replace("</note>", tag + "</note>")

    # 3) 第一个 attributes：加 <staves>2</staves>，单谱号换成双谱号
    def fix_attrs(m):
        blk = m.group(0)
        if "<staves>" in blk:
            return blk
        if fifths is not None and "<key>" not in blk:
            blk = re.sub(r"(</divisions>)",
                         r"\1<key><fifths>%d</fifths></key>" % int(fifths), blk, count=1)
        blk = blk.replace("</attributes>", "<staves>2</staves></attributes>")
        blk = re.sub(r"<clef>.*?</clef>", "", blk, flags=re.S)
        clefs = ('<clef number="1"><sign>G</sign><line>2</line></clef>'
                 '<clef number="2"><sign>F</sign><line>4</line></clef>')
        return blk.replace("<staves>2</staves>", "<staves>2</staves>" + clefs)

    ORN_XML = {"trill": "trill-mark", "umordent": "inverted-mordent",
               "mordent": "mordent", "turn": "turn"}

    def add_note(block, slur_tags=None):
        block = add_staff(block)
        midi = midi_of(block)
        if midi is None:
            return block
        k = orn_seen.get(midi, 0)
        orn_seen[midi] = k + 1
        # 圆滑线要排在 <ornaments> 前面（MusicXML 的 notations 子元素有顺序要求）
        sl = list(slur_tags or [])
        if sl:
            frag0 = "".join(sl)
            if "<notations" in block:
                block = re.sub(r"<notations([^>]*)>", lambda m: "<notations%s>%s" % (m.group(1), frag0),
                               block, count=1)
            else:
                block = block.replace("</note>", "<notations>%s</notations></note>" % frag0)
        tag = ORN_XML.get(orn_plan.get((midi, k)))
        if not tag or "<ornaments>" in block:
            return block
        frag = "<ornaments><%s/></ornaments>" % tag
        if "<notations" in block:
            return re.sub(r"<notations([^>]*)>", lambda m: "<notations%s>%s" % (m.group(1), frag),
                          block, count=1)
        return block.replace("</note>", "<notations>%s</notations></note>" % frag)

    # 先动 <note>（slur 的偏移是按原文算的），再改 <attributes>
    out = note_re.sub(lambda m: add_note(m.group(0), slur_at.get(m.start())), xml_text)
    out = re.sub(r"<attributes>.*?</attributes>", fix_attrs, out, count=1, flags=re.S)

    # 4) 踏板：按时间找到所在小节，在该小节开头插入 direction（精度到小节，够看）
    if pedals:
        out = insert_pedals(out, pedals, bpm, upb=upb)
    # 4.5) 速度记号换成文字版四分音符，避免 Verovio 把符头画成方框
    out = fix_metronome(out, bpm)
    # 5) 力度：按小节平均力度插 p/mp/mf/f，和简谱同一套阈值
    try:
        out = insert_dynamics(out, notes, bpm, upb=upb)
    except Exception:
        traceback.print_exc()
    return dedupe_tempo(out)


def dedupe_tempo(xml_text):
    """music21 会把同一速度记号写进两条谱表，谱面上就出现两个「♩=162」。
    只留第一个，其余删掉。"""
    import re
    pat = re.compile(r"<direction\b[^>]*>\s*<direction-type>\s*<metronome\b.*?</direction>\s*",
                     re.S)
    seen = [0]

    def repl(m):
        seen[0] += 1
        return m.group(0) if seen[0] == 1 else ""
    return pat.sub(repl, xml_text)


def _insert_in_measure(xml_text, bar_marks):
    """bar_marks: {小节号: xml片段}。插在 <attributes> 之后（没 attributes 就插在小节开头），
    这样 MusicXML 的元素顺序仍然合法。"""
    import re

    parts = re.split(r"(<measure\b[^>]*>)", xml_text)
    rebuilt = []
    bar = -1
    for i, chunk in enumerate(parts):
        if chunk.startswith("<measure"):
            bar += 1
            marks = bar_marks.get(bar, "")
            if marks:
                nxt = parts[i + 1] if i + 1 < len(parts) else ""
                k = nxt.find("</attributes>")
                if k >= 0:
                    k += len("</attributes>")
                    parts[i + 1] = nxt[:k] + marks + nxt[k:]
                else:
                    chunk = chunk + marks
        rebuilt.append(chunk)
    return "".join(rebuilt)


def insert_pedals(xml_text, pedals, bpm, upb=16):
    """把踏板区间换算成小节号，在对应小节起始插入 <direction><pedal>。
    只做「按下 / 松开」两种记号，按小节对齐（谱面够用，也免得把 XML 切碎）。
    upb = 每小节十六分单位数（4/4 是 16，3/4 是 12）。"""
    unit = 60.0 / bpm / 4.0
    n_bars = max(1, xml_text.count("<measure"))
    downs = {min(n_bars - 1, max(0, int(round(p["s"] / unit / upb)))) for p in pedals}
    ups = {min(n_bars - 1, max(0, int(round(p["e"] / unit / upb)))) for p in pedals}

    def ped_dir(kind):
        return ('<direction placement="below"><direction-type>'
                '<pedal type="%s"/></direction-type><staff>2</staff>'
                '</direction>' % kind)

    marks = {}
    down_now = False
    for bar in range(n_bars):
        s = ""
        if bar in downs and not down_now:
            s += ped_dir("start")
            down_now = True
        elif bar in ups and down_now:
            s += ped_dir("stop")
            down_now = False
        if s:
            marks[bar] = marks.get(bar, "") + s
    out = _insert_in_measure(xml_text, marks)
    if down_now:                      # 结尾还踩着，补一个松开
        out = out.replace("</part>", ped_dir("stop") + "</part>", 1)
    return out


def insert_dynamics(xml_text, notes, bpm, upb=16, two_staff=True):
    """按小节平均力度插 p/mp/mf/f，力度变化处才标 —— 和简谱用的是同一套阈值。"""
    unit = 60.0 / bpm / 4.0
    n_bars = max(1, xml_text.count("<measure"))
    acc = {}
    for n in notes:
        bar = int(n["start"] // upb)
        if 0 <= bar < n_bars:
            acc.setdefault(bar, []).append(n.get("vel", 80))

    def lvl(v):
        return "f" if v >= 100 else "mf" if v >= 80 else "mp" if v >= 62 else "p"

    marks, state = {}, ""
    for bar in range(n_bars):
        vs = acc.get(bar)
        if not vs:
            continue
        cur = lvl(sum(vs) / len(vs))
        if cur != state:
            marks[bar] = ('<direction placement="below"><direction-type><dynamics>'
                          '<%s/></dynamics></direction-type><staff>%d</staff></direction>'
                          % (cur, 1 if two_staff else 1))
            state = cur
    return _insert_in_measure(xml_text, marks) if marks else xml_text


def refine_onsets(raw, wav_path: pathlib.Path, win=0.06, hop=128):
    """把每个起音吸附到音频真实起音峰上。只改起点，时值随起点一起平移。"""
    import numpy as np, soundfile as sf, librosa

    y, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    y = y.mean(axis=1)
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    if env.size < 8:
        return raw
    env = env / (env.max() or 1.0)
    sec_per_frame = hop / sr
    half = int(win / sec_per_frame)
    out = []
    for r in raw:
        f = int(round(r["s"] / sec_per_frame))
        a, b = max(0, f - half), min(env.size, f + half + 1)
        if b - a < 3:
            out.append(r)
            continue
        seg = env[a:b]
        # 距离惩罚：宁可留在近处的弱峰，也不要跳到远处的强峰
        idx = np.arange(seg.size)
        score = seg - 2.2 * np.abs(idx - (f - a)) / max(1, half)
        k = int(np.argmax(score))
        if seg[k] < 0.05:
            out.append(r)
            continue
        t_new = (a + k) * sec_per_frame
        shift = t_new - r["s"]
        out.append({"s": t_new, "e": r["e"] + shift,
                    "midi": r["midi"], "vel": r.get("vel", 80)})
    out.sort(key=lambda x: (x["s"], x["midi"]))
    return out


UVR_MANIFEST_URL = ("https://raw.githubusercontent.com/TRvlvr/application_data/"
                    "main/filelists/download_checks.json")
UVR_MIRROR = "https://ghfast.top/"


def _ensure_uvr_manifest(models: pathlib.Path) -> None:
    """audio-separator 的 load_model() 每次都要先取一份模型清单 json，
    而它在 raw.githubusercontent.com 上——国内经常直接握手超时 300 秒，
    表现出来就是「点了分离，进程卡住十几分钟然后没了」。
    清单文件只要存在，库就跳过网络请求，所以这里负责把清单补齐。
    顺序：已有 → 镜像 → 直连；两次都失败就抛清楚的中文错误，不干等 5 分钟。"""
    manifest = models / "download_checks.json"
    if manifest.is_file() and manifest.stat().st_size > 1024:
        return
    for url in (UVR_MIRROR + UVR_MANIFEST_URL, UVR_MANIFEST_URL):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                data = r.read()
            json.loads(data.decode("utf-8"))          # 先确认是完整 json 再落盘
            manifest.write_bytes(data)
            LOG.info("已补齐 UVR 模型清单 %d 字节（来源 %s）", len(data), url.split("/")[2])
            return
        except Exception as e:
            LOG.warning("UVR 清单获取失败 %s: %s", url.split("/")[2], e)
    raise RuntimeError("拿不到 UVR 模型清单（download_checks.json），"
                       "人声分离无法启动；请检查网络或手动把清单放到 "
                       f"{manifest}")


def _run_sep_worker(mode, wav_path: pathlib.Path, outdir: pathlib.Path, cancel=None):
    """v0.42.0：分离放到子进程（sep_worker.py），取消时直接 kill —— Demucs / UVR 的
    一次性长调用在线程里断不了，以前取消要等分离整首跑完（几分钟）。"""
    worker = BASE_DIR / "sep_worker.py"
    if not worker.exists():
        raise RuntimeError("缺少 sep_worker.py，声部分离不可用")
    outdir = pathlib.Path(outdir)
    err_path = outdir / ("sep_%s.err" % mode)
    t0 = time.time()
    with open(err_path, "wb") as ef:
        proc = subprocess.Popen(
            [sys.executable, str(worker), mode, str(wav_path), str(outdir)],
            stdout=subprocess.PIPE, stderr=ef, cwd=str(BASE_DIR))
        try:
            while proc.poll() is None:
                if cancel is not None and cancel():
                    LOG.info("声部分离被用户取消，终止子进程 pid=%s", proc.pid)
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    try:
                        proc.wait(timeout=5)
                    except Exception:
                        pass
                    raise JobCancelled()
                time.sleep(0.15)
            out_s, _ = proc.communicate(timeout=15)
        except JobCancelled:
            raise
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
            raise
    if proc.returncode != 0:
        tail = ""
        try:
            tail = err_path.read_text(encoding="utf-8", errors="ignore")[-500:].strip()
        except Exception:
            pass
        raise RuntimeError("声部分离失败（%s）：%s" % (
            mode, tail or ("子进程退出码 %s" % proc.returncode)))
    out_path = None
    for ln in (out_s or "").splitlines():
        if ln.startswith("__RESULT__ "):
            out_path = ln[len("__RESULT__ "):].strip()
    if not out_path or not pathlib.Path(out_path).exists():
        raise RuntimeError("声部分离完成但找不到输出文件")
    LOG.info("声部分离完成（%s）：%s，耗时 %.1fs", mode, out_path, time.time() - t0)
    return pathlib.Path(out_path)


def separate_instrumental(wav_path: pathlib.Path, outdir: pathlib.Path, cancel=None) -> pathlib.Path:
    """把人声分出去（UVR-MDX-NET Inst HQ 3，2-stem）；子进程执行，可即时取消。"""
    return _run_sep_worker("vocals", wav_path, outdir, cancel=cancel)


def separate_piano(wav_path: pathlib.Path, outdir: pathlib.Path, cancel=None) -> pathlib.Path:
    """把钢琴轨单独抠出来（htdemucs_6s，6-stem）；子进程执行，可即时取消。"""
    return _run_sep_worker("piano", wav_path, outdir, cancel=cancel)


def detect_meter(raw, bpm):
    """从重音周期推拍号。候选 4/4、3/4、2/4、6/8。

    做法：把每个音按"第几拍"落到格子里，用力度当重音强度累加；
    哪一组格子表现出"第一拍明显更重"就选它。样本太少或差距不明显时给 4/4。
    """
    forced = str(CFG.get("time_signature", "auto"))
    if forced != "auto":
        try:
            a, b = forced.split("/")
            return (int(a), int(b))
        except Exception:
            pass
    if not raw or bpm <= 0:
        return (4, 4)
    beat = 60.0 / bpm
    cands = [(4, 4), (3, 4), (2, 4), (6, 8)]
    best, best_score, best_ph = (4, 4), -1.0, 0
    for beats, unit in cands:
        for phase in range(beats):
            # 相位也要找：以前固定「第一个音就是第 1 拍」，弱起或前奏一进来
            # 整首小节线就平移一两拍，3/4 会被误判成 4/4。
            acc = [0.0] * beats
            hit = [0] * beats
            for r in raw:
                k = int((r["s"] / beat - phase) % beats)
                acc[k] += float(r.get("vel", 80))
                hit[k] += 1
            if hit[0] < 3:
                continue
            first = acc[0] / max(1, hit[0])
            rest = [acc[i] / max(1, hit[i]) for i in range(1, beats) if hit[i]]
            if len(rest) < beats - 1:
                continue
            score = first / (sum(rest) / len(rest) + 1e-6)
            # 6/8 需要"两拍三连"的味道，单看第一拍容易虚高，打个折
            if beats == 6:
                score *= 0.92
            if score > best_score:
                best, best_score, best_ph = (beats, unit), score, phase
    LOG.info("拍号投票：%d/%d（重音比 %.2f，相位 %d）", best[0], best[1], best_score, best_ph)
    return best if best_score > 1.06 else (4, 4)


def transcribe(wav_path: pathlib.Path, title='未命名', engine='auto', separate=False, mode='fast',
               progress=None, cancel=None):
    """返回 dict：abc / notes / bpm / keyName / keySig / totalUnits / musicxml / engine

    mode='refine' 时跑两遍 Transkun（16/12 与 16/8）再合并，时间翻倍，精度略高。
    cancel（v0.42.0）：可选回调，为真就抛 JobCancelled（阶段之间 + Transkun 每段推理前）。
    """
    t_all = time.time()
    if cancel is not None and cancel():
        raise JobCancelled()

    def _ck():
        if cancel is not None and cancel():
            raise JobCancelled()

    _tm = [time.time()]

    def _t(tag):
        """分段耗时（写日志，不发前端）。排查「某几首特别慢」时直接看这条。"""
        now = time.time()
        LOG.info("[T] %-12s %6.1fs  cum %6.1fs", tag, now - _tm[-1], now - _tm[0])
        _tm.append(now)

    def _pg(stage, label, **extra):
        if cancel is not None and cancel():
            raise JobCancelled()
        if progress:
            try:
                progress(stage, label, extra or None)
            except Exception:
                pass

    # 现场录音/录音室音频开头常有空白，不切掉整份谱子的拍点都会后移
    try:
        if str(wav_path).lower().endswith(".wav"):
            trim_lead_silence(wav_path)
    except Exception:
        traceback.print_exc()

    try:
        import soundfile as _sf
        _inf = _sf.info(str(wav_path))
        _dur0 = float(_inf.frames) / float(_inf.samplerate)
    except Exception:
        _dur0 = 0.0
    _pg("decode", "解码完成，准备识别",
        **({"audioSec": round(_dur0, 1)} if _dur0 > 0 else {}))

    raw, dur, cost, pedals = ([], 0.0, 0.0, [])
    used = 'piano'

    src = wav_path
    sep_mode = str(separate or "").lower()
    if sep_mode in ("1", "true", "yes", "vocals", "piano", "auto"):
        if sep_mode == "auto":
            sep_mode = CFG.get("separator", "auto")
        _pg("separate", "分离钢琴声部（Demucs 6-stem，CPU 上比较慢）…")
        try:
            if sep_mode in ("piano", "auto"):
                inst = separate_piano(wav_path, wav_path.parent, cancel=cancel)
                LOG.info("钢琴分离完成：%s", inst)
            else:
                inst = separate_instrumental(wav_path, wav_path.parent, cancel=cancel)
            src = to_wav(inst, wav_path.parent / "inst_mono.wav")   # 统一成单声道 44.1k
            _pg("separate", "声部分离完成")
        except JobCancelled:
            raise                                   # 用户取消：别被下面「分离失败退回原始音频」吞掉
        except Exception:
            traceback.print_exc()
            LOG.warning("分离失败，退回原始音频")
            src = wav_path

    if engine in ('auto', 'piano'):
        _pg("transcribe", "Transkun 正在识别音符…")
        try:
            raw, dur, cost, pedals = transcribe_piano(src, cancel=cancel)
            if str(mode).lower() == 'refine':
                try:
                    _pg("transcribe", "精修：第二遍识别（重叠更大，更慢）…")
                    raw2, _, cost2, _ = transcribe_piano(src, seg=SEG_SIZE, hop=8, cancel=cancel)
                    raw, n_add = merge_runs(raw, raw2)
                    cost += cost2
                    LOG.info("精修合并：补回 %d 个音，合计 %d 个，耗时 %.0fs", n_add, len(raw), cost)
                except JobCancelled:
                    raise
                except Exception:
                    traceback.print_exc()
                    LOG.warning("精修第二遍失败，用单遍结果")
        except JobCancelled:
            raise                                   # 用户取消：别被下面「退回 basic-pitch」吞掉
        except Exception:
            traceback.print_exc()
            raw = []

        # 稀疏到不像钢琴（或引擎不可用）时退回 basic-pitch
        if engine == 'auto' and (not raw or (dur > 6 and len(raw) / max(dur, 1) < 0.25)):
            try:
                raw_b, dur_b, cost_b, _ = transcribe_basic(wav_path, cancel=cancel)
                if len(raw_b) > len(raw):
                    raw, dur, cost, used, pedals = raw_b, dur_b, cost_b, 'basic', []
            except JobCancelled:
                raise
            except Exception:
                traceback.print_exc()

    elif engine == 'basic':
        raw, dur, cost, pedals = transcribe_basic(wav_path, cancel=cancel)
        used = 'basic'

    _pg("transcribe", "识别结束", notes=len(raw), audioSec=round(dur, 1))
    _t("transcribe")

    if not raw:
        raise RuntimeError("没识别出音符。换一段更清晰、更短的音频试试")

    # 模型给的起音有 50~70 ms 抖动，正好卡在 16 分的边界上
    # （160 BPM 时一个十六分只有 94 ms）。用音频能量包络把每个起音
    # 吸附到最近的真实起音峰，抖动可以压到 10~20 ms。
    _pg("onset", "把起音吸附到真实发音点…")
    try:
        raw = refine_onsets(raw, src)
    except JobCancelled:
        raise
    except Exception:
        traceback.print_exc()
    _ck()

    raw = clean_raw(raw)
    if not raw:
        raise RuntimeError("没识别出音符")
    _t("refine_onset")

    notes, tempo_map, bpm = [], [], 110.0
    tempos = []                        # 逐小节实际速度（rubato 曲线）
    grid = []                          # 拍点真实秒数（一格 → 秒的精确映射）
    grid_sub = 4                       # 一格 = 1/grid_sub 拍（4=十六分格，8=三十二分格）
    time_sig = None
    quantizer = "ioi"
    if CFG.get("use_beat_tracker", True):
        _pg("beat", "跟踪拍点与强拍（beat_this）…")
        try:
            import beats as BEAT
            info = BEAT.track(src, dur=dur)
            _ck()
            if info:
                _pg("quantize", "按拍网格对齐 %d 个音…" % len(info["beats"]))
                _q = BEAT.quantize(raw, info)
                _ck()
                notes, bpm, time_sig, tempos = _q[0], _q[1], _q[2], _q[3]
                grid = list(_q[4]) if len(_q) > 4 else []
                grid_sub = int(_q[6]) if len(_q) > 6 else 4
                quantizer = "beat"
                _pg("quantize", "拍网格建立完成（%d 拍 · %.0f BPM · 1/%d 格）"
                    % (len(info["beats"]), bpm, 4 * grid_sub), bpm=round(bpm))
                LOG.info("节拍网格量化：%d 拍 / %d 强拍 / %.1f BPM",
                         len(info["beats"]), len(info["downbeats"]), bpm)
        except JobCancelled:
            raise
        except Exception:
            traceback.print_exc()
            notes = []

    if not notes:                                   # 节拍跟踪不可用 → 旧的起音间隔估速
        _pg("quantize", "按起音间隔反推速度并量化…")
        notes, tempo_map, bpm = quantize_sections(raw, default_bpm=110.0)
    bpm = float(bpm)
    bpm = max(40.0, min(220.0, bpm))

    if not notes:
        raise RuntimeError("没识别出音符")

    # 保护：如果拍网格把整首压缩了（谱面终点远早于音频结尾），改用按真实时间量化
    try:
        unit_s = 60.0 / float(bpm) / 4.0
        span_s = max(n["start"] + n["dur"] for n in notes) * unit_s if notes else 0.0
        if notes and dur > 20 and span_s < dur * 0.85:
            LOG.warning("拍网格压缩：谱面 %.0fs vs 音频 %.0fs，回退到按真实时间量化",
                        span_s, dur)
            _pg("quantize", "拍网格和演奏对不上，改用真实时间量化…")
            fb, tempo_map, fb_bpm = quantize_sections(raw, default_bpm=bpm)
            if fb and len(fb) >= len(notes) * 0.8:
                notes, bpm = fb, fb_bpm
                tempos = []                     # 真实时间量化没有拍点，凭据不足就不编曲线
                grid = []
                quantizer = "ioi-fallback"
    except Exception:
        traceback.print_exc()
    _pg("quantize", "量化完成", notes=len(notes), bpm=round(bpm))
    _t("beat+quantize")
    _pg("theory", "判调性与拍号…")

    root, is_minor = detect_key(notes)
    if len(notes) >= 120:
        kk = key_from_music21(notes, bpm)
        _ck()
        if kk:
            root, is_minor = kk
    key_name, fifths = key_of(root, is_minor)       # 24 个调，含 6 个降号调
    sig_list = sig_letters(fifths)
    key_sig = {l: 1 for l in sig_list}
    key_flat = fifths < 0

    total = max(n["start"] + n["dur"] for n in notes)

    # 拍号：优先用节拍跟踪数出来的（强拍间隔），推不出来再按重音周期
    if time_sig is None:
        try:
            time_sig = detect_meter(raw, bpm)
        except Exception:
            traceback.print_exc()
            time_sig = (4, 4)
    time_sig = (int(time_sig[0]), int(time_sig[1]))

    # 和弦符号：比转录本身简单得多的信号问题（色度模板 + Viterbi），
    # 但流行谱没有它基本不能用。只在有拍网格时做，格点即拍点。
    chords, chord_info = [], {}
    if grid and len(grid) > 2:
        _pg("chords", "估计和弦…")
        try:
            import chords as CH
            chords, chord_info = CH.estimate(src, grid, units_per_beat=grid_sub,
                                             minim=2, flat=key_flat)
            chords = [c for c in chords if c.get("conf", 0) > 0.05]
        except JobCancelled:
            raise
        except Exception:
            traceback.print_exc()
        _ck()
        LOG.info("和弦：%d 段，调音 %s，平均置信 %s", len(chords),
                 (chord_info or {}).get("tuning"), (chord_info or {}).get("meanConf"))
        _t("chords")

    # 乐句级速度记号：ABC / 简谱 / MusicXML / 返回体四处都要用同一份。
    # 以前每处各调一次 tempo_marks（长曲几千小节就白算四遍），这里算一次复用。
    # bpm 缺失时一律当成「没有速度基准」返回空表，不让它把转录打成 500。
    try:
        tempo_marks = BEAT.tempo_marks(tempos, bpm) if (tempos and bpm) else []
    except Exception:
        traceback.print_exc()
        tempo_marks = []
    tm_dict = {m["bar"]: m["kind"] for m in tempo_marks}

    # v0.48.0 性能：ABC / 简谱 / MusicXML 共用同一份左右手划分（以前三处各跑一次
    # beam search，2500 音长曲仅重复分谱就白花约 0.7 s）。ABC 要按 (start,midi) 排序后的手别，
    # 简谱 / MusicXML 按原下标。
    _hs_all = HM.split_hands(notes)
    _hs_order = sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"]))
    _hs_abc = [_hs_all[i] for i in _hs_order]
    abc, abc_map = build_abc(notes, title=title, key_name=key_name, key_sig=key_sig, bpm=bpm,
                             time_sig=time_sig, flat=key_flat, trace=True, pedals=pedals,
                             chords=chords, sub=grid_sub,
                             tempo_marks=tm_dict, hands=_hs_abc)

    _pg("theory", "调性 %s · %d/%d" % (key_name, time_sig[0], time_sig[1]))
    _t("abc")

    # 简谱（专业版）：SVG 直接给前端，也能单独导出去打印
    _pg("layout", "排版简谱与 MusicXML…")
    jianpu_svg = None
    try:
        import jianpu as JI
        jianpu_svg = JI.render_jianpu(notes, bpm=bpm, key_name=key_name,
                                     time_sig=time_sig, width=CFG["jianpu_width"],
                                     title=title, sub=grid_sub, chords=chords,
                                     tempo_marks=tm_dict, hands=_hs_all)
    except Exception:
        traceback.print_exc()

    _t("jianpu")

    musicxml = None
    try:
        musicxml = build_musicxml(notes, bpm, wav_path.with_suffix(""), pedals=pedals,
                                  fifths=fifths, time_sig=time_sig,
                                  grid_times=([x - grid[0] for x in grid] if grid else None),
                                  title=title, flat=key_flat, chords=chords, sub=grid_sub,
                                  tempo_marks=tm_dict, hands=_hs_all)
    except Exception:
        traceback.print_exc()
        musicxml = None

    _pg("layout", "排版完成")
    _t("musicxml")
    label = {'piano': '钢琴专用 Transkun', 'basic': '通用 basic-pitch'}.get(used, used)

    return {
        "abc": abc,
        "abcMap": abc_map,
        "jianpuSvg": jianpu_svg,
        "timeSig": {"beats": time_sig[0], "unit": time_sig[1]},
        "notes": [{k: n[k] for k in ("start", "dur", "midi", "vel", "trip", "tpos", "tb", "tupl", "gr", "orn") if k in n} for n in notes],
        "tempos": tempos,
        # 乐句级的 rit. / accel. 段落（连续 ≥3 小节单向、总幅度 ≥6%），
        # 谱面靠它在对应小节上方标字，而不是把整条速度曲线画成一堆小数点
        "tempoMarks": tempo_marks,
        "gridTimes": ([round(x - grid[0], 3) for x in grid] if grid else []),
        # 网格是相对「第一拍」给的（谱面从第一拍开始，前置的静音不要），
        # 所以得把第一拍的绝对秒数单独交代出去 —— 试听要对齐原音轨、
        # 评测要还原绝对时间，都得加回这个偏移量，否则整首系统性偏半拍。
        "gridStart": (round(grid[0], 3) if grid else 0.0),
        "gridSubdiv": int(grid_sub),
        "chords": chords,
        "chordInfo": chord_info,
        "graceCount": sum(len(n.get("gr") or []) for n in notes),
        "ornCount": {k: sum(1 for n in notes if n.get("orn") == k)
                     for k in ("trill", "umordent", "mordent", "turn")},
        "tempoSpread": (round(max(tempos) - min(tempos), 1) if len(tempos) > 1 else 0),
        "bpm": round(bpm),
        "keyName": key_name,
        "keySig": key_sig,
        "keyFifths": fifths,
        "totalUnits": int(total),
        "musicxml": musicxml,
        "pedals": [{"s": round(p["s"], 2), "e": round(p["e"], 2)} for p in pedals][:600],
        "pedalCount": len(pedals),
        "engine": used,
        "engineLabel": label,
        "quantizer": quantizer,
        "sections": len(tempo_map),
        "tempoMap": tempo_map[:40],
        "audioSec": round(dur, 1),
        "engineSec": round(cost, 1),
        "elapsed": round(time.time() - t_all, 1),
        "lyrics": "",              # v0.42.0：新识别的曲谱默认无歌词 / 无曲式记号
        "marks": {},
    }


def download_audio(url: str, outdir: pathlib.Path, cancel=None) -> pathlib.Path:
    u = (url or "").strip()
    p = urlparse(u)
    if p.scheme not in ("http", "https"):
        raise RuntimeError("只支持 http/https 链接")
    if not _host_allowed(p.hostname):
        raise RuntimeError("这个地址指向内网/本机，已拦截")
    cap = int(CFG.get("max_url_download_mb", 200)) * 1024 * 1024
    tmpl = str(outdir / "src.%(ext)s")
    cmd = [sys.executable, "-m", "yt_dlp",
           "--no-playlist", "--no-warnings", "--no-exec", "--restrict-filenames",
           "--socket-timeout", "20", "--retries", "2",
           "--max-filesize", str(cap),
           "-f", "bestaudio/best", "-o", tmpl, u]
    if cancel is None:
        p2 = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
        if p2.returncode != 0:
            raise RuntimeError("下载失败：" + (p2.stderr or "")[-600:])
    else:
        log_path = outdir / "dl.log"
        with open(log_path, "wb") as lf:
            proc = subprocess.Popen(cmd, stdout=lf, stderr=lf)
            t0 = time.time()
            while proc.poll() is None:
                if cancel():
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    try:
                        proc.wait(timeout=5)
                    except Exception:
                        pass
                    raise JobCancelled()
                if time.time() - t0 > 300:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    raise RuntimeError("下载超时（超过 5 分钟）")
                time.sleep(0.2)
        if proc.returncode != 0:
            tail = ""
            try:
                tail = log_path.read_text(encoding="utf-8", errors="ignore")[-600:]
            except Exception:
                pass
            raise RuntimeError("下载失败：" + tail)
    files = [f for f in outdir.glob("src.*") if f.suffix.lower() not in (".part", ".ytdl")]
    if not files:
        raise RuntimeError("下载完成但找不到文件")
    if files[0].stat().st_size > cap:
        raise RuntimeError("音频超过 %.0f MB 上限" % (cap / 1048576))
    return files[0]


# ============================================================
# 接口
# ============================================================
# v0.49.0：运行时性能设置（线程数 / 并行进程数；0 = 自动）。界面改完立即应用并落盘 settings.json。
class RuntimeIn(BaseModel):
    threads: int = 0
    processes: int = 0


def _hw_public():
    hw = dict(CFG.get("hardware") or {})
    return {
        "os": hw.get("os", ""), "arch": hw.get("arch", ""),
        "cpuName": hw.get("cpuName", ""),
        "cpuLogical": hw.get("cpuLogical", 0),
        "cpuPhysical": hw.get("cpuPhysical", 0),
        "memTotalGB": hw.get("memTotalGB", 0),
        "memAvailGB": hw.get("memAvailGB", 0),
        "diskFreeGB": hw.get("diskFreeGB", 0),
    }


def _current_hw():
    """刷新一次硬件 / 可用内存：安全上限与负载估算要跟当前设备状态走。"""
    hw = dict(CFG.get("hardware") or {})
    try:
        fresh = HWMOD.detect()
        if fresh and fresh.get("cpuLogical"):
            hw = fresh
            CFG["hardware"] = hw
    except Exception:
        pass
    return hw


def _runtime_snapshot():
    rt = dict(CFG.get("runtime") or {})
    hw = _current_hw()
    safe = HWMOD.safe_limits(hw)
    rec_p = 1 if CFG.get("single_job") else 0
    rec = HWMOD.plan(hw, 0, rec_p, use_env=False)
    t_cur = int(rt.get("threads", CFG.get("threads")) or 1)
    p_cur = int(rt.get("processes", CFG.get("processes")) or 1)
    return {
        "ok": True,
        "hardware": _hw_public(),
        "runtime": {
            "threads": rt.get("threads", CFG.get("threads")),
            "processes": rt.get("processes", CFG.get("processes")),
            "ffmpegThreads": rt.get("ffmpegThreads", CFG.get("ffmpeg_threads")),
            "threadsSource": rt.get("threadsSource", "auto"),
            "processesSource": rt.get("processesSource", "auto"),
            "reason": rt.get("reason", ""),
            "jobSlots": int(JOB_SLOTS),
            "cappedThreads": bool(rt.get("cappedThreads")),
            "cappedProcesses": bool(rt.get("cappedProcesses")),
        },
        "overrides": {
            "threads": int(rt.get("overrideThreads", 0) or 0),
            "processes": int(rt.get("overrideProcesses", 0) or 0),
        },
        "limits": {
            "maxThreads": int(HWMOD.MAX_THREADS),
            "maxProcesses": int(HWMOD.MAX_PROCESSES),
            "safeThreads": int(safe["threads"]),
            "safeProcesses": int(safe["processes"]),
            "recommendedThreads": int(rec["threads"]),
            "recommendedProcesses": int(rec["processes"]),
        },
        "memoryModel": {
            "baseGB": HWMOD.MEM_BASE_GB,
            "perTaskGB": HWMOD.MEM_PER_TASK_GB,
            "reserveGB": HWMOD.MEM_RESERVE_GB,
        },
        "load": HWMOD.estimate_load(hw, t_cur, p_cur),
    }


@app.get("/api/runtime")
def api_runtime_get():
    return _runtime_snapshot()


@app.post("/api/runtime")
def api_runtime_set(body: RuntimeIn):
    t = int(body.threads or 0)
    p = int(body.processes or 0)
    if t < 0 or t > HWMOD.MAX_THREADS:
        raise HTTPException(status_code=400, detail="线程数只能选 0（自动）或 1–%d" % HWMOD.MAX_THREADS)
    if p < 0 or p > HWMOD.MAX_PROCESSES:
        raise HTTPException(status_code=400, detail="进程数只能选 0（自动）或 1–%d" % HWMOD.MAX_PROCESSES)
    hw = _current_hw()
    safe = HWMOD.safe_limits(hw)
    if t > safe["threads"]:
        raise HTTPException(
            status_code=400,
            detail="线程数 %d 超过本机安全上限 %d（%d 逻辑核，至少留 1 核给系统与界面，开满会卡死）"
                   % (t, safe["threads"], int(hw.get("cpuLogical") or 4)))
    if p > safe["processes"]:
        est = HWMOD.estimate_load(hw, t or HWMOD.plan(hw, 0, 0, use_env=False)["threads"], p)
        raise HTTPException(
            status_code=400,
            detail="进程数 %d 超过本机安全上限 %d：总内存 %.1f GB / 当前可用 %.1f GB，"
                   "每个并行任务峰值约 %.1f GB（%d 个任务预计 %.1f GB），再高可能内存溢出"
                   % (p, safe["processes"], est["memTotalGB"], est["memAvailGB"],
                      HWMOD.MEM_PER_TASK_GB, p, est["memPeakGB"]))
    procs_eff = 1 if (CFG.get("single_job") and p == 0) else p
    plan = HWMOD.plan(hw, t, procs_eff, use_env=False)
    plan["overrideThreads"] = t
    plan["overrideProcesses"] = p
    HWMOD.apply_env(plan["threads"], force=True)
    CFG["threads"] = plan["threads"]
    CFG["processes"] = plan["processes"]
    CFG["ffmpeg_threads"] = plan["ffmpegThreads"]
    CFG["runtime"] = plan
    # 模型已经加载时也让 torch 立即换线程数；没加载的等首次加载读 CFG["threads"]
    if "torch" in sys.modules:
        try:
            sys.modules["torch"].set_num_threads(int(plan["threads"]))
        except Exception:
            pass
    _resize_job_slots(plan["processes"])
    persisted = True
    try:
        CFGMOD.save_runtime_overrides(t, p)
    except Exception as e:
        persisted = False
        LOG.warning("保存性能设置到 settings.json 失败：%s", e)
    LOG.info("性能设置更新：线程 %s（%s，实际 %s）/ 进程 %s（%s，实际 %s）",
             t, "手动" if t else "自动", plan["threads"],
             p, "手动" if p else "自动", plan["processes"])
    snap = _runtime_snapshot()
    snap["applied"] = True
    snap["persisted"] = persisted
    return snap


# ---------------- v0.72.0 远程连接（仅本机桌面端可操作） ----------------
class RemoteStartIn(BaseModel):
    port: int = 8000

@app.get("/api/remote/status")
def api_remote_status(request: Request):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="远程连接只允许在本机电脑操作")
    return {"ok": True, **REMOTE.status(local=True)}

@app.post("/api/remote/start")
def api_remote_start(request: Request, body: RemoteStartIn = None):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="远程连接只允许在本机电脑操作")
    port = int((body.port if body else 0) or request.url.port or 8000)
    return {"ok": True, **REMOTE.start_async(port)}

@app.post("/api/remote/stop")
def api_remote_stop(request: Request):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="远程连接只允许在本机电脑操作")
    return {"ok": True, **REMOTE.stop()}

# ---------------- v0.74.0 局域网直连开关（默认关闭，仅本机桌面端可操作） ----------------
@app.get("/api/lan/status")
def api_lan_status(request: Request):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="局域网开关只允许在本机电脑操作")
    return {"ok": True, "enabled": bool(CFG.get("lan_enabled")), "lanUrls": _lan_urls(request)}

@app.post("/api/lan/start")
def api_lan_start(request: Request):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="局域网开关只允许在本机电脑操作")
    CFGMOD.save_setting("lan_enabled", True)
    _LOG.info("局域网直连已开启（仅当前 Wi-Fi / 私有网络，关闭后立即拒绝）")
    return {"ok": True, "enabled": True, "lanUrls": _lan_urls(request)}

@app.post("/api/lan/stop")
def api_lan_stop(request: Request):
    if not _is_local_control(request):
        raise HTTPException(status_code=403, detail="局域网开关只允许在本机电脑操作")
    CFGMOD.save_setting("lan_enabled", False)
    _LOG.info("局域网直连已关闭")
    return {"ok": True, "enabled": False, "lanUrls": _lan_urls(request)}

@app.get("/api/health")
def health(request: Request = None):
    import importlib.util as _iu
    hw = dict(CFG.get("hardware") or {})
    rt = dict(CFG.get("runtime") or {})
    with _JOB_LOCK:
        active = len(_JOB_ACTIVE)
        busy_sec = round(time.time() - _JOB_START[0], 1) if _JOB_START[0] else 0
    return {
        "ok": True, "name": "pickscore", "version": "0.80.0",
        "lanUrls": _lan_urls(request),
        "lanEnabled": bool(CFG.get("lan_enabled")),
        "engines": ["auto", "piano", "basic"],
        "modes": ["fast", "refine"],
        "separators": {
            "vocals": _iu.find_spec("audio_separator") is not None,
            "piano": _iu.find_spec("demucs") is not None,
        },
        # ready 必须等预热推理也跑完：只加载权重就报 true 的话，
        # 用户会在 dummy 推理还在跑的时候提交任务，两边抢 CPU 反而更慢。
        "pianoReady": (_PIANO["model"] is not None and not _PIANO["loading"]),
        "pianoWarm": ("loading" if _PIANO["loading"]
                      else ("ready" if _PIANO["model"] is not None else "idle")),
        "beatTracker": (importlib.util.find_spec("beat_this") is not None),
        "quantizer": "beat" if CFG.get("use_beat_tracker", True) else "ioi",
        "jianpuPrint": True,
        "busy": active >= JOB_SLOTS,
        "busySec": busy_sec,
        "activeJobs": active,
        "activeJobList": _active_jobs_public(),   # v0.76.0：刷新后恢复任务行 / 取消旧任务
        "maxSeconds": MAX_SECONDS,
        # v0.47.0：硬件自动检测 + 自适应线程/并行任务规划（电脑端）
        "hardware": _hw_public(),
        "runtime": {
            "threads": rt.get("threads", CFG.get("threads")),
            "processes": rt.get("processes", CFG.get("processes")),
            "ffmpegThreads": rt.get("ffmpegThreads", CFG.get("ffmpeg_threads")),
            "threadsSource": rt.get("threadsSource", "auto"),
            "processesSource": rt.get("processesSource", "auto"),
            "reason": rt.get("reason", ""),
            # v0.49.0：界面回显用户选择（0 = 自动）
            "overrideThreads": int(rt.get("overrideThreads", 0) or 0),
            "overrideProcesses": int(rt.get("overrideProcesses", 0) or 0),
            "jobSlots": int(JOB_SLOTS),
            "safeThreads": int(rt.get("safeThreads") or HWMOD.safe_limits(hw)["threads"]),
            "safeProcesses": int(rt.get("safeProcesses") or HWMOD.safe_limits(hw)["processes"]),
        },
        # 实测基线：贝多芬月光三整曲（415s，6538 音，mir_eval 标准匹配，容差 50ms/50 音分）
        "benchmark": {
            "piece": "贝多芬 月光奏鸣曲 第三乐章",
            "notes": 6538,
            "onsetF1": 0.9875,
            "onsetF1_refine": 0.9879,
            "noteF1_with_offset": 0.9735,
            "noteF1_refChecked": 0.9923,
            # 三首 MAESTRO/实录验证集平均起音 F1（月光三 / 肖邦 Op.10 No.9 / 巴赫 BWV850）
            "onsetF1_maestro3": 0.9912,
        },
        "settings": {k: CFG[k] for k in ("max_seconds", "separator", "time_signature",
                                          "jianpu_width", "demucs_model")},
    }


@app.get("/api/scores")
def api_scores():
    """曲谱库列表：转过的谱都在这儿，按最近改动倒序。"""
    items = []
    seen = set()
    for p in SCORE_DIR.glob("*.json"):
        seen.add(p.as_posix())
        m = _score_meta(p)
        if m:
            items.append(m)
    # 旧谱被挤出 / 手动删除后，顺手清掉元信息缓存里的僵尸项
    with _SCORE_META_LOCK:
        for k in [k for k in _SCORE_META_CACHE if k not in seen]:
            _SCORE_META_CACHE.pop(k, None)
    items.sort(key=lambda z: z.get("updatedAt") or 0, reverse=True)
    return {"ok": True, "items": items[:60], "keep": SCORE_KEEP}


# v0.48.0 性能：曲谱库单条 JSON 1–3 MB，以前每次打开都读盘 + 重新 gzip 压缩。
# 这里按 (mtime_ns, size) 缓存原文和压缩块，并给 ETag / 304，重复打开同一条谱几乎零开销。
_SCORE_RAW_CACHE = {}
_SCORE_RAW_LOCK = threading.Lock()
_SCORE_RAW_KEEP = 8


@app.get("/api/scores/{sid}")
def api_score_get(sid: str, request: Request):
    p = _score_path(sid)
    try:
        st = p.stat()
        stamp = (st.st_mtime_ns, st.st_size)
        etag = '"' + format(st.st_mtime_ns, "x") + "-" + format(st.st_size, "x") + '"'
        hdr = {"ETag": etag, "Cache-Control": "private, no-cache", "Vary": "Accept-Encoding"}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=hdr)
        want_gz = "gzip" in (request.headers.get("accept-encoding") or "").lower()
        with _SCORE_RAW_LOCK:
            ent = _SCORE_RAW_CACHE.get(sid)
            if ent:
                _SCORE_RAW_CACHE.pop(sid, None)      # LRU：最近用过的挪到末尾
            if ent and ent[0] == stamp:
                raw, gz = ent[1], ent[2]
                _SCORE_RAW_CACHE[sid] = ent
            else:
                raw = p.read_bytes()
                gz = None
                ent = [stamp, raw, None]
                _SCORE_RAW_CACHE[sid] = ent
                while len(_SCORE_RAW_CACHE) > _SCORE_RAW_KEEP:
                    _SCORE_RAW_CACHE.pop(next(iter(_SCORE_RAW_CACHE)))
        if want_gz:
            if gz is None:
                import gzip as _gz
                gz = _gz.compress(raw, 6)
                with _SCORE_RAW_LOCK:
                    cur = _SCORE_RAW_CACHE.get(sid)
                    if cur and cur[0] == stamp:
                        cur[2] = gz
            hdr["Content-Encoding"] = "gzip"
            return Response(content=gz, media_type="application/json; charset=utf-8", headers=hdr)
        return Response(content=raw, media_type="application/json; charset=utf-8", headers=hdr)
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="这条谱读不出来，文件可能损坏")


@app.delete("/api/scores/{sid}")
def api_score_del(sid: str):
    p = _score_path(sid)
    try:
        p.unlink()
        with _SCORE_META_LOCK:
            _SCORE_META_CACHE.pop(p.as_posix(), None)
        _share_drop_sid(sid)          # v0.42.0：删谱后它的分享链接同步失效
    except OSError:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="删除失败")
    return {"ok": True, "id": sid}


# ============================================================
# v0.42.0：曲谱分享（只读分享页 /s/{token}）
#   · 分享 token 存在曲谱 blob 的 share 字段里（重排、改名都保留）；
#   · shares/index.json 只做 token → 谱 id 的索引，找谱不用遍历整库；
#   · 取消分享 / 删除曲谱 / 旧谱被挤出 40 首上限 → 链接立刻失效。
# ============================================================
SHARE_DIR = BASE_DIR / "shares"
SHARE_DIR.mkdir(exist_ok=True)
SHARE_INDEX = SHARE_DIR / "index.json"
_SHARE_LOCK = threading.Lock()
_SHARE_PUB = {}                       # v0.42.0：token → {state: pending/ok/err, err, ver, ts}
_SHARE_PUB_LOCK = threading.Lock()


def _share_index_load():
    try:
        d = json.loads(SHARE_INDEX.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _share_index_save(d):
    try:
        tmp = SHARE_INDEX.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        tmp.replace(SHARE_INDEX)
    except Exception:
        traceback.print_exc()


def _share_gh_unpublish(tok):
    """v0.42.0：把 gh-pages 上那份公网页面删掉（后台线程 best-effort：本地立刻失效，不等 GitHub 网络）。"""
    if not tok:
        return
    def _work():
        try:
            if GHP.configured():
                GHP.unpublish(tok)
        except Exception:
            traceback.print_exc()
    try:
        threading.Thread(target=_work, daemon=True).start()
    except Exception:
        traceback.print_exc()


def _share_drop_token(tok):
    if not tok:
        return
    idx = _share_index_load()
    if tok in idx:
        idx.pop(tok, None)
        _share_index_save(idx)
        with _SHARE_PUB_LOCK:
            _SHARE_PUB.pop(tok, None)
        _share_gh_unpublish(tok)


def _share_drop_sid(sid):
    if not sid:
        return
    idx = _share_index_load()
    dead = [k for k, v in idx.items() if isinstance(v, dict) and v.get("sid") == sid]
    if dead:
        for k in dead:
            idx.pop(k, None)
            with _SHARE_PUB_LOCK:
                _SHARE_PUB.pop(k, None)
        _share_index_save(idx)
        for k in dead:
            _share_gh_unpublish(k)


def _share_payload(blob: dict) -> dict:
    """曲谱 blob → 分享页要用的只读数据（只挑公开字段，不带本地路径 / 音频指纹）。"""
    res = blob.get("result") or {}
    g = int(res.get("gridSubdiv") or 4)
    arr = []
    for n in (res.get("notes") or [])[:20000]:
        try:
            arr.append([int(round(float(n["start"]))), int(round(float(n["dur"]))),
                        int(round(float(n["midi"]))), int(n.get("vel", 80) or 80)])
        except Exception:
            continue
    bpm = round(float(res.get("bpm") or blob.get("bpm") or 100))
    dur = blob.get("audioSec") or 0
    if not dur and arr:
        try:
            dur = round(max(a[0] + a[1] for a in arr) * 60.0 / max(1.0, bpm) / max(1, g), 1)
        except Exception:
            dur = 0
    return {
        "title": blob.get("title") or res.get("title") or "未命名",
        "bpm": bpm,
        "keyName": res.get("keyName") or blob.get("keyName") or "C",
        "timeSig": res.get("timeSig") or blob.get("timeSig") or {"beats": 4, "unit": 4},
        "gridSubdiv": g,
        "abc": res.get("abc") or "",
        "jianpuSvg": res.get("jianpuSvg") or "",
        "hand": res.get("hand") or "both",
        "handSpan": res.get("handSpan") or 12,
        "finger": bool(res.get("finger")),
        "noteCount": len(arr),
        "audioSec": dur,
        "updatedAt": round(blob.get("updatedAt") or 0, 1),
        "sharedAt": round((blob.get("share") or {}).get("createdAt") or 0, 1),
        "notes": arr,
    }


def _share_publish_blob(blob: dict, tok: str):
    """v0.42.0：曲谱 blob → 分享页 HTML → 推到 GitHub Pages（公网，手机 / 电脑都能打开）。
    best-effort：没配令牌 / 断网 / GitHub 抽风时返回 (False, 原因)，本机分享页与离线 HTML 照常可用。"""
    try:
        if not GHP.configured():
            return False, "未配置 GitHub 发布令牌（server/.gh_token）"
        import share_page as SHP
        html = SHP.build_share_html(_share_payload(blob))
        return GHP.publish(tok, html)
    except Exception as e:
        traceback.print_exc()
        return False, str(e)[:140]


def _share_pub_get(tok: str) -> dict:
    with _SHARE_PUB_LOCK:
        st = _SHARE_PUB.get(tok)
        return dict(st) if isinstance(st, dict) else {}


def _share_blob_by_tok(tok: str):
    """按 token 从分享索引找回最新曲谱 blob（后台补发用）。"""
    try:
        idx = _share_index_load()
        ent = idx.get(tok) if isinstance(idx.get(tok), dict) else {}
        sid = str(ent.get("sid") or "")
        if not re.fullmatch(r"[0-9A-Za-z_-]{1,64}", sid or ""):
            return None
        p = SCORE_DIR / (sid + ".json")
        if not p.exists():
            return None
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def _share_publish_bg(blob: dict, tok: str, force: bool = True):
    """v0.42.0：后台线程同步公网分享页并记录同步状态（pending / ok / err）。
    点分享秒回弹窗；改名 / 重排 / 换新版本时若上一趟还在发，只把版本号抬高，发完自动补发最新版。"""
    if not tok:
        return
    try:
        ver = float(blob.get("updatedAt") or 0)
    except (TypeError, ValueError):
        ver = 0.0
    with _SHARE_PUB_LOCK:
        cur = _SHARE_PUB.get(tok) or {}
        if cur.get("state") == "pending":
            if ver > float(cur.get("ver") or 0):
                cur["ver"] = ver
                _SHARE_PUB[tok] = cur
            return
        if (not force) and cur.get("state") == "ok" and float(cur.get("ver") or 0) >= ver:
            return
        _SHARE_PUB[tok] = {"state": "pending", "err": "", "ver": ver, "ts": time.time()}

    def _work():
        b, v = dict(blob), ver
        for _round in range(4):
            if not _share_pub_get(tok):
                return                              # 已取消分享
            if tok not in _share_index_load():
                return
            ok, err = False, ""
            try:
                ok, err = _share_publish_blob(b, tok)
            except Exception as e:
                err = str(e)[:140]
            if tok not in _share_index_load():
                return                              # 发到一半被取消分享
            with _SHARE_PUB_LOCK:
                cur = _SHARE_PUB.get(tok) or {}
                latest = float(cur.get("ver") or v)
                if latest <= v:
                    _SHARE_PUB[tok] = {"state": "ok" if ok else "err",
                                       "err": "" if ok else (err or "公网发布失败"),
                                       "ver": v, "ts": time.time()}
                    return
            nb = _share_blob_by_tok(tok)            # 期间有新版本：读最新 blob 补发
            if nb is not None:
                b = nb
            v = latest
        with _SHARE_PUB_LOCK:
            cur = _SHARE_PUB.get(tok)
            if isinstance(cur, dict) and cur.get("state") == "pending" and float(cur.get("ver") or 0) <= v:
                _SHARE_PUB[tok] = {"state": "err", "err": "公网同步超时", "ver": v, "ts": time.time()}

    try:
        threading.Thread(target=_work, daemon=True).start()
    except Exception:
        traceback.print_exc()


def _share_resolve(tok: str) -> dict:
    """token → 曲谱 blob；无效 / 已取消 / 原谱没了统一 404。"""
    if not re.fullmatch(r"[0-9a-f]{12}", tok or ""):
        raise HTTPException(status_code=404, detail="分享链接无效")
    idx = _share_index_load()
    ent = idx.get(tok) if isinstance(idx.get(tok), dict) else {}
    sid = str(ent.get("sid") or "")
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,64}", sid or ""):
        _share_drop_token(tok)
        raise HTTPException(status_code=404, detail="分享链接已失效（原谱已删除或已取消分享）")
    p = SCORE_DIR / (sid + ".json")
    if not p.exists():
        _share_drop_token(tok)
        raise HTTPException(status_code=404, detail="分享链接已失效（原谱已删除或已取消分享）")
    try:
        blob = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        raise HTTPException(status_code=500, detail="这条谱读不出来，文件可能损坏")
    if str((blob.get("share") or {}).get("token") or "") != tok:
        _share_drop_token(tok)
        raise HTTPException(status_code=404, detail="分享链接已失效（已取消分享）")
    return blob


@app.post("/api/scores/{sid}/share")
async def api_score_share(sid: str):
    """生成（或取回已有的）只读分享链接。幂等：同一首谱重复点分享拿到同一个 token。"""
    p = _score_path(sid)
    try:
        with _SHARE_LOCK:
            d = json.loads(p.read_text(encoding="utf-8"))
            sh = d.get("share") if isinstance(d.get("share"), dict) else {}
            tok = str(sh.get("token") or "")
            idx = _share_index_load()
            ok = (bool(re.fullmatch(r"[0-9a-f]{12}", tok))
                  and isinstance(idx.get(tok), dict) and idx[tok].get("sid") == sid)
            if not ok:
                tok = secrets.token_hex(6)
                while tok in idx:
                    tok = secrets.token_hex(6)
                now = time.time()
                d["share"] = {"token": tok, "createdAt": now}
                tmp_p = p.with_suffix(".tmp")
                tmp_p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
                tmp_p.replace(p)
                idx[tok] = {"sid": sid, "createdAt": now}
                _share_index_save(idx)
            _pub_blob = d
        # v0.42.0：本机秒回 token + 公网链接（确定性地址），GitHub Pages 在后台线程发，前端轮询同步状态
        pub_url = GHP.public_url(tok) if GHP.configured() else ""
        pub_err = ""
        pending = False
        if pub_url:
            _share_publish_bg(_pub_blob, tok, force=False)
            st = _share_pub_get(tok)
            pending = (st.get("state") == "pending")
            if st.get("state") == "err":
                pub_err = str(st.get("err") or "公网发布失败")
        else:
            pub_err = "未配置 GitHub 发布令牌（server/.gh_token）"
        return {"ok": True, "token": tok, "path": "/s/" + tok, "shared": True,
                "url": pub_url, "publicUrl": pub_url, "published": bool(pub_url),
                "pending": pending, "publishError": pub_err}
    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="生成分享链接失败")


@app.get("/api/scores/{sid}/share/status")
def api_score_share_status(sid: str):
    """v0.42.0：后台公网发布进度（pending / ok / err / unknown）。"""
    p = _score_path(sid)
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=404, detail="曲谱不存在")
    tok = str((d.get("share") or {}).get("token") or "")
    if not tok:
        raise HTTPException(status_code=404, detail="这份谱没有开启分享")
    pub_url = GHP.public_url(tok) if GHP.configured() else ""
    st = _share_pub_get(tok)
    state = str(st.get("state") or "")
    if not state:
        state = "unknown" if pub_url else "err"
    return {"ok": True, "token": tok, "state": state,
            "error": str(st.get("err") or "") if state == "err" else "",
            "publicUrl": pub_url, "url": pub_url, "shared": True}


@app.delete("/api/scores/{sid}/share")
def api_score_unshare(sid: str):
    """取消分享：链接立刻失效（不可恢复，需要时再点分享会生成新链接）。"""
    p = _score_path(sid)
    try:
        with _SHARE_LOCK:
            d = json.loads(p.read_text(encoding="utf-8"))
            tok = str((d.get("share") or {}).get("token") or "")
            if "share" in d:
                d.pop("share", None)
                tmp_p = p.with_suffix(".tmp")
                tmp_p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
                tmp_p.replace(p)
            if tok:
                _share_drop_token(tok)
            _share_drop_sid(sid)
        return {"ok": True, "id": sid, "shared": False}
    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="取消分享失败")


@app.get("/api/share/{token}")
def api_share_get(token: str):
    """分享页的数据接口（给二次开发 / 小程序 / 网页嵌入用）。"""
    blob = _share_resolve(token)
    pl = _share_payload(blob)
    pl["ok"] = True
    pl["token"] = token
    pl["publicUrl"] = GHP.public_url(token) if GHP.configured() else ""
    return pl


@app.get("/s/{token}")
def share_page(token: str, dl: int = 0):
    """只读分享页。?dl=1 → 作为独立 HTML 文件下载（发微信 / QQ，离线也能看简谱、试听）。"""
    blob = _share_resolve(token)
    pl = _share_payload(blob)
    try:
        import share_page as SHP
        html = SHP.build_share_html(pl)
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="分享页生成失败")
    headers = {"Cache-Control": "no-store"}
    if dl:
        fn = re.sub(r'[\\/:*?"<>|\r\n\t]+', '_', str(pl.get("title") or "曲谱")).strip()[:60] or "曲谱"
        headers["Content-Disposition"] = (
            'attachment; filename="pickscore-share.html"; filename*=UTF-8\'\''
            + quote(fn + "-谱刻分享.html"))
    return HTMLResponse(html, headers=headers)


class ScoreRenameIn(BaseModel):
    title: str = ""


def _score_rename(sid: str, raw_title: str):
    """v0.42.0：曲谱库改名——只改 title（顶层 + result.title），不动 updatedAt，列表顺序不变。"""
    p = _score_path(sid)
    title = re.sub(r"\s+", " ", str(raw_title or "")).strip()[:60]
    if not title:
        raise HTTPException(status_code=400, detail="曲名不能为空")
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        d["title"] = title
        res = d.get("result")
        if isinstance(res, dict):
            res["title"] = title
            # ABC 谱头 T: 行（五线谱每页顶部印的曲名）
            abc = res.get("abc")
            if isinstance(abc, str) and re.search(r"^T:.*$", abc, flags=re.M):
                res["abc"] = re.sub(r"^T:.*$", lambda m: "T:" + title, abc, count=1, flags=re.M)
            # 简谱 SVG / MusicXML 共用一次分谱（v0.48.0：以前两处各跑一次 split_hands）
            _ren_notes = res.get("notes") or []
            _ren_hs = (HM.split_hands(_ren_notes, hand_span=_hand_span(res.get("handSpan")))
                       if _ren_notes else None)
            # 简谱 SVG 的标题字重新渲染（失败不影响改名本身，保留旧 SVG）
            try:
                import jianpu as JI
                _notes = _ren_notes
                if _notes:
                    _ts = res.get("timeSig") or {}
                    _g = int(res.get("gridSubdiv") or 4)
                    _sub = 12 if _g >= 12 else (8 if _g >= 8 else 4)
                    res["jianpuSvg"] = JI.render_jianpu(
                        _notes, bpm=float(res.get("bpm") or 100),
                        key_name=res.get("keyName") or "C",
                        time_sig=(int(_ts.get("beats", 4)), int(_ts.get("unit", 4))),
                        width=CFG["jianpu_width"], title=title, sub=_sub,
                        hand=_hand_mode(res.get("hand"), True),
                        chords=[{"start": c.get("start"), "label": c.get("label")}
                                for c in (res.get("chords") or [])],
                        tempo_marks=dict(res.get("tempoMarks") or {}),
                        bars_per_line=max(0, min(32, int(res.get("barsPerLine") or 0))),
                        hand_span=_hand_span(res.get("handSpan")),
                        finger=bool(res.get("finger")),
                        lyrics=str(res.get("lyrics") or ""),
                        marks=dict(res.get("marks") or {}), hands=_ren_hs,
                        ensemble=_jp_ensemble(res.get("jpEnsemble")))
            except Exception:
                traceback.print_exc()
            # MusicXML 里的曲名（专业谱面视图 / 导出用）；老条目没存 musicxml 的不重出
            if res.get("musicxml"):
                _xstem = None
                try:
                    _notes = _ren_notes
                    _ts = res.get("timeSig") or {}
                    _beats, _unit = int(_ts.get("beats", 4)), int(_ts.get("unit", 4))
                    _g = int(res.get("gridSubdiv") or 4)
                    _sub = 12 if _g >= 12 else (8 if _g >= 8 else 4)
                    _bpm = float(res.get("bpm") or 100)
                    try:
                        _fifths = fifths_of(res.get("keyName") or "C")
                    except Exception:
                        _fifths = 0
                    _xstem = pathlib.Path(tempfile.mkdtemp(dir=TMP)) / "ren"
                    if _notes:
                        res["musicxml"] = build_musicxml(
                            _notes, _bpm, _xstem,
                            pedals=res.get("pedals") or [], fifths=_fifths,
                            time_sig=(_beats, _unit), grid_times=res.get("gridTimes") or None,
                            title=title, flat=_fifths < 0, chords=res.get("chords") or [],
                            sub=_sub, tempo_marks=dict(res.get("tempoMarks") or {}),
                            hand=_hand_mode(res.get("hand"), True),
                            hand_span=_hand_span(res.get("handSpan")), hands=_ren_hs)
                except Exception:
                    traceback.print_exc()
                finally:
                    if _xstem is not None:
                        shutil.rmtree(_xstem.parent, ignore_errors=True)
        tmp_p = p.with_suffix(".tmp")
        tmp_p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        tmp_p.replace(p)
        _stok = str((d.get("share") or {}).get("token") or "")
        if re.fullmatch(r"[0-9a-f]{12}", _stok):
            try:
                _share_publish_bg(d, _stok)         # v0.42.0：改名的已分享曲谱后台同步公网页（不阻塞改名）
            except Exception:
                traceback.print_exc()
    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="改名失败")
    # v0.76.0：把重渲染后的谱面一起回给前端，改名后当前页的五线谱 / 简谱 / 专业谱面
    # 立即换成新曲名，不用等下一次 rebuild，也避免旧页面再把旧标题写回去。
    out = {"ok": True, "id": sid, "title": title}
    if isinstance(d.get("result"), dict):
        for _k in ("abc", "jianpuSvg", "musicxml"):
            if isinstance(d["result"].get(_k), str):
                out[_k] = d["result"][_k]
    return out


@app.patch("/api/scores/{sid}")
def api_score_rename(sid: str, body: ScoreRenameIn):
    return _score_rename(sid, body.title)


@app.post("/api/scores/{sid}/rename")
def api_score_rename_post(sid: str, body: ScoreRenameIn):
    return _score_rename(sid, body.title)


def _hand_mode(hand, left_hand=True) -> str:
    """左右手分谱开关归一化：both（合谱）/ right（右手分谱）/ left（左手分谱）。

    v0.42.0 起前端传 hand；v0.42.0 的老前端只传 leftHand（布尔），按它换算：
    leftHand=False → right。两者都没给 → both。
    """
    h = str(hand or "").strip().lower()
    if h in ("both", "right", "left"):
        return h
    return "both" if left_hand else "right"


def _hand_span(v) -> int:
    """手型跨度归一化（v0.42.0；v0.42.0 起上限为一个八度）：空 / 非法 / <=0 → 12（一个八度，1·3·5 指法）。"""
    try:
        return HM.norm_span(v)
    except Exception:
        return HM.HAND_SPAN_MAX


def _jp_ensemble(v) -> int:
    """v0.78.0 简谱版式：1 = 标准按五线谱双行（默认）；2 / 3 = 多手联弹每手最多 2 / 3 行。"""
    try:
        n = int(v or 1)
    except Exception:
        n = 1
    return max(1, min(3, n))


class PrintIn(BaseModel):
    notes: list = []
    bpm: float = 100
    keyName: str = "C"
    timeSig: dict = {"beats": 4, "unit": 4}
    title: str = "曲谱"
    width: int = 0
    gridSubdiv: int = 4
    chords: list = []          # 和弦符号（{start,label}），打印版也要带着
    tempoMarks: dict = {}      # 速度记号 {bar: "rit"|"accel"}，打印版也要带着
    leftHand: bool = True      # 旧字段（v0.42.0）：False = 只出右手，等价 hand="right"
    hand: str = ""             # both / right / left（v0.42.0 左右手分谱）
    barsPerLine: int = 0       # v0.42.0 每行固定小节数（0=自动）
    handSpan: int = 0          # v0.42.0 手型跨度（极限半音数，默认 / 上限 12 = 一个八度，1·3·5 指法）
    finger: bool = False       # v0.42.0 指法标注（1–5 指小数字）
    lyrics: str = ""           # v0.42.0 歌词（出版级简谱：按音对齐）
    marks: dict = {}           # v0.42.0 曲式记号：repeat / volta / jumps
    jpEnsemble: int = 1        # v0.78.0 简谱版式：1 标准双行 / 2、3 多手联弹（每手行数）
    handHint: bool = True      # v0.80.0 简谱合手提示色（橙=合手 / 蓝=左手 / 淡色对齐条）


@app.post("/api/jianpu-print")
async def api_jianpu_print(body: PrintIn):
    """把已经排好的音符重新排成 A4 分页简谱 HTML（浏览器 Ctrl+P 就能存 PDF）。
    只做排版、不碰音频，所以很快，也不用排队。"""
    try:
        import jianpu as JI
        hm = _hand_mode(body.hand, body.leftHand)
        hspan = _hand_span(body.handSpan)
        width = int(body.width or CFG.get("jianpu_width", 1120))
        ts = (int(body.timeSig.get("beats", 4)), int(body.timeSig.get("unit", 4)))
        _bpl = max(0, min(32, int(body.barsPerLine or 0)))
        _ens = _jp_ensemble(body.jpEnsemble)
        # 190mm 版心 ÷ 1120px → 277mm 版心高 ≈ 1630px
        page_h = int(round(1630 * (1120.0 / width)))
        notes = [{k: n[k] for k in ("start", "dur", "midi", "vel", "trip", "tpos", "tb", "tupl", "fixHand") if k in n} for n in body.notes]
        pages = await run_in_threadpool(
            lambda: JI.render_jianpu(notes, bpm=float(body.bpm), key_name=body.keyName,
                                     time_sig=ts, width=width, title=body.title[:60],
                                     page_height=page_h, hand=hm,
                                     sub=(12 if int(body.gridSubdiv or 4) >= 12
                                          else (8 if int(body.gridSubdiv or 4) >= 8 else 4)),
                                     chords=[{"start": c.get("start"), "label": c.get("label")}
                                             for c in (body.chords or [])],
                                     tempo_marks=dict(body.tempoMarks or {}),
                                     bars_per_line=_bpl, hand_span=hspan,
                                     finger=bool(body.finger),
                                     lyrics=str(body.lyrics or "")[:4000],
                                     marks=dict(body.marks or {}),
                                     ensemble=_ens, hand_hint=bool(body.handHint)))
        if isinstance(pages, str):
            pages = [pages]
        blocks = "\n".join(f'<div class="page">{p}</div>' for p in pages)
        _suf = {"right": " · 右手分谱", "left": " · 左手分谱"}.get(hm, "")
        html = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>{body.title[:60]}{_suf} · 简谱</title>
<style>
@page {{ size: A4 portrait; margin: 10mm; }}
html,body {{ margin:0; padding:0; background:#fff; }}
.page {{ width:190mm; margin:0 auto; page-break-after:always; break-after:page; }}
.page:last-child {{ page-break-after:auto; break-after:auto; }}
.page svg {{ width:100%; height:auto; display:block; }}
@media screen {{
  body {{ background:#eef1f6; padding:14px 0; }}
  .page {{ background:#fff; box-shadow:0 2px 14px rgba(20,30,60,.14); margin-bottom:16px; }}
}}
</style></head><body>
{blocks}
<script>window.addEventListener('load',function(){{ setTimeout(function(){{ window.print(); }}, 350); }});</script>
</body></html>"""
        return HTMLResponse(html)
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


class RebuildIn(BaseModel):
    notes: list = []
    bpm: float = 100
    keyName: str = "C"
    keyFifths: int = None      # 不给就按 keyName 反查，别默认成 0（那是 C 大调）
    timeSig: dict = {"beats": 4, "unit": 4}
    title: str = "未命名"
    pedals: list = []
    musicxml: bool = False
    gridTimes: list = []
    chords: list = []
    gridSubdiv: int = 4        # 一格 = 1/gridSubdiv 拍（4=十六分，8=三十二分）
    tempoMarks: dict = {}      # {小节号(0基): 'rit'|'accel'}，改谱后标回谱面
    scoreId: str = ""          # 来自曲谱库的话带上 id，改完顺手把库里那份也更新
    autoSave: bool = False     # 只有「用户刚传了一份 MIDI」才允许自动建档；
                               # 改谱重排、批处理、打印预览都不许往库里塞东西
    leftHand: bool = True      # 旧字段（v0.42.0）：False = 只出右手，等价 hand="right"
    hand: str = ""             # both / right / left（v0.42.0 左右手分谱；空 = 看 leftHand）
    barsPerLine: int = 0       # v0.42.0 每行固定小节数（0=自动）
    handSpan: int = 0          # v0.42.0 手型跨度（极限半音数，默认 / 上限 12 = 一个八度，1·3·5 指法）
    finger: bool = False       # v0.42.0 指法标注（简谱数字上方标 1–5 指）
    lyrics: str = ""           # v0.42.0 歌词（按音对齐到旋律声部）
    marks: dict = {}           # v0.42.0 曲式记号：repeat / volta / jumps
    jpEnsemble: int = 1        # v0.78.0 简谱版式：1 标准双行 / 2、3 多手联弹（每手行数）
    handHint: bool = True      # v0.80.0 简谱合手提示色（橙=合手 / 蓝=左手 / 淡色对齐条）


@app.post("/api/rebuild")
async def api_rebuild(body: RebuildIn):
    """在线改谱：前端把改过的 notes 发回来，重排 ABC 与简谱（可选 MusicXML）。

    不碰音频、不进转录队列，改一个音也就几十毫秒。改错音之所以能立刻看到
    结果，是因为谱面本来就是从 notes 现算的 —— 只要 notes 变了，排版跟着变。
    """
    try:
        bpm = float(body.bpm or 100)
        # 12 格/拍是 MIDI 带三连音时前端给的网格（十六分 3 格、三连音 4 格），
        # 这里以前一律 >=8 就压成 8，前端传来 12 会被静默降级，整首节奏错位。
        _g = int(body.gridSubdiv or 4)
        sub = 12 if _g >= 12 else (8 if _g >= 8 else 4)
        unit_s = 60.0 / bpm / float(sub)   # 一格多少秒
        notes = []
        for n in body.notes[:20000]:
            try:
                mi = int(round(float(n["midi"])))
            except Exception:
                continue
            if not (21 <= mi <= 108):
                continue
            if n.get("dur") is not None:
                # 前端改谱回传的就是当前网格单位（十六分或三十二分格）
                try:
                    st = int(round(float(n["start"])))
                    du = int(round(float(n["dur"])))
                except Exception:
                    continue
            else:
                # 只有秒的输入（外部调用 / 手写测试）按秒换算成格
                try:
                    s0 = float(n["start"])
                    s1 = float(n.get("end", s0 + unit_s))
                except Exception:
                    continue
                st = int(round(s0 / unit_s))
                du = int(round((s1 - s0) / unit_s))
            item = {"start": max(0, st), "dur": max(1, du), "midi": mi,
                    "vel": int(n.get("vel", n.get("velocity", 80)) or 80)}
            # 三连音的三个字段必须原样带回去：谱面靠 tb/tpos 决定它落在拍内哪一格、
            # build_abc / MusicXML / 简谱 三处都靠 trip 决定要不要画「3」。
            # 以前不透传，改一个无关的音就把整首的三连音抹平了。
            # trip 是「组号」不是布尔：简谱按它分组画括号，全压成 True 的话
            # 整首的三连音会被并成一组，只有第一个括号画得出来。
            if n.get("trip"):
                try:
                    item["trip"] = max(1, int(n["trip"]))
                except Exception:
                    item["trip"] = 1
                for k in ("tpos", "tb"):
                    if n.get(k) is not None:
                        item[k] = int(n[k])
            # 五连音 / 七连音同样要原样带回去，否则改一个音就退化成不规则的十六分
            if n.get("tupl"):
                try:
                    _t = int(n["tupl"])
                    if _t in (5, 7):
                        item["tupl"] = _t
                        for k in ("tpos", "tb"):
                            if n.get(k) is not None:
                                item[k] = int(n[k])
                except Exception:
                    pass
            if n.get("orn"):
                item["orn"] = n["orn"]
            if n.get("gr"):
                try:
                    item["gr"] = [int(x) for x in n["gr"]][:4]
                except Exception:
                    pass
            # v0.42.0：手动改左右手（1 右 / 2 左）必须原样带回去，
            # 不然改个音高就把用户手动锁定的手别冲掉，谱面/试听又跳回自动。
            try:
                _fh = int(n.get("fixHand") or 0)
            except Exception:
                _fh = 0
            if _fh in (1, 2):
                item["fixHand"] = _fh
            notes.append(item)
        if not notes:
            raise HTTPException(status_code=400, detail="没有可用音符")

        ts = (int(body.timeSig.get("beats", 4)), int(body.timeSig.get("unit", 4)))
        fifths = (int(body.keyFifths) if body.keyFifths is not None
                  else fifths_of(body.keyName))
        key_sig = dict((l, 1) for l in sig_letters(fifths))
        # v0.76.0：已有曲谱以曲谱库保存的曲名为准（改名接口是唯一改名入口）。
        # 以前这里直接用前端 body.title：刷新前打开的旧页面还拿着数字文件名，
        # 它一改谱 / 重建就会把刚改好的新曲名覆盖回旧名。
        _sid = body.scoreId if re.fullmatch(r"[0-9A-Za-z_-]{1,64}", body.scoreId or "") else ""
        _sp = (SCORE_DIR / (_sid + ".json")) if _sid else None
        _blob0 = None
        if _sp is not None and _sp.exists():
            try:
                _blob0 = json.loads(_sp.read_text(encoding="utf-8"))
            except Exception:
                _blob0 = None
        _canon_title = ""
        if isinstance(_blob0, dict):
            _canon_title = str(_blob0.get("title") or
                               ((_blob0.get("result") or {}).get("title")) or "").strip()[:60]
        title = (_canon_title or (body.title or "未命名"))[:60]
        hm = _hand_mode(body.hand, body.leftHand)      # both / right / left
        _bpl = max(0, min(32, int(body.barsPerLine or 0)))   # v0.42.0 每行固定小节数
        hspan = _hand_span(body.handSpan)                    # v0.42.0 手型跨度
        _ens = _jp_ensemble(body.jpEnsemble)                 # v0.78.0 简谱版式（1 标准双行）
        # v0.61.0：重排结果缓存。key 覆盖所有影响输出（含缓存/标题/歌词/曲式记号/固定小节数 /
# 指法 / 手型跨度 / 字体宽度配置）的字段；autoSave / 分享刷新等副作用在缓存命中后照常执行。
        _rkey_payload = {
            "notes": notes, "bpm": round(bpm, 6), "keyName": body.keyName or "C",
            "fifths": fifths, "ts": ts, "title": title,
            "pedals": body.pedals or [], "chords": body.chords or [],
            "gridTimes": body.gridTimes or [], "tempoMarks": dict(body.tempoMarks or {}),
            "sub": sub, "hand": hm, "bpl": _bpl, "hspan": hspan,
            "finger": bool(body.finger), "lyrics": str(body.lyrics or "")[:4000],
            "marks": dict(body.marks or {}), "width": CFG["jianpu_width"],
            "ens": _ens, "jpLayoutVer": "arc-v3", "handHint": bool(body.handHint),
        }
        _rkey = hashlib.sha1(json.dumps(
            _rkey_payload, sort_keys=True, ensure_ascii=False, default=str,
            separators=(",", ":")).encode("utf-8")).hexdigest()
        _rhit = _REBUILD_CACHE.get(_rkey)
        if _rhit is not None:
            _REBUILD_CACHE.move_to_end(_rkey)
            abc, abc_map, svg, xml = _rhit
        else:
            # v0.48.0 性能：三套谱面共用一次 split_hands（见 transcribe 同处注释）；
            # 放线程池里算，避免长曲 200 ms 的计算卡住事件循环（健康检查 / 进度轮询）。
            _hs_all = await run_in_threadpool(lambda: HM.split_hands(notes, hand_span=hspan))
            _hs_order = sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"]))
            _hs_abc = [_hs_all[i] for i in _hs_order]

            abc, abc_map = await run_in_threadpool(
                lambda: build_abc(notes, title=title, key_name=body.keyName or "C",
                                  key_sig=key_sig, bpm=bpm, time_sig=ts,
                                  flat=fifths < 0, trace=True,
                                  pedals=body.pedals or [], chords=body.chords or [],
                                  sub=sub, tempo_marks=dict(body.tempoMarks or {}),
                                  hand=hm, hand_span=hspan, hands=_hs_abc))
            svg = None
            try:
                import jianpu as JI
                svg = await run_in_threadpool(
                    lambda: JI.render_jianpu(notes, bpm=bpm, key_name=body.keyName or "C",
                                             time_sig=ts, width=CFG["jianpu_width"],
                                             title=title, sub=sub, hand=hm,
                                             chords=[{"start": c.get("start"), "label": c.get("label")}
                                                     for c in (body.chords or [])],
                                             tempo_marks=dict(body.tempoMarks or {}),
                                             bars_per_line=_bpl, hand_span=hspan,
                                             finger=bool(body.finger),
                                             lyrics=str(body.lyrics or "")[:4000],
                                             marks=dict(body.marks or {}), hands=_hs_all,
                                             ensemble=_ens, hand_hint=bool(body.handHint)))
            except Exception:
                traceback.print_exc()
            # 改完谱一定要重出 MusicXML：专业谱面视图（Verovio）和导出都读它，
            # 不重出的话改完的音只有五线谱/简谱是新的，印刷稿还是老样子。
            xml = None
            _xml_stem = None
            try:
                # mkdtemp 会建一个 tmpXXXX 目录，以前只把里面的 edit 当 path_stem 用，
                # 这个父目录从头到尾没人删 —— 前端每改一次谱就留一个空目录，实测攒了
                # 224 个（40 MB）。用完连同父目录一起删。
                _xml_stem = pathlib.Path(tempfile.mkdtemp(dir=TMP)) / "edit"
                xml = await run_in_threadpool(
                    lambda: build_musicxml(notes, bpm, _xml_stem, pedals=body.pedals or [],
                                           fifths=fifths, time_sig=ts,
                                           grid_times=body.gridTimes or None,
                                           title=title, flat=fifths < 0,
                                           chords=body.chords or [], sub=sub,
                                           tempo_marks=dict(body.tempoMarks or {}), hand=hm,
                                           hand_span=hspan, hands=_hs_all))
            except Exception:
                traceback.print_exc()
            finally:
                if _xml_stem is not None:
                    shutil.rmtree(_xml_stem.parent, ignore_errors=True)
            # v0.61.1：只缓存完整结果；简谱 / MusicXML 某一步临时失败时不能把残缺结果写进缓存
            if svg is not None and xml is not None:
                _REBUILD_CACHE[_rkey] = (abc, abc_map, svg, xml)
                while len(_REBUILD_CACHE) > _REBUILD_CACHE_MAX:
                    _REBUILD_CACHE.popitem(last=False)
        # 曲谱库同步：从库里打开的就刷新那条；MIDI 直传 / 本地识别没有 id 的，
        # 第一次 rebuild 顺手建一条，之后前端记着这个 id，改一个音只更新不新增。
        # _sid / _sp / _blob0 已在渲染前解析（v0.76.0：已有曲谱用库内 canonical title）。
        try:
            if _sp is not None and _sp.exists():
                _blob = _blob0 if isinstance(_blob0, dict) else json.loads(_sp.read_text(encoding="utf-8"))
                _res = _blob.get("result") or {}
                _res.update({
                    "title": title,
                    "notes": notes,
                    "bpm": round(bpm),
                    "keyName": body.keyName or "C",
                    "timeSig": {"beats": ts[0], "unit": ts[1]},
                    "abc": abc,
                    "abcMap": abc_map,
                    "jianpuSvg": svg,
                    "chords": body.chords or [],
                    "tempoMarks": dict(body.tempoMarks or {}),
                    "gridSubdiv": sub,
                    "hand": hm,
                    "handSpan": hspan,
                    "barsPerLine": _bpl,
                    "finger": bool(body.finger),   # v0.42.0 指法标注
                    "lyrics": str(body.lyrics or "")[:4000],       # v0.42.0 歌词
                    "marks": dict(body.marks or {}),               # v0.42.0 反复 / 跳房子 / 跳转
                    "jpEnsemble": _ens,                            # v0.78.0 简谱版式
                })
                if xml is not None:
                    _res["musicxml"] = xml
                _blob["result"] = _res
                _blob["title"] = title
                _blob["noteCount"] = len(notes)
                _blob["bpm"] = round(bpm)
                _blob["updatedAt"] = time.time()
                _sp.write_text(json.dumps(_blob, ensure_ascii=False), encoding="utf-8")
                # v0.42.0：改过 / 重排的已分享曲谱，公网分享页跟着刷新
                _stok = str((_blob.get("share") or {}).get("token") or "")
                if re.fullmatch(r"[0-9a-f]{12}", _stok):
                    _share_publish_bg(_blob, _stok)     # v0.42.0：后台刷新公网分享页，不等 GitHub 网络
            elif body.autoSave and not _sid and notes:
                _sid = score_save({
                    "notes": notes,
                    "bpm": round(bpm),
                    "keyName": body.keyName or "C",
                    "timeSig": {"beats": ts[0], "unit": ts[1]},
                    "abc": abc,
                    "abcMap": abc_map,
                    "jianpuSvg": svg,
                    "musicxml": xml,
                    "chords": body.chords or [],
                    "tempoMarks": dict(body.tempoMarks or {}),
                    "gridSubdiv": sub,
                    "gridTimes": body.gridTimes or [],
                    "pedals": body.pedals or [],
                    "totalUnits": max(n["start"] + n["dur"] for n in notes),
                    "title": title,
                    "hand": hm,
                    "handSpan": hspan,
                    "barsPerLine": _bpl,
                    "finger": bool(body.finger),
                    "lyrics": str(body.lyrics or "")[:4000],
                    "marks": dict(body.marks or {}),
                    "jpEnsemble": _ens,
                }, title=title, audio_sha1="midi:" + hashlib.sha1(
                    json.dumps([(n["start"], n["dur"], n["midi"]) for n in notes[:400]],
                               separators=(",", ":")).encode()).hexdigest()[:12])
        except Exception:
            traceback.print_exc()
        return {"ok": True, "title": title, "abc": abc, "abcMap": abc_map, "jianpuSvg": svg, "musicxml": xml,
                "notes": notes, "bpm": round(bpm), "chords": body.chords or [],
                "gridSubdiv": sub,
                    "tempoMarks": dict(body.tempoMarks or {}),
                "scoreId": _sid, "hand": hm, "barsPerLine": _bpl, "handSpan": hspan,
                "finger": bool(body.finger),
                "lyrics": str(body.lyrics or "")[:4000], "marks": dict(body.marks or {}),
                "jpEnsemble": _ens,
                "totalUnits": max(n["start"] + n["dur"] for n in notes)}
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/transcribe")
async def api_transcribe(file: UploadFile = File(...), engine: str = "auto",
                         separate: str = "0", mode: str = "fast", job: str = "",
                         title: str = ""):
    # v0.80.0 资源护栏：启动重任务前先看当前可用内存 / 磁盘，低于安全线直接给可读提示，
    # 不让系统在内存耗尽时杀进程（手机端尤其重要）。
    _pre_hw = _current_hw()
    try:
        _pre_mem = float(_pre_hw.get("memAvailGB") or 0)
        _pre_disk = float(_pre_hw.get("diskFreeGB") or 0)
    except Exception:
        _pre_mem, _pre_disk = 0.0, 0.0
    if _pre_mem and _pre_mem < 0.6:
        raise HTTPException(status_code=503,
                            detail="设备可用内存不足（仅剩 %.2f GB），为避免卡死已拦截本次转谱：请先关闭其他应用或把并行任务数调到 1 后重试" % _pre_mem)
    if _pre_disk and _pre_disk < 0.5:
        raise HTTPException(status_code=503,
                            detail="磁盘可用空间不足（仅剩 %.2f GB），无法安全缓存音频与模型，请清理磁盘后重试" % _pre_disk)
    work = pathlib.Path(tempfile.mkdtemp(dir=TMP))

    def _p(stage, label, extra=None):
        if pg_cancelled(job):
            raise JobCancelled()
        pg_set(job, stage, label, extra)

    try:
        with guard_job("transcribe", job=job):
            _p("upload", "接收文件…")
            src = work / ("orig" + _safe_suffix(file.filename))
            cap = int(CFG.get("max_upload_mb", 300)) * 1024 * 1024
            got = 0
            h = hashlib.sha1()
            with open(src, "wb") as f:
                while True:
                    chunk = await file.read(1 << 20)
                    if not chunk:
                        break
                    if pg_cancelled(job):
                        raise JobCancelled()
                    got += len(chunk)
                    if got > cap:
                        raise HTTPException(status_code=413,
                                            detail="文件超过 %.0f MB 上限" % (cap / 1048576))
                    h.update(chunk)
                    f.write(chunk)
            if got == 0:
                raise HTTPException(status_code=400, detail="文件是空的")

            # 曲名优先用调用方给的（文件名常是拼音/哈希，谱头会很难看）
            title = (title or "").strip()[:80] or \
                pathlib.Path(file.filename or "未命名").stem[:80]
            _sha1 = h.hexdigest()
            if pg_cancelled(job):
                raise JobCancelled()
            key = _cache_key(_sha1, engine, separate, mode, title)
            hit = cache_get(key)
            if hit is not None:
                _p("done", "命中缓存，直接出谱")
                hit["ok"] = True
                hit["cached"] = True
                if not hit.get("scoreId"):
                    try:
                        hit["scoreId"] = score_save(hit, title=title, audio_sha1=_sha1)
                        cache_put(key, hit)
                    except Exception:
                        traceback.print_exc()
                try:
                    pg_set(job, "done", "命中缓存，直接出谱",
                           {"scoreId": hit.get("scoreId")} if hit.get("scoreId") else None)
                except Exception:
                    pass
                return JSONResponse(hit)

            _p("decode", "转成 44.1k 单声道 wav…")
            wav = await run_in_threadpool(
                lambda: to_wav(src, work / "in.wav", cancel=lambda: pg_cancelled(job)))
            if pg_cancelled(job):
                raise JobCancelled()
            result = await run_in_threadpool(
                lambda: transcribe(wav, title=title, engine=engine, separate=separate,
                                   mode=mode, progress=_p, cancel=lambda: pg_cancelled(job)))
            if pg_cancelled(job):
                raise JobCancelled()                # 收尾前再确认一次：已取消就别保存曲谱 / 缓存
            result["ok"] = True
            try:
                result["scoreId"] = score_save(result, title=title, audio_sha1=_sha1)
            except Exception:
                traceback.print_exc()
            try:
                pg_set(job, "done", "转谱完成",
                       {"scoreId": result.get("scoreId")} if result.get("scoreId") else None)
            except Exception:
                pass
            cache_put(key, result)
            return JSONResponse(result)
    except JobCancelled:
        LOG.info("转谱任务被用户取消 job=%s", job)
        raise HTTPException(status_code=499, detail="已取消")
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        LOG.exception("转录失败")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if not CFG.get("keep_tmp"):
            shutil.rmtree(work, ignore_errors=True)


class UrlIn(BaseModel):
    url: str  # 视频/音频链接
    engine: str = "auto"
    separate: str = "0"
    mode: str = "fast"


@app.post("/api/from-url")
async def api_from_url(body: UrlIn, job: str = ""):
    work = pathlib.Path(tempfile.mkdtemp(dir=TMP))

    def _p(stage, label, extra=None):
        if pg_cancelled(job):
            raise JobCancelled()
        pg_set(job, stage, label, extra)

    try:
        with guard_job("from-url", job=job):
            _p("upload", "从链接下载音频…")
            if len(body.url or "") > 2000:
                raise HTTPException(status_code=400, detail="链接太长")
            media = await run_in_threadpool(
                lambda: download_audio(body.url.strip(), work, cancel=lambda: pg_cancelled(job)))
            _p("decode", "转成 44.1k 单声道 wav…")
            wav = await run_in_threadpool(
                lambda: to_wav(media, work / "in.wav", cancel=lambda: pg_cancelled(job)))

            h = hashlib.sha1()
            with open(wav, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            _sha1 = h.hexdigest()
            if pg_cancelled(job):
                raise JobCancelled()
            key = _cache_key(_sha1, body.engine or "auto", body.separate, body.mode)
            hit = cache_get(key)
            if hit is not None:
                hit["ok"] = True
                hit["cached"] = True
                if not hit.get("scoreId"):
                    try:
                        hit["scoreId"] = score_save(hit, title=hit.get("title") or "来自链接",
                                                    audio_sha1=_sha1)
                        cache_put(key, hit)
                    except Exception:
                        traceback.print_exc()
                try:
                    pg_set(job, "done", "命中缓存，直接出谱",
                           {"scoreId": hit.get("scoreId")} if hit.get("scoreId") else None)
                except Exception:
                    pass
                return JSONResponse(hit)

            result = await run_in_threadpool(
                lambda: transcribe(wav, title="来自链接", engine=body.engine or "auto",
                                   separate=body.separate, mode=body.mode, progress=_p,
                                   cancel=lambda: pg_cancelled(job)))
            if pg_cancelled(job):
                raise JobCancelled()                # 收尾前再确认：已取消就别保存曲谱 / 缓存
            result["ok"] = True
            try:
                result["scoreId"] = score_save(result, title="来自链接", audio_sha1=_sha1)
            except Exception:
                traceback.print_exc()
            try:
                pg_set(job, "done", "转谱完成",
                       {"scoreId": result.get("scoreId")} if result.get("scoreId") else None)
            except Exception:
                pass
            cache_put(key, result)
            return JSONResponse(result)
    except JobCancelled:
        LOG.info("链接转谱任务被用户取消 job=%s", job)
        raise HTTPException(status_code=499, detail="已取消")
    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        LOG.exception("链接转录失败")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if not CFG.get("keep_tmp"):
            shutil.rmtree(work, ignore_errors=True)


# ============================================================
# 本地音色样本（v0.42.0）：试听的「真实音色」不再依赖外网
#   外网音源站（tonejs.github.io / cdn.jsdelivr.net/gh / raw.githubusercontent）
#   在部分网络不可达（实测用户本机：DNS 失败或超时）。以前前端取 29 个锚点样本
#   要卡「正在取真实音色 4/29」两分钟以上才退回合成音。
#   这里用本地 SoundFont（cache/sf/GeneralUser.sf2，30 MB，tinysoundfont 渲染）在
#   服务端合成锚点样本 WAV，同源返回：离线可用、单条毫秒级。没有音源文件 / 没装
#   tinysoundfont 时 404，前端自动回退到外网样本或内置合成，不影响其它功能。
# ============================================================
SAMPLE_SR = 32000
# v0.69.0：6 种真实钢琴的离线逐键采样随前端打包（web/samples/<timbre>/*.mp3），
# 后端没有对应 SoundFont；这里映射到 0 号钢琴，只在本机离线样本缺失时提供同源兜底。
SAMPLE_PRESETS = {
    "piano": 0, "epiano": 4, "strings": 48, "guzheng": 107, "musicbox": 10,
    "steinway": 0, "kawai_grand": 0, "yamaha_grand": 0,
    "yamaha_hall": 0, "kawai": 0, "knight": 0,
    # v0.77.0：新增音色兜底映射（VCSL 真实钢琴在样本缺失时回退 0 号钢琴；其余走 GeneralUser 对应音色）
    "yamaha_upright": 0, "kawai_legacy": 0,
    "bright_grand": 1, "electric_grand": 2, "honkytonk": 3,
    "harpsichord": 6, "vibraphone": 11, "church_organ": 19,
    "orchestral_harp": 46, "violin": 40, "cello": 42, "flute": 73, "clarinet": 71,
}
SAMPLE_DIR = CACHE_DIR / "sf_samples"
_SMP = {"lock": threading.Lock(), "synth": None, "sfid": None, "tried": False}


def _sample_sf_path():
    for p in (CACHE_DIR / "sf" / "GeneralUser.sf2", TMP / "GeneralUser.sf2"):
        if p.exists():
            return p
    return None


def _sample_synth():
    """懒加载 SoundFont（按字节流读入：Windows 下中文路径直接传路径会加载失败）。"""
    if _SMP["synth"] is not None:
        return _SMP["synth"]
    if _SMP["tried"]:
        return None
    _SMP["tried"] = True
    p = _sample_sf_path()
    if not p:
        return None
    try:
        from tinysoundfont import Synth
        s = Synth(samplerate=SAMPLE_SR, gain=0)
        _SMP["sfid"] = s.sfload(p.read_bytes())
        _SMP["synth"] = s
        return s
    except Exception as e:
        LOG.warning("本地音色库不可用，试听回退外网/合成音色：%s", e)
        return None


def _render_sample_wav(timbre, midi, secs=2.0):
    """单音渲染成 32 kHz 单声道 16-bit WAV；尾部淡出 + 归一到 0.9，避免不同音之间忽大忽小。"""
    import numpy as np
    import io
    import wave
    with _SMP["lock"]:
        s = _sample_synth()
        if s is None:
            return None
        try:
            s.program_select(0, _SMP["sfid"], 0, SAMPLE_PRESETS[timbre])
            s.control_change(0, 7, 120)
            s.control_change(0, 10, 64)
            s.noteon(0, int(midi), 100)
            block = 512
            n = int(secs * SAMPLE_SR) // block
            buf = np.zeros((block, 2), dtype=np.float32)
            mv = memoryview(buf)
            chunks = []
            for i in range(n):
                if i == n - 8:
                    s.noteoff(0, int(midi))
                m = s.generate(block, mv)
                chunks.append(np.frombuffer(m, dtype=np.float32).reshape(block, 2).copy())
            s.notes_off(0)
        except Exception as e:
            LOG.warning("本地音色渲染失败 timbre=%s midi=%s：%s", timbre, midi, e)
            return None
    a = np.concatenate(chunks).mean(axis=1)
    fade = int(0.12 * SAMPLE_SR)
    a[-fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    peak = float(np.abs(a).max())
    if peak > 1e-5:
        a = a * (0.9 / peak)
    pcm = (np.clip(a, -1.0, 1.0) * 32767.0).astype(np.int16)
    bio = io.BytesIO()
    with wave.open(bio, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_SR)
        w.writeframes(pcm.tobytes())
    return bio.getvalue()


@app.get("/api/sample/{timbre}/{midi}")
def api_sample(timbre: str, midi: int):
    if timbre not in SAMPLE_PRESETS or not (21 <= midi <= 108):
        raise HTTPException(status_code=404, detail="没有这段样本")
    f = SAMPLE_DIR / f"{timbre}_{midi}.wav"
    if f.exists():
        data = f.read_bytes()
    else:
        data = _render_sample_wav(timbre, midi)
        if data is None:
            raise HTTPException(status_code=404, detail="本地音色库未安装")
        try:
            SAMPLE_DIR.mkdir(parents=True, exist_ok=True)
            f.write_bytes(data)
        except Exception:
            pass
    return Response(content=data, media_type="audio/wav",
                    headers={"Cache-Control": "public, max-age=604800"})


# ============================================================
# 静态托管前端（必须在路由之后挂载）
# ============================================================
WEB_DIR = PROJECT_DIR / "web"            # 前端独立目录：只有这里对外可见

@app.get("/pickscore.html")
def legacy_entry():
    """老书签 / 老链接兼容：跳到新的前端入口。"""
    return RedirectResponse(url="/")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    """浏览器每次开页面都来要一次。以前落到 StaticFiles 上返回 404，控制台一直红一条。"""
    return Response(status_code=204)


app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")


if __name__ == "__main__":
    import uvicorn
    # v0.78.0：默认监听 0.0.0.0 以支持手机局域网直连；非本机来源仍受 v0.74.0 的
    # lan_enabled 开关与 CORS / Origin / 令牌校验保护，默认拒绝，不会裸奔。
    uvicorn.run(app, host="0.0.0.0", port=8000)



