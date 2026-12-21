/* v0.31.1 踏板延音自然衰减 真页面测试（Edge headless + CDP）
   在页面里给 createGain / createBufferSource 打桩，抓 voice() 真正排出来的增益包络与循环源：
   1) 踏板踩住 3 s 的短音（合成钢琴）：用 |L 循环变体、循环播放、包络踩住期间就指数衰减（0.34× → 0.13×）
      抬脚后按音高收尾（低音 0.444 s > 高音 0.228 s），stop 时间 > 3.4 s（旧版 1.22 s 就被掐断）
   2) 换踏板的缝（0.125 s ≤ 0.22 容错）：落在缝里起音的音仍算踩住 → 响到下一段抬脚
      踏板外的音不延音（4 事件包络、很快 stop）
   3) 真实样本（2.0 s，含锚点变速）：踏板踩 3.6 s → 循环点在缓冲 45%（按缓冲秒算）、整周期，
      stop > 3.9 s；变速音同样按缓冲秒算循环点
   4) 全程无页面异常 */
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
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v32_' + Date.now()),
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

  // 读回：voice 的增益节点（事件形如 set 0.0001@st → lin peak@st+0.006）时间改成相对 t0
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
        return { start: +(r.start - t0).toFixed(4), stop: +(r.stop - t0).toFixed(4), loop: !!r.node.loop,
                 ls: +(+r.node.loopStart).toFixed(4), le: +(+r.node.loopEnd).toFixed(4), dur: +r.node.buffer.duration.toFixed(4) };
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

  const setScore = (notes, bpm, pedals) => ev("(function(){ stopAudio(); __pdSpy.gains.length=0; __pdSpy.srcs.length=0; state.notes=" + JSON.stringify(notes) +
    "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; synth.timbre='piano'; REAL_ON=false; state.pedals=" + JSON.stringify(pedals || []) +
    "; vkbRender(); return state.pedals.length; })()");
  async function playAndDump(waitMs) {
    await ev("playNoteSequence(); 'ok'");
    await waitFor("synth.playing === true", 5000);
    await sleep(waitMs || 650);
    // 第一窗 0.9s 已经全部排完（pump 首窗立即铺）
    const d = await ev(DUMP);
    await ev("stopAudio(); 'ok'");
    await sleep(120);
    return d;
  }
  const isEnv = g => g.ev[0][1] === 0.0001 && g.ev[0][2] === 0;
  const byStart = (d, s) => d.gains.filter(g => Math.abs(g.ev[0][2] - s) < 0.03);

  // ============ 1. 踏板踩住 3 s 的短音（合成钢琴）============
  // bpm 120 → 1 格(unit)=0.125s。音符 48/72 在 0 s 各 2 格(0.25s)；另有 3.0–5.0 s 的长音把 endAt 撑到 5 s。踏板 [0,3.0]
  await setScore([{ start: 0, dur: 2, midi: 48, vel: 80 }, { start: 0, dur: 2, midi: 72, vel: 80 }, { start: 24, dur: 16, midi: 60, vel: 80 }], 120, [{ s: 0, e: 3.0 }]);
  let d = await playAndDump(650);
  let g0 = byStart(d, 0);
  const gLow = g0.find(g => g.ev.length === 5), gHigh = g0.find(g => g.ev.length === 5 && g !== gLow);
  const gSorted = g0.filter(g => g.ev.length === 5).sort((a, b) => a.ev[4][2] - b.ev[4][2]);
  chk('踏板短音：增益事件 5 个（起→峰→0.34×→0.13×→0）', gSorted.length >= 2 && gSorted[0].ev[2][0] === 'exp' && gSorted[0].ev[3][0] === 'exp' && gSorted[0].ev[4][0] === 'exp', g0);
  if (gSorted.length >= 2) {
    // 高音(72)先收完（rel 短），低音(48)后收完（rel 长）
    const hi = gSorted[0], lo = gSorted[1];
    const pkHi = hi.ev[1][1], pkLo = lo.ev[1][1];
    chk('踩住期间就指数衰减：第 3 事件 = 0.34×peak @≈2.9 s', Math.abs(hi.ev[2][1] - pkHi * 0.34) < 1e-4 && Math.abs(hi.ev[2][2] - 2.9) < 0.08, hi.ev[2]);
    chk('长段再降一档：第 4 事件 = 0.13×peak @≈3.04 s（抬脚时刻）', Math.abs(hi.ev[3][1] - pkHi * 0.13) < 1e-4 && Math.abs(hi.ev[3][2] - 3.04) < 0.08, hi.ev[3]);
    const relHi = hi.ev[4][2] - hi.ev[3][2], relLo = lo.ev[4][2] - lo.ev[3][2];
    chk('抬脚后阻尼收尾按音高：低音 C3(48) 0.444 s > 高音 C5(72) 0.228 s', Math.abs(relHi - 0.228) < 0.02 && Math.abs(relLo - 0.444) < 0.02 && relLo > relHi, { relHi, relLo });
    chk('收尾终点：低音 ≈3.48 s，高音 ≈3.27 s（> 旧版 0.32 s 一刀切的表现）', Math.abs(hi.ev[4][2] - 3.268) < 0.06 && Math.abs(lo.ev[4][2] - 3.484) < 0.06, { hiEnd: hi.ev[4][2], loEnd: lo.ev[4][2] });
  }
  const loopSrcs = d.srcs.filter(s => Math.abs(s.start) < 0.03);
  chk('踏板短音 → 源开循环（|L 循环变体），不会在 1.22 s 被采样末尾掐断', loopSrcs.length >= 2 && loopSrcs.every(s => s.loop) , loopSrcs);
  chk('循环源 stop 时间 ≥ 3.3 s（旧版 hold 截到 0.98×1.25=1.22 s）', loopSrcs.some(s => s.stop >= 3.3) && loopSrcs.some(s => s.stop >= 3.45), loopSrcs.map(s => s.stop));
  chk('合成音色按需生成 |L 变体缓存（bank 里出现 |48|L / |72|L）', await ev("Object.keys(bank).some(function(k){ return /\\|48\\|L$/.test(k) }) && Object.keys(bank).some(function(k){ return /\\|72\\|L$/.test(k) })"));
  chk('循环段在缓冲内（ls < le < 采样秒数）', loopSrcs.every(s => s.ls >= 0 && s.le > s.ls && s.le <= s.dur + 0.01), loopSrcs);

  // ============ 2. 换踏板的缝（0.125 s ≤ 0.22 容错）+ 踏板外的音不延音 ============
  // 踏板 [0,0.25] 与 [0.5,3.0]：缝 (0.25,0.5)。音符在 3 格=0.375 s 起音（缝里，离下一次踩下 0.125 s）；
  // 另一个音在 32 格=4.0 s（踏板已抬，外）；再用 3.0–5.0 长音撑 endAt（与上同是 24 格长音，但 0.375 起音不冲突）
  await setScore([{ start: 3, dur: 2, midi: 50, vel: 80 }, { start: 24, dur: 2, midi: 52, vel: 80 }], 120, [{ s: 0, e: 0.25 }, { s: 0.5, e: 3.0 }]);
  d = await playAndDump(2500);   // 等分窗调度推进到 3.0 s 之后（只看首窗 0.9 s 还没排到）
  const gGap = byStart(d, 0.375), gOut = byStart(d, 3.0);
  chk('缝里起音的音：仍算踩住 → 5 事件包络、衰减到 0.34×/0.13× 收尾到 ≈3.48 s', gGap.length === 1 && gGap[0].ev.length === 5 && gGap[0].ev[4][2] > 3.3, gGap);
  chk('  且该音的源开循环、stop > 3.4 s', d.srcs.some(s => Math.abs(s.start - 0.375) < 0.05 && s.loop && s.stop > 3.4), d.srcs.filter(s => Math.abs(s.start - 0.375) < 0.05));
  chk('踏板外的音（3.0 s，踏板刚抬）：不延音 → 4 事件包络（峰值保持到 hold 再收）', gOut.length === 1 && gOut[0].ev.length === 4 && gOut[0].ev[2][0] === 'set', gOut);
  chk('  且很短就 stop（≈3.66 s，不拖到 5 s+）', (function(){ const s = d.srcs.find(s => Math.abs(s.start - 3.0) < 0.05); return !!s && s.stop > 3.5 && s.stop < 3.9; })(), d.srcs.filter(s => Math.abs(s.start - 3.0) < 0.05));

  // ============ 3. 真实样本（2.0 s，含锚点变速）踏板踩 3.6 s → 循环延音 ============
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
  chk('真实样本（2.0 s）被踏板踩 3.6 s → 两个音都循环（rate=1 与 rate≈0.944 变速音）', rs.length === 2 && rs.every(s => s.loop), rs);
  chk('  循环点在缓冲 45%（ls≈0.9 缓冲秒，变速音也一样——不是按播放秒算）', rs.length === 2 && rs.every(s => Math.abs(s.ls - 0.9) < 0.02), rs.map(s => s.ls));
  chk('  循环段长 = 整数个「缓冲内基频」周期（约 0.2 s），且 le < 2.0-0.03', rs.length === 2 && rs.every(s => {
    const dur = s.le - s.ls;
    return dur > 0.1 && dur < 0.3 && s.le < 1.97;
  }), rs);
  if (rs.length === 2) {
    const s48 = rs.find(s => Math.abs(s.ls - 0.9) < 0.02);
    // 48: f=130.81 → 周期 0.007645，nPer=26 → 段长 0.19877
    const seg = s48.le - s48.ls;
    chk('  48 号音：26 个周期 ≈ 0.1988 s', Math.abs(seg - 26 / 130.8128) < 0.002, seg);
  }
  chk('  真实样本循环延音：stop ≥ 3.9 s（旧版在 1.96 s 就被截断）', rs.length === 2 && rs.every(s => s.stop >= 3.9), rs.map(s => s.stop));
  const rg = d.gains.filter(g => g.ev.length === 5 && g.ev[0][2] === 0);
  chk('  真实样本踏板音也是 5 事件指数衰减包络（0.34× → 0.13× → 0）', rg.length === 2, rg.length);
  // 清理注入
  await ev("delete realBank['piano|48']; delete realBank['piano|51']; 'ok'");

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));

  console.log('\n测试结果：' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，' + fail + ' 失败' : ''));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });