/* v0.34.2 真页面测试（Edge headless + CDP）：曲谱库搜索 + 日期筛选
   1) 控件存在：搜索框、清空按钮、起止日期、快捷日期（今天/近7天/近30天/清空筛选）、计数
   2) 按曲名搜索：过滤后每一行标题都含关键词，计数显示「匹配 X / 共 Y 首」
   3) 空格多关键词 AND；无结果有提示；点 × / Esc 清空恢复
   4) 日期筛选：今天 / 指定区间 / 未来日期无结果 / 清空筛选恢复；快捷按钮高亮
   5) 搜索 + 日期组合筛选
   6) 搜索忽略大小写
   7) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9365;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v34sr_' + Date.now()),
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
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof histFiltered === 'function')", 40000, 200);

  // 切到曲谱库 tab
  await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
  const rowsOk = await waitFor("document.querySelectorAll('#histList .hist-row').length >= 1 && _histCache.length >= 1 && _histLoading === false", 8000);
  await sleep(120);
  const total = await ev("_histCache.length");

  // ============ 1. 控件 ============
  const ctl = await ev("(function(){ return { s:!!document.getElementById('histSearch'), x:!!document.getElementById('histSearchClear'), f:!!document.getElementById('histFrom'), t:!!document.getElementById('histTo'), chips:[].map.call(document.querySelectorAll('.hist-chip'), function(b){return b.textContent}), cnt:document.getElementById('histCount').textContent } })()");
  chk('搜索框 / 清空按钮 / 起止日期 / 快捷日期 / 计数 都在', rowsOk && ctl.s && ctl.x && ctl.f && ctl.t && ctl.chips.length === 4 && ctl.cnt.indexOf('共 ' + total + ' 首') >= 0, ctl);
  const rowsAll = await ev("document.querySelectorAll('#histList .hist-row').length");
  chk('未筛选时列出全部 ' + total + ' 条', rowsAll === total);

  // ============ 2. 按曲名搜索 ============
  const firstTitle = await ev("_histCache[0].title");
  const kw = firstTitle.slice(0, 2);
  await ev("(function(){ var i=document.getElementById('histSearch'); i.value=" + JSON.stringify(kw) + "; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok' })()");
  await sleep(80);
  const s2 = await ev("(function(){ var ts=[].map.call(document.querySelectorAll('#histList .hist-row .hr-title'), function(e){return e.textContent}); return { n:ts.length, ts:ts, cnt:document.getElementById('histCount').textContent, xShown:!document.getElementById('histSearchClear').hidden } })()");
  const expect2 = await ev("_histCache.filter(function(it){return String(it.title||'未命名').indexOf(" + JSON.stringify(kw) + ")>=0}).length");
  chk('按曲名搜索：行数=' + expect2 + '，每行标题都含关键词，计数=匹配 ' + expect2 + ' / 共 ' + total + ' 首',
    s2.n === expect2 && s2.ts.every(t => t.indexOf(kw) >= 0) && s2.cnt === ('匹配 ' + expect2 + ' / 共 ' + total + ' 首') && s2.xShown, { n: s2.n, cnt: s2.cnt });

  // ============ 3. 多关键词 AND / 无结果 / 清空 ============
  const kw2 = firstTitle.slice(-2);
  await ev("(function(){ var i=document.getElementById('histSearch'); i.value=" + JSON.stringify(kw + ' ' + kw2) + "; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok' })()");
  await sleep(60);
  const s3 = await ev("(function(){ var ts=[].map.call(document.querySelectorAll('#histList .hist-row .hr-title'), function(e){return e.textContent}); return { n:ts.length, ok:ts.every(function(t){return t.indexOf(" + JSON.stringify(kw) + ")>=0 && t.indexOf(" + JSON.stringify(kw2) + ")>=0}) } })()");
  const expect3 = await ev("_histCache.filter(function(it){var t=String(it.title||'未命名');return t.indexOf(" + JSON.stringify(kw) + ")>=0 && t.indexOf(" + JSON.stringify(kw2) + ")>=0}).length");
  chk('空格多关键词要求同时包含（AND）', s3.n === expect3 && s3.ok, s3);
  await ev("(function(){ var i=document.getElementById('histSearch'); i.value='绝不可能存在的曲名ZZZZ'; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok' })()");
  await sleep(60);
  const s4 = await ev("(function(){ var b=document.getElementById('histList'); return { rows:document.querySelectorAll('#histList .hist-row').length, empty:(b.querySelector('.hist-empty')||{}).textContent||'', cnt:document.getElementById('histCount').textContent } })()");
  chk('无结果：显示空提示、计数=匹配 0 / 共 ' + total + ' 首', s4.rows === 0 && s4.empty.indexOf('没有匹配') >= 0 && s4.cnt === ('匹配 0 / 共 ' + total + ' 首'), s4);
  await ev("document.getElementById('histSearchClear').click(); 'ok'");
  await sleep(80);
  const s5 = await ev("(function(){ return { rows:document.querySelectorAll('#histList .hist-row').length, xHid:document.getElementById('histSearchClear').hidden, v:document.getElementById('histSearch').value, cnt:document.getElementById('histCount').textContent } })()");
  chk('点 × 清空搜索：恢复全部行、按钮隐藏、计数回到共 ' + total + ' 首', s5.rows === total && s5.xHid && s5.v === '' && s5.cnt === ('共 ' + total + ' 首'), s5);

  // ============ 4. 日期筛选 ============
  const dayNow = await ev("_histTodayKey()");
  const expectToday = await ev("_histCache.filter(function(it){return _histDayKey(it.updatedAt||it.createdAt)===" + JSON.stringify(dayNow) + "}).length");
  await ev("(function(){ document.querySelector('.hist-chip[data-range=\"today\"]').click(); return 'ok' })()");
  await sleep(80);
  const s6 = await ev("(function(){ return { rows:document.querySelectorAll('#histList .hist-row').length, f:document.getElementById('histFrom').value, t:document.getElementById('histTo').value, on:document.querySelector('.hist-chip[data-range=\"today\"]').classList.contains('on'), cnt:document.getElementById('histCount').textContent } })()");
  chk('快捷按钮「今天」：日期框填今天、只留今天 ' + expectToday + ' 条、按钮高亮', s6.rows === expectToday && s6.f === dayNow && s6.t === dayNow && s6.on && s6.cnt === ('匹配 ' + expectToday + ' / 共 ' + total + ' 首'), s6);

  await ev("(function(){ var f=document.getElementById('histFrom'); f.value='2099-01-01'; f.dispatchEvent(new Event('change',{bubbles:true})); var t=document.getElementById('histTo'); t.value='2099-12-31'; t.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  await sleep(80);
  const s7 = await ev("(function(){ return { rows:document.querySelectorAll('#histList .hist-row').length, empty:(document.querySelector('#histList .hist-empty')||{}).textContent||'', on:document.querySelector('.hist-chip[data-range=\"today\"]').classList.contains('on') } })()");
  chk('未来日期筛选：无结果、空提示、快捷按钮取消高亮', s7.rows === 0 && s7.empty.indexOf('没有匹配') >= 0 && !s7.on, s7);

  // 起止日期颠倒：给明确提示而不是笼统的「没有匹配」
  await ev("(function(){ var f=document.getElementById('histFrom'); f.value='2099-01-02'; f.dispatchEvent(new Event('change',{bubbles:true})); var t=document.getElementById('histTo'); t.value='2099-01-01'; t.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  await sleep(80);
  const s7b = await ev("(function(){ return { rows:document.querySelectorAll('#histList .hist-row').length, empty:(document.querySelector('#histList .hist-empty')||{}).textContent||'' } })()");
  chk('起止日期颠倒：提示「起始日期晚于结束日期」', s7b.rows === 0 && s7b.empty.indexOf('起始日期晚于结束日期') >= 0, s7b);

  // 指定区间（近7天）
  const expect7 = await ev("(function(){ var f=_histShiftKey(6), t=_histTodayKey(); return _histCache.filter(function(it){ var k=_histDayKey(it.updatedAt||it.createdAt); return k>=f && k<=t }).length })()");
  await ev("document.querySelector('.hist-chip[data-range=\"7\"]').click(); 'ok'");
  await sleep(80);
  const s8 = await ev("(function(){ var f=document.getElementById('histFrom').value, t=document.getElementById('histTo').value; return { rows:document.querySelectorAll('#histList .hist-row').length, f:f, t:t, on:document.querySelector('.hist-chip[data-range=\"7\"]').classList.contains('on') } })()");
  chk('快捷按钮「近 7 天」：' + expect7 + ' 条，起止日期正确且高亮', s8.rows === expect7 && s8.f === (await ev("_histShiftKey(6)")) && s8.t === dayNow && s8.on, s8);

  // 清空筛选
  await ev("document.getElementById('histFilterClear').click(); 'ok'");
  await sleep(80);
  const s9 = await ev("(function(){ return { rows:document.querySelectorAll('#histList .hist-row').length, f:document.getElementById('histFrom').value, t:document.getElementById('histTo').value, cnt:document.getElementById('histCount').textContent } })()");
  chk('点「清空筛选」：日期清空、恢复全部 ' + total + ' 条', s9.rows === total && s9.f === '' && s9.t === '' && s9.cnt === ('共 ' + total + ' 首'), s9);

  // ============ 5. 搜索 + 日期组合 ============
  const comboExp = await ev("(function(){ var f=_histShiftKey(6), t=_histTodayKey(); return _histCache.filter(function(it){ var k=_histDayKey(it.updatedAt||it.createdAt); return k>=f && k<=t && String(it.title||'未命名').indexOf(" + JSON.stringify(kw) + ")>=0 }).length })()");
  await ev("(function(){ document.querySelector('.hist-chip[data-range=\"7\"]').click(); var i=document.getElementById('histSearch'); i.value=" + JSON.stringify(kw) + "; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok' })()");
  await sleep(80);
  const s10 = await ev("(function(){ var ts=[].map.call(document.querySelectorAll('#histList .hist-row .hr-title'), function(e){return e.textContent}); return { n:ts.length, ok:ts.every(function(t){return t.indexOf(" + JSON.stringify(kw) + ")>=0}), cnt:document.getElementById('histCount').textContent } })()");
  chk('搜索 + 近 7 天组合：' + comboExp + ' 条', s10.n === comboExp && s10.ok && s10.cnt === ('匹配 ' + comboExp + ' / 共 ' + total + ' 首'), s10);

  // Esc 清空搜索（保留日期）
  await ev("(function(){ var i=document.getElementById('histSearch'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{ key:'Escape', bubbles:true })); return 'ok' })()");
  await sleep(60);
  chk('搜索框按 Esc 清空搜索（日期筛选保留）', await ev("document.getElementById('histSearch').value==='' && document.getElementById('histFrom').value!=='' && document.querySelectorAll('#histList .hist-row').length===" + expect7));
  await ev("document.getElementById('histFilterClear').click(); 'ok'");
  await sleep(60);

  // ============ 6. 忽略大小写（临时插入一条，测完还原） ============
  await ev("(function(){ window._hOld = _histCache; _histCache = _histCache.concat([{ id:'__tmp_case__', title:'MoonLight Sonata 月光奏鸣曲', noteCount:1, updatedAt: Date.now()/1000 }]); drawHist(); var i=document.getElementById('histSearch'); i.value='moonlight SONATA'; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok' })()");
  await sleep(80);
  const s11 = await ev("(function(){ var ts=[].map.call(document.querySelectorAll('#histList .hist-row .hr-title'), function(e){return e.textContent}); return { n:ts.length, t:ts[0]||'' } })()");
  chk('搜索忽略大小写（moonlight SONATA 命中 MoonLight Sonata）', s11.n === 1 && s11.t.indexOf('MoonLight') === 0, s11);
  await ev("(function(){ var i=document.getElementById('histSearch'); i.value=''; _histCache = window._hOld; delete window._hOld; drawHist(); return 'ok' })()");
  await sleep(60);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  ws.close(); proc.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：' + e.stack); process.exit(2); });