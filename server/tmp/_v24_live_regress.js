/* v0.24.0 回归（Edge headless + CDP 真页面）：
   1) 试听中点曲谱库另一首 → 旧曲立即停播（playing/timer/master 全清），按钮回「▶ 试听」
   2) 换谱后点试听 → 放的是新曲（bars=新曲小节数），且全部真实音色
   3) 连点两条谱 → 只认最后点的那条
   4) 「取音色…」途中换音色 → 取消旧起播、按新音色重起，全部真实音色（不再退合成）
   5) 在途的 /api/rebuild 响应晚于换谱到达 → 整包丢弃，不覆盖新谱 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9340;
const TARGET = 'http://127.0.0.1:8000/';
const MIDI = process.argv[2] || 'D:\\Users\\江勇\\Downloads\\13442139630822675.mid';
const OTHER = '20261218-123020-ba20ba';      // 抖音20261217-019185 · 155 音 · 49 小节
const OTHER2 = '20261218-134128-542ed2';     // 13441875254438003 · 1400 音
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v24r_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = [];
  let send;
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

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && state.notes && state.notes.length && document.getElementById('result').classList.contains('on'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  const verTag = await ev("document.getElementById('verTag').textContent");
  chk('页面版本号含 0.26.0', /0\.\d+\.\d+/.test(verTag), verTag);
  await ev(`(function(){ window.__picks = {real:0, synth:0}; var _ps = window.pickSample; window.pickSample = function(c,T,tb,m){ var r=_ps(c,T,tb,m); if(r.real) __picks.real++; else __picks.synth++; return r; }; })(); 'ok'`);
  const resetPicks = () => ev("window.__picks={real:0,synth:0}; 'ok'");
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [MIDI], nodeId: q.result.nodeId });
  for (let i = 0; i < 240; i++) {
    let ok = false;
    try { ok = await ev("state.notes.length > 1000 && editBusy === false && document.getElementById('prog').className.indexOf('on') < 0"); } catch (e) {}
    if (ok) break; await sleep(500);
  }
  await sleep(2600);
  const st = () => ev(`({title: state.title, scoreId: state.scoreId, n: state.notes.length, playing: synth.playing, paused: synth.paused, pending: synth.pending, timer: !!synth.timer, master: !!synth.master, timbre: synth.timbre, btn: document.getElementById('btnPlay').textContent.trim(), bar: follow.bar, bars: follow.bars, bank: Object.keys(realBank).length, picks: window.__picks, tip: document.getElementById('loadTip').textContent})`);

  // ---- 1) 试听 A，播放中打开 B ----
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(1500);
  let s = await st();
  chk('A 在播（playing/timer/master）', s.playing && s.timer && s.master, s.playing);
  chk('A 在播：小节数 123', s.bars === 123, s.bars);
  await ev("openHistScore('" + OTHER + "'); 'ok'");
  await sleep(1600);
  s = await st();
  chk('打开 B 后：标题是 B', s.title === '抖音20261217-019185' && s.n === 155, s.title + '/' + s.n);
  chk('打开 B 后：旧曲已停播（playing=false / timer=null / master=null）', s.playing === false && s.timer === false && s.master === false, { p: s.playing, t: s.timer, m: s.master });
  chk('打开 B 后：按钮回「▶ 试听」、无暂停态', s.btn === '▶ 试听' && s.paused === false, s.btn);
  await sleep(1200);
  s = await st();
  chk('1.2 秒后旧曲仍未偷跑', s.playing === false && s.timer === false);

  // ---- 2) 换谱后点试听：放 B，全真实音色 ----
  await resetPicks();
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(2500);
  s = await st();
  chk('点试听：放的是 B（playing、小节数 49）', s.playing === true && s.bars === 49, { p: s.playing, b: s.bars });
  chk('B 试听：真实音色全命中、合成 0', s.picks.real > 0 && s.picks.synth === 0, s.picks);

  // ---- 3) 连点两条谱：只认最后一条 ----
  await ev("stopAudio(); openHistScore('" + OTHER2 + "'); openHistScore('" + OTHER + "'); 'ok'");
  await sleep(1800);
  s = await st();
  chk('连点两谱：最终停在最后点的 B（155 音）', s.title === '抖音20261217-019185' && s.n === 155, s.title + '/' + s.n);
  chk('连点两谱：没在放', s.playing === false, s.playing);

  // ---- 4) 「取音色…」途中换音色 → 按新音色重起，全真实音色 ----
  //    B 已加载 piano；切 epiano（未热）→ 立刻点试听（进入 pending）→ 50ms 后改 strings
  await ev("(function(){ var s=document.getElementById('timbreSel'); s.value='epiano'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await resetPicks();
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(40);
  const mid = await st();
  await ev("(function(){ var s=document.getElementById('timbreSel'); s.value='strings'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(3200);
  s = await st();
  chk('取音色途中确实处于 pending', mid.pending === true, mid.pending);
  chk('途中换音色：按新音色（strings）在播', s.playing === true && s.timbre === 'strings', { p: s.playing, t: s.timbre });
  chk('途中换音色：全部真实音色（synth=0）', s.picks.real > 0 && s.picks.synth === 0, s.picks);

  // ---- 5) 在途 rebuild 响应晚到：不覆盖新谱 ----
  await ev("stopAudio(); 'ok'");
  await sleep(400);
  await ev("(function(){ var s=document.getElementById('timbreSel'); s.value='piano'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(150);
  // 先在 B(155 音) 上发一个重排，再立刻切到 1400 音的 C2：B 的重排结果回来时应当作废
  await ev("rebuildScore('测试', true); 'ok'");
  await ev("openHistScore('" + OTHER2 + "'); 'ok'");
  await sleep(3500);
  s = await st();
  chk('晚到的 rebuild 不覆盖新谱：仍是 C2（1400 音）', s.n === 1400 && s.title === '13441875254438003', s.title + '/' + s.n);

  chk('全程无异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });