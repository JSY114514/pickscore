/* v0.34.0 真页面测试（Edge headless + CDP）：曲谱库改名
   1) 曲谱库每行有「改名」按钮；点开变行内输入框（自动聚焦）
   2) 输入新名回车：行标题立刻变新名、后端 /api/scores 也改了、updatedAt/顺序不变
   3) Esc 取消：标题不变、后端不变
   4) 打开该谱后改名：页面 resTitle 与 state.title 同步（导出 / 打印用新名）
   5) 空名回车：不保存（保持原名），不报错
   6) 最后改回原名，不污染用户曲谱库；全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9363;
const TARGET = 'http://127.0.0.1:8000/';
const API = 'http://127.0.0.1:8000';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v34ren_' + Date.now()),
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
  async function waitFor(expr, ms, iv) {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 8000)) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(iv || 80); }
    return false;
  }
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };

  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: TARGET });
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof startRenameHist === 'function')", 40000, 200);
  // 记下后端第 0 条（页面列表同序）
  const list0 = await (await fetch(API + '/api/scores')).json();
  const target = list0.items[0];
  const orig = target.title, id = target.id, origUpd = target.updatedAt;

  // 切到曲谱库 tab
  await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
  const rowsOk = await waitFor("document.querySelectorAll('#histList .hist-row').length >= 1 && _histCache.length >= 1 && _histLoading === false", 8000);
  await sleep(120);
  const r0 = await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; var bs=[].map.call(r.querySelectorAll('.hr-act .hb'), function(b){ return b.textContent }); return { title: r.querySelector('.hr-title').textContent, btns: bs } })()");
  chk('曲谱库每行有「改名」按钮（打开 / 改名 / 分享 / 删除）', rowsOk && r0.btns.indexOf('改名') >= 0 && r0.btns.indexOf('分享') >= 0 && r0.btns.length === 4, r0);
  chk('第 0 条标题与后端一致', r0.title.indexOf(orig) === 0, { ui: r0.title, api: orig });

  // ============ 1. 点改名 → 行内输入框 ============
  await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; var b=[].filter.call(r.querySelectorAll('.hr-act .hb'), function(x){ return x.textContent==='改名' })[0]; b.click(); return 'ok' })()");
  await sleep(150);
  const s1 = await ev("(function(){ var inp=document.querySelector('#histList .hist-row .hr-rename'); return inp ? { val: inp.value, focused: document.activeElement === inp } : null })()");
  chk('点「改名」出现行内输入框，预填原名并自动聚焦', !!s1 && s1.val === (orig === '未命名' ? '' : orig) && s1.focused, s1);

  // ============ 2. Esc 取消 ============
  await ev("(function(){ var inp=document.querySelector('#histList .hr-rename'); inp.value='不该保存的名字'; inp.dispatchEvent(new KeyboardEvent('keydown',{ key:'Escape', bubbles:true })); return 'ok' })()");
  await sleep(200);
  const s2 = await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; return { title: r.querySelector('.hr-title').textContent, hasInp: !!r.querySelector('.hr-rename') } })()");
  const api2 = (await (await fetch(API + '/api/scores/' + encodeURIComponent(id))).json()).title;
  chk('Esc 取消：输入框收起、标题不变、后端不变', !s2.hasInp && s2.title.indexOf(orig) === 0 && api2 === orig, { ui: s2.title, api: api2 });

  // ============ 3. 输入新名回车保存 ============
  const newName = '改名测试曲·' + Date.now().toString().slice(-4);
  await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; var b=[].filter.call(r.querySelectorAll('.hr-act .hb'), function(x){ return x.textContent==='改名' })[0]; b.click(); return 'ok' })()");
  await sleep(120);
  await ev("(function(){ var inp=document.querySelector('#histList .hr-rename'); inp.value=" + JSON.stringify(newName) + "; inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter', bubbles:true })); return 'ok' })()");
  const saved = await waitFor("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; return !r.querySelector('.hr-rename') && r.querySelector('.hr-title').textContent.indexOf(" + JSON.stringify(newName) + ") === 0 })()", 5000, 80);
  const api3 = await (await fetch(API + '/api/scores/' + encodeURIComponent(id))).json();
  const list3 = await (await fetch(API + '/api/scores')).json();
  const meta3 = list3.items.filter(x => x.id === id)[0];
  chk('回车保存：行标题立刻变新名，后端 blob.title / result.title 同步', saved && api3.title === newName && api3.result.title === newName, { ui: saved, blob: api3.title, res: api3.result.title });
  chk('改名不动 updatedAt（列表顺序不跳）', meta3 && meta3.updatedAt === origUpd && list3.items[0].id === id, { before: origUpd, after: meta3 && meta3.updatedAt });
  const tline = ((api3.result.abc || '').match(/^T:.*$/m) || [''])[0];
  chk('改名同步谱面标题：ABC 的 T 行 / 简谱 SVG / MusicXML 都是新名',
      tline === 'T:' + newName && (api3.result.jianpuSvg || '').indexOf(newName) >= 0 &&
      (!api3.result.musicxml || api3.result.musicxml.indexOf(newName) >= 0),
      { tline: tline, jianpu: (api3.result.jianpuSvg || '').indexOf(newName) >= 0, xml: api3.result.musicxml ? api3.result.musicxml.indexOf(newName) >= 0 : 'n/a' });

  // ============ 4. 空名回车：不保存 ============
  await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; var b=[].filter.call(r.querySelectorAll('.hr-act .hb'), function(x){ return x.textContent==='改名' })[0]; b.click(); return 'ok' })()");
  await sleep(120);
  await ev("(function(){ var inp=document.querySelector('#histList .hr-rename'); inp.value='   '; inp.dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter', bubbles:true })); return 'ok' })()");
  await sleep(250);
  const s4 = await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; return { title: r.querySelector('.hr-title').textContent, hasInp: !!r.querySelector('.hr-rename') } })()");
  const api4 = (await (await fetch(API + '/api/scores/' + encodeURIComponent(id))).json()).title;
  chk('空名回车不保存：保持旧名、不报错', !s4.hasInp && s4.title.indexOf(newName) === 0 && api4 === newName, s4);

  // ============ 5. 打开该谱后改名 → 页面标题同步 ============
  await ev("(function(){ openHistScore(" + JSON.stringify(id) + "); return 'ok' })()");
  const opened = await waitFor("state.scoreId === " + JSON.stringify(id) + " && document.getElementById('resTitle').textContent === " + JSON.stringify(newName), 10000, 100);
  await sleep(250);
  await waitFor("(function(){ var sv=document.querySelector('#staffView svg'); return !!(sv && sv.textContent.indexOf(" + JSON.stringify(newName) + ") >= 0) })()", 6000, 100);
  const headOk = await ev("(function(){ var sv=document.querySelector('#staffView svg'); return { abcT: (state.abc.match(/^T:.*$/m)||[''])[0], svgHas: sv ? sv.textContent.indexOf(" + JSON.stringify(newName) + ") >= 0 : false } })()");
  chk('打开改过名的谱：五线谱谱头印的是新曲名', opened && headOk.abcT === 'T:' + newName && headOk.svgHas, headOk);
  const newName2 = newName + 'B';
  await waitFor("_histLoading === false && document.querySelectorAll('#histList .hist-row').length >= 1", 5000, 80);
  await sleep(120);
  await ev("(function(){ var r=document.querySelectorAll('#histList .hist-row')[0]; var b=[].filter.call(r.querySelectorAll('.hr-act .hb'), function(x){ return x.textContent==='改名' })[0]; b.click(); return 'ok' })()");
  await sleep(120);
  await ev("(function(){ var inp=document.querySelector('#histList .hr-rename'); inp.value=" + JSON.stringify(newName2) + "; inp.dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter', bubbles:true })); return 'ok' })()");
  const synced = await waitFor("document.getElementById('resTitle').textContent === " + JSON.stringify(newName2) + " && state.title === " + JSON.stringify(newName2), 5000, 80);
  chk('打开状态下改名：页面标题 resTitle 与 state.title 一起同步', opened && synced, { opened: opened, resTitle: await ev("document.getElementById('resTitle').textContent"), stateTitle: await ev("state.title") });

  // ============ 6. 改回原名（不污染曲谱库） ============
  const rd = await fetch(API + '/api/scores/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: orig }) });
  const back = await rd.json();
  chk('测试结束改回原名', back.ok === true && back.title === orig, back.title);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== v0.34.0 曲谱库改名 ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();