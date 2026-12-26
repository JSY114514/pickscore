/* =====================================================================
   谱刻 v0.10.0 —— 前端（五线谱 / 简谱 / 专业谱面 / 试听 / 跟播 / 在线改谱）
   模块：0 工具 / 1 载入 abcjs / 2 MIDI 解析 / 3 音频识别
        / 4 音符→ABC / 5 渲染 / 6 导出 / 7 试听 / 8 界面
        / 9 跟播（当前小节高亮 + 播放头 + 自动翻页 + 点谱跳转）
        / 10 专业谱面（Verovio 出版级排版 + 逐音符高亮 + 左右手音量）
   ===================================================================== */

/* ---------- 0. 全局状态与工具 ---------- */
/* v0.64.0：手机全功能 = 连接电脑后端。
   API_BASE 为空表示同源（由 FastAPI 托管本页 / 局域网完整版）；
   纯静态 PWA 可在「连接电脑」里填电脑后端地址（局域网或 HTTPS 隧道），所有接口都走 apiUrl()。 */
var API_BASE = '';
var API_TOKEN = '';                       /* v0.72.0：远程连接访问令牌（只存本机，不进日志 / 不发第三方） */
var PS_BACKEND_LS = 'ps_backend_url';
var PS_BACKEND_TOKEN_LS = 'ps_backend_token';

/* v0.72.0：令牌只走请求头 X-PS-Token；本机/局域网直连没有令牌时保持原样。
   公开音色样本 /api/sample/* 不校验令牌（不含隐私），<audio>/<img> 可直接加载。 */
function _tokenHeaders(extra){
  var h = {};
  if (extra){ try { for (var k in extra) h[k] = extra[k]; } catch (e) {} }
  if (API_TOKEN) h['X-PS-Token'] = API_TOKEN;
  return h;
}
function _extractBackendToken(raw){
  var s = String(raw == null ? '' : raw);
  var m = /[#?&](?:ps|token|ps_token)=([A-Za-z0-9_-]{16,200})/.exec(s);
  return m ? m[1] : '';
}
function _stripBackendToken(raw){
  var s = String(raw == null ? '' : raw);
  return s.replace(/([?#&])(?:ps|token|ps_token)=[A-Za-z0-9_-]{16,200}(?=&|$)/g, '$1').replace(/[?&]$/, '').replace(/#$/, '');
}
function _saveBackendToken(tok){
  try { if (tok) localStorage.setItem(PS_BACKEND_TOKEN_LS, tok); else localStorage.removeItem(PS_BACKEND_TOKEN_LS); } catch (e) {}
}
(function(){
  var urlTok = '';
  try {
    var h = location.hash || '';
    var hm = /#(?:ps|token|ps_token)=([A-Za-z0-9_-]{16,200})/.exec(h);
    if (hm){
      urlTok = hm[1];
    } else {
      var qm = /[?&](?:ps_token|token)=([A-Za-z0-9_-]{16,200})/.exec(location.search || '');
      if (qm) urlTok = qm[1];
    }
    /* v0.72.0：令牌读到后立刻从地址栏/历史里抹掉，避免截图、历史记录、Referer 泄露。
       即使是 ?ps_token= 这种兼容参数也一并删除，只留在本机 localStorage + 请求头里。 */
    if (urlTok){
      try {
        var usp = new URLSearchParams(location.search || '');
        usp.delete('ps'); usp.delete('token'); usp.delete('ps_token');
        var qs = usp.toString();
        var cleanHash = (location.hash || '').replace(/#(?:ps|token|ps_token)=[A-Za-z0-9_-]{16,200}/g, '');
        history.replaceState(null, '', location.pathname + (qs ? ('?' + qs) : '') + cleanHash);
      } catch (e) {}
    }
  } catch (e) {}
  if (urlTok){ API_TOKEN = urlTok; _saveBackendToken(urlTok); }
  else { try { API_TOKEN = localStorage.getItem(PS_BACKEND_TOKEN_LS) || ''; } catch (e) { API_TOKEN = ''; } }
})();

function _normBackendUrl(raw){
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  try {
    var u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname) return '';
    var path = (u.pathname || '').replace(/\/+$/, '');
    if (path === '/') path = '';
    return u.protocol + '//' + u.host + path;
  } catch (e) {
    return '';
  }
}

function apiUrl(p){
  p = String(p == null ? '' : p);
  /* v0.65.0：只有后端确实可用时才把相对接口拼到电脑地址上。
     以前保存过电脑地址、后来电脑关机 / 换了网络，BACKEND_OK=false 时仍会往死地址发请求，
     手机点标签页要等浏览器几分钟超时才回本地，表现为「点了没反应 / 很慢」。 */
  if (!API_BASE || BACKEND_OK !== true) return p;
  if (/^https?:\/\//i.test(p)) return p;
  return API_BASE.replace(/\/+$/, '') + '/' + p.replace(/^\/+/, '');
}

/* v0.65.0：所有轻量接口统一加超时（默认 9 秒）。远端电脑不在线时快速失败，
   不再让手机主线程上堆着一串等浏览器超时的请求。 */
function apiFetch(path, opts, timeoutMs){
  opts = opts || {};
  var opt = {};
  for (var k in opts) opt[k] = opts[k];
  var ctl = null, timer = 0;
  try { if (typeof AbortController !== 'undefined') ctl = new AbortController(); } catch (e) {}
  if (ctl){
    if (opts.signal){
      if (opts.signal.aborted){ try { ctl.abort(); } catch (e) {} }
      else { try { opts.signal.addEventListener('abort', function(){ try { ctl.abort(); } catch (e) {} }); } catch (e) {} }
    }
    opt.signal = ctl.signal;
  }
  var url = apiUrl(path);
  opt.headers = _tokenHeaders(opt.headers);
  var p = fetch(url, opt);
  return new Promise(function(resolve, reject){
    var done = false;
    function fin(fn, v){ if (done) return; done = true; if (timer) clearTimeout(timer); fn(v); }
    timer = setTimeout(function(){
      try { if (ctl) ctl.abort(); } catch (e) {}
      var err = new Error('后端响应超时');
      err.timeout = true;
      fin(reject, err);
    }, timeoutMs || 9000);
    p.then(function(r){ fin(resolve, r); }, function(e){ fin(reject, e); });
  });
}

function _savedBackendUrl(){
  try { return _normBackendUrl(localStorage.getItem(PS_BACKEND_LS) || ''); } catch (e) { return ''; }
}

/* v0.65.0：beforeinstallprompt 可能在 app.js 加载完、abcjs 还没就绪时就触发；
   必须在脚本解析阶段立刻接住，否则变成「只能手动添加到主屏幕的快捷方式」。 */
var _pwaDeferredPrompt = null;
/* v0.67.0：安卓手机不再走 PWA / 添加到主屏幕，改为直接下载真正的安卓安装包（APK）。
   稳定地址为 GitHub Release 的固定名资源 pickscore-android.apk（releases/latest/download）。 */
var PS_APK_URL = 'https://github.com/JSY114514/pickscore/releases/latest/download/pickscore-android.apk';
function _isAndroidPhone(){
  var ua = navigator.userAgent || '';
  return /Android/i.test(ua) && !/iPad|iPhone|iPod/i.test(ua);
}
function _isIOSDevice(){
  var ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
}
function _isInAppBrowser(){
  return /MicroMessenger|QQ\/|Weibo|UCBrowser|Quark|baiduboxapp/i.test(navigator.userAgent || '');
}
/* v0.68.3：手机端试听优化开关——移动端走更大的调度提前量、30fps 画面节流、
   更省 CPU 的混音链和更稳的 playback 音频缓冲；桌面端保持原样。 */
function _isMobileRuntime(){
  try {
    var ua = navigator.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    if ((navigator.maxTouchPoints || 0) > 1 && window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches) return true;
  } catch (e) {}
  return false;
}
/* v0.66.0：原生 App（Capacitor Android / iOS）里不显示「安装 App」，
   也不再注册 Service Worker（本地资源由原生壳直接提供，属于真正的独立 App）。 */
function _isNativeApp(){
  try {
    var c = window.Capacitor;
    if (!c) return false;
    if (typeof c.isNativePlatform === 'function') return !!c.isNativePlatform();
    if (typeof c.getPlatform === 'function') return c.getPlatform() !== 'web';
  } catch (e) {}
  return false;
}
function _pwaIsStandalone(){
  if (_isNativeApp()) return true;
  try {
    return !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
              navigator.standalone === true);
  } catch (e) { return false; }
}
window.addEventListener('beforeinstallprompt', function(e){
  try { e.preventDefault(); } catch (err) {}
  _pwaDeferredPrompt = e;
  var b = document.getElementById('btnInstall');
  if (b && !_pwaIsStandalone()){
    b.hidden = false;
    if (_isAndroidPhone()){
      /* 安卓手机：按钮永远是「下载 APK」，系统 PWA 安装提示不接管 */
      b.textContent = '下载 APK'; b.title = '下载安卓安装包（APK，约 60 MB）';
    } else {
      b.classList.add('ready'); b.title = '安装谱刻 App 到手机桌面';
    }
  }
});
window.addEventListener('appinstalled', function(){
  _pwaDeferredPrompt = null;
  var b = document.getElementById('btnInstall');
  if (b) b.hidden = true;
});

(function(){
  var saved = '';
  try { saved = localStorage.getItem(PS_BACKEND_LS) || ''; } catch (e) {}
  try {
    var qp = new URLSearchParams(location.search || '');
    var q = qp.get('backend') || qp.get('api') || '';
    if (q){
      var nq = _normBackendUrl(q);
      if (nq){
        saved = nq;
        try { localStorage.setItem(PS_BACKEND_LS, nq); } catch (e) {}
      }
    }
  } catch (e) {}
  API_BASE = _normBackendUrl(saved);
})();

/* v0.47.0：手机 / 电脑硬件探测 → 自适应 Worker 线程池（详见 hw.js）
   v0.49.0：CLIENT_HW_AUTO 保留自动规划值；用户手动选线程数 / 进程数时写到 CLIENT_HW，不清掉兜底依据 */
var CLIENT_HW_AUTO = (window.PickScoreHW && window.PickScoreHW.detectSync()) || {
  mobile: false, cores: 4, workerThreads: 2, parallelJobs: 1,
  tier: 'fallback', tierLabel: '未检测到硬件信息', baselineMet: false,
  reason: 'hw.js 未加载，使用保守配置', hardwareUnknown: true
};
var CLIENT_HW = CLIENT_HW_AUTO;
window.PS_HW = CLIENT_HW;

/* ---------- 0.5 性能设置（v0.49.0：手动选择线程数 / 进程数） ---------- */
var PERF = {
  threads: 0, processes: 0,     // 0 = 自动；1..8 / 1..4 = 手动
  server: null,                 // /api/runtime 最近一次返回
  serverUnknown: false,         // 后端硬件探测是否走兜底
  status: ''                    // 最近一次修改结果提示
};
var PERF_LIMITS = { threads: 8, processes: 4, localWorkers: 6 };
/* v0.50.0：负载估算默认口径（与后端 hardware.py 常量一致；后端会在 /api/runtime 回传实际值） */
var PERF_MEM = { baseGB: 0.6, perTaskGB: 1.4, reserveGB: 1.8 };

function _perfEsc(s){
  return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
  });
}

function _perfLsGet(k){ try { return localStorage.getItem(k) } catch (e) { return null } }
function _perfLsSet(k, v){ try { localStorage.setItem(k, v) } catch (e) {} }
function _perfInt(v, hi){
  var n = parseInt(v, 10);
  if (!isFinite(n) || n < 0) return 0;
  return Math.min(hi, n);
}
function _perfPrefsFromStorage(){
  var t = _perfLsGet('ps_perf_threads'), p = _perfLsGet('ps_perf_procs');
  PERF.threads = _perfInt(t, PERF_LIMITS.threads);
  PERF.processes = _perfInt(p, PERF_LIMITS.processes);
  return (_perfLsGet('ps_perf_set') === '1') || t !== null || p !== null;
}
function _perfSaveStorage(){
  _perfLsSet('ps_perf_set', '1');
  _perfLsSet('ps_perf_threads', String(PERF.threads));
  _perfLsSet('ps_perf_procs', String(PERF.processes));
}

function _perfUpdateTagTitle(){
  var tag = document.getElementById('verTag');
  if (!tag || !CLIENT_HW || !window.PickScoreHW || !window.PickScoreHW.describe) return;
  var extra = '';
  if (PERF.server && PERF.server.runtime){
    var rt = PERF.server.runtime;
    extra = '\n后端：' + rt.threads + ' 线程 / ' + rt.processes + ' 个并行任务';
  }
  tag.title = window.PickScoreHW.describe(CLIENT_HW) + '\n' + (CLIENT_HW.reason || '') + extra;
}

function _perfResetDetectPool(){
  if (!_detectPool) return;
  if (_detectTasks && Object.keys(_detectTasks).length) return;   // 正在识别：等这一轮结束，下次启动池时按新线程数重建
  for (var i = 0; i < _detectPool.length; i++){
    try { _detectPool[i].terminate() } catch (e) {}
  }
  _detectPool = null;
}

function _perfMemoryModel(){
  var m = (PERF.server && PERF.server.memoryModel) || PERF_MEM;
  return {
    baseGB: Number(m.baseGB) > 0 ? Number(m.baseGB) : PERF_MEM.baseGB,
    perTaskGB: Number(m.perTaskGB) > 0 ? Number(m.perTaskGB) : PERF_MEM.perTaskGB,
    reserveGB: Number(m.reserveGB) > 0 ? Number(m.reserveGB) : PERF_MEM.reserveGB
  };
}

/* 当前设备的安全上限：在线读后端按实时硬件/可用内存算出的值；离线按浏览器核心数保守估算 */
function _perfSafeLimits(){
  if (BACKEND_OK === true && PERF.server && PERF.server.limits){
    var l = PERF.server.limits;
    return {
      threads: Math.max(1, Math.min(PERF_LIMITS.threads, parseInt(l.safeThreads, 10) || PERF_LIMITS.threads)),
      processes: Math.max(1, Math.min(PERF_LIMITS.processes, parseInt(l.safeProcesses, 10) || 1)),
      recThreads: parseInt(l.recommendedThreads, 10) || 0,
      recProcesses: parseInt(l.recommendedProcesses, 10) || 0,
      source: 'server'
    };
  }
  var src = CLIENT_HW_AUTO || {};
  var unknown = !!src.hardwareUnknown;
  var cores = parseInt(src.cores, 10) || 4;
  var safeT = unknown ? PERF_LIMITS.localWorkers
    : Math.max(1, Math.min(PERF_LIMITS.localWorkers, cores > 1 ? cores - 1 : 1));
  return {
    threads: safeT,
    processes: PERF_LIMITS.processes,   // 离线不启动后端多进程，保留保存值
    recThreads: parseInt(src.workerThreads, 10) || safeT,
    recProcesses: 0,
    source: 'local'
  };
}

/* 自动计算「当前选择」的预计 CPU 满载比例 / 峰值内存 / 剩余内存 / 负载等级 */
function _perfEstimate(tSel, pSel, lim){
  lim = lim || _perfSafeLimits();
  var s = PERF.server;
  if (BACKEND_OK === true && s && s.hardware && s.hardware.cpuLogical){
    var hw = s.hardware, rt = s.runtime || {}, model = _perfMemoryModel();
    var t = tSel > 0 ? tSel : (lim.recThreads || rt.threads || 1);
    var p = pSel > 0 ? pSel : (lim.recProcesses || rt.processes || 1);
    var logical = Math.max(1, parseInt(hw.cpuLogical, 10) || 4);
    var total = Number(hw.memTotalGB) || 0;
    var avail = Number(hw.memAvailGB) || 0;
    var cpu = Math.round(100 * t * p / logical);
    var peak = Math.round((model.baseGB + p * model.perTaskGB) * 10) / 10;
    var memPct = total > 0 ? Math.round(100 * peak / total) : 0;
    var remain = total > 0 ? Math.round(Math.max(0, total - peak) * 10) / 10 : 0;
    var availAfter = avail > 0 ? Math.round((avail - p * model.perTaskGB) * 10) / 10 : 0;
    var level = 'ok';
    if (total > 0 && (peak > total * 0.80 || (avail > 0 && availAfter < 0.2))) level = 'danger';
    else if (cpu > 100) level = 'danger';
    else if (cpu > 85 || (total > 0 && memPct > 70) || (avail > 0 && availAfter < 0.8)) level = 'warn';
    return {
      online: true, threads: t, processes: p, cpuLogical: logical,
      cpuLoadPct: cpu, memTotalGB: Math.round(total * 10) / 10, memAvailGB: Math.round(avail * 10) / 10,
      memPeakGB: peak, memLoadPct: memPct, memRemainingGB: remain, memAvailAfterGB: availAfter,
      availTight: avail > 0 && availAfter < 0.2,
      level: level, levelText: ({ ok: '负载正常', warn: '负载偏高', danger: '可能超载' })[level]
    };
  }
  var base = CLIENT_HW_AUTO || CLIENT_HW || {};
  var cores = Math.max(1, parseInt(base.cores, 10) || 4);
  var lt = tSel > 0 ? Math.min(PERF_LIMITS.localWorkers, tSel) : (parseInt(base.workerThreads, 10) || 2);
  var lcpu = Math.round(100 * lt / cores);
  var llevel = lcpu > 100 ? 'danger' : (lcpu > 85 ? 'warn' : 'ok');
  return {
    online: false, threads: lt, processes: 1, cpuLogical: cores, cpuLoadPct: lcpu,
    level: llevel, levelText: ({ ok: '负载正常', warn: '负载偏高', danger: '可能超载' })[llevel]
  };
}

function _perfDecorateSelect(sel, safeMax, kind, offline){
  if (!sel) return;
  for (var i = 0; i < sel.options.length; i++){
    var opt = sel.options[i];
    var v = parseInt(opt.value, 10) || 0;
    if (!v){
      opt.disabled = false;
      opt.textContent = kind === 'threads' ? '自动（按硬件推荐）' : '自动（按内存推荐）';
      continue;
    }
    var unsafe = v > safeMax;
    opt.disabled = unsafe;
    if (kind === 'threads'){
      opt.textContent = v + ' 线程' + (unsafe ? '（超过安全上限）' : '');
    } else {
      opt.textContent = v + ' 个并行任务' + (unsafe ? '（超过安全上限）' : (offline ? '（离线不生效）' : ''));
    }
  }
}

function _perfDecorateControls(){
  var ts = document.getElementById('hwThreadsSel');
  var ps = document.getElementById('hwProcsSel');
  if (BACKEND_OK === null){
    // 后端探测还没结束：先别按离线本地 6 线程上限禁用 7/8，否则会误伤后端合法的 7/8 线程选择
    _perfDecorateSelect(ts, PERF_LIMITS.threads, 'threads', false);
    _perfDecorateSelect(ps, PERF_LIMITS.processes, 'processes', false);
    return;
  }
  var lim = _perfSafeLimits();
  var offline = BACKEND_OK === false;
  _perfDecorateSelect(ts, lim.threads, 'threads', offline);
  _perfDecorateSelect(ps, offline ? PERF_LIMITS.processes : lim.processes, 'processes', offline);
  if (ts) ts.title = '单个识别 / 推理任务使用的 CPU 线程数；自动 = 按硬件推荐。' +
    '本机安全上限 ' + lim.threads + ' 线程（至少留 1 个逻辑核给系统与界面）。';
  if (ps) ps.title = offline
    ? '离线模式只跑本地单任务，不会启动多进程；这里的选择会保存，连接电脑后端后生效。'
    : '后端同时处理的转谱任务数；每个任务峰值约 ' + _perfMemoryModel().perTaskGB +
      ' GB 内存，自动 = 按内存推荐。本机安全上限 ' + lim.processes + ' 个并行任务。';
}

function _perfApplyClient(){
  var lim = _perfSafeLimits();
  // 只有已知当前模式的上限时才夹紧：在线探测结束前（BACKEND_OK=null）先保留用户保存值，
  // 否则本机离线 6 线程上限会把后端合法的 7/8 线程误降到 6；离线或拿到后端快照后再夹紧。
  var limitKnown = (BACKEND_OK === false) || (BACKEND_OK === true && !!PERF.server);
  if (limitKnown){
    if (PERF.threads > lim.threads) PERF.threads = lim.threads;
    if (PERF.processes > lim.processes) PERF.processes = lim.processes;
  }
  var base = {}, src = CLIENT_HW_AUTO || CLIENT_HW || {};
  for (var k in src) base[k] = src[k];
  if (PERF.threads > 0){
    base.autoWorkerThreads = src.workerThreads;
    base.workerThreads = Math.max(1, Math.min(PERF_LIMITS.localWorkers, PERF.threads));
    base.manualWorkerThreads = true;
  }
  if (PERF.processes > 0){
    base.autoParallelJobs = src.parallelJobs;
    base.parallelJobs = PERF.processes;
    base.manualParallelJobs = true;
  }
  CLIENT_HW = base;
  window.PS_HW = base;
  _perfResetDetectPool();
  _perfDecorateControls();
  var ts = document.getElementById('hwThreadsSel');
  var ps = document.getElementById('hwProcsSel');
  if (ts) ts.value = String(PERF.threads);
  if (ps) ps.value = String(PERF.processes);
  _perfUpdateTagTitle();
  _perfUpdateNote();
}

function _perfUpdateNote(){
  var el = document.getElementById('hwPerfNote');
  if (!el) return;
  _perfDecorateControls();
  var unknown = !!(CLIENT_HW_AUTO && CLIENT_HW_AUTO.hardwareUnknown) || !!PERF.serverUnknown;
  var html = '<div class="perf-help"><b>怎么选：</b>线程数 = 单个识别 / 推理任务用多少 CPU 线程，越大单任务越快，但超过逻辑核会反过来抢系统和界面；进程数 = 后端同时跑几份转谱，每份峰值约 1.4 GB 内存，开太多会内存溢出或整机卡死。拿不准就选「自动」，手动不要超过下面的安全上限。</div>';
  var lim = _perfSafeLimits();
  var est = _perfEstimate(PERF.threads, PERF.processes, lim);
  if (BACKEND_OK === true && PERF.server && PERF.server.runtime){
    var rt = PERF.server.runtime, hw = PERF.server.hardware || {};
    html += '<div class="perf-hw"><b>本机：</b>' + (parseInt(hw.cpuLogical, 10) || 4) + ' 逻辑核 / ' +
      (Number(hw.memTotalGB) || 0).toFixed(1) + ' GB（当前可用 ' + (Number(hw.memAvailGB) || 0).toFixed(1) +
      ' GB） · <b>安全上限：</b>' + lim.threads + ' 线程 / ' + lim.processes + ' 个并行任务 · <b>自动推荐：</b>' +
      lim.recThreads + ' 线程 / ' + lim.recProcesses + ' 个并行任务' + (unknown ? ' · 硬件信息不足，已按保守值估算' : '') + '</div>';
    if (rt.cappedThreads || rt.cappedProcesses){
      html += '<div class="perf-cap">已拦截超限设置：实际按安全上限运行（' + rt.threads + ' 线程 / ' + rt.processes +
        ' 个并行任务），防止内存溢出。</div>';
    }
    var selTxt = (PERF.threads ? PERF.threads + ' 线程' : '自动（' + est.threads + ' 线程）') + ' / ' +
      (PERF.processes ? PERF.processes + ' 个并行任务' : '自动（' + est.processes + ' 个并行任务）');
    html += '<div class="perf-load">当前选择：<b>' + selTxt + '</b> → CPU 预计满载 <b>' + est.cpuLoadPct + '%</b>' +
      (est.cpuLoadPct > 100 ? '（超过逻辑核会互相抢线程）' : '') + ' · 内存峰值约 <b>' + est.memPeakGB + ' / ' +
      est.memTotalGB + ' GB（' + est.memLoadPct + '%）</b>，剩余 <b>' + est.memRemainingGB + ' GB</b>' +
      '（当前可用 ' + est.memAvailGB + ' GB，跑满后余 ' + est.memAvailAfterGB + ' GB） ' +
      '<span class="perf-badge ' + est.level + '">' + est.levelText + '</span>' +
      (est.availTight ? '<div class="perf-warnline">当前可用内存偏紧，建议先关掉占内存的其他程序，再开始转谱。</div>' : '') + '</div>';
    if (rt.cappedThreads || rt.cappedProcesses){
      html += '<div class="perf-hw">后端实际生效：<b>' + rt.threads + ' 线程 / ' + rt.processes + ' 个并行任务</b>（任务槽位 ' +
        rt.jobSlots + '）｜本地 Worker：<b>' + ((CLIENT_HW && CLIENT_HW.workerThreads) || 2) + ' 线程</b></div>';
    }
  } else if (BACKEND_OK === false){
    var src = CLIENT_HW_AUTO || {};
    var cores = parseInt(src.cores, 10) || 4;
    html += '<div class="perf-hw"><b>本机：</b>' +
      (src.hardwareUnknown ? '未能读取 CPU 核心数，按 ' + cores + ' 核保守估算，可直接手动选择' : cores + ' 核') +
      ' · <b>本地 Worker 安全上限：</b>' + lim.threads + ' 线程（浏览器本地最多 ' + PERF_LIMITS.localWorkers + ' 线程）</div>';
    html += '<div class="perf-load"><b>离线本地模式：</b>当前本地识别 <b>' + est.threads + ' 线程</b>（' +
      (PERF.threads ? '手动' : '自动') + '）→ CPU 预计占用约 <b>' + est.cpuLoadPct + '%</b> ' +
      '<span class="perf-badge ' + est.level + '">' + est.levelText + '</span>。离线只跑本地单任务，<b>不会启动多进程</b>；进程数选择会保存，连接电脑后端后才生效。</div>';
  } else {
    html += '<div class="perf-hw">正在读取性能设置…</div>';
  }
  if (PERF.status) html += '<div class="perf-status">' + _perfEsc(PERF.status) + '</div>';
  el.innerHTML = html;
  if (unknown) el.classList.add('warn'); else el.classList.remove('warn');
}

function _perfPostToServer(t, p, okNote){
  return apiFetch('api/runtime', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threads: t, processes: p })
  }, 8000).then(function(r){
    return r.json().catch(function(){ return null }).then(function(j){ return { ok: r.ok, status: r.status, body: j } })
  }).then(function(res){
    if (!res.ok || !res.body || !res.body.ok){
      throw new Error((res.body && res.body.detail) || ('HTTP ' + res.status));
    }
    PERF.server = res.body;
    PERF.status = (okNote ? okNote : '') + '已应用并保存，下次启动仍生效；超过安全上限的选项已自动禁用。';
    _perfApplyClient();
  }).catch(function(e){
    PERF.status = '应用失败：' + ((e && e.message) || e || '后端无响应');
    // 后端拒绝时回退到上一次有效配置，避免界面停在一个未生效的超限值上
    if (PERF.server && PERF.server.overrides){
      var so = PERF.server.overrides;
      PERF.threads = _perfInt(so.threads, PERF_LIMITS.threads);
      PERF.processes = _perfInt(so.processes, PERF_LIMITS.processes);
      _perfSaveStorage();
      _perfApplyClient();
    } else {
      _perfUpdateNote();
    }
  });
}

function _perfApplySelection(t, p){
  var lim = _perfSafeLimits();
  var nt = _perfInt(t, PERF_LIMITS.threads);
  var np = _perfInt(p, PERF_LIMITS.processes);
  var clamped = false, clampMsg = '';
  if (nt > lim.threads){
    clampMsg += '线程数超过本机安全上限，已改为 ' + lim.threads + '；';
    nt = lim.threads; clamped = true;
  }
  if (np > lim.processes){
    clampMsg += '进程数超过本机安全上限，已改为 ' + lim.processes + '（防止内存溢出）；';
    np = lim.processes; clamped = true;
  }
  PERF.threads = nt;
  PERF.processes = np;
  PERF.status = clamped ? clampMsg : '';
  _perfSaveStorage();
  _perfApplyClient();
  var run = function(ok){
    if (ok){
      PERF.status = '正在应用…';
      _perfUpdateNote();
      _perfPostToServer(PERF.threads, PERF.processes, clampMsg);
    } else {
      PERF.status = (clamped ? clampMsg : '') + '已保存到本机（离线模式，下次打开仍生效）。';
      _perfUpdateNote();
    }
  };
  if (BACKEND_OK === null) probeBackend().then(run);
  else run(BACKEND_OK === true);
}

function _perfSyncFromServer(){
  return apiFetch('api/runtime', { cache: 'no-store' }, 8000)
    .then(function(r){ return r.ok ? r.json() : null })
    .then(function(j){
      if (!j || !j.ok) return;
      PERF.server = j;
      PERF.serverUnknown = !(j.hardware && j.hardware.cpuLogical) ||
        !!(j.runtime && (j.runtime.threadsSource === 'fallback' || j.runtime.processesSource === 'fallback'));
      var so = j.overrides || {};
      var hasLocal = (_perfLsGet('ps_perf_set') === '1') ||
        _perfLsGet('ps_perf_threads') !== null || _perfLsGet('ps_perf_procs') !== null;
      var st = _perfInt(so.threads, PERF_LIMITS.threads), sp = _perfInt(so.processes, PERF_LIMITS.processes);
      // 有本机偏好时以本机为准（再推给后端）；首次使用 / 换浏览器时回显后端保存的选择
      var targetT = hasLocal ? PERF.threads : st;
      var targetP = hasLocal ? PERF.processes : sp;
      var lim = _perfSafeLimits();
      var clampMsg = '';
      if (targetT > lim.threads){
        clampMsg += '线程数超过本机安全上限，已自动改为 ' + lim.threads + '；';
        targetT = lim.threads;
      }
      if (targetP > lim.processes){
        clampMsg += '进程数超过本机安全上限，已自动改为 ' + lim.processes + '（防止内存溢出）；';
        targetP = lim.processes;
      }
      PERF.threads = targetT;
      PERF.processes = targetP;
      if (clampMsg){
        PERF.status = clampMsg;
        _perfSaveStorage();
        _perfApplyClient();
        PERF.status = '正在按安全上限应用…';
        _perfUpdateNote();
        _perfPostToServer(targetT, targetP, clampMsg);
      } else if (hasLocal && (targetT !== st || targetP !== sp)){
        _perfApplyClient();
        PERF.status = '正在同步本机设置…';
        _perfUpdateNote();
        _perfPostToServer(targetT, targetP);
      } else {
        _perfApplyClient();
      }
    }).catch(function(){});
}

function initPerfSettings(){
  var ts = document.getElementById('hwThreadsSel');
  var ps = document.getElementById('hwProcsSel');
  if (!ts || !ps) return;
  _perfPrefsFromStorage();
  _perfApplyClient();
  ts.addEventListener('change', function(){ _perfApplySelection(ts.value, PERF.processes) });
  ps.addEventListener('change', function(){ _perfApplySelection(PERF.threads, ps.value) });
  probeBackend().then(function(ok){
    if (ok) _perfSyncFromServer();
    else _perfUpdateNote();
  });
}

var state = {
  notes: [],      // [{midi, start, dur}] 单位：1/16 音符
  abc: '',
  title: '',
  bpm: 100,
  keyRoot: 0,
  keyName: 'C',
  keySig: {},
  duration: 0,
  musicxml: null,
  jianpuSvg: null,   // 后端排好的专业简谱
  abcMap: null,      // 谱面位置 → notes 下标（点音符改错音用）
  keyFifths: 0,
  pedals: [],
  timeSig: { beats: 4, unit: 4 },
  suspActive: null,  // v0.80.0：可疑体检里当前单音标红的音符下标（null = 不高亮）
  suspOnly: false,   // 兼容旧状态字段；新版不再整谱涂红，只单音标红
  gridTimes: null,   // 拍点真实秒数（一格→秒 的精确映射，1.00× 与原曲同速）
  gridSubdiv: 4,     // 一拍分几格：4=十六分（默认），8=三十二分（密集曲自动加密）
  tempoMarks: null,  // 乐句级 rit./accel.：{小节号(0基): 'rit'|'accel'}
  scoreId: '',       // 曲谱库里的 id：改谱时带上它，后端把库里那条一起更新
  // 左右手分谱（v0.21.0）：both = 双手合谱；right / left = 分谱，
  // 五线谱、简谱、专业谱面（Verovio）、打印一起切成单手单谱。
  // 左手低音区在简谱里会堆成「点墙」，所以右手分谱 / 左手分谱各出一张。
  handMode: 'both',
  barsPerLine: 0,    // v0.27.0 简谱每行固定小节数（0 = 自动按版心平衡）
  // v0.78.0 简谱版式：1 = 标准按五线谱双行翻译（右手一行 + 左手一行，单手一行）；
  // 2 / 3 = 用户主动开启「多手联弹」，每手最多拆 2 / 3 行。
  jpEnsemble: 1,
  handSpan: 12,      // v0.34.1 手型跨度：极限半音数（12 = 一个八度，1·3·5 指法）
  finger: true,      // v0.35.0 指法标注：简谱数字上方标 1–5 指（右手 1 拇指→5 小指，左手反过来）
  handHint: true,    // v0.80.0 简谱合手提示：合手起音橙色 + 淡色对齐条，左手深蓝；关掉纯黑谱
  lyrics: '',        // v0.39.0 歌词（空白分词，一字一音；- 延音 / _ 跳过 / | 跳下一小节）
  marks: null,       // v0.39.0 曲式记号 {repeat:[{start,end}], volta:[{start,end,label}], jumps:[{bar,kind,text}]}
  shareToken: '',    // v0.35.0 当前曲谱的分享 token（已分享时非空）
  view: 'staff'
};

// v0.35.0：指法标注开关上次的选择（默认开；关掉就是纯谱面，布局和旧版一致）
try {
  var _fg0 = localStorage.getItem('ps_finger');
  if (_fg0 === '0') state.finger = false;
  else if (_fg0 === '1') state.finger = true;
  state.handHint = localStorage.getItem('ps_jpHandHint') !== '0';
} catch (e) {}

function setHandHint(v, persist){
  state.handHint = !!v;
  var chk = document.getElementById('handHintChk');
  if (chk && chk.checked !== state.handHint) chk.checked = state.handHint;
  if (persist !== false){
    try { localStorage.setItem('ps_jpHandHint', state.handHint ? '1' : '0') } catch (e) {}
  }
}
function switchHandHint(on){
  on = !!on;
  if (on === !!state.handHint) return;
  if (state.notes && state.notes.length){
    snapshot();
    setHandHint(on, true);
    if (typeof paintJpSel === 'function') {}
    if (BACKEND_OK === false){
      state.jianpuSvg = null;
      if (typeof _rebuildLocalScore === 'function') _rebuildLocalScore();
      else renderJianpuView(true);
      scheduleDraftSave();
    } else {
      var wasPlaying = synth.playing || synth.pending, b0 = follow.bar;
      if (wasPlaying) stopAudio();
      rebuildScore(on ? '已开启简谱合手提示色，重排中…' : '已关闭合手提示色（纯黑谱），重排中…', false, false, function(){
        if (wasPlaying) playNoteSequence({ fromBar: b0 });
      });
    }
  } else {
    setHandHint(on, true);
  }
}

function setFinger(v, persist){
  state.finger = !!v;
  var chk = document.getElementById('fingerChk');
  if (chk && chk.checked !== state.finger) chk.checked = state.finger;
  if (persist !== false){
    try { localStorage.setItem('ps_finger', state.finger ? '1' : '0') } catch (e) {}
  }
}

function switchFinger(on){
  on = !!on;
  if (on === state.finger) return;
  if (BACKEND_OK === false){
    setFinger(state.finger, false);              // 静态模式没有排版后端，还原勾选框
    toastEdit && toastEdit('指法标注要电脑后端在跑：点右上角「连接电脑」，或在电脑端启动谱刻');
    return;
  }
  if (!state.notes || !state.notes.length) return;   // 还没谱：记住选择，等谱出来再生效
  snapshot();
  setFinger(on, true);
  var wasPlaying = synth.playing || synth.pending, b0 = follow.bar;
  if (wasPlaying) stopAudio();
  rebuildScore(on ? '正在标注指法（1–5 指）…' : '已关闭指法标注，重排简谱…', false, false, function(){
    if (wasPlaying) playNoteSequence({ fromBar: b0 });
  });
}

// 简谱分行上次的选择（v0.27.0）：2–12 才生效，其余按自动。
try {
  var _bp0 = parseInt(localStorage.getItem('ps_jpBars') || '0', 10);
  if (_bp0 >= 2 && _bp0 <= 12) state.barsPerLine = _bp0;
} catch (e) {}

// 只改状态与下拉框，不动谱面。
function setJpBars(v, persist){
  v = parseInt(v, 10) || 0;
  if (v < 2 || v > 12) v = 0;
  state.barsPerLine = v;
  var sel = document.getElementById('jpBarsSel');
  if (sel && parseInt(sel.value, 10) !== v) sel.value = String(v);
  if (persist !== false){
    try { localStorage.setItem('ps_jpBars', String(v)) } catch (e) {}
  }
}

// 用户改「简谱行」：记住选择，让后端按新分行重排（打印 / 试听 / 导出都走 state，跟着变）。
function switchJpBars(v){
  v = parseInt(v, 10) || 0;
  if (v < 2 || v > 12) v = 0;
  if (v === (state.barsPerLine || 0)) return;
  if (state.notes && state.notes.length) snapshot();
  setJpBars(v, true);
  if (BACKEND_OK === false){
    /* v0.73.0：离线简谱也用同一套本地出版级排版，每行小节数直接重排，不再要求连电脑 */
    if (state.notes && state.notes.length){
      renderJianpuView(true);
      if (state.scoreId && state.scoreId.indexOf('loc') === 0){ try { localSaveCurrent() } catch (e) {} }
    }
    return;
  }
  if (!state.notes || !state.notes.length) return;
  rebuildScore(v ? ('简谱改为每行 ' + v + ' 小节…') : '简谱改回自动分行…');
}

/* ---------- v0.78.0 多手联弹（独立可选板块） ----------
   默认 1 = 标准版式：简谱严格按五线谱大谱表翻译（右手一行 + 左手一行，单手分谱一行），
   不再自动按多声部拆成 3 / 4 行。只有用户点「多手联弹」面板主动选 2 或 3，
   才把同手重叠的声部另起一行（每手最多 2 / 3 行）。选择记在本地，重启后保持。 */
function normJpEnsemble(v){
  v = parseInt(v, 10) || 1;
  return v < 1 ? 1 : (v > 3 ? 3 : v);
}
function jpEnsembleMark(ens){
  ens = normJpEnsemble(ens);
  return ens > 1 ? ('data-jp-layout="ensemble-' + ens + '"') : 'data-jp-layout="std-v2"';
}
function jpSvgMatchesLayout(svg, ens){
  // v0.80.0：延音弧版式升级（data-jp-arc="v3"）+ 合手对齐条修复（data-jp-joint="v2"）后，
  // 旧曲谱库 / 离线里存的旧版 SVG 自动失效重排，避免继续显示叠在左缘的旧橙色对齐条。
  return !!svg && String(svg).indexOf(jpEnsembleMark(ens)) >= 0 && String(svg).indexOf('data-jp-arc="v3"') >= 0 &&
         String(svg).indexOf('data-jp-joint="v2"') >= 0;
}
function jpEnsembleLabel(v){
  v = normJpEnsemble(v);
  return v > 1 ? ('多手联弹 · 每手 ' + v + ' 行') : '标准双行（按五线谱）';
}
function syncJpEnsembleUI(){
  var ens = normJpEnsemble(state.jpEnsemble);
  var btn = document.getElementById('btnJpEnsemble');
  if (btn){
    btn.textContent = ens > 1 ? ('多手联弹 · 每手' + ens + '行') : '多手联弹';
    btn.classList.toggle('on', ens > 1);
    btn.setAttribute('aria-pressed', ens > 1 ? 'true' : 'false');
  }
  var cur = document.getElementById('jpEnsCur');
  if (cur) cur.textContent = '当前：' + jpEnsembleLabel(ens);
  var opts = document.querySelectorAll('#jpEnsOpts input[name="jpEns"]');
  for (var i = 0; i < opts.length; i++){
    if (parseInt(opts[i].value, 10) === ens) opts[i].checked = true;
  }
}
function setJpEnsemble(v, persist){
  state.jpEnsemble = normJpEnsemble(v);
  syncJpEnsembleUI();
  if (persist !== false){
    try { localStorage.setItem('ps_jpEnsemble', String(state.jpEnsemble)) } catch (e) {}
  }
}
try {
  var _je0 = parseInt(localStorage.getItem('ps_jpEnsemble') || '1', 10);
  if (_je0 >= 1 && _je0 <= 3) state.jpEnsemble = _je0;
} catch (e) {}

function openJpEnsPanel(){
  var mask = document.getElementById('jpEnsMask');
  if (!mask) return;
  syncJpEnsembleUI();
  mask.hidden = false;
}
function closeJpEnsPanel(){
  var mask = document.getElementById('jpEnsMask');
  if (mask) mask.hidden = true;
}
function switchJpEnsemble(v){
  v = normJpEnsemble(v);
  if (v === normJpEnsemble(state.jpEnsemble)){
    setJpEnsemble(v, true);
    return;
  }
  if (state.notes && state.notes.length) snapshot();
  setJpEnsemble(v, true);
  if (!state.notes || !state.notes.length) return;
  /* 先撤掉旧版式 SVG，让本地排版立刻按新版式显示；后端在线时再让后端重排成出版级 SVG。 */
  state.jianpuSvg = null;
  renderJianpuView(true);
  if (BACKEND_OK === false){
    if (state.scoreId && state.scoreId.indexOf('loc') === 0){ try { localSaveCurrent() } catch (e) {} }
    if (typeof toastEdit === 'function') toastEdit('简谱已切换为「' + jpEnsembleLabel(v) + '」');
    return;
  }
  rebuildScore(v > 1 ? ('正在切换多手联弹（每手 ' + v + ' 行）…') : '简谱切回标准双行…');
}

// 拍 → 格的换算一律走这里：所有「一格多少」的地方都不许再写死 4，
// 否则后端一加密到 1/32，跟播、试听、导出会整体错位一倍。
function gsub(){ return state.gridSubdiv || 4; }

// 左右手分谱上次的选择。老版本只存过 ps_jpLeft（'0' = 只排右手），迁移成 right。
try {
  var _hm0 = localStorage.getItem('ps_handMode');
  if (_hm0 === 'both' || _hm0 === 'right' || _hm0 === 'left') state.handMode = _hm0;
  else if (localStorage.getItem('ps_jpLeft') === '0') state.handMode = 'right';
} catch (e) {}

var HAND_LABEL = { both: '双手合谱', right: '右手分谱', left: '左手分谱' };

// 只改状态与下拉框（不动谱面）。persist=false 时用于「按服务端返回结果对齐」。
function setHandMode(mode, persist){
  if (mode !== 'both' && mode !== 'right' && mode !== 'left') mode = 'both';
  state.handMode = mode;
  var sel = document.getElementById('handModeSel');
  if (sel && sel.value !== mode) sel.value = mode;
  if (persist !== false){
    try { localStorage.setItem('ps_handMode', mode) } catch (e) {}
  }
}

// 用户在下拉框里切换：记下来，然后让后端按这只手重排整份谱
// （五线谱 ABC、简谱 SVG、专业谱面 MusicXML 一起换；改谱 / 打印 / 导出都跟着走）。
function switchHandMode(mode){
  if (mode !== 'both' && mode !== 'right' && mode !== 'left') mode = 'both';
  if (mode === state.handMode) return;
  if (state.notes && state.notes.length) snapshot();
  if (BACKEND_OK === false){
    setHandMode(mode, true);
    if (!state.notes || !state.notes.length) return;   // 还没谱：记住选择，等谱出来再生效
    var wasP0 = synth.playing || synth.pending;
    if (wasP0) stopAudio();
    if (_rebuildLocalScore()) toastEdit('已切换到' + HAND_LABEL[mode] + '（本地重排）');
    return;
  }
  setHandMode(mode, true);
  if (!state.notes || !state.notes.length) return;   // 还没谱：记住选择，等谱出来再生效
  rebuildScore(mode === 'both' ? '正在排双手合谱…' : '正在排' + HAND_LABEL[mode] + '…');
}

/* v0.29.0：手型跨度可选（单位：半音）；v0.34.1 起默认 / 上限都是 12 = 一个八度
   （1·3·5 指法，一只手最多同时按住 3 个键），可选 8 / 10 / 12。
   前后端用同一个值 split_hands/splitHands。 */
function normHandSpan(v){
  v = parseInt(v, 10) || 0;
  if (v <= 0) return 12;
  if (v < 8) return 8;
  if (v > 12) return 12;
  return v;
}
try {
  var _hs0 = parseInt(localStorage.getItem('ps_handSpan') || '0', 10);
  if (_hs0 > 0) state.handSpan = normHandSpan(_hs0);
} catch (e) {}

function setHandSpan(v, persist){
  v = normHandSpan(v);
  state.handSpan = v;
  var sel = document.getElementById('handSpanSel');
  if (sel && parseInt(sel.value, 10) !== v) sel.value = String(v);
  if (persist !== false){
    try { localStorage.setItem('ps_handSpan', String(v)) } catch (e) {}
  }
}

function switchHandSpan(v){
  v = normHandSpan(v);
  if (v === (state.handSpan || 12)) return;
  if (state.notes && state.notes.length) snapshot();
  if (BACKEND_OK === false){
    setHandSpan(v, true);
    if (!state.notes || !state.notes.length) return;
    var wasP1 = synth.playing || synth.pending;
    if (wasP1) stopAudio();
    var spanTxt0 = v === 12 ? '一个八度' : (v === 10 ? '7 度内' : '6 度内');
    if (_rebuildLocalScore()) toastEdit('手型改为最多 ' + v + ' 半音（' + spanTxt0 + '），已本地重排');
    return;
  }
  setHandSpan(v, true);
  if (!state.notes || !state.notes.length) return;
  var wasPlaying = synth.playing || synth.pending, b0 = follow.bar;
  if (wasPlaying) stopAudio();
  var spanTxt = v === 12 ? '一个八度' : (v === 10 ? '7 度内' : '6 度内');
  rebuildScore('手型改为最多 ' + v + ' 半音（' + spanTxt + '），重排左右手…', false, false, function(){
    if (wasPlaying) playNoteSequence({ fromBar: b0 });
  });
}

/* ---------- 移调（v0.27.0）：整首升 / 降半音 ----------
   听到的歌原调太高 / 太低，一键平移：音符 midi 全部 ±n，1=X 调号跟着换，
   和弦符号同步转调；简谱数字（首调）保持不变，五线谱 / 试听 / MIDI / MusicXML 全是新调。
   调名与五度数表和后端 main.py 的 MAJOR_KEYS / MINOR_KEYS 保持完全一致。 */
var MAJOR_KEY_BY_PC = {0:['C',0], 7:['G',1], 2:['D',2], 9:['A',3], 4:['E',4], 11:['B',5], 6:['F#',6],
                       5:['F',-1], 10:['Bb',-2], 3:['Eb',-3], 8:['Ab',-4], 1:['Db',-5]};
var MINOR_KEY_BY_PC = {9:['Am',0], 4:['Em',1], 11:['Bm',2], 6:['F#m',3], 1:['C#m',4], 8:['G#m',5],
                       2:['Dm',-1], 7:['Gm',-2], 0:['Cm',-3], 5:['Fm',-4], 10:['Bbm',-5], 3:['Ebm',-6]};
var TR_NOTE_PC = {C:0, D:2, E:4, F:5, G:7, A:9, B:11};
var TR_FLAT_ROOT = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
var TR_SHARP_ROOT = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

function keyNameToPc(k){
  var s = String(k || 'C').trim();
  var minor = false;
  if (/min$/.test(s)){ minor = true; s = s.slice(0, -3) }
  else if (/m$/.test(s)){ minor = true; s = s.slice(0, -1) }
  var m = /^([A-G])([#b]?)/.exec(s);
  if (!m) return { pc: 0, minor: minor };
  var pc = TR_NOTE_PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return { pc: ((pc % 12) + 12) % 12, minor: minor };
}

/* v0.63.0：按 circle-of-fifths 还原调号（后端不在时手机离线移调 / 重排 ABC 用） */
var SHARP_SIG_ORDER = ['F','C','G','D','A','E','B'];
var FLAT_SIG_ORDER = ['B','E','A','D','G','C','F'];
function keySigForFifths(f){
  f = Math.max(-7, Math.min(7, parseInt(f, 10) || 0));
  var sig = {}, flat = null, i;
  if (f > 0){ for (i = 0; i < f; i++) sig[SHARP_SIG_ORDER[i]] = 1; }
  else if (f < 0){ flat = {}; for (i = 0; i < -f; i++) flat[FLAT_SIG_ORDER[i]] = 1; }
  return { sig: sig, flat: flat };
}

// 和弦名转调：根音 + 后缀 + 斜杠低音。如 Dm7b5 / Abmaj7 / C7/E
function _trChordPart(part, semis, flat){
  var m = /^([A-G])([#b♯♭]?)(.*)$/.exec(String(part || '').trim());
  if (!m) return part;
  var acc = m[2] === '#' || m[2] === '♯' ? 1 : (m[2] === 'b' || m[2] === '♭' ? -1 : 0);
  var pc = ((TR_NOTE_PC[m[1]] + acc + semis) % 12 + 12) % 12;
  return (flat ? TR_FLAT_ROOT : TR_SHARP_ROOT)[pc] + m[3];
}
function transposeChordLabel(lbl, semis, flat){
  var s = String(lbl || '');
  if (!s) return s;
  return s.split('/').map(function(p){ return _trChordPart(p, semis, flat) }).join('/');
}

function keyLabelText(kn){
  var s = String(kn || 'C');
  return s.replace(/b/g, '♭').replace(/#/g, '♯');
}
function updateTrShow(){
  var el = document.getElementById('trShow');
  if (!el) return;
  el.textContent = '1=' + keyLabelText(state.keyName || 'C');
  el.title = '当前调 ' + keyLabelText(state.keyName || 'C') + '：点两边按钮整首升 / 降半音';
}

function transposeScore(semis){
  semis = parseInt(semis, 10) || 0;
  if (!semis) return;
  if (!state.notes || !state.notes.length){
    toastEdit && toastEdit('还没有谱，先传一段音频或 MIDI');
    return;
  }
  if (editBusy){ toastEdit('上一拍还在重排，稍等一下再点'); return }
  snapshot();
  var ki = keyNameToPc(state.keyName || 'C');
  var npc = ((ki.pc + semis) % 12 + 12) % 12;
  var ent = (ki.minor ? MINOR_KEY_BY_PC : MAJOR_KEY_BY_PC)[npc] || (ki.minor ? ['Cm', -3] : ['C', 0]);
  var clamped = 0;
  state.notes.forEach(function(n){
    var m2 = Math.round(n.midi) + semis;
    if (m2 < 21){ m2 = 21; clamped++ }
    else if (m2 > 108){ m2 = 108; clamped++ }
    n.midi = m2;
  });
  state.keyName = ent[0];
  state.keyFifths = ent[1];
  var flat = ent[1] < 0;
  state.chords = (state.chords || []).map(function(c){
    var o = {}; for (var k in c) o[k] = c[k];
    o.label = transposeChordLabel(c.label, semis, flat);
    return o;
  });
  updateTrShow();
  var ksig = keySigForFifths(ent[1]);
  state.keySig = ksig.sig;
  state.keyFlat = ksig.flat;
  var mk = document.getElementById('mKey');
  if (mk) mk.textContent = keyLabelText(ent[0]) + (ki.minor ? ' 小调' : ' 大调');
  // 所有音都换了个位置：改谱面板选中作废，但撤销栈保留（Ctrl+Z 可整体撤回移调）
  editSel = null; editCur = -1;
  editAddMode = false; nePinned = null;
  var d0 = document.getElementById('noteEdit'); if (d0){ d0.style.display = 'none'; d0.classList.remove('ne-addmode') }
  if (typeof syncUndoFab === 'function') syncUndoFab();
  if (synth.playing || synth.pending) stopAudio();
  /* v0.63.0：手机离线版 / 后端不在时，本地重排 ABC + 五线谱 + 简谱，并写回本机曲库 */
  if (BACKEND_OK === false){
    var ts0 = state.timeSig || { beats: 4, unit: 4 };
    var gs0 = state.gridSubdiv || 4;
    var barLen0 = Math.max(4, Math.round((ts0.beats || 4) * 4 / (ts0.unit || 4) * gs0));
    if (typeof markTriplets === 'function') markTriplets(state.notes, gs0);
    if (typeof markTuplets === 'function') markTuplets(state.notes, gs0);
    state.abc = buildAbc(state.notes, {
      title: state.title || '未命名',
      keyName: ent[0],
      keySig: state.keySig,
      keyFlat: state.keyFlat,
      bpm: state.bpm || 100,
      barLen: barLen0,
      timeSig: ts0,
      gsub: gs0,
      tempoMarks: state.tempoMarks || null
    });
    state.abcMap = null;
    state.jianpuSvg = null;
    state.musicxml = localMusicXmlForState();
    renderScore(state.abc);
    renderJianpuView(true);
    setView(state.view || 'staff');
    try { localSaveCurrent(); } catch (e) {}
    toastEdit && toastEdit('已移调 ' + (semis > 0 ? '♯+' : '♭') + semis + ' → 1=' + keyLabelText(ent[0]) + '（离线本地重排）');
    if (clamped) setTimeout(function(){ toastEdit('有 ' + clamped + ' 个音超出钢琴音域，已贴到最边上') }, 600);
    return;
  }
  rebuildScore('已移调 ' + (semis > 0 ? '♯+' : '♭') + semis + ' → 1=' + keyLabelText(ent[0]) +
               '，重新排版…');
  if (clamped) setTimeout(function(){ toastEdit('有 ' + clamped + ' 个音超出钢琴音域，已贴到最边上') }, 600);
}

var LETTERS = ['C','D','E','F','G','A','B'];
var PC_NAME = ['C','^C','D','^D','E','F','^F','G','^G','A','^A','B'];

// 12 个调的调号表：主音 pc → {ABC 调名, fifths, 被升高的音级, 被降低的音级}
// 降号调是 v0.20.4 补的。以前只有 7 个升号调，Eb / Bb / F / Ab 这些
// 一律被当成 C 调（无升降号），于是谱面上所有 Eb、Ab、Bb 都写成临时 #D / #G / #A，
// 整页全是升号，读起来极其费劲，也完全不是作者的本意。
var KEY_SIGS = {
  0:  { name: 'C',  fifths: 0,  sharps: [],                 flats: [] },
  7:  { name: 'G',  fifths: 1,  sharps: ['F'],               flats: [] },
  2:  { name: 'D',  fifths: 2,  sharps: ['F','C'],           flats: [] },
  9:  { name: 'A',  fifths: 3,  sharps: ['F','C','G'],       flats: [] },
  4:  { name: 'E',  fifths: 4,  sharps: ['F','C','G','D'],   flats: [] },
  11: { name: 'B',  fifths: 5,  sharps: ['F','C','G','D','A'], flats: [] },
  6:  { name: 'F#', fifths: 6,  sharps: ['F','C','G','D','A','E'], flats: [] },
  5:  { name: 'F',  fifths: -1, sharps: [], flats: ['B'] },
  10: { name: 'Bb', fifths: -2, sharps: [], flats: ['B','E'] },
  3:  { name: 'Eb', fifths: -3, sharps: [], flats: ['B','E','A'] },
  8:  { name: 'Ab', fifths: -4, sharps: [], flats: ['B','E','A','D'] },
  1:  { name: 'Db', fifths: -5, sharps: [], flats: ['B','E','A','D','G'] }
};

// 黑键的两种拼写：pc → [升号形, 降号形]
var BLACK_SPELL = {
  1:  ['^C', '_D'],
  3:  ['^D', '_E'],
  6:  ['^F', '_G'],
  8:  ['^G', '_A'],
  10: ['^A', '_B']
};

function clamp(v,a,b){ return Math.max(a, Math.min(b, v)) }
function log2(x){ return Math.log(x)/Math.LN10*Math.LOG10E ? Math.log(x)/Math.LN2 : Math.log(x)/Math.LN2 }
/* v0.61.1：静态 vendor 资源按版本号带 query（配合后端一年 immutable 缓存），升级换版本即换 URL，不会拿到旧内核。
   版本取 app.js 自身 script src 的 ?v=（与 index.html / Service Worker 预缓存一致），不依赖 #verTag：
   那个节点连上后端后会被改写成「v0.61.1 · 本地后端」，甚至可能是后端版本号。 */
var PS_ASSET_VER = (function(){
  try {
    var sc = document.currentScript || document.querySelector('script[src*="app.js"]');
    var m = sc && String(sc.src || '').match(/[?&]v=([0-9A-Za-z._-]+)/);
    if (m) return m[1];
  } catch(e){}
  var t = document.getElementById('verTag');
  var m2 = ((t && t.textContent) || '').trim().match(/^v?(\d+(?:\.\d+)+)/);
  return m2 ? m2[1] : 'dev';
})();
function psVer(){ return PS_ASSET_VER; }

/* ---------- 1. 载入 abcjs（v0.38.0：先试本地 vendor，再切 CDN 兜底） ---------- */
function loadAbcjs(){
  return new Promise(function(resolve, reject){
    if (window.ABCJS) return resolve();
    function inject(src, ok, fail){
      var s = document.createElement('script');
      s.src = src; s.async = true; s.onload = ok; s.onerror = fail;
      document.head.appendChild(s);
    }
    inject('./vendor/abcjs-basic-min.js?v=' + psVer(),
      resolve,
      function(){
        inject('https://fastly.jsdelivr.net/npm/abcjs@6.4.4/dist/abcjs-basic-min.js',
          resolve,
          function(){
            inject('https://cdnjs.cloudflare.com/ajax/libs/abcjs/6.4.4/abcjs-basic-min.js', resolve, reject);
          });
      });
  });
}

/* ---------- 2. MIDI 解析（SMF format 0/1） ---------- */
function parseMidi(buffer){
  var dv = new DataView(buffer), p = 0;
  function tag(){ var s=''; for(var i=0;i<4;i++) s += String.fromCharCode(dv.getUint8(p++)); return s; }
  function u32(){ var v = dv.getUint32(p); p += 4; return v; }
  function u16(){ var v = dv.getUint16(p); p += 2; return v; }
  function vlq(){ var v=0,b; do{ b = dv.getUint8(p++); v = (v<<7) | (b & 0x7f); } while(b & 0x80); return v; }

  if (tag() !== 'MThd') throw new Error('这不是 MIDI 文件（找不到 MThd 头）');
  // MThd 之后依次是 format(2) / ntrks(2) / division(2)。
  // 这里原来写成 `ntrks = u16(); u16();`，ntrks 实际拿到的是 format（0 或 1），
  // 真正的轨道数被丢掉了：format 1 只解析第一条 tempo 轨（没有音符），
  // format 0 则一个轨都不解析，两种都必然抛「这个 MIDI 里没有音符」。
  var hlen = u32(); u16();          // 跳过 format
  var ntrks = u16();
  var division = u16();
  p += hlen - 6;

  // division 高位为 1 表示 SMPTE 时间码（帧率 + 每帧 tick），不是「每四分音符多少 tick」。
  // 这种文件的 tick 要先经帧率换算成秒，而 MIDI 里没有 tempo 就没法折回拍，
  // 硬当 PPQ 用会让整首时值错得离谱（实测 division=0xE728 被读成 59176）。
  // SMPTE 只在影视配乐同步里出现，宁可明确拒绝，也不要排出错谱。
  if (division & 0x8000){
    throw new Error('这是 SMPTE 时间码格式的 MIDI（division=0x' + division.toString(16) +
                    '），不按拍记录，无法排成谱。请在 DAW 里另存为普通 MIDI（PPQ 时基）再导入。');
  }

  var raw = [];   // {midi, tick, durTick, vel}
  var tempos = [];
  var timeSigs = [];   // {tick, num, den}  —— 来自 meta FF 58
  var keySigs  = [];   // {tick, sf, minor} —— 来自 meta FF 59

  for (var t = 0; t < ntrks; t++){
    if (p + 8 > buffer.byteLength) break;
    if (tag() !== 'MTrk') break;
    var len = u32(), end = p + len;
    var tick = 0, running = 0;
    var open = {};   // "ch:note" -> {tick, vel}

    while (p < end){
      tick += vlq();
      var status = dv.getUint8(p);
      if (status & 0x80){ p++; running = status; } else { status = running; }
      var type = status & 0xF0;

      if (status === 0xFF){
        var meta = dv.getUint8(p++), mlen = vlq();
        if (meta === 0x51 && mlen === 3){
          var us = (dv.getUint8(p) << 16) | (dv.getUint8(p+1) << 8) | dv.getUint8(p+2);
          tempos.push({tick: tick, us: us});
        } else if (meta === 0x58 && mlen >= 2){
          // FF 58 04 nn dd cc bb —— 拍号 nn / 2^dd。以前整段被跳过，
          // 于是 3/4 圆舞曲、6/8 复拍子一律被当成 4/4，小节线全错。
          timeSigs.push({tick: tick, num: dv.getUint8(p), den: Math.pow(2, dv.getUint8(p+1))});
        } else if (meta === 0x59 && mlen >= 2){
          // FF 59 02 sf mi —— sf 为正表示升号个数，为负表示降号个数
          keySigs.push({tick: tick, sf: dv.getInt8(p), minor: dv.getUint8(p+1)});
        }
        p += mlen;
        if (meta === 0x2F) break;
      } else if (status === 0xF0 || status === 0xF7){
        p += vlq();
      } else if (type === 0x90 || type === 0x80){
        var note = dv.getUint8(p++), vel = dv.getUint8(p++);
        var ch = status & 0x0F, key = ch + ':' + note;
        if (type === 0x90 && vel > 0){
          var prev = open[key];
          if (prev){
            // 同通道同音高没关就重击：按标准语义先把前一个关掉。
            // 以前直接覆盖 open[key]，前一个音凭空消失（颤音、踏板共鸣处会丢音）。
            raw.push({midi: note, tick: prev.tick, durTick: Math.max(tick - prev.tick, 1), vel: prev.vel, ch: ch});
          }
          open[key] = {tick: tick, vel: vel};
        } else {
          var o = open[key];
          if (o){
            raw.push({midi: note, tick: o.tick, durTick: Math.max(tick - o.tick, 1), vel: vel || o.vel, ch: ch});
            delete open[key];
          }
        }
      } else if (type === 0xC0 || type === 0xD0){
        p += 1;
      } else if (type === 0xA0 || type === 0xB0 || type === 0xE0){
        p += 2;
      } else {
        break; // 不认识的字节，止损
      }
    }
    // 轨末还剩没关掉的音：真实导出工具常这样（尤其最后一个音），以前直接丢弃，
    // 于是整首的收尾音凭空消失。按轨末位置收尾，时值至少 1 tick。
    for (var k in open){
      var left = open[k];
      raw.push({midi: parseInt(k.slice(k.indexOf(':') + 1), 10),
                tick: left.tick, durTick: Math.max(tick - left.tick, 1), vel: left.vel,
                ch: parseInt(k.slice(0, k.indexOf(':')), 10)});
    }
    p = end;
  }

  // 通道 10（0-based 通道号 9）是 GM 打击乐轨。那里的「音高」字节表示鼓件编号
  // （35=底鼓、42=闭镲、49=吊镲…），不是音高，排成五线谱就是一堆毫无意义的音。
  // 整轨剔除；如果剔完一个音都不剩，说明拖进来的是纯鼓 MIDI，直接拒绝并说清原因。
  var drumCount = 0;
  raw = raw.filter(function(n){
    if (n.ch === 9){ drumCount++; return false; }
    return true;
  });

  if (!raw.length){
    if (drumCount){
      throw new Error('这是鼓轨 MIDI：' + drumCount + ' 个音符全在通道 10（打击乐），' +
                      '音高字节代表鼓件编号而不是音高，排不出钢琴谱。' +
                      '请导入钢琴或旋律声部的 MIDI。');
    }
    throw new Error('这个 MIDI 里没有音符');
  }
  if (drumCount){
    console.warn('[谱刻] 已剔除通道 10 打击乐轨的 ' + drumCount + ' 个音符');
  }

  return { raw: raw, division: division, tempos: tempos,
           timeSigs: timeSigs, keySigs: keySigs, drumsDropped: drumCount };
}

/* 从拍号事件里挑一个可用的：取第一个分母是 2 的幂、分子在 1..12 的 */
function pickTimeSig(timeSigs){
  if (!timeSigs || !timeSigs.length) return null;
  for (var i = 0; i < timeSigs.length; i++){
    var t = timeSigs[i];
    var den = Math.round(t.den);
    if (t.num >= 1 && t.num <= 12 && den >= 1 && den <= 16) {
      return { beats: t.num, unit: den };
    }
  }
  return null;
}

/* FF 59 的 sf 是升降号个数，-7..+7 对应 Cb..C# */
var KEY_BY_FIFTHS = ['Cb','Gb','Db','Ab','Eb','Bb','F','C','G','D','A','E','B','F#','C#'];
function pickKeySig(keySigs){
  if (!keySigs || !keySigs.length) return null;
  var k = keySigs[0];
  if (k.sf < -7 || k.sf > 7) return null;
  return { name: KEY_BY_FIFTHS[k.sf + 7], fifths: k.sf, minor: k.minor };
}

/* 这首 MIDI 里有没有三连音：看音符起点落在「十六分格」的 1/3、2/3 处占多大比例。
   有就说明十六分网格装不下这些音，得换成 1/12 网格。 */
function detectTriplet(raw, division){
  if (!raw.length || !division) return false;
  var third = division / 3;

  /* 主判据：找「连续三个起点，间隔都等于 division/3」的三连音组。
     以前找到一组就 return true —— 快速跑动里偶然出现的等间隔三连音太常见，
     一组就把整首切成 12 格，正常的十六分被重排成 3 格/2 格交替，听感整体错位。
     现在要至少两组（中间至少隔开一个音），真三连音很少只出现一次。 */
  var ticks = raw.map(function(n){ return n.tick }).sort(function(a,b){ return a - b });
  var sixth = division / 6;                    // 十六分三连音的间隔（一拍 6 个）
  var groups = 0;
  for (var i = 0; i + 2 < ticks.length; i++){
    var d1 = ticks[i+1] - ticks[i], d2 = ticks[i+2] - ticks[i+1];
    var is3 = Math.abs(d1 - third) < third * 0.10 && Math.abs(d2 - third) < third * 0.10;
    var is6 = Math.abs(d1 - sixth) < sixth * 0.18 && Math.abs(d2 - sixth) < sixth * 0.18;
    if (is3 || is6){
      groups++;
      i += 1;                                  // 跳过这组，别把同一组数两次
      if (groups >= 2) return true;
    }
  }

  /* 只有一组时，要求全曲落点也明显偏三连音才认。
     容差从 0.16 收到 0.07：0.16 那档实际覆盖了十六分格 17%–83% 的整片区域，
     摇摆、附点、微时序全被算成三连音，是最主要的误判来源。
     这条兜底不依赖 groups：十六分三连音的间隔是 /6，主判据的 /3 对不上，
     整首只有这一类连音时全靠这里认出来。 */
  var g4 = division / 4, hit = 0;
  ticks.forEach(function(t){
    var f = (t / g4) % 1;
    if (Math.abs(f - 1/3) < 0.07 || Math.abs(f - 2/3) < 0.07) hit++;
  });
  return hit >= 6 && hit / ticks.length >= 0.22;
}

/* 这首 MIDI 需不需要 1/32 网格（8 格/拍）。
   判据：起音落在「1/8 拍」上、却不在「1/4 拍」上 —— 也就是三十二分位置。
   十六分网格（4 格/拍）装不下这类音：量化会把三十二分拉长成十六分（时值翻倍），
   相邻的还会挤在一起被连音线串起来，整页谱糊成一团。
   实测某份 1400 音的转录 MIDI（division=960，时值有 33 种、全是 120 的倍数、
   起音落点遍布 0/120/.../840）在 4 格网格下就是那种"密密麻麻 + 一堆连音线"的样子。
   阈值取 3%：低于这个比例的零星细偏移当手抖浮点误差忽略，
   免得一个音把整首提到 8 格、符值全变碎。 */
function detectFineGrid(raw, division){
  if (!raw.length || !division) return false;
  var eighth = division / 8;                 // 1/32 音符 = 1/8 拍
  var sixteenth = division / 4;
  if (eighth <= 0) return false;
  var hit = 0;
  raw.forEach(function(n){
    var onEighth = Math.abs((n.tick / eighth) % 1) < 0.02;
    var onSixteenth = Math.abs((n.tick / sixteenth) % 1) < 0.02;
    if (onEighth && !onSixteenth) hit++;
  });
  return hit >= 10 && hit / raw.length >= 0.05;
}

/* 合法的格数：2 的幂，加上三连音会用到的那几个（3/6/12/24）。
   除此之外的格数 abcjs 画不出符头，会报 Duration not representable。 */
var LEGAL_DURS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96];
function snapDur(d){
  if (d <= 1) return 1;
  var best = d, bd = 1e9;
  for (var i = 0; i < LEGAL_DURS.length; i++){
    var x = Math.abs(LEGAL_DURS[i] - d);
    if (x < bd){ bd = x; best = LEGAL_DURS[i]; }
  }
  // 差一格以内：短奏误差，直接修
  if (bd <= 1) return best;
  /* 差得多的时候以前保留原值 —— abcjs 遇到 19、26 这种格数会报
     Duration not representable，那个音在谱面上直接没了，试听也对不上。
     长音的真实时值本来就只能取近似（后面有没有下一个音、小节线在哪儿，
     都影响记谱），所以一律收拢到最近的合法值。实测用户那份 1400 个音里
     有 24 个是 10–78 这种非整格长音，全都卡在这一步。 */
  return best;
}

/* 给三连音音符补上后端要的三个字段。
   后端 xml_gen 不按 start 反推三连音位置（1/16 网格上算不整），
   而是用 tb（拍头格）+ tpos（拍内第几分），tick = tb*U + tpos*TPT。
   所以改谱走 /api/rebuild 时，这三个字段必须带过去，否则一改音三连音就塌。 */
function markTriplets(notes, sb){
  if (sb !== 12) return notes;
  var unit = sb / 3;                                  // 三连音的一分 = 4 格
  var tid = 0;                                        // 组号：后端按它分组画括号，每组必须唯一
  var sorted = notes.slice().sort(function(a,b){ return a.start - b.start || a.midi - b.midi });
  for (var i = 0; i + 2 < sorted.length; i++){
    var a = sorted[i], b = sorted[i+1], c = sorted[i+2];
    if (a.dur === unit && b.dur === unit && c.dur === unit &&
        b.start === a.start + unit && c.start === a.start + unit * 2){
      var tb = Math.floor(a.start / sb) * sb;         // 这一组的拍头（格口径，与 sub 一致）
      tid++;
      a.trip = b.trip = c.trip = tid;
      a.tpos = 0; b.tpos = 1; c.tpos = 2;
      a.tb = b.tb = c.tb = tb;
      i += 2;
    }
  }
  return notes;
}

/* 五连音 / 七连音：一拍里等间隔的 5 个或 7 个音。
   12 格网格装不下（12/5 = 2.4 格），但 abcjs 的 (p:4:p 内部写十六分就能精确画出来，
   p 个正好占满一拍，谱面显示为标准 tuplet 括号，试听也按真实等分播，两边一致。
   标记字段与三连音同构：tupl = 5|7，tpos = 拍内第几个，tb = 拍头格。
   先测 7 再测 5：5 个音凑不齐 7 个同拍的音，天然互斥。 */
function markTuplets(notes, sb){
  if (sb !== 12) return notes;
  [7, 5].forEach(function(n){
    var sorted = notes.slice().sort(function(a,b){ return a.start - b.start || a.midi - b.midi });
    var step = sb / n;                                  // 理论间隔（格）
    /* 间隔容忍：量化到整数格以后，7 连音的真实间隔 1.714 只能落成 1 或 2，
       与理论值差 0.286 / 0.714，所以容忍必须 ≥ 0.75×step，否则真七连音一个都认不出来。
       「5 个十六分（间隔 3 格）」这类误判不靠这个阈值挡，靠下面的 obs 整数排除。 */
    var tol = step * 0.75;
    for (var i = 0; i + n - 1 < sorted.length; i++){
      var g0 = sorted[i];
      if (g0.trip || g0.tupl) continue;                 // 已归组的不重复标记
      var beat = Math.floor(g0.start / sb);
      if (Math.abs(g0.start - beat * sb) > 0.6) continue;   // 组首必须贴拍头（绝对格数，别用比例）
      var ok = true, prev = g0;
      for (var k = 1; ok && k < n; k++){
        var g = sorted[i + k];
        if (!g || g.trip || g.tupl || Math.floor(g.start / sb) !== beat){ ok = false; break; }
        if (Math.abs(g.start - prev.start - step) > tol){ ok = false; break; }
        if (Math.abs(g.dur - g0.dur) > 1){ ok = false; break; }     // 组内时值应基本一致
        if (g.dur > step + 1.2){ ok = false; break; }               // 连音里的音不可能比一格还长
        prev = g;
      }
      if (!ok) continue;
      /* 实测平均间隔落在整数格上（±0.25），说明这就是普通的整数等分
         （十六分=3 格、三十二分=1.5 格那类），不是 5/7 连音。
         5 连音平均 2.4、7 连音 1.714，都离整数有明显距离。 */
      var obs = (sorted[i + n - 1].start - g0.start) / (n - 1);
      if (Math.abs(obs - Math.round(obs)) < 0.25) continue;
      /* 组后若还有音留在本拍内，说明这是 6/8 连音之类，不是纯 5/7 连音。
         留半格余量：连音正好占满一拍时下一个音会落在下一拍头。 */
      var nxt = sorted[i + n];
      if (nxt && Math.floor(nxt.start / sb) === beat &&
          nxt.start < beat * sb + sb - 0.5) continue;
      var tb = beat * sb;
      for (var k2 = 0; k2 < n; k2++){
        sorted[i + k2].tupl = n;
        sorted[i + k2].tpos = k2;
        sorted[i + k2].tb = tb;
      }
      i += n - 1;
    }
  });
  return notes;
}

/* 左右手判据 —— 和后端 server/hands.py 同一套（v0.21.0 起全站唯一一份）。
   以前试听按「≥58 就是右手」一刀切，做了分谱以后会和谱面上的归属对不上：
   55–61 的边界音跟随上一个音，同一组三连音整组同手，同一时刻起音各自判。
   （v0.23.0 起放在这里，midiToUnitNotes 的 legatoFill 也要用；§7 试听同样引用这份。） */
var HAND_SPLIT = 58;

function handOfMidi(midi, prev){
  if (midi >= 62) return 1;
  if (midi <= 54) return 2;
  return prev || (midi >= HAND_SPLIT ? 1 : 2);
}

/* v0.28.0：手型跨度；v0.34.1 起上限收紧为「一个八度（12 半音）」+ 1·3·5 指法（一只手
   同时最多按住 3 个键）。一只手同时按住 / 同一时刻弹下的音，最高到最低不能超过 12 个
   半音；10 个半音（7 度）以内舒服。基准判法（上面 handOfMidi）会把同一时刻的一整组音
   按各自音高乱塞，比如 G3+G5、A1+A2+A3、E2+A3 全进左手 —— 实际根本够不着。这里按音高
   枚举分界点（低的一截给左手、高的一截给右手），同刻跨度 >12 重罚（必须拆），和这只手
   还在按住的音合起来 >12 或键数 >3 也重罚（优先选腾得出来的手），再按音高缝隙 / 原归属
   / 58 分界挑最优。普通单音与正常和弦的基准判法本来就是最优解，原样不动。
   代价全是整数，和后端 server/hands.py 的 split_hands 逐位一致。 */
function splitHands(notes, spanMax){
  /* v0.41.0 连贯排谱（与后端 server/hands.py 的 split_hands 逐位一致）：
     按起音时刻逐组 beam search（束宽 12），状态记两只手的手位中心和还按着的音。
     物理极限仍是一个八度（spanMax 8..12），但「舒服跨度」8 半音（6 度内）按平方重罚；
     手位移动 5 半音内免费、超出平方罚，快速移动超过一个八度加倍重罚——一只手不会
     刚在低音区又突然飙到最高音，跨度大的单音旋律会自然拆给两只手轮流接。
     超过 3 键是软罚（900/键），4 键和弦比硬拆到另一只手大跳更合理；5 键以上重罚。
     音符带 fixHand=1/2 时强制按手动归属；三连音整组同手（手动锁定不被覆盖）。 */
  spanMax = parseInt(spanMax || 0, 10);
  if (!(spanMax >= 8 && spanMax <= 12)){
    spanMax = (typeof state !== 'undefined' && state) ? parseInt(state.handSpan, 10) : 0;
  }
  if (!(spanMax >= 8 && spanMax <= 12)) spanMax = 12;
  /* v0.48.0 性能：同一份 notes（起音 / 音高 / 时值 / 锁定 / 三连音组不变）只算一次。
     编辑面板每点一个音、每次试听 buildEvents、每次切分谱视图都会调 splitHands；
     2500 音长曲单次 70–120 ms（手机上 300 ms+），缓存后重复调用 < 1 ms。
     key 用精确字段串而不是指纹，避免哈希碰撞把左右手分错。 */
  var _n0 = notes ? notes.length : 0, _parts = new Array(_n0 + 1);
  _parts[0] = spanMax;
  for (var _z = 0; _z < _n0; _z++){
    var _q = notes[_z];
    _parts[_z + 1] = _q.start + '|' + _q.midi + '|' + _q.dur + '|' + (_q.fixHand || 0) + '|' + (_q.trip || 0);
  }
  var _memoKey = _parts.join(';');
  if (splitHands._memo && splitHands._memo.key === _memoKey) return splitHands._memo.hs.slice();
  var MAX_SPAN = spanMax;
  var COMFORT = Math.max(4, Math.min(spanMax - 2, 8));
  var COMFORT_W = 90, MAX_KEYS = 3, KEYS_W = 900, KEYS_HARD = 5, HOLD_CAP = 3;
  var MOVE_FREE = 5, MOVE_W = 8, LEAP_SAFE = 12, LEAP_W = 300, REG_W = 30, BEAM = 12;
  function fixOf(n){
    var f = n ? parseInt(n.fixHand, 10) : 0;
    return (f === 1 || f === 2) ? f : 0;
  }
  var n = notes.length, hs = new Array(n);
  for (var z0 = 0; z0 < n; z0++) hs[z0] = 0;
  if (!n) return hs;
  var order = [];
  for (var i0 = 0; i0 < n; i0++) order.push(i0);
  order.sort(function(a, b){
    return notes[a].start - notes[b].start || notes[a].midi - notes[b].midi || a - b;
  });
  /* 1) 基准归属 */
  var base = new Array(n);
  var prev = null, prevSt = null;
  for (var k0 = 0; k0 < order.length; k0++){
    var ii = order[k0], st0 = notes[ii].start;
    var p0 = (st0 !== prevSt) ? prev : null;
    var fh0 = fixOf(notes[ii]);
    prev = fh0 || handOfMidi(notes[ii].midi, p0);
    prevSt = st0;
    base[ii] = prev;
  }
  /* 2) 按起音时刻分组（有序） */
  var groups = [], onsets = [];
  for (var oi = 0; oi < order.length; oi++){
    var gi0 = order[oi], gst = notes[gi0].start;
    if (!groups[gst]){ groups[gst] = []; onsets.push(gst); }
    groups[gst].push(gi0);
  }
  onsets.sort(function(a, b){ return a - b; });
  var gList = [];
  for (var og = 0; og < onsets.length; og++){
    var gst2 = onsets[og];
    var arr0 = groups[gst2].slice().sort(function(a, b){
      return notes[a].midi - notes[b].midi || a - b;
    });
    gList.push({ st: gst2, idx: arr0 });
  }
  function moveCost(prevC, c){
    if (prevC === null || prevC === undefined) return 0;
    var dd = Math.abs(c - prevC);
    var ex = dd - MOVE_FREE;
    var c1 = (ex > 0) ? ex * ex * MOVE_W : 0;
    var ex2 = dd - LEAP_SAFE;
    if (ex2 > 0) c1 += ex2 * ex2 * LEAP_W;
    return c1;
  }
  function spanOf(arr){ return arr.length > 1 ? arr[arr.length - 1] - arr[0] : 0; }
  function unionSpan(arr, act){
    var lo = null, hi = null, q;
    if (arr.length){
      lo = arr[0]; hi = arr[arr.length - 1];
    }
    for (q = 0; q < act.length; q++){
      var mm = act[q][1];
      if (lo === null || mm < lo) lo = mm;
      if (hi === null || mm > hi) hi = mm;
    }
    if (lo === null || hi === null) return 0;
    return hi - lo;
  }
  /* 节点表：回溯每组的归属 */
  var nodeParent = [-1], nodeItems = [null];
  /* 状态：[cost, serial, pos1, pos2, act1, act2, nodeId]；act 是 [end, midi] 的数组，按 end/midi 排序 */
  var states = [[0, 0, null, null, [], [], 0]];
  var serial = 0;
  for (var gi = 0; gi < gList.length; gi++){
    var st = gList[gi].st, idx = gList[gi].idx, m = idx.length;
    var midis = [], ends = [], fixes = [], maxdur = 0;
    for (var q0 = 0; q0 < m; q0++){
      var ni = notes[idx[q0]];
      midis.push(ni.midi);
      var dd0 = ni.dur || 0;
      if (dd0 > maxdur) maxdur = dd0;
      ends.push(st + Math.min(dd0, HOLD_CAP));
      fixes.push(fixOf(ni));
    }
    var glo = midis[0], ghi = midis[m - 1];
    var winEnd = st + Math.min(HOLD_CAP, maxdur);
    var futLowMap = {}, futHighMap = {};
    for (var gj = gi + 1; gj < gList.length && gList[gj].st < winEnd; gj++){
      var sj = gList[gj].st, jidx = gList[gj].idx;
      for (var jj = 0; jj < jidx.length; jj++){
        var mj = notes[jidx[jj]].midi;
        if (mj <= 54 && mj < glo){ (futLowMap[sj] = futLowMap[sj] || []).push(mj); }
        else if (mj >= 62 && mj > ghi){ (futHighMap[sj] = futHighMap[sj] || []).push(mj); }
      }
    }
    function grpListJs(mp){
      return Object.keys(mp).map(Number).sort(function(a, b){ return a - b; }).map(function(k){ return [k, mp[k]]; });
    }
    var futLow = grpListJs(futLowMap), futHigh = grpListJs(futHighMap);
    /* 候选：基准 + 各分界点，应用锁定，去重 */
    var rawCands = [];
    var bc0 = [];
    for (var q1 = 0; q1 < m; q1++) bc0.push(base[idx[q1]]);
    rawCands.push(bc0);
    for (var cut = 0; cut <= m; cut++){
      var cc0 = [];
      for (var q2 = 0; q2 < m; q2++) cc0.push(q2 < cut ? 2 : 1);
      rawCands.push(cc0);
    }
    var seenC = {}, cands = [];
    for (var rc = 0; rc < rawCands.length; rc++){
      var cc = rawCands[rc].slice(), allFree = true, leftCnt = 0;
      for (var q3 = 0; q3 < m; q3++){
        if (fixes[q3]){ cc[q3] = fixes[q3]; allFree = false; }
        if (cc[q3] === 2) leftCnt++;
      }
      var keyC = cc.join(',');
      if (seenC[keyC]) continue;
      seenC[keyC] = 1;
      cands.push([cc, allFree && leftCnt > 0 && leftCnt < m]);
    }
    /* v0.80.0 修（与 server/hands.py 逐位一致）：本组有手动锁定、但所有尊重锁定的切法都会
       让单手同刻跨度超过上限时，放宽本组锁定，改选跨度最小的切分；单音 / 正常和弦锁定不变。 */
    var hasAnyFix = false;
    for (var qf = 0; qf < m; qf++) if (fixes[qf]) hasAnyFix = true;
    if (hasAnyFix){
      var minLockMaxSpan = 1e9;
      for (var ck0 = 0; ck0 < cands.length; ck0++){
        var ckk = cands[ck0][0], mmax = 0;
        for (var hh0 = 1; hh0 <= 2; hh0++){
          var loK = null, hiK = null;
          for (var qk = 0; qk < m; qk++){
            if (ckk[qk] !== hh0) continue;
            var mk = midis[qk];
            if (loK === null || mk < loK) loK = mk;
            if (hiK === null || mk > hiK) hiK = mk;
          }
          if (loK !== null && hiK !== null && hiK - loK > mmax) mmax = hiK - loK;
        }
        if (mmax < minLockMaxSpan) minLockMaxSpan = mmax;
      }
      if (minLockMaxSpan > MAX_SPAN){
        var rawUnlocked = [bc0.slice()];
        for (var cutU = 0; cutU <= m; cutU++){
          var cu = [];
          for (var qU = 0; qU < m; qU++) cu.push(qU < cutU ? 2 : 1);
          rawUnlocked.push(cu);
        }
        for (var ru = 0; ru < rawUnlocked.length; ru++){
          var keyU = rawUnlocked[ru].join(',');
          if (seenC[keyU]) continue;
          seenC[keyU] = 1;
          cands.push([rawUnlocked[ru], false]);
        }
      }
    }
    var expanded = [];
    for (var si = 0; si < states.length; si++){
      var S0 = states[si];
      var cost0 = S0[0], pos1 = S0[2], pos2 = S0[3], nid = S0[6];
      var a1p = [], a2p = [], qq;
      for (qq = 0; qq < S0[4].length; qq++) if (S0[4][qq][0] > st) a1p.push(S0[4][qq]);
      for (qq = 0; qq < S0[5].length; qq++) if (S0[5][qq][0] > st) a2p.push(S0[5][qq]);
      for (var ci = 0; ci < cands.length; ci++){
        var cand = cands[ci][0], gapBonus = cands[ci][1];
        var new1 = [], new2 = [];
        for (var q4 = 0; q4 < m; q4++) (cand[q4] === 1 ? new1 : new2).push(midis[q4]);
        var s1 = spanOf(new1), s2 = spanOf(new2);
        var a1 = unionSpan(new1, a1p), a2 = unionSpan(new2, a2p);
        var k1 = new1.length + a1p.length, k2 = new2.length + a2p.length;
        var hard = Math.max(0, s1 - MAX_SPAN) + Math.max(0, s2 - MAX_SPAN);
        var ahard = Math.max(0, a1 - MAX_SPAN) + Math.max(0, a2 - MAX_SPAN);
        var keys = Math.max(0, k1 - MAX_KEYS) + Math.max(0, k2 - MAX_KEYS);
        var keyhard = Math.max(0, k1 - KEYS_HARD) + Math.max(0, k2 - KEYS_HARD);
        var o1 = Math.max(0, s1 - COMFORT), o2 = Math.max(0, s2 - COMFORT);
        var uo1 = Math.max(0, a1 - COMFORT), uo2 = Math.max(0, a2 - COMFORT);
        var cost = cost0 + hard * 1000000 + ahard * 1000000 + keyhard * 100000 + keys * KEYS_W +
                   (o1 * o1 + o2 * o2) * COMFORT_W +
                   (uo1 * uo1 + uo2 * uo2) * (COMFORT_W >> 1);
        /* 双手不交叉（含还按着的音） */
        var rlo = null, rhi = null, llo = null, lhi = null;
        if (new1.length){ rlo = new1[0]; rhi = new1[new1.length - 1]; }
        for (qq = 0; qq < a1p.length; qq++){
          if (rlo === null || a1p[qq][1] < rlo) rlo = a1p[qq][1];
          if (rhi === null || a1p[qq][1] > rhi) rhi = a1p[qq][1];
        }
        if (new2.length){ llo = new2[0]; lhi = new2[new2.length - 1]; }
        for (qq = 0; qq < a2p.length; qq++){
          if (llo === null || a2p[qq][1] < llo) llo = a2p[qq][1];
          if (lhi === null || a2p[qq][1] > lhi) lhi = a2p[qq][1];
        }
        if (rlo !== null && lhi !== null && lhi > rlo) cost += 20000 + (lhi - rlo) * 500;
        /* 前瞻罚 */
        var sides = [[futLow, a2p, 2], [futHigh, a1p, 1]];
        for (var qs = 0; qs < 2; qs++){
          var fGroups = sides[qs][0], acth = sides[qs][1], want = sides[qs][2];
          if (!fGroups.length) continue;
          for (var qg = 0; qg < fGroups.length; qg++){
            var fsj = fGroups[qg][0], grp = fGroups[qg][1], ms = [];
            for (qq = 0; qq < acth.length; qq++) if (acth[qq][0] > fsj) ms.push(acth[qq][1]);
            for (qq = 0; qq < m; qq++) if (cand[qq] === want && ends[qq] > fsj) ms.push(midis[qq]);
            var m2 = ms.concat(grp), mn = m2[0], mx = m2[0];
            for (qq = 1; qq < m2.length; qq++){ if (m2[qq] < mn) mn = m2[qq]; if (m2[qq] > mx) mx = m2[qq]; }
            if ((mx - mn > MAX_SPAN) || (m2.length > KEYS_HARD)) cost += 60000;
          }
        }
        /* 手位移动 + 音区归属 + 原归属 */
        var npos1 = pos1, npos2 = pos2;
        if (new1.length){
          var c1 = Math.floor((new1[0] + new1[new1.length - 1]) / 2);
          cost += moveCost(pos1, c1); npos1 = c1;
        }
        if (new2.length){
          var c2 = Math.floor((new2[0] + new2[new2.length - 1]) / 2);
          cost += moveCost(pos2, c2); npos2 = c2;
        }
        for (qq = 0; qq < m; qq++){
          var mid = midis[qq];
          if (cand[qq] === 1) cost += Math.max(0, 58 - mid) * REG_W;
          else cost += Math.max(0, mid - 58) * REG_W;
          if (base[idx[qq]] !== cand[qq]) cost += 10;
        }
        if (gapBonus){
          var gap = 0;
          for (qq = 0; qq < m - 1; qq++){
            if (cand[qq] === 2 && cand[qq + 1] === 1){
              var gg = midis[qq + 1] - midis[qq];
              if (gg > gap) gap = gg;
            }
          }
          cost -= gap;
        }
        var na1 = a1p.slice(), na2 = a2p.slice();
        for (qq = 0; qq < m; qq++){
          (cand[qq] === 1 ? na1 : na2).push([ends[qq], midis[qq]]);
        }
        na1.sort(function(a, b){ return a[0] - b[0] || a[1] - b[1]; });
        na2.sort(function(a, b){ return a[0] - b[0] || a[1] - b[1]; });
        serial++;
        var nodeId = nodeParent.length, items = [];
        for (qq = 0; qq < m; qq++) items.push([idx[qq], cand[qq]]);
        nodeParent.push(nid);
        nodeItems.push(items);
        expanded.push([cost, serial, npos1, npos2, na1, na2, nodeId]);
      }
    }
    expanded.sort(function(a, b){ return a[0] - b[0] || a[1] - b[1]; });
    var kept = [], seenSig = {};
    for (var ei = 0; ei < expanded.length; ei++){
      var stt = expanded[ei];
      var sig = stt[2] + '|' + stt[3] + '|' + JSON.stringify(stt[4]) + '|' + JSON.stringify(stt[5]);
      if (seenSig[sig]) continue;
      seenSig[sig] = 1;
      kept.push(stt);
      if (kept.length >= BEAM) break;
    }
    states = kept;
  }
  /* 3) 回溯最优路径 */
  var bestS = states[0];
  for (var bi = 1; bi < states.length; bi++){
    if (states[bi][0] < bestS[0] || (states[bi][0] === bestS[0] && states[bi][1] < bestS[1])) bestS = states[bi];
  }
  var back = bestS[6];
  while (back > 0){
    var items2 = nodeItems[back];
    for (var bk = 0; bk < items2.length; bk++) hs[items2[bk][0]] = items2[bk][1];
    back = nodeParent[back];
  }
  /* 4) 三连音整组同手（手动锁定不动） */
  var tg = {};
  for (var j3 = 0; j3 < n; j3++){
    if (notes[j3].trip){ (tg[notes[j3].trip] = tg[notes[j3].trip] || []).push(j3); }
  }
  var _tgKeys = Object.keys(tg);
  /* v0.48.0：旧版对每组三连音都全表扫 n 个音检查同刻跨度（O(组数×音数)），
     改成按起音时刻建索引，只查受影响的那几个时刻。 */
  var _byOnset = null;
  if (_tgKeys.length){
    _byOnset = {};
    for (var jj0 = 0; jj0 < _n0; jj0++){
      var on0 = notes[jj0].start;
      (_byOnset[on0] = _byOnset[on0] || []).push(jj0);
    }
  }
  function _badAt(onset){
    var ids = (_byOnset && _byOnset[onset]) || [];
    for (var hh = 1; hh <= 2; hh++){
      var lo = null, hi = null, cnt = 0;
      for (var q5 = 0; q5 < ids.length; q5++){
        var j5 = ids[q5];
        if (hs[j5] === hh){
          var mm5 = notes[j5].midi;
          if (lo === null || mm5 < lo) lo = mm5;
          if (hi === null || mm5 > hi) hi = mm5;
          cnt++;
        }
      }
      if (cnt > 1 && hi - lo > MAX_SPAN) return true;
    }
    return false;
  }
  _tgKeys.forEach(function(k2){
    var g = tg[k2], c1 = 0, l1 = 0, ln = 0;
    for (var q = 0; q < g.length; q++){
      if (hs[g[q]] === 1) c1++;
      if (fixOf(notes[g[q]])){ ln++; if (hs[g[q]] === 1) l1++; }
    }
    var win = ln ? ((l1 * 2 >= ln) ? 1 : 2) : ((c1 * 2 >= g.length) ? 1 : 2);
    var old = [];   /* v0.42.0：整组归并若制造 >MAX_SPAN 的同刻手型就回滚；v0.48.0 只存本组旧值 */
    for (var q1 = 0; q1 < g.length; q1++) old.push([g[q1], hs[g[q1]]]);
    for (var q2 = 0; q2 < g.length; q2++){
      if (!fixOf(notes[g[q2]])) hs[g[q2]] = win;
    }
    var bad = false;
    for (var q3 = 0; q3 < g.length && !bad; q3++){
      if (_badAt(notes[g[q3]].start)) bad = true;
    }
    if (bad){ for (var q4 = 0; q4 < old.length; q4++) hs[old[q4][0]] = old[q4][1]; }
  });
  splitHands._memo = { key: _memoKey, hs: hs.slice() };
  return hs;
}

/* 断奏编码的 MIDI：不少来源（从演奏视频扒的、合成器/教学 App 导出的「按键时长」）
   把音符时长记成实际按住琴键的时间，而不是乐谱上的时值 ——
   一个八分音符只记 1/4 拍（例如 960 PPQ 下固定 120 tick），后面全是空隙。
   照原样排谱就是满页「三十二分音符 + 三十二分休止」、简谱 0·6·0·6·，
   试听听着也全是断音、跟原曲对不上。

   做法：先判它是不是这种编码 —— 「时值 < 到下一个起音间隔的 75%」的音
   占到 35% 以上（正常记谱的 MIDI 一般不到 15%，不命中就原样不动）。
   命中后按手（handOfMidi/splitHands 同一套判据）把每个音补到「同一只手的
   下一个起音」：和弦整组一起补到下一组和弦，八分跑动补成八分、十六分补成十六分；
   时值已经 ≥ 间隔的音（长音、踏板延音）不动；间隔超过 4 拍的不补（那是真的休止）。 */
function legatoFill(notes, sb){
  var n = notes.length;
  if (n < 12) return 0;
  var seen = {}, onsets = [], i;
  for (i = 0; i < n; i++){
    var s = notes[i].start;
    if (!seen[s]){ seen[s] = 1; onsets.push(s) }
  }
  onsets.sort(function(a, b){ return a - b });
  function nextOnset(arr, st){
    var lo = 0, hi = arr.length;
    while (lo < hi){ var m = (lo + hi) >> 1; if (arr[m] <= st) lo = m + 1; else hi = m }
    return lo < arr.length ? arr[lo] : -1;
  }
  var shortCnt = 0, measured = 0;
  for (i = 0; i < n; i++){
    var nxt = nextOnset(onsets, notes[i].start);
    if (nxt < 0) continue;
    measured++;
    if (notes[i].dur < (nxt - notes[i].start) * 0.75) shortCnt++;
  }
  if (measured < 12 || shortCnt / measured < 0.35) return 0;

  var hs = splitHands(notes);
  var handSt = { 1: {}, 2: {} };
  for (i = 0; i < n; i++) handSt[hs[i]][notes[i].start] = 1;
  var handOn = {};
  [1, 2].forEach(function(h){
    handOn[h] = Object.keys(handSt[h]).map(Number).sort(function(a, b){ return a - b });
  });
  var cap = 4 * (sb || 4);          // 最多补 4 拍
  var filled = 0;
  for (i = 0; i < n; i++){
    var nx = nextOnset(handOn[hs[i]], notes[i].start);
    if (nx < 0) continue;
    var gap = nx - notes[i].start;
    if (gap <= cap && notes[i].dur < gap){ notes[i].dur = gap; filled++ }
  }
  return filled;
}

/* 把 MIDI 原始音符量化到网格，单位 = 1/sub 拍。
   sub = 4 是十六分音符（老口径）；sub = 12 时十六分占 3 格、三连音占 4 格，
   两者能共存 —— 三连音的真实 tick 是 division/3，只有 12 格量化才不会
   被四舍五入成 1-2-1 的畸形节奏。 */
function midiToUnitNotes(raw, division, sub){
  var sb = sub || 4;
  // 时基为 0 会让下面所有除法变成 Infinity/NaN，谱面直接崩，这里先拦掉。
  if (!division || division <= 0){
    throw new Error('这个 MIDI 的时基是 0（division=0），没法判断音符位置，文件可能已损坏。');
  }
  var grid = division / sb;
  var out = raw.map(function(n){
    return {
      start: Math.round(n.tick / grid),
      dur:   Math.max(1, Math.round(n.durTick / grid)),
      midi:  n.midi,
      // 解析出来的 velocity（0-127）必须带下去：以前这里只有三个字段，
      // MIDI 转谱出来的谱面和试听全都没有力度，白丢一路信息。
      vel:   n.vel || 80
    };
  });
  // 起点对齐 + 去掉完全重复（多轨同音）
  var seen = {}, clean = [];
  out.sort(function(a,b){ return a.start - b.start || a.midi - b.midi });
  out.forEach(function(n){
    var k = n.start + '_' + n.midi;
    if (seen[k]) return;
    seen[k] = 1; clean.push(n);
  });

  /* 断奏编码的 MIDI（v0.23.0）：先把「按键时长」按手补成乐谱时值，
     否则满页三十二分音符 + 休止。不是断奏编码的 MIDI 原样不动（见 legatoFill）。 */
  legatoFill(clean, sb);

  /* 时值吸附：谱上写的时值是「这个音要占多久」，而 MIDI 里的实奏时长
     往往只有 90%~95%（断奏更短）。4 格网格下差半格四舍五入就回去了，
     但 12 格网格更细，四分音符 11.4 格会被舍成 11 —— 11/48 不是合法符值，
     abcjs 直接报 Duration not representable。
     规则：到下一个音只差 1 格以内、且比实奏时长更长时，就按那个间隔补齐。 */
  for (var i = 0; i + 1 < clean.length; i++){
    var gap = clean[i+1].start - clean[i].start;
    if (gap > clean[i].dur && gap <= clean[i].dur + 1) clean[i].dur = gap;
  }
  // 曲末那个音没有「下一个音」可参照，单独把非法的格数拉回合法值
  clean.forEach(function(n){ n.dur = snapDur(n.dur) });

  return clean;
}

/* 从 tempo 事件里取一个代表性 BPM，用于试听和显示 */
function pickTempo(tempos, division){
  if (!tempos || !tempos.length) return 120;
  var t = tempos[0];
  return Math.round(60000000 / t.us);
}

/* ---------- 3. 音频识别（单声部，短时自相关） ----------
   v0.47.0：按设备硬件自动分给若干 Web Worker；手机 8 核（天玑 7025 基线）4 线程、
   电脑按逻辑核自动 2–6 线程；Worker 不可用时自动回退主线程同步实现。 */
var _detectPool = null;
function _detectPoolWorkers(){
  var n = Math.max(1, Math.min(6, (CLIENT_HW && CLIENT_HW.workerThreads) || 2));
  // v0.49.0：用户改了线程数，且当前没在识别 → 按新线程数重建 Worker 池
  if (_detectPool && _detectPool.length !== n && !Object.keys(_detectTasks || {}).length){
    for (var k = 0; k < _detectPool.length; k++){
      try { _detectPool[k].terminate() } catch (e) {}
    }
    _detectPool = null;
  }
  if (_detectPool) return _detectPool;
  _detectPool = [];
  if (typeof Worker === 'undefined') return _detectPool;
  for (var i = 0; i < n; i++){
    try {
      var w = new Worker('./detect-worker.js');
      w.onmessage = _detectWorkerMsg;
      w.onerror = function(){};
      _detectPool.push(w);
    } catch (e) { /* 个别浏览器不支持时少开几个，下面会兜底 */ }
  }
  return _detectPool;
}
var _detectTaskSeq = 0, _detectTasks = {};
function _detectWorkerMsg(ev){
  var m = ev.data || {}, task = _detectTasks[m.id];
  if (!task) return;
  if (m.type === 'progress'){
    var prev = task.chunkDone[m.chunk] || 0;
    var cur = Math.max(prev, m.done || 0);
    task.finished += (cur - prev);
    task.chunkDone[m.chunk] = cur;
    if (task.onProgress && task.totalFrames > 0){
      var frac = Math.max(0, Math.min(1, task.finished / task.totalFrames));
      task.onProgress(0.15 + 0.6 * frac);
    }
  } else if (m.type === 'done'){
    var old = task.chunkDone[m.chunk] || 0;
    var totalChunk = (task.chunks[m.chunk] && task.chunks[m.chunk].count) || old;
    task.finished += Math.max(0, totalChunk - old);
    task.results[m.chunk] = m.frames || [];
    task.remaining--;
    if (task.remaining <= 0){
      delete _detectTasks[m.id];
      var out = [];
      for (var c = 0; c < task.results.length; c++) out = out.concat(task.results[c] || []);
      task.resolve(out);
    }
  } else if (m.type === 'error'){
    delete _detectTasks[m.id];
    task.reject(new Error(m.message || '本地识别线程出错'));
  }
}
function _detectFramesViaWorkers(data, sr, frame, hop, total, onProgress){
  var workers = _detectPoolWorkers();
  if (!workers.length) return Promise.resolve(null);
  var nFrames = Math.floor((total - frame) / hop) + 1;
  if (nFrames <= 0) return Promise.resolve([]);
  var nChunks = Math.min(workers.length, nFrames);
  var id = ++_detectTaskSeq;
  return new Promise(function(resolve, reject){
    var task = { id: id, totalFrames: nFrames, finished: 0, chunkDone: {},
                 chunks: [], results: [], remaining: nChunks, resolve: resolve, reject: reject,
                 onProgress: onProgress };
    _detectTasks[id] = task;
    var assigned = 0;
    for (var c = 0; c < nChunks; c++){
      var first = Math.floor(c * nFrames / nChunks);
      var end = Math.floor((c + 1) * nFrames / nChunks);
      var count = end - first;
      if (count <= 0) continue;
      task.chunks[c] = { first: first, count: count };
      var slice = data.slice(first * hop, (end - 1) * hop + frame);
      var w = workers[c % workers.length];
      try {
        w.postMessage({ type: 'detect', id: id, chunk: c, data: slice, sr: sr,
                        frame: frame, hop: hop, firstIdx: first, count: count }, [slice.buffer]);
      } catch (e) {
        delete _detectTasks[id];
        reject(e);
        return;
      }
      assigned++;
    }
    task.remaining = assigned;
    if (!assigned){ delete _detectTasks[id]; resolve([]); }
  });
}
function _detectFramesSync(data, sr, frame, hop, total, onProgress){
  var frames = [];
  var nFrames = Math.floor((total - frame) / hop) + 1;
  var done = 0;
  for (var i = 0; i + frame <= total; i += hop){
    var buf = data.subarray(i, i + frame);
    var rms = 0;
    for (var j = 0; j < frame; j++) rms += buf[j] * buf[j];
    rms = Math.sqrt(rms / frame);
    var f = 0, clarity = 0;
    if (rms > 0.012){
      var minLag = Math.floor(sr / 1100), maxLag = Math.floor(sr / 75);
      var best = -1, bestVal = 0;
      for (var lag = minLag; lag < maxLag; lag++){
        var s = 0, cnt = 0;
        for (var k = 0; k < frame - lag; k += 4){ s += buf[k] * buf[k + lag]; cnt++; }
        s = s / Math.max(cnt, 1);
        if (s > bestVal){ bestVal = s; best = lag; }
      }
      if (best > 0){ f = sr / best; clarity = bestVal; }
    }
    frames.push({ t: i / sr, rms: rms, f: f, clarity: clarity });
    done++;
    if (done % 40 === 0 && onProgress){
      onProgress(0.15 + 0.6 * (done / Math.max(nFrames, 1)));
    }
  }
  return frames;
}
async function detectAudioMono(audioBuffer, onProgress){
  var data = audioBuffer.getChannelData(0);
  var sr = audioBuffer.sampleRate;
  var frame = 2048, hop = 1024;
  if (data.length < frame * 4) throw new Error('音频太短了，至少给两秒');

  var maxLen = sr * 60;
  var total = Math.min(data.length, maxLen);
  var frames = null;
  try {
    frames = await _detectFramesViaWorkers(data, sr, frame, hop, total, onProgress);
  } catch (e) { frames = null; }
  if (!frames) frames = _detectFramesSync(data, sr, frame, hop, total, onProgress);

  // 有声阈值
  var maxRms = 0;
  frames.forEach(function(fr){ if (fr.rms > maxRms) maxRms = fr.rms });
  var gate = Math.max(0.014, maxRms * 0.16);

  // 按音高连续性切音符
  var segs = [], cur = null, gapCount = 0;
  frames.forEach(function(fr){
    var voiced = fr.f > 0 && fr.rms > gate;
    if (!voiced){
      gapCount++;
      if (cur && gapCount >= 2){ segs.push(cur); cur = null; }
      return;
    }
    gapCount = 0;
    var midi = 69 + 12 * (Math.log(fr.f / 440) / Math.LN2);
    if (!cur){
      cur = { start: fr.t, end: fr.t, pitches: [midi], rms: fr.rms };
    } else {
      var last = cur.pitches[cur.pitches.length - 1];
      if (Math.abs(midi - last) > 1.4){
        segs.push(cur);
        cur = { start: fr.t, end: fr.t, pitches: [midi], rms: fr.rms };
      } else {
        cur.end = fr.t;
        cur.pitches.push(midi);
      }
    }
  });
  if (cur) segs.push(cur);

  // 时长过滤 + 中位数音高
  var notes = [];
  segs.forEach(function(s){
    var dur = s.end - s.start + (frame / sr);
    if (dur < 0.09) return;
    if (s.pitches.length < 2) return;
    var sorted = s.pitches.slice().sort(function(a,b){ return a - b });
    var med = sorted[Math.floor(sorted.length / 2)];
    notes.push({ startSec: s.start, durSec: dur, midi: Math.round(med) });
  });

  if (!notes.length) throw new Error('没识别出旋律。换个安静的录音、或者只弹一条单音试试');
  if (onProgress) onProgress(0.82);

  // 用音程中位数估速度，把秒换算成十六分音符单位
  var iois = [];
  for (var n = 1; n < notes.length; n++){
    var d = notes[n].startSec - notes[n-1].startSec;
    if (d > 0.08 && d < 2.5) iois.push(d);
  }
  iois.sort(function(a,b){ return a - b });
  var beat = iois.length ? iois[Math.floor(iois.length / 2)] : 0.55;
  beat = clamp(beat, 0.28, 1.1);
  var bpm = Math.round(60 / beat);
  var unit = beat / 4;   // 一个十六分音符的秒数

  var unitNotes = notes.map(function(n){
    return {
      start: Math.round(n.startSec / unit),
      dur: Math.max(1, Math.round(n.durSec / unit)),
      midi: n.midi
    };
  }).sort(function(a,b){ return a.start - b.start });

  return { notes: unitNotes, bpm: bpm };
}

/* ---------- 3A. v0.68.0 本地复音识别（Basic Pitch ONNX + onnxruntime-web WASM） ----------
   手机离线 / 后端不在时，不再只认一条单旋律：Basic Pitch 一次输出 88 键复音起音，
   和弦、左右手同时发声都能上谱。模型与 WASM 都在本地（vendor/bp、vendor/ort），
   不联网、不上传音频；推理在独立 Worker 里跑，取消时直接 terminate，是立即生效的。
   模型 / WASM 加载失败（老设备、缓存缺资源）才静默回退到下面的单声部自相关识别。 */
var BP_MAX_SEC = 360;
var _bp = { worker: null, seq: 0, cur: null };

function _bpMakeWorker(){
  if (_bp.worker) return _bp.worker;
  var w = new Worker('./bp-worker.js');
  w.onmessage = function(ev){
    var m = ev.data || {}, cur = _bp.cur;
    if (!cur || m.id !== cur.id) return;
    if (m.type === 'progress'){
      if (cur.onProgress){
        if (m.phase === 'init') cur.onProgress(0.16, '加载本地复音模型…');
        else if (m.total > 0){
          var frac = Math.max(0, Math.min(1, m.done / m.total));
          cur.onProgress(0.18 + 0.64 * frac, '本地复音识别（Basic Pitch）' + m.done + '/' + m.total + ' 段…');
        }
      }
    } else if (m.type === 'done'){
      _bp.cur = null;
      /* v0.75.0：任务结束立即释放 Worker（WASM 模型/内存），不再常驻手机内存 */
      try { w.terminate() } catch (e) {}
      if (_bp.worker === w) _bp.worker = null;
      cur.resolve(m.notes || []);
    } else if (m.type === 'cancelled'){
      _bp.cur = null;
      try { w.terminate() } catch (e) {}
      if (_bp.worker === w) _bp.worker = null;
      var ce = new Error('已取消'); ce.cancelled = true;
      cur.reject(ce);
    } else if (m.type === 'error'){
      _bp.cur = null;
      try { w.terminate() } catch (e) {}
      if (_bp.worker === w) _bp.worker = null;
      cur.reject(new Error(m.message || '本地复音识别失败'));
    }
  };
  w.onerror = function(e){
    var cur = _bp.cur; _bp.cur = null;
    try { w.terminate() } catch (_) {}
    if (_bp.worker === w) _bp.worker = null;
    if (cur) cur.reject(new Error((e && e.message) || '复音识别线程启动失败'));
  };
  _bp.worker = w;
  return w;
}
/* 立即取消：终止 Worker（正在跑的 WASM 推理一并停掉），下次识别自动重建 */
function bpAbort(){
  try { hftAbort(); } catch (e) {}
  var cur = _bp.cur; _bp.cur = null;
  if (_bp.worker){ try { _bp.worker.terminate() } catch (e) {} _bp.worker = null; }
  if (cur){ var e = new Error('已取消'); e.cancelled = true; cur.reject(e); }
  return !!cur;
}

/* 解码后的音频（任意采样率 / 声部）→ 单声道 PCM（默认 22.05 kHz；hFT 要 16 kHz），最多取前 6 分钟 */
function _bpResample(audioBuffer, onProgress, rate){
  rate = rate || 22050;
  return new Promise(function(resolve, reject){
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) { reject(new Error('浏览器不支持 OfflineAudioContext')); return; }
    var dur = Math.min(audioBuffer.duration, BP_MAX_SEC);
    var len = Math.max(1, Math.ceil(dur * rate));
    var oc;
    try { oc = new OAC(1, len, rate); } catch (e) { reject(e); return; }
    var src = oc.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(oc.destination);
    try { src.start(0, 0, dur) } catch (e) { try { src.start(0) } catch (e2) {} }
    if (onProgress) onProgress(0.12, '重采样音频…');
    oc.oncomplete = function(ev){
      try { resolve(ev.renderedBuffer.getChannelData(0).slice()) }
      catch (e) { reject(e); }
    };
    try { oc.startRendering().catch(reject) } catch (e) { reject(e); }
  });
}

/* v0.75.0：离线识别优先用 OfflineAudioContext 直接按 22.05 kHz 解码。
   旧路径用默认 AudioContext（48 kHz）解码 6 分钟双声道，仅 AudioBuffer 就约 138 MB；
   在 6GB 手机上叠加 hFT 的整曲数组极易触发内存压力卡死。22.05 kHz 足够两个本地模型，
   解码内存直接降到约 1/2，再由 _bpResample 转成 16 kHz（hFT）/ 22.05 kHz（Basic Pitch）。 */
function _downmixToMono(ab){
  try {
    if (!ab || ab.numberOfChannels <= 1) return ab;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return ab;
    var oc = new OAC(1, 1, ab.sampleRate);
    var mono = oc.createBuffer(1, ab.length, ab.sampleRate);
    var out = mono.getChannelData(0), nch = ab.numberOfChannels;
    for (var c = 0; c < nch; c++){
      var d = ab.getChannelData(c), k = 1 / nch;
      for (var i = 0; i < ab.length; i++) out[i] += d[i] * k;
    }
    return mono;
  } catch (e) { return ab; }
}
function _decodeAudioForRecognize(file, setCtx){
  return file.arrayBuffer().then(function(buf){
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    function fallbackDecoder(b){
      var AC = window.AudioContext || window.webkitAudioContext;
      var ac = new AC();
      if (setCtx) setCtx(ac);
      return ac.decodeAudioData(b);
    }
    if (OAC){
      var copy = null;
      try {
        copy = buf.slice(0);   /* OAC 解码失败时回退默认 AudioContext（保留一份压缩字节，体积小） */
        var oc = new OAC(1, 1, 22050);
        if (setCtx) setCtx(oc);
        return oc.decodeAudioData(buf).then(_downmixToMono, function(){ return fallbackDecoder(copy); }).then(_downmixToMono);
      } catch (e) {}
      return fallbackDecoder(copy || buf).then(_downmixToMono);
    }
    return fallbackDecoder(buf).then(_downmixToMono);
  });
}

function bpDetectRaw(audioBuffer, onProgress, isCancelled){
  return _bpResample(audioBuffer, onProgress).then(function(data){
    if (isCancelled && isCancelled()){
      var ce = new Error('已取消'); ce.cancelled = true; throw ce;
    }
    if (onProgress) onProgress(0.15, '加载本地复音模型…');
    return new Promise(function(resolve, reject){
      var w;
      try { w = _bpMakeWorker(); } catch (e) { reject(e); return; }
      var id = ++_bp.seq;
      _bp.cur = { id: id, resolve: resolve, reject: reject, onProgress: onProgress };
      try {
        w.postMessage({ type: 'detect', id: id, data: data }, [data.buffer]);
      } catch (e) {
        _bp.cur = null;
        reject(e);
      }
    });
  });
}

/* 速度估计：起音时刻在「拍 / 半拍 / 十六分」网格上的圆周集中度，
   再用 100 BPM 附近的先验抑制 50/200 这种成倍误判。 */
function _bpCircularR(times, period){
  var n = times.length;
  if (!n || period <= 0) return 0;
  var sc = 0, ss = 0, w = 2 * Math.PI / period;
  for (var i = 0; i < n; i++){ sc += Math.cos(times[i] * w); ss += Math.sin(times[i] * w); }
  return Math.sqrt(sc * sc + ss * ss) / n;
}
function _bpEstimateBpm(rawNotes){
  var ts = [], seen = {};
  rawNotes.forEach(function(n){
    var k = Math.round(n.startSec * 1000);
    if (k >= 0 && !seen[k]){ seen[k] = 1; ts.push(n.startSec); }
  });
  ts.sort(function(a, b){ return a - b });
  // 45ms 内的起音合并成一个「时刻」，和弦只算一次
  var cl = [];
  for (var i = 0; i < ts.length; i++){
    if (!cl.length || ts[i] - cl[cl.length - 1] > 0.045) cl.push(ts[i]);
  }
  if (cl.length < 2) return 100;
  var best = 100, bestScore = -1;
  for (var bpm = 55; bpm <= 180; bpm++){
    var beat = 60 / bpm;
    var s = 0.55 * _bpCircularR(cl, beat) + 0.30 * _bpCircularR(cl, beat / 2) + 0.15 * _bpCircularR(cl, beat / 4);
    var pr = Math.exp(-0.5 * Math.pow(Math.log(bpm / 100) / Math.LN2 / 0.55, 2));
    s *= (0.35 + 0.65 * pr);
    if (s > bestScore){ bestScore = s; best = bpm; }
  }
  return best;
}

/* 原始复音事件 → 十六分网格上的 {start,dur,midi}；同刻多音就是和弦 */
function _bpQuantize(rawNotes){
  if (!rawNotes.length) return { notes: [], bpm: 100 };
  var bpm = _bpEstimateBpm(rawNotes);
  var unit = 60 / bpm / 4;
  var t0 = rawNotes[0].startSec;
  rawNotes.forEach(function(n){ if (n.startSec < t0) t0 = n.startSec });
  var idx = {}, notes = [];
  rawNotes.forEach(function(n){
    var s = Math.max(0, Math.round((n.startSec - t0) / unit));
    var d = Math.max(1, Math.round(n.durSec / unit));
    var key = s + '|' + n.midi;
    if (idx[key] !== undefined){
      if (d > notes[idx[key]].dur) notes[idx[key]].dur = d;
    } else {
      idx[key] = notes.length;
      notes.push({ start: s, dur: d, midi: n.midi });
    }
  });
  notes.sort(function(a, b){ return a.start - b.start || a.midi - b.midi });
  // 同音高的前一个音不要盖住后一个音的起点（量化取整可能让延音多出一格）
  var lastByMidi = {};
  for (var i = notes.length - 1; i >= 0; i--){
    var nt = notes[i];
    if (lastByMidi[nt.midi] !== undefined){
      var maxDur = lastByMidi[nt.midi] - nt.start;
      if (maxDur >= 1 && nt.dur > maxDur) nt.dur = maxDur;
    }
    lastByMidi[nt.midi] = nt.start;
  }
  return { notes: notes, bpm: bpm };
}

/* ---------- 3A-2. v0.68.2 本地高精度复音识别（Sony hFT-Transformer ONNX + WebGPU） ----------
   开源钢琴专用模型（5.5M 参数，int4 量化后 freq+time 共 3.7 MB），起音 F1 明显高于
   Basic Pitch；16 kHz log-mel 特征在 Worker 内用 JS 计算，推理走 onnxruntime-web
   WebGPU（不支持 WebGPU 的设备不硬跑 WASM 慢速模式，直接回退 Basic Pitch）。 */
var HFT_AUTO_MAX_SEC = 90;
/* v0.75.0：高精度长曲按 90 秒一段跑，同一 Worker 复用模型、段间释放大数组；
   主线程严格限制单段内存峰值，取消时 terminate 整个 Worker，不再把手机拖死。 */
var HFT_CHUNK_SEC = 90, HFT_CHUNK_OV = 1.0, HFT_KEEP_OV = 0.5, HFT_SR = 16000;
var _hft = { worker: null, seq: 0, cur: null, gpu: null };

function _hftHasWebGPU(){
  if (_hft.gpu) return _hft.gpu;
  _hft.gpu = (async function(){
    try {
      if (typeof navigator === 'undefined' || !navigator.gpu) return false;
      var ad = await navigator.gpu.requestAdapter();
      return !!ad;
    } catch (e) { return false; }
  })();
  return _hft.gpu;
}

function _hftReleaseWorker(){
  if (_hft.worker){ try { _hft.worker.terminate() } catch (e) {} _hft.worker = null; }
}

function _hftMakeWorker(){
  if (_hft.worker) return _hft.worker;
  var w = new Worker('./hft-worker.js');
  w.onmessage = function(ev){
    var m = ev.data || {}, cur = _hft.cur;
    if (!cur || m.id !== cur.id) return;
    if (m.type === 'progress'){
      /* Worker 报告实际回退到 WASM：太慢，不硬等，直接放弃改用 Basic Pitch */
      if (m.phase === 'init' && m.ep && m.ep !== 'webgpu'){
        _hft.cur = null;
        _hftReleaseWorker();
        cur.reject(new Error('WebGPU 初始化失败，未启用慢速 WASM 高精度模式'));
        return;
      }
      if (cur.onEvent) cur.onEvent(m);
    } else if (m.type === 'done'){
      _hft.cur = null;
      cur.resolve({ notes: m.notes || [], frames: m.frames || 0, windows: m.windows || 0, ep: m.ep || '' });
    } else if (m.type === 'cancelled'){
      _hft.cur = null;
      _hftReleaseWorker();
      var ce = new Error('已取消'); ce.cancelled = true;
      cur.reject(ce);
    } else if (m.type === 'error'){
      _hft.cur = null;
      _hftReleaseWorker();
      cur.reject(new Error(m.message || '本地高精度识别失败'));
    }
  };
  w.onerror = function(e){
    var cur = _hft.cur; _hft.cur = null;
    _hftReleaseWorker();
    if (cur) cur.reject(new Error((e && e.message) || '高精度识别线程启动失败'));
  };
  _hft.worker = w;
  return w;
}

function hftAbort(){
  var cur = _hft.cur; _hft.cur = null;
  if (_hft.worker){
    try { _hft.worker.postMessage({ type: 'cancel', id: cur ? cur.id : -1 }); } catch (e) {}
    _hftReleaseWorker();
  }
  if (cur){ var e = new Error('已取消'); e.cancelled = true; cur.reject(e); }
  return !!cur;
}

/* 切段：核心 90s 一段，段前/段后各留 0.5s 上下文，相邻段只保留「核心 + 半个交界」，
   跨段音符由前一段保留起点、后一段提供右上下文，避免交界处漏音/重复。 */
function _hftChunkList(totalSamples){
  var dur = totalSamples / HFT_SR;
  var list = [];
  if (dur <= HFT_CHUNK_SEC + 0.001){
    list.push({ s: 0, e: totalSamples, keepS: 0, keepE: dur, off: 0, idx: 0, total: 1 });
    return list;
  }
  for (var cs = 0; cs < dur - 0.001; cs += HFT_CHUNK_SEC){
    var coreEnd = Math.min(dur, cs + HFT_CHUNK_SEC);
    var isLast = coreEnd >= dur - 0.001;
    var s = Math.max(0, Math.floor(cs * HFT_SR));
    var e = Math.min(totalSamples, Math.ceil((coreEnd + (isLast ? 0 : HFT_CHUNK_OV)) * HFT_SR));
    var keepS = cs > 0.001 ? cs + HFT_KEEP_OV : 0;
    var keepE = isLast ? dur : coreEnd + HFT_KEEP_OV;
    list.push({ s: s, e: e, keepS: keepS, keepE: keepE, off: cs, idx: list.length, total: 0 });
  }
  for (var i = 0; i < list.length; i++) list[i].total = list.length;
  return list;
}

function _hftRunChunk(samples, meta, onProgress, isCancelled, t0){
  return new Promise(function(resolve, reject){
    if (isCancelled && isCancelled()){
      var ce0 = new Error('已取消'); ce0.cancelled = true; reject(ce0); return;
    }
    var w;
    try { w = _hftMakeWorker(); } catch (e) { reject(e); return; }
    var id = ++_hft.seq;
    var chunkTxt = meta.total > 1 ? (' · 第 ' + (meta.idx + 1) + '/' + meta.total + ' 段') : '';
    var cur = {
      id: id, resolve: resolve, reject: reject,
      onEvent: function(m){
        if (!onProgress) return;
        var epTxt = m.ep === 'webgpu' ? 'WebGPU' : 'CPU';
        if (m.phase === 'init'){
          onProgress(0.16, '加载本地高精度模型（hFT / ' + epTxt + '）' + chunkTxt + '…');
          return;
        }
        if (!(m.total > 0)) return;
        var localFrac = Math.max(0, Math.min(1, m.done / m.total));
        var frac = (meta.idx + localFrac) / meta.total;
        var left = '';
        if (frac > 0.01 && t0){
          var el = (Date.now() - t0) / 1000;
          var rem = Math.max(0, Math.round(el / frac * (1 - frac)));
          if (rem > 0) left = '，约剩 ' + (rem >= 60 ? Math.floor(rem / 60) + ' 分 ' + (rem % 60) + ' 秒' : rem + ' 秒');
        }
        onProgress(0.18 + 0.64 * frac,
          '本地高精度复音识别（hFT · ' + epTxt + '）' + chunkTxt +
          ' ' + m.done + '/' + m.total + ' 窗' + left + '…');
      }
    };
    _hft.cur = cur;
    try {
      if (meta.s === 0 && meta.e === samples.length){
        w.postMessage({ type: 'detect', id: id, data: samples }, [samples.buffer]);
      } else {
        var chunk = samples.subarray(meta.s, meta.e).slice();
        w.postMessage({ type: 'detect', id: id, data: chunk }, [chunk.buffer]);
      }
    } catch (e) {
      if (_hft.cur === cur) _hft.cur = null;
      _hftReleaseWorker();
      reject(e);
    }
  }).then(function(ret){ return (ret && ret.notes) || []; });
}

async function hftDetectRaw(audioBuffer, onProgress, isCancelled){
  var data = await _bpResample(audioBuffer, onProgress, HFT_SR);
  if (isCancelled && isCancelled()){ var ce = new Error('已取消'); ce.cancelled = true; throw ce; }
  if (onProgress) onProgress(0.15, '加载本地高精度模型（hFT / WebGPU）…');
  var totalDur = data.length / HFT_SR;
  var chunks = _hftChunkList(data.length);
  var t0 = Date.now(), all = [];
  try {
    for (var i = 0; i < chunks.length; i++){
      if (isCancelled && isCancelled()){ var ce1 = new Error('已取消'); ce1.cancelled = true; throw ce1; }
      if (chunks.length > 1 && onProgress){
        onProgress(0.16, '高精度长曲分段处理（' + (i + 1) + '/' + chunks.length + '），耗时较长，可随时取消…');
      }
      var notes = await _hftRunChunk(data, chunks[i], onProgress, isCancelled, t0);
      if (isCancelled && isCancelled()){ var ce2 = new Error('已取消'); ce2.cancelled = true; throw ce2; }
      var m = chunks[i];
      for (var k = 0; k < notes.length; k++){
        var nt = notes[k];
        var absStart = m.off + nt.startSec;
        if (absStart < m.keepS - 1e-6 || absStart >= m.keepE - 1e-6) continue;
        if (!(nt.durSec > 0)) continue;
        all.push({ startSec: absStart, durSec: Math.min(nt.durSec, Math.max(0.01, totalDur - absStart)),
                   midi: nt.midi, amp: nt.amp });
      }
    }
    all.sort(function(a, b){ return a.startSec - b.startSec || a.midi - b.midi });
    return all;
  } finally {
    _hftReleaseWorker();
  }
}

/* v0.80.0：资源护栏（本地高精度识别预检 + 存储余量提醒；转谱阶段超时看门狗见 startPipe） */
var _rgStorageP = null;
function _rgStorageInfo(){
  if (!_rgStorageP){
    try {
      _rgStorageP = (navigator.storage && navigator.storage.estimate)
        ? navigator.storage.estimate().catch(function(){ _rgStorageP = null; return {} })
        : Promise.resolve({});
    } catch (e) { _rgStorageP = Promise.resolve({}); }
  }
  return _rgStorageP;
}
function _rgNotify(msg){
  try { if (typeof toastEdit === 'function') toastEdit(msg); } catch (e) {}
}
async function _rgPreflightHft(dur, forced){
  var mem = +(navigator.deviceMemory || 0), cores = +(navigator.hardwareConcurrency || 0);
  var st = {};
  try { st = await _rgStorageInfo() } catch (e) {}
  var freeGB = (st.quota && st.usage != null) ? Math.max(0, (st.quota - st.usage) / 1073741824) : -1;
  if (forced && dur > HFT_AUTO_MAX_SEC && mem && mem < 4){
    return { ok: false, reason: '设备内存约 ' + mem + 'GB，长曲强制高精度容易卡死' };
  }
  if (freeGB >= 0 && freeGB < 0.04){
    return { ok: false, reason: '可用存储不足 40MB，高精度模型缓存可能写不进去' };
  }
  if (mem && mem <= 2 && dur > HFT_AUTO_MAX_SEC){
    return { ok: false, reason: '设备内存约 ' + mem + 'GB，长曲自动改用快速复音识别更稳' };
  }
  return { ok: true };
}
async function _rgBootCheck(){
  var st = {};
  try { st = await _rgStorageInfo() } catch (e) {}
  if (!st.quota || st.usage == null) return;
  var freeMB = (st.quota - st.usage) / 1048576;
  if (freeMB < 80){
    var last = 0;
    try { last = +(localStorage.getItem('ps_rgWarnAt') || 0) } catch (e) {}
    if (Date.now() - last > 6 * 3600 * 1000){
      try { localStorage.setItem('ps_rgWarnAt', String(Date.now())) } catch (e) {}
      _rgNotify('存储空间只剩 ' + Math.max(0, Math.round(freeMB)) + ' MB，建议清理旧曲谱或缓存，避免转谱卡住');
    }
  }
}
window.PSResourceGuard = {
  preflightHft: _rgPreflightHft,
  snapshot: async function(){
    var st = {};
    try { st = await _rgStorageInfo() } catch (e) {}
    return {
      deviceMemoryGB: +(navigator.deviceMemory || 0),
      cores: +(navigator.hardwareConcurrency || 0),
      storageFreeMB: st.quota ? Math.round((st.quota - (st.usage || 0)) / 1048576) : -1,
      hftChunkSec: HFT_CHUNK_SEC, hftAutoMaxSec: HFT_AUTO_MAX_SEC
    };
  }
};
setTimeout(function(){ try { _rgBootCheck() } catch (e) {} }, 2500);

async function detectAudio(audioBuffer, onProgress, isCancelled){
  var mode = (function(){
    var el = document.getElementById('polySel');
    return el ? el.value : 'auto';
  })();
  var dur = Math.min(audioBuffer.duration || 0, BP_MAX_SEC);
  var gpu = mode !== 'fast' && await _hftHasWebGPU();
  /* 自动模式：WebGPU 可用且音频不超过 HFT_AUTO_MAX_SEC 秒时走高精度 hFT；
     长曲（6 分钟在弱 GPU 上要十几分钟）自动走基本音高快速模型，也可以手动强制 hFT。 */
  var wantHft = gpu && (mode === 'hft' || dur <= HFT_AUTO_MAX_SEC);
  if (wantHft){
    var _rg = await _rgPreflightHft(dur, mode === 'hft');
    if (!_rg.ok){
      wantHft = false;
      if (onProgress) onProgress(0.135, _rg.reason + '，已自动降级为快速复音识别…');
      try { _rgNotify(_rg.reason + '，已自动降级为快速复音识别'); } catch (e0) {}
    }
  }
  if (wantHft){
    if (mode === 'hft' && dur > HFT_AUTO_MAX_SEC && onProgress){
      onProgress(0.13, '强制高精度长曲将分 ' + _hftChunkList(Math.ceil(dur * HFT_SR)).length + ' 段识别，耗时较长，可随时取消…');
    }
    try {
      var hraw = await hftDetectRaw(audioBuffer, onProgress, isCancelled);
      if (isCancelled && isCancelled()){ var ch = new Error('已取消'); ch.cancelled = true; throw ch; }
      if (!hraw.length) throw new Error('模型未检出音符');
      if (onProgress) onProgress(0.86, '整理音符与节奏…');
      var hp = _bpQuantize(hraw);
      if (!hp.notes.length) throw new Error('模型未检出音符');
      if (onProgress) onProgress(0.95, '排版中…');
      return { notes: hp.notes, bpm: hp.bpm, engine: 'hft' };
    } catch (e){
      if (e && e.cancelled) throw e;
      if (isCancelled && isCancelled()){ var ch1 = new Error('已取消'); ch1.cancelled = true; throw ch1; }
      console.warn('[谱刻] 本地高精度模型不可用，改用快速复音识别：', e);
      if (onProgress) onProgress(0.15, '高精度模型不可用，改用快速复音识别…');
    }
  } else if (onProgress && mode !== 'fast'){
    onProgress(0.14, gpu ? '音频较长，先用快速复音识别（Basic Pitch）…' : '无 WebGPU，使用本地复音识别（Basic Pitch）…');
  }
  try {
    var raw = await bpDetectRaw(audioBuffer, onProgress, isCancelled);
    if (isCancelled && isCancelled()){ var ce0 = new Error('已取消'); ce0.cancelled = true; throw ce0; }
    if (!raw.length) throw new Error('模型未检出音符');
    if (onProgress) onProgress(0.86, '整理音符与节奏…');
    var packed = _bpQuantize(raw);
    if (!packed.notes.length) throw new Error('模型未检出音符');
    if (onProgress) onProgress(0.95, '排版中…');
    return { notes: packed.notes, bpm: packed.bpm, engine: 'poly' };
  } catch (e){
    if (e && e.cancelled) throw e;
    if (isCancelled && isCancelled()){ var ce1 = new Error('已取消'); ce1.cancelled = true; throw ce1; }
    console.warn('[谱刻] 本地复音识别不可用，回退单声部：', e);
    if (onProgress) onProgress(0.15, '复音模型不可用，回退单声部识别…');
    var r = await detectAudioMono(audioBuffer, onProgress);
    r.engine = 'mono';
    return r;
  }
}

/* ---------- 4. 音符 → ABC ---------- */
/* 推断调性。返回主音 pc（0=C, 3=Eb, 10=Bb …）。

   以前只按 Krumhansl 大调轮廓在 12 个旋转上打分取最大，但这招分不清
   「主音在哪」和「哪些音根本不在调里」。实测某份 Eb 大调的 MIDI：
   音级分布 C 31.5% / Bb 15.8% / G 13.5% / Eb 11.8% / D 11.7% / F 8.0% / Ab 7.7%，
   E / A / B / F# / C# 全为 0 —— 七个音一个不多一个不少，正是 Eb 大调。
   但 C 占比最高，轮廓分算出来 C 是 425.6、Eb 是 424.3，C 险胜，
   于是整首被当成 C 调上谱，所有 Eb / Ab / Bb 都写成临时 #D / #G / #A。

   改成先比「调外音比例」：Eb 调外音 0%，C 调外音 35.3%，一判就分开。
   只有两者调外音比例接近（2 个百分点内）时才用轮廓分决胜负。 */
function detectKey(notes){
  var hist = new Array(12).fill(0);
  notes.forEach(function(n){ hist[((n.midi % 12) + 12) % 12] += (n.dur || 1) });
  var total = hist.reduce(function(a,b){ return a + b }, 0) || 1;

  var MAJ = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
  var STEPS = [0,2,4,5,7,9,11];      // 大调自然音阶相对主音的半音位置

  var best = 0, bestScore = -1e9, bestOut = 2;
  for (var r = 0; r < 12; r++){
    var inSet = {}, inTotal = 0, outTotal = 0;
    for (var q = 0; q < 7; q++) inSet[(r + STEPS[q]) % 12] = 1;
    for (var p = 0; p < 12; p++){
      if (inSet[p]) inTotal += hist[p]; else outTotal += hist[p];
    }
    var outRatio = outTotal / total;

    var s = 0;
    for (var i = 0; i < 12; i++) s += hist[(i + r) % 12] * MAJ[i];
    s = s / total;

    if (outRatio < bestOut - 0.02 ||
        (Math.abs(outRatio - bestOut) <= 0.02 && s > bestScore)){
      bestOut = outRatio; bestScore = s; best = r;
    }
  }
  return best;
}

function midiToAbc(midi, keySig, flatSig){
  var pc = ((midi % 12) + 12) % 12;
  var name;
  // 降号调优先用降号拼写（_E / _A / _B），升号调（或没给方向）仍用 ^ 
  if (BLACK_SPELL[pc] && flatSig){
    name = BLACK_SPELL[pc][1];
  } else {
    name = PC_NAME[pc];
  }
  var letter = name.charAt(name.length - 1);
  var acc = name.length > 1 ? name.charAt(0) : '';

  // 调号已经把这个音级升/降过了，就写裸字母，不用再挂临时记号
  if (acc === '^' && keySig && keySig[letter]) name = letter;
  if (acc === '_' && flatSig && flatSig[letter]) name = letter;

  var oct = Math.floor(midi / 12) - 1;
  var s = name;
  if (oct >= 5){
    s = s.toLowerCase();
    for (var i = 5; i < oct; i++) s += "'";
  } else if (oct <= 3){
    for (var j = oct; j < 4; j++) s += ',';
  }
  return s;
}

function durStr(n){
  if (n === 1) return '';
  return String(n);
}

/* abcjs 在 L:1/(4·sb) 下能画出的符值只有 2^k 和 3·2^k（附点）。
   12 格制的 L 是 1/48，能画的只剩 3·2^k —— 4/48、2/48、8/48 这些
   都是三连音系，只有套 (3:2:2 才成立，裸写会报 Duration not representable。
   于是：三连音组内的音走 tuplet 不动；组外那些「凑不成三个」的残音和
   不合法的休止，就近吸附到能画的符值上（差 2 格以内才修）。 */
function snapAbcDur(d, sb){
  var base = (sb === 12)
    ? [3, 6, 12, 24, 48, 96, 192]
    : [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96];
  var best = d, bd = 1e9;
  for (var i = 0; i < base.length; i++){
    var x = Math.abs(base[i] - d);
    if (x < bd){ bd = x; best = base[i]; }
  }
  return bd <= 2 ? best : d;
}

function buildAbc(notes, opt){
  opt = opt || {};
  var title = opt.title || '未命名';
  var keyName = opt.keyName || 'C';
  var keySig = opt.keySig || {};
  // 降号调时给 {B:1,E:1,A:1}：midiToAbc 据此选降号拼写、并省掉调号内的临时记号
  var keyFlat = opt.keyFlat || null;
  var bpm = opt.bpm || 100;
  var sb = opt.gsub || gsub();           // 一拍分几格：4 十六分 / 8 三十二分 / 12 含三连音
  var barLen = opt.barLen || (sb * 4);    // 一小节几格：4/4=16，3/4=12，6/8=12
  var ts = opt.timeSig || { beats: 4, unit: 4 };

  // 把同起点的音合并成和弦
  var grouped = [], mapStart = {};
  notes.forEach(function(n){
    if (mapStart[n.start] === undefined){
      mapStart[n.start] = grouped.length;
      grouped.push({ start: n.start, dur: n.dur, midis: [n.midi] });
    } else {
      grouped[mapStart[n.start]].midis.push(n.midi);
      grouped[mapStart[n.start]].dur = Math.max(grouped[mapStart[n.start]].dur, n.dur);
    }
  });
  grouped.sort(function(a,b){ return a.start - b.start });

  var out = [], cur = 0, bar = barLen;
  function pushBar(){
    while (cur >= bar){
      out.push('|');
      /* 乐句级速度记号：后端按「连续 ≥3 小节单向、总幅度 ≥6%」判出来的，
         绑在下一小节的第一个音上（ABC 的 "文本" 注解就落在后续音符上方）。 */
      var nb = Math.round(bar / barLen);
      if (opt.tempoMarks && opt.tempoMarks[nb]){
        out.push('"' + (opt.tempoMarks[nb] === 'accel' ? 'accel.' : 'rit.') + '"');
      }
      bar += barLen;
    }
  }
  function tokenOf(g){
    if (g.midis.length === 1) return midiToAbc(g.midis[0], keySig, keyFlat);
    var sorted = g.midis.slice().sort(function(a,b){ return a - b });
    return '[' + sorted.map(function(m){ return midiToAbc(m, keySig, keyFlat) }).join('') + ']';
  }
  /* 三连音单元：12 格制下 4 格 = 一拍三等分，2 格 = 半拍三等分。
     它的分母不是 2 的幂，abcjs 直接吃「4/48」会报 Duration not representable，
     所以写成标准 tuplet 记号 (3:2:2 —— 里面每个音先按 3/2 放大（4→6、2→3），
     再由 tuplet 缩回 2/3，三个合起来正好占满原时值。 */
  function isTripUnit(d){ return sb === 12 && (d === 4 || d === 2 || d === 8); }

  for (var i = 0; i < grouped.length; ){
    var g = grouped[i];
    if (g.start > cur){
      out.push('z' + durStr(snapAbcDur(g.start - cur, sb)));
      cur = g.start;
      pushBar();
    }
    /* 五连音 / 七连音：n 个音占一整拍，内部每个写 3（=十六分），
       (n:4:n 自动把 5×3/48 压回 4×3/48 = 一整拍。符头是十六分，括号正确。 */
    if ((g.tupl === 5 || g.tupl === 7) && g.tpos === 0){
      var nT = g.tupl, okT = (i + nT - 1 < grouped.length);
      for (var kk = 0; kk < nT && okT; kk++){
        var gk = grouped[i + kk];
        if (!gk || gk.tupl !== nT || gk.tpos !== kk) okT = false;
      }
      if (okT){
        var tk = [];
        for (var k2 = 0; k2 < nT; k2++) tk.push(tokenOf(grouped[i + k2]) + '3');
        out.push('(' + nT + ':4:' + nT + ' ' + tk.join(' '));
        cur = g.start + sb;
        pushBar();
        i += nT;
        continue;
      }
    }
    if (isTripUnit(g.dur) && i + 2 < grouped.length){
      var g2 = grouped[i + 1], g3 = grouped[i + 2];
      if (g2.dur === g.dur && g3.dur === g.dur &&
          g2.start === g.start + g.dur && g3.start === g.start + g.dur * 2){
        var nv = String(g.dur * 3 / 2);
        out.push('(3:2:2 ' + tokenOf(g) + nv + ' ' + tokenOf(g2) + nv + ' ' + tokenOf(g3) + nv);
        cur = g.start + g.dur * 3;
        pushBar();
        i += 3;
        continue;
      }
    }
    out.push(tokenOf(g) + durStr(snapAbcDur(g.dur, sb)));
    cur = g.start + g.dur;
    pushBar();
    i++;
  }

  // 每 8 个 token 断一行，纯为可读性
  var lines = [], line = [];
  out.forEach(function(tk, i){
    line.push(tk);
    if ((i + 1) % 8 === 0){ lines.push(line.join(' ')); line = []; }
  });
  if (line.length) lines.push(line.join(' '));

  return [
    'X:1',
    'T:' + title,
    'M:' + ts.beats + '/' + ts.unit,
    'L:1/' + (sb * 4),
    'Q:1/4=' + bpm,
    'K:' + keyName,
    lines.join('\n')
  ].join('\n');
}

/* ---------- 4.5 简谱 ---------- */
var JP_PC = { 'C':0,'G':7,'D':2,'A':9,'E':4,'B':11,'F#':6,'F':5,'Bb':10,'Eb':3,'Ab':8,'Db':1 };

// 半音 → 音级（大调），1 就是 do
var JP_DEG = [
  { n:'1', acc:'' }, { n:'1', acc:'#' }, { n:'2', acc:'' }, { n:'2', acc:'#' },
  { n:'3', acc:'' }, { n:'4', acc:'' }, { n:'4', acc:'#' }, { n:'5', acc:'' },
  { n:'5', acc:'#' }, { n:'6', acc:'' }, { n:'6', acc:'#' }, { n:'7', acc:'' }
];

function jpDeg(midi, base){
  var d = midi - base;
  var p = ((d % 12) + 12) % 12;
  return { n: JP_DEG[p].n, acc: JP_DEG[p].acc, oct: Math.floor(d / 12) };
}

/* 时值 → 简谱记法。dur 的单位是「一格」，sb = 一拍几格，
   先换算成「相对四分音符的倍数」再查表 —— 这样 4 格制、8 格制、
   12 格制（含三连音）共用一套判断，不用给每种网格各写一遍。 */
var JP_DUR_TABLE = [
  // 相对四分音符, 延音线数 dash, 减时线条数 u, 是否附点
  [4,     3, 0, false],   // 全音符
  [3,     2, 0, false],   // 附点二分
  [2,     1, 0, false],   // 二分
  [1.5,   0, 0, true ],   // 附点四分
  [1,     0, 0, false],   // 四分
  [0.75,  0, 1, true ],   // 附点八分
  [2/3,   0, 1, false],   // 三连音时长的一半
  [0.5,   0, 1, false],   // 八分
  [0.375, 0, 2, true ],   // 附点十六分
  [1/3,   0, 1, false],   // 一拍三等分（三连音基本单位）
  [0.25,  0, 2, false],   // 十六分
  [0.125, 0, 3, false]    // 三十二分
];

function jpDur(dur){
  var r = dur / gsub();
  var best = null, bestD = 1e9;
  for (var i = 0; i < JP_DUR_TABLE.length; i++){
    var d = Math.abs(JP_DUR_TABLE[i][0] - r);
    if (d < bestD){ bestD = d; best = JP_DUR_TABLE[i]; }
  }
  if (best && bestD < 0.05) return { dash: best[1], u: best[2], aug: best[3] };
  // 表外时值：退化成整拍延音线，至少不会画乱
  var n = Math.round(r);
  if (n >= 2) return { dash: n - 1, u: 0, aug: false };
  return { dash: 0, u: n >= 1 ? 0 : 2, aug: false };
}

function jpNum(cell){
  var up = cell.oct > 0 ? '·'.repeat(Math.min(cell.oct, 2)) : '&nbsp;';
  var dn = cell.oct < 0 ? '·'.repeat(Math.min(-cell.oct, 2)) : '&nbsp;';
  return '<span class="jp-num">' +
      '<sup>' + up + '</sup>' +
      '<span class="dg">' + (cell.acc ? '<span class="acc">' + cell.acc + '</span>' : '') + cell.n + '</span>' +
      '<sub>' + dn + '</sub>' +
    '</span>';
}

// 一个事件：单音、和弦（同起点叠成一列）、休止
function jpEvent(cells, dur, isRest, tripHead){
  var st = jpDur(dur);
  var cls = 'jp-chord' + (st.u === 1 ? ' u1' : st.u === 2 ? ' u2' : '');
  var h = '<span class="jp-ev">';
  if (tripHead) h += '<span class="jp-trip">3</span>';
  h += '<span class="' + cls + '">';
  if (isRest){
    h += '<span class="jp-num"><sup>&nbsp;</sup><span class="dg">0</span><sub>&nbsp;</sub></span>';
  } else {
    cells.slice().sort(function(a,b){ return b.midi - a.midi }).forEach(function(c){
      h += jpNum(c.jp);
    });
  }
  h += '</span>';
  if (st.aug) h += '<span class="jp-aug">.</span>';
  for (var i = 0; i < st.dash; i++) h += '<span class="jp-dash">—</span>';
  h += '</span>';
  return h;
}

function renderJianpu(notes, keyName, barLen){
  barLen = barLen || 16;                             // 一小节几格：4/4=16，3/4=12，6/8=12
  var base = 60 + (JP_PC[keyName] !== undefined ? JP_PC[keyName] : 0);

  // 同起点合并成和弦
  var groups = [], idx = {};
  notes.forEach(function(n){
    if (idx[n.start] === undefined){
      idx[n.start] = groups.length;
      groups.push({ start: n.start, dur: n.dur, cells: [{ midi: n.midi }] });
    } else {
      var g = groups[idx[n.start]];
      g.cells.push({ midi: n.midi });
      g.dur = Math.max(g.dur, n.dur);
    }
  });
  groups.sort(function(a,b){ return a.start - b.start });

  // 铺成 token：音符 / 休止 / 小节线
  var tokens = [], cur = 0, bar = barLen;
  groups.forEach(function(g){
    if (g.start > cur){
      tokens.push({ type: 'rest', dur: g.start - cur });
      cur = g.start;
      while (cur >= bar){ tokens.push({ type: 'bar' }); bar += barLen; }
    }
    g.cells.forEach(function(c){ c.jp = jpDeg(c.midi, base) });
    tokens.push({ type: 'note', dur: g.dur, cells: g.cells });
    cur += g.dur;
    while (cur >= bar){ tokens.push({ type: 'bar' }); bar += barLen; }
  });

  // 三连音：连续三个首尾相接、等长、时值是 1/3 或 1/6 拍的音。
  // tokens 已按顺序铺开，中间夹了休止就不会相邻，所以相邻即连续。
  var sb = gsub();
  if (sb === 12){
    for (var ti = 0; ti + 2 < tokens.length; ti++){
      var t1 = tokens[ti], t2 = tokens[ti + 1], t3 = tokens[ti + 2];
      if (t1.type === 'note' && t2.type === 'note' && t3.type === 'note' &&
          t1.dur === t2.dur && t2.dur === t3.dur &&
          (t1.dur === 4 || t1.dur === 2)){
        t1.tripHead = true;
        ti += 2;
      }
    }
  }

  // 两小节一行
  var lines = [], line = [];
  tokens.forEach(function(tk){
    if (tk.type === 'bar'){ lines.push(line); line = []; return }
    line.push(tk);
  });
  if (line.length) lines.push(line);

  var out = '';
  lines.forEach(function(items){
    var h = '';
    items.forEach(function(tk){
      h += tk.type === 'rest' ? jpEvent(null, tk.dur, true) : jpEvent(tk.cells, tk.dur, false, tk.tripHead);
    });
    out += '<div class="jp-line">' + h + '</div>';
  });
  return out;
}

/* ---------- v0.73.0 离线 / 手机端专业简谱渲染器（SVG）
   把电脑后端 server/jianpu.py 的核心版式移植到前端：标题 + 简谱副题 + 1=X/拍号/速度、
   左右手双行 / 单行分谱、同刻和弦纵向叠写、多声部、八度点、变音记号、减时线连梁、
   附点 / 增时线、三连音 / 五连音 / 七连音标记、跨小节与跨行延音弧、段落双小节线、
   小节号、终止线、行首大括号。点数字仍带 data-n，可直接改谱。
   离线本地结果没有后端 SVG 时用它，版式与电脑后端一致。 */
var JPP = {
  DIGIT_W: 15.0, DIGIT_UP: 15.0, ACC_W: 9.0, ARP_W: 8.0, DASH_W: 22.0, DOT_W: 7.0,
  GAP: 4.0, CHORD_GAP: 22.0, PAD: 8.0, BAR_GAP: 6.0, DOT_STEP: 6.2, DOT_R: 1.7,
  VOICE_MAX: 3, VOICE_GAP: 12.0,
  FONT: "'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"
};
var JPP_DEGREE = [
  ['1', ''], ['1', '#'], ['2', ''], ['3', 'b'], ['3', ''], ['4', ''],
  ['4', '#'], ['5', ''], ['6', 'b'], ['6', ''], ['7', 'b'], ['7', '']
];
var JPP_KEY_TONIC = {
  'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5,
  'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10,
  'Bb': 10, 'B': 11
};
var JPP_FLAT_LETTER = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
var JPP_SHARP_LETTER = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
var JPP_FLAT_MAJOR = { 1: 1, 3: 1, 5: 1, 6: 1, 8: 1, 10: 1 };

function _jppTonic(keyName){
  var k = String(keyName || 'C').trim();
  if (/min$/.test(k)) k = k.slice(0, -3);
  else if (/m$/.test(k)) k = k.slice(0, -1);
  return JPP_KEY_TONIC[k] !== undefined ? JPP_KEY_TONIC[k] : 0;
}
function _jppKeyLetter(tonic, keyName){
  var k = String(keyName || 'C').trim();
  var base = /min$/.test(k) ? k.slice(0, -3) : (/m$/.test(k) ? k.slice(0, -1) : k);
  var flat = null;
  if (base.indexOf('#') >= 0) flat = false;
  else if (base.length > 1 && base[1] === 'b') flat = true;
  if (flat === null) flat = !!JPP_FLAT_MAJOR[tonic % 12];
  return (flat ? JPP_FLAT_LETTER : JPP_SHARP_LETTER)[tonic % 12];
}
function _jppDeg(midi, tonic){
  var ref = tonic + 12 * 5;
  var semi = Math.round(midi) - ref;
  var octv = Math.floor(semi / 12);
  var rem = semi - 12 * octv;
  var ent = JPP_DEGREE[((rem % 12) + 12) % 12];
  return { d: ent[0], acc: ent[1], oct: octv };
}
function _jppDur(beats){
  var whole = Math.floor(beats + 1e-6);
  var frac = beats - whole;
  if (whole >= 1) return [0, Math.abs(frac - 0.5) < 1e-6 ? 1 : 0, Math.max(0, whole - 1)];
  if (Math.abs(frac - 0.5) < 1e-6) return [1, 0, 0];
  if (Math.abs(frac - 0.25) < 1e-6) return [2, 0, 0];
  if (Math.abs(frac - 0.75) < 1e-6) return [1, 1, 0];
  return [2, 1, 0];
}
function _jppR1(x){ return Number(x).toFixed(1); }

function _jppItemW(it){
  var w = JPP.DIGIT_W + (it.dot ? JPP.DOT_W : 0) + it.dashes * JPP.DASH_W;
  var hasAcc = false;
  for (var i = 0; i < it.accs.length; i++) if (it.accs[i]) hasAcc = true;
  if (hasAcc) w += JPP.ACC_W;
  if (it.arp) w += JPP.ARP_W;
  return w;
}
function _jppAccPad(it){
  var pad = 0.0;
  for (var i = 0; i < it.accs.length; i++) if (it.accs[i]){ pad = JPP.ACC_W; break; }
  if (it.arp) pad += JPP.ARP_W;
  return pad;
}
function _jppDigitX(it){ return it.x + _jppAccPad(it); }
function _jppCenter(it){ return _jppDigitX(it) + JPP.DIGIT_W / 2; }
function _jppOctDn(it, i){ return (i < 0 || i >= it.octs.length) ? 0 : Math.min(Math.max(-(it.octs[i] || 0), 0), 3); }
function _jppOctUp(it, i){ return (i < 0 || i >= it.octs.length) ? 0 : Math.min(Math.max(it.octs[i] || 0, 0), 3); }
function _jppDotsUpH(k){ return k <= 0 ? 0 : 17.0 + JPP.DOT_STEP * (k - 1) + JPP.DOT_R; }
function _jppDotsDnH(it, i){
  var k = _jppOctDn(it, i);
  if (k <= 0) return 0.0;
  var base = (it.under && i === 0) ? (8 + it.under * 4.6 + 6) : 12.5;
  return base + JPP.DOT_STEP * (k - 1) + JPP.DOT_R;
}
function _jppRowGap(it, i){
  var lowTop = Math.max(JPP.DIGIT_UP, _jppDotsUpH(_jppOctUp(it, i))) + 3.0;
  var upBot = Math.max(2.0, _jppDotsDnH(it, i + 1)) + 3.0;
  return Math.max(JPP.CHORD_GAP, lowTop + upBot);
}
function _jppLayerOff(it, i){
  var off = 0.0;
  for (var k = 0; k < i; k++) off += _jppRowGap(it, k);
  return off;
}
function _jppLayerY(it, yy, i){ return yy - _jppLayerOff(it, i); }
function _jppTopLayer(it){ return Math.max(0, it.digits.length - 1); }

function _jppNewItem(){
  return { voice: 0, digits: [], accs: [], octs: [], midi: [], fings: [], nids: [],
           under: 0, dot: 0, dashes: 0, x: 0, w: 0, start: 0, end: 0, beat: 0,
           rest: false, tie_from: {}, tie_to: {}, vel: 80, trip: 0, tupl: 0, tb: 0,
           orn: null, gr: null, arp: false };
}
function _jppRestItem(start, end, sub){
  var it = _jppNewItem();
  it.rest = true; it.start = start; it.end = end;
  it.beat = Math.floor(start / sub);
  it.digits = ['0']; it.accs = ['']; it.octs = [0];
  var d = _jppDur((end - start) / sub);
  it.under = d[0]; it.dot = d[1]; it.dashes = d[2];
  it.w = _jppItemW(it);
  return it;
}

function _jppLayout(notes, unitsPerBar, tonic, rest, sub, spanMax, maxVoices){
  if (!notes || !notes.length) return [];
  var MV = Math.max(1, Math.min(parseInt(maxVoices || JPP.VOICE_MAX, 10) || JPP.VOICE_MAX, JPP.VOICE_MAX));
  var total = 0, i0, n0;
  for (i0 = 0; i0 < notes.length; i0++) total = Math.max(total, notes[i0].start + notes[i0].dur);
  var bars = Math.max(1, Math.ceil(total / unitsPerBar - 1e-9));
  var segs = [], head = {}, tail = {}, grMap = {}, tuplMap = {};
  for (i0 = 0; i0 < bars; i0++) segs.push([]);
  for (i0 = 0; i0 < notes.length; i0++){
    var n = notes[i0];
    var st0 = n.start, en0 = Math.min(n.start + n.dur, bars * unitsPerBar);
    if (n.gr && n.gr.length && grMap[n.start] === undefined) grMap[n.start] = n.gr.slice(0, 3);
    if (n.tupl && n.tb !== undefined && n.tb !== null && tuplMap[n.start] === undefined)
      tuplMap[n.start] = [parseInt(n.tupl, 10) || 0, parseInt(n.tb, 10) || 0];
    var first = true, st = st0;
    while (st < en0 - 1e-9){
      var bar = Math.floor(st / unitsPerBar);
      if (bar >= bars) break;
      var segEnd = Math.min(en0, (bar + 1) * unitsPerBar);
      var nid = first ? (n._nid !== undefined ? n._nid : -1) : -1;
      if (!first) head[bar + '|' + st + '|' + n.midi] = 1;
      if (segEnd < n.start + n.dur - 1e-9) tail[bar + '|' + st + '|' + n.midi] = 1;
      segs[bar].push({ st: st, en: segEnd, midi: n.midi, vel: n.vel !== undefined ? n.vel : 80,
                       trip: n.trip || 0, orn: n.orn || null, nid: nid });
      first = false;
      st = segEnd;
    }
  }
  function mkItem(st, en, vi, sgs, bar){
    var it = _jppNewItem();
    it.start = st; it.end = en; it.beat = Math.floor(st / sub); it.voice = vi;
    for (var q = 0; q < sgs.length; q++) if (sgs[q].orn){ it.orn = sgs[q].orn; break; }
    var g = grMap[st];
    if (g){
      it.gr = [];
      for (var gi = 0; gi < g.length; gi++){
        var gd = _jppDeg(g[gi], tonic);
        it.gr.push([gd.d + (gd.acc || ''), gd.oct]);
      }
    }
    var sorted = sgs.slice().sort(function(a, b){ return a.midi - b.midi });
    for (var q2 = 0; q2 < sorted.length; q2++){
      var sg = sorted[q2];
      var dg = _jppDeg(sg.midi, tonic);
      it.digits.push(dg.d); it.accs.push(dg.acc); it.octs.push(dg.oct);
      it.midi.push(sg.midi); it.fings.push(0); it.nids.push(sg.nid);
    }
    for (var q3 = 0; q3 < sgs.length; q3++) if (sgs[q3].trip){ it.trip = sgs[q3].trip; break; }
    if (it.midi.length > 1){
      var mn = Math.min.apply(null, it.midi), mx = Math.max.apply(null, it.midi);
      it.arp = (mx - mn) > spanMax;
    }
    var tp = tuplMap[st];
    if (tp){ it.tupl = tp[0]; it.tb = tp[1]; }
    var dd = _jppDur((it.end - it.start) / sub);
    it.under = dd[0]; it.dot = dd[1]; it.dashes = dd[2];
    if (it.trip){ it.under = 1; it.dot = 0; it.dashes = 0; }
    it.w = _jppItemW(it);
    for (var mi = 0; mi < it.midi.length; mi++){
      var mm = it.midi[mi];
      if (head[bar + '|' + st + '|' + mm]) it.tie_from[mm] = 1;
      if (tail[bar + '|' + st + '|' + mm]) it.tie_to[mm] = 1;
    }
    var vs = 0;
    for (var q4 = 0; q4 < sgs.length; q4++) vs += sgs[q4].vel;
    it.vel = Math.floor(vs / Math.max(1, sgs.length));
    return it;
  }
  function tinyGap(a, b){ return (b - a) / Math.max(1, sub) < 0.25 - 1e-9; }
  var out = [], prevVoice = {}, prevKeptTail = {};
  for (var bar = 0; bar < bars; bar++){
    var barStart = bar * unitsPerBar, barEnd = barStart + unitsPerBar;
    var dedup = {}, dedupKeys = [];
    for (var si = 0; si < segs[bar].length; si++){
      var sg0 = segs[bar][si], dk = sg0.st + '|' + sg0.midi;
      if (dedup[dk]){
        if (sg0.en > dedup[dk].en) dedup[dk].en = sg0.en;
      } else {
        dedup[dk] = { st: sg0.st, en: sg0.en, midi: sg0.midi, vel: sg0.vel,
                      trip: sg0.trip, orn: sg0.orn, nid: sg0.nid };
        dedupKeys.push(dk);
      }
    }
    var dvals = dedupKeys.map(function(k){ return dedup[k] });
    dvals.sort(function(a, b){ return a.st - b.st || b.midi - a.midi || b.en - a.en });
    var clusters = {}, cKeys = [];
    for (var di = 0; di < dvals.length; di++){
      var dv = dvals[di], ck = dv.st + '|' + dv.en;
      if (!clusters[ck]){ clusters[ck] = { st: dv.st, en: dv.en, segs: [], hi: dv.midi }; cKeys.push(ck); }
      clusters[ck].segs.push(dv);
      if (dv.midi > clusters[ck].hi) clusters[ck].hi = dv.midi;
    }
    var clist = cKeys.map(function(k){ return clusters[k] });
    for (var ci = 0; ci < clist.length; ci++){
      var c = clist[ci]; c.hint = null;
      for (var cj = 0; cj < c.segs.length; cj++){
        var cm = c.segs[cj].midi;
        if (head[bar + '|' + c.st + '|' + cm] && prevVoice[cm] !== undefined && prevVoice[cm] !== null){
          c.hint = prevVoice[cm]; break;
        }
      }
    }
    clist.sort(function(a, b){
      if (a.st !== b.st) return a.st - b.st;
      var ah = a.hint !== null ? 0 : 1, bh = b.hint !== null ? 0 : 1;
      if (ah !== bh) return ah - bh;
      if (a.hi !== b.hi) return b.hi - a.hi;
      return b.en - a.en;
    });
    if (MV <= 1){
      /* v0.76.0：双手合谱每只手只排一行。同刻多音并成和弦列；前音若压到后音起音，
         显示时值收束到后音起音处；起音 / 音高 / data-n 全保留。 */
      var bySt = {}, stKeys = [];
      for (var cs0 = 0; cs0 < clist.length; cs0++){
        var cc0 = clist[cs0], kst = String(cc0.st);
        if (!bySt[kst]){
          bySt[kst] = { st: cc0.st, en: cc0.en, segs: cc0.segs.slice() };
          stKeys.push(cc0.st);
        } else {
          bySt[kst].segs = bySt[kst].segs.concat(cc0.segs);
          if (cc0.en > bySt[kst].en) bySt[kst].en = cc0.en;
        }
      }
      stKeys.sort(function(a, b){ return a - b });
      var cols1 = [];
      for (var cs1 = 0; cs1 < stKeys.length; cs1++) cols1.push(bySt[String(stKeys[cs1])]);
      for (var cs2 = 0; cs2 < cols1.length; cs2++){
        var col1 = cols1[cs2];
        var lim1 = (cs2 + 1 < cols1.length) ? cols1[cs2 + 1].st : barEnd;
        if (col1.en > lim1) col1.en = lim1;
        if (col1.en <= col1.st) col1.en = Math.min(barEnd, col1.st + 1);
      }
      var vitems1 = [], cursor1 = barStart;
      for (var cs3 = 0; cs3 < cols1.length; cs3++){
        var col2 = cols1[cs3];
        if (rest && col2.st - cursor1 >= 1 && !tinyGap(cursor1, col2.st)){
          var rr1 = _jppRestItem(cursor1, col2.st, sub); rr1.voice = 0; vitems1.push(rr1);
        }
        var it1 = mkItem(col2.st, col2.en, 0, col2.segs, bar);
        if (it1.tie_from){
          var tf1 = {};
          for (var tfk in it1.tie_from){
            if (Object.prototype.hasOwnProperty.call(it1.tie_from, tfk) && prevKeptTail[Number(tfk)]) tf1[Number(tfk)] = 1;
          }
          it1.tie_from = tf1;
        }
        if (it1.tie_to && col2.en < barEnd - 1e-6) it1.tie_to = {};
        vitems1.push(it1);
        cursor1 = Math.max(cursor1, col2.en);
      }
      if (rest && barEnd - cursor1 >= 1 && !tinyGap(cursor1, barEnd)){
        var rr3 = _jppRestItem(cursor1, barEnd, sub); rr3.voice = 0; vitems1.push(rr3);
      }
      var last1 = null;
      for (var cs4 = vitems1.length - 1; cs4 >= 0; cs4--) if (!vitems1[cs4].rest){ last1 = vitems1[cs4]; break; }
      prevKeptTail = {};
      if (last1 && last1.end >= barEnd - 1e-6){
        for (var tk1 in last1.tie_to){
          if (Object.prototype.hasOwnProperty.call(last1.tie_to, tk1) && last1.midi.indexOf(Number(tk1)) >= 0)
            prevKeptTail[Number(tk1)] = 1;
        }
      }
      prevVoice = {};
      vitems1.sort(function(a, b){ return a.start - b.start || a.voice - b.voice });
      out.push(vitems1);
      continue;
    }
    var NEG = -1e9, vEnds = [], voices = {};
    for (var cj2 = 0; cj2 < clist.length; cj2++){
      var cc = clist[cj2], stc = cc.st, enc = cc.en, hint = cc.hint, vi = null;
      if (hint !== null && hint < MV){
        var he = hint < vEnds.length ? vEnds[hint] : NEG;
        if (he <= stc + 1e-6) vi = hint;
      }
      if (vi === null){
        for (var k = 0; k < vEnds.length; k++){
          if (vEnds[k] <= stc + 1e-6){ vi = k; break; }
        }
      }
      if (vi === null){
        if (vEnds.length < MV){ vi = vEnds.length; vEnds.push(enc); }
        else vi = vEnds.length - 1;
      }
      while (vEnds.length <= vi) vEnds.push(NEG);
      vEnds[vi] = Math.max(vEnds[vi], enc);
      if (!voices[vi]) voices[vi] = [];
      voices[vi].push(cc);
    }
    var items = [], nxtPrev = {};
    var vkeys = Object.keys(voices).map(Number).sort(function(a, b){ return a - b });
    for (var vk = 0; vk < vkeys.length; vk++){
      var vi2 = vkeys[vk];
      var vc = voices[vi2].slice().sort(function(a, b){
        if (a.st !== b.st) return a.st - b.st;
        return b.hi - a.hi;
      });
      var cols = [];
      for (var q5 = 0; q5 < vc.length; q5++){
        var itc = vc[q5];
        if (cols.length && cols[cols.length - 1].st === itc.st){
          cols[cols.length - 1].segs = cols[cols.length - 1].segs.concat(itc.segs);
          cols[cols.length - 1].en = Math.max(cols[cols.length - 1].en, itc.en);
        } else {
          cols.push({ st: itc.st, en: itc.en, segs: itc.segs.slice() });
        }
      }
      var cursor = barStart, vitems = [];
      for (var q6 = 0; q6 < cols.length; q6++){
        var col = cols[q6];
        if (rest && col.st - cursor >= 1 && !tinyGap(cursor, col.st)){
          var rr = _jppRestItem(cursor, col.st, sub); rr.voice = vi2; vitems.push(rr);
        }
        vitems.push(mkItem(col.st, col.en, vi2, col.segs, bar));
        cursor = Math.max(cursor, col.en);
      }
      if (rest && barEnd - cursor >= 1 && !tinyGap(cursor, barEnd)){
        var rr2 = _jppRestItem(cursor, barEnd, sub); rr2.voice = vi2; vitems.push(rr2);
      }
      items = items.concat(vitems);
      var last = null;
      for (var q7 = vitems.length - 1; q7 >= 0; q7--) if (!vitems[q7].rest){ last = vitems[q7]; break; }
      if (last && last.digits.length === 1){
        for (var mk in last.tie_to){
          if (Object.prototype.hasOwnProperty.call(last.tie_to, mk) && last.midi.indexOf(Number(mk)) >= 0) nxtPrev[Number(mk)] = vi2;
        }
      }
    }
    prevVoice = nxtPrev;
    prevKeptTail = {};
    items.sort(function(a, b){ return a.start - b.start || a.voice - b.voice });
    out.push(items);
  }
  return out;
}

function _jppBarMinW(items){
  if (!items || !items.length) return JPP.DIGIT_W + 2 * JPP.PAD + JPP.BAR_GAP;
  var w = 2 * JPP.PAD + JPP.BAR_GAP, i;
  for (i = 0; i < items.length; i++) w += items[i].w;
  return w + JPP.GAP * Math.max(0, items.length - 1);
}
function _jppPackLines(minWs, avail, maxBars, minBars, breakBefore){
  var n = minWs.length, i, j;
  if (!n) return [];
  maxBars = maxBars || 6; minBars = minBars || 2;
  var bb = breakBefore || {};
  var INF = 1e18, best = new Array(n + 1), back = new Array(n + 1);
  for (i = 0; i <= n; i++){ best[i] = INF; back[i] = 0; }
  best[0] = 0.0;
  for (i = 0; i < n; i++){
    if (best[i] >= INF) continue;
    var w = 0.0;
    for (j = i; j < Math.min(n, i + maxBars); j++){
      w += minWs[j];
      if (w > avail && j > i) break;
      var cnt = j - i + 1, last = (j + 1 === n);
      var slack = Math.max(0.0, avail - w) / Math.max(1.0, avail);
      var cost = last ? 0.0 : slack * slack;
      if (cnt < minBars && !last) cost += 0.65;
      if (last && n > maxBars && cnt < minBars) cost += 0.55;
      if (bb[j + 1] && !last) cost = Math.max(0.0, cost - 0.10);
      if (w > avail) cost += 3.0;
      cost += 0.03;
      if (best[i] + cost < best[j + 1]){ best[j + 1] = best[i] + cost; back[j + 1] = i; }
    }
  }
  var lines = [], k = n;
  while (k > 0){
    var bk = back[k];
    if (bk === k) break;                     // 兜底：避免异常输入死循环
    lines.push([bk, k]); k = bk;
  }
  lines.reverse();
  return lines;
}
function _jppSections(mR, mL, minGap, minBars){
  var n = Math.max(mR.length, mL.length), i;
  minGap = minGap || 6; minBars = minBars || 8;
  if (n < minBars) return [];
  var dens = [];
  for (i = 0; i < n; i++) dens.push((i < mR.length ? mR[i].length : 0) + (i < mL.length ? mL[i].length : 0));
  var sm = [];
  for (i = 0; i < n; i++){
    var a0 = Math.max(0, i - 3), s = 0;
    for (var k = a0; k <= i; k++) s += dens[k];
    sm.push(s / (i - a0 + 1));
  }
  var cuts = [];
  for (i = 4; i < n - 4; i++){
    var lf = 0, rt = 0, q;
    for (q = i - 4; q < i; q++) lf += sm[q];
    for (q = i; q < i + 4; q++) rt += sm[q];
    lf /= 4.0; rt /= 4.0;
    if (lf < 0.6 && rt < 0.6) continue;
    var ratio = (rt + 0.5) / (lf + 0.5);
    if ((ratio > 1.45 || ratio < 0.69) && (!cuts.length || i - cuts[cuts.length - 1] >= minGap)) cuts.push(i);
  }
  return cuts;
}
function _jppPlaceBar(items, barX, barW, barStart, upb, beat, beatGap){
  var inner = Math.max(1.0, barW - 2 * JPP.PAD - JPP.BAR_GAP);
  beat = beat || 4; beatGap = beatGap === undefined ? 0.62 : beatGap;
  var beats = Math.max(1, Math.round(upb / beat));
  var extra = beatGap * (beats - 1);
  var byT = {}, starts = [], i;
  for (i = 0; i < items.length; i++){
    var it = items[i];
    if (!byT[it.start]){ byT[it.start] = []; starts.push(it.start); }
    byT[it.start].push(it);
  }
  starts.sort(function(a, b){ return a - b });
  if (!starts.length) return;
  var idxOf = {};
  for (i = 0; i < starts.length; i++) idxOf[starts[i]] = i;
  var xs = [];
  for (i = 0; i < starts.length; i++){
    var off = Math.max(0.0, Math.min(upb, starts[i] - barStart));
    var b = Math.floor(off / beat);
    xs.push(barX + JPP.PAD + inner * (off + beatGap * b) / (upb + extra));
  }
  function equalize(groups){
    for (var gi = 0; gi < groups.length; gi++){
      var idxs = groups[gi];
      if (idxs.length < 2) continue;
      var x0 = xs[idxs[0]], x1 = xs[idxs[idxs.length - 1]];
      var step = (x1 - x0) / (idxs.length - 1);
      for (var k = 0; k < idxs.length; k++) xs[idxs[k]] = x0 + step * k;
    }
  }
  var tripGroups = {}, tuplGroups = {};
  for (i = 0; i < items.length; i++){
    var it2 = items[i];
    if (it2.trip){
      var tk = it2.voice + '|' + it2.trip;
      if (!tripGroups[tk]) tripGroups[tk] = {};
      tripGroups[tk][it2.start] = 1;
    }
    if (it2.tupl && parseInt(it2.tupl, 10) > 1){
      var uk = it2.voice + '|' + it2.tupl + '|' + it2.tb;
      if (!tuplGroups[uk]) tuplGroups[uk] = {};
      tuplGroups[uk][it2.start] = 1;
    }
  }
  var tg = [];
  Object.keys(tripGroups).forEach(function(k){
    var ts = Object.keys(tripGroups[k]).map(Number).sort(function(a, b){ return a - b });
    if (ts.length >= 3) tg.push(ts.map(function(t){ return idxOf[t] }));
  });
  equalize(tg);
  var ug = [];
  Object.keys(tuplGroups).forEach(function(k){
    var nt = parseInt(k.split('|')[1], 10), ts = Object.keys(tuplGroups[k]).map(Number).sort(function(a, b){ return a - b });
    if (ts.length >= nt) ug.push(ts.map(function(t){ return idxOf[t] }));
  });
  equalize(ug);
  var widths = starts.map(function(t){
    var mx = 0;
    byT[t].forEach(function(z){ if (z.w > mx) mx = z.w });
    return mx;
  });
  var G = JPP.GAP * 0.75, left0 = barX + JPP.PAD, right = barX + barW - JPP.PAD - JPP.BAR_GAP;
  var j;
  for (i = 1; i < xs.length; i++){
    var need = xs[i - 1] + widths[i - 1] + G;
    if (xs[i] < need) xs[i] = need;
  }
  var over = xs[xs.length - 1] + widths[widths.length - 1] - right;
  if (over > 0){
    var slack = xs[0] - left0;
    if (slack > 0){
      var sh = Math.min(slack, over);
      for (j = 0; j < xs.length; j++) xs[j] -= sh;
      over -= sh;
    }
  }
  if (over > 0){
    xs[xs.length - 1] = right - widths[widths.length - 1];
    for (i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - G - widths[i]);
    if (xs[0] < left0){
      var cur = left0;
      for (i = 0; i < xs.length; i++){ xs[i] = cur; cur += widths[i] + G; }
    }
  }
  for (i = 0; i < starts.length; i++){
    var arr = byT[starts[i]];
    for (j = 0; j < arr.length; j++) arr[j].x = xs[i];
  }
}
function _jppBeamRuns(items){
  var runs = [], n = items.length, i;
  i = 0;
  while (i < n){
    var it = items[i];
    if (it.under >= 1){
      var j = i;
      while (j + 1 < n && items[j + 1].under >= 1 &&
             Math.abs(items[j + 1].start - items[j].end) < 1e-6) j++;
      runs.push([0, _jppDigitX(items[i]), _jppDigitX(items[j]) + JPP.DIGIT_W]);
      i = j + 1;
    } else i++;
  }
  [1, 2].forEach(function(lv){
    var k = 0;
    while (k < n){
      var it2 = items[k];
      if (it2.under >= lv + 1){
        var j2 = k;
        while (j2 + 1 < n && items[j2 + 1].under >= lv + 1 &&
               items[j2 + 1].beat === it2.beat &&
               Math.abs(items[j2 + 1].start - items[j2].end) < 1e-6) j2++;
        runs.push([lv, _jppDigitX(items[k]), _jppDigitX(items[j2]) + JPP.DIGIT_W]);
        k = j2 + 1;
      } else k++;
    }
  });
  return runs;
}
function _jppUpExtent(it){
  var n = _jppTopLayer(it), off = _jppLayerOff(it, n);
  var up = off + JPP.DIGIT_UP, ot = _jppOctUp(it, n);
  if (ot > 0) up = Math.max(up, off + _jppDotsUpH(ot));
  if (it.gr && it.gr.length) up = Math.max(up, off + 26);
  if (it.orn) up = Math.max(up, off + 30);
  if (it.trip) up = Math.max(up, off + 27);
  return up;
}
function _jppDnExtent(it){
  var dn = 5.0;
  if (it.under) dn = Math.max(dn, 8 + it.under * 4.6 + 2);
  if (_jppOctDn(it, 0) > 0) dn = Math.max(dn, _jppDotsDnH(it, 0));
  return dn;
}
function _jppVoiceOffsets(items){
  if (!items || !items.length) return { offs: [0.0], up: JPP.DIGIT_UP, dn: 5.0 };
  var vc = 1, i;
  for (i = 0; i < items.length; i++) vc = Math.max(vc, (items[i].voice || 0) + 1);
  var ups = new Array(vc), dns = new Array(vc);
  for (i = 0; i < vc; i++){ ups[i] = null; dns[i] = null; }
  for (i = 0; i < items.length; i++){
    var it = items[i], vi = it.voice || 0, u = _jppUpExtent(it), d = _jppDnExtent(it);
    ups[vi] = ups[vi] === null ? u : Math.max(ups[vi], u);
    dns[vi] = dns[vi] === null ? d : Math.max(dns[vi], d);
  }
  var offs = new Array(vc), cur = 0.0, prevDn = null, topUp = 0.0, totalDn = 5.0;
  for (i = 0; i < vc; i++){
    if (ups[i] === null){ offs[i] = cur; continue; }
    if (prevDn !== null) cur += prevDn + ups[i] + JPP.VOICE_GAP;
    offs[i] = cur;
    topUp = Math.max(topUp, ups[i] - cur);
    totalDn = Math.max(totalDn, cur + dns[i]);
    prevDn = dns[i];
  }
  return { offs: offs, up: topUp, dn: totalDn };
}
function _jppTieY(it, yy, layer){
  var cy = _jppLayerY(it, yy, layer), o = _jppOctUp(it, layer), top = 17.0;
  if (o > 0) top = Math.max(top, _jppDotsUpH(o));
  return cy - top - 2.0;
}
function _jppTiePath(x1, y1, x2, y2){
  // v0.80.0：与后端口径一致——小拱弧（可见约 4~6px），跨小节不再画成横跨半行的大弧
  var span = Math.max(1.0, Math.abs(x2 - x1));
  var dy = Math.abs(y2 - y1);
  if (dy > 7.0){
    var h0 = Math.max(4.0, Math.min(8.0, span * 0.18));
    var ytop = Math.min(y1, y2) - h0;
    return 'M' + _jppR1(x1) + ' ' + _jppR1(y1) + ' C' + _jppR1(x1 + span * 0.35) + ' ' + _jppR1(ytop) +
           ', ' + _jppR1(x2 - span * 0.35) + ' ' + _jppR1(ytop) + ', ' + _jppR1(x2) + ' ' + _jppR1(y2);
  }
  var h = Math.max(5.0, Math.min(8.0, span * 0.18));
  return 'M' + _jppR1(x1) + ' ' + _jppR1(y1) + ' C' + _jppR1(x1 + span * 0.28) + ' ' + _jppR1(y1 - h) +
         ', ' + _jppR1(x2 - span * 0.28) + ' ' + _jppR1(y2 - h) + ', ' + _jppR1(x2) + ' ' + _jppR1(y2);
}
function _jppDrawItem(it, y, ink, drawUnder, accent, color){
  var x = _jppDigitX(it), fa = accent || ink, fc = color || ink, p = [], i;
  var cx = x + JPP.DIGIT_W / 2;
  for (i = 0; i < it.digits.length; i++){
    var cy = _jppLayerY(it, y, i);
    if (it.accs[i]){
      p.push('<text x="' + _jppR1(x - 1.0) + '" y="' + _jppR1(cy - 7.0) + '" font-size="12.5" font-weight="500" fill="' + fc +
             '" text-anchor="end">' + _svgEsc(it.accs[i]) + '</text>');
    }
    var nid = i < it.nids.length ? it.nids[i] : -1;
    var dnAttr = nid >= 0 ? ' data-n="' + nid + '"' : '';
    p.push('<text x="' + _jppR1(cx) + '" y="' + _jppR1(cy) + '" font-size="20" font-weight="600" fill="' + fc +
           '" text-anchor="middle"' + dnAttr + '>' + it.digits[i] + '</text>');
    var octv = it.octs[i];
    if (octv > 0){
      var upN = Math.min(octv, 3);
      for (var k = 0; k < upN; k++)
        p.push('<circle cx="' + _jppR1(cx) + '" cy="' + _jppR1(cy - 17 - k * JPP.DOT_STEP) + '" r="' + JPP.DOT_R + '" fill="' + fc + '"/>');
    } else if (octv < 0){
      var base = i === 0 ? (cy + (it.under ? (8 + it.under * 4.6 + 6) : 12.5)) : (cy + 12.5);
      var dnN = Math.min(-octv, 3);
      for (var k2 = 0; k2 < dnN; k2++)
        p.push('<circle cx="' + _jppR1(cx) + '" cy="' + _jppR1(base + k2 * JPP.DOT_STEP) + '" r="' + JPP.DOT_R + '" fill="' + fc + '"/>');
    }
  }
  if (it.arp){
    var hasAcc = false;
    for (i = 0; i < it.accs.length; i++) if (it.accs[i]) hasAcc = true;
    var xw = x - (hasAcc ? JPP.ACC_W : 0.0) - JPP.ARP_W / 2.0;
    var yt = _jppLayerY(it, y, _jppTopLayer(it)) - 18.0, yb = y + 2.0;
    var segn = Math.max(4, Math.floor((yb - yt) / 5.0));
    var pts = ['M' + _jppR1(xw) + ' ' + _jppR1(yt)];
    for (var k3 = 0; k3 < segn; k3++){
      var yy0 = yt + (yb - yt) * (k3 + 0.5) / segn;
      var dx = (k3 % 2 === 0) ? 1.9 : -1.9;
      pts.push('L' + _jppR1(xw + dx) + ' ' + _jppR1(yy0));
    }
    pts.push('L' + _jppR1(xw) + ' ' + _jppR1(yb));
    p.push('<path d="' + pts.join(' ') + '" fill="none" stroke="' + fc +
           '" stroke-width="1.15" stroke-linejoin="round" opacity=".82"/>');
  }
  if (drawUnder){
    for (var l = 0; l < it.under; l++){
      var yy = y + 8 + l * 4.6;
      p.push('<line x1="' + _jppR1(x) + '" y1="' + _jppR1(yy) + '" x2="' + _jppR1(x + JPP.DIGIT_W) + '" y2="' + _jppR1(yy) +
             '" stroke="' + fc + '" stroke-width="1.4"/>');
    }
  }
  if (it.gr && it.gr.length){
    var topG = _jppLayerY(it, y, _jppTopLayer(it));
    var stepG = it.gr_step || 11.0;
    for (var gi = 0; gi < it.gr.length; gi++){
      var gd = it.gr[gi];
      var gx = cx - Math.min(13.0, 5.0 + stepG * 0.7) - (it.gr.length - 1 - gi) * stepG;
      var gy = topG - 13;
      p.push('<text x="' + _jppR1(gx) + '" y="' + _jppR1(gy) + '" font-size="11" fill="' + fc +
             '" text-anchor="middle">' + _svgEsc(gd[0]) + '</text>');
      if (gd[1] > 0) p.push('<circle cx="' + _jppR1(gx) + '" cy="' + _jppR1(gy - 8) + '" r="1.1" fill="' + fc + '"/>');
      else if (gd[1] < 0) p.push('<circle cx="' + _jppR1(gx) + '" cy="' + _jppR1(gy + 9) + '" r="1.1" fill="' + fc + '"/>');
      p.push('<path d="M' + _jppR1(gx - 4.5) + ' ' + _jppR1(gy + 2.4) + ' Q' + _jppR1(gx) + ' ' + _jppR1(gy + 5.4) + ' ' +
             _jppR1(gx + 4.5) + ' ' + _jppR1(gy + 2.4) + '" fill="none" stroke="' + fc + '" stroke-width="0.8"/>');
    }
  }
  if (it.orn){
    var marks = { trill: 'tr', umordent: '∿', mordent: '∼', turn: '∽' };
    var mk = marks[it.orn];
    if (mk){
      var topO = _jppLayerY(it, y, _jppTopLayer(it));
      p.push('<text x="' + _jppR1(cx) + '" y="' + _jppR1(topO - 24) + '" font-size="9.5" fill="' + fc +
             '" text-anchor="middle" font-style="italic">' + mk + '</text>');
    }
  }
  if (it.dot) p.push('<circle cx="' + _jppR1(x + JPP.DIGIT_W + 3.5) + '" cy="' + _jppR1(y - 6) + '" r="2.0" fill="' + fc + '"/>');
  for (var d = 0; d < it.dashes; d++){
    var xx = x + JPP.DIGIT_W + (it.dot ? JPP.DOT_W : 0) + d * JPP.DASH_W;
    p.push('<line x1="' + _jppR1(xx + 2) + '" y1="' + _jppR1(y - 6) + '" x2="' + _jppR1(xx + JPP.DASH_W - 6) + '" y2="' + _jppR1(y - 6) +
           '" stroke="' + fc + '" stroke-width="1.9"/>');
  }
  return p;
}

/* v0.74.0：手机离线版补齐后端简谱的扩展版式 —— 和弦标记、歌词、反复线 / 跳房子 / D.S.·Coda。
   与 server/jianpu.py 的 _norm_marks / _parse_lyrics / _assign_lyrics 保持同一口径，
   本地条目里只要有 state.chords / state.lyrics / state.marks 就能离线排出来。 */
function _jppNormMarks(m, nb){
  var out = { repS: {}, repE: {}, voltas: [], jumps: [] };
  if (!m || typeof m !== 'object' || !(nb > 0)) return out;
  function toInt(v){ var x = parseInt(v, 10); return isNaN(x) ? null : x; }
  (m.repeat || []).slice(0, 64).forEach(function(r){
    var a, b;
    if (r && r.length >= 2){ a = toInt(r[0]); b = toInt(r[1]); }
    else if (r && typeof r === 'object'){ a = toInt(r.start != null ? r.start : r.from); b = toInt(r.end != null ? r.end : r.to); }
    if (a === null || b === null) return;
    a = Math.max(0, Math.min(nb - 1, a)); b = Math.max(0, Math.min(nb - 1, b));
    if (b < a){ var t = a; a = b; b = t; }
    out.repS[a] = 1; out.repE[b] = 1;
  });
  (m.volta || []).slice(0, 32).forEach(function(v, k){
    if (!v || typeof v !== 'object') return;
    var a = toInt(v.start != null ? v.start : v.from), b = toInt(v.end != null ? v.end : v.to);
    if (a === null || b === null) return;
    a = Math.max(0, Math.min(nb - 1, a)); b = Math.max(0, Math.min(nb - 1, b));
    if (b < a){ var t = a; a = b; b = t; }
    out.voltas.push({ start: a, end: b, label: String(v.label || '').trim().slice(0, 6) || (k + 1) + '.' });
  });
  out.voltas.sort(function(x, y){ return x.start - y.start || x.end - y.end });
  var jt = { segno: '', coda: '', toCoda: 'To Coda', ds: 'D.S.', dsCoda: 'D.S. al Coda',
             dc: 'D.C.', dcFine: 'D.C. al Fine', fine: 'Fine', text: '' };
  (m.jumps || []).slice(0, 64).forEach(function(j){
    if (!j || typeof j !== 'object') return;
    var bar = toInt(j.bar); if (bar === null || bar < 0 || bar >= nb) return;
    var kind = String(j.kind || j.type || 'text').trim();
    if (!Object.prototype.hasOwnProperty.call(jt, kind)) kind = 'text';
    var txt = String(j.text || '').trim().slice(0, 24);
    if (kind === 'text' && !txt) return;
    out.jumps.push({ bar: bar, kind: kind, text: txt || jt[kind] });
  });
  out.jumps.sort(function(x, y){ return x.bar - y.bar || (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0) });
  return out;
}
function _jppParseLyrics(s){
  var toks = [];
  var cjk = '\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af';
  var re = new RegExp('[' + cjk + ']|[^\\s' + cjk + ']+', 'g');
  String(s || '').replace(/\u3000/g, ' ').split(/\s+/).forEach(function(raw){
    if (!raw) return;
    if (raw === '_' || raw === '-' || raw === '—' || raw === '–' || raw === '－'){ toks.push(raw === '_' ? '_' : '-'); return; }
    if (raw === '|' || raw === '/'){ toks.push('|'); return; }
    var parts = raw.match(re) || [];
    parts.forEach(function(part){
      if (part.length === 1 || /[\u2e80-\uffff]/.test(part)) toks.push(part);
      else if (part.indexOf('-') > 0 && part.indexOf('-') < part.length - 1) part.split('-').forEach(function(x){ if (x) toks.push(x) });
      else toks.push(part);
    });
  });
  return toks;
}
function _jppAssignLyrics(bars, tokens){
  var ti = 0;
  if (!tokens.length) return;
  for (var bi = 0; bi < bars.length; bi++){
    var cols = (bars[bi] || []).filter(function(it){ return !it.rest && (it.voice || 0) === 0 });
    var j = 0;
    while (j < cols.length){
      if (ti < tokens.length && tokens[ti] === '|'){ ti++; if (j > 0) break; continue; }
      if (ti >= tokens.length) return;
      var t = tokens[ti++];
      if (t !== '_') cols[j].lyric = (t === '-') ? '—' : t;
      j++;
    }
  }
}
function _jppLyricW(s, fs){
  var w = 0; s = String(s || '');
  for (var i = 0; i < s.length; i++){
    var c = s.charAt(i), o = c.charCodeAt(0);
    if (o >= 0x2E80) w += 1.0;
    else if ("ilI.,:;'!| ".indexOf(c) >= 0) w += 0.3;
    else if ('mwMW'.indexOf(c) >= 0) w += 0.85;
    else w += 0.56;
  }
  return w * (fs || 13.5);
}
function _jppRepeatSign(buf, x, kind, ink, sysTop, sysBot, centers){
  var thickX, thinX, dotX;
  if (kind === 'start'){ thickX = x - 5.0; thinX = x - 0.4; dotX = x + 5.0; }
  else { dotX = x - 5.0; thinX = x + 0.4; thickX = x + 5.0; }
  buf.push('<line x1="' + _jppR1(thickX) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(thickX) + '" y2="' + _jppR1(sysBot) + '" stroke="' + ink + '" stroke-width="3.4"/>');
  buf.push('<line x1="' + _jppR1(thinX) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(thinX) + '" y2="' + _jppR1(sysBot) + '" stroke="' + ink + '" stroke-width="1.1"/>');
  centers.forEach(function(cy){
    [-3.6, 3.6].forEach(function(dy){
      buf.push('<circle cx="' + _jppR1(dotX) + '" cy="' + _jppR1(cy + dy) + '" r="1.8" fill="' + ink + '"/>');
    });
  });
}
function _jppSegno(buf, cx, cy, ink){
  var p = 'M' + _jppR1(cx + 3.2) + ' ' + _jppR1(cy - 4.6) + ' C' + _jppR1(cx - 2.6) + ' ' + _jppR1(cy - 7.2) + ' ' +
          _jppR1(cx - 4.4) + ' ' + _jppR1(cy - 1.8) + ' ' + _jppR1(cx) + ' ' + _jppR1(cy) +
          ' C' + _jppR1(cx + 4.4) + ' ' + _jppR1(cy + 1.8) + ' ' + _jppR1(cx + 2.6) + ' ' + _jppR1(cy + 7.2) + ' ' +
          _jppR1(cx - 3.2) + ' ' + _jppR1(cy + 4.6);
  buf.push('<path d="' + p + '" fill="none" stroke="' + ink + '" stroke-width="1.5" stroke-linecap="round"/>');
  buf.push('<line x1="' + _jppR1(cx + 5.2) + '" y1="' + _jppR1(cy - 7.4) + '" x2="' + _jppR1(cx - 5.2) + '" y2="' + _jppR1(cy + 7.4) + '" stroke="' + ink + '" stroke-width="1.2"/>');
  [[-4.6, -5.2], [4.6, 5.2]].forEach(function(d){
    buf.push('<circle cx="' + _jppR1(cx + d[0]) + '" cy="' + _jppR1(cy + d[1]) + '" r="1.25" fill="' + ink + '"/>');
  });
}
function _jppCodaSym(buf, cx, cy, ink){
  buf.push('<circle cx="' + _jppR1(cx) + '" cy="' + _jppR1(cy) + '" r="4.4" fill="none" stroke="' + ink + '" stroke-width="1.4"/>');
  buf.push('<line x1="' + _jppR1(cx - 7.2) + '" y1="' + _jppR1(cy) + '" x2="' + _jppR1(cx + 7.2) + '" y2="' + _jppR1(cy) + '" stroke="' + ink + '" stroke-width="1.3"/>');
  buf.push('<line x1="' + _jppR1(cx) + '" y1="' + _jppR1(cy - 7.2) + '" x2="' + _jppR1(cx) + '" y2="' + _jppR1(cy + 7.2) + '" stroke="' + ink + '" stroke-width="1.3"/>');
}

/* 返回整段 <svg>；参数默认从 state 读取 */
function renderJianpuProLocal(opts){
  opts = opts || {};
  var raw = opts.notes || state.notes || [];
  if (!raw.length) return '';
  var hand = opts.hand || state.handMode || 'both';
  if (hand !== 'both' && hand !== 'right' && hand !== 'left') hand = 'both';
  var handSpan = normHandSpan(opts.handSpan || state.handSpan || 12);
  var sub = state.gridSubdiv || 4;
  var ts = state.timeSig || { beats: 4, unit: 4 };
  var beats = ts.beats || 4, unit = ts.unit || 4;
  var upb = Math.max(sub, Math.round(beats * sub * 4.0 / unit));
  var keyName = state.keyName || 'C';
  var tonic = _jppTonic(keyName);
  if (/m$/.test(String(keyName).trim()) || /min/.test(String(keyName))) tonic = (tonic + 3) % 12;
  var ink = '#1A1D23', faint = '#A5A9B3', accent = '#2F5BD0', paper = '#FFFFFF';
  var handHint = (opts.handHint !== undefined) ? !!opts.handHint : (state.handHint !== false);
  var leftInk = handHint ? '#1E3A5F' : ink;
  var jointInk = handHint ? '#C2410C' : ink;
  var title = String(state.title || '未命名');
  if (hand !== 'both'){
    var suf = hand === 'right' ? '右手分谱' : '左手分谱';
    title = title.trim() ? (title + ' · ' + suf) : suf;
  }
  // 每个音记下原始下标，画进 data-n；三连音 / 五连音按后端口径把 start/dur 规整到拍内
  var notes = [];
  for (var ni = 0; ni < raw.length; ni++){
    var n0 = raw[ni], m = {};
    for (var k0 in n0) m[k0] = n0[k0];
    m.midi = Math.round(Number(n0.midi));
    if (n0.trip && n0.tb !== undefined && n0.tb !== null){
      var tpos = parseInt(n0.tpos || 0, 10);
      var base = Math.floor(sub / 3), rem = sub - base * 3;
      m.start = parseInt(n0.tb, 10) + tpos * base + Math.min(tpos, rem);
      m.dur = base + (tpos >= 3 - rem ? 1 : 0);
    } else if (n0.tupl && n0.tb !== undefined && n0.tb !== null){
      var nt = parseInt(n0.tupl, 10) || 5, tp2 = parseInt(n0.tpos || 0, 10);
      var b2 = Math.max(1, Math.floor(sub / nt)), r2 = Math.max(0, sub - b2 * nt);
      m.start = parseInt(n0.tb, 10) + tp2 * b2 + Math.min(tp2, r2);
      m.dur = b2 + (tp2 < r2 ? 1 : 0);
    }
    m._nid = ni;
    notes.push(m);
  }
  var hs = splitHands(notes, handSpan);
  var right = [], left = [];
  for (var i = 0; i < notes.length; i++){
    if (hs[i] === 1) right.push(notes[i]); else left.push(notes[i]);
  }
  right.sort(function(a, b){ return a.start - b.start || a.midi - b.midi });
  left.sort(function(a, b){ return a.start - b.start || a.midi - b.midi });
  if (hand === 'right') left = [];
  else if (hand === 'left'){ right = left; left = []; }
  var twoStaff = hand === 'both';
  var spanMax = normHandSpan(handSpan);
  var ens = normJpEnsemble(opts.ensemble || state.jpEnsemble || 1);
  /* v0.78.0：默认严格 1 行/手（双手合谱 = 2 行，单手分谱 = 1 行）；
     只有用户主动开启「多手联弹」才按 ens（2 / 3）拆多声部。 */
  var _jvmax = ens > 1 ? ens : 1;
  var mR = _jppLayout(right, upb, tonic, true, sub, spanMax, _jvmax);
  var mL = twoStaff ? _jppLayout(left, upb, tonic, true, sub, spanMax, _jvmax) : [];
  var nb = Math.max(mR.length, mL.length);
  if (!nb){ nb = 1; mR = [[]]; if (twoStaff) mL = [[]]; }
  // 补齐长度，避免后面越界
  while (mR.length < nb) mR.push([]);
  while (twoStaff && mL.length < nb) mL.push([]);
  // v0.74.0：扩展版式数据（与后端同口径规整；空数据不占任何高度）
  var marksJ = _jppNormMarks(state.marks, nb);
  var chordJ = [];
  (state.chords || []).forEach(function(c){
    if (!c || !c.label) return;
    var cs = parseFloat(c.start || 0);
    var cb = Math.floor(cs / upb);
    if (cb >= 0 && cb < nb) chordJ.push({ bar: cb, start: cs, label: String(c.label) });
  });
  chordJ.sort(function(a, b){ return a.bar - b.bar || a.start - b.start });
  var lyrToks = state.lyrics ? _jppParseLyrics(state.lyrics) : [];
  var lyrBars = null;
  if (lyrToks.length){
    lyrBars = mR.some(function(br){ return (br || []).some(function(it){ return !it.rest }) }) ? mR : mL;
    _jppAssignLyrics(lyrBars, lyrToks);
  }
  var hasLyrics = false;
  if (lyrBars) lyrBars.forEach(function(br){ (br || []).forEach(function(it){ if (it.lyric != null && !it.rest) hasLyrics = true }) });
  var padTop = (chordJ.length ? 20 : 0) + (marksJ.voltas.length ? 20 : 0) + (marksJ.jumps.length ? 22 : 0);
  var padBot = hasLyrics ? 24 : 0;
  var W = 1120, ml = 58, mr = 46, avail = W - ml - mr, i, j;
  var minWs = [];
  for (i = 0; i < nb; i++) minWs.push(Math.max(_jppBarMinW(mR[i]), twoStaff ? _jppBarMinW(mL[i]) : 0.0));
  var secArr = _jppSections(mR, twoStaff ? mL : [], 6, 8);
  var secStart = {}, secLetter = {};
  for (i = 0; i < secArr.length; i++) if (secArr[i] > 0) secStart[secArr[i]] = 1;
  var secKeys = Object.keys(secStart).map(Number).sort(function(a, b){ return a - b });
  secKeys.forEach(function(x, idx){
    secLetter[x] = idx < 26 ? String.fromCharCode(65 + idx) : String(idx + 1);
  });
  var lines = _jppPackLines(minWs, avail, 6, 2, secStart);
  var bpl = parseInt(state.barsPerLine || 0, 10) || 0;
  if (bpl >= 1 && bpl <= 32 && minWs.length > bpl){
    var fixedLines = [], li = 0;
    while (li < minWs.length){
      var lj = Math.min(minWs.length, li + bpl), sumw = 0;
      for (j = li; j < lj; j++) sumw += minWs[j];
      while (lj > li + 1 && sumw > avail){
        lj--; sumw -= minWs[lj];
      }
      fixedLines.push([li, lj]); li = lj;
    }
    lines = fixedLines;
  }
  var barGeo = [];
  lines.forEach(function(ab){
    var a = ab[0], b = ab[1], total = 0, k;
    for (k = a; k < b; k++) total += minWs[k];
    total = total || 1.0;
    var scale = Math.min(1.65, Math.max(1.0, avail / total));
    var widths = [];
    for (k = a; k < b; k++) widths.push(minWs[k] * scale);
    var used = 0;
    for (k = 0; k < widths.length; k++) used += widths[k];
    var extra = avail - used;
    if (extra > 0) for (k = 0; k < widths.length; k++) widths[k] += extra / widths.length;
    var x = ml;
    for (k = 0; k < widths.length; k++){
      var mi = a + k;
      barGeo[mi] = { x: x, w: Math.max(minWs[mi], widths[k]) };
      x += barGeo[mi].w;
    }
  });
  var headerH = title ? 94 : 68;
  var layoutLines = [];
  for (var lix = 0; lix < lines.length; lix++){
    var a0 = lines[lix][0], b0 = lines[lix][1], rItems = [], lItems = [];
    for (i = a0; i < b0; i++){
      if (i < mR.length) rItems = rItems.concat(mR[i]);
      if (twoStaff && i < mL.length) lItems = lItems.concat(mL[i]);
    }
    var rv = _jppVoiceOffsets(rItems), lv = _jppVoiceOffsets(lItems);
    var hasR = rItems.some(function(z){ return !z.rest });
    var hasL = lItems.some(function(z){ return !z.rest });
    var top = 8.0 + (hasR ? rv.up : lv.up) + 8 + padTop;
    var gap = (twoStaff && hasL) ? (rv.dn + lv.up + 16) : 0;
    var bot = (twoStaff && hasL) ? lv.dn : (hasR ? rv.dn : (hasL ? lv.dn : 0.0));
    var lh = top + gap + bot + (gap > 0 ? 22 : 18) + padBot;
    layoutLines.push({ a: a0, b: b0, rItems: rItems, lItems: lItems, rv: rv, lv: lv,
                       hasR: hasR, hasL: hasL, top: top, gap: gap, bot: bot, lh: lh });
  }
  var totalH = headerH;
  layoutLines.forEach(function(L){ totalH += L.lh });
  totalH += 36;
  var sig = '1=' + _jppKeyLetter(tonic, keyName) + '　' + beats + '/' + unit + '　♩=' + Math.round(state.bpm || 100);
  var buf = [];
  if (title){
    var fs = title.length <= 18 ? 21 : 18.5;
    buf.push('<text x="' + _jppR1(W / 2) + '" y="40" font-size="' + fs + '" font-weight="700" fill="' + ink +
             '" text-anchor="middle">' + _svgEsc(title) + '</text>');
    buf.push('<text x="' + _jppR1(W / 2) + '" y="59" font-size="10.5" fill="' + faint +
             '" text-anchor="middle" letter-spacing="3">简　谱' +
             (ens > 1 ? (' · 多手联弹（每手 ' + ens + ' 行）') : '') + '</text>');
  }
  buf.push('<text x="' + ml + '" y="' + (headerH - 12) + '" font-size="12.5" fill="' + ink +
           '" fill-opacity=".72">' + _svgEsc(sig) + '</text>');
  var legend = (handHint && twoStaff) ? '橙=合手 · 蓝=左手 · 谱刻 PICKSCORE' : '谱刻 PICKSCORE';
  buf.push('<text x="' + (W - mr) + '" y="' + (headerH - 12) + '" font-size="10" fill="' + faint +
           '" text-anchor="end" letter-spacing="' + ((handHint && twoStaff) ? '.4' : '1') + '">' + legend + '</text>');
  var tieCarry = { r: {}, l: {} };
  var y = headerH;
  for (var li2 = 0; li2 < layoutLines.length; li2++){
    var L = layoutLines[li2], a = L.a, b = L.b;
    var yr = y + L.top, yl = yr + L.gap;
    var hasR = L.hasR, hasL = L.hasL;
    var twoRows = !!(twoStaff && hasR && hasL && L.gap > 0);
    var sysTop = hasR ? (yr - L.rv.up - 10) : (yl - L.lv.up - 10);
    var sysBot = (twoStaff && hasL) ? (yl + L.bot + 6) : (hasR ? (yr + L.bot + 6) : (yl + L.bot + 6));
    if (twoRows){
      var mid = (sysTop + sysBot) / 2, kk = Math.min(26, (sysBot - sysTop) / 4);
      buf.push('<path d="M' + _jppR1(ml - 9) + ' ' + _jppR1(sysTop) + ' C' + _jppR1(ml - 21) + ' ' + _jppR1(sysTop + kk * 0.6) +
               ', ' + _jppR1(ml - 23) + ' ' + _jppR1(mid - kk * 0.5) + ', ' + _jppR1(ml - 12) + ' ' + _jppR1(mid) +
               ' C' + _jppR1(ml - 23) + ' ' + _jppR1(mid + kk * 0.5) + ', ' + _jppR1(ml - 21) + ' ' + _jppR1(sysBot - kk * 0.6) +
               ', ' + _jppR1(ml - 9) + ' ' + _jppR1(sysBot) + '" fill="none" stroke="' + ink + '" stroke-width="1.6"/>');
    }
    buf.push('<text x="' + (ml - 28) + '" y="' + _jppR1(sysTop + 12) + '" font-size="10.5" fill="' + faint +
             '" text-anchor="end">(' + (a + 1) + ')</text>');
    var rowsCenter = [];
    if (hasR) rowsCenter.push(yr - 6.0);
    if (hasL) rowsCenter.push(yl - 6.0);
    if (marksJ.repS[a]) _jppRepeatSign(buf, ml, 'start', ink, sysTop, sysBot, rowsCenter);
    else buf.push('<line x1="' + _jppR1(ml - 1) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(ml - 1) + '" y2="' + _jppR1(sysBot) +
             '" stroke="' + ink + '" stroke-width="1.1" opacity=".85"/>');
    for (var mi2 = a; mi2 < b; mi2++){
      var bg = barGeo[mi2], rx = bg.x + bg.w;
      if (mi2 === nb - 1 && !marksJ.repE[mi2]){
        buf.push('<line x1="' + _jppR1(rx - 7) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(rx - 7) + '" y2="' + _jppR1(sysBot) +
                 '" stroke="' + ink + '" stroke-width="1.1"/>');
        buf.push('<line x1="' + _jppR1(rx - 2) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(rx - 2) + '" y2="' + _jppR1(sysBot) +
                 '" stroke="' + ink + '" stroke-width="3.2"/>');
      } else if (marksJ.repE[mi2]){
        _jppRepeatSign(buf, rx, 'end', ink, sysTop, sysBot, rowsCenter);
      } else if (marksJ.repS[mi2 + 1]){
        _jppRepeatSign(buf, rx, 'start', ink, sysTop, sysBot, rowsCenter);
      } else if (secStart[mi2 + 1]){
        [0.0, 4.5].forEach(function(dx){
          buf.push('<line x1="' + _jppR1(rx - dx) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(rx - dx) + '" y2="' + _jppR1(sysBot) +
                   '" stroke="' + ink + '" stroke-width="1.2"/>');
        });
      } else {
        buf.push('<line x1="' + _jppR1(rx) + '" y1="' + _jppR1(sysTop) + '" x2="' + _jppR1(rx) + '" y2="' + _jppR1(sysBot) +
                 '" stroke="' + ink + '" stroke-width="1.1" opacity=".85"/>');
      }
    }
    // v0.74.0：系统上方三层（和弦 / 跳房子 / 跳转记号），自系统顶向上叠，互不覆盖
    var laneOff = 12.0;   // v0.80.0：给延音小弧留呼吸位（8→12）
    if (chordJ.length){
      var chordY = sysTop - laneOff, chordRight = -1e9;
      for (var cbi = a; cbi < b; cbi++){
        for (var ci0 = 0; ci0 < chordJ.length; ci0++){
          if (chordJ[ci0].bar !== cbi) continue;
          var cl = chordJ[ci0], cw = _jppLyricW(cl.label, 12.5);
          var ccx = barGeo[cbi].x + 2 + cw / 2;
          if (ccx - cw / 2 < chordRight + 6) ccx = chordRight + 6 + cw / 2;
          chordRight = ccx + cw / 2;
          buf.push('<text x="' + _jppR1(ccx) + '" y="' + _jppR1(chordY) + '" font-size="12.5" font-weight="700" fill="' + accent +
                   '" text-anchor="middle">' + _svgEsc(cl.label) + '</text>');
        }
      }
      laneOff += 16.0;
    }
    if (marksJ.voltas.length){
      var vLineY = sysTop - laneOff - 6.0, vTxtY = vLineY - 3.0;
      marksJ.voltas.forEach(function(v){
        var s0 = Math.max(v.start, a), e0 = Math.min(v.end, b - 1);
        if (s0 > e0) return;
        var x1 = barGeo[s0].x + 1.5, x2 = barGeo[e0].x + barGeo[e0].w - 1.5;
        buf.push('<path d="M' + _jppR1(x1) + ' ' + _jppR1(vLineY + 7) + ' L' + _jppR1(x1) + ' ' + _jppR1(vLineY) +
                 ' L' + _jppR1(x2) + ' ' + _jppR1(vLineY) + ' L' + _jppR1(x2) + ' ' + _jppR1(vLineY + 7) +
                 '" fill="none" stroke="' + ink + '" stroke-width="1.15"/>');
        if (v.start >= a) buf.push('<text x="' + _jppR1(x1 + 4) + '" y="' + _jppR1(vTxtY) + '" font-size="12" font-weight="700" fill="' + ink +
                 '">' + _svgEsc(v.label) + '</text>');
      });
      laneOff += 20.0;
    }
    if (marksJ.jumps.length){
      var jumpY = sysTop - laneOff - 8.0;
      marksJ.jumps.forEach(function(jm){
        if (jm.bar < a || jm.bar >= b) return;
        var jx = barGeo[jm.bar].x + 6.0, tx = jx, kind = jm.kind;
        if (kind === 'segno'){ _jppSegno(buf, jx + 6.0, jumpY - 3.8, ink); tx = jx + 16.0; }
        else if (kind === 'coda' || kind === 'toCoda'){ _jppCodaSym(buf, jx + 6.0, jumpY - 3.8, ink); tx = jx + 16.0; }
        if (jm.text) buf.push('<text x="' + _jppR1(tx) + '" y="' + _jppR1(jumpY) + '" font-size="11" font-weight="700" font-style="italic" fill="' + ink +
                 '" fill-opacity=".9">' + _svgEsc(jm.text) + '</text>');
      });
    }
    var rows = [];
    if (hasR) rows.push({ ms: mR, yy: yr, voff: L.rv.offs, rk: 'r' });
    if (hasL) rows.push({ ms: mL, yy: yl, voff: L.lv.offs, rk: 'l' });
    // v0.80.0：合手（左右手同时落键）起音集合
    var jointOnsets = {};
    if (twoStaff && handHint && hasR && hasL){
      var rOn = {}, lOn = {};
      L.rItems.forEach(function(it){ if (!it.rest) rOn[it.start] = 1 });
      L.lItems.forEach(function(it){ if (!it.rest) lOn[it.start] = 1 });
      Object.keys(rOn).forEach(function(k){ if (lOn[k]) jointOnsets[k] = 1 });
    }
    var jointBg = [], bgIdx = buf.length;
    // 曲速记号（rit. / accel.）如果本地条目里有，标在段首上方
    var tm = state.tempoMarks || null;
    for (var rrow = 0; rrow < rows.length; rrow++){
      var row = rows[rrow], yy = row.yy, voff = row.voff, rk = row.rk;
      var carry = tieCarry[rk] || {};
      for (var mi3 = a; mi3 < Math.min(b, row.ms.length); mi3++){
        var items = row.ms[mi3];
        if (!items || !items.length) continue;
        var bx = barGeo[mi3].x, bw = barGeo[mi3].w, barStart = mi3 * upb;
        _jppPlaceBar(items, bx, bw, barStart, upb, sub);
        if (rk === 'r' && tm && tm[mi3]){
          buf.push('<text x="' + _jppR1(bx) + '" y="' + _jppR1(sysTop - 26) + '" font-size="12" font-style="italic" fill="' + ink +
                   '" fill-opacity=".75">' + (tm[mi3] === 'accel' ? 'accel.' : 'rit.') + '</text>');
        }
        if (rk === 'r' && secStart[mi3] && secLetter[mi3]){
          buf.push('<text x="' + _jppR1(bx) + '" y="' + _jppR1(sysTop - 12) + '" font-size="12.5" font-weight="700" fill="' + accent +
                   '" opacity=".9">' + secLetter[mi3] + '</text>');
        }
        var vg = {};
        items.forEach(function(it){ var v = it.voice || 0; (vg[v] = vg[v] || []).push(it); });
        var vkeys = Object.keys(vg).map(Number).sort(function(x1, x2){ return x1 - x2 });
        // 跨小节 / 跨行延音接入
        vkeys.forEach(function(vi){
          var vitems = vg[vi], first = vitems[0];
          if (!first || first.rest || first.digits.length !== 1 || !first.midi.length) return;
          var m0 = first.midi[0], key = vi + '|' + m0;
          if (first.tie_from[m0] && carry[key] === undefined){
            var alt = null;
            Object.keys(carry).forEach(function(ck){
              if (alt === null && parseInt(ck.split('|')[1], 10) === m0) alt = ck;
            });
            if (alt !== null) key = alt;
          }
          if (carry[key] !== undefined && first.tie_from[m0]){
            var yyv = yy + voff[vi], x2 = _jppCenter(first), y2 = _jppTieY(first, yyv, 0);
            var pv = carry[key], x1t, y1t;
            if (pv === null){ x1t = ml + 2.0; y1t = y2; } else { x1t = pv.x; y1t = pv.y; }
            var ty = Math.min(y1t, y2);
            buf.push('<path d="' + _jppTiePath(x1t, ty, x2, ty) + '" fill="none" stroke="' + ink +
                     '" stroke-width="1.2" opacity=".8"/>');
          }
        });
        vkeys.forEach(function(vi){
          var vitems = vg[vi], yyv = yy + (voff[vi] || 0);
          vitems.forEach(function(it){
            var ci = ink;
            if (handHint){
              if (!it.rest && jointOnsets[it.start]) ci = jointInk;
              else if (rk === 'l') ci = leftInk;
            }
            var parts = _jppDrawItem(it, yyv, ci, false, accent);
            for (var q = 0; q < parts.length; q++) buf.push(parts[q]);
          });
          _jppBeamRuns(vitems).forEach(function(run){
            var yy2 = yyv + 8 + run[0] * 4.6;
            buf.push('<line x1="' + _jppR1(run[1]) + '" y1="' + _jppR1(yy2) + '" x2="' + _jppR1(run[2]) + '" y2="' + _jppR1(yy2) +
                     '" stroke="' + ink + '" stroke-width="1.4"/>');
          });
        });
        // 三连音 / 五连音 / 七连音上方数字
        vkeys.forEach(function(vi){
          var vitems = vg[vi], yyv = yy + (voff[vi] || 0), trips = {}, tupls = {};
          vitems.forEach(function(it){
            if (it.trip){ (trips[it.trip] = trips[it.trip] || []).push(it); }
            if (it.tupl){ var uk = it.tupl + '|' + it.tb; (tupls[uk] = tupls[uk] || []).push(it); }
          });
          Object.keys(trips).forEach(function(tk){
            var grp = trips[tk];
            if (grp.length < 3) return;
            grp.sort(function(x1, x2){ return x1.x - x2.x });
            var xa = _jppCenter(grp[0]), xb = _jppCenter(grp[grp.length - 1]), mx = (xa + xb) / 2;
            var up = Math.max.apply(null, grp.map(function(z){ return _jppUpExtent(z) }));
            var yt = yyv - up - 6.5;
            buf.push('<path d="M' + _jppR1(xa) + ' ' + _jppR1(yt + 3.2) + ' L' + _jppR1(xa) + ' ' + _jppR1(yt) +
                     ' L' + _jppR1(xb) + ' ' + _jppR1(yt) + ' L' + _jppR1(xb) + ' ' + _jppR1(yt + 3.2) +
                     '" fill="none" stroke="' + accent + '" stroke-width="0.9" opacity=".72"/>');
            buf.push('<text x="' + _jppR1(mx) + '" y="' + _jppR1(yt - 3.0) + '" font-size="11.5" font-weight="700" fill="' +
                     accent + '" text-anchor="middle" opacity=".95">3</text>');
          });
          Object.keys(tupls).forEach(function(uk){
            var nt = parseInt(uk.split('|')[0], 10), grp = tupls[uk];
            if (grp.length < nt) return;
            grp.sort(function(x1, x2){ return x1.x - x2.x });
            var xa = _jppCenter(grp[0]), xb = _jppCenter(grp[grp.length - 1]), mx = (xa + xb) / 2;
            var up = Math.max.apply(null, grp.map(function(z){ return _jppUpExtent(z) }));
            var yt = yyv - up - 6.5;
            buf.push('<path d="M' + _jppR1(xa) + ' ' + _jppR1(yt + 3.2) + ' L' + _jppR1(xa) + ' ' + _jppR1(yt) +
                     ' L' + _jppR1(xb) + ' ' + _jppR1(yt) + ' L' + _jppR1(xb) + ' ' + _jppR1(yt + 3.2) +
                     '" fill="none" stroke="' + accent + '" stroke-width="0.9" opacity=".72"/>');
            buf.push('<text x="' + _jppR1(mx) + '" y="' + _jppR1(yt - 3.0) + '" font-size="11.5" font-weight="700" fill="' +
                     accent + '" text-anchor="middle" opacity=".95">' + nt + '</text>');
          });
        });
        // 小节内同音延音弧
        vkeys.forEach(function(vi){
          var vitems = vg[vi], yyv = yy + (voff[vi] || 0);
          for (var t1 = 1; t1 < vitems.length; t1++){
            var pv2 = vitems[t1 - 1], cu = vitems[t1];
            if (pv2.rest || cu.rest || Math.abs(pv2.end - cu.start) > 1e-6) continue;
            if (pv2.digits.length !== 1 || cu.digits.length !== 1 || pv2.midi[0] !== cu.midi[0]) continue;
            var ty2 = Math.min(_jppTieY(pv2, yyv, 0), _jppTieY(cu, yyv, 0));
            buf.push('<path d="' + _jppTiePath(_jppCenter(pv2), ty2, _jppCenter(cu), ty2) +
                     '" fill="none" stroke="' + ink + '" stroke-width="1.1" opacity=".8"/>');
          }
        });
        // 更新跨小节延音出口
        carry = {};
        vkeys.forEach(function(vi){
          var vitems = vg[vi], last = vitems[vitems.length - 1];
          if (!last || last.rest || last.digits.length !== 1) return;
          var yyv = yy + (voff[vi] || 0);
          Object.keys(last.tie_to).forEach(function(mk2){
            if (last.midi.indexOf(Number(mk2)) >= 0) carry[vi + '|' + mk2] = { x: _jppCenter(last), y: _jppTieY(last, yyv, 0) };
          });
        });
      }
      // 行尾还没落地的延音弧：从线尾画出去，下一行开头接回
      var xOut = W - mr - 3.0;
      Object.keys(carry).forEach(function(ck){
        var pv3 = carry[ck];
        if (pv3 === null) return;
        if (pv3.x < xOut - 6.0){
          buf.push('<path d="' + _jppTiePath(pv3.x, pv3.y, xOut, pv3.y) + '" fill="none" stroke="' + ink +
                   '" stroke-width="1.2" opacity=".8"/>');
        }
        carry[ck] = null;
      });
      tieCarry[rk] = carry;
    }
    // v0.80.0：合手起音处的淡色对齐条（插在数字之前、系统边界之后，画在底层）
    if (Object.keys(jointOnsets).length){
      var jpX = {};
      L.rItems.concat(L.lItems).forEach(function(it){
        if (!it.rest && jointOnsets[it.start]) (jpX[it.start] = jpX[it.start] || []).push(_jppCenter(it));
      });
      Object.keys(jpX).forEach(function(k){
        var xs = jpX[k], sum = 0, k2;
        for (k2 = 0; k2 < xs.length; k2++) sum += xs[k2];
        var cx = sum / xs.length;
        jointBg.push('<rect x="' + _jppR1(cx - 6.5) + '" y="' + _jppR1(sysTop + 1) + '" width="13" height="' +
                     _jppR1(Math.max(4, sysBot - sysTop - 2)) + '" rx="6.5" fill="' + jointInk + '" opacity=".10"/>');
      });
      for (var jbi = jointBg.length - 1; jbi >= 0; jbi--) buf.splice(bgIdx, 0, jointBg[jbi]);
    }
    // v0.74.0：歌词（系统下方一行，居中贴住旋律列；相邻字自动避让，与后端 jianpu.py 同规则）
    if (hasLyrics && lyrBars){
      var lyrArr = [];
      for (var lmi = a; lmi < Math.min(b, lyrBars.length); lmi++){
        (lyrBars[lmi] || []).forEach(function(it){ if (it.lyric != null && !it.rest) lyrArr.push(it) });
      }
      lyrArr.sort(function(x1, x2){ return _jppCenter(x1) - _jppCenter(x2) });
      var lyrBase = sysBot + 14.0, edgeR = W - mr + 6.0, placedRight = -1e9;
      lyrArr.forEach(function(it){
        var txt = String(it.lyric), w = _jppLyricW(txt, 13.5), cx = _jppCenter(it);
        var left = cx - w / 2.0;
        if (left < placedRight) left = placedRight;
        if (left + w > edgeR) left = edgeR - w;
        placedRight = left + w;
        cx = left + w / 2.0;
        buf.push('<text x="' + _jppR1(cx) + '" y="' + _jppR1(lyrBase) + '" font-size="13.5" font-weight="500" fill="' + ink +
                 '" fill-opacity="' + (txt === '—' ? '.60' : '.86') + '" text-anchor="middle">' + _svgEsc(txt) + '</text>');
      });
    }
    y += L.lh;
  }
  var h = Math.max(totalH, 140);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + Math.round(h) + '" viewBox="0 0 ' + W + ' ' + Math.round(h) +
         '" data-jp-layout="' + (ens > 1 ? ('ensemble-' + ens) : 'std-v2') + '" data-jp-arc="v3" data-jp-joint="v2' +
         '" font-family="' + JPP.FONT + '"><rect width="' + W + '" height="' + Math.round(h) + '" fill="' + paper + '"/>' +
         buf.join('\n') + '</svg>';
}

/* ---------- 5.6 简谱直接改谱（v0.36.0）
   以前只有五线谱（abcjs）能点音符改，简谱是一整张后端排好的 SVG，点了没反应 ——
   等于「看简谱的人改不了谱」。现在 render_jianpu 给每个数字写了 data-n（它在 notes
   里的下标），点简谱上的数字就能选中那个音、原地弹出改谱面板：
   ↑ / ↓ 半音、Shift+↑ / Shift+↓ 八度、1–6 改时值、Delete 删音、Esc 收起。 */

/* notes 的 start 单位是 1/sub 拍，换成它是第几小节 */
function jpBarOf(unit){
  return Math.floor((unit || 0) / Math.max(1, barLenUnits()));
}

/* 简谱上选中音的蓝色高亮：数字的 fill 是 SVG 属性，CSS 类能盖住它
   v0.61.0 性能：按 [data-n] 建一次元素索引（box._jpEls），高亮只动上一次选中的元素，
   不再每点一次音都全量 querySelectorAll('.jp-sel') + 每个索引再查一次 DOM。 */
function jpElMap(box){
  if (box._jpEls) return box._jpEls;
  var m = {}, list = box.querySelectorAll('[data-n]');
  for (var i = 0; i < list.length; i++){
    var el = list[i], k = el.getAttribute('data-n');
    (m[k] || (m[k] = [])).push(el);
  }
  box._jpEls = m;
  if (!box._jpSelEls) box._jpSelEls = [];
  return m;
}
function jpResetEls(box){
  if (!box) return;
  box._jpEls = null; box._jpSelEls = []; box._svgSrc = null;
}
function paintJpSel(){
  var box = document.getElementById('jpView');
  if (!box) return;
  var prev = box._jpSelEls || [];
  for (var p = 0; p < prev.length; p++){
    if (prev[p] && prev[p].classList) prev[p].classList.remove('jp-sel');
  }
  box._jpSelEls = [];
  if (!editSel || !state.notes) return;
  var map = jpElMap(box), seen = [], next = [];
  selIdxs().forEach(function(i){
    var arr = map[i];
    if (!arr) return;
    for (var j = 0; j < arr.length; j++){
      if (seen.indexOf(arr[j]) < 0){
        seen.push(arr[j]); next.push(arr[j]);
        arr[j].classList.add('jp-sel');
      }
    }
  });
  box._jpSelEls = next;
}

/* 点简谱上的第 idx 个音：同一起音时刻（和弦 / 同刻双手）整列一起选，Shift 加到多选 */
function jpSelect(idx, ev){
  var n = state.notes[idx];
  if (!n) return;
  var st = n.start, group = [];
  state.notes.forEach(function(m, ix){ if (m.start === st) group.push(ix) });
  var shift = !!(ev && ev.shiftKey);
  if (shift && editSel && editSel.idxs && editSel.idxs.length){
    var cur = editSel.idxs.slice();
    var allIn = group.every(function(ix){ return cur.indexOf(ix) >= 0 });
    if (allIn) cur = cur.filter(function(ix){ return group.indexOf(ix) < 0 });
    else group.forEach(function(ix){ if (cur.indexOf(ix) < 0) cur.push(ix) });
    if (!cur.length){
      editSel = null; editCur = -1;
      var de = document.getElementById('noteEdit');
      if (de) de.style.display = 'none';
      if (typeof syncUndoFab === 'function') syncUndoFab();
      paintJpSel();
      return;
    }
    editSel = { idxs: cur, v: 1, bar: jpBarOf(st) };
    editCur = idx;
  } else {
    editSel = { idxs: group, v: 1, bar: jpBarOf(st) };
    editCur = idx;
  }
  showNoteEditor(ev ? ev.clientX : 0, ev ? ev.clientY : 0);
  paintJpSel();
}

function bindJpEdit(){
  var box = document.getElementById('jpView');
  if (!box || box._editBound) return;
  box._editBound = true;
  box.addEventListener('click', function(ev){
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-n]') : null;
    if (!el) return;
    var i = parseInt(el.getAttribute('data-n'), 10);
    if (!(i >= 0) || !state.notes || i >= state.notes.length) return;
    /* 正在放的时候点简谱＝把播放头挪到这一小节继续放（和五线谱一致） */
    if (synth.playing && follow.starts && follow.starts.length){
      seekPlaybackBar(jpBarOf(state.notes[i].start));
      return;
    }
    jpSelect(i, ev);
  });
}

/* 改谱面板开着时的键盘：手不离谱就能改 */
function bindEditKeys(){
  if (window._editKeysBound) return;
  window._editKeysBound = true;
  document.addEventListener('keydown', function(ev){
    var d = document.getElementById('noteEdit');
    var t = ev.target || {};
    var tag = String(t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) return;
    /* v0.79.0：撤销 / 重做全局可用，面板被关闭（例如删掉最后一个音）时也能 Ctrl+Z 撤回 */
    var mod = ev.ctrlKey || ev.metaKey;
    if (mod && !ev.altKey && (ev.key === 'z' || ev.key === 'Z')){
      ev.preventDefault();
      if (ev.shiftKey) redoEdit(); else undoEdit();
      return;
    }
    if (mod && !ev.altKey && (ev.key === 'y' || ev.key === 'Y')){
      ev.preventDefault();
      redoEdit();
      return;
    }
    if (!d || d.style.display !== 'block' || !editSel) return;
    var k = ev.key;
    if (k === 'Escape'){
      ev.preventDefault();
      if (editAddMode){ editAddMode = false; refreshEditor(); return }
      editSel = null; editCur = -1;
      d.style.display = 'none';
      if (typeof paintJpSel === 'function') paintJpSel();
      if (typeof syncUndoFab === 'function') syncUndoFab();
      return;
    }
    if (k === 'ArrowUp' || k === 'ArrowDown'){
      ev.preventDefault();
      var step = ev.shiftKey ? 12 : 1;
      batchShiftPitch(k === 'ArrowUp' ? step : -step);
      return;
    }
    if (k === 'Delete' || k === 'Backspace'){
      ev.preventDefault();
      deleteSelNote();
      return;
    }
    if (/^[1-6]$/.test(k)){
      ev.preventDefault();
      var f = DUR_FACTORS[parseInt(k, 10) - 1][1];
      setDurTo(gsub() * f);
      return;
    }
  });
}

function renderJianpuView(force){
  var box = document.getElementById('jpView');
  if (!box) return;
  // v0.48.0 性能：简谱区在五线谱视图下是 display:none，没必要每次换谱 / 重排都重画
  // （MIDI 本地结果的 renderJianpu 是纯 JS 排版，长曲要几十毫秒）；切到简谱视图时再排。
  if (!force && state.view !== 'jianpu' && box.style.display === 'none') return;
  // 后端给了排好的专业简谱（SVG）就优先用它：调号拍号、八度点、减时线、延音弧都在
  // v0.78.0：旧版缓存 / 旧版式 SVG 没有对应版式标记（或正在显示旧的 3 / 4 行）时不直接用，
  // 先走本地标准双行重排，后端在线时 applyBackendResult / switchJpEnsemble 会让后端重新出图。
  if (state.jianpuSvg && jpSvgMatchesLayout(state.jianpuSvg, state.jpEnsemble)){
    // v0.61.0：同一份 SVG 已经挂载（切视图 / 重绘选择）时不再整块重写 innerHTML；
    // 长曲简谱 2~4 千个节点，重写一次会让主线程卡一下。
    if (box._svgSrc !== state.jianpuSvg){
      box.innerHTML = state.jianpuSvg;
      jpResetEls(box);
      box._svgSrc = state.jianpuSvg;
    }
    bindJpEdit();          /* v0.36.0：简谱上的数字可点，直接改音 */
    paintJpSel();
    if (typeof applySuspHighlight === 'function') applySuspHighlight();
    return;
  }
  if (!state.notes || !state.notes.length){
    jpResetEls(box);
    box.innerHTML = '<div class="jp-empty">这份示例没有音符数据，简谱换不出来。<br>传一个 MIDI 或一段音频，简谱会跟五线谱一起排出来。</div>';
    return;
  }
  try{
    var barLen0 = Math.max(4, Math.round((state.timeSig && state.timeSig.beats || 4) * 4
                        / (state.timeSig && state.timeSig.unit || 4) * gsub()));
    var n0 = state.notes.length, parts = new Array(n0 + 9);
    parts[0] = (state.keyName || 'C'); parts[1] = barLen0; parts[2] = n0;
    parts[3] = (state.handMode || 'both'); parts[4] = (state.handSpan || 12);
    parts[5] = (state.barsPerLine || 0); parts[6] = (state.bpm || 100);
    parts[7] = (state.title || '');
    parts[7] += '|ens=' + normJpEnsemble(state.jpEnsemble || 1);
    for (var i0 = 0; i0 < n0; i0++){
      var q0 = state.notes[i0];
      parts[i0 + 8] = q0.start + '|' + q0.dur + '|' + q0.midi + '|' + (q0.trip || 0) + '|' + (q0.tupl || 0)
                      + '|' + (q0.tb || '') + '|' + (q0.tpos || '') + '|' + (q0.fixHand || '')
                      + '|' + (q0.orn || '') + '|' + ((q0.gr || []).join('+'));
    }
    var key0 = parts.join(';') + '|' + JSON.stringify(state.chords || []) + '|' + (state.lyrics || '') +
               '|' + JSON.stringify(state.marks || null) + '|' + JSON.stringify(state.tempoMarks || null) +
               '|hh=' + (state.handHint !== false ? '1' : '0');
    var svg0;
    if (renderJianpu._memoPro && renderJianpu._memoPro.key === key0){
      svg0 = renderJianpu._memoPro.svg;
    } else {
      // v0.73.0：离线 / 手机端本地结果没有后端 SVG 时，用移植后的专业简谱版式本地生成
      svg0 = renderJianpuProLocal();
      renderJianpu._memoPro = { key: key0, svg: svg0 };
    }
    if (box._svgSrc !== svg0){
      box.innerHTML = svg0;
      jpResetEls(box);
      box._svgSrc = svg0;
    }
    bindJpEdit();
    paintJpSel();
    if (typeof applySuspHighlight === 'function') applySuspHighlight();
  }catch(e){
    try{
      var barLen2 = Math.max(4, Math.round((state.timeSig && state.timeSig.beats || 4) * 4
                          / (state.timeSig && state.timeSig.unit || 4) * gsub()));
      var simple = renderJianpu(state.notes, state.keyName || 'C', barLen2);
      box.innerHTML = simple; jpResetEls(box); box._svgSrc = simple; paintJpSel();
      return;
    }catch(e2){}
    jpResetEls(box);
    box.innerHTML = '<div class="jp-empty">简谱渲染失败：' + (e.message || e) + '</div>';
  }
}

function setView(v){
  state.view = v;
  var s = document.getElementById('staffView'), j = document.getElementById('jpView'),
      p = document.getElementById('proView'), tip = document.getElementById('editTip');
  if (!s || !j) return;
  s.style.display = (v === 'jianpu' || v === 'pro') ? 'none' : '';
  j.style.display = (v === 'jianpu') ? '' : 'none';
  if (p) p.style.display = (v === 'pro') ? '' : 'none';
  // 专业谱面是排好版的印刷稿，不能点音符改；提示跟着换
  if (tip) tip.style.display = (v === 'pro') ? 'none' : '';
  if (v === 'jianpu') renderJianpuView(true);
  if (v === 'pro') renderPro();
}

/* ---------- 4.5 专业谱面：Verovio（和 MuseScore / LilyPond 同级的开源排版内核） ----------
   交互谱面仍用 abcjs（点音符改谱、跟播都靠它的元素坐标），
   这里另开一个「印刷稿」视图：A4 分页、真符杠、真圆滑线、踏板与力度都在版面上，
   播放时按 Verovio 自己的时间轴取当前音符做逐音高亮。 */
var proState = { loading: null, tk: null, pages: 0, page: 0, scale: 55,
                 ms: 0, hl: [], on: false, scrollAt: 0,
                 cache: {}, pageT0: [], hot: '', msPerBeat: 0 };

function loadVerovio(){
  if (proState.tk) return Promise.resolve(proState.tk);
  if (proState.loading) return proState.loading;
  proState.loading = new Promise(function(res, rej){
    var done = false;
    function fail(e){ if (!done){ done = true; rej(e) } }
    function boot(){
      var V = window.verovio;
      if (!V || !V.module) return fail(new Error('排版内核没挂上'));
      var m = V.module, tries = 0;
      // 不同构建里 module 就绪的判定方式不一样（calledRun 可能压根没有），
      // 直接试着造 toolkit，成功了就算好，失败就等下一轮 —— 最稳。
      function go(){
        if (done) return;
        try{
          var tk = new V.toolkit(m);
          tk.setOptions({ pageWidth: 2100, pageHeight: 2970, adjustPageHeight: false,
                          footer: 'none', header: 'none', scale: proState.scale,
                          spacingStaff: 12, spacingSystem: 18, svgViewBox: true });
          done = true; proState.tk = tk; res(tk);
        }catch(e){
          if (++tries > 200) return fail(e);
          setTimeout(go, 150);
        }
      }
      if (typeof m.onRuntimeInitialized !== 'undefined') m.onRuntimeInitialized = go;
      go();
    }
    if (window.verovio) return boot();
    var sc = document.createElement('script');
    sc.src = 'vendor/verovio-toolkit-wasm.js?v=' + psVer();
    sc.onload = boot;
    sc.onerror = function(){ fail(new Error('下载排版内核失败')) };
    document.head.appendChild(sc);
  });
  return proState.loading;
}

function proMsg(html){
  var box = document.getElementById('proPaper');
  if (box){ box.innerHTML = html; box._psEls = null }   /* v0.54.0：换页后作废逐音符元素缓存 */
}

function renderPro(){
  if (!document.getElementById('proPaper')) return;
  if (!state.musicxml){
    proMsg('<div class="pro-empty">这份谱面还没有 MusicXML，专业谱面排不出来。<br>重新上传音频或 MIDI；现在本地识别和 MIDI 也会在本机生成 MusicXML，不需要连电脑。</div>');
    return;
  }
  proMsg('<div class="pro-loading"><i></i>正在排出版级谱面…</div>');
  loadVerovio().then(function(tk){
    tk.setOptions({ scale: proState.scale });
    var ok = tk.loadData(state.musicxml);
    if (!ok){ proMsg('<div class="pro-empty">MusicXML 解析失败，换回五线谱视图先看看。</div>'); return }
    proState.pages = tk.getPageCount();
    proState.page = 0;
    proState.cache = {}; proState.pageT0 = []; proState.hot = '';
    proCalibrate(tk);
    showProPage(0);
    proPreRender();          // 其余页在后台排好，播放时翻页不再跑 wasm
  }).catch(function(e){
    proMsg('<div class="pro-empty">排版内核没起来：' + (e && e.message ? e.message : e) +
           '<br>文件在 <code>web/vendor/verovio-toolkit-wasm.js</code>，确认没被删。</div>');
  });
}

function showProPage(i){
  var tk = proState.tk;
  if (!tk) return;
  i = Math.max(0, Math.min(proState.pages - 1, i));
  proState.page = i;
  proMsg('<div class="pro-page">' + proSvgOf(i + 1) + '</div>');
  var pn = document.getElementById('proPage');
  if (pn) pn.textContent = (i + 1) + ' / ' + proState.pages;
  proState.hl = []; proState.hot = '';
  bindProClick();
}

/* 每页只排一次，存在 proState.cache 里。播放中翻页只换 DOM，不再调 wasm
   —— 之前每翻一页都重排一次，主线程堵上百毫秒，声音就卡一下、位置也跟着漂。 */
function proSvgOf(p){
  var c = proState.cache[p];
  if (c && c.svg) return c.svg;
  var svg = proState.tk.renderToSVG(p);
  proState.cache[p] = c || {};
  proState.cache[p].svg = svg;
  return svg;
}

/* 后台预排：把每一页的 SVG 和「每个音符落在真实时间轴的第几秒」都算好。
   音符时刻由 Verovio 自己报（getTimeForElement），再经拍点网格折回真实演奏秒，
   所以高亮跟着音频走，不会因为谱面恒定 148 BPM 而越走越偏。 */
function proPreRender(){
  var p = 1;
  function step(){
    if (!proState.tk || p > proState.pages) return;
    proSvgOf(p);
    proIndexPage(p);
    p++;
    setTimeout(step, 0);
  }
  setTimeout(step, 0);
}

function proIndexPage(p){
  var c = proState.cache[p];
  if (!c) return null;
  if (c.idx) return c.idx;
  var tk = proState.tk;
  if (!tk) return null;
  var box = document.createElement('div');
  box.innerHTML = c.svg || proSvgOf(p);
  var gs = box.querySelectorAll('g.note'), arr = [];
  for (var i = 0; i < gs.length; i++){
    var id = gs[i].id;
    if (!id) continue;
    var ms = tk.getTimeForElement(id);
    if (ms == null) continue;
    arr.push({ id: id, t: proMsToSec(ms) });
  }
  arr.sort(function(a, b){ return a.t - b.t });
  /* 每个音「响到什么时候」：取下一个不同起音的时刻当终点。
     只标起音的话，音与音之间会空一段，看着像丢了位置。 */
  for (var j = 0; j < arr.length; j++){
    var nx = null;
    for (var q = j + 1; q < arr.length; q++){
      if (arr[q].t - arr[j].t > 0.06){ nx = arr[q].t; break }
    }
    arr[j].e = nx == null ? arr[j].t + 0.9 : Math.min(nx, arr[j].t + 1.6);
  }
  c.idx = arr;
  if (arr.length) proState.pageT0[p] = arr[0].t;
  return arr;
}

function proPageAt(t){
  var best = 1;
  for (var p = 1; p <= proState.pages; p++){
    var t0 = proState.pageT0[p];
    if (t0 == null) continue;
    if (t0 <= t + 0.001) best = p;
  }
  return best;
}

/* 谱面的一拍是多少毫秒 —— 必须问 Verovio 自己，不能拿 BPM 直接除。
   这个内核默认按 120 计（500 ms/拍），跟前端 speed/谱面速度都不相干；
   用 60000/bpm 去估会差两三成，高亮就整体跑在声音前面。 */
function proCalibrate(tk){
  proState.msPerBeat = 0;
  try{
    var tm = tk.renderToTimemap ? tk.renderToTimemap() : null;
    if (tm && tm.length){
      var last = null;
      for (var i = 0; i < tm.length; i++){
        var e = tm[i];
        if (e && e.qstamp > 0 && e.tstamp >= 0) last = e;
      }
      if (last) proState.msPerBeat = last.tstamp / last.qstamp;
    }
  }catch(err){}
  if (!proState.msPerBeat || !isFinite(proState.msPerBeat))
    proState.msPerBeat = 60000 / (state.bpm || 100);
}

/* 点谱面任意音符 → 换算成秒接着放。Verovio 的 ms 是「谱面时间」，
   要再经拍点网格折回真实演奏秒数，否则和原曲对不上。 */
function proMsToSec(ms){
  var g = state.gridTimes, bpm = state.bpm || 100;
  var mpb = proState.msPerBeat || (60000 / bpm);
  var beats = ms / mpb;
  if (g && g.length > 2){
    var j = Math.floor(beats), f = beats - j;
    if (j < 0) return 0;
    if (j >= g.length - 1) return g[g.length - 1] + f * 0.5;
    return g[j] + (g[j + 1] - g[j]) * f;
  }
  return beats * 60 / bpm;
}
function proSecToMs(t){
  var g = state.gridTimes, bpm = state.bpm || 100;
  var mpb = proState.msPerBeat || (60000 / bpm);
  var beats;
  if (g && g.length > 2 && t > 0){
    var lo = 0, hi = g.length - 1;
    if (t >= g[hi]) beats = hi;
    else {
      while (hi - lo > 1){ var mid = (lo + hi) >> 1; if (g[mid] <= t) lo = mid; else hi = mid }
      beats = lo + (t - g[lo]) / Math.max(1e-6, g[hi] - g[lo]);
    }
  } else beats = t * bpm / 60;
  return beats * mpb;
}

function bindProClick(){
  var box = document.getElementById('proPaper');
  if (!box || box._bound) return;
  box._bound = true;
  box.addEventListener('click', function(ev){
    var g = ev.target.closest ? ev.target.closest('g[id]') : null;
    if (!g || !proState.tk) return;
    var ms = proState.tk.getTimeForElement(g.id);
    if (!ms && ms !== 0) return;
    var sec = proMsToSec(ms);
    if (state.notes && state.notes.length) seekPlayback(sec);
  });
}

function proClear(){
  proState.on = false;
  proState.hot = '';
  var box = document.getElementById('proPaper');
  if (!box) return;
  (proState.hl || []).forEach(function(id){
    var el = box.querySelector('[id="' + id + '"]');
    if (el) el.classList.remove('ps-hl');
  });
  proState.hl = [];
}

/* v0.54.0：同一页内的音符元素按 id 缓存，高亮时不再每 60ms 反复 querySelector */
function proHighlightEl(box, id){
  var m = box._psEls;
  if (!m){ m = box._psEls = {} }
  if (m[id] !== undefined) return m[id] || null;
  var el = box.querySelector('[id="' + id + '"]');
  m[id] = el || 0;
  return el;
}

/* 播放中逐音高亮：不再问「这一毫秒整体在响哪些音」（那会跟着谱面恒定速度漂），
   改成用每页预算好的「这个音符的真实起音秒数」，只亮刚敲下去那一下。 */
function proHighlight(t){
  var tk = proState.tk;
  if (!tk || !proState.pages || state.view !== 'pro'){ proClear(); return }
  var now = Date.now();
  if (now - proState.ms < 60) return;
  proState.ms = now;
  var p = proPageAt(t);
  var box = document.getElementById('proPaper');
  if (!box) return;
  if (p - 1 !== proState.page){
    showProPage(p - 1);
    box = document.getElementById('proPaper');
  }
  var idx = proIndexPage(p);
  if (!idx || !idx.length) return;
  var ids = [], i;
  for (i = 0; i < idx.length; i++){
    if (t >= idx[i].t - 0.06 && t < idx[i].e) ids.push(idx[i].id);
  }
  if (!ids.length){                       // 刚好落在两个音之间的空档，就咬着上一个音
    var lastT = -1;
    for (i = 0; i < idx.length; i++){
      if (idx[i].t <= t + 0.02 && idx[i].t >= lastT){ lastT = idx[i].t }
    }
    if (lastT >= 0){
      for (i = 0; i < idx.length; i++){
        if (Math.abs(idx[i].t - lastT) < 0.02) ids.push(idx[i].id);
      }
    }
  }
  var key = ids.join(',');
  if (key === proState.hot) return;          // 同一批音符就不动 DOM，省主线程
  proState.hot = key;
  (proState.hl || []).forEach(function(id){
    var el = proHighlightEl(box, id);
    if (el) el.classList.remove('ps-hl');
  });
  var first = null;
  ids.forEach(function(id){
    var el = proHighlightEl(box, id);
    if (el){ el.classList.add('ps-hl'); if (!first) first = el }
  });
  proState.hl = ids;
  // 高亮跑出可视区就滚一下（v0.33.3：用户自己滚走看瀑布流 / 试听键盘时不抢滚动条；
  // 高亮回到窗口上半部再恢复自动跟滚）
  if (first && first.scrollIntoView && Date.now() - proState.scrollAt > 420){
    var rc = first.getBoundingClientRect(), wr = box.getBoundingClientRect();
    if (!follow.auto){
      var vh1 = window.innerHeight || 800;
      if (rc.top >= 32 && rc.top <= vh1 * 0.45 && rc.bottom > 0) follow.auto = true;
    } else if (rc.top < wr.top + 40 || rc.bottom > wr.bottom - 40){
      proState.scrollAt = Date.now();
      follow.progUntil = Date.now() + 950;
      first.scrollIntoView({ block: 'center', behavior: _scrollBehavior() });
    }
  }
}

/* ---------- 5. 渲染 ---------- */
/* 五线谱按「页」渲染：整首 300 多小节塞进一张 SVG，DOM 节点六七万，
   滚动和播放都会卡，而且 780px 固定宽度会把音符挤成一片。
   这里按小节切页、滚动到哪页排哪页，宽度跟着版面走。 */
var scorePages = [], scoreObserver = null, scoreWidth = 0;
var pageMeta = [];            // 每页的 {txt, map, lut} —— 点音符定位用
var editSel = null, editHist = [], editBusy = false;
var midiEditTimer = null;      /* v0.51.0：MIDI 键盘连续按键改音时合并重排，避免每个音都打一次 /api/rebuild */

/* 五线谱现在是钢琴大谱表：一条 ABC 里两条声部（V:1 高音 / V:2 低音），
   分页必须两条轨一起切。只切一条，第二轨的小节就会整体错位。
   整首 300 多小节塞进一张 SVG，DOM 节点六七万，滚动和播放都会卡。 */
function barsOf(text){
  var out = [];
  String(text || '').split('|').forEach(function(x){ x = x.trim(); if (x) out.push(x) });
  return out;
}

function splitAbcPages(abc, barsPerPage){
  var lines = abc.split(/\r?\n/), head = [], v1 = [], v2 = [], mode = 0, two = false;
  lines.forEach(function(ln){
    var t = ln.trim();
    if (!two && t === 'V:1'){ two = true; mode = 1; return }
    if (t === 'V:2'){ mode = 2; return }
    if (mode === 0) head.push(ln);
    else if (mode === 1) v1.push(ln);
    else v2.push(ln);
  });
  if (!two){                                  // 老格式（单声部）走原来的路
    head = []; mode = 0;
    lines.forEach(function(ln){
      if (mode === 0){ head.push(ln); if (/^K:/.test(ln)) mode = 1 }
      else v1.push(ln);
    });
  }
  var b1 = barsOf(v1.join(' ')), b2 = barsOf(v2.join(' '));
  if (!b1.length) return [{ abc: abc, txt: abc, map: { 1: [], 2: [] } }];
  var pages = [];
  var pageIdx = Math.ceil(b1.length / barsPerPage);
  for (var i = 0; i < b1.length; i += barsPerPage){
    // 第一页带完整曲名与速度；后面几页去掉 T:/Q:/C:，否则每页都重印一遍曲名
    var h = (i === 0) ? head.slice() : head.filter(function(ln){ return !/^[TQC]:/.test(ln) });
    var txt = h.join('\n');
    if (txt) txt += '\n';
    var map = { 1: [], 2: [] };
    var groups = [['V:1', b1, 1], ['V:2', b2, 2]];
    if (!b2.length) groups = [['V:1', b1, 1]];
    else if (!two) groups = [['V:1', b1, 1]];
    groups.forEach(function(g, gi){
      txt += g[0] + '\n';
      var arr = g[1].slice(i, i + barsPerPage);
      arr.forEach(function(bar, k){
        if (k) txt += ' | ';
        var s0 = txt.length;
        txt += bar;
        map[g[2]].push({ bar: i + k, s: s0, e: txt.length });
      });
      if (gi < groups.length - 1) txt += ' |\n';
      else txt += ' |';
    });
    pages.push({ abc: txt, txt: txt, map: map });
  }
  return pages;
}

function staffWidth(){
  var host = document.getElementById('staffView');
  var w = host ? host.clientWidth : 0;
  if (!w){ w = document.querySelector('#paper') ? document.querySelector('#paper').clientWidth - 40 : 900 }
  /* v0.68.5：手机不再把谱面硬撑到 520 宽再缩回去（那会把音符压成小蚂蚁），
     用真实可用宽度排版，音符能大一圈。 */
  var minW = (window.innerWidth <= 640) ? 280 : 520;
  return Math.max(minW, Math.min(1100, w - 16));
}

/* 点谱面：abcelem.startChar 是这一页 ABC 字符串里的字符位置。
   有了「声部 + 小节 + 该小节第几个 token」这三件事，就能查后端给的
   abcMap 拿到真正被点的那几个音符 —— 靠音高猜会撞上同小节里的同音反复。 */
function tokensBefore(text, from, to){
  var seg = String(text).slice(from, to), n = 0;
  var re = /!\[?[A-Za-z]+\]?!|\{[^}]*\}|"[^"]*"|\[[^\]]*\]|[A-Ga-gz][,']*/g, m;
  while ((m = re.exec(seg))){
    var t = m[0];
    if (t.charAt(0) === '!' || t.charAt(0) === '{' || t.charAt(0) === '"') continue;
    n++;
  }
  return n;
}

/* v0.79.0：五线谱和弦逐音点选。
   abcjs 把同一拍的和弦音头都包在 .abcjs-note 里，clickListener 只告诉我们「点了这一列」；
   ev.target 才是真正被点中的那个音头。按音头在该组里的顺序取 rec.n（后端按 midi 升序排，
   与 ABC 和弦音头顺序一致），点哪个音就编辑哪个音，而不是永远落到最低音。 */
function abcPitchNameToMidi(nm){
  if (!nm) return -1;
  var s = String(nm).trim(), acc = 0;
  while (s && (s.charAt(0) === '^' || s.charAt(0) === '_' || s.charAt(0) === '=')){
    if (s.charAt(0) === '^') acc += 1; else if (s.charAt(0) === '_') acc -= 1;
    s = s.slice(1);
  }
  var m = /^([A-Ga-g])([#b]?)([',]*)$/.exec(s);
  if (!m) return -1;
  var pc = { C:0, D:2, E:4, F:5, G:7, A:9, B:11 }[m[1].toUpperCase()];
  if (pc == null) return -1;
  if (m[2] === '#') acc += 1; else if (m[2] === 'b') acc -= 1;
  var oct = 4 + (m[3].match(/'/g) || []).length - (m[3].match(/,/g) || []).length;
  return (oct + 1) * 12 + pc + acc;
}

function clickedChordNoteIdx(abcelem, rec, ev){
  var ns = (rec && rec.n) ? rec.n : [];
  if (!ns.length) return -1;
  if (ns.length === 1) return ns[0];
  var t = ev && ev.target;
  var head = (t && t.closest) ? (t.closest('path.abcjs-notehead') || t.closest('.abcjs-notehead')) : null;
  if (!head && t && t.closest){
    var ng = t.closest('.abcjs-note');
    if (ng) head = ng.querySelector('path.abcjs-notehead');
  }
  if (head){
    /* 1) 同组音头 DOM 顺序 == rec.n 的 midi 升序（含加线/二度错位也是同一组） */
    var grp = head.closest('.abcjs-note') || head.parentNode;
    if (grp && grp.querySelectorAll){
      var hs = grp.querySelectorAll('path.abcjs-notehead');
      var k = Array.prototype.indexOf.call(hs, head);
      if (k >= 0 && k < ns.length) return ns[k];
    }
    /* 2) data-name 与 abcjs pitches 对名（和弦里出现同名不同八度时也能区分） */
    var nm = head.getAttribute('data-name') || '';
    var ps = (abcelem && abcelem.pitches) || [];
    for (var j = 0; j < ps.length && j < ns.length; j++){
      if (ps[j] && ps[j].name === nm) return ns[j];
    }
    /* 3) 音名 → MIDI，找最近的那个音（调号变音误差 ≤ 2 半音内才算） */
    var mm = abcPitchNameToMidi(nm);
    if (mm >= 0){
      var best = ns[0], bd = 1e9;
      ns.forEach(function(ix){
        var nn = state.notes[ix];
        if (!nn) return;
        var dd = Math.abs(nn.midi - mm);
        if (dd < bd){ bd = dd; best = ix }
      });
      if (bd <= 2) return best;
    }
  }
  return ns[0];
}

/* v0.80.0：五线谱单击标记只染被点中的那一个音头。
   abcjs 的 clickListener 会把它自己那一整列和弦（所有音头 + 附点）染成 selectionColor（默认纯红），
   所以在 paintPage 把 selectionColor 设成谱面墨色（不可见），再在这里按点击目标只给单个音头（及其附点）加类。 */
var _staffPickEls = [], _staffPickGroup = null, _staffPickRec = null, _staffPickAbc = null;
function clearStaffPick(){
  for (var i = 0; i < _staffPickEls.length; i++){
    try { _staffPickEls[i].classList.remove('ps-staff-pick') } catch (e) {}
  }
  _staffPickEls = [];
}
function _markStaffHead(head){
  if (!head) return;
  head.classList.add('ps-staff-pick');
  _staffPickEls.push(head);
  var prev = head.previousElementSibling;
  while (prev && prev.getAttribute && prev.getAttribute('data-name') === 'dots.dot'){
    prev.classList.add('ps-staff-pick');
    _staffPickEls.push(prev);
    prev = prev.previousElementSibling;
  }
}
function _staffPickLocate(ev){
  /* abcjs 把 mouseup 绑在整张 <svg> 上，ev.target 常常是 svg 而不是音头；
     先看 target，再用坐标 elementFromPoint，最后按点击位置找最近的音头。 */
  var t = ev && ev.target, node = null, under = null;
  var cx = (ev && isFinite(ev.clientX)) ? ev.clientX : ((ev && ev.changedTouches && ev.changedTouches[0]) ? ev.changedTouches[0].clientX : NaN);
  var cy = (ev && isFinite(ev.clientY)) ? ev.clientY : ((ev && ev.changedTouches && ev.changedTouches[0]) ? ev.changedTouches[0].clientY : NaN);
  if (t && t.closest) node = t.closest('path.abcjs-notehead') || t.closest('.abcjs-note');
  if (!node && isFinite(cx) && document.elementFromPoint){
    under = document.elementFromPoint(cx, cy);
    if (under && under.closest) node = under.closest('path.abcjs-notehead') || under.closest('.abcjs-note');
  }
  if (node){
    var g = node.closest('.abcjs-note') || (node.classList && node.classList.contains('abcjs-note') ? node : null);
    if (g) return { group: g, head: (node.matches && node.matches('path.abcjs-notehead')) ? node : null };
  }
  if (isFinite(cx) && document.querySelectorAll){
    var heads = document.querySelectorAll('#staffView path.abcjs-notehead'), best = null, bd = 1e9;
    for (var i = 0; i < heads.length; i++){
      var r = heads[i].getBoundingClientRect();
      if (!r.width && !r.height) continue;
      var dx = (cx - (r.left + r.width / 2)), dy = (cy - (r.top + r.height / 2));
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < bd){ bd = d; best = heads[i]; }
    }
    if (best && bd <= 26) return { group: best.closest('.abcjs-note'), head: best };
  }
  return null;
}
function _pickStaffHead(group, abcelem, rec, idx, clickedHead){
  if (clickedHead && (!group || group.contains(clickedHead))) return clickedHead;
  if (!group) return null;
  var heads = group.querySelectorAll('path.abcjs-notehead');
  if (!heads.length) return null;
  var ns = (rec && rec.n) ? rec.n : [], k = ns.indexOf(idx);
  if (k < 0) k = 0;
  var ps = (abcelem && abcelem.pitches) || [];
  if (ps[k] && ps[k].name){
    for (var i = 0; i < heads.length; i++) if (heads[i].getAttribute('data-name') === ps[k].name) return heads[i];
  }
  return heads[Math.min(k, heads.length - 1)] || null;
}
function paintStaffPick(ev, rec, idx, abcelem){
  clearStaffPick();
  var loc = _staffPickLocate(ev);
  if (!loc || !loc.group) return;
  _staffPickGroup = loc.group; _staffPickRec = rec || null; _staffPickAbc = abcelem || null;
  _markStaffHead(_pickStaffHead(loc.group, abcelem, rec, idx, loc.head));
}
function repaintStaffPickByCur(){
  if (!_staffPickGroup || !_staffPickRec) return;
  var head = _pickStaffHead(_staffPickGroup, _staffPickAbc, _staffPickRec, editCur, null);
  if (!head) return;
  clearStaffPick();
  _markStaffHead(head);
}
(function(){
  if (document._psStaffPickDocBound) return;
  document._psStaffPickDocBound = 1;
  document.addEventListener('pointerdown', function(ev){
    var t = ev.target;
    if (t && t.closest && (t.closest('.abcjs-note') || t.closest('#noteEdit') || t.closest('#neKbd'))) return;
    if (typeof clearStaffPick === 'function') clearStaffPick();
  }, true);
})();
function scoreClick(host, abcelem, ev){
  if (!state.abcMap || !state.abcMap.tokens) return;
  var c = abcelem && abcelem.startChar;
  if (typeof c !== 'number' || c < 0) return;
  var pg = host._pg;
  if (!pg) return;
  var v = 1, best = null;
  [1, 2].forEach(function(vv){
    (pg.map[vv] || []).forEach(function(seg){
      if (c >= seg.s && c < seg.e){ v = vv; best = seg }
    });
  });
  if (!best) return;
  /* 正在放的时候点谱面＝把播放头挪到这一小节继续放；没在放才是改谱 */
  if (synth.playing && follow.starts && follow.starts.length){
    seekPlaybackBar(best.bar);
    return;
  }
  var idx = tokensBefore(pg.txt, best.s, c);
  var rec = null;
  state.abcMap.tokens.forEach(function(e){
    if (e.v === v && e.b === best.bar && e.t === idx) rec = e;
  });
  if (!rec) return;
  editCur = clickedChordNoteIdx(abcelem, rec, ev);
  /* v0.29.0：Shift+点 = 把这一列音加入 / 移出多选；面板出现「批量」行 */
  if (ev && ev.shiftKey && editSel && editSel.idxs && editSel.idxs.length){
    var curSel = editSel.idxs.slice();
    var allIn = rec.n.length > 0 && rec.n.every(function(ix){ return curSel.indexOf(ix) >= 0 });
    if (allIn) curSel = curSel.filter(function(ix){ return rec.n.indexOf(ix) < 0 });
    else rec.n.forEach(function(ix){ if (curSel.indexOf(ix) < 0) curSel.push(ix) });
    if (!curSel.length){
      editSel = null;
      var de = document.getElementById('noteEdit');
      if (de) de.style.display = 'none';
      if (typeof syncUndoFab === 'function') syncUndoFab();
      return;
    }
    editSel = { idxs: curSel, v: v, bar: best.bar };
    editCur = (editCur >= 0 && curSel.indexOf(editCur) >= 0) ? editCur : rec.n[0];
    showNoteEditor(ev.clientX, ev.clientY);
    paintStaffPick(ev, rec, editCur, abcelem);
    return;
  }
  editSel = { idxs: rec.n.slice(), v: v, bar: best.bar };
  showNoteEditor(ev ? ev.clientX : 0, ev ? ev.clientY : 0);
  paintStaffPick(ev, rec, editCur, abcelem);
}

/* v0.38.0：abcjs 生成的 <svg width="520" height="310" style="transform:scale(1.02)"> 没有 viewBox，
   以前只靠 CSS max-width:100% 把「框」压小、里面的音符不跟着缩 —— 手机上五线谱右边整段被裁掉。
   这里把 scale 折进宽高并补上 viewBox，之后 max-width:100% 才是真的等比缩放（桌面上宽屏无影响）。 */
function fitAbcSvg(el){
  var svg = el && el.querySelector('svg');
  if (!svg || svg.getAttribute('viewBox')) return;
  var w = parseFloat(svg.getAttribute('width')) || 0;
  var h = parseFloat(svg.getAttribute('height')) || 0;
  if (!(w > 0) || !(h > 0)) return;
  var m = /scale\(\s*([\d.]+)/.exec(svg.getAttribute('style') || '');
  var sc = m ? parseFloat(m[1]) : 1;
  if (!(sc > 0)) sc = 1;
  svg.style.transform = '';
  svg.style.webkitTransform = '';
  svg.style.transformOrigin = '';
  var W = +(w * sc).toFixed(2), H = +(h * sc).toFixed(2);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('preserveAspectRatio', 'xMidYMin meet');
  /* abcjs 会按「缩放前的像素高」给外框写死 inline height（如 310px），viewBox 缩完只剩 196px，
     不放开就会每页底下空一大截 */
  el.style.height = 'auto';
  el.style.overflow = 'visible';
}

function paintPage(el){
  if (!el || el._done) return;
  el._done = true;
  try {
    var vis = ABCJS.renderAbc(el, el._abc, {
      scale: 1.02,
      staffwidth: staffWidth(),
      paddingtop: 8,
      paddingbottom: 8,
      paddingleft: 0,
      paddingright: 0,
      add_classes: true,
      /* v0.80.0：不让 abcjs 把整列和弦涂成纯红；单击单音红标由 paintStaffPick 只画被点的那一个音头 */
      selectionColor: '#1B1E26',
      clickListener: function(abcelem, tuneNumber, classes, analysis, drag, mouseEvent){
        scoreClick(el, abcelem, mouseEvent);
      }
    });
    fitAbcSvg(el);
    /* v0.68.5：占位用的 minHeight 200px 必须在排完后清掉，否则每页下面空一大截把谱面拉得很长 */
    el.style.minHeight = '';
    el._vis = (vis && vis[0]) || null;
    indexPageBars(el, el._vis);          /* 记下每小节的位置，播放时要用 */
  } catch(e){
    el._done = false;
    el.textContent = '这一页没排出来：' + (e.message || e);
  }
}

function renderScore(abc){
  var host = document.getElementById('staffView');
  if (!host) return;
  if (!window.ABCJS) throw new Error('排版库没加载上，检查一下网络');
  state.abc = abc;
  if (typeof clearStaffPick === 'function') clearStaffPick();
  _staffPickGroup = null; _staffPickRec = null; _staffPickAbc = null;
  if (scoreObserver){ scoreObserver.disconnect(); scoreObserver = null }
  host.innerHTML = '';
  // 大谱表一行占两条五线，横放 4 小节刚好；单声部的老谱面还是 8 小节
  // v0.68.5：手机屏窄，大谱表每页 2 小节、单声部 4 小节，音符不挤、读谱更清楚
  var mob = window.innerWidth <= 640;
  var per = /^V:2/m.test(abc) ? (mob ? 2 : 4) : (mob ? 4 : 8);
  pageMeta = splitAbcPages(abc, per);
  scoreWidth = staffWidth();

  pageMeta.forEach(function(pm){
    var d = document.createElement('div');
    d.className = 'score-page';
    d._abc = pm.abc;
    d._pg = pm;
    /* v0.68.5：手机每页只有 2 小节，全部立即排完；避免懒加载占位高度 200px 与真实高度不一致造成上下乱跳 */
    d.style.minHeight = mob ? '' : '200px';
    host.appendChild(d);
  });

  if (!('IntersectionObserver' in window) || mob){
    pageMeta.forEach(function(_p, i){ paintPage(host.children[i]) });
    if (typeof vkbRender === 'function'){ try { vkbRender() } catch(e){} }   /* v0.30.0：试听键盘按新谱音频域重画 */
    if (typeof practiceScoreChanged === 'function'){ try { practiceScoreChanged() } catch(e){} }   /* v0.45.0：换谱刷新最佳成绩 */
    if (typeof wfRender === 'function'){ try { wfRender() } catch(e){} }    /* v0.31.0：瀑布流回到静态预览 */
    return;
  }
  scoreObserver = new IntersectionObserver(function(list){
    list.forEach(function(en){
      if (en.isIntersecting) paintPage(en.target);
    });
  }, { rootMargin: '700px 0px' });
  for (var i = 0; i < host.children.length; i++) scoreObserver.observe(host.children[i]);
  paintPage(host.children[0]);
  if (typeof vkbRender === 'function'){ try { vkbRender() } catch(e){} }
  if (typeof practiceScoreChanged === 'function'){ try { practiceScoreChanged() } catch(e){} }   /* v0.45.0：换谱刷新最佳成绩 */
  if (typeof wfRender === 'function'){ try { wfRender() } catch(e){} }
}

/* ---------- 5.1 识谱跟播：放的时候谱面自己往前走 ----------
   思路和虫虫钢琴一样：播放头沿小节走，当前小节整块高亮，翻页时自动滚到那一页。
   高亮不画在谱面外面，而是往同一个 SVG 里插一个 <g>，坐标直接用谱面的用户单位，
   所以缩放、翻页、改谱重排都不需要重算屏幕坐标。 */
var follow = { on:false, raf:0, bar:-1, page:-1, ov:null, seq:[], starts:[], bars:0, dur:0, auto:true, progUntil:0 };

/* 每页渲染完记下小节几何：小节线 x + 系统上下沿。
   数据取自 abcjs 的排版结果（visualObj），不依赖它的 class 命名。 */
function indexPageBars(el, vis){
  var bars = [];
  if (vis && vis.lines){
    vis.lines.forEach(function(line){
      var xs = [], minX = 1e9;
      (line.staff || []).forEach(function(st){
        (st.voices || []).forEach(function(voice){
          (voice || []).forEach(function(ne){
            var ab = ne && ne.abselem;
            if (!ab) return;
            if (ne.el_type === 'bar' && ab.x != null) xs.push(ab.x);
            if (ab.x != null && ab.x < minX && ne.el_type !== 'bar') minX = ab.x;
          });
        });
      });
      xs.sort(function(a, b){ return a - b });
      var uniq = [];
      xs.forEach(function(x){ if (!uniq.length || Math.abs(x - uniq[uniq.length - 1]) > 0.6) uniq.push(x) });
      /* abcjs 不把行首那根起始小节线算进 voices，第一小节会缺左边界，
         用这一行最左边的元素（谱号/拍号）当起点补上 */
      if (uniq.length && minX < uniq[0] - 1 && isFinite(minX) && minX >= 0) uniq.unshift(minX);
      for (var i = 0; i + 1 < uniq.length; i++) bars.push({ x0: uniq[i], x1: uniq[i + 1] });
    });
  }
  var need = (el._pg && el._pg.map && el._pg.map[1]) ? el._pg.map[1].length : 0;
  if (need && bars.length > need) bars = bars.slice(0, need);
  while (need && bars.length && bars.length < need){
    var w = bars[0].x1 - bars[0].x0;
    bars.unshift({ x0: Math.max(0, bars[0].x0 - w), x1: bars[0].x0 });
  }
  el._bars = bars;
  el._band = null;
}

/* 谱表的上下沿：从谱线路径的坐标里取（abcjs 的 abselem 给的是音级偏移，不是像素）。
   符干、符头那些路径有自己的坐标，会被 class 过滤掉。 */
function pageBand(el){
  if (el._band) return el._band;
  var svg = el.querySelector('svg');
  if (!svg) return null;
  var ys = [];
  [].slice.call(svg.querySelectorAll('g.abcjs-staff path, g.abcjs-staff-top path')).forEach(function(p){
    var c = p.getAttribute('class') || '';
    if (c && c.indexOf('abcjs-top-line') < 0) return;
    var nums = (p.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g) || [];
    for (var i = 1; i < nums.length; i += 2) ys.push(parseFloat(nums[i]));
  });
  if (!ys.length) return null;
  var mn = Math.min.apply(null, ys), mx = Math.max.apply(null, ys);
  el._band = { y: mn - 8, h: Math.max(24, (mx - mn) + 16) };
  return el._band;
}

/* 第几小节 → 第几页 + 该页内第几个几何矩形。
   页是顺序切的，所以全局小节号就是累计序号。 */
function followLayout(){
  var seq = [];
  pageMeta.forEach(function(pm, pi){
    var n = (pm.map[1] || []).length;
    for (var k = 0; k < n; k++) seq.push({ page: pi, local: k });
  });
  follow.seq = seq;
  return seq;
}

/* 时间轴：每小节起始秒。tempos 是后端逐小节实测 BPM，
   所以 speed=1 时这条时间轴跟原曲演奏的时长、伸缩是一致的。 */
function followTimeline(tm, bars){
  var st = [], i;
  for (i = 0; i <= bars; i++) st.push(tm.tOf(i * tm.barLen));
  follow.starts = st;
  follow.bars = bars;
  follow.dur = st[bars] || 0;
  return st;
}

function followBarAt(t){
  var st = follow.starts, lo = 0, hi = st.length - 1;
  if (!st.length) return -1;
  if (t <= st[0]) return 0;
  while (lo < hi - 1){
    var mid = (lo + hi) >> 1;
    if (st[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

/* v0.32.0：跟播翻页的「莫名卡一下」——followPaint 遇到还没排的页会现场调 ABCJS.renderAbc 同步重排
   （几十到上百毫秒），正好卡在翻页 / 自动滚动那一帧。开播时先把起播小节往后的接下来 3 页
   分片（每片隔 60ms，不抢首帧）提前排好，翻页时只挪覆盖层不再重排。
   'pro' 五线谱视图另有 proPreRender 预排，这里不管。 */
var followWarm = { token: 0 };
function followWarmPages(fromBar){
  if (state.view === 'pro' || !follow.seq || !follow.seq.length) return;
  var host = document.getElementById('staffView');
  if (!host) return;
  var tok = ++followWarm.token;
  var pages = [], last = -1, b0 = Math.max(0, fromBar || 0);
  for (var b = b0; b < follow.seq.length && pages.length < 3; b++){
    var pg = follow.seq[b].page;
    if (pg !== last){ pages.push(pg); last = pg }
  }
  var i = 0;
  function step(){
    if (tok !== followWarm.token || i >= pages.length) return;
    var el = host.children[pages[i++]];
    try { if (el && !el._done) paintPage(el) } catch(e){}
    setTimeout(step, 60);
  }
  setTimeout(step, 60);
}

function ensureOverlay(el){
  var svg = el.querySelector('svg');
  if (!svg) return null;
  if (el._ov && el._ovSvg === svg) return el._ov;
  var NS = 'http://www.w3.org/2000/svg';
  var g = svg.ownerDocument.createElementNS(NS, 'g');
  g.setAttribute('class', 'ps-follow');
  var rect = svg.ownerDocument.createElementNS(NS, 'rect');
  rect.setAttribute('rx', '5');
  /* 样式写在元素上，不靠外部 CSS —— 导出的 SVG 和打印里也看得见 */
  rect.setAttribute('fill', '#6FE3C426');
  rect.setAttribute('stroke', '#6FE3C48C');
  rect.setAttribute('stroke-width', '1');
  var line = svg.ownerDocument.createElementNS(NS, 'line');
  line.setAttribute('stroke', '#6FE3C4');
  line.setAttribute('stroke-width', '2');
  line.setAttribute('stroke-linecap', 'round');
  g.appendChild(rect); g.appendChild(line);
  svg.appendChild(g);
  el._ov = { g: g, rect: rect, line: line };
  el._ovSvg = svg;
  return el._ov;
}

function hideOverlay(el){
  if (!el) return;
  if (el._ov){ try { el._ov.g.parentNode.removeChild(el._ov.g) } catch(e){} }
  el._ov = null; el._ovSvg = null;
}

/* 画当前位置：bar = 全局小节号，frac = 该小节内进度 0–1
   v0.54.0：rect / 线的纵向坐标只在小节或页面变化时写；播放头 x 按 0.01px 去重，
   每帧不再触发布局读取（innerHeight 延后到真正需要时取）。 */
function followPaint(bar, frac){
  var seq = follow.seq, host = document.getElementById('staffView');
  if (!host || bar < 0 || bar >= seq.length) return;
  var where = seq[bar], el = host.children[where.page];
  if (!el) return;
  if (!el._done) paintPage(el);                       /* 还没渲染的页先排出来 */
  if (!el._bars || !el._bars.length) return;
  var b = el._bars[Math.min(el._bars.length - 1, where.local)];
  if (!b) return;
  var band = pageBand(el) || { y: 0, h: 40 };
  /* v0.33.3：用户自己滚走过（去底下看瀑布流 / 试听键盘）就暂停自动翻页滚动；
     等这页被用户滚回窗口上半部（页顶在 32px~45% 视口之间）再恢复自动跟滚 */
  if (!follow.auto){
    var vh0 = window.innerHeight || 800;
    var r0 = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r0 && r0.top >= 32 && r0.top <= vh0 * 0.45 && r0.bottom > 160) follow.auto = true;
  }

  if (follow.page !== where.page){
    if (follow.page >= 0 && host.children[follow.page] && host.children[follow.page] !== el){
      hideOverlay(host.children[follow.page]);
    }
    follow.page = where.page;
    var vh = window.innerHeight || 800;
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (follow.auto && r && (r.top < 60 || r.bottom > vh - 40)){
      follow.progUntil = Date.now() + 950;            /* 这 0.95 s 内的 scroll 事件是程序滚出来的，不算用户滚动 */
      try { el.scrollIntoView({ block: 'center', behavior: _scrollBehavior() }) } catch(e){ try { el.scrollIntoView() } catch(e2){} }
    }
  }
  var ov = ensureOverlay(el);
  if (!ov) return;
  var barKey = where.page + ':' + where.local;
  if (ov._barKey !== barKey){
    ov.rect.setAttribute('x', b.x0);
    ov.rect.setAttribute('y', band.y);
    ov.rect.setAttribute('width', Math.max(4, b.x1 - b.x0));
    ov.rect.setAttribute('height', band.h);
    ov.line.setAttribute('y1', band.y + 2);
    ov.line.setAttribute('y2', band.y + band.h - 2);
    ov._barKey = barKey;
    ov._x = null;
  }
  var x = b.x0 + (b.x1 - b.x0) * Math.max(0, Math.min(1, frac));
  var x2 = Math.round(x * 100) / 100;
  if (ov._x !== x2){
    ov.line.setAttribute('x1', x2); ov.line.setAttribute('x2', x2);
    ov._x = x2;
  }
  follow.bar = bar;
}

function fmtClock(s){
  s = Math.max(0, s || 0);
  var m = Math.floor(s / 60), r = Math.floor(s % 60);
  return m + ':' + (r < 10 ? '0' : '') + r;
}

var _playPosSig = '';
function setPlayPos(bar, t){
  var e = document.getElementById('playPos');
  if (!e) return;
  if (!follow.bars){
    if (_playPosSig !== ''){ _playPosSig = ''; e.textContent = '' }
    setSeekUI(t);
    return;
  }
  /* v0.54.0：小节 / 秒数没变就不写 textContent（播放中每秒只更新一次，不是每帧） */
  var sig = bar + '|' + fmtClock(t) + '|' + follow.bars + '|' + follow.dur;
  if (sig !== _playPosSig){
    _playPosSig = sig;
    e.textContent = '第 ' + Math.min(follow.bars, Math.max(1, bar + 1)) + '/' + follow.bars + ' 小节 · '
                  + fmtClock(t) + ' / ' + fmtClock(follow.dur);
  }
  setSeekUI(t);
}

/* 进度条：跟播放头同步；用户正在拖的时候不抢（松手 change 才跳）
   v0.54.0：按 1‰ 去重写 value 和 --p，避免每帧无意义改样式 */
var seekUI = { drag: false };
function setSeekUI(t){
  var sk = document.getElementById('playSeek');
  if (!sk || seekUI.drag) return;
  var dur = follow.dur || 0;
  var f = dur > 0 ? Math.max(0, Math.min(1, (t || 0) / dur)) : 0;
  var q = Math.round(f * 1000);
  var qv = String(q);
  if (sk.value !== qv) sk.value = qv;
  var pct = (f * 100).toFixed(1) + '%';
  if (sk._p !== pct){
    sk._p = pct;
    try { sk.style.setProperty('--p', pct) } catch(e){}
  }
}

function followStop(){
  follow.on = false;
  if (follow.raf){ cancelAnimationFrame(follow.raf); follow.raf = 0 }
  var host = document.getElementById('staffView');
  if (host){
    for (var i = 0; i < host.children.length; i++) hideOverlay(host.children[i]);
  }
  follow.bar = -1; follow.page = -1;
  proClear();
  setPlayPos(0, 0);
}

/* v0.33.3：跟播自动翻页滚动不再和用户抢滚动条——用户一旦自己滚（滚轮 / 触摸 / 翻页键 / 拖滚动条），
   就暂停自动滚动（follow.auto=false）；用户把当前跟播页滚回视野上半部后，followPaint 自动恢复。
   这样在底下看瀑布流 / 试听键盘时，曲子翻页不会再把人强行拽回谱面。
   程序调用 scrollIntoView 后的 0.95 s 内（follow.progUntil）的 scroll 事件不算用户滚动。 */
function followUserScroll(){ follow.auto = false; }
(function(){
  if (typeof window === 'undefined' || window._followScrollBound) return;
  window._followScrollBound = true;
  window.addEventListener('wheel', followUserScroll, { passive: true });
  window.addEventListener('touchmove', followUserScroll, { passive: true });
  window.addEventListener('keydown', function(e){
    var k = e.keyCode || e.which || 0;
    if (k === 32 || (k >= 33 && k <= 40)) followUserScroll();
  });
  window.addEventListener('scroll', function(){
    if (Date.now() > follow.progUntil) followUserScroll();
  }, { passive: true });
})();

/* 启动跟播。t0 是音频时间基准，base 是本次从第几秒起播（点谱跳转用） */
function followStart(ctx, t0, base){
  followStop();
  follow.on = true;
  var raf = window.requestAnimationFrame || function(f){ return setTimeout(f, 16) };
  var caf = window.cancelAnimationFrame || clearTimeout;
  follow.caf = caf;
  /* v0.68.3：手机端画面（谱面跟播 / 亮键 / 瀑布流 / 高亮）隔帧更新（60Hz → 30fps，120Hz → 60fps），
     把主线程让给 Web Audio 调度和滚动；跟弹判定的 practiceTick 仍每帧走，不影响漏音 / 等音判定。 */
  var mobileVis = _isMobileRuntime(), frameNo = 0;
  function tick(){
    if (!follow.on || !synth.playing) return;
    var t = base + Math.max(0, ctx.currentTime - t0);
    if (t < 0) t = 0;
    var drawVis = !mobileVis || ((frameNo++ & 1) === 0);
    if (drawVis){
      var bar = followBarAt(t);
      var st = follow.starts;
      var frac = 0;
      if (bar >= 0 && st[bar + 1] > st[bar]) frac = (t - st[bar]) / (st[bar + 1] - st[bar]);
      followPaint(bar, frac);
      setPlayPos(bar, t);
      proHighlight(t);
      if (typeof pianoTick === 'function') pianoTick(ctx.currentTime - t0);   /* v0.30.0：试听键盘亮键 */
      if (typeof wfTick === 'function') wfTick(ctx.currentTime - t0);         /* v0.31.0：瀑布流下落音符 */
    }
    if (typeof practiceTick === 'function') practiceTick(ctx.currentTime - t0);   /* v0.44.0：跟弹漏音 / 统计 */
    if (typeof practice !== 'undefined' && practice && practice.waiting){
      follow.raf = 0;   /* v0.53.0：等音模式冻住时钟，先停掉跟播 rAF，弹对后 practiceWaitDone() 重新 followStart */
      return;
    }
    follow.raf = raf(tick);
  }
  tick();
}

/* ---------- 5.5 在线改谱（v0.26.0 专业改谱面板） ----------
   点五线谱上的音符 → 浮层面板：
   · 屏幕钢琴键（2 个八度，可左右翻八度）直接点键精准改音高；♭−1 / ♯+1 / ±8ve 快调
   · 时值格子 全 / 二分 / 四分 / 八分 / 十六 / 三十二 + 附点（按当前网格换算成 dur）
   · 和弦可逐音点选编辑 / ＋加音 / 删单个音；单音直接删
   · 拍号、调号（1=X）手改
   · 改完面板不关，可以连续调；撤销 / 重做（快照含 notes / 拍号 / 调号） */
var PC_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
var FLAT_NAMES = ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'];
/* value 必须是 ASCII 调名（和 state.keyName / ABC 头部 / 后端 fifths_of 一致），界面显示把 b 换成 ♭ */
var KEY_OPTS = [['C',0],['G',1],['D',2],['A',3],['E',4],['B',5],['F#',6],['F',-1],['Bb',-2],['Eb',-3],['Ab',-4],['Db',-5]];
var DUR_FACTORS = [['全',4],['二分',2],['四分',1],['八分',0.5],['十六',0.25],['三二',0.125]];
var DUR_NAMES = { '4':'全音符', '6':'附点全音符', '2':'二分音符', '3':'附点二分音符', '1':'四分音符',
  '1.5':'附点四分音符', '0.5':'八分音符', '0.75':'附点八分音符', '0.25':'十六分音符',
  '0.375':'附点十六分音符', '0.125':'三十二分音符', '0.1875':'附点三十二分音符' };
var editCur = -1, editRedo = [], kbdLo = 48;     // 和弦里正在编辑的那个音的索引 / 重做栈 / 小键盘 24 键窗口最左键 midi（A0–C8 内）
var KBD_SPAN = 24;                               // v0.80.0：小键盘窗口覆盖 24 个半音（范围内逐键布局，不再按固定 C 起始）
var editAddMode = false;                         // v0.79.0：加音模式（在键盘/MIDI 上按哪个音，就在当前拍加哪个单音）
var nePinned = null, neDrag = null;              // v0.79.0：改谱面板被用户拖动后的固定位置
var editClip = null;                             // v0.29.0 复制的小节：{ notes:[相对小节起点的音], barLen, fromBar }
function editClampMidi(m){ return Math.max(21, Math.min(108, Math.round(m))) }
function fitKbdLoFor(m){
  /* v0.80.0：真实钢琴 A0(21)–C8(108)，24 键窗口起点可落在 21..85；当前音尽量放在窗口中间偏左，边界自动贴边 */
  m = editClampMidi(m);
  return Math.max(21, Math.min(108 - KBD_SPAN + 1, m - 12));
}
function kbdLoClamp(lo){ return Math.max(21, Math.min(108 - KBD_SPAN + 1, Math.round(lo == null ? 48 : lo))) }

/* 一小节几格（4/4 = beats*4/unit*gsub = 16）；和后端 build_abc / jianpu 的 bar_len 同口径 */
function barLenUnits(){
  var ts = state.timeSig || { beats: 4, unit: 4 };
  return Math.max(4, Math.round((ts.beats || 4) * 4 / (ts.unit || 4) * gsub()));
}
function cloneNote(n){
  var o = {};
  for (var k in n){ if (k !== '_h') o[k] = n[k] }
  return o;
}
function selStarts(){
  var xs = selIdxs(), seen = {}, out = [];
  xs.forEach(function(i){
    var st = state.notes[i].start;
    if (!seen[st]){ seen[st] = 1; out.push(st) }
  });
  return out;
}
function isMultiSel(){ return selStarts().length > 1 }
function selBarOr0(){
  var xs = selIdxs();
  if (xs.length) return Math.floor(state.notes[xs[0]].start / barLenUnits());
  return (editSel && editSel.bar != null) ? editSel.bar : 0;
}

function noteName(midi){
  var arr = ((state.keyFifths || 0) < 0) ? FLAT_NAMES : PC_NAMES;
  return arr[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}
function durLabel(du){
  var q = Math.round(du / Math.max(1, gsub()) * 10000) / 10000;
  var k = String(q);
  return DUR_NAMES[k] || (k + ' 拍');
}

/* 当前选中的音符索引（升序 = 低音在下、高音在上，与谱面一致） */
function selIdxs(){
  if (!editSel || !editSel.idxs) return [];
  return editSel.idxs.filter(function(i){ return i >= 0 && i < state.notes.length })
                     .sort(function(a, b){ return (state.notes[a].midi - state.notes[b].midi) || (a - b) });
}
function selIdx(){
  var xs = selIdxs();
  if (!xs.length) return -1;
  if (xs.indexOf(editCur) < 0) editCur = xs[0];   /* 记的是音符索引：改完音高和弦里排序变了也不漂 */
  return editCur;
}

function ensureEditor(){
  var d = document.getElementById('noteEdit');
  if (d) return d;
  d = document.createElement('div');
  d.id = 'noteEdit';
  d.className = 'note-edit';
  var durHtml = '';
  DUR_FACTORS.forEach(function(p){ durHtml += '<button data-op="dur:' + p[1] + '" title="' + p[0] + '音符">' + p[0] + '</button>' });
  var keyHtml = '<option value="">—</option>';
  KEY_OPTS.forEach(function(p){ keyHtml += '<option value="' + p[0] + '|' + p[1] + '">1=' + p[0].replace('b', '♭') + '</option>' });
  d.innerHTML =
    '<div class="ne-hd" title="按住标题栏拖动面板"><b id="nePitch">—</b><span id="neWhere"></span><span class="ne-grip" aria-hidden="true">⠿</span></div>' +
    '<div id="neChord" class="ne-chord"></div>' +
    '<div class="ne-kbd" id="neKbd"></div>' +
    '<div class="ne-kbdnav">' +
      '<button data-op="kbd-" title="键盘左移一个八度">‹ 八度</button>' +
      '<span id="neKbdLbl">A0 – C8</span>' +
      '<button data-op="kbd+" title="键盘右移一个八度">八度 ›</button>' +
      '<button data-op="kbd0" title="把键盘窗口移回当前选中的音">定位当前音</button>' +
    '</div>' +
    '<div class="ne-row ne-midi" id="neMidiRow">' +
      '<span class="ne-lb">MIDI 键盘</span>' +
      '<span id="neMidiNow" class="ne-now">未连接</span>' +
      '<label class="ne-midi-adv" title="用 MIDI 键盘改完当前音后自动选中下一个音（仅单音选中时生效；连续扫键停手 150ms 后只跳一次；按已正确的音高也会确认并跳）"><input type="checkbox" id="neMidiAdv"><span>下一音</span></label>' +
      '<button data-op="midi" id="neMidiBtn" title="连接 USB / 蓝牙 MIDI 键盘（Web MIDI）：连接后直接按琴键即可把当前选中的音改成该音高">连接</button>' +
    '</div>' +
    '<div class="ne-row">' +
      '<button data-op="down" title="降半音 ♭">♭ −1</button>' +
      '<button data-op="up" title="升半音 ♯">♯ +1</button>' +
      '<button data-op="oct-" title="降八度">−8ve</button>' +
      '<button data-op="oct+" title="升八度">+8ve</button>' +
    '</div>' +
    '<div class="ne-row ne-durs">' + durHtml + '<button data-op="dot" title="附点：时值 ×1.5">附点</button></div>' +
    '<div class="ne-row ne-hand"><span class="ne-lb">手别</span>' +
      '<button data-op="hand:2" title="当前音强制分给左手（手动锁定，自动分谱不再改它）">左</button>' +
      '<button data-op="hand:0" title="取消手动锁定，恢复自动分左右手">自动</button>' +
      '<button data-op="hand:1" title="当前音强制分给右手（手动锁定，自动分谱不再改它）">右</button>' +
      '<span id="neHandNow" class="ne-now"></span>' +
    '</div>' +
    '<div class="ne-row ne-batch" id="neBatch" style="display:none">' +
      '<span class="ne-lb">批量</span>' +
      '<button data-op="batch:down" title="所有选中音降半音">♭−1</button>' +
      '<button data-op="batch:up" title="所有选中音升半音">♯+1</button>' +
      '<button data-op="batch:oct-" title="所有选中音降八度">−8ve</button>' +
      '<button data-op="batch:oct+" title="所有选中音升八度">+8ve</button>' +
      '<button data-op="batch:dur2" title="所有选中音时值 ×2">×2</button>' +
      '<button data-op="batch:durHalf" title="所有选中音时值 ÷2">÷2</button>' +
      '<button data-op="batch:hand2" title="所有选中音强制给左手">全左</button>' +
      '<button data-op="batch:hand0" title="所有选中音恢复自动">全自动</button>' +
      '<button data-op="batch:hand1" title="所有选中音强制给右手">全右</button>' +
    '</div>' +
    '<div class="ne-row ne-barops">' +
      '<button data-op="ins" title="在当前音后面插入一个单音（有休止就填进休止、没有就整体顺延）；插入后可直接点琴键改音高">＋插单音</button>' +
      '<button data-op="rest" title="在当前音后面插入等长休止，后面的音顺延">＋休止</button>' +
      '<button data-op="copy" title="复制当前小节的所有音">复制小节</button>' +
      '<button data-op="paste" title="用剪贴板替换当前小节（原有音会被覆盖）">粘贴</button>' +
      '<button data-op="pasteNext" title="用剪贴板替换下一小节（原有音会被覆盖）">贴下节</button>' +
    '</div>' +
    '<div class="ne-row">' +
      '<button data-op="undo" title="撤回上一步改谱">撤销</button>' +
      '<button data-op="redo" title="重做">重做</button>' +
      '<button data-op="del" class="ne-del" title="删掉选中的音（多选时删全部选中）">删除</button>' +
      '<button data-op="close">关闭</button>' +
    '</div>' +
    '<div class="ne-row ne-ts"><span class="ne-lb">拍号</span>' +
      '<button data-op="ts-2/4">2/4</button><button data-op="ts-3/4">3/4</button>' +
      '<button data-op="ts-4/4">4/4</button><button data-op="ts-6/8">6/8</button></div>' +
    '<div class="ne-row ne-ts"><span class="ne-lb">调号</span><select id="neKey">' + keyHtml + '</select></div>' +
    '<div class="ne-hint">点琴键或按 MIDI 键盘 = 改当前音高 · 点时值格子改时值 · 「＋加音」后在琴键上点要加的音 = 加一个单音 · 「＋插单音」= 在下一拍插入单音 · 拖动标题栏可移动面板 · Shift+点谱面可多选 · Ctrl+Z 撤销</div>';
  d.addEventListener('click', function(ev){
    var t = ev.target;
    var b = t.closest ? t.closest('button') : null;
    if (b && d.contains(b)){ doEdit(b.getAttribute('data-op')); return }
    var k = t.closest ? t.closest('.ne-key') : null;
    if (k && d.contains(k)) doEdit('pitch:' + k.getAttribute('data-m'));
  });
  d.addEventListener('change', function(ev){
    var s = ev.target;
    if (s && s.id === 'neKey' && s.value){
      var p = s.value.split('|');
      doEdit('key:' + p[0] + '|' + p[1]);
    }
  });
  /* v0.79.0：按住标题栏拖动改谱面板（鼠标 / 触屏通用），别挡住要改的音符 */
  var hd = d.querySelector('.ne-hd');
  if (hd){
    hd.addEventListener('pointerdown', function(ev){
      if (ev.button != null && ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest('button,select,input')) return;
      var r = d.getBoundingClientRect();
      neDrag = { id: ev.pointerId, dx: ev.clientX - r.left, dy: ev.clientY - r.top, w: r.width, h: r.height };
      d.classList.add('ne-dragging');
      try { hd.setPointerCapture(ev.pointerId) } catch(e0){}
      ev.preventDefault();
    });
    hd.addEventListener('pointermove', function(ev){
      if (!neDrag || neDrag.id !== ev.pointerId) return;
      var maxL = Math.max(8, window.innerWidth - neDrag.w - 8);
      var left = Math.min(Math.max(8, ev.clientX - neDrag.dx), maxL);
      var top = Math.min(Math.max(8, ev.clientY - neDrag.dy), Math.max(8, window.innerHeight - 46));
      nePinned = { left: Math.round(left), top: Math.round(top) };
      d.style.left = nePinned.left + 'px';
      d.style.top = nePinned.top + 'px';
      ev.preventDefault();
    });
    var endDrag = function(ev){
      if (!neDrag || (ev && ev.pointerId != null && neDrag.id !== ev.pointerId)) return;
      neDrag = null;
      d.classList.remove('ne-dragging');
    };
    hd.addEventListener('pointerup', endDrag);
    hd.addEventListener('pointercancel', endDrag);
    hd.addEventListener('lostpointercapture', endDrag);
  }
  document.body.appendChild(d);
  return d;
}

function drawKbd(){
  var box = document.getElementById('neKbd');
  if (!box) return;
  /* v0.80.0：真实钢琴布局 —— 24 个连续半音（A0–C8 内），按绝对音高判断黑白键；
     白键顺序排布，黑键挂在「前一个白键」右侧（每八度 2+3 分组），不再用错误的 PW=[0,1,2,3,4]。 */
  kbdLo = kbdLoClamp(kbdLo);
  var WHITE_PC = { 0:1, 2:1, 4:1, 5:1, 7:1, 9:1, 11:1 };
  var ws = [], wi = {}, i, m;
  for (i = 0; i < KBD_SPAN; i++){
    m = kbdLo + i;
    if (WHITE_PC[((m % 12) + 12) % 12]){ wi[m] = ws.length; ws.push(m) }
  }
  var w = 100 / Math.max(1, ws.length), html = '';
  for (i = 0; i < ws.length; i++){
    m = ws[i];
    var pcW = ((m % 12) + 12) % 12;
    html += '<div class="ne-key wk" data-m="' + m + '" style="left:' + (i * w).toFixed(3) +
            '%;width:' + w.toFixed(3) + '%">' +
            (pcW === 0 ? '<span class="ne-klab">C' + (Math.floor(m / 12) - 1) + '</span>' : '') + '</div>';
  }
  for (i = 0; i < KBD_SPAN; i++){
    m = kbdLo + i;
    var pcB = ((m % 12) + 12) % 12;
    if (WHITE_PC[pcB]) continue;
    var prevW = wi[m - 1];
    if (prevW == null) continue;   /* 理论不会发生：黑键左侧必有白键 */
    var lf = (prevW + 1) * w - w * 0.32;
    html += '<div class="ne-key bk" data-m="' + m + '" style="left:' + lf.toFixed(3) +
            '%;width:' + (w * 0.64).toFixed(3) + '%"></div>';
  }
  box.innerHTML = html;
  if (typeof midi !== 'undefined' && midi) midi._paint = null;   /* v0.58.0：小键盘 DOM 重建，高亮缓存失效 */
  var lbl = document.getElementById('neKbdLbl');
  if (lbl) lbl.textContent = midiName(kbdLo) + ' – ' + midiName(kbdLo + KBD_SPAN - 1) + '（A0–C8 内）';
  paintKbd();
}

function paintKbd(){
  var box = document.getElementById('neKbd');
  if (!box) return;
  var xs = selIdxs();
  var ci = selIdx();
  var cur = ci >= 0 ? state.notes[ci] : null;
  var chordMidis = xs.map(function(ix){ return state.notes[ix].midi });
  Array.prototype.forEach.call(box.querySelectorAll('.ne-key'), function(el){
    var m = +el.getAttribute('data-m');
    el.classList.toggle('on', !!cur && cur.midi === m);
    el.classList.toggle('ton', !!cur && cur.midi !== m && chordMidis.indexOf(m) >= 0);
  });
  if (typeof midiPaintHeld === 'function') midiPaintHeld();
}

function refreshEditor(){
  var d = document.getElementById('noteEdit');
  if (!d) return;
  var xs = selIdxs();
  if (!xs.length){
    if (typeof clearStaffPick === 'function') clearStaffPick();
    d.style.display = 'none'; d.classList.remove('ne-addmode'); editAddMode = false;
    if (typeof paintJpSel === 'function') paintJpSel();
    if (typeof syncUndoFab === 'function') syncUndoFab();
    return;
  }
  var i = selIdx(), n = state.notes[i];
  if (!n) return;
  /* v0.79.0：无论点谱面、点和弦 chip 还是 MIDI 改音，键盘都必须跟着当前音所在的八度走 */
  if (n.midi < kbdLo || n.midi > kbdLo + 23) kbdLo = fitKbdLoFor(n.midi);
  if (typeof paintJpSel === 'function') paintJpSel();   /* v0.36.0：简谱选中高亮跟着面板刷新 */
  var multi = isMultiSel();
  var hsNow = splitHands(state.notes, state.handSpan || 12);
  var handNow = hsNow[i] || 1;
  var fh = parseInt(n.fixHand, 10) || 0;
  if (fh !== 1 && fh !== 2) fh = 0;
  document.getElementById('nePitch').textContent = multi ? ('已选 ' + xs.length + ' 个音') : noteName(n.midi);
  document.getElementById('neWhere').textContent = multi
    ? ('第 ' + ((editSel.bar != null ? editSel.bar : 0) + 1) + ' 小节 · ' + selStarts().length + ' 处多选 · 批量操作')
    : ('第 ' + ((editSel.bar != null ? editSel.bar : 0) + 1) + ' 小节 · ' +
       (handNow === 1 ? '右手' : '左手') + (fh ? '（手改）' : '') + ' · ' + durLabel(n.dur));
  /* 和弦条：多音时列出每个音可点选，单音时只留「＋加音」 */
  var ch = document.getElementById('neChord');
  var h = '<span class="ne-lb">' + (xs.length > 1 ? (multi ? '选中' : '和弦') : '音') + '</span>';
  if (xs.length > 1){
    var chipXs = (multi && xs.length > 12) ? xs.slice(0, 12) : xs;
    chipXs.forEach(function(ix){
      h += '<button data-op="chip:' + ix + '" title="点这只编辑这个音"' +
           (ix === i ? ' class="on"' : '') + '>' + noteName(state.notes[ix].midi) + '</button>';
    });
    if (chipXs.length < xs.length) h += '<span class="ne-more">…共 ' + xs.length + ' 个音</span>';
  }
  h += '<button data-op="add" title="点这里，再点下方琴键（或按 MIDI 键）把那个音加到这一拍；不会强制 +12 半音"' +
       (editAddMode ? ' class="on"' : '') + '>' + (editAddMode ? '点琴键加音…' : '＋加音') + '</button>';
  ch.innerHTML = h;
  d.classList.toggle('ne-addmode', editAddMode);
  /* 手别按钮：当前音手动锁定状态（0 = 自动） */
  Array.prototype.forEach.call(d.querySelectorAll('.ne-hand [data-op^="hand:"]'), function(b){
    var hv = parseInt(b.getAttribute('data-op').slice(5), 10) || 0;
    b.classList.toggle('on', hv === fh);
  });
  var hn = document.getElementById('neHandNow');
  if (hn) hn.textContent = fh ? ('手动 · ' + (fh === 1 ? '右' : '左')) : ('自动 → ' + (handNow === 1 ? '右' : '左'));
  /* 多选（跨时刻）才显示批量操作行 */
  var nb = document.getElementById('neBatch');
  if (nb) nb.style.display = multi ? '' : 'none';
  var bpaste = d.querySelector('[data-op="paste"]'), bpasteN = d.querySelector('[data-op="pasteNext"]');
  if (bpaste) bpaste.disabled = !editClip;
  if (bpasteN) bpasteN.disabled = !editClip;
  /* 时值格子高亮 */
  var q = Math.round(n.dur / Math.max(1, gsub()) * 10000) / 10000;
  Array.prototype.forEach.call(d.querySelectorAll('[data-op^="dur:"]'), function(b){
    var f = parseFloat(b.getAttribute('data-op').slice(4));
    b.classList.toggle('on', Math.abs(q - f) < 1e-6);
  });
  var dotOn = DUR_FACTORS.some(function(p){ return Math.abs(q - p[1] * 1.5) < 1e-6 });
  var bdot = d.querySelector('[data-op="dot"]');
  if (bdot) bdot.classList.toggle('on', dotOn);
  /* 拍号高亮 */
  var ts = state.timeSig || { beats: 4, unit: 4 };
  Array.prototype.forEach.call(d.querySelectorAll('[data-op^="ts-"]'), function(b){
    b.classList.toggle('on', b.getAttribute('data-op') === 'ts-' + ts.beats + '/' + ts.unit);
  });
  /* 调号下拉：大调 12 种；库里可能是小调（如 Cm，fifths -3）不在表里 → 动态插一条「（当前）」显示 */
  var ks = document.getElementById('neKey');
  if (ks){
    var kv = (state.keyName || 'C') + '|' + Math.round(state.keyFifths || 0);
    var okv = false;
    for (var k = 0; k < ks.options.length; k++) if (ks.options[k].value === kv) okv = true;
    var oc = document.getElementById('neKeyCur');
    if (okv){
      if (oc) oc.parentNode.removeChild(oc);
      ks.value = kv;
    } else {
      if (!oc){ oc = document.createElement('option'); oc.id = 'neKeyCur'; oc.value = ''; ks.insertBefore(oc, ks.firstChild) }
      oc.textContent = '1=' + String(state.keyName || 'C').replace('b', '♭') + '（当前）';
      ks.value = '';
    }
  }
  var bu = d.querySelector('[data-op="undo"]'), br = d.querySelector('[data-op="redo"]');
  if (bu) bu.disabled = !editHist.length;
  if (br) br.disabled = !editRedo.length;
  drawKbd();
  if (typeof midiRender === 'function') midiRender();
  if (typeof syncUndoFab === 'function') syncUndoFab();
}

function placeEditor(d, x, y){
  var w = d.offsetWidth || 372, h = d.offsetHeight || 320;
  /* 用户拖动过面板就固定在他们放的位置（只要还在视口里），不再被每次点音重置 */
  if (nePinned){
    var pl = Math.min(Math.max(8, nePinned.left), Math.max(8, window.innerWidth - w - 8));
    var pt = Math.min(Math.max(8, nePinned.top), Math.max(8, window.innerHeight - 46));
    if (pl < window.innerWidth - 40 && pt < window.innerHeight - 30 && pt >= 0){
      d.style.left = pl + 'px';
      d.style.top = pt + 'px';
      return;
    }
    nePinned = null;
  }
  var left = Math.min(Math.max(8, x - w / 2), Math.max(8, window.innerWidth - w - 8));
  var top = y + 14;
  if (top + h > window.innerHeight - 8) top = Math.max(8, y - h - 14);
  if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
  d.style.left = left + 'px';
  d.style.top = top + 'px';
}

function showNoteEditor(x, y){
  var d = ensureEditor();
  var i = selIdx();
  if (i < 0) return;
  var m = state.notes[i].midi;
  var wasOpen = (d.style.display === 'block');
  if (!wasOpen){ nePinned = null; editAddMode = false; }
  /* 键盘 2 个八度：当前音在范围内就不动，不在就把它放到键盘中间那个八度 */
  if (!wasOpen || m < kbdLo || m > kbdLo + 23) kbdLo = fitKbdLoFor(m);
  refreshEditor();
  d.style.display = 'block';
  placeEditor(d, x, y);
  if (typeof paintJpSel === 'function') paintJpSel();
  if (typeof syncUndoFab === 'function') syncUndoFab();
}

function _editSnapObj(){
  return {
    notes: (state.notes || []).map(cloneNote), timeSig: state.timeSig || null,
    keyName: state.keyName || 'C', keyFifths: state.keyFifths || 0,
    chords: state.chords || [], lyrics: state.lyrics || '', marks: state.marks || null,
    jpEnsemble: normJpEnsemble(state.jpEnsemble || 1),
    handMode: state.handMode || 'both', barsPerLine: state.barsPerLine || 0,
    handSpan: state.handSpan || 12, finger: !!state.finger, handHint: state.handHint !== false, bpm: state.bpm || 100
  };
}
function _applyEditSnap(o){
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o.notes)) state.notes = o.notes;
  if (o.timeSig) state.timeSig = o.timeSig;
  if (o.keyName != null) state.keyName = o.keyName;
  if (o.keyFifths != null) state.keyFifths = o.keyFifths;
  if (Array.isArray(o.chords)) state.chords = o.chords;
  if (typeof o.lyrics === 'string') state.lyrics = o.lyrics;
  if ('marks' in o) state.marks = normMarks(o.marks);
  if (o.jpEnsemble != null) state.jpEnsemble = normJpEnsemble(o.jpEnsemble);
  if (o.handMode) state.handMode = (o.handMode === 'right' || o.handMode === 'left') ? o.handMode : 'both';
  if (o.barsPerLine != null){ var bp = parseInt(o.barsPerLine, 10) || 0; state.barsPerLine = (bp >= 2 && bp <= 12) ? bp : 0; }
  if (o.handSpan != null) state.handSpan = normHandSpan(o.handSpan);
  if (typeof o.finger === 'boolean') state.finger = o.finger;
  if (typeof o.handHint === 'boolean') state.handHint = o.handHint;
  if (o.bpm) state.bpm = o.bpm;
  _syncEditUI();
}
function _syncEditUI(){
  try { setHandMode(state.handMode || 'both', false) } catch (e) {}
  try { setJpBars(state.barsPerLine || 0, false) } catch (e) {}
  try { setHandSpan(state.handSpan || 12, false) } catch (e) {}
  try { setFinger(!!state.finger, false) } catch (e) {}
  try { setHandHint(state.handHint !== false, false) } catch (e) {}
  try { syncJpEnsembleUI() } catch (e) {}
  try { updateTrShow() } catch (e) {}
  var mk = document.getElementById('mKey');
  if (mk) mk.textContent = keyLabelText(state.keyName || 'C');
}
/* ===================== v0.80.0：改谱草稿自动保存 / 恢复 =====================
   每次改谱（含撤销/重做/移调/歌词反复/左右手/多手设置）延迟 350ms 写 localStorage 草稿，
   按曲谱 id（无 id 时按标题）隔离；打开同一首时比较完整可编辑签名，不同就提示恢复。
   草稿损坏 / 非法 / 配额满一律静默忽略，不阻塞打开曲谱。 */
var DRAFT_PREFIX = 'ps_draft_v2_';
var _draftTimer = null;
function draftKeyFor(){
  var id = state.scoreId || '';
  return DRAFT_PREFIX + (id ? ('s:' + id) : ('t:' + (state.title || '未命名')));
}
function _editableSig(){
  return JSON.stringify(_editSnapObj());
}
function draftSaveNow(){
  if (!state.notes || !state.notes.length) return false;
  try {
    var o = _editSnapObj();
    o.v = 2; o.savedAt = Date.now(); o.scoreId = state.scoreId || ''; o.title = state.title || ''; o.sig = _editableSig();
    localStorage.setItem(draftKeyFor(), JSON.stringify(o));
    return true;
  } catch (e) { return false; }
}
function scheduleDraftSave(){
  if (_draftTimer){ clearTimeout(_draftTimer); _draftTimer = null; }
  _draftTimer = setTimeout(function(){ _draftTimer = null; draftSaveNow() }, 350);
  if (typeof scheduleSuspiciousScan === 'function') scheduleSuspiciousScan();
}
function _validDraftObj(o){
  if (!o || typeof o !== 'object' || o.v !== 2) return false;
  if (!Array.isArray(o.notes) || !o.notes.length || o.notes.length > 50000) return false;
  for (var i = 0; i < o.notes.length; i++){
    var n = o.notes[i];
    if (!n || typeof n !== 'object') return false;
    if (!isFinite(+n.midi) || +n.midi < 21 || +n.midi > 108) return false;
    if (!isFinite(+n.start) || +n.start < 0 || !isFinite(+n.dur) || +n.dur <= 0) return false;
  }
  return true;
}
function readDraftForCurrent(){
  try {
    var raw = localStorage.getItem(draftKeyFor());
    if (!raw) return null;
    var o = JSON.parse(raw);
    if (!_validDraftObj(o)) return null;
    return o;
  } catch (e) { return null; }
}
function hideDraftBar(){
  var b = document.getElementById('draftBar'); if (b) b.hidden = true;
}
function checkDraftForCurrent(){
  var b = document.getElementById('draftBar');
  if (!b) return;
  var d = readDraftForCurrent();
  if (!d || d.sig === _editableSig()){ hideDraftBar(); return; }
  var txt = document.getElementById('draftTxt');
  if (txt){
    var when = d.savedAt ? new Date(d.savedAt).toLocaleString() : '上次';
    var notes = Array.isArray(d.notes) ? d.notes.length : 0;
    txt.textContent = '发现上次未保存的改谱草稿（' + notes + ' 个音 · ' + when + '），是否恢复？';
  }
  b.hidden = false;
}
function restoreDraft(){
  var d = readDraftForCurrent();
  if (!d){ hideDraftBar(); return false; }
  var before = snapNow();
  if (d.sig) {
    editHist.push(before);
    if (editHist.length > 60) editHist.shift();
    editRedo.length = 0;
  }
  _applyEditSnap(d);
  state.jianpuSvg = null;       // 让后端 / 本地按恢复后的音符与设置重排
  editSel = null; editCur = -1; editAddMode = false; nePinned = null; neDrag = null;
  var de = document.getElementById('noteEdit');
  if (de){ de.style.display = 'none'; de.classList.remove('ne-addmode', 'ne-dragging') }
  if (typeof paintJpSel === 'function') paintJpSel();
  if (typeof syncUndoFab === 'function') syncUndoFab();
  hideDraftBar();
  if (typeof toastEdit === 'function') toastEdit('已恢复上次改谱草稿');
  if (BACKEND_OK === false){
    if (typeof _rebuildLocalScore === 'function' && _rebuildLocalScore()){ try { localSaveCurrent() } catch (e) {} }
    else if (typeof renderJianpuView === 'function') renderJianpuView(true);
  } else if (state.notes && state.notes.length){
    if (typeof rebuildScore === 'function') rebuildScore('正在按恢复的草稿重排…', true);
  }
  scheduleDraftSave();
  return true;
}
function discardDraft(){
  try { localStorage.removeItem(draftKeyFor()) } catch (e) {}
  hideDraftBar();
  if (typeof toastEdit === 'function') toastEdit('已丢弃上次草稿');
}
(function(){
  function bind(){
    var r = document.getElementById('draftRestore'), d = document.getElementById('draftDiscard');
    if (r && !r._bound){ r._bound = 1; r.addEventListener('click', function(ev){ ev.preventDefault(); restoreDraft() }) }
    if (d && !d._bound){ d._bound = 1; d.addEventListener('click', function(ev){ ev.preventDefault(); discardDraft() }) }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 40);
})();

function snapshot(){
  editHist.push(JSON.stringify(_editSnapObj()));
  if (editHist.length > 60) editHist.shift();
  editRedo.length = 0;
  if (typeof scheduleDraftSave === 'function') scheduleDraftSave();
}
function snapNow(){
  return JSON.stringify(_editSnapObj());
}
/* v0.79.0：判断重排回执是否过期用的状态签名。忽略试听/分轨临时挂上的 _h，
   否则改谱期间只要触发过一次试听就会被误判为「状态又变了」而丢掉回执。 */
function editStateSig(){
  return JSON.stringify({
    notes: (state.notes || []).map(cloneNote), timeSig: state.timeSig || null,
    keyName: state.keyName || 'C', keyFifths: state.keyFifths || 0
  });
}
function restoreSnap(s){
  var o = JSON.parse(s);
  _applyEditSnap(o);
}

/* v0.54.0：统一读取系统「减少动态效果」偏好；JS 驱动的动画和滚动也一起降级 */
function _motionReduced(){
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) }
  catch(e){ return false }
}
function _scrollBehavior(){ return _motionReduced() ? 'auto' : 'smooth' }

function toastEdit(msg){
  var t = document.getElementById('editTip');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  /* v0.54.0：连续提示不靠强制回流重播 CSS 动画，改一次轻量 WAAPI 弹入 */
  if (t.animate && !_motionReduced()){
    try {
      if (t._tipAnim){ try { t._tipAnim.cancel() } catch(e0){} }
      t._tipAnim = t.animate(
        [{transform:'translateY(-2px) scale(1.008)', opacity:.86}, {transform:'none', opacity:1}],
        {duration:220, easing:'cubic-bezier(.22,1,.36,1)'}
      );
    } catch(e1){}
  }
  clearTimeout(toastEdit._h);
  toastEdit._h = setTimeout(function(){ t.classList.remove('on') }, 2200);
}

/* 连点琴键 / 连续改时值：上一次重排还在路上就等它落地再发下一次（rebuildScore 忙时直接 return） */
function rebuildSoon(msg, done){
  if (midiEditTimer){ clearTimeout(midiEditTimer); midiEditTimer = null; }   /* v0.51.0：显式重排优先，取消挂起的 MIDI 合并重排 */
  if (typeof midi !== 'undefined' && midi && midi.advTimer){ clearTimeout(midi.advTimer); midi.advTimer = null; }
  if (editBusy){ setTimeout(function(){ rebuildSoon(msg, done) }, 90); return }
  rebuildScore(msg, false, false, done);
}

/* v0.51.0：defer=true = MIDI 键盘连续按键改音，先即时更新面板，停止按键 150ms 后再统一重排 */
function setPitchTo(m, defer){
  m = editClampMidi(m);
  /* v0.79.0：加音模式下按琴键（含 MIDI 键盘）= 把这个音加进当前拍，而不是改当前音 */
  if (editAddMode){ addNoteAtPitch(m); return }
  var i = selIdx();
  if (i < 0) return;
  var n = state.notes[i];
  if (!n || n.midi === m) return;
  snapshot();
  state.notes[i].midi = m;
  if (m < kbdLo || m > kbdLo + 23) kbdLo = fitKbdLoFor(m);
  refreshEditor();
  if (defer){
    if (midiEditTimer) clearTimeout(midiEditTimer);
    var g0 = scoreGen;
    midiEditTimer = setTimeout(function(){
      midiEditTimer = null;
      if (g0 !== scoreGen) return;
      /* v0.55.0：打开「下一音」且单音选中时，重排落地后自动选中下一个音（按起音/音高排序） */
      var wantAdv = false;
      try { wantAdv = !!(typeof midi !== 'undefined' && midi && midi.advance && selIdxs().length === 1 && selIdx() === i) } catch(e){}
      var ii = selIdx();
      var txt = (ii >= 0 && state.notes[ii]) ? ('MIDI 键盘 → ' + noteName(state.notes[ii].midi)) : 'MIDI 键盘已改音';
      if (wantAdv){
        var advIdx = i;
        rebuildSoon(txt, function(){
          var changed = (advIdx >= 0 && state.notes[advIdx]) ? noteName(state.notes[advIdx].midi) : '';
          var ni = midiNextNoteIdx(advIdx);
          if (ni >= 0 && midiAdvanceTo(ni)){
            toastEdit('已改音 → ' + changed + ' · 下一个 → ' + noteName(state.notes[ni].midi));
          } else {
            refreshEditor();
            toastEdit('已改音 → ' + (changed || '完成') + ' · 已是最后一个音');
          }
        });
      } else {
        rebuildSoon(txt, refreshEditor);
      }
    }, 150);
  } else {
    rebuildSoon('已改音高 → ' + noteName(m), refreshEditor);
  }
}

function setDurTo(du, msg){
  var i = selIdx();
  if (i < 0) return;
  du = Math.max(1, Math.min(512, Math.round(du)));
  var n = state.notes[i];
  if (!n || n.dur === du) return;
  snapshot();
  state.notes[i].dur = du;
  refreshEditor();
  rebuildSoon(msg || ('已改时值 → ' + durLabel(du)), refreshEditor);
}

/* v0.79.0：在当前拍加入一个「用户点在琴键上的音」，不再写死 +12 半音和弦音。
   同拍已有同音高就提示，不会偷偷复制成八度；连音组里的音会继承组号，免得把三连音拆散。 */
function addNoteAtPitch(m){
  m = editClampMidi(m);
  var i = selIdx();
  if (i < 0) return;
  var n = state.notes[i];
  if (!n) return;
  var dup = false;
  state.notes.forEach(function(x){
    if (x && x.start === n.start && x.midi === m) dup = true;
  });
  if (dup){ toastEdit('这一拍已经有 ' + noteName(m) + ' 了，换个音试试'); return }
  snapshot();
  var beatIdxs = ((editSel && editSel.idxs) || []).filter(function(ix){
    return state.notes[ix] && state.notes[ix].start === n.start;
  });
  if (beatIdxs.indexOf(i) < 0) beatIdxs.push(i);
  var nn = { start: n.start, dur: n.dur, midi: m, vel: n.vel == null ? 80 : n.vel };
  if (n.trip){ nn.trip = n.trip; nn.tpos = n.tpos; nn.tb = n.tb }
  if (n.tupl){ nn.tupl = n.tupl; nn.tpos = n.tpos; nn.tb = n.tb }
  state.notes.push(nn);
  var ni = state.notes.length - 1;
  beatIdxs.push(ni);
  editSel = { idxs: beatIdxs, v: (editSel && editSel.v) || 1, bar: Math.floor(n.start / barLenUnits()) };
  editCur = ni;                           /* 新加的音直接成为当前编辑音 */
  editAddMode = false;
  if (m < kbdLo || m > kbdLo + 23) kbdLo = fitKbdLoFor(m);
  refreshEditor();
  rebuildSoon('已加音 → ' + noteName(m), refreshEditor);
}

/* v0.29.0：手动改左右手（fixHand：1 右 / 2 左，删掉字段 = 自动） */
function setNoteHand(hv){
  hv = (hv === 1 || hv === 2) ? hv : 0;
  var i = selIdx();
  if (i < 0) return;
  var n = state.notes[i];
  var cur = parseInt(n.fixHand, 10) || 0;
  if (cur !== 1 && cur !== 2) cur = 0;
  if (cur === hv){ refreshEditor(); return; }
  snapshot();
  if (hv) n.fixHand = hv; else delete n.fixHand;
  refreshEditor();
  rebuildSoon(hv === 1 ? '当前音已锁定右手（手动）' : (hv === 2 ? '当前音已锁定左手（手动）' : '当前音恢复自动分左右手'), refreshEditor);
}

function batchEditHand(hv){
  hv = (hv === 1 || hv === 2) ? hv : 0;
  var xs = selIdxs();
  if (!xs.length) return;
  snapshot();
  xs.forEach(function(ix){
    var nn = state.notes[ix];
    if (!nn) return;
    if (hv) nn.fixHand = hv; else delete nn.fixHand;
  });
  refreshEditor();
  rebuildSoon(hv ? ('已把 ' + xs.length + ' 个选中音锁定' + (hv === 1 ? '右手' : '左手')) : ('已把 ' + xs.length + ' 个选中音恢复自动分左右手'), refreshEditor);
}

function batchShiftPitch(delta){
  var xs = selIdxs();
  if (!xs.length) return;
  snapshot();
  var changed = 0;
  xs.forEach(function(ix){
    var nn = state.notes[ix];
    if (!nn) return;
    var m = Math.max(21, Math.min(108, nn.midi + delta));
    if (m !== nn.midi){ nn.midi = m; changed++ }
  });
  if (!changed){
    editHist.pop();
    toastEdit('选中的音已经到音域边界，改不动了');
    return;
  }
  refreshEditor();
  rebuildSoon('已把 ' + xs.length + ' 个选中音' + (delta > 0 ? ('升 ' + delta) : ('降 ' + (-delta))) + ' 半音', refreshEditor);
}

function batchScaleDur(factor){
  var xs = selIdxs();
  if (!xs.length) return;
  snapshot();
  var changed = 0;
  xs.forEach(function(ix){
    var nn = state.notes[ix];
    if (!nn) return;
    var nd = Math.max(1, Math.min(512, Math.round(nn.dur * factor)));
    if (nd !== nn.dur){ nn.dur = nd; changed++ }
  });
  if (!changed){
    editHist.pop();
    toastEdit('选中的音时值已经到边界，改不动了');
    return;
  }
  refreshEditor();
  rebuildSoon('已把 ' + xs.length + ' 个选中音时值' + (factor > 1 ? ('×' + factor) : ('÷' + Math.round(1 / factor))), refreshEditor);
}

/* 当前音后面插一个单音（后面的音按需顺延）：
   v0.79.0 起如果当前音后面本来就有休止（下一个音起得比 at 晚），直接填进休止里，
   不再无脑把后面整首顺延；紧挨着下一个音时才顺延。插入后新音被选中，可直接点琴键改音高。 */
function insertNoteAfter(){
  var i = selIdx();
  if (i < 0) return;
  var n = state.notes[i];
  var baseDur = Math.max(1, n.dur);
  var gap = baseDur;
  var at = n.start + baseDur;
  var tuplet = !!(n.trip || n.tupl);
  /* 若当前音在连音组里，插在整组之后，别把三/五/七连音从中间劈开 */
  if (tuplet){
    var grpEnd = at;
    state.notes.forEach(function(x){
      var same = n.trip ? (x.trip && String(x.trip) === String(n.trip))
                        : (x.tupl && x.tupl === n.tupl && x.tb === n.tb);
      if (same && x.start + x.dur > grpEnd) grpEnd = x.start + x.dur;
    });
    at = grpEnd; gap = baseDur;
  }
  var shift = true, fillRest = false;
  if (!tuplet){
    var nextStart = Infinity;
    state.notes.forEach(function(x){
      if (x.start >= at && x.start < nextStart) nextStart = x.start;
    });
    if (nextStart === Infinity){
      shift = false; gap = baseDur;            /* 已经是最后一个音：直接接在末尾 */
    } else if (nextStart > at){
      shift = false; fillRest = true;          /* 后面有休止：填进休止，其他音不动 */
      gap = Math.max(1, Math.min(baseDur, nextStart - at));
    }
  }
  snapshot();
  if (shift){
    state.notes.forEach(function(x){
      if (x.start >= at){
        x.start += gap;
        if (x.tb != null) x.tb += gap;      /* 三/五/七连音的绝对拍起点跟着顺延 */
      }
    });
  }
  var nn = cloneNote(n);
  nn.start = at; nn.dur = gap;
  delete nn.trip; delete nn.tpos; delete nn.tb; delete nn.tupl; delete nn.orn; delete nn.gr;
  state.notes.push(nn);
  var ni = state.notes.length - 1;
  editSel = { idxs: [ni], v: editSel.v || 1, bar: Math.floor(at / barLenUnits()) };
  editCur = ni; editAddMode = false;
  refreshEditor();
  var how = shift ? '（后面的音顺延）' : (fillRest ? '（填进后面的休止，其他音不动）' : '（接在末尾）');
  rebuildSoon('已在第 ' + (editSel.bar + 1) + ' 小节插入单音 ' + noteName(nn.midi) + how, refreshEditor);
}

/* 当前音后面插等长休止（后面的音整体顺延） */
function insertRestAfter(){
  var i = selIdx();
  if (i < 0) return;
  var n = state.notes[i];
  var gap = Math.max(1, n.dur);
  var at = n.start + gap;
  if (n.trip || n.tupl){
    var grpEnd = at;
    state.notes.forEach(function(x){
      var same = n.trip ? (x.trip && String(x.trip) === String(n.trip))
                        : (x.tupl && x.tupl === n.tupl && x.tb === n.tb);
      if (same && x.start + x.dur > grpEnd) grpEnd = x.start + x.dur;
    });
    at = grpEnd;
  }
  snapshot();
  state.notes.forEach(function(x){
    if (x.start >= at){
      x.start += gap;
      if (x.tb != null) x.tb += gap;
    }
  });
  refreshEditor();
  rebuildSoon('已在第 ' + (Math.floor(at / barLenUnits()) + 1) + ' 小节插入 ' + durLabel(gap) + '休止（后面的音顺延）', refreshEditor);
}

/* 复制 / 粘贴小节（v0.29.0）：按当前小节格数整小节取，粘贴时替换目标小节原有音 */
function copyBar(){
  var xs = selIdxs();
  if (!xs.length) return;
  var bl = barLenUnits();
  var bar = Math.floor(state.notes[xs[0]].start / bl);
  var s0 = bar * bl, s1 = s0 + bl;
  var cp = [];
  state.notes.forEach(function(n){
    if (n.start >= s0 && n.start < s1){
      var o = cloneNote(n);
      o.start = n.start - s0;
      if (o.tb != null) o.tb = o.tb - s0;      /* 连音/三连音的拍起点也改成小节内相对 */
      cp.push(o);
    }
  });
  editClip = { notes: cp, barLen: bl, fromBar: bar };
  refreshEditor();
  toastEdit('已复制第 ' + (bar + 1) + ' 小节（' + cp.length + ' 个音）');
}

function pasteBar(offset){
  if (!editClip || !editClip.notes || !editClip.notes.length){ toastEdit('还没有复制小节，先点「复制小节」'); return }
  var xs = selIdxs();
  if (!xs.length) return;
  var bl = barLenUnits();
  var baseBar = Math.floor(state.notes[xs[0]].start / bl);
  var target = baseBar + (offset || 0);
  if (target < 0) return;
  snapshot();
  var t0 = target * bl, t1 = t0 + bl;
  var removed = 0;
  state.notes = state.notes.filter(function(n){
    var keep = !(n.start >= t0 && n.start < t1);
    if (!keep) removed++;
    return keep;
  });
  var newIdxs = [];
  var maxTrip = 0;
  state.notes.forEach(function(n){ var tv = parseInt(n.trip, 10) || 0; if (tv > maxTrip) maxTrip = tv });
  var tripMap = {};
  editClip.notes.forEach(function(o){
    var nn = cloneNote(o);
    var rel = (editClip.barLen && bl !== editClip.barLen)
      ? Math.round(o.start * bl / editClip.barLen) : o.start;
    nn.start = t0 + rel;
    if (o.tb != null){
      nn.tb = t0 + ((editClip.barLen && bl !== editClip.barLen)
        ? Math.round(o.tb * bl / editClip.barLen) : o.tb);
    }
    /* 三连音/五连音复制到新小节要换新组号，免得和原小节那组串成一组 */
    if (nn.trip){
      var tk = String(nn.trip);
      if (!tripMap[tk]) tripMap[tk] = ++maxTrip;
      nn.trip = tripMap[tk];
    }
    state.notes.push(nn);
    newIdxs.push(state.notes.length - 1);
  });
  editSel = { idxs: newIdxs, v: editSel.v || 1, bar: target };
  editCur = newIdxs.length ? newIdxs[0] : -1;
  refreshEditor();
  var msg = '已粘贴到第 ' + (target + 1) + ' 小节' + (removed ? ('（替换 ' + removed + ' 个旧音）') : '');
  rebuildSoon(msg, refreshEditor);
}

/* v0.79.0：删错音也能撤回。面板关着（比如把最后一个音删掉后自动隐藏）或用户已经关了面板时，
   右下角常驻一个「↶ 撤销」按钮；键盘 Ctrl+Z / Cmd+Z 同样有效。 */
function syncUndoFab(){
  var b = document.getElementById('editUndoFab');
  if (!b){
    b = document.createElement('button');
    b.id = 'editUndoFab';
    b.type = 'button';
    b.className = 'edit-undo-fab';
    b.title = '撤销上一步改谱（Ctrl+Z）';
    b.textContent = '↶ 撤销';
    b.addEventListener('click', function(ev){
      ev.preventDefault(); ev.stopPropagation();
      undoEdit();
    });
    document.body.appendChild(b);
  }
  var d = document.getElementById('noteEdit');
  var panelOpen = !!(d && d.style.display === 'block' && editSel);
  var show = editHist.length > 0 && !panelOpen;
  b.classList.toggle('on', show);
}

function undoEdit(){
  if (!editHist.length){ toastEdit('没有可以撤销的改动'); return false }
  editRedo.push(snapNow());
  if (editRedo.length > 60) editRedo.shift();
  restoreSnap(editHist.pop());
  editSel = null; editCur = -1; editAddMode = false; nePinned = null; neDrag = null;
  var d = document.getElementById('noteEdit');
  if (d){ d.style.display = 'none'; d.classList.remove('ne-addmode', 'ne-dragging') }
  if (typeof paintJpSel === 'function') paintJpSel();
  syncUndoFab();
  if (typeof scheduleDraftSave === 'function') scheduleDraftSave();
  rebuildSoon('已撤销');
  return true;
}

function redoEdit(){
  if (!editRedo.length){ toastEdit('没有可以重做的改动'); return false }
  editHist.push(snapNow());
  if (editHist.length > 60) editHist.shift();
  restoreSnap(editRedo.pop());
  editSel = null; editCur = -1; editAddMode = false; nePinned = null; neDrag = null;
  var d = document.getElementById('noteEdit');
  if (d){ d.style.display = 'none'; d.classList.remove('ne-addmode', 'ne-dragging') }
  if (typeof paintJpSel === 'function') paintJpSel();
  syncUndoFab();
  if (typeof scheduleDraftSave === 'function') scheduleDraftSave();
  rebuildSoon('已重做');
  return true;
}

function deleteSelectedNotes(){
  var xs = selIdxs();
  if (!xs.length) return;
  snapshot();
  var mark = {};
  xs.forEach(function(ix){ mark[ix] = 1 });
  var cnt = xs.length;
  state.notes = state.notes.filter(function(_, ix){ return !mark[ix] });
  editSel = null; editCur = -1; editAddMode = false; nePinned = null;
  var d = document.getElementById('noteEdit');
  if (d){ d.style.display = 'none'; d.classList.remove('ne-addmode') }
  syncUndoFab();
  rebuildSoon('已删除 ' + cnt + ' 个选中的音（可点右下角撤销）', function(){ syncUndoFab(); refreshEditor(); });
}

function deleteSelNote(){
  if (isMultiSel()){ deleteSelectedNotes(); return }
  var i = selIdx();
  if (i < 0) return;
  var nm = noteName(state.notes[i].midi);
  var xs = selIdxs(), remain = xs.length - 1;
  snapshot();
  state.notes.splice(i, 1);
  var d = document.getElementById('noteEdit');
  if (remain > 0){
    var left = xs.filter(function(x){ return x !== i });
    editSel.idxs = left.map(function(x){ return x > i ? x - 1 : x });
    editCur = left[0] > i ? left[0] - 1 : left[0];   /* 接着编剩下的最低音 */
    refreshEditor();
    rebuildSoon('已删掉 ' + nm, refreshEditor);
  } else {
    editSel = null; editCur = -1; editAddMode = false; nePinned = null;
    if (d){ d.style.display = 'none'; d.classList.remove('ne-addmode') }
    syncUndoFab();
    rebuildSoon('已删除 ' + nm + '（可点右下角撤销）', function(){ syncUndoFab(); });
  }
}

function doEdit(op){
  var d = document.getElementById('noteEdit');
  if (!d) return;
  if (typeof midi !== 'undefined' && midi && midi.advTimer){ clearTimeout(midi.advTimer); midi.advTimer = null; }
  if (op === 'close'){
    d.style.display = 'none'; editSel = null; editCur = -1; editAddMode = false;
    nePinned = null; neDrag = null; d.classList.remove('ne-addmode', 'ne-dragging');
    if (typeof clearStaffPick === 'function') clearStaffPick();
    if (typeof paintJpSel === 'function') paintJpSel();
    if (typeof syncUndoFab === 'function') syncUndoFab();
    return;
  }
  if (op === 'midi'){
    try { ensureCtx() } catch(e){}
    /* v0.57.0：有 Web MIDI 就优先走系统 MIDI，否则（如安卓 Chrome 无 Web MIDI）改走 BLE 网页蓝牙直连 */
    if (typeof midiIsSupported === 'function' && midiIsSupported()){
      if (typeof midiConnect === 'function') midiConnect();
    } else if (typeof bleMidiConnect === 'function' && typeof bleMidiSupported === 'function' && bleMidiSupported()){
      bleMidiConnect();
    } else if (typeof midiConnect === 'function') midiConnect();
    return;
  }   /* v0.51.0：面板内直接连 MIDI 键盘，离线也能先连；v0.55.0 顺手解锁音频 */
  if (!BACKEND_OK){ toastEdit('改谱要电脑后端在跑：点右上角「连接电脑」，或在电脑端启动谱刻'); return }
  if (op === 'kbd-'){ kbdLo = kbdLoClamp(kbdLo - 12); drawKbd(); return }
  if (op === 'kbd+'){ kbdLo = kbdLoClamp(kbdLo + 12); drawKbd(); return }
  if (op === 'kbd0'){
    var cix = selIdx();
    kbdLo = (cix >= 0 && state.notes[cix]) ? fitKbdLoFor(state.notes[cix].midi) : 48;
    drawKbd();
    return;
  }
  /* 拍号 / 调号不属于「某个音」，不用选中音符：直接改 state 再重排。
     自动判拍号、调号在弱起、散板、复拍子上会错，留一个手改的出口比死磕算法划算。 */
  if (op.indexOf('ts-') === 0){
    var p = op.slice(3).split('/');
    var beats = parseInt(p[0], 10) || 4, unit = parseInt(p[1], 10) || 4;
    if (!state.timeSig || state.timeSig.beats !== beats || state.timeSig.unit !== unit){
      snapshot();
      state.timeSig = { beats: beats, unit: unit };
      refreshEditor();
      rebuildSoon('拍号改为 ' + beats + '/' + unit + '，重新排版…', refreshEditor);
    }
    return;
  }
  if (op.indexOf('key:') === 0){
    var kp = op.slice(4).split('|');
    var kn = kp[0], kf = parseInt(kp[1], 10) || 0;
    if (state.keyName !== kn || Math.round(state.keyFifths || 0) !== kf){
      snapshot();
      state.keyName = kn;
      state.keyFifths = kf;
      refreshEditor();
      rebuildSoon('调号改为 1=' + kn + '，重新排版…', refreshEditor);
    }
    return;
  }
  if (op === 'undo'){ undoEdit(); return }
  if (op === 'redo'){ redoEdit(); return }
  if (!editSel) return;
  var xs = selIdxs();
  if (!xs.length) return;
  var i = selIdx(), n = state.notes[i];
  if (!n) return;
  if (op.indexOf('chip:') === 0){
    var ci = parseInt(op.slice(5), 10);
    if (xs.indexOf(ci) >= 0) editCur = ci;
    refreshEditor();
    if (typeof repaintStaffPickByCur === 'function') repaintStaffPickByCur();
    return;
  }
  if (op.indexOf('pitch:') === 0){
    setPitchTo(parseFloat(op.slice(6)));
    return;
  }
  if (op === 'up' || op === 'down' || op === 'oct+' || op === 'oct-'){
    var delta = op === 'up' ? 1 : op === 'down' ? -1 : op === 'oct+' ? 12 : -12;
    setPitchTo(n.midi + delta);
    return;
  }
  if (op.indexOf('dur:') === 0){
    var f = parseFloat(op.slice(4)) || 1;
    setDurTo(gsub() * f);
    return;
  }
  if (op === 'dot'){ setDurTo(n.dur * 1.5); return }
  if (op === 'add'){
    editAddMode = !editAddMode;
    refreshEditor();
    if (editAddMode) toastEdit('加音模式：在琴键上点要加的音（Esc 取消）');
    return;
  }
  if (op === 'del'){ deleteSelNote(); return }
  if (op.indexOf('hand:') === 0){ setNoteHand(parseInt(op.slice(5), 10) || 0); return }
  if (op.indexOf('batch:') === 0){
    var bop = op.slice(6);
    if (bop === 'down') batchShiftPitch(-1);
    else if (bop === 'up') batchShiftPitch(1);
    else if (bop === 'oct-') batchShiftPitch(-12);
    else if (bop === 'oct+') batchShiftPitch(12);
    else if (bop === 'dur2') batchScaleDur(2);
    else if (bop === 'durHalf') batchScaleDur(0.5);
    else if (bop === 'hand2') batchEditHand(2);
    else if (bop === 'hand0') batchEditHand(0);
    else if (bop === 'hand1') batchEditHand(1);
    return;
  }
  if (op === 'ins'){ insertNoteAfter(); return }
  if (op === 'rest'){ insertRestAfter(); return }
  if (op === 'copy'){ copyBar(); return }
  if (op === 'paste'){ pasteBar(0); return }
  if (op === 'pasteNext'){ pasteBar(1); return }
}

/* v0.24.0：换谱代数。每换一份谱（拖文件 / 曲谱库打开 / 示例）+1；
   在途的 /api/rebuild、/api/scores/{id} 响应回来时对不上代数就整包丢弃，
   否则 A 谱的响应会覆盖刚打开的 B 谱（「换谱有漏洞」的另一半）。 */
var scoreGen = 0;

function rebuildScore(msg, silent, autoSave, done){
  if (editBusy) return;
  editBusy = true;
  var g0 = scoreGen;
  var sentSig = editStateSig();          /* v0.79.0：记录这次请求对应的本地状态，回来时对不上说明期间又改了/撤销了 */
  var btnBar = document.querySelectorAll('.score-page');
  if (msg) toastEdit(msg);
  apiFetch('/api/rebuild', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      notes: state.notes,
      bpm: state.bpm || 100,
      keyName: state.keyName || 'C',
      keyFifths: state.keyFifths || 0,
      timeSig: state.timeSig || { beats: 4, unit: 4 },
      title: state.title || '未命名',
      pedals: state.pedals || [],
      chords: state.chords || [],
      gridTimes: state.gridTimes || [],
      gridSubdiv: gsub(),
      tempoMarks: state.tempoMarks || {},
      scoreId: state.scoreId || '',
      autoSave: !!autoSave,
      hand: state.handMode || 'both',
      barsPerLine: state.barsPerLine || 0,
      handSpan: state.handSpan || 12,
      finger: !!state.finger,
      handHint: state.handHint !== false,
      lyrics: state.lyrics || '',
      marks: state.marks || {},
      jpEnsemble: normJpEnsemble(state.jpEnsemble || 1)
    })
  }, 15000).then(function(r){
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function(j){
    if (g0 !== scoreGen) return;         /* 已经换谱了：这份重排结果是上一首的，丢掉 */
    if (editStateSig() !== sentSig) return;  /* v0.79.0：请求发出后又改谱 / 撤销了，这次旧回执不能盖掉新状态（排队重排会跟上） */
    state.notes = j.notes || state.notes;
    state.abc = j.abc;
    state.abcMap = j.abcMap;
    state.jianpuSvg = j.jianpuSvg || state.jianpuSvg;
    /* v0.76.0：后端对曲谱库已有条目以库内曲名为准；回执带 title，
       把旧页面的 state.title / 顶部标题同步回来，别再用旧名覆盖谱头。 */
    if (j.title){
      state.title = j.title;
      var rtw = document.getElementById('resTitle');
      if (rtw) rtw.textContent = j.title;
    }
    if (typeof j.lyrics === 'string') state.lyrics = j.lyrics;           // v0.39.0 歌词回执
    if ('marks' in j) state.marks = normMarks(j.marks);                  // v0.39.0 曲式记号回执（空 = null）
    if (j.musicxml) state.musicxml = j.musicxml;
    state.duration = j.totalUnits || state.duration;
    if (j.gridSubdiv) state.gridSubdiv = j.gridSubdiv === 12 ? 12 : (j.gridSubdiv >= 8 ? 8 : 4);
    if (j.scoreId) state.scoreId = j.scoreId;   // 第一次重排时后端会建档，记住 id
    if (j.hand) setHandMode(j.hand, false);     // 以服务端返回的为准（同步下拉框）
    if (j.handSpan) setHandSpan(j.handSpan, false);   // v0.29.0 手型跨度同步
    if (j.jpEnsemble !== undefined && j.jpEnsemble !== null) setJpEnsemble(j.jpEnsemble, false);   // v0.78.0 简谱版式同步
    if (typeof j.finger === 'boolean') setFinger(j.finger, false);   // v0.35.0 指法标注回执
    renderScore(state.abc);
    renderJianpuView();
    if (state.view === 'pro') renderPro();
    if (typeof scheduleSuspiciousScan === 'function') scheduleSuspiciousScan();
    var mn = document.getElementById('mNotes');
    if (mn) mn.textContent = state.notes.length;
    var sec = (state.duration || 0) * (60 / (state.bpm || 100)) / gsub();
    var md = document.getElementById('mDur');
    if (md) md.textContent = sec.toFixed(1) + ' 秒';
    if (!silent) toastEdit('改好了 · 谱面已重排');
    if (typeof done === 'function') done();
  }).catch(function(e){
    if (g0 !== scoreGen || editStateSig() !== sentSig) return;   /* 过期请求的失败不打扰用户，排队中的新请求会重试 */
    if (!silent) toastEdit('重排失败：' + (e.message || e));
  }).then(function(){ editBusy = false });
}

var _resizeTimer = null, _lastW = 0;
window.addEventListener('resize', function(){
  if (_resizeTimer) clearTimeout(_resizeTimer);
  _resizeTimer = setTimeout(function(){
    var w = staffWidth();
    if (!state.abc || Math.abs(w - _lastW) < 60) return;
    _lastW = w;
    try { renderScore(state.abc) } catch(e){}
  }, 320);
});


/* ---------- 6. 导出 ---------- */
function download(filename, blob){
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(url); a.remove() }, 400);
}

function exportSvg(){
  /* 五线谱现在是分页渲染的，导出时把已排好的页竖着拼成一张 SVG */
  var pages = document.querySelectorAll('#staffView svg');
  if (!pages.length) return;
  var W = 0, totalH = 0, parts = [];
  for (var i = 0; i < pages.length; i++){
    var s = pages[i];
    var w = parseFloat(s.getAttribute('width')) || s.getBoundingClientRect().width || 900;
    var h = parseFloat(s.getAttribute('height')) || s.getBoundingClientRect().height || 200;
    W = Math.max(W, w);
    var inner = new XMLSerializer().serializeToString(s)
      .replace(/^<\?xml[^>]*>/, '')
      .replace(/^<svg[^>]*>/, '')
      .replace(/<\/svg>\s*$/, '');
    parts.push('<g transform="translate(0,' + totalH.toFixed(1) + ')">' + inner + '</g>');
    totalH += h + 22;
  }
  var head = '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(W) + '" height="' + Math.round(totalH) + '"'
           + ' viewBox="0 0 ' + Math.round(W) + ' ' + Math.round(totalH) + '">'
           + '<rect width="100%" height="100%" fill="#FFFFFF"/>';
  var text = '<?xml version="1.0" encoding="UTF-8"?>\n' + head + parts.join('') + '</svg>';
  download((state.title || 'score') + '.svg', new Blob([text], {type:'image/svg+xml'}));
}

function vlq(v){
  var bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0){ bytes.unshift((v & 0x7f) | 0x80); v >>= 7; }
  return bytes;
}

/* 专业谱面整篇打印：A4、一页一张、矢量，能直接存成 PDF */
function printPro(){
  if (!proState.tk || !proState.pages){
    alert('先等专业谱面排出来再打印。');
    return;
  }
  var win = window.open('', '_blank');
  if (!win){ alert('浏览器把新窗口拦了，允许弹出窗口后再试。'); return }
  var title = (state.title || '谱刻') + ' · 专业谱面';
  var css = '@page{size:A4;margin:9mm}body{margin:0;background:#fff}' +
            '.pg{page-break-after:always;text-align:center}.pg svg{width:100%;height:auto}' +
            '.pg:last-child{page-break-after:auto}';
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>' + title +
                     '</title><style>' + css + '</style></head><body>');
  for (var i = 1; i <= proState.pages; i++){
    win.document.write('<div class="pg">' + proState.tk.renderToSVG(i) + '</div>');
  }
  win.document.write('</body></html>');
  win.document.close();
  setTimeout(function(){ win.focus(); win.print() }, 500);
}

function printJianpu(){
  if (!state.notes || !state.notes.length){
    alert('还没有音符可以排版，先传一段音频或 MIDI。');
    return;
  }
  if (!BACKEND_OK){
    alert('打印用的是电脑后端的专业排版：点右上角「连接电脑」，或在电脑端启动谱刻后再试。');
    return;
  }
  var btn = document.getElementById('btnPrint');
  var old = btn.textContent;
  btn.disabled = true; btn.textContent = '排版中…';
  apiFetch('/api/jianpu-print', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      notes: state.notes,
      bpm: state.bpm || 100,
      keyName: state.keyName || 'C',
      timeSig: state.timeSig || { beats: 4, unit: 4 },
      title: state.title || '曲谱',
      gridSubdiv: gsub(),
      chords: (state.chords || []).map(function(c){ return { start: c.start, label: c.label }; }),
      tempoMarks: state.tempoMarks || {},
      hand: state.handMode || 'both',
      barsPerLine: state.barsPerLine || 0,
      handSpan: state.handSpan || 12,
      finger: !!state.finger,
      handHint: state.handHint !== false,
      lyrics: state.lyrics || '',
      marks: state.marks || {},
      jpEnsemble: normJpEnsemble(state.jpEnsemble || 1)
    })
  }, 15000).then(function(r){
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  }).then(function(html){
    var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    var w = window.open(url, '_blank');
    setTimeout(function(){ URL.revokeObjectURL(url) }, 60000);
    if (!w) alert('浏览器拦了新窗口，允许弹窗后再点一次。');
  }).catch(function(e){
    alert('排版失败：' + (e.message || e));
  }).then(function(){
    btn.disabled = false; btn.textContent = old;
  });
}

/* v0.27.0：简谱整张长图导出 PNG（2 倍清晰度），发群 / 发朋友圈 / 手机看谱用
   v0.63.0：拆出 buildJpPngBlob(cb)，手机离线分享直接复用同一张长图（Web Share 发文件） */
function _svgEsc(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* v0.63.0：手机离线版没有后端的出版级简谱 SVG（页面里是 HTML 简谱），
   分享 / 导出长图时按同一份音符数据现场画一张干净的简谱 SVG 长图。 */
function buildSimpleJianpuSvg(){
  if (!state.notes || !state.notes.length) return null;
  var W = 900, PAD = 46, GAP = 10, COLW = Math.floor((W - PAD * 2 - GAP) / 2);
  var title = state.title || '未命名';
  var keyName = state.keyName || 'C';
  var base = 60 + (JP_PC[keyName] !== undefined ? JP_PC[keyName] : 0);
  var ts = state.timeSig || { beats: 4, unit: 4 };
  var barLen = Math.max(4, Math.round((ts.beats || 4) * 4 / (ts.unit || 4) * gsub()));
  var map = {}, groups = [], maxEnd = 0;
  state.notes.forEach(function(n){
    maxEnd = Math.max(maxEnd, n.start + n.dur);
    if (map[n.start] === undefined){
      map[n.start] = groups.length;
      groups.push({ start: n.start, dur: n.dur, cells: [] });
    }
    var g = groups[map[n.start]];
    g.cells.push(n);
    g.dur = Math.max(g.dur, n.dur);
  });
  groups.sort(function(a, b){ return a.start - b.start });
  var barCount = Math.max(1, Math.ceil(maxEnd / barLen));
  var rows = [];
  for (var b0 = 0; b0 < barCount; b0 += 2){
    var row = [];
    for (var k = 0; k < 2 && b0 + k < barCount; k++){
      var bi = b0 + k, bs = bi * barLen, be = bs + barLen, evs = [], cur = bs;
      groups.forEach(function(g){
        if (g.start < bs || g.start >= be) return;
        if (g.start > cur){ evs.push({ rest: true, start: cur, dur: g.start - cur }); cur = g.start; }
        var cells = g.cells.map(function(n){ return { midi: n.midi, jp: jpDeg(n.midi, base) }; })
                           .sort(function(a, b){ return b.midi - a.midi; });
        evs.push({ rest: false, start: g.start, dur: Math.min(g.dur, be - g.start), cells: cells });
        cur = Math.max(cur, g.start + g.dur);
      });
      if (cur < be - 0.01 && cur < maxEnd) evs.push({ rest: true, start: cur, dur: be - cur });
      row.push({ index: bi, evs: evs });
    }
    rows.push(row);
  }
  var headerH = 122, y = headerH, rowGeom = [];
  rows.forEach(function(row){
    var maxCells = 1;
    row.forEach(function(m){
      m.evs.forEach(function(e){ if (!e.rest) maxCells = Math.max(maxCells, e.cells.length); });
    });
    var h = Math.max(92, 52 + (maxCells - 1) * 26 + 26);
    rowGeom.push({ y: y, h: h, row: row });
    y += h;
  });
  var H = y + 58;
  var svg = [];
  var FONT = 'Noto Sans SC, Microsoft YaHei, sans-serif';
  svg.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">');
  svg.push('<rect width="100%" height="100%" fill="#FFFFFF"/>');
  svg.push('<rect x="0" y="0" width="' + W + '" height="8" fill="#6FE3C4"/>');
  svg.push('<text x="' + (W / 2) + '" y="66" text-anchor="middle" font-family="Noto Serif SC, Songti SC, serif" font-size="30" font-weight="700" fill="#1B1E26">' + _svgEsc(title) + '</text>');
  var meta = '1=' + keyLabelText(keyName) + '  ·  ' + (ts.beats || 4) + '/' + (ts.unit || 4) +
             '  ·  ♩=' + (state.bpm || 100) + '  ·  谱刻 PICKSCORE';
  svg.push('<text x="' + (W / 2) + '" y="96" text-anchor="middle" font-family="' + FONT + '" font-size="13" fill="#7A7160">' + _svgEsc(meta) + '</text>');
  rowGeom.forEach(function(rg){
    var ry = rg.y, rh = rg.h;
    svg.push('<line x1="' + PAD + '" y1="' + (ry + 0.5) + '" x2="' + (W - PAD) + '" y2="' + (ry + 0.5) + '" stroke="#E7E1D5" stroke-width="1" stroke-dasharray="4 5"/>');
    rg.row.forEach(function(bar, ci){
      var bx = PAD + ci * (COLW + GAP);
      svg.push('<line x1="' + (bx + COLW) + '" y1="' + (ry + 20) + '" x2="' + (bx + COLW) + '" y2="' + (ry + rh - 18) + '" stroke="#CFC7B7" stroke-width="1.2"/>');
      svg.push('<text x="' + (bx + 2) + '" y="' + (ry + 18) + '" font-family="' + FONT + '" font-size="10" fill="#A39A88">' + (bar.index + 1) + '</text>');
      var midY = ry + rh / 2 + 4;
      bar.evs.forEach(function(ev){
        var ratio = Math.max(0, Math.min(1, ((ev.start - bar.index * barLen) / barLen)));
        var ex = bx + 18 + ratio * (COLW - 40);
        var st = jpDur(ev.dur);
        if (ev.rest){
          svg.push('<text x="' + ex.toFixed(1) + '" y="' + (midY + 7).toFixed(1) + '" text-anchor="middle" font-family="' + FONT + '" font-size="22" fill="#9B927F">0</text>');
          return;
        }
        var n = ev.cells.length;
        var topY = midY - ((n - 1) * 24) / 2 + 7;
        ev.cells.forEach(function(c, i){
          var cy = topY + i * 24;
          var dg = c.jp.n, acc = c.jp.acc, oct = c.jp.oct;
          if (acc){
            svg.push('<text x="' + (ex - 12).toFixed(1) + '" y="' + (cy - 3).toFixed(1) + '" text-anchor="middle" font-family="' + FONT + '" font-size="12" font-weight="700" fill="#3A3F4D">' + _svgEsc(acc) + '</text>');
          }
          svg.push('<text x="' + ex.toFixed(1) + '" y="' + cy.toFixed(1) + '" text-anchor="middle" font-family="' + FONT + '" font-size="24" font-weight="700" fill="#1B1E26">' + _svgEsc(dg) + '</text>');
          var upN = Math.min(Math.max(oct, 0), 2), dnN = Math.min(Math.max(-oct, 0), 2);
          for (var up = 0; up < upN; up++){
            svg.push('<circle cx="' + ex.toFixed(1) + '" cy="' + (cy - 16 - up * 6).toFixed(1) + '" r="2.1" fill="#1B1E26"/>');
          }
          for (var dn = 0; dn < dnN; dn++){
            svg.push('<circle cx="' + ex.toFixed(1) + '" cy="' + (cy + 15 + dn * 6).toFixed(1) + '" r="2.1" fill="#1B1E26"/>');
          }
        });
        var botY = topY + (n - 1) * 24 + 9;
        for (var u = 0; u < Math.min(st.u, 2); u++){
          svg.push('<line x1="' + (ex - 12).toFixed(1) + '" y1="' + (botY + u * 5).toFixed(1) + '" x2="' + (ex + 12).toFixed(1) + '" y2="' + (botY + u * 5).toFixed(1) + '" stroke="#1B1E26" stroke-width="1.5"/>');
        }
        if (st.aug){
          svg.push('<circle cx="' + (ex + 16).toFixed(1) + '" cy="' + (botY - 13).toFixed(1) + '" r="2" fill="#1B1E26"/>');
        }
        for (var d = 0; d < st.dash; d++){
          svg.push('<text x="' + (ex + 22 + d * 18).toFixed(1) + '" y="' + (midY + 4).toFixed(1) + '" text-anchor="middle" font-family="' + FONT + '" font-size="18" fill="#33384A">—</text>');
        }
      });
    });
  });
  svg.push('<line x1="' + PAD + '" y1="' + (y + 2) + '" x2="' + (W - PAD) + '" y2="' + (y + 2) + '" stroke="#E7E1D5" stroke-width="1"/>');
  svg.push('<text x="' + (W - PAD) + '" y="' + (H - 22) + '" text-anchor="end" font-family="' + FONT + '" font-size="11" fill="#A39A88">谱刻 PICKSCORE · 手机离线简谱长图</text>');
  svg.push('</svg>');
  return { svg: svg.join(''), w: W, h: H };
}

function buildJpPngBlob(cb){
  var host = document.getElementById('jpView');
  var svgEl = host ? host.querySelector('svg') : null;
  if (!svgEl && host){
    // v0.48.0：简谱区在五线谱视图下是懒渲染的；导出前先强制排一次（或注入后端 SVG）
    if (state.jianpuSvg){
      host.innerHTML = state.jianpuSvg;
      jpResetEls(host);
      host._svgSrc = state.jianpuSvg;
    }
    else renderJianpuView(true);
    svgEl = host.querySelector('svg');
  }
  var w, h, xml;
  if (svgEl){
    w = parseFloat(svgEl.getAttribute('width')) || 1120;
    h = parseFloat(svgEl.getAttribute('height')) || 800;
    xml = new XMLSerializer().serializeToString(svgEl);
    if (xml.indexOf('xmlns=') < 0){
      xml = xml.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    }
  } else {
    // 手机离线版：页面里是 HTML 简谱，没有 SVG —— 现场画一张简谱长图
    var simple = buildSimpleJianpuSvg();
    if (!simple) { cb(new Error('还没有简谱可以导出，先等谱面排出来。')); return; }
    w = simple.w; h = simple.h; xml = simple.svg;
  }
  var url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  var done = false;
  function finish(err, blob){
    if (done) return;
    done = true;
    cb(err || null, blob || null);
  }
  var img = new Image();
  img.onload = function(){
    URL.revokeObjectURL(url);
    try{
      var sc = 2;
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(w * sc));
      cv.height = Math.max(1, Math.round(h * sc));
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      cv.toBlob(function(b){
        if (b) finish(null, b);
        else finish(new Error('导出 PNG 失败，可以先用「打印 / 存 PDF」。'));
      }, 'image/png');
    } catch (e){
      finish(e || new Error('导出 PNG 失败'));
    }
  };
  img.onerror = function(){
    URL.revokeObjectURL(url);
    finish(new Error('导出 PNG 失败，可以先用「打印 / 存 PDF」。'));
  };
  img.src = url;
}

function exportJpPng(){
  buildJpPngBlob(function(err, b){
    if (err){
      var m = String(err.message || err);
      alert(/^导出 PNG|^还没有简谱/.test(m) ? m : ('导出 PNG 失败：' + m));
      return;
    }
    download((state.title || '简谱') + '_简谱长图.png', b);
  });
}

function exportMidi(){
  if (!state.notes.length) return;
  var ppq = 960, upq = ppq / gsub();   // 一格的 tick（十六分或三十二分）
  /* v0.24.1：导出前按手补全「实奏时长偏短」的音（与导入端 legatoFill 同一判据）。
     以前直接写 state.notes 的原始 dur：音频转谱来的谱子断奏占比高，导出的 MIDI
     再拖回本站 / 任何 DAW 就是满页三十二分音符 + 休止。拷一份再补，state.notes 不动。 */
  var exp = state.notes.map(function(n){
    var o = {}; for (var k in n) o[k] = n[k]; return o;
  });
  legatoFill(exp, gsub());
  var evts = [];
  exp.forEach(function(n){
    var vOn = Math.max(1, Math.min(127, Math.round(n.vel || 96)));
    evts.push({ tick: n.start * upq, kind: 1, midi: n.midi, vel: vOn });
    evts.push({ tick: (n.start + n.dur) * upq, kind: 0, midi: n.midi, vel: 64 });
  });
  evts.sort(function(a,b){ return a.tick - b.tick || a.kind - b.kind });

  var track = [];
  var us = Math.round(60000000 / (state.bpm || 100));
  // 速度
  track = track.concat([0x00, 0xFF, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
  /* v0.24.1：以前只写速度，不写拍号 / 调号 —— 本站自己导出的 MIDI 再导入时
     3/4、6/8 的谱会被当成 4/4，降号调也会掉回 C。补上两条标准 meta： */
  // 拍号 FF 58 04 nn dd cc bb（dd = log2(分母)，cc = 每击 24 个时钟，bb = 每四分 8 个三十二分）
  var ts = state.timeSig || { beats: 4, unit: 4 };
  var tBeats = Math.max(1, Math.min(32, Math.round(ts.beats || 4)));
  var tUnit = Math.max(1, Math.min(16, Math.round(ts.unit || 4)));
  var tDd = Math.round(Math.log(tUnit) / Math.LN2);
  track = track.concat([0x00, 0xFF, 0x58, 0x04, tBeats, tDd, 24, 8]);
  // 调号 FF 59 02 sf mi（sf：升号为正、降号为负，-7..+7；mi = 0 大调）
  var sf = Math.max(-7, Math.min(7, Math.round(state.keyFifths || 0)));
  track = track.concat([0x00, 0xFF, 0x59, 0x02, sf & 0xff, 0x00]);

  var last = 0;
  evts.forEach(function(e){
    track = track.concat(vlq(e.tick - last));
    track.push(e.kind ? 0x90 : 0x80, e.midi, e.vel);
    last = e.tick;
  });
  track = track.concat([0x00, 0xFF, 0x2F, 0x00]);

  function u32(v){ return [(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff] }
  function u16(v){ return [(v >> 8) & 0xff, v & 0xff] }

  var bytes = [].concat(
    [0x4D,0x54,0x68,0x64], u32(6), u16(0), u16(1), u16(ppq),
    [0x4D,0x54,0x72,0x6B], u32(track.length), track
  );
  download((state.title || 'score') + '.mid', new Blob([new Uint8Array(bytes)], {type:'audio/midi'}));
}

/* ---------- 7. 试听：预合成采样 + 三连音精确摆位 ---------- */
var audioCtx = null;
var bank = {};                 // "音色|采样率|midi" -> AudioBuffer
var bankSig = "";
var tapCtx = null;             /* v0.68.6：琴键试音专用上下文；v0.74.0 起所有即时试音固定走低延迟 interactive 上下文 */

var PIANO_SPEC = [1,.62,.34,.22,.14,.095,.065,.045,.032,.022];
var TIMBRES = {
  piano:    { label:'钢琴',   spec:PIANO_SPEC, attack:.003, decay:.38, sustain:.22, release:.42, bright:9,   brightEnd:2.4, hammer:.55, oct:0,  detune:3 },
  /* v0.69.0：6 种真实钢琴（CC0 / CC-BY 实录），合成参数只做无样本时的兜底，按琴型听感略作区分 */
  steinway:     { label:'施坦威 B 型三角', spec:PIANO_SPEC, attack:.003, decay:.41, sustain:.20, release:.47, bright:8.4,  brightEnd:2.7, hammer:.58, oct:0, detune:3 },
  kawai_grand:  { label:'卡瓦依三角',     spec:PIANO_SPEC, attack:.003, decay:.41, sustain:.21, release:.45, bright:9.2,  brightEnd:2.5, hammer:.55, oct:0, detune:3 },
  yamaha_grand: { label:'雅马哈 C5 三角',  spec:PIANO_SPEC, attack:.003, decay:.40, sustain:.20, release:.46, bright:9.4,  brightEnd:2.5, hammer:.56, oct:0, detune:3 },
  yamaha_hall:  { label:'雅马哈音乐厅三角', spec:PIANO_SPEC, attack:.003, decay:.44, sustain:.21, release:.50, bright:8.8, brightEnd:2.8, hammer:.54, oct:0, detune:3 },
  kawai:        { label:'卡瓦依立式',     spec:PIANO_SPEC, attack:.003, decay:.37, sustain:.19, release:.42, bright:8.8,  brightEnd:2.5, hammer:.52, oct:0, detune:3 },
  knight:       { label:'奈特立式',       spec:PIANO_SPEC, attack:.003, decay:.35, sustain:.18, release:.40, bright:9.6,  brightEnd:2.3, hammer:.58, oct:0, detune:3 },
  /* v0.77.0：新增 2 套真实钢琴 + 11 种键盘 / 管弦 / 其他音色（离线真实采样优先，合成参数仅作缺失兜底） */
  yamaha_upright: { label:'雅马哈立式',      spec:PIANO_SPEC, attack:.003, decay:.36, sustain:.19, release:.43, bright:8.7,  brightEnd:2.5, hammer:.53, oct:0, detune:4 },
  kawai_legacy:   { label:'卡瓦依三角·经典', spec:PIANO_SPEC, attack:.003, decay:.42, sustain:.21, release:.47, bright:8.9,  brightEnd:2.6, hammer:.56, oct:0, detune:3 },
  bright_grand:   { label:'明亮三角钢琴',    spec:PIANO_SPEC, attack:.003, decay:.40, sustain:.20, release:.46, bright:10.5, brightEnd:2.5, hammer:.62, oct:0, detune:3 },
  electric_grand: { label:'电三角钢琴',      spec:[1,.46,.20,.10,.06,.03,.015], attack:.003, decay:.72, sustain:.26, release:.46, bright:8.6,  brightEnd:3.0, hammer:.28, oct:0, detune:4 },
  honkytonk:      { label:'酒吧钢琴',        spec:PIANO_SPEC, attack:.003, decay:.34, sustain:.18, release:.40, bright:9.8,  brightEnd:2.4, hammer:.62, oct:0, detune:8 },
  harpsichord:    { label:'羽管键琴',        spec:[1,.35,.25,.12,.08,.05,.03], attack:.002, decay:.42, sustain:.12, release:.25, bright:12.0, brightEnd:3.4, hammer:.50, oct:0, detune:2 },
  church_organ:   { label:'教堂管风琴',      spec:[1,.55,.40,.30,.25,.18,.14,.10,.08], attack:.04, decay:.12, sustain:.82, release:.35, bright:5.6, brightEnd:3.6, hammer:0, oct:0, detune:3 },
  orchestral_harp:{ label:'竖琴',            spec:[1,.40,.28,.16,.10,.06,.04], attack:.002, decay:.55, sustain:.12, release:.55, bright:10.5, brightEnd:3.2, hammer:.40, oct:0, detune:2 },
  violin:         { label:'小提琴',          spec:[1,.55,.38,.26,.18,.12,.08,.05,.03], attack:.07, decay:.22, sustain:.78, release:.28, bright:7.2, brightEnd:4.2, hammer:0, oct:0, detune:5 },
  cello:          { label:'大提琴',          spec:[1,.55,.40,.28,.20,.14,.09,.06,.04], attack:.08, decay:.25, sustain:.80, release:.32, bright:5.0, brightEnd:4.0, hammer:0, oct:0, detune:4 },
  flute:          { label:'长笛',            spec:[1,.22,.10,.04,.02,.01], attack:.03, decay:.18, sustain:.78, release:.22, bright:5.2, brightEnd:3.8, hammer:0, oct:0, detune:2 },
  clarinet:       { label:'单簧管',          spec:[1,.48,.28,.14,.08,.04,.02], attack:.025, decay:.15, sustain:.80, release:.20, bright:6.2, brightEnd:3.8, hammer:0, oct:0, detune:1 },
  vibraphone:     { label:'颤音琴',          spec:[1,.12,.55,.14,.28,.08,.14,.04], attack:.002, decay:.75, sustain:.30, release:.70, bright:7.0, brightEnd:5.0, hammer:.20, oct:0, detune:2 },
  epiano:   { label:'电钢琴', spec:[1,.34,.14,.07,.04,.02,.012],                   attack:.004, decay:.88, sustain:.34, release:.60, bright:7,   brightEnd:3.2, hammer:.14, oct:0,  detune:5 },
  strings:  { label:'弦乐',   spec:[1,.55,.38,.26,.18,.12,.08,.05,.03],            attack:.10,  decay:.28, sustain:.76, release:.90, bright:4.6, brightEnd:3.6, hammer:0,   oct:0,  detune:9 },
  guzheng:  { label:'古筝',   spec:[1,.50,.42,.24,.16,.10,.06,.04],                attack:.002, decay:.50, sustain:.14, release:.45, bright:11,  brightEnd:3.0, hammer:.45, oct:0,  detune:2 },
  musicbox: { label:'八音盒', spec:[1,.12,.62,.10,.30,.07,.16,.04],                attack:.002, decay:.50, sustain:.08, release:.80, bright:13,  brightEnd:6.5, hammer:.30, oct:0,  detune:1 }
};

var synth = {
  playing:false, pending:false, paused:false, loadToken:0, timer:null, master:null,
  t0:0, base:0,                  // 本次起播的音频基准时钟与起播秒（暂停后恢复跟播要复用）
  endedNaturally:false,          // 仅当本次播放自然放到末尾（不是切音色/拖进度/手动停）才置 true
  timbre:'piano', speed:1, metronome:false, loop:false, loopPass:0,
  lookahead:1.8, pumpMs:90, lateStarts:0, lateMaxMs:0,
  keyEvs:null                    // v0.30.0：本次试听亮键排程 [{t, e, midi, hand}]（相对 t0）
};

/* ---------- 7.1 真实音源：Salamander 钢琴 + MIDI.js GM 音色库 ----------
   合成音色再怎么调都有电子味。这里直接拉真实录音：
   钢琴用 Salamander Grand Piano（逐键实录，每 3 个半音一个样本，
   中间的音用 playbackRate 变调，最多偏 1 个半音）；
   其余音色走 MIDI.js 的 GM 音色库。任何一个取不到就静默退回合成。 */
var SAMPLER = {
  piano:        { engine:'salamander' },
  /* v0.69.0：6 种真实钢琴走本地离线采样；本地缺失时回退到后端 / Salamander 三角钢琴 */
  steinway:     { engine:'salamander' },
  kawai_grand:  { engine:'salamander' },
  yamaha_grand: { engine:'salamander' },
  yamaha_hall:  { engine:'salamander' },
  kawai:        { engine:'salamander' },
  knight:       { engine:'salamander' },
  yamaha_upright: { engine:'salamander' },
  kawai_legacy:   { engine:'salamander' },
  bright_grand:   { engine:'midi', inst:'bright_acoustic_piano' },
  electric_grand: { engine:'midi', inst:'electric_grand_piano' },
  honkytonk:      { engine:'midi', inst:'honky-tonk_piano' },
  harpsichord:    { engine:'midi', inst:'harpsichord' },
  church_organ:   { engine:'midi', inst:'church_organ' },
  orchestral_harp:{ engine:'midi', inst:'orchestral_harp' },
  violin:         { engine:'midi', inst:'violin' },
  cello:          { engine:'midi', inst:'cello' },
  flute:          { engine:'midi', inst:'flute' },
  clarinet:       { engine:'midi', inst:'clarinet' },
  vibraphone:     { engine:'midi', inst:'vibraphone' },
  epiano:   { engine:'midi', inst:'electric_piano_1' },
  strings:  { engine:'midi', inst:'string_ensemble_1' },
  guzheng:  { engine:'midi', inst:'koto' },
  musicbox: { engine:'midi', inst:'music_box' }
};
var SALA_URL = 'https://tonejs.github.io/audio/salamander/';
var MIDI_URL = 'https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/MusyngKite/';
var REAL_ON = true;
var realBank = {}, realPending = {}, realOff = {};
/* v0.24.0：realOff 不再是「一次失败，整场作废」。值 = 解禁时间戳；到点后允许重新探一次。
   以前只要有一次探测撞上超时（比如后端正在忙 / 刚重启），这个音色整场会话都只能用合成音。 */
var REAL_OFF_TTL = 12000;
function isRealOff(timbre){ return !!realOff[timbre] && Date.now() < realOff[timbre] }

function anchorMidi(m){ return Math.max(21, Math.min(108, 21 + Math.round((m - 21) / 3) * 3)) }
var FLAT_NAME = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
var SHARP_NAME = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
function midiName(m){ return FLAT_NAME[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1) }

function anchorUrls(timbre, a){
  var sp = SAMPLER[timbre] || SAMPLER.piano, out = [];
  var oct = Math.floor(a / 12) - 1, pc = ((a % 12) + 12) % 12;
  /* v0.68.0：随安装包 / PWA 分发的离线真实音色优先（MP3，5 音色 × 30 锚点），
     手机断网、无后端也能用真实乐器采样，不再退回合成音。 */
  out.push('./samples/' + timbre + '/' + a + '.mp3');
  /* 同源本地音色次之（v0.23.0）：本地后端用 SoundFont 渲染同一套锚点样本（3 个半音一个），
     毫秒级到手；纯静态托管 / 后端没装音色库时 404，自动接着走下面的外网地址。 */
  out.push(apiUrl('/api/sample/') + encodeURIComponent(timbre) + '/' + a);
  if (sp.engine === 'salamander'){
    out.push(SALA_URL + SHARP_NAME[pc].replace('#', 's') + oct + '.mp3');
    out.push(MIDI_URL + 'acoustic_grand_piano-mp3/' + midiName(a) + '.mp3');
  } else {
    out.push(MIDI_URL + sp.inst + '-mp3/' + midiName(a) + '.mp3');
  }
  return out;
}

function setTip(t){
  var e = document.getElementById('loadTip');
  if (e) e.textContent = t || '';
}

function fetchArray(url, ms){
  var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = ctl ? setTimeout(function(){ try { ctl.abort() } catch(e){} }, ms || 15000) : null;
  var opt = { mode:'cors' };
  if (ctl) opt.signal = ctl.signal;
  return fetch(url, opt).then(function(r){
    if (!r.ok) throw new Error('http ' + r.status);
    return r.arrayBuffer();
  }).then(function(ab){
    if (timer) clearTimeout(timer);
    return ab;
  }, function(e){
    if (timer) clearTimeout(timer);
    throw e;
  });
}

/* 立体声降成单声道：内存直接省一半，钢琴也不需要立体声宽度 */
function toMono(ctx, buf){
  if (buf.numberOfChannels < 2) return buf;
  var len = buf.length, out = ctx.createBuffer(1, len, buf.sampleRate);
  var d = out.getChannelData(0), chs = [], c, i, sum;
  for (c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  for (i = 0; i < len; i++){
    sum = 0;
    for (c = 0; c < chs.length; c++) sum += chs[c][i];
    d[i] = sum / chs.length;
  }
  return out;
}

/* 同一个 URL 的字节只取一次：可达性探针下到的样本直接留给 loadSample 用，不白下一遍。
   失败的不缓存（下次还能重试）。 */
var urlBufs = {};
function getUrlBuf(url, ms){
  if (urlBufs[url]) return urlBufs[url];
  var p = fetchArray(url, ms);
  urlBufs[url] = p;
  p.then(null, function(){ try { delete urlBufs[url] } catch(e){} });
  return p;
}

/* 音源站通不通，每个音色只探一次：按 anchorUrls 的顺序拿 A4 试，单地址 2.6 秒超时。
   全挂就把这个音色标成 realOff —— 以前 29 个锚点 × 2 个地址 × 15 秒串着等，
   用户看到的是「正在取真实音色 4/29」卡两分钟以上。 */
var realProbe = {};
function probeReal(timbre){
  var cached = realProbe[timbre];
  /* 成功的探针结果一直复用；失败的只在 realOff 有效期内复用，过期重新探（见 REAL_OFF_TTL） */
  if (cached && (!cached.failed || isRealOff(timbre))) return cached;
  if (typeof fetch !== 'function'){
    var nof = Promise.resolve(false); nof.failed = true;
    realProbe[timbre] = nof; realOff[timbre] = Date.now() + REAL_OFF_TTL; return nof;
  }
  var urls = anchorUrls(timbre, 69);
  function tryAt(i){
    if (i >= urls.length) return Promise.resolve(false);
    return getUrlBuf(urls[i], 4000).then(function(){ return true }, function(){ return tryAt(i + 1) });
  }
  var p = tryAt(0).then(function(ok){
    p.failed = !ok;
    if (ok) delete realOff[timbre]; else realOff[timbre] = Date.now() + REAL_OFF_TTL;
    return ok;
  });
  realProbe[timbre] = p;
  return p;
}

function loadSample(ctx, timbre, a){
  var k = timbre + '|' + a;
  if (realBank[k]) return Promise.resolve(realBank[k]);
  if (realPending[k]) return realPending[k];
  var urls = anchorUrls(timbre, a);
  function tryAt(i){
    if (i >= urls.length) return Promise.reject(new Error('no sample'));
    return getUrlBuf(urls[i], 8000).then(function(ab){
      /* decodeAudioData 会 detach 传进去的 ArrayBuffer（v0.24.0）。urlBufs 里缓存的是同一份字节，
         直接传会使缓存作废：一旦某次解码失败或重试，这个锚点以后永远解不出来 → 那些音永远合成音。
         所以每次解码都喂一份拷贝，缓存原样保留，重试永远有效。 */
      var copy = ab.slice(0);
      return new Promise(function(res, rej){ ctx.decodeAudioData(copy, res, rej) });
    }).then(function(buf){
      var mono = toMono(ctx, buf);
      realBank[k] = mono;
      return mono;
    }, function(){ return tryAt(i + 1) });
  }
  var p = tryAt(0);
  realPending[k] = p;
  p.then(function(){ delete realPending[k] }, function(){ delete realPending[k] });
  return p;
}

/* 取齐整曲要用的锚点样本：4 路并发，失败不计较（该音退回合成） */
function loadRealFor(ctx, timbre, midis, onTick){
  if (!REAL_ON || isRealOff(timbre) || typeof fetch !== 'function') return Promise.resolve(0);
  return probeReal(timbre).then(function(ok){
    if (!ok) return 0;
    var anchors = [], seen = {}, i, a;
    for (i = 0; i < midis.length; i++){
      a = anchorMidi(midis[i]);
      if (!seen[a]){ seen[a] = 1; anchors.push(a) }
    }
    var total = anchors.length, done = 0, fail = 0, q = anchors.slice();
    /* v0.68.3：手机端同时解码 4 个 MP3 会和试听抢 CPU；降到 2 路，播放中再隔 35ms 再解下一个，
       把解码摊平，避免正好在播放密集段落时卡一下。 */
    var mobile = _isMobileRuntime();
    function worker(){
      if (!q.length) return Promise.resolve();
      var m = q.shift();
      var gap = (mobile && synth.playing && !synth.paused) ? new Promise(function(r){ setTimeout(r, 35) }) : Promise.resolve();
      return gap.then(function(){ return loadSample(ctx, timbre, m) }).then(function(){ done++ }, function(){ fail++ }).then(function(){
        if (onTick) onTick(done + fail, total);
        return worker();
      });
    }
    var ws = [];
    var nPar = mobile ? 2 : 4;
    for (i = 0; i < nPar; i++) ws.push(worker());
    return Promise.all(ws).then(function(){
      if (!done) realOff[timbre] = Date.now() + REAL_OFF_TTL;     /* 整批取不到：先歇 12 秒再试（不是永久拉黑） */
      return done;
    });
  });
}

/* v0.68.3：移动端用 latencyHint:'playback'——让浏览器选更大更稳的输出缓冲，优先不爆音 / 不断音，
   而不是最低延迟（试听是长音频播放，几十毫秒延迟无所谓）。不支持选项的老浏览器自动退回默认构造。 */
function _newAudioCtx(AC){
  if (!AC) return null;
  if (_isMobileRuntime()){
    try { return new AC({ latencyHint: 'playback' }) } catch(e){}
  }
  try { return new AC() } catch(e){ return null }
}

/* 谱子出来后闲时预热：先把默认音色的采样拉进内存，点「试听」就不用等 */
function warmReal(){
  if (!REAL_ON || typeof fetch !== 'function') return;
  if (!state.notes || !state.notes.length) return;
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!audioCtx || audioCtx.state === 'closed'){ audioCtx = _newAudioCtx(AC); if (!audioCtx) return }
  var mids = [], seen = {}, i, m;
  for (i = 0; i < state.notes.length; i++){
    m = state.notes[i].midi;
    if (!seen[m]){ seen[m] = 1; mids.push(m) }
  }
  loadRealFor(audioCtx, synth.timbre, mids, null);
}

/* v0.74.0：连接 MIDI 时就把当前音色 / 谱面用到的真实采样预热到低延迟上下文，
   第一下按键不再等 fetch + decode，避免「刚连上第一声慢半拍」的假高延迟。 */
function warmTapSamples(){
  /* v0.80.0：MIDI 音色扩展启用时，连接即预载当前音色的 88 键全音域（30 组锚点），
     不再只载谱面用到的音，避免弹着弹着掉回合成音。关闭扩展时保留旧的谱面音预热。 */
  if (typeof midiExt !== 'undefined' && midiExt && midiExt.enabled && typeof midiExtPreload === 'function'){
    return midiExtPreload(synth.timbre || 'piano').catch(function(){ return 0 });
  }
  var ctx = previewTapCtx();
  if (!ctx || !REAL_ON || isRealOff(synth.timbre) || typeof fetch !== 'function') return Promise.resolve(0);
  var mids = [], seen = {}, i, m;
  if (state.notes && state.notes.length){
    for (i = 0; i < state.notes.length; i++){ m = state.notes[i].midi; if (m != null && !seen[m]){ seen[m] = 1; mids.push(m) } }
  }
  if (!mids.length) mids = [48, 60, 72];
  return loadRealFor(ctx, synth.timbre, mids, null).catch(function(){ return 0 });
}

/* 一个音该用哪段采样：真实样本优先，否则合成，再按 12 平均律变调 */
function pickSample(ctx, T, timbre, midi){
  var a = anchorMidi(midi), k = timbre + '|' + a;
  if (realBank[k]) return { buf: realBank[k], rate: Math.pow(2, (midi - a) / 12), real: true };
  return { buf: getSample(ctx, T, midi), rate: 1, real: false };
}


function makeClickBuffer(ctx){
  /* 节拍器的木鱼：短促带噪声的正弦，做一次就复用 */
  var len = Math.floor(ctx.sampleRate * 0.08);
  var buf = ctx.createBuffer(1, len, ctx.sampleRate);
  var d = buf.getChannelData(0);
  for (var i = 0; i < len; i++){
    var t = i / ctx.sampleRate;
    d[i] = Math.sin(2*Math.PI*820*t) * Math.exp(-t*55) * 0.9
         + (Math.random()*2 - 1) * Math.exp(-t*140) * 0.35;
  }
  return buf;
}

function makeImpulse(ctx, seconds, curve, channels){
  /* 程序化生成混响脉冲响应：指数衰减噪声，省得外挂外部音源文件。
     v0.68.3：移动端传 channels=1（单声道混响脉冲），卷积 CPU 直接减半，听感几乎一致。 */
  var rate = ctx.sampleRate, len = Math.floor(rate * seconds), nch = channels || 2;
  var buf = ctx.createBuffer(nch, len, rate);
  for (var ch = 0; ch < nch; ch++){
    var d = buf.getChannelData(ch);
    for (var i = 0; i < len; i++){
      var t = i / len;
      d[i] = (Math.random()*2 - 1) * Math.pow(1 - t, curve);
    }
  }
  return buf;
}

function makeSoftClip(ctx, oversample){
  /* 软限幅：tanh 曲线，超过 0.7 之后逐渐压平，防止大和弦爆音。
     v0.68.3：整条母线做 4x 过采样在手机上很吃 CPU，移动端改用 oversample='none'，
     桌面仍保留 4x；轻微软削波的混叠在这里听不出来，但省下大量音频线程开销。 */
  var n = 2048, curve = new Float32Array(n);
  for (var i = 0; i < n; i++){
    var x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(1.7 * x) / Math.tanh(1.7);
  }
  var ws = ctx.createWaveShaper();
  ws.curve = curve;
  ws.oversample = oversample || '4x';
  return ws;
}

function syncPlayBtn(){
  var b = document.getElementById('btnPlay');
  if (!b) return;
  if (synth.pending){
    b.innerHTML = '<span class="playing-dot"></span>取音色…';
    b.classList.add('primary');
    if (typeof syncMobileDock === 'function') syncMobileDock();
    return;
  }
  /* 分谱时试听也只放那一只手，按钮上写明白，免得以为是没声了 */
  var lab = '▶ 试听';
  if (state.handMode === 'right') lab = '▶ 试听 · 右手';
  else if (state.handMode === 'left') lab = '▶ 试听 · 左手';
  b.innerHTML = synth.playing
    ? (synth.paused ? '▶ 继续' : '<span class="playing-dot"></span>⏸ 暂停')
    : lab;
  b.classList.toggle('primary', synth.playing);
  var st = document.getElementById('btnStop');
  if (st) st.disabled = !synth.playing;
  if (typeof syncMobileDock === 'function') syncMobileDock();
}

/* 暂停 / 继续：直接挂起 AudioContext —— 音频时钟、已排的音符、跟播用的 currentTime
   会一起冻住，恢复后从同一毫秒接上，不用重新取音色。 */
function pauseAudio(){
  if (!synth.playing || synth.paused || !audioCtx) return;
  synth.paused = true;
  if (follow.raf){ try { (follow.caf || cancelAnimationFrame)(follow.raf) } catch(e){} follow.raf = 0 }
  try { audioCtx.suspend() } catch(e){}
  syncPlayBtn();
}

function resumeAudio(){
  if (!synth.playing || !synth.paused || !audioCtx) return;
  synth.paused = false;
  /* v0.53.0：等音暂停后按了暂停再继续 → 直接放行这一拍，避免时钟恢复但练习还停在等音状态 */
  if (typeof practice !== 'undefined' && practice && practice.waiting){
    practice.waiting = false;
    var b0 = document.getElementById('prBar');
    if (b0) b0.classList.remove('pr-wait');
  }
  try { audioCtx.resume() } catch(e){}
  followStart(audioCtx, synth.t0, synth.base);
  syncPlayBtn();
}

/* 试听主按钮：没放 → 开始；在放 → 暂停；暂停 → 继续；取音色途中点 → 取消 */
function togglePlay(){
  if (!state.notes || !state.notes.length){
    alert('还没有音符可以试听，先传一段音频或 MIDI。');
    return;
  }
  if (synth.pending){ stopAudio(); return }
  if (synth.playing){
    if (synth.paused) resumeAudio(); else pauseAudio();
    return;
  }
  if (wf.editOn) wfEditSet(false);   /* 试听时退出瀑布流改谱，回到常规下落动画 */
  synth.loopPass = 0;
  playNoteSequence();
}

function ensureCtx(){
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!audioCtx || audioCtx.state === 'closed'){ audioCtx = _newAudioCtx(AC); if (!audioCtx) return null; bank = {}; bankSig = "" }
  /* v0.68.6：试听暂停时主 AudioContext 被 suspend，里面还排着未来 2.6s 的音符；
     普通点琴键 / 连接设备等操作不能顺手把它 resume，否则会把残留排程整段放出来。 */
  if (audioCtx.state === 'suspended' && !(typeof synth !== 'undefined' && synth && synth.playing && synth.paused)){
    try { audioCtx.resume() } catch(e){}
  }
  return audioCtx;
}

/* v0.74.0：实体键盘 / 屏幕琴键的即时试音固定走独立的 interactive 音频上下文。
   主试听在移动端用 latencyHint:'playback' 换取长音频稳定，但那是几十到上百毫秒的输出缓冲，
   直接拿来弹 MIDI 会明显跟手慢；这里独立建低延迟上下文（与主上下文同采样率，复用同一份采样），
   主试听暂停 / 播放都不影响即时弹奏的响应。 */
function previewTapCtx(){
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!tapCtx || tapCtx.state === 'closed'){
    var opts = { latencyHint: 'interactive' };
    /* v0.74.0：不再强制写 sampleRate——让新上下文直接走设备默认采样率，Chromium 才走低延迟输出通路；沿用旧值会在部分环境把 currentTime 冻住。 */
    try { tapCtx = new AC(opts); }
    catch(e){ try { tapCtx = new AC({ latencyHint: 'interactive' }); } catch(e2){ tapCtx = new AC(); } }
  }
  if (tapCtx && tapCtx.state === 'suspended'){ try { tapCtx.resume() } catch(e){} }
  return tapCtx;
}

function stopAudio(){
  synth.loadToken = (synth.loadToken || 0) + 1;   /* 让还在路上的音色请求作废 */
  synth.pending = false;
  synth.paused = false;
  synth.endedNaturally = false;
  if (synth.timer){ clearInterval(synth.timer); synth.timer = null }
  var ctx = audioCtx, m = synth.master;
  synth.playing = false;
  synth.master = null;
  synth.keyEvs = null;
  var vw = document.getElementById('vkbWrap');
  if (vw) vw.classList.remove('sticky');
  if (typeof vkbClear === 'function'){ try { vkbClear() } catch(e){} }
  if (typeof practiceClearTargets === 'function'){ try { practiceClearTargets() } catch(e){} }
  if (typeof practiceWaitAbort === 'function'){ try { practiceWaitAbort() } catch(e){} }
  if (ctx && ctx.state === 'suspended'){ try { ctx.resume() } catch(e){} }   /* 等音停住时按停止：别把 AudioContext 留在挂起态 */
  if (typeof practiceHeatMark === 'function'){ try { practiceHeatMark(null) } catch(e){} }
  if (typeof wfClear === 'function'){ try { wfClear() } catch(e){} }
  if (typeof midiStopVoices === 'function'){ try { midiStopVoices(0.04) } catch(e){} }   /* v0.55.0：停播时顺手收掉 MIDI 试音声部，避免残留拖音 */
  try { followStop() } catch(e){}
  syncPlayBtn();
  if (!ctx || !m) return;
  /* 先淡出 80 ms 再断开，硬切会有爆音 */
  try {
    var now = ctx.currentTime;
    m.gain.cancelScheduledValues(now);
    m.gain.setValueAtTime(Math.max(0.0001, m.gain.value || 0.0001), now);
    m.gain.linearRampToValueAtTime(0.0001, now + 0.08);
  } catch(e){}
  setTimeout(function(){ try { m.disconnect() } catch(e){} }, 150);
}

/* 单音采样：加性合成，每阶谐波各自衰减、越高衰减越快——钢琴"亮起再变暗"的成因就在这里。
   每个谐波用复数递推代替 Math.sin（快好几倍），采样做一次缓存；
   播放时一个音只要 BufferSource + Gain 两个节点。
   原来每个音六个节点、密集十六分每秒十几个音，弱机器上必然卡。 */
function buildSample(ctx, T, midi, secs){
  var sr = ctx.sampleRate;
  var longBuf = secs && secs > 1.3;
  if (longBuf) sr = Math.min(sr, 32000);   /* v0.33.0 长衰减采样：32 kHz 对钢琴泛音够用，省一半内存和算力 */
  var f0 = 440 * Math.pow(2, (midi - 69) / 12) * Math.pow(2, (T.oct || 0) / 12);
  secs = Math.max(0.2, secs || 1.25);
  var len = Math.max(512, Math.floor(sr * secs));
  var buf = ctx.createBuffer(1, len, sr);
  var d = buf.getChannelData(0);
  var spec = T.spec || [1];

  var B = 0.00018;                    // 弦的非谐性：高次谐波被拉高一点点，钢琴味来自这里
  var wr = [], wi = [], ap = [], dp = [], fr = [];
  for (var h = 1; h <= spec.length; h++){
    if (spec[h - 1] < 0.035) break;   // 幅度小到听不出来的谐波直接不做
    var fh = f0 * h * Math.sqrt(1 + B * h * h);
    if (fh > sr * 0.45) break;
    var w = 2 * Math.PI * fh / sr;
    fr.push(fh);
    wr.push(Math.cos(w)); wi.push(Math.sin(w));
    ap.push(spec[h - 1]);
    var tau = Math.max(0.03, (T.decay || .4) * Math.pow(h, -0.62) * 1.7);
    dp.push(Math.exp(-1 / (tau * sr)));
  }
  var nh = wr.length;
  if (!nh){ d[0] = 0; return buf }

  /* 弦乐这类本身是长音的音色：在平段做整周期循环（v0.33.0 修成真正无缝）。
     v0.31.1 的钢琴「冻结谐波 + 循环」已经撤掉：非谐泛音在循环缝上相位对不上 → 每圈咔一下 + 音量不降，
     听着就是嗡嗡嗡。钢琴/电钢/古筝/八音盒这类自然衰减音色改为直接生成够长的衰减采样（secs 参数，见 voice()）。 */
  var flatA = 0, flatB = 0, wrH = null, wiH = null;
  if ((T.sustain || 0) >= 0.6){
    var loops = Math.max(1, Math.round(0.45 * f0));
    flatA = Math.floor(sr * 0.42);
    /* 循环段长取整数采样 N；循环段内每个谐波每 N 个采样正好转整数圈（频率量化到 m_k·sr/N）→ 首尾逐样本相等 */
    var N = Math.max(64, Math.round(loops * sr / f0));
    flatB = flatA + N;
    if (flatB <= len - Math.floor(sr * 0.1)){
      wrH = []; wiH = [];
      for (var kk = 0; kk < nh; kk++){
        var cyc = Math.max(1, Math.round(fr[kk] * N / sr));
        var w2 = 2 * Math.PI * cyc / N;
        wrH.push(Math.cos(w2)); wiH.push(Math.sin(w2));
      }
    } else { flatA = 0; flatB = 0 }
  }

  var ak = ap.slice();
  var cr = new Float64Array(nh), ci = new Float64Array(nh);
  for (var q = 0; q < nh; q++){ cr[q] = 1; ci[q] = 0 }
  var atkLen = Math.max(1, Math.floor(Math.max(0.0012, T.attack || .003) * sr));
  var fadeLen = Math.max(64, Math.floor(sr * 0.10));
  var peak = 0;
  for (var i = 0; i < len; i++){
    var hold = (flatB > flatA && i >= flatA && i < flatB);
    var rw = hold ? wrH : wr, iw = hold ? wiH : wi;
    var s = 0;
    for (var k = 0; k < nh; k++){
      s += ak[k] * ci[k];
      var nr = cr[k] * rw[k] - ci[k] * iw[k];
      ci[k] = cr[k] * iw[k] + ci[k] * rw[k];
      cr[k] = nr;
      if (!hold) ak[k] *= dp[k];
    }
    var g = i < atkLen ? (i / atkLen) : 1;
    if (i > len - fadeLen){ g *= (len - i) / fadeLen }
    var v = s * g;
    d[i] = v;
    if (v > peak) peak = v; else if (-v > peak) peak = -v;
  }

  /* 击弦噪声：一阶低通滤过的白噪，铺在音头 60 ms 内 */
  if ((T.hammer || 0) > 0.01){
    var cut = Math.min(0.92, Math.max(0.12, (f0 * 5.5) / sr));
    var z = 0, hl = Math.floor(sr * 0.06), hk = T.hammer * 0.32;
    for (var j = 0; j < hl && j < len; j++){
      z += cut * ((Math.random()*2 - 1) - z);
      d[j] += z * hk * Math.exp(-j / (sr * 0.018));
    }
  }

  if (peak > 0.0001){ var sc = 0.85 / peak; for (var q2 = 0; q2 < len; q2++) d[q2] *= sc }
  buf._loopA = flatA; buf._loopB = flatB;
  return buf;
}

function getSample(ctx, T, midi, secs){
  var sig = (T.label || 'x') + '|' + ctx.sampleRate;
  if (sig !== bankSig){ bank = {}; bankSig = sig }
  secs = secs || 1.25;
  var key = sig + '|' + midi + (secs > 1.3 ? '|D' + Math.round(secs * 10) : '');
  var b = bank[key];
  if (!b){ b = buildSample(ctx, T, midi, secs); bank[key] = b }
  return b;
}

function velGain(v){
  var x = (v == null ? 80 : v);
  if (x > 1.5) x = x / 127;          // 后端给的是 0–127
  return Math.max(0.28, Math.min(1.20, 0.28 + x * 1.05));
}

/* 格 → 秒 的映射。优先级：拍点网格（gridTimes，最准）> 逐小节 BPM > 全局 BPM。
   gridTimes 是后端拍点的真实秒数（每拍一个数），格 u 落在下标 u/4 处做线性插值，
   所以 1.00× 的时间轴和原曲演奏是同一根尺子 —— 逐小节 BPM 是它的粗采样，
   整首会累计偏 2% 左右。注意 tOf 已经乘过试听倍速。 */
function makeTimeMap(bpm, timeSig, tempos, speed, grid){
  var beatsN = (timeSig && timeSig.beats) || 4;
  var unitD  = (timeSig && timeSig.unit) || 4;
  var sb = gsub();
  // 一小节 = beats × (4/unit) 个四分音符，再乘每拍格数。
  // 原来写成 `beatsN * sb * 4 / (unitD === 8 ? 8 : 4)`，在 2/2、4/2 这类
  // 以二分音符为单位的拍子上会算成一半，小节线和 finish() 对不上。
  var barLen = Math.max(sb, Math.round(beatsN * 4 / unitD * sb));
  var sp = speed || 1;
  function barBpm(i){
    if (tempos && tempos.length){
      return tempos[Math.min(tempos.length - 1, Math.max(0, i))] || bpm || 100;
    }
    return bpm || 100;
  }
  var useGrid = !!(grid && grid.length > 2 && grid[grid.length - 1] > 0);
  function gridT(u){
    var j = u / sb;
    if (j <= 0) return grid[0] * j;
    var i0 = Math.floor(j);
    if (i0 >= grid.length - 1) i0 = grid.length - 2;
    var f = j - i0;
    return grid[i0] + (grid[i0 + 1] - grid[i0]) * f;
  }
  return {
    barLen: barLen,
    grid: useGrid,
    tOf: function(u){
      if (useGrid) return gridT(u) / sp;
      if (!(u > 0)) return u * (60 / barBpm(0)) / sb / sp;
      var bar = Math.floor(u / barLen), off = u - bar * barLen, t = 0, i;
      for (i = 0; i < bar; i++) t += barLen * (60 / barBpm(i)) / sb / sp;
      return t + off * (60 / barBpm(bar)) / sb / sp;
    }
  };
}

/* 真实秒 → 记谱格（tOf 的逆算）。踏板区间是「秒」，要回到格号才能过时间轴 */
function secToUnits(tm, t, hi){
  hi = Math.max(16, hi || 0);
  var lo = 0, it = 0;
  if (tm.tOf(hi) <= t) return hi;
  while (hi - lo > 0.5 && it++ < 60){
    var mid = (lo + hi) / 2;
    if (tm.tOf(mid) <= t) lo = mid; else hi = mid;
  }
  return lo;
}

/* 把量化网格换成真实播放时刻。三连音在网格里是 1/1/2 的近似，
   直接用会听成"前赶后拖"的摇摆感，这里按 1/3 拍精确摆位。 */
/* 装饰记号 → 实际发声的音型。谱面上画的是符号，试听得把它「演奏」出来：
   颤音是主音与上方二度来回，波音是三下带过，回音是上下绕一圈。 */
function ornEvents(midi, vel, t, dur, kind){
  var v = Math.round(vel * 0.78), o = [];
  function push(st, ln, m, vv){ o.push({ t: st, dur: Math.max(0.035, ln), midi: m, vel: vv }) }
  if (kind === 'trill'){
    /* 收尾 20% 落回主音，不然后面接不上，听着像没弹完 */
    var tail = Math.min(0.18, dur * 0.2);
    var body = Math.max(0.10, dur - tail);
    var n = Math.max(4, Math.round(body * 13));       // 约 13 次/秒
    var step = body / n;
    for (var i = 0; i < n; i++){
      o.push({ t: t + i * step, dur: step * 0.92,
               midi: (i % 2) ? midi + 2 : midi, vel: v });
    }
    push(t + body, Math.max(0.05, tail * 0.95), midi, vel);
  } else if (kind === 'umordent' || kind === 'mordent'){
    var ln = Math.min(dur * 0.5, 0.13), s1 = ln / 3;
    var alt = (kind === 'umordent') ? midi + 2 : midi - 1;
    push(t, s1 * 0.95, midi, v);
    push(t + s1, s1 * 0.95, alt, v);
    push(t + 2 * s1, Math.max(0.05, dur - 2 * s1), midi, vel);
  } else if (kind === 'turn'){
    var lt = Math.min(dur * 0.55, 0.18), q = lt / 4;
    push(t, q * 0.95, midi + 2, v);
    push(t + q, q * 0.95, midi, v);
    push(t + 2 * q, q * 0.95, midi - 1, v);
    push(t + 3 * q, Math.max(0.06, dur - 3 * q), midi, vel);
  }
  return o;
}

/* 左右手判据（HAND_SPLIT / handOfMidi / splitHands）v0.23.0 起挪到 §2 MIDI 解析 里定义：
   midiToUnitNotes 的断奏时值补全（legatoFill）也要用同一套判据，
   而只抽 §0+§2 的回归脚本（_midi2notes.js 等）拿不到 §7 里的函数。见 §2。 */

function buildEvents(notes, tm){
  /* 一拍几格：4 / 8 / 12。以前这里写死 4，12 格制下三连音的 start 是 0/4/8，
     而这里按 step=4/3 铺，三个音全挤进第一拍，听着像乱敲。 */
  var beatUn = state.gridSubdiv || 4;
  var trips = {}, out = [], used = [];
  /* 每个音属于哪只手（试听分轨用，和后端分谱同一套判据）。挂在临时字段 _h 上：
     不写回 notes 的持久结构（后端 rebuild 只挑固定字段，_h 不会被存进曲谱库）。 */
  var _hs = splitHands(notes);
  for (var hi = 0; hi < notes.length; hi++) notes[hi]._h = _hs[hi];

  /* 一拍里正好 5 个或 7 个等间隔起音：五连音 / 七连音。
     量化网格装不下它们 —— 12 格制一拍 5 个音，间隔只能写成 2 格 3 格混着，
     谱面上是近视值；但试听必须按真实等分铺，否则节奏听着是散的。
     只认 5 和 7：6 就是两组三连、9 就是三组三连，已经由 trip 机制管了。 */
  var byBeat = {};
  for (var bi = 0; bi < notes.length; bi++){
    var nb = notes[bi];
    if (nb.trip) continue;
    var bk = Math.floor(nb.start / beatUn);
    (byBeat[bk] = byBeat[bk] || []).push(nb);
  }
  Object.keys(byBeat).forEach(function(bk){
    var g = byBeat[bk].slice().sort(function(x, y){ return x.start - y.start });
    if (g.length !== 5 && g.length !== 7) return;
    var step = beatUn / g.length;
    for (var i = 1; i < g.length; i++){
      if (Math.abs((g[i].start - g[i-1].start) - step) > step * 0.55) return;
    }
    var t0 = Number(bk) * beatUn;
    g.forEach(function(n2, j){
      used.push(n2);
      var s = t0 + j * step;
      out.push({ t: tm.tOf(s), dur: Math.max(0.02, tm.tOf(s + step) - tm.tOf(s)),
                 midi: n2.midi, vel: n2.vel, hand: n2._h || 0 });
    });
  });

  for (var i = 0; i < notes.length; i++){
    var n = notes[i];
    if (n.trip){ (trips[n.trip] = trips[n.trip] || []).push(n) }
  }
  Object.keys(trips).forEach(function(k){
    var g = trips[k].slice().sort(function(a,b){ return a.start - b.start });
    if (g.length !== 3) return;
    var base = g[0].start, step = beatUn / 3;
    for (var j = 0; j < 3; j++){
      used.push(g[j]);
      var t0g = base + j * step;
      out.push({ t: tm.tOf(t0g), dur: tm.tOf(t0g + step) - tm.tOf(t0g), midi: g[j].midi, vel: g[j].vel, hand: g[j]._h || 0 });
    }
  });
  for (var q = 0; q < notes.length; q++){
    var n2 = notes[q];
    if (used.indexOf(n2) >= 0) continue;
    var tS = tm.tOf(n2.start);
    var dd = Math.max(0.05, tm.tOf(n2.start + n2.dur) - tS);

    /* 倚音：主音之前快速带过，总长不超过主音时长的 16%，最多 120 ms。
       以前这里完全不管 gr / orn —— 谱面上画了装饰记号，一按试听却是干净的主音。 */
    var gr = n2.gr || [];
    if (gr.length){
      var lead = Math.min(0.12, Math.max(0.05, dd * 0.16));
      var gs = lead / gr.length;
      var gStart = Math.max(0, tS - lead);
      for (var k = 0; k < gr.length; k++){
        out.push({ t: gStart + k * gs, dur: gs * 0.9,
                   midi: gr[k], vel: Math.round((n2.vel || 80) * 0.72), hand: n2._h || 0 });
      }
    }
    if (n2.orn){
      var oe = ornEvents(n2.midi, n2.vel || 80, tS, dd, n2.orn);
      for (var oi = 0; oi < oe.length; oi++) oe[oi].hand = n2._h || 0;
      out = out.concat(oe);
      continue;
    }
    out.push({ t: tS, dur: dd, midi: n2.midi, vel: n2.vel, hand: n2._h || 0 });
  }
  out.sort(function(a,b){ return a.t - b.t || a.midi - b.midi });
  return out;
}

function handLevels(){
  var er = document.getElementById('volR'), el = document.getElementById('volL');
  var rv = er ? +er.value : 100, lv = el ? +el.value : 100;
  var sr = document.getElementById('soloR'), sl = document.getElementById('soloL');
  var onlyR = !!(sr && sr.checked), onlyL = !!(sl && sl.checked);
  var R = rv / 100, L = lv / 100;
  if (onlyR && !onlyL) L = 0;
  else if (onlyL && !onlyR) R = 0;
  return { R: R, L: L };
}

/* 拖滑块 / 勾独奏都走这里：正在响的音也跟着变，不用重新起播 */
function applyHandVolume(){
  var v = handLevels();
  var tr = document.getElementById('volRVal'), tl = document.getElementById('volLVal');
  if (tr) tr.textContent = Math.round(v.R * 100);
  if (tl) tl.textContent = Math.round(v.L * 100);
  if (synth.gR && synth.gR.context){
    var now = synth.gR.context.currentTime;
    synth.gR.gain.setTargetAtTime(v.R, now, 0.02);
    synth.gL.gain.setTargetAtTime(v.L, now, 0.02);
  }
}

/* 一个试听事件属于哪只手：buildEvents 已经按 hands.py 同一套判据写好 hand（1 右 / 2 左），
   只有极老的调用没带才退回旧的音高阈值。 */
function evHand(e){
  if (e.hand === 1 || e.hand === 2) return e.hand;
  return e.midi >= HAND_SPLIT ? 1 : 2;
}

/* 把 buildEvents 的全曲事件表裁成「这一次要放的」：
   · base 之前已经结束的音不要，跨过 base 的长音从 0 秒起；
   · 谱面选了右手分谱 / 左手分谱时只留那一只手的音 —— 谱上写一只手，耳朵也只听见一只手。
   以前这里 push 新对象时把 hand 丢了，voice() 退回「midi >= 58 就是右手」，
   55–61 的边界音和三连音组的归属跟分谱对不上（独奏 / 推子会分错轨）。 */
function prepareEvents(all, base, handMode){
  var out = [], i, e, s, d, h;
  for (i = 0; i < all.length; i++){
    e = all[i];
    if (e.t + e.dur <= base + 0.02) continue;
    h = evHand(e);
    if (handMode === 'right' && h !== 1) continue;
    if (handMode === 'left' && h !== 2) continue;
    s = e.t - base; d = e.dur;
    if (s < 0){ d += s; s = 0 }
    out.push({ t: s, dur: Math.max(0.05, d), midi: e.midi, vel: e.vel, hand: h });
  }
  return out;
}

/* 节拍器要响哪些拍：[{ i: 全曲第几拍(0 基), t: 该拍的绝对秒 }]，只取起播位置之后的。
   以前 beatIdx 固定从 0 起、click() 直接用 tm.tOf(i*beatGrid) 的绝对秒：
   点谱面或拖进度条跳到第 20 小节，节拍器还是按第 1 拍往后响，跟耳朵听到的对不上。 */
function beatWindow(tm, beatGrid, base, totalBeats){
  var out = [], i, t;
  if (!(beatGrid > 0) || !(totalBeats > 0)) return out;
  for (i = 0; i < totalBeats; i++){
    t = tm.tOf(i * beatGrid);
    if (t >= base - 1e-6) out.push({ i: i, t: t });
  }
  return out;
}

function handTip(){
  if (state.handMode === 'right') return '右手分谱 · 只播右手';
  if (state.handMode === 'left') return '左手分谱 · 只播左手';
  return '';
}

/* v0.29.0：A–B 小节循环。a / b 是 1 基小节号（含两端），返回起止秒（已按当前速度换算）。
   A、B 都填且 1 ≤ A ≤ B 才生效；超出总小节数自动夹到最后一小节。 */
function abLoopRange(tm, bars, a, b){
  a = parseInt(a, 10) || 0; b = parseInt(b, 10) || 0;
  bars = parseInt(bars, 10) || 0;
  if (!(bars >= 1) || !(a >= 1) || !(b >= 1)) return null;
  if (a > bars) a = bars;
  if (b > bars) b = bars;
  if (a > b) return null;
  var la = tm.tOf((a - 1) * tm.barLen);
  var lb = tm.tOf(b * tm.barLen);
  if (!(lb > la)) return null;
  return { a: a, b: b, la: la, lb: lb };
}
function getABRange(tm, bars){
  var ia = document.getElementById('loopA'), ib = document.getElementById('loopB');
  if (!ia || !ib) return null;
  return abLoopRange(tm, bars, ia.value, ib.value);
}

/* A / B 输入框改完：A、B 都合法就自动勾上「循环」，并提示练哪一段 */
function syncLoopFromAB(autoCheck){
  var ia = document.getElementById('loopA'), ib = document.getElementById('loopB');
  if (!ia || !ib) return null;
  var a = parseInt(ia.value, 10) || 0, b = parseInt(ib.value, 10) || 0;
  if (!(a >= 1) || !(b >= 1)) return null;
  if (a > b){ toastEdit('A 小节要小于等于 B 小节'); return null }
  var tl = playbackTimeline();
  var ab = abLoopRange(tl.tm, tl.bars, a, b);
  if (ab && autoCheck){
    var lc = document.getElementById('loopChk');
    if (lc && !lc.checked){ lc.checked = true; synth.loop = true; }
    toastEdit('A–B 循环：第 ' + ab.a + '–' + ab.b + ' 小节（配合速度滑块慢练）');
  }
  return ab;
}

function onABChanged(){
  var ab = syncLoopFromAB(true);
  if (synth.playing || synth.pending){
    if (ab && synth.loop){
      stopAudio();
      var tok = synth.loadToken;
      setTimeout(function(){ if (synth.loadToken === tok) playNoteSequence({ fromBar: ab.a - 1 }) }, 120);
    } else if (!ab && state.notes && state.notes.length){
      var b0 = Math.max(0, follow.bar || 0);
      stopAudio();
      var tok2 = synth.loadToken;
      setTimeout(function(){ if (synth.loadToken === tok2) playNoteSequence({ fromBar: b0 }) }, 120);
    }
  }
}

// 试听用的时间轴与总小节数（试听、进度条共用同一份算法，避免两处口径漂）
function playbackTimeline(){
  var tm = makeTimeMap(state.bpm, state.timeSig, state.tempos, synth.speed || 1, state.gridTimes);
  var bars = (state.abcMap && state.abcMap.bars) || (function(){
    var m = 1;
    state.notes.forEach(function(n){
      /* ceil 而不是 floor+1：正好落在小节线上的收尾音不该多算出一个空小节
         （否则「第 x/y 小节」和进度条末尾会多出一小节） */
      var b = Math.ceil((n.start + n.dur) / tm.barLen);
      if (b > m) m = b;
    });
    return m;
  })();
  return { tm: tm, bars: bars };
}

/* v0.31.1 踏板延音的几个纯函数（Node 单测可抽出去跑） */
/* 踏板区间排序 + 合并：重叠或缝 ≤ gap 的并成一段（不然换踏板瞬间查到的是旧段） */
function mergePedalSpans(list, gap){
  if (gap == null) gap = 0.03;
  list.sort(function(a, b){ return a[0] - b[0] });
  var m = [];
  for (var i = 0; i < list.length; i++){
    var s0 = list[i][0], s1 = list[i][1];
    if (m.length && s0 <= m[m.length - 1][1] + gap){
      if (s1 > m[m.length - 1][1]) m[m.length - 1][1] = s1;
    } else m.push([s0, s1]);
  }
  return m;
}
/* 踏板区间查找：spans 已按开始时间排序、不重叠。t 在区间内 → 该段终点；
   t 落在「刚抬脚又踩回去」的缝里（离下一段开始 ≤ catchSec）→ 下一段终点；否则 -1。 */
function pedalEndAt(spans, t, catchSec){
  if (!spans || !spans.length) return -1;
  var lo = 0, hi = spans.length - 1, r = -1;
  while (lo <= hi){
    var m = (lo + hi) >> 1;
    if (spans[m][0] <= t){ r = m; lo = m + 1 } else hi = m - 1;
  }
  if (r >= 0 && spans[r][1] > t) return spans[r][1];
  if (r + 1 < spans.length && spans[r + 1][0] - t <= (catchSec == null ? 0.22 : catchSec)) return spans[r + 1][1];
  return -1;
}
/* 抬踏板后这个音的阻尼收尾时长：低音弦粗余振长（~0.7 s），高音短（0.12 s） */
function pedalReleaseOf(midi){
  return Math.min(0.75, 0.12 + Math.max(0, 84 - midi) * 0.009);
}
/* 单个音的增益包络计划：[[kind, value, tOffsetFromSt], ...]，kind = 'set' | 'lin' | 'exp'。
   v0.33.0：撤掉「冻结循环 + 人工踩住期衰减」（循环缝 + 音量不降 = 嗡嗡声）。现在：
   - 合成音色的自然衰减写在更长的派生采样波形里（buildSample 的 secs，指数逐级衰减）；
   - 增益起音 6 ms 到 peak 后保持到松键 / 抬踏板（hold），再 rel 秒指数收尾到 0（rel 由 pedalReleaseOf 按音高给）；
   - 真实样本只有 ~2 s：踏板要撑得比采样长（hold > 0.9×durPlay）时，让阻尼收尾必须在采样放完前结束：
     收尾终点 z = min(hold+rel, 0.97×durPlay)，收尾时长 r = min(rel, 0.6×z)，保持到 z−r 再按指数收到 0.0001 ——
     顺着采样自己的自然余振，末尾像正常抬踏板那样阻尼收干净，不硬切、不循环。 */
function voiceEnvPlan(peak, hold, rel, real, durPlay, atk){
  var a = (atk > 0) ? atk : 0.006;
  var ev = [['set', 0.0001, 0], ['lin', peak, a]];
  var h = hold, r = rel;
  if (real && durPlay && hold > durPlay * 0.9){
    var z = Math.min(hold + rel, durPlay * 0.97);
    r = Math.min(rel, Math.max(0.05, z * 0.6));
    h = Math.max(a, z - r);
  }
  if (h > a) ev.push(['set', peak, h]);
  ev.push(['exp', 0.0001, h + r]);
  return ev;
}
/* v0.80.0：持续型音色（弦乐/管乐/管风琴）不跟钢琴踏板延音，按记谱时值收音 + 淡出，
   否则连奏音+踏板+长混响会糊成一片。
   v0.80.x：v0.80.0 的 0.09~0.14 s 短收尾 + 0.93×时值截断太急，听起来像合成器门控、断得突兀还“突突突”。
   这里改成：整音长 + 小连奏重叠，0.22~0.36 s 指数收尾（自然衔接、不发糊）；
   短音起音跳过 SoundFont 样本的慢起音段，避免每个音都重新“呜”一下；长音改用 5 s 持续样本（旧 2 s 样本会被腰斩）。 */
var SUSTAIN_TIMBRES = { strings:1, violin:1, cello:1, church_organ:1, flute:1, clarinet:1 };
var SUSTAIN_ARTIC = {
  strings:      { rel: 0.36, skip: 0.16, wet: 0.14, atk: 0.014 },
  violin:       { rel: 0.32, skip: 0.11, wet: 0.14, atk: 0.014 },
  cello:        { rel: 0.34, skip: 0.22, wet: 0.14, atk: 0.014 },
  church_organ: { rel: 0.24, skip: 0.08, wet: 0.12, atk: 0.014 },
  flute:        { rel: 0.24, skip: 0.07, wet: 0.14, atk: 0.014 },
  clarinet:     { rel: 0.22, skip: 0.05, wet: 0.13, atk: 0.014 }
};
function timbreIsSustained(tb){ return !!SUSTAIN_TIMBRES[tb] }
function timbreReleaseOf(tb){
  var a = SUSTAIN_ARTIC[tb];
  return a ? a.rel : 0.12;
}
function timbreWetOf(tb, fallback){
  var a = SUSTAIN_ARTIC[tb];
  return (a && a.wet != null) ? a.wet : fallback;
}
function timbreAttackOf(tb, fallback){
  var a = SUSTAIN_ARTIC[tb];
  return (a && a.atk != null) ? a.atk : fallback;
}
function timbreSkipOf(tb, noteLen){
  var a = SUSTAIN_ARTIC[tb];
  if (!a || !(a.skip > 0)) return 0;
  /* 短音/十六分连奏跳过样本自带的慢起音；长音只略过最前端，保留自然起音 */
  return noteLen < 0.60 ? a.skip : a.skip * 0.35;
}
/* 单个音要不要循环（纯函数）：
   need = 记谱时值或踏板延音要响得比采样还长（0.85×durPlay）。
   v0.33.0：只有「非真实 + 采样自带无缝循环点」的长音合成音色（弦乐）才循环；
   真实样本、钢琴等自然衰减音色一律不循环（钢琴用更长的衰减采样，真实样本用包络淡出收尾）。 */
function voiceLoopPlan(durPlay, noteLen, hold, hasLoop, real){
  var need = noteLen > durPlay * 0.85 || hold > durPlay * 0.85;
  if (!need) return { need: false, loop: false };
  if (!real && hasLoop) return { need: true, loop: true };
  return { need: true, loop: false };
}

function playNoteSequence(opt){
  opt = opt || {};
  if (!state.notes || !state.notes.length){
    alert('还没有音符可以试听，先传一段音频或 MIDI。');
    return;
  }
  if (synth.playing){ stopAudio(); return; }
  synth.endedNaturally = false;

  var ctx = ensureCtx();
  if (!ctx){ alert('这个浏览器不支持 Web Audio，试听用不了。'); return }

  /* v0.24.0：这一次试听的音色从头到尾认准 tb。以前 voice() 读的是实时的 synth.timbre ——
     取音色途中（「取音色…」那两秒）用户换了个音色，样本取的还是旧音色，排音却按新音色查
     realBank，查不到就全退回合成了（用户看到的：取了音色，放出来还是合成音）。 */
  var tb = synth.timbre;
  var T = TIMBRES[tb] || TIMBRES.piano;
  var sustainedTb = timbreIsSustained(tb);
  /* v0.80.x：听歌模式是「整首顺序播放」，必须无视主界面的循环复选框 / A–B 段，
     否则用户练琴时勾过「循环」或填过 A–B，听歌模式就会整首/某一段无限重播，看起来像卡在单曲循环。 */
  var inListen = !!(typeof listen !== 'undefined' && listen && listen.playing);
  var tl = playbackTimeline(), tm = tl.tm, bars = tl.bars;
  var all = buildEvents(state.notes, tm);
  if (!all.length){ alert('没有可发声的音符。'); return }

  followLayout();
  followTimeline(tm, bars);

  /* v0.29.0：勾选「循环」且 A–B 都填好 → 只在这一段反复练（配合速度滑块慢练）。
     起播点在段外（点谱 / 拖进度 / 从头播）自动从 A 小节开始。 */
  var ab = (!inListen && synth.loop) ? getABRange(tm, bars) : null;

  /* 从某处起播（点谱跳转 / 换速度后接着放）：只保留还没结束的音，时间轴往前挪。
     传小节号最稳 —— 换速度后旧的秒数在新时间轴上不是同一个位置。 */
  var base = 0;
  if (opt.fromBar != null) base = Math.max(0, tm.tOf(Math.max(0, opt.fromBar) * tm.barLen));
  else if (opt.from) base = Math.max(0, opt.from);
  if (ab && (base < ab.la - 0.02 || base >= ab.lb - 0.02)) base = ab.la;
  var hmode = inListen ? 'both' : (state.handMode || 'both');
  var evs = prepareEvents(all, base, hmode);
  if (ab){
    var evsLoop = [];
    for (var li = 0; li < evs.length; li++){
      var le = evs[li], lAbs = base + le.t;
      if (lAbs >= ab.lb - 1e-4) continue;             /* B 小节线上的音归下一轮 */
      var rem = ab.lb - lAbs;
      if (le.dur > rem) le.dur = Math.max(0.05, rem); /* 跨过 B 的长音截到 B 小节线 */
      evsLoop.push(le);
    }
    evs = evsLoop;
  }
  /* 拖到最尾 / 点在末尾休止上：进度条按小节线算总长，最后一个音可能比总长早结束
     （收尾是休止符），按 base 裁完一个音都不剩 → 听感就是「拖到最尾没声了」。
     把 base 退回到最后一个音的结束前 0.2 s，尾巴总能放出来。 */
  if (!evs.length && base > 0 && !ab){
    var lastEnd = 0, k, hk;
    for (k = 0; k < all.length; k++){
      hk = evHand(all[k]);
      if (hmode === 'right' && hk !== 1) continue;
      if (hmode === 'left' && hk !== 2) continue;
      if (all[k].t + all[k].dur > lastEnd) lastEnd = all[k].t + all[k].dur;
    }
    if (lastEnd > 0 && base > lastEnd - 0.05){
      base = Math.max(0, lastEnd - 0.2);
      evs = prepareEvents(all, base, hmode);
    }
  }
  if (!evs.length){
    stopAudio();
    setTip(ab ? ('A–B 段（第 ' + ab.a + '–' + ab.b + ' 小节）里没有音符可试听')
              : (hmode === 'right' ? '右手分谱里没有音符可试听' : (hmode === 'left' ? '左手分谱里没有音符可试听' : '这个位置之后没有音符了')));
    return;
  }
  if (ab) setTip('A–B 循环 · 第 ' + ab.a + '–' + ab.b + ' 小节');
  else if (hmode !== 'both') setTip(hmode === 'right' ? '右手分谱 · 只播右手' : '左手分谱 · 只播左手');

  /* 先把用到的音高采样合成好，播放期间就不会有生成采样造成的顿挫 */
  var need = {}, nl = [];
  evs.forEach(function(e){ if (!need[e.midi]){ need[e.midi] = 1; nl.push(e.midi) } });
  nl.forEach(function(m){ getSample(ctx, T, m) });   /* 合成兜底先热好，不等网络 */

  var token = (synth.loadToken = (synth.loadToken || 0) + 1);
  synth.pending = true;
  setTip('正在取真实音色…');
  syncPlayBtn();

  /* v0.23.0：最多等 2 秒音色 —— 本地音色库 / 已预热时几乎瞬间；外网音源站不通时
     绝不能一直卡在「取音色…」：2 秒一到先用内置合成音起播，之后到的样本
     由 pickSample 现查 realBank 自动用上（排程是提前 0.9 秒铺的）。 */
  var began = false;
  function beginPlay(){
    if (began || synth.loadToken !== token || !synth.pending) return;
    began = true;
    synth.pending = false;
    var ht = handTip();
    if (ab) ht = (ht ? ht + ' · ' : '') + 'A–B 循环 · 第 ' + ab.a + '–' + ab.b + ' 小节';
    if (isRealOff(tb)) ht = ht ? (ht + ' · 外网音源不通，改用内置合成') : '外网音源不通，用内置合成音色';
    setTip(ht);
    syncPlayBtn();
    startPlayback();
  }
  loadRealFor(ctx, tb, nl, function(done, total){
    if (synth.loadToken !== token || !synth.pending) return;
    setTip('正在取真实音色 ' + done + '/' + total);
  }).then(beginPlay, beginPlay);
  setTimeout(beginPlay, 2000);

  function startPlayback(){
  var mobilePerf = _isMobileRuntime();
  var master = ctx.createGain();
  var listenMasterVol = (inListen && typeof listen !== 'undefined' && listen) ? (0.92 * Math.max(0, Math.min(100, Number(listen.vol) || 0)) / 100) : 0.92;
  master.gain.setValueAtTime(0.0001, ctx.currentTime);
  master.gain.linearRampToValueAtTime(Math.max(0.0001, listenMasterVol), ctx.currentTime + 0.16);

  var comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -15; comp.knee.value = 24; comp.ratio.value = 3.4;
  comp.attack.value = 0.006;  comp.release.value = 0.24;

  var dry = ctx.createGain(); dry.gain.value = 0.93;
  /* 湿声给足一点：纯干声听起来「涩」，像贴脸弹。真实采样本身带厅堂，所以只补一层
     长得像音乐厅的尾巴（3.2 s，衰减慢），量到 0.18 不糊。
     v0.68.3：移动端卷积混响改 2.6 s 单声道 IR，卷积 CPU 减半，避免和弦密集时音频线程掉帧。 */
  var wet = ctx.createGain(); wet.gain.value = sustainedTb ? timbreWetOf(tb, 0.14) : 0.18;
  var conv = ctx.createConvolver(); conv.buffer = makeImpulse(ctx, mobilePerf ? 2.6 : 3.2, 2.4, mobilePerf ? 1 : 2);

  master.connect(dry); dry.connect(comp);
  master.connect(wet); wet.connect(conv); conv.connect(comp);
  var clip = makeSoftClip(ctx, mobilePerf ? 'none' : '4x');
  comp.connect(clip); clip.connect(ctx.destination);

  /* 左右手各一路音量：练琴时常常要只听一只手，或把左手压下去。
     走增益节点而不是乘在单音音量上，拖滑块时正在响的音也会立刻跟着变。 */
  var gR = ctx.createGain(), gL = ctx.createGain();
  gR.connect(master); gL.connect(master);
  synth.gR = gR; synth.gL = gL;
  applyHandVolume();

  var t0 = ctx.currentTime + 0.20 + ((typeof practice !== 'undefined' && practice && practice.on) ? PR_LEAD : 0);
  var clickBuf = makeClickBuffer(ctx);
  var perBar = (state.timeSig && state.timeSig.beats) || 4;
  var beatGrid = tm.barLen / perBar;            /* 一拍 = 几格 */
  var totalBeats = Math.max(1, bars * perBar);
  var beats = beatWindow(tm, beatGrid, base, totalBeats);   /* 起播位置之后的所有拍 */
  if (ab) beats = beats.filter(function(x){ return x.t < ab.lb - 1e-4 });

  /* 同时发声的音越多，单音越轻，否则十指全下必然爆音 */
  var maxPoly = (function(){
    var ev = [];
    evs.forEach(function(n){ ev.push([n.t, 1]); ev.push([n.t + n.dur, -1]) });
    ev.sort(function(a,b){ return a[0] - b[0] || a[1] - b[1] });
    var cur = 0, mx = 0;
    ev.forEach(function(e){ cur += e[1]; if (cur > mx) mx = cur });
    return Math.max(1, mx);
  })();
  var polyScale = Math.min(1, 2.2 / Math.pow(maxPoly, 0.7));

  var endAt = 0;
  evs.forEach(function(e){ if (e.t + e.dur > endAt) endAt = e.t + e.dur });
  var loopRel = ab ? Math.max(0.05, ab.lb - base) : 0;   /* A–B 一段在本次时间轴上多长 */

  /* 踏板：payload 的 pedals 是 97 条「真实演奏秒」的踩下/抬起区间，之前一次都没用上。
     折到播放时间轴上（跟着 base 和速度一起挪），发音节点按它延音 —— 踏板延音和混响尾
     就是所谓「少了点感觉」的那一块。 */
  var pedSpans = [];
  (function(){
    var pd = state.pedals || [];
    if (!pd.length) return;
    var hiU = (state.gridTimes && state.gridTimes.length > 2)
      ? (state.gridTimes.length - 1) * gsub() : 1e6;
    pd.forEach(function(p){
      if (p.e - base <= 0) return;
      var ss = tm.tOf(secToUnits(tm, p.s, hiU)) - base;
      var se = tm.tOf(secToUnits(tm, p.e, hiU)) - base;
      if (ss < 0) ss = 0;
      if (se > endAt + 0.3) se = endAt + 0.3;
      if (se - ss < 0.02) se = ss + 0.02;
      pedSpans.push([ss, se]);
    });
    pedSpans = mergePedalSpans(pedSpans, 0.03);
  })();
  /* t 时刻起音的音算不算「在踏板里」：踩着 → 返回本次踩下的抬起时刻；
     刚抬脚又立刻踩回去（同步 / 连切踏板，真钢琴最常见的换踏板手法）→ 起音落在缝里也算踩住（容差 0.22 s） */
  var PEDAL_CATCH = 0.22;
  function pedalEnd(t){ return pedalEndAt(pedSpans, t, PEDAL_CATCH) }

  function click(t, accented){
    var src = ctx.createBufferSource();
    src.buffer = clickBuf;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accented ? 1150 : 950;
    bp.Q.value = 1.5;
    var cg = ctx.createGain();
    cg.gain.setValueAtTime(accented ? 0.55 : 0.30, t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
    src.connect(bp); bp.connect(cg); cg.connect(comp);
    src.start(t); src.stop(t + 0.09);
  }

  /* v0.53.0：跟练起播预备拍——预备 0.8 秒里响两声木鱼（后一声略重），耳朵跟着做准备 */
  if (typeof practice !== 'undefined' && practice && practice.on && PR_LEAD >= 0.76){
    click(t0 - 0.8, false);
    click(t0 - 0.4, true);
  }

  function voice(e){
    var pick = pickSample(ctx, T, tb, e.midi);
    var buf = pick.buf, rate = pick.rate || 1;
    var st = t0 + e.t;
    /* v0.68.3：如果主线程偶发卡顿把音符排到了过去，AudioContext 会把它们全部叠在「立刻」起音，
       听起来就是突然糊一下。这里记录迟到的音并把它们稍微错开 4 ms，至少不叠在同一采样点。 */
    if (st < ctx.currentTime - 0.02){
      var lateMs = (ctx.currentTime - st) * 1000;
      synth.lateStarts = (synth.lateStarts || 0) + 1;
      if (lateMs > (synth.lateMaxMs || 0)) synth.lateMaxMs = Math.round(lateMs);
    }
    if (st < ctx.currentTime + 0.004) st = ctx.currentTime + 0.004;
    var noteLen = Math.max(0.06, e.dur);
    var f = 440 * Math.pow(2, (e.midi - 69) / 12);
    var peak = (pick.real ? 0.34 : 0.30) * polyScale * velGain(e.vel) * Math.pow(200 / Math.max(80, f), 0.20);
    peak = Math.min(0.58, Math.max(0.05, peak));

    /* 这个音落在时间轴第几秒、在不在踏板里（踩着 → 一直响到抬脚那一刻；换踏板的缝 ≤0.22s 也算踩住） */
    var hs = st - t0;
    var pe = (pedSpans.length && !sustainedTb) ? pedalEnd(hs + 0.02) : -1;
    var pedSus = pe > hs + 0.05;
    var hold = sustainedTb ? Math.max(0.12, noteLen + 0.045) : Math.max(0.18, noteLen * 1.05 + 0.06);
    if (pedSus) hold = Math.max(hold, pe - hs + 0.04);
    if (hold > 18) hold = 18;              /* 给阻尼收尾留余地，最晚 ~19 s 一定收干净 */

    var dur = (buf.duration || 1.2) / rate;
    /* v0.33.0：需要响得比 1.25 s 合成采样更久（踏板延音 / 长音）→ 直接按需生成更长的「自然衰减」采样
       （缓存键 |D<秒数>，32 kHz）。不再用 v0.31.1 的冻结循环：那个循环缝对不上相位、音量也不降，
       听感就是嗡嗡嗡。真实样本不循环（见 voiceEnvPlan 的淡出）。 */
    var needLong = noteLen > dur * 0.85 || (pedSus && hold > dur * 0.85);
    var relPed = pedSus ? pedalReleaseOf(e.midi) : 0.18;
    if (!sustainedTb && needLong && !pick.real && (T.sustain || 0) < 0.55){
      var want = Math.min(6.5, Math.ceil((Math.min(hold, 18) + relPed + 0.35) * 2) / 2);
      if (want > buf.duration + 0.05){
        var lb = getSample(ctx, T, e.midi, want);
        if (lb && lb.duration > buf.duration){ buf = lb; dur = buf.duration / rate }
      }
    }
    /* v0.80.x：持续型音色真实样本的起音很慢（大提琴要 ~0.25 s 才到正常音量），
       短音/十六分连奏若不跳过这段，每个音都只听到“呜”一下的起音 + 快速收尾，就会“突突突”。
       跳过样本最前端（按样本秒，BufferSource.start(when, offset)），长音保留多一点自然起音。 */
    var skip = 0;
    if (sustainedTb && pick.real && buf.duration > 0.8){
      skip = timbreSkipOf(tb, noteLen);
      if (skip > buf.duration * 0.35) skip = buf.duration * 0.35;
    }
    var playDur = Math.max(0.2, (buf.duration - skip) / rate);
    var g = ctx.createGain();
    var src = ctx.createBufferSource();
    src.buffer = buf;
    if (rate !== 1) src.playbackRate.value = rate;

    /* 长音合成音色（弦乐）走采样内置的无缝整周期循环；其余一律不循环 */
    var lp = voiceLoopPlan(playDur, noteLen, hold, buf._loopB > buf._loopA, pick.real);
    var looped = !!lp.loop;
    if (looped){
      src.loop = true;
      src.loopStart = (buf._loopA || 0) / buf.sampleRate;
      src.loopEnd = (buf._loopB || 0) / buf.sampleRate;
    }
    if (!looped && !pick.real && hold > playDur - 0.03) hold = Math.max(0.18, playDur - 0.03);

    /* 有阻尼的收尾：按记谱时值 / 踏板保持（hold），再指数衰减。
       v0.33.0：音量逐级减弱来自「采样自身的指数衰减」（钢琴谐波各有衰减时间常数，高次泛音衰减更快），
       增益只在最后松键 / 抬踏板时按音高收尾（低音余振长、高音短）；真实样本撑过头时按包络淡出。 */
    var rel;
    if (sustainedTb) rel = timbreReleaseOf(tb);
    else if (pedSus) rel = pedalReleaseOf(e.midi);
    else rel = ((playDur - hold) > 0.12) ? 0.28 : 0.12;

    var envPlan = voiceEnvPlan(peak, hold, rel, pick.real, playDur, sustainedTb ? timbreAttackOf(tb, 0.014) : 0.006);
    envPlan.forEach(function(ev){
      var tt = st + ev[2];
      if (ev[0] === 'set') g.gain.setValueAtTime(ev[1], tt);
      else if (ev[0] === 'lin') g.gain.linearRampToValueAtTime(ev[1], tt);
      else g.gain.exponentialRampToValueAtTime(ev[1], tt);
    });

    src.connect(g); g.connect(e.hand === 2 ? gL : (e.hand === 1 ? gR : (e.midi >= HAND_SPLIT ? gR : gL)));
    if (skip > 0.001) src.start(st, skip); else src.start(st);
    var envEnd = envPlan[envPlan.length - 1][2];
    src.stop(st + Math.min(20, Math.max(envEnd, 0.2) + 0.06));
  }

  /* v0.30.0：试听键盘的亮键排程 —— 和发声用同一份 evs（已按起播点 / AB 段 / 分谱裁过），
     时间相对 t0；短音至少亮 0.14 s，不然十六分音符在 60 帧下几乎看不见。 */
  synth.keyEvs = evs.map(function(e){
    return { t: e.t, e: e.t + Math.max(0.14, e.dur), midi: e.midi, hand: evHand(e) };
  });
  if (typeof vkbArm === 'function') vkbArm();
  if (typeof wfArm === 'function') wfArm();       /* v0.31.0：瀑布流排程归零（同一份 keyEvs） */

  synth.master = master;
  synth.playing = true;
  synth.paused = false;
  /* v0.68.3：试听调度改为「大提前量 + 高频小步」：手机主线程被画布 / 解码占住时，
     仍有多秒音符已经排进 Web Audio 时钟，不会因为一次 timer 延迟就断音。
     桌面 1.8 s / 90 ms，手机 2.6 s / 60 ms；同时记录迟到音符便于回归测试。 */
  synth.lookahead = mobilePerf ? 2.6 : 1.8;
  synth.pumpMs = mobilePerf ? 60 : 90;
  synth.lateStarts = 0; synth.lateMaxMs = 0;
  synth.t0 = t0; synth.base = base;
  var vw = document.getElementById('vkbWrap');
  if (vw && vkb.on && state.notes && state.notes.length) vw.classList.add('sticky');   /* 播放中键盘吸底，翻页也看得见（v0.32.1：关掉后不吸底） */
  syncPlayBtn();
  followStart(ctx, t0, base);          /* 谱面跟着走 */
  if (typeof followWarmPages === 'function') followWarmPages(followBarAt(base));   /* v0.32.0：提前排好接下来几页，翻页不卡 */

  var idx = 0, beatIdx = 0;
  /* 分窗调度：只提前 0.9 秒铺节点，长曲也不会一次建上万个源 */
  function pump(){
    if (!synth.playing || synth.paused) return;
    /* A–B 循环：到 B 小节末尾再等一点尾巴，停掉本轮从头从 A 重来 */
    if (ab && synth.loop && ctx.currentTime > t0 + loopRel + 0.10){
      if (synth.timer){ clearInterval(synth.timer); synth.timer = null }
      synth.loopPass = (synth.loopPass || 0) + 1;
      stopAudio();
      var ltok = synth.loadToken;
      setTimeout(function(){ if (synth.loop && synth.loadToken === ltok) playNoteSequence({ fromBar: ab.a - 1 }) }, 130);
      return;
    }
    var horizon = ctx.currentTime + (synth.lookahead || 1.8) - t0;
    var guard = 0;
    while (idx < evs.length && evs[idx].t < horizon && guard++ < 1200){
      voice(evs[idx]); idx++;
    }
    if (synth.metronome){
      while (beatIdx < beats.length && (beats[beatIdx].t - base) < horizon
             && (beats[beatIdx].t - base) <= (ab ? loopRel + 0.05 : endAt + 0.1)){
        var bt = t0 + (beats[beatIdx].t - base);
        /* 中途才勾上节拍器时，已经过去的拍不补响（AudioContext 把过去时间当「立刻」） */
        if (bt >= ctx.currentTime - 0.03) click(bt, beats[beatIdx].i % perBar === 0);
        beatIdx++;
      }
    }
    if (!(ab && synth.loop) && idx >= evs.length && ctx.currentTime > t0 + endAt + 0.6){
      if (synth.timer){ clearInterval(synth.timer); synth.timer = null }
      /* 听歌模式永远顺序放完（不跟主试听循环），这样列表/单曲/随机模式都由 listenOnEnded 统一接管 */
      if (!inListen && synth.loop){
        stopAudio();
        var ltok2 = synth.loadToken;
        setTimeout(function(){ if (synth.loop && synth.loadToken === ltok2) playNoteSequence() }, 160);
        return;
      }
      stopAudio();
      synth.endedNaturally = true;     /* 只有这一条路径算自然曲终，听歌模式据此切下一首 */
    }
  }
  pump();
  synth.timer = setInterval(pump, synth.pumpMs || 90);
  }
}

/* 从某处接着放：点谱面（给小节）、换速度/音色（给小节）都走这里 */
function seekPlayback(sec){
  if (!state.notes || !state.notes.length) return;
  stopAudio();
  playNoteSequence({ from: Math.max(0, sec || 0) });
}
function seekPlaybackBar(bar){
  if (!state.notes || !state.notes.length) return;
  stopAudio();
  playNoteSequence({ fromBar: Math.max(0, bar || 0) });
}

/* ---------- 7.6 试听键盘（v0.30.0 · 虫虫钢琴式按键可视化；v0.30.1 全 88 键 + 重复音重击闪动） ----------
   试听时正在发声的音，对应琴键跟着亮：右手薄荷绿、左手天蓝。
   亮键数据直接取自 playNoteSequence 排程用的同一份 evs（已按起播点 / A–B 段 / 分谱裁过），
   所以亮键和耳朵听到的完全同步；暂停时 AudioContext 冻住，亮键也一起停住。
   同一个键被再次弹响（重复音）时打一次 hit 脉冲动画，肉眼能分清「重新按了一下」和「一直按着」。
   点琴键可以用当前音色试音（不参与排程）。 */
var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,1];   // 0=C 起：C D E F G A B 是白键
var VKB_LO = 21, VKB_HI = 108;               // 标准 88 键：A0(21) – C8(108) → 52 白 + 36 黑
var vkb = { on: true, lo: 0, hi: 0, el: {}, painted: {}, idx: 0, cur: [] };

/* 琴键音域：固定 88 键（A0–C8），不再按曲目收缩 —— 窄了就横向滚动。
   保留函数形态（纯函数），Node 单测可直接抽出去跑。 */
function vkbRangeOf(notes){
  return { lo: VKB_LO, hi: VKB_HI };
}

function vkbSetKey(midi, hand){
  var els = vkb.el && vkb.el[midi];
  if (!els) return;
  for (var i = 0; i < els.length; i++){
    var c = els[i].classList;
    c.toggle('on', hand > 0);
    c.toggle('hr', hand === 1 || hand === 3);
    c.toggle('hl', hand === 2 || hand === 3);
  }
}

/* v0.62.0：手机端琴键全宽显示后的音名提示（窄屏 52 白键每键约 6px，看不到 C 标记也不怕找不到音）。
   桌面端 .vkb-now 隐藏，不影响原有观感；手机端标题栏常驻，显示当前亮起的音 / 刚点的音名。 */
function vkbNowShow(names){
  var el = document.getElementById('vkbNow');
  if (!el) return;
  var txt = (names && names.length) ? ('当前 ' + names.join(' · ')) : '点键看音名';
  if (el.textContent !== txt) el.textContent = txt;
  el.classList.toggle('act', !!(names && names.length));
}
function vkbNowNamesFromPainted(){
  var p = vkb.painted || {}, out = [];
  for (var k in p){ if (p.hasOwnProperty(k) && p[k] > 0) out.push(+k) }
  out.sort(function(a, b){ return a - b });
  return out.map(function(m){ return midiName(m) }).join(' · ');
}
function vkbNowRefresh(){
  if (vkb._tapT) return;   /* 刚点过琴键的提示还在展示中 */
  var s = vkbNowNamesFromPainted();
  vkbNowShow(s ? s.split(' · ') : null);
}
function vkbClear(){
  var p = vkb.painted || {};
  for (var k in p){ if (p.hasOwnProperty(k)) vkbSetKey(+k, 0) }
  vkb.painted = {};
  vkb.nowSig = '';
  if (!vkb._tapT && typeof vkbNowShow === 'function') vkbNowShow(null);
}

/* 新一次试听排程开始时调用：亮键指针归零。 */
function vkbArm(){
  vkb.idx = 0; vkb.cur = [];
  if (vkb._tapT){ clearTimeout(vkb._tapT); vkb._tapT = 0 }
  vkbClear();
  if (typeof practiceArm === 'function') practiceArm();   /* v0.44.0：跟弹练习每轮重新统计 */
}

/* 画一次 88 键键盘（固定 A0–C8，只画一次，不会因为换谱重画打断正在亮的键）。 */
function vkbRender(){
  var box = document.getElementById('vkb');
  if (!box) return;
  var rl = document.getElementById('vkbRange');
  var notes = state.notes || [];
  if (!notes.length){
    vkb.lo = 0; vkb.hi = 0; vkb.el = {}; vkb.painted = {}; vkb.idx = 0; vkb.cur = []; vkb.nowSig = '';
    box.innerHTML = '<div class="vkb-empty">有了谱面，这里会显示琴键</div>';
    if (typeof midi !== 'undefined' && midi) midi._paint = null;
    if (rl) rl.textContent = '';
    vkbNowShow(null);
    return;
  }
  var rg = vkbRangeOf(notes);
  if (vkb.lo === rg.lo && vkb.hi === rg.hi && box.querySelector('.pk')) return;
  var lo = rg.lo, hi = rg.hi, m, i, pc;
  var whites = [], wIdx = {};
  for (m = lo; m <= hi; m++){
    pc = ((m % 12) + 12) % 12;
    if (VKB_WHITE[pc]){ wIdx[m] = whites.length; whites.push(m) }
  }
  var nW = whites.length, ww = 100 / nW;
  var html = '<div class="vkb-in">';
  var cOct = [];
  for (i = 0; i < nW; i++){
    m = whites[i];
    var lab = (m % 12 === 0) ? ('C' + (Math.floor(m / 12) - 1)) : '';
    if (lab) cOct.push({ lab: lab, p: (i + 0.5) * ww });
    html += '<div class="pk wk" data-m="' + m + '" style="left:' + (i * ww).toFixed(4) +
            '%;width:' + ww.toFixed(4) + '%">' +
            (lab ? '<span class="pk-lab">' + lab + '</span>' : '') + '</div>';
  }
  for (m = lo + 1; m < hi; m++){
    pc = ((m % 12) + 12) % 12;
    if (VKB_WHITE[pc]) continue;
    var ix = wIdx[m - 1];
    if (ix == null) continue;
    var bw = ww * 0.62;
    html += '<div class="pk bk" data-m="' + m + '" style="left:' + ((ix + 1) * ww - bw / 2).toFixed(4) +
            '%;width:' + bw.toFixed(4) + '%"></div>';
  }
  html += '</div>';
  /* v0.62.0：手机端八度标尺（与上方 C1–C8 白键中心对齐；桌面端隐藏，仍看键内 .pk-lab） */
  html += '<div class="vkb-oct" aria-hidden="true">';
  for (i = 0; i < cOct.length; i++){
    html += '<span' + (i === cOct.length - 1 ? ' class="last"' : '') +
            ' style="left:' + cOct[i].p.toFixed(4) + '%">' + cOct[i].lab + '</span>';
  }
  html += '</div>';
  box.innerHTML = html;
  if (typeof midi !== 'undefined' && midi) midi._paint = null;   /* v0.58.0：88 键 DOM 重建，高亮缓存失效 */
  vkb.lo = lo; vkb.hi = hi; vkb.el = {}; vkb.painted = {}; vkb.nowSig = '';
  if (vkb._tapT){ clearTimeout(vkb._tapT); vkb._tapT = 0 }
  vkbNowShow(null);
  Array.prototype.forEach.call(box.querySelectorAll('.pk'), function(el){
    var mm = +el.getAttribute('data-m');
    (vkb.el[mm] = vkb.el[mm] || []).push(el);
  });
  if (rl) rl.textContent = '88 键 · A0 – C8';
  if (typeof midiPaintHeld === 'function') midiPaintHeld();   /* v0.51.0：重画键盘后恢复 MIDI 按住高亮 */
  if (typeof practicePaintTargets === 'function' && typeof practice !== 'undefined' && practice) practicePaintTargets(practice.rel, true);   /* v0.52.0：恢复跟练目标键 */
}

/* 重击脉冲（v0.30.1）：同一个键每被弹响一次都重播 hit 动画，重复音不再是「一直亮着」。
   v0.54.0：优先用 WAAPI（合成层 transform），不再 remove→offsetWidth→add 强制回流；
   .hit 类仍照常打标（外部观察 / 旧样式兼容），只在没有 WAAPI 时才走 .hitcss 兜底。 */
function vkbPulse(midi){
  var els = vkb.el && vkb.el[midi];
  if (!els) return;
  var reduced = _motionReduced();
  for (var i = 0; i < els.length; i++){
    var el = els[i];
    if (el._hitAnim){ try { el._hitAnim.cancel() } catch(e){} el._hitAnim = null }
    el.classList.remove('hit');
    if (reduced) continue;
    if (typeof el.animate === 'function'){
      el.classList.add('hit');
      try {
        el._hitAnim = el.animate([
          {transform:'translateY(2.5px) scaleY(.955)'},
          {transform:'translateY(0) scaleY(1.02)', offset:.55},
          {transform:'none'}
        ], {duration:200, easing:'cubic-bezier(.22,.8,.3,1)'});
      } catch(e1){
        el.classList.remove('hit');
        el.classList.add('hitcss');
        void el.offsetWidth;
        el.classList.add('hit');
      }
    } else {
      el.classList.add('hitcss');
      void el.offsetWidth;          /* 老浏览器兜底：强制回流，动画从头播 */
      el.classList.add('hit');
    }
  }
}

/* 每帧（跟播 rAF）调用：rel = 本次时间轴上已经走过的秒数（ctx.currentTime - t0，可为负）。 */
function pianoTick(rel){
  if (!vkb.on) return;
  var ke = synth.keyEvs;
  if (!ke || !ke.length){
    if (vkb.painted && Object.keys(vkb.painted).length) vkbClear();
    return;
  }
  var started = null, ev0;
  while (vkb.idx < ke.length && ke[vkb.idx].t <= rel){
    ev0 = ke[vkb.idx];
    vkb.cur.push(ev0); vkb.idx++;
    if (!started) started = {};
    started[ev0.midi] = (started[ev0.midi] || 0) + 1;    /* 这一帧新起音（重复音也算） */
  }
  if (vkb.cur.length){
    var keep = [];
    for (var i = 0; i < vkb.cur.length; i++) if (vkb.cur[i].e > rel) keep.push(vkb.cur[i]);
    vkb.cur = keep;
  }
  /* 当前亮哪些键：同一音高两手都在按 → 3（两色都上）；
     独奏 / 音量拖到 0 的那只手不亮（耳朵听不见的不亮） */
  var hl = handLevels();
  var next = {}, j, ev, k, h;
  for (j = 0; j < vkb.cur.length; j++){
    ev = vkb.cur[j]; k = ev.midi; h = ev.hand;
    if (h === 1 && hl.R <= 0.001) continue;
    if (h === 2 && hl.L <= 0.001) continue;
    if (next[k] == null) next[k] = h;
    else if (next[k] !== h) next[k] = 3;
  }
  var old = vkb.painted || {};
  for (k in old){
    if (old.hasOwnProperty(k) && next[k] !== old[k]) vkbSetKey(+k, next[k] || 0);
  }
  for (k in next){
    if (next.hasOwnProperty(k) && old[k] !== next[k]) vkbSetKey(+k, next[k]);
  }
  vkb.painted = next;
  var litKeys = [];
  for (k in next){ if (next.hasOwnProperty(k) && next[k] > 0) litKeys.push(+k) }
  litKeys.sort(function(a, b){ return a - b });
  var nowSig = litKeys.join(',');
  if (nowSig !== vkb.nowSig){
    vkb.nowSig = nowSig;
    if (!vkb._tapT && typeof vkbNowShow === 'function' && typeof midiName === 'function')
      vkbNowShow(litKeys.map(function(mm){ return midiName(mm) }));
  }
  if (started){
    for (k in started){
      if (started.hasOwnProperty(k) && next[k] != null) vkbPulse(+k);
    }
  }
}

/* 点琴键试音：用当前音色（真实音色优先）短促弹一下，不参与排程。
   v0.51.0：vel 可传 MIDI 力度（1–127），力度越轻声音越小；不传时保持原来的 0.32 音量。 */
function pianoTap(midi, vel){
  var ctx = previewTapCtx();
  if (!ctx) return;
  var tb = synth.timbre || 'piano';
  var T = TIMBRES[tb] || TIMBRES.piano;
  var pick = pickSample(ctx, T, tb, midi);
  var buf = pick.buf, rate = pick.rate || 1;
  if (!buf) return;
  var vk = (vel == null) ? 1 : Math.max(0.35, Math.min(1, vel / 110));
  var peak = 0.32 * vk;
  var src = ctx.createBufferSource();
  src.buffer = buf;
  if (rate !== 1) src.playbackRate.value = rate;
  var g = ctx.createGain();
  var now = ctx.currentTime;
  var dur = (buf.duration || 1.2) / rate;
  var hold = Math.max(0.12, Math.min(1.0, dur * 0.85)), rel = 0.22;
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(peak, now + 0.005);
  g.gain.setValueAtTime(peak, now + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, now + hold + rel);
  src.connect(g); g.connect(ctx.destination);
  src.start(now);
  src.stop(now + hold + rel + 0.03);
}

function vkbTapFlash(el){
  if (!el) return;
  if (el._pressT) clearTimeout(el._pressT);
  el.classList.add('press');
  el._pressT = setTimeout(function(){
    el._pressT = 0;
    try { el.classList.remove('press') } catch(e){}
  }, 170);
}

function vkbSetOn(on, persist){
  vkb.on = !!on;
  var wrap = document.getElementById('vkbWrap'), chk = document.getElementById('vkbChk');
  if (wrap) wrap.classList.toggle('off', !vkb.on);
  if (wrap && !vkb.on) wrap.classList.remove('sticky');   /* v0.32.1：关掉后标题栏留作重新打开的入口，不再吸底 */
  if (chk && chk.checked !== vkb.on) chk.checked = vkb.on;
  if (!vkb.on) vkbClear();
  if (persist){ try { localStorage.setItem('ps_vkbOn', vkb.on ? '1' : '0') } catch(e){} }
  if (typeof syncMobileDock === 'function') syncMobileDock();
}

function vkbInit(){
  var on0 = true;
  try { on0 = localStorage.getItem('ps_vkbOn') !== '0' } catch(e){}
  vkbSetOn(on0, false);
  var chk = document.getElementById('vkbChk');
  if (chk) chk.addEventListener('change', function(){ vkbSetOn(chk.checked, true) });
  var box = document.getElementById('vkb');
  if (box) box.addEventListener('pointerdown', function(ev){
    var el = ev.target;
    while (el && el !== box && !(el.classList && el.classList.contains('pk'))) el = el.parentNode;
    if (!el || el === box) return;
    var m = +el.getAttribute('data-m');
    if (!(m > 0)) return;
    vkbTapFlash(el);
    pianoTap(m);
    /* v0.62.0：点哪个键就在标题栏报出音名，1.3s 后回到当前亮键 / 默认提示 */
    vkbNowShow([midiName(m)]);
    if (vkb._tapT) clearTimeout(vkb._tapT);
    vkb._tapT = setTimeout(function(){ vkb._tapT = 0; vkbNowRefresh(); }, 1300);
    if (typeof practicePress === 'function') practicePress(m);   /* v0.44.0：点键盘也能跟弹打分 */
  });
  if (typeof practiceInit === 'function') practiceInit();
}

/* ---------- 7.6.1 跟弹练习（v0.44.0 · 虫虫钢琴式跟弹打分；v0.52.0 目标引导 + 毫秒反馈） ----------
   打开「跟弹练习」后：
   · 电脑键盘：Z–M = 起始八度 C–B，Q–U = 高一个八度 C–B（再往右 I O P 到 E）；
     [ / ] 整体降 / 升八度；也可以用鼠标 / 触摸直接点 88 键键盘。
   · 每按一个键用当前音色试音，并和这次试听排程（synth.keyEvs，同一份亮键 / 发声数据）
     里最近的未判定音比对：±50ms 内「完美」，±150ms 内「不错」，超时没按「漏」，按错音「错」。
   · v0.52.0：起播前 0.8 秒预备；键盘提前 1 秒标出下一个要弹的键（临近变实线呼吸），HUD 显示
     「下一个」音名 / 和弦与倒计时；判定提示带偏快 / 偏慢毫秒数和错音应弹音名；HUD 增加进度条；
     漏音与错音都计入「错音重练」（从最早错处重新播放，中途即可点）。
   · 暂停时 AudioContext 冻结，时间轴也冻结，键盘评分暂停；重新播放自动重开一轮。
   纯前端，不依赖后端。 */
var PR_KEYMAP = (function(){
  var m = {};
  ['KeyZ','KeyS','KeyX','KeyD','KeyC','KeyV','KeyG','KeyB','KeyH','KeyN','KeyJ','KeyM']
    .forEach(function(c, i){ m[c] = i });
  ['KeyQ','Digit2','KeyW','Digit3','KeyE','KeyR','Digit5','KeyT','Digit6','KeyY','Digit7','KeyU']
    .forEach(function(c, i){ m[c] = 12 + i });
  ['KeyI','Digit9','KeyO','Digit0','KeyP'].forEach(function(c, i){ m[c] = 24 + i });
  return m;
})();
var PR_LEAD = 0.8;   /* v0.52.0：跟练起播预备时间（秒），让第一个音前有反应余地 */
var PR_HEAT_MAX = 12; /* v0.53.0：分段热力条最多切成 12 段（按小节合并） */
var practice = {
  on: false, evs: [], judged: null, idx: 0,
  perfect: 0, good: 0, miss: 0, wrong: 0, combo: 0, maxCombo: 0,
  oct: 3, win: 0.15, perfectWin: 0.05, tipTimer: null, flashTimer: null,
  best: null, done: 0, skipped: 0, finished: false, missedT: [], badT: [],
  rel: null, tgt: {}, tgtPainted: {}, nextText: '', lastJudge: null, scrollSig: '',
  hand: 'both', waitOn: false, waiting: false, waitT: 0, errTimes: [],
  heatSig: '', heatCur: -2,
  latency: 0, ladder: false, log: [], trendOpen: false, cal: null
};
var PR_BEST_KEY = 'ps_practice_best';     /* v0.45.0：按曲目保存最佳成绩（id 优先，未建档用 标题+音符指纹） */
var PR_HAND_KEY = 'ps_practiceHand';      /* v0.53.0：练习范围 双手 / 右手 / 左手 */
var PR_WAIT_KEY = 'ps_practiceWait';      /* v0.53.0：等音模式（到音自动停住，弹对再继续） */
var PR_LAT_KEY = 'ps_practiceLatency';    /* v0.56.0：输入延迟补偿（毫秒，正数 = 你比听到的拍子晚） */
var PR_LADDER_KEY = 'ps_practiceLadder';  /* v0.56.0：自动提速开关 */
var PR_LOG_KEY = 'ps_practiceLog';        /* v0.56.0：每首曲目最近 20 次练习记录（用于趋势） */

function practiceBase(){ return 12 * (practice.oct + 1) }   // oct=3 → C3 = 48

function practiceOctLabel(){
  var lo = practiceBase(), hi = lo + 28;
  return '键盘 ' + midiName(lo) + '–' + midiName(hi);
}

function practiceDefaultTip(){
  if (typeof midi !== 'undefined' && midi.connected) return 'MIDI 键盘直连 · 按键即评分 · 电脑键盘 Z–M / Q–U 也可用';
  return 'Z–M 低八度 · Q–U 高八度 · [ ] 换八度';
}
function practiceIdleTip(){
  return (practice.waiting && practice.waitOn) ? practiceWaitPrompt() : practiceDefaultTip();
}
function practiceWaitPrompt(){
  var ex = practiceExpectedInfo(practice.rel != null ? practice.rel : practice.waitT);
  return '等你弹 · ' + (ex.text || '下一个音');
}

/* v0.53.0：找当前该弹的音（±0.75 秒内最近未判定音；更远找 1.5 秒内最近的未来音），
   同刻 ±0.05 秒视为和弦，返回音名文本（最多 4 个 + …）。 */
function practiceExpectedInfo(rel){
  var ke = practice.evs || [], near = -1, nd = 1e9, next = -1, ntd = 1e9, i;
  for (i = practice.idx || 0; i < ke.length; i++){
    var d = ke[i].t - rel;
    if (practice.judged && practice.judged[i]) continue;
    if (d > 1.5) break;
    if (d < -0.75) continue;
    if (Math.abs(d) < nd){ nd = Math.abs(d); near = i }
    if (d >= -practice.win && d < ntd){ ntd = d; next = i }
  }
  var pick = near >= 0 ? near : next;
  if (pick < 0) return { midi: -1, text: '', t: Math.max(0, rel), idx: -1 };
  var t0 = ke[pick].t, ms = [], j;
  for (j = practice.idx || 0; j < ke.length; j++){
    if (ke[j].t > t0 + 0.05) break;
    if (ke[j].t < t0 - 0.05) continue;
    if (practice.judged && practice.judged[j]) continue;
    ms.push(ke[j].midi);
  }
  ms.sort(function(a, b){ return a - b });
  var uniq = [];
  for (j = 0; j < ms.length; j++) if (!uniq.length || uniq[uniq.length - 1] !== ms[j]) uniq.push(ms[j]);
  var text = uniq.slice(0, 4).map(midiName).join(' + ') + (uniq.length > 4 ? ' +…' : '');
  return { midi: ke[pick].midi, text: text, t: t0, idx: pick };
}

/* v0.53.0：练习范围（双手 / 右手 / 左手；没选的那只手仍作为伴奏播放） */
function practiceSetHand(v, persist){
  practice.hand = (v === 'right' || v === 'left') ? v : 'both';
  var sel = document.getElementById('prHandSel');
  if (sel && sel.value !== practice.hand) sel.value = practice.hand;
  if (persist){ try { localStorage.setItem(PR_HAND_KEY, practice.hand) } catch(e){} }
  if (!practice.on) return;
  if (practice.waiting) practiceWaitAbort();
  if (synth.playing && !synth.paused){
    var b = Math.max(0, (typeof follow !== 'undefined' && follow.bar >= 0) ? follow.bar : 0);
    stopAudio();
    var tok = synth.loadToken;
    setTimeout(function(){ if (synth.loadToken === tok) playNoteSequence({ fromBar: b }) }, 120);
  } else {
    practiceArm();
    if (synth.playing && audioCtx && !synth.paused) practiceSkipTo(audioCtx.currentTime - synth.t0);
  }
  var emptyRange = practice.on && !synth.playing && !synth.pending && !practice.evs.length;
  practiceSetTip(emptyRange ? '当前练习范围没有可弹的音 · 换「练习」范围或谱面分谱'
    : ('练习范围 → ' + (practice.hand === 'right' ? '右手（左手伴奏）' : (practice.hand === 'left' ? '左手（右手伴奏）' : '双手'))), emptyRange ? 0 : 1300);
}

/* v0.53.0：等音模式开关；中途关掉会把停住的那一拍放行 */
function practiceSetWait(on, persist){
  practice.waitOn = !!on;
  var chk = document.getElementById('prWaitChk');
  if (chk && chk.checked !== practice.waitOn) chk.checked = practice.waitOn;
  if (persist){ try { localStorage.setItem(PR_WAIT_KEY, practice.waitOn ? '1' : '0') } catch(e){} }
  if (!practice.waitOn && practice.waiting){
    practiceWaitDone();
    practiceSetTip('等音模式已关闭 · 继续播放', 1100);
    practiceRender();
  } else if (practice.on){
    practiceSetTip(practice.waitOn ? '等音模式：到每个音自动停住，弹对再继续（漏音不再计时）' : '', 1700);
  }
}

/* v0.53.0：分段练习——按小节把曲子切成最多 12 段，错过的段落显示热力色，点一下循环重练这一小段 */
function practiceBarsInfo(){
  if (!state.notes || !state.notes.length) return null;
  var tl = playbackTimeline(), tm = tl.tm, bars = Math.max(1, tl.bars | 0);
  var starts = [], i;
  for (i = 0; i <= bars; i++) starts.push(tm.tOf(i * tm.barLen));
  var segN = Math.min(PR_HEAT_MAX, bars), segs = [];
  for (i = 0; i < segN; i++){
    var b0 = Math.floor(i * bars / segN), b1 = Math.floor((i + 1) * bars / segN) - 1;
    if (b1 < b0) b1 = b0;
    segs.push({ i: i, b0: b0, b1: b1, t0: starts[b0], t1: starts[Math.min(bars, b1 + 1)] });
  }
  return { bars: bars, segs: segs, starts: starts };
}
function practiceBarAtAbs(info, t){
  var st = info.starts, bars = info.bars;
  if (t <= st[0]) return 0;
  if (t >= st[bars]) return bars - 1;
  var lo = 0, hi = bars;
  while (lo < hi - 1){ var m = (lo + hi) >> 1; if (st[m] <= t) lo = m; else hi = m; }
  return Math.min(bars - 1, Math.max(0, lo));
}
function practiceSegOfBar(info, bar){
  for (var i = 0; i < info.segs.length; i++) if (bar >= info.segs[i].b0 && bar <= info.segs[i].b1) return i;
  return -1;
}
function practiceRecordErr(relT){
  if (relT == null || relT < 0) return;
  var base = (synth && synth.base) || 0, abs = base + relT;
  var arr = practice.errTimes || (practice.errTimes = []);
  for (var i = 0; i < arr.length; i++) if (Math.abs(arr[i] - abs) < 0.03) return;
  arr.push(abs);
  if (arr.length > 400) arr.splice(0, arr.length - 400);
}
function practiceHeatMark(rel){
  var box = document.getElementById('prHeat');
  if (!box || box.hidden) return;
  var cur = -1;
  if (practice.on && !practice.finished && rel != null && state.notes && state.notes.length){
    try {
      var info = practiceBarsInfo(), base = (synth && synth.base) || 0;
      cur = practiceSegOfBar(info, practiceBarAtAbs(info, base + rel));
    } catch(e){}
  }
  if (cur === practice.heatCur) return;
  practice.heatCur = cur;
  var kids = box.children;
  for (var i = 0; i < kids.length; i++){
    var on = (+kids[i].getAttribute('data-seg')) === cur;
    if (kids[i].classList.contains('cur') !== on) kids[i].classList.toggle('cur', on);
  }
}
function practiceHeatRender(){
  var box = document.getElementById('prHeat');
  if (!box) return;
  var info = null;
  try { info = practiceBarsInfo(); } catch(e){}
  if (!practice.on || !practice.evs || !practice.evs.length || !info || !info.segs.length){
    box.hidden = true; practice.heatSig = ''; practice.heatCur = -2; return;
  }
  box.hidden = false;
  var counts = [], i;
  for (i = 0; i < info.segs.length; i++) counts.push(0);
  var errs = practice.errTimes || [];
  for (i = 0; i < errs.length; i++){
    var b = practiceBarAtAbs(info, errs[i]);
    var s = practiceSegOfBar(info, b);
    if (s >= 0) counts[s]++;
  }
  var sig = info.bars + '|' + counts.join(',');
  if (sig !== practice.heatSig){
    practice.heatSig = sig; practice.heatCur = -2;
    var html = '';
    for (i = 0; i < info.segs.length; i++){
      var sg = info.segs[i], c = counts[i];
      var cls = 'pr-seg' + (c >= 2 ? ' e2' : (c === 1 ? ' e1' : ''));
      var rng = sg.b1 > sg.b0 ? ('第 ' + (sg.b0 + 1) + '–' + (sg.b1 + 1) + ' 小节') : ('第 ' + (sg.b0 + 1) + ' 小节');
      var tip = rng + (c ? (' · ' + c + ' 处失误') : ' · 无失误') + ' · 点击循环重练这一段';
      html += '<button type="button" class="' + cls + '" data-seg="' + i + '" style="flex-grow:' + (sg.b1 - sg.b0 + 1) +
              '" title="' + tip + '" aria-label="' + tip + '"></button>';
    }
    box.innerHTML = html;
  }
  practiceHeatMark(practice.rel);
}
function practicePlaySegment(idx){
  if (!state.notes || !state.notes.length) return;
  var info = practiceBarsInfo(), sg = info && info.segs[idx];
  if (!sg) return;
  var la = document.getElementById('loopA'), lb = document.getElementById('loopB'), lc = document.getElementById('loopChk');
  if (la) la.value = String(sg.b0 + 1);
  if (lb) lb.value = String(sg.b1 + 1);
  if (lc) lc.checked = true;
  synth.loop = true;
  if (synth.playing || synth.pending) stopAudio();
  var tok = synth.loadToken;
  practiceSetTip('循环重练 ' + (sg.b1 > sg.b0 ? ('第 ' + (sg.b0 + 1) + '–' + (sg.b1 + 1) + ' 小节') : ('第 ' + (sg.b0 + 1) + ' 小节')) + ' · 再点其他段可切换', 1800);
  setTimeout(function(){ if (synth.loadToken === tok) playNoteSequence({ fromBar: sg.b0 }) }, 110);
}

/* v0.53.0：等音模式——到下一个音自动冻住 AudioContext（音频时钟、已排音符、高亮一起停），
   弹对目标音（和弦要全按完）才恢复；按错只提示应弹什么，不记漏音。 */
function practiceWaitChordRemain(){
  var ke = practice.evs || [], t0 = practice.waitT, i;
  for (i = practice.idx || 0; i < ke.length; i++){
    if (ke[i].t > t0 + 0.05) break;
    if (ke[i].t < t0 - 0.05) continue;
    if (!(practice.judged && practice.judged[i])) return true;
  }
  return false;
}
function practiceWaitHold(targetT, rel){
  if (practice.waiting) return;
  practice.waiting = true; practice.waitT = targetT;
  practice.rel = (rel != null ? rel : targetT - 0.03);
  try { practicePaintTargets(practice.rel, true) } catch(e){}
  var ctx = audioCtx;
  try { if (ctx && ctx.state === 'running') ctx.suspend() } catch(e){}
  var bar = document.getElementById('prBar');
  if (bar) bar.classList.add('pr-wait');
  practiceSetTip('', 0);
  practiceRender();
}
function practiceWaitAbort(){
  practice.waiting = false;
  var bar = document.getElementById('prBar');
  if (bar) bar.classList.remove('pr-wait');
}
function practiceWaitDone(){
  if (!practice.waiting) return;
  practice.waiting = false;
  var bar = document.getElementById('prBar');
  if (bar) bar.classList.remove('pr-wait');
  if (synth.playing && !synth.paused && audioCtx){
    try { if (audioCtx.state === 'suspended') audioCtx.resume() } catch(e){}
    /* 延到下一轮事件循环再重启跟播，避免在 practicePress 还没写完判定/完成提示时同步 tick */
    setTimeout(function(){
      if (synth.playing && !synth.paused && !practice.waiting){
        try { followStart(audioCtx, synth.t0, synth.base) } catch(e){}
      }
    }, 0);
  }
  syncPlayBtn();
}
function practiceWaitAbortAndResume(){
  var was = practice.waiting;
  practiceWaitAbort();
  if (was && synth.playing && audioCtx && !synth.paused){
    try { if (audioCtx.state === 'suspended') audioCtx.resume() } catch(e){}
    try { followStart(audioCtx, synth.t0, synth.base) } catch(e){}
  }
}

/* v0.45.0：练习成绩——每首曲各自记最佳准确率 / 最大连击（localStorage），
   同曲再练只刷新不改最佳；A–B 循环每一遍单独计分、一起争最佳。 */
function practiceStoreKey(){
  if (state.scoreId) return 'id:' + state.scoreId;
  var ns = state.notes || [];
  var a = ns[0] || {}, b = ns[ns.length - 1] || {};
  return 'tmp:' + (state.title || '未命名') + ':' + ns.length + ':' + (a.midi || 0) + ':' + (b.midi || 0) + ':' + (a.start || 0) + ':' + (b.start || 0);
}
function practiceAccuracy(){
  var total = practice.perfect + practice.good + practice.miss + practice.wrong;
  return total ? Math.round(100 * (practice.perfect + 0.65 * practice.good) / total) : null;
}
function practiceGrade(acc){
  if (acc == null) return '--';
  if (acc >= 95) return 'S';
  if (acc >= 88) return 'A';
  if (acc >= 78) return 'B';
  if (acc >= 65) return 'C';
  return 'D';
}

/* v0.52.0：下一个要弹的音（同刻多音 = 和弦，全部列出）与倒计时 */
function practiceNextInfo(rel){
  var ke = practice.evs || [], i, m;
  if (practice.finished) return { text: '本轮完成', keys: [] };
  if (!ke.length) return { text: '--', keys: [] };
  var j = practice.idx || 0;
  while (j < ke.length && practice.judged && practice.judged[j]) j++;
  if (j >= ke.length) return { text: '--', keys: [] };
  var t0 = ke[j].t, ms = [];
  for (i = j; i < ke.length && ke[i].t <= t0 + 0.045; i++){
    if (practice.judged && practice.judged[i]) continue;
    ms.push(ke[i].midi);
  }
  ms.sort(function(a, b){ return a - b });
  var uniq = [];
  for (i = 0; i < ms.length; i++) if (!uniq.length || uniq[uniq.length - 1] !== ms[i]) uniq.push(ms[i]);
  var nm = uniq.slice(0, 4).map(midiName).join(' + ') + (uniq.length > 4 ? ' +…' : '');
  if (rel != null && !practice.finished){
    var dt = t0 - rel;
    if (dt > 0.06) nm += ' · ' + dt.toFixed(1) + 's';
    else if (dt >= -practice.win) nm += ' · 现在';
  }
  return { text: nm, keys: uniq };
}

function practiceSetTargetEl(midi, state, force){
  var els = vkb.el && vkb.el[midi];
  if (!els || !els.length) return;
  var on = state > 0, now = state === 2;
  for (var i = 0; i < els.length; i++){
    var el = els[i];
    if (force || el.classList.contains('tgt') !== on) el.classList.toggle('tgt', on);
    if (force || el.classList.contains('tgtNow') !== now) el.classList.toggle('tgtNow', now);
  }
}
function practiceClearTargets(){
  var old = practice.tgtPainted || {}, k;
  for (k in old) if (old.hasOwnProperty(k)) practiceSetTargetEl(+k, 0, false);
  practice.tgtPainted = {}; practice.tgt = {}; practice.scrollSig = '';
}
/* 手机窄屏 88 键要横向滚动：目标键在可视区外时，把键盘滚到能看见目标的位置（同一组目标只滚一次，不抢手动滚动） */
function practiceScrollTargets(){
  var box = document.getElementById('vkb');
  if (!box || box.scrollWidth <= box.clientWidth + 4) return;
  var br = box.getBoundingClientRect(), left = Infinity, right = -Infinity, any = false, k;
  for (k in practice.tgt) if (practice.tgt.hasOwnProperty(k)){
    var els = vkb.el && vkb.el[k];
    if (!els || !els.length) continue;
    var r = els[0].getBoundingClientRect();
    if (!r.width) continue;
    if (r.left < left) left = r.left;
    if (r.right > right) right = r.right;
    any = true;
  }
  if (!any) return;
  if (left >= br.left + 18 && right <= br.right - 18) return;
  var center = (left + right) / 2 - br.left + box.scrollLeft;
  var maxLeft = Math.max(0, box.scrollWidth - box.clientWidth);
  var to = Math.max(0, Math.min(maxLeft, center - box.clientWidth / 2));
  try { if (box.scrollTo) box.scrollTo({ left: to, behavior: _scrollBehavior() }); else box.scrollLeft = to; }
  catch(e){ try { box.scrollLeft = to } catch(e2){} }
}
/* 每帧调用：把未来 1.05 秒内未判定的音标在 88 键键盘上（临近判定窗口的变实线呼吸）；
   同时刷新 HUD 的「下一个」文本。force=true 用于键盘 DOM 重画后恢复高亮。 */
function practicePaintTargets(rel, force){
  var ke = practice.evs || [], want = {}, i, m, st, n = 0;
  if (practice.on && !practice.finished && rel != null){
    var look = rel + 1.05, low = rel - practice.win - 0.02;
    for (i = practice.idx || 0; i < ke.length; i++){
      if (ke[i].t > look) break;
      if (practice.judged && practice.judged[i]) continue;
      if (ke[i].t < low) continue;
      m = ke[i].midi;
      st = (ke[i].t - rel <= 0.16) ? 2 : 1;
      if (!want[m] || st > want[m]){ if (!want[m]) n++; want[m] = st; }
      if (n >= 16) break;
    }
  }
  var old = practice.tgtPainted || {}, k, changed = !!force;
  for (k in old) if (old.hasOwnProperty(k) && want[k] == null){
    practiceSetTargetEl(+k, 0, false); changed = true;
  }
  for (k in want) if (want.hasOwnProperty(k) && (force || old[k] !== want[k])){
    practiceSetTargetEl(+k, want[k], !!force); changed = true;
  }
  practice.tgt = want;
  practice.tgtPainted = want;
  if (changed && practice.on && !practice.finished){
    var sig = [];
    for (k in want) if (want.hasOwnProperty(k)) sig.push(k);
    sig = sig.sort(function(a, b){ return a - b }).join(',');
    if (sig && sig !== practice.scrollSig){
      practice.scrollSig = sig;
      practiceScrollTargets();
    }
  }
  var info = practiceNextInfo(rel);
  var nx = document.getElementById('prNext');
  if (nx && practice.nextText !== info.text){
    nx.textContent = info.text;
    nx.title = practice.finished ? '本轮已完成' : (info.text === '--' ? '播放后这里会提示下一个要弹的音' : '下一个要弹：' + info.text);
    practice.nextText = info.text;
  }
}
function practiceLoadBest(){
  practice.best = null;
  try {
    var all = JSON.parse(localStorage.getItem(PR_BEST_KEY) || '{}') || {};
    var b = all[practiceStoreKey()];
    if (b && typeof b.acc === 'number'){
      practice.best = { acc: b.acc, combo: b.combo || 0, runs: b.runs || 0, at: b.at || 0, lastAcc: b.lastAcc };
    }
  } catch(e){}
}
function practiceSaveBest(acc){
  var key = practiceStoreKey(), all = {}, prev = null;
  try { all = JSON.parse(localStorage.getItem(PR_BEST_KEY) || '{}') || {} } catch(e){}
  prev = all[key] || null;
  var improved = !prev || acc > prev.acc || (acc === prev.acc && practice.maxCombo > (prev.combo || 0));
  var rec = {
    acc: improved ? acc : prev.acc,
    combo: improved ? practice.maxCombo : (prev.combo || 0),
    runs: ((prev && prev.runs) || 0) + 1,
    lastAcc: acc,
    at: improved ? Date.now() : (prev.at || Date.now())
  };
  all[key] = rec;
  try { localStorage.setItem(PR_BEST_KEY, JSON.stringify(all)) } catch(e){}
  practice.best = { acc: rec.acc, combo: rec.combo, runs: rec.runs, at: rec.at, lastAcc: rec.lastAcc };
  return improved;
}

/* ---------- v0.56.0 跟弹 5.0：输入延迟校准 / 自动提速 / 练习记录趋势 ---------- */
function practiceLoadLog(){
  practice.log = [];
  try {
    var all = JSON.parse(localStorage.getItem(PR_LOG_KEY) || '{}') || {};
    var arr = all[practiceStoreKey()];
    if (arr && arr.length) practice.log = arr.slice(-20);
  } catch(e){}
}
function practiceSaveRun(acc){
  var key = practiceStoreKey(), all = {};
  try { all = JSON.parse(localStorage.getItem(PR_LOG_KEY) || '{}') || {} } catch(e){}
  var arr = (all[key] && all[key].length) ? all[key].slice(-20) : [];
  var rec = {
    at: Date.now(), acc: acc, combo: practice.maxCombo || 0, grade: practiceGrade(acc),
    speed: Math.round((synth.speed || 1) * 100), hand: practice.hand || 'both',
    n: (practice.evs || []).length, skipped: practice.skipped || 0
  };
  arr.push(rec);
  if (arr.length > 20) arr = arr.slice(-20);
  all[key] = arr;
  try { localStorage.setItem(PR_LOG_KEY, JSON.stringify(all)) } catch(e){}
  practice.log = arr;
  return rec;
}
function practiceTrendStats(arr){
  var a = arr || practice.log || [];
  if (!a.length) return { n: 0, avg5: null, best: null, last: null, delta: null };
  var recent = a.slice(-5), sum = 0, i, best5 = 0, allBest = 0;
  for (i = 0; i < recent.length; i++){
    sum += recent[i].acc;
    if (recent[i].acc > best5) best5 = recent[i].acc;
  }
  for (i = 0; i < a.length; i++) if (a[i].acc > allBest) allBest = a[i].acc;
  var last = a[a.length - 1].acc;
  var prev = a.length >= 2 ? a[a.length - 2].acc : null;
  return {
    n: a.length, avg5: Math.round(sum / recent.length), best: allBest, last: last,
    delta: prev == null ? null : (last - prev)
  };
}
function practiceRenderTrend(){
  var box = document.getElementById('prTrend');
  var btn = document.getElementById('prTrendBtn');
  var sumEl = document.getElementById('prTrendSummary');
  var st = practiceTrendStats();
  if (sumEl) sumEl.textContent = st.n ? (st.avg5 + '%') : '--';
  if (btn){
    btn.title = st.n
      ? ('近 5 次平均 ' + st.avg5 + '% · 最佳 ' + st.best + '% · 共 ' + st.n + ' 次 · 点击查看趋势')
      : '还没有练习记录；完整弹完一轮后会显示准确率趋势';
    btn.setAttribute('aria-expanded', practice.trendOpen ? 'true' : 'false');
  }
  if (!box) return;
  if (!practice.trendOpen){ box.hidden = true; return; }
  box.hidden = false;
  var arr = practice.log || [];
  if (!arr.length){
    box.innerHTML = '<div class="pr-trend-empty">还没有记录 · 完整弹完一轮后，这里会按时间画出准确率趋势（最多保留 20 次）</div>';
    return;
  }
  var head = '<div class="pr-trend-head"><span class="pr-trend-title">最近 ' + arr.length + ' 次练习</span>' +
    '<span class="pr-trend-stats">近 5 次 <b>' + st.avg5 + '%</b> · 最佳 ' + st.best + '%</span></div>';
  var bars = '<div class="pr-trend-chart">', i;
  for (i = 0; i < arr.length; i++){
    var r = arr[i], acc = Math.max(0, Math.min(100, Math.round(r.acc)));
    var h = Math.max(3, Math.round(acc / 100 * 44));
    var grade = r.grade || practiceGrade(acc);
    var d = new Date(r.at || Date.now());
    var hh = d.getHours() < 10 ? '0' + d.getHours() : String(d.getHours());
    var mm = d.getMinutes() < 10 ? '0' + d.getMinutes() : String(d.getMinutes());
    var tip = '第 ' + (i + 1) + ' 次 · ' + acc + '% · ' + grade + ' · ' + (r.speed || 100) + '% 速度 · 连击 ' + (r.combo || 0) + ' · ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh + ':' + mm;
    bars += '<span class="pr-trend-col" title="' + tip.replace(/"/g, '&quot;') + '">' +
      '<i class="pr-trend-bar g' + grade + '" style="height:' + h + 'px"></i></span>';
  }
  bars += '</div>';
  box.innerHTML = head + bars;
}
function practiceToggleTrend(force){
  practice.trendOpen = (force == null) ? !practice.trendOpen : !!force;
  practiceRenderTrend();
}
function practiceSpeedPct(){
  var spd = document.getElementById('speedRange');
  return spd ? Math.round(+spd.value) : Math.round((synth.speed || 1) * 100);
}
function practiceSetSpeedPct(pct){
  var v = Math.round((+pct || 100) / 5) * 5;
  v = Math.max(40, Math.min(120, v));
  var spd = document.getElementById('speedRange');
  if (spd) spd.value = String(v);
  synth.speed = v / 100;
  var lab = document.getElementById('speedVal');
  if (lab) lab.textContent = synth.speed.toFixed(2) + '×';
  return v;
}
function practiceAdjustRel(rel){
  return (rel == null ? 0 : rel) - ((practice.latency || 0) / 1000);
}
function practiceSetLatency(ms, persist){
  var v = Math.round(+ms || 0);
  if (!isFinite(v)) v = 0;
  v = Math.max(-300, Math.min(300, v));
  practice.latency = v;
  var inp = document.getElementById('prLatency');
  if (inp) inp.value = String(v);
  var b = document.getElementById('prLatBtn');
  if (b) b.title = '当前输入延迟补偿 ' + (v > 0 ? '+' : '') + v + 'ms · 点此跟着 8 声节拍重新校准';
  if (persist){ try { localStorage.setItem(PR_LAT_KEY, String(v)) } catch(e){} }
  return v;
}
/* 纯函数：给一组「按键时刻 / 节拍时刻」（同一时钟，秒），算去掉最值后的平均偏差（毫秒），夹在 ±300 */
function practiceCalOffset(taps, beats){
  if (!taps || !beats || !taps.length || !beats.length) return 0;
  var ds = [], i, j;
  for (i = 0; i < taps.length; i++){
    var best = null, bd = 1e9;
    for (j = 0; j < beats.length; j++){
      var d = Math.abs(taps[i] - beats[j]);
      if (d < bd){ bd = d; best = beats[j] }
    }
    if (best != null && bd <= 0.48) ds.push((taps[i] - best) * 1000);
  }
  if (!ds.length) return 0;
  ds.sort(function(a, b){ return a - b });
  if (ds.length >= 5) ds = ds.slice(1, ds.length - 1);
  var sum = 0;
  for (i = 0; i < ds.length; i++) sum += ds[i];
  var v = Math.round(sum / ds.length);
  return Math.max(-300, Math.min(300, v));
}
function practiceCalClick(ctx, t){
  if (!ctx) return;
  try {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(1050, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);
    o.connect(g); g.connect(ctx.destination);
    o.start(t); o.stop(t + 0.08);
  } catch(e){}
}
function practiceCalCancel(quiet){
  var cal = practice.cal;
  if (cal){
    cal.active = false;
    if (cal.timers) for (var i = 0; i < cal.timers.length; i++) clearTimeout(cal.timers[i]);
    if (cal.endTimer) clearTimeout(cal.endTimer);
  }
  practice.cal = null;
  var box = document.getElementById('prCalBox');
  if (box) box.hidden = true;
  if (!quiet) practiceSetTip('已取消校准', 1100);
}
function practiceCalFinish(){
  var cal = practice.cal;
  if (!cal || !cal.active) return;
  cal.active = false;
  if (cal.timers) for (var i = 0; i < cal.timers.length; i++) clearTimeout(cal.timers[i]);
  if (cal.endTimer) clearTimeout(cal.endTimer);
  var box = document.getElementById('prCalBox');
  if (box) box.hidden = true;
  practice.cal = null;
  if (cal.taps.length < 4){
    practiceSetTip('校准样本不足（已点 ' + cal.taps.length + ' 下）· 至少跟拍 4 下', 2000);
    return;
  }
  var ms = practiceCalOffset(cal.taps, cal.beats);
  practiceSetLatency(ms, true);
  practiceSetTip('延迟已校准 ' + (ms > 0 ? '+' : '') + ms + 'ms（之后按拍判定会自动补偿）', 2600);
  practiceRender();
}
function practiceCalStart(){
  practiceCalCancel(true);
  var ctx = (typeof ensureCtx === 'function') ? ensureCtx() : (typeof audioCtx !== 'undefined' ? audioCtx : null);
  if (!ctx){ practiceSetTip('当前浏览器没有音频时钟，无法校准；可以直接在「延迟」框填毫秒', 2200); return false }
  try { if (ctx.state === 'suspended') ctx.resume() } catch(e){}
  if (synth.playing || synth.pending) stopAudio();
  var n = 8, gap = 0.75, t0 = (ctx.currentTime || 0) + 0.7;
  var beats = [], i;
  for (i = 0; i < n; i++) beats.push(t0 + i * gap);
  var cal = { active: true, beats: beats, taps: [], n: n, t0: t0, timers: [], endTimer: null };
  practice.cal = cal;
  for (i = 0; i < n; i++) practiceCalClick(ctx, beats[i]);
  var box = document.getElementById('prCalBox');
  if (box) box.hidden = false;
  var txt = document.getElementById('prCalTxt');
  if (txt) txt.textContent = '准备… 跟着 8 声节拍，每响一下点一次「跟拍」（0 / ' + n + '）';
  for (i = 0; i < n; i++){
    (function(idx){
      var at = Math.max(0, (beats[idx] - ctx.currentTime) * 1000);
      cal.timers.push(setTimeout(function(){
        if (!practice.cal || practice.cal !== cal || !cal.active) return;
        var t2 = document.getElementById('prCalTxt');
        if (t2) t2.textContent = '第 ' + (idx + 1) + ' / ' + n + ' 拍 · 跟着声音点「跟拍」（已点 ' + cal.taps.length + ' / ' + n + '）';
      }, at));
    })(i);
  }
  cal.endTimer = setTimeout(function(){
    if (!practice.cal || practice.cal !== cal || !cal.active) return;
    if (cal.taps.length >= 4) practiceCalFinish();
    else {
      var got = cal.taps.length;
      practiceCalCancel(true);
      practiceSetTip('校准超时（已点 ' + got + ' / ' + n + ' 下）· 再点一次「校准」，或直接在延迟框填毫秒', 2600);
    }
  }, Math.max(1200, (beats[n - 1] - ctx.currentTime + 1.5) * 1000));
  return true;
}
function practiceCalTapAt(now){
  var cal = practice.cal;
  if (!cal || !cal.active || cal.taps.length >= cal.n) return false;
  var best = null, bd = 1e9, i;
  for (i = 0; i < cal.beats.length; i++){
    var d = Math.abs(now - cal.beats[i]);
    if (d < bd){ bd = d; best = cal.beats[i] }
  }
  if (best == null || bd > 0.48) return false;   /* 离最近的拍太远：当成误触，不计入 */
  cal.taps.push(now);
  if (cal.taps.length >= cal.n){ practiceCalFinish(); return true }
  var txt = document.getElementById('prCalTxt');
  if (txt) txt.textContent = '已跟拍 ' + cal.taps.length + ' / ' + cal.n + ' · 继续跟着节拍点「跟拍」';
  return true;
}
function practiceCalTap(){
  var ctx = (typeof audioCtx !== 'undefined' && audioCtx) ? audioCtx : ((typeof ensureCtx === 'function') ? ensureCtx() : null);
  if (!ctx) return false;
  return practiceCalTapAt(ctx.currentTime);
}

function practiceFinish(){
  if (practice.finished) return;
  var acc = practiceAccuracy();
  if (acc == null) return;
  practiceWaitAbort();
  practice.finished = true;
  practiceSaveRun(acc);
  var improved = practiceSaveBest(acc);
  var msg = '本轮完成 · 准确率 ' + acc + '% · 最大连击 ' + practice.maxCombo + ' · 评级 ' + practiceGrade(acc);
  if (practice.miss) msg += ' · 漏 ' + practice.miss;
  if (practice.wrong) msg += ' · 错 ' + practice.wrong;
  if (improved) msg += ' · 新纪录';
  if (practice.ladder && acc >= 90){
    var cur = practiceSpeedPct();
    if (cur < 120){
      var nxt = practiceSetSpeedPct(cur + 5);
      msg += ' · 自动提速 → ' + (nxt / 100).toFixed(2) + '×（按「重来」接着练）';
    } else {
      msg += ' · 已到最高速 1.20×';
    }
  }
  practiceSetTip(msg, 0);
  practiceFlash(!practice.miss && !practice.wrong);
  practiceRender();
}

function practiceSetTip(t, keepMs){
  var el = document.getElementById('prTip');
  if (!el) return;
  if (practice.tipTimer){ clearTimeout(practice.tipTimer); practice.tipTimer = null }
  el.textContent = t || practiceIdleTip();
  if (keepMs){
    practice.tipTimer = setTimeout(function(){
      var e2 = document.getElementById('prTip');
      if (e2) e2.textContent = practiceIdleTip();
      practice.tipTimer = null;
    }, keepMs);
  }
}

function practiceFlash(ok){
  var bar = document.getElementById('prBar');
  if (!bar) return;
  var cls = ok ? 'pr-good' : 'pr-bad';
  bar.classList.remove('pr-good', 'pr-bad');
  bar.classList.add(cls);
  /* v0.54.0：去掉 remove→offsetWidth→add 的强制回流；用 WAAPI 叠一层轻量描边脉冲，
     连续判定也每次都有反馈 */
  if (bar.animate && !_motionReduced()){
    try {
      if (practice._flashAnim){ try { practice._flashAnim.cancel() } catch(e0){} }
      practice._flashAnim = bar.animate(ok
        ? [{boxShadow:'inset 0 0 0 1px rgba(111,227,196,.55), 0 0 18px -4px rgba(111,227,196,.55)'},
           {boxShadow:'inset 0 0 0 1px rgba(111,227,196,0), 0 0 0 -4px rgba(111,227,196,0)'}]
        : [{boxShadow:'inset 0 0 0 1px rgba(255,154,168,.55), 0 0 18px -4px rgba(255,154,168,.5)'},
           {boxShadow:'inset 0 0 0 1px rgba(255,154,168,0), 0 0 0 -4px rgba(255,154,168,0)'}],
        {duration:280, easing:'cubic-bezier(.22,1,.36,1)'});
    } catch(e1){}
  }
  if (practice.flashTimer) clearTimeout(practice.flashTimer);
  practice.flashTimer = setTimeout(function(){
    try { bar.classList.remove('pr-good', 'pr-bad') } catch(e){}
  }, 260);
}

function practiceRender(){
  var set = function(id, v){ var el = document.getElementById(id); if (el) el.textContent = v };
  var total = (practice.evs || []).length;
  var progN = practice.finished ? total : Math.min(total, (practice.done || 0) + (practice.skipped || 0));
  set('prProg', progN + '/' + total);
  var pf = document.getElementById('prProgFill');
  if (pf) pf.style.width = (total ? Math.round(100 * progN / total) : 0) + '%';
  set('prPerfect', practice.perfect);
  set('prGood', practice.good);
  set('prMiss', practice.miss);
  set('prWrong', practice.wrong);
  set('prCombo', practice.combo + (practice.combo > 0 && practice.combo === practice.maxCombo && practice.combo >= 10 ? ' 🔥' : ''));
  var acc = practiceAccuracy();
  set('prAcc', acc == null ? '--' : acc + '%');
  var b = practice.best;
  set('prBest', b ? (b.acc + '% · ' + b.combo + '连') : '--');
  var be = document.getElementById('prBest');
  if (be) be.title = b ? ('最佳 ' + b.acc + '% · 最大连击 ' + b.combo + ' · 已完成 ' + (b.runs || 0) + ' 遍 · 最近 ' + (b.lastAcc != null ? b.lastAcc + '%' : '--') + '；完成一轮后自动记录，同曲只留最好成绩') : '完成一轮后自动记录最佳成绩';
  var rm = document.getElementById('prRetryMiss');
  if (rm){
    var badN = (practice.missedT ? practice.missedT.length : 0) + (practice.badT ? practice.badT.length : 0);
    rm.hidden = !badN;
    rm.title = badN ? '从本轮第一个漏音 / 错音处重新播放（只练这一处往后）' : '没有漏音或错音';
  }
  var po = document.getElementById('prOct');
  if (po){
    if (typeof midi !== 'undefined' && midi.connected){
      po.textContent = 'MIDI 直连 · ' + midiShortName(midi.deviceName, 12);
      po.title = '已连接 ' + (midi.deviceName || 'MIDI 键盘') + '；MIDI 输入按实际音高直接评分，不用设八度（电脑键盘仍可用 [ / ] 换八度）';
    } else {
      po.textContent = practiceOctLabel();
      po.title = '电脑键盘与屏幕琴键的八度范围（[ / ] 切换）';
    }
  }
  var hs = document.getElementById('prHandSel');
  if (hs && hs.value !== practice.hand) hs.value = practice.hand;
  var wc = document.getElementById('prWaitChk');
  if (wc && wc.checked !== practice.waitOn) wc.checked = practice.waitOn;
  var latI = document.getElementById('prLatency');
  if (latI && document.activeElement !== latI && latI.value !== String(practice.latency)) latI.value = String(practice.latency);
  var lc = document.getElementById('prLadderChk');
  if (lc && lc.checked !== !!practice.ladder) lc.checked = !!practice.ladder;
  practiceRenderTrend();
  practiceHeatRender();
  practicePaintTargets(practice.rel, false);
}

/* 取这次试听里「耳朵能听见的」音：被独奏 / 音量 0 关掉的那只手不算任务。
   v0.52.0：还没起播（synth.keyEvs 为空）时按当前谱面临时推导一份预览排程，
   让 HUD 的进度 / 下一个音在按播放前就能看到；真正起播时 vkbArm 会用 synth.keyEvs 重新 Arm。 */
function practiceArm(){
  if (practice.cal) practiceCalCancel(true);
  var ke = (synth.keyEvs || []).slice();
  if (!ke.length && state.notes && state.notes.length && typeof playbackTimeline === 'function' && typeof buildEvents === 'function' && typeof prepareEvents === 'function'){
    try {
      var tl = playbackTimeline(), all = buildEvents(state.notes, tl.tm);
      var hmode = state.handMode || 'both';
      var evs = prepareEvents(all, 0, hmode);
      var ab = synth.loop ? getABRange(tl.tm, tl.bars) : null;
      if (ab){
        var evsLoop = [];
        for (var li = 0; li < evs.length; li++){
          var le = evs[li], lAbs = le.t;
          if (lAbs >= ab.lb - 1e-4) continue;
          if (le.dur > ab.lb - lAbs) le.dur = Math.max(0.05, ab.lb - lAbs);
          evsLoop.push(le);
        }
        evs = evsLoop;
      }
      ke = evs.map(function(e){ return { t: e.t, e: e.t + Math.max(0.14, e.dur), midi: e.midi, hand: evHand(e) } });
    } catch(e0){}
  }
  var hl = (typeof handLevels === 'function') ? handLevels() : { R: 1, L: 1 };
  ke = ke.filter(function(ev){
    if (ev.hand === 1) return hl.R > 0.001;
    if (ev.hand === 2) return hl.L > 0.001;
    return true;
  });
  var hadEv = ke.length > 0;
  /* v0.53.0：练习范围只判一只手，另一只手仍照常伴奏播放 */
  if (practice.hand === 'right') ke = ke.filter(function(ev){ return evHand(ev) === 1 });
  else if (practice.hand === 'left') ke = ke.filter(function(ev){ return evHand(ev) === 2 });
  ke.sort(function(a, b){ return a.t - b.t });
  practice.evs = ke;
  practice.judged = new Uint8Array(ke.length);
  practice.idx = 0;
  practice.perfect = practice.good = practice.miss = practice.wrong = 0;
  practice.combo = practice.maxCombo = 0;
  practice.done = practice.skipped = 0;
  practice.finished = false; practice.missedT = []; practice.badT = [];
  practice.rel = null; practice.lastJudge = null; practice.nextText = '';
  practice.scrollSig = '';
  practice.waiting = false; practice.waitT = 0;
  practice.errTimes = []; practice.heatSig = ''; practice.heatCur = -2;
  var b0 = document.getElementById('prBar');
  if (b0) b0.classList.remove('pr-wait');
  practiceClearTargets();
  practiceLoadBest();
  practiceLoadLog();
  practiceSetTip(hadEv && !ke.length && practice.on ? '当前练习范围没有可弹的音 · 换「练习」范围或谱面分谱' : '');
  practiceRender();
}

/* 新谱加载好 / 从曲谱库打开时（还没起播）：刷新该曲的最佳记录，不丢旧统计之外的会话状态 */
function practiceScoreChanged(){
  if (!practice.on || synth.playing) return;
  practiceArm();
}

/* 中途打开练习：已经播过去的音不追认，从现在开始算 */
function practiceSkipTo(rel){
  var ke = practice.evs;
  while (practice.idx < ke.length && ke[practice.idx].t < rel - practice.win){
    practice.judged[practice.idx] = 1;
    practice.skipped++;
    practice.idx++;
  }
}

/* v0.52.0：错音时找最近的未判定音（±0.75 秒内给应弹提示；更远则找接下来 1.5 秒内最近的一个），
   把它的时间记进 badT，错音重练就能从这一处开始。 */
function practiceBadTime(rel){
  var ex = practiceExpectedInfo(rel);
  var hint = (ex.midi >= 0 && Math.abs(ex.t - rel) <= 0.75) ? ex.midi : -1;
  var t = ex.midi >= 0 ? ex.t : Math.max(0, rel);
  if (t >= 0){
    var dup = false;
    for (var j = 0; j < practice.badT.length; j++) if (Math.abs(practice.badT[j] - t) < 0.03){ dup = true; break }
    if (!dup) practice.badT.push(t);
    practiceRecordErr(t);
  }
  return hint;
}

function practicePress(midi){
  if (!practice.on || !synth.playing || synth.paused || !practice.evs.length) return false;
  var ctx = audioCtx;
  if (!ctx) return false;
  var rawRel = ctx.currentTime - synth.t0;
  var rel = practice.waiting ? rawRel : practiceAdjustRel(rawRel);
  var ke = practice.evs;
  if (rel < ke[0].t - practice.win) return false;   /* 起播预备 / 长休止前按键只试音，不判错 */
  var best = -1, bdt = 1e9, w = practice.win;
  /* 只扫下标指针前方 ±w 的未判定事件（已漏 / 已判的都在 idx 之前或被标记） */
  for (var i = practice.idx || 0; i < ke.length; i++){
    if (ke[i].t > rel + w) break;
    if (practice.judged[i]) continue;
    if (ke[i].t < rel - w) continue;
    if (ke[i].midi !== midi) continue;
    var ad = Math.abs(ke[i].t - rel);
    if (ad < bdt){ bdt = ad; best = i }
  }
  if (best >= 0){
    practice.judged[best] = 1;
    practice.done++;
    var dt = ke[best].t - rel, ms = Math.round(dt * 1000);
    if (practice.waiting){
      /* 等音模式：弹对就放行（和弦要全部按完），不显示快慢毫秒 */
      practice.good++; practice.combo++;
      var stillW = practiceWaitChordRemain();
      if (!stillW) practiceWaitDone();
      var restTxt = stillW ? practiceExpectedInfo(rel).text : '';
      practice.lastJudge = { kind: 'good', midi: midi, ms: null, at: rel, target: ke[best].midi, wait: true };
      practiceSetTip('弹对了 · ' + midiName(midi) + (restTxt ? ' · 还差 ' + restTxt : ''), 950);
      practiceFlash(true);
    } else {
      var timing = '';
      if (Math.abs(ms) >= 5) timing = ' · ' + (ms > 0 ? '偏快 ' : '偏慢 ') + Math.abs(ms) + 'ms';
      if (bdt <= practice.perfectWin){
        practice.perfect++; practice.combo++;
        practice.lastJudge = { kind: 'perfect', midi: midi, ms: ms, at: rel, target: ke[best].midi };
        practiceSetTip('完美 · ' + midiName(midi) + timing, 1000);
        practiceFlash(true);
      } else {
        practice.good++; practice.combo++;
        practice.lastJudge = { kind: 'good', midi: midi, ms: ms, at: rel, target: ke[best].midi };
        practiceSetTip('不错 · ' + midiName(midi) + timing, 1000);
        practiceFlash(true);
      }
    }
    if (practice.combo > practice.maxCombo) practice.maxCombo = practice.combo;
  } else {
    practice.wrong++; practice.combo = 0;
    var hint = practiceBadTime(rel);
    var exw = practiceExpectedInfo(rel);
    var expTxt = exw.text || (hint >= 0 ? midiName(hint) : '');
    practice.lastJudge = { kind: 'wrong', midi: midi, ms: null, at: rel, target: hint };
    practiceSetTip('没对上拍 · ' + midiName(midi) + (expTxt ? ' · 应弹 ' + expTxt : ''), 1100);
    practiceFlash(false);
  }
  practice.rel = rawRel;
  practiceRender();
  if (practice.done + practice.skipped >= ke.length) practiceFinish();
  return true;
}

function practiceTick(rel){
  if (!practice.on) return;
  if (practice.waiting) return;
  var ke = practice.evs;
  if (!ke.length) return;
  practice.rel = rel;
  /* v0.53.0：等音模式——下一个音快到时先冻住时钟，不进入漏音判定 */
  if (practice.waitOn && !practice.finished && practice.idx < ke.length){
    var wi = practice.idx;
    while (wi < ke.length && practice.judged && practice.judged[wi]) wi++;
    if (wi < ke.length && rel >= ke[wi].t - 0.04 && rel <= ke[wi].t + practice.win){
      practiceWaitHold(ke[wi].t, rel);
      return;
    }
  }
  var changed = false, w = practice.win;
  var jrel = practiceAdjustRel(rel);   /* v0.56.0：漏音判定同样按输入延迟补偿后的时间轴 */
  while (practice.idx < ke.length && ke[practice.idx].t < jrel - w){
    if (!practice.judged[practice.idx]){
      practice.judged[practice.idx] = 2;
      practice.done++;
      practice.missedT.push(ke[practice.idx].t);
      practiceRecordErr(ke[practice.idx].t);
      practice.miss++; practice.combo = 0; changed = true;
    }
    practice.idx++;
  }
  if (practice.done + practice.skipped >= ke.length) practiceFinish();
  else if (changed) practiceRender();
  else { practicePaintTargets(rel, false); practiceHeatMark(rel); }
}

function practiceFlashKey(midi){
  var els = vkb.el && vkb.el[midi];
  if (!els) return;
  for (var i = 0; i < els.length; i++) vkbTapFlash(els[i]);
}

function practiceKeyDown(midiNote, vel){
  practiceFlashKey(midiNote);
  pianoTap(midiNote, vel);
  practicePress(midiNote);
}

function practiceSetOn(on, persist){
  if (!on && practice.waiting) practiceWaitAbortAndResume();
  if (!on && practice.cal) practiceCalCancel(true);
  practice.on = !!on;
  var chk = document.getElementById('practiceChk'), bar = document.getElementById('prBar');
  if (chk && chk.checked !== practice.on) chk.checked = practice.on;
  if (bar) bar.hidden = !practice.on;
  if (!practice.on){
    practice.rel = null;
    practiceClearTargets();
  }
  practiceRender();
  if (practice.on && !vkb.on) vkbSetOn(true, true);     // 没键盘时打开练习：顺手把 88 键亮出来
  if (practice.on){
    practiceArm();
    if (synth.playing && audioCtx && !synth.paused) practiceSkipTo(audioCtx.currentTime - synth.t0);
  } else {
    practiceSetTip('');
  }
  if (persist){ try { localStorage.setItem('ps_practiceOn', practice.on ? '1' : '0') } catch(e){} }
  if (typeof syncMobileDock === 'function') syncMobileDock();
}

function practiceReset(){
  practiceArm();
  if (!state.notes || !state.notes.length) return;
  if (synth.playing){ stopAudio(); var tok = synth.loadToken; setTimeout(function(){ if (synth.loadToken === tok) playNoteSequence() }, 100) }
  else playNoteSequence();
}

/* v0.45.0：从本轮第一个漏音处重新练习（只算后面的音），不用整首重来
   v0.52.0：错音和漏音一起算，取最早的一处；中途出现错音后按钮即可点。 */
function practiceRetryMiss(){
  var times = (practice.missedT || []).concat(practice.badT || []);
  if (!times.length || !state.notes || !state.notes.length) return;
  /* v0.53.0：错音时间是相对本次起播的时间，换成绝对时间轴秒数（中途从某小节起播也能重练对位置） */
  var base = (synth && synth.base) || 0;
  var sec = Math.max(0, base + Math.min.apply(null, times));
  if (synth.playing) stopAudio();
  practiceArm();
  var tok = synth.loadToken;
  setTimeout(function(){ if (synth.loadToken === tok) playNoteSequence({ from: sec }) }, 110);
}

function practiceInit(){
  var on0 = false;
  try { on0 = localStorage.getItem('ps_practiceOn') === '1' } catch(e){}
  try {
    var h0 = localStorage.getItem(PR_HAND_KEY);
    if (h0 === 'right' || h0 === 'left') practice.hand = h0;
    practice.waitOn = localStorage.getItem(PR_WAIT_KEY) === '1';
    var lat0 = +(localStorage.getItem(PR_LAT_KEY) || 0);
    if (isFinite(lat0)) practiceSetLatency(lat0, false);
    practice.ladder = localStorage.getItem(PR_LADDER_KEY) === '1';
  } catch(e){}
  practiceLoadLog();
  var chk = document.getElementById('practiceChk');
  if (chk) chk.addEventListener('change', function(){ practiceSetOn(chk.checked, true) });
  var rst = document.getElementById('prReset');
  if (rst) rst.addEventListener('click', practiceReset);
  var rtm = document.getElementById('prRetryMiss');
  if (rtm) rtm.addEventListener('click', practiceRetryMiss);
  var hs = document.getElementById('prHandSel');
  if (hs){
    hs.value = practice.hand;
    hs.addEventListener('change', function(){ practiceSetHand(hs.value, true) });
  }
  var wc = document.getElementById('prWaitChk');
  if (wc){
    wc.checked = practice.waitOn;
    wc.addEventListener('change', function(){ practiceSetWait(wc.checked, true) });
  }
  /* v0.56.0：延迟补偿 / 节拍校准 / 自动提速 / 练习趋势 */
  var latI = document.getElementById('prLatency');
  if (latI){
    latI.value = String(practice.latency || 0);
    latI.addEventListener('change', function(){
      var v = practiceSetLatency(latI.value, true);
      practiceSetTip('输入延迟补偿 → ' + (v > 0 ? '+' : '') + v + 'ms' + (v ? '（判定按这个值提前）' : '（不补偿）'), 1700);
    });
    latI.addEventListener('keydown', function(ev){
      if (ev.key === 'Enter'){ ev.preventDefault(); latI.blur(); }
    });
  }
  var latB = document.getElementById('prLatBtn');
  if (latB) latB.addEventListener('click', function(){
    try { latB.blur() } catch(e0){}
    if (practice.cal && practice.cal.active) practiceCalCancel(false);
    else practiceCalStart();
  });
  var calT = document.getElementById('prCalTap');
  if (calT) calT.addEventListener('click', function(){
    try { calT.blur() } catch(e0){}
    practiceCalTap();
  });
  var calC = document.getElementById('prCalCancel');
  if (calC) calC.addEventListener('click', function(){
    try { calC.blur() } catch(e0){}
    practiceCalCancel(false);
  });
  var ladC = document.getElementById('prLadderChk');
  if (ladC){
    ladC.checked = !!practice.ladder;
    ladC.addEventListener('change', function(){
      practice.ladder = !!ladC.checked;
      try { localStorage.setItem(PR_LADDER_KEY, practice.ladder ? '1' : '0') } catch(e0){}
      practiceSetTip(practice.ladder
        ? '自动提速已开启：一轮准确率 ≥ 90% 后，下一遍速度自动 +5%（最高 1.20×）'
        : '自动提速已关闭', 2000);
    });
  }
  var trB = document.getElementById('prTrendBtn');
  if (trB) trB.addEventListener('click', function(){ practiceToggleTrend(); });
  var heat = document.getElementById('prHeat');
  if (heat) heat.addEventListener('click', function(ev){
    var el = ev.target;
    while (el && el !== heat && el.getAttribute('data-seg') == null) el = el.parentNode;
    if (el && el !== heat) practicePlaySegment(+el.getAttribute('data-seg'));
  });
  practiceSetOn(on0, false);
  document.addEventListener('keydown', function(ev){
    if (!practice.on) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    var tg = ev.target || {};
    var tag = String(tg.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tg.isContentEditable) return;
    var ne = document.getElementById('noteEdit');
    if (ne && ne.style.display === 'block') return;
    var sm = document.getElementById('shareMask'), jm = document.getElementById('jpPubMask');
    if ((sm && !sm.hidden) || (jm && !jm.hidden)) return;
    if (practice.cal && practice.cal.active){
      if (ev.code === 'Space' || ev.code === 'Enter'){
        ev.preventDefault();
        if (!ev.repeat) practiceCalTap();
      }
      return;
    }
    if (ev.code === 'BracketLeft' || ev.code === 'BracketRight'){
      ev.preventDefault();
      if (ev.repeat) return;
      practice.oct = Math.max(0, Math.min(7, practice.oct + (ev.code === 'BracketRight' ? 1 : -1)));
      practiceRender();
      practiceSetTip('键盘八度 → ' + practiceOctLabel(), 900);
      return;
    }
    var rel = PR_KEYMAP[ev.code];
    if (rel == null) return;
    ev.preventDefault();
    if (ev.repeat) return;
    if (!state.notes || !state.notes.length) return;
    practiceKeyDown(practiceBase() + rel);
  });
}

/* ---------- 7.6.2 MIDI 键盘直连（v0.51.0；v0.55.0 MIDI 键盘 2.0：按住延音 / 踏板 / 力度 / 自动下一音） ----------
   · 改谱面板打开并选中音符时：按真实 MIDI 琴键 = 把当前音改成该音高（连续扫键 150ms 合并一次重排）。
     打开「下一音」后，单音选中时改完停手 150ms 自动跳到下一个音（按的是原音高也会确认并跳）。
   · 跟弹练习打开时：按真实 MIDI 琴键 = 按实际音高直接评分（不走电脑键盘的八度偏移）。
   · 两者都没开：按琴键 = 试音 + 亮键；v0.55.0 起按住即延音、松键收尾，支持 CC64 延音踏板。
   · MIDI 试音用独立的按住声部（midi.voices），与整曲试听互不干扰；力度控制音量与按键光晕。
   · 只读当前选中的一个输入设备；热插拔自动重连；通道 10（鼓）与 CC64 / CC120 / CC121 / CC123 单独处理。
   · 需要安全上下文（http://127.0.0.1、http://localhost 或 HTTPS）；不支持的浏览器/环境给出中文提示，不报错。 */
var MIDI_STORE = 'ps_midiInput';
var MIDI_ADV_STORE = 'ps_midiAdvance';
/* v0.57.0：BLE-MIDI 网页蓝牙直连（Web Bluetooth · 无需系统配对）
   服务 UUID 03b80e5a-ede8-4b33-a751-6ce34ec4c700 / 特征 7772e5db-3868-4112-a1a9-f2669d106bf3；
   Notify 收包（[header][timestamp][midi...]），解析后复用 midiHandleMessage 的改音 / 跟弹链路。 */
var BLE_MIDI_SERVICE = '03b80e5a-ede8-4b33-a751-6ce34ec4c700';
var BLE_MIDI_CHAR = '7772e5db-3868-4112-a1a9-f2669d106bf3';
var BLE_BATTERY_SERVICE = '0000180f-0000-1000-8000-00805f9b34fb';   /* v0.59.0：可选读键盘电量（Battery Service，键盘不支持则忽略） */
var BLE_BATTERY_CHAR = '00002a19-0000-1000-8000-00805f9b34fb';
var BLE_STORE = 'ps_bleLast';              /* v0.58.0：上次蓝牙直连设备 {id,name}，用于断线自动重连 / 重开页面回连 */
var BLE_RETRY_DELAYS = [600, 1500, 3000];  /* v0.58.0：意外断线自动重连退避（毫秒），共 3 次 */
var BLE_RETRY_MAX = BLE_RETRY_DELAYS.length;
/* v0.59.0：连接详情面板状态与本次连接统计（处理耗时 / 到达抖动 / 接收量 / 重连次数） */
var _blePanelOpen = false, _blePanelTimer = null;
function bleMidiNowMs(){
  return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') ? performance.now() : Date.now();
}
function bleMidiStatsFresh(){
  return { pkts: 0, msgs: 0, procLast: 0, procSum: 0, procN: 0, procMax: 0,
           jitterLast: 0, jitterSum: 0, jitterN: 0, prevAt: 0, prevDt: 0, lastAt: 0,
           reconnects: 0, startAt: bleMidiNowMs() };
}
function midiTip(msg, ms){
  try {
    if (typeof practice !== 'undefined' && practice && practice.on && typeof practiceSetTip === 'function') practiceSetTip(msg, ms || 1800);
  } catch(e){}
}
var midi = {
  supported: false, access: null, inputs: [], input: null, inputId: '',
  connecting: false, connected: false, error: '', held: {}, deviceName: '', stateTimer: null,
  pedal: false, pedalHeld: {}, vels: {}, voices: {}, lastNote: null, lastVel: 0,
  advance: false, advTimer: null, transport: '',
  ble: { supported: false, connecting: false, connected: false, device: null, char: null,
         deviceName: '', error: '', parser: null, onNotify: null, onDisconnect: null, timer: null,
         want: false, reconnecting: false, restoring: false, retries: 0, retryTimer: null,
         gen: 0, lastDevice: null, stage: '', battery: null, autoResume: false,
         stats: bleMidiStatsFresh(), _pktMsgs: [] }
};

/* v0.77.0：安卓 App 原生 MIDI 桥接（NativeMidi 插件）。Android WebView 不支持 Web MIDI / Web Bluetooth，
   App 内通过原生插件走 BLE MIDI GATT（蓝牙）或 Android MidiManager（USB / 系统 MIDI），
   收到数据后复用现有 bleMidiParser / midiHandleMessage。 */
var _NATIVE_MIDI_PLUGIN = null;
var NATIVE_MIDI = { enabled: false, bound: false, connected: false, mode: '', name: '', address: '',
                    connecting: false, parser: null, pktMsgs: [] };
function _nativeMidiPlugin(){
  if (_NATIVE_MIDI_PLUGIN) return _NATIVE_MIDI_PLUGIN;
  try {
    var c = window.Capacitor;
    if (!c) return null;
    if (c.Plugins && c.Plugins.NativeMidi) _NATIVE_MIDI_PLUGIN = c.Plugins.NativeMidi;
    else if (typeof c.registerPlugin === 'function') _NATIVE_MIDI_PLUGIN = c.registerPlugin('NativeMidi');
  } catch(e){}
  return _NATIVE_MIDI_PLUGIN;
}
function _nativeMidiAvailable(){
  if (!_isNativeApp()) return false;
  try {
    var c = window.Capacitor;
    var pf = (c && typeof c.getPlatform === 'function') ? c.getPlatform() : '';
    if (pf && pf !== 'android') return false;
  } catch(e){}
  return !!_nativeMidiPlugin();
}
function _nativeMidiB64ToU8(s){
  if (!s || typeof atob !== 'function') return null;
  try {
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  } catch(e){ return null; }
}
function nativeMidiApplyState(st){
  if (!midi || !midi.ble) return;
  st = st || {};
  var ble = midi.ble;
  NATIVE_MIDI.connecting = !!st.connecting;
  if (!st.connected && st.connecting){
    ble.native = true; ble.connecting = true; ble.stage = 'connect';
    if (typeof midiRender === 'function') midiRender();
    return;
  }
  if (st.connected){
    NATIVE_MIDI.connected = true;
    NATIVE_MIDI.mode = st.mode === 'usb' ? 'usb' : 'ble';
    NATIVE_MIDI.name = st.name || (NATIVE_MIDI.mode === 'ble' ? '蓝牙 MIDI 键盘' : 'USB MIDI 键盘');
    NATIVE_MIDI.address = st.address || '';
    if (NATIVE_MIDI.mode === 'ble'){
      ble.native = true;
      ble.connected = true; ble.connecting = false; ble.reconnecting = false; ble.restoring = false;
      ble.deviceName = NATIVE_MIDI.name; ble.error = ''; ble.stage = 'ready';
      ble.want = true; ble.autoResume = true; ble.retries = 0;
      midi.input = null; midi.inputs = []; midi.inputId = '';
    } else {
      bleMidiCleanup(false); ble.native = false;
      ble.connected = false; ble.connecting = false; ble.reconnecting = false; ble.restoring = false;
      ble.deviceName = ''; ble.stage = ''; ble.want = false;
      var inp = { id: 'native-usb:' + NATIVE_MIDI.address, name: NATIVE_MIDI.name, manufacturer: 'USB MIDI', native: true };
      midi.input = inp; midi.inputs = [inp]; midi.inputId = inp.id;
    }
    midi.connecting = false;
    midiSyncConnected();
    if (typeof midiRender === 'function') midiRender();
    return;
  }
  var was = NATIVE_MIDI.connected;
  var wasMode = NATIVE_MIDI.mode;
  NATIVE_MIDI.connected = false; NATIVE_MIDI.mode = ''; NATIVE_MIDI.name = ''; NATIVE_MIDI.address = '';
  NATIVE_MIDI.parser = null;
  if (ble.native || wasMode === 'ble'){
    bleMidiCleanup(false);
    ble.native = false;
    ble.connected = false; ble.connecting = false; ble.reconnecting = false; ble.restoring = false;
    ble.deviceName = ''; ble.stage = ''; ble.want = false; ble.error = '';
  }
  if (midi.input && midi.input.native){ midi.input = null; midi.inputs = []; midi.inputId = ''; }
  midi.connecting = false;
  midiSyncConnected();
  if (was){
    midiClearHeld();
    midiRender();
    midiTip(wasMode === 'ble' ? '蓝牙 MIDI 已断开' : 'MIDI 键盘已断开', 1600);
  } else if (typeof midiRender === 'function'){
    midiRender();
  }
}
function nativeMidiOnData(ev){
  if (!ev || !ev.data || !midi) return;
  var u8 = _nativeMidiB64ToU8(ev.data);
  if (!u8 || !u8.length) return;
  if (ev.mode === 'ble'){
    var ble = midi.ble;
    if (!ble || !ble.connected) return;
    if (!NATIVE_MIDI.parser) NATIVE_MIDI.parser = bleMidiParserCreate(function(msg){ NATIVE_MIDI.pktMsgs.push(msg); });
    var out = NATIVE_MIDI.pktMsgs;
    out.length = 0;
    var t0 = bleMidiNowMs();
    bleMidiParse(NATIVE_MIDI.parser, u8);
    var n = out.length;
    if (!n) return;
    midi._batching = true; midi._paintDirty = false; midi._actDirty = false;
    try {
      for (var i = 0; i < n; i++){ try { midiHandleMessage({ data: out[i] }) } catch(e1){} }
    } finally {
      midi._batching = false;
      if (midi._paintDirty && typeof midiPaintHeld === 'function') midiPaintHeld();
      if (midi._actDirty && typeof midiRenderActivity === 'function') midiRenderActivity();
      midi._paintDirty = false; midi._actDirty = false;
    }
    try { if (ble.stats) bleMidiRecordStats(t0, n); } catch(e2){}
  } else if (ev.mode === 'usb'){
    try { midiHandleMessage({ data: u8 }); } catch(e){}
  }
}
function nativeMidiInit(){
  if (!_nativeMidiAvailable()) return;
  var p = _nativeMidiPlugin();
  if (!p) return;
  NATIVE_MIDI.enabled = true;
  if (!NATIVE_MIDI.bound){
    NATIVE_MIDI.bound = true;
    try {
      if (typeof p.addListener === 'function'){
        Promise.resolve(p.addListener('midiData', nativeMidiOnData)).catch(function(){});
        Promise.resolve(p.addListener('midiState', nativeMidiApplyState)).catch(function(){});
      }
    } catch(e){}
  }
  try {
    Promise.resolve(p.getState()).then(function(st){ if (st && st.connected) nativeMidiApplyState(st); }).catch(function(){});
  } catch(e){}
}
function nativeMidiConnect(kind){
  var p = _nativeMidiPlugin();
  if (!p) return;
  try { var lc0 = previewTapCtx(); if (lc0 && lc0.state === 'suspended') lc0.resume() } catch(e0){}
  try { var ac0 = ensureCtx(); if (ac0 && ac0.state === 'suspended' && !(synth.playing && synth.paused)) ac0.resume() } catch(e0){}
  try { warmTapSamples(); } catch(eW){}
  if (kind === 'ble'){
    var ble = midi.ble;
    if (ble.connected && ble.native) return;
    if (ble.connecting) return;
    ble.supported = true; ble.want = true; ble.error = ''; ble.connecting = true; ble.stage = 'pick';
    ble.autoResume = true; ble.reconnecting = false; ble.restoring = false; ble.retries = 0;
    ble.stats = bleMidiStatsFresh(); ble.battery = null; ble.native = true;
    NATIVE_MIDI.parser = bleMidiParserCreate(function(msg){ NATIVE_MIDI.pktMsgs.push(msg); });
    midi.error = '';
    midiRender();
    Promise.resolve(p.connectBluetooth()).then(function(st){
      if (st && st.connected) nativeMidiApplyState(st);
    }).catch(function(err){
      ble.connecting = false; ble.want = false; ble.native = false; ble.stage = ''; ble.autoResume = false;
      ble.error = (err && err.message) ? ('连接蓝牙 MIDI 失败：' + err.message) : '连接蓝牙 MIDI 失败';
      midiSyncConnected(); midiRender();
    });
  } else {
    if (midi.connecting) return;
    midi.connecting = true; midi.error = '';
    midiRender();
    Promise.resolve(p.connectUsb()).then(function(st){
      if (st && st.connected) nativeMidiApplyState(st);
      else { midi.connecting = false; midiRender(); }
    }).catch(function(err){
      midi.connecting = false;
      midi.error = (err && err.message) ? ('连接 MIDI 失败：' + err.message) : '连接 MIDI 失败';
      midiRender();
    });
  }
}
function midiIsSupported(){
  if (_nativeMidiAvailable()) return true;
  return typeof navigator !== 'undefined' && !!navigator && typeof navigator.requestMIDIAccess === 'function';
}
function midiIsSecure(){
  return !(typeof window !== 'undefined' && window.isSecureContext === false);
}
function bleMidiSupported(){
  if (_nativeMidiAvailable()) return true;
  return typeof navigator !== 'undefined' && !!navigator && !!navigator.bluetooth
    && typeof navigator.bluetooth.requestDevice === 'function';
}
/* 统一「当前是否连着键盘」：Web MIDI（USB / 系统已配对蓝牙）与 BLE-MIDI 网页直连可同时在线，任一即可用；
   设备名优先显示蓝牙直连设备，方便用户确认当前按的是哪一台。 */
function midiSyncConnected(){
  if (!midi || !midi.ble) return;
  var bleOn = !!midi.ble.connected, webOn = !!midi.input;
  midi.connected = bleOn || webOn;
  if (bleOn){
    midi.transport = 'ble';
    midi.deviceName = midi.ble.deviceName || '蓝牙 MIDI 键盘';
  } else if (webOn){
    midi.transport = 'web';
    midi.deviceName = midi.input.name || midi.input.manufacturer || 'MIDI 键盘';
  } else {
    midi.transport = '';
    midi.deviceName = '';
  }
}
/* ---- BLE-MIDI 流解析器（纯函数，便于单测；严格按 BLE-MIDI 规范）----
   包结构：header(1 0 tsHigh) → timestamp(1 tsLow) → MIDI 消息（可多条，每条前有 timestamp）；
   支持 running status（数据字节直接跟在上一条状态后）、2 / 3 字节通道消息、系统消息、跨包 SysEx。
   时间戳不参与改谱 / 评分，只做流同步，避免把状态字节误当数据。 */
function bleMidiParserCreate(onMsg){
  return { onMsg: onMsg, running: 0, sysex: false };
}
function bleMidiToU8(data){
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data.buffer) return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || 0);
  if (data.length != null){
    var a = new Uint8Array(data.length);
    for (var i = 0; i < data.length; i++) a[i] = data[i] & 0xFF;
    return a;
  }
  return null;
}
function bleMidiParse(parser, data){
  if (!parser) return;
  var u8 = bleMidiToU8(data);
  if (!u8 || !u8.length) return;
  var i = 0, n = u8.length;
  function emit(arr){ if (typeof parser.onMsg === 'function') parser.onMsg(arr); }
  function skipTs(){
    if (i < n && (u8[i] & 0x80) && u8[i] !== 0xF0 && u8[i] !== 0xF7) i++;
  }
  if (parser.sysex){
    if ((u8[0] & 0xC0) === 0x80) i = 1;      /* 续包 header 后直接是 SysEx 数据，没有 timestamp */
    for (; i < n; i++){
      if (u8[i] === 0xF7){ parser.sysex = false; i++; break; }
    }
    if (parser.sysex) return;
    skipTs();
  } else {
    if ((u8[0] & 0xC0) !== 0x80) return;     /* header 必须满足 10xxxxxx */
    i = 1;
    if (i >= n) return;
    if (!(u8[i] & 0x80)) return;             /* 规范要求 header 后紧跟 timestampLow */
    i++;
  }
  while (i < n){
    var b = u8[i];
    if (b === 0xF0){                         /* SysEx 开始：同一包内一直扫到 F7，否则挂起等续包 */
      parser.sysex = true; i++;
      while (i < n && u8[i] !== 0xF7) i++;
      if (i < n && u8[i] === 0xF7){ parser.sysex = false; i++; }
      if (parser.sysex) return;
      skipTs();
      continue;
    }
    if (b === 0xF7){ i++; skipTs(); continue; }
    if (b >= 0xF1 && b <= 0xFF){             /* 系统消息：按固定长度跳过（本工具不消费） */
      var slen = (b === 0xF2) ? 3 : ((b === 0xF1 || b === 0xF3) ? 2 : 1);
      i += slen;
      if (i > n) i = n;
      skipTs();
      continue;
    }
    if (b >= 0x80 && b <= 0xEF){             /* 完整通道消息 */
      var ty = b & 0xF0;
      var ml = (ty === 0xC0 || ty === 0xD0) ? 2 : 3;
      if (i + ml > n) return;                /* 残包：丢弃，等待下一包 */
      var m = new Uint8Array(ml);
      m[0] = b;
      for (var k = 1; k < ml; k++) m[k] = u8[i + k] & 0x7F;
      parser.running = b;
      i += ml;
      emit(m);
      skipTs();
      continue;
    }
    if (parser.running){                     /* running status：后面直接是数据字节 */
      var rt = parser.running & 0xF0;
      var rml = (rt === 0xC0 || rt === 0xD0) ? 2 : 3;
      var need = rml - 1;
      if (i + need > n) return;
      var rm = new Uint8Array(rml);
      rm[0] = parser.running;
      for (var k2 = 0; k2 < need; k2++) rm[k2 + 1] = u8[i + k2] & 0x7F;
      i += need;
      emit(rm);
      skipTs();
      continue;
    }
    i++;
  }
}
function bleMidiErrText(err, phase){
  var n = err && err.name, msg = (err && err.message) || String(err || '');
  if (/cancel/i.test(msg)) return '已取消选择蓝牙设备 · 键盘需开机并处于 BLE MIDI 广播状态';
  if (n === 'TimeoutError') return '蓝牙连接超时 · 请确认键盘已开机、靠近设备且没有连到别的电脑 / 手机';
  if (n === 'SecurityError' || n === 'NotAllowedError') return '浏览器没有允许使用蓝牙 · 请检查地址栏左侧权限 / 站点设置（需 HTTPS 或 localhost）';
  if (n === 'NotFoundError'){
    if (phase === 'pick') return '附近没有发现 BLE MIDI 键盘 · 请确认键盘已开机、支持 BLE MIDI 且未被其他设备占用';
    return '这个设备没有提供标准 BLE MIDI 服务（它可能不是 BLE MIDI 键盘）';
  }
  if (n === 'NetworkError') return '蓝牙连接中断 · 请让键盘靠近电脑 / 手机后重试';
  if (n === 'NotSupportedError') return '当前浏览器不支持网页蓝牙（Web Bluetooth） · 请用电脑 Chrome / Edge 或安卓 Chrome';
  if (n === 'InvalidStateError') return '蓝牙适配器未开启 · 请先打开系统蓝牙后重试';
  return '蓝牙 MIDI 连接失败：' + (msg || '未知错误');
}
function bleMidiReadLast(){
  try {
    var raw = localStorage.getItem(BLE_STORE);
    if (!raw) return null;
    var o = JSON.parse(raw);
    if (o && (o.id || o.name)) return o;
  } catch(e){}
  return null;
}
function bleMidiRemember(dev, name){
  try {
    var id = (dev && dev.id) || '';
    var nm = name || (dev && dev.name) || '';
    if (id || nm) localStorage.setItem(BLE_STORE, JSON.stringify({ id: id, name: nm }));
  } catch(e){}
}
function bleMidiForget(){
  try { localStorage.removeItem(BLE_STORE); } catch(e){}
}
function bleMidiClearRetry(){
  var ble = midi && midi.ble;
  if (ble && ble.retryTimer){ clearTimeout(ble.retryTimer); ble.retryTimer = null; }
}
function bleMidiCleanup(disconnect){
  var ble = midi && midi.ble;
  if (!ble) return;
  if (ble.timer){ clearTimeout(ble.timer); ble.timer = null; }
  if (ble.retryTimer){ clearTimeout(ble.retryTimer); ble.retryTimer = null; }
  var dev = ble.device, ch = ble.char;
  if (dev && ble.onDisconnect){ try { dev.removeEventListener('gattserverdisconnected', ble.onDisconnect) } catch(e){} }
  if (ch && ble.onNotify){ try { ch.removeEventListener('characteristicvaluechanged', ble.onNotify) } catch(e){} }
  if (disconnect && dev && dev.gatt && dev.gatt.connected){ try { dev.gatt.disconnect() } catch(e2){} }
  ble.connected = false; ble.connecting = false; ble.device = null; ble.char = null;
  ble.deviceName = ''; ble.parser = null; ble.onNotify = null; ble.onDisconnect = null;
  ble.stage = ''; ble.battery = null;
}
/* 取消自动重连 / 自动回连 / 进行中的 attach（用户改用手动选择或手动断开） */
function bleMidiCancelPending(){
  var ble = midi && midi.ble;
  if (!ble) return;
  ble.gen++;
  bleMidiClearRetry();
  bleMidiCleanup(true);
  ble.connecting = false; ble.reconnecting = false; ble.restoring = false; ble.retries = 0;
}
/* 连接一个已知 BluetoothDevice（不弹设备选择器）：手动选择、自动重连、页面回连共用。
   用 ble.gen 代际号防止旧连接回调覆盖新状态；超时 / 失败统一清理并抛出带 phase 的错误。 */
function bleMidiAttach(device, opts){
  var ble = midi.ble;
  opts = opts || {};
  var myGen = ++ble.gen;
  var phase = 'connect', settled = false, serverRef = null;
  return new Promise(function(resolve, reject){
    function fail(err){
      if (settled) return;
      settled = true;
      if (myGen === ble.gen){
        bleMidiCleanup(true);
        ble.connecting = false; ble.connected = false;
        if (typeof midiRender === 'function') midiRender();
      }
      var e = (err && typeof err === 'object') ? err : { message: String(err || '') };
      if (!e.phase) e.phase = phase;
      reject(e);
    }
    ble.device = device;
    ble.deviceName = device.name || '蓝牙 MIDI 键盘';
    ble.connecting = true; ble.connected = false;
    ble.error = ''; ble.battery = null; ble.stage = 'connect';
    if (ble.timer){ clearTimeout(ble.timer); ble.timer = null; }
    ble.onDisconnect = function(){ if (ble.device === device && myGen === ble.gen) bleMidiLost(); };
    try { device.addEventListener('gattserverdisconnected', ble.onDisconnect) } catch(e){}
    ble.timer = setTimeout(function(){
      fail({ name: 'TimeoutError', message: 'timeout' });
    }, opts.timeout || 15000);
    if (typeof midiRender === 'function') midiRender();
    if (!device.gatt){ fail({ name: 'NotFoundError', message: '设备没有 GATT' }); return; }
    Promise.resolve().then(function(){
      if (myGen !== ble.gen) throw { stale: true };
      return device.gatt.connect();
    }).then(function(server){
      if (myGen !== ble.gen) throw { stale: true };
      serverRef = server;
      phase = 'service'; ble.stage = 'service';
      if (typeof midiRender === 'function') midiRender();
      return server.getPrimaryService(BLE_MIDI_SERVICE);
    }).then(function(svc){
      if (myGen !== ble.gen) throw { stale: true };
      phase = 'char'; ble.stage = 'char';
      if (typeof midiRender === 'function') midiRender();
      return svc.getCharacteristic(BLE_MIDI_CHAR);
    }).then(function(ch){
      if (myGen !== ble.gen) throw { stale: true };
      phase = 'notify'; ble.stage = 'notify';
      ble.char = ch;
      if (!ble._pktMsgs) ble._pktMsgs = [];
      ble.parser = bleMidiParserCreate(function(msg){ ble._pktMsgs.push(msg); });
      ble.onNotify = function(ev){
        var t0 = bleMidiNowMs();
        try {
          var v = ev && ev.target ? ev.target.value : null;
          if (!v) return;
          var out = ble._pktMsgs || (ble._pktMsgs = []);
          out.length = 0;
          bleMidiParse(ble.parser, v);
          var n = out.length;
          if (n){
            /* v0.59.0：同一包里的多个 MIDI 消息合并处理，高亮 / 徽章 / 详情只在包末刷新一次，降低和弦与快速跑动时的抖动 */
            midi._batching = true; midi._paintDirty = false; midi._actDirty = false;
            try {
              for (var mi = 0; mi < n; mi++){
                try { midiHandleMessage({ data: out[mi] }) } catch(e1){}
              }
            } finally {
              midi._batching = false;
              if (midi._paintDirty && typeof midiPaintHeld === 'function') midiPaintHeld();
              if (midi._actDirty && typeof midiRenderActivity === 'function') midiRenderActivity();
              midi._paintDirty = false; midi._actDirty = false;
            }
          }
          bleMidiRecordStats(t0, n);
        } catch(e){ midi._batching = false; }
      };
      try { ch.addEventListener('characteristicvaluechanged', ble.onNotify); } catch(e){}
      if (typeof midiRender === 'function') midiRender();
      return ch.startNotifications();
    }).then(function(){
      if (myGen !== ble.gen || !ble.connecting) throw { stale: true };
      if (settled) return;
      settled = true;
      if (ble.timer){ clearTimeout(ble.timer); ble.timer = null; }
      ble.connected = true; ble.connecting = false;
      ble.reconnecting = false; ble.restoring = false; ble.retries = 0;
      ble.error = ''; ble.stage = 'ready'; ble.autoResume = true;
      midiSyncConnected();
      bleMidiRemember(device, ble.deviceName);
      if (typeof midiRender === 'function') midiRender();
      bleMidiReadBattery(serverRef, myGen);
      if (_blePanelOpen && typeof bleMidiPanelRenderKnown === 'function') bleMidiPanelRenderKnown();
      resolve(device);
    }).catch(function(err){
      if (err && err.stale){
        try { if (device && device.gatt && device.gatt.connected) device.gatt.disconnect(); } catch(e){}
        if (!settled){ settled = true; reject({ stale: true }); }
        return;
      }
      fail(err);
    });
  });
}
function bleMidiConnect(){
  if (!midi || !midi.ble) return;
  var ble = midi.ble;
  if (ble.connected && (ble.char || ble.native)) return;
  if (ble.reconnecting || ble.restoring) bleMidiCancelPending();
  if (ble.connecting) return;
  /* v0.77.0：安卓 App 内走原生 BLE MIDI 桥接（WebView 没有 Web Bluetooth） */
  if (_nativeMidiAvailable()){ nativeMidiConnect('ble'); return; }
  ble.supported = bleMidiSupported();
  if (!ble.supported || !midiIsSecure()){
    ble.error = !ble.supported
      ? '当前浏览器不支持网页蓝牙（Web Bluetooth） · 请用电脑 Chrome / Edge 或安卓 Chrome；iPhone 请用 USB / 支持 BLE MIDI 的 App 桥接'
      : '当前页面不是 HTTPS / localhost，浏览器不允许使用蓝牙';
    midiRender();
    return;
  }
  ble.want = true; ble.error = ''; midi.error = '';
  ble.connecting = true; ble.stage = 'pick'; ble.autoResume = true;
  ble.stats = bleMidiStatsFresh(); ble.battery = null;
  midiRender();
  try { var lc0 = previewTapCtx(); if (lc0 && lc0.state === 'suspended') lc0.resume() } catch(e0){}
  try { var ac0 = ensureCtx(); if (ac0 && ac0.state === 'suspended' && !(synth.playing && synth.paused)) ac0.resume() } catch(e0){}   /* 主试听上下文仍按原逻辑解锁；即时弹奏实际走上面的 tapCtx */
  try { warmTapSamples(); } catch(eW){}   /* v0.74.0：连接即预热真实采样，第一声不等待解码 */
  var req;
  try {
    req = navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_MIDI_SERVICE] }],
      optionalServices: [BLE_MIDI_SERVICE, BLE_BATTERY_SERVICE]   /* v0.59.0：顺带请求可选电量服务；键盘不支持则忽略 */
    });
  } catch(e){
    ble.connecting = false; ble.want = false; ble.autoResume = false; ble.stage = '';
    ble.error = bleMidiErrText(e, 'pick');
    midiRender();
    return;
  }
  Promise.resolve(req).then(function(dev){
    if (!dev) throw { name: 'NotFoundError', message: '未选择设备', phase: 'pick' };
    return bleMidiAttach(dev, { timeout: 15000 }).then(function(d){
      midiTip('蓝牙 MIDI 已连接 · ' + ble.deviceName, 2000);
      return d;
    });
  }).catch(function(err){
    if (err && err.stale) return;
    ble.connecting = false; ble.want = false; ble.autoResume = false; ble.stage = '';
    ble.error = bleMidiErrText(err, (err && err.phase) || 'pick');
    midiSyncConnected();
    midiRender();
  });
}
function bleMidiRetryFail(){
  var ble = midi && midi.ble;
  if (!ble) return;
  bleMidiClearRetry();
  ble.reconnecting = false; ble.restoring = false; ble.connecting = false;
  ble.connected = false; ble.retries = 0; ble.want = false;
  ble.error = '蓝牙自动重连失败 · 请确认键盘已开机后点「重连蓝牙」';
  midiSyncConnected();
  midiRender();
  midiTip('蓝牙自动重连失败', 1800);
}
/* 意外断线自动重连：保留已授权设备，按 600 / 1500 / 3000ms 退避重连 3 次，期间不弹设备选择器；
   全部失败后才回到「重连蓝牙」手动入口；点「重新选择」可随时取消并打开选择器。 */
function bleMidiScheduleRetry(delay){
  var ble = midi && midi.ble;
  if (!ble) return;
  bleMidiClearRetry();
  ble.retryTimer = setTimeout(function(){
    ble.retryTimer = null;
    if (!ble.reconnecting || !ble.want || ble.connected) return;
    var dev = ble.lastDevice;
    if (!dev || !dev.gatt){ bleMidiRetryFail(); return; }
    ble.retries++;
    midiSyncConnected();
    midiRender();
    bleMidiAttach(dev, { timeout: 7000 }).then(function(){
      if (!ble.want) return;
      ble.reconnecting = false; ble.retries = 0; ble.error = '';
      if (ble.stats) ble.stats.reconnects = (ble.stats.reconnects || 0) + 1;
      midiRender();
      midiTip('蓝牙 MIDI 已重新连接 · ' + ble.deviceName, 2000);
    }).catch(function(err){
      if (err && err.stale) return;
      if (!ble.reconnecting || !ble.want){ return; }
      if (ble.retries < BLE_RETRY_MAX){
        bleMidiScheduleRetry(BLE_RETRY_DELAYS[ble.retries]);
      } else {
        bleMidiRetryFail();
      }
    });
  }, delay);
}
function bleMidiDisconnect(silent){
  if (!midi || !midi.ble) return;
  var ble = midi.ble;
  var nativeBle = !!(ble.native || NATIVE_MIDI.mode === 'ble' || (ble.connecting && _nativeMidiAvailable()));
  if (nativeBle){
    try { var nmp = _nativeMidiPlugin(); if (nmp) Promise.resolve(nmp.disconnect()).catch(function(){}); } catch(e){}
    NATIVE_MIDI.connected = false; NATIVE_MIDI.mode = ''; NATIVE_MIDI.name = ''; NATIVE_MIDI.address = '';
    NATIVE_MIDI.connecting = false; NATIVE_MIDI.parser = null;
    ble.native = false;
  }
  var had = ble.connected || ble.connecting || ble.reconnecting || ble.restoring || !!ble.device || nativeBle;
  ble.gen++;
  bleMidiClearRetry();
  ble.want = false; ble.reconnecting = false; ble.restoring = false; ble.retries = 0;
  ble.autoResume = false; ble.stage = ''; ble.battery = null;
  bleMidiCleanup(true);
  ble.lastDevice = null;
  ble.error = '';
  if (ble.stats) ble.stats = bleMidiStatsFresh();
  bleMidiForget();   /* 手动断开：清掉上次设备，重开页面不再自动回连 */
  midiSyncConnected();
  midiClearHeld();
  midiRender();
  if (!silent && had) midiTip('蓝牙 MIDI 已断开', 1600);
}
function bleMidiLost(){
  if (!midi || !midi.ble) return;
  var ble = midi.ble;
  var dev = ble.device || ble.lastDevice;
  var canRetry = !!(ble.want && dev && dev.gatt && bleMidiSupported() && midiIsSecure());
  ble.gen++;   /* 使断线瞬间仍在飞的 attach 回调失效 */
  bleMidiClearRetry();
  bleMidiCleanup(false);
  ble.connecting = false;
  if (canRetry){
    ble.lastDevice = dev;
    ble.reconnecting = true; ble.retries = 0; ble.error = '';
  } else {
    ble.reconnecting = false; ble.want = false; ble.retries = 0;
    ble.error = '蓝牙 MIDI 已断开 · 重新点「连接蓝牙 MIDI」即可再连';
  }
  midiSyncConnected();
  midiClearHeld();
  midiRender();
  midiTip(canRetry ? '蓝牙 MIDI 已断开，正在自动重连…' : '蓝牙 MIDI 已断开', 1800);
  if (canRetry) bleMidiScheduleRetry(BLE_RETRY_DELAYS[0]);
}
/* 页面重开时静默回连上次成功连接过的蓝牙设备（需浏览器支持 navigator.bluetooth.getDevices，
   且用户之前授权过；关闭键盘 / 失败时静默回到未连接，不弹错误条；手动断开后不会触发）。 */
function bleMidiRestore(){
  var ble = midi && midi.ble;
  if (!ble) return;
  if (ble.connected || ble.connecting || ble.reconnecting || ble.restoring) return;
  if (_nativeMidiAvailable()) return;   /* v0.77.0：原生 App 由 NativeMidi.getState() 恢复，不走 Web Bluetooth */
  if (!bleMidiSupported() || !midiIsSecure()) return;
  if (typeof navigator.bluetooth.getDevices !== 'function') return;
  var saved = bleMidiReadLast();
  if (!saved) return;
  ble.restoring = true; ble.want = true; ble.error = ''; ble.stage = 'connect';
  if (!ble.stats) ble.stats = bleMidiStatsFresh();
  midiRender();
  var p;
  try { p = navigator.bluetooth.getDevices(); }
  catch(e){ ble.restoring = false; ble.want = false; ble.autoResume = false; midiRender(); return; }
  Promise.resolve(p).then(function(list){
    if (!ble.restoring || !ble.want) return;
    var dev = null;
    if (list && list.length){
      for (var i = 0; i < list.length; i++){
        var d = list[i];
        if (!d) continue;
        if (saved.id && d.id === saved.id){ dev = d; break; }
        if (!saved.id && saved.name && d.name === saved.name){ dev = d; break; }
      }
    }
    if (!dev){
      ble.restoring = false; ble.want = false; ble.connecting = false; ble.autoResume = false;
      midiSyncConnected(); midiRender();
      return;
    }
    return bleMidiAttach(dev, { timeout: 5000 }).then(function(){
      if (!ble.want) return;
      ble.restoring = false; ble.reconnecting = false; ble.error = ''; ble.autoResume = true;
      midiRender();
      midiTip('已自动回连上次的蓝牙 MIDI · ' + ble.deviceName, 2000);
    }).catch(function(err){
      if (err && err.stale) return;
      ble.restoring = false; ble.want = false; ble.connecting = false; ble.error = '';
      midiSyncConnected(); midiRender();
    });
  }).catch(function(){
    if (!ble.restoring) return;
    ble.restoring = false; ble.want = false; ble.connecting = false; ble.error = ''; ble.autoResume = false;
    midiSyncConnected(); midiRender();
  });
}
/* v0.59.0：连接阶段文案（连接中状态栏显示 1/4 ~ 4/4） */
function bleMidiStageText(stage){
  if (stage === 'service') return '查找 MIDI 服务（2/4）';
  if (stage === 'char') return '读取 MIDI 特征（3/4）';
  if (stage === 'notify') return '开启蓝牙通知（4/4）';
  return '建立连接（1/4）';
}
/* v0.59.0：可选读取 BLE 键盘电量（Battery Service 0x180F）；不支持 / 未授权 / 读取失败全部静默忽略 */
function bleMidiReadBattery(server, gen){
  var ble = midi && midi.ble;
  if (!ble || !server || typeof server.getPrimaryService !== 'function') return;
  Promise.resolve().then(function(){
    return server.getPrimaryService(BLE_BATTERY_SERVICE);
  }).then(function(svc){
    if (!svc || gen !== ble.gen) return null;
    return svc.getCharacteristic(BLE_BATTERY_CHAR);
  }).then(function(ch){
    if (!ch || gen !== ble.gen) return null;
    return ch.readValue();
  }).then(function(dv){
    if (!dv || gen !== ble.gen) return;
    var val = (typeof dv.getUint8 === 'function') ? dv.getUint8(0) : null;
    if (val == null || isNaN(val) || val > 100) return;
    ble.battery = val;
    bleMidiPanelSchedule();
  }).catch(function(){});
}
/* v0.59.0：本次连接统计（包 / 消息 / 页面处理耗时 / 到达抖动 / 自动重连次数） */
function bleMidiRecordStats(t0, n){
  var ble = midi && midi.ble;
  if (!ble || !ble.stats) return;
  var st = ble.stats;
  var now = bleMidiNowMs();
  var dt = Math.max(0, now - t0);
  st.pkts++; st.msgs += (n || 0);
  st.procLast = dt; st.procSum += dt; st.procN++;
  if (dt > st.procMax) st.procMax = dt;
  if (st.lastAt){
    var interval = t0 - st.lastAt;
    if (interval > 0 && interval < 250){
      if (st.prevDt > 0){
        var j = Math.abs(interval - st.prevDt);
        st.jitterLast = j; st.jitterSum += j; st.jitterN++;
      }
      st.prevDt = interval;
    } else {
      st.prevDt = 0;
    }
  }
  st.lastAt = t0;
  bleMidiPanelSchedule();
}
function bleMidiQuality(){
  var ble = midi && midi.ble;
  if (!ble || !midi.connected) return { t: '未连接', c: 'idle' };
  var st = ble.stats || {};
  if (!st.pkts) return { t: '待测', c: 'idle' };
  var avgProc = st.procN ? st.procSum / st.procN : 0;
  var avgJit = st.jitterN ? st.jitterSum / st.jitterN : 0;
  if (!st.jitterN) return avgProc <= 5 ? { t: '良好', c: 'ok' } : { t: '一般', c: 'mid' };
  if (avgProc <= 2 && avgJit <= 5) return { t: '优秀', c: 'good' };
  if (avgProc <= 5 && avgJit <= 12) return { t: '良好', c: 'ok' };
  if (avgProc <= 12 && avgJit <= 30) return { t: '一般', c: 'mid' };
  return { t: '偏高', c: 'bad' };
}
function bleMidiPanelSchedule(){
  if (!_blePanelOpen) return;
  if (_blePanelTimer) return;
  _blePanelTimer = setTimeout(function(){
    _blePanelTimer = null;
    bleMidiPanelRenderStats();
  }, 130);
}
function bleMidiPanelShow(open){
  _blePanelOpen = !!open;
  var panel = document.getElementById('midiPanel');
  var btn = document.getElementById('midiInfoBtn');
  if (panel) panel.hidden = !_blePanelOpen;
  if (btn) btn.setAttribute('aria-expanded', _blePanelOpen ? 'true' : 'false');
  if (btn) btn.classList.toggle('on', _blePanelOpen);
  if (_blePanelOpen){
    bleMidiPanelRenderStats();
    bleMidiPanelRenderKnown();
  } else if (_blePanelTimer){
    clearTimeout(_blePanelTimer); _blePanelTimer = null;
  }
}
function _bleSetText(id, txt){
  var el = document.getElementById(id);
  if (el && el.textContent !== txt) el.textContent = txt;
}
function bleMidiPanelRenderStats(){
  if (!_blePanelOpen) return;
  var ble = midi && midi.ble ? midi.ble : {};
  var st = ble.stats || {};
  var q = bleMidiQuality();
  var qel = document.getElementById('mpQuality');
  if (qel){
    var qt = '连接质量 · ' + q.t;
    if (qel.textContent !== qt) qel.textContent = qt;
    qel.className = 'mp-badge q-' + q.c;
  }
  var state = '未连接';
  if (midi.connected) state = '已连接 · ' + (midi.transport === 'ble' ? '蓝牙直连' : 'USB / 系统蓝牙');
  else if (ble.reconnecting) state = '意外断开 · 自动重连中（' + ble.retries + '/' + BLE_RETRY_MAX + '）';
  else if (ble.restoring) state = '正在回连上次设备…';
  else if (ble.connecting) state = (ble.stage && ble.stage !== 'pick') ? ('连接中 · ' + bleMidiStageText(ble.stage)) : '等待选择设备…';
  else if (ble.error) state = '未连接（有错误）';
  _bleSetText('mpState', state);
  var devName = midi.deviceName || (ble.device && ble.device.name) || '--';
  _bleSetText('mpDevice', devName);
  var bat = '--';
  if (ble.connected){
    bat = (ble.battery != null) ? (ble.battery + '%') : '键盘未提供';
  }
  _bleSetText('mpBattery', bat);
  var audioTxt = '--';
  try {
    /* v0.74.0：优先显示实际弹奏用的低延迟试音上下文；还没弹过时回退主上下文 */
    var ac = (typeof tapCtx !== 'undefined' && tapCtx && tapCtx.state !== 'closed') ? tapCtx
           : ((typeof audioCtx !== 'undefined') ? audioCtx : null);
    if (ac){
      var bl = (typeof ac.baseLatency === 'number') ? ac.baseLatency : NaN;
      var ol = (typeof ac.outputLatency === 'number') ? ac.outputLatency : NaN;
      var sum = 0, has = false;
      if (!isNaN(bl)){ sum += bl; has = true; }
      if (!isNaN(ol)){ sum += ol; has = true; }
      if (has) audioTxt = (sum * 1000).toFixed(1) + ' ms';
    }
  } catch(e){}
  _bleSetText('mpAudio', audioTxt);
  if (st.procN){
    _bleSetText('mpProc', st.procLast.toFixed(2) + ' ms（均 ' + (st.procSum / st.procN).toFixed(2) + '）');
  } else {
    _bleSetText('mpProc', '待按键');
  }
  if (st.jitterN){
    _bleSetText('mpJitter', st.jitterLast.toFixed(1) + ' ms（均 ' + (st.jitterSum / st.jitterN).toFixed(1) + '）');
  } else {
    _bleSetText('mpJitter', st.pkts ? '连续弹几个音后显示' : '待测');
  }
  _bleSetText('mpCount', (st.pkts || 0) + ' 包 · ' + (st.msgs || 0) + ' 消息');
  _bleSetText('mpReconn', (st.reconnects || 0) + ' 次');
  var testTxt = '按几个琴键试试：这里会显示识别到的音名、力度和延音踏板状态。';
  if (midi.connected && midi.lastNote != null){
    var _nn = (typeof noteName === 'function') ? noteName(midi.lastNote) : String(midi.lastNote);
    testTxt = '最近按键：' + _nn + ' · 力度 ' + (midi.lastVel != null ? midi.lastVel : '--') +
              ' · 延音踏板 ' + (midi.pedal ? '踩下' : '未踩');
  } else if (ble.reconnecting){
    testTxt = '连接断开，正在自动重连；键盘恢复供电后会自动继续。';
  } else if (ble.connecting || ble.restoring){
    testTxt = '正在建立蓝牙连接，完成后可以在这里测试按键与踏板。';
  }
  _bleSetText('mpTest', testTxt);
}
function bleMidiGetKnownDevices(cb){
  if (!bleMidiSupported() || typeof navigator.bluetooth.getDevices !== 'function'){ cb(null); return; }
  var p;
  try { p = navigator.bluetooth.getDevices(); }
  catch(e){ cb(null); return; }
  Promise.resolve(p).then(function(list){ cb(list || []); }).catch(function(){ cb(null); });
}
function bleMidiPanelRenderKnown(){
  var box = document.getElementById('mpKnown');
  if (!box) return;
  if (!bleMidiSupported()){
    box.textContent = '当前浏览器不支持网页蓝牙直连，无法列出 BLE 键盘。';
    return;
  }
  if (typeof navigator.bluetooth.getDevices !== 'function'){
    box.textContent = '此浏览器不提供已授权设备列表；点下方按钮打开选择器。';
    return;
  }
  box.textContent = '读取已授权设备…';
  bleMidiGetKnownDevices(function(list){
    if (!_blePanelOpen) return;
    if (!list){
      box.textContent = '读取已授权设备失败；点下方按钮打开选择器。';
      return;
    }
    if (!list.length){
      box.textContent = '还没有已授权设备 · 点下方按钮选择蓝牙 MIDI 键盘';
      return;
    }
    var ble = midi.ble;
    var cur = (ble.connected && ble.device) ? ble.device.id : '';
    var html = '';
    for (var i = 0; i < list.length; i++){
      var d = list[i];
      if (!d) continue;
      var nm = d.name || ('蓝牙设备 ' + (i + 1));
      var isCur = !!(cur && d.id === cur);
      html += '<button class="mp-dev' + (isCur ? ' cur' : '') + '" type="button" data-ble-id="' + midiEsc(d.id || '') + '"' +
              (isCur ? ' disabled' : '') + ' title="' + midiEsc(nm) + '">' +
              '<span>' + midiEsc(midiShortName(nm, 24)) + '</span><em>' + (isCur ? '当前' : '连接') + '</em></button>';
    }
    box.innerHTML = html || '还没有已授权设备 · 点下方按钮选择蓝牙 MIDI 键盘';
  });
}
/* v0.59.0：从「已授权蓝牙键盘」列表直接切换设备，不弹选择器、不增加请求次数 */
function bleMidiConnectKnown(id){
  var ble = midi && midi.ble;
  if (!ble || !id) return;
  if (!bleMidiSupported() || !midiIsSecure()){ ble.error = bleMidiErrText({ name: 'NotSupportedError' }, 'pick'); midiRender(); return; }
  if (typeof navigator.bluetooth.getDevices !== 'function'){ bleMidiPickAnother(); return; }
  Promise.resolve(navigator.bluetooth.getDevices()).then(function(list){
    var dev = null;
    if (list){
      for (var i = 0; i < list.length; i++){
        if (list[i] && list[i].id === id){ dev = list[i]; break; }
      }
    }
    if (!dev){ bleMidiPickAnother(); return; }
    if (ble.connected && ble.device && ble.device.id === id) return;
    ble.gen++;
    bleMidiClearRetry();
    bleMidiCleanup(true);
    ble.want = true; ble.connecting = true; ble.reconnecting = false; ble.restoring = false;
    ble.retries = 0; ble.error = ''; ble.stage = 'connect'; ble.battery = null;
    ble.stats = bleMidiStatsFresh(); ble.autoResume = true;
    midiSyncConnected(); midiClearHeld(); midiRender();
    bleMidiAttach(dev, { timeout: 12000 }).then(function(){
      midiTip('已切换到蓝牙 MIDI · ' + ble.deviceName, 2000);
    }).catch(function(err){
      if (err && err.stale) return;
      ble.connecting = false; ble.want = false; ble.autoResume = false; ble.stage = '';
      ble.error = bleMidiErrText(err, (err && err.phase) || 'connect');
      midiSyncConnected(); midiRender();
    });
  }).catch(function(){
    bleMidiPickAnother();
  });
}
/* 选择 / 切换：已连接或正在重连时先断开旧键盘（保留上次记录，成功切换后覆盖），再打开设备选择器 */
function bleMidiPickAnother(){
  var ble = midi && midi.ble;
  if (!ble) return;
  if (ble.connected || ble.connecting || ble.reconnecting || ble.restoring || ble.device){
    ble.gen++;
    bleMidiClearRetry();
    bleMidiCleanup(true);
    ble.want = false; ble.connecting = false; ble.reconnecting = false; ble.restoring = false; ble.retries = 0;
    midiSyncConnected(); midiClearHeld(); midiRender();
  }
  bleMidiConnect();
}
/* 页面重新可见时：若自动重连失败过且仍保留上次设备记录，静默再尝试一次回连（手动断开 / 取消选择后不触发） */
function bleMidiResumeOnVisible(){
  var ble = midi && midi.ble;
  if (!ble) return;
  if (ble.connected || ble.connecting || ble.reconnecting || ble.restoring) return;
  if (!ble.autoResume) return;
  if (!bleMidiSupported() || !midiIsSecure()) return;
  if (typeof navigator.bluetooth.getDevices !== 'function') return;
  if (!bleMidiReadLast()) return;
  var now = Date.now();
  if (ble._lastVisibleTry && now - ble._lastVisibleTry < 15000) return;
  ble._lastVisibleTry = now;
  bleMidiRestore();
}
function midiEsc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
}
function midiShortName(s, max){
  s = String(s || 'MIDI 键盘');
  if (s.length <= max) return s;
  return s.slice(0, Math.max(1, max - 1)) + '…';
}
function midiInputArray(access){
  var out = [];
  if (!access || !access.inputs) return out;
  try {
    if (typeof access.inputs.forEach === 'function') access.inputs.forEach(function(inp){ out.push(inp) });
    else if (access.inputs.length != null) for (var i = 0; i < access.inputs.length; i++) out.push(access.inputs[i]);
  } catch(e){}
  return out;
}
function midiClearHeld(){
  midi.held = {};
  midi.pedalHeld = {};
  midi.vels = {};
  midi.pedal = false;
  midi.lastNote = null;
  midi.lastVel = 0;
  if (midi.advTimer){ clearTimeout(midi.advTimer); midi.advTimer = null; }
  if (typeof midiStopVoices === 'function') midiStopVoices(0.03);
  if (typeof midiPaintHeld === 'function') midiPaintHeld();
  if (typeof midiRenderActivity === 'function') midiRenderActivity();
}
/* 按住高亮：给 88 键试听键盘和改谱面板里的小键盘同时加 .mdn（实体键）/ .mdp（踏板延音）；
   --mdv 是 0.2–1 的力度系数，v0.55.0 起用于光晕强度。
   v0.58.0：按「每个键最终状态」做差量更新，只改动变化的键，不再每次按键全量扫描 / 清除 DOM；
   缓存 midi._paint 在键盘 DOM 重建（drawKbd / vkbRender）时置 null 失效。 */
function midiPaintHeld(){
  if (typeof midi === 'undefined' || !midi) return;
  if (midi._batching){ midi._paintDirty = true; return; }   /* v0.59.0：同一蓝牙包内合并，包末统一刷新一次 */
  var want = {}, k;
  for (k in midi.held){
    if (!midi.held.hasOwnProperty(k)) continue;
    if (!(midi.held[k] > 0)) continue;
    want[k] = { n: true, p: false, raw: midi.vels[k] || 80 };
  }
  for (k in midi.pedalHeld){
    if (!midi.pedalHeld.hasOwnProperty(k)) continue;
    var st = want[k] || (want[k] = { n: false, p: false, raw: 80 });
    st.p = true;
    st.raw = midi.pedalHeld[k] || 80;   /* 与原逻辑一致：踏板延音状态覆盖力度显示 */
  }
  if (!midi._paint) midi._paint = {};
  var prev = midi._paint;
  var changed = 0;
  for (k in want){
    if (!want.hasOwnProperty(k)) continue;
    var w = want[k];
    var mv = Math.max(0.2, Math.min(1, (w.raw || 80) / 127));
    var glow = (4 + mv * 12).toFixed(1) + 'px';
    var sig = (w.n ? 'n' : '') + (w.p ? 'p' : '') + ':' + mv.toFixed(2) + ':' + glow;
    if (prev[k] === sig) continue;
    changed++;
    var els = document.querySelectorAll('.vkb .pk[data-m="' + k + '"], .note-edit .ne-key[data-m="' + k + '"]');
    for (var j = 0; j < els.length; j++){
      var el = els[j];
      el.classList.toggle('mdn', w.n);
      el.classList.toggle('mdp', w.p);
      try { el.style.setProperty('--mdv', mv.toFixed(2)); el.style.setProperty('--mdg', glow); } catch(e){}
    }
    prev[k] = sig;
  }
  for (k in prev){
    if (!prev.hasOwnProperty(k) || want.hasOwnProperty(k)) continue;
    changed++;
    var els2 = document.querySelectorAll('.vkb .pk[data-m="' + k + '"], .note-edit .ne-key[data-m="' + k + '"]');
    for (var q = 0; q < els2.length; q++){
      var el2 = els2[q];
      el2.classList.remove('mdn');
      el2.classList.remove('mdp');
      try { el2.style.removeProperty('--mdv'); el2.style.removeProperty('--mdg'); } catch(e2){}
    }
    delete prev[k];
  }
  midi._paintLast = changed;   /* 最近一次实际改动的键数（诊断 / 压测用） */
}
/* 最近按键 / 踏板状态小徽章（诊断 + 反馈）：只在连接且有数据时显示；v0.58.0 写入去重，减少高频 MIDI 包下的 DOM 操作 */
function midiRenderActivity(){
  if (typeof midi === 'undefined' || !midi) return;
  if (midi._batching){ midi._actDirty = true; return; }   /* v0.59.0：同一蓝牙包内合并，包末统一刷新一次 */
  midi._actRuns = (midi._actRuns || 0) + 1;   /* 诊断：活动徽章实际刷新次数（批处理验证用） */
  var last = document.getElementById('midiLast'), ped = document.getElementById('midiPedal');
  if (last){
    if (midi.connected && midi.lastNote != null){
      var nn = (typeof noteName === 'function') ? noteName(midi.lastNote) : String(midi.lastNote);
      var sig = nn + '|' + (midi.lastVel || 0);
      if (last._msig !== sig){
        last._msig = sig;
        last.hidden = false;
        last.textContent = nn + ' · ' + (midi.lastVel || 0);
        last.title = '最近一次 MIDI 按键：' + nn + ' · 力度 ' + (midi.lastVel || 0) + '（1–127，越大越响、按键光晕越亮）';
      }
    } else if (last._msig !== ''){
      last._msig = '';
      last.hidden = true;
      last.textContent = '';
      last.removeAttribute('title');
    }
  }
  if (ped){
    var pshow = !!(midi.connected && midi.pedal);
    if (ped._msig !== pshow){
      ped._msig = pshow;
      ped.hidden = !pshow;
      ped.title = pshow ? '延音踏板已踩下（CC64 ≥ 64）：松开的键继续延音，抬脚后收尾' : '';
    }
  }
  bleMidiPanelSchedule();
  if (typeof midiFabLive === 'function') midiFabLive();
  if (typeof midiExtRenderLatency === 'function') midiExtRenderLatency();
}

/* ---------- v0.80.0：全局常驻 MIDI 状态胶囊 + 按键检查 ----------
   状态源与 #midiBar / #midiPanel 相同（midi / midi.ble / NATIVE_MIDI），所有页面与滚动位置都可见。 */
var _midiFabTimer = null;
function _midiFabModel(){
  var ble = (midi && midi.ble) || {};
  var connected = !!(midi && (midi.connected || ble.connected));
  var busy = !!(midi && (midi.connecting || ble.connecting || ble.reconnecting || ble.restoring));
  var err = (midi && midi.error) || ble.error || '';
  var name = connected
    ? ((ble.connected ? (ble.deviceName || '蓝牙 MIDI 键盘') : (midi.deviceName || (midi.input && midi.input.name) || 'MIDI 键盘')))
    : '';
  var way = '';
  if (ble.connected) way = ble.native ? '蓝牙 MIDI（安卓原生）' : '蓝牙 MIDI（网页 BLE）';
  else if (NATIVE_MIDI && NATIVE_MIDI.connected) way = NATIVE_MIDI.mode === 'usb' ? 'USB / 系统 MIDI（安卓原生）' : '蓝牙 MIDI（安卓原生）';
  else if (connected) way = midi.transport === 'ble' ? '蓝牙 MIDI' : 'USB / 系统 MIDI（Web MIDI）';
  var st = connected ? 'on' : (busy ? 'busy' : (err ? 'err' : 'off'));
  var txt = connected ? ('MIDI 已连接 · ' + (name.length > 14 ? name.slice(0, 13) + '…' : name))
          : busy ? (ble.reconnecting ? 'MIDI 重连中…' : (ble.restoring ? 'MIDI 恢复连接…' : 'MIDI 连接中…'))
          : err ? 'MIDI 连接失败' : 'MIDI 未连接';
  return { connected: connected, busy: busy, err: err, name: name, way: way, st: st, txt: txt };
}
function _midiFabAgo(ts){
  if (!ts) return '';
  var s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 1.2) return '刚刚';
  if (s < 60) return Math.floor(s) + ' 秒前';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  return Math.floor(s / 3600) + ' 小时前';
}
function midiFabLive(){
  var pop = document.getElementById('midiFabPop');
  if (!pop || pop.hidden) return;
  midiFabPopulate();
}
function midiFabPopulate(){
  var m = _midiFabModel();
  var set = function(id, t){ var e = document.getElementById(id); if (e) e.textContent = t; };
  set('mfpBadge', m.connected ? '已连接' : (m.busy ? '连接中' : (m.err ? '失败' : '未连接')));
  var bd = document.getElementById('mfpBadge');
  if (bd){ bd.classList.toggle('on', m.st === 'on'); bd.classList.toggle('busy', m.st === 'busy'); bd.classList.toggle('err', m.st === 'err'); }
  set('mfpDevice', m.name || '--');
  set('mfpWay', m.way || '--');
  var msgAt = (midi && midi.lastMsgAt) || 0;
  set('mfpLast', m.connected ? (msgAt ? (_midiFabAgo(msgAt) + '（' + (midi.lastMsgKind || 'MIDI 消息') + '）') : '尚未收到信号') : '未连接');
  var nt = (midi && midi.lastNote) != null
    ? ((typeof noteName === 'function' ? noteName(midi.lastNote) : String(midi.lastNote)) + ' · 力度 ' + (midi.lastVel || 0))
    : '';
  set('mfpTest', m.connected ? (nt ? ('正常收到 ' + nt) : '等待按一下琴键…') : '连接后按几下琴键试试');
  var lat = '--';
  try {
    var c = previewTapCtx();
    if (c){
      var b = (c.baseLatency || 0) * 1000, o = (c.outputLatency || 0) * 1000;
      if (b || o) lat = '≈ ' + Math.round(b + o) + ' ms（不含系统/蓝牙）';
    }
  } catch(e){}
  set('mfpLat', lat);
  var warn = document.getElementById('mfpWarn');
  if (warn){
    var w = '';
    if (!m.connected && !m.busy && !_nativeMidiAvailable() && !midiIsSecure()) w = '当前地址不是 HTTPS / localhost，浏览器不允许连接 MIDI 键盘。';
    else if (!m.connected && !m.busy && midi.error) w = midi.error;
    else if (!m.connected && !m.busy && midi.ble && midi.ble.error) w = midi.ble.error;
    else if (m.connected && msgAt && (Date.now() - msgAt) > 30000) w = '已连接但 30 秒没收到按键信号；如果键盘没反应，请确认键盘没自动休眠，或重新检测 / 重连。';
    warn.hidden = !w; warn.textContent = w;
  }
  var btn = document.getElementById('mfpConn');
  if (btn){
    btn.textContent = m.connected ? '重新检测' : (m.busy ? '连接中…' : '连接 MIDI');
    btn.disabled = m.busy;
  }
  var detail = document.getElementById('mfpDetail');
  if (detail) detail.hidden = !m.connected;
}
function midiFabRender(){
  var fab = document.getElementById('midiFab');
  if (!fab) return;
  var supported = (typeof midiIsSupported === 'function' && midiIsSupported())
               || (typeof bleMidiSupported === 'function' && bleMidiSupported())
               || (typeof _nativeMidiAvailable === 'function' && _nativeMidiAvailable());
  var m = _midiFabModel();
  /* 支持 MIDI 的设备才显示常驻胶囊；不支持的环境隐藏，避免误导 */
  if (!supported && !m.connected && !m.busy){ fab.hidden = true; var p0 = document.getElementById('midiFabPop'); if (p0) p0.hidden = true; return }
  fab.hidden = false;
  fab.classList.toggle('on', m.st === 'on');
  fab.classList.toggle('busy', m.st === 'busy');
  fab.classList.toggle('err', m.st === 'err');
  var tx = document.getElementById('midiFabTxt'); if (tx) tx.textContent = m.txt;
  var sig = document.getElementById('midiFabSig');
  if (sig){
    if (m.connected){
      var msgAt = midi.lastMsgAt || 0;
      var ago = msgAt ? _midiFabAgo(msgAt) : '';
      sig.textContent = msgAt ? ('信号 ' + ago) : '等待按键';
      sig.className = 'midi-fab-sig' + (msgAt ? ' live' : ' idle');
      sig.title = msgAt ? ('最近一次收到 MIDI 信号：' + new Date(msgAt).toLocaleTimeString() + ' · ' + (midi.lastMsgKind || 'MIDI')) : '已连接，但还没收到按键信号';
    } else { sig.textContent = ''; sig.className = 'midi-fab-sig' }
  }
  fab.title = m.txt + ' · 点击查看状态、最近信号与按键检查';
  fab.setAttribute('aria-expanded', document.getElementById('midiFabPop') && !document.getElementById('midiFabPop').hidden ? 'true' : 'false');
  midiFabPopulate();
}
function midiFabInit(){
  var fab = document.getElementById('midiFab'), pop = document.getElementById('midiFabPop');
  if (!fab || !pop || fab._bound) return;
  fab._bound = true;
  var close = function(){ pop.hidden = true; fab.setAttribute('aria-expanded', 'false'); };
  fab.addEventListener('click', function(ev){
    ev.preventDefault(); ev.stopPropagation();
    var willOpen = pop.hidden;
    pop.hidden = !willOpen;
    fab.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) midiFabPopulate();
  });
  var x = document.getElementById('mfpClose'); if (x) x.addEventListener('click', function(ev){ ev.preventDefault(); close() });
  document.addEventListener('pointerdown', function(ev){
    if (pop.hidden) return;
    if (ev.target && (fab.contains(ev.target) || pop.contains(ev.target))) return;
    close();
  });
  document.addEventListener('keydown', function(ev){ if (ev.key === 'Escape' && !pop.hidden) close() });
  var conn = document.getElementById('mfpConn');
  if (conn) conn.addEventListener('click', function(ev){
    ev.preventDefault();
    try { if (typeof midiConnect === 'function') midiConnect(); } catch(e){}
    midiFabPopulate();
  });
  var detail = document.getElementById('mfpDetail');
  if (detail) detail.addEventListener('click', function(ev){
    ev.preventDefault();
    close();
    try {
      var bar = document.getElementById('midiBar'), ib = document.getElementById('midiInfoBtn');
      if (bar && bar.scrollIntoView) bar.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (ib && typeof bleMidiPanelShow === 'function') bleMidiPanelShow(true);
    } catch(e){}
  });
  if (!_midiFabTimer) _midiFabTimer = setInterval(function(){
    var p = document.getElementById('midiFabPop');
    if (p && !p.hidden) midiFabPopulate();
    var s = document.getElementById('midiFabSig');
    if (s && midi && midi.connected && midi.lastMsgAt) s.textContent = '信号 ' + _midiFabAgo(midi.lastMsgAt);
  }, 1000);
  midiFabRender();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', midiFabInit);
else setTimeout(midiFabInit, 0);

/* ---- MIDI 试音声部（v0.55.0）：按住即延音，松键收尾；多个音可同时响（和弦）；踏板踩下时松键不立即收尾 ---- */
function midiVoiceCleanup(note, v){
  var arr = midi.voices && midi.voices[note];
  if (!arr) return;
  var ix = arr.indexOf(v);
  if (ix >= 0) arr.splice(ix, 1);
  if (!arr.length) delete midi.voices[note];
}
function midiVoiceStop(note, v, fade){
  if (!v || v.stopped) return;
  v.stopped = true;
  var ctx = (v && v.ctx) || audioCtx;
  var now = ctx ? ctx.currentTime : 0;
  fade = Math.max(0.015, fade == null ? 0.18 : fade);
  try {
    var g = v.g.gain;
    if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
    else {
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value || 0.0001), now);
    }
    g.linearRampToValueAtTime(0.0001, now + fade);
    try { v.src.stop(now + fade + 0.03) } catch(e){}
  } catch(e2){}
  midiVoiceCleanup(note, v);
}
function midiVoiceRelease(note, fade){
  var arr = midi.voices[note];
  if (!arr || !arr.length) return;
  arr.slice().forEach(function(v){ midiVoiceStop(note, v, fade) });
}
function midiVoiceRestrike(note){
  var arr = midi.voices[note];
  if (!arr || !arr.length) return;
  arr.slice().forEach(function(v){ midiVoiceStop(note, v, 0.025) });
}
function midiStopVoices(fade){
  if (typeof midi === 'undefined' || !midi || !midi.voices) return;
  var notes = Object.keys(midi.voices);
  notes.forEach(function(k){
    var arr = midi.voices[k];
    if (!arr || !arr.length) return;
    arr.slice().forEach(function(v){ midiVoiceStop(+k, v, fade == null ? 0.04 : fade) });
    delete midi.voices[k];
  });
}
/* 开始一个按住试音声部：真实音色优先；合成钢琴用 2.2 秒自然衰减长采样；不循环真实样本；力度控制峰值 */
function midiVoiceStart(note, vel){
  if (typeof midi === 'undefined' || !midi || !(note >= 21 && note <= 108)) return null;
  /* v0.68.6：暂停期间改用试音上下文，不唤醒挂着排程的主音频上下文 */
  var ctx = previewTapCtx();
  if (!ctx) return null;
  var tb = (typeof synth !== 'undefined' && synth && synth.timbre) || 'piano';
  var T = TIMBRES[tb] || TIMBRES.piano;
  /* v0.80.0：MIDI 音色扩展开启时，缺锚点先异步补载；预载全部完成后任意 88 键都走真实采样。
     先查 realBank 再决定是否生成合成兜底：加载中既不合成发声，也不白白构造几十 KB 的合成缓冲。 */
  var aNeed = anchorMidi(note), realKey = tb + '|' + aNeed;
  if (!realBank[realKey] && typeof midiExt !== 'undefined' && midiExt && midiExt.enabled && REAL_ON){
    if (midiExt.failed && midiExt.failed[aNeed]) return null;
    var preloading = !!(midiExt.loading && midiExt.timbre === tb);
    if (!preloading) midiExtLoadOne(tb, aNeed, ctx);
    /* 未加载完的键宁可暂时不发声并继续显示加载进度，也不静默用合成音顶替 */
    return null;
  }
  var pick = pickSample(ctx, T, tb, note);
  var buf = pick.buf, rate = pick.rate || 1;
  if (!buf) return null;
  if (!pick.real){
    try {
      var lb = getSample(ctx, T, note, 2.2);
      if (lb && lb.duration > buf.duration){ buf = lb; rate = 1 }
    } catch(e2){}
  }
  var now = ctx.currentTime;
  var vk = (vel == null) ? 1 : Math.max(0.35, Math.min(1, vel / 110));
  var peak = 0.32 * vk;
  var src = ctx.createBufferSource();
  src.buffer = buf;
  if (rate !== 1) src.playbackRate.value = rate;
  if (buf._loopB > buf._loopA && !pick.real){
    src.loop = true;
    src.loopStart = (buf._loopA || 0) / buf.sampleRate;
    src.loopEnd = (buf._loopB || 0) / buf.sampleRate;
  }
  var g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), now + 0.005);
  src.connect(g);
  g.connect(ctx.destination);
  var v = { note: note, src: src, g: g, peak: peak, started: now, stopped: false, ctx: ctx };
  try {
    src.onended = function(){ midiVoiceCleanup(note, v) };
    src.start(now);
  } catch(e3){
    try { src.disconnect(); g.disconnect() } catch(e4){}
    return null;
  }
  if (!midi.voices) midi.voices = {};
  (midi.voices[note] || (midi.voices[note] = [])).push(v);
  return v;
}
function midiRender(){
  if (typeof midi === 'undefined' || !midi) return;
  var bar = document.getElementById('midiBar'), btn = document.getElementById('midiBtn'), bleBtn = document.getElementById('midiBleBtn');
  var st = document.getElementById('midiStatus'), sel = document.getElementById('midiSel');
  var ne = document.getElementById('neMidiNow'), neb = document.getElementById('neMidiBtn'), row = document.getElementById('neMidiRow');
  var supported = midiIsSupported(), secure = midiIsSecure();
  var ble = midi.ble || {};
  var bleSup = bleMidiSupported();
  var nativeM = _nativeMidiAvailable();
  var bleConnected = !!ble.connected;
  var cls = '', text = '', btnTxt = '连接 MIDI 键盘', dis = false;
  if (midi.connecting){
    cls = 'busy'; text = '正在请求 MIDI 权限并检测设备…'; btnTxt = '连接中…'; dis = true;
  } else if (ble.reconnecting){
    cls = 'busy';
    text = '蓝牙 MIDI 已断开，正在自动重连（第 ' + Math.max(1, ble.retries || 0) + '/' + BLE_RETRY_MAX + ' 次）…';
    btnTxt = midi.input ? '重新检测' : (supported ? '连接 MIDI 键盘' : '不支持');
    dis = midi.input ? false : (!supported || (!secure && !nativeM));
  } else if (ble.restoring){
    cls = 'busy';
    text = '正在连接上次的蓝牙 MIDI 键盘…' + (ble.stage && ble.stage !== 'ready' ? (' · ' + bleMidiStageText(ble.stage)) : '');
    btnTxt = midi.input ? '重新检测' : (supported ? '连接 MIDI 键盘' : '不支持');
    dis = midi.input ? false : (!supported || (!secure && !nativeM));
  } else if (ble.connecting){
    cls = 'busy';
    text = (ble.stage && ble.stage !== 'pick')
      ? ('正在连接蓝牙 MIDI 键盘… · ' + bleMidiStageText(ble.stage))
      : '正在搜索蓝牙 MIDI 键盘…请在弹窗里选择设备';
    btnTxt = midi.input ? '重新检测' : (supported ? '连接 MIDI 键盘' : '不支持');
    dis = midi.input ? false : (!supported || (!secure && !nativeM));
  } else if (bleConnected && midi.input){
    cls = 'on';
    text = '已连接 · 蓝牙 · ' + (ble.deviceName || '蓝牙 MIDI 键盘') + ' · 另有 ' + (midi.input.name || midi.input.manufacturer || 'MIDI 键盘');
    btnTxt = '重新检测';
  } else if (bleConnected){
    cls = 'on'; text = '已连接 · 蓝牙 · ' + (ble.deviceName || '蓝牙 MIDI 键盘');
    btnTxt = supported ? '连接 MIDI 键盘' : '不支持'; dis = !supported || (!secure && !nativeM);
  } else if (midi.connected && midi.input){
    cls = 'on'; text = '已连接 · ' + (midi.deviceName || 'MIDI 键盘'); btnTxt = '重新检测';
  } else if (!secure && !nativeM){
    text = '当前页面不是 HTTPS / localhost，浏览器不允许连接 MIDI 键盘'; btnTxt = '不可用'; dis = true;
  } else if (midi.error){
    cls = 'err'; text = midi.error; btnTxt = '重新连接';
  } else if (ble.error){
    cls = 'err'; text = ble.error;
  } else if (!supported){
    if (bleSup){
      text = '未连接 · 此浏览器不支持 Web MIDI（USB / 系统配对不可用），请点「连接蓝牙 MIDI」直连 BLE 键盘';
    } else {
      text = '当前浏览器不支持 Web MIDI · 请用电脑 Chrome / Edge 或安卓 Chrome 打开';
    }
    btnTxt = '不支持'; dis = true;
  } else if (midi.access && !midi.inputs.length){
    text = '已授权，但未检测到 MIDI 输入设备 · 插上键盘会自动出现'; btnTxt = '重新检测';
  } else if (nativeM){
    text = '未连接 · 支持 USB / 安卓原生蓝牙 MIDI';
  } else {
    text = '未连接 · 支持 USB / 系统蓝牙 / 网页蓝牙直连';
  }
  if (bar){
    bar.classList.toggle('on', cls === 'on');
    bar.classList.toggle('busy', cls === 'busy');
    bar.classList.toggle('err', cls === 'err');
  }
  if (btn){
    btn.textContent = btnTxt;
    btn.disabled = dis;
    btn.title = cls === 'on'
      ? '已连接，点击可重新检测设备；换了设备可在右侧下拉里选择输入'
      : (nativeM
          ? '安卓 App 原生连接 USB MIDI 键盘（也支持系统已配对的蓝牙 MIDI）：连接后可直接按琴键修改当前选中的音，也能用真实琴键跟弹练习；BLE 蓝牙键盘请点右侧「连接蓝牙 MIDI」'
          : '连接 USB / 系统已配对的蓝牙 MIDI 键盘（Web MIDI）：连接后可直接按琴键修改当前选中的音，也能用真实琴键跟弹练习；网页直连蓝牙请点右侧「连接蓝牙 MIDI」');
  }
  if (bleBtn){
    if (ble.reconnecting || ble.restoring){ bleBtn.textContent = '重新选择'; bleBtn.disabled = false; }
    else if (ble.connecting){ bleBtn.textContent = '搜索中…'; bleBtn.disabled = true; }
    else if (ble.connected){ bleBtn.textContent = '断开蓝牙'; bleBtn.disabled = false; }
    else if (!bleSup || (!secure && !nativeM)){ bleBtn.textContent = '蓝牙不可用'; bleBtn.disabled = true; }
    else if (ble.error){ bleBtn.textContent = '重连蓝牙'; bleBtn.disabled = false; }
    else { bleBtn.textContent = '连接蓝牙 MIDI'; bleBtn.disabled = false; }
    bleBtn.title = (ble.reconnecting || ble.restoring)
      ? '正在自动重连 ' + ((ble.lastDevice && ble.lastDevice.name) || '蓝牙 MIDI 键盘') + ' · 点击可取消并重新选择设备'
      : (ble.connected
          ? ((ble.native ? '已通过安卓原生蓝牙直连 ' : '已通过网页蓝牙直连 ') + (ble.deviceName || '蓝牙 MIDI 键盘') + ' · 点击断开')
          : (!bleSup
              ? '当前浏览器不支持网页蓝牙（Web Bluetooth） · 请用电脑 Chrome / Edge 或安卓 Chrome；iPhone 可通过 USB 或支持 BLE MIDI 的 App 桥接'
              : ((!secure && !nativeM) ? '当前页面不是 HTTPS / localhost，浏览器不允许使用蓝牙'
                         : (nativeM
                             ? '安卓 App 原生搜索并连接 BLE MIDI 键盘（无需系统配对；首次会请求「附近设备」权限）'
                             : '直接通过网页蓝牙（Web Bluetooth）连接 BLE MIDI 键盘（无需系统配对；电脑 Chrome / Edge 与安卓 Chrome 支持）'))));
    bleBtn.setAttribute('aria-pressed', ble.connected ? 'true' : 'false');
  }
  if (st){ st.textContent = text; st.title = text; }
  if (sel){
    var list = midi.inputs || [];
    if (list.length > 1){
      sel.hidden = false;
      var html = '';
      list.forEach(function(inp){
        var nm = inp.name || inp.manufacturer || 'MIDI 输入';
        html += '<option value="' + midiEsc(inp.id) + '">' + midiEsc(nm) + '</option>';
      });
      sel.innerHTML = html;
      var curId = (midi.input && midi.input.id) || midi.inputId || (list[0] && list[0].id) || '';
      sel.value = curId;
    } else {
      sel.hidden = true;
      sel.innerHTML = '';
    }
  }
  if (ne){
    ne.textContent = midi.connected ? ('已连接 · ' + midiShortName(midi.deviceName, 18))
                   : ((midi.connecting || ble.connecting || ble.reconnecting || ble.restoring) ? '正在连接…' : ((midi.error || ble.error) ? '连接失败' : '未连接'));
    ne.title = midi.connected ? ('已连接 ' + (midi.deviceName || 'MIDI 键盘') + ' · 直接按琴键改当前音高') : ne.textContent;
  }
  if (row) row.classList.toggle('on', !!midi.connected);
  if (neb){
    neb.textContent = midi.connected ? '已连接'
                    : ((midi.connecting || ble.connecting || ble.reconnecting || ble.restoring) ? '连接中…' : ((midi.error || ble.error) ? '重连' : '连接'));
    neb.disabled = !!midi.connecting || !!ble.connecting || !!ble.reconnecting || !!ble.restoring || ((!supported && !bleSup) || (!secure && !nativeM));
  }
  var adv = document.getElementById('neMidiAdv');
  if (adv) adv.checked = !!midi.advance;
  midiRenderActivity();
  bleMidiPanelSchedule();
  if (typeof practice !== 'undefined' && practice && practice.on && typeof practiceRender === 'function') practiceRender();
  if (typeof midiFabRender === 'function') midiFabRender();
}

/* 枚举/选择输入设备：优先保留当前还插着的设备；否则按上次选择（localStorage）/ 第一个设备 */
function midiBindInputs(){
  var acc = midi.access;
  if (!acc) return;
  var all = midiInputArray(acc).filter(function(inp){
    return inp && inp.type !== 'output' && inp.state !== 'disconnected';
  });
  all.sort(function(a, b){ return String(a.name || '').localeCompare(String(b.name || '')) });
  midi.inputs = all;
  var prevInput = midi.input;
  var want = midi.inputId || '';
  if (!want){ try { want = localStorage.getItem(MIDI_STORE) || '' } catch(e){} }
  var target = null, i;
  if (midi.input){
    for (i = 0; i < all.length; i++) if (all[i] === midi.input || all[i].id === midi.input.id){ target = all[i]; break }
  }
  if (!target && want){
    for (i = 0; i < all.length; i++) if (all[i].id === want){ target = all[i]; break }
  }
  if (!target && all.length) target = all[0];
  if (midi.input && midi.input !== target){
    try { midi.input.onmidimessage = null } catch(e){}
  }
  midi.input = target || null;
  if (prevInput && prevInput !== target) midiClearHeld();   /* 换设备/拔线：旧设备按住的键不能留在新设备上 */
  if (target){
    target.onmidimessage = midiHandleMessage;
    midi.inputId = target.id || '';
    midi.error = '';
    try { if (midi.inputId) localStorage.setItem(MIDI_STORE, midi.inputId) } catch(e){}
    if (midi.stateTimer){ clearTimeout(midi.stateTimer); midi.stateTimer = null; }
  } else {
    midi.inputId = want || midi.inputId || '';
    midiClearHeld();
  }
  midiSyncConnected();   /* v0.57.0：BLE 直连同时在线时，拔掉 USB 仍保持蓝牙连接 */
  midiRender();
}
function midiOnAccessState(){
  if (midi.stateTimer) clearTimeout(midi.stateTimer);
  midi.stateTimer = setTimeout(function(){ midi.stateTimer = null; midiBindInputs() }, 40);
}
function midiSelectInput(id){
  if (!id || id === midi.inputId) return;
  if (midi.input){ try { midi.input.onmidimessage = null } catch(e){} midi.input = null; }
  midi.inputId = id;
  midiSyncConnected();
  midiClearHeld();
  try { localStorage.setItem(MIDI_STORE, id) } catch(e){}
  midiBindInputs();
}
function midiConnect(){
  if (midi.connecting) return;
  /* v0.77.0：安卓 App 内走原生 USB / 系统 MIDI（WebView 没有 Web MIDI） */
  if (_nativeMidiAvailable()){ nativeMidiConnect('usb'); return; }
  if (!midiIsSupported() || !midiIsSecure()){ midi.error = ''; midiRender(); return; }
  if (midi.access){ midiBindInputs(); return; }
  midi.connecting = true; midi.error = ''; midiRender();
  try { var lc0 = previewTapCtx(); if (lc0 && lc0.state === 'suspended') lc0.resume() } catch(e0){}
  try { var ac0 = ensureCtx(); if (ac0 && ac0.state === 'suspended' && !(synth.playing && synth.paused)) ac0.resume() } catch(e0){}   /* v0.55.0：点击连接仍在用户手势内，顺手解锁音频上下文 */
  try { warmTapSamples(); } catch(eW){}   /* v0.74.0：连接即预热真实采样，第一声不等待解码 */
  var p;
  try { p = navigator.requestMIDIAccess({ sysex: false }); }
  catch(e){
    midi.connecting = false;
    midi.error = '连接 MIDI 失败：' + ((e && e.message) || e || '未知错误');
    midiRender();
    return;
  }
  Promise.resolve(p).then(function(access){
    midi.access = access;
    midi.connecting = false;
    try { access.onstatechange = midiOnAccessState } catch(e){}
    midiBindInputs();
  }).catch(function(err){
    midi.connecting = false;
    var n = err && err.name;
    if (n === 'SecurityError' || n === 'NotAllowedError') midi.error = '浏览器没有允许使用 MIDI · 请在地址栏左侧权限 / 站点设置里允许 MIDI 设备';
    else if (n === 'NotFoundError') midi.error = '没有找到可用的 MIDI 输入设备';
    else midi.error = '连接 MIDI 失败：' + ((err && err.message) || err || '未知错误');
    midiRender();
  });
}
function midiHandleMessage(ev){
  var d = ev && ev.data;
  if (!d || d.length < 2) return;
  midi.lastMsgAt = Date.now();
  var st0 = d[0] & 0xF0, a0 = d[1] & 0x7F;
  midi.lastMsgKind = (st0 === 0x90 && d.length > 2 && (d[2] & 0x7F) > 0) ? 'Note On'
    : (st0 === 0x80 || (st0 === 0x90 && d.length > 2 && (d[2] & 0x7F) === 0)) ? 'Note Off'
    : (st0 === 0xB0 && a0 === 64) ? '延音踏板' : 'MIDI 消息';
  var st = d[0] & 0xF0, ch = d[0] & 0x0F, a = d[1] & 0x7F, b = d.length > 2 ? (d[2] & 0x7F) : 0;
  if (ch === 9) return;                              /* 通道 10：鼓轨，不参与改音 / 跟练 */
  if (st === 0x90 && b > 0){
    var _pt0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    midiNoteOn(a, b);
    var _pt1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    midi.lastProcMs = Math.max(0, _pt1 - _pt0);
    if (typeof midiExt !== 'undefined' && midiExt && midiExt.open && typeof midiExtRenderLatency === 'function') midiExtRenderLatency();
    return;
  }
  if (st === 0x80 || (st === 0x90 && b === 0)){ midiNoteOff(a); return }
  if (st === 0xB0){
    if (a === 64){ midiSetPedal(b >= 64); return }  /* v0.55.0：CC64 延音踏板：>=64 踩下，<64 抬起 */
    if (a === 120 || a === 121 || a === 123) midiClearHeld();   /* All Sound / Reset Controllers / All Notes Off */
  }
}
function midiSetPedal(down){
  down = !!down;
  if (midi.pedal === down) return;
  midi.pedal = down;
  if (!down){
    var keys = Object.keys(midi.pedalHeld || {});
    midi.pedalHeld = {};
    keys.forEach(function(k){
      if (!(midi.held[k] > 0)) midiVoiceRelease(+k, timbreIsSustained(synth.timbre) ? timbreReleaseOf(synth.timbre) : 0.24);
    });
  }
  midiPaintHeld();
  midiRenderActivity();
}
/* v0.55.0：按 (起音, 音高, 原索引) 排序找下一个音，供改谱面板「下一音」自动跳转 */
function midiNextNoteIdx(curIdx){
  if (!state || !state.notes || curIdx < 0 || curIdx >= state.notes.length) return -1;
  if (state.notes.length < 2) return -1;
  var arr = [];
  for (var i = 0; i < state.notes.length; i++){
    var n = state.notes[i];
    arr.push({ i: i, s: n.start || 0, m: n.midi || 0 });
  }
  arr.sort(function(a, b){ return (a.s - b.s) || (a.m - b.m) || (a.i - b.i) });
  for (var j = 0; j < arr.length; j++){
    if (arr[j].i === curIdx) return (j + 1 < arr.length) ? arr[j + 1].i : -1;
  }
  return -1;
}
function midiAdvanceTo(idx){
  var d = document.getElementById('noteEdit');
  if (!d || d.style.display !== 'block') return false;
  if (!editSel || !state || !state.notes || !state.notes[idx]) return false;
  var nn = state.notes[idx];
  editSel = { idxs: [idx], v: editSel.v || 1, bar: Math.floor((nn.start || 0) / barLenUnits()) };
  editCur = idx;
  if (nn.midi < kbdLo || nn.midi > kbdLo + 23){
    kbdLo = fitKbdLoFor(nn.midi);
  }
  refreshEditor();
  if (typeof paintJpSel === 'function') paintJpSel();
  return true;
}
function midiScheduleAdvance(curIdx){
  if (midi.advTimer){ clearTimeout(midi.advTimer); midi.advTimer = null; }
  midi.advTimer = setTimeout(function(){
    midi.advTimer = null;
    if (!midi.advance) return;
    var d = document.getElementById('noteEdit');
    if (!d || d.style.display !== 'block') return;
    if (selIdxs().length !== 1 || selIdx() !== curIdx) return;
    var ni = midiNextNoteIdx(curIdx);
    if (ni >= 0 && midiAdvanceTo(ni)){
      toastEdit('下一个 → ' + noteName(state.notes[ni].midi));
    } else {
      toastEdit('已是最后一个音');
    }
  }, 150);
}
function midiNoteOn(note, vel){
  if (!(note >= 21 && note <= 108)) return;
  if (midi.advTimer){ clearTimeout(midi.advTimer); midi.advTimer = null; }
  delete midi.pedalHeld[note];                         /* 实体重按：从踏板延音转回实体按住 */
  midi.held[note] = (midi.held[note] || 0) + 1;
  midi.vels[note] = vel;
  midi.lastNote = note;
  midi.lastVel = vel;
  midi.lastNoteAt = Date.now();
  function flushVisual(){
    /* v0.74.0：先出声、再刷新按键高亮 / 徽章，避免 DOM 查询挡在起音前面 */
    midiPaintHeld();
    midiRenderActivity();
  }
  if (typeof practice !== 'undefined' && practice && practice.on && practice.cal && practice.cal.active){
    practiceCalTap();
    flushVisual();
    return;
  }
  var d = document.getElementById('noteEdit');
  var editing = !!(d && d.style.display === 'block' && typeof editSel !== 'undefined' && editSel && selIdxs().length);
  if (editing){
    if (typeof vkbTapFlash === 'function'){ var els = vkb.el && vkb.el[note]; if (els) for (var i = 0; i < els.length; i++) vkbTapFlash(els[i]) }
    midiVoiceRestrike(note);
    midiVoiceStart(note, vel);
    if (!BACKEND_OK){ toastEdit('改谱要电脑后端在跑：点右上角「连接电脑」，或在电脑端启动谱刻'); flushVisual(); return }
    var curIdx = selIdx(), curN = state.notes[curIdx];
    if (midi.advance && selIdxs().length === 1 && curN && curN.midi === note){
      /* 按的是当前已经正确的音高：也算确认；正在合并重排时由 setPitchTo 的计时器统一跳转 */
      if (!midiEditTimer) midiScheduleAdvance(curIdx);
    } else {
      setPitchTo(note, true);                         /* 合并 150ms 再重排，连续按键只打一次 /api/rebuild */
    }
    flushVisual();
    return;
  }
  if (typeof practice !== 'undefined' && practice && practice.on){
    practiceKeyDown(note, vel);                     /* MIDI 用实际音高直接评分，不受电脑键盘八度影响 */
    flushVisual();
    return;
  }
  if (typeof vkbTapFlash === 'function'){ var el2 = vkb.el && vkb.el[note]; if (el2) for (var j = 0; j < el2.length; j++) vkbTapFlash(el2[j]) }
  midiVoiceRestrike(note);
  midiVoiceStart(note, vel);
  flushVisual();
}
function midiNoteOff(note){
  if (!(note >= 21 && note <= 108)) return;
  if (midi.held[note] == null) return;
  var vv = midi.vels[note] || 80;
  midi.held[note]--;
  if (midi.held[note] <= 0){
    delete midi.held[note];
    delete midi.vels[note];
    if (midi.pedal && !timbreIsSustained(synth.timbre)){
      midi.pedalHeld[note] = vv;                     /* 踏板踩着：松键不熄灭、不立刻收尾（持续型音色除外） */
    } else {
      midiVoiceRelease(note, timbreIsSustained(synth.timbre) ? timbreReleaseOf(synth.timbre) : 0.18);
    }
  }
  midiPaintHeld();
}
function midiInit(){
  try { nativeMidiInit(); } catch(eN){}
  midi.supported = midiIsSupported();
  if (!midi.ble) midi.ble = {};
  var bleDefs = { supported: false, connecting: false, connected: false, device: null, char: null,
    deviceName: '', error: '', parser: null, onNotify: null, onDisconnect: null, timer: null,
    want: false, reconnecting: false, restoring: false, retries: 0, retryTimer: null,
    gen: 0, lastDevice: null, stage: '', battery: null, autoResume: false,
    stats: bleMidiStatsFresh(), _pktMsgs: [] };
  for (var bk in bleDefs) if (!(bk in midi.ble)) midi.ble[bk] = bleDefs[bk];
  if (!midi.ble.stats) midi.ble.stats = bleMidiStatsFresh();
  if (!midi.ble._pktMsgs) midi.ble._pktMsgs = [];
  midi.ble.supported = bleMidiSupported();
  try { midi.advance = localStorage.getItem(MIDI_ADV_STORE) === '1' } catch(e){}
  var btn = document.getElementById('midiBtn');
  if (btn) btn.addEventListener('click', function(ev){
    ev.preventDefault();
    midiConnect();
    try { btn.blur() } catch(e){}
  });
  var bleBtn = document.getElementById('midiBleBtn');
  if (bleBtn) bleBtn.addEventListener('click', function(ev){
    ev.preventDefault();
    if (midi.ble.connected) bleMidiDisconnect(false);
    else if (midi.ble.reconnecting || midi.ble.restoring){ bleMidiCancelPending(); bleMidiConnect(); }
    else if (midi.ble.connecting) return;
    else bleMidiConnect();
    try { bleBtn.blur() } catch(e){}
  });
  var sel = document.getElementById('midiSel');
  if (sel) sel.addEventListener('change', function(){ midiSelectInput(sel.value) });
  /* v0.59.0：连接详情面板（连接阶段 / 质量 / 电量 / 已知设备快捷切换） */
  var infoBtn = document.getElementById('midiInfoBtn');
  if (infoBtn) infoBtn.addEventListener('click', function(ev){
    ev.preventDefault();
    bleMidiPanelShow(!_blePanelOpen);
    try { infoBtn.blur() } catch(e){}
  });
  var mpClose = document.getElementById('mpClose');
  if (mpClose) mpClose.addEventListener('click', function(ev){ ev.preventDefault(); bleMidiPanelShow(false); });
  var mpRefresh = document.getElementById('mpRefresh');
  if (mpRefresh) mpRefresh.addEventListener('click', function(ev){ ev.preventDefault(); bleMidiPanelRenderKnown(); });
  var mpPick = document.getElementById('mpPick');
  if (mpPick) mpPick.addEventListener('click', function(ev){ ev.preventDefault(); bleMidiPickAnother(); });
  var mpKnown = document.getElementById('mpKnown');
  if (mpKnown) mpKnown.addEventListener('click', function(ev){
    var t = ev.target;
    while (t && t !== mpKnown && !(t.getAttribute && t.getAttribute('data-ble-id'))) t = t.parentNode;
    if (!t || t === mpKnown) return;
    if (t.disabled) return;
    ev.preventDefault();
    bleMidiConnectKnown(t.getAttribute('data-ble-id'));
  });
  if (!midi._visBound){
    midi._visBound = true;
    document.addEventListener('visibilitychange', function(){
      if (document.visibilityState === 'visible'){
        try { bleMidiResumeOnVisible() } catch(e){}
        try {
          if (_nativeMidiAvailable()){
            var nmp = _nativeMidiPlugin();
            if (nmp && typeof nmp.getState === 'function') Promise.resolve(nmp.getState()).then(function(st){ if (st) nativeMidiApplyState(st); }).catch(function(){});
          }
        } catch(eN){}
        if (_blePanelOpen) bleMidiPanelSchedule();
      }
    });
  }
  document.addEventListener('change', function(ev){
    var t = ev.target;
    if (t && t.id === 'neMidiAdv'){
      midi.advance = !!t.checked;
      try { localStorage.setItem(MIDI_ADV_STORE, midi.advance ? '1' : '0') } catch(e){}
      if (midi.advance) toastEdit('已开启：MIDI 改完当前音后自动跳到下一个音');
    }
  });
  midiRender();
  /* v0.58.0：若之前授权并连接过 BLE 键盘，页面重开后静默回连（失败不打扰；手动断开已清记录） */
  setTimeout(function(){ try { bleMidiRestore() } catch(e){} }, 350);
}

/* ---------- 7.7 瀑布流试听（v0.31.0 · Synthesia 式下落音符；和 7.6 试听键盘相互独立，两个都保留、可同时开） ----------
   试听时音符从上往下落到 88 键琴键上：右手薄荷绿、左手天蓝；正在发声的音提亮 + 对应琴键点亮。
   数据同样取 synth.keyEvs（和发声 / 键盘亮键同源），时间 rel = ctx.currentTime - t0，暂停随 AudioContext 冻结。
   停止 / 没在播时画静态预览（当前谱面开头将要落的音）；没谱时给提示文字。 */
var WF_SPEED = 170;              // 下落速度 px/s（桌面画布 380 高时）；矮画布（手机 240）用 130
var wf = { on: true, W: 0, H: 0, dpr: 1, keyH: 64, speed: WF_SPEED, look: 1.8,
           geom: null, strip: null, blacks: null, cLabels: null, bg: null, topFade: null, lit: null, sprites: null, glow: null, hitGrad: null,
           cv: null, ctx: null, evs: [], previewEvs: [], idx: 0, act: [], lastRel: null, dirty: true };

/* v0.32.0 瀑布流 2.0：所有逐帧昂贵操作（shadowBlur、每个音现建渐变、整幅渐变背景）都挪到
   wfResize 时预渲染成离屏画布，每帧只做 drawImage + 几次 fillRect —— 密集谱（月光三）也不掉帧、不卡顿：
   · wf.bg      背景：深蓝渐变 + 白键分隔 + C 八度线 + 命中区上方辉光 + 琴条上沿暗影（v0.33.1 去掉黑键列暗条）
   · wf.strip   底部 88 键琴条（v0.33.1 照搬试听键盘 .vkb 配色 / 描边 / 底部圆角 + C 八度字）
   · wf.lit     点亮的键 4 张（右/左 × 白/黑）：试听键盘 .on.hr/.hl 同款渐变 + 描边 + 外发光
   · wf.sprites 音符条 9 宫格 8 张（右/左 × 常态/在响 × 白/黑）：圆角 + 立体渐变 + 顶部高光
   · wf.glow    在响音的落点柔光（预渲染径向渐变）
   · wf.topFade 顶部 30px 渐隐：音符从暗处浮出，不在画布上沿硬切
   · wf.hitGrad 命中线横向渐变（中间亮两端淡） */
var WF_COL = {
  R: { top: '#9BF7E2', mid: '#45D9B6', bot: '#1F9E82', edge: 'rgba(8,66,54,.55)',
       aTop: '#E2FFF8', aMid: '#6FF2D3', aBot: '#2CC7A6', aEdge: 'rgba(8,84,70,.55)' },
  L: { top: '#C2DBFF', mid: '#6FA9FF', bot: '#3A72D8', edge: 'rgba(16,44,96,.55)',
       aTop: '#EEF5FF', aMid: '#93BEFF', aBot: '#4C8CEA', aEdge: 'rgba(18,54,120,.55)' }
};
function wfOff(W, H, dpr){
  var oc = document.createElement('canvas');
  oc.width = Math.max(1, Math.round(W * dpr)); oc.height = Math.max(1, Math.round(H * dpr));
  var c = oc.getContext('2d');
  if (c) c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cv: oc, c: c };
}

/* 88 键几何（纯函数，单测可抽）：W 为画布 CSS 宽 → { ww: 白键宽, keys: { midi: {x, w, white} } } */
function wfKeyGeom(W){
  var lo = VKB_LO, hi = VKB_HI, m, pc;
  var whites = [], wIdx = {};
  for (m = lo; m <= hi; m++){
    pc = ((m % 12) + 12) % 12;
    if (VKB_WHITE[pc]){ wIdx[m] = whites.length; whites.push(m) }
  }
  var ww = W / whites.length, keys = {};
  for (var i = 0; i < whites.length; i++){
    m = whites[i];
    keys[m] = { x: i * ww, w: ww, white: 1 };
  }
  for (m = lo; m <= hi; m++){
    pc = ((m % 12) + 12) % 12;
    if (VKB_WHITE[pc]) continue;
    var ix = wIdx[m - 1];
    if (ix == null) continue;
    keys[m] = { x: (ix + 1) * ww - ww * 0.31, w: ww * 0.62, white: 0 };
  }
  return { ww: ww, keys: keys };
}

/* 音符条矩形（纯函数）：rel 当前时间、hitY 命中线 y、speed px/s → { x, y, w, h, active } 或 null（不可见）。
   y 是顶边（松键时刻的位置），底边 = 起音时刻的位置，所以音符底边到达 hitY 的那一刻正好是起音。 */
function wfNoteRect(ev, rel, hitY, speed, geom){
  var k = geom.keys[ev.midi];
  if (!k) return null;
  var yBot = hitY - (ev.t - rel) * speed;      // 起音时刻 → 底边
  var yTop = hitY - (ev.e - rel) * speed;      // 结束时刻 → 顶边
  if (yTop >= hitY || yBot <= 0) return null;  // 已沉到命中线以下 / 还在画布上方
  /* v0.33.1：音符条只在自己的键位里居中收窄（左右各留 7%）——不越界到相邻键列，
     尤其不再压到黑键那一列上；黑键音条与黑键同宽对齐。 */
  var pad = k.white ? k.w * 0.07 : 0;
  var h = yBot - yTop;
  if (h < 6) h = 6;                            // 极短音也留 6px 可见高度（底边仍对齐起音）
  return { x: k.x + pad, y: yBot - h, w: k.w - pad * 2, h: h, active: (ev.t <= rel && ev.e > rel) };
}

function wfRR(c, x, y, w, h, r){
  if (r > w / 2) r = w / 2;
  if (r > h / 2) r = h / 2;
  if (r < 0) r = 0;
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

/* 只圆底部两个角的键帽路径（琴键贴纸用：顶部平、底部圆，和 .vkb .wk/.bk 一致） */
function wfKeyPath(c, x, y, w, h, r){
  if (r > w / 2) r = w / 2;
  if (r > h / 2) r = h / 2;
  if (r < 0) r = 0;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x + w, y);
  c.lineTo(x + w, y + h - r);
  c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.closePath();
}

/* 底部 88 键琴键条：离屏缓存，只在尺寸变化时重画一次。
   v0.33.1：整套配色 / 描边 / 圆角直接照搬试听键盘（.vkb .wk / .bk）——
   白键 #F5F8FC→#E2E8F0 渐变 + 1px #93A1B1 描边 + 底部圆角、黑键 #2A3646→#141B26 + 1px #05090F 描边、
   高 62%、底部圆角；键缝 1px，C 八度字 9px #6C7A8B。不再是上一版自造的「亮面塑料」渐变。 */
function wfBuildStrip(){
  var W = wf.W, kh = wf.keyH, dpr = wf.dpr, g = wf.geom;
  var o = wfOff(W, kh, dpr), c = o.c;
  if (!c) return null;
  var m, k, gr;
  var wr = Math.max(2, Math.min(5, kh * 0.078));   // 白键底部圆角（桌面 64 高 → 5）
  var br = Math.max(2, Math.min(4, kh * 0.062));   // 黑键底部圆角（桌面 64 高 → 4）
  c.fillStyle = '#0B1422'; c.fillRect(0, 0, W, kh);
  /* 白键 */
  for (m = VKB_LO; m <= VKB_HI; m++){
    k = g.keys[m];
    if (!k || !k.white) continue;
    var gap = 1;
    var x = k.x + gap * 0.5, w = k.w - gap;
    gr = c.createLinearGradient(0, 0, 0, kh);
    gr.addColorStop(0, '#F5F8FC'); gr.addColorStop(1, '#E2E8F0');
    c.fillStyle = gr;
    wfKeyPath(c, x, 0, w, kh, wr); c.fill();
    c.lineWidth = 1; c.strokeStyle = '#93A1B1';
    wfKeyPath(c, x + 0.5, 0.5, w - 1, kh - 0.5, Math.max(1, wr - 0.5)); c.stroke();
    /* 键面靠上很淡的一道受光（和 DOM 键面的清爽感对齐，不做重高光） */
    c.fillStyle = 'rgba(255,255,255,.42)';
    c.fillRect(x + 1.5, 1, Math.max(0, w - 3), 1);
  }
  /* 黑键（抽成 wfPaintBlacks：琴条与「黑键盖回层」共用同一套画法） */
  wfPaintBlacks(c, g, kh);
  /* C 八度字（.pk-lab 同款）先烘进琴条；点亮键盖住时由 wfDraw 末尾的 cLabels 重画（对应 DOM 的 .on .pk-lab 深色加粗） */
  c.font = wfLabelFont();
  c.textAlign = 'center';
  for (m = VKB_LO; m <= VKB_HI; m++){
    if (m % 12 !== 0) continue;
    k = g.keys[m];
    if (!k) continue;
    c.fillStyle = '#6C7A8B';
    c.fillText('C' + (Math.floor(m / 12) - 1), k.x + k.w / 2, kh - (kh >= 56 ? 4.5 : 3.5));
  }
  return o.cv;
}

/* 在 c 上（坐标从 (0,0) 起）只画黑键。琴条烘一次，另烘一张透明的「黑键层」wf.blacks：
   v0.33.2——白键点亮时必须先垫在黑键下面，再把黑键层盖回去（试听键盘 .wk z-index:1 / .bk z-index:2 的 canvas 等价） */
function wfPaintBlacks(c, g, kh){
  var bh = kh * 0.62;
  var br = Math.max(2, Math.min(4, kh * 0.062));
  for (var m = VKB_LO; m <= VKB_HI; m++){
    var k = g.keys[m];
    if (!k || k.white) continue;
    var gr = c.createLinearGradient(0, 0, 0, bh);
    gr.addColorStop(0, '#2A3646'); gr.addColorStop(1, '#141B26');
    c.fillStyle = gr;
    wfKeyPath(c, k.x, 0, k.w, bh, br); c.fill();
    c.lineWidth = 1; c.strokeStyle = '#05090F';
    wfKeyPath(c, k.x + 0.5, 0.5, k.w - 1, bh - 0.5, Math.max(1, br - 0.5)); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.08)';
    c.fillRect(k.x + 1.5, 1, Math.max(0, k.w - 3), 1);
  }
}
function wfBuildBlacks(){
  var W = wf.W, kh = wf.keyH, dpr = wf.dpr, g = wf.geom;
  var o = wfOff(W, kh, dpr), c = o.c;
  if (!c) return null;
  wfPaintBlacks(c, g, kh);
  return o.cv;
}

function wfLabelFont(){
  return '600 ' + (wf.keyH >= 56 ? 9.5 : 8) + 'px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
}
function wfBuildLabels(){
  var out = [], g = wf.geom;
  if (!g) return out;
  var y = wf.keyH - (wf.keyH >= 56 ? 4.5 : 3.5);
  for (var m = VKB_LO; m <= VKB_HI; m++){
    if (m % 12 !== 0) continue;
    var k = g.keys[m];
    if (!k) continue;
    out.push({ midi: m, x: k.x + k.w / 2, y: y, text: 'C' + (Math.floor(m / 12) - 1) });
  }
  return out;
}

/* 背景（含八度线 / 命中区辉光）：整幅一次性预渲染。
   v0.33.1：去掉黑键列的通高暗条（白键音符落到那里会像「占了黑键一部分」）——
   下落区只留白键列的细分隔线和 C 八度线，干净不打架。 */
function wfBuildBg(){
  var W = wf.W, H = wf.H, dpr = wf.dpr, g = wf.geom, hitY = H - wf.keyH;
  var o = wfOff(W, H, dpr), c = o.c;
  if (!c) return null;
  var gr = c.createLinearGradient(0, 0, 0, H);
  gr.addColorStop(0, '#0F2038'); gr.addColorStop(0.55, '#0A1526'); gr.addColorStop(1, '#070D18');
  c.fillStyle = gr; c.fillRect(0, 0, W, H);
  var rg = c.createRadialGradient(W * 0.5, -H * 0.25, 10, W * 0.5, -H * 0.25, H * 1.15);
  rg.addColorStop(0, 'rgba(96,156,255,.14)'); rg.addColorStop(1, 'rgba(96,156,255,0)');
  c.fillStyle = rg; c.fillRect(0, 0, W, hitY);
  var m, k;
  c.fillStyle = 'rgba(255,255,255,.035)';
  for (m = VKB_LO; m <= VKB_HI; m++){
    k = g.keys[m];
    if (k && k.white) c.fillRect(k.x, 0, 1, hitY);
  }
  c.fillStyle = 'rgba(111,227,196,.16)';
  for (m = VKB_LO; m <= VKB_HI; m++){
    if (m % 12 !== 0) continue;
    k = g.keys[m];
    if (k) c.fillRect(k.x, 0, 1, hitY);
  }
  var hg = c.createLinearGradient(0, hitY - 90, 0, hitY);
  hg.addColorStop(0, 'rgba(62,211,174,0)'); hg.addColorStop(0.7, 'rgba(62,211,174,.05)'); hg.addColorStop(1, 'rgba(62,211,174,.13)');
  c.fillStyle = hg; c.fillRect(0, hitY - 90, W, 90);
  var sg = c.createLinearGradient(0, hitY - 14, 0, hitY);
  sg.addColorStop(0, 'rgba(0,0,0,0)'); sg.addColorStop(1, 'rgba(0,0,0,.35)');
  c.fillStyle = sg; c.fillRect(0, hitY - 14, W, 14);
  return o.cv;
}

/* 顶部 30px 渐隐（颜色 = 背景最上沿色） */
function wfBuildTopFade(){
  var o = wfOff(wf.W, 30, wf.dpr), c = o.c;
  if (!c) return null;
  var g2 = c.createLinearGradient(0, 0, 0, 30);
  g2.addColorStop(0, 'rgba(15,32,56,1)'); g2.addColorStop(1, 'rgba(15,32,56,0)');
  c.fillStyle = g2; c.fillRect(0, 0, wf.W, 30);
  return o.cv;
}

/* 点亮的琴键 4 张（右/左 × 白/黑）：v0.33.1 照搬试听键盘 .vkb .on.hr / .on.hl 的渐变、描边、底部内阴影，
   外加一圈外发光（预渲染时用一次 shadowBlur，不进每帧）。每张四周留 pad px 给光晕，
   cv._pad 记着，wfDraw 里按 pad 偏移贴回键位。 */
function wfBuildLit(){
  var kh = wf.keyH, dpr = wf.dpr, g = wf.geom, out = {};
  var ww = g.ww, bw = g.ww * 0.62, bh = kh * 0.62;
  var pad = 12;
  var wr = Math.max(2, Math.min(5, kh * 0.078)), br = Math.max(2, Math.min(4, kh * 0.062));
  function mk(w, h, top, bot, edge, shade, glowCol, rad){
    var o = wfOff(w + pad * 2, h + pad * 2, dpr), c = o.c;
    if (!c) return null;
    var x = pad, y = pad;
    var gr = c.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, top); gr.addColorStop(1, bot);
    c.save();
    c.shadowColor = glowCol; c.shadowBlur = 12;
    c.fillStyle = gr; wfKeyPath(c, x, y, w, h, rad); c.fill();
    c.restore();
    c.save(); wfKeyPath(c, x, y, w, h, rad); c.clip();
    var ig = c.createLinearGradient(0, y + h - 3.5, 0, y + h);
    ig.addColorStop(0, 'rgba(0,0,0,0)'); ig.addColorStop(1, shade);
    c.fillStyle = ig; c.fillRect(x, y + h - 3.5, w, 3.5);
    c.restore();
    c.lineWidth = 1; c.strokeStyle = edge;
    wfKeyPath(c, x + 0.5, y + 0.5, w - 1, h - 1, Math.max(1, rad - 0.5)); c.stroke();
    var cv = o.cv; cv._pad = pad;
    return cv;
  }
  out.Rw = mk(ww - 1, kh, '#7BF0D2', '#3ED3AE', '#2CB594', 'rgba(6,60,48,.22)', 'rgba(62,211,174,.85)', wr);
  out.Lw = mk(ww - 1, kh, '#A9CCFF', '#6AA6FF', '#4E8CE8', 'rgba(10,40,90,.22)', 'rgba(106,166,255,.85)', wr);
  out.Rb = mk(bw, bh, '#45E0BC', '#1F9E83', '#7BF0D2', 'rgba(4,44,36,.26)', 'rgba(62,211,174,.9)', br);
  out.Lb = mk(bw, bh, '#7FB6FF', '#3F7EE6', '#A9CCFF', 'rgba(8,30,70,.26)', 'rgba(106,166,255,.9)', br);
  return out;
}

/* 音符条贴图（52px 高，画时 9 宫格纵向拉伸）+ 柔光晕 */
function wfBuildSprites(){
  var dpr = wf.dpr, g = wf.geom;
  var ww = g.ww, bw = g.ww * 0.62;
  var wW = Math.max(4, ww * 0.86), wB = Math.max(4, bw);   /* 与 wfNoteRect 对齐：白键音左右各留 7% */
  var sp = { R: {}, L: {} };
  function note(w, col, active){
    var r = Math.min(6, w * 0.32), sh = 52;
    var o = wfOff(w, sh, dpr), c = o.c;
    if (!c) return null;
    var gr = c.createLinearGradient(0, 0, 0, sh);
    gr.addColorStop(0, col.top); gr.addColorStop(0.45, col.mid); gr.addColorStop(1, col.bot);
    c.fillStyle = gr; wfRR(c, 0, 0, w, sh, r); c.fill();
    c.fillStyle = active ? 'rgba(255,255,255,.46)' : 'rgba(255,255,255,.28)';
    wfRR(c, 1.5, 1.5, w - 3, Math.min(3.5, sh * 0.08), 2); c.fill();
    /* 1px 深色描边：黑键音压在相邻白键音上时边界分明，不糊成一片 */
    c.lineWidth = 1; c.strokeStyle = col.edge || 'rgba(6,18,32,.45)';
    wfRR(c, 0.5, 0.5, w - 1, sh - 1, Math.max(1, r - 0.5)); c.stroke();
    return { cv: o.cv, w: w, h: sh, r: r };
  }
  ['R', 'L'].forEach(function(h){
    var C = WF_COL[h];
    var aC = { top: C.aTop, mid: C.aMid, bot: C.aBot, edge: C.aEdge };
    sp[h].w0 = note(wW, C, false); sp[h].w1 = note(wW, aC, true);
    sp[h].b0 = note(wB, C, false); sp[h].b1 = note(wB, aC, true);
  });
  wf.sprites = sp;
  var glow = {};
  ['R', 'L'].forEach(function(h){
    var s = 96, o = wfOff(s, s, dpr), c = o.c;
    if (!c) return;
    var col = h === 'R' ? '62,211,174' : '106,166,255';
    var rg = c.createRadialGradient(s / 2, s / 2, 2, s / 2, s / 2, s / 2);
    rg.addColorStop(0, 'rgba(' + col + ',.55)'); rg.addColorStop(0.55, 'rgba(' + col + ',.18)'); rg.addColorStop(1, 'rgba(' + col + ',0)');
    c.fillStyle = rg; c.fillRect(0, 0, s, s);
    glow[h] = o.cv;
  });
  wf.glow = glow;
}

function wfMakeHitGrad(){
  var c = wf.ctx;
  if (!c) return null;
  var gr = c.createLinearGradient(0, 0, wf.W, 0);
  gr.addColorStop(0, 'rgba(140,240,215,0)');
  gr.addColorStop(0.08, 'rgba(140,240,215,.12)');
  gr.addColorStop(0.5, 'rgba(175,248,230,.9)');
  gr.addColorStop(0.92, 'rgba(140,240,215,.12)');
  gr.addColorStop(1, 'rgba(140,240,215,0)');
  return gr;
}

/* 9 宫格纵向贴图：上下圆角帽 + 中间拉伸（spr 是 dpr 倍像素的离屏画布，r 为圆角 CSS px） */
function wfDrawSpr(c, spr, x, y, w, h, dpr){
  var r = spr.r, sw = spr.cv.width, sh = spr.cv.height;
  var capPx = Math.round(r * dpr), midPx = sh - capPx * 2;
  if (h >= r * 2 + 2 && midPx > 0){
    c.drawImage(spr.cv, 0, 0, sw, capPx, x, y, w, r);
    c.drawImage(spr.cv, 0, capPx, sw, midPx, x, y + r, w, h - r * 2);
    c.drawImage(spr.cv, 0, sh - capPx, sw, capPx, x, y + h - r, w, r);
  } else {
    c.drawImage(spr.cv, 0, 0, sw, sh, x, y, w, h);
  }
}

/* 按画布当前尺寸重算几何 / 离屏资源；隐藏（量不到宽）时返回 false */
function wfResize(){
  var cv = document.getElementById('wfCv');
  if (!cv) return false;
  var W = cv.clientWidth || 0, H = cv.clientHeight || 0;
  if (!W || !H) return false;
  var dpr = Math.min(2, window.devicePixelRatio || 1);
  if (wf.W !== W || wf.H !== H || wf.dpr !== dpr){
    if (wf.W !== W || wf.H !== H) cv.width = Math.round(W * dpr), cv.height = Math.round(H * dpr);
    wf.W = W; wf.H = H; wf.dpr = dpr; wf.cv = cv; wf.ctx = cv.getContext('2d');
    wf.geom = wfKeyGeom(W);
    wf.keyH = H >= 320 ? 64 : 40;
    wf.speed = H >= 320 ? WF_SPEED : 130;
    wf.look = (H - wf.keyH) / wf.speed;
    wf.strip = wfBuildStrip();
    wf.blacks = wfBuildBlacks();
    wf.cLabels = wfBuildLabels();
    wf.bg = wfBuildBg();
    wf.topFade = wfBuildTopFade();
    wf.lit = wfBuildLit();
    wfBuildSprites();
    wf.hitGrad = wfMakeHitGrad();
  }
  return true;
}

/* 画一帧：preview=true 时画静态预览（不点亮琴键、不发光）；否则按当前时间 rel 画下落音符 + 命中。
   每帧只做 drawImage / fillRect：不建渐变、不用 shadowBlur、不碰 DOM（cv/ctx 在 wfResize 缓存）。
   v0.54.0：每帧先把可见事件 + 几何算一次放进复用槽位（wf._lay），发光 / 白键 / 黑键 / 点亮
   共用同一份结果；点亮标记用帧戳（wf._litStamp）代替每帧重建对象，命中闪光用 globalAlpha
   代替拼 rgba 字符串。 */
function wfDraw(rel, preview){
  var cv = wf.cv || (wf.cv = document.getElementById('wfCv'));
  if (!cv || !wf.geom) return;
  var c = wf.ctx || (wf.ctx = cv.getContext('2d'));
  if (!c) return;
  var W = wf.W, H = wf.H, dpr = wf.dpr, g = wf.geom, kh = wf.keyH, hitY = H - kh, sp = wf.speed;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  if (wf.bg) c.drawImage(wf.bg, 0, 0);
  else { c.fillStyle = '#0A1526'; c.fillRect(0, 0, cv.width, cv.height) }
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  var evs = preview ? (wf.previewEvs || []) : (wf.act || []);
  var hl = handLevels();
  var sps = wf.sprites, i, ev, r, kk, hk, spr;
  var lay = wf._lay || (wf._lay = []), ln = 0;
  for (i = 0; i < evs.length; i++){
    ev = evs[i];
    if (ev.hand === 1 && hl.R <= 0.001) continue;
    if (ev.hand === 2 && hl.L <= 0.001) continue;
    kk = g.keys[ev.midi];
    if (!kk) continue;
    r = wfNoteRect(ev, rel, hitY, sp, g);
    if (!r) continue;
    var it = lay[ln] || (lay[ln] = {});
    it.ev = ev; it.kk = kk; it.r = r; it.hk = (ev.hand === 2) ? 'L' : 'R';
    ln++;
  }
  wf._layN = ln;
  /* 在响音：先在命中线上方铺一层柔光（预渲染径向渐变贴图便宜，替代 shadowBlur） */
  if (!preview && wf.glow){
    for (i = 0; i < ln; i++){
      it = lay[i]; ev = it.ev; r = it.r;
      if (!r.active) continue;
      kk = it.kk; hk = it.hk;
      var gw = Math.max(56, r.w * 3.2), gh = Math.min(76, hitY * 0.5);
      c.drawImage(wf.glow[hk], kk.x + kk.w / 2 - gw / 2, hitY - gh * 0.6, gw, gh);
    }
  }
  /* 音符条：先白键后黑键（黑键条压在相邻白键之上）；贴 9 宫格精灵 */
  if (sps){
    for (var pass = 0; pass < 2; pass++){
      for (i = 0; i < ln; i++){
        it = lay[i]; ev = it.ev; kk = it.kk;
        if ((kk.white ? 1 : 0) !== pass) continue;
        r = it.r;
        spr = sps[it.hk][(kk.white ? 'w' : 'b') + (r.active && !preview ? 1 : 0)];
        if (!spr) continue;
        c.globalAlpha = preview ? 0.42 : 1;
        wfDrawSpr(c, spr, r.x, r.y, r.w, r.h, dpr);
        c.globalAlpha = 1;
      }
    }
  }
  /* 琴键条盖在音符落点上方：音符沉到命中线以下就被琴键「吃掉」 */
  if (wf.strip) c.drawImage(wf.strip, 0, hitY, W, kh);
  /* 正在发声的音：琴键条上对应键点亮 + 击键 0.16 s 闪光。
     v0.33.2：白键点亮垫在黑键层下面——先把白键点亮 + 闪光画上去，再把 wf.blacks（整排静态黑键）盖回来，
     最后才画黑键点亮。这样白键亮的是整块白键（和下面试听键盘 .wk/.bk 的 z-index 层级完全一致），
     相邻黑键不会被白键的亮色盖住半边、看起来像「黑键也亮了」；同时下落的音符块到琴键顶边就被琴条吃掉。 */
  var litKeys = wf._lit || (wf._lit = {});
  var stamp = 0;
  if (!preview){
    stamp = (wf._litStamp || 0) + 1;
    wf._litStamp = stamp;
    for (var lpass = 0; lpass < 2; lpass++){
      if (lpass === 1 && wf.blacks) c.drawImage(wf.blacks, 0, hitY, W, kh);
      for (i = 0; i < ln; i++){
        it = lay[i]; ev = it.ev; kk = it.kk;
        if (ev.t > rel || ev.e <= rel) continue;
        if ((kk.white ? 0 : 1) !== lpass) continue;
        litKeys[ev.midi] = stamp;
        var ah = kk.white ? kh : kh * 0.62;
        var ls = wf.lit && wf.lit[(ev.hand === 2 ? 'L' : 'R') + (kk.white ? 'w' : 'b')];
        if (ls){
          var lsP = ls._pad || 0;
          c.drawImage(ls, kk.x - lsP, hitY - lsP, kk.w + lsP * 2, ah + lsP * 2);
        } else {
          c.fillStyle = ev.hand === 2 ? (kk.white ? '#7FB1FF' : '#4A86E8') : (kk.white ? '#5CE8C8' : '#2BB89A');
          if (kk.white) c.fillRect(kk.x + 1, hitY, kk.w - 2, ah - 1);
          else c.fillRect(kk.x, hitY, kk.w, ah);
        }
        var age = rel - ev.t;
        if (age >= 0 && age < 0.16){
          var fa = 1 - age / 0.16;
          c.fillStyle = '#FFFFFF';
          c.globalAlpha = 0.42 * fa;
          wfKeyPath(c, kk.x + 1, hitY + 1, kk.w - 2, ah - 2, 3); c.fill();
          c.globalAlpha = 1;
        }
      }
    }
  }
  /* C 八度字重画在点亮键之上：未亮 #6C7A8B、亮起 #083026 加粗（和试听键盘 .pk-lab / .on .pk-lab 一致） */
  if (!preview && wf.cLabels && wf.cLabels.length){
    c.textAlign = 'center';
    for (i = 0; i < wf.cLabels.length; i++){
      var lb = wf.cLabels[i];
      if (litKeys[lb.midi] === stamp){ c.fillStyle = '#083026'; c.font = '700 ' + (kh >= 56 ? 9.5 : 8) + 'px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif' }
      else { c.fillStyle = '#6C7A8B'; c.font = wfLabelFont() }
      c.fillText(lb.text, lb.x, lb.y);
    }
  }
  /* 命中线（横向渐变缓存） */
  if (wf.hitGrad){ c.fillStyle = wf.hitGrad; c.fillRect(0, hitY - 1.2, W, 2.2) }
  /* 顶部渐隐：音符从暗处浮出，不在上沿硬切 */
  if (!preview && wf.topFade) c.drawImage(wf.topFade, 0, 0, W, 30);
  /* 无谱提示 */
  if (preview && !evs.length){
    c.fillStyle = '#5D6A84';
    c.font = '13px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    c.textAlign = 'center';
    c.fillText('有了谱面后，点「▶ 试听」音符会从上往下落到琴键上', W / 2, hitY / 2 + 4);
  }
}

/* 静态预览用事件：用和发声完全同一套 buildEvents / prepareEvents 换算（刻度→秒，含速度曲线 / 连音 / 分谱），
   取开头将要落的音（相对 0 秒）。不自己换算 tick，免得预览和真正播放落点不一致。 */
function wfPreviewEvs(){
  var out = [], ns = state.notes || [];
  if (!ns.length) return out;
  try {
    var tl = playbackTimeline();
    var all = buildEvents(ns, tl.tm);
    var hmode = state.handMode || 'both';
    for (var i = 0; i < all.length; i++){
      var e = all[i], h = (typeof evHand === 'function' ? evHand(e) : (e.hand || 1));
      if (hmode === 'right' && h !== 1) continue;
      if (hmode === 'left' && h !== 2) continue;
      if (e.t > wf.look + 0.05) continue;
      out.push({ t: e.t, e: e.t + Math.max(0.14, e.dur), midi: e.midi, hand: h });
    }
  } catch(err){ return out }
  out.sort(function(a, b){ return a.t - b.t || a.midi - b.midi });
  return out;
}

function wfDrawIdle(){
  if (!wf.on) return;
  if (wf.editOn){
    if (!wfResize()){
      if (!wf.retryT) wf.retryT = setTimeout(function(){ wf.retryT = 0; if (wf.on && wf.editOn) wfEditDraw() }, 180);
      return;
    }
    wfEditDraw();
    return;
  }
  if (!wfResize()){
    /* 画布还没布局好（容器隐藏 / 刚开始加载）：稍后重试，直到量得到尺寸 */
    if (!wf.retryT) wf.retryT = setTimeout(function(){ wf.retryT = 0; if (wf.on && !synth.playing) wfDrawIdle() }, 180);
    return;
  }
  wf.retryT = 0;
  wf.previewEvs = wfPreviewEvs();
  wf.idleShot = true;
  wfDraw(0, true);
}

/* 新一次试听排程开始：指针归零，事件按起音时间排好（和键盘共用 synth.keyEvs） */
function wfArm(){
  wf.idx = 0; wf.act = []; wf.lastRel = null; wf.dirty = true; wf.idleShot = false;
  wf.evs = (synth.keyEvs || []).slice().sort(function(a, b){ return a.t - b.t || a.midi - b.midi });
}

/* 停止 / 换谱：清空并回静态预览 */
function wfClear(){
  wf.idx = 0; wf.act = []; wf.evs = []; wf.lastRel = null; wf.dirty = true;
  wfDrawIdle();
}

/* 每帧（跟播 rAF）调用：rel = ctx.currentTime - t0（可为负，起播预备期音符还在上面落）
   v0.61.0：瀑布流滚出视口后不再每帧重绘 Canvas（只推进事件索引，滚回来 200ms 内恢复），
   看谱面 / 试听键盘时省下整块 2D 重绘开销。 */
function wfOnScreen(){
  var cv = wf.cv || (wf.cv = document.getElementById('wfCv'));
  if (!cv || !cv.getBoundingClientRect) return true;
  var r = cv.getBoundingClientRect(), vw = window.innerWidth || 1200;
  if (!r.width && !r.height) return false;      /* 容器还没布局 / 已隐藏 */
  return !(r.bottom < -80 || r.top > (window.innerHeight || 800) + 120 ||
           r.right < -80 || r.left > vw + 80);
}
function wfTick(rel){
  if (!wf.on) return;
  if (wf.editOn) return;
  if (!wf.W && !wfResize()) return;
  if (wf.dirty){ wfResize(); wf.dirty = false; wf.lastRel = null; wf._visMs = null }
  if (!wf.evs.length){
    if (!wf.idleShot){ wf.idleShot = true; wfDrawIdle() }
    return;
  }
  wf.idleShot = false;
  if (rel === wf.lastRel) return;          /* 暂停：音频时钟不走，画面也冻住 */
  var nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (wf._visMs == null || nowMs - wf._visMs > 200){
    wf._visMs = nowMs;
    wf._vis = wfOnScreen();
  }
  var evs = wf.evs, i, n = 0;
  while (wf.idx < evs.length && evs[wf.idx].t <= rel + wf.look + 0.05) wf.act.push(evs[wf.idx++]);
  for (i = 0; i < wf.act.length; i++) if (wf.act[i].e > rel) wf.act[n++] = wf.act[i];
  wf.act.length = n;
  wf.lastRel = rel;
  if (wf._vis !== false) wfDraw(rel, false);
}

function wfSetOn(on, persist){
  wf.on = !!on;
  if (!wf.on && wf.editOn) wfEditSet(false);
  var wrap = document.getElementById('wfWrap'), chk = document.getElementById('wfChk');
  if (wrap) wrap.classList.toggle('off', !wf.on);
  if (chk && chk.checked !== wf.on) chk.checked = wf.on;
  wf.dirty = true;
  if (wf.on && !synth.playing) wfDrawIdle();
  if (persist){ try { localStorage.setItem('ps_wfOn', wf.on ? '1' : '0') } catch(e){} }
}

/* 谱面重排 / 换谱后：播放中留给下一帧 wfTick 重画；空闲时直接回到新谱的静态预览 */
function wfRender(){
  wf.dirty = true;
  if (synth.playing) return;
  wfDrawIdle();
}

/* ---------- v0.80.0：瀑布流改谱模式（在瀑布流里选音 / 拖起音 / 拖时值 / 双击插音 / 批量设左右手） ---------- */
wf.editOn = false; wf.editPps = 88; wf.editT0 = 0; wf.editDrag = null; wf.editPts = {};
function wfEditBarBeats(){
  var ts = state.timeSig || { beats: 4, unit: 4 };
  return Math.max(1, (ts.beats || 4) * 4 / (ts.unit || 4));
}
function wfEditGeom(){
  var cv = document.getElementById('wfCv');
  if (!cv || !wfResize()) return null;
  return { W: wf.W, H: wf.H, top: 24, bot: wf.H - 34, pps: wf.editPps, t0: wf.editT0, g: wf.geom };
}
function wfEditHands(){
  var notes = state.notes || [];
  try { return splitHands(notes, normHandSpan(state.handSpan || 12)) } catch (e) { return [] }
}
function wfEditRects(ge){
  ge = ge || wfEditGeom(); if (!ge) return [];
  var notes = state.notes || [], hs = wfEditHands();
  var gsubV = gsub(), out = [];
  for (var i = 0; i < notes.length; i++){
    var n = notes[i], k = ge.g.keys[n.midi];
    if (!k) continue;
    var tb = n.start / gsubV, db = Math.max(1 / gsubV, n.dur / gsubV);
    /* v0.80.0：改谱瀑布流与试听瀑布流同向 —— 靠底部琴键是较早时间，越往上越晚，音符自上而下掉落。
       起音在矩形底边、结束在顶边，所以 y（顶边）= 结束时刻的位置，yBot = 起音时刻的位置。 */
    var yBot = ge.bot - (tb - ge.t0) * ge.pps;
    var h = Math.max(10, db * ge.pps);
    var y = yBot - h;
    if (y > ge.bot + 20 || y + h < ge.top - 20) continue;
    var pad = k.white ? k.w * 0.07 : 0;
    out.push({ idx: i, n: n, x: k.x + pad, y: y, yBot: yBot, w: k.w - pad * 2, h: h, white: !!k.white, hand: (hs[i] === 2 ? 2 : 1) });
  }
  out.sort(function(a, b){ return (a.white ? 0 : 1) - (b.white ? 0 : 1) || a.idx - b.idx });
  return out;
}
/* v0.80.0：倚音在瀑布流改谱里也要看得见。
   倚音不是独立音符，存在主音的 n.gr（MIDI 数组）里；之前改谱只遍历 state.notes，
   所以谱面和试听瀑布流都有那个小倚音，改谱瀑布流却完全看不到。
   这里给每个倚音算出紧贴主音下方（更早时间）的小条：虚线浅色 + 音符名，点击选中它的主音。 */
function wfEditGraceRects(ge){
  ge = ge || wfEditGeom(); if (!ge) return [];
  var notes = state.notes || [], hs = wfEditHands();
  var gsubV = gsub(), out = [];
  for (var i = 0; i < notes.length; i++){
    var n = notes[i];
    if (!n.gr || !n.gr.length) continue;
    var tb = n.start / gsubV, db = Math.max(1 / gsubV, n.dur / gsubV);
    var yBot = ge.bot - (tb - ge.t0) * ge.pps;
    if (yBot < ge.top - 30 || yBot > ge.bot + 30) continue;
    var lead = Math.min(0.16, Math.max(0.08, db * 0.16));
    var totalH = Math.max(11, lead * ge.pps);
    var cnt = Math.min(3, n.gr.length), gap = 1.5;
    var gh = Math.max(6.5, (totalH - (cnt - 1) * gap) / Math.max(1, cnt));
    for (var gi = 0; gi < cnt; gi++){
      var gm = n.gr[gi], gk = ge.g.keys[gm];
      if (!gk) continue;
      /* 越早的倚音越靠下（靠近底部琴键）；最后一个紧贴主音起音点下方 */
      var gy = yBot + 2 + (cnt - 1 - gi) * (gh + gap);
      if (gy > ge.bot + 20 || gy + gh < ge.top - 20) continue;
      var gpad = gk.white ? gk.w * 0.10 : gk.w * 0.04;
      out.push({ idx: i, gi: gi, note: n, midi: gm, x: gk.x + gpad, y: gy, yBot: gy + gh,
                 w: gk.w - gpad * 2, h: gh, white: !!gk.white, hand: (hs[i] === 2 ? 2 : 1) });
    }
  }
  return out;
}
function wfEditHit(x, y){
  var ge = wfEditGeom();
  /* v0.80.0：倚音小条也能点——它挂在主音的 n.gr 上，点中按主音选中（不单独改音高，和谱面/试听同源） */
  var grs = wfEditGraceRects(ge);
  for (var gi = grs.length - 1; gi >= 0; gi--){
    var g0 = grs[gi];
    if (x >= g0.x - 2 && x <= g0.x + g0.w + 2 && y >= g0.y - 2 && y <= g0.y + g0.h + 2){
      var rs0 = wfEditRects(ge), main = null;
      for (var k0 = 0; k0 < rs0.length; k0++) if (rs0[k0].idx === g0.idx){ main = rs0[k0]; break; }
      if (!main) main = { idx: g0.idx, n: g0.note, x: g0.x, y: g0.y, yBot: g0.yBot, w: g0.w, h: g0.h, white: g0.white, hand: g0.hand };
      return { r: main, edge: 'start' };
    }
  }
  var rs = wfEditRects(ge);
  for (var i = rs.length - 1; i >= 0; i--){
    var r = rs[i];
    if (x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y - 2 && y <= r.y + r.h + 2){
      /* 新方向：矩形顶边是结束/时值手柄，下部（含底边起音）拖动整体平移 */
      return { r: r, edge: (y <= r.y + Math.min(7, r.h * 0.35)) ? 'dur' : 'start' };
    }
  }
  return null;
}
function wfEditKeyAt(x){
  var g = wf.geom; if (!g) return -1;
  var best = -1, bw = 1e9;
  for (var m = VKB_LO; m <= VKB_HI; m++){
    var k = g.keys[m]; if (!k) continue;
    if (x >= k.x && x <= k.x + k.w){
      if (!k.white){ if (k.w < bw){ bw = k.w; best = m } }
      else if (best < 0 || wf.geom.keys[best] && !wf.geom.keys[best].white){ if (best < 0) best = m }
    }
  }
  if (best >= 0) return best;
  /* 落在白键缝隙时找最近键 */
  var md = 1e9;
  for (var m2 = VKB_LO; m2 <= VKB_HI; m2++){
    var k2 = g.keys[m2]; if (!k2) continue;
    var d = Math.abs(x - (k2.x + k2.w / 2));
    if (d < md){ md = d; best = m2 }
  }
  return best;
}
function wfEditInfo(){
  var el = document.getElementById('wfEditInfo'); if (!el) return;
  var xs = selIdxs();
  var barBeats = wfEditBarBeats(), span = (wf.H ? (wf.H - 58) / wf.editPps : 8);
  var bLo = Math.floor(wf.editT0 / barBeats) + 1, bHi = Math.floor((wf.editT0 + span) / barBeats) + 1;
  var vis = '时间轴：第 ' + bLo + (bHi > bLo ? ('–' + bHi) : '') + ' 小节（下方早 · 上方晚）· 每次滚动 ' + span.toFixed(1) + ' 拍';
  if (!xs.length){ el.textContent = '点音符选中 · 拖音符改起音 · 拖下边缘改时值 · 双击空白插音 · 滚轮缩放 · ' + vis; return; }
  var hs = wfEditHands();
  var base = state.notes[xs[0]];
  var hd = (parseInt(base.fixHand, 10) === 1) ? '右手（手动）' : (parseInt(base.fixHand, 10) === 2 ? '左手（手动）' : ('自动 ' + (hs[xs[0]] === 2 ? '左手' : '右手')));
  var grTxt = (base.gr && base.gr.length) ? (' · 倚音 ' + base.gr.map(function(m){ return noteName(m) }).join(' ')) : '';
  var pre = xs.length > 1 ? ('已选 ' + xs.length + ' 个音 · ') : '';
  el.textContent = pre + (xs.length === 1 ? ('第 ' + (Math.floor(base.start / barLenUnits()) + 1) + ' 小节 · ' + noteName(base.midi) + ' · 时值 ' + durLabel(base.dur) + ' · ' + hd + grTxt + ' · ') : '') + (wf.editBoxMode ? '框选模式：拖框选多个音 · ' : 'Shift+点可多选 · ') + vis;
}
function wfEditDraw(){
  if (!wf.editOn) return;
  var ge = wfEditGeom(); if (!ge) return;
  var c = wf.ctx, W = ge.W, H = ge.H, top = ge.top, bot = ge.bot, pps = ge.pps, t0 = ge.t0, g = ge.g;
  c.setTransform(wf.dpr, 0, 0, wf.dpr, 0, 0);
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  c.fillStyle = '#0A1526'; c.fillRect(0, 0, W, H);
  var barBeats = wfEditBarBeats(), visBeats = (bot - top) / pps;
  /* 新方向：t0 是最底部的较早时间，越往画布上方时间越晚（与试听瀑布流同向） */
  var b0 = Math.max(0, Math.floor(t0 / barBeats)), b1 = Math.floor((t0 + visBeats) / barBeats) + 1;
  var beatPx = pps, gsubV = gsub();
  c.font = '10px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  c.textAlign = 'left'; c.textBaseline = 'middle';
  /* 拍线 / 小节线 + 小节号：每个小节的时间区间在它下边界线的上方 */
  for (var b = b0; b <= b1; b++){
    var yy = bot - (b * barBeats - t0) * pps;
    if (yy >= top - 2 && yy <= bot + 2){
      c.strokeStyle = 'rgba(140,190,255,.22)'; c.lineWidth = 1;
      c.beginPath(); c.moveTo(0, Math.round(yy) + 0.5); c.lineTo(W, Math.round(yy) + 0.5); c.stroke();
      c.fillStyle = '#6C88B4'; c.fillText('第 ' + (b + 1) + ' 小节', 4, Math.max(top + 8, yy - 8));
    }
    for (var s = 1; s < barBeats; s++){
      var yb = bot - (b * barBeats + s - t0) * pps;
      if (yb < top || yb > bot) continue;
      c.strokeStyle = 'rgba(110,150,210,.08)'; c.lineWidth = 1;
      c.beginPath(); c.moveTo(0, Math.round(yb) + 0.5); c.lineTo(W, Math.round(yb) + 0.5); c.stroke();
    }
  }
  /* 竖向八度 C 线 */
  for (var mC = 24; mC <= 108; mC += 12){
    var kc = g.keys[mC]; if (!kc) continue;
    c.strokeStyle = 'rgba(120,170,230,.06)'; c.beginPath(); c.moveTo(kc.x + 0.5, top); c.lineTo(kc.x + 0.5, bot); c.stroke();
  }
  /* 音符块 */
  var rs = wfEditRects(ge), selMap = {};
  selIdxs().forEach(function(i){ selMap[i] = 1 });
  for (var pass = 0; pass < 2; pass++){
    for (var i = 0; i < rs.length; i++){
      var r = rs[i]; if ((r.white ? 0 : 1) !== pass) continue;
      var isSel = !!selMap[r.idx];
      if (r.y > bot + 40 || r.y + r.h < top - 20) continue;
      var grd = c.createLinearGradient(0, r.y, 0, r.y + r.h);
      if (r.hand === 2){ grd.addColorStop(0, '#7FB1FF'); grd.addColorStop(0.45, '#5B95F0'); grd.addColorStop(1, '#3B76D8'); }
      else { grd.addColorStop(0, '#7BF0D8'); grd.addColorStop(0.45, '#3FD4B5'); grd.addColorStop(1, '#1E9E88'); }
      c.fillStyle = grd;
      wfRR(c, r.x, r.y, r.w, r.h, Math.min(6, r.w * 0.28));
      c.fill();
      c.strokeStyle = isSel ? '#FFFFFF' : 'rgba(6,18,32,.55)';
      c.lineWidth = isSel ? 2.4 : 1; c.stroke();
      if (isSel){
        /* 新方向：顶边（结束时刻）是改时值手柄，白条画在顶边 */
        c.fillStyle = 'rgba(255,255,255,.9)';
        wfRR(c, r.x + 2, Math.min(bot - 4, r.y + 1), r.w - 4, 4, 2); c.fill();
        c.strokeStyle = 'rgba(255,255,255,.28)'; c.lineWidth = 1;
        c.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w) - 1, Math.round(r.h) - 1);
        var nsel = state.notes[r.idx];
        if (nsel && nsel.fixHand){ c.fillStyle = '#fff'; c.font = '700 9px system-ui'; c.textAlign = 'center'; c.fillText(nsel.fixHand === 1 ? 'R' : 'L', r.x + r.w / 2, Math.min(bot - 8, r.y + 13)); }
      }
      if (r.w >= 20 && r.h >= 13){
        c.fillStyle = 'rgba(4,16,28,.78)';
        c.font = (isSel ? '700 ' : '600 ') + Math.min(11, Math.max(9, r.w * 0.22)) + 'px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        var txt = noteName(r.n.midi);
        c.save(); c.beginPath(); c.rect(r.x + 1, Math.max(top, r.y + (isSel ? 5 : 1)), r.w - 2, Math.max(8, r.h - (isSel ? 6 : 2))); c.clip();
        c.fillText(txt, r.x + r.w / 2, r.y + r.h / 2 + 1);
        c.restore();
      }
    }
  }
  /* 倚音小条：挂在主音下方（更早时间），虚线浅色 + 音名，选中主音时一起高亮 */
  var grs = wfEditGraceRects(ge);
  for (var gidx = 0; gidx < grs.length; gidx++){
    var g0 = grs[gidx], gsel = !!selMap[g0.idx];
    var ggrd = c.createLinearGradient(0, g0.y, 0, g0.y + g0.h);
    if (g0.hand === 2){ ggrd.addColorStop(0, 'rgba(127,177,255,.82)'); ggrd.addColorStop(1, 'rgba(59,118,216,.82)'); }
    else { ggrd.addColorStop(0, 'rgba(123,240,216,.82)'); ggrd.addColorStop(1, 'rgba(30,158,136,.82)'); }
    c.fillStyle = ggrd;
    wfRR(c, g0.x, g0.y, g0.w, g0.h, Math.min(4, g0.w * 0.25)); c.fill();
    c.setLineDash(gsel ? [4, 2] : [2.5, 2]);
    c.strokeStyle = gsel ? '#FFFFFF' : (g0.hand === 2 ? 'rgba(200,226,255,.98)' : 'rgba(200,255,242,.98)');
    c.lineWidth = gsel ? 2 : 1.2;
    wfRR(c, g0.x + 0.5, g0.y + 0.5, g0.w - 1, g0.h - 1, Math.min(4, g0.w * 0.24)); c.stroke();
    c.setLineDash([]);
    if (g0.w >= 13 && g0.h >= 8){
      c.fillStyle = 'rgba(4,16,28,.88)';
      c.font = '700 ' + Math.min(8.5, Math.max(7.5, g0.h * 0.78)) + 'px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.save(); c.beginPath(); c.rect(g0.x, g0.y, g0.w, g0.h); c.clip();
      c.fillText(noteName(g0.midi), g0.x + g0.w / 2, g0.y + g0.h / 2 + 0.5);
      c.restore();
    }
  }
  /* 框选矩形 */
  if (wf.editBox){
    var bxr = wf.editBox;
    var bxx = Math.min(bxr.x0, bxr.x1), byy = Math.min(bxr.y0, bxr.y1);
    var bxw = Math.abs(bxr.x1 - bxr.x0), bxh = Math.abs(bxr.y1 - bxr.y0);
    c.fillStyle = 'rgba(91,123,234,.18)';
    c.fillRect(bxx, Math.max(top, byy), bxw, Math.max(0, Math.min(bot, byy + bxh) - Math.max(top, byy)));
    c.strokeStyle = '#9DB8FF'; c.lineWidth = 1.2;
    c.setLineDash([4, 3]);
    c.strokeRect(bxx + 0.5, Math.max(top, byy) + 0.5, bxw, Math.max(0, Math.min(bot, byy + bxh) - Math.max(top, byy)));
    c.setLineDash([]);
  }
  /* 底部迷你 88 键条（标出选中音高） */
  var ky = H - 30, kh = 24;
  c.fillStyle = '#0E1C30'; c.fillRect(0, H - 34, W, 34);
  for (var mw = VKB_LO; mw <= VKB_HI; mw++){
    var kw = g.keys[mw]; if (!kw || !kw.white) continue;
    c.fillStyle = 'rgba(226,238,252,.9)'; c.fillRect(kw.x + 0.5, ky, kw.w - 1, kh);
    c.strokeStyle = 'rgba(20,40,64,.35)'; c.lineWidth = 1; c.strokeRect(kw.x + 0.5, ky + 0.5, kw.w - 1, kh - 1);
  }
  for (var mb = VKB_LO; mb <= VKB_HI; mb++){
    var kb = g.keys[mb]; if (!kb || kb.white) continue;
    var litB = false;
    for (var si = 0; si < rs.length; si++) if (rs[si].n.midi === mb && selMap[rs[si].idx]){ litB = true; break }
    c.fillStyle = litB ? '#6FE3C4' : '#091321'; c.fillRect(kb.x, ky, kb.w, kh * 0.62);
  }
  for (var sw = 0; sw < rs.length; sw++){
    if (!selMap[rs[sw].idx]) continue;
    var m2 = rs[sw].n.midi, ks = g.keys[m2]; if (!ks) continue;
    if (ks.white){ c.fillStyle = 'rgba(62,212,181,.75)'; c.fillRect(ks.x + 1, ky + 1, ks.w - 2, kh - 2); }
  }
  /* 顶栏提示 */
  c.fillStyle = 'rgba(10,21,38,.92)'; c.fillRect(0, 0, W, top);
  c.fillStyle = '#8FB8EA'; c.textAlign = 'left'; c.textBaseline = 'middle';
  c.font = '600 11px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
  c.fillText('瀑布流改谱 · 自上而下掉落（下方早 · 上方晚）· 拖音符移动 · 拖上沿改时值 · 虚线小条=倚音 · 滚轮缩放 · Shift+滚轮翻页', 8, top / 2 + 0.5);
  /* 时间轴右侧：底部最早小节 ~ 顶部最晚小节 */
  c.textAlign = 'right'; c.fillStyle = '#6C88B4';
  var bHeadLo = Math.floor(t0 / barBeats) + 1, bHeadHi = Math.floor((t0 + (bot - top) / pps) / barBeats) + 1;
  c.fillText('第 ' + bHeadLo + (bHeadHi > bHeadLo ? ('–' + bHeadHi) : '') + ' 小节', W - 8, top / 2 + 0.5);
  wfEditInfo();
}
function wfEditClampT0(t0){
  var span = (wf.H ? (wf.H - 58) / wf.editPps : 8);
  var maxT = Math.max(0, ((state.notes && state.notes.length) ? Math.max.apply(null, state.notes.map(function(n){ return (n.start + n.dur) / gsub() })) : 0) + span * 0.4);
  return Math.max(0, Math.min(maxT, t0));
}
function wfEditScrollToSel(){
  var xs = selIdxs();
  if (!xs.length) return;
  var n = state.notes[xs[0]], span = (wf.H ? (wf.H - 58) / wf.editPps : 8);
  /* 新方向：选中的音放在画布偏下（靠近底部琴键），上方留给后续要掉下来的音 */
  wf.editT0 = wfEditClampT0((n.start / gsub()) - span * 0.65);
}
function wfEditSet(on){
  on = !!on;
  wf.editOn = on;
  wf.editBoxMode = false; wf.editBox = null;
  var bar = document.getElementById('wfEditBar'), btn = document.getElementById('wfEditBtn'), cv = document.getElementById('wfCv'), bx = document.getElementById('wfEBox');
  if (bar) bar.hidden = !on;
  if (cv) cv.classList.toggle('editing', on);
  if (bx){ bx.classList.remove('on'); bx.textContent = '框选' }
  if (btn) btn.textContent = on ? '退出瀑布流改谱' : '瀑布流改谱';
  if (on){
    try { stopAudio() } catch (e) {}
    if (document.getElementById('wfWrap')) document.getElementById('wfWrap').classList.remove('off');
    wf.on = true; wf.dirty = true;
    if (wfResize()) wfEditScrollToSel();
    wfEditDraw();
  } else {
    wf.editDrag = null; wf.editPts = {};
    try { wfDrawIdle() } catch (e2) {}
  }
}
function wfEditZoom(factor, anchorY){
  var ge = wfEditGeom(); if (!ge) return;
  var np = Math.max(28, Math.min(340, wf.editPps * factor));
  if (np === wf.editPps){ wfEditDraw(); return; }
  var y = (anchorY != null) ? anchorY : (ge.top + ge.bot) / 2;
  /* 新方向：指针下对应的时间 = t0 + (bot - y) / pps */
  var beatAt = wf.editT0 + (ge.bot - y) / wf.editPps;
  wf.editPps = np;
  wf.editT0 = wfEditClampT0(beatAt - (ge.bot - y) / np);
  wfEditDraw();
}
(function(){
  function bind(){
    var cv = document.getElementById('wfCv'), btn = document.getElementById('wfEditBtn');
    if (!cv || cv._wfEditBound) return;
    cv._wfEditBound = 1;
    if (btn && !btn._wfEditBound){ btn._wfEditBound = 1; btn.addEventListener('click', function(ev){ ev.preventDefault(); wfEditSet(!wf.editOn) }) }
    function on(id, fn){
      var el = document.getElementById(id);
      if (el && !el._wfEditBound){ el._wfEditBound = 1; el.addEventListener('click', function(ev){ ev.preventDefault(); fn() }) }
    }
    on('wfEditExit', function(){ wfEditSet(false) });
    on('wfEZoomIn', function(){ wfEditZoom(1.25) });
    on('wfEZoomOut', function(){ wfEditZoom(0.8) });
    on('wfEPrev', function(){ var ge = wfEditGeom(); if (ge){ wf.editT0 = wfEditClampT0(wf.editT0 - (ge.bot - ge.top) / ge.pps * 0.8); wfEditDraw() } });
    on('wfENext', function(){ var ge = wfEditGeom(); if (ge){ wf.editT0 = wfEditClampT0(wf.editT0 + (ge.bot - ge.top) / ge.pps * 0.8); wfEditDraw() } });
    on('wfEHandR', function(){ if (!selIdxs().length) return; doEdit(selIdxs().length > 1 ? 'batch:hand1' : 'hand:1'); wfEditDraw() });
    on('wfEHandL', function(){ if (!selIdxs().length) return; doEdit(selIdxs().length > 1 ? 'batch:hand2' : 'hand:2'); wfEditDraw() });
    on('wfEHandAuto', function(){ if (!selIdxs().length) return; doEdit(selIdxs().length > 1 ? 'batch:hand0' : 'hand:0'); wfEditDraw() });
    on('wfEBox', function(){
      wf.editBoxMode = !wf.editBoxMode;
      wf.editBox = null;
      var bx = document.getElementById('wfEBox');
      if (bx){ bx.classList.toggle('on', wf.editBoxMode); bx.textContent = wf.editBoxMode ? '框选中…' : '框选'; }
      wfEditDraw();
    });
    on('wfEDurPlus', function(){ if (!selIdxs().length) return; doEdit(selIdxs().length > 1 ? 'batch:dur2' : 'dur:2'); wfEditDraw() });
    on('wfEDurMinus', function(){ if (!selIdxs().length) return; doEdit(selIdxs().length > 1 ? 'batch:durHalf' : 'dur:0.5'); wfEditDraw() });
    on('wfEDel', function(){ if (!selIdxs().length) return; doEdit('del'); setTimeout(function(){ if (wf.editOn) wfEditDraw() }, 20) });

    function pt(cv, ev){
      var r = cv.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    }
    function groupKeyOf(i){
      var n = state.notes[i]; if (!n) return '';
      if (n.trip) return 'trip|' + n.trip + '|' + (n.tb || 0) + '|' + (n.voice || 0);
      if (n.tupl) return 'tupl|' + n.tupl + '|' + (n.tb || 0) + '|' + (n.voice || 0);
      return '';
    }
    function clearGroupOf(i){
      var k = groupKeyOf(i); if (!k) return;
      for (var j = 0; j < state.notes.length; j++){
        if (groupKeyOf(j) === k){ delete state.notes[j].trip; delete state.notes[j].tupl; delete state.notes[j].tpos; delete state.notes[j].tb; }
      }
    }
    function beginHitDrag(hit, dr){
      var idx = hit.r.idx;
      var cur = selIdxs();
      if (cur.indexOf(idx) < 0 || cur.length <= 1){
        editSel = { idxs: [idx], v: 1, bar: Math.floor((state.notes[idx].start || 0) / barLenUnits()) };
      }
      editCur = idx;
      var sels = selIdxs();
      /* 拖起音时，三连音 / 五连音 / 七连音整组一起平移，避免组内成员散架 */
      if (hit.edge === 'start'){
        var chosen = {}; sels.forEach(function(i){ chosen[i] = 1 });
        sels.slice().forEach(function(i){
          var gk = groupKeyOf(i);
          if (!gk) return;
          state.notes.forEach(function(n2, j){ if (j !== i && groupKeyOf(j) === gk) chosen[j] = 1 });
        });
        var expanded = Object.keys(chosen).map(Number);
        if (expanded.length > sels.length){
          sels = expanded;
          editSel = { idxs: expanded, v: expanded.length, bar: Math.floor((state.notes[idx].start || 0) / barLenUnits()) };
        }
      }
      var orig = {};
      sels.forEach(function(i){ orig[i] = { start: state.notes[i].start, dur: state.notes[i].dur, tb: state.notes[i].tb } });
      dr.mode = hit.edge; dr.idx = idx; dr.orig = orig; dr.moved = false; dr.snapped = false;
      refreshEditor();
    }
    function openEditorForPointer(ev){
      var posX = Math.max(8, Math.min(window.innerWidth - 320, ev.clientX - 150));
      var posY = Math.max(8, Math.min(window.innerHeight - 420, ev.clientY + 18));
      try { showNoteEditor(posX, posY) } catch (e) {}
    }
    cv.addEventListener('wheel', function(ev){
      if (!wf.editOn) return;
      ev.preventDefault();
      var p = pt(cv, ev);
      if (ev.shiftKey){
        var ge = wfEditGeom(); if (!ge) return;
        var span = (ge.bot - ge.top) / ge.pps;
        wf.editT0 = wfEditClampT0(wf.editT0 + (ev.deltaY > 0 ? 0.2 : -0.2) * span);
        wfEditDraw();
      } else {
        wfEditZoom(Math.exp(-ev.deltaY * 0.0015), p.y);
      }
    }, { passive: false });
    cv.addEventListener('pointerdown', function(ev){
      if (!wf.editOn) return;
      if (ev.button != null && ev.button !== 0) return;
      try { cv.setPointerCapture(ev.pointerId) } catch (e) {}
      var p = pt(cv, ev);
      wf.editPts[ev.pointerId] = { x: p.x, y: p.y };
      var ids = Object.keys(wf.editPts);
      if (ids.length === 2){
        var a = wf.editPts[ids[0]], b = wf.editPts[ids[1]];
        wf.editPinch = { d: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), pps: wf.editPps, t0: wf.editT0, my: (a.y + b.y) / 2, cx: (a.x + b.x) / 2 };
        wf.editDrag = null;
        return;
      }
      if (ids.length > 2) return;
      var ge = wfEditGeom(); if (!ge) return;
      if (p.y < ge.top || p.y > ge.bot){ wf.editDrag = { mode: 'none' }; return }
      var hit = wfEditHit(p.x, p.y);
      if (hit){
        var idx = hit.r.idx;
        var nowMulti = ev.shiftKey || ev.ctrlKey || ev.metaKey;
        var cur = (editSel && editSel.idxs) ? editSel.idxs.slice() : [];
        if (nowMulti){
          var pos = cur.indexOf(idx);
          if (pos >= 0 && hit.edge === 'start' && !ev.altKey) cur.splice(pos, 1); else if (pos < 0) cur.push(idx);
          editSel = cur.length ? { idxs: cur, v: cur.length, bar: Math.floor((state.notes[idx].start || 0) / barLenUnits()) } : null;
          editCur = idx;
          wf.editDrag = { mode: 'select', idx: idx };
          refreshEditor(); wfEditDraw();
          return;
        }
        var drH = { mode: 'pending', idx: idx, x0: p.x, y0: p.y, downX: ev.clientX, downY: ev.clientY, hit: hit, timer: null };
        wf.editDrag = drH;
        if (ev.pointerType === 'touch' || ev.pointerType === 'pen'){
          /* 手机/触屏：先点选，长按 260ms 才进入拖动，避免和页面滚动/误触打架 */
          drH.timer = setTimeout(function(){
            if (wf.editDrag !== drH || !wf.editOn) return;
            drH.timer = null;
            beginHitDrag(hit, drH);
            wfEditDraw();
            try { if (navigator.vibrate) navigator.vibrate(8) } catch (e) {}
          }, 260);
          wfEditDraw();
        } else {
          beginHitDrag(hit, drH);
          wfEditDraw();
        }
        return;
      }
      var drE = { mode: wf.editBoxMode ? 'box' : 'empty', y0: p.y, x0: p.x, downX: ev.clientX, downY: ev.clientY };
      if (wf.editBoxMode) wf.editBox = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      wf.editDrag = drE;
      if (wf.editBoxMode) wfEditDraw();
    });
    cv.addEventListener('pointermove', function(ev){
      if (!wf.editOn) return;
      var p = pt(cv, ev);
      if (wf.editPts[ev.pointerId]) wf.editPts[ev.pointerId] = { x: p.x, y: p.y };
      if (wf.editPinch && Object.keys(wf.editPts).length >= 2){
        var ge0 = wfEditGeom(); if (!ge0) return;
        var ids = Object.keys(wf.editPts), a = wf.editPts[ids[0]], b = wf.editPts[ids[1]];
        var d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
        var np = Math.max(28, Math.min(340, wf.editPinch.pps * d / wf.editPinch.d));
        var beatMid = wf.editPinch.t0 + (ge0.bot - wf.editPinch.my) / wf.editPinch.pps;
        var cym = (a.y + b.y) / 2;
        wf.editPps = np;
        wf.editT0 = wfEditClampT0(beatMid - (ge0.bot - cym) / np);
        wfEditDraw();
        return;
      }
      var dr = wf.editDrag; if (!dr || dr.mode === 'none' || dr.mode === 'select') return;
      if (dr.mode === 'pending'){
        if (dr.timer && (Math.abs(p.x - dr.x0) > 8 || Math.abs(p.y - dr.y0) > 8)){
          clearTimeout(dr.timer); dr.timer = null;
          dr.mode = 'empty'; dr.y0 = p.y; dr.x0 = p.x; dr.downX = ev.clientX; dr.downY = ev.clientY;
        } else return;
      }
      var ge = wfEditGeom(); if (!ge) return;
      if (dr.mode === 'box'){
        wf.editBox = { x0: dr.x0, y0: dr.y0, x1: p.x, y1: p.y };
        wfEditDraw();
        return;
      }
      if (dr.mode === 'empty'){
        var dy = p.y - dr.y0;
        if (Math.abs(dy) > 6){
          /* 新方向：把画面往下拖 = 看更晚（上方）；t0 增大内容下移 */
          wf.editT0 = wfEditClampT0(wf.editT0 + dy / ge.pps);
          dr.y0 = p.y; wfEditDraw();
        }
        return;
      }
      var ddy = p.y - dr.y0;
      if (!dr.moved){
        if (Math.abs(ddy) < 3 && Math.abs(p.x - dr.x0) < 4) return;
        dr.moved = true;
        snapshot();
      }
      var gsubV = gsub();
      if (!dr.snapped){
        dr.snapped = true;
        if (dr.mode === 'dur') clearGroupOf(dr.idx);
      }
      /* 新方向：画布越往下时间越早，所以往下拖 / 往下拉 = 时间减少；往上拖 = 时间增加 */
      var deltaBeats = -ddy / ge.pps;
      var deltaUnits = Math.round(deltaBeats * gsubV);
      if (dr.mode === 'start'){
        for (var i in dr.orig){ var ns = Math.max(0, Math.round(dr.orig[i].start + deltaUnits)); var n = state.notes[i]; if (!n) continue; var diff = ns - dr.orig[i].start; n.start = ns; if (dr.orig[i].tb != null) n.tb = dr.orig[i].tb + diff; }
        dr.snapUnits = deltaUnits;
      } else if (dr.mode === 'dur'){
        var idx = dr.idx, nn = state.notes[idx]; if (!nn) return;
        var nd = Math.max(1, Math.round(dr.orig[idx].dur + deltaUnits));
        nn.dur = nd;  /* 断组处理已在第一次移动时 clearGroupOf 完成 */
      }
      wfEditDraw();
    });
    function endPointer(ev){
      if (!wf.editOn) return;
      var p = pt(cv, ev);
      delete wf.editPts[ev.pointerId];
      if (wf.editPinch){ if (Object.keys(wf.editPts).length < 2) wf.editPinch = null; return; }
      var dr = wf.editDrag; wf.editDrag = null; if (!dr) return;
      if (dr.timer){ clearTimeout(dr.timer); dr.timer = null; }
      if (dr.mode === 'none' || dr.mode === 'select') return;
      if (dr.mode === 'pending'){
        var hitP = dr.hit;
        if (hitP){
          editSel = { idxs: [hitP.r.idx], v: 1, bar: Math.floor((state.notes[hitP.r.idx].start || 0) / barLenUnits()) };
          editCur = hitP.r.idx;
          refreshEditor();
          openEditorForPointer(ev);
        }
        wfEditDraw();
        return;
      }
      if (dr.mode === 'box'){
        wf.editBox = null;
        var geB = wfEditGeom();
        if (geB){
          var x1 = Math.min(dr.x0, p.x), x2 = Math.max(dr.x0, p.x);
          var y1 = Math.max(geB.top, Math.min(dr.y0, p.y)), y2 = Math.min(geB.bot, Math.max(dr.y0, p.y));
          var picked = [];
          if (x2 - x1 > 3 && y2 - y1 > 3){
            var rrs = wfEditRects(geB);
            rrs.forEach(function(r){
              if (r.x + r.w >= x1 && r.x <= x2 && r.y + r.h >= y1 && r.y <= y2){
                if (picked.indexOf(r.idx) < 0) picked.push(r.idx);
              }
            });
          }
          if (picked.length){
            editSel = { idxs: picked, v: picked.length, bar: Math.floor((state.notes[picked[0]].start || 0) / barLenUnits()) };
            editCur = picked[0];
            try { toastEdit('框选到 ' + picked.length + ' 个音，可批量设右手 / 左手 / 自动分') } catch (e) {}
          } else {
            editSel = null; editCur = -1;
          }
          refreshEditor();
        }
        wfEditDraw();
        return;
      }
      if (dr.mode === 'empty'){
        var ge = wfEditGeom(); if (!ge) return;
        var mx = Math.abs(ev.clientX - dr.downX), mdy = Math.abs(ev.clientY - dr.downY);
        if (mx < 5 && mdy < 5){
          /* 点空白：清空选择 */
          editSel = null; editCur = -1; refreshEditor(); wfEditDraw();
        }
        return;
      }
      if (!dr.moved){
        /* 单点选中：打开屏幕钢琴改谱面板 */
        openEditorForPointer(ev);
        wfEditDraw();
        return;
      }
      var msgs = [];
      if (dr.mode === 'start') msgs.push('已移动起音到第 ' + (Math.floor(state.notes[dr.idx].start / barLenUnits()) + 1) + ' 小节');
      else msgs.push('已把时值改为 ' + durLabel(state.notes[dr.idx].dur));
      rebuildSoon('瀑布流改谱：' + msgs.join('，'), refreshEditor);
      scheduleDraftSave();
      setTimeout(function(){ if (wf.editOn) wfEditDraw() }, 30);
    }
    cv.addEventListener('pointerup', endPointer);
    cv.addEventListener('pointercancel', function(ev){
      delete wf.editPts[ev.pointerId];
      if (Object.keys(wf.editPts).length < 2) wf.editPinch = null;
      if (wf.editDrag && wf.editDrag.timer){ clearTimeout(wf.editDrag.timer); wf.editDrag.timer = null; }
      wf.editDrag = null; wf.editBox = null;
    });
    cv.addEventListener('dblclick', function(ev){
      if (!wf.editOn) return;
      ev.preventDefault();
      var ge = wfEditGeom(); if (!ge) return;
      var p = pt(cv, ev);
      if (p.y < ge.top || p.y > ge.bot) return;
      var m = wfEditKeyAt(p.x); if (m < 21 || m > 108) return;
      var beat = wf.editT0 + (ge.bot - p.y) / ge.pps;
      var gsubV = gsub();
      var st = Math.max(0, Math.round(beat * gsubV));
      if (state.notes.some(function(n){ return n.midi === m && n.start === st })){
        try { toastEdit('这个位置已经有 ' + noteName(m) + ' 了') } catch (e) {}
        return;
      }
      snapshot();
      var nn = { midi: m, start: st, dur: gsubV };
      state.notes.push(nn);
      editSel = { idxs: [state.notes.length - 1], v: 1, bar: Math.floor(st / barLenUnits()) };
      editCur = state.notes.length - 1;
      refreshEditor();
      rebuildSoon('瀑布流改谱：在第 ' + (Math.floor(st / barLenUnits()) + 1) + ' 小节插入 ' + noteName(m), refreshEditor);
      scheduleDraftSave();
      if (typeof playNoteSequence === 'function'){ try { playNoteSequence([m], 0.25) } catch (e2) {} }
      setTimeout(function(){ if (wf.editOn) wfEditDraw() }, 30);
    });
    /* 离开 / 切走页面时如果改谱模式还开着：停止改谱、不丢改动（改动已随每次拖动 / 双击写入 notes 并重排） */
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 70);
})();

function wfInit(){
  var on0 = true;
  try { on0 = localStorage.getItem('ps_wfOn') !== '0' } catch(e){}
  wfSetOn(on0, false);
  var chk = document.getElementById('wfChk');
  if (chk) chk.addEventListener('change', function(){ wfSetOn(chk.checked, true) });
  var rt = 0;
  /* v0.61.1：滚回视口时立刻失效可见性缓存，不等 200ms 节流窗口；滚动事件本身很轻（只写一个字段） */
  window.addEventListener('scroll', function(){
    if (wf.on && wf._visMs != null) wf._visMs = null;
  }, { passive: true });
  window.addEventListener('resize', function(){
    if (rt) clearTimeout(rt);
    rt = setTimeout(function(){
      wf.dirty = true;
      if (wf.on && !synth.playing) wfDrawIdle();
    }, 120);
  });
  /* 画布布局尺寸变化（容器从隐藏变可见 / 首次布局）→ 重量尺寸并重画空闲预览 */
  if (window.ResizeObserver){
    try {
      var ro = new ResizeObserver(function(){
        wf.dirty = true;
        if (wf.on && !synth.playing) wfDrawIdle();
      });
      ro.observe(document.getElementById('wfCv'));
    } catch(e){}
  }
  wf.dirty = true;
}

/* ---------- 8. 波形绘制 ---------- */
function drawWave(audioBuffer){
  var cv = document.getElementById('wave');
  var dpr = window.devicePixelRatio || 1;
  var w = cv.clientWidth || 900, h = 74;
  cv.width = w * dpr; cv.height = h * dpr;
  cv.style.display = 'block';
  var ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  var data = audioBuffer.getChannelData(0);
  var step = Math.ceil(data.length / w);
  var mid = h / 2;

  ctx.strokeStyle = 'rgba(111,227,196,.75)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (var x = 0; x < w; x++){
    var s = 0;
    for (var i = 0; i < step; i += 8) s = Math.max(s, Math.abs(data[x * step + i] || 0));
    var amp = Math.min(mid - 3, s * mid * 1.7);
    ctx.moveTo(x + 0.5, mid - amp);
    ctx.lineTo(x + 0.5, mid + amp);
  }
  ctx.stroke();
}

/* ---------- 9. 主流程 ---------- */
function setProgress(p, label){
  document.getElementById('prog').classList.add('on');
  var _bf = document.getElementById('barFill');
  if (_bf.style.background) _bf.style.background = '';   /* v0.24.2：清掉上一次「已取消」/报错留下的渐变 */
  _bf.style.width = Math.round(p * 100) + '%';
  document.getElementById('progLabel').textContent = label || '';
}
/* 转谱流水线：后端每进一个阶段就写一次 /api/progress，这里 450ms 轮询一次画出来 */
var PIPE = [
  {k:'upload',     t:'上传', w:0.04},
  {k:'decode',     t:'解码', w:0.09},
  {k:'separate',   t:'分离', w:0.34},
  {k:'transcribe', t:'识别', w:0.60},
  {k:'onset',      t:'对齐', w:0.68},
  {k:'beat',       t:'拍点', w:0.78},
  {k:'quantize',   t:'量化', w:0.86},
  {k:'theory',     t:'定调', w:0.90},
  {k:'layout',     t:'排版', w:0.95}
];
var pipeTimer = null;
var pipeBusy = false;      /* v0.65.0：上一次 /api/progress 还没回来就不再叠请求，避免死地址时越堆越卡 */
var pipeGen = 0;   /* v0.24.2：每次 startPipe/stopPipe +1；在途的 /api/progress 响应回来发现代数不对就丢弃（否则取消后还会把旧文案写回去） */
var pipeSeen = {}, pipeT0 = 0, pipeAudio = 0, pipeIdx = -1, pipeHold = false;
var pipeLastStage = '', pipeStageAt = 0, pipeWatchdogHits = 0, pipeNetFails = 0;
/* v0.80.0 资源护栏：转谱阶段超时看门狗（长时间无进展自动取消并释放槽位 / 内存） */
function _pipeStageLabel(st){
  for (var i = 0; i < PIPE.length; i++) if (PIPE[i].k === st) return PIPE[i].t;
  return st || '处理';
}
function _pipeStageLimit(st, audioSec){
  if (st === 'transcribe') return Math.max(240, (audioSec || 0) * 4.5 + 180);
  if (st === 'separate') return Math.max(180, (audioSec || 0) * 2 + 90);
  if (st === 'beat' || st === 'onset') return 240;
  if (st === 'upload' || st === 'decode') return 120;
  return 120;
}
function _pipeWatchdogCheck(job, st, audioSec){
  var now = Date.now();
  if (st && st !== pipeLastStage){ pipeLastStage = st; pipeStageAt = now; return false }
  if (!pipeStageAt){ pipeStageAt = now; return false }
  var lim = _pipeStageLimit(st, audioSec) * 1000;
  if (now - pipeStageAt <= lim) return false;
  pipeWatchdogHits++;
  var secs = Math.round((now - pipeStageAt) / 1000);
  var runningSame = !!(JOB.cur && String(JOB.cur.job || '') === String(job));
  if (runningSame){
    cancelActiveJob('任务在「' + _pipeStageLabel(st) + '」阶段 ' + secs + ' 秒没有进展，已自动取消并释放资源（可重新选文件再试）');
  } else {
    try { postCancel(job, 0) } catch (e) {}
    stopPipe();
  }
  return true;
}


var FIX_COST = 12, TAIL_COST2 = 10;   /* 固定开销：模型加载与调度；收尾：拍点/定调/排版 */
function pipeRate(){
  try {
    var v = parseFloat(localStorage.getItem('ps_rate'));
    if (v > 0.2 && v < 4) return v;
  } catch (e) {}
  return 1.0;                                        /* 默认 1 秒音频约 1 秒识别（含折算开销） */
}
function pipeRateSave(v){
  if (!(v > 0.2 && v < 4)) return;
  try { localStorage.setItem('ps_rate', String(Math.round(v * 1000) / 1000)) } catch (e) {}
}
function fmtSec(s){
  s = Math.max(0, Math.round(s));
  var m = Math.floor(s / 60), r = s % 60;
  return m ? m + ':' + (r < 10 ? '0' : '') + r : s + 's';
}
/* 剩余时间：识别阶段按 “加载 + 音频时长 × 实测倍率 + 收尾” 推，其余阶段按收尾量推 */
function pipeEta(){
  if (pipeSeen.transcribe == null) return null;
  var now = (Date.now() - pipeT0) / 1000;
  var audio = pipeAudio || 0;
  var end = pipeSeen.transcribe + FIX_COST + audio * pipeRate() + TAIL_COST2;
  return end - now;
}

function drawPipe(stage, label, extra, elapsed){
  var box = document.getElementById('pipe');
  if (!box) return;
  var wrap = document.getElementById('prog');
  if (wrap) wrap.classList.add('on');            /* 关键：进度区默认 display:none，得先亮出来 */
  var lg = document.getElementById('pipeLegend');
  if (lg) lg.classList.add('on');
  var idx = -1, i;
  for (i = 0; i < PIPE.length; i++) if (PIPE[i].k === stage) idx = i;
  if (stage === 'done') idx = PIPE.length;
  if (idx >= 0){
    if (idx < pipeIdx) idx = pipeIdx; else pipeIdx = idx;   /* 阶段只前进 */
  }
  var html = [];
  for (i = 0; i < PIPE.length; i++){
    var cls = i < idx ? 'done' : (i === idx ? 'cur' : '');
    html.push('<span class="' + cls + '">' + PIPE[i].t + '</span>');
  }
  box.innerHTML = html.join('');
  if (idx >= 0 && idx < PIPE.length){
    document.getElementById('barFill').style.width = Math.round(PIPE[idx].w * 100) + '%';
    var txt = label || (PIPE[idx].t + '…');
    if (elapsed) txt += ' · 已用 ' + fmtSec(elapsed);
    var eta = pipeEta();
    if (eta != null && eta > 1) txt += ' · 预计还需 ' + fmtSec(eta);
    if (extra && extra.notes) txt += ' · 已得 ' + extra.notes + ' 个音';
    if (extra && extra.bpm) txt += ' · ' + extra.bpm + ' BPM';
    if (extra && extra.audioSec) txt += ' · 音频 ' + extra.audioSec + 's';
    document.getElementById('progLabel').textContent = txt;
  }
}

function stopPipe(){
  pipeGen++;
  pipeBusy = false;
  if (pipeTimer){ clearInterval(pipeTimer); pipeTimer = null }
}

function startPipe(job){
  stopPipe();
  var myGen = pipeGen;
  pipeSeen = {}; pipeT0 = Date.now(); pipeAudio = 0; pipeIdx = -1; pipeHold = false;
  pipeLastStage = ''; pipeStageAt = Date.now(); pipeNetFails = 0;
  drawPipe('upload', '上传音频…', null, 0);
  var wrap = document.getElementById('prog');
  if (wrap && wrap.scrollIntoView) wrap.scrollIntoView({block: 'center', behavior: _scrollBehavior()});
  pipeTimer = setInterval(function(){
    if (pipeBusy) return;
    pipeBusy = true;
    apiFetch('api/progress?job=' + encodeURIComponent(job), null, 2200)
      .then(function(r){ return r.json() })
      .then(function(d){
        pipeBusy = false;
        pipeNetFails = 0;
        if (myGen !== pipeGen) return;      /* 已 stopPipe / 已开新任务：在途响应作废 */
        if (!d || !d.stage || pipeHold || d.cancelled) return;
        if (d.extra && d.extra.audioSec) pipeAudio = d.extra.audioSec;
        if (_pipeWatchdogCheck(job, d.stage, pipeAudio)) return;
        if (pipeSeen[d.stage] == null) pipeSeen[d.stage] = (Date.now() - pipeT0) / 1000;
        /* 识别阶段一结束就用地道实测时间校准倍率，下次开跑更准 */
        if (d.stage === 'onset' && pipeSeen.transcribe != null && pipeAudio > 3){
          var spent = pipeSeen.onset - pipeSeen.transcribe - FIX_COST;
          if (spent > 0) pipeRateSave(spent / pipeAudio);
        }
        drawPipe(d.stage, d.label, d.extra, d.elapsed);
      }).catch(function(){
        pipeBusy = false;
        if (myGen !== pipeGen) return;
        pipeNetFails++;
        /* 断网/切后台短暂失联：不立刻放弃任务，继续轮询恢复；超过约 12 秒失败给可见提示 */
        if (pipeNetFails >= 12){
          if (pipeNetFails === 12 || pipeNetFails % 20 === 0){
            try {
              var pr = document.getElementById('progTxt') || document.querySelector('#prog .pstage');
              if (pr) pr.textContent = '网络连接中断，正在重试（任务仍在电脑端运行，恢复后自动继续）';
            } catch (e0) {}
          }
        }
      });
  }, 450);
}

/* 用 XHR 而不是 fetch：只有它能拿到上传进度 */
function postForm(url, fd, onUp, ctl){
  return new Promise(function(resolve, reject){
    var xhr = new XMLHttpRequest();
    if (ctl) ctl.xhr = xhr;
    xhr.open('POST', url);
    try { if (API_TOKEN) xhr.setRequestHeader('X-PS-Token', API_TOKEN); } catch (e) {}
    xhr.upload.onprogress = function(e){
      if (onUp && e.lengthComputable && e.total) onUp(e.loaded / e.total);
    };
    xhr.onload = function(){
      if (ctl) ctl.xhr = null;
      var body = null;
      try { body = JSON.parse(xhr.responseText) } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
      var detail = (body && body.detail) ? body.detail : '';
      reject(new Error('后端返回 ' + xhr.status + (detail ? '：' + detail : '')));
    };
    xhr.onerror = function(){ if (ctl) ctl.xhr = null; reject(new Error('连不上电脑后端（' + (API_BASE || location.origin) + '）：请确认电脑端谱刻正在运行、手机与电脑在同一 Wi-Fi，或在「连接电脑」里检查地址')) };
    /* v0.24.2：取消 / 拖新文件时 abort() 走的是 onabort（不是 onerror） */
    xhr.onabort = function(){
      if (ctl) ctl.xhr = null;
      var e = new Error('已取消'); e.cancelled = true; reject(e);
    };
    xhr.send(fd);
  });
}

/* ---------- v0.24.2：取消当前转谱任务 ----------
   以前点错了音频没法中途取消，只能干等它转完；而后端同一时刻只跑一个重任务，
   再拖正确的音频进来会撞 409、在前端排队等上一份跑完。
   现在 JOB.cur 记着当前任务；点「取消」或拖入新文件都会先把它作废并把 job 报给
   后端 /api/cancel（后端在阶段之间 + Transkun 每段推理前看标记就停，信号量立即
   释放），下一份马上开跑。JOB.seq 每开始 / 取消一次 +1，在途的旧流程看到序号变了
   就自己安静退出，不会来抢进度条。 */
var JOB = { seq: 0, cur: null, queue: [], running: null, qseq: 0 };
/* v0.76.0：刷新页面 / 重开 APP 时后端转谱任务还在跑，接回它的进度与取消。 */
var RESTORED = { job: '', timer: 0 };

function showCancelBtn(on){
  var b = document.getElementById('btnCancelJob');
  if (b) b.classList.toggle('on', !!on);
}

/* v0.40.1：取消补发 —— 点取消的那一刻任务可能还在上传 / 请求体还没进到后端，
   第一次 /api/cancel 可能 hit=false（后端记成「待登记取消」）。补发几次直到命中，
   保证用户点过取消之后后台一定停，而不是悄悄继续跑完整首。 */
function postCancel(job, tries){
  tries = tries || 0;
  try {
    apiFetch('api/cancel?job=' + encodeURIComponent(job), { method: 'POST', keepalive: true }, 2200)
      .then(function(r){ return r.json() })
      .then(function(d){
        if (d && d.hit) return;
        if (tries < 8) setTimeout(function(){ postCancel(job, tries + 1) }, 300);
      }).catch(function(){
        if (tries < 3) setTimeout(function(){ postCancel(job, tries + 1) }, 400);
      });
  } catch (e) {}
}

function cancelActiveJob(msg){
  JOB.seq++;
  var c = JOB.cur;
  JOB.cur = null;
  var cancelledQueued = false;
  if (c){
    c.ctl.cancelled = true;
    if (c.restored) _stopRestoredWatch();
    if (c.ctl.xhr){ try{ c.ctl.xhr.abort() }catch(e){} c.ctl.xhr = null; }
    if (c.abort){ try{ c.abort() }catch(e){} }
    if (c.item && c.item.status === 'running'){
      c.item.status = 'cancelled';
      cancelledQueued = true;
    }
    /* v0.68.0：本地识别任务没有后端作业号，不需要也不应该去 POST /api/cancel */
    if (!c.job || String(c.job).indexOf('local') !== 0) postCancel(c.job);
  }
  /* v0.75.0：关键修复 —— 取消后立刻释放队列锁。旧逻辑只把 item.status 改成 cancelled，
     renderQueue 因此不再显示「正在转谱」，但 JOB.running 仍指向它，pumpQueue 以为还有任务
     在跑，之后所有新文件都被静默挡住（重启页面/APP 前一直无法转谱）。
     旧流程的 finally 会检查 JOB.running === next，不会误清新任务。 */
  if (JOB.running && (cancelledQueued || !c || JOB.running.status !== 'running')){
    if (JOB.running.status === 'running') JOB.running.status = 'cancelled';
    JOB.running = null;
    cancelledQueued = true;   /* 即便 JOB.cur 已丢，也要放行队列 / 让下一份能开始 */
  }
  stopPipe();
  showCancelBtn(false);
  if (typeof renderQueue === 'function') renderQueue();
  if (cancelledQueued) setTimeout(function(){ try { pumpQueue() } catch (e) {} }, 0);
  if (c && msg !== false){
    var mySeq = JOB.seq;
    setProgress(0, msg || '已取消 · 可以重新选文件了');
    var bf = document.getElementById('barFill');
    if (bf) bf.style.background = 'linear-gradient(90deg,#9AA7B8,#C9D3E0)';
    setTimeout(function(){
      if (JOB.seq !== mySeq) return;      /* 期间已开了新任务：别把新任务的进度区收掉 */
      if (bf) bf.style.background = '';
      var pg = document.getElementById('prog');
      if (pg) pg.classList.remove('on');
      if (bf) bf.style.width = '0%';
    }, 1600);
  }
  return !!c;
}

/* ---------- v0.76.0：刷新页面后接回后端正在跑的转谱任务 ----------
   以前刷新后新页面只看到 /api/health 的 busy / 409，却既没有任务行也没有进度，
   取消按钮也不认识刷新前的 job id，旧任务只能干等跑完。现在刷新 / 重连后拉
   /api/health 的 activeJobList，把仍在跑的任务放回队列和进度条，停止按钮能
   直接取消原 job；跑完会自动刷新曲谱库并打开新谱面。 */
function _stopRestoredWatch(){
  if (RESTORED.timer){ clearInterval(RESTORED.timer); RESTORED.timer = 0; }
  RESTORED.job = '';
}

function _restoredEnd(wasCancelled, scoreId, msg){
  var item = JOB.running;
  if (item && item.restored){
    item.status = wasCancelled ? 'cancelled' : 'done';
    JOB.running = null;
  }
  if (JOB.cur && JOB.cur.restored) JOB.cur = null;
  _stopRestoredWatch();
  showCancelBtn(false);
  stopPipe();
  renderQueue();
  if (!wasCancelled) hideProgress();
  try { if (typeof loadHist === 'function') loadHist(); } catch (e) {}
  if (!wasCancelled && scoreId){
    try { if (typeof toastEdit === 'function') toastEdit(msg || '刷新前的转谱已完成，正在打开谱面'); } catch (e) {}
    setTimeout(function(){ try { openHistScore(scoreId) } catch (e) {} }, 80);
  } else if (!wasCancelled && msg){
    try { if (typeof toastEdit === 'function') toastEdit(msg); } catch (e) {}
  }
  setTimeout(function(){ try { pumpQueue() } catch (e) {} }, 100);
}

function _watchRestoredJob(jobId, item){
  _stopRestoredWatch();
  RESTORED.job = jobId;
  function curOk(){
    return !!(JOB.cur && JOB.cur.job === jobId && JOB.cur.restored && JOB.running === item);
  }
  function tick(){
    if (!curOk()){ _stopRestoredWatch(); return; }
    apiFetch('api/progress?job=' + encodeURIComponent(jobId), { cache: 'no-store' }, 2200)
      .then(function(r){ return r.json() })
      .then(function(d){
        if (!curOk()){ _stopRestoredWatch(); return; }
        if (!d || !d.ok) return;
        if (d.cancelled){ _restoredEnd(true, '', ''); return; }
        var sid = (d.extra && d.extra.scoreId) || '';
        if (d.stage === 'done'){
          _restoredEnd(false, sid, sid ? '刷新前的转谱已完成，已打开谱面' : '刷新前的转谱已完成');
          return;
        }
        if (d.active === false){
          _restoredEnd(false, '', '刷新前的转谱任务已结束');
        }
      }).catch(function(){});
  }
  tick();
  RESTORED.timer = setInterval(tick, 1200);
}

function checkRestoreJobs(){
  if (BACKEND_OK !== true) return;
  if (RESTORED.timer || (JOB.cur && JOB.cur.restored)) return;
  if (JOB.cur) return;
  if (JOB.running && JOB.running.status === 'running') return;
  apiFetch('api/health', { cache: 'no-store' }, 2500)
    .then(function(r){ return r.json() })
    .then(function(h){
      if (!h || !h.ok) return;
      _LAST_HEALTH = h;
      if (RESTORED.timer || JOB.cur || (JOB.running && JOB.running.status === 'running')) return;
      var jobs = (h.activeJobList || []).filter(function(x){
        return x && x.id && String(x.id).indexOf('anon:') !== 0 &&
               (x.kind === 'transcribe' || x.kind === 'from-url');
      });
      if (!jobs.length) return;
      var aj = jobs[0];
      var item = {
        id: 'restore_' + aj.id,
        name: '刷新前的转谱任务',
        status: 'running',
        restored: true
      };
      JOB.seq++;
      JOB.running = item;
      JOB.cur = { job: aj.id, ctl: { cancelled: false }, item: item, restored: true };
      showCancelBtn(true);
      renderQueue();
      startPipe(aj.id);
      _watchRestoredJob(aj.id, item);
    }).catch(function(){});
}

function hideProgress(){
  setTimeout(function(){
    document.getElementById('prog').classList.remove('on');
    document.getElementById('barFill').style.width = '0%';
  }, 600);
}

/* ---------- 8.9 v0.68.2 前端 MusicXML 生成器（离线 / MIDI 也能看专业谱面） ----------
   以前只有后端 /api/transcribe、/api/rebuild 会带 MusicXML，手机离线本地识别和 MIDI
   切到「专业谱面」永远是空的。这里按量化后的 {start,dur,midi} 直接生成 Verovio 可排的
   钢琴大谱表 MusicXML：divisions 取每拍格数（4/8/12），1 格 = 1 tick，左右手用
   splitHands 同一套判据分到双谱表；跨小节、跨音符起点的持续音用延音线拆开，时间轴严格等于网格。 */
var _XML_TYPE = {
  4: { 1: ['16th', 0, 0], 2: ['eighth', 0, 0], 3: ['eighth', 1, 0], 4: ['quarter', 0, 0],
       6: ['quarter', 1, 0], 8: ['half', 0, 0], 12: ['half', 1, 0], 16: ['whole', 0, 0] },
  8: { 1: ['32nd', 0, 0], 2: ['16th', 0, 0], 3: ['16th', 1, 0], 4: ['eighth', 0, 0],
       6: ['eighth', 1, 0], 8: ['quarter', 0, 0], 12: ['quarter', 1, 0], 16: ['half', 0, 0],
       24: ['half', 1, 0], 32: ['whole', 0, 0] },
  12: { 1: ['32nd', 0, 3], 2: ['16th', 0, 3], 3: ['16th', 0, 0], 4: ['eighth', 0, 3],
        6: ['eighth', 0, 0], 8: ['quarter', 0, 3], 9: ['eighth', 1, 0], 12: ['quarter', 0, 0],
        16: ['half', 0, 3], 18: ['quarter', 1, 0], 24: ['half', 0, 0], 32: ['whole', 0, 3],
        36: ['half', 1, 0], 48: ['whole', 0, 0] }
};
var _XML_COINS = {
  4: [16, 12, 8, 6, 4, 3, 2, 1],
  8: [32, 24, 16, 12, 8, 6, 4, 3, 2, 1],
  12: [48, 36, 32, 24, 18, 16, 12, 9, 8, 6, 4, 3, 2, 1]
};
function _xmlEsc(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function _xmlSpell(midi, flat){
  var pc = ((midi % 12) + 12) % 12;
  var SH = [['C',0],['C',1],['D',0],['D',1],['E',0],['F',0],['F',1],['G',0],['G',1],['A',0],['A',1],['B',0]];
  var FL = [['C',0],['D',-1],['D',0],['E',-1],['E',0],['F',0],['G',-1],['G',0],['A',-1],['A',0],['B',-1],['B',0]];
  var v = (flat ? FL : SH)[pc];
  return { step: v[0], alter: v[1], octave: Math.floor((midi - v[1]) / 12) - 1 };
}
function _xmlDecomp(ticks, sub){
  ticks = Math.max(0, Math.round(ticks));
  if (!ticks) return [];
  var map = _XML_TYPE[sub] || _XML_TYPE[4], coins = _XML_COINS[sub] || _XML_COINS[4];
  if (map[ticks]) return [ticks];
  var INF = 1e9, dp = new Array(ticks + 1), back = new Array(ticks + 1);
  for (var i = 0; i <= ticks; i++){ dp[i] = INF; back[i] = 0; }
  dp[0] = 0;
  for (var t = 1; t <= ticks; t++){
    for (var c = 0; c < coins.length; c++){
      var v = coins[c];
      if (v <= t && dp[t - v] + 1 < dp[t]){ dp[t] = dp[t - v] + 1; back[t] = v; }
    }
  }
  var out = [], x = ticks, guard = 0;
  while (x > 0 && guard++ < 10000){
    var b = back[x];
    if (!b){ out.push(x); break; }
    out.push(b); x -= b;
  }
  return out;
}
function _xmlNoteXml(p, dur, voice, staff, tieStop, tieStart, first){
  var sp = _xmlSpell(p.midi, p.flat);
  var info = (_XML_TYPE[p.sub] || _XML_TYPE[4])[dur] || ['quarter', 0, 0];
  var s = '<note>' + (first ? '' : '<chord/>') + '<pitch><step>' + sp.step + '</step>' +
          (sp.alter ? '<alter>' + sp.alter + '</alter>' : '') +
          '<octave>' + sp.octave + '</octave></pitch><duration>' + dur + '</duration>';
  if (tieStop) s += '<tie type="stop"/>';
  if (tieStart) s += '<tie type="start"/>';
  s += '<voice>' + voice + '</voice><type>' + info[0] + '</type>';
  for (var d = 0; d < info[1]; d++) s += '<dot/>';
  if (info[2] === 3) s += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  s += '<staff>' + staff + '</staff>';
  if (tieStop || tieStart){
    s += '<notations>';
    if (tieStop) s += '<tied type="stop"/>';
    if (tieStart) s += '<tied type="start"/>';
    s += '</notations>';
  }
  s += '</note>';
  return s;
}
function _xmlRestXml(dur, voice, staff, wholeBar){
  var map = _XML_TYPE[4];
  if (wholeBar){
    return '<note><rest measure="yes"/><duration>' + dur + '</duration><voice>' + voice + '</voice><staff>' + staff + '</staff></note>';
  }
  var info = (_XML_TYPE[voice._sub] || _XML_TYPE[4])[dur] || ['quarter', 0, 0];
  var s = '<note><rest/><duration>' + dur + '</duration><voice>' + voice + '</voice><type>' + info[0] + '</type>';
  for (var d = 0; d < info[1]; d++) s += '<dot/>';
  if (info[2] === 3) s += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  s += '<staff>' + staff + '</staff></note>';
  return s;
}
function _xmlStaffMeasure(ns, b0, b1, barLen){
  var clipped = [];
  for (var i = 0; i < ns.length; i++){
    var n = ns[i];
    if (n.end <= b0 || n.start >= b1) continue;
    var a = Math.max(n.start, b0), b = Math.min(n.end, b1);
    if (b > a) clipped.push({ ns: a, ne: b, midi: n.midi, fromPrev: n.start < b0, toNext: n.end > b1 });
  }
  if (!clipped.length) return [{ rest: true, dur: barLen, wholeBar: true }];
  var bounds = [b0, b1];
  for (var c = 0; c < clipped.length; c++){ bounds.push(clipped[c].ns, clipped[c].ne); }
  bounds.sort(function(x, y){ return x - y });
  var uniq = [];
  for (var q = 0; q < bounds.length; q++){
    if (!uniq.length || Math.abs(uniq[uniq.length - 1] - bounds[q]) > 1e-6) uniq.push(bounds[q]);
  }
  var evs = [];
  for (var z = 0; z + 1 < uniq.length; z++){
    var x = uniq[z], y = uniq[z + 1];
    if (y - x <= 1e-6) continue;
    var active = {};
    for (var k = 0; k < clipped.length; k++){
      var cc = clipped[k];
      if (cc.ns <= x + 1e-6 && cc.ne > x + 1e-6){
        var m = cc.midi;
        if (!active[m]) active[m] = { midi: m, tieStop: (cc.ns < x - 1e-6) || (x === b0 && cc.fromPrev),
                                      tieStart: (cc.ne > y + 1e-6) || (y === b1 && cc.toNext) };
        else {
          active[m].tieStart = active[m].tieStart || (cc.ne > y + 1e-6) || (y === b1 && cc.toNext);
        }
      }
    }
    var pitches = [];
    Object.keys(active).forEach(function(key){ pitches.push(active[key]); });
    pitches.sort(function(a, b){ return a.midi - b.midi });
    evs.push({ rest: !pitches.length, dur: y - x, pitches: pitches });
  }
  return evs;
}
function _xmlMeasureBody(evs, sub, voice, staff, barLen, flat){
  var out = [], vObj = { _sub: sub };
  for (var i = 0; i < evs.length; i++){
    var ev = evs[i], dur = Math.max(1, Math.round(ev.dur));
    var chunks = _xmlDecomp(dur, sub);
    if (ev.rest){
      if (chunks.length === 1 && chunks[0] === barLen && ev.wholeBar !== false){
        out.push('<note><rest measure="yes"/><duration>' + barLen + '</duration><voice>' + voice + '</voice><staff>' + staff + '</staff></note>');
      } else {
        for (var r = 0; r < chunks.length; r++){
          var rc = chunks[r], rinfo = (_XML_TYPE[sub] || _XML_TYPE[4])[rc] || ['quarter', 0, 0];
          var rs = '<note><rest/><duration>' + rc + '</duration><voice>' + voice + '</voice><type>' + rinfo[0] + '</type>';
          for (var rd = 0; rd < rinfo[1]; rd++) rs += '<dot/>';
          if (rinfo[2] === 3) rs += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
          rs += '<staff>' + staff + '</staff></note>';
          out.push(rs);
        }
      }
    } else {
      for (var ci = 0; ci < chunks.length; ci++){
        var ck = chunks[ci];
        for (var pi = 0; pi < ev.pitches.length; pi++){
          var p = ev.pitches[pi];
          var tStop = p.tieStop || ci > 0;
          var tStart = p.tieStart || ci < chunks.length - 1;
          out.push(_xmlNoteXml({ midi: p.midi, flat: flat, sub: sub }, ck, voice, staff, tStop, tStart, pi === 0));
        }
      }
    }
  }
  return out.join('');
}
function buildMusicXml(notes, opt){
  opt = opt || {};
  var arr = notes || [];
  if (!arr.length) return '';
  var sub = parseInt(opt.gsub || 4, 10) || 4;
  if (!_XML_TYPE[sub]) sub = 4;
  var ts = opt.timeSig || { beats: 4, unit: 4 };
  var beats = Math.max(1, parseInt(ts.beats, 10) || 4);
  var unit = parseInt(ts.unit, 10) === 8 ? 8 : 4;
  var barLen = Math.max(1, Math.round(parseInt(opt.barLen, 10) || (beats * 4 / unit * sub)));
  var bpm = Math.max(20, Math.round(opt.bpm || 100));
  var fifths = (typeof opt.fifths === 'number' && opt.fifths >= -7 && opt.fifths <= 7) ? opt.fifths : 0;
  var flat = !!opt.keyFlat || fifths < 0;
  var hs;
  try { hs = splitHands(arr, opt.handSpan || 12); }
  catch (e) { hs = arr.map(function(n){ return n.midi >= 60 ? 1 : 2 }); }
  var mode = opt.hand || 'both';
  var right = [], left = [], maxEnd = barLen;
  for (var i = 0; i < arr.length; i++){
    var n = arr[i], st = Math.max(0, n.start), en = Math.max(st + 1, n.start + n.dur);
    var h = hs[i] || 1;
    if (mode === 'right' && h !== 1) continue;
    if (mode === 'left' && h !== 2) continue;
    var obj = { start: st, end: en, midi: Math.round(n.midi) };
    if (h === 1) right.push(obj); else left.push(obj);
    if (en > maxEnd) maxEnd = en;
  }
  var bars = Math.max(1, Math.ceil(maxEnd / barLen));
  var xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n' +
    '<score-partwise version="4.0">' +
    '<work><work-title>' + _xmlEsc(opt.title || '未命名') + '</work-title></work>' +
    '<identification><encoding><software>谱刻 PICKSCORE</software></encoding></identification>' +
    '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>' +
    '<part id="P1">';
  for (var b = 0; b < bars; b++){
    var b0 = b * barLen, b1 = b0 + barLen;
    xml += '<measure number="' + (b + 1) + '">';
    if (b === 0){
      xml += '<attributes><divisions>' + sub + '</divisions><key><fifths>' + fifths + '</fifths></key>' +
        '<time><beats>' + beats + '</beats><beat-type>' + unit + '</beat-type></time><staves>2</staves>' +
        '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>' +
        '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>' + bpm +
        '</per-minute></metronome></direction-type><sound tempo="' + bpm + '"/></direction>';
    }
    var evR = _xmlStaffMeasure(right, b0, b1, barLen);
    var evL = _xmlStaffMeasure(left, b0, b1, barLen);
    xml += _xmlMeasureBody(evR, sub, 1, 1, barLen, flat);
    xml += '<backup><duration>' + barLen + '</duration></backup>';
    xml += _xmlMeasureBody(evL, sub, 2, 2, barLen, flat);
    if (b === bars - 1) xml += '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
    xml += '</measure>';
  }
  xml += '</part></score-partwise>';
  return xml;
}

/* v0.73.0：按当前 state 生成离线专业谱面 MusicXML。
   手机离线版从曲谱库打开旧条目时，条目里没有存 musicxml（以前直接置 null，专业谱面就空了），
   统一走这里按 notes + 当前调号 / 拍号 / 网格 / 左右手 / 手型跨度重建。 */
function localMusicXmlForState(handOverride){
  if (!state.notes || !state.notes.length) return '';
  var gs = state.gridSubdiv || 4;
  var ts = state.timeSig || { beats: 4, unit: 4 };
  var bl = Math.max(4, Math.round((ts.beats || 4) * 4 / (ts.unit || 4) * gs));
  var hand = handOverride || state.handMode || 'both';
  try {
    return buildMusicXml(state.notes, {
      title: state.title || '未命名', bpm: state.bpm || 100, timeSig: ts, gsub: gs, barLen: bl,
      fifths: state.keyFifths || 0,
      keyFlat: (typeof state.keyFifths === 'number') ? (state.keyFifths < 0) : !!state.keyFlat,
      hand: hand, handSpan: state.handSpan || 12
    });
  } catch (e) {
    console.warn('[谱刻] 本地 MusicXML 生成失败：', e);
    return '';
  }
}

/* 离线 / 手机端没有后端时，左右手切换或手型跨度调整也走本地重排：
   重新生成 ABC + 简谱 + MusicXML，不再只能提示“需要电脑后端”。 */
function _rebuildLocalScore(){
  var notes = state.notes;
  if (!notes || !notes.length) return false;
  var gs = state.gridSubdiv || 4;
  var ts = state.timeSig || { beats: 4, unit: 4 };
  var bl = Math.max(4, Math.round(ts.beats * 4 / ts.unit * gs));
  var abc = buildAbc(notes, {
    title: state.title, keyName: state.keyName, keySig: state.keySig || {},
    keyFlat: state.keyFlat || null, bpm: state.bpm || 100, barLen: bl,
    timeSig: ts, gsub: gs, tempoMarks: state.tempoMarks || null
  });
  state.abc = abc;
  state.jianpuSvg = null;
  state.musicxml = localMusicXmlForState();
  renderScore(abc);
  renderJianpuView();
  if (state.view === 'pro') renderPro();
  return true;
}

function finish(notes, opt){
  opt = opt || {};
  if (!notes.length) throw new Error('没有识别出音符');
  stopAudio();            /* v0.24.0：换谱即停播（拖进新 MIDI 时旧曲还在放） */
  scoreGen++;

  // 拍号：MIDI 文件自带就照抄，没有才退回 4/4。
  // 以前这里完全不看拍号，state.timeSig 一直是默认的 4/4，
  // 结果 3/4 圆舞曲、6/8 复拍子的小节线全部错位。
  // 网格：MIDI 里没有三连音时按十六分（4 格/拍），有就换成 12 格/拍，
  // 这样十六分（3 格）和三连音（4 格）能同时表达。
  state.gridSubdiv = opt.gsub || 4;
  state.timeSig = opt.timeSig || { beats: 4, unit: 4 };
  var barLen = Math.max(4, Math.round(state.timeSig.beats * 4 / state.timeSig.unit * state.gridSubdiv));

  var maxEnd = 0;
  notes.forEach(function(n){ maxEnd = Math.max(maxEnd, n.start + n.dur) });

  var root = detectKey(notes);
  var ks = KEY_SIGS[root] || KEY_SIGS[0];
  // MIDI 自带调号就优先用它（文件里的调号是作者的意图，统计推断只是兜底）。
  // fifths 可以为负（降号调），KEY_BY_FIFTHS 已经把 -7..+7 映射成调名。
  if (opt.keySig && typeof opt.keySig.fifths === 'number' &&
      opt.keySig.fifths >= -7 && opt.keySig.fifths <= 7){
    var pcFromFifths = ((opt.keySig.fifths * 7) % 12 + 12) % 12;
    if (KEY_SIGS[pcFromFifths]) ks = KEY_SIGS[pcFromFifths];
  }
  var sig = {}, flatSig = null;
  ks.sharps.forEach(function(l){ sig[l] = 1 });
  if (ks.flats.length){
    flatSig = {};
    ks.flats.forEach(function(l){ flatSig[l] = 1 });
  }

  var abc = buildAbc(notes, {
    title: opt.title || '未命名',
    keyName: ks.name,
    keySig: sig,
    keyFlat: flatSig,
    bpm: opt.bpm || 100,
    barLen: barLen,
    timeSig: state.timeSig,
    gsub: state.gridSubdiv,
    tempoMarks: state.tempoMarks || null
  });

  state.notes = notes;
  markTriplets(notes, state.gridSubdiv);    // 三连音补 trip/tpos/tb：改谱走 /api/rebuild 时要靠它
  markTuplets(notes, state.gridSubdiv);     // 五连音 / 七连音补 tupl/tpos/tb
  state.abc = abc;
  state.title = opt.title || '未命名';
  state.bpm = opt.bpm || 100;
  state.tempos = null;
  state.gridTimes = null;
  // 本地/MIDI 结果没有速度曲线，就必须把上一次转录留下的 rit./accel. 一起清掉，
  // 否则换歌后旧曲的记号会标到新谱上（tempos 清了它却留着，是个漏项）
  state.tempoMarks = null;
  state.keyName = ks.name;
  state.keySig = sig;
  state.keyFlat = flatSig;
  // 改谱走 /api/rebuild 时要用 keyFifths 还原调号，这里不补就一直传 0，
  // 于是 MIDI 自带调号的曲子，改一个音符后调号会掉（降号调同样要传负值）。
  state.keyFifths = (opt.keySig && typeof opt.keySig.fifths === 'number' &&
                     opt.keySig.fifths >= -7 && opt.keySig.fifths <= 7)
                    ? opt.keySig.fifths : ks.fifths;
  state.duration = maxEnd;
  updateTrShow();

  document.getElementById('resTitle').textContent = state.title;
  document.getElementById('mNotes').textContent = notes.length;
  document.getElementById('mKey').textContent = ks.name + ' 大调';
  document.getElementById('mBpm').textContent = state.bpm;
  var sec = maxEnd * (60 / state.bpm) / gsub();
  document.getElementById('mDur').textContent = sec.toFixed(1) + ' 秒';
  document.getElementById('mEngine').textContent = opt.engine || '本地识别';
  document.getElementById('mCost').textContent = '—';
  state.jianpuSvg = null;                       // 本地结果用简易简谱渲染
  state.lyrics = '';                            // v0.39.0：本地 / MIDI 结果不带上一首的歌词与曲式记号
  state.marks = null;
  state.scoreId = '';                           // 本地识别不进曲谱库，清掉上一首的 id
  state.shareToken = '';                         // v0.35.0：换成本地谱，上一首的分享 token 作废
  // 本地/MIDI 结果也要能看「专业谱面」：前端直接按量化网格生成 MusicXML（v0.68.2），
  // 不再等后端 /api/rebuild；后端在线时随后返回的更完整 MusicXML 仍会覆盖它。
  try {
    state.musicxml = buildMusicXml(state.notes, {
      title: state.title, bpm: state.bpm, timeSig: state.timeSig,
      gsub: state.gridSubdiv, barLen: barLen, fifths: state.keyFifths,
      keyFlat: state.keyFlat, hand: state.handMode || 'both',
      handSpan: state.handSpan || 12
    });
  } catch (e) {
    console.warn('[谱刻] 本地 MusicXML 生成失败：', e);
    state.musicxml = null;
  }
  var tsEl0 = document.getElementById('mTimeSig');
  if (tsEl0) tsEl0.textContent = state.timeSig.beats + '/' + state.timeSig.unit;

  renderScore(abc);
  renderJianpuView();
  setView(state.view || 'staff');
  document.getElementById('result').classList.add('on');
  /* v0.46.0：手机离线版没有后端，MIDI / 本地识别结果自动存进本机曲谱库 */
  if (BACKEND_OK === false){ try { localSaveCurrent(); } catch (e) { console.warn(e) } }
  document.getElementById('result').scrollIntoView({behavior:_scrollBehavior(), block:'start'});
}

/* ---------- 9.5 后端通道 ---------- */
var BACKEND_OK = null;
var _LAST_HEALTH = null;
var _PROBE_PROMISE = null;

function _backendMixedBlocked(u){
  if (!/^http:\/\//i.test(String(u || ''))) return false;
  /* v0.66.0：原生 App 的 WebView 已开启 mixedContent + usesCleartextTraffic，
     可以直接连电脑局域网的 http://IP:8000，不受浏览器 HTTPS 混合内容限制。 */
  if (_isNativeApp()) return false;
  if (location.protocol !== 'https:') return false;
  try {
    var h = new URL(u).hostname;
    if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]') return false;
  } catch (e) {}
  return true;
}

function _probeHealthAt(base, timeoutMs, token){
  var url = base ? (base.replace(/\/+$/, '') + '/api/health') : 'api/health';
  var ctl = null, timer = 0;
  try { if (typeof AbortController !== 'undefined') ctl = new AbortController(); } catch (e) {}
  var opt = { cache: 'no-store', headers: {} };
  var tk = (token !== undefined) ? token : API_TOKEN;
  if (tk) opt.headers['X-PS-Token'] = tk;
  if (ctl) opt.signal = ctl.signal;
  var p = fetch(url, opt).then(function(r){
    if (r.status === 401 || r.status === 429){
      return r.json().catch(function(){ return {}; }).then(function(j){
        return { __authError: (j && j.detail) || ('访问被拒绝（' + r.status + '）'), __status: r.status };
      });
    }
    return r.ok ? r.json() : null;
  })
    .then(function(j){
      if (j && j.__authError) return j;
      return (j && j.ok) ? j : null;
    })
    .catch(function(){ return null; });
  return new Promise(function(resolve){
    var done = false;
    function fin(j){
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(j);
    }
    timer = setTimeout(function(){
      try { if (ctl) ctl.abort(); } catch (e) {}
      fin(null);
    }, timeoutMs || 3500);
    p.then(fin);
  });
}

function _applyBackendUI(ok, health){
  var t = document.getElementById('verTag');
  var v = (health && health.version) || (_LAST_HEALTH && _LAST_HEALTH.version) || '';
  if (!v && t){
    var mv = /v[0-9]+(?:\.[0-9]+)*/.exec(t.textContent || '');
    v = mv ? mv[0].slice(1) : '';
  }
  if (t){
    if (ok) t.textContent = 'v' + (v || '0.69.0') + (API_BASE ? ' · 已连接电脑' : ' · 本地后端');
    else t.textContent = 'v' + (v || '0.69.0') + ' · 手机离线版';
    t.title = ok ? ('后端：' + (API_BASE || location.origin)) : '未连接电脑后端，仅本地功能';
  }
  var row = document.getElementById('engineRow');
  if (row) row.style.display = ok ? '' : 'none';
  var prow = document.getElementById('polyRow');
  if (prow) prow.style.display = ok ? 'none' : '';
  var btn = document.getElementById('btnServer');
  if (btn){
    btn.textContent = ok ? (API_BASE ? '已连电脑' : (_isMobileViewport() ? '电脑已连' : '手机连接')) : '连接电脑';
    btn.classList.toggle('on', !!ok);
    btn.title = ok ? ('电脑后端已连接：' + (API_BASE || location.origin)) : '连接电脑后端，手机也能用全部电脑端功能';
  }
  if (typeof _updateServerModalStatus === 'function') _updateServerModalStatus(!!ok);
  try { document.dispatchEvent(new CustomEvent('ps-backend', { detail: { ok: !!ok, base: API_BASE, health: health || null } })); } catch (e) {}
}

// 探一次后端在不在：优先用上次保存的电脑地址；同源 FastAPI（本机 / 局域网完整版）也能直接命中
function probeBackend(force){
  if (!force && BACKEND_OK !== null) return Promise.resolve(BACKEND_OK);
  if (!force && _PROBE_PROMISE) return _PROBE_PROMISE;
  /* v0.65.0：探测超时从 4.5s + 2.5s 缩短为 1.8s + 0.9s；
     失败后清掉「生效中」的 API_BASE（localStorage 里保留地址供弹窗回填），
     这样后续点击不会继续往一个已经关机的电脑地址发请求。 */
  var saved = API_BASE;
  if (!saved && BACKEND_OK === false){ saved = _savedBackendUrl(); }
  var run;
  if (saved){
    run = _probeHealthAt(saved, 6000).then(function(j){
      if (j && j.__authError){
        /* 令牌过期 / 远程隧道已关闭：断开远程后端，回到本机离线版 */
        try { localStorage.removeItem(PS_BACKEND_LS); localStorage.removeItem(PS_BACKEND_TOKEN_LS); } catch (e) {}
        API_BASE = ''; API_TOKEN = ''; BACKEND_OK = false;
        _applyBackendUI(false, null);
        return false;
      }
      if (j){
        _LAST_HEALTH = j; API_BASE = saved; BACKEND_OK = true;
        _applyBackendUI(true, j);
        return true;
      }
      return _probeHealthAt('', 4000).then(function(j2){
        if (j2){
          try { localStorage.removeItem(PS_BACKEND_LS); } catch (e) {}
          API_BASE = ''; _LAST_HEALTH = j2; BACKEND_OK = true;
          _applyBackendUI(true, j2);
          return true;
        }
        API_BASE = ''; _LAST_HEALTH = null; BACKEND_OK = false;
        _applyBackendUI(false, null);
        return false;
      });
    });
  } else {
    run = _probeHealthAt('', 6000).then(function(j){
      if (j){
        _LAST_HEALTH = j; BACKEND_OK = true;
        _applyBackendUI(true, j);
        return true;
      }
      _LAST_HEALTH = null; BACKEND_OK = false;
      _applyBackendUI(false, null);
      return false;
    });
  }
  _PROBE_PROMISE = run.then(function(r){
    _PROBE_PROMISE = null;
    return r;
  }, function(){
    _PROBE_PROMISE = null;
    API_BASE = '';
    BACKEND_OK = false;
    _applyBackendUI(false, null);
    return false;
  });
  return _PROBE_PROMISE;
}

// 用户点「测试并连接」：连上后保存地址并立刻解锁全部后端功能
function connectBackend(raw){
  var n = _normBackendUrl(_stripBackendToken(raw));
  var newTok = _extractBackendToken(raw);
  if (!n) return Promise.resolve({ ok: false, error: '地址格式不对，请填 http://电脑IP:8000 或 https://隧道地址' });
  if (_backendMixedBlocked(n)){
    return Promise.resolve({ ok: false, mixed: true, url: n,
      error: '当前页面是 HTTPS，浏览器禁止直接连 HTTP 局域网地址。请点下方「在浏览器打开局域网版」，或改填 HTTPS 隧道地址。' });
  }
  var effective = (location.protocol !== 'file:' && n === location.origin) ? '' : n;
  var prevBase = API_BASE, prevOk = BACKEND_OK, prevHealth = _LAST_HEALTH, prevTok = API_TOKEN;
  var tryTok = newTok || API_TOKEN || '';
  return _probeHealthAt(effective, 9000, tryTok).then(function(j){
    if (!j || j.__authError){
      API_BASE = prevBase; API_TOKEN = prevTok; BACKEND_OK = prevOk; _LAST_HEALTH = prevHealth;
      _applyBackendUI(BACKEND_OK === true, _LAST_HEALTH);
      if (j && j.__authError){
        return { ok: false, auth: true, error: (j.__authError || '访问令牌无效或已过期') + '：请在电脑端重新开启远程连接并重新扫码' };
      }
      return { ok: false, error: newTok ? '连不上远程地址：请确认电脑端谱刻已启动、远程连接已开启，且手机网络正常' : '连不上这个地址：请确认电脑端谱刻已启动、手机与电脑在同一 Wi-Fi，且地址和端口正确' };
    }
    API_TOKEN = tryTok;
    try {
      if (effective) localStorage.setItem(PS_BACKEND_LS, effective);
      else localStorage.removeItem(PS_BACKEND_LS);
      _saveBackendToken(API_TOKEN);
    } catch (e) {}
    API_BASE = effective; BACKEND_OK = true; _LAST_HEALTH = j;
    _applyBackendUI(true, j);
    if (typeof _perfSyncFromServer === 'function'){ try { _perfSyncFromServer(); } catch (e) {} }
    if (typeof loadHist === 'function'){ try { loadHist(); } catch (e) {} }
    if (typeof checkRestoreJobs === 'function'){ setTimeout(checkRestoreJobs, 120); }
    return { ok: true, health: j };
  });
}

function disconnectBackend(){
  if (API_BASE){
    API_BASE = '';
    try { localStorage.removeItem(PS_BACKEND_LS); } catch (e) {}
  }
  API_TOKEN = '';
  _saveBackendToken('');
  BACKEND_OK = null; _LAST_HEALTH = null;
  return probeBackend(true).then(function(ok){
    if (!ok && typeof _perfUpdateNote === 'function'){ try { _perfUpdateNote(); } catch (e) {} }
    if (typeof loadHist === 'function'){ try { loadHist(); } catch (e) {} }
    return ok;
  });
}

/* ---------- 9.6 连接电脑后端 / 局域网二维码 ---------- */
function _serverStatusText(ok){
  if (ok) return '已连接电脑后端：' + (API_BASE || location.origin) + ' · 全部电脑端功能已解锁';
  return '未连接：当前是手机离线版（本机曲库 / 本地 MIDI / 本地复音识别 / 离线真实音色试听跟弹）';
}
function _updateServerModalStatus(ok, msg, isErr){
  var st = document.getElementById('srvState');
  if (st){
    st.textContent = msg || _serverStatusText(ok);
    st.classList.toggle('ok', !!ok);
    st.classList.toggle('err', !!isErr);
  }
  var off = document.getElementById('srvOff');
  if (off) off.hidden = !API_BASE;
}
function _drawQrInto(box, url){
  if (!box) return;
  if (typeof qrcode !== 'function'){ box.innerHTML = ''; return; }
  try {
    var qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 1, scalable: true });
    var svg = box.querySelector('svg');
    if (svg){
      svg.removeAttribute('width'); svg.removeAttribute('height');
      svg.style.width = '156px'; svg.style.height = '156px';
      svg.style.display = 'block';
    }
  } catch (e) { box.innerHTML = ''; }
}
function _drawServerQr(url){ _drawQrInto(document.getElementById('srvQr'), url); }

/* ---------- v0.72.0 远程连接（电脑端显示二维码；手机端扫码或打开带令牌链接） ---------- */
var _REMOTE_TIMER = 0;
var _REMOTE_STATE = null;
function _remoteEligible(){
  if (_isNativeApp() || API_BASE) return false;
  try {
    var h = (location.hostname || '').toLowerCase();
    return (h === '127.0.0.1' || h === 'localhost') && (location.protocol === 'http:' || location.protocol === 'https:');
  } catch (e) { return false; }
}
function _remoteRender(st){
  _REMOTE_STATE = st || null;
  var box = document.getElementById('srvRemoteBox');
  if (!box) return;
  if (!_remoteEligible()){ box.hidden = true; return; }
  box.hidden = false;
  var msg = document.getElementById('srvRemoteState');
  var start = document.getElementById('srvRemoteStart');
  var stop = document.getElementById('srvRemoteStop');
  var run = document.getElementById('srvRemoteRun');
  var code = document.getElementById('srvRemoteUrl');
  var qr = document.getElementById('srvRemoteQr');
  var state = (st && st.state) || 'idle';
  if (msg){
    if (state === 'starting') msg.textContent = (st && st.message) || '正在建立加密隧道…';
    else if (state === 'running') msg.textContent = '已开启（' + ((st && st.providerLabel) || '加密隧道') + '）· 仅带本次一次性令牌的设备可访问；关闭远程连接或退出电脑端后立即失效。';
    else if (state === 'error') msg.textContent = (st && st.message) || '远程连接建立失败，请检查网络后重试';
    else msg.textContent = '未开启。开启后会生成临时 HTTPS 地址和一次性访问令牌，手机 App 扫码即可远程使用电脑算力。';
    msg.classList.toggle('err', state === 'error');
  }
  if (start){ start.hidden = state === 'running' || state === 'starting'; start.disabled = state === 'starting'; }
  if (stop){ stop.hidden = !(state === 'running' || state === 'starting' || state === 'error'); stop.disabled = false; }
  if (run) run.hidden = !(state === 'running' && st && st.pairUrl);
  if (state === 'running' && st && st.pairUrl){
    if (code) code.textContent = st.url || '';
    _drawQrInto(qr, st.pairUrl);
  } else {
    if (code) code.textContent = '';
    if (qr) qr.innerHTML = '';
  }
}
function _remoteStatus(){
  if (!_remoteEligible()){ _remoteRender(null); return Promise.resolve(null); }
  return fetch('api/remote/status', { cache: 'no-store', headers: { 'X-PS-Control': 'local' } }).then(function(r){ return r.ok ? r.json() : null; })
    .then(function(st){ _remoteRender(st); return st; }).catch(function(){ return null; });
}
function _remoteStopPoll(){ if (_REMOTE_TIMER){ clearTimeout(_REMOTE_TIMER); _REMOTE_TIMER = 0; } }
function _remotePoll(limit){
  _remoteStopPoll();
  var n = 0;
  function tick(){
    _remoteStatus().then(function(st){
      var state = st && st.state;
      if (state === 'running' || state === 'error' || state === 'idle'){ _REMOTE_TIMER = 0; return; }
      if (state === 'starting' && ++n < (limit || 120)){ _REMOTE_TIMER = setTimeout(tick, 1000); }
      else { _REMOTE_TIMER = 0; }
    });
  }
  _REMOTE_TIMER = setTimeout(tick, 700);
}
function _remoteStart(){
  if (!_remoteEligible()) return;
  var btn = document.getElementById('srvRemoteStart');
  if (btn){ btn.disabled = true; }
  _remoteRender({ state: 'starting', message: '正在建立加密隧道（首次使用会下载 ~54 MB 隧道组件）…' });
  fetch('api/remote/start', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-PS-Control': 'local' }, body: JSON.stringify({ port: parseInt(location.port || '8000', 10) || 8000 }) })
    .then(function(r){ return r.json(); })
    .then(function(st){ _remoteRender(st); _remotePoll(150); })
    .catch(function(){ _remoteRender({ state: 'error', message: '无法调用远程连接接口，请确认电脑端谱刻版本为 v0.73.0 及以上' }); });
}
function _remoteStop(){
  _remoteStopPoll();
  fetch('api/remote/stop', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-PS-Control': 'local' }, body: '{}' })
    .then(function(r){ return r.json(); })
    .then(function(st){ _remoteRender(st); })
    .catch(function(){});
}
/* ---------- v0.74.0 局域网直连开关（默认关闭，仅本机电脑页面显示/操作） ---------- */
var _LAN_STATE = null;
function _lanRender(st){
  _LAN_STATE = st || null;
  var box = document.getElementById('srvLanSwitchBox');
  if (!box) return;
  if (!_remoteEligible()){ box.hidden = true; return; }
  box.hidden = false;
  var enabled = !!(st && st.enabled);
  var msg = document.getElementById('srvLanState');
  var start = document.getElementById('srvLanStart');
  var stop = document.getElementById('srvLanStop');
  if (msg){
    msg.textContent = enabled
      ? '已开启：同一 Wi-Fi 下的手机可以访问局域网地址。关闭后，手机下一次请求会立即被拒绝（403）。'
      : '未开启。开启后同一 Wi-Fi 下的手机才能通过局域网地址访问电脑算力；不在家里时建议保持关闭。';
  }
  if (start) start.hidden = enabled;
  if (stop) stop.hidden = !enabled;
  var lanBox = document.getElementById('srvLanBox');
  var urls = (st && st.lanUrls) || (_LAST_HEALTH && _LAST_HEALTH.lanUrls) || [];
  if (lanBox){
    if (enabled && urls.length){
      lanBox.hidden = false;
      lanBox.dataset.url = urls[0];
      var code = document.getElementById('srvLanUrl');
      if (code) code.textContent = urls[0];
      _drawServerQr(urls[0]);
    } else {
      lanBox.hidden = true;
    }
  }
  if (_LAST_HEALTH) _LAST_HEALTH.lanEnabled = enabled;
}
function _lanStatus(){
  if (!_remoteEligible()){ _lanRender(null); return Promise.resolve(null); }
  return fetch('api/lan/status', { cache: 'no-store', headers: { 'X-PS-Control': 'local' } })
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(st){ _lanRender(st); return st; })
    .catch(function(){ _lanRender({ enabled: !!(_LAST_HEALTH && _LAST_HEALTH.lanEnabled), lanUrls: (_LAST_HEALTH && _LAST_HEALTH.lanUrls) || [] }); return null; });
}
function _lanToggle(on){
  var btn = document.getElementById(on ? 'srvLanStart' : 'srvLanStop');
  if (btn) btn.disabled = true;
  fetch(on ? 'api/lan/start' : 'api/lan/stop', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-PS-Control': 'local' }, body: '{}' })
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(st){ _lanRender(st); if (btn) btn.disabled = false; toastEdit && toastEdit(st.enabled ? '局域网连接已开启' : '局域网连接已关闭'); })
    .catch(function(){ if (btn) btn.disabled = false; toastEdit && toastEdit('操作失败：请确认电脑端谱刻版本为 v0.74.0 及以上'); });
}
function _lanInit(){
  var box = document.getElementById('srvLanSwitchBox');
  if (!box) return;
  if (!_remoteEligible()){ box.hidden = true; return; }
  box.hidden = false;
  _lanStatus();
}
function _remoteInit(){
  var box = document.getElementById('srvRemoteBox');
  if (!box) return;
  if (!_remoteEligible()){ box.hidden = true; return; }
  box.hidden = false;
  _remoteRender({ state: 'idle' });
  _remoteStatus().then(function(st){ if (st && st.state === 'starting') _remotePoll(150); });
}
/* ---------- 9.7 扫码连接电脑（原生 App 内直接扫电脑端二维码） ---------- */
var _SCAN_PLUGIN = null;
var _SCAN_HANDLE = null;
var _SCAN_ACTIVE = false;
var _SCAN_STARTING = false;
var _SCAN_HANDLING = false;
var _SCAN_TORCH = false;
var _SCAN_BAD_RAW = '';
var _SCAN_SEQ = 0;

function _scanPlugin(){
  if (_SCAN_PLUGIN) return _SCAN_PLUGIN;
  try {
    var c = window.Capacitor;
    if (!c || !_isNativeApp()) return null;
    if (c.Plugins && c.Plugins.BarcodeScanner){ _SCAN_PLUGIN = c.Plugins.BarcodeScanner; return _SCAN_PLUGIN; }
    if (typeof c.registerPlugin === 'function'){
      _SCAN_PLUGIN = c.registerPlugin('BarcodeScanner');
      return _SCAN_PLUGIN;
    }
  } catch (e) {}
  return null;
}

function _nativeQrPlugin(){
  /* v0.72.0：谱刻自带的原生全屏扫码（CameraX + ML Kit），不依赖 WebView 透明层，权限在原生 Activity 内处理 */
  try {
    var c = window.Capacitor;
    if (!c || !_isNativeApp()) return null;
    if (c.Plugins && c.Plugins.NativeQrScanner) return c.Plugins.NativeQrScanner;
    if (typeof c.registerPlugin === 'function') return c.registerPlugin('NativeQrScanner');
  } catch (e) {}
  return null;
}

function _scanAvailable(){
  if (!_isNativeApp()) return false;
  return !!(_nativeQrPlugin() || _scanPlugin());
}

/* 只接受 http(s) 地址或「IP:端口」这种电脑局域网地址；兼容 pickscore://connect?url=... 与 JSON 包装 */
function _parseScanUrl(raw){
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    if (s.charAt(0) === '{'){
      var j = JSON.parse(s);
      if (j && (j.url || j.u || j.base)) s = String(j.url || j.u || j.base).trim();
    }
  } catch (e) {}
  if (/^pickscore:/i.test(s)){
    try {
      var pu = new URL(s.replace(/^pickscore:(?!\/\/)/i, 'pickscore://'));
      s = String(pu.searchParams.get('url') || pu.searchParams.get('u') || pu.searchParams.get('base') || '').trim();
    } catch (e) { s = ''; }
  }
  if (!s) return '';
  var isHttp = /^https?:\/\//i.test(s);
  var isHostPort = /^(?:(?:\d{1,3}\.){3}\d{1,3}|localhost)(?::\d{1,5})?(?:\/.*)?$/i.test(s);
  if (!isHttp && !isHostPort) return '';
  var tk = _extractBackendToken(s);
  var base = _normBackendUrl(_stripBackendToken(s));
  if (!base) return '';
  return tk ? (base + '/#ps=' + tk) : base;
}

function _scanSetHint(text){
  var h = document.getElementById('psScanHint');
  if (h) h.textContent = text;
}

function _scanUi(show){
  var ov = document.getElementById('psScanOverlay');
  if (show){
    document.documentElement.classList.add('ps-scanning');
    document.body.classList.add('ps-scanning');
    if (ov){ ov.hidden = false; ov.setAttribute('aria-hidden', 'false'); }
    _scanSetHint('对准电脑端「手机连接」里的二维码');
  } else {
    document.documentElement.classList.remove('ps-scanning');
    document.body.classList.remove('ps-scanning');
    if (ov){ ov.hidden = true; ov.setAttribute('aria-hidden', 'true'); }
    _scanSetHint('对准电脑端「手机连接」里的二维码');
    var tb = document.getElementById('psScanTorch');
    if (tb){ tb.hidden = true; tb.disabled = false; tb.textContent = '手电筒'; }
    _SCAN_TORCH = false;
    _SCAN_BAD_RAW = '';
  }
}

function _stopServerScan(){
  _SCAN_SEQ++;
  var wasActive = _SCAN_ACTIVE;
  _SCAN_STARTING = false;
  _SCAN_ACTIVE = false;
  _scanUi(false);
  var h = _SCAN_HANDLE;
  _SCAN_HANDLE = null;
  if (h && typeof h.remove === 'function'){ try { h.remove(); } catch (e) {} }
  var p = _scanPlugin();
  if (wasActive && p && typeof p.stopScan === 'function'){
    try { return Promise.resolve(p.stopScan()).catch(function(){}); } catch (e) {}
  }
  return Promise.resolve();
}

function _ensureScanPermission(){
  var p = _scanPlugin();
  if (!p) return Promise.resolve(false);
  function granted(st){ return !!st && (st.camera === 'granted' || st.camera === 'limited'); }
  return Promise.resolve().then(function(){
    if (typeof p.checkPermissions !== 'function') return { camera: 'prompt' };
    return p.checkPermissions();
  }).then(function(st){
    if (granted(st)) return true;
    if (typeof p.requestPermissions !== 'function') return false;
    return p.requestPermissions().then(granted);
  }).catch(function(){ return false; });
}

function _startServerScan(){
  if (_SCAN_STARTING || _SCAN_ACTIVE) return;
  var nq = _nativeQrPlugin();
  if (nq && typeof nq.scan === 'function'){
    var nbtn = document.getElementById('srvScan');
    var nseq = ++_SCAN_SEQ;
    _SCAN_STARTING = true;
    if (nbtn){ nbtn.disabled = true; nbtn.textContent = '正在打开相机…'; }
    _updateServerModalStatus(false, '正在打开相机，请对准电脑端二维码…');
    Promise.resolve(nq.scan()).then(function(res){
      if (nseq !== _SCAN_SEQ) return;
      _SCAN_STARTING = false;
      if (nbtn){ nbtn.disabled = false; nbtn.textContent = '扫码连接电脑'; }
      var raw = (res && (res.rawValue || res.value || res.text)) || '';
      var n = _parseScanUrl(raw);
      if (!n){
        _updateServerModalStatus(false, '这不是谱刻电脑端二维码，请对准「手机连接」弹窗里的二维码重试', true);
        return;
      }
      _connectScannedUrl(n);
    }).catch(function(err){
      if (nseq !== _SCAN_SEQ) return;
      _SCAN_STARTING = false;
      if (nbtn){ nbtn.disabled = false; nbtn.textContent = '扫码连接电脑'; }
      var msg = (err && (err.message || err.errorMessage)) || '';
      if (/取消|cancel|abort/i.test(msg)){
        _updateServerModalStatus(false, '已取消扫码');
      } else {
        _updateServerModalStatus(false, '扫码启动失败' + (msg ? '：' + msg : '') + '，请检查系统设置里谱刻的相机权限，或手动输入电脑地址', true);
      }
    });
    return;
  }
  var p = _scanPlugin();
  if (!p){
    _updateServerModalStatus(false, '当前安装包不支持扫码，请手动输入电脑地址', true);
    return;
  }
  var btn = document.getElementById('srvScan');
  var seq = ++_SCAN_SEQ;
  _SCAN_STARTING = true;
  if (btn){ btn.disabled = true; btn.textContent = '正在打开相机…'; }
  _updateServerModalStatus(false, '正在申请相机权限…');
  _ensureScanPermission().then(function(granted){
    if (seq !== _SCAN_SEQ) return;
    if (!granted){
      _SCAN_STARTING = false;
      if (btn){ btn.disabled = false; btn.textContent = '扫码连接电脑'; }
      _updateServerModalStatus(false, '没有相机权限：请在系统设置里允许谱刻使用相机，或手动输入电脑地址', true);
      return;
    }
    var p0 = document.getElementById('psScanOverlay');
    if (p0){ p0.hidden = false; p0.setAttribute('aria-hidden', 'false'); }
    _scanUi(true);
    if (_SCAN_HANDLE && typeof _SCAN_HANDLE.remove === 'function'){ try { _SCAN_HANDLE.remove(); } catch (e) {} _SCAN_HANDLE = null; }
    var addP = Promise.resolve();
    if (typeof p.addListener === 'function'){
      addP = p.addListener('barcodesScanned', _onScanBarcodes).then(function(h){ _SCAN_HANDLE = h; });
    }
    return addP.then(function(){
      if (seq !== _SCAN_SEQ) return;
      return p.startScan({ formats: ['QR_CODE'], lensFacing: 'BACK' });
    }).then(function(){
      if (seq !== _SCAN_SEQ){
        try { if (typeof p.stopScan === 'function') p.stopScan(); } catch (e) {}
        return;
      }
      _SCAN_STARTING = false;
      _SCAN_ACTIVE = true;
      if (btn){ btn.disabled = false; btn.textContent = '扫码连接电脑'; }
      _updateServerModalStatus(false, '已打开相机，请对准电脑端「手机连接」里的二维码');
      if (typeof p.isTorchAvailable === 'function'){
        Promise.resolve(p.isTorchAvailable()).then(function(r){
          var tb = document.getElementById('psScanTorch');
          if (tb && _SCAN_ACTIVE) tb.hidden = !(r && r.available);
        }).catch(function(){});
      }
    });
  }).catch(function(err){
    if (seq !== _SCAN_SEQ) return;
    _SCAN_STARTING = false;
    if (btn){ btn.disabled = false; btn.textContent = '扫码连接电脑'; }
    _stopServerScan();
    var msg = (err && (err.message || err.errorMessage)) || '';
    _updateServerModalStatus(false, '扫码启动失败' + (msg ? '：' + msg : '') + '，请手动输入电脑地址', true);
  });
}

function _onScanBarcodes(ev){
  if (!_SCAN_ACTIVE || _SCAN_HANDLING) return;
  var codes = (ev && ev.barcodes) || [];
  for (var i = 0; i < codes.length; i++){
    var raw = (codes[i] && (codes[i].rawValue || codes[i].displayValue)) || '';
    if (!raw) continue;
    var n = _parseScanUrl(raw);
    if (!n){
      if (raw !== _SCAN_BAD_RAW){
        _SCAN_BAD_RAW = raw;
        _scanSetHint('这不是谱刻电脑端二维码，请对准「手机连接」弹窗里的二维码');
      }
      continue;
    }
    _finishScanAndConnect(n);
    return;
  }
}

function _connectScannedUrl(url){
  var inp = document.getElementById('srvUrl');
  if (inp) inp.value = url;
  _updateServerModalStatus(false, '已扫描到电脑地址，正在连接…');
  return connectBackend(url).then(function(res){
    if (res && res.ok){
      _updateServerModalStatus(true);
      toastEdit && toastEdit('已连接电脑后端，全部功能已解锁');
      setTimeout(closeServerModal, 520);
    } else {
      _updateServerModalStatus(false, (res && res.error) || '连接失败，请确认电脑端谱刻已启动且手机与电脑在同一 Wi-Fi', true);
    }
  }).catch(function(){
    _updateServerModalStatus(false, '连接失败，请检查电脑端谱刻是否启动、手机与电脑是否在同一 Wi-Fi', true);
  });
}

function _finishScanAndConnect(url){
  if (!_SCAN_ACTIVE || _SCAN_HANDLING) return;
  _SCAN_HANDLING = true;
  var stopP = _stopServerScan();
  stopP.then(function(){
    return _connectScannedUrl(url).then(function(){ _SCAN_HANDLING = false; });
  });
}

function _toggleScanTorch(){
  if (!_SCAN_ACTIVE) return;
  var p = _scanPlugin();
  if (!p) return;
  var next = !_SCAN_TORCH;
  var meth = next ? 'enableTorch' : 'disableTorch';
  if (typeof p[meth] !== 'function') return;
  var tb = document.getElementById('psScanTorch');
  if (tb) tb.disabled = true;
  Promise.resolve(p[meth]()).then(function(){
    _SCAN_TORCH = next;
    if (tb) tb.textContent = next ? '关闭手电筒' : '手电筒';
  }).catch(function(){
    _scanSetHint('当前设备手电筒不可用，可继续对准二维码');
  }).then(function(){ if (tb) tb.disabled = false; });
}

function openServerModal(){
  var mask = document.getElementById('srvMask');
  if (!mask) return;
  if (_SCAN_ACTIVE || _SCAN_STARTING) _stopServerScan();
  mask.hidden = false;
  var inp = document.getElementById('srvUrl');
  if (inp) inp.value = API_BASE || _savedBackendUrl() || '';
  var title = document.getElementById('srvTitle');
  if (title) title.textContent = (_isMobileViewport() || API_BASE) ? '连接电脑后端' : '手机连接电脑后端';
  var canScan = _scanAvailable();
  var scanBtn = document.getElementById('srvScan');
  var scanHint = document.getElementById('srvScanHint');
  if (scanBtn){ scanBtn.hidden = !canScan; scanBtn.disabled = false; scanBtn.textContent = '扫码连接电脑'; }
  if (scanHint) scanHint.hidden = !canScan;
  var tip = document.getElementById('srvTip');
  if (tip){
    if (_isNativeApp()){
      tip.innerHTML = '<b>原生 App：</b>电脑端启动谱刻后点「手机连接」，手机 App 点上面的「扫码连接电脑」，对准弹窗里的二维码就能自动连接；也可以手动填局域网地址（例如 http://192.168.1.23:8000）。连上后手机就能用电脑算力转谱、改谱、指法、分谱、专业谱面和分享；连过一次后会自动记住，电脑关机时 App 自动回到离线模式。<br><b>注意：</b>手机和电脑要在同一个 Wi-Fi 下，电脑防火墙需允许 8000 端口。';
    } else {
      tip.innerHTML = '<b>同一 Wi-Fi：</b>电脑端启动谱刻后点「手机连接」，会显示局域网地址和二维码；手机浏览器直接打开该地址，就等于电脑完整版。<br>' +
        '<b>已装 PWA：</b>在上面填局域网地址或 HTTPS 隧道地址，连上后改谱 / 指法 / 分谱 / 专业谱面 / 分享 / 高质量转谱全部解锁。';
    }
  }
  _updateServerModalStatus(BACKEND_OK === true);
  var box = document.getElementById('srvLanBox');
  var lan = (_LAST_HEALTH && _LAST_HEALTH.lanUrls) || [];
  var urls = lan.slice();
  if (BACKEND_OK === true && !API_BASE){
    var cur = (location.protocol === 'http:' || location.protocol === 'https:') ? location.origin : '';
    if (!urls.length && /^http:\/\/(?!localhost|127\.)/i.test(cur)) urls.push(cur);
  }
  if (box){
    var _lanOn0 = !!(_LAST_HEALTH && _LAST_HEALTH.lanEnabled !== false);
    if (BACKEND_OK === true && urls.length && _lanOn0){
      box.hidden = false;
      box.dataset.url = urls[0];
      var code = document.getElementById('srvLanUrl');
      if (code) code.textContent = urls[0];
      _drawServerQr(urls[0]);
    } else {
      box.hidden = true;
    }
  }
  var op = document.getElementById('srvOpen');
  if (op){ op.hidden = true; op.dataset.url = ''; }
  var tl = document.getElementById('srvTip');
  if (tl && !BACKEND_OK && !_isNativeApp()) tl.innerHTML += '<br><b>提示：</b>如果当前页面是 HTTPS（如 GitHub Pages 安装的 PWA），浏览器会拦截 HTTP 局域网地址；此时填进地址点连接后，按提示点「在浏览器打开局域网版」即可。';
  _remoteInit();
  _lanInit();
}
function closeServerModal(){
  _remoteStopPoll();
  if (_SCAN_ACTIVE || _SCAN_STARTING) _stopServerScan();
  var mask = document.getElementById('srvMask');
  if (mask) mask.hidden = true;
}
function _serverTestClick(){
  var inp = document.getElementById('srvUrl');
  var val = inp ? inp.value.trim() : '';
  var op = document.getElementById('srvOpen');
  if (!val){
    _updateServerModalStatus(false, '请先填电脑后端地址，例如 http://192.168.1.5:8000', true);
    if (inp) try { inp.focus(); } catch (e) {}
    return;
  }
  var n = _normBackendUrl(_stripBackendToken(val));
  if (!n){
    _updateServerModalStatus(false, '地址格式不对，请填 http://电脑IP:8000 或 https://隧道地址', true);
    return;
  }
  if (_backendMixedBlocked(n)){
    _updateServerModalStatus(false, '当前页面是 HTTPS，浏览器禁止直接连 HTTP 局域网地址。请点下方「在浏览器打开局域网版」，或改填 HTTPS 隧道地址。', true);
    if (op){ op.hidden = false; op.dataset.url = n; }
    return;
  }
  if (op){ op.hidden = true; op.dataset.url = ''; }
  _updateServerModalStatus(false, '正在测试连接 ' + n + ' …');
  var btn = document.getElementById('srvTest');
  if (btn){ btn.disabled = true; btn.textContent = '连接中…'; }
  connectBackend(val).then(function(res){
    if (btn){ btn.disabled = false; btn.textContent = '测试并连接'; }
    if (res && res.ok){
      if (inp) inp.value = API_BASE || (location.origin !== 'null' ? location.origin : '');
      _updateServerModalStatus(true);
      toastEdit && toastEdit('已连接电脑后端，全部功能已解锁');
      setTimeout(closeServerModal, 420);
    } else {
      _updateServerModalStatus(false, (res && res.error) || '连接失败', true);
      if (res && res.mixed && res.url && op){ op.hidden = false; op.dataset.url = res.url; }
    }
  });
}
function initServerUI(){
  var btn = document.getElementById('btnServer');
  if (!btn) return;
  btn.addEventListener('click', openServerModal);
  var mask = document.getElementById('srvMask');
  if (mask) mask.addEventListener('click', function(ev){ if (ev.target === mask) closeServerModal(); });
  var close = document.getElementById('srvClose');
  if (close) close.addEventListener('click', closeServerModal);
  var test = document.getElementById('srvTest');
  if (test) test.addEventListener('click', _serverTestClick);
  var scanBtn = document.getElementById('srvScan');
  if (scanBtn) scanBtn.addEventListener('click', _startServerScan);
  var scanCancel = document.getElementById('psScanCancel');
  if (scanCancel) scanCancel.addEventListener('click', function(){
    _stopServerScan();
    _updateServerModalStatus(BACKEND_OK === true);
  });
  var scanTorch = document.getElementById('psScanTorch');
  if (scanTorch) scanTorch.addEventListener('click', _toggleScanTorch);
  var rStart = document.getElementById('srvRemoteStart');
  if (rStart) rStart.addEventListener('click', _remoteStart);
  var rStop = document.getElementById('srvRemoteStop');
  if (rStop) rStop.addEventListener('click', _remoteStop);
  var lStart = document.getElementById('srvLanStart');
  if (lStart) lStart.addEventListener('click', function(){ _lanToggle(true) });
  var lStop = document.getElementById('srvLanStop');
  if (lStop) lStop.addEventListener('click', function(){ _lanToggle(false) });
  var rCopy = document.getElementById('srvRemoteCopy');
  if (rCopy) rCopy.addEventListener('click', function(){
    var st = _REMOTE_STATE;
    var u = st && st.pairUrl ? st.pairUrl : '';
    if (!u) return;
    function done(){ rCopy.textContent = '已复制'; setTimeout(function(){ rCopy.textContent = '复制'; }, 1300); }
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(u).then(done).catch(function(){});
    } else {
      try { var ta = document.createElement('textarea'); ta.value = u; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); done(); } catch (e) {}
    }
  });
  window.addEventListener('pagehide', function(){ if (_SCAN_ACTIVE || _SCAN_STARTING) _stopServerScan(); });
  var off = document.getElementById('srvOff');
  if (off) off.addEventListener('click', function(){
    off.disabled = true;
    disconnectBackend().then(function(ok){
      off.disabled = false;
      _updateServerModalStatus(!!ok);
      toastEdit && toastEdit(ok ? '已切回本机后端' : '已断开，使用手机离线版');
    });
  });
  var copy = document.getElementById('srvLanCopy');
  if (copy) copy.addEventListener('click', function(){
    var box = document.getElementById('srvLanBox');
    var u = box && box.dataset.url ? box.dataset.url : '';
    if (!u) return;
    function done(){ copy.textContent = '已复制'; setTimeout(function(){ copy.textContent = '复制'; }, 1300); }
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(u).then(done).catch(function(){});
    } else {
      try {
        var ta = document.createElement('textarea'); ta.value = u; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta); done();
      } catch (e) {}
    }
  });
  var op = document.getElementById('srvOpen');
  if (op) op.addEventListener('click', function(){
    var u = op.dataset.url;
    if (u) window.open(u, '_blank');
  });
  var inp2 = document.getElementById('srvUrl');
  if (inp2) inp2.addEventListener('keydown', function(ev){
    if (ev.key === 'Enter'){ ev.preventDefault(); _serverTestClick(); }
  });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && mask && !mask.hidden) closeServerModal();
  });
  /* 暴露给自动化测试 / 控制台调试 */
  window.PSBackend = {
    get base(){ return API_BASE; },
    get ok(){ return BACKEND_OK; },
    get health(){ return _LAST_HEALTH; },
    connect: connectBackend,
    disconnect: disconnectBackend,
    probe: probeBackend,
    apiUrl: apiUrl,
    fetch: apiFetch
  };
  /* v0.65.0：从后台切回 / 网络恢复时静默重探一次；电脑已关机就迅速切回本地离线版，
     不让接下来的点击挂在死地址上。 */
  function _reprobeOnResume(){
    var p = null;
    if (API_BASE && BACKEND_OK === true) p = probeBackend(true);
    else if (!API_BASE && BACKEND_OK === false && _savedBackendUrl()) p = probeBackend(true);
    if (p && p.then) p.then(function(ok){
      if (ok && typeof checkRestoreJobs === 'function'){ try { checkRestoreJobs() } catch (e) {} }
    });
  }
  document.addEventListener('visibilitychange', function(){
    if (document.visibilityState === 'visible') _reprobeOnResume();
  });
  window.addEventListener('online', _reprobeOnResume);
  _applyBackendUI(BACKEND_OK === true, _LAST_HEALTH);
}

// 把后端返回的结果直接铺到界面上（ABC 由后端生成好了）
function applyBackendResult(data, title){
  if (!data || !data.abc) throw new Error('后端没有返回谱面');
  /* v0.24.0：换谱先停播。以前这里不停：试听 A 的时候打开 B，A 的调度器 / 音符 / 跟播
     原样跑到底，屏幕上已经是 B，耳朵里还是 A（连进度条都是 A 的总小节数）。 */
  stopAudio();
  scoreGen++;
  state.notes = data.notes || [];
  state.gridSubdiv = (data.gridSubdiv === 12) ? 12 : (data.gridSubdiv >= 8 ? 8 : 4);
  /* v0.24.1：音频转谱出来的也是「实奏时长」—— 断奏偏多时和断奏 MIDI 一样会被排成
     一片三十二分音符 + 休止（本站导出的 MIDI 再导入炸谱的源头就是它）。
     用与 MIDI 导入同一判据按手补全（不命中 35% 原样不动），补了就在下面请后端重排谱面。 */
  var _legFilled = 0;
  if (state.notes.length >= 12){
    var _ln = state.notes.map(function(n){
      var o = {}; for (var k in n) o[k] = n[k]; return o;
    });
    _legFilled = legatoFill(_ln, state.gridSubdiv);
    if (_legFilled > 0) state.notes = _ln;
  }
  state.abc = data.abc;
  state.title = title || data.title || '未命名';
  state.bpm = data.bpm || 100;
  state.tempos = (data.tempos && data.tempos.length > 1) ? data.tempos : null;
  // 乐句级 rit./accel.：后端给的 [{bar,kind,pct}] 转成 {bar:kind}，改谱重排时标回谱面
  state.tempoMarks = null;
  if (data.tempoMarks && data.tempoMarks.length){
    state.tempoMarks = {};
    data.tempoMarks.forEach(function(m){ state.tempoMarks[m.bar] = m.kind });
  }
  state.gridTimes = (data.gridTimes && data.gridTimes.length > 8) ? data.gridTimes : null;
  state.keyName = data.keyName || 'C';
  // v0.27.0：老曲谱库条目没有存 keyFifths（G / Eb 这些调会被当成 0 个升降号），
  // 缺就按调名反查五度数，调号才不会凭空消失。
  var _kf0 = data.keyFifths;
  if (typeof _kf0 !== 'number' || isNaN(_kf0)){
    var _kpc = keyNameToPc(state.keyName);
    _kf0 = ((_kpc.minor ? MINOR_KEY_BY_PC : MAJOR_KEY_BY_PC)[_kpc.pc] || [state.keyName, 0])[1];
  }
  state.keyFifths = _kf0;
  state.abcMap = data.abcMap || null;
  state.pedals = data.pedals || [];
  state.chords = data.chords || [];
  state.duration = data.totalUnits || 0;
  state.musicxml = data.musicxml || null;
  state.timeSig = data.timeSig || { beats: 4, unit: 4 };
  /* v0.78.0：旧曲谱库里存的 3 / 4 行简谱 SVG（无版式标记，或与当前「多手联弹」选择不一致）
     不再直接显示；先撤掉让本地按标准双行重排，后端在线时下面自动补一次 rebuild 生成新版专业 SVG。 */
  var _rawJpSvg = data.jianpuSvg || null;
  var _jpLayoutStale = BACKEND_OK && !!_rawJpSvg && !jpSvgMatchesLayout(_rawJpSvg, state.jpEnsemble);
  state.jianpuSvg = _jpLayoutStale ? null : _rawJpSvg;      // 后端排好的专业简谱
  /* v0.73.0：手机离线版从本机曲库打开旧条目时，条目里本来就没有 musicxml（只有 abc/notes）。
     先把条目保存的左右手 / 每行小节数 / 手型跨度对齐到当前界面，再按当前 state 重排 MusicXML，
     「专业谱面」不再空白；新条目也不再依赖保存大块 MusicXML，打开时现算即可。 */
  if (BACKEND_OK === false){
    var _dh0 = (data.hand === 'right' || data.hand === 'left') ? data.hand : 'both';
    if (_dh0 !== state.handMode) setHandMode(_dh0, true);
    var _db0 = parseInt(data.barsPerLine || 0, 10) || 0;
    if (_db0 >= 2 && _db0 <= 12 && _db0 !== (state.barsPerLine || 0)) setJpBars(_db0, true);
    var _ds0 = normHandSpan(data.handSpan || 12);
    if (_ds0 !== (state.handSpan || 12)) setHandSpan(_ds0, true);
  }
  if (!state.musicxml) state.musicxml = localMusicXmlForState();
  state.lyrics = (typeof data.lyrics === 'string') ? data.lyrics : '';        // v0.39.0 歌词
  state.marks = normMarks(data.marks);                                       // v0.39.0 曲式记号（空 = null）
  state.scoreId = data.scoreId || '';            // 曲谱库 id：改谱时让后端同步库里那份
  state.shareToken = data.shareToken || '';      // v0.35.0：当前曲谱的分享 token（没分享 = 空）
  /* v0.26.0：换谱后改谱面板与撤销 / 重做栈一起作废（否则撤销会退回上一首的音符） */
  editSel = null; editCur = -1; editHist.length = 0; editRedo.length = 0;
  state.suspActive = null;
  editAddMode = false; nePinned = null; neDrag = null;
  (function(){ var _d = document.getElementById('noteEdit'); if (_d){ _d.style.display = 'none'; _d.classList.remove('ne-addmode', 'ne-dragging') } })();
  if (typeof syncUndoFab === 'function') syncUndoFab();
  if (typeof checkDraftForCurrent === 'function') checkDraftForCurrent();
  if (typeof scanSuspicious === 'function') scheduleSuspiciousScan();

  document.getElementById('resTitle').textContent = state.title;
  document.getElementById('mNotes').textContent = state.notes.length;
  document.getElementById('mKey').textContent = (data.keyName || 'C') + (String(data.keyName || '').indexOf('m') > -1 && String(data.keyName || '').length < 4 ? ' 小调' : ' 大调');
  document.getElementById('mBpm').textContent = state.bpm;
  var sec = (data.totalUnits || 0) * (60 / state.bpm) / gsub();
  document.getElementById('mDur').textContent = sec.toFixed(1) + ' 秒';
  document.getElementById('mEngine').textContent = data.engineLabel || data.engine || '后端';
  document.getElementById('mCost').textContent = data.engineSec ? data.engineSec + ' 秒' : '—';
  var tsEl = document.getElementById('mTimeSig');
  if (tsEl) tsEl.textContent = data.timeSig ? (data.timeSig.beats + '/' + data.timeSig.unit) : '—';

  /* 速度曲线：小节之间差得够明显才显示，免得每首都挂个 ±1 */
  var tw = document.getElementById('mTempoWrap');
  if (tw){
    var spread = Math.round(data.tempoSpread || 0);
    if (spread >= 3){ tw.style.display = ''; document.getElementById('mTempo').textContent = '±' + spread + ' BPM'; }
    else tw.style.display = 'none';
  }
  var gw = document.getElementById('mGraceWrap');
  if (gw){
    var gc = data.graceCount || 0;
    if (gc > 0){ gw.style.display = ''; document.getElementById('mGrace').textContent = gc + ' 处'; }
    else gw.style.display = 'none';
  }

  renderScore(state.abc);
  renderJianpuView();
  setView(state.view || 'staff');
  document.getElementById('result').classList.add('on');
  setTimeout(warmReal, 1200);
  document.getElementById('result').scrollIntoView({ behavior: _scrollBehavior(), block: 'start' });
  // 后端这份谱的左右手模式（data.hand；转录音频 / 老库条目没有这个字段 = 双手合谱）。
  // 和当前选择不一致就补一次重排：不然换了「右手分谱 / 左手分谱」每换一首歌就失效，
  // 打开曲谱库里以前存的双手谱也会跟下拉框对不上。
  // v0.27.0：简谱每行小节数（data.barsPerLine，老条目没有 = 自动）同理。
  updateTrShow();
  var _dhand = (data.hand === 'right' || data.hand === 'left') ? data.hand : 'both';
  var _dbars = parseInt(data.barsPerLine || 0, 10) || 0;
  var _rawSpan = parseInt(data.handSpan || 0, 10) || 0;
  var _dspan = normHandSpan(data.handSpan || 12);
  var _dfinger = !!data.finger;
  var _dens = normJpEnsemble(data.jpEnsemble || 1);
  // v0.36.0：老版本存的简谱 SVG 没有 data-n（点简谱改音要用），没有就补一次重排升级
  var _dnoNid = (_rawJpSvg || '').indexOf('data-n=') < 0;
  if ((_dhand !== state.handMode || _dbars !== (state.barsPerLine || 0) ||
       _dspan !== (state.handSpan || 12) || _rawSpan > 12 || _legFilled > 0 ||
       _dnoNid || _dfinger !== !!state.finger ||
       _dens !== normJpEnsemble(state.jpEnsemble || 1) || _jpLayoutStale)
      && BACKEND_OK && state.notes && state.notes.length){
    var gHand = scoreGen;
    (function tryRebuild(n){
      if (gHand !== scoreGen) return;                 /* 又换谱了，这次别补了 */
      if (editBusy){                                  /* 上一首的重排还在路上：等它作废再补 */
        if (n < 24) setTimeout(function(){ tryRebuild(n + 1) }, 250);
        return;
      }
      rebuildScore(null, true);
    })(0);
  }
}

/* ---------- v0.41.0：转谱任务队列（可见 / 精准取消 / 拖动排序） ----------
   · 正在跑的放 JOB.cur（JOB.running 指向同一个 item）；等待中的按顺序放 JOB.queue。
   · 新拖进来的音频不再顶掉正在跑的，而是排到队尾；可以单独取消任一排队项（不碰正在跑的），
     也可以拖 ⋮⋮ 手柄调整还没开始转的任务顺序。 */
function _qHtmlEsc(s){
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function _qFindQueued(id){
  for (var i = 0; i < JOB.queue.length; i++) if (JOB.queue[i].id === id) return i;
  return -1;
}
function cancelQueuedItem(id){
  var i = _qFindQueued(id);
  if (i < 0) return false;
  var it = JOB.queue.splice(i, 1)[0];
  if (it.status !== 'queued') return false;
  it.status = 'cancelled';
  if (it._resolve) { try { it._resolve({ cancelled: true }) } catch (e) {} }
  renderQueue();
  return true;
}
function renderQueue(){
  var box = document.getElementById('jobQueue');
  if (!box) return;
  var run = (JOB.running && JOB.running.status === 'running') ? JOB.running : null;
  var q = JOB.queue;
  if (!run && !q.length){ box.classList.remove('on'); box.innerHTML = ''; box._qSeen = null; return; }
  box.classList.add('on');
  /* v0.54.0：第一次出现的行带 .qnew 进场；已见过的行不重复闪 */
  var seen = box._qSeen || (box._qSeen = {});
  var h = '';
  if (run){
    var rNew = seen[run.id] ? '' : ' qnew';
    seen[run.id] = 1;
    h += '<div class="qrow running' + rNew + '" data-qid="' + _qHtmlEsc(run.id) + '">' +
         '<span class="qdot"></span><span class="qname">' + _qHtmlEsc(run.name) + '</span>' +
         '<span class="qtag">正在转谱</span>' +
         '<button class="qcbtn" type="button" data-qact="cancel-run">停止</button></div>';
  }
  for (var i = 0; i < q.length; i++){
    var it = q[i];
    var qNew = seen[it.id] ? '' : ' qnew';
    seen[it.id] = 1;
    h += '<div class="qrow queued' + qNew + '" data-qid="' + _qHtmlEsc(it.id) + '">' +
         '<span class="qhandle" title="按住拖动调整顺序">⋮⋮</span>' +
         '<span class="qidx">' + (i + 1) + '</span>' +
         '<span class="qname">' + _qHtmlEsc(it.name) + '</span>' +
         '<span class="qtag">排队中</span>' +
         '<button class="qcbtn" type="button" data-qact="cancel-queued">取消</button></div>';
  }
  if (q.length > 1) h += '<div class="qtip">按住 ⋮⋮ 拖动可调整排队顺序，取消只移除对应那一份</div>';
  box.innerHTML = h;
}
/* 指针拖动（鼠标 / 触摸通用）：只拖 .queued 行，running 行不参与排序 */
var _QD = null;
function _qMove(e){
  if (!_QD) return;
  if (!_QD.moved && Math.abs(e.clientY - _QD.startY) < 5) return;
  if (!_QD.moved){ _QD.moved = true; if (_QD.el) _QD.el.classList.add('dragging'); }
  var box = document.getElementById('jobQueue');
  if (!box || !_QD.el) return;
  var rows = Array.prototype.slice.call(box.querySelectorAll('.qrow.queued'));
  var ref = null;
  for (var i = 0; i < rows.length; i++){
    var r = rows[i];
    if (r === _QD.el) continue;
    var rc = r.getBoundingClientRect();
    if (e.clientY < rc.top + rc.height / 2){ ref = r; break; }
  }
  if (ref){
    if (_QD.el.nextElementSibling !== ref) box.insertBefore(_QD.el, ref);
  } else {
    var last = null;
    for (var j = rows.length - 1; j >= 0; j--) if (rows[j] !== _QD.el){ last = rows[j]; break; }
    if (last && last.nextElementSibling !== _QD.el) box.insertBefore(_QD.el, last.nextSibling);
  }
  if (e.cancelable) e.preventDefault();
}
function _qUp(){
  if (!_QD) return;
  var d = _QD; _QD = null;
  document.removeEventListener('pointermove', _qMove);
  document.removeEventListener('pointerup', _qUp);
  document.removeEventListener('pointercancel', _qUp);
  if (d.el) d.el.classList.remove('dragging');
  if (d.moved){
    var box = document.getElementById('jobQueue');
    if (box){
      var map = {};
      for (var i = 0; i < JOB.queue.length; i++) map[JOB.queue[i].id] = JOB.queue[i];
      var rows = Array.prototype.slice.call(box.querySelectorAll('.qrow.queued'));
      var nq = [];
      for (var k = 0; k < rows.length; k++){
        var it = map[rows[k].dataset.qid];
        if (it) nq.push(it);
      }
      /* 防御：DOM 丢了的项按原序补回末尾 */
      for (var j = 0; j < JOB.queue.length; j++){
        if (nq.indexOf(JOB.queue[j]) < 0) nq.push(JOB.queue[j]);
      }
      JOB.queue = nq;
    }
    renderQueue();
    /* v0.54.0：松手后给被拖的那一行一个轻回弹（qsettle），让落位不突兀 */
    if (box && d.qid){
      var rows2 = box.querySelectorAll('.qrow');
      for (var s = 0; s < rows2.length; s++){
        if (rows2[s].dataset && rows2[s].dataset.qid === d.qid){ rows2[s].classList.add('qsettle'); break }
      }
    }
  }
}
/* v0.75.0：WebView/页面卸载时强制停掉本地 Worker 并放掉队列锁，
   防止一打开新页面/重新进 APP 就还挂着上一轮的内存或任务。 */
window.addEventListener('pagehide', function(){
  try {
    var localActive = !!(JOB.cur && String(JOB.cur.job || '').indexOf('local') === 0);
    if (localActive) JOB.seq++;
    try { bpAbort(); } catch (e) {}
    if (localActive){
      if (JOB.running){ JOB.running.status = 'cancelled'; JOB.running = null; }
      JOB.cur = null;
    }
  } catch (e) {}
});

function initJobQueueUI(){
  var box = document.getElementById('jobQueue');
  if (!box || box._qBound) return;
  box._qBound = true;
  box.addEventListener('click', function(e){
    var b = e.target && e.target.closest ? e.target.closest('.qcbtn') : null;
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    var act = b.getAttribute('data-qact');
    var row = b.closest('.qrow');
    if (act === 'cancel-queued' && row){
      cancelQueuedItem(row.dataset.qid);
    } else if (act === 'cancel-run'){
      cancelActiveJob();
    }
  });
  box.addEventListener('pointerdown', function(e){
    var hd = e.target && e.target.closest ? e.target.closest('.qhandle') : null;
    if (!hd) return;
    var row = hd.closest('.qrow.queued');
    if (!row) return;
    e.preventDefault();
    _QD = { qid: row.dataset.qid, el: row, startY: e.clientY, moved: false };
    document.addEventListener('pointermove', _qMove, { passive: false });
    document.addEventListener('pointerup', _qUp);
    document.addEventListener('pointercancel', _qUp);
  });
}
function enqueueAudioFile(file){
  var item = {
    id: 'q' + (++JOB.qseq) + '_' + Date.now().toString(36),
    file: file,
    name: file.name.replace(/\.[^.]+$/, '') || file.name,
    eng: (document.getElementById('engineSel') || {}).value || 'auto',
    sep: (document.getElementById('sepSel') || {}).value || 'none',
    md: (document.getElementById('refineChk') || {}).value || 'fast',
    status: 'queued',
    _resolve: null
  };
  var p = new Promise(function(resolve){ item._resolve = resolve });
  JOB.queue.push(item);
  renderQueue();
  pumpQueue();
  return p;
}
function pumpQueue(){
  /* v0.75.0：只把真正 running 的任务当锁；已取消/已结束但没来得及清掉的残留
     不能再锁死队列（否则界面没有任何任务，却永远转不了谱）。 */
  if (JOB.running && JOB.running.status === 'running') return;
  if (JOB.running) JOB.running = null;
  var next = null;
  while (JOB.queue.length){
    var cand = JOB.queue.shift();
    if (cand.status === 'queued'){ next = cand; break; }
  }
  if (!next){ renderQueue(); return; }
  next.status = 'running';
  JOB.running = next;
  renderQueue();
  Promise.resolve().then(function(){ return runAudioItem(next); }).then(function(res){
    if (next._resolve) { try { next._resolve(res || { ok: true }) } catch (e) {} }
    if (res && res.cancelled){ next.status = 'cancelled'; }
    else { next.status = 'done'; }
  }).catch(function(err){
    next.status = 'error';
    if (next._resolve) { try { next._resolve({ error: err }) } catch (e) {} }
    console.error(err);
    if (!(err && err.cancelled)){
      setProgress(1, '✕ ' + (err.message || '出错了'));
      var bf = document.getElementById('barFill');
      if (bf) bf.style.background = 'linear-gradient(90deg,#FF9AA8,#F5C87A)';
      setTimeout(function(){
        if (bf) bf.style.background = '';
        hideProgress();
      }, 6000);
    }
  }).then(function(){
    var wasCurrent = (JOB.running === next);
    if (wasCurrent) JOB.running = null;
    if (JOB.cur && JOB.cur.item === next){ JOB.cur = null; showCancelBtn(false); }
    /* v0.75.0：用户已取消并放走队列后，旧任务晚到的收尾不能停掉新任务的灯带 */
    if (wasCurrent){
      stopPipe();
      renderQueue();
    }
    setTimeout(pumpQueue, 40);
  });
}
async function runAudioItem(item){
  var file = item.file, name = item.name;
  stopAudio();
  if (await probeBackend()){
    JOB.seq++;
    var myJobSeq = JOB.seq;
    var job = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var ctl = { xhr: null, cancelled: false };
    JOB.cur = { job: job, ctl: ctl, item: item };
    showCancelBtn(true);
    var fd = new FormData();
    fd.append('file', file);
    var eng = item.eng || 'auto', sep = item.sep || 'none', md = item.md || 'fast';
    startPipe(job);
    var qs = 'job=' + job + '&engine=' + encodeURIComponent(eng) +
             '&separate=' + encodeURIComponent(sep) + '&mode=' + encodeURIComponent(md);
    var data = null, tries = 0;
    var stale = function(){ return myJobSeq !== JOB.seq || ctl.cancelled || item.status === 'cancelled' };
    try {
      while (true){
        if (stale()) return { cancelled: true };
        try {
          data = await postForm(apiUrl('api/transcribe?' + qs), fd, function(frac){
            if (stale()) return;
            drawPipe('upload', '上传音频 ' + Math.round(frac * 100) + '%', null, 0);
          }, ctl);
          break;
        } catch (e1){
          if (stale()) return { cancelled: true };
          var msg1 = e1.message || '';
          if (msg1.indexOf('409') >= 0 && tries < 12){
            tries++;
            pipeHold = true;
            pipeSeen = {}; pipeIdx = -1;
            var waited = 0;
            while (waited < 900){
              if (stale()) return { cancelled: true };
              var hh = null;
              try { hh = await (await apiFetch('api/health', { cache: 'no-store' }, 1500)).json() } catch (_) {}
              if (stale()) return { cancelled: true };
              if (!hh || !hh.busy) break;
              var bs = Math.round(hh.busySec || 0);
              var qmsg = '后端正在处理另一份任务（已跑 ' + bs + ' 秒），本份排队等待中…（点「取消」可放弃）';
              setProgress(0.04, qmsg);
              drawPipe('upload', qmsg, null, 0);
              await new Promise(function(r){ setTimeout(r, 1200) });
              waited += 1.2;
            }
            if (stale()) return { cancelled: true };
            fd = new FormData();
            fd.append('file', file);
            pipeHold = false;
            continue;
          }
          throw e1;
        }
      }
    } finally {
      if (JOB.cur && JOB.cur.job === job){ JOB.cur = null; showCancelBtn(false); }
    }
    if (stale()) return { cancelled: true };
    stopPipe();
    if (!data) throw new Error('后端返回空');
    drawPipe('done', data.cached ? '命中缓存' : '转谱完成');
    setProgress(0.97, '渲染谱面…');
    applyBackendResult(data, name);
    hideProgress();
    return { ok: true, data: data };
  } else {
    /* v0.68.0：本地复音识别也走统一取消通道：队列「停止」/ 取消按钮 → 立刻 terminate Worker */
    JOB.seq++;
    var mySeqL = JOB.seq;
    var ctlL = { xhr: null, cancelled: false };
    var jobL = 'local' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    var tmpL = null;
    var closeDec = function(){ try { if (tmpL && tmpL.close) tmpL.close() } catch (e) {} tmpL = null; };
    JOB.cur = { job: jobL, ctl: ctlL, item: item,
                 abort: function(){ try { bpAbort() } catch (e) {} closeDec(); } };
    showCancelBtn(true);
    var staleL = function(){ return mySeqL !== JOB.seq || ctlL.cancelled || item.status === 'cancelled' };
    try {
      setProgress(0.06, '解码音频…');
      var ab = await _decodeAudioForRecognize(file, function(ac){ tmpL = ac; });
      if (staleL()) return { cancelled: true };
      drawWave(ab);
      setProgress(0.12, '本地识别（高精度模型首次加载稍慢）…');
      await new Promise(function(r){ setTimeout(r, 30) });
      var res = await detectAudio(ab, function(p, l){ if (!staleL()) setProgress(p, l || '本地复音识别…') }, staleL);
      if (staleL()) return { cancelled: true };
      setProgress(0.95, '排版中…');
      finish(res.notes, { title: name, bpm: res.bpm,
                          engine: res.engine === 'hft' ? '本地高精度识别（hFT）' : (res.engine === 'poly' ? '本地复音识别' : '本地单声部识别') });
      hideProgress();
      return { ok: true, local: true };
    } catch (e){
      if ((e && e.cancelled) || staleL()) return { cancelled: true };
      throw e;
    } finally {
      if (JOB.cur && JOB.cur.job === jobL){ JOB.cur = null; showCancelBtn(false); }
      closeDec();
    }
  }
}
function handleFiles(list){
  var arr = Array.prototype.slice.call(list || []);
  for (var i = 0; i < arr.length; i++){
    try {
      var pr = handleFile(arr[i]);
      if (pr && pr.catch) pr.catch(function(e){ console.error(e) });
    } catch (e) { console.error(e); }
  }
}

async function handleFile(file){
  var myJobSeq = 0;
  var _ext0 = (file.name.split('.').pop() || '').toLowerCase();
  var _OK0 = ['mid','midi','wav','mp3','m4a','ogg','flac','aac','webm','mp4'];
  if (_OK0.indexOf(_ext0) >= 0 && _ext0 !== 'mid' && _ext0 !== 'midi'){
    return enqueueAudioFile(file);          /* v0.41.0：音频进队列，不再顶掉正在跑的 */
  }
  try{
    stopAudio();                 /* v0.24.0：拖新文件进来，旧曲的试听立刻停 */
    var hadPrev = !!JOB.cur;    /* v0.24.2：上一份还没转完 → 直接取消（并通知后端停掉），不等它跑完 */
    if (JOB.cur) cancelActiveJob(false);
    document.getElementById('result').classList.remove('on');
    document.getElementById('wave').style.display = 'none';
    var name = file.name.replace(/\.[^.]+$/, '');
    var ext = (file.name.split('.').pop() || '').toLowerCase();

    var OKEXT = ['mid','midi','wav','mp3','m4a','ogg','flac','aac','webm','mp4'];
    if (OKEXT.indexOf(ext) < 0){
      throw new Error('不认识的格式 .' + (ext || '?') + '，请给 MIDI 或音频（wav/mp3/m4a/ogg/flac）');
    }

    if (ext === 'mid' || ext === 'midi'){
      setProgress(0.25, '读取 MIDI…');
      var buf = await file.arrayBuffer();
      setProgress(0.55, '解析音轨…');
      var parsed = parseMidi(buf);
      var bpm = pickTempo(parsed.tempos, parsed.division);
      setProgress(0.85, '量化音符…');
      // 有四分之一拍以外的三联音，十六分网格会把它们揉成 1-2-1，
      // 这时换成 12 格/拍；纯二分的曲子仍走 4 格，谱面符值更干净。
      var useTrip = detectTriplet(parsed.raw, parsed.division);
      // 有三连音 → 12 格/拍（能同时装十六分和三连音）。
      // 没有三连音但有三十二分位置 → 8 格/拍。4 格装不下三十二分，
      // 会把时值翻倍、把相邻音用连音线串起来，谱面糊成一片。
      var useFine = !useTrip && detectFineGrid(parsed.raw, parsed.division);
      var sub = useTrip ? 12 : (useFine ? 8 : 4);
      var unitNotes = midiToUnitNotes(parsed.raw, parsed.division, sub);
      setProgress(1, '排版中…');
      finish(unitNotes, { title: name, bpm: bpm,
                          timeSig: pickTimeSig(parsed.timeSigs),
                          keySig: pickKeySig(parsed.keySigs),
                          gsub: sub });
      hideProgress();
      // MIDI 是纯前端解析，本身没有 MusicXML，「专业谱面」标签会一直是空的。
      // 借一次 /api/rebuild（和在线改谱同一个接口）请后端补出 MusicXML / 简谱。
      // 不 await：本地 ABC 已经先渲出来了，后端结果到了再替换，用户不用干等。
      // 后端没起来时这里会静默失败，五线谱和简谱照样能用。
      // autoSave=true：这是用户刚拖进来的 MIDI，值得在曲谱库里留一份。
      /* v0.24.0：上一首的 /api/rebuild 还在路上（editBusy）时等它作废再补，不然这次重排直接被 return 掉 */
      var gMid = scoreGen;
      if (BACKEND_OK !== false){
        (function tryRb(n){
          if (gMid !== scoreGen) return;
          if (editBusy){ if (n < 24) setTimeout(function(){ tryRb(n + 1) }, 250); return; }
          rebuildScore(null, true, true);
        })(0);
      }
      setTimeout(warmReal, 900);     /* v0.23.0：拖 MIDI 进来也趁闲时预热音色，点试听不用等 */

    } else if (await probeBackend()){
      /* v0.24.2：记任务序号 + 注册 JOB.cur（「取消」按钮与「拖新文件自动取消旧的」都靠它） */
      JOB.seq++;
      myJobSeq = JOB.seq;
      var job = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      var ctl = { xhr: null, cancelled: false };
      JOB.cur = { job: job, ctl: ctl };
      showCancelBtn(true);
      var fd = new FormData();
      fd.append('file', file);
      var eng = (document.getElementById('engineSel') || {}).value || 'auto';
      var sep = (document.getElementById('sepSel') || {}).value || 'none';
      var md = (document.getElementById('refineChk') || {}).value || 'fast';
      startPipe(job);
      var qs = 'job=' + job + '&engine=' + encodeURIComponent(eng) +
               '&separate=' + encodeURIComponent(sep) + '&mode=' + encodeURIComponent(md);
      var data = null, tries = 0;
      var stale = function(){ return myJobSeq !== JOB.seq || ctl.cancelled };
      try {
        while (true){
          if (stale()) return;
          try {
            data = await postForm(apiUrl('api/transcribe?' + qs), fd, function(frac){
              if (stale()) return;
              drawPipe('upload', '上传音频 ' + Math.round(frac * 100) + '%', null, 0);
            }, ctl);
            break;
          } catch (e1){
            if (stale()) return;                 /* 已点取消 / 已被新文件顶掉：静默退出 */
            var msg1 = e1.message || '';
            if (msg1.indexOf('409') >= 0 && tries < 12){
              /* 后端同一时刻只跑一个任务。以前是死等 5/10/15 秒再撞一次 —— 一首 4 分钟的
                 歌转谱要 200 秒以上，三次撞完必然还是 409，用户看到的就是「报错」。
                 改成贴着 /api/health 的 busySec 实时等：它一闲下来立刻重试，不猜时间。
                 v0.24.2：等待期间也可取消（1.2 s 一步轮询，随时能走）。 */
              tries++;
              pipeHold = true;
              pipeSeen = {}; pipeIdx = -1;
              var waited = 0;
              while (waited < 900){
                if (stale()) return;
                var hh = null;
                try { hh = await (await apiFetch('api/health', { cache: 'no-store' }, 1500)).json() } catch (_) {}
                if (stale()) return;
                if (!hh || !hh.busy) break;
                var bs = Math.round(hh.busySec || 0);
                /* 上一份是我们刚叫停的 → 文案别写「处理上一份」，写「正在停止」，否则用户以为没取消成功。
                   注意后面紧跟 drawPipe：它会把 progLabel 覆盖成自己的 label，所以两处必须给同一句文案。 */
                var qmsg = hadPrev
                  ? '正在停止上一份（它已跑 ' + bs + ' 秒），本份马上开始…（点「取消」可放弃）'
                  : '后端正在处理上一份（已跑 ' + bs + ' 秒），本份排队中，转完自动开始…（点「取消」可放弃）';
                setProgress(0.04, qmsg);
                drawPipe('upload', qmsg, null, 0);
                await new Promise(function(r){ setTimeout(r, 1200) });
                waited += 1.2;
              }
              if (stale()) return;
              fd = new FormData();
              fd.append('file', file);
              pipeHold = false;
              continue;
            }
            throw e1;
          }
        }
      } finally {
        if (JOB.cur && JOB.cur.job === job){ JOB.cur = null; showCancelBtn(false); }
      }
      if (myJobSeq !== JOB.seq) return;
      stopPipe();
      if (!data) throw new Error('后端返回空');
      drawPipe('done', data.cached ? '命中缓存' : '转谱完成');
      setProgress(0.97, '渲染谱面…');
      applyBackendResult(data, name);
      hideProgress();

    } else {
      setProgress(0.08, '解码音频…');
      var AC = window.AudioContext || window.webkitAudioContext;
      var tmp = new AC();
      var ab = await tmp.decodeAudioData(await file.arrayBuffer());
      drawWave(ab);
      setProgress(0.15, '本地识别（高精度模型首次加载稍慢）…');
      await new Promise(function(r){ setTimeout(r, 30) });
      var res = await detectAudio(ab, function(p, l){ setProgress(p, l || '本地复音识别…') });
      setProgress(0.95, '排版中…');
      finish(res.notes, { title: name, bpm: res.bpm,
                          engine: res.engine === 'hft' ? '本地高精度识别（hFT）' : (res.engine === 'poly' ? '本地复音识别' : '本地单声部识别') });
      hideProgress();
      try{ tmp.close() }catch(e){}
    }
  } catch(err){
    stopPipe();
    /* v0.24.2：已点取消 / 已被新任务顶掉 → 静默退出，不要往进度区写「✕ …」抢新任务的灯带 */
    if ((err && err.cancelled) || (myJobSeq && myJobSeq !== JOB.seq)) return;
    console.error(err);
    setProgress(1, '✕ ' + (err.message || '出错了'));   /* 走 setProgress 才会把进度区亮出来 */
    document.getElementById('barFill').style.background = 'linear-gradient(90deg,#FF9AA8,#F5C87A)';
    setTimeout(function(){
      document.getElementById('barFill').style.background = '';
      hideProgress();
    }, 6000);
  }
}

/* ---------- 9.5 曲谱库 ---------- */
function _fmtSec(s){
  s = Math.round(s || 0);
  var m = Math.floor(s / 60), r = s % 60;
  return m ? (m + ' 分 ' + (r < 10 ? '0' : '') + r + ' 秒') : (r + ' 秒');
}
function _fmtWhen(t){
  if (!t) return '—';
  var d = new Date(t * 1000);
  var p = function(x){ return (x < 10 ? '0' : '') + x };
  var now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()
      && d.getDate() === now.getDate()){
    return '今天 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

var _histCache = [];
var _histLoading = false;

/* ---------- v0.46.0 手机离线版：本地曲谱库（IndexedDB） ----------
   纯静态托管 / PWA 没有后端，曲谱就存在手机浏览器本地的 pickscore_local 库里：
   导入 MIDI 或本地音频识别完成后自动存一份；曲谱库支持打开、改名、删除和搜索/日期筛选。
   数据只在本机，不上传；清除浏览器数据会一起清掉。 */
var LOCAL_DB = 'pickscore_pwa', LOCAL_STORE = 'scores';
var _localDbPromise = null;
function _localDb(){
  if (_localDbPromise) return _localDbPromise;
  _localDbPromise = new Promise(function(res, rej){
    if (!window.indexedDB) return rej(new Error('IndexedDB 不可用'));
    var rq = indexedDB.open(LOCAL_DB, 1);
    rq.onupgradeneeded = function(){
      var db = rq.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE)) db.createObjectStore(LOCAL_STORE, { keyPath: 'id' });
    };
    rq.onsuccess = function(){ res(rq.result) };
    rq.onerror = function(){ rej(rq.error || new Error('打开本地曲库失败')) };
  });
  return _localDbPromise;
}
function _localAll(){
  return _localDb().then(function(db){
    return new Promise(function(res, rej){
      var tx = db.transaction(LOCAL_STORE, 'readonly');
      var rq = tx.objectStore(LOCAL_STORE).getAll();
      rq.onsuccess = function(){ res(rq.result || []) };
      rq.onerror = function(){ rej(rq.error || new Error('读取本地曲库失败')) };
    });
  });
}
function _localGet(id){
  return _localDb().then(function(db){
    return new Promise(function(res, rej){
      var tx = db.transaction(LOCAL_STORE, 'readonly');
      var rq = tx.objectStore(LOCAL_STORE).get(id);
      rq.onsuccess = function(){ res(rq.result || null) };
      rq.onerror = function(){ rej(rq.error || new Error('读取失败')) };
    });
  });
}
function _localPut(blob){
  return _localDb().then(function(db){
    return new Promise(function(res, rej){
      var tx = db.transaction(LOCAL_STORE, 'readwrite');
      tx.objectStore(LOCAL_STORE).put(blob);
      tx.oncomplete = function(){ res(blob.id) };
      tx.onerror = function(){ rej(tx.error || new Error('保存本地曲谱失败')) };
      tx.onabort = function(){ rej(tx.error || new Error('保存被中止')) };
    });
  });
}
function _localDelete(id){
  return _localDb().then(function(db){
    return new Promise(function(res, rej){
      var tx = db.transaction(LOCAL_STORE, 'readwrite');
      tx.objectStore(LOCAL_STORE).delete(id);
      tx.oncomplete = function(){ res(true) };
      tx.onerror = function(){ rej(tx.error || new Error('删除失败')) };
    });
  });
}
function _localMeta(blob){
  var r = blob.result || {};
  var notes = r.notes || [];
  return {
    id: blob.id,
    title: blob.title || '未命名',
    noteCount: notes.length,
    keyName: r.keyName || 'C',
    bpm: r.bpm || 100,
    timeSig: r.timeSig || { beats: 4, unit: 4 },
    audioSec: 0,
    updatedAt: blob.updatedAt || blob.createdAt || 0,
    createdAt: blob.createdAt || 0,
    sizeKB: Math.max(1, Math.round(JSON.stringify(blob).length / 1024)),
    shared: false,
    local: true
  };
}
function _localRefreshCache(){
  return _localAll().then(function(blobs){
    _histCache = blobs.map(_localMeta).sort(function(a, b){
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return _histCache;
  });
}
function _localLoadHist(){
  _histLoading = true;
  var box = document.getElementById('histList');
  if (box) box.innerHTML = '<div class="hist-empty">读取中…</div>';
  return _localRefreshCache().then(function(){
    _histLoading = false;
    drawHist();
  }).catch(function(e){
    _histLoading = false;
    var hc = document.getElementById('histCount');
    if (hc) hc.textContent = '';
    if (box) box.innerHTML = '<div class="hist-empty">本地曲库不可用：' + (e && e.message ? e.message : e) +
      '<br>可能是浏览器隐私模式禁用了本地存储。</div>';
  });
}
function localSaveCurrent(){
  if (!state.abc || !state.notes || !state.notes.length) return Promise.resolve('');
  var oldId = (state.scoreId && state.scoreId.indexOf('loc') === 0) ? state.scoreId : '';
  return (oldId ? _localGet(oldId) : Promise.resolve(null)).then(function(old){
    var now = Math.floor(Date.now() / 1000);
    var id = oldId || ('loc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    var blob = {
      id: id,
      title: state.title || '未命名',
      createdAt: (old && old.createdAt) || now,
      updatedAt: now,
      result: {
        abc: state.abc,
        notes: state.notes,
        bpm: state.bpm || 100,
        keyName: state.keyName || 'C',
        keyFifths: state.keyFifths || 0,
        timeSig: state.timeSig || { beats: 4, unit: 4 },
        gridSubdiv: state.gridSubdiv || 4,
        totalUnits: state.duration || 0,
        hand: state.handMode || 'both',
        barsPerLine: state.barsPerLine || 0,
        handSpan: state.handSpan || 12,
        finger: !!state.finger,
        jpEnsemble: normJpEnsemble(state.jpEnsemble || 1),
        jianpuSvg: null,
        lyrics: state.lyrics || '',
        marks: state.marks || null,
        chords: state.chords || [],
        pedals: state.pedals || [],
        tempos: state.tempos || null,
        gridTimes: state.gridTimes || null,
        engine: 'local',
        engineLabel: '本地 PWA',
        scoreId: id
      }
    };
    return _localPut(blob).then(function(){
      state.scoreId = id;
      return _localRefreshCache().then(function(){
        if (document.getElementById('histList')) drawHist();
        return id;
      });
    });
  }).catch(function(e){
    console.warn('本地曲库保存失败', e);
    return '';
  });
}
function localOpenHistScore(id, my){
  var box = document.getElementById('histList');
  return _localGet(id).then(function(blob){
    if (my !== _histOpenSeq) return;
    if (!blob) throw new Error('本地曲谱不存在');
    if (box) box.style.opacity = '';
    var res = blob.result || {};
    res.scoreId = blob.id;
    res.shareToken = '';
    applyBackendResult(res, blob.title);
    drawHist();
    var sec = document.getElementById('result');
    if (sec) sec.scrollIntoView({ behavior: _scrollBehavior(), block: 'start' });
  }).catch(function(e){
    if (my !== _histOpenSeq) return;
    if (box) box.style.opacity = '';
    alert('这条谱打不开：' + (e && e.message ? e.message : e));
  });
}

function loadHist(){
  var box = document.getElementById('histList');
  if (!box || _histLoading) return;
  if (BACKEND_OK === null){
    probeBackend().then(function(){ loadHist() });
    return;
  }
  if (BACKEND_OK === false){ _localLoadHist(); return; }
  _histLoading = true;
  box.innerHTML = '<div class="hist-empty">读取中…</div>';
  apiFetch('/api/scores', { cache: 'no-store' }, 8000)
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
    .then(function(j){
      _histLoading = false;
      _histCache = j.items || [];
      drawHist();
    })
    .catch(function(e){
      _histLoading = false;
      var hc = document.getElementById('histCount');
      if (hc) hc.textContent = '';
      box.innerHTML = '<div class="hist-empty">读不出来：' + e.message +
        '<br>确认电脑后端在跑，或点右上角「连接电脑」检查地址</div>';
    });
}

/* v0.34.2：曲谱库搜索 + 日期筛选。
   · 搜索：按曲名包含匹配，忽略大小写；空格分隔多个词时要求全部包含（AND）。
   · 日期：按条目日期（updatedAt || createdAt，和列表里显示的时间一致）落在 [from, to] 之间；
     from / to 用本地时区的 YYYY-MM-DD 字符串比较，只填一端也可以。 */
var _histFilter = { q: '', from: '', to: '' };
function _histDayKey(ts){
  if (!ts) return '';
  var d = new Date(ts * 1000);
  function p(n){ return n < 10 ? '0' + n : '' + n }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function _histTodayKey(){ return _histDayKey(Date.now() / 1000) }
function _histShiftKey(days){
  var d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days);
  return _histDayKey(d.getTime() / 1000);
}
function histFiltered(){
  var q = String(_histFilter.q || '').trim().toLowerCase();
  var kws = q ? q.split(/\s+/) : [];
  var from = _histFilter.from || '', to = _histFilter.to || '';
  return _histCache.filter(function(it){
    if (kws.length){
      var t = String(it.title || '未命名').toLowerCase();
      for (var i = 0; i < kws.length; i++) if (t.indexOf(kws[i]) < 0) return false;
    }
    if (from || to){
      var k = _histDayKey(it.updatedAt || it.createdAt);
      if (!k) return false;
      if (from && k < from) return false;
      if (to && k > to) return false;
    }
    return true;
  });
}
function syncHistFilterUI(){
  var cnt = document.getElementById('histCount');
  var items = histFiltered();
  var active = !!(_histFilter.q.trim() || _histFilter.from || _histFilter.to);
  if (cnt) cnt.textContent = _histCache.length ? (active ? '匹配 ' + items.length + ' / 共 ' + _histCache.length + ' 首' : '共 ' + _histCache.length + ' 首') : '';
  var x = document.getElementById('histSearchClear');
  var si = document.getElementById('histSearch');
  if (x) x.hidden = !(si && si.value);
  var tk = _histTodayKey();
  document.querySelectorAll('.hist-chip[data-range]').forEach(function(b){
    var r = b.getAttribute('data-range'), f = '';
    if (r === 'today') f = tk;
    else if (r === '7') f = _histShiftKey(6);
    else if (r === '30') f = _histShiftKey(29);
    b.classList.toggle('on', !!(_histFilter.from && _histFilter.from === f && _histFilter.to === tk));
  });
}
function applyHistFilter(){
  var q = document.getElementById('histSearch'), f = document.getElementById('histFrom'), t = document.getElementById('histTo');
  _histFilter.q = q ? q.value : '';
  _histFilter.from = f ? f.value : '';
  _histFilter.to = t ? t.value : '';
  drawHist();
}
function clearHistFilter(){
  ['histSearch', 'histFrom', 'histTo'].forEach(function(id){ var el = document.getElementById(id); if (el) el.value = '' });
  applyHistFilter();
}
function setHistRange(kind){
  var tk = _histTodayKey(), f = tk;
  if (kind === '7') f = _histShiftKey(6);
  else if (kind === '30') f = _histShiftKey(29);
  var fe = document.getElementById('histFrom'), te = document.getElementById('histTo');
  if (fe) fe.value = f;
  if (te) te.value = tk;
  applyHistFilter();
}

function drawHist(){
  var box = document.getElementById('histList');
  if (!box) return;
  var _q = document.getElementById('histSearch'), _f = document.getElementById('histFrom'), _t = document.getElementById('histTo');
  if (_q) _histFilter.q = _q.value;
  if (_f) _histFilter.from = _f.value;
  if (_t) _histFilter.to = _t.value;
  var all = _histCache;
  if (!all.length){
    syncHistFilterUI();
    box.innerHTML = '<div class="hist-empty">还没有记录。转一首就会自动出现。</div>';
    return;
  }
  var items = histFiltered();
  syncHistFilterUI();
  if (!items.length){
    var badRange = _histFilter.from && _histFilter.to && _histFilter.from > _histFilter.to;
    box.innerHTML = '<div class="hist-empty">' + (badRange
      ? '起始日期晚于结束日期，请调整日期范围。'
      : '没有匹配的曲谱。<br>换个关键词或清空日期筛选试试。') + '</div>';
    return;
  }
  box.innerHTML = '';
  items.forEach(function(it){
    var row = document.createElement('div');
    row.className = 'hist-row';

    var main = document.createElement('div');
    main.className = 'hr-main';
    var ti = document.createElement('div');
    ti.className = 'hr-title';
    ti.textContent = it.title || '未命名';
    if (state.scoreId && state.scoreId === it.id){
      var cur = document.createElement('span');
      cur.className = 'hist-cur';
      cur.textContent = '当前';
      ti.appendChild(cur);
    }
    if (it.shared){                       // v0.35.0：已开启分享的谱标一下
      var shr = document.createElement('span');
      shr.className = 'hr-shared';
      shr.textContent = '已分享';
      ti.appendChild(shr);
    }
    var me = document.createElement('div');
    me.className = 'hr-meta';
    me.innerHTML = [
      '<span><b>' + (it.noteCount || 0) + '</b> 音</span>',
      '<span>' + (it.keyName || '—') + '</span>',
      '<span><b>' + (it.bpm || '—') + '</b> BPM</span>',
      '<span>' + (it.timeSig && it.timeSig.beats ? (it.timeSig.beats + '/' + it.timeSig.unit) : '—') + '</span>',
      '<span>' + _fmtSec(it.audioSec) + '</span>',
      '<span>' + _fmtWhen(it.updatedAt || it.createdAt) + '</span>',
      '<span>' + (it.sizeKB || 0) + ' KB</span>'
    ].join('');
    main.appendChild(ti);
    main.appendChild(me);
    main.addEventListener('click', function(){ openHistScore(it.id) });

    var act = document.createElement('div');
    act.className = 'hr-act';
    var bOpen = document.createElement('button');
    bOpen.className = 'hb';
    bOpen.textContent = '打开';
    bOpen.addEventListener('click', function(){ openHistScore(it.id) });
    var bRen = document.createElement('button');
    bRen.className = 'hb';
    bRen.textContent = '改名';
    bRen.addEventListener('click', function(){ startRenameHist(it, ti) });
    var bSha = document.createElement('button');
    bSha.className = 'hb share';
    bSha.textContent = '分享';
    bSha.title = '生成只读分享链接（别人打开就能看谱、试听）';
    bSha.addEventListener('click', function(e){ e.stopPropagation(); shareScoreById(it); });
    var bDel = document.createElement('button');
    bDel.className = 'hb del';
    bDel.textContent = '删除';
    bDel.addEventListener('click', function(){ delHistScore(it) });
    act.appendChild(bOpen);
    act.appendChild(bRen);
    if (BACKEND_OK !== false) act.appendChild(bSha);
    act.appendChild(bDel);

    row.appendChild(main);
    row.appendChild(act);
    box.appendChild(row);
  });
}

var _histOpenSeq = 0;
function openHistScore(id){
  /* v0.24.0：连点两条谱时只认最后点的那条；并且在点下去的一刻就停掉旧试听，
     不等接口回来（以前旧谱的试听会一直放到曲终）。 */
  var my = ++_histOpenSeq;
  stopAudio();
  var box = document.getElementById('histList');
  if (BACKEND_OK === false){ localOpenHistScore(id, my); return; }
  if (box) box.style.opacity = '.55';
  // v0.48.0：用 no-cache 走 ETag 协商而不是 no-store —— 同一条谱第二次打开只回 304，
  // 浏览器直接复用本地 1–2 MB 的谱面 JSON，不再重新下载和解码。
  apiFetch('/api/scores/' + encodeURIComponent(id), { cache: 'no-cache' }, 12000)
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
    .then(function(blob){
      if (my !== _histOpenSeq) return;           /* 已经点了别的谱：这条迟到的响应作废 */
      if (box) box.style.opacity = '';
      var res = blob.result || {};
      res.scoreId = blob.id;
      res.shareToken = (blob.share && blob.share.token) || '';
      applyBackendResult(res, blob.title);
      drawHist();                                   // 把「当前」标记挪到这一条
      var sec = document.getElementById('result');
      if (sec) sec.scrollIntoView({ behavior: _scrollBehavior(), block: 'start' });
    })
    .catch(function(e){
      if (my !== _histOpenSeq) return;
      if (box) box.style.opacity = '';
      alert('这条谱打不开：' + e.message);
    });
}

/* v0.34.0：曲谱库改名——行内输入框（Enter / 失焦保存，Esc 取消），PATCH /api/scores/{id} 只改 title；
   如果改的正好是当前打开的这首，页面上 resTitle 与导出用的 state.title 一起同步。 */
function startRenameHist(it, ti){
  if (!ti || ti.querySelector('input')) return;
  var old = it.title || '';
  ti.innerHTML = '';
  var inp = document.createElement('input');
  inp.className = 'hr-rename';
  inp.type = 'text';
  inp.value = (old === '未命名') ? '' : old;
  inp.maxLength = 60;
  inp.placeholder = '输入曲名，回车保存';
  inp.setAttribute('aria-label', '曲名');
  ti.appendChild(inp);
  var done = false;
  function finish(save){
    if (done) return;
    done = true;
    var v = (inp.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!save || !v || v === old){ drawHist(); return }
    if (BACKEND_OK === false){
      /* v0.76.0：离线改名同步重建当前页与本地条目里的 ABC / 专业谱面标题，
         重开条目时五线谱、简谱、专业谱面都显示新名字。 */
      var _curLocal = (state.scoreId === it.id);
      if (_curLocal){
        state.title = v;
        var rt0 = document.getElementById('resTitle');
        if (rt0) rt0.textContent = v;
        try { if (state.notes && state.notes.length && typeof _rebuildLocalScore === 'function') _rebuildLocalScore(); } catch (e) {}
      }
      _localGet(it.id).then(function(blob){
        if (!blob) throw new Error('本地曲谱不存在');
        blob.title = v;
        blob.updatedAt = Math.floor(Date.now() / 1000);
        var res = blob.result || (blob.result = {});
        res.title = v;
        if (_curLocal && state.abc){
          res.abc = state.abc;
        } else if (res.notes && res.notes.length && typeof buildAbc === 'function'){
          try {
            var ts = res.timeSig || { beats: 4, unit: 4 };
            var gs = res.gridSubdiv || 4;
            var bl = Math.max(4, Math.round(ts.beats * 4 / ts.unit * gs));
            res.abc = buildAbc(res.notes, {
              title: v, keyName: res.keyName || 'C', keySig: res.keySig || {},
              keyFlat: res.keyFlat || null, bpm: res.bpm || 100, barLen: bl,
              timeSig: ts, gsub: gs, tempoMarks: res.tempoMarks || null
            });
          } catch (e) {}
        }
        /* 旧条目里若带过后端生成的 jianpuSvg / musicxml，里面有旧标题；
           清掉让打开时按新标题本地重排，避免再次显示旧名。 */
        res.jianpuSvg = null;
        res.musicxml = null;
        return _localPut(blob);
      }).then(function(){
        return _localRefreshCache();
      }).then(function(){ drawHist() })
      .catch(function(e){ alert('改名失败：' + (e && e.message ? e.message : e)); drawHist() });
      return;
    }
    apiFetch('/api/scores/' + encodeURIComponent(it.id), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: v })
    }, 8000).then(function(r){
      if (!r.ok) return r.text().then(function(t){ throw new Error(t || ('HTTP ' + r.status)) });
      return r.json();
    }).then(function(j){
      it.title = j.title || v;
      if (state.scoreId === it.id){
        state.title = it.title;
        var rt = document.getElementById('resTitle');
        if (rt) rt.textContent = state.title;
        /* v0.76.0：改名接口回传重渲染后的谱面，当前页五线谱 / 简谱 / 专业谱面
           立即换新标题；以前只改顶部文字，谱头还印着旧名（刷新前旧的 state.title
           还会在下一次改谱 rebuild 时把旧名写回曲谱库）。 */
        if (typeof j.abc === 'string' && j.abc){
          state.abc = j.abc;
          try { renderScore(state.abc) } catch (e) {}
        }
        if (typeof j.jianpuSvg === 'string' && j.jianpuSvg){
          state.jianpuSvg = j.jianpuSvg;
          try { renderJianpuView() } catch (e) {}
        }
        if (typeof j.musicxml === 'string' && j.musicxml){
          state.musicxml = j.musicxml;
          try { if (state.view === 'pro') renderPro() } catch (e) {}
        }
      }
      drawHist();
    }).catch(function(e){ alert('改名失败：' + (e && e.message ? e.message : e)); drawHist() });
  }
  inp.addEventListener('keydown', function(e){
    if (e.key === 'Enter'){ e.preventDefault(); finish(true); inp.blur() }
    else if (e.key === 'Escape'){ e.preventDefault(); finish(false); inp.blur() }
  });
  inp.addEventListener('click', function(e){ e.stopPropagation() });
  inp.addEventListener('blur', function(){ finish(true) });
  setTimeout(function(){ inp.focus(); inp.select() }, 0);
}

function delHistScore(it){
  if (!confirm('删除「' + (it.title || '未命名') + '」？删了就找不回来了。')) return;
  if (BACKEND_OK === false){
    _localDelete(it.id).then(function(){
      if (state.scoreId === it.id) state.scoreId = '';
      _histCache = _histCache.filter(function(x){ return x.id !== it.id });
      drawHist();
    }).catch(function(e){ alert('删除失败：' + (e && e.message ? e.message : e)) });
    return;
  }
  apiFetch('/api/scores/' + encodeURIComponent(it.id), { method: 'DELETE' }, 8000)
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
    .then(function(){
      if (state.scoreId === it.id) state.scoreId = '';
      _histCache = _histCache.filter(function(x){ return x.id !== it.id });
      drawHist();
    })
    .catch(function(e){ alert('删除失败：' + e.message) });
}

/* ---------- 10. 界面绑定 ---------- */
/* ---------- v0.35.0 曲谱分享 ----------
   分享 = 后端给这份谱发一个 12 位只读 token，页面在 /s/{token}；
   打开就能看简谱 / 五线谱 + 点播放试听（只读，不能改谱）。
   因为是本机地址（127.0.0.1），发给别人最稳的是「下载离线分享页」：
   单个 HTML 文件，微信 / QQ 传过去点开就能看简谱、试听。 */
var _shareSid = '';
var _sharePollTimer = null;      // v0.39.1：后台公网发布状态轮询定时器

function _shareStopPoll(){
  if (_sharePollTimer){ clearTimeout(_sharePollTimer); _sharePollTimer = null; }
}

// v0.39.1：轮询 /api/scores/{sid}/share/status —— 公网同步完把提示改成「已生效」，失败则回退本机链接
function _sharePollState(sid, token, title){
  _shareStopPoll();
  var n = 0;
  function tick(){
    var mask = document.getElementById('shareMask');
    if (!mask || mask.hidden || _shareSid !== sid) return;
    apiFetch('/api/scores/' + encodeURIComponent(sid) + '/share/status', null, 5000)
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){
        if (!j || !j.ok){ retry(); return; }
        var mask2 = document.getElementById('shareMask');
        if (!mask2 || mask2.hidden || _shareSid !== sid) return;
        if (j.state === 'ok' || j.state === 'unknown'){
          var st = document.getElementById('shareState');
          if (st) st.textContent = '已开启只读分享 · 公网已生效 · 同一首谱再点分享还是这个链接';
          var tip = document.getElementById('shareTip');
          if (tip) tip.textContent = '公开链接：发给谁都能打开 —— 手机、电脑、微信里点开就能看简谱 / 五线谱、点播放试听，不能改谱。';
          return;
        }
        if (j.state === 'err'){
          openShareModal(sid, token, title, '', j.error || '公网发布失败', false);
          return;
        }
        retry();
      })
      .catch(retry);
  }
  function retry(){
    if (++n >= 25){
      var st = document.getElementById('shareState');
      if (st) st.textContent = '已开启只读分享 · 公网还在同步，稍等几秒再发给别人（也能先用离线分享页）';
      return;
    }
    _sharePollTimer = setTimeout(tick, 1000);
  }
  _sharePollTimer = setTimeout(tick, 900);
}

function _shareOrigin(){
  if (API_BASE) return API_BASE.replace(/\/+$/, '');
  try { if (location.origin && location.origin !== 'null') return location.origin; } catch (e) {}
  return 'http://127.0.0.1:8000';
}

function openShareModal(sid, token, title, pubUrl, pubErr, pending){
  _shareSid = sid || '';
  state.shareToken = (sid && sid === state.scoreId) ? token : state.shareToken;
  var mask = document.getElementById('shareMask');
  if (!mask) return;
  var nameEl = document.getElementById('shareName');
  if (nameEl) nameEl.textContent = title || '未命名';
  var urlEl = document.getElementById('shareUrl');
  var isPub = /^https?:\/\//.test(pubUrl || '');
  var url = isPub ? pubUrl : (_shareOrigin() + '/s/' + token);
  if (urlEl) urlEl.value = url;
  var tipEl = document.getElementById('shareTip');
  if (tipEl){
    tipEl.textContent = isPub
      ? (pending
          ? '公开链接：正在后台同步到公网（一般 5–20 秒生效，好了这里会自动提示）；等不及也可以先用「下载离线分享页」发给别人。'
          : '公开链接：发给谁都能打开 —— 手机、电脑、微信里点开就能看简谱 / 五线谱、点播放试听，不能改谱。')
      : ('当前只是本机链接（只有这台电脑能开）。' + (pubErr ? ('公网发布没成功：' + pubErr + '。') : '') +
         '发给别人请用下面的「下载离线分享页」，或配置 server/.gh_token 后重新点分享生成公网链接。');
  }
  var dl = document.getElementById('shareDl');
  if (dl){
    dl.href = API_BASE + '/s/' + encodeURIComponent(token) + '?dl=1';
    /* v0.72.0：远程隧道下 /s/ 也需要令牌；普通 <a> 带不了请求头，改为带令牌 fetch 成 Blob 下载。 */
    dl.onclick = function(ev){
      if (!API_TOKEN) return;
      try {
        ev.preventDefault();
        fetch(dl.href, { cache: 'no-store', headers: _tokenHeaders() }).then(function(r){
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        }).then(function(b){
          var u = URL.createObjectURL(b);
          var a = document.createElement('a');
          a.href = u; a.download = (title || '谱刻分享') + '.html';
          document.body.appendChild(a); a.click();
          setTimeout(function(){ try { a.remove(); URL.revokeObjectURL(u); } catch (e) {} }, 2000);
        }).catch(function(){ alert('下载失败：远程连接可能已关闭，请在电脑端重新开启后扫码'); });
      } catch (e) {}
    };
  }
  var op = document.getElementById('shareOpen');
  if (op) op.onclick = function(){ window.open(url, '_blank', 'noopener'); };
  var st = document.getElementById('shareState');
  if (st) st.textContent = isPub
    ? (pending
        ? '已开启只读分享 · 正在同步到公网，几秒后生效…'
        : '已开启只读分享 · 公网已生效 · 同一首谱再点分享还是这个链接')
    : '已开启只读分享 · 仅本机可打开 · 同一首谱再点分享还是这个链接';
  var un = document.getElementById('shareUnshare');
  if (un){ un.hidden = false; un.disabled = false; un.textContent = '取消分享'; }
  var cp = document.getElementById('shareCopy');
  if (cp) cp.textContent = '复制链接';
  mask.hidden = false;
}

function closeShareModal(){
  _shareStopPoll();
  var mask = document.getElementById('shareMask');
  if (mask) mask.hidden = true;
}

function _shareUrlFromInput(){
  var el = document.getElementById('shareUrl');
  return el ? String(el.value || '') : '';
}

function copyShareUrl(){
  var url = _shareUrlFromInput();
  if (!url) return;
  function ok(){
    var cp = document.getElementById('shareCopy');
    if (cp){ cp.textContent = '已复制 ✓'; setTimeout(function(){ if (cp) cp.textContent = '复制链接' }, 1800); }
    toastEdit && toastEdit('分享链接已复制，发给朋友就能打开');
  }
  function fallback(){
    var el = document.getElementById('shareUrl');
    if (!el) return;
    el.focus(); el.select();
    var done = false;
    try { done = document.execCommand('copy'); } catch (e) { done = false; }
    if (done){ ok(); return; }
    alert('浏览器不让自动复制，请长按 / Ctrl+C 复制输入框里的链接：\n' + url);
  }
  if (navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(url).then(ok, fallback);
  } else fallback();
}

// 为指定曲谱生成（或取回）分享 token 并弹窗
function requestShare(sid, title, quiet){
  if (!sid){ if (!quiet) toastEdit && toastEdit('这份谱还没存进曲谱库，暂时没法分享'); return; }
  if (BACKEND_OK === false){
    toastEdit && toastEdit('手机离线版不生成在线链接；打开曲谱后点「分享」可把简谱长图发给朋友');
    return;
  }
  apiFetch('/api/scores/' + encodeURIComponent(sid) + '/share', { method: 'POST' }, 10000)
    .then(function(r){
      if (!r.ok) return r.text().then(function(t){ throw new Error('HTTP ' + r.status + (t ? '：' + t.slice(0, 80) : '')); });
      return r.json();
    })
    .then(function(j){
      if (!j || !j.ok || !j.token) throw new Error('后端没有返回分享链接');
      /* 本地缓存同步「已分享」标记，不用整库重读 */
      for (var i = 0; i < _histCache.length; i++){
        if (_histCache[i].id === sid) _histCache[i].shared = true;
      }
      try { drawHist() } catch (e) {}
      var _ttl = title || state.title || '未命名';
      var _pending = !!j.pending && !!(j.publicUrl || /^https?:\/\//.test(j.url || ''));
      openShareModal(sid, j.token, _ttl, j.publicUrl || j.url || '', j.publishError || '', _pending);
      if (_pending) _sharePollState(sid, j.token, _ttl);
    })
    .catch(function(e){
      var msg = '生成分享链接失败：' + (e.message || e);
      if (quiet) console.warn(msg);
      if (toastEdit) toastEdit(msg); else alert(msg);
    });
}

// 曲谱库行内的「分享」按钮：直接按条目 id 分享（不用先打开）
function shareScoreById(it){
  if (!it || !it.id) return;
  requestShare(it.id, it.title || '未命名');
}

// v0.63.0：手机离线版分享 —— 把简谱长图生成 PNG，优先调系统分享面板（微信 / 相册 / 文件），不支持就下载
function shareOfflineJpPng(){
  if (!state.notes || !state.notes.length){
    toastEdit && toastEdit('还没有曲谱可以分享，先传一段音频或 MIDI');
    return;
  }
  toastEdit && toastEdit('正在生成简谱长图…');
  buildJpPngBlob(function(err, blob){
    if (err || !blob){
      var m = err && err.message ? err.message : '生成长图失败';
      toastEdit && toastEdit(m); return;
    }
    var fname = (state.title || '简谱') + '_简谱长图.png';
    var file = null;
    try { file = new File([blob], fname, { type: 'image/png' }); } catch (e) {}
    var canShareFiles = false;
    try {
      canShareFiles = !!(file && navigator.share &&
        (!navigator.canShare || navigator.canShare({ files: [file] })));
    } catch (e) { canShareFiles = false; }
    function fallback(){
      download(fname, blob);
      toastEdit && toastEdit('已保存简谱长图，可发到微信 / 朋友圈');
    }
    if (canShareFiles){
      navigator.share({ files: [file], title: (state.title || '谱刻简谱') + ' · 简谱长图' })
        .then(function(){ toastEdit && toastEdit('已调起系统分享'); })
        .catch(function(e){
          if (e && e.name === 'AbortError') return;       /* 用户自己取消分享，不打扰 */
          fallback();
        });
    } else fallback();
  });
}

// 结果区工具条的「分享」：当前打开的谱；还没建档就静默保存一次再分享
function shareCurrentScore(){
  if (!state.notes || !state.notes.length){
    toastEdit && toastEdit('还没有曲谱可以分享，先传一段音频或 MIDI');
    return;
  }
  if (BACKEND_OK === false){
    shareOfflineJpPng();
    return;
  }
  if (state.scoreId){ requestShare(state.scoreId, state.title || '未命名'); return; }
  if (editBusy){
    toastEdit && toastEdit('谱面正在重排，稍等一秒再点分享');
    return;
  }
  rebuildScore(null, true, true, function(){
    if (state.scoreId) requestShare(state.scoreId, state.title || '未命名');
    else if (editBusy){
      /* done 回调发生在 editBusy 复位之前，这里晚一点再读一次 scoreId */
      setTimeout(function(){
        if (state.scoreId) requestShare(state.scoreId, state.title || '未命名');
        else toastEdit && toastEdit('保存失败，暂时没法分享');
      }, 60);
    } else {
      toastEdit && toastEdit('保存失败，暂时没法分享');
    }
  });
}

function unshareCurrent(){
  var sid = _shareSid || state.scoreId;
  if (!sid) return;
  _shareStopPoll();
  var un = document.getElementById('shareUnshare');
  if (un){ un.disabled = true; un.textContent = '取消中…'; }
  apiFetch('/api/scores/' + encodeURIComponent(sid) + '/share', { method: 'DELETE' }, 8000)
    .then(function(r){
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function(){
      for (var i = 0; i < _histCache.length; i++){
        if (_histCache[i].id === sid) _histCache[i].shared = false;
      }
      if (sid === state.scoreId) state.shareToken = '';
      try { drawHist() } catch (e) {}
      closeShareModal();
      toastEdit && toastEdit('已取消分享，原链接立刻失效');
    })
    .catch(function(e){
      if (un){ un.disabled = false; un.textContent = '取消分享'; }
      toastEdit && toastEdit('取消分享失败：' + (e.message || e));
    });
}

/* ===================== v0.39.0 歌词 · 反复 / 跳房子 / 跳转记号 面板 =====================
   出版级简谱的两块「曲式信息」：歌词按音对齐到旋律下方；反复小节线、1./2. 跳房子、
   Segno / Coda / D.S. / D.C. / Fine 标在系统上方。改完走 /api/rebuild 重排并存进曲谱库。 */
var JPPUB_KINDS = [
  ['segno', 'Segno 𝄋（反复记号）'],
  ['coda', 'Coda 𝄌（跳到这里）'],
  ['toCoda', 'To Coda（跳去 Coda）'],
  ['ds', 'D.S.（回记号处）'],
  ['dsCoda', 'D.S. al Coda'],
  ['dc', 'D.C.（从头再奏）'],
  ['dcFine', 'D.C. al Fine'],
  ['fine', 'Fine（结束）'],
  ['text', '自定义文字…']
];

// v0.39.0 曲式记号归一：后端空对象 / null → null；只保留三张表
function normMarks(m){
  if (!m || typeof m !== 'object') return null;
  var o = { repeat: Array.isArray(m.repeat) ? m.repeat.slice() : [],
            volta: Array.isArray(m.volta) ? m.volta.slice() : [],
            jumps: Array.isArray(m.jumps) ? m.jumps.slice() : [] };
  return (o.repeat.length || o.volta.length || o.jumps.length) ? o : null;
}

function _jpNum(el, dft){
  var v = parseInt(el && el.value, 10);
  return (isNaN(v) || v < 1) ? (dft || 0) : Math.min(9999, v);
}

function jpPubAddRepRow(a, b){
  var list = document.getElementById('jpRepList');
  if (!list) return;
  var row = document.createElement('div');
  row.className = 'jppub-row';
  row.innerHTML = '<span class="jppub-s">起</span><input type="number" class="jppub-n rp-a" min="1" max="9999" inputmode="numeric" aria-label="反复起始小节">' +
                  '<span class="jppub-s">止</span><input type="number" class="jppub-n rp-b" min="1" max="9999" inputmode="numeric" aria-label="反复结束小节">' +
                  '<button type="button" class="jppub-del" title="删除这一条" aria-label="删除">×</button>';
  if (a) row.querySelector('.rp-a').value = String(a);
  if (b) row.querySelector('.rp-b').value = String(b);
  row.querySelector('.jppub-del').addEventListener('click', function(){ row.remove() });
  list.appendChild(row);
}

function jpPubAddVoltaRow(a, b, lab){
  var list = document.getElementById('jpVoltaList');
  if (!list) return;
  var row = document.createElement('div');
  row.className = 'jppub-row';
  row.innerHTML = '<span class="jppub-s">起</span><input type="number" class="jppub-n vl-a" min="1" max="9999" inputmode="numeric" aria-label="跳房子起始小节">' +
                  '<span class="jppub-s">止</span><input type="number" class="jppub-n vl-b" min="1" max="9999" inputmode="numeric" aria-label="跳房子结束小节">' +
                  '<input type="text" class="jppub-txt vl-lab" maxlength="6" placeholder="1." aria-label="跳房子编号">' +
                  '<button type="button" class="jppub-del" title="删除这一条" aria-label="删除">×</button>';
  if (a) row.querySelector('.vl-a').value = String(a);
  if (b) row.querySelector('.vl-b').value = String(b);
  row.querySelector('.vl-lab').value = lab || '';
  row.querySelector('.jppub-del').addEventListener('click', function(){ row.remove() });
  list.appendChild(row);
}

function jpPubAddJumpRow(bar, kind, text){
  var list = document.getElementById('jpJumpList');
  if (!list) return;
  var row = document.createElement('div');
  row.className = 'jppub-row';
  var opts = JPPUB_KINDS.map(function(k){
    return '<option value="' + k[0] + '">' + k[1] + '</option>';
  }).join('');
  row.innerHTML = '<span class="jppub-s">小节</span><input type="number" class="jppub-n jm-bar" min="1" max="9999" inputmode="numeric" aria-label="记号所在小节">' +
                  '<select class="jppub-kind jm-kind" aria-label="记号类型">' + opts + '</select>' +
                  '<input type="text" class="jppub-txt jm-txt" maxlength="24" placeholder="自定义文字（仅最后一项用）" aria-label="自定义文字">' +
                  '<button type="button" class="jppub-del" title="删除这一条" aria-label="删除">×</button>';
  if (bar) row.querySelector('.jm-bar').value = String(bar);
  if (kind) row.querySelector('.jm-kind').value = kind;
  if (text) row.querySelector('.jm-txt').value = text;
  row.querySelector('.jppub-del').addEventListener('click', function(){ row.remove() });
  list.appendChild(row);
}

function _jpPubClearLists(){
  ['jpRepList', 'jpVoltaList', 'jpJumpList'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });
}

function openJpPub(){
  var mask = document.getElementById('jpPubMask');
  if (!mask) return;
  var ta = document.getElementById('jpLyrics');
  if (ta) ta.value = state.lyrics || '';
  _jpPubClearLists();
  var m = state.marks || {};
  (m.repeat || []).forEach(function(r){ jpPubAddRepRow((r.start | 0) + 1, (r.end | 0) + 1) });
  (m.volta || []).forEach(function(v){ jpPubAddVoltaRow((v.start | 0) + 1, (v.end | 0) + 1, v.label || '') });
  (m.jumps || []).forEach(function(j){
    var k = j.kind || 'text';
    jpPubAddJumpRow((j.bar | 0) + 1, k, (k === 'text') ? (j.text || '') : '');
  });
  mask.hidden = false;
}

function closeJpPub(){
  var mask = document.getElementById('jpPubMask');
  if (mask) mask.hidden = true;
}

// 读面板 → {lyrics, marks}（0 基小节下标；起 > 止 自动对调；全空 = null）
function _jpPubRead(){
  var ta = document.getElementById('jpLyrics');
  var lyrics = ta ? String(ta.value || '').replace(/\s+/g, ' ').trim() : '';
  var rep = [], vol = [], jmp = [];
  document.querySelectorAll('#jpRepList .jppub-row').forEach(function(row){
    var a = _jpNum(row.querySelector('.rp-a')), b = _jpNum(row.querySelector('.rp-b'));
    if (!a && !b) return;
    if (!a) a = b; if (!b) b = a;
    if (a > b){ var t = a; a = b; b = t }
    rep.push({ start: a - 1, end: b - 1 });
  });
  document.querySelectorAll('#jpVoltaList .jppub-row').forEach(function(row){
    var a = _jpNum(row.querySelector('.vl-a')), b = _jpNum(row.querySelector('.vl-b'));
    if (!a && !b) return;
    if (!a) a = b; if (!b) b = a;
    if (a > b){ var t = a; a = b; b = t }
    var lab = String((row.querySelector('.vl-lab') || {}).value || '').trim();
    vol.push({ start: a - 1, end: b - 1, label: lab || (vol.length + 1) + '.' });
  });
  document.querySelectorAll('#jpJumpList .jppub-row').forEach(function(row){
    var bar = _jpNum(row.querySelector('.jm-bar'));
    if (!bar) return;
    var kind = String((row.querySelector('.jm-kind') || {}).value || 'text');
    var txt = String((row.querySelector('.jm-txt') || {}).value || '').trim();
    if (kind === 'text' && !txt) return;
    jmp.push({ bar: bar - 1, kind: kind, text: kind === 'text' ? txt : '' });
  });
  var marks = normMarks({ repeat: rep, volta: vol, jumps: jmp });
  return { lyrics: lyrics, marks: marks };
}

function applyJpPub(){
  var r = _jpPubRead();
  var same = (r.lyrics === (state.lyrics || '')) &&
             (JSON.stringify(r.marks || {}) === JSON.stringify(state.marks || {}));
  if (!same && state.notes && state.notes.length) snapshot();
  state.lyrics = r.lyrics;
  state.marks = r.marks;
  closeJpPub();
  if (same){ toastEdit && toastEdit('没有改动'); return; }
  if (!state.notes || !state.notes.length){
    toastEdit && toastEdit('还没有曲谱：先识别或打开一首，再套用歌词 / 记号');
    return;
  }
  if (BACKEND_OK === false && (state.scoreId || '').indexOf('loc') !== 0){
    toastEdit && toastEdit('请先保存到本地曲库，再改歌词 / 曲式记号');
    return;
  }
  var wasPlaying = synth.playing || synth.pending, b0 = follow.bar;
  if (wasPlaying) stopAudio();
  if (BACKEND_OK === false){
    state.jianpuSvg = null;
    renderJianpuView(true);
    localSaveCurrent().then(function(id){
      if (id) toastEdit && toastEdit('已应用到本地简谱并保存');
      if (wasPlaying && id) playNoteSequence({ fromBar: b0 });
    });
    return;
  }
  toastEdit && toastEdit('正在重排简谱（歌词 / 曲式记号）…');
  rebuildScore(null, true, false, function(){
    toastEdit && toastEdit('已应用到简谱');
    if (wasPlaying) playNoteSequence({ fromBar: b0 });
    if (state.scoreId) loadHist && loadHist();     // 曲谱库那条已同步更新，刷新列表
  });
}

function initJpPubUI(){
  var mask = document.getElementById('jpPubMask');
  if (!mask) return;
  var x = document.getElementById('jpPubClose');
  if (x) x.addEventListener('click', closeJpPub);
  mask.addEventListener('click', function(e){ if (e.target === mask) closeJpPub() });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !mask.hidden) closeJpPub();
  });
  var ob = document.getElementById('btnJpPub');
  if (ob) ob.addEventListener('click', openJpPub);
  var ap = document.getElementById('btnJpRepAdd');
  if (ap) ap.addEventListener('click', function(){ jpPubAddRepRow('', '') });
  var av = document.getElementById('btnJpVoltaAdd');
  if (av) av.addEventListener('click', function(){ jpPubAddVoltaRow('', '', '') });
  var aj = document.getElementById('btnJpJumpAdd');
  if (aj) aj.addEventListener('click', function(){ jpPubAddJumpRow('', 'segno', '') });
  var cl = document.getElementById('btnJpPubClear');
  if (cl) cl.addEventListener('click', function(){
    _jpPubClearLists();
    var ta = document.getElementById('jpLyrics');
    if (ta) ta.value = '';
  });
  var ok = document.getElementById('btnJpPubApply');
  if (ok) ok.addEventListener('click', applyJpPub);
}

/* v0.78.0 多手联弹独立面板绑定 */
function initJpEnsUI(){
  var mask = document.getElementById('jpEnsMask');
  if (!mask) return;
  var btn = document.getElementById('btnJpEnsemble');
  if (btn) btn.addEventListener('click', openJpEnsPanel);
  var x = document.getElementById('jpEnsClose');
  if (x) x.addEventListener('click', closeJpEnsPanel);
  var cancel = document.getElementById('btnJpEnsCancel');
  if (cancel) cancel.addEventListener('click', closeJpEnsPanel);
  mask.addEventListener('click', function(e){ if (e.target === mask) closeJpEnsPanel() });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !mask.hidden) closeJpEnsPanel();
  });
  var opts = mask.querySelectorAll('input[name="jpEns"]');
  for (var i = 0; i < opts.length; i++){
    opts[i].addEventListener('change', function(){
      if (!this.checked) return;
      var cur = document.getElementById('jpEnsCur');
      if (cur) cur.textContent = '当前：' + jpEnsembleLabel(this.value);
    });
  }
  var ok = document.getElementById('btnJpEnsApply');
  if (ok) ok.addEventListener('click', function(){
    var sel = mask.querySelector('input[name="jpEns"]:checked');
    var v = sel ? parseInt(sel.value, 10) : 1;
    closeJpEnsPanel();
    switchJpEnsemble(v);
  });
  syncJpEnsembleUI();
}

function initShareUI(){
  var mask = document.getElementById('shareMask');
  if (!mask) return;
  var x = document.getElementById('shareClose');
  if (x) x.addEventListener('click', closeShareModal);
  mask.addEventListener('click', function(e){ if (e.target === mask) closeShareModal(); });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !mask.hidden) closeShareModal();
  });
  var cp = document.getElementById('shareCopy');
  if (cp) cp.addEventListener('click', copyShareUrl);
  var un = document.getElementById('shareUnshare');
  if (un) un.addEventListener('click', unshareCurrent);
  var urlEl = document.getElementById('shareUrl');
  if (urlEl) urlEl.addEventListener('focus', function(){ try { urlEl.select() } catch (e) {} });
  var bs = document.getElementById('btnShare');
  if (bs) bs.addEventListener('click', shareCurrentScore);
}

function initUI(){
  initServerUI();                                     /* v0.64.0：手机连接电脑后端（局域网 / HTTPS 隧道） */
  // tabs
  var tabs = document.querySelectorAll('.tab');
  tabs.forEach(function(t){
    t.addEventListener('click', function(){
      tabs.forEach(function(x){ x.classList.remove('on') });
      t.classList.add('on');
      document.querySelectorAll('.panel').forEach(function(p){ p.classList.remove('on') });
      var target = document.getElementById('panel-' + t.dataset.tab);
      if (target) target.classList.add('on');
      if (t.dataset.tab === 'hist') loadHist();
    });
  });
  // v0.56.0：首屏主 CTA —— 直接选文件 / 先看示例谱
  var heroDemo = document.getElementById('heroDemo');
  if (heroDemo) heroDemo.addEventListener('click', function(){ try { loadDemo() } catch(e){} });
  var heroPick = document.getElementById('heroPick');
  if (heroPick) heroPick.addEventListener('click', function(){
    var ft = document.querySelector('.tab[data-tab="file"]');
    if (ft && !ft.classList.contains('on')) ft.click();
    var fi = document.getElementById('fileInput');
    if (fi) fi.click();
  });
  var hrb = document.getElementById('histRefresh');
  if (hrb) hrb.addEventListener('click', loadHist);
  // v0.34.2：曲谱库搜索 + 日期筛选
  var hsi = document.getElementById('histSearch');
  if (hsi){
    hsi.addEventListener('input', applyHistFilter);
    hsi.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && hsi.value){ hsi.value = ''; applyHistFilter() }
    });
  }
  var hsc = document.getElementById('histSearchClear');
  if (hsc) hsc.addEventListener('click', function(){
    if (hsi){ hsi.value = ''; hsi.focus() }
    applyHistFilter();
  });
  ['histFrom', 'histTo'].forEach(function(id){
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', applyHistFilter);
    el.addEventListener('input', applyHistFilter);
  });
  document.querySelectorAll('.hist-chip[data-range]').forEach(function(b){
    b.addEventListener('click', function(){ setHistRange(b.getAttribute('data-range')) });
  });
  var hfc = document.getElementById('histFilterClear');
  if (hfc) hfc.addEventListener('click', clearHistFilter);

  // 谱面视图切换
  probeBackend().then(function(ok){
    if (!ok){
      var row = document.querySelector('.enginerow');
      if (row) row.style.display = 'none';   // 纯静态托管时没有引擎可选
    }
  });

  document.querySelectorAll('#viewSeg button').forEach(function(b){
    b.addEventListener('click', function(){
      document.querySelectorAll('#viewSeg button').forEach(function(x){ x.classList.remove('on') });
      b.classList.add('on');
      setView(b.dataset.view);
    });
  });

  // 左右手音量 / 独奏
  ['volR','volL'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', applyHandVolume);
  });
  ['soloR','soloL'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function(){
      if (el.checked){                     // 两个独奏互斥，点一个就把另一个放开
        var other = document.getElementById(id === 'soloR' ? 'soloL' : 'soloR');
        if (other) other.checked = false;
      }
      applyHandVolume();
    });
  });
  applyHandVolume();
  syncPlayBtn();

  var jbSel = document.getElementById('jpBarsSel');
  if (jbSel){
    jbSel.value = String(state.barsPerLine || 0);
    jbSel.addEventListener('change', function(){ switchJpBars(jbSel.value) });
  }
  var hsSel = document.getElementById('handSpanSel');
  if (hsSel){
    hsSel.value = String(state.handSpan || 12);
    hsSel.addEventListener('change', function(){ switchHandSpan(hsSel.value) });
  }
  // v0.35.0：指法标注开关
  var fgChk = document.getElementById('fingerChk');
  if (fgChk){
    fgChk.checked = !!state.finger;
    fgChk.addEventListener('change', function(){ switchFinger(fgChk.checked) });
  }
  var hhChk = document.getElementById('handHintChk');
  if (hhChk){
    hhChk.checked = state.handHint !== false;
    hhChk.addEventListener('change', function(){ switchHandHint(hhChk.checked) });
  }
  var trD = document.getElementById('trDown'), trU = document.getElementById('trUp');
  if (trD) trD.addEventListener('click', function(){ transposeScore(-1) });
  if (trU) trU.addEventListener('click', function(){ transposeScore(1) });
  var bpng = document.getElementById('btnJpPng');
  if (bpng) bpng.addEventListener('click', exportJpPng);
  // 左右手分谱（v0.21.0）：双手合谱 / 右手分谱 / 左手分谱。
  // 左手低音区在简谱里只能堆下加点（点墙），分谱后每只手各出一张单谱。
  // 选择记在本地，换歌、重开都保持。v0.22.0 起试听也跟着分谱走：谱上只有哪只手，耳朵就只听见哪只手。
  var hmSel = document.getElementById('handModeSel');
  if (hmSel){
    hmSel.value = state.handMode || 'both';      // 反映上次的选择
    hmSel.addEventListener('change', function(){
      switchHandMode(hmSel.value);
      if (state.handMode !== hmSel.value) return;      // 静态模式被还原，后面的事都不做
      /* 分谱 = 只听那一只手：把另一只手的「独奏」勾去掉，免得两个条件一叠变成全程静音 */
      if (state.handMode === 'right'){ var sl = document.getElementById('soloL'); if (sl) sl.checked = false }
      else if (state.handMode === 'left'){ var sr0 = document.getElementById('soloR'); if (sr0) sr0.checked = false }
      applyHandVolume();
      syncPlayBtn();
      setTip(handTip());
      /* 正在放就从当前小节按新的手重起 */
      if (synth.playing){
        var b0 = Math.max(0, follow.bar);
        stopAudio();
        setTimeout(function(){ playNoteSequence({ fromBar: b0 }) }, 300);
      }
    });
  }

  // 专业谱面工具条
  var pPrev = document.getElementById('proPrev'), pNext = document.getElementById('proNext');
  if (pPrev) pPrev.addEventListener('click', function(){ showProPage(proState.page - 1) });
  if (pNext) pNext.addEventListener('click', function(){ showProPage(proState.page + 1) });
  function setZoom(d){
    var s = proState.scale = Math.max(25, Math.min(90, proState.scale + d));
    var lab = document.getElementById('proZoom');
    if (lab) lab.textContent = Math.round(s / 55 * 100) + '%';
    if (proState.tk){ proState.tk.setOptions({ scale: s }); showProPage(proState.page) }
  }
  var zi = document.getElementById('proZoomIn'), zo = document.getElementById('proZoomOut');
  if (zi) zi.addEventListener('click', function(){ setZoom(6) });
  if (zo) zo.addEventListener('click', function(){ setZoom(-6) });
  var pp = document.getElementById('proPrint');
  if (pp) pp.addEventListener('click', printPro);

  // 上传
  var drop = document.getElementById('drop');
  var input = document.getElementById('fileInput');
  drop.addEventListener('click', function(){ input.click() });
  input.addEventListener('change', function(){
    var fs0 = Array.prototype.slice.call(input.files || []);
    if (fs0.length){
      try { input.value = '' } catch (e) {}   /* 清掉 value：取消后重选同一个文件也能再触发 change */
      handleFiles(fs0);
    }
  });
  /* v0.24.2：进度区「取消」按钮 */
  var bCancelJob = document.getElementById('btnCancelJob');
  if (bCancelJob) bCancelJob.addEventListener('click', function(e){
    e.stopPropagation();
    cancelActiveJob();
  });

  ['dragenter','dragover'].forEach(function(ev){
    drop.addEventListener(ev, function(e){ e.preventDefault(); drop.classList.add('hot') });
  });
  ['dragleave','drop'].forEach(function(ev){
    drop.addEventListener(ev, function(e){ e.preventDefault(); drop.classList.remove('hot') });
  });
  ['dragover','dragenter'].forEach(function(ev){
    document.addEventListener(ev, function(e){ e.preventDefault() });
  });
  document.addEventListener('drop', function(e){
    e.preventDefault();
    var fs = e.dataTransfer && e.dataTransfer.files ? Array.prototype.slice.call(e.dataTransfer.files) : [];
    if (fs.length) handleFiles(fs);
  });
  initJobQueueUI();

  // 抖音
  document.getElementById('dyBtn').addEventListener('click', async function(){
    var v = document.getElementById('dyUrl').value.trim();
    if (!v){ document.getElementById('dyUrl').focus(); return }
    var box = document.querySelector('#panel-douyin .note');
    box.style.borderLeftColor = 'rgba(140,180,255,.7)';
    box.style.background = 'rgba(140,180,255,.055)';
    box.style.color = '#C6D6F2';

    if (!(await probeBackend())){
      box.innerHTML = '要解析链接得先连接电脑后端：点右上角「连接电脑」，或在电脑端启动谱刻后用局域网完整版打开。下载视频、抽音轨、音高识别都在电脑端完成，手机连上后直接可用。';
      return;
    }

    box.innerHTML = '正在下载并转录，进度看卡片顶部那条灯带…';
    if (JOB.cur) cancelActiveJob(false);     /* v0.24.2：发起链接任务前也把上一份取消 */
    JOB.seq++;
    var dySeq = JOB.seq;
    var dyJob = 'dy' + Date.now();
    var dyCtl = { cancelled: false };
    var dyAC = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    JOB.cur = { job: dyJob, ctl: dyCtl, abort: dyAC ? function(){ dyAC.abort() } : null };
    showCancelBtn(true);
    startPipe(dyJob);
    drawPipe('upload', '从链接下载音频…', null, 0);
    try{
      var dyEng = (document.getElementById('engineSel') || {}).value || 'auto';
      var dySep = (document.getElementById('sepSel') || {}).value || 'none';
      var dyMode = (document.getElementById('refineChk') || {}).value || 'fast';
      var rsp = await fetch(apiUrl('api/from-url?job=' + encodeURIComponent(dyJob)), {
        method: 'POST',
        headers: _tokenHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: v, engine: dyEng, separate: dySep, mode: dyMode }),
        signal: dyAC ? dyAC.signal : undefined
      });
      if (!rsp.ok){
        var detail = '';
        try{ var ej = await rsp.json(); detail = ej.detail || ''; }catch(_){}
        throw new Error('后端返回 ' + rsp.status + (detail ? '：' + detail : ''));
      }
      var data = await rsp.json();
      if (dySeq !== JOB.seq || dyCtl.cancelled) return;
      stopPipe();
      drawPipe('layout', '转谱完成');
      box.innerHTML = data.cached ? '这份链接之前转过，直接用缓存里的谱。' : '转录完成，谱子在下面。';
      applyBackendResult(data, '来自链接');
    } catch(err){
      if (dySeq !== JOB.seq || dyCtl.cancelled || (err && err.name === 'AbortError')){
        box.innerHTML = '已取消。';
        return;
      }
      stopPipe();
      box.innerHTML = '失败了：' + (err.message || err) +
        '<br><br>抖音解析是全流程最不稳的一环，风控一改就容易失效。可以先把视频存下来、提取音频，再走「上传文件」那一栏。';
    } finally {
      if (JOB.cur && JOB.cur.job === dyJob){ JOB.cur = null; showCancelBtn(false); }
    }
  });

  // 工具栏
  document.getElementById('btnPlay').addEventListener('click', togglePlay);
  var bStop = document.getElementById('btnStop');
  if (bStop) bStop.addEventListener('click', stopAudio);

  // 试听进度条：拖的时候只预览「第几小节 · 时间」，松手才真正跳（跳 = 从那一秒接着放）
  var sk = document.getElementById('playSeek');
  if (sk){
    function seekTarget(){
      var tl = playbackTimeline();
      followLayout();
      followTimeline(tl.tm, tl.bars);
      var dur = follow.dur || 0;
      var t = (sk.value / 1000) * dur;
      return { t: t, dur: dur };
    }
    sk.addEventListener('input', function(){
      if (!state.notes || !state.notes.length) return;
      seekUI.drag = true;
      var st = seekTarget();
      var bar = followBarAt(st.t);
      var el = document.getElementById('playPos');
      if (el && follow.bars){
        el.textContent = '第 ' + Math.min(follow.bars, Math.max(1, bar + 1)) + '/' + follow.bars + ' 小节 · '
                       + fmtClock(st.t) + ' / ' + fmtClock(st.dur);
      }
      try { sk.style.setProperty('--p', (sk.value / 10).toFixed(1) + '%') } catch(e){}
    });
    sk.addEventListener('change', function(){
      seekUI.drag = false;
      if (!state.notes || !state.notes.length) return;
      var st = seekTarget();
      var t = st.t;
      if (t >= st.dur - 0.05) t = Math.max(0, st.dur - 0.2);   /* 拖到最尾：从结尾前一点重放，不然没有可放的音 */
      seekPlayback(t);
    });
  }

  // 试听快捷键：空格 = 播放 / 暂停，Esc = 停止，← / → = 上一小节 / 下一小节（播放中）
  document.addEventListener('keydown', function(ev){
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    /* v0.80.x：听歌模式全屏面板打开时，空格/方向键/Esc 不能落到主试听的 togglePlay/stopAudio 上：
       空格改由听歌播放器自己切换播放（不绕过 listen.playing / 暂停位置记忆），Esc 只交给面板关闭。 */
    var lm = document.getElementById('listenMask');
    if (lm && !lm.hidden){
      if (ev.code === 'Space' || ev.key === ' ' || ev.key === 'Spacebar'){
        ev.preventDefault();
        if (typeof listenToggle === 'function') listenToggle();
      }
      return;
    }
    var tg = ev.target || {};
    var tag = String(tg.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tg.isContentEditable) return;
    var ae = document.activeElement;
    if (ae && ae !== document.body){
      var at = String(ae.tagName || '').toLowerCase();
      if (at === 'input' || at === 'textarea' || at === 'select' || at === 'button' || ae.isContentEditable) return;
    }
    var ne = document.getElementById('noteEdit');
    if (ne && ne.style.display === 'block') return;      /* 改谱浮层开着时不抢键 */
    if (ev.code === 'Space' || ev.key === ' ' || ev.key === 'Spacebar'){
      if (!state.notes || !state.notes.length) return;
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'Escape'){
      if (synth.playing || synth.pending) stopAudio();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight'){
      if (!synth.playing || !follow.bars) return;
      ev.preventDefault();
      var nb = Math.max(0, Math.min(follow.bars - 1,
        Math.max(0, follow.bar) + (ev.key === 'ArrowRight' ? 1 : -1)));
      seekPlaybackBar(nb);
    }
  });
  var tSel = document.getElementById('timbreSel');
  if (tSel){
    tSel.addEventListener('change', function(){
      synth.timbre = tSel.value;
      if (synth.playing){
        var b0 = follow.bar; stopAudio(); var ttok = synth.loadToken;
        setTimeout(function(){ if (synth.loadToken === ttok) playNoteSequence({ fromBar: b0 }) }, 280);
      }
      /* v0.24.0：正在「取音色…」时换了音色 —— 取消这次起播，按新音色重新试听（以前旧音色取完
         照样起播，排音按新音色查不到样本就全变合成音） */
      else if (synth.pending){
        stopAudio(); var t2 = synth.loadToken;
        setTimeout(function(){ if (synth.loadToken === t2) playNoteSequence() }, 60);
      }
      else setTimeout(warmReal, 60);
      if (typeof midiExtOnTimbreChange === 'function') midiExtOnTimbreChange(tSel.value);
    });
  }
  var rc = document.getElementById('realChk');
  if (rc){
    rc.checked = REAL_ON;
    rc.addEventListener('change', function(){
      REAL_ON = rc.checked;
      if (!REAL_ON) setTip('');
      if (synth.playing){
        stopAudio(); var rtok = synth.loadToken;
        setTimeout(function(){ if (synth.loadToken === rtok) playNoteSequence() }, 280);
      }
      else if (synth.pending){
        stopAudio(); var r2 = synth.loadToken;
        if (REAL_ON) setTimeout(function(){ if (synth.loadToken === r2) playNoteSequence() }, 60);
      }
    });
  }
  var spd = document.getElementById('speedRange');
  if (spd){
    spd.addEventListener('input', function(){
      synth.speed = (+spd.value) / 100;
      var lab = document.getElementById('speedVal');
      if (lab) lab.textContent = synth.speed.toFixed(2) + '×';
    });
    spd.addEventListener('change', function(){
      if (synth.playing){
        var b1 = follow.bar; stopAudio(); var stok = synth.loadToken;
        setTimeout(function(){ if (synth.loadToken === stok) playNoteSequence({ fromBar: b1 }) }, 240);
      }
    });
  }
  var mChk = document.getElementById('metroChk');
  if (mChk) mChk.addEventListener('change', function(){ synth.metronome = mChk.checked });
  var lChk = document.getElementById('loopChk');
  if (lChk) lChk.addEventListener('change', function(){
    synth.loop = lChk.checked;
    /* 正在放时勾上循环且 A–B 合法：立刻改从 A 起循环练这一段 */
    if (synth.loop && synth.playing && state.notes && state.notes.length){
      var tl = playbackTimeline(), ab = getABRange(tl.tm, tl.bars);
      if (ab){
        stopAudio(); var lt = synth.loadToken;
        setTimeout(function(){ if (synth.loadToken === lt) playNoteSequence({ fromBar: ab.a - 1 }) }, 100);
      }
    }
  });
  var iaEl = document.getElementById('loopA'), ibEl = document.getElementById('loopB');
  if (iaEl) iaEl.addEventListener('change', onABChanged);
  if (ibEl) ibEl.addEventListener('change', onABChanged);
  document.getElementById('btnSvg').addEventListener('click', exportSvg);
  var bp = document.getElementById('btnPrint');
  if (bp) bp.addEventListener('click', printJianpu);
  document.getElementById('btnMidi').addEventListener('click', exportMidi);
  document.getElementById('btnXml').addEventListener('click', function(){
    if (!state.musicxml){
      alert('MusicXML 需要后端生成。现在是浏览器本地识别模式，可以先用 ABC 或 MIDI。');
      return;
    }
    download((state.title || 'score') + '.musicxml',
      new Blob([state.musicxml], { type: 'application/vnd.recordare.musicxml+xml' }));
  });
  document.getElementById('btnAbc').addEventListener('click', function(){
    download((state.title || 'score') + '.abc', new Blob([state.abc], {type:'text/plain'}));
  });
  document.getElementById('btnDemo').addEventListener('click', loadDemo);
  if (typeof vkbInit === 'function') vkbInit();      /* v0.30.0：试听键盘开关 + 点键试音 */
  if (typeof midiInit === 'function') midiInit();   /* v0.51.0：MIDI 键盘直连（改音 + 跟弹练习） */
  if (typeof wfInit === 'function') wfInit();        /* v0.31.0：瀑布流试听开关 */
  initShareUI();                                     /* v0.35.0：曲谱分享弹窗 */
  initJpPubUI();                                     /* v0.39.0：歌词 · 反复 / 跳房子 / 跳转记号 */
  initJpEnsUI();                                     /* v0.78.0：多手联弹独立可选板块 */
  bindJpEdit();                                      /* v0.36.0：点简谱改谱 */
  bindEditKeys();                                    /* v0.36.0：改谱键盘快捷键 */
  initPwa();                                         /* v0.46.0：手机 PWA 安装入口 + 离线 Service Worker */
  initNativeShell();                                 /* v0.66.0：原生 App 返回键先关弹窗，再退出 */
  window.__psReady = true;                           /* v0.61.1：交互（上传 / 改谱 / 试听）全部绑定完毕，自动化测试据此等待 */
}

/* v0.66.0 原生 App（Capacitor）：安卓实体返回键 / 手势返回先关弹窗或面板，没有可关的才退出 App。 */
function initNativeShell(){
  if (!_isNativeApp()) return;
  try {
    var C = window.Capacitor || {};
    var AppPlugin = (C.Plugins && C.Plugins.App) || null;
    if (!AppPlugin || !AppPlugin.addListener) return;
    AppPlugin.addListener('backButton', function(){
      var closed = false;
      function closeIf(id, fn){
        var el = document.getElementById(id);
        if (el && !el.hidden){ closed = true; try { fn(el); } catch (e) { el.hidden = true; } }
      }
      closeIf('recMask', function(el){
        el.hidden = true;
        var b = document.getElementById('recCancel'); if (b) b.click();
      });
      closeIf('shareMask', function(){ if (typeof closeShareModal === 'function') closeShareModal(); });
      closeIf('jpPubMask', function(){ if (typeof closeJpPub === 'function') closeJpPub(); });
      closeIf('jpEnsMask', function(){ if (typeof closeJpEnsPanel === 'function') closeJpEnsPanel(); });
      closeIf('srvMask', function(){ if (typeof closeServerModal === 'function') closeServerModal(); });
      closeIf('apkMask', function(el){ el.hidden = true; });
      closeIf('midiPanel', function(el){ el.hidden = true; });
      if (closed) return;
      try { if (AppPlugin.exitApp) AppPlugin.exitApp(); } catch (e) {}
    });
  } catch (e) {}
}

/* v0.67.0 手机安装：
   · 安卓手机：直接下载真正的安卓安装包（APK，稳定地址 GitHub releases/latest/download/pickscore-android.apk），
     不再走 PWA / 添加到主屏幕；
   · 微信 / QQ 等内置浏览器：提示先用外部浏览器打开再下载；
   · iPhone / iPad：Safari 分享 → 添加到主屏幕（暂无 ipa）；
   · 桌面 Chrome / Edge：保留 beforeinstallprompt 直接弹 PWA 安装；
   · Service Worker 负责网页版静态资源离线缓存。 */
var _pwaPromptSeen = false;
function _downloadAndroidApk(){
  var url = PS_APK_URL;
  try {
    var a = document.createElement('a');
    a.href = url;
    a.download = 'pickscore-android.apk';
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function(){ try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) {} }, 2000);
  } catch (e) {
    try { location.href = url; } catch (e2) {}
  }
}
function _showApkGuide(){
  var m = document.getElementById('apkMask');
  if (m) m.hidden = false;
  function hide(){ if (m) m.hidden = true; }
  var close = document.getElementById('apkClose');
  var done = document.getElementById('apkDone');
  if (close && !close._psBound){ close._psBound = true; close.addEventListener('click', hide); }
  if (done && !done._psBound){ done._psBound = true; done.addEventListener('click', hide); }
  if (m && !m._psBound){ m._psBound = true; m.addEventListener('click', function(ev){ if (ev.target === m) hide(); }); }
}
function initPwa(){
  var standalone = _pwaIsStandalone();
  var nativeApp = _isNativeApp();
  if (standalone) document.body.classList.add('standalone');
  if (nativeApp) document.body.classList.add('native-app');
  var bi = document.getElementById('btnInstall');
  if (bi){
    if (standalone) bi.hidden = true;
    else {
      bi.hidden = false;
      if (_isAndroidPhone()){
        bi.textContent = '下载 APK';
        bi.title = '下载安卓安装包（APK，约 60 MB）';
        bi.classList.remove('ready');
      } else if (_pwaDeferredPrompt) bi.classList.add('ready');
    }
    if (!bi._psInstallBound){
      bi._psInstallBound = true;
      bi.addEventListener('click', function(){
        if (_isNativeApp()) return;
        if (_isInAppBrowser()){
          alert('当前是微信 / QQ 等内置浏览器，不能直接下载安装包。\n请点右上角「…」选「在浏览器打开」，再点「下载 APK」安装。');
          return;
        }
        if (_isIOSDevice()){
          alert('iPhone / iPad 装到桌面：\n1. 点 Safari 底部中间的「分享」按钮\n2. 往下滑选「添加到主屏幕」\n3. 点右上角「添加」\n\n添加后从桌面图标打开就是独立窗口，断网也能看谱 / 试听 / 跟弹。\n（iPhone 暂未提供 ipa 安装包，原生 iOS 版需在 macOS 上签名构建。）');
          return;
        }
        if (_isAndroidPhone()){
          _downloadAndroidApk();
          _showApkGuide();
          return;
        }
        if (_pwaDeferredPrompt){
          var ev = _pwaDeferredPrompt;
          _pwaDeferredPrompt = null;
          try { ev.prompt() } catch (e) {}
          if (ev.userChoice && ev.userChoice.then) ev.userChoice.then(function(){ bi.hidden = true });
          else bi.hidden = true;
          return;
        }
        /* 桌面环境没有系统安装提示时，也提供安卓安装包下载 */
        _downloadAndroidApk();
        _showApkGuide();
      });
    }
  }
  /* v0.80.0：本地开发（127.0.0.1 / localhost）不注册 Service Worker。
     旧版 SW 对 app.js / modules/ps-*.js 是缓存优先（stale-while-revalidate），改完前端刷新一次仍会拿到旧脚本；
     本地联调直接走网络，并把历史遗留的 SW 与缓存清掉，避免“改了但页面没变”。线上 GitHub Pages / PWA 不受影响。 */
  var _isLoopback = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(location.hostname || '');
  if (_isLoopback && 'serviceWorker' in navigator){
    try {
      navigator.serviceWorker.getRegistrations().then(function(rs){
        (rs || []).forEach(function(r){ try { r.unregister(); } catch (e) {} });
      }).catch(function(){});
      if (window.caches && caches.keys) caches.keys().then(function(ks){
        (ks || []).forEach(function(k){ if (k.indexOf('pickscore-pwa-') === 0) { try { caches.delete(k); } catch (e) {} } });
      }).catch(function(){});
    } catch (e) {}
  }
  if ('serviceWorker' in navigator && !nativeApp && !_isLoopback){
    try {
      navigator.serviceWorker.register('./sw.js').then(function(reg){
        try { reg.update(); } catch (e) {}
      }).catch(function(){});
    } catch (e) {}
  }
  /* v0.47.0：异步补齐存储配额/机型等硬件信息，更新版本标签提示与 Worker 池配置 */
  function initHwProfile(){
    _perfApplyClient();
    if (!window.PickScoreHW || !window.PickScoreHW.detect) return;
    window.PickScoreHW.detect().then(function(p){
      CLIENT_HW_AUTO = p;
      _perfApplyClient();
      try { console.info('[谱刻] 硬件自动匹配：' + window.PickScoreHW.describe(CLIENT_HW) + '；' + (p.reason || '')); } catch (e) {}
    }).catch(function(){});
  }
  initPerfSettings();
  initHwProfile();
}

var DEMO_ABC = [
  'X:1',
  'T:小星星（示例）',
  'M:4/4',
  'L:1/4',
  'Q:1/4=100',
  'K:C',
  'C C G G | A A G z | F F E E | D D C z |',
  'G G F F | E E D z | G G F F | E E D z |',
  'C C G G | A A G z | F F E E | D D C z |'
].join('\n');

// 示例音符（和 DEMO_ABC 同一首，单位十六分音符；'r' 是休止）
function jpBuild(list){
  var out = [], t = 0;
  list.forEach(function(x){
    if (x[0] === 'r'){ t += x[1]; return }
    out.push({ midi: x[0], start: t, dur: x[1] });
    t += x[1];
  });
  return out;
}
var DEMO_NOTES = jpBuild([
  60,4, 60,4, 67,4, 67,4,  69,4, 69,4, 67,4, 'r',4,
  65,4, 65,4, 64,4, 64,4,  62,4, 62,4, 60,4, 'r',4,
  67,4, 67,4, 65,4, 65,4,  64,4, 64,4, 62,4, 'r',4,
  67,4, 67,4, 65,4, 65,4,  64,4, 64,4, 62,4, 'r',4,
  60,4, 60,4, 67,4, 67,4,  69,4, 69,4, 67,4, 'r',4,
  65,4, 65,4, 64,4, 64,4,  62,4, 62,4, 60,4, 'r',4
].reduce(function(acc, v, i, arr){
  if (i % 2 === 0) acc.push([v, arr[i+1]]);
  return acc;
}, []));

function loadDemo(){
  stopAudio();            /* v0.24.0：切示例也先停播 */
  scoreGen++;
  state.abc = DEMO_ABC;
  state.title = '小星星（示例）';
  state.bpm = 100;
  state.keyName = 'C';
  state.notes = DEMO_NOTES;
  // 示例是硬编码 ABC，不经过 buildAbc / 后端，所以上一首转录留下的产物必须全清：
  // jianpuSvg 不清 → 简谱区显示的还是上一首；chords / tempoMarks 不清，
  // 后续打印和改谱会把上一首的和弦、rit. 标到小星星上；tempos / gridTimes 不清，试听会跟错时间轴。
  state.jianpuSvg = null;
  state.lyrics = '';                          // v0.39.0：歌词 / 曲式记号不跟到示例谱上
  state.marks = null;
  state.tempoMarks = null;
  state.chords = [];
  state.tempos = null;
  state.gridTimes = null;
  state.timeSig = { beats: 4, unit: 4 };
  updateTrShow();
  document.getElementById('resTitle').textContent = '小星星（示例）';
  document.getElementById('mNotes').textContent = String(state.notes.length);
  document.getElementById('mKey').textContent = 'C 大调';
  document.getElementById('mBpm').textContent = '100';
  document.getElementById('mDur').textContent = '—';
  document.getElementById('mEngine').textContent = '示例';
  document.getElementById('mCost').textContent = '—';
  document.getElementById('wave').style.display = 'none';
  renderScore(DEMO_ABC);
  renderJianpuView();
  setView(state.view || 'staff');
  document.getElementById('result').classList.add('on');
  document.getElementById('result').scrollIntoView({behavior:_scrollBehavior(), block:'start'});
}

/* ===================== v0.63.0 手机端增强包 =====================
   · 底部快捷操作坞：试听 / 暂停、跟弹、专注练琴、分享；
   · 专注练琴：隐藏上传 / 工具栏 / MIDI 栏，只留谱面 + 键盘 + 跟弹 HUD；
   · 手机直接录音：MediaRecorder 录音 → handleFiles 进转谱队列（在线 / 离线都能用）；
   · 离线分享：简谱长图 PNG 走 Web Share，或下载保存。 */
var _dockInView = false;

function _isMobileViewport(){
  try { return !!(window.matchMedia && window.matchMedia('(max-width:640px)').matches); }
  catch (e) { return false; }
}

function syncMobileDock(){
  var dock = document.getElementById('mDock');
  if (!dock) return;
  var result = document.getElementById('result');
  var vw = document.getElementById('vkbWrap');
  var has = !!(result && result.classList.contains('on') && state.notes && state.notes.length);
  var inFocus = document.body.classList.contains('m-focus');
  var sticky = !!(vw && vw.classList.contains('sticky'));
  var show = has && _dockInView && !inFocus && !sticky && _isMobileViewport();
  dock.classList.toggle('on', show);
  document.body.classList.toggle('m-dock-on', show);

  var pb = document.getElementById('mdPlay');
  var pIc = document.getElementById('mdPlayIc'), pLab = document.getElementById('mdPlayLab');
  if (pb){
    var playing = !!synth.playing;
    pb.classList.toggle('playing', playing);
    if (pIc) pIc.textContent = synth.pending ? '…' : (playing ? (synth.paused ? '▶' : '⏸') : '▶');
    if (pLab) pLab.textContent = synth.pending ? '取音色' : (playing ? (synth.paused ? '继续' : '暂停') : '试听');
  }
  var pr = document.getElementById('mdPractice');
  if (pr) pr.classList.toggle('on', !!(typeof practice !== 'undefined' && practice && practice.on));
}

function enterMobileFocus(){
  if (!state.notes || !state.notes.length) return;
  var r = document.getElementById('result');
  if (!r || !r.classList.contains('on')) return;
  document.body.classList.add('m-focus');
  syncMobileDock();
  setTimeout(function(){
    var rr = document.getElementById('result');
    if (rr && rr.scrollIntoView) rr.scrollIntoView({ behavior: (typeof _scrollBehavior === 'function' ? _scrollBehavior() : 'smooth'), block: 'start' });
  }, 30);
}

function exitMobileFocus(){
  if (!document.body.classList.contains('m-focus')) return;
  document.body.classList.remove('m-focus');
  syncMobileDock();
  setTimeout(function(){
    var rr = document.getElementById('result');
    if (rr && rr.scrollIntoView) rr.scrollIntoView({ behavior: (typeof _scrollBehavior === 'function' ? _scrollBehavior() : 'smooth'), block: 'start' });
  }, 30);
}

function mobileDockInit(){
  var dock = document.getElementById('mDock');
  if (!dock) return;
  var result = document.getElementById('result');
  var bPlay = document.getElementById('mdPlay');
  if (bPlay) bPlay.addEventListener('click', function(){
    if (!state.notes || !state.notes.length) return;
    if (typeof togglePlay === 'function') togglePlay();
    setTimeout(syncMobileDock, 40);
  });
  var bPr = document.getElementById('mdPractice');
  if (bPr) bPr.addEventListener('click', function(){
    if (!state.notes || !state.notes.length) return;
    var on = !(practice && practice.on);
    practiceSetOn(on, true);
    if (on && !synth.playing && !synth.pending){
      try { playNoteSequence(); } catch (e) {}
    }
    syncMobileDock();
  });
  var bFocus = document.getElementById('mdFocus');
  if (bFocus) bFocus.addEventListener('click', enterMobileFocus);
  var bShare = document.getElementById('mdShare');
  if (bShare) bShare.addEventListener('click', function(){ shareCurrentScore(); });
  var fx = document.getElementById('mFocusExit');
  if (fx) fx.addEventListener('click', exitMobileFocus);

  if (result && 'IntersectionObserver' in window){
    var obs = new IntersectionObserver(function(es){
      if (es && es.length) _dockInView = !!es[0].isIntersecting;
      syncMobileDock();
    }, { threshold: 0.05 });
    obs.observe(result);
  } else {
    _dockInView = true;
  }
  if (result && 'MutationObserver' in window){
    var mobs = new MutationObserver(function(){
      if (!result.classList.contains('on') && document.body.classList.contains('m-focus')) exitMobileFocus();
      syncMobileDock();
    });
    mobs.observe(result, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && document.body.classList.contains('m-focus')) exitMobileFocus();
  });
  window.addEventListener('resize', syncMobileDock);
  syncMobileDock();
}

/* ---------- 手机直接录音转谱 ---------- */
var REC = {
  starting: false, active: false, stopping: false, cancelled: false,
  stream: null, mr: null, chunks: [], mime: '', t0: 0,
  timer: 0, raf: 0, actx: null, anl: null, src: null, data: null, maxSec: 180
};

function recSupported(){
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
}
function recPickMime(){
  var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  try {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported){
      for (var i = 0; i < list.length; i++){
        if (MediaRecorder.isTypeSupported(list[i])) return list[i];
      }
      return '';
    }
  } catch (e) {}
  return 'audio/webm';
}
function recCleanup(){
  if (REC.timer){ clearInterval(REC.timer); REC.timer = 0; }
  if (REC.raf){
    try { (window.cancelAnimationFrame || clearTimeout)(REC.raf); } catch (e) {}
    REC.raf = 0;
  }
  if (REC.stream){
    try { REC.stream.getTracks().forEach(function(t){ try { t.stop(); } catch (e) {} }); } catch (e) {}
    REC.stream = null;
  }
  if (REC.actx){
    try { var c = REC.actx; REC.actx = null; c.close(); } catch (e) {}
  }
  REC.src = null; REC.anl = null; REC.data = null;
  REC.mr = null;
  REC.active = false; REC.starting = false; REC.stopping = false;
  var dot = document.getElementById('recDot'); if (dot) dot.classList.remove('live');
  var sb = document.getElementById('recStop'); if (sb) sb.disabled = true;
  var lv = document.getElementById('recLevel'); if (lv) lv.style.width = '0%';
}
function recFmtTime(sec){
  sec = Math.max(0, Math.floor(sec));
  return ('0' + Math.floor(sec / 60)).slice(-2) + ':' + ('0' + (sec % 60)).slice(-2);
}
function recTick(){
  if (!REC.active || !REC.t0) return;
  var sec = (Date.now() - REC.t0) / 1000;
  var el = document.getElementById('recTime');
  if (el) el.textContent = recFmtTime(sec);
  if (sec >= REC.maxSec && !REC.stopping) recStop();
}
function recSetupMeter(stream){
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    REC.actx = new AC();
    if (REC.actx.state === 'suspended'){ try { REC.actx.resume(); } catch (e) {} }
    REC.src = REC.actx.createMediaStreamSource(stream);
    REC.anl = REC.actx.createAnalyser();
    REC.anl.fftSize = 256;
    REC.src.connect(REC.anl);
    REC.data = new Uint8Array(REC.anl.fftSize);
    var lv = document.getElementById('recLevel');
    function loop(){
      if (!REC.active || !REC.anl || !REC.data) return;
      try {
        REC.anl.getByteTimeDomainData(REC.data);
        var sum = 0;
        for (var i = 0; i < REC.data.length; i++){
          var v = (REC.data[i] - 128) / 128;
          sum += v * v;
        }
        var rms = Math.sqrt(sum / REC.data.length);
        var pct = Math.max(3, Math.min(100, Math.round(rms * 320)));
        if (lv) lv.style.width = pct + '%';
      } catch (e) {}
      REC.raf = (window.requestAnimationFrame || function(f){ return setTimeout(f, 50); })(loop);
    }
    loop();
  } catch (e) {}
}
function recStart(){
  var mask = document.getElementById('recMask');
  if (!mask) return;
  if (!recSupported()){
    toastEdit && toastEdit('当前浏览器不支持直接录音，请用系统录音机录好再点这里上传');
    return;
  }
  if (REC.active || REC.starting) return;
  if (typeof stopAudio === 'function') stopAudio();
  REC.starting = true; REC.cancelled = false; REC.stopping = false; REC.chunks = [];
  mask.hidden = false;
  var tEl = document.getElementById('recTime'); if (tEl) tEl.textContent = '00:00';
  var sEl = document.getElementById('recStateTxt'); if (sEl) sEl.textContent = '正在准备麦克风…';
  var dEl = document.getElementById('recDot'); if (dEl) dEl.classList.remove('live');
  var sb = document.getElementById('recStop');
  if (sb){ sb.disabled = true; sb.textContent = '停止并转谱'; }
  var tip = document.getElementById('recTip');
  if (tip){
    tip.className = 'rec-tip';
    tip.textContent = '把手机放在钢琴旁 / 嘴边，安静环境下效果更好。最长 3 分钟，停止后自动加入转谱队列。';
  }
  var lv0 = document.getElementById('recLevel'); if (lv0) lv0.style.width = '0%';
  var audioOpts = { audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } };
  navigator.mediaDevices.getUserMedia(audioOpts).catch(function(e){
    if (e && (e.name === 'OverconstrainedError' || e.name === 'TypeError')){
      return navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw e;
  }).then(function(stream){
    if (!mask || mask.hidden || REC.cancelled){
      try { stream.getTracks().forEach(function(t){ t.stop(); }); } catch (e) {}
      return;
    }
    REC.stream = stream;
    REC.chunks = [];
    REC.mime = recPickMime();
    try {
      REC.mr = REC.mime ? new MediaRecorder(stream, { mimeType: REC.mime }) : new MediaRecorder(stream);
    } catch (e) {
      REC.mr = new MediaRecorder(stream);
    }
    REC.mr.ondataavailable = function(ev){
      if (ev && ev.data && ev.data.size) REC.chunks.push(ev.data);
    };
    REC.mr.onerror = function(ev){
      recAbort('录音出错了：' + ((ev && ev.error && ev.error.message) || '未知错误'));
    };
    REC.mr.onstop = recFinish;
    REC.mr.start(250);
    REC.active = true; REC.starting = false;
    REC.t0 = Date.now();
    if (dEl) dEl.classList.add('live');
    if (sEl) sEl.textContent = '正在录音…';
    if (sb) sb.disabled = false;
    REC.timer = setInterval(recTick, 200);
    recSetupMeter(stream);
    recTick();
  }).catch(function(e){
    REC.starting = false;
    if (REC.cancelled){ recCleanup(); return; }
    var tp = document.getElementById('recTip');
    if (tp){
      tp.className = 'rec-tip err';
      tp.textContent = '没有拿到麦克风权限 / 设备不可用。请在浏览器地址栏允许麦克风后重试，或直接用系统录音机录好再点上传。';
    }
    var st2 = document.getElementById('recStateTxt'); if (st2) st2.textContent = '麦克风不可用';
    var sb2 = document.getElementById('recStop'); if (sb2) sb2.disabled = true;
  });
}
function recStop(){
  if (!REC.active || REC.stopping || !REC.mr) return;
  REC.stopping = true;
  var sb = document.getElementById('recStop');
  if (sb){ sb.disabled = true; sb.textContent = '正在整理录音…'; }
  var st = document.getElementById('recStateTxt'); if (st) st.textContent = '正在结束录音…';
  try { REC.mr.stop(); } catch (e) { recAbort('停止录音失败，请重试'); }
}
function recAbort(msg){
  REC.cancelled = true;
  try { if (REC.mr && REC.mr.state && REC.mr.state !== 'inactive') REC.mr.stop(); } catch (e) {}
  recCleanup();
  var mask = document.getElementById('recMask'); if (mask) mask.hidden = true;
  if (msg) toastEdit && toastEdit(msg);
}
function recCancel(){
  REC.cancelled = true;
  try { if (REC.mr && REC.mr.state && REC.mr.state !== 'inactive') REC.mr.stop(); } catch (e) {}
  recCleanup();
  var mask = document.getElementById('recMask'); if (mask) mask.hidden = true;
}
function recFinish(){
  REC.active = false;
  if (REC.cancelled){ recCleanup(); return; }
  var chunks = REC.chunks || [];
  var mime = REC.mime || (REC.mr && REC.mr.mimeType) || (chunks[0] && chunks[0].type) || 'audio/webm';
  var sec = REC.t0 ? (Date.now() - REC.t0) / 1000 : 0;
  var blob = null;
  try { blob = new Blob(chunks, { type: mime }); } catch (e) {}
  recCleanup();
  var mask = document.getElementById('recMask'); if (mask) mask.hidden = true;
  if (!blob || blob.size < 800 || sec < 0.35){
    toastEdit && toastEdit('录音太短了，再录一段试试');
    return;
  }
  var ext = /mp4/.test(mime) ? 'm4a' : (/ogg/.test(mime) ? 'ogg' : 'webm');
  var d = new Date();
  function p2(n){ return (n < 10 ? '0' : '') + n; }
  var fname = '手机录音_' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '_' +
              p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + '.' + ext;
  var file = null;
  try { file = new File([blob], fname, { type: mime }); } catch (e) {
    try { file = new Blob([blob], { type: mime }); file.name = fname; } catch (e2) {}
  }
  if (!file){ toastEdit && toastEdit('录音文件生成失败，请重试'); return; }
  toastEdit && toastEdit('录音完成（' + Math.round(sec) + ' 秒），已加入转谱队列');
  try { handleFiles([file]); } catch (e) { console.error(e); }
  setTimeout(function(){
    var q = document.getElementById('jobQueue');
    if (q && q.classList.contains('on') && q.scrollIntoView){
      q.scrollIntoView({ behavior: (typeof _scrollBehavior === 'function' ? _scrollBehavior() : 'smooth'), block: 'center' });
    }
  }, 120);
}
function recordInit(){
  var btn = document.getElementById('btnRec');
  var wrap = btn ? btn.parentNode : null;
  if (!btn) return;
  if (!recSupported()){
    if (wrap) wrap.hidden = true;
    return;
  }
  btn.addEventListener('click', function(ev){
    ev.preventDefault();
    ev.stopPropagation();
    recStart();
  });
  var stopB = document.getElementById('recStop');
  if (stopB) stopB.addEventListener('click', recStop);
  var cancelB = document.getElementById('recCancel');
  if (cancelB) cancelB.addEventListener('click', recCancel);
  var closeB = document.getElementById('recClose');
  if (closeB) closeB.addEventListener('click', recCancel);
  var mask = document.getElementById('recMask');
  if (mask) mask.addEventListener('click', function(ev){
    if (ev.target === mask) recCancel();
  });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && mask && !mask.hidden) recCancel();
  });
  window.addEventListener('pagehide', function(){ if (REC.active || REC.starting) recCancel(); });
}

function mobileEnhanceInit(){
  mobileDockInit();
  recordInit();
}
mobileEnhanceInit();

/* ---------- 启动 ---------- */
/* v0.65.0：先把按钮 / 标签 / 上传 / 试听绑定好，再渲染示例谱。
   以前 initUI() 要等 abcjs 动态注入并加载完；装到手机桌面后网络慢或内核缓存缺失时，
   整个页面按钮长时间没绑定，用户看到的就是「点了没反应」。 */
function _renderDemoBoot(){
  try{
    state.abc = DEMO_ABC;
    state.title = '小星星（示例）';
    state.bpm = 100;
    state.keyName = 'C';
    state.notes = DEMO_NOTES;
    renderScore(DEMO_ABC);
    renderJianpuView();
    setView(state.view || 'staff');
  }catch(e){}
  document.getElementById('result').classList.add('on');
}
/* ===================== v0.80.0：MIDI 音色扩展（独立模块） =====================
   把当前音色的 88 键（A0–C8）真实采样一次性预载到低延迟试音上下文：
   - 30 组锚点（21..108 每 3 半音）覆盖全部 88 键，每键 ±1 半音内变调，全部走真实采样；
   - 预载完成后 midiVoiceStart 不再退回合成音（除非用户关闭扩展/真实音色开关）；
   - 模块内显示逐键覆盖、延迟拆分（音频输出缓冲 / MIDI 输入处理）与低延迟上下文信息。 */
var MIDI_EXT_ANCHORS = (function(){ var a = []; for (var m = 21; m <= 108; m += 3) a.push(m); return a })();
var MIDI_EXT_STORE = 'ps_midiExtCfg';
var midiExt = {
  enabled: true, latFirst: false, timbre: '', loading: false, total: MIDI_EXT_ANCHORS.length,
  done: 0, fail: 0, failed: {}, gen: 0, ready: false, lastProcMs: null,
  open: false, _p: null, _stripBuilt: false, _btOut: false, _outChecked: false
};
try {
  var _meCfg = JSON.parse(localStorage.getItem(MIDI_EXT_STORE) || '{}');
  if (_meCfg && typeof _meCfg.enabled === 'boolean') midiExt.enabled = _meCfg.enabled;
  if (_meCfg && typeof _meCfg.latFirst === 'boolean') midiExt.latFirst = _meCfg.latFirst;
} catch (e) {}
function midiExtSaveCfg(){
  try { localStorage.setItem(MIDI_EXT_STORE, JSON.stringify({ enabled: !!midiExt.enabled, latFirst: !!midiExt.latFirst })) } catch (e) {}
}
/* 检测是否正通过蓝牙耳机/音箱输出：浏览器只能从 audiooutput 的设备名判断（需已授权），
   识别到蓝牙时明确提示蓝牙本身会额外增加 100–300 ms，避免用户误以为是软件延迟。 */
function midiExtCheckOutputs(){
  midiExt._outChecked = false; midiExt._btOut = false;
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function'){ midiExtRenderLatency(); return Promise.resolve(false) }
  return navigator.mediaDevices.enumerateDevices().then(function(list){
    var bt = (list || []).filter(function(d){ return d.kind === 'audiooutput' && /蓝牙|bluetooth|airpods|buds|beats|jbl|bose|sony wh|freebuds|redmi buds|oppo enco|qcy/i.test(d.label || '') });
    midiExt._btOut = bt.length > 0;
    midiExt._btOutName = bt.length ? bt[0].label : '';
    midiExt._outChecked = true;
    midiExtRenderLatency();
    return midiExt._btOut;
  }).catch(function(){ midiExt._outChecked = true; midiExtRenderLatency(); return false });
}
function midiExtCoverage(tb){
  tb = tb || synth.timbre || 'piano';
  var keys = 0, anchors = 0;
  MIDI_EXT_ANCHORS.forEach(function(a){ if (realBank[tb + '|' + a]) anchors++ });
  for (var m = 21; m <= 108; m++){ if (realBank[tb + '|' + anchorMidi(m)]) keys++ }
  return { keys: keys, anchors: anchors, totalAnchors: MIDI_EXT_ANCHORS.length, ready: keys === 88 && anchors === MIDI_EXT_ANCHORS.length };
}
function midiExtLoadOne(tb, anchor, ctx){
  ctx = ctx || previewTapCtx();
  if (!ctx) return Promise.resolve(false);
  if (realBank[tb + '|' + anchor]) return Promise.resolve(true);
  return loadSample(ctx, tb, anchor).then(function(){
    delete midiExt.failed[anchor];
    if (midiExt.open) midiExtRender();
    return true;
  }, function(){
    midiExt.failed[anchor] = 1;
    if (midiExt.open) midiExtRender();
    return false;
  });
}
function midiExtPreload(tb, force){
  tb = tb || synth.timbre || 'piano';
  if (!REAL_ON || typeof fetch !== 'function'){ if (midiExt.open) midiExtRender(); return Promise.resolve({ done: 0, fail: 0, skipped: true }) }
  if (!midiExt.enabled && !force){ if (midiExt.open) midiExtRender(); return Promise.resolve({ done: 0, fail: 0, skipped: true }) }
  var ctx = previewTapCtx();
  if (!ctx){ if (midiExt.open) midiExtRender(); return Promise.resolve({ done: 0, fail: 0, noCtx: true }) }
  if (midiExt.loading && midiExt.timbre === tb && !force && midiExt._p) return midiExt._p;
  var gen = ++midiExt.gen;
  midiExt.timbre = tb; midiExt.loading = true; midiExt.done = 0; midiExt.fail = 0;
  midiExt.failed = {}; midiExt.ready = false;
  midiExtRender();
  /* 常用中音区优先，尽早让第一下按键也有真实音色 */
  var q = MIDI_EXT_ANCHORS.slice().sort(function(a, b){
    return (Math.abs(a - 60) - Math.abs(b - 60)) || (a - b);
  });
  var nPar = _isMobileRuntime() ? 2 : 4;
  function worker(){
    if (gen !== midiExt.gen || !q.length) return Promise.resolve();
    var a = q.shift();
    var p = realBank[tb + '|' + a] ? Promise.resolve(true) : loadSample(ctx, tb, a).then(function(){ return true }, function(){ return false });
    return p.then(function(ok){
      if (gen !== midiExt.gen) return;
      if (ok) delete midiExt.failed[a];
      else { midiExt.failed[a] = 1; midiExt.fail++; }
      midiExt.done++;
      midiExtRender();
      return worker();
    });
  }
  var ws = [];
  for (var i = 0; i < nPar; i++) ws.push(worker());
  var pp = Promise.all(ws).then(function(){
    if (gen !== midiExt.gen) return { stale: true };
    midiExt.loading = false;
    var cov = midiExtCoverage(tb);
    midiExt.ready = cov.ready && midiExt.fail === 0;
    if (midiExt.ready) delete realOff[tb];
    midiExtRender();
    if (typeof midiFabPopulate === 'function') midiFabPopulate();
    return { done: midiExt.done, fail: midiExt.fail, coverage: cov, ready: midiExt.ready };
  });
  midiExt._p = pp;
  return pp;
}
function midiExtOnTimbreChange(tb){
  tb = tb || synth.timbre || 'piano';
  if (midiExt.open) midiExtSyncControls();
  if (midiExt.enabled && (midi.connected || midiExt.open)) midiExtPreload(tb);
  else midiExtRender();
}
function midiExtBuildStrip(){
  var box = document.getElementById('meKeys');
  if (!box || midiExt._stripBuilt) return;
  midiExt._stripBuilt = true;
  var html = '';
  for (var m = 21; m <= 108; m++){
    var pc = m % 12, black = (pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10);
    html += '<i class="mk' + (black ? ' bk' : '') + '" data-m="' + m + '" title="' + midiName(m) + '"></i>';
  }
  box.innerHTML = html;
}
function midiExtPaintStrip(tb){
  midiExtBuildStrip();
  var box = document.getElementById('meKeys');
  if (!box) return;
  var kids = box.children;
  for (var i = 0; i < kids.length; i++){
    var m = +kids[i].getAttribute('data-m');
    var ok = !!realBank[tb + '|' + anchorMidi(m)];
    if (kids[i]._ok !== ok){ kids[i]._ok = ok; kids[i].classList.toggle('rd', ok) }
  }
}
function midiExtSyncControls(){
  var sel = document.getElementById('meTimbre');
  var tb = synth.timbre || 'piano';
  if (sel && sel.options.length){
    if (document.activeElement !== sel && sel.value !== tb) sel.value = tb;
  }
  var chk = document.getElementById('meEnable');
  if (chk) chk.checked = !!midiExt.enabled;
}
function midiExtRenderLatency(){
  var mask = document.getElementById('midiExtMask');
  if (!mask || mask.hidden) return;
  var set = function(id, txt){ var e = document.getElementById(id); if (e && e.textContent !== txt) e.textContent = txt };
  var tag = '未连接';
  var ble = midi && midi.ble ? midi.ble : {};
  if (midi && midi.connected) tag = '已连接 · ' + (midi.transport === 'ble' || ble.connected ? '蓝牙直连' : 'USB / 系统 MIDI');
  else if (midi && midi.connecting) tag = '连接中…';
  set('meLatTag', tag);
  var ctxTxt = '未创建（打开模块或按琴键后建立）', outMs = null, outTxt = '--';
  try {
    var c = (typeof tapCtx !== 'undefined' && tapCtx && tapCtx.state !== 'closed') ? tapCtx : null;
    if (c){
      var bl = (typeof c.baseLatency === 'number') ? c.baseLatency : NaN;
      var ol = (typeof c.outputLatency === 'number') ? c.outputLatency : NaN;
      var hasOut = !isNaN(bl) || !isNaN(ol);
      if (hasOut) outMs = ((isNaN(bl) ? 0 : bl) + (isNaN(ol) ? 0 : ol)) * 1000;
      ctxTxt = 'interactive 低延迟 · ' + (c.sampleRate || '--') + ' Hz · ' + c.state;
      outTxt = hasOut
        ? (outMs.toFixed(1) + ' ms（base ' + (isNaN(bl) ? '--' : (bl * 1000).toFixed(1)) + ' + output ' + (isNaN(ol) ? '--' : (ol * 1000).toFixed(1)) + '）')
        : '浏览器未提供缓冲数值';
    }
  } catch (e) {}
  set('meLatCtx', ctxTxt);
  set('meLatOut', outTxt);
  var lf = document.getElementById('meLatFirst');
  if (lf) lf.checked = !!midiExt.latFirst;
  var warn = document.getElementById('meOutWarn');
  if (warn){
    if (midiExt._btOut) warn.textContent = '检测到蓝牙音频输出' + (midiExt._btOutName ? '（' + midiExt._btOutName + '）' : '') + '：蓝牙耳机/音箱本身会额外增加约 100–300 ms 延迟，建议改用有线耳机或设备扬声器；已开启「延迟优先」时停止主试听释放低延迟通道。';
    else if (midiExt._outChecked && !midiExt._btOut) warn.textContent = '当前输出不是蓝牙设备（或浏览器未返回设备名）；若使用蓝牙耳机，仍可能有 100–300 ms 额外延迟。';
    else warn.textContent = '无法读取输出设备名称；若使用蓝牙耳机，通常额外增加 100–300 ms，建议有线耳机/设备扬声器。';
    warn.className = 'me-lat-tip' + (midiExt._btOut ? ' bt' : '');
  }
  var proc = (midi && typeof midi.lastProcMs === 'number') ? midi.lastProcMs : null;
  var bleProc = (midi && midi.ble && midi.ble.stats && midi.ble.stats.procN) ? midi.ble.stats.procLast : null;
  var inTxt = '待按键';
  if (bleProc != null) inTxt = '蓝牙包 ' + bleProc.toFixed(2) + ' ms' + (proc != null ? ' · 起音 ' + proc.toFixed(2) + ' ms' : '');
  else if (proc != null) inTxt = '起音 ' + proc.toFixed(2) + ' ms';
  set('meLatIn', inTxt);
  var totalTxt = '--';
  if (outMs != null) totalTxt = '≈ ' + (outMs + (proc || 0)).toFixed(1) + ' ms（页面内）';
  else if (proc != null) totalTxt = '≈ ' + proc.toFixed(2) + ' ms（仅处理）';
  set('meLatTotal', totalTxt);
}
function midiExtRender(){
  var mask = document.getElementById('midiExtMask');
  if (!mask || mask.hidden){ midiExtPaintStrip(synth.timbre || 'piano'); return; }
  midiExtBuildStrip();
  midiExtSyncControls();
  var tb = synth.timbre || 'piano';
  var cov = midiExtCoverage(tb);
  var same = midiExt.timbre === tb;
  var loading = same && midiExt.loading;
  var done = same ? midiExt.done : 0;
  var fail = same ? midiExt.fail : 0;
  var bar = document.getElementById('meBar');
  if (bar){
    var pct = Math.max(0, Math.min(100, cov.anchors / midiExt.total * 100));
    bar.style.width = pct.toFixed(1) + '%';
    bar.className = loading ? 'run' : (fail ? 'warn' : (cov.ready ? 'ok' : ''));
  }
  var stats = document.getElementById('meStats');
  if (stats){
    if (loading) stats.textContent = '正在预载 ' + done + ' / ' + midiExt.total + ' 组锚点 · 已覆盖 ' + cov.keys + ' / 88 键（中音区优先）';
    else if (fail) stats.textContent = '预载完成但有 ' + fail + ' 组失败 · 已覆盖 ' + cov.keys + ' / 88 键 · 可点「重试失败项」';
    else if (cov.ready) stats.textContent = '88 / 88 键已就绪 · 30 组真实采样已载入低延迟通道，不会掉回合成音';
    else stats.textContent = '未预载 · 已覆盖 ' + cov.keys + ' / 88 键' + (same && midiExt.done ? ('（' + done + '/' + midiExt.total + '）') : '');
  }
  var hint = document.getElementById('meHint');
  if (hint){
    if (!REAL_ON) hint.textContent = '「真实音色」开关已关闭，请先到试听区打开';
    else if (!midiExt.enabled) hint.textContent = '自动预载已关闭；点「预载全部 88 键」仍可手动预载';
    else if (loading) hint.textContent = '正在载入，请稍候…';
    else if (cov.ready) hint.textContent = '就绪：任意 88 键都走真实采样';
    else hint.textContent = '建议连接 MIDI 后先预载，再开始弹奏';
  }
  var pre = document.getElementById('mePreload');
  if (pre){ pre.disabled = loading; pre.textContent = loading ? '预载中…' : (cov.ready ? '重新预载' : '预载全部 88 键') }
  var retry = document.getElementById('meRetry');
  if (retry) retry.disabled = loading || !fail;
  midiExtPaintStrip(tb);
  midiExtRenderLatency();
}
function midiExtPopulateTimbreSelect(){
  var sel = document.getElementById('meTimbre');
  if (!sel || sel.options.length) return;
  var h = '';
  Object.keys(TIMBRES).forEach(function(k){
    var T = TIMBRES[k] || {};
    h += '<option value="' + k + '">' + (T.label || k) + '</option>';
  });
  sel.innerHTML = h;
}
function openMidiExt(){
  var mask = document.getElementById('midiExtMask');
  if (!mask) return;
  midiExt.open = true;
  mask.hidden = false;
  document.documentElement.classList.add('me-open');
  midiExtPopulateTimbreSelect();
  midiExtSyncControls();
  midiExtRender();
  if (midiExt.enabled && REAL_ON && midiExtCoverage(synth.timbre || 'piano').keys < 88){
    midiExtPreload(synth.timbre || 'piano').catch(function(){});
  }
  midiExtCheckOutputs();
  if (midiExt.latFirst){ try { previewTapCtx() } catch(e){} }
}
function closeMidiExt(){
  midiExt.open = false;
  var mask = document.getElementById('midiExtMask');
  if (mask) mask.hidden = true;
  document.documentElement.classList.remove('me-open');
}
(function(){
  function bind(){
    var btn = document.getElementById('btnMidiExt');
    if (btn && !btn._meBound){ btn._meBound = 1; btn.addEventListener('click', function(ev){ ev.preventDefault(); openMidiExt() }) }
    var x = document.getElementById('meClose');
    if (x && !x._meBound){ x._meBound = 1; x.addEventListener('click', function(ev){ ev.preventDefault(); closeMidiExt() }) }
    var mask = document.getElementById('midiExtMask');
    if (mask && !mask._meBound){
      mask._meBound = 1;
      mask.addEventListener('click', function(ev){ if (ev.target === mask) closeMidiExt() });
      document.addEventListener('keydown', function(ev){ if (ev.key === 'Escape' && !mask.hidden) closeMidiExt() });
    }
    var sel = document.getElementById('meTimbre');
    if (sel && !sel._meBound){
      sel._meBound = 1;
      sel.addEventListener('change', function(){
        var v = sel.value, ts = document.getElementById('timbreSel');
        if (ts){ ts.value = v; try { ts.dispatchEvent(new Event('change', { bubbles: true })) } catch(e){ synth.timbre = v; midiExtOnTimbreChange(v) } }
        else { synth.timbre = v; midiExtOnTimbreChange(v) }
      });
    }
    var chk = document.getElementById('meEnable');
    if (chk && !chk._meBound){
      chk._meBound = 1;
      chk.addEventListener('change', function(){
        midiExt.enabled = !!chk.checked;
        midiExtSaveCfg();
        if (midiExt.enabled) midiExtPreload(synth.timbre || 'piano', true).catch(function(){});
        else midiExtRender();
      });
    }
    var pre = document.getElementById('mePreload');
    if (pre && !pre._meBound){ pre._meBound = 1; pre.addEventListener('click', function(ev){ ev.preventDefault(); midiExtPreload(synth.timbre || 'piano', true).catch(function(){}) }) }
    var retry = document.getElementById('meRetry');
    if (retry && !retry._meBound){ retry._meBound = 1; retry.addEventListener('click', function(ev){ ev.preventDefault(); midiExtPreload(synth.timbre || 'piano', true).catch(function(){}) }) }
    var lf = document.getElementById('meLatFirst');
    if (lf && !lf._meBound){
      lf._meBound = 1;
      lf.addEventListener('change', function(){
        midiExt.latFirst = !!lf.checked;
        midiExtSaveCfg();
        if (midiExt.latFirst){
          try { if (typeof synth !== 'undefined' && synth.playing && typeof stopAudio === 'function') stopAudio(); } catch(e){}
          try { var c = previewTapCtx(); if (c && c.state === 'suspended') c.resume(); } catch(e){}
        }
        midiExtRenderLatency();
        midiExtRender();
      });
    }
    var mfpExt = document.getElementById('mfpExt');
    if (mfpExt && !mfpExt._meBound){
      mfpExt._meBound = 1;
      mfpExt.addEventListener('click', function(ev){
        ev.preventDefault();
        var pop = document.getElementById('midiFabPop'); if (pop) pop.hidden = true;
        openMidiExt();
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 30);
})();

function _bootApp(){
  initUI();
  try {
    probeBackend().then(function(ok){
      if (ok) checkRestoreJobs();
    }).catch(function(){});
  } catch (e) {}
  if (window.ABCJS){
    _renderDemoBoot();
    return;
  }
  loadAbcjs().then(function(){
    if (window.ABCJS) _renderDemoBoot();
    else document.getElementById('staffView').innerHTML =
      '<div style="padding:30px;text-align:center;color:#8B6A2E;font-size:13px">' +
      '排版库没能加载（可能需要网络）。上传和解析逻辑仍在，但谱面渲染不可用。</div>';
  }).catch(function(){
    document.getElementById('staffView').innerHTML =
      '<div style="padding:30px;text-align:center;color:#8B6A2E;font-size:13px">' +
      '排版库没能加载（可能需要网络）。上传和解析逻辑仍在，但谱面渲染不可用。</div>';
  });
}
_bootApp();
