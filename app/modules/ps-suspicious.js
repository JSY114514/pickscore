/* ===================== v0.80.0：可疑音符体检 ===================== */
var SUSP_ACK_KEY = 'ps_suspAck_v1';
var _suspScanTimer = null;
function _suspAckLoad(){
  try {
    var a = JSON.parse(localStorage.getItem(SUSP_ACK_KEY) || '[]');
    return Array.isArray(a) ? a : [];
  } catch (e) { return [] }
}
function _suspAckSave(a){
  try { localStorage.setItem(SUSP_ACK_KEY, JSON.stringify((a || []).slice(-1500))) } catch (e) {}
}
function _suspSig(n){
  return (+n.midi) + '|' + (+n.start) + '|' + (+n.dur) + '|' + (parseInt(n.fixHand, 10) || 0);
}
function computeSuspiciousNotes(notes, opts){
  notes = notes || state.notes || [];
  opts = opts || {};
  var spanMax = normHandSpan(opts.handSpan || state.handSpan || 12);
  var res = {}, order = [];
  function add(ix, code, text){
    var n = notes[ix]; if (!n) return;
    if (!res[ix]){ res[ix] = { idx: ix, midi: +n.midi, start: +n.start, dur: +n.dur, reasons: [] }; order.push(ix); }
    for (var k = 0; k < res[ix].reasons.length; k++) if (res[ix].reasons[k].code === code) return;
    res[ix].reasons.push({ code: code, text: text });
  }
  if (!notes.length) return [];
  var hs;
  try { hs = splitHands(notes, spanMax) } catch (e) { hs = []; }
  var byStart = {}, byHand = { 1: [], 2: [] };
  for (var i = 0; i < notes.length; i++){
    var n = notes[i], st = +n.start, du = +n.dur, m = +n.midi;
    if (!isFinite(m) || m < 21 || m > 108) add(i, 'pitch_range', '音高超出 A0–C8');
    if (!isFinite(st) || st < 0) add(i, 'bad_start', '起音位置非法');
    if (!isFinite(du) || du <= 0) add(i, 'bad_dur', '时值为空或非法');
    if (isFinite(st) && isFinite(du) && (Math.abs(st - Math.round(st)) > 1e-6 || Math.abs(du - Math.round(du)) > 1e-6))
      add(i, 'off_grid', '起音 / 时值不在量化网格上');
    if (du > 4 * 8 * 4) add(i, 'long_dur', '单个音时值异常长（超过 4 小节）');
    var conf = n.conf != null ? +n.conf : (n.confidence != null ? +n.confidence : null);
    if (conf != null && isFinite(conf) && conf < 0.55) add(i, 'low_conf', '低置信度 ' + Math.round(conf * 100) + '%');
    if (!byStart[st]) byStart[st] = [];
    byStart[st].push(i);
    var h = (hs[i] === 2) ? 2 : 1;
    byHand[h].push(i);
  }
  var arpCount = 0;
  Object.keys(byStart).forEach(function(st){
    var arr = byStart[st];
    [1, 2].forEach(function(h){
      var g = [];
      for (var z = 0; z < arr.length; z++){ if (((hs[arr[z]] === 2) ? 2 : 1) === h) g.push(arr[z]) }
      if (!g.length) return;
      var mn0 = 1e9, mx0 = -1e9;
      for (var z0 = 0; z0 < g.length; z0++){ var mm0 = +notes[g[z0]].midi; if (mm0 < mn0) mn0 = mm0; if (mm0 > mx0) mx0 = mm0; }
      /* v0.80.0：同手同刻跨度超过手型上限 = 两只手数学上拆不开的宽和弦，谱面已统一标琶音
         滚奏（简谱波浪线 / 五线谱琶音记号），不是错误，不再报「同手跨度 / 同手超过 3 键」。 */
      if (g.length > 1 && mx0 - mn0 > spanMax){
        arpCount++;
        return;
      }
      if (g.length > 3){
        for (var z2 = 0; z2 < g.length; z2++) add(g[z2], 'hand_density', '同手同一刻 ' + g.length + ' 个音（超过 3 键）');
      }
    });
  });
  [1, 2].forEach(function(h){
    var arr = byHand[h].slice().sort(function(a, b){
      return (+notes[a].start) - (+notes[b].start) || (+notes[a].midi) - (+notes[b].midi) || a - b;
    });
    var seen = {}, lastByPitch = {}, prev = -1;
    for (var k = 0; k < arr.length; k++){
      var i = arr[k], n = notes[i], st = +n.start, m = +n.midi;
      var kd = st + '|' + m;
      if (seen[kd] != null){
        add(i, 'duplicate', '与前面的同音重叠（重复音）');
        add(seen[kd], 'duplicate', '与后面的同音重叠（重复音）');
      } else seen[kd] = i;
      if (prev >= 0 && st > (+notes[prev].start)){
        var d = Math.abs(m - (+notes[prev].midi));
        if (d > 24 && st - (+notes[prev].start) <= 16) add(i, 'big_leap', '同手大跳 ' + d + ' 半音（超过 2 个八度）');
        else prev = i;
      } else if (prev < 0) prev = i;
    }
  });
  var out = [];
  order.sort(function(a, b){ return (+notes[a].start) - (+notes[b].start) || (+notes[a].midi) - (+notes[b].midi) || a - b });
  var ack = opts.ignoreAck ? [] : _suspAckLoad();
  var ackSet = {};
  if (ack.length){ for (var ai = 0; ai < ack.length; ai++) ackSet[ack[ai]] = 1; }
  var ackedCount = 0;
  for (var oi = 0; oi < order.length; oi++){
    var f = res[order[oi]];
    if (!f || !f.reasons.length) continue;
    if (ackSet[_suspSig(notes[f.idx])]){ ackedCount++; continue; }
    out.push(f);
  }
  out._ackedCount = ackedCount;
  out._arpCount = arpCount;
  return out;
}
function _suspRenderList(){
  var box = document.getElementById('suspList'), intro = document.getElementById('suspIntro');
  if (!box) return;
  var list = state.suspFindings || [];
  box.innerHTML = '';
  if (intro){
    var arpNote = state.suspArpCount ? ('宽和弦自动琶音 ' + state.suspArpCount + ' 组（谱面已标琶音记号，不计入可疑）') : '';
    intro.textContent = list.length
      ? ('发现 ' + list.length + ' 处可疑音符' + (state.suspAckedCount ? ('（已忽略已确认 ' + state.suspAckedCount + ' 处）') : '') +
         (arpNote ? ('；' + arpNote) : '') +
         '。点一行会切到简谱、只把这一个音单独标红并滚到它；点「定位改谱」直接打开该音的改谱面板；确认无误可点「标为已确认」，以后不再提示。')
      : ('没有发现可疑音符' + (arpNote ? ('；' + arpNote) : '') +
         (state.suspAckedCount ? ('（已确认 ' + state.suspAckedCount + ' 处不再提示）') : '') + '。');
  }
  var total = 0;
  list.slice(0, 300).forEach(function(f){
    total++;
    var n = state.notes[f.idx] || {};
    var barLen = (typeof barLenUnits === 'function') ? barLenUnits() : 16;
    var bar = Math.floor((+n.start || 0) / barLen) + 1;
    var beat = (((+n.start || 0) % barLen) / (gsub() || 4) + 1).toFixed(1);
    var row = document.createElement('div');
    row.className = 'susp-row' + (state.suspActive === f.idx ? ' on' : '');
    row.title = '点这一行：只在谱上把这一个音标红（不打开改谱面板）';
    row.addEventListener('click', function(ev){
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      focusSuspNote(f.idx);
    });
    var main = document.createElement('div');
    main.className = 'susp-main';
    var title = document.createElement('b');
    title.textContent = '第 ' + bar + ' 小节 · ' + beat + ' 拍 · ' + (typeof noteName === 'function' ? noteName(f.midi) : f.midi);
    main.appendChild(title);
    var rs = document.createElement('span');
    rs.className = 'susp-why';
    rs.textContent = f.reasons.map(function(x){ return x.text }).join('；');
    main.appendChild(rs);
    var act = document.createElement('div');
    act.className = 'susp-act';
    var b1 = document.createElement('button'); b1.type = 'button'; b1.className = 'btn ghost susp-btn'; b1.textContent = '定位改谱';
    b1.addEventListener('click', function(ev){ ev.preventDefault(); locateSuspNote(f.idx) });
    var b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'btn ghost susp-btn'; b2.textContent = '标为已确认';
    b2.addEventListener('click', function(ev){ ev.preventDefault(); ackSuspicious(f.idx); });
    act.appendChild(b1); act.appendChild(b2);
    row.appendChild(main); row.appendChild(act);
    box.appendChild(row);
  });
  if (list.length > 300){
    var more = document.createElement('div'); more.className = 'susp-more'; more.textContent = '还有 ' + (list.length - 300) + ' 处未列出（可先处理前面的再重新体检）';
    box.appendChild(more);
  }
}
function scanSuspicious(openPanel){
  var oldOnly = !!state.suspOnly;
  var list = computeSuspiciousNotes(state.notes || []);
  state.suspFindings = list;
  state.suspAckedCount = list._ackedCount || 0;
  state.suspArpCount = list._arpCount || 0;
  if (state.suspActive != null){
    var hasActive = list.some(function(f){ return f.idx === state.suspActive });
    if (!hasActive) state.suspActive = null;   /* 已改好 / 已确认 / 换谱：清掉旧的单音标红 */
  }
  var sum = document.getElementById('suspSummary');
  if (sum){
    if (!state.notes || !state.notes.length) sum.textContent = '';
    else if (list.length) sum.textContent = '可疑 ' + list.length + ' 处';
    else sum.textContent = '体检通过 · 无异常';
    sum.className = 'susp-sum' + (list.length ? ' warn' : ' ok');
  }
  var wrap = document.getElementById('suspOnlyWrap'), lb = document.getElementById('suspListBtn');
  if (wrap) wrap.hidden = !(list.length || state.suspAckedCount);
  if (lb) lb.hidden = !(list.length || state.suspAckedCount);
  if (!list.length && oldOnly){ state.suspOnly = false; var chk = document.getElementById('suspOnly'); if (chk) chk.checked = false; }
  _suspRenderList();
  if (typeof applySuspHighlight === 'function') applySuspHighlight();
  if (openPanel) openSuspPanel();
  return list;
}
function scheduleSuspiciousScan(){
  if (_suspScanTimer){ clearTimeout(_suspScanTimer); _suspScanTimer = null; }
  _suspScanTimer = setTimeout(function(){ _suspScanTimer = null; scanSuspicious(false); }, 280);
}
function openSuspPanel(){
  var mask = document.getElementById('suspMask'); if (!mask) return;
  mask.hidden = false; document.documentElement.classList.add('susp-open');
  scanSuspicious(false);
}
function closeSuspPanel(){
  var mask = document.getElementById('suspMask'); if (mask) mask.hidden = true;
  document.documentElement.classList.remove('susp-open');
}
function ackSuspicious(idx){
  var n = state.notes && state.notes[idx]; if (!n) return;
  var sig = _suspSig(n), a = _suspAckLoad();
  if (a.indexOf(sig) < 0){ a.push(sig); _suspAckSave(a); }
  scanSuspicious(false);
  if (typeof toastEdit === 'function') toastEdit('已标为确认：' + (typeof noteName === 'function' ? noteName(n.midi) : n.midi));
}
function _suspEnsureJianpu(){
  if (state.view === 'jianpu') return;
  var btn = document.querySelector('#viewSeg button[data-view="jianpu"]');
  if (btn){ try { btn.click(); return } catch (e) {} }
  try { if (typeof setView === 'function') setView('jianpu') } catch (e2) {}
}
/* 单音标红并滚到该音（不打开改谱面板）；体检清单里点行调用 */
function focusSuspNote(idx){
  if (!(idx >= 0 && state.notes && idx < state.notes.length)) return;
  state.suspActive = idx;
  closeSuspPanel();
  _suspEnsureJianpu();
  applySuspHighlight();
  try {
    var el = document.querySelector('#jpView [data-n="' + idx + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: _scrollBehavior() });
  } catch (e2) {}
}
function locateSuspNote(idx){
  var n = state.notes && state.notes[idx]; if (!n) return;
  state.suspActive = idx;
  var barLen = (typeof barLenUnits === 'function') ? barLenUnits() : 16;
  editSel = { idxs: [idx], v: 1, bar: Math.floor((+n.start || 0) / barLen) };
  editCur = idx; editAddMode = false; nePinned = null;
  closeSuspPanel();
  _suspEnsureJianpu();
  applySuspHighlight();
  try { showNoteEditor(window.innerWidth / 2, Math.max(150, window.innerHeight * 0.22)); } catch (e) {}
  try {
    var el = document.querySelector('#jpView [data-n="' + idx + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: _scrollBehavior() });
  } catch (e2) {}
}
function applySuspHighlight(){
  var svg = document.querySelector('#jpView svg');
  if (!svg) return;
  var prev = svg.querySelectorAll('.susp-note');
  for (var i = 0; i < prev.length; i++) prev[i].classList.remove('susp-note');
  /* v0.80.0：不再把所有可疑音一起涂红 —— 只给当前点中的那一个音上红标 */
  var idx = state.suspActive;
  if (idx == null || !(idx >= 0) || !state.notes || idx >= state.notes.length) return;
  var act = svg.querySelectorAll('[data-n="' + idx + '"]');
  for (var j = 0; j < act.length; j++) act[j].classList.add('susp-note');
}
(function(){
  function bind(){
    var b = document.getElementById('btnSusp');
    if (b && !b._suspBound){ b._suspBound = 1; b.addEventListener('click', function(ev){ ev.preventDefault(); scanSuspicious(true) }) }
    var lb = document.getElementById('suspListBtn');
    if (lb && !lb._suspBound){ lb._suspBound = 1; lb.addEventListener('click', function(ev){ ev.preventDefault(); openSuspPanel() }) }
    var chk = document.getElementById('suspOnly');
    if (chk && !chk._suspBound){
      chk._suspBound = 1;
      chk.addEventListener('change', function(){
        state.suspOnly = !!chk.checked;
        applySuspHighlight();
        if (state.suspOnly) openSuspPanel(); else closeSuspPanel();
      });
    }
    var x = document.getElementById('suspClose');
    if (x && !x._suspBound){ x._suspBound = 1; x.addEventListener('click', function(ev){ ev.preventDefault(); closeSuspPanel() }) }
    var mask = document.getElementById('suspMask');
    if (mask && !mask._suspBound){
      mask._suspBound = 1;
      mask.addEventListener('click', function(ev){ if (ev.target === mask) closeSuspPanel() });
      document.addEventListener('keydown', function(ev){ if (ev.key === 'Escape' && !mask.hidden) closeSuspPanel() });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 60);
})();
