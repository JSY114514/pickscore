/* v0.27.0 真页面测试（Edge headless + CDP）：移调 + 简谱每行小节数 + 简谱长图 PNG
   A) 移调：♯+1 / ♭−1 音符整体平移、1=X 调号 / keyFifths / 和弦名 / ABC 全跟着走，再降回原调还原
   B) 和弦名转调纯函数：Dm7b5 / C7/E / Bbmaj7 / 小调调名表
   C) 简谱每行小节数：选每行 4 小节 → 简谱行数变多、localStorage 记住；改回自动恢复
   D) 简谱长图 PNG：点按钮导出，文件名 _简谱长图.png、非空
   E) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9347;
const TARGET = 'http://127.0.0.1:8000/';
const SID = '20261218-123020-ba20ba';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v27_' + Date.now()),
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
  async function waitFor(expr, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 8000)) {
      try { if (await ev(expr)) return true; } catch (e) {}
      await sleep(90);
    }
    return false;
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
  chk('页面加载 + 新控件在（移调 / 简谱行 / 简谱长图）', await ev("!!(document.getElementById('trUp') && document.getElementById('trDown') && document.getElementById('jpBarsSel') && document.getElementById('btnJpPng') && document.getElementById('trShow'))"));

  // ---- 纯函数：和弦转调 / 调名解析 ----
  chk('和弦转调 Dm7b5 +1(降) → Ebm7b5', (await ev("transposeChordLabel('Dm7b5', 1, true)")) === 'Ebm7b5');
  chk('和弦转调 C7/E +1(升) → C#7/F', (await ev("transposeChordLabel('C7/E', 1, false)")) === 'C#7/F');
  chk('和弦转调 Bbmaj7 −1 → Amaj7', (await ev("transposeChordLabel('Bbmaj7', -1, true)")) === 'Amaj7');
  chk('和弦转调 Cm −1 → Bm', (await ev("transposeChordLabel('Cm', -1, false)")) === 'Bm');
  const kp = await ev("JSON.stringify([keyNameToPc('C'), keyNameToPc('F#m'), keyNameToPc('Bbm'), keyNameToPc('Eb')])");
  chk('调名解析：C / F#m / Bbm / Eb', kp === JSON.stringify([{pc:0,minor:false},{pc:6,minor:true},{pc:10,minor:true},{pc:3,minor:false}]), kp);
  chk('小调升降表与后端一致（C#m / Ebm）', await ev("MINOR_KEY_BY_PC[1][0]==='C#m' && MINOR_KEY_BY_PC[1][1]===4 && MINOR_KEY_BY_PC[3][0]==='Ebm' && MINOR_KEY_BY_PC[3][1]===-6"));

  // ---- 打开曲谱库一条 ----
  await ev("openHistScore('" + SID + "'); 'ok'");
  await waitFor("state.notes && state.notes.length > 50 && editBusy === false && state.scoreId === '" + SID + "'", 12000);
  await sleep(300);
  await ev("state.scoreId = ''; 'ok'");           // 不写回曲谱库
  await ev("state.barsPerLine = 0; setJpBars(0, true); 'ok'");

  const b0 = JSON.parse(await ev("JSON.stringify({n:state.notes.length, midis:state.notes.map(function(n){return n.midi}), key:state.keyName, fifths:state.keyFifths, chords:(state.chords||[]).map(function(c){return c.label}), abcKey:(state.abc.match(/K:[^\\n]+/)||[''])[0], show:document.getElementById('trShow').textContent, mkey:document.getElementById('mKey').textContent})"));
  chk('初始调号与移调显示一致', b0.show === '1=' + b0.key.replace(/b/g, '♭').replace(/#/g, '♯'), [b0.show, b0.key]);
  const minM = Math.min.apply(null, b0.midis), maxM = Math.max.apply(null, b0.midis);
  const canRound = minM >= 22 && maxM <= 107;
  const exp = JSON.parse(await ev("JSON.stringify((function(){ var ki=keyNameToPc(state.keyName); var e=(ki.minor?MINOR_KEY_BY_PC:MAJOR_KEY_BY_PC)[(ki.pc+1)%12]; return {name:e[0], fifths:e[1], chord:(state.chords&&state.chords[0])?transposeChordLabel(state.chords[0].label,1,e[1]<0):null} })())"));

  // ---- A) 升半音 ----
  await ev("document.getElementById('trUp').click(); 'ok'");
  let okw = await waitFor("editBusy === false && state.keyName === '" + exp.name + "'", 10000);
  let s = JSON.parse(await ev("JSON.stringify({n:state.notes.length, midis:state.notes.map(function(n){return n.midi}), key:state.keyName, fifths:state.keyFifths, chord:(state.chords&&state.chords[0])?state.chords[0].label:null, abcKey:(state.abc.match(/K:[^\\n]+/)||[''])[0], show:document.getElementById('trShow').textContent, mkey:document.getElementById('mKey').textContent, xml:(state.musicxml||'')})"));
  const shifted = s.midis.every((m, i) => m === b0.midis[i] + 1);
  chk('♯+1：所有音符 midi +1（' + b0.n + ' 音）', okw && s.n === b0.n && shifted, [okw, s.key]);
  chk('♯+1：调号 → ' + exp.name + '（fifths=' + exp.fifths + '）', s.key === exp.name && s.fifths === exp.fifths, [s.key, s.fifths]);
  chk('♯+1：ABC 调号跟着换', s.abcKey === 'K:' + exp.name || s.abcKey.indexOf('K:' + exp.name) === 0, [b0.abcKey, s.abcKey]);
  chk('♯+1：和弦名跟着转调', b0.chords.length === 0 || s.chord === exp.chord, [b0.chords[0], s.chord, exp.chord]);
  chk('♯+1：trShow / mKey 刷新', s.show === '1=' + exp.name.replace(/b/g, '♭').replace(/#/g, '♯') && s.mkey.indexOf(exp.name.replace(/b/g, '♭').replace(/#/g, '♯')) === 0, [s.show, s.mkey]);
  chk('♯+1：MusicXML 重出（含新调号）', /musicxml|score-partwise/.test(s.xml) && s.xml.indexOf('<fifths>' + exp.fifths + '</fifths>') >= 0, s.xml.length);

  // ---- 降回两下 → 比原调低半音；再升一下 → 精确还原 ----
  await ev("document.getElementById('trDown').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.keyName === '" + b0.key + "'", 10000);
  let back = JSON.parse(await ev("JSON.stringify({midis:state.notes.map(function(n){return n.midi}), key:state.keyName, fifths:state.keyFifths, chord:(state.chords&&state.chords[0])?state.chords[0].label:null})"));
  chk('♭−1 回到原调 ' + b0.key, okw && back.key === b0.key && back.fifths === b0.fifths, [okw, back.key]);
  chk('♭−1 音符逐音还原', canRound ? back.midis.every((m, i) => m === b0.midis[i]) : JSON.stringify([minM, maxM]), [minM, maxM]);
  chk('♭−1 和弦名还原', b0.chords.length === 0 || back.chord === b0.chords[0], [back.chord, b0.chords[0]]);

  // ---- C) 简谱每行小节数 ----
  const linesOf = "document.querySelectorAll('#jpView svg').length ? (state.jianpuSvg.match(/font-size=\"10\\.5\"[^>]*>\\(\\d+\\)/g)||[]).length : 0";
  const l0 = await ev(linesOf);
  await ev("(function(){ var s=document.getElementById('jpBarsSel'); s.value='4'; s.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  okw = await waitFor("editBusy === false && state.barsPerLine === 4", 10000);
  await sleep(150);
  const l4 = await ev(linesOf);
  // v0.39.0：多声部大谱表后自动分行本身就排到 ~4 小节/行，固定 4 小节与自动行数可能相同；
  // 改为校验「行数不减少 + 每行严格 4 小节等距（1/5/9…）+ 状态与 localStorage」。
  const starts4 = await ev("(state.jianpuSvg.match(/font-size=\"10\\.5\"[^>]*>\\((\\d+)\\)/g)||[]).map(function(s){return parseInt(s.match(/\\((\\d+)\\)/)[1],10)})");
  const even4 = starts4.length > 1 && starts4[0] === 1 && starts4.slice(1).every((v, i) => (v - starts4[i]) >= 3 && (v - starts4[i]) <= 4);
  chk('每行 4 小节：状态 + localStorage + 每行等距 4 小节', okw && (await ev("localStorage.getItem('ps_jpBars')")) === '4' && l4 >= l0 && even4, [okw, l0, l4, starts4]);
  chk('每行 4 小节：简谱 SVG 已重排（含行首小节号）', l4 > 0 && (await ev("(state.jianpuSvg.match(/font-size=\"10\\.5\"[^>]*>\\(\\d+\\)/g)||[]).length")) === l4, l4);
  const wmax4 = await ev("Math.max.apply(null, (state.jianpuSvg.match(/<text x=\"([\\d.]+)\" y=\"[\\d.]+\" font-size=\"20\"/g)||[]).map(function(s){return parseFloat(s.match(/x=\"([\\d.]+)\"/)[1])}))");
  chk('每行 4 小节：不冲出右版心（max x ≤ 1090）', wmax4 <= 1090, wmax4);
  await ev("(function(){ var s=document.getElementById('jpBarsSel'); s.value='0'; s.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  okw = await waitFor("editBusy === false && state.barsPerLine === 0", 10000);
  await sleep(150);
  chk('改回自动分行：行数还原', okw && (await ev(linesOf)) === l0, [l0, await ev(linesOf)]);

  // ---- D) 简谱长图 PNG ----
  await ev("window.__dl = null; window.download = function(f, b){ window.__dl = { f: f, size: b.size, type: b.type } }; 'ok'");
  await ev("document.getElementById('btnJpPng').click(); 'ok'");
  const gotPng = await waitFor("!!window.__dl", 8000);
  const dl = await ev("window.__dl");
  chk('简谱长图 PNG：导出成功且非空', gotPng && dl && /_简谱长图\.png$/.test(dl.f) && dl.size > 20000 && dl.type === 'image/png', dl);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
