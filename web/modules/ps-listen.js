/* 谱刻 PICKSCORE v0.80.0：独立「听歌模式」播放器
   - 曲库一键播放（点击曲谱库或顶部「听歌」）
   - 全屏播放器：上一首/下一首、列表循环/单曲循环/随机、定时关闭、进度拖动、音色、音量
   - 后台/锁屏：Media Session 元数据与媒体按键；AudioContext 被来电/系统打断自动暂停并恢复
   - 记住上次进度（localStorage ps_listenPos，按曲目 id 存）
   依赖 app.js 的全局：state/synth/audioCtx/ensureCtx/stopAudio/pauseAudio/resumeAudio/
   playNoteSequence/applyBackendResult/apiFetch/_histCache/_localRefreshCache/_localGet/BACKEND_OK */
var LISTEN_POS_KEY = 'ps_listenPos_v1';
var listen = {
  on: false, playing: false, loading: false, loadAt: 0,
  queue: [], idx: -1, id: '', title: '',
  mode: 'list', sleepMin: 0, sleepAt: 0, sleepTimer: null,
  wasAudible: false, timer: null, seeking: false, resumeAfterInterrupt: false,
  lastSave: 0, _ctxBound: null, vol: 100,
  /* v0.80.x：暂停位置 / 切音色/拖进度防误判曲终 / 新起播后重新应用音量 */
  _pausedSec: -1, _loadToken: 0, _switchToken: 0, _appliedMaster: null, _appliedVol: -1,
  /* v0.80.0：Android 原生前台播放服务（通知栏 / 锁屏 / 蓝牙媒体键）同步状态 */
  _nativeStarted: false, _nativeActive: false
};

/* ===== v0.80.0：Android 原生前台播放桥（NativePlayback 插件）+ Media Session 兜底 ===== */
var _listenNativePlugin = null, _listenNativeBound = false;
var _listenNativeSig = '', _listenNativeAt = 0;
function _listenNativeGet(){
  if (_listenNativePlugin) return _listenNativePlugin;
  try {
    if (typeof _isNativeApp === 'function' && !_isNativeApp()) return null;
    var c = window.Capacitor;
    if (!c) return null;
    if (c.Plugins && c.Plugins.NativePlayback) _listenNativePlugin = c.Plugins.NativePlayback;
    else if (typeof c.registerPlugin === 'function') _listenNativePlugin = c.registerPlugin('NativePlayback');
  } catch (e) {}
  return _listenNativePlugin;
}
function _listenNativePayload(){
  var it = listen.queue[listen.idx] || null;
  var audible = !!(listen.playing && synth.playing && !synth.paused);
  var dur = listenDurSec() || 0;
  var pos = listenCurSec() || 0;
  return {
    title: listen.title || (it && it.title) || '未命名',
    playing: audible,
    hasPrev: listen.queue.length > 1,
    hasNext: listen.queue.length > 1,
    duration: dur,
    position: Math.max(0, Math.min(dur || pos, pos))
  };
}
function _listenNativeStop(){
  var p = _listenNativeGet();
  listen._nativeStarted = false; listen._nativeActive = false;
  _listenNativeSig = ''; _listenNativeAt = 0;
  if (p && typeof p.stop === 'function') {
    try { var r = p.stop(); if (r && r.catch) r.catch(function(){}); } catch (e) {}
  }
}
function _listenNativeBind(){
  var p = _listenNativeGet();
  if (!p || _listenNativeBound) return p;
  _listenNativeBound = true;
  try {
    if (typeof p.addListener === 'function'){
      Promise.resolve(p.addListener('action', function(ev){
        var a = ev && ev.action;
        if (a === 'play') listenPlay();
        else if (a === 'pause') listenPause();
        else if (a === 'toggle') listenToggle();
        else if (a === 'next') listenNext();
        else if (a === 'prev') listenPrev();
        else if (a === 'seek' && ev && typeof ev.position === 'number') listenSeekTo(ev.position);
        else if (a === 'stop'){ listenPause(); listenClose(); _listenNativeStop(); }
      })).catch(function(){});
    }
  } catch (e) {}
  return p;
}
/* 把当前曲名/播放状态/进度同步给原生通知栏与锁屏；切后台时由原生前台服务与 PARTIAL_WAKE_LOCK 维持播放 */
function _listenNativeSync(force){
  var p = _listenNativeBind();
  if (!p) return;
  var pl = _listenNativePayload();
  if (pl.playing) listen._nativeActive = true;
  if (!listen._nativeActive) return;
  var sig = [pl.title, pl.playing ? 1 : 0, pl.hasPrev ? 1 : 0, pl.hasNext ? 1 : 0, Math.round(pl.duration * 10)].join('|');
  var now = Date.now();
  if (!force && sig === _listenNativeSig && now - _listenNativeAt < 900) return;
  var method = (!listen._nativeStarted && typeof p.start === 'function') ? 'start'
             : (typeof p.update === 'function' ? 'update' : (typeof p.start === 'function' ? 'start' : ''));
  if (!method) return;
  _listenNativeSig = sig; _listenNativeAt = now; listen._nativeStarted = true;
  try {
    var r = p[method](pl);
    if (r && typeof r.catch === 'function') r.catch(function(){ listen._nativeStarted = false; _listenNativeSig = ''; });
  } catch (e) { listen._nativeStarted = false; _listenNativeSig = ''; }
}

function listenFmtTime(sec){
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  var m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}
function listenReadPos(){
  try { return JSON.parse(localStorage.getItem(LISTEN_POS_KEY) || '{}') || {} } catch (e) { return {} }
}
function listenWritePos(id, sec){
  if (!id) return;
  try {
    var all = listenReadPos();
    all[id] = { t: Math.max(0, Number(sec) || 0), at: Date.now() };
    var keys = Object.keys(all);
    if (keys.length > 80){
      keys.sort(function(a, b){ return (all[a].at || 0) - (all[b].at || 0) });
      while (keys.length > 80) delete all[keys.shift()];
    }
    localStorage.setItem(LISTEN_POS_KEY, JSON.stringify(all));
  } catch (e) {}
}
function listenPosOf(id){
  var all = listenReadPos(), rec = all[id];
  return (rec && rec.t > 4) ? rec.t : 0;
}
function listenDurSec(){
  try {
    var tl = playbackTimeline();
    /* v0.80.x：tl.tm.barLen 是「网格格数」，不是秒！以前 bars*barLen 直接把格数当时长，
       一首 3 分钟的歌会显示成 48:32 / 74:08。必须经 tm.tOf() 换算成播放秒。 */
    var u = tl.bars * tl.tm.barLen;
    var sec = tl.tm.tOf(u);
    return (isFinite(sec) && sec > 0) ? sec : 0;
  } catch (e) { return 0 }
}
/* 只用 AudioContext 时钟算当前位置（暂停时 AudioContext 被挂起，currentTime 冻结，同样成立） */
function listenRawSec(){
  if (!synth.playing || !audioCtx) return 0;
  if (typeof synth.t0 !== 'number' || !isFinite(synth.t0) || !isFinite(audioCtx.currentTime)) return 0;
  var p = (synth.base || 0) + (audioCtx.currentTime - synth.t0);
  if (!isFinite(p)) return 0;
  return Math.max(0, p);
}
function listenCurSec(){
  var dur = listenDurSec();
  var p = 0;
  if (synth.playing){
    /* 暂停中优先用暂停瞬间保存的位置，避免 suspend 异步生效前时钟多走一点 */
    p = (synth.paused && listen._pausedSec >= 0) ? listen._pausedSec : listenRawSec();
  } else if (listen._pausedSec >= 0){
    /* 暂停后换了音色 / 拖了进度，音频已停但位置要保留，不能归零 */
    p = listen._pausedSec;
  }
  if (!isFinite(p) || p < 0) p = 0;
  return dur > 0 ? Math.min(dur, p) : p;
}
/* 安全地停掉当前音频并从 sec 处重新起播（切音色 / 拖进度用）。
   keepPlaying=false 时只停播并记住位置，等用户点播放时从该位置继续。 */
function listenRestartAt(sec, keepPlaying){
  var dur = listenDurSec();
  sec = Number(sec) || 0;
  if (dur > 0.2) sec = Math.max(0, Math.min(dur - 0.2, sec));
  else sec = Math.max(0, sec);
  var tok = ++listen._switchToken;
  listen.wasAudible = false;
  listen._appliedMaster = null;
  listen._appliedVol = -1;
  stopAudio();                       /* 会清掉 synth.endedNaturally，旧曲终信号不能沿用 */
  if (!keepPlaying){
    listen.playing = false;
    listen._pausedSec = sec;
    listenSetPlayingUI();
    return;
  }
  listen.playing = true;
  listen.loading = false;
  listen.loadAt = Date.now();
  /* 取音色途中若被暂停，仍能记住这次要起播的位置；真正响起来后 listenTick 会清掉它 */
  listen._pausedSec = sec > 0.05 ? sec : -1;
  listenSyncUI();
  setTimeout(function(){
    if (tok !== listen._switchToken || !listen.playing) return;
    try { playNoteSequence(sec > 0.05 ? { from: sec } : undefined) } catch (e) {}
  }, 40);
}
function listenModeLabel(m){
  return m === 'one' ? '单曲循环' : (m === 'shuffle' ? '随机播放' : '列表循环');
}
function listenSleepLabel(){
  if (!listen.sleepAt) return '定时关闭：关';
  var left = Math.max(0, Math.ceil((listen.sleepAt - Date.now()) / 1000));
  return '定时关闭：' + Math.floor(left / 60) + ':' + (left % 60 < 10 ? '0' : '') + (left % 60);
}
function listenSetMediaSession(title){
  try {
    if (!('mediaSession' in navigator)) return;
    if (window.MediaMetadata){
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || '未命名', artist: '谱刻 PICKSCORE', album: '听歌模式'
      });
    }
    navigator.mediaSession.playbackState = listen.playing && synth.playing && !synth.paused ? 'playing' : 'paused';
    if (navigator.mediaSession.setActionHandler){
      navigator.mediaSession.setActionHandler('play', function(){ listenPlay() });
      navigator.mediaSession.setActionHandler('pause', function(){ listenPause() });
      navigator.mediaSession.setActionHandler('previoustrack', function(){ listenPrev() });
      navigator.mediaSession.setActionHandler('nexttrack', function(){ listenNext() });
      navigator.mediaSession.setActionHandler('seekto', function(d){
        if (d && typeof d.seekTime === 'number') listenSeekTo(d.seekTime);
      });
    }
  } catch (e) {}
}
function listenUpdateMediaPosition(){
  try {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    var dur = listenDurSec();
    if (!(dur > 0)) return;
    var pos = Math.min(dur, listenCurSec());
    navigator.mediaSession.setPositionState({ duration: dur, position: pos, playbackRate: synth.speed || 1 });
  } catch (e) {}
}

var _listenEls = {};
function listenEls(){
  if (_listenEls.mask && document.body && document.body.contains(_listenEls.mask)) return _listenEls;
  ['listenMask','listenClose','listenTitle','listenSub','listenSeek','listenCur','listenDur',
   'listenPrev','listenPlay','listenNext','listenMode','listenSleep','listenRefresh',
   'listenQueue','listenTimbre','listenVol','listenModeLbl','listenMini'].forEach(function(id){
    _listenEls[id] = document.getElementById(id);
  });
  _listenEls.mask = _listenEls.listenMask;
  return _listenEls;
}
function listenSyncUI(){
  var e = listenEls();
  var it = listen.queue[listen.idx] || null;
  if (e.listenTitle) e.listenTitle.textContent = listen.title || (it && it.title) || '未选择曲目';
  if (e.listenSub){
    var sub = it ? ('第 ' + (listen.idx + 1) + ' / ' + listen.queue.length + ' 首') : '从曲谱库选一首开始';
    if (listen.sleepAt) sub += ' · ' + listenSleepLabel();
    e.listenSub.textContent = sub;
  }
  if (e.listenModeLbl) e.listenModeLbl.textContent = listenModeLabel(listen.mode);
  if (e.listenMode) e.listenMode.textContent = '播放方式：' + listenModeLabel(listen.mode);
  if (e.listenSleep) e.listenSleep.textContent = listenSleepLabel();
  if (e.listenPlay) e.listenPlay.textContent = (listen.playing && synth.playing && !synth.paused) ? '⏸' : '▶';
  if (e.listenMini) e.listenMini.textContent = (listen.playing && synth.playing && !synth.paused) ? '听歌中 · ' + (listen.title || '') : '继续听歌';
  var dur = listenDurSec() || 0;
  if (e.listenDur) e.listenDur.textContent = listenFmtTime(dur);
  if (e.listenCur) e.listenCur.textContent = listenFmtTime(listenCurSec());
  // 队列列表
  if (e.listenQueue){
    var h = '';
    if (!listen.queue.length){
      h = '<div class="listen-empty">曲库还是空的：先转一首，或在曲谱库打开一首歌。</div>';
    } else {
      listen.queue.forEach(function(it, i){
        h += '<button type="button" class="listen-qitem' + (i === listen.idx ? ' on' : '') + '" data-li="' + i + '">' +
          '<span class="listen-qidx">' + (i === listen.idx && listen.playing ? '♪' : (i + 1)) + '</span>' +
          '<span class="listen-qtitle">' + String(it.title || '未命名').replace(/[<>&]/g, function(c){ return {'<':'&lt;','>':'&gt;','&':'&amp;'}[c] }) + '</span>' +
          '<span class="listen-qmeta">' + (it.noteCount ? it.noteCount + ' 音' : '本地') + '</span></button>';
      });
    }
    e.listenQueue.innerHTML = h;
  }
  listenSetMediaSession(listen.title || (it && it.title));
  _listenNativeSync(false);
}
function listenFillTimbres(){
  var sel = listenEls().listenTimbre;
  if (!sel || sel.options.length) return;
  var tb = (typeof TIMBRES !== 'undefined') ? TIMBRES : {};
  Object.keys(tb).forEach(function(k){
    var o = document.createElement('option');
    o.value = k; o.textContent = tb[k].label || k;
    sel.appendChild(o);
  });
  sel.value = synth.timbre || 'piano';
}
function listenSetPlayingUI(){
  var e = listenEls();
  if (e.listenPlay) e.listenPlay.textContent = (listen.playing && synth.playing && !synth.paused) ? '⏸' : '▶';
  var cur = document.querySelector('#result .play-btn, #btnPlay');
  if (cur && typeof syncPlayBtn === 'function') { try { syncPlayBtn() } catch (er) {} }
  listenSyncUI();
}

/* 曲库刷新：在线拉 /api/scores；离线读本地曲库；都没有则把当前谱放进队列 */
function listenRefreshQueue(keepCurrent){
  var done = function(items){
    var q = (items || []).map(function(it){
      return { id: it.id, title: it.title || '未命名', noteCount: it.noteCount || 0, local: !!it.local };
    });
    // 当前打开的谱若不在曲库（未保存的本地谱），也放进列表
    if (state.notes && state.notes.length && !q.length){
      q.push({ id: state.scoreId || '__current__', title: state.title || '当前曲谱', noteCount: state.notes.length, local: true });
    }
    var curId = listen.id || state.scoreId || '';
    listen.queue = q;
    if (keepCurrent && listen.id){
      var at = -1;
      for (var i = 0; i < q.length; i++) if (q[i].id === listen.id){ at = i; break }
      if (at >= 0) listen.idx = at;
      else { listen.idx = -1; listen.id = ''; }
    } else {
      var hit = -1;
      for (var k = 0; k < q.length; k++) if (q[k].id === curId){ hit = k; break }
      listen.idx = hit >= 0 ? hit : (q.length ? 0 : -1);
      listen.id = listen.idx >= 0 ? q[listen.idx].id : '';
    }
    listenSyncUI();
    return q;
  };
  if (BACKEND_OK === false){
    if (typeof _localRefreshCache === 'function') return _localRefreshCache().then(done).catch(function(){ return done(_histCache) });
    return Promise.resolve(done(_histCache));
  }
  if (typeof apiFetch === 'function'){
    return apiFetch('/api/scores', { cache: 'no-store' }, 8000)
      .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
      .then(function(j){ return done(j.items || []) })
      .catch(function(){ return done((typeof _histCache !== 'undefined' && _histCache) || []) });
  }
  return Promise.resolve(done((typeof _histCache !== 'undefined' && _histCache) || []));
}

function listenLoadItem(it, autoplay, resumePos){
  if (!it) return;
  var myTok = ++listen._loadToken;
  ++listen._switchToken;                 /* 作废上一首还没执行的重启回调 */
  listen.loading = true; listen.loadAt = Date.now();
  listen.wasAudible = false;
  listen._pausedSec = -1;
  listen._appliedMaster = null;
  listen._appliedVol = -1;
  listen.id = it.id || '';
  listen.title = it.title || '未命名';
  listen.playing = !!autoplay;
  stopAudio();
  listenSyncUI();
  function applyRes(res, title){
    if (myTok !== listen._loadToken) return;
    res = res || {};
    res.scoreId = res.scoreId || it.id;
    if (!Array.isArray(res.notes) || !res.notes.length){
      listen.loading = false; listen.playing = false;
      if (typeof toastEdit === 'function') toastEdit('听歌模式：这首曲谱没有可播放的音符');
      listenSyncUI();
      return;
    }
    // 听歌模式不受左右手分谱限制：playNoteSequence 在 listen.playing 时强制双手播放
    try { applyBackendResult(res, title || listen.title); } catch (e) {}
    listen.title = title || listen.title;
    listen.loading = false;
    listenSyncUI();
    if (!autoplay) return;
    setTimeout(function(){
      if (myTok !== listen._loadToken || !listen.playing || listen.id !== (it.id || '')) return;
      var pos = (typeof resumePos === 'number') ? resumePos : listenPosOf(it.id);
      var dur = listenDurSec();
      if (pos > 4 && dur > 10 && pos > dur - 8) pos = 0;   // 上次已听完，从头开始
      try { playNoteSequence(pos > 4 ? { from: pos } : undefined) } catch (e) {}
    }, 260);
  }
  if (it.id === '__current__' || (state.notes && state.notes.length && it.id && state.scoreId === it.id)){
    // 当前页面已经有这份谱，直接播（保留已加载的修改/草稿）
    listen.loading = false;
    listenSyncUI();
    if (autoplay){
      setTimeout(function(){
        if (myTok !== listen._loadToken || !listen.playing) return;
        var pos = (typeof resumePos === 'number') ? resumePos : listenPosOf(it.id);
        var dur = listenDurSec();
        if (pos > 4 && dur > 10 && pos > dur - 8) pos = 0;
        try { playNoteSequence(pos > 4 ? { from: pos } : undefined) } catch (e) {}
      }, 120);
    }
    return Promise.resolve();
  }
  if (it.local || BACKEND_OK === false || !it.id){
    return _localGet(it.id).then(function(blob){
      if (myTok !== listen._loadToken) return;
      if (!blob) throw new Error('本地曲库找不到这首');
      var res = blob.result || {}; res.scoreId = blob.id;
      applyRes(res, blob.title);
    }).catch(function(e){
      if (myTok !== listen._loadToken) return;
      listen.loading = false; listen.playing = false;
      if (typeof toastEdit === 'function') toastEdit('听歌模式打不开：' + (e && e.message ? e.message : e));
      listenSyncUI();
    });
  }
  return apiFetch('/api/scores/' + encodeURIComponent(it.id), { cache: 'no-cache' }, 12000)
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
    .then(function(blob){ applyRes(blob.result || {}, blob.title) })
    .catch(function(e){
      if (myTok !== listen._loadToken) return;
      listen.loading = false; listen.playing = false;
      if (typeof toastEdit === 'function') toastEdit('听歌模式打不开：' + (e && e.message ? e.message : e));
      listenSyncUI();
    });
}

function listenPlay(){
  if (!listen.queue.length){
    listenRefreshQueue(false).then(function(q){ if (q.length) listenLoadItem(q[listen.idx < 0 ? 0 : listen.idx], true) });
    return;
  }
  if (!state.notes || !state.notes.length || (listen.id && state.scoreId !== listen.id && !synth.playing && !synth.paused)){
    var it = listen.queue[listen.idx >= 0 ? listen.idx : 0];
    listenLoadItem(it, true);
    return;
  }
  var wasPaused = !!(synth.playing && synth.paused);
  var resumeAt = (listen._pausedSec >= 0) ? listen._pausedSec : 0;
  var alreadyPlaying = !!(synth.playing && !synth.paused);
  if (alreadyPlaying && listen.playing){ listenSetPlayingUI(); return; }
  listen.playing = true;
  if (wasPaused){
    listen._pausedSec = -1;
    resumeAudio();
    listenSetPlayingUI();
  } else if (alreadyPlaying){
    /* 主试听正在放（可能带着循环 / A–B / 单手段）：切进听歌模式时按整首双手重排 */
    listenRestartAt(listenRawSec(), true);
  } else if (resumeAt > 0.05){
    listenRestartAt(resumeAt, true);
  } else {
    ++listen._switchToken;               /* 取消任何尚未执行的重启回调，避免重复起播 */
    listen._pausedSec = -1;
    listen._appliedMaster = null;
    listen._appliedVol = -1;
    try { playNoteSequence() } catch (e) {}
    listenSetPlayingUI();
  }
}
function listenPause(){
  var wasPlaying = !!(synth.playing && !synth.paused);
  var sec = wasPlaying ? listenRawSec() : listenCurSec();
  listen._pausedSec = Math.max(0, isFinite(sec) ? sec : 0);
  listen.playing = false;                /* 先置 false，sync 暂停不会被 statechange 当成系统打断 */
  if (synth.pending){
    ++listen._switchToken;
    stopAudio();
  } else if (synth.playing && !synth.paused){
    listenWritePos(listen.id, listen._pausedSec);
    pauseAudio();
  } else if (synth.playing && synth.paused){
    listenWritePos(listen.id, listen._pausedSec);
  }
  listenSetPlayingUI();
}
function listenToggle(){
  if (listen.playing && synth.playing && !synth.paused) listenPause();
  else listenPlay();
}
function listenStep(dir){
  if (!listen.queue.length) return;
  var n = listen.queue.length, ni = listen.idx;
  if (listen.mode === 'shuffle' && n > 1){
    var g = 0;
    do { ni = Math.floor(Math.random() * n) } while (ni === listen.idx && ++g < 20);
  } else {
    ni = (listen.idx + dir + n) % n;
  }
  listen.idx = ni;
  listenLoadItem(listen.queue[ni], true);
}
function listenNext(){ listenStep(1) }
function listenPrev(){ listenStep(-1) }
function listenOnEnded(){
  if (!listen.playing) return;
  synth.endedNaturally = false;
  listenWritePos(listen.id, 0);
  if (listen.mode === 'one'){
    var it = listen.queue[listen.idx];
    if (it) listenLoadItem(it, true, 0);
    return;
  }
  listenStep(1);
}
function listenSeekTo(sec){
  if (!state.notes || !state.notes.length) return;
  var dur = listenDurSec();
  sec = Math.max(0, Math.min(dur > 0 ? dur - 0.2 : 0, Number(sec) || 0));
  var wasPaused = !!(synth.playing && synth.paused);
  /* v0.80.x：前一次拖进度/切音色刚把音频停掉、40 ms 后重排的间隙里又拖了一次，
     synth.playing 暂时是 false，但 listen.playing 仍是 true、用户意图仍是「接着放」。
     只按 synth.playing 判断会把它当成暂停态拖进度：取消掉上一次的重排又不重新起播，结果停住不动。 */
  var wasPlaying = !!(listen.playing && !wasPaused);
  listenWritePos(listen.id, sec);
  if (wasPlaying){
    listenRestartAt(sec, true);
  } else {
    ++listen._switchToken;
    listen._pausedSec = sec;
    listen._appliedMaster = null;
    listen._appliedVol = -1;
    listen.wasAudible = false;
    stopAudio();
    if (wasPaused) listen.playing = false;
    listenSetPlayingUI();       /* 位置保留并显示；按播放时从 _pausedSec 接着放 */
  }
}
function listenSetMode(m){
  listen.mode = (m === 'list' || m === 'one' || m === 'shuffle') ? m : (listen.mode === 'list' ? 'one' : (listen.mode === 'one' ? 'shuffle' : 'list'));
  listenSyncUI();
}
function listenCycleSleep(){
  // 关 → 15 → 30 → 60 → 关
  var next = listen.sleepMin === 0 ? 15 : (listen.sleepMin === 15 ? 30 : (listen.sleepMin === 30 ? 60 : 0));
  listen.sleepMin = next;
  listen.sleepAt = next ? Date.now() + next * 60000 : 0;
  if (listen.sleepTimer){ clearInterval(listen.sleepTimer); listen.sleepTimer = null }
  if (next){
    listen.sleepTimer = setInterval(function(){
      if (!listen.sleepAt) return;
      if (Date.now() >= listen.sleepAt){
        listen.sleepMin = 0; listen.sleepAt = 0;
        if (listen.sleepTimer){ clearInterval(listen.sleepTimer); listen.sleepTimer = null }
        listenPause();
        if (typeof toastEdit === 'function') toastEdit('定时关闭时间到，已暂停播放');
      } else listenSyncUI();
    }, 1000);
  }
  listenSyncUI();
}

function listenTick(){
  if (!listen.on && !listen.playing) return;
  // 绑定 AudioContext 状态（来电 / 系统打断 / 蓝牙断开）
  if (audioCtx && listen._ctxBound !== audioCtx){
    listen._ctxBound = audioCtx;
    try {
      audioCtx.addEventListener('statechange', function(){
        if (audioCtx.state === 'interrupted' || audioCtx.state === 'suspended'){
          if (listen.playing && synth.playing && !synth.paused){
            listen.resumeAfterInterrupt = true;
            listen._pausedSec = listenRawSec();     /* 绝对位置（轨道秒），不再和 synth.base 相加 */
            if (synth.playing && !synth.paused) pauseAudio();
            listenSetPlayingUI();
          }
        } else if (audioCtx.state === 'running' && listen.resumeAfterInterrupt){
          listen.resumeAfterInterrupt = false;
          if (listen.playing && synth.playing && synth.paused){
            listen._pausedSec = -1;
            resumeAudio();
          }
          listenSetPlayingUI();
        }
      });
    } catch (e) {}
  }
  var audible = !!(synth.playing && !synth.paused);
  if (audible && listen.playing){
    listen.wasAudible = true;
    if (listen._pausedSec >= 0) listen._pausedSec = -1;   /* 真正响起来了，后续位置直接看 AudioContext 时钟 */
  }
  // 自动识别曲终：必须真的是 playback 自然放完（synth.endedNaturally），
  // 切音色 / 拖进度 / 手动暂停时的 stopAudio 都不算，避免「换音色自动切下一首」。
  if (listen.playing && !listen.loading && listen.wasAudible && !synth.playing && !synth.paused && !synth.pending &&
      synth.endedNaturally && Date.now() - listen.loadAt > 900){
    listen.wasAudible = false;
    synth.endedNaturally = false;
    var d = listenDurSec();
    if (d > 0) listenWritePos(listen.id, 0);
    listenOnEnded();
    return;
  }
  // UI 进度
  var e = listenEls();
  if (listen.on && e.mask && !e.mask.hidden){
    var dur = listenDurSec() || 0, cur = listenCurSec();
    if (e.listenDur) e.listenDur.textContent = listenFmtTime(dur);
    if (e.listenCur) e.listenCur.textContent = listenFmtTime(cur);
    if (e.listenSeek && !listen.seeking && dur > 0) e.listenSeek.value = String(Math.round(Math.max(0, Math.min(1, cur / dur)) * 1000));
    if (e.listenPlay) e.listenPlay.textContent = audible && listen.playing ? '⏸' : '▶';
    if (e.listenMini) e.listenMini.textContent = (audible && listen.playing) ? '听歌中 · ' + (listen.title || '') : '继续听歌';
  }
  // 定期记住进度
  if (audible && listen.playing && Date.now() - listen.lastSave > 2500){
    listen.lastSave = Date.now();
    listenWritePos(listen.id, listenCurSec());
    listenUpdateMediaPosition();
  }
  /* v0.80.0：同步原生通知栏/锁屏进度（内部节流约 0.9 s，不会每次 tick 都过桥） */
  _listenNativeSync(false);
  // 音量（沿用主试听左右音量滑块）：新起播 / 换音色会建新 master，必须重新套用当前听歌音量
  if (audible && synth.master && (listen.vol !== listen._appliedVol || listen._appliedMaster !== synth.master)){
    listen._appliedVol = listen.vol;
    listen._appliedMaster = synth.master;
    try {
      var g = 0.92 * (listen.vol / 100);
      var now = audioCtx.currentTime;
      /* v0.80.x：新 master 建好后 0.16 s 内还挂着一条「渐强到 0.92」的排程，
         如果这一拍正好在渐强途中套音量，旧排程结束时会把它重新拉回 100%。必须先撤掉它。 */
      if (synth.master.gain.cancelScheduledValues) synth.master.gain.cancelScheduledValues(now);
      synth.master.gain.setTargetAtTime(Math.max(0.0001, g), now, 0.02);
    } catch (er) {}
  }
}

function listenOpen(opts){
  opts = opts || {};
  var e = listenEls();
  if (!e.mask) return;
  listenFillTimbres();
  listen.on = true;
  e.mask.hidden = false;
  document.documentElement.classList.add('listen-open');
  listenRefreshQueue(true).then(function(q){
    if (!q.length) { listenSyncUI(); return; }
    if (opts.id){
      var at = -1;
      for (var i = 0; i < q.length; i++) if (q[i].id === opts.id){ at = i; break }
      if (at >= 0){
        listen.idx = at;
        listenLoadItem(q[at], true, typeof opts.pos === 'number' ? opts.pos : undefined);
        return;
      }
    }
    // 当前已打开的谱在队列里且已有音符：直接续播
    if (state.notes && state.notes.length && listen.idx >= 0 && listen.queue[listen.idx] && listen.queue[listen.idx].id === state.scoreId){
      var wasListen = listen.playing && synth.playing && !synth.paused;
      listen.id = state.scoreId;
      listen.title = state.title || listen.queue[listen.idx].title;
      if (wasListen){
        listenSyncUI();
        return;
      }
      if (synth.playing || synth.pending){
        /* 主试听正在放 / 暂停 / 取音色：按听歌规则（整首双手、忽略循环）从当前位置重排 */
        var at = synth.playing ? ((synth.paused || synth.pending) ? Math.max(0, listen._pausedSec >= 0 ? listen._pausedSec : listenCurSec()) : listenRawSec()) : (listen._pausedSec >= 0 ? listen._pausedSec : 0);
        listenRestartAt(at, true);
        listenSyncUI();
        return;
      }
      listen.playing = true;
      listen.wasAudible = false;
      if (synth.endedNaturally) synth.endedNaturally = false;
      var myTok = ++listen._switchToken;
      setTimeout(function(){
        if (myTok !== listen._switchToken || !listen.playing || synth.playing) return;
        try { playNoteSequence() } catch (er) {}
      }, 60);
      listenSyncUI();
      return;
    }
    if (!listen.id && listen.idx < 0) listen.idx = 0;
    if (listen.idx < 0) listen.idx = 0;
    listenLoadItem(listen.queue[listen.idx], true);
  });
  if (!listen.timer) listen.timer = setInterval(listenTick, 300);
  listenSyncUI();
}
function listenClose(){
  var e = listenEls();
  listen.on = false;
  if (e.mask) e.mask.hidden = true;
  document.documentElement.classList.remove('listen-open');
  listenSyncUI();
}

(function(){
  function bind(){
    var e = listenEls();
    var btn = document.getElementById('btnListen');
    if (btn && !btn._bound){ btn._bound = 1; btn.addEventListener('click', function(ev){ ev.preventDefault(); listenOpen() }) }
    if (e.listenClose && !e.listenClose._bound){ e.listenClose._bound = 1; e.listenClose.addEventListener('click', listenClose) }
    if (e.listenMask && !e.listenMask._bound){
      e.listenMask._bound = 1;
      e.listenMask.addEventListener('click', function(ev){ if (ev.target === e.listenMask) listenClose() });
      document.addEventListener('keydown', function(ev){ if (ev.key === 'Escape' && !e.listenMask.hidden) listenClose() });
    }
    if (e.listenPlay && !e.listenPlay._bound){ e.listenPlay._bound = 1; e.listenPlay.addEventListener('click', listenToggle) }
    if (e.listenPrev && !e.listenPrev._bound){ e.listenPrev._bound = 1; e.listenPrev.addEventListener('click', listenPrev) }
    if (e.listenNext && !e.listenNext._bound){ e.listenNext._bound = 1; e.listenNext.addEventListener('click', listenNext) }
    if (e.listenMode && !e.listenMode._bound){ e.listenMode._bound = 1; e.listenMode.addEventListener('click', function(){ listenSetMode() }) }
    if (e.listenSleep && !e.listenSleep._bound){ e.listenSleep._bound = 1; e.listenSleep.addEventListener('click', listenCycleSleep) }
    if (e.listenRefresh && !e.listenRefresh._bound){
      e.listenRefresh._bound = 1;
      e.listenRefresh.addEventListener('click', function(){
        if (typeof loadHist === 'function' && BACKEND_OK !== false) { try { loadHist() } catch (er) {} }
        listenRefreshQueue(true).then(function(q){ listenSyncUI(); if (!q.length && typeof toastEdit === 'function') toastEdit('曲库是空的') });
      });
    }
    if (e.listenQueue && !e.listenQueue._bound){
      e.listenQueue._bound = 1;
      e.listenQueue.addEventListener('click', function(ev){
        var b = ev.target && ev.target.closest ? ev.target.closest('.listen-qitem') : null;
        if (!b) return;
        var i = parseInt(b.getAttribute('data-li'), 10);
        if (!(i >= 0) || !listen.queue[i]) return;
        if (i === listen.idx && state.notes && state.notes.length){ listenPlay(); return; }
        listen.idx = i;
        listenLoadItem(listen.queue[i], true);
      });
    }
    if (e.listenSeek && !e.listenSeek._bound){
      e.listenSeek._bound = 1;
      e.listenSeek.addEventListener('input', function(){ listen.seeking = true });
      e.listenSeek.addEventListener('change', function(){
        listen.seeking = false;
        var dur = listenDurSec();
        listenSeekTo((parseInt(e.listenSeek.value, 10) || 0) / 1000 * dur);
      });
    }
    if (e.listenTimbre && !e.listenTimbre._bound){
      e.listenTimbre._bound = 1;
      e.listenTimbre.addEventListener('change', function(){
        var tb = e.listenTimbre.value || 'piano';
        synth.timbre = tb;
        /* 只同步主界面下拉的值，不派发 change：主界面的 change 会 stopAudio + 280ms 后从整小节重排，
           既会丢当前位置，又让 listenTick 把空档误判成曲终自动切歌。这里由听歌模式按当前位置精确重排。 */
        var sel = document.getElementById('timbreSel');
        if (sel && sel.value !== tb) sel.value = tb;
        if (typeof midiExtOnTimbreChange === 'function'){ try { midiExtOnTimbreChange(tb) } catch (er) {} }
        var active = !!(listen.playing && (synth.playing || synth.pending));
        var pausedInListen = !!(synth.playing && synth.paused && listen.on);
        if (active || pausedInListen){
          var audibleNow = !!(synth.playing && !synth.paused);
          var at = audibleNow ? listenRawSec() : (synth.playing ? listenCurSec() : (listen._pausedSec >= 0 ? listen._pausedSec : 0));
          listenRestartAt(at, active);     /* 暂停中换音色：保留位置，等按播放用新音色续上 */
        } else if (typeof warmReal === 'function'){
          setTimeout(function(){ try { warmReal() } catch (er) {} }, 60);
        }
      });
    }
    if (e.listenVol && !e.listenVol._bound){
      e.listenVol._bound = 1;
      e.listenVol.addEventListener('input', function(){
        var v = Math.max(0, Math.min(100, parseInt(e.listenVol.value, 10) || 0));
        listen.vol = v;
        ['volR', 'volL'].forEach(function(id){
          var s = document.getElementById(id);
          if (s){ s.value = String(v); try { s.dispatchEvent(new Event('input', { bubbles: true })) } catch (er) {} }
        });
        var vr = document.getElementById('volRVal'), vl = document.getElementById('volLVal');
        if (vr) vr.textContent = String(v);
        if (vl) vl.textContent = String(v);
      });
    }
    // 蓝牙/音频输出变化：正在播放但输出设备消失时自动暂停
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.addEventListener && !navigator.mediaDevices._psListenBound){
        navigator.mediaDevices._psListenBound = 1;
        navigator.mediaDevices.addEventListener('devicechange', function(){
          if (!listen.playing) return;
          navigator.mediaDevices.enumerateDevices().then(function(ds){
            var outs = ds.filter(function(d){ return d.kind === 'audiooutput' });
            if (outs.length && !outs.some(function(d){ return d.deviceId && d.deviceId !== 'default' }) && listen.playing && synth.playing){
              listenPause();
              if (typeof toastEdit === 'function') toastEdit('音频输出设备已断开，已自动暂停');
            }
          }).catch(function(){});
        });
      }
    } catch (er) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 80);
  /* 页面关闭/重新加载时收掉原生前台服务，避免没有 WebView 音频的空通知残留 */
  try {
    window.addEventListener('pagehide', function(){ if (listen._nativeActive) _listenNativeStop(); });
  } catch (e) {}
})();