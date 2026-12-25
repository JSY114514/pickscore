/* 谱刻 PICKSCORE · v0.68.2 本地高精度复音识别 Worker
   开源模型：Sony hFT-Transformer（5.5M 参数，int4 ONNX 仅 3.7 MB）
   输入 16 kHz 单声道 PCM，输出与 bp-worker 相同的音符事件：
   [{ startSec, durSec, midi, amp }]
   优先 WebGPU（onnxruntime-web 1.31.1），不可用时回退 WASM。 */
'use strict';

var SR = 16000, NFFT = 2048, NBINS = 1025, HOP = 256, N_MELS = 256;
var WIN = 128, MARGIN = 32, MINV = Math.log(1e-8);
var _cancelId = 0;
var _ort = null, _sessions = null, _sessPromise = null;
var _env = null;
var _fftRev = null, _fftCos = null, _fftSin = null;

function _post(m){ self.postMessage(m); }

function _initFFT(){
  if (_fftRev) return;
  var n = NFFT, rev = new Uint16Array(n), cos = new Float32Array(n), sin = new Float32Array(n);
  var bits = 11;
  for (var i = 0; i < n; i++){
    var x = i, r = 0;
    for (var j = 0; j < bits; j++){ r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
    var a = 2 * Math.PI * i / n;
    cos[i] = Math.cos(a); sin[i] = Math.sin(a);
  }
  _fftRev = rev; _fftCos = cos; _fftSin = sin;
}

function _fft(re, im){
  var n = NFFT, rev = _fftRev, cos = _fftCos, sin = _fftSin;
  for (var i = 0; i < n; i++){
    var j = rev[i];
    if (j > i){
      var tr = re[i]; re[i] = re[j]; re[j] = tr;
      var ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (var size = 2; size <= n; size <<= 1){
    var half = size >> 1, step = n / size;
    for (var s = 0; s < n; s += size){
      for (var k = 0; k < half; k++){
        var a = s + k, b = a + half, w = k * step;
        var wr = cos[w], wi = sin[w];
        var xr = re[b] * wr - im[b] * wi;
        var xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

function _envInit(){
  if (_env) return _env;
  _initFFT();
  var fb = _rawFb, hann = _rawHann;
  var lo = new Uint16Array(N_MELS), hi = new Uint16Array(N_MELS);
  for (var m = 0; m < N_MELS; m++){
    var a = 0, b = NBINS - 1;
    while (a < NBINS && fb[a * N_MELS + m] === 0) a++;
    while (b > a && fb[b * N_MELS + m] === 0) b--;
    lo[m] = a; hi[m] = b;
  }
  _env = { fb: fb, hann: hann, lo: lo, hi: hi };
  return _env;
}

var _rawFb = null, _rawHann = null;
function _fetchBin(url){
  return fetch(url).then(function(r){
    if (!r.ok) throw new Error('加载资源失败：' + url);
    return r.arrayBuffer();
  });
}

/* 16 kHz 单声道 → log-mel [T,256]；v0.75.0 直接写进 padded，避免整首 feat 再复制一份。
   每 64 帧让出一次事件循环：取消消息能及时被 Worker 收到，不会卡死在长时间同步 FFT。 */
async function _logMelInto(audio, out, id){
  var env = _envInit(), fb = env.fb, hann = env.hann, lo = env.lo, hi = env.hi;
  var L = audio.length;
  var T = 1 + Math.floor(L / HOP);
  var re = new Float32Array(NFFT), im = new Float32Array(NFFT);
  var power = new Float32Array(NBINS);
  for (var t = 0; t < T; t++){
    if ((t & 63) === 0){
      if (_cancelId === id) return false;
      if (t) await new Promise(function(r){ setTimeout(r, 0); });
    }
    var base = t * HOP - 1024;
    for (var i = 0; i < NFFT; i++){
      var idx = base + i;
      re[i] = (idx >= 0 && idx < L) ? audio[idx] * hann[i] : 0;
      im[i] = 0;
    }
    _fft(re, im);
    for (var b = 0; b < NBINS; b++) power[b] = re[b] * re[b] + im[b] * im[b];
    var outRow = (MARGIN + t) * N_MELS;
    for (var m = 0; m < N_MELS; m++){
      var sum = 0, k1 = hi[m];
      for (var k = lo[m]; k <= k1; k++) sum += fb[k * N_MELS + m] * power[k];
      out[outRow + m] = Math.log(sum + 1e-8);
    }
  }
  return true;
}

function _loadSessions(forceWasm){
  if (_sessions && !forceWasm) return Promise.resolve(_sessions);
  if (_sessPromise && !forceWasm) return _sessPromise;
  _sessPromise = (async function(){
    if (!_ort){
      _ort = await import('../vendor/ort-webgpu/ort.webgpu.min.mjs');
      _ort.env.wasm.wasmPaths = new URL('../vendor/ort-webgpu/', self.location.href).href;
      _ort.env.logLevel = 'error';
    }
    var ort = _ort;
    var base = new URL('../vendor/hft/', self.location.href).href;
    var bufs = await Promise.all([
      _fetchBin(base + 'mel_fb.bin'), _fetchBin(base + 'hann.bin'),
      _fetchBin(base + 'freq.onnx'), _fetchBin(base + 'time.onnx')
    ]);
    _rawFb = new Float32Array(bufs[0]); _rawHann = new Float32Array(bufs[1]); _env = null;
    var ep = 'wasm';
    if (!forceWasm){
      try {
        if (navigator.gpu){
          var ad = await navigator.gpu.requestAdapter();
          if (ad) ep = 'webgpu';
        }
      } catch (e) {}
    }
    var providers = ep === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'];
    async function mk(buf){
      try {
        return await ort.InferenceSession.create(new Uint8Array(buf), { executionProviders: providers, graphOptimizationLevel: 'all' });
      } catch (e){
        if (ep === 'webgpu'){
          ep = 'wasm';
          return await ort.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
        }
        throw e;
      }
    }
    var freq = await mk(bufs[2]);
    var time = await mk(bufs[3]);
    _sessions = { ort: ort, freq: freq, time: time, ep: ep };
    return _sessions;
  })();
  _sessPromise.catch(function(){ _sessPromise = null; });
  return _sessPromise;
}

function _decodeNotes(on, off, mpe, vel, N){
  var hopSec = HOP / SR, notes = [];
  function peaks(arr, pitch){
    var res = [];
    for (var i = 0; i < N; i++){
      var v = arr[i * 88 + pitch];
      if (v < 128) continue;   /* v0.75.0: 概率存 Uint8（0..255），0.5 → 128 */
      var prev = i > 0 ? arr[(i - 1) * 88 + pitch] : -1;
      var next = i < N - 1 ? arr[(i + 1) * 88 + pitch] : -1;
      if (prev > v || next > v) continue;
      var ot;
      if (i === 0 || i === N - 1) ot = i * hopSec;
      else if (prev === next) ot = i * hopSec;
      else if (prev > next) ot = i * hopSec - (hopSec * 0.5 * (prev - next) / (v - next));
      else ot = i * hopSec + (hopSec * 0.5 * (next - prev) / (v - prev));
      res.push({ idx: i, t: ot });
    }
    return res;
  }
  for (var j = 0; j < 88; j++){
    var ods = peaks(on, j), ofs = peaks(off, j);
    if (!ods.length) continue;
    var oi = 0;
    for (var k = 0; k < ods.length; k++){
      var lo = ods[k].idx, to = ods[k].t;
      var ln = k + 1 < ods.length ? ods[k + 1].idx : N;
      var tn = k + 1 < ods.length ? ods[k + 1].t : (N - 1) * hopSec;
      var toff = null;
      while (oi < ofs.length && ofs[oi].idx <= lo) oi++;
      if (oi < ofs.length && ofs[oi].idx > lo) toff = ofs[oi].t;
      var tmpe = null;
      for (var ii = lo + 1; ii < ln; ii++){
        if (mpe[ii * 88 + j] < 128){ tmpe = ii * hopSec; break; }
      }
      var ov;
      if (toff === null && tmpe === null) ov = tn;
      else if (toff !== null && tmpe === null) ov = toff;
      else if (toff === null && tmpe !== null) ov = tmpe;
      else ov = Math.min(toff, tmpe);
      if (!(ov > to)) ov = to + hopSec;
      var v = vel[lo * 88 + j] | 0;
      if (v > 0){
        notes.push({ startSec: to, durSec: ov - to, midi: j + 21, amp: Math.max(1, Math.min(127, Math.round(v))) / 127 });
      }
    }
  }
  notes.sort(function(a, b){ return a.startSec - b.startSec || a.midi - b.midi });
  return notes;
}

function _copyProb(src, dst, off, len){
  for (var i = 0; i < len; i++){
    var v = src[i];
    dst[off + i] = v <= 0 ? 0 : (v >= 1 ? 255 : ((v * 255 + 0.5) | 0));
  }
}
function _copyVel(src, dst, off, len){
  for (var i = 0; i < len; i++){
    var v = src[i];
    dst[off + i] = v <= 0 ? 0 : (v >= 255 ? 255 : ((v + 0.5) | 0));
  }
}

async function _run(id, audio){
  if (_cancelId === id){ _post({ type: 'cancelled', id: id }); return; }
  var s = await _loadSessions(false);
  if (_cancelId === id){ _post({ type: 'cancelled', id: id }); return; }
  var ort = s.ort, sessions = s;
  _post({ type: 'progress', id: id, phase: 'init', done: 0, total: 1, ep: sessions.ep });
  var L = audio.length;
  var T = 1 + Math.floor(L / HOP);
  var N = Math.ceil(T / WIN) * WIN;
  var padded = new Float32Array((N + MARGIN * 2) * N_MELS);
  padded.fill(MINV);
  var ok = await _logMelInto(audio, padded, id);
  if (!ok || _cancelId === id){ _post({ type: 'cancelled', id: id }); return; }
  /* v0.75.0：帧级概率用 8bit 存，长曲内存从 ~32MB 降到 ~8MB（单段 90s 仅 ~2MB） */
  var onAll = new Uint8Array(N * 88), offAll = new Uint8Array(N * 88);
  var mpeAll = new Uint8Array(N * 88), velAll = new Uint8Array(N * 88);
  var nWin = N / WIN;
  var frameN = WIN * 88;
  /* 复用同一块 spec（192×256 float ≈ 196KB），避免每窗反复分配/GC */
  var spec = new Float32Array(N_MELS * (WIN + MARGIN * 2));
  for (var w = 0; w < nWin; w++){
    if (_cancelId === id){
      onAll = offAll = mpeAll = velAll = padded = null;
      _post({ type: 'cancelled', id: id }); return;
    }
    var i0 = w * WIN;
    for (var f = 0; f < WIN + MARGIN * 2; f++){
      var row = (i0 + f) * N_MELS;
      for (var m = 0; m < N_MELS; m++) spec[m * (WIN + MARGIN * 2) + f] = padded[row + m];
    }
    var fo = await sessions.freq.run({ spec: new ort.Tensor('float32', spec, [1, N_MELS, WIN + MARGIN * 2]) });
    if (_cancelId === id){
      onAll = offAll = mpeAll = velAll = padded = null;
      _post({ type: 'cancelled', id: id }); return;
    }
    var h = fo.h || fo[Object.keys(fo)[0]];
    var to = await sessions.time.run({ h: h });
    if (_cancelId === id){
      onAll = offAll = mpeAll = velAll = padded = null;
      _post({ type: 'cancelled', id: id }); return;
    }
    var on = to.onset || to[0], off = to.offset || to[1], mpe = to.mpe || to[2], vel = to.velocity || to[3];
    var copy = w * frameN;
    _copyProb(on.data, onAll, copy, frameN);
    _copyProb(off.data, offAll, copy, frameN);
    _copyProb(mpe.data, mpeAll, copy, frameN);
    _copyVel(vel.data, velAll, copy, frameN);
    _post({ type: 'progress', id: id, phase: 'infer', done: w + 1, total: nWin, ep: sessions.ep });
  }
  if (_cancelId === id){
    onAll = offAll = mpeAll = velAll = padded = null;
    _post({ type: 'cancelled', id: id }); return;
  }
  padded = null;
  var notes = _decodeNotes(onAll, offAll, mpeAll, velAll, N);
  onAll = offAll = mpeAll = velAll = null;
  var valid = [];
  for (var q = 0; q < notes.length; q++){
    if (notes[q].startSec < (T - 1) / (SR / HOP) + 0.05) valid.push(notes[q]);
  }
  _post({ type: 'done', id: id, notes: valid, frames: T, windows: nWin, ep: sessions.ep });
}

async function _detect(m){
  var id = m.id, audio = m.data;
  try {
    await _run(id, audio);
  } catch (e){
    /* WebGPU 设备丢失等情况：强制回退 WASM 重试一次（取消则不算失败） */
    if (_sessions && _sessions.ep === 'webgpu' && _cancelId !== id){
      try {
        _sessions = null; _sessPromise = null;
        await _loadSessions(true);
        if (_cancelId === id){ _post({ type: 'cancelled', id: id }); return; }
        await _run(id, audio);
        return;
      } catch (e2){ e = e2; }
    }
    throw e;
  }
}

self.onmessage = function(ev){
  var m = ev.data || {};
  if (m.type === 'cancel'){ _cancelId = m.id; return; }
  if (m.type !== 'detect') return;
  _detect(m).catch(function(e){
    _post({ type: 'error', id: m.id, message: (e && e.message) || String(e) });
  });
};