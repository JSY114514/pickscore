/* ===================== v0.80.0：工程包 .pks 导出 / 导入 ===================== */
var PKS_FORMAT = 'pickscore-project', PKS_VERSION = 1, PKS_MAX_BYTES = 8 * 1024 * 1024;
function buildProjectPks(){
  if (!state.notes || !state.notes.length) throw new Error('还没有曲谱可以导出');
  var vr = document.getElementById('volR'), vl = document.getElementById('volL');
  return {
    format: PKS_FORMAT, version: PKS_VERSION, app: '谱刻 PICKSCORE',
    exportedAt: new Date().toISOString(),
    title: state.title || '未命名', scoreId: state.scoreId || '',
    editable: _editSnapObj(),
    playback: {
      timbre: synth.timbre || 'piano', speed: synth.speed || 1,
      volR: vr ? +vr.value : 100, volL: vl ? +vl.value : 100
    },
    extra: {
      gridSubdiv: state.gridSubdiv || 4, pedals: state.pedals || [],
      gridTimes: state.gridTimes || [], tempoMarks: state.tempoMarks || {}
    }
  };
}
function _pksValidate(p){
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('工程包内容不是对象');
  if (p.format !== PKS_FORMAT) throw new Error('不是谱刻工程包（format 不匹配）');
  if (p.version !== PKS_VERSION) throw new Error('不支持的工程包版本：' + p.version + '（当前只支持 v' + PKS_VERSION + '）');
  var e = p.editable;
  if (!e || typeof e !== 'object') throw new Error('工程包缺少 editable 字段');
  if (!Array.isArray(e.notes) || !e.notes.length) throw new Error('工程包里没有音符');
  if (e.notes.length > 50000) throw new Error('音符数量过多（上限 50000）');
  var notes = [], i, n;
  for (i = 0; i < e.notes.length; i++){
    n = e.notes[i];
    if (!n || typeof n !== 'object') throw new Error('第 ' + (i + 1) + ' 个音符格式非法');
    var m = +n.midi, st = +n.start, du = +n.dur;
    if (!isFinite(m) || m < 21 || m > 108) throw new Error('第 ' + (i + 1) + ' 个音符音高非法：' + n.midi);
    if (!isFinite(st) || st < 0 || st > 1e9) throw new Error('第 ' + (i + 1) + ' 个音符起音非法：' + n.start);
    if (!isFinite(du) || du <= 0 || du > 1e6) throw new Error('第 ' + (i + 1) + ' 个音符时值非法：' + n.dur);
    var nn = {};
    Object.keys(n).forEach(function(k){
      if (k === '_h' || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
      nn[k] = n[k];
    });
    nn.midi = Math.round(m); nn.start = st; nn.dur = du;
    if (nn.fixHand != null && nn.fixHand !== 0 && nn.fixHand !== 1 && nn.fixHand !== 2) delete nn.fixHand;
    notes.push(nn);
  }
  var rawTs = e.timeSig;
  var ts = { beats: 4, unit: 4 };
  if (rawTs && typeof rawTs === 'object'){
    var b = parseInt(rawTs.beats, 10), u = parseInt(rawTs.unit, 10);
    if (!(b >= 1 && b <= 16) || [1,2,4,8,16].indexOf(u) < 0) throw new Error('拍号非法：' + rawTs.beats + '/' + rawTs.unit);
    ts = { beats: b, unit: u };
  } else if (rawTs != null) throw new Error('拍号字段格式非法');
  var keyName = (typeof e.keyName === 'string' && e.keyName.trim()) ? e.keyName.trim().slice(0, 12) : 'C';
  var kf = parseInt(e.keyFifths, 10);
  if (!isFinite(kf) || kf < -7 || kf > 7) kf = 0;
  var bpm = parseFloat(e.bpm);
  if (!isFinite(bpm) || bpm < 20 || bpm > 300) bpm = 100;
  var chords = [];
  if (e.chords != null){
    if (!Array.isArray(e.chords)) throw new Error('和弦字段格式非法');
    if (e.chords.length > 5000) throw new Error('和弦数量过多（上限 5000）');
    e.chords.forEach(function(c){
      if (!c || typeof c !== 'object') return;
      var o = {}; Object.keys(c).forEach(function(k){
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
        o[k] = c[k];
      });
      o.label = String(c.label || '').slice(0, 40);
      chords.push(o);
    });
  }
  var lyrics = '';
  if (e.lyrics != null){
    if (typeof e.lyrics !== 'string') throw new Error('歌词字段格式非法');
    if (e.lyrics.length > 100000) throw new Error('歌词过长（上限 100000 字）');
    lyrics = e.lyrics;
  }
  var marks = null;
  if (e.marks != null){
    if (typeof e.marks !== 'object' || Array.isArray(e.marks)) throw new Error('曲式记号为格式非法');
    marks = normMarks(e.marks);
  }
  var ens = normJpEnsemble(e.jpEnsemble);
  var hm = (e.handMode === 'right' || e.handMode === 'left') ? e.handMode : 'both';
  var bp = parseInt(e.barsPerLine, 10) || 0;
  if (!(bp >= 2 && bp <= 12)) bp = 0;
  var hs = normHandSpan(e.handSpan);
  var pg = p.playback && typeof p.playback === 'object' ? p.playback : {};
  var timbre = (typeof pg.timbre === 'string' && TIMBRES[pg.timbre]) ? pg.timbre : 'piano';
  var spd = parseFloat(pg.speed);
  if (!isFinite(spd) || spd < 0.4 || spd > 1.2) spd = 1;
  var title = (typeof p.title === 'string' && p.title.trim()) ? p.title.trim().slice(0, 200) : '未命名';
  var ex = p.extra && typeof p.extra === 'object' ? p.extra : {};
  var pedals = Array.isArray(ex.pedals) ? ex.pedals.slice(0, 20000) : [];
  var tempoMarks = (ex.tempoMarks && typeof ex.tempoMarks === 'object' && !Array.isArray(ex.tempoMarks)) ? ex.tempoMarks : null;
  var gridSubdiv = parseInt(ex.gridSubdiv, 10);
  if (!(gridSubdiv >= 1 && gridSubdiv <= 16)) gridSubdiv = 4;
  var gridTimes = Array.isArray(ex.gridTimes) ? ex.gridTimes.slice(0, 5000).filter(function(x){ return isFinite(+x) }) : [];
  var volR = parseInt(pg.volR, 10), volL = parseInt(pg.volL, 10);
  return {
    title: title,
    editable: {
      notes: notes, timeSig: ts, keyName: keyName, keyFifths: kf, chords: chords,
      lyrics: lyrics, marks: marks, jpEnsemble: ens, handMode: hm, barsPerLine: bp,
      handSpan: hs, finger: typeof e.finger === 'boolean' ? e.finger : true,
      handHint: typeof e.handHint === 'boolean' ? e.handHint : true, bpm: bpm
    },
    playback: {
      timbre: timbre, speed: spd,
      volR: isFinite(volR) ? Math.max(0, Math.min(120, volR)) : 100,
      volL: isFinite(volL) ? Math.max(0, Math.min(120, volL)) : 100
    },
    extra: { pedals: pedals, tempoMarks: tempoMarks, gridSubdiv: gridSubdiv, gridTimes: gridTimes }
  };
}
function parseProjectPksText(text){
  if (typeof text !== 'string' || !text.trim()) throw new Error('工程包文件是空的');
  if (text.length > PKS_MAX_BYTES) throw new Error('工程包过大（上限 8 MB）');
  var p;
  try { p = JSON.parse(text) } catch (e) { throw new Error('工程包损坏或不是有效 JSON') }
  return _pksValidate(p);
}
function exportProjectPks(){
  try {
    var p = buildProjectPks();
    var base = String(state.title || 'pickscore').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'pickscore';
    download(base + '.pks', new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }));
    if (typeof toastEdit === 'function') toastEdit('已导出工程包 ' + base + '.pks');
    return p;
  } catch (e) {
    if (typeof toastEdit === 'function') toastEdit('导出失败：' + (e.message || e));
    return null;
  }
}
function applyProjectPks(p){
  var v = _pksValidate(p);            // 先完整校验；失败直接抛错，当前工程一个字段都不动
  stopAudio();
  if (state.notes && state.notes.length){
    editHist.push(snapNow());
    if (editHist.length > 60) editHist.shift();
  }
  editRedo.length = 0;
  _applyEditSnap(v.editable);
  state.title = v.title || state.title;
  state.scoreId = '';
  state.shareToken = '';
  state.jianpuSvg = null;
  state.musicxml = null;
  state.abcMap = null;
  state.pedals = v.extra.pedals || [];
  if (v.extra.tempoMarks) state.tempoMarks = v.extra.tempoMarks;
  if (v.extra.gridSubdiv) state.gridSubdiv = v.extra.gridSubdiv;
  if (Array.isArray(v.extra.gridTimes) && v.extra.gridTimes.length) state.gridTimes = v.extra.gridTimes.map(Number);
  editSel = null; editCur = -1; editAddMode = false; nePinned = null; neDrag = null;
  var de = document.getElementById('noteEdit');
  if (de){ de.style.display = 'none'; de.classList.remove('ne-addmode', 'ne-dragging') }
  /* 应用播放设置（音色 / 速度 / 左右音量） */
  var ts = document.getElementById('timbreSel');
  if (ts && TIMBRES[v.playback.timbre]) ts.value = v.playback.timbre;
  synth.timbre = v.playback.timbre || 'piano';
  synth.speed = v.playback.speed || 1;
  var sp = document.getElementById('speedRange'), sl = document.getElementById('speedVal');
  if (sp) sp.value = String(Math.round((synth.speed || 1) * 100));
  if (sl) sl.textContent = (synth.speed || 1).toFixed(2) + '×';
  var vr = document.getElementById('volR'), vl = document.getElementById('volL');
  if (vr) vr.value = String(v.playback.volR);
  if (vl) vl.value = String(v.playback.volL);
  if (typeof applyHandVolume === 'function') applyHandVolume();
  var rtw = document.getElementById('resTitle'); if (rtw) rtw.textContent = state.title;
  var mn = document.getElementById('mNotes'); if (mn) mn.textContent = state.notes.length;
  if (typeof syncUndoFab === 'function') syncUndoFab();
  if (BACKEND_OK === false){
    if (typeof _rebuildLocalScore === 'function' && _rebuildLocalScore()){
      try { localSaveCurrent() } catch (e) {}
      if (typeof toastEdit === 'function') toastEdit('已导入工程包（本地重排）');
    }
  } else if (state.notes && state.notes.length){
    if (typeof rebuildScore === 'function') rebuildScore('正在按导入的工程包重排…', false, true);
  }
  scheduleDraftSave();
  if (typeof scanSuspicious === 'function') scanSuspicious(false);
  return true;
}
function importProjectPksFile(file){
  if (!file) return Promise.resolve(false);
  if (file.size > PKS_MAX_BYTES) return Promise.reject(new Error('工程包过大（上限 8 MB）'));
  return Promise.resolve(file.text ? file.text() : new Promise(function(res, rej){
    var r = new FileReader(); r.onload = function(){ res(String(r.result || '')) }; r.onerror = function(){ rej(new Error('读取文件失败')) }; r.readAsText(file);
  })).then(function(txt){
    var p = parseProjectPksText(txt);
    applyProjectPks(p);
    if (typeof toastEdit === 'function') toastEdit('已导入工程包：' + p.title);
    return true;
  });
}
(function(){
  function bind(){
    var b = document.getElementById('btnPks'), inp = document.getElementById('pksInput'), bi = document.getElementById('btnPksImport');
    if (b && !b._pksBound){ b._pksBound = 1; b.addEventListener('click', function(ev){ ev.preventDefault(); exportProjectPks() }) }
    if (bi && !bi._pksBound){ bi._pksBound = 1; bi.addEventListener('click', function(ev){ ev.preventDefault(); if (inp) inp.click() }) }
    if (inp && !inp._pksBound){
      inp._pksBound = 1;
      inp.addEventListener('change', function(){
        var f = inp.files && inp.files[0];
        inp.value = '';
        if (!f) return;
        importProjectPksFile(f).then(function(){}, function(err){
          var msg = '导入失败：' + ((err && err.message) || err);
          if (typeof toastEdit === 'function') toastEdit(msg);
          alert(msg + '\n当前曲谱未被改动。');
        });
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 50);
})();
