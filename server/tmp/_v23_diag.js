/* 把用户上传的 MIDI 真正走一遍页面导入（fileInput → finish → /api/rebuild），
   采集量化结果、谱面产物与截图，用于定位「谱错好多 / 试听不行」。
   用法：node _v23_diag.js <midi路径> [输出前缀] */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9334;
const TARGET = 'http://127.0.0.1:8000/';
const MIDI = process.argv[2] || 'D:\\Users\\江勇\\Downloads\\13442139630822675.mid';
const PREFIX = process.argv[3] || '_v23';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1100', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_diag_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  if (!ver) throw new Error('Edge CDP 没起来');
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = []; const consoleErrs = []; const dialogs = [];
  let send;
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push((x.exception && x.exception.description) || x.text || 'exc'); }
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') consoleErrs.push((d.params.args || []).map(a => a.value || a.description || '').join(' '));
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'warning') consoleErrs.push('[warn] ' + (d.params.args || []).map(a => a.value || a.description || '').join(' '));
    if (d.method === 'Page.javascriptDialogOpening') { dialogs.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: false }); }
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
  console.log('page ready');
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [MIDI], nodeId: q.result.nodeId });
  console.log('file set, waiting import…');
  let ready = false;
  for (let i = 0; i < 240; i++) {
    try { ready = await ev("state.notes.length > 1000 && editBusy === false && document.getElementById('prog').className.indexOf('on') < 0"); } catch (e) { await sleep(300); continue; }
    if (ready) break; await sleep(500);
  }
  await sleep(4000);
  console.log('import done?', ready, 'exceptions', exceptions.slice(0, 3), 'dialogs', dialogs.slice(0, 3));

  const diag = await ev(`(function(){
    var ns = state.notes || [];
    var hist = {}, mh = {}, on = {};
    ns.forEach(function(n){ hist[n.dur] = (hist[n.dur]||0)+1; mh[n.midi] = (mh[n.midi]||0)+1; on[n.start] = (on[n.start]||0)+1; });
    var poly = 0, mx = 0, cur = 0;
    var onsets = Object.keys(on).length;
    var bars = state.abcMap ? state.abcMap.bars : (function(){ var tm = makeTimeMap(state.bpm, state.timeSig, state.tempos, 1, state.gridTimes); var m = 1; ns.forEach(function(n){ var b = Math.ceil((n.start + n.dur) / tm.barLen); if (b > m) m = b; }); return m; })();
    var metasH = {}; ns.forEach(function(n){ metasH[n.hand || 0] = (metasH[n.hand||0]||0)+1; });
    var longIdx = [], gapTie = 0;
    var sorted = ns.slice().sort(function(a,b){ return a.start - b.start || a.midi - b.midi });
    for (var i = 0; i + 1 < sorted.length; i++) if (sorted[i].start === sorted[i+1].start && sorted[i].midi === sorted[i+1].midi) gapTie++;
    var minM = 1e9, maxM = -1; ns.forEach(function(n){ if (n.midi<minM) minM=n.midi; if (n.midi>maxM) maxM=n.midi; });
    return {
      title: state.title, n: ns.length, bpm: state.bpm, timeSig: state.timeSig, gsub: gsub(), gridSubdiv: state.gridSubdiv,
      keyName: state.keyName, keyFifths: state.keyFifths,
      bars: bars, abcLen: (state.abc||'').length, abcHead: (state.abc||'').split('\\n').slice(0, 12).join(' | '),
      hasMusicXml: !!state.musicxml, musicXmlLen: (state.musicxml||'').length, jianpuSvgLen: (state.jianpuSvg||'').length,
      xLen: state.abcMap ? (state.abcMap.x||[]).length : null, yLen: state.abcMap ? (state.abcMap.y||[]).length : null,
      durHist: hist, handHist: metasH, minMidi: minM, maxMidi: maxM, onsets: onsets, dupSameStartMidi: gapTie,
      tempos: state.tempos, gridTimesLen: (state.gridTimes||[]).length, pedals: (state.pedals||[]).length, chords: (state.chords||[]).length
    };
  })()`);
  console.log(JSON.stringify(diag, null, 1));
  console.log('exceptionTypes', JSON.stringify(exceptions.slice(0, 6)));
  console.log('consoleErrs', JSON.stringify(consoleErrs.slice(0, 10)));

  // 截图：五线谱视图、简谱视图
  async function shot(name) {
    const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(__dirname, name), Buffer.from(s.result.data, 'base64'));
  }
  try { await shot(PREFIX + '_staff.png'); } catch (e) { console.log('shot err', e.message); }
  try { await ev("document.querySelectorAll('#viewSeg button').forEach(function(b){ if (b.dataset.view === 'jianpu') b.click() }); 'ok'"); await sleep(800); await shot(PREFIX + '_jianpu.png'); } catch (e) { console.log('shot2 err', e.message); }
  try { await ev("document.querySelectorAll('#viewSeg button').forEach(function(b){ if (b.dataset.view === 'staff') b.click() }); 'ok'"); } catch (e) {}

  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });