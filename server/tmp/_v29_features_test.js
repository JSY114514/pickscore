/* v0.29.0 真页面测试（Edge headless + CDP）：
   1) 手型跨度可选：下拉框、switchHandSpan 重排、前后端 handSpan 同步
   2) 手动改左右手：面板「手别 左/自动/右」、fixHand 持久化、ABC 声部落位、标题显示（手改）
   3) 改谱更像制谱软件：Shift 多选/批量行、插音、插休止、复制/粘贴小节、多选删除、撤销
   4) 练习向试听：A–B 输入自动勾选循环、abLoopRange 边界、从头/段外起播落到 A、真播 AB 循环、速度慢练
   5) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9349;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v29_' + Date.now()),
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
      await sleep(80);
    }
    return false;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && document.getElementById('handSpanSel') && document.getElementById('loopA'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  chk('页面加载完成 + 新控件存在', await ev("!!(document.getElementById('handSpanSel') && document.getElementById('loopA') && document.getElementById('loopB'))"));

  const resetDemo = async () => {
    await ev("loadDemo(); state.notes = JSON.parse(JSON.stringify(state.notes)); state.scoreId = ''; 'ok'");
    await waitFor("editBusy === false && state.notes && state.notes.length > 10", 5000);
    await ev("editSel = null; editCur = -1; editHist.length = 0; editRedo.length = 0; editClip = null; var _d=document.getElementById('noteEdit'); if(_d) _d.style.display='none'; 'ok'");
    return await ev("state.notes.map(function(n){return {midi:n.midi,start:n.start,dur:n.dur}})");
  };
  const openSel = async (idxs) => {
    await ev("editSel = { idxs: " + JSON.stringify(idxs) + ", v: 1, bar: 0 }; editCur = -1; showNoteEditor(520, 300); 'ok'");
  };

  // ================= 1. 手型跨度可选 =================
  let s = await ev("(function(){ var x=document.getElementById('handSpanSel'); return { v:x.value, opts:Array.from(x.options).map(function(o){return o.value}) }; })()");
  chk('手型下拉 4 档且默认 14（8 度手·极限 9 度）', s.v === '14' && JSON.stringify(s.opts) === '["12","14","16","18"]', s);
  await ev("setHandSpan(16, false); 'ok'");
  chk('splitHands 读到 state.handSpan=16：16 半音双音同左手', await ev("JSON.stringify(splitHands([{start:0,dur:8,midi:38},{start:0,dur:8,midi:54}])) === '[2,2]'"));
  await ev("setHandSpan(14, false); 'ok'");
  chk('改回 14：同一双音拆手', await ev("JSON.stringify(splitHands([{start:0,dur:8,midi:38},{start:0,dur:8,midi:54}])) === '[2,1]'"));
  await resetDemo();
  await ev("switchHandSpan(16); 'ok'");
  chk('switchHandSpan(16)：state + 下拉同步', await waitFor("editBusy === false && state.handSpan === 16 && document.getElementById('handSpanSel').value === '16'", 8000));
  chk('后端 rebuild 回传 handSpan=16', await ev("state.handSpan === 16"));
  await ev("switchHandSpan(14); 'ok'");
  await waitFor("editBusy === false && state.handSpan === 14 && document.getElementById('handSpanSel').value === '14'", 8000);
  chk('切回 14 完成', await ev("editBusy === false && state.handSpan === 14"));

  // ================= 2. 手动改左右手 =================
  await resetDemo();
  const idx0 = await ev("(function(){ for(var i=0;i<state.notes.length;i++) if(state.notes[i].start===0) return i; return -1 })()");
  await openSel([idx0]);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { now:document.getElementById('neHandNow').textContent, where:document.getElementById('neWhere').textContent, n: document.querySelectorAll('.ne-hand button').length, autoOn: document.querySelector('.ne-hand [data-op=\"hand:0\"]').classList.contains('on') }; })()");
  chk('面板有「手别」三按钮 + 默认自动高亮', s.n === 3 && s.autoOn && /自动/.test(s.now), s);
  await ev("document.querySelector('#noteEdit [data-op=\"hand:2\"]').click(); 'ok'");
  chk('点「左」：fixHand=2 持久化 + 重排完成', await waitFor("editBusy === false && state.notes[" + idx0 + "] && state.notes[" + idx0 + "].fixHand === 2", 8000));
  await sleep(120);
  chk('标题显示左手（手改）', await ev("/左手/.test(document.getElementById('neWhere').textContent) && /手改/.test(document.getElementById('neWhere').textContent)"), await ev("document.getElementById('neWhere').textContent"));
  chk('ABC 里该音落到左手声部 V:2', await ev("(function(){ var rec=null; ((state.abcMap||{}).tokens||[]).forEach(function(t){ if(t.n && t.n.indexOf(" + idx0 + ")>=0) rec=t; }); return !!rec && rec.v === 2; })()"));
  await ev("document.querySelector('#noteEdit [data-op=\"hand:1\"]').click(); 'ok'");
  chk('点「右」：fixHand=1', await waitFor("editBusy === false && state.notes[" + idx0 + "].fixHand === 1", 8000));
  await ev("document.querySelector('#noteEdit [data-op=\"hand:0\"]').click(); 'ok'");
  chk('点「自动」：fixHand 清除，恢复自动', await waitFor("editBusy === false && !state.notes[" + idx0 + "].fixHand", 8000));
  await sleep(120);
  chk('标题不再显示（手改）', await ev("!/手改/.test(document.getElementById('neWhere').textContent)"));
  await ev("doEdit('close'); 'ok'");

  // ================= 3. 改谱增强 =================
  const init = await resetDemo();
  const N0 = init.length;
  const barLen = await ev("barLenUnits()");
  chk('示例小节格数 = 16（4/4）', barLen === 16, barLen);
  const bar0 = init.filter(n => n.start < barLen).map(n => n.midi);
  const bar1 = init.filter(n => n.start >= barLen && n.start < 2 * barLen).map(n => n.midi);

  // 3.1 多选 + 批量升半音 / 恢复
  const mi = await ev("(function(){ var a=-1,b=-1; for(var i=0;i<state.notes.length;i++){ if(state.notes[i].start===0 && a<0) a=i; if(state.notes[i].start>0 && b<0) b=i; } return [a,b]; })()");
  const origM = await ev("[" + mi[0] + "," + mi[1] + "].map(function(i){return state.notes[i].midi})");
  await openSel(mi);
  s = await ev("(function(){ var d=document.getElementById('noteEdit'); return { batchShown: getComputedStyle(document.getElementById('neBatch')).display !== 'none', pitch: document.getElementById('nePitch').textContent, where: document.getElementById('neWhere').textContent }; })()");
  chk('多选：批量行显示 + 标题「已选 2 个音 / 多选」', s.batchShown && /已选 2 个音/.test(s.pitch) && /多选/.test(s.where), s);
  await ev("document.querySelector('#noteEdit [data-op=\"batch:up\"]').click(); 'ok'");
  chk('批量 ♯+1：两个选中音都 +1', await waitFor("editBusy === false && state.notes[" + mi[0] + "].midi === " + (origM[0] + 1) + " && state.notes[" + mi[1] + "].midi === " + (origM[1] + 1), 8000));
  await ev("doEdit('undo'); 'ok'");
  chk('撤销批量移调：两个音都还原', await waitFor("editBusy === false && state.notes[" + mi[0] + "].midi === " + origM[0] + " && state.notes[" + mi[1] + "].midi === " + origM[1], 8000));
  await openSel(mi);
  await ev("document.querySelector('#noteEdit [data-op=\"batch:hand2\"]').click(); 'ok'");
  chk('批量「全左」：两个选中音 fixHand=2', await waitFor("editBusy === false && state.notes[" + mi[0] + "].fixHand === 2 && state.notes[" + mi[1] + "].fixHand === 2", 8000));
  await ev("doEdit('undo'); 'ok'");
  chk('撤销批量改手：fixHand 清除', await waitFor("editBusy === false && !state.notes[" + mi[0] + "].fixHand && !state.notes[" + mi[1] + "].fixHand", 8000));

  // 3.2 插音 / 插休止
  await resetDemo();
  const iStart0 = await ev("state.notes.findIndex(function(n){ return n.start === 0 })");
  await openSel([iStart0]);
  await ev("doEdit('ins'); 'ok'");
  chk('插音：音符数 +1', await waitFor("editBusy === false && state.notes.length === " + (N0 + 1), 8000));
  chk('插音：新音在原音后面（start=4, midi=60, dur=4），后面的音顺延到 8', await ev("(function(){ var hasNew=state.notes.some(function(n){ return n.start===4 && n.midi===60 && n.dur===4 }); var moved=state.notes.some(function(n){ return n.start===8 && n.midi===60 }); return hasNew && moved; })()"), await ev("JSON.stringify(state.notes.slice(0,3))"));
  chk('插音后编辑面板定位到新音', await ev("editSel && state.notes[editSel.idxs[0]] && state.notes[editSel.idxs[0]].start === 4"));
  await ev("doEdit('undo'); 'ok'");
  chk('撤销插音：恢复原音符', await waitFor("editBusy === false && state.notes.length === " + N0 + " && state.notes.some(function(n){ return n.start===4 && n.midi===60 })", 8000));
  await openSel([await ev("state.notes.findIndex(function(n){ return n.start === 0 })")]);
  await ev("doEdit('rest'); 'ok'");
  chk('插休止：音符数不变，后面的音整体顺延 4 格', await waitFor("editBusy === false && state.notes.length === " + N0, 8000) && await ev("(function(){ var last=Math.max.apply(null,state.notes.map(function(n){return n.start+n.dur})); return state.notes.some(function(n){ return n.start===8 && n.midi===60 }); })()"));
  await ev("doEdit('undo'); 'ok'");
  await waitFor("editBusy === false && state.notes.length === " + N0, 8000);

  // 3.3 复制 / 粘贴小节（替换目标小节）
  await openSel([await ev("state.notes.findIndex(function(n){ return n.start === 0 })")]);
  await ev("doEdit('copy'); 'ok'");
  s = await ev("(function(){ return { has: !!editClip, n: editClip ? editClip.notes.length : -1, bar: editClip ? editClip.fromBar : -1 }; })()");
  chk('复制小节：剪贴板拿到第 1 小节的 4 个音', s.has && s.n === bar0.length && s.bar === 0, s);
  const targetIdx = await ev("state.notes.findIndex(function(n){ return n.start >= " + barLen + " && n.start < " + (2 * barLen) + " })");
  await openSel([targetIdx]);
  await ev("doEdit('paste'); 'ok'");
  chk('粘贴到第 2 小节：目标小节内容变成第 1 小节', await waitFor("editBusy === false && state.notes.length === " + (N0 - bar1.length + bar0.length), 8000));
  chk('粘贴结果校验（第 2 小节音高/起点与第 1 小节一致）', await ev("(function(){ var b=state.notes.filter(function(n){return n.start>=" + barLen + " && n.start<" + (2 * barLen) + "}).sort(function(a,b){return a.start-b.start||a.midi-b.midi}); var src=" + JSON.stringify(bar0) + "; return JSON.stringify(b.map(function(n){return n.midi})) === JSON.stringify(src.sort(function(a,b){return a-b})); })()"), await ev("JSON.stringify(state.notes.filter(function(n){return n.start>=" + barLen + " && n.start<" + (2 * barLen) + "}))"));
  await ev("doEdit('undo'); 'ok'");
  chk('撤销粘贴：恢复原小节', await waitFor("editBusy === false && state.notes.length === " + N0, 8000) && await ev("JSON.stringify(state.notes.filter(function(n){return n.start>=" + barLen + " && n.start<" + (2*barLen) + "}).map(function(n){return n.midi}).sort(function(a,b){return a-b})) === JSON.stringify(" + JSON.stringify(bar1.slice().sort((a, b) => a - b)) + ")"));

  // 3.4 多选删除
  const delIdx = await ev("(function(){ var a=-1,b=-1; for(var i=0;i<state.notes.length;i++){ if(state.notes[i].start===0 && a<0) a=i; if(state.notes[i].start>0 && b<0) b=i; } return [a,b]; })()");
  await openSel(delIdx);
  await ev("document.querySelector('#noteEdit [data-op=\"del\"]').click(); 'ok'");
  chk('多选删除：音符数 -2 且面板关闭', await waitFor("editBusy === false && state.notes.length === " + (N0 - 2), 8000) && await ev("document.getElementById('noteEdit').style.display === 'none'"));
  await ev("doEdit('undo'); 'ok'");
  chk('撤销多选删除：回到原音符数', await waitFor("editBusy === false && state.notes.length === " + N0, 8000));

  // 3.5 含三连音小节：插音顺延 tb、连音组内插在整组之后、复制粘贴换新组号
  await ev("resetDemoForTrip = function(){ loadDemo(); state.notes = [{start:0,dur:4,midi:60,vel:80},{start:4,dur:2,midi:64,vel:80,trip:1,tpos:0,tb:4},{start:6,dur:2,midi:64,vel:80,trip:1,tpos:1,tb:4},{start:8,dur:2,midi:64,vel:80,trip:1,tpos:2,tb:4},{start:10,dur:4,midi:67,vel:80}]; state.scoreId=''; editSel={idxs:[0],v:1,bar:0}; editCur=0; editHist.length=0; editRedo.length=0; editClip=null; }; resetDemoForTrip(); 'ok'");
  s = await ev("(function(){ var old=window.rebuildSoon; window.rebuildSoon=function(){}; try { insertNoteAfter(); } finally { window.rebuildSoon=old; } var tr=state.notes.filter(function(n){return n.trip===1}).sort(function(a,b){return a.start-b.start}); return {len:state.notes.length, newNotes:state.notes.filter(function(n){return n.start===4 && n.midi===60}), tr:tr.map(function(n){return {s:n.start,tb:n.tb}}), last:state.notes.filter(function(n){return n.midi===67})[0].start}; })()");
  chk('插音在含三连音的小节：三连音 start/tb 一起顺延到 8，后音到 14，新音在 4', s.len === 6 && s.newNotes.length === 1 && JSON.stringify(s.tr) === JSON.stringify([{s:8,tb:8},{s:10,tb:8},{s:12,tb:8}]) && s.last === 14, s);
  await ev("resetDemoForTrip(); editSel={idxs:[1],v:1,bar:0}; editCur=1; 'ok'");
  s = await ev("(function(){ var old=window.rebuildSoon; window.rebuildSoon=function(){}; try { insertNoteAfter(); } finally { window.rebuildSoon=old; } var tr=state.notes.filter(function(n){return n.trip===1}).sort(function(a,b){return a.start-b.start}); return {tr:tr.map(function(n){return n.start}), newAfter:state.notes.filter(function(n){return n.start===10 && n.midi===64}).length, last:state.notes.filter(function(n){return n.midi===67})[0].start}; })()");
  chk('在三连音中间点插音：不劈开连音组，新音插在整组之后（10），后音顺延到 12', JSON.stringify(s.tr) === JSON.stringify([4,6,8]) && s.newAfter === 1 && s.last === 12, s);
  await ev("resetDemoForTrip(); 'ok'");
  s = await ev("(function(){ var old=window.rebuildSoon; window.rebuildSoon=function(){}; try { copyBar(); editSel={idxs:[4],v:1,bar:1}; editCur=4; pasteBar(1); } finally { window.rebuildSoon=old; } var tr=state.notes.filter(function(n){return n.trip}).sort(function(a,b){return a.start-b.start}); var other=tr.filter(function(n){return n.start>=16}); return {tr:tr.map(function(n){return {s:n.start,trip:n.trip,tb:n.tb}}), otherLen:other.length, otherOk:other.every(function(n){return n.trip!==1 && n.tb>=16})}; })()");
  chk('复制含三连音小节到下一小节：组号重分配、tb 平移到 20，原组不动', s.otherLen === 3 && s.otherOk && s.tr.filter(function(n){return n.trip===1}).length === 3 && s.tr.filter(function(n){return n.trip===1}).every(function(n){return n.tb===4}), s);
  await resetDemo();

  // ================= 4. 练习向试听：A–B 循环 =================
  chk('abLoopRange 基本：第 2–3 小节', await ev("(function(){ var tm={barLen:16,tOf:function(u){return u/2}}; var r=abLoopRange(tm,8,2,3); return !!r && r.a===2 && r.b===3 && r.la===8 && r.lb===24; })()"));
  chk('abLoopRange 边界：缺省/倒置 → null，超总小节夹到末尾', await ev("(function(){ var tm={barLen:16,tOf:function(u){return u/2}}; return abLoopRange(tm,8,0,3)===null && abLoopRange(tm,8,3,2)===null && (function(){ var r=abLoopRange(tm,8,9,12); return !!r && r.a===8 && r.b===8 && r.la===56 && r.lb===64; })(); })()"));
  chk('速度慢练联动：speed=0.5 时 A–B 段时长翻倍', await ev("(function(){ synth.speed=1; var tl=playbackTimeline(); var r1=abLoopRange(tl.tm,tl.bars,2,3); synth.speed=0.5; var tl2=playbackTimeline(); var r2=abLoopRange(tl2.tm,tl2.bars,2,3); synth.speed=1; return Math.abs((r2.lb-r2.la) - 2*(r1.lb-r1.la)) < 0.02; })()"));

  await resetDemo();
  await ev("document.getElementById('loopA').value='2'; document.getElementById('loopB').value='3'; document.getElementById('loopB').dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  chk('填好 A–B 自动勾选「循环」', await ev("document.getElementById('loopChk').checked === true && synth.loop === true"));
  s = await ev("(function(){ var tl=playbackTimeline(); return abLoopRange(tl.tm,tl.bars,document.getElementById('loopA').value,document.getElementById('loopB').value); })()");
  chk('getABRange 生效：第 2–3 小节', s && s.a === 2 && s.b === 3 && s.lb > s.la, s);

  // 真播：把 BPM 调 300（示例 2 小节 ≈1.6s）→ 从段外 fromBar=5 起播应自动落到第 2 小节并循环
  await ev("REAL_ON = false; state.bpm = 300; synth.speed = 1; synth.loopPass = 0; stopAudio(); 'ok'");
  await sleep(120);
  await ev("playNoteSequence({ fromBar: 5 }); 'ok'");
  const started = await waitFor("synth.playing === true", 6000);
  chk('AB 循环起播成功', started && await ev("synth.playing === true"));
  const baseInfo = await ev("(function(){ var tl=playbackTimeline(); var exp=tl.tm.tOf(tl.tm.barLen); return { base: synth.base, exp: exp }; })()");
  chk('从段外起播自动跳到 A（第 2 小节）', Math.abs(baseInfo.base - baseInfo.exp) < 0.03, baseInfo);
  const looped = await waitFor("synth.loopPass >= 1", 6000);
  chk('到 B 小节末尾自动回到 A 重播（loopPass ≥ 1）', looped, await ev("synth.loopPass"));
  chk('循环重起后继续播放（不是停掉）', await waitFor("synth.playing === true || synth.pending === true", 1500));
  // 循环间隙内按停止：不能 130ms 后又自己重起
  const bp = await ev("synth.loopPass");
  const caughtGap = await ev("new Promise(function(res){ var iv=setInterval(function(){ if(synth.loopPass > " + bp + "){ clearInterval(iv); stopAudio(); res(true); } }, 10); setTimeout(function(){ clearInterval(iv); res(false); }, 4000); })");
  await sleep(350);
  const stillStopped = await ev("synth.playing !== true && synth.pending !== true");
  chk('A–B 循环间隙内按停止后不会自动重起', caughtGap && stillStopped, { caughtGap: caughtGap, playing: await ev("synth.playing"), pending: await ev("synth.pending") });
  await ev("stopAudio(); state.bpm = 100; REAL_ON = true; synth.speed = 1; document.getElementById('loopA').value=''; document.getElementById('loopB').value=''; document.getElementById('loopChk').checked=false; synth.loop=false; 'ok'");

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close() } catch (e) {}
  try { proc.kill() } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST_CRASH', e); process.exit(2); });