/* 用真实页面试听用户这份 MIDI：采样加载耗时、pending 时长、播放是否顺利起播、网络失败项。 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9336;
const TARGET = 'http://127.0.0.1:8000/';
const MIDI = process.argv[2] || 'D:\\Users\\江勇\\Downloads\\13442139630822675.mid';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_pd_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = []; const failed = []; const reqs = {};
  let send;
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push((x.exception && x.exception.description) || x.text || 'exc'); }
    if (d.method === 'Network.requestWillBeSent') reqs[d.params.requestId] = { url: d.params.request.url, t: Date.now() };
    if (d.method === 'Network.loadingFailed') { const r = reqs[d.params.requestId] || {}; failed.push((r.url || '?').slice(0, 120) + ' :: ' + d.params.errorText); }
  };
  send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text));
    return r.result.result.value;
  }
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable'); await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*api/sample*', '*jsdelivr.net*', '*githubusercontent.com*', '*github.io*', '*tonejs*'] });
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && state.notes && state.notes.length && document.getElementById('result').classList.contains('on'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [MIDI], nodeId: q.result.nodeId });
  for (let i = 0; i < 240; i++) {
    let ok = false;
    try { ok = await ev("state.notes.length > 1000 && editBusy === false && document.getElementById('prog').className.indexOf('on') < 0"); } catch (e) {}
    if (ok) break; await sleep(500);
  }
  await sleep(1200);
  console.log('before play:', JSON.stringify(await ev("({n: state.notes.length, realOn: REAL_ON, realKeys: Object.keys(realBank).length, ctx: audioCtx ? audioCtx.state : null, notesInTitle: state.title})")));
  const t0 = Date.now();
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  let startedAt = null;
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    const st = await ev("({playing:synth.playing,pending:synth.pending,tip:document.getElementById('loadTip').textContent,btn:document.getElementById('btnPlay').textContent.trim(),ctx:audioCtx?audioCtx.state:null,bank:Object.keys(realBank).length,pendN:Object.keys(realPending).length,off:JSON.stringify(realOff),ct:audioCtx?+audioCtx.currentTime.toFixed(2):0,t0:+(synth.t0||0).toFixed(2)})");
    if (st.playing && startedAt == null) { startedAt = Date.now() - t0; console.log('>>> PLAYING started after', startedAt, 'ms', JSON.stringify(st)); }
    if (i % 4 === 0 || (startedAt == null && i % 3 === 0)) console.log((Date.now() - t0) + 'ms', JSON.stringify(st));
    if (startedAt != null && Date.now() - t0 > startedAt + 2500) break;
  }
  console.log('failed net:', failed.slice(0, 12));
  console.log('exceptions:', exceptions.slice(0, 5));
  await ev("stopAudio(); 'ok'");
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });
