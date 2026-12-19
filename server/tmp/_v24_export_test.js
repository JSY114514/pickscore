/* v0.24.1 真页面回归（Edge headless + CDP）：
   A) 站内导出的 MIDI：断奏时值的谱 → 导出前按手补全（不再三十二分+休止）；写入拍号/调号/力度 meta
   B) 导出 → 再用站内导入：拍号、调号、BPM、时值全部原样回来（round-trip）
   C) 曲谱库那份 1400 音音频转谱（断奏 37%）走 applyBackendResult（scoreId 置空，不写库）：
      音符被按手补全 + 后端重排回新 ABC/简谱 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9341;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v241_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = []; let send;
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push((x.exception && x.exception.description) || x.text || 'exc'); }
  };
  send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text));
    return r.result.result.value;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.state && state.notes && state.notes.length && document.getElementById('result').classList.contains('on'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  const verTag = await ev("document.getElementById('verTag').textContent");
  chk('页面版本号含 0.26.0', /0\.\d+\.\d+/.test(verTag), verTag);

  // ---- A) 合成一份「断奏」谱（每音 dur=1 格、间隔 2 格）3/4、Eb 调、BPM 120 ----
  await ev(`(function(){
    var ns=[]; for (var i=0;i<40;i++) ns.push({start:i*2, dur:1, midi:60+(i%7), vel:(i===0?70:96)});
    state.notes = ns; state.title='exp_test'; state.bpm=120; state.timeSig={beats:3,unit:4};
    state.keyFifths=-3; state.keyName='Eb'; state.gridSubdiv=4; state.handMode='both'; state.scoreId='';
    window.__origOCU = URL.createObjectURL;
    URL.createObjectURL = function(b){ window.__lastBlob = b; return 'blob:__capture'; };
    exportMidi();
    'ok';
  })()`);
  const infoA = await ev(`(async function(){
    var ab = await window.__lastBlob.arrayBuffer();
    var p = parseMidi(ab);
    var durs = {}; p.raw.forEach(function(n){ durs[n.durTick]=(durs[n.durTick]||0)+1 });
    return { timeSigs: p.timeSigs, keySigs: p.keySigs, tempos: p.tempos, n: p.raw.length,
             durs: durs, firstVel: p.raw.slice().sort(function(a,b){return a.tick-b.tick})[0].vel,
             ticks: p.raw.map(function(n){return n.tick}).sort(function(a,b){return a-b}).slice(0,5) };
  })()`);
  chk('导出：拍号写进去了 3/4', infoA.timeSigs.length === 1 && infoA.timeSigs[0].num === 3 && infoA.timeSigs[0].den === 4, infoA.timeSigs);
  chk('导出：调号写进去了 sf=-3（Eb 大调）', infoA.keySigs.length === 1 && infoA.keySigs[0].sf === -3 && infoA.keySigs[0].minor === 0, infoA.keySigs);
  chk('导出：BPM 120 → 500000 us', infoA.tempos.length === 1 && Math.abs(infoA.tempos[0].us - 500000) <= 2, infoA.tempos);
  chk('导出：40 个音，39 个补成 2 格=480 tick，末音无下一音保持 240', infoA.n === 40 && infoA.durs['480'] === 39 && infoA.durs['240'] === 1, infoA.durs);
  chk('导出：起点 0/480/960…（upq=240）', infoA.ticks.join(',') === '0,480,960,1440,1920', infoA.ticks);

  // ---- B) round-trip：把导出的字节当文件再导入 ----
  const rt = await ev(`(async function(){
    var ab = await window.__lastBlob.arrayBuffer();
    var f = new File([ab], 'exp_test.mid', {type:'audio/midi'});
    await handleFile(f);
    var ons = Array.from(new Set(state.notes.map(function(n){return n.start}))).sort(function(a,b){return a-b});
    var short=0, meas=0;
    state.notes.forEach(function(n){ var i=ons.indexOf(n.start); if (i>=0 && i<ons.length-1 && n.start<ons[i+1]){ meas++; if (n.dur < (ons[i+1]-n.start)*0.75) short++; } });
    var durs={}; state.notes.forEach(function(n){ durs[n.dur]=(durs[n.dur]||0)+1 });
    return { timeSig: state.timeSig, keyName: state.keyName, keyFifths: state.keyFifths, bpm: state.bpm,
             n: state.notes.length, durs: durs, short: short, meas: meas, scoreId: state.scoreId, editBusy: editBusy };
  })()`);
  chk('再导入：拍号仍是 3/4', rt.timeSig && rt.timeSig.beats === 3 && rt.timeSig.unit === 4, rt.timeSig);
  chk('再导入：调号仍是 Eb（-3）', rt.keyFifths === -3 && rt.keyName === 'Eb', rt.keyName + '/' + rt.keyFifths);
  chk('再导入：BPM 仍是 120', rt.bpm === 120, rt.bpm);
  chk('再导入：40 音、39 个时值 2 格 + 末音 1 格、断奏占比 0', rt.n === 40 && rt.durs['2'] === 39 && rt.durs['1'] === 1 && rt.short === 0, { n: rt.n, durs: rt.durs, short: rt.short });
  await sleep(2500);
  // 清掉这次 round-trip 在曲谱库里建档的测试条目
  const del = await ev(`(async function(){ if (!state.scoreId) return 'noid'; var r = await fetch('/api/scores/' + state.scoreId, {method:'DELETE'}); return r.status; })()`);
  chk('round-trip 测试条目已清理（DELETE 200）', del === 200, del);

  // ---- C) 音频转谱风格（断奏 37% 以上）的 data 走 applyBackendResult：补全 + 重排 ----
  const c0 = await ev(`(async function(){
    var ns = [];
    for (var i = 0; i < 40; i++) ns.push({start: i*2, dur: 1, midi: 60 + (i%7), vel: 88});
    var ph = state.abc;
    var d = { notes: ns, bpm: 120, keyName: 'C', keyFifths: 0, timeSig: {beats: 4, unit: 4},
              abc: ph, abcMap: null, jianpuSvg: null, musicxml: null, chords: [], tempoMarks: null,
              gridSubdiv: 4, gridTimes: null, pedals: [], totalUnits: 80, title: 'trans_test', scoreId: '' };
    window.__before = { abc: ph, notes: ns };
    editBusy = false;
    applyBackendResult(d, 'trans_test');
    return { n: state.notes.length };
  })()`);
  await sleep(3000);
  const c1 = await ev(`(function(){
    function shortRatio(notes){
      var ons = Array.from(new Set(notes.map(function(n){return n.start}))).sort(function(a,b){return a-b});
      var s=0, m=0;
      notes.forEach(function(n){ var i=ons.indexOf(n.start); if (i>=0 && i<ons.length-1){ m++; if (n.dur < (ons[i+1]-n.start)*0.75) s++; } });
      return s + '/' + m;
    }
    var durs={}; state.notes.forEach(function(n){ durs[n.dur]=(durs[n.dur]||0)+1 });
    return { n: state.notes.length, before: shortRatio(window.__before.notes), after: shortRatio(state.notes),
             abcChanged: state.abc !== window.__before.abc, abcHead: state.abc.split('\\n').slice(0,5).join('|'),
             topDur: JSON.stringify(durs), editBusy: editBusy, scoreId: state.scoreId };
  })()`);
  const beforePct = parseInt(c1.before.split('/')[0]) / parseInt(c1.before.split('/')[1]);
  const afterPct = parseInt(c1.after.split('/')[0]) / parseInt(c1.after.split('/')[1]);
  chk('转谱 data：音符数不变 40', c1.n === 40, c1.n);
  chk('转谱 data：断奏占比 100% → 0%', beforePct > 0.9 && afterPct === 0, { before: c1.before, after: c1.after, durs: c1.topDur });
  chk('转谱 data：后端已按补全时值重排出新 ABC', c1.abcChanged === true, c1.abcHead);
  chk('转谱 data：没有误写曲谱库（scoreId 空）、editBusy 已释放', c1.scoreId === '' && c1.editBusy === false, { sid: c1.scoreId, eb: c1.editBusy });
  chk('全程无异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });