/* v0.24 复现：曲谱库换谱时试听的漏洞 + 真实音色被卡掉 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9337;
const TARGET = 'http://127.0.0.1:8000/';
const MIDI = process.argv[2] || 'D:\\Users\\江勇\\Downloads\\13442139630822675.mid';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v24_' + Date.now()),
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
  // 插桩 pickSample：统计真实/合成
  await ev(`(function(){ window.__picks = {real:0, synth:0, realMidis:{}, synthMidis:{}}; if(!window.__psWrap){ var _ps = window.pickSample; window.pickSample = function(c,T,tb,m){ var r=_ps(c,T,tb,m); if(r.real){__picks.real++; __picks.realMidis[m]=(__picks.realMidis[m]||0)+1;} else {__picks.synth++; __picks.synthMidis[m]=(__picks.synthMidis[m]||0)+1;} return r; }; window.__psWrap=1; } })(); 'ok'`);
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [MIDI], nodeId: q.result.nodeId });
  for (let i = 0; i < 240; i++) {
    let ok = false;
    try { ok = await ev("state.notes.length > 1000 && editBusy === false && document.getElementById('prog').className.indexOf('on') < 0"); } catch (e) {}
    if (ok) break; await sleep(500);
  }
  await sleep(2500);
  const st = () => ev(`({title: state.title, scoreId: state.scoreId, n: state.notes.length, playing: synth.playing, paused: synth.paused, pending: synth.pending, timer: !!synth.timer, master: !!synth.master, tip: document.getElementById('loadTip').textContent, btn: document.getElementById('btnPlay').textContent.trim(), bar: follow.bar, bars: follow.bars, bank: Object.keys(realBank).length, pend: Object.keys(realPending).length, off: JSON.stringify(realOff), picks: JSON.stringify(window.__picks), ct: +(audioCtx&&audioCtx.currentTime||0).toFixed(2), t0: +(synth.t0||0).toFixed(2), base: synth.base})`);
  console.log('A loaded      :', JSON.stringify(await st()));

  console.log('--- 1) 点试听 A ---');
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(1400);
  console.log('A playing     :', JSON.stringify(await st()));
  await sleep(1500);
  console.log('A playing +1.5:', JSON.stringify(await st()));

  console.log('--- 2) 播放中从曲谱库打开另一首 B ---');
  await ev("openHistScore('20261218-123020-ba20ba'); 'ok'");
  await sleep(2000);
  console.log('after open B  :', JSON.stringify(await st()));
  await sleep(1500);
  console.log('after open B+ :', JSON.stringify(await st()));

  console.log('--- 3) 点 btnPlay（用户以为在放 B 的试听）---');
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(800);
  console.log('after click 1 :', JSON.stringify(await st()));
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(800);
  console.log('after click 2 :', JSON.stringify(await st()));

  console.log('--- 4) 停止后重新试听 B ---');
  await ev("(function(){ var b=document.getElementById('btnStop'); if(!b.disabled) b.click(); else stopAudio(); })(); 'ok'");
  await sleep(500);
  console.log('after stop    :', JSON.stringify(await st()));
  await ev("window.__picks={real:0,synth:0,realMidis:{},synthMidis:{}}; document.getElementById('btnPlay').click(); 'ok'");
  for (let i = 0; i < 8; i++) { await sleep(500); console.log('B play +' + ((i+1)*0.5) + 's :', JSON.stringify(await st())); }
  console.log('exceptions:', exceptions.slice(0, 5));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });