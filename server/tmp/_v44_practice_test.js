/* v0.44.0 跟弹练习真页面测试（Edge headless + CDP）
   1) UI：跟弹练习勾选框 / HUD 条 / 八度提示 / 重来按钮
   2) 打开练习：HUD 显示、自动确保键盘可见、默认键域 C3–E5
   3) 键盘映射：Q/W/E... 对应的 midi 正确，[ ] 换八度
   4) 真播放跟弹：按拍按下 4 个音，perfect+good=4，miss=0，wrong=0，连击=4，准确率显示
   5) 按错音：wrong+1 且连击清零
   6) 漏音：不按超时后 miss+1 且连击清零
   7) 重来按钮：从头重播并清零统计
   8) 暂停时按键不计分（评分随 AudioContext 冻结）
   9) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9377;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v44_' + Date.now()),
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
      await sleep(40);
    }
    return false;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }
  const setScore = (notes, bpm) => ev("(function(){ stopAudio(); state.notes=" + JSON.stringify(notes) + "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; REAL_ON=false; vkbRender(); practiceArm(); })(); 'ok'");
  const key = (code) => ev("(function(){ document.dispatchEvent(new KeyboardEvent('keydown',{code:" + JSON.stringify(code) + ",key:" + JSON.stringify(code) + ",bubbles:true,cancelable:true})); return 'ok'; })()");

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 180; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && typeof practiceKeyDown === 'function' && document.getElementById('vkb'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  await waitFor("document.querySelectorAll('#vkb .pk').length > 10", 4000);

  // 1) UI
  let ui = await ev("(function(){ return { chk:!!document.getElementById('practiceChk'), bar:!!document.getElementById('prBar'), hidden:document.getElementById('prBar').hidden, reset:!!document.getElementById('prReset'), oct:document.getElementById('prOct').textContent, on:practice.on, vkbOn:vkb.on }; })()");
  chk('跟弹练习 UI 齐全，默认关闭且 HUD 隐藏', ui.chk && ui.bar && ui.hidden === true && ui.reset && ui.on === false, ui);

  // 2) 打开练习
  await ev("(function(){ var c=document.getElementById('practiceChk'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true})); return 'ok'; })()");
  ui = await ev("(function(){ return { on:practice.on, hidden:document.getElementById('prBar').hidden, vkbOn:vkb.on, oct:document.getElementById('prOct').textContent, acc:document.getElementById('prAcc').textContent }; })()");
  chk('打开练习：HUD 显示、键盘保持可见、默认键域 C3–E5、准确率 --', ui.on && ui.hidden === false && ui.vkbOn === true && ui.oct === '键盘 C3–E5' && ui.acc === '--', ui);

  // 3) 键盘映射 + 八度切换
  await key('BracketRight');
  let o1 = await ev("practice.oct + '|' + document.getElementById('prOct').textContent");
  await key('BracketLeft');
  let o2 = await ev("practice.oct + '|' + document.getElementById('prOct').textContent");
  chk('[ / ] 八度切换：3→4→3，键域标签同步', o1 === '4|键盘 C4–E6' && o2 === '3|键盘 C3–E5', { o1, o2 });
  let km = await ev("(function(){ var out={}; ['KeyZ','KeyM','KeyQ','KeyU','KeyI','KeyP'].forEach(function(c){ out[c]=PR_KEYMAP[c]; }); return out; })()");
  chk('键位映射：Z=0 M=11 Q=12 U=23 I=24 P=28', km.KeyZ === 0 && km.KeyM === 11 && km.KeyQ === 12 && km.KeyU === 23 && km.KeyI === 24 && km.KeyP === 28, km);

  // 4) 真播放跟弹 4 音：60(C4)=Q, 64(E4)=E, 67(G4)=T, 72(C5)=I
  await setScore([{ start: 0, dur: 4, midi: 60, vel: 80 }, { start: 4, dur: 4, midi: 64, vel: 80 }, { start: 8, dur: 4, midi: 67, vel: 80 }, { start: 12, dur: 4, midi: 72, vel: 80 }], 120);
  await ev("practiceSetOn(false,false); practiceSetOn(true,false); playNoteSequence(); 'ok'");
  chk('起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.evs.length === 4", 1500);
  const codes = ['KeyQ', 'KeyE', 'KeyT', 'KeyI'];
  let allHit = true;
  for (let i = 0; i < 4; i++) {
    const ok = await waitFor("audioCtx.currentTime - synth.t0 >= practice.evs[" + i + "].t - 0.012", 3000);
    if (!ok) { allHit = false; break; }
    await key(codes[i]);
  }
  await waitFor("practice.perfect + practice.good + practice.miss + practice.wrong >= 4 || !synth.playing", 3000);
  let st4 = await ev("(function(){ return { p:practice.perfect, g:practice.good, m:practice.miss, w:practice.wrong, combo:practice.combo, max:practice.maxCombo, acc:document.getElementById('prAcc').textContent, txt:[document.getElementById('prPerfect').textContent,document.getElementById('prGood').textContent,document.getElementById('prMiss').textContent,document.getElementById('prWrong').textContent,document.getElementById('prCombo').textContent].join(',') }; })()");
  chk('按拍弹 4 音：完美+不错=4，无漏无错，连击=4', allHit && st4.p + st4.g === 4 && st4.m === 0 && st4.w === 0 && st4.combo >= 4 && st4.max >= 4, st4);
  chk('准确率显示为百分比（4/4 全中 ≥65%）', /%$/.test(st4.acc) && parseInt(st4.acc, 10) >= 65, st4.acc);
  chk('HUD 文本与状态一致', st4.txt === [st4.p, st4.g, st4.m, st4.w, 4 + (st4.max === 4 && 4 >= 10 ? ' 🔥' : '')].join(','), st4.txt);

  // 5) 按错音：wrong+1，连击清零
  await ev("practice.perfect=2; practice.good=0; practice.miss=0; practice.wrong=0; practice.combo=5; practice.maxCombo=5; practiceRender(); practicePress(99); 'ok'");
  let st5 = await ev("(function(){ return { w:practice.wrong, combo:practice.combo, tip:document.getElementById('prTip').textContent }; })()");
  chk('按错音：wrong=1、连击清零、提示没对上拍', st5.w === 1 && st5.combo === 0 && /没对上拍/.test(st5.tip), st5);

  // 6) 漏音：重开一轮，不按任何键，等第一个音过去超过容差
  await ev("stopAudio(); 'ok'"); await sleep(120);
  await setScore([{ start: 0, dur: 4, midi: 60, vel: 80 }, { start: 12, dur: 4, midi: 62, vel: 80 }], 60);
  await ev("practiceSetOn(false,false); practiceSetOn(true,false); playNoteSequence(); 'ok'");
  chk('漏音测试起播成功', await waitFor("synth.playing === true", 5000));
  await waitFor("practice.miss >= 1", 4000);
  let st6 = await ev("(function(){ return { miss:practice.miss, combo:practice.combo, tip:document.getElementById('prTip').textContent, missTxt:document.getElementById('prMiss').textContent }; })()");
  chk('不按超时：miss=1、连击=0、HUD 漏更新', st6.miss >= 1 && st6.combo === 0 && st6.missTxt === String(st6.miss), st6);

  // 7) 重来按钮：从头重播并清零
  await waitFor("audioCtx.currentTime - synth.t0 > 0.05", 2000);
  const oldT0 = await ev("synth.t0");
  await ev("document.getElementById('prReset').click(); 'ok'");
  await sleep(260);
  let st7 = await ev("(function(){ return { playing:synth.playing, p:practice.perfect, g:practice.good, m:practice.miss, w:practice.wrong, moved: synth.t0 !== " + oldT0 + " }; })()");
  chk('重来：重新起播、统计归零', await waitFor("synth.playing === true", 3000) && st7.p + st7.g + st7.m + st7.w === 0, st7);

  // 8) 暂停时按键不计分
  await ev("(function(){ togglePlay(); return 'ok'; })()");
  await sleep(150);
  await ev("(function(){ if (synth.playing && !synth.paused && audioCtx.state === 'running') return 'notpaused'; return 'ok'; })()");
  const paused = await ev("synth.paused || audioCtx.state === 'suspended'");
  const counts0 = await ev("practice.perfect + practice.good + practice.miss + practice.wrong");
  await key('KeyQ');
  await sleep(80);
  const counts1 = await ev("practice.perfect + practice.good + practice.miss + practice.wrong");
  chk('暂停中按键不改变评分', paused && counts1 === counts0, { paused, counts0, counts1 });
  await ev("if (synth.playing) stopAudio(); 'ok'");

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
