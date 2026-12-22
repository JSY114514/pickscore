/* v0.45.0 跟弹练习 2.0 真页面测试（Edge headless + CDP）
   1) HUD 新增「最佳」与「错音重练」按钮，默认 -- / 隐藏
   2) 完整弹对 4 音：本轮完成提示 + 新纪录 + 最佳落盘 localStorage
   3) 第二遍漏第 2 个音：当前准确率 75%，最佳仍 100%，错音重练按钮出现
   4) 点错音重练：从第 2 个音（0.5s）重新起播，只练剩下 3 个音
   5) 换曲最佳显示 --；换回原曲最佳恢复 100%
   6) 刷新页面后最佳仍在（localStorage 持久化）
   7) A–B 循环：第一遍全对保存最佳，循环重开自动清零且最佳保留
   8) 390 宽手机：HUD 不横向溢出、按钮可见、键位说明隐藏
   9) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9378;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v45_' + Date.now()),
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
      await sleep(30);
    }
    return false;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }
  const SCORE4 = [{ start: 0, dur: 4, midi: 60, vel: 80 }, { start: 4, dur: 4, midi: 64, vel: 80 }, { start: 8, dur: 4, midi: 67, vel: 80 }, { start: 12, dur: 4, midi: 72, vel: 80 }];
  const SCORE8 = [{ start: 0, dur: 4, midi: 60, vel: 80 }, { start: 4, dur: 4, midi: 64, vel: 80 }, { start: 8, dur: 4, midi: 67, vel: 80 }, { start: 12, dur: 4, midi: 72, vel: 80 },
                  { start: 16, dur: 4, midi: 60, vel: 80 }, { start: 20, dur: 4, midi: 64, vel: 80 }, { start: 24, dur: 4, midi: 67, vel: 80 }, { start: 28, dur: 4, midi: 72, vel: 80 }];
  const setScore = (notes, bpm, title) => ev("(function(){ stopAudio(); state.notes=" + JSON.stringify(notes) + "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=12; state.scoreId=null; state.title=" + JSON.stringify(title) + "; synth.speed=1; synth.loop=false; REAL_ON=false; vkbRender(); practiceArm(); })(); 'ok'");
  const key = (code) => ev("(function(){ document.dispatchEvent(new KeyboardEvent('keydown',{code:" + JSON.stringify(code) + ",key:" + JSON.stringify(code) + ",bubbles:true,cancelable:true})); return 'ok'; })()");
  async function resetToScore(){ await ev("practiceSetOn(false,false); practiceSetOn(true,false); 'ok'"); }
  async function ready(){
    for (let i = 0; i < 180; i++) {
      let ok = false;
      try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && typeof practiceRetryMiss === 'function' && document.getElementById('prBest'))"); } catch (e) {}
      if (ok) break; await sleep(250);
    }
  }

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  await ready();
  await ev("try { localStorage.removeItem('ps_practice_best') } catch(e){}; 'ok'");

  // 1) UI
  await ev("(function(){ var c=document.getElementById('practiceChk'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true})); return 'ok'; })()");
  let ui = await ev("(function(){ return { best:document.getElementById('prBest').textContent, retryHidden:document.getElementById('prRetryMiss').hidden, barHidden:document.getElementById('prBar').hidden, reset:!!document.getElementById('prReset') }; })()");
  chk('HUD 有最佳 / 错音重练按钮，初始 -- 且隐藏', ui.best === '--' && ui.retryHidden === true && ui.barHidden === false && ui.reset, ui);

  // 2) 完整弹对 4 音
  await setScore(SCORE4, 120, 'v45-A');
  await resetToScore();
  await ev("playNoteSequence(); 'ok'");
  chk('第一遍起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.evs.length === 4", 1500);
  const codes4 = ['KeyQ', 'KeyE', 'KeyT', 'KeyI'];
  for (let i = 0; i < 4; i++) {
    const ok = await waitFor("audioCtx.currentTime - synth.t0 >= practice.evs[" + i + "].t - 0.012", 3000);
    if (ok) await key(codes4[i]);
  }
  chk('4 音全弹完后标记完成', await waitFor("practice.finished === true", 3000));
  let s2 = await ev("(function(){ var all={}; try{ all=JSON.parse(localStorage.getItem('ps_practice_best')||'{}') }catch(e){} return { p:practice.perfect,g:practice.good,m:practice.miss,w:practice.wrong, acc:practiceAccuracy(), best:practice.best, uiBest:document.getElementById('prBest').textContent, retryHidden:document.getElementById('prRetryMiss').hidden, tip:document.getElementById('prTip').textContent, raw:all['tmp:v45-A:4:60:72:0:12']||null }; })()");
  chk('第一遍全对：best=100% / 4 连，落盘且显示新纪录', s2.p === 4 && s2.m === 0 && s2.w === 0 && s2.best && s2.best.acc === 100 && s2.best.combo === 4 && s2.best.runs === 1 && s2.raw && s2.raw.acc === 100 && s2.uiBest === '100% · 4连' && /新纪录/.test(s2.tip) && s2.retryHidden === true, s2);
  await ev("stopAudio(); 'ok'"); await sleep(120);

  // 3) 第二遍漏第 2 个音
  await resetToScore();
  await ev("playNoteSequence(); 'ok'");
  chk('第二遍起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.evs.length === 4", 1500);
  for (let i = 0; i < 4; i++) {
    if (i === 1) continue;
    const ok = await waitFor("audioCtx.currentTime - synth.t0 >= practice.evs[" + i + "].t - 0.012", 3000);
    if (ok) await key(codes4[i]);
  }
  chk('漏 1 音后仍完成一轮', await waitFor("practice.finished === true", 3000));
  let s3 = await ev("(function(){ var all={}; try{ all=JSON.parse(localStorage.getItem('ps_practice_best')||'{}') }catch(e){} return { p:practice.perfect,g:practice.good,m:practice.miss,w:practice.wrong, acc:practiceAccuracy(), best:practice.best, uiBest:document.getElementById('prBest').textContent, retryHidden:document.getElementById('prRetryMiss').hidden, missed:practice.missedT.slice(), tip:document.getElementById('prTip').textContent, raw:all['tmp:v45-A:4:60:72:0:12']||null }; })()");
  chk('第二遍漏音：本轮准确率 <100%，最佳仍 100%，记录遍数=2', s3.m === 1 && s3.p + s3.g === 3 && s3.acc < 100 && s3.acc >= 60 && s3.best.acc === 100 && s3.best.runs === 2 && s3.raw.acc === 100 && s3.uiBest === '100% · 4连' && /漏 1/.test(s3.tip), s3);
  chk('漏音后「错音重练」出现，首个漏音在 0.5s', s3.retryHidden === false && s3.missed.length === 1 && Math.abs(s3.missed[0] - 0.5) < 0.03, s3.missed);

  // 4) 点错音重练
  await ev("document.getElementById('prRetryMiss').click(); 'ok'");
  chk('错音重练起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.evs.length === 3", 2000);
  let s4 = await ev("(function(){ return { n:practice.evs.length, first:practice.evs[0]&&practice.evs[0].midi, firstT:practice.evs[0]&&practice.evs[0].t, last:practice.evs[2]&&practice.evs[2].midi, p:practice.perfect,m:practice.miss,w:practice.wrong, fin:practice.finished, tip:document.getElementById('prTip').textContent }; })()");
  chk('错音重练只带剩下 3 音（从 E4 0s 起）且统计清零', s4.n === 3 && s4.first === 64 && s4.last === 72 && Math.abs(s4.firstT) < 0.05 && s4.p + s4.m + s4.w === 0 && s4.fin === false, s4);
  await ev("stopAudio(); 'ok'"); await sleep(120);

  // 5) 换曲 / 换回
  await setScore([{ start: 0, dur: 4, midi: 62, vel: 80 }, { start: 4, dur: 4, midi: 69, vel: 80 }], 120, 'v45-B');
  await resetToScore();
  let s5a = await ev("document.getElementById('prBest').textContent");
  await setScore(SCORE4, 120, 'v45-A');
  await ev("practiceScoreChanged(); 'ok'");
  let s5b = await ev("document.getElementById('prBest').textContent");
  chk('换曲最佳 --，换回原曲恢复 100% · 4连', s5a === '--' && s5b === '100% · 4连', { s5a, s5b });

  // 6) 刷新页面后最佳仍在
  await send('Page.reload', { ignoreCache: true });
  await ready();
  await setScore(SCORE4, 120, 'v45-A');
  await resetToScore();
  let s6 = await ev("(function(){ var all={}; try{ all=JSON.parse(localStorage.getItem('ps_practice_best')||'{}') }catch(e){} var b=all['tmp:v45-A:4:60:72:0:12']; return { ui:document.getElementById('prBest').textContent, best:practice.best, raw:b||null }; })()");
  chk('刷新页面后最佳记录仍在', s6.ui === '100% · 4连' && s6.best && s6.best.acc === 100 && s6.best.runs === 2 && s6.raw && s6.raw.combo === 4, s6);

  // 7) A–B 循环：完成第一遍后循环重开，最佳保留、当轮清零
  await ev("stopAudio(); 'ok'");
  await setScore(SCORE8, 120, 'v45-loop');
  await ev("(function(){ var a=document.getElementById('loopA'), b=document.getElementById('loopB'), lc=document.getElementById('loopChk'); a.value='1'; b.value='2'; lc.checked=true; synth.loop=true; return 'ok'; })()");
  await resetToScore();
  await ev("playNoteSequence(); 'ok'");
  chk('A–B 循环起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.evs.length === 8", 1500);
  const loopCodes = ['KeyQ', 'KeyE', 'KeyT', 'KeyI', 'KeyQ', 'KeyE', 'KeyT', 'KeyI'];
  for (let i = 0; i < 8; i++) {
    const ok = await waitFor("audioCtx.currentTime - synth.t0 >= practice.evs[" + i + "].t - 0.012", 3500);
    if (ok) await key(loopCodes[i]);
  }
  chk('A–B 第一遍完成并记录最佳（8 连）', await waitFor("practice.finished === true && practice.best && practice.best.combo === 8 && practice.best.runs === 1", 3000));
  let s7a = await ev("(function(){ return { p:practice.perfect,g:practice.good,m:practice.miss,w:practice.wrong, acc:practiceAccuracy(), best:practice.best, ui:document.getElementById('prBest').textContent }; })()");
  chk('A–B 第一遍 8 音全中且全部落盘，最佳显示同步', s7a.m === 0 && s7a.w === 0 && s7a.p + s7a.g === 8 && s7a.acc >= 85 && s7a.best.acc === s7a.acc && s7a.ui === s7a.best.acc + '% · 8连', s7a);
  const savedAcc = s7a.best.acc;
  const looped = await waitFor("synth.playing === true && practice.finished === false && practice.perfect + practice.good + practice.miss + practice.wrong === 0", 3500);
  let s7b = await ev("(function(){ return { playing:synth.playing, fin:practice.finished, p:practice.perfect, g:practice.good, best:practice.best, ui:document.getElementById('prBest').textContent, tip:document.getElementById('prTip').textContent }; })()");
  chk('A–B 循环重开自动清零，最佳仍保留', looped && s7b.fin === false && s7b.p + s7b.g === 0 && s7b.best.acc === savedAcc && s7b.ui === savedAcc + '% · 8连' && /Z–M 低八度/.test(s7b.tip), s7b);
  await ev("stopAudio(); 'ok'");

  // 8) 390 宽手机布局：HUD 不溢出、两个按钮可见、键位说明隐藏
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(200);
  let mb = await ev("(function(){ practice.finished=true; practice.missedT=[0.5]; practiceRender(); var b=document.getElementById('prBar').getBoundingClientRect(); var r=document.getElementById('prRetryMiss').getBoundingClientRect(); var q=document.getElementById('prReset').getBoundingClientRect(); return { docW:document.documentElement.scrollWidth, innerW:window.innerWidth, barR:Math.round(b.right), barH:Math.round(b.height), retryW:Math.round(r.width), resetW:Math.round(q.width), tipDisp:getComputedStyle(document.getElementById('prTip')).display }; })()");
  chk('390 宽手机：HUD 不横向溢出、错音重练/重来按钮可点、键位说明隐藏', mb.docW <= 390 && mb.barR <= 390 && mb.retryW >= 30 && mb.resetW >= 24 && mb.tipDisp === 'none', mb);
  await send('Emulation.clearDeviceMetricsOverride');

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });