/* v0.24 复现二：换音色 / 立即点试听时真实音色是否被卡成合成音 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9338;
const TARGET = 'http://127.0.0.1:8000/';
const MIDI = process.argv[2] || 'D:\\Users\\江勇\\Downloads\\13442139630822675.mid';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v24b_' + Date.now()),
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
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && state.notes && state.notes.length && document.getElementById('result').classList.contains('on'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  await ev(`(function(){ window.__picks = {real:0, synth:0}; if(!window.__psWrap){ var _ps = window.pickSample; window.pickSample = function(c,T,tb,m){ var r=_ps(c,T,tb,m); if(r.real) __picks.real++; else __picks.synth++; return r; }; window.__psWrap=1; } })(); 'ok'`);
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [MIDI], nodeId: q.result.nodeId });
  for (let i = 0; i < 240; i++) {
    let ok = false;
    try { ok = await ev("state.notes.length > 1000 && editBusy === false && document.getElementById('prog').className.indexOf('on') < 0"); } catch (e) {}
    if (ok) break; await sleep(500);
  }
  await sleep(2500);
  const reset = () => ev("window.__picks={real:0,synth:0}; 'ok'");
  const st = () => ev(`({timbre: synth.timbre, playing: synth.playing, paused: synth.paused, pending: synth.pending, tip: document.getElementById('loadTip').textContent, btn: document.getElementById('btnPlay').textContent.trim(), bank: Object.keys(realBank).length, pend: Object.keys(realPending).length, off: JSON.stringify(realOff), probe: JSON.stringify(Object.keys(realProbe)), picks: JSON.stringify(window.__picks)})`);

  console.log('0 loaded:', JSON.stringify(await st()));

  console.log('--- A) 未播放：切到 epiano 后立刻点试听 ---');
  await ev("(function(){ var s=document.getElementById('timbreSel'); s.value='epiano'; s.dispatchEvent(new Event('change',{bubbles:true})); document.getElementById('btnPlay').click(); })(); 'ok'");
  for (let i = 0; i < 8; i++) { await sleep(400); console.log('  +' + ((i+1)*0.4).toFixed(1) + 's', JSON.stringify(await st())); }

  console.log('--- B) 播放中切到 strings ---');
  await ev("(function(){ var s=document.getElementById('timbreSel'); s.value='strings'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(200); await reset();
  for (let i = 0; i < 8; i++) { await sleep(400); console.log('  +' + ((i+1)*0.4).toFixed(1) + 's', JSON.stringify(await st())); }

  console.log('--- C) 停止 → 切 guzheng → 立刻试听 ---');
  await ev("stopAudio(); (function(){ var s=document.getElementById('timbreSel'); s.value='guzheng'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(100); await reset();
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  for (let i = 0; i < 8; i++) { await sleep(400); console.log('  +' + ((i+1)*0.4).toFixed(1) + 's', JSON.stringify(await st())); }

  console.log('--- D) 停止 → 切 musicbox → 等 1.5s → 试听 ---');
  await ev("stopAudio(); (function(){ var s=document.getElementById('timbreSel'); s.value='musicbox'; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(1500); await reset();
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  for (let i = 0; i < 8; i++) { await sleep(400); console.log('  +' + ((i+1)*0.4).toFixed(1) + 's', JSON.stringify(await st())); }

  console.log('exceptions:', exceptions.slice(0, 5));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });