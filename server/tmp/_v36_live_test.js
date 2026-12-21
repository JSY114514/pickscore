/* v0.36.0 真页面测试（Edge headless + CDP）：简谱直接点谱改音
   1) 简谱数字带 data-n，数量/下标与 notes 对齐
   2) 点简谱数字 → 选中那个音、弹出改谱面板、数字标蓝
   3) ↑ 升半音 / Shift+↑ 升八度 / 数字键改时值 / Delete 删音 / Esc 收起
   4) 同刻和弦整列选中；Shift+点另一处 = 多选批量
   5) 重排后选中高亮仍跟着同一个音；撤销回到原谱（曲谱库文件不残留改动）
   6) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9369;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v36_' + Date.now()),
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
    while (Date.now() - t0 < (ms || 8000)) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(iv || 100); }
    return false;
  }
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };

  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: TARGET });
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof jpSelect === 'function' && typeof bindEditKeys === 'function')", 40000, 200);

  const verTxt = await ev("(document.getElementById('verTag')||{}).textContent||''");
  chk('页面版本 v0.36.0+', /0\.(3[6-9])\.\d+/.test(verTxt), verTxt);

  // 打开曲谱库第一条
  await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
  await waitFor("_histLoading === false && _histCache.length >= 1 && document.querySelectorAll('#histList .hist-row').length >= 1", 8000);
  await sleep(150);
  const firstId = await ev("_histCache[0].id");
  await ev("document.querySelector('#histList .hist-row .hr-main').click(); 'ok'");
  const opened = await waitFor("state.scoreId === " + JSON.stringify(firstId) + " && state.notes && state.notes.length > 0 && editBusy === false && document.getElementById('result').classList.contains('on')", 15000);
  chk('打开曲谱库第一条成功', opened, await ev("({sid:state.scoreId, notes:(state.notes||[]).length})"));
  // 切简谱
  await ev("(function(){ var b=document.querySelector('#viewSeg button[data-view=\"jianpu\"]'); if(b) b.click(); return 'ok' })()");
  await waitFor("document.querySelectorAll('#jpView svg text[data-n]').length > 0", 10000, 150);

  // ---------- 1. data-n 与 notes 对齐 ----------
  const align = await ev("(function(){ var ns=[].map.call(document.querySelectorAll('#jpView svg text[data-n]'), function(t){ return +t.getAttribute('data-n') }); var st=state.notes.map(function(n){return n.start}); var ok=ns.every(function(i){return i>=0&&i<state.notes.length}); var u={}; ns.forEach(function(i){u[i]=1}); return { cnt:ns.length, uniq:Object.keys(u).length, notes:state.notes.length, inRange:ok, dnm:(state.jianpuSvg||'').indexOf('data-n=')>=0, all:ns.slice(0,6) } })()");
  chk('简谱数字带 data-n：不重复、不越界、数量与当前谱面一致', align.dnm && align.inRange && align.cnt === align.uniq && align.cnt > 0 && align.cnt <= align.notes, align);

  // 记录原始音符
  await ev("window.__orig = JSON.stringify(state.notes.map(function(n){return [n.start,n.dur,n.midi]}).sort(function(a,b){return (a[0]-b[0])||(a[2]-b[2])})); 'ok'");

  // 找一个适中的音（midi 40..84）来改
  const pick = await ev("(function(){ var best=-1; for (var i=0;i<state.notes.length;i++){ var m=state.notes[i].midi; if (m>=40 && m<=84){ best=i; break } } return { i:best, midi:best>=0?state.notes[best].midi:0, cnt:state.notes.length } })()");
  chk('找到可编辑的音（midi 40–84）', pick.i >= 0, pick);
  const k = pick.i;

  // ---------- 2. 点简谱数字 → 选中 + 面板 + 标蓝 ----------
  const clickRes = await ev("(function(){ var el=document.querySelector('#jpView svg text[data-n=\"" + k + "\"]'); if(!el) return 'no-el'; var r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2})); return 'ok' })()");
  const panelOn = await waitFor("document.getElementById('noteEdit') && document.getElementById('noteEdit').style.display === 'block' && !!editSel", 3000, 80);
  const selInfo = await ev("({ idxs:(editSel&&editSel.idxs||[]).slice(), cur:editCur, pitch:(document.getElementById('nePitch')||{}).textContent||'', where:(document.getElementById('neWhere')||{}).textContent||'', selDom:document.querySelectorAll('#jpView svg text.jp-sel').length, exp:noteName(state.notes[" + k + "].midi) })");
  chk('点简谱数字：弹出改谱面板、选中该音、显示音名与小节', clickRes === 'ok' && panelOn && selInfo.idxs.indexOf(k) >= 0 && selInfo.pitch === selInfo.exp && /第\s*\d+\s*小节/.test(selInfo.where), selInfo);
  chk('简谱选中音高亮（.jp-sel 与选中数一致）', selInfo.selDom === selInfo.idxs.length && selInfo.selDom >= 1, { dom: selInfo.selDom, sel: selInfo.idxs.length });

  // ---------- 3. 快捷键改音 ----------
  // ↑ 半音
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true})); 'ok'");
  let ok1 = await waitFor("editBusy === false && state.notes[" + k + "].midi === " + (pick.midi + 1), 12000, 120);
  const afterUp = await ev("({ midi:state.notes[" + k + "].midi, selDom:document.querySelectorAll('#jpView svg text.jp-sel').length, sel:editSel?(editSel.idxs||[]).length:0, svgHas:!!document.querySelector('#jpView svg text[data-n=\"" + k + "\"]') })");
  chk('↑ 升半音并自动重排', ok1 && afterUp.midi === pick.midi + 1, afterUp);
  chk('重排后简谱高亮跟着同一个音（下标不漂）', afterUp.selDom >= 1 && afterUp.selDom === afterUp.sel && afterUp.svgHas, afterUp);

  // Shift+↑ 八度
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',shiftKey:true,bubbles:true})); 'ok'");
  let ok2 = await waitFor("editBusy === false && state.notes[" + k + "].midi === " + (pick.midi + 13), 12000, 120);
  chk('Shift+↑ 升八度', ok2, await ev("state.notes[" + k + "].midi"));
  // ↓ 半音
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})); 'ok'");
  let ok3 = await waitFor("editBusy === false && state.notes[" + k + "].midi === " + (pick.midi + 12), 12000, 120);
  chk('↓ 降半音', ok3, await ev("state.notes[" + k + "].midi"));

  // 数字键 5 = 十六分（DUR_FACTORS[4] = 0.25）
  const g0 = await ev("gsub()");
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'5',bubbles:true})); 'ok'");
  let ok4 = await waitFor("editBusy === false && state.notes[" + k + "].dur === " + Math.round(g0 * 0.25), 12000, 120);
  chk('按 5 改十六分时值', ok4, { dur: await ev("state.notes[" + k + "].dur"), g: g0 });

  // ---------- 4. 同刻整列选中 + Shift 多选 ----------
  const multiInfo = await ev("(function(){ var st=state.notes.map(function(n){return n.start}); var g=-1; for (var i=0;i<st.length;i++){ var c=st.filter(function(x){return x===st[i]}).length; if(c>1){ g=st[i]; break } } if(g<0) return {g:-1}; var idxs=[]; st.forEach(function(s,i){ if(s===g) idxs.push(i) }); var el=document.querySelector('#jpView svg text[data-n=\"'+idxs[0]+'\"]'); if(!el) return {g:g, noEl:idxs[0]}; el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:5,clientY:5})); return { g:g, want:idxs.length, got:editSel?(editSel.idxs||[]).length:0, dom:document.querySelectorAll('#jpView svg text.jp-sel').length } })()");
  chk('点同刻和弦：整列一起选中', multiInfo.g >= 0 && multiInfo.want > 1 && multiInfo.got === multiInfo.want && multiInfo.dom === multiInfo.want, multiInfo);

  // Shift+点另一处（不同 start）→ 多选
  const multi2 = await ev("(function(){ if(!editSel) return {noSel:true}; var have={}; (editSel.idxs||[]).forEach(function(i){have[i]=1}); var target=-1; for (var i=0;i<state.notes.length;i++){ if(have[i]) continue; var inSame=state.notes.some(function(n,ix){return have[ix]&&n.start===state.notes[i].start}); if(!inSame){ target=i; break } } if(target<0) return {noTarget:true}; var el=document.querySelector('#jpView svg text[data-n=\"'+target+'\"]'); if(!el) return {noEl:target}; el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,shiftKey:true,clientX:5,clientY:5})); var batch=document.getElementById('neBatch'); return { target:target, sel:(editSel.idxs||[]).length, batchShown: batch && batch.style.display !== 'none', dom:document.querySelectorAll('#jpView svg text.jp-sel').length } })()");
  chk('Shift+点另一处：多选、出现批量操作行', multi2.target >= 0 && multi2.sel > multiInfo.want && multi2.batchShown && multi2.dom === multi2.sel, multi2);

  // ---------- 5. 删除 / Esc / 撤销 ----------
  await ev("(function(){ var el=document.querySelector('#jpView svg text[data-n=\"" + k + "\"]'); if(el){ var r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+2,clientY:r.top+2})); } return 'ok' })()");
  await sleep(120);
  const beforeDel = await ev("state.notes.length");
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true})); 'ok'");
  const delOk = await waitFor("editBusy === false && state.notes.length === " + (beforeDel - 1), 12000, 120);
  chk('Delete 删掉选中的音', delOk, { before: beforeDel, after: await ev("state.notes.length") });

  // Esc：面板收起、高亮清掉
  await ev("(function(){ var el=document.querySelector('#jpView svg text[data-n=\"0\"]') || document.querySelector('#jpView svg text[data-n]'); var r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+2,clientY:r.top+2})); return 'ok' })()");
  await waitFor("document.getElementById('noteEdit').style.display === 'block'", 2000, 60);
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 'ok'");
  await sleep(150);
  const escInfo = await ev("({ hidden: document.getElementById('noteEdit').style.display !== 'block', sel: editSel, dom: document.querySelectorAll('#jpView svg text.jp-sel').length })");
  chk('Esc：改谱面板收起、取消选中、简谱高亮消失', escInfo.hidden && escInfo.sel === null && escInfo.dom === 0, escInfo);

  // 撤销回原谱
  const histN = await ev("editHist.length");
  for (let passI = 0; passI < 8; passI++) {
    const h = await ev("editHist.length");
    if (!h) break;
    await ev("doEdit('undo'); 'ok'");
    await waitFor("editBusy === false", 12000, 120);
    await sleep(120);
  }
  const undoOk = await waitFor("editHist.length === 0 && editBusy === false", 12000, 120);
  const cmp = await ev("(function(){ var now=JSON.stringify(state.notes.map(function(n){return [n.start,n.dur,n.midi]}).sort(function(a,b){return (a[0]-b[0])||(a[2]-b[2])})); return { same: now === window.__orig, n: state.notes.length, hist: editHist.length } })()");
  chk('撤销栈用完后回到原谱（音符完全一致）', histN >= 4 && undoOk && cmp.same, { histSteps: histN, ...cmp });
  // 后端落盘也回到原谱
  const blobCmp = await ev("fetch('/api/scores/' + encodeURIComponent(state.scoreId), {cache:'no-store'}).then(function(r){return r.json()}).then(function(b){ var ns=(b.result&&b.result.notes)||((b.notes)||[]); var now=JSON.stringify((state.notes||[]).map(function(n){return [n.start,n.dur,n.midi]}).sort(function(a,b){return (a[0]-b[0])||(a[2]-b[2])})); return { n: ns.length, same: ns.length === state.notes.length } })");
  chk('曲谱库文件未残留测试改动（音符数与页面一致）', blobCmp.same, blobCmp);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  ws.close(); proc.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e); process.exit(2); });