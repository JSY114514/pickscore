/* v0.26.0 真页面测试（Edge headless + CDP）：专业改谱面板
   1) 点音符打开面板：24 个琴键 + 当前音高亮 + 音名显示
   2) 点琴键改音高：精准落到目标 midi，面板不关、高亮跟着走、音名刷新
   3) 时值格子 八分 → dur = sub*0.5；附点 → ×1.5
   4) 撤销 ×2 回到原音 / 重做 ×2 回到改后（含撤销按钮 disabled 状态）
   5) 和弦：＋加音（+12）→ 2 个 chip；选中新音 ♭−1 只改它不动原音；
      切回 chip0 +8ve 只改原音；删除单音后剩 1 个、再删整个面板关闭
   6) 调号 1=Eb → keyName/keyFifths/ABC K:Eb；拍号 3/4 → timeSig/ABC M:3/4
   7) 换谱后撤销栈与面板一起清空（不会跨谱撤销）
   8) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9346;
const TARGET = 'http://127.0.0.1:8000/';
const SID = '20261218-123020-ba20ba';       // 155 音 · 49 小节（库里一条，测试期间把 scoreId 清空不写回）
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v26e_' + Date.now()),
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
  const verTag = await ev("document.getElementById('verTag').textContent");
  chk('页面版本号含 0.26.0', /0\.26\.\d+/.test(verTag), verTag);

  // ---- 打开曲谱库一条（155 音）----
  await ev("openHistScore('" + SID + "'); 'ok'");
  await waitFor("state.notes && state.notes.length === 155 && editBusy === false && state.scoreId === '" + SID + "'", 12000);
  await sleep(300);
  await ev("state.scoreId = ''; 'ok'");           // 测试期间不把改动写回曲谱库
  chk('打开 B 谱：155 音', await ev("state.notes.length") === 155);

  // 选一个 55..70 且不在八度最顶（midi%12<=9，保证 +2 在键盘范围内）的音
  const idx = await ev("(function(){ for (var i=0;i<state.notes.length;i++){ var m=state.notes[i].midi; if (m>=55 && m<=70 && (m%12)<=9) return i } return -1 })()");
  chk('找到测试音符', idx >= 0, idx);
  const before = await ev("JSON.stringify({m: state.notes[" + idx + "].midi, d: state.notes[" + idx + "].dur})");
  const b0 = JSON.parse(before);

  // ---- 1) 打开面板 ----
  await ev("editSel = { idxs: [" + idx + "], v: 1, bar: 2 }; editSub = 0; showNoteEditor(520, 320); 'ok'");
  await sleep(150);
  let s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { open: d && d.style.display==='block', keys: document.querySelectorAll('#neKbd .ne-key').length, pitch: document.getElementById('nePitch').textContent, on: (document.querySelector('#neKbd .ne-key.on')||{getAttribute:function(){return null}}).getAttribute('data-m'), where: document.getElementById('neWhere').textContent } })()");
  chk('面板打开', s.open === true, s.open);
  chk('琴键 24 个（2 个八度）', s.keys === 24, s.keys);
  chk('标题音名正确', s.pitch === (await ev("noteName(" + b0.m + ")")), s.pitch);
  chk('当前音高亮在琴键上', s.on === String(b0.m), s.on);
  chk('位置含小节/手/时值', /第 3 小节/.test(s.where) && /右手/.test(s.where), s.where);

  // ---- 2) 点琴键改音高（目标 = 原音 +2 半音）----
  const target = b0.m + 2;
  await ev("document.querySelector('#neKbd .ne-key[data-m=\"" + target + "\"]').click(); 'ok'");
  let okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + target, 8000);
  chk('点琴键：midi 落到目标 ' + target, okw, await ev("state.notes[" + idx + "].midi"));
  await sleep(120);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { open: d.style.display==='block', pitch: document.getElementById('nePitch').textContent, on: (document.querySelector('#neKbd .ne-key.on')||{getAttribute:function(){return null}}).getAttribute('data-m') } })()");
  chk('改完面板保持打开', s.open === true);
  chk('面板音名/高亮刷新到新音', s.pitch === (await ev("noteName(" + target + ")")) && s.on === String(target), s);

  // ---- 3) 时值格子：八分 / 附点 ----
  const sub = await ev("gsub()");
  await ev("document.querySelector('[data-op=\"dur:0.5\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].dur === " + Math.round(sub * 0.5), 8000);
  chk('点「八分」：dur = sub*0.5 = ' + Math.round(sub * 0.5), okw, await ev("state.notes[" + idx + "].dur"));
  chk('八分按钮高亮 + 位置文案「八分音符」', await ev("document.querySelector('[data-op=\"dur:0.5\"]').classList.contains('on') && /八分音符/.test(document.getElementById('neWhere').textContent)"));
  await ev("document.querySelector('[data-op=\"dot\"]').click(); 'ok'");
  const dotted = Math.round(sub * 0.5 * 1.5);
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].dur === " + dotted, 8000);
  chk('点「附点」：dur = ' + dotted, okw, await ev("state.notes[" + idx + "].dur"));
  chk('附点按钮高亮', await ev("document.querySelector('[data-op=\"dot\"]').classList.contains('on')"));

  // ---- 4) 撤销 ×3 / 重做 ×3（每一步：改音高 / 八分 / 附点）----
  await ev("doEdit('undo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].dur === " + Math.round(sub * 0.5), 8000);
  chk('撤销 1：回到八分（音高仍是目标）', okw && (await ev("state.notes[" + idx + "].midi")) === target);
  chk('撤销后面板关闭', await ev("document.getElementById('noteEdit').style.display") !== 'block');
  await ev("doEdit('undo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + target + " && state.notes[" + idx + "].dur === " + b0.d, 8000);
  chk('撤销 2：时值回原、音高仍是目标', okw, await ev("JSON.stringify(state.notes[" + idx + "])"));
  await ev("doEdit('undo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + b0.m + " && state.notes[" + idx + "].dur === " + b0.d, 8000);
  chk('撤销 3：回到原始音高 + 时值', okw, await ev("JSON.stringify(state.notes[" + idx + "])"));
  await ev("doEdit('redo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + target + " && state.notes[" + idx + "].dur === " + b0.d, 8000);
  chk('重做 1：目标音高 + 原时值', okw, await ev("JSON.stringify(state.notes[" + idx + "])"));
  await ev("doEdit('redo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + target + " && state.notes[" + idx + "].dur === " + Math.round(sub * 0.5), 8000);
  chk('重做 2：目标音高 + 八分', okw, await ev("JSON.stringify(state.notes[" + idx + "])"));
  await ev("doEdit('redo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + target + " && state.notes[" + idx + "].dur === " + dotted, 8000);
  chk('重做 3：目标音高 + 附点八分', okw, await ev("JSON.stringify(state.notes[" + idx + "])"));
  chk('重做栈空后「重做」按钮 disabled', await ev("(function(){ var d=ensureEditor(); refreshEditor(); return d.querySelector('[data-op=\"redo\"]').disabled })()"));

  // ---- 5) 和弦逐音编辑 ----
  await ev("editSel = { idxs: [" + idx + "], v: 1, bar: 2 }; editSub = 0; showNoteEditor(520, 320); 'ok'");
  await sleep(100);
  await ev("document.querySelector('[data-op=\"add\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes.length === 156", 8000);
  chk('＋加音：多出一个音（+12 半音）', okw && (await ev("state.notes[155].midi")) === target + 12, await ev("JSON.stringify(state.notes[155]||null)"));
  await sleep(120);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { open: d.style.display==='block', chips: document.querySelectorAll('#neChord button[data-op^=\"chip:\"]').length, onChip: (document.querySelector('#neChord button.on')||{textContent:''}).textContent, onKey: (document.querySelector('#neKbd .ne-key.on')||{getAttribute:function(){return null}}).getAttribute('data-m') } })()");
  chk('面板仍开 + 2 个和弦 chip + 新音被选中', s.open && s.chips === 2 && s.onKey === String(target + 12), s);
  // 选中音（新加的高音）♭−1：只动新音，不动原音
  await ev("document.querySelector('[data-op=\"down\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[155].midi === " + (target + 11), 8000);
  chk('♭−1 只改选中的和弦音（新音 -1）', okw && (await ev("state.notes[" + idx + "].midi")) === target, await ev("JSON.stringify([state.notes[" + idx + "].midi, state.notes[155].midi])"));
  // 切回原音那个 chip（chip 的 data-op 是音符索引）→ +8ve 只动原音；选中的音跟着原音走（不漂）
  await ev("document.querySelector('#neChord button[data-op=\"chip:" + idx + "\"]').click(); 'ok'");
  await sleep(80);
  chk('点 chip 切换选中音：高亮回到原音 ' + target, (await ev("(document.querySelector('#neKbd .ne-key.on')||{getAttribute:function(){return null}}).getAttribute('data-m')")) === String(target));
  await ev("document.querySelector('[data-op=\"oct+\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes[" + idx + "].midi === " + (target + 12), 8000);
  chk('+8ve 只改原音（+12），另一音保持 ' + (target + 11), okw && (await ev("state.notes[155].midi")) === target + 11, await ev("JSON.stringify([state.notes[" + idx + "].midi, state.notes[155].midi])"));
  chk('排序翻转后选中仍跟着原音（不漂）', (await ev("(document.querySelector('#neKbd .ne-key.on')||{getAttribute:function(){return null}}).getAttribute('data-m')")) === String(target + 12));
  // 删当前选中的音（原音）
  await ev("document.querySelector('#noteEdit [data-op=\"del\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes.length === 155", 8000);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { open: d.style.display==='block', chips: document.querySelectorAll('#neChord button[data-op^=\"chip:\"]').length, pitch: document.getElementById('nePitch').textContent, last: state.notes[154].midi } })()");
  chk('删单音：剩 155 音、面板仍开（只剩 1 音不再列 chip）', okw && s.open && s.chips === 0, s);
  chk('删掉的是选中音（原音），剩下的是 ' + (target + 11), s.last === target + 11 && s.pitch === (await ev("noteName(" + (target + 11) + ")")), s);
  // 再删最后一个 → 面板关闭
  await ev("document.querySelector('#noteEdit [data-op=\"del\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.notes.length === 154", 8000);
  chk('删掉最后一个音：154 音、面板关闭', okw && (await ev("document.getElementById('noteEdit').style.display") !== 'block'));
  await ev("doEdit('undo'); 'ok'");
  okw = await waitFor("editBusy === false && state.notes.length === 155", 8000);
  chk('撤销删除：回到 155 音', okw, await ev("state.notes.length"));

  // ---- 6) 调号 / 拍号 ----
  await ev("editSel = { idxs: [0], v: 1, bar: 0 }; editSub = 0; showNoteEditor(520, 320); 'ok'");
  await sleep(100);
  await ev("(function(){ var s=document.getElementById('neKey'); s.value='Eb|-3'; s.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  okw = await waitFor("editBusy === false && state.keyName === 'Eb' && state.keyFifths === -3 && state.abc.indexOf('K:Eb') >= 0", 8000);
  chk('调号改 1=Eb：keyName/keyFifths/ABC K:Eb', okw, await ev("JSON.stringify([state.keyName, state.keyFifths])"));
  chk('面板里调号下拉回显选中', (await ev("document.getElementById('neKey').value")) === 'Eb|-3');
  await ev("document.querySelector('[data-op=\"ts-3/4\"]').click(); 'ok'");
  okw = await waitFor("editBusy === false && state.timeSig && state.timeSig.beats === 3 && state.abc.indexOf('M:3/4') >= 0", 8000);
  chk('拍号改 3/4：timeSig / ABC M:3/4', okw, await ev("JSON.stringify(state.timeSig)"));
  chk('3/4 按钮高亮', await ev("document.querySelector('[data-op=\"ts-3/4\"]').classList.contains('on')"));
  await ev("document.querySelector('#noteEdit [data-op=\"close\"]').click(); 'ok'");
  chk('点「关闭」面板收起', (await ev("document.getElementById('noteEdit').style.display")) !== 'block');

  // ---- 7) 换谱清空撤销栈 / 面板 ----
  await ev("editSel = { idxs: [0], v: 1, bar: 0 }; editSub = 0; showNoteEditor(520, 320); 'ok'");
  await sleep(80);
  await ev("openHistScore('20261218-134128-542ed2'); 'ok'");
  await waitFor("state.notes && state.notes.length === 1400 && editBusy === false", 12000);
  await sleep(200);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { open: d && d.style.display==='block', h: editHist.length, r: editRedo.length, sel: editSel } })()");
  chk('换谱后面板关闭、撤销/重做栈清空', s.open === false && s.h === 0 && s.r === 0 && s.sel === null, s);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });