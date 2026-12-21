/* v0.33.0 踏板延音重做（不循环拼接，改「更长的自然衰减采样 + 真实样本淡出」）真页面测试
   在页面里给 createGain / createBufferSource 打桩，抓 voice() 真正排出来的增益包络与音源：
   1) 踏板踩住 3 s 的短音（合成钢琴）：不开循环（不会再嗡嗡响）；按需生成更长的衰减采样（≈4 s，缓存键 |D40）；
      波形自身逐级衰减（1 s 处 ≈0.2×、2.5 s 处 <0.05×）；增益 4 事件：峰值保持到 3.04 s 再按音高收尾（低音长高音短）
   2) 换踏板的缝（0.125 s ≤ 0.22 容错）仍算踩住；踏板外的音不延音
   3) 真实样本（2.0 s，含锚点变速）：绝不循环；踏板撑 3.6 s → 增益 0.45×durPlay 起指数淡出，0.97×durPlay 前归零
   4) 弦乐（长音合成音色）：内置整周期循环首尾逐样本对齐（接缝无跳变）
   5) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9353;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v33_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push((x.exception && x.exception.description) || x.text || 'exc'); }
  };
  const send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text));
    return r.result.result.value;
  }
  async function waitFor(expr, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 8000)) {
      try { if (await ev(expr)) return true; } catch (e) {}
      await sleep(60);
    }
    return false;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }

  const INSTR = `(function(){
    if (window.__pdSpy) return 'ok';
    var S = window.__pdSpy = { gains: [], srcs: [] };
    var AC = window.AudioContext || window.webkitAudioContext;
    var cg = AC.prototype.createGain;
    AC.prototype.createGain = function(){
      var g = cg.call(this);
      var rec = { ev: [] };
      var p = g.gain;
      if (!S.P){
        S.P = Object.getPrototypeOf(p);
        S.map = new WeakMap();
        ['setValueAtTime','linearRampToValueAtTime','exponentialRampToValueAtTime'].forEach(function(fn){
          var o = S.P[fn];
          S.P[fn] = function(v, t){
            var r = S.map.get(this);
            if (r) r.ev.push([fn === 'setValueAtTime' ? 'set' : (fn === 'linearRampToValueAtTime' ? 'lin' : 'exp'), v, t]);
            return o.apply(this, arguments);
          };
        });
      }
      S.map.set(p, rec);
      S.gains.push(rec);
      return g;
    };
    var cs = AC.prototype.createBufferSource;
    AC.prototype.createBufferSource = function(){
      var s = cs.call(this);
      var rec = { node: s, start: null, stop: null };
      S.srcs.push(rec);
      var os = s.start, ot = s.stop;
      s.start = function(t){ rec.start = t; return os.apply(s, arguments); };
      s.stop = function(t){ rec.stop = t; return ot.apply(s, arguments); };
      return s;
    };
    return 'ok';
  })()`;

  const DUMP = `(function(){
    var S = window.__pdSpy, t0 = synth.t0;
    var gains = S.gains.filter(function(g){
      return g.ev.length >= 3 && g.ev[0][0] === 'set' && g.ev[1][0] === 'lin' && g.ev[1][1] > 0.02
        && Math.abs((g.ev[1][2] - g.ev[0][2]) - 0.006) < 1e-5;
    }).map(function(g){
      return { ev: g.ev.map(function(e){ return [e[0], +e[1].toFixed(6), +(e[2] - t0).toFixed(4)] }) };
    });
    var srcs = S.srcs.filter(function(r){ return r.start != null && r.stop != null && r.node.buffer && r.node.buffer.duration >= 1.0; })
      .map(function(r){
        var b = r.node.buffer;
        return { start: +(r.start - t0).toFixed(4), stop: +(r.stop - t0).toFixed(4), loop: !!r.node.loop,
                 ls: +(+r.node.loopStart).toFixed(4), le: +(+r.node.loopEnd).toFixed(4),
                 dur: +b.duration.toFixed(4), sr: b.sampleRate, len: b.length, la: b._loopA || 0, lb: b._loopB || 0 };
      });
    return { gains: gains, srcs: srcs };
  })()`;

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && typeof playNoteSequence === 'function')"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  chk('页面加载完成', await ev("typeof playNoteSequence === 'function' && typeof voiceEnvPlan === 'function' && typeof pedalEndAt === 'function'"));
  await ev(INSTR);

  const setScore = (notes, bpm, pedals, timbre) => ev("(function(){ stopAudio(); __pdSpy.gains.length=0; __pdSpy.srcs.length=0; state.notes=" + JSON.stringify(notes) +
    "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; synth.timbre='" + (timbre || 'piano') + "'; REAL_ON=false; state.pedals=" + JSON.stringify(pedals || []) +
    "; vkbRender(); return state.pedals.length; })()");
  async function playAndDump(waitMs) {
    await ev("playNoteSequence(); 'ok'");
    await waitFor("synth.playing === true", 5000);
    await sleep(waitMs || 650);
    const d = await ev(DUMP);
    await ev("stopAudio(); 'ok'");
    await sleep(120);
    return d;
  }
  const byStart = (d, s) => d.gains.filter(g => Math.abs(g.ev[0][2] - s) < 0.03);

  // ============ 1. 踏板踩住 3 s 的短音（合成钢琴）：不循环 + 长衰减采样 ============
  await setScore([{ start: 0, dur: 2, midi: 48, vel: 80 }, { start: 0, dur: 2, midi: 72, vel: 80 }, { start: 24, dur: 16, midi: 60, vel: 80 }], 120, [{ s: 0, e: 3.0 }]);
  let d = await playAndDump(650);
  let g0 = byStart(d, 0);
  const gVoices = g0.filter(g => g.ev.length === 4 && g.ev[2][0] === 'set' && g.ev[3][0] === 'exp' && g.ev[2][2] > 2.5);
  chk('踏板短音 2 个音：4 事件包络（起→峰→保持到 3.04 s 抬脚→指数收尾），没有 0.34×/0.13× 人工台阶',
     gVoices.length === 2 && gVoices.every(g => Math.abs(g.ev[2][2] - 3.04) < 0.03), g0);
  const ends = gVoices.map(g => ({ end: g.ev[3][2], rel: +(g.ev[3][2] - g.ev[2][2]).toFixed(3) })).sort((a, b) => a.end - b.end);
  chk('抬脚后阻尼收尾按音高：高音 C5(72) rel≈0.228 先收完、低音 C3(48) rel≈0.444 后收完',
     ends.length === 2 && Math.abs(ends[0].rel - 0.228) < 0.02 && Math.abs(ends[1].rel - 0.444) < 0.02 && ends[1].end - ends[0].end > 0.15, ends);
  const src0 = d.srcs.filter(s => Math.abs(s.start) < 0.03);
  chk('合成钢琴踏板音不再开循环（v0.31.1 冻结循环 = 嗡嗡声来源）', src0.length >= 2 && src0.every(s => s.loop === false && s.la === 0 && s.lb === 0), src0.map(s => ({ loop: s.loop, la: s.la, lb: s.lb })));
  chk('按需生成更长的衰减采样（≈4.0 s、32 kHz；缓存键 |48|D40 / |72|D40）', src0.some(s => s.dur >= 3.5 && s.sr === 32000) &&
     await ev("Object.keys(bank).some(function(k){ return /\\|48\\|D40$/.test(k) }) && Object.keys(bank).some(function(k){ return /\\|72\\|D40$/.test(k) })"), src0.map(s => ({ dur: s.dur, sr: s.sr })));
  chk('音源 stop ≥ 3.45 s（不会再在 1.25 s 采样末尾被掐断）', src0.some(s => s.stop >= 3.5), src0.map(s => s.stop));

  // 波形自身是否逐级减弱：取 48 号音的长采样，量 0.05–0.15 / 1.0–1.1 / 2.5–2.6 s 的 RMS
  const decay = await ev(`(function(){
    var b = getSample(audioCtx, TIMBRES.piano, 48, 4.0), d = b.getChannelData(0), sr = b.sampleRate;
    function rms(t0, t1){ var i0 = Math.floor(t0*sr), i1 = Math.min(d.length, Math.floor(t1*sr)), s = 0; for (var i = i0; i < i1; i++) s += d[i]*d[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); }
    var r0 = rms(0.05, 0.15), r1 = rms(1.0, 1.1), r2 = rms(2.5, 2.6), r3 = rms(3.5, 3.6);
    return { r0:+r0.toFixed(4), r1:+r1.toFixed(4), r2:+r2.toFixed(5), r3:+r3.toFixed(6), q1:+(r1/r0).toFixed(3), q2:+(r2/r0).toFixed(4), q3:+(r3/r0).toFixed(5), dur:+b.duration.toFixed(2), peak:+Math.max.apply(null, Array.from(d.subarray(0, 2000)).map(Math.abs)).toFixed(3) };
  })()`);
  chk('长采样波形自身逐级衰减（1 s ≈ 0.15–0.3×、2.5 s < 0.05×、3.5 s < 0.01×）——音量真的在降，不是一条直线',
     decay.q1 > 0.12 && decay.q1 < 0.32 && decay.q2 < 0.05 && decay.q3 < 0.01 && decay.r0 > decay.r1 && decay.r1 > decay.r2 && decay.r2 > decay.r3, decay);

  // ============ 2. 换踏板的缝（0.125 s ≤ 0.22 容错）+ 踏板外的音不延音 ============
  await setScore([{ start: 3, dur: 2, midi: 50, vel: 80 }, { start: 24, dur: 2, midi: 52, vel: 80 }], 120, [{ s: 0, e: 0.25 }, { s: 0.5, e: 3.0 }]);
  d = await playAndDump(2500);
  const gGap = byStart(d, 0.375), gOut = byStart(d, 3.0);
  chk('缝里起音的音：仍算踩住 → 保持到 ≈3.02 s（踏板 3.0 s 抬脚时刻）再按音高收尾，不循环', gGap.length === 1 && gGap[0].ev.length === 4 &&
     gGap[0].ev[2][0] === 'set' && Math.abs(gGap[0].ev[2][2] - 3.02) < 0.06 && gGap[0].ev[3][2] > 3.2, gGap);
  chk('  且该音的源不循环、stop > 3.05 s', d.srcs.some(s => Math.abs(s.start - 0.375) < 0.05 && s.loop === false && s.stop > 3.05), d.srcs.filter(s => Math.abs(s.start - 0.375) < 0.05));
  chk('踏板外的音（3.0 s，踏板刚抬）：不延音 → 4 事件（hold≈0.32 s），很短就 stop（≈3.66 s）', gOut.length === 1 && gOut[0].ev.length === 4 && gOut[0].ev[2][0] === 'set' && (gOut[0].ev[2][2] - gOut[0].ev[0][2]) < 0.4 && gOut[0].ev[2][2] > 3.3 &&
     (function(){ const s = d.srcs.find(s => Math.abs(s.start - 3.0) < 0.05); return !!s && s.stop > 3.5 && s.stop < 3.9; })(), { g: gOut, s: d.srcs.filter(s => Math.abs(s.start - 3.0) < 0.05) });

  // ============ 3. 真实样本（2.0 s，含锚点变速）踏板踩 3.6 s → 不循环，包络淡出 ============
  await ev(`(function(){
    var sr = audioCtx.sampleRate;
    function mk(freq){ var b = audioCtx.createBuffer(1, Math.floor(sr * 2.0), sr); var d = b.getChannelData(0);
      for (var i = 0; i < d.length; i++){ var t = i / sr; d[i] = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 1.2) * 0.4; }
      return b; }
    realBank['piano|48'] = mk(130.81);   // 48 的锚点就是 48 → rate=1
    realBank['piano|51'] = mk(155.56);   // 50 的锚点 51 → 50 号音 rate=2^(-1/12) 变速
    return 'ok';
  })()`);
  await setScore([{ start: 0, dur: 2, midi: 48, vel: 80 }, { start: 0, dur: 2, midi: 50, vel: 80 }, { start: 32, dur: 16, midi: 60, vel: 80 }], 120, [{ s: 0, e: 3.6 }]);
  d = await playAndDump(700);
  const rs = d.srcs.filter(s => Math.abs(s.start) < 0.03 && Math.abs(s.dur - 2.0) < 0.05);
  chk('真实样本（2.0 s）被踏板踩 3.6 s → 两个音都不循环（rate=1 与 rate≈0.944）', rs.length === 2 && rs.every(s => s.loop === false && s.la === 0 && s.lb === 0), rs);
  const rg = d.gains.filter(g => g.ev.length === 4 && g.ev[0][2] === 0 && g.ev[2][0] === 'set' && g.ev[3][0] === 'exp' && g.ev[3][2] > 1.8);
  const d50 = 2.0 / Math.pow(2, -1/12), z50 = 0.97 * d50, h50 = z50 - 0.426;
  chk('  真实样本踏板音：4 事件（峰值保持 → 末尾指数收尾），48 号 1.496→1.94 s / 50 号≈1.629→2.055 s',
     rg.length === 2 && rg.every(g => {
       const h = g.ev[2][2], z = g.ev[3][2];
       return (Math.abs(h - 1.496) < 0.02 && Math.abs(z - 1.94) < 0.02) || (Math.abs(h - h50) < 0.02 && Math.abs(z - z50) < 0.02);
     }), rg.map(g => [g.ev[2][2], g.ev[3][2]]));
  chk('  收尾在采样放完前结束（≤ 0.97×durPlay），指数啪一下收到 0.0001 —— 不硬切、不循环、不拖过采样末尾',
     rg.length === 2 && rg.every(g => g.ev[3][1] === 0.0001 && g.ev[3][2] <= 0.97 * 2.1189 + 0.02 && g.ev[3][2] > g.ev[2][2]), rg.map(g => g.ev[3]));
  chk('  收尾段按音高给时长：48 号 0.444 s、50 号 0.426 s', rg.length === 2 && rg.every(g => {
    const r = g.ev[3][2] - g.ev[2][2];
    return Math.abs(r - 0.444) < 0.02 || Math.abs(r - 0.426) < 0.02;
  }), rg.map(g => +(g.ev[3][2] - g.ev[2][2]).toFixed(3)));
  await ev("delete realBank['piano|48']; delete realBank['piano|51']; 'ok'");

  // ============ 4. 弦乐（长音合成音色）：内置整周期循环，首尾逐样本对齐 ============
  await ev("(function(){ Object.keys(realBank).forEach(function(k){ if (k.indexOf('strings|') === 0) delete realBank[k] }); return 1 })()");
  const strLoop = await ev(`(function(){
    var b = getSample(audioCtx, TIMBRES.strings, 60, 1.25), d = b.getChannelData(0), sr = b.sampleRate;
    var a = b._loopA, e = b._loopB, N = e - a, mx = 0;
    for (var i = 0; i < d.length; i++) if (Math.abs(d[i]) > mx) mx = Math.abs(d[i]);
    var seam = Math.abs(d[e] - d[a]) / mx;              // 循环缝：d[flatB] 与回到的 d[flatA] 的差
    var step = 0; for (var i = a; i < e - 1; i++){ var dd = Math.abs(d[i+1] - d[i]); if (dd > step) step = dd; }
    var cyc = 0; for (var i = a; i < a + 400; i++) cyc += d[i] * d[i + N] || 0;   // 段内周期性（d[i] vs d[i+N] 不可比，改比同周期后半）
    return { a:a, e:e, N:N, sr:sr, seam:+seam.toFixed(4), step:+(step/mx).toFixed(4), ok:e > a + 1000 && e < d.length };
  })()`);
  chk('弦乐采样有循环点且在缓冲内（N > 1000）', strLoop.ok && strLoop.N > 1000, strLoop);
  chk('弦乐循环缝无跳变（|d[le]−d[ls]| < 0.01×峰值，远小于正常相邻样本步进）', strLoop.seam < 0.01 && strLoop.seam < strLoop.step, strLoop);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));

  console.log('\n测试结果：' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，' + fail + ' 失败' : ''));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });