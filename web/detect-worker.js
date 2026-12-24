/* 谱刻 PICKSCORE · v0.47.0 本地音高识别 Worker（按手机/电脑硬件自适应线程池）
   与 app.js 里的同步回退实现保持完全同一套公式；主线程把帧区间切给多个 Worker，
   天玑 7025 这类 8 核手机默认 4 个 Worker，比原来主线程单核跑快约 2~3 倍。 */
self.onmessage = function (ev) {
  var d = ev.data;
  if (!d || d.type !== 'detect') return;
  try {
    var data = d.data;
    var sr = d.sr, frame = d.frame, hop = d.hop;
    var firstIdx = d.firstIdx, count = d.count;
    var minLag = Math.floor(sr / 1100), maxLag = Math.floor(sr / 75);
    var frames = [];
    for (var f = 0; f < count; f++) {
      var i = f * hop;
      var rms = 0;
      for (var j = 0; j < frame; j++) rms += data[i + j] * data[i + j];
      rms = Math.sqrt(rms / frame);

      var freq = 0, clarity = 0;
      if (rms > 0.012) {
        var best = -1, bestVal = 0;
        for (var lag = minLag; lag < maxLag; lag++) {
          var s = 0, cnt = 0;
          for (var k = 0; k < frame - lag; k += 4) {
            s += data[i + k] * data[i + k + lag];
            cnt++;
          }
          s = s / Math.max(cnt, 1);
          if (s > bestVal) { bestVal = s; best = lag; }
        }
        if (best > 0) { freq = sr / best; clarity = bestVal; }
      }
      frames.push({
        t: (firstIdx + f) * hop / sr,
        rms: rms,
        f: freq,
        clarity: clarity
      });
      if (f > 0 && f % 80 === 0) {
        self.postMessage({ id: d.id, chunk: d.chunk, type: 'progress', done: f });
      }
    }
    self.postMessage({ id: d.id, chunk: d.chunk, type: 'done', frames: frames });
  } catch (e) {
    self.postMessage({ id: d.id, chunk: d.chunk, type: 'error', message: (e && e.message) || String(e) });
  }
};