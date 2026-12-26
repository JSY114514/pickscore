# -*- coding: utf-8 -*-
"""谱刻 PICKSCORE · 远程连接（v0.72.0）

把本机 8000 端口通过 **Cloudflare 官方 Quick Tunnel** 临时暴露给外网手机使用。
安全策略按「默认拒绝、显式放行」设计，向 Apple 级安全看齐：
  1. 默认关闭；只有本机回环页面（且带 X-PS-Control 本机控制头）才能开启 / 关闭。
  2. 每次开启生成新的 256-bit 随机访问令牌；关闭 / 退出 / 隧道掉线 / 后端重启后立即失效。
  3. 远端请求判定是 fail-closed 的：只要 Host 不是本机 / 局域网地址，或带任何反代头，
     就必须通过令牌校验；即使 cloudflared 孤儿进程在后端重启后还活着，也一律 403。
  4. 令牌只接受 X-PS-Token / Authorization: Bearer 请求头，常量时间比较；
     按 CF-Connecting-IP 限流（60 秒 15 次失败封禁 5 分钟），防暴力枚举。
  5. 只使用 Cloudflare 官方 cloudflared；Windows 上执行前强制校验 Authenticode 数字签名
     （必须是 Cloudflare, Inc. 且证书链有效），校验不过直接删除；不启用任何未知第三方中转。
  6. 启动后自检：带令牌 /api/health 必须 200，不带令牌必须 401；任一不满足立即杀隧道。
  7. 退出时记录 PID 文件并在下次启动时清理孤儿 cloudflared，避免隧道残留。
"""
from __future__ import annotations

import atexit
import base64
import collections
import hmac
import os
import pathlib
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Optional

CF_URL = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
_URL_RE = re.compile(r"https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com", re.I)
_BAD_URL_RE = re.compile(r"^https://(?:admin|www|docs|api|update)\.", re.I)
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _log(msg: str) -> None:
    try:
        print(f"[remote] {msg}", flush=True)
    except Exception:
        pass


class RemoteAccess:
    def __init__(self, base_dir: pathlib.Path):
        self.base_dir = pathlib.Path(base_dir)
        self.bin_dir = self.base_dir / "bin"
        self._pid_file = self.bin_dir / "remote.pid"
        self._lock = threading.RLock()
        self._proc: Optional[subprocess.Popen] = None
        self._reader: Optional[threading.Thread] = None
        self._state = "idle"            # idle | starting | running | error
        self._message = ""
        self._provider = ""
        self._url = ""
        self._token = ""
        self._started_at = 0.0
        self._port = 8000
        self._recent: collections.deque = collections.deque(maxlen=40)
        self._last_error = ""
        self._fails: dict[str, list] = {}
        self._fail_lock = threading.Lock()
        self._cancel = threading.Event()
        self._cf_verified = False
        self._cleanup_orphan()
        atexit.register(self.stop)

    # ---------------- 基础查询 ----------------
    def status(self, *, local: bool = True) -> dict:
        with self._lock:
            self._refresh_locked()
            st = {
                "state": self._state,
                "running": self._state == "running" and bool(self._url),
                "starting": self._state == "starting",
                "provider": self._provider,
                "providerLabel": self._provider_label(),
                "message": self._message,
                "url": self._url if local else "",
                "startedAt": self._started_at,
                "hasCloudflared": self._cloudflared_path().exists(),
            }
            if local and self._state == "running" and self._token:
                st["token"] = self._token
                st["pairUrl"] = self._pair_url()
            return st

    def _provider_label(self) -> str:
        return "Cloudflare 加密隧道" if self._provider == "cloudflare" else ""

    def _pair_url(self) -> str:
        if not self._url or not self._token:
            return ""
        # 令牌只放在 URL fragment：不会发送给服务器，也不会进访问日志 / Referer。
        return f"{self._url}/#ps={self._token}"

    def host(self) -> str:
        with self._lock:
            self._refresh_locked()
            if self._state not in ("running", "starting") or not self._url:
                return ""
            try:
                return (urllib.parse.urlparse(self._url).hostname or "").lower()
            except Exception:
                return ""

    def enabled(self) -> bool:
        return bool(self.host())

    # ---------------- 鉴权 ----------------
    def verify(self, request) -> tuple[bool, str, int]:
        """返回 (allowed, reason, http_status)。远端请求（fail-closed 判定）都会调用。"""
        with self._lock:
            self._refresh_locked()
            if self._state not in ("running", "starting") or not self._token:
                return False, "远程连接未开启", 403
            token = self._token
        ip = (request.headers.get("cf-connecting-ip")
              or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
              or (request.client.host if request.client else "unknown"))
        blocked = self._blocked_for(ip)
        if blocked > 0:
            return False, "尝试次数过多，请稍后再试", 429
        got = (request.headers.get("x-ps-token") or "").strip()
        if not got:
            auth = (request.headers.get("authorization") or "").strip()
            if auth.lower().startswith("bearer "):
                got = auth[7:].strip()
        ok = False
        if got and len(got) <= 256:
            try:
                ok = hmac.compare_digest(got.encode("utf-8"), token.encode("utf-8"))
            except Exception:
                ok = False
        if ok:
            return True, "", 200
        self._record_fail(ip)
        return False, "缺少或无效的访问令牌，请在电脑端重新扫码连接", 401

    def _blocked_for(self, ip: str) -> int:
        now = time.time()
        with self._fail_lock:
            rec = self._fails.get(ip)
            if not rec:
                return 0
            if rec[2] and rec[2] > now:
                return int(rec[2] - now)
            if now - rec[0] > 60:
                self._fails.pop(ip, None)
                return 0
        return 0

    def _record_fail(self, ip: str) -> None:
        now = time.time()
        with self._fail_lock:
            rec = self._fails.get(ip)
            if not rec or now - rec[0] > 60:
                rec = [now, 0, 0.0]
            rec[1] += 1
            if rec[1] >= 15:
                rec[2] = now + 300
                rec[1] = 0
                rec[0] = now
            self._fails[ip] = rec
            if len(self._fails) > 500:
                for k in list(self._fails)[:100]:
                    self._fails.pop(k, None)

    # ---------------- PID / 孤儿进程 ----------------
    def _write_pid(self, pid: int) -> None:
        try:
            self.bin_dir.mkdir(parents=True, exist_ok=True)
            self._pid_file.write_text(str(int(pid)), encoding="utf-8")
        except Exception:
            pass

    def _clear_pid(self, pid: Optional[int] = None) -> None:
        try:
            if pid is not None and self._pid_file.exists():
                cur = self._pid_file.read_text(encoding="utf-8").strip()
                if cur and cur != str(int(pid)):
                    return
            self._pid_file.unlink(missing_ok=True)
        except Exception:
            pass

    @staticmethod
    def _is_cloudflared_pid(pid: int) -> bool:
        if pid <= 0:
            return False
        try:
            if os.name == "nt":
                r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                                   capture_output=True, text=True, encoding="utf-8",
                                   errors="replace", timeout=12, creationflags=_CREATE_NO_WINDOW)
                for line in (r.stdout or "").splitlines():
                    low = line.lower()
                    if f'"{pid}"' in low and "cloudflared.exe" in low:
                        return True
                return False
            cmd = pathlib.Path(f"/proc/{pid}/cmdline")
            if cmd.exists():
                return "cloudflared" in cmd.read_text(encoding="utf-8", errors="replace").lower()
        except Exception:
            pass
        return False

    def _cleanup_orphan(self) -> None:
        """上次异常退出遗留的 cloudflared：只清理 PID 文件里且镜像名确实是 cloudflared 的进程。"""
        try:
            if not self._pid_file.exists():
                return
            raw = self._pid_file.read_text(encoding="utf-8").strip()
            pid = int(raw) if raw.isdigit() else 0
            if self._is_cloudflared_pid(pid):
                if os.name == "nt":
                    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                                   capture_output=True, timeout=12, creationflags=_CREATE_NO_WINDOW)
                else:
                    os.kill(pid, 15)
                _log("已清理上次遗留的隧道进程")
        except Exception:
            pass
        finally:
            self._clear_pid()

    # ---------------- 启停 ----------------
    def start_async(self, port: int = 8000) -> dict:
        with self._lock:
            self._refresh_locked()
            if self._state == "running":
                return self.status(local=True)
            if self._state == "starting":
                return self.status(local=True)
            self._cleanup_orphan()
            self._cancel.clear()
            self._last_error = ""
            self._state = "starting"
            self._message = "正在准备远程连接…"
            self._provider = ""
            self._url = ""
            self._token = ""
            self._started_at = 0.0
            self._port = int(port or 8000)
        t = threading.Thread(target=self._bring_up, daemon=True)
        t.start()
        return self.status(local=True)

    def stop(self) -> dict:
        self._cancel.set()
        with self._lock:
            p = self._proc
            self._proc = None
            # 先立即吊销令牌，再杀进程：停止瞬间起所有远端请求都 403。
            self._state = "idle"
            self._message = ""
            self._provider = ""
            self._url = ""
            self._token = ""
            self._started_at = 0.0
            self._recent.clear()
        if p:
            self._kill(p)
        self._clear_pid()
        return self.status(local=True)

    def _bring_up(self) -> None:
        with self._lock:
            port = self._port
        proc = None
        try:
            self._set_msg("正在建立 Cloudflare 加密隧道（首次使用会下载 ~54 MB 官方组件）…")
            token = secrets.token_urlsafe(32)
            url, provider, proc = self._try_cloudflare(port)
            if self._cancel.is_set():
                self._kill(proc)
                return
            if not url or proc is None:
                with self._lock:
                    if self._state == "starting":
                        self._state = "error"
                        self._message = self._last_error or "远程连接建立失败，请检查电脑网络后重试"
                return
            with self._lock:
                self._proc = proc
                self._url = url.rstrip("/")
                self._token = token
                self._provider = provider
                self._started_at = time.time()
            self._start_reader(proc, provider)
            self._set_msg("正在校验远程通道安全策略…")
            ok, detail = self._self_check(self._url, token, proc)
            if not ok:
                self._kill(proc)
                self._clear_pid()
                hint = ("远程通道刚建立就断开：Cloudflare 免费通道限流或本机网络拦截，请等 5–15 分钟后重试；"
                        "同一 Wi-Fi 下期间可直接用局域网扫码 / 手动输入。") if proc.poll() is not None else ("远程通道安全自检未通过：" + detail)
                with self._lock:
                    if self._proc is proc:
                        self._proc = None
                    if self._state == "starting":
                        self._state = "error"
                        self._message = hint
                        self._url = ""
                        self._token = ""
                        self._provider = ""
                _log("安全自检未通过，已关闭隧道：" + detail)
                return
            with self._lock:
                if self._cancel.is_set() or self._proc is not proc:
                    self._kill(proc)
                    return
                self._state = "running"
                self._message = ""
                _log(f"隧道已开启（{provider}）：{self._url}（令牌已生成，仅本机可见）")
        except Exception as e:
            if proc is not None:
                self._kill(proc)
            with self._lock:
                if self._state == "starting":
                    self._state = "error"
                    self._message = f"远程连接建立失败：{type(e).__name__}"
                    self._url = ""
                    self._token = ""
                    self._provider = ""
                    self._proc = None

    def _set_msg(self, msg: str) -> None:
        with self._lock:
            if self._state == "starting":
                self._message = msg

    def _self_check(self, url: str, token: str, proc=None) -> tuple[bool, str]:
        """带令牌 200 + 不带令牌 401，证明隧道通了且 fail-closed 鉴权生效。"""
        last = ""
        for _ in range(8):
            if self._cancel.is_set():
                return False, "已取消"
            if proc is not None and proc.poll() is not None:
                return False, "隧道进程已退出"
            try:
                r1 = self._http_get(url + "/api/health", token)
                if r1 == 200:
                    r2 = self._http_get(url + "/api/health", "")
                    if r2 != 401:
                        return False, f"未携带令牌返回 {r2}，已拒绝暴露"
                    r3 = self._http_get(url + "/api/health", "invalid-" + secrets.token_hex(4))
                    if r3 != 401:
                        return False, f"错误令牌返回 {r3}，已拒绝暴露"
                    return True, ""
                last = f"带令牌返回 {r1}"
            except Exception as e:
                last = type(e).__name__
            time.sleep(1.0)
        return False, last or "隧道不可达"

    @staticmethod
    def _http_get(url: str, token: str) -> int:
        req = urllib.request.Request(url, method="GET")
        req.add_header("User-Agent", "pickscore-remote-check")
        if token:
            req.add_header("X-PS-Token", token)
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                return int(resp.status)
        except urllib.error.HTTPError as e:
            return int(e.code)

    # ---------------- Cloudflare ----------------
    def _cloudflared_path(self) -> pathlib.Path:
        return self.bin_dir / ("cloudflared.exe" if os.name == "nt" else "cloudflared")

    def _ensure_cloudflared(self) -> pathlib.Path:
        exe = self._cloudflared_path()
        if exe.exists() and self._cf_verified and os.name == "nt":
            return exe
        if not exe.exists():
            if os.name != "nt":
                found = shutil.which("cloudflared")
                if found:
                    return pathlib.Path(found)
                raise RuntimeError("当前系统未安装 cloudflared")
            self.bin_dir.mkdir(parents=True, exist_ok=True)
            part = exe.with_suffix(".part")
            _log("下载 cloudflared（官方 GitHub Release）…")
            try:
                req = urllib.request.Request(CF_URL, headers={"User-Agent": "pickscore-remote"})
                with urllib.request.urlopen(req, timeout=180) as r, open(part, "wb") as f:
                    shutil.copyfileobj(r, f, length=1 << 20)
                if part.stat().st_size < 20_000_000:
                    raise RuntimeError("cloudflared 下载不完整")
                os.replace(part, exe)
            except Exception:
                try:
                    part.unlink(missing_ok=True)
                except Exception:
                    pass
                raise
        if os.name == "nt":
            self._verify_cloudflared(exe)
            self._cf_verified = True
        return exe

    @staticmethod
    def _verify_cloudflared(exe: pathlib.Path) -> None:
        """Windows Authenticode 校验：必须是 Cloudflare, Inc. 签名且证书链有效。"""
        ps = ("$s=Get-AuthenticodeSignature -LiteralPath '" + str(exe).replace("'", "''") + "';"
              "if ($s.SignerCertificate) { Write-Output ($s.Status.ToString()+'|'+$s.SignerCertificate.Subject) }"
              " else { Write-Output ('INVALID|') }")
        enc = base64.b64encode(ps.encode("utf-16le")).decode("ascii")
        out = ""
        tried = []
        for sh in [shutil.which("pwsh"), shutil.which("powershell.exe"), shutil.which("powershell")]:
            if not sh or sh in tried:
                continue
            tried.append(sh)
            try:
                r = subprocess.run([sh, "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace",
                                   timeout=30, creationflags=_CREATE_NO_WINDOW)
                lines = [x.strip() for x in (r.stdout or "").splitlines() if x.strip()]
                if r.returncode == 0 and lines:
                    out = lines[-1]
                    break
            except Exception:
                continue
        if not out:
            raise RuntimeError("无法校验 cloudflared 数字签名（系统缺少可用的 PowerShell 签名校验）")
        if not out.startswith("Valid|") or ("Cloudflare, Inc." not in out):
            try:
                exe.unlink(missing_ok=True)
            except Exception:
                pass
            raise RuntimeError("cloudflared 数字签名校验失败，已删除该文件")
        _log("cloudflared 签名校验通过")

    def _try_cloudflare(self, port: int):
        if os.name != "nt" and not shutil.which("cloudflared") and not self._cloudflared_path().exists():
            self._last_error = "当前系统未安装 Cloudflare cloudflared，无法开启远程连接"
            return "", "", None
        try:
            exe = self._ensure_cloudflared()
        except Exception as e:
            self._last_error = str(e)
            return "", "", None
        cmd = [str(exe), "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}"]
        # v0.78.0：Cloudflare quick tunnel 对同一公网 IP 有频率限制（429）。失败时自动退避重试 3 次，
        # 仍限流则明确告知等待时间与同 Wi-Fi 下改用局域网连接的替代路径。
        err = ""
        for attempt in range(1, 4):
            if self._cancel.is_set():
                return "", "", None
            try:
                proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                        text=True, encoding="utf-8", errors="replace", bufsize=1,
                                        creationflags=_CREATE_NO_WINDOW)
            except Exception as e:
                self._last_error = f"cloudflared 启动失败：{e}"
                return "", "", None
            self._write_pid(proc.pid)
            url, err = self._wait_url(proc, 22, lambda s: ("429" in s or "failed" in s.lower()) and "provisioning failed" in s.lower())
            if url:
                return url, "cloudflare", proc
            self._kill(proc)
            if "429" in (err or "") and attempt < 3:
                wait = 4 * attempt
                self._set_msg(f"Cloudflare 免费通道限流（429），{wait} 秒后自动重试（第 {attempt + 1}/3 次）…")
                t0 = time.time()
                while time.time() - t0 < wait:
                    if self._cancel.is_set():
                        return "", "", None
                    time.sleep(0.3)
                continue
            break
        if "429" in (err or ""):
            self._last_error = ("Cloudflare 免费通道返回 429（当前公网 IP 触发频率限制），请等 5–15 分钟后重试；"
                                "同一 Wi-Fi 下期间可直接用局域网扫码 / 手动输入连接电脑，不消耗远程通道")
        else:
            self._last_error = (err or "Cloudflare 免费通道暂时不可用") + "，请稍后重试（谱刻只使用 Cloudflare 官方加密隧道，不会切换到未知第三方中转）"
        return "", "", None

    def _wait_url(self, proc: subprocess.Popen, timeout: float, fail_fast=None):
        q: "collections.deque[str]" = collections.deque()
        done = threading.Event()

        def _pump():
            try:
                for line in proc.stdout:  # type: ignore[union-attr]
                    q.append(line)
            except Exception:
                pass
            finally:
                done.set()

        threading.Thread(target=_pump, daemon=True).start()
        t0 = time.time()
        err = ""
        while time.time() - t0 < timeout:
            if self._cancel.is_set():
                return "", "已取消"
            while q:
                line = q.popleft()
                clean = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", line).strip()
                m = _URL_RE.search(clean)
                if m and not _BAD_URL_RE.search(m.group(0)):
                    u = m.group(0).rstrip("/")
                    try:
                        host = (urllib.parse.urlparse(u).hostname or "").lower()
                    except Exception:
                        host = ""
                    if host.endswith(".trycloudflare.com") and not _BAD_URL_RE.search(u):
                        return u, ""
                if fail_fast and fail_fast(clean):
                    return "", "Cloudflare 免费通道返回 429"
                low = clean.lower()
                if "429" in clean or "permission denied" in low or "failed" in low or "error" in low:
                    err = clean[:160]
            if done.is_set() and proc.poll() is not None:
                break
            time.sleep(0.15)
        return "", err

    def _start_reader(self, proc: subprocess.Popen, provider: str) -> None:
        def _watch():
            try:
                for line in proc.stdout:  # type: ignore[union-attr]
                    self._recent.append(line)
                proc.wait()
            except Exception:
                pass
            self._clear_pid(proc.pid)
            with self._lock:
                if self._proc is proc and self._state == "running":
                    self._state = "error"
                    self._message = "远程连接已断开，请重新开启"
                    self._url = ""
                    self._token = ""
                    self._provider = ""
                    self._proc = None
            _log(f"隧道进程已退出（{provider}）")
        self._reader = threading.Thread(target=_watch, daemon=True)
        self._reader.start()

    def _refresh_locked(self) -> None:
        if self._state == "running" and self._proc is not None and self._proc.poll() is not None:
            self._state = "error"
            self._message = "远程连接已断开，请重新开启"
            self._url = ""
            self._token = ""
            self._provider = ""
            self._proc = None

    def _kill(self, proc) -> None:
        if not proc:
            return
        pid = getattr(proc, "pid", None)
        try:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
        except Exception:
            pass
        if pid:
            self._clear_pid(pid)