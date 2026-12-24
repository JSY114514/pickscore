/* 谱刻 PICKSCORE · v0.68.0 本地复音识别 Worker
   模型：Spotify Basic Pitch（ICASSP 2022 NMP，Apache-2.0）ONNX，运行时 onnxruntime-web 1.17.3（WASM SIMD 单线程）。
   输入：主线程重采样好的 22.05 kHz 单声道 Float32Array（最长 6 分钟）。
   输出：复音音符事件 [{startSec, durSec, midi, amp}]，后处理逻辑逐行移植自 basic_pitch/note_creation.py：
     - 2 秒窗 / 172 帧 / 88 键，30 帧重叠（每窗保留 142 帧）
     - 由帧能量差分推断额外起音、取局部峰（>=0.5）
     - 按时间倒序逐起音截取音符、扣除邻键能量，再用 melodia 兜底补齐漏检和音
   主线程取消时直接 terminate() 本 Worker，正在跑的推理立即终止。 */
var SR = 22050, FFT_HOP = 256, WIN = 43844;
var OVERLAP = 30 * FFT_HOP, HOP = WIN - OVERLAP, N_OLAP = 15, OUT_FRAMES = 172;
var KEPT = OUT_FRAMES - 2 * N_OLAP;             // 142
var BINS = 88, MIDI_OFF = 21, FPS = SR / FFT_HOP;
var ONSET_THRESH = 0.5, FRAME_THRESH = 0.4, MIN_NOTE_LEN = 11, ENERGY_TOL = 11;
var STEP = (KEPT * FFT_HOP - HOP) / SR;         // 相邻窗输出起点重叠 188 采样 ≈ 8.53ms
var IN_NAME = 'serving_default_input_2:0';
var OUT_NOTE = 'StatefulPartitionedCall:1';
var OUT_ONSET = 'StatefulPartitionedCall:2';

var _ort = null, _session = null, _loading = null, _cancelId = -1;

function _post(m){ try { self.postMessage(m) } catch (e) {} }

function _getOrt(){
  if (_ort) return _ort;
  importScripts('./vendor/ort/ort.wasm.min.js');
  var ort = self.ort;
  if (!ort) throw new Error('ONNX 运行时未加载');
  ort.env.wasm.wasmPaths = new URL('./vendor/ort/', self.location.href).href;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.logLevel = 'error';
  _ort = ort;
  return ort;
}

function _getSession(){
  if (_session) return Promise.resolve(_session);
  if (_loading) return _loading;
  _loading = (function(){
    var ort = _getOrt();
    return fetch(new URL('./vendor/bp/nmp.onnx', self.location.href).href).then(function(r){
      if (!r.ok) throw new Error('复音模型加载失败 (' + r.status + ')');
      return r.arrayBuffer();
    }).then(function(ab){
      return ort.InferenceSession.create(new Uint8Array(ab), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });
    }).then(function(sess){
      _session = sess;
      return sess;
    }, function(e){
      _loading = null;
      throw e;
    });
  })();
  return _loading;
}

function _frameTime(f){ return Math.max(0, f / FPS - Math.floor(f / KEPT) * STEP) }

/* 复音后处理（对应 basic_pitch.note_creation.output_to_notes_polyphonic） */
function _decodeNotes(noteAll, onsetAll, nFrames){
  var N = nFrames * BINS;
  var frames = new Float32Array(N);
  var onsets = new Float32Array(N);
  frames.set(noteAll.subarray(0, N));
  onsets.set(onsetAll.subarray(0, N));

  // 1) 由帧能量正向差分推断起音（n_diff = 2）
  var maxOn = 0, i, p, k;
  for (k = 0; k < N; k++) if (onsets[k] > maxOn) maxOn = onsets[k];
  var diff = new Float32Array(N);
  var maxDiff = 0;
  for (i = 2; i < nFrames; i++){
    var b = i * BINS, b1 = b - BINS, b2 = b - 2 * BINS;
    for (p = 0; p < BINS; p++){
      var d1 = frames[b + p] - frames[b1 + p];
      var d2 = frames[b + p] - frames[b2 + p];
      var m = d1 < d2 ? d1 : d2;
      if (m > 0){ diff[b + p] = m; if (m > maxDiff) maxDiff = m; }
    }
  }
  if (maxDiff > 0){
    for (k = 0; k < N; k++){
      var dv = maxOn * diff[k] / maxDiff;
      if (dv > onsets[k]) onsets[k] = dv;
    }
  }

  // 2) 按起音（从后往前、同帧从高音到低音）截取音符，扣除自身与相邻键剩余能量
  var rem = new Float32Array(frames);
  var events = [];
  function zeroRange(s, e, freq){
    for (var t = s; t < e; t++){
      var bb = t * BINS;
      rem[bb + freq] = 0;
      if (freq < BINS - 1) rem[bb + freq + 1] = 0;
      if (freq > 0) rem[bb + freq - 1] = 0;
    }
  }
  function ampOf(s, e, freq){
    if (e <= s) return 0;
    var a = 0;
    for (var t = s; t < e; t++) a += frames[t * BINS + freq];
    return a / (e - s);
  }
  for (var i0 = nFrames - 2; i0 >= 1; i0--){
    var base = i0 * BINS;
    for (var p0 = BINS - 1; p0 >= 0; p0--){
      var v = onsets[base + p0];
      if (v < ONSET_THRESH) continue;
      if (!(v > onsets[base - BINS + p0] && v > onsets[base + BINS + p0])) continue;
      var i = i0 + 1, kk = 0;
      while (i < nFrames - 1 && kk < ENERGY_TOL){
        if (rem[i * BINS + p0] < FRAME_THRESH) kk++; else kk = 0;
        i++;
      }
      i -= kk;
      if (i - i0 <= MIN_NOTE_LEN) continue;
      zeroRange(i0, i, p0);
      events.push({ s: i0, e: i, p: p0, amp: ampOf(i0, i, p0), src: 'on' });
    }
  }

  // 3) melodia 兜底：按剩余能量从大到小继续找音符（等价于反复 argmax）
  var cand = [];
  for (k = 0; k < N; k++) if (rem[k] > FRAME_THRESH) cand.push(k);
  cand.sort(function(a, b){
    var d = rem[b] - rem[a];
    return d !== 0 ? d : a - b;
  });
  var ci = 0;
  while (true){
    while (ci < cand.length && rem[cand[ci]] <= FRAME_THRESH) ci++;
    if (ci >= cand.length) break;
    var idx = cand[ci++];
    var iMid = Math.floor(idx / BINS), freq = idx % BINS;
    rem[idx] = 0;
    // 向后
    var fwd = iMid + 1, kf = 0;
    while (fwd < nFrames - 1 && kf < ENERGY_TOL){
      var fi = fwd * BINS + freq;
      if (rem[fi] < FRAME_THRESH) kf++; else kf = 0;
      rem[fi] = 0;
      if (freq < BINS - 1) rem[fi + 1] = 0;
      if (freq > 0) rem[fi - 1] = 0;
      fwd++;
    }
    var iEnd = fwd - 1 - kf;
    // 向前
    var bwd = iMid - 1, kb = 0;
    while (bwd > 0 && kb < ENERGY_TOL){
      var bi = bwd * BINS + freq;
      if (rem[bi] < FRAME_THRESH) kb++; else kb = 0;
      rem[bi] = 0;
      if (freq < BINS - 1) rem[bi + 1] = 0;
      if (freq > 0) rem[bi - 1] = 0;
      bwd--;
    }
    var iStart = bwd + 1 + kb;
    if (iEnd - iStart <= MIN_NOTE_LEN) continue;
    events.push({ s: iStart, e: iEnd, p: freq, amp: ampOf(iStart, iEnd, freq), src: 'mel' });
  }

  // 4) 帧号 → 秒（按窗精确还原时间，无累计漂移）
  var out = [];
  for (k = 0; k < events.length; k++){
    var ev = events[k];
    var t0 = _frameTime(ev.s), t1 = _frameTime(ev.e);
    if (t1 - t0 < 0.04) continue;
    out.push({ startSec: t0, durSec: t1 - t0, midi: ev.p + MIDI_OFF, amp: Math.round(ev.amp * 1000) / 1000, src: ev.src });
  }
  out.sort(function(a, b){ return a.startSec - b.startSec || a.midi - b.midi });
  // 5) 谐波误检抑制：短促、明显弱于同刻主音、且与主音构成八度/五度/四度谐波关系的音
  //    （基本是 SoundFont/真钢琴泛音被模型重复检出）。主音与真实和弦音通常 >= 主音 66% 激活度。
  var keep = [];
  for (k = 0; k < out.length; k++){
    var n = out[k], maxAmp = n.amp, j;
    for (j = 0; j < out.length; j++){
      if (j !== k && Math.abs(out[j].startSec - n.startSec) <= 0.04 && out[j].amp > maxAmp) maxAmp = out[j].amp;
    }
    var drop = false;
    if (n.durSec <= 0.65 && n.amp < 0.66 * maxAmp){
      for (j = 0; j < out.length; j++){
        if (j === k) continue;
        var o = out[j];
        if (Math.abs(o.startSec - n.startSec) > 0.04 || o.amp < 0.7 * maxAmp || o.amp <= n.amp) continue;
        var pc = Math.abs(o.midi - n.midi) % 12;
        if (pc === 0 || pc === 5 || pc === 7){ drop = true; break; }
      }
    }
    if (!drop) keep.push({ startSec: n.startSec, durSec: n.durSec, midi: n.midi, amp: n.amp });
  }
  return keep;
}

function _detect(m){
  var id = m.id, audio = m.data;
  _post({ type: 'progress', id: id, phase: 'init', done: 0, total: 1 });
  return _getSession().then(function(sess){
    if (_cancelId === id) { _post({ type: 'cancelled', id: id }); return; }
    var ort = _ort, L = audio.length, pad = OVERLAP / 2;
    var padded = new Float32Array(L + pad);
    padded.set(audio, pad);
    var nWin = Math.floor((padded.length - 1) / HOP) + 1;
    var maxFrames = nWin * KEPT;
    var noteAll = new Float32Array(maxFrames * BINS);
    var onsetAll = new Float32Array(maxFrames * BINS);
    var win = new Float32Array(WIN);
    var chunk = KEPT * BINS;
    var feeds = {};

    function step(w){
      if (w >= nWin) return Promise.resolve();
      if (_cancelId === id) { _post({ type: 'cancelled', id: id }); return; }
      var start = w * HOP, avail = padded.length - start;
      if (avail >= WIN){
        win.set(padded.subarray(start, start + WIN));
      } else {
        win.set(padded.subarray(start));
        win.fill(0, Math.max(0, avail));
      }
      feeds[IN_NAME] = new ort.Tensor('float32', win, [1, WIN, 1]);
      return sess.run(feeds, [OUT_NOTE, OUT_ONSET]).then(function(out){
        var nt = out[OUT_NOTE] || out[0];
        var on = out[OUT_ONSET] || out[1];
        var off = N_OLAP * BINS;
        noteAll.set(nt.data.subarray(off, off + chunk), w * chunk);
        onsetAll.set(on.data.subarray(off, off + chunk), w * chunk);
        _post({ type: 'progress', id: id, phase: 'infer', done: w + 1, total: nWin });
        return step(w + 1);
      });
    }
    return step(0).then(function(){
      if (_cancelId === id) { _post({ type: 'cancelled', id: id }); return; }
      var origFrames = Math.floor(L / FFT_HOP);
      var nFrames = Math.min(maxFrames, origFrames);
      if (nFrames < 2) { _post({ type: 'done', id: id, notes: [], frames: nFrames, windows: nWin }); return; }
      var notes = _decodeNotes(noteAll, onsetAll, nFrames);
      _post({ type: 'done', id: id, notes: notes, frames: nFrames, windows: nWin });
    });
  });
}

self.onmessage = function(ev){
  var m = ev.data || {};
  if (m.type === 'cancel'){ _cancelId = m.id; return; }
  if (m.type !== 'detect') return;
  _detect(m).catch(function(e){
    _post({ type: 'error', id: m.id, message: (e && e.message) || String(e) });
  });
};
