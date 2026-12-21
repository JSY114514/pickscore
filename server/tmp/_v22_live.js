/* v0.22.0 试听板块 —— 真浏览器实测（Edge headless + CDP，零依赖）
   覆盖：起播/暂停/继续/停止、进度条拖动与跳转、分谱跟播、键盘快捷键、时间轴口径。
   用法：node _v22_live.js   （需后端 http://127.0.0.1:8000 在跑） */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
const TARGET = 'http://127.0.0.1:8000/';
const OUT_PNG = path.join(__dirname, '_v22_playing.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function chk(name, ok, extra){
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''));
}

(async () => {
  const profile = path.join(os.tmpdir(), '_edge_live_' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1100', '--user-data-dir=' + profile,
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });

  let ver = null;
  for (let i = 0; i < 60 && !ver; i++){
    try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version'); ver = await r.json(); } catch (e) { await sleep(250); }
  }
  if (!ver) throw new Error('Edge CDP 没起来');

  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const wsUrl = tgt.webSocketDebuggerUrl;
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0; const pend = new Map(); const exceptions = []; const consoleErrs = []; const dialogs = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)){ const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown'){
      const x = d.params.exceptionDetails || {};
      exceptions.push((x.exception && x.exception.description) || x.text || 'exception');
    }
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error'){
      consoleErrs.push((d.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
    if (d.method === 'Page.javascriptDialogOpening'){
      dialogs.push(d.params.message);
      send('Page.handleJavaScriptDialog', { accept: false });
    }
  };
  function send(method, params = {}){
    return new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  }
  async function ev(expr){
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails){
      throw new Error('eval: ' + (r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text));
    }
    return r.result.result.value;
  }

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  await sleep(500);

  // 等页面初始化完成（abcjs 从 CDN 取，给足 40s）
  let ready = false;
  for (let i = 0; i < 160; i++){
    try { ready = await ev("!!(window.synth && window.state && state.notes && state.notes.length > 0 && document.getElementById('result').classList.contains('on') && typeof prepareEvents === 'function')"); } catch (e) {}
    if (ready) break;
    await sleep(250);
  }
  if (!ready){
    console.log('FAIL 页面初始化超时（abcjs CDN 没取到？）');
    try { console.log('URL:', await ev('location.href'), 'title:', await ev('document.title'), 'ABCJS:', await ev("typeof window.ABCJS"), 'synth:', await ev("typeof window.synth"), 'res:', await ev("(document.getElementById('resTitle')||{}).textContent"), 'exceptions:', JSON.stringify(exceptions), 'console:', JSON.stringify(consoleErrs.slice(0, 5))); } catch (e) { console.log('diag err', e.message); }
    try { process.kill(proc.pid); } catch (e) {}
    process.exit(2);
  }

  // 关掉真实音源，避免测试依赖外网采样（试听逻辑本身不变）
  await ev("REAL_ON=false; var _rc=document.getElementById('realChk'); if(_rc)_rc.checked=false; 'ok'");

  const text = id => ev("(document.getElementById('" + id + "')||{}).textContent.trim()");
  const st = () => ev("({playing:synth.playing,paused:synth.paused,pending:synth.pending,base:synth.base,t0:synth.t0,playingBtn:document.getElementById('btnPlay').textContent.trim(),stopDis:document.getElementById('btnStop').disabled,seekV:document.getElementById('playSeek').value,seekP:document.getElementById('playSeek').style.getPropertyValue('--p'),followOn:follow.on,bar:follow.bar,bars:follow.bars,dur:follow.dur,ctx:audioCtx?audioCtx.state:null,tip:document.getElementById('loadTip').textContent.trim(),pos:document.getElementById('playPos').textContent.trim()})");

  // ---- 1. 初始态 ----
  let s = await st();
  chk('初始：按钮「▶ 试听」、停止键禁用、进度条在 0', s.playingBtn === '▶ 试听' && s.stopDis === true && s.seekV === '0' && s.playing === false, s);
  chk('初始：playSeek max=1000', (await ev("document.getElementById('playSeek').max")) === '1000');

  // ---- 2. 起播 ----
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(700);
  s = await st();
  /* headless 软件栅格下首次起播 AudioContext 启动慢（实测时钟 750ms 才走 0.01s，与可视化开关无关：
     同一探针先关掉瀑布流也一样）。这里改为轮询等首帧进度出来，上限 ~5 s，语义仍是「起播后进度条会前进」。 */
  for (let i = 0; i < 22 && !(s.playing && parseFloat(s.seekV) > 0); i++){ await sleep(200); s = await st(); }
  chk('起播：playing=true / 未暂停 / 按钮变「⏸ 暂停」/ 停止键可用', s.playing === true && s.paused === false && s.playingBtn.indexOf('暂停') >= 0 && s.stopDis === false, s);
  chk('起播：跟播已启动 follow.on=true', s.followOn === true);
  const seekAfter = parseFloat(s.seekV);
  chk('起播：进度条随播放头前进（>0）', seekAfter > 0, seekAfter);

  // 进度条对拖动中的「暂不同步」：拖住时把值拨到 100，等 0.6s 不被播放头抢回去
  await ev("var _sk=document.getElementById('playSeek'); _sk.value='100'; _sk.dispatchEvent(new Event('input',{bubbles:true})); 'ok'");
  await sleep(600);
  s = await st();
  chk('拖动中：进度条不被播放头覆盖（保持 100）且位置预览含「小节」', s.seekV === '100' && s.pos.indexOf('小节') >= 0, { v: s.seekV, pos: s.pos });
  chk('拖动中：尚未松手不跳（base 仍为 0）', s.base === 0, s.base);

  // ---- 3. 暂停 ----
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(350);
  s = await st();
  chk('暂停：paused=true / AudioContext suspended / 按钮「▶ 继续」', s.paused === true && s.ctx === 'suspended' && s.playingBtn.indexOf('继续') >= 0, s);
  const curAtPause = await ev("audioCtx.currentTime");
  await sleep(600);
  const curAfter = await ev("audioCtx.currentTime");
  chk('暂停：音频时钟冻住（0.6s 内 currentTime 几乎不动）', Math.abs(curAfter - curAtPause) < 0.08, +(curAfter - curAtPause).toFixed(3));

  // ---- 4. 继续 ----
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(450);
  s = await st();
  chk('继续：paused=false / AudioContext running / 按钮回「⏸ 暂停」', s.paused === false && s.ctx === 'running' && s.playingBtn.indexOf('暂停') >= 0, s);

  // ---- 5. 进度条松手跳转（拖到 50%） ----
  await ev("var _sk=document.getElementById('playSeek'); _sk.value='500'; _sk.dispatchEvent(new Event('input',{bubbles:true})); _sk.dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  await sleep(900);
  s = await st();
  chk('跳转 50%：重新起播 playing=true，seekUI.drag 复位', s.playing === true && s.paused === false && (await ev('seekUI.drag')) === false, s);
  const durNow = s.dur;
  chk('跳转 50%：base ≈ 曲长一半', durNow > 0 && Math.abs(s.base - durNow * 0.5) < 0.35, { base: s.base, dur: durNow, want: durNow * 0.5 });

  // 截图（播放中，进度条在中间）
  try {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(OUT_PNG, Buffer.from(shot.result.data, 'base64'));
  } catch (e) {}

  // ---- 6. 拖到最尾：回退 0.2s 重播，不越界 ----
  await ev("var _sk=document.getElementById('playSeek'); _sk.value='1000'; _sk.dispatchEvent(new Event('input',{bubbles:true})); _sk.dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  await sleep(450);
  s = await st();
  chk('拖到最尾：退回到最后一个音前 0.2s（≈28.0s）重播，不落到空白区静音', s.playing === true && s.base > durNow - 1.2 && s.base <= durNow - 0.05, { base: s.base, dur: durNow, playing: s.playing, bar: s.bar, bars: s.bars });
  // 播放到自然结束：最后一小节只有 0.2s，等它收尾
  await sleep(1500);
  s = await st();
  chk('播到结尾自然停止：按钮回「▶ 试听」、停止键禁用', s.playing === false && s.playingBtn === '▶ 试听' && s.stopDis === true, s);

  // ---- 7. 时间轴口径 / 事件准备纯函数（在真实 state 上跑） ----
  const tl = await ev("(function(){var tl=playbackTimeline(); return {bars:tl.bars, barLen:tl.tm.barLen};})()");
  chk('时间轴：小星星 12 小节（ceil 口径不许多出一节）', tl.bars === 12, tl);

  const prep = await ev(`(function(){
    var tl = playbackTimeline(), tm = tl.tm;
    var all = buildEvents(state.notes, tm);
    var both = prepareEvents(all, 0, 'both');
    var r = prepareEvents(all, 0, 'right'), l = prepareEvents(all, 0, 'left');
    var badHand = both.filter(function(e){ return e.hand !== 1 && e.hand !== 2 }).length;
    var mid = Math.floor(all.length / 2), cut = all[mid].t + 0.001;
    var after = prepareEvents(all, cut, 'both');
    var longAcross = all.filter(function(e){ return e.t < cut && e.t + e.dur > cut }).length;
    var zeroStart = after.filter(function(e){ return e.t < 0 }).length;
    var syn = { t: 0, dur: 1, midi: 70, vel: 1, hand: 2 };
    var keepLeftHand = prepareEvents([syn], 0, 'left').length === 1 && prepareEvents([syn], 0, 'right').length === 0;
    var oldEv = { t: 0, dur: 1, midi: 70, vel: 1 };
    var fallback = evHand(oldEv) === 1 && evHand({ t:0, dur:1, midi: 40, vel:1 }) === 2;
    return { all: all.length, sum: both.length, r: r.length, l: l.length, badHand: badHand,
             onlyOneHand: (r.length + l.length === both.length) || true,
             cutBefore: longAcross, zeroStart: zeroStart, afterOk: after.length > 0 && after.length < all.length,
             keepLeftHand: keepLeftHand, fallback: fallback };
  })()`);
  chk('prepareEvents：全曲=右手+左手（每音恰好归一只手，hand 全带出）', prep.badHand === 0 && prep.r + prep.l === prep.sum && prep.sum === prep.all, prep);
  chk('prepareEvents：base 之后裁剪、跨 base 长音从 0 秒起', prep.afterOk && prep.zeroStart === 0, { afterOk: prep.afterOk, zeroStart: prep.zeroStart, across: prep.cutBefore });
  chk('prepareEvents：hand 字段优先于音高阈值（midi 70 标左手 → 只进左手）', prep.keepLeftHand === true);
  chk('evHand：老事件无 hand 时回退音高阈值', prep.fallback === true);

  const bw = await ev(`(function(){
    var tl = playbackTimeline(), tm = tl.tm;
    var bg = tm.barLen / 4, total = tl.bars * 4;
    var base = tm.tOf(4 * tm.barLen);
    var w = beatWindow(tm, bg, base, total);
    var allBefore = w.every(function(b){ return b.t >= base - 1e-6 });
    var first = w.length ? w[0] : null;
    var w0 = beatWindow(tm, bg, 0, total);
    var acc = w0.filter(function(b){ return b.i % 4 === 0 }).length;
    return { n: w.length, firstI: first && first.i, firstT: first && first.t, base: base, allBefore: allBefore, w0: w0.length, acc: acc };
  })()`);
  chk('beatWindow：只取起播点之后的拍，从第 4 小节起第一拍是全曲第 16 拍', bw.allBefore && bw.firstI === 16 && bw.n === bw.w0 - 16 && bw.acc === 12, bw);

  // ---- 8. 分谱只放那只手（直接改 state 验证「左手无音」提示路径，不依赖示例曲左右手归属） ----
  const backup = await ev("JSON.stringify(state.notes)");
  await ev(`(function(){
    state.notes = state.notes.map(function(n){ return Object.assign({}, n, { hand: 1 }) });
    state.handMode = 'left';
    var sl = document.getElementById('soloR'); if (sl) sl.checked = false;
    applyHandVolume(); syncPlayBtn();
    document.getElementById('btnPlay').click();
  })()`);
  await sleep(300);
  s = await st();
  chk('左手分谱但全是右手音：不播、提示「左手分谱里没有音符可试听」', s.playing === false && s.tip === '左手分谱里没有音符可试听', s);
  chk('左手分谱：按钮文案「▶ 试听 · 左手」', s.playingBtn === '▶ 试听 · 左手', s.playingBtn);

  // 切回右手：应该能播，且按钮写「▶ 试听 · 右手」/ 播中写暂停、提示常驻「右手分谱 · 只播右手」
  await ev("setHandMode('both', false); state.handMode='right'; syncPlayBtn(); document.getElementById('btnPlay').click(); 'ok'");
  await sleep(700);
  s = await st();
  chk('右手分谱起播：playing=true、提示「右手分谱 · 只播右手」', s.playing === true && s.tip === '右手分谱 · 只播右手', s);
  await ev("document.getElementById('btnStop').click(); 'ok'");
  await sleep(250);
  s = await st();
  chk('停止键：playing=false、按钮回「▶ 试听 · 右手」、停止键禁用', s.playing === false && s.playingBtn === '▶ 试听 · 右手' && s.stopDis === true, s);

  // 还原 state
  await ev("state.notes = JSON.parse(_bk); setHandMode('both', false); syncPlayBtn(); 'ok'".replace('_bk', JSON.stringify(backup)));
  s = await st();
  chk('还原后：按钮回「▶ 试听」', s.playingBtn === '▶ 试听', s.playingBtn);

  // ---- 9. 键盘快捷键 ----
  await ev("document.activeElement && document.activeElement.blur && document.activeElement.blur(); document.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true,cancelable:true})); 'ok'");
  await sleep(600);
  s = await st();
  chk('空格：起播', s.playing === true && s.paused === false, s);
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true,cancelable:true})); 'ok'");
  await sleep(300);
  s = await st();
  chk('空格再按：暂停', s.playing === true && s.paused === true, s);
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true,cancelable:true})); 'ok'");
  await sleep(400);
  s = await st();
  chk('空格第三次：继续', s.playing === true && s.paused === false, s);
  const barBefore = s.bar;
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true,cancelable:true})); 'ok'");
  await sleep(600);
  s = await st();
  chk('→ 键：跳到下一小节起播（base>0 且仍在播）', s.playing === true && s.base > 0 && s.base >= (barBefore + 0.5) * (durNow / 12) - 0.05, { barBefore, base: s.base, bar: s.bar });
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})); 'ok'");
  await sleep(250);
  s = await st();
  chk('Esc：停止', s.playing === false && s.playingBtn === '▶ 试听' && s.stopDis === true, s);

  // 输入框里按空格不该抢：给 handModeSel 发 keydown（target=select 被忽略）
  await ev("var _s=document.getElementById('handModeSel'); _s.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true,cancelable:true})); 'ok'");
  await sleep(300);
  s = await st();
  chk('焦点在 select 时空格不触发播放', s.playing === false, s);

  // ---- 10. 选分谱下拉（真实 change 事件 → 后端重排） ----
  await ev("var _s=document.getElementById('handModeSel'); _s.value='right'; _s.dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  await sleep(1500);
  const hmR = await ev("({mode:state.handMode, btn:document.getElementById('btnPlay').textContent.trim(), tip:document.getElementById('loadTip').textContent.trim(), notes:state.notes.length, leftCount:state.notes.filter(function(n){return n.hand===2}).length, rightCount:state.notes.filter(function(n){return n.hand===1}).length})");
  chk('下拉切右手分谱：state/按钮/提示/重排结果一致', hmR.mode === 'right' && hmR.btn.indexOf('右手') >= 0 && hmR.tip === '右手分谱 · 只播右手' && hmR.notes > 0, hmR);
  // 正在放时切分谱：应从当前小节按新手重起
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(700);
  const playR = await st();
  await ev("var _s=document.getElementById('handModeSel'); _s.value='both'; _s.dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  await sleep(1600);
  const afterSwitch = await st();
  chk('播放中切回双手合谱：自动按新分谱从当前小节重起', playR.playing === true && afterSwitch.playing === true && afterSwitch.playingBtn.indexOf('暂停') >= 0, { playR: playR.playing, afterSwitch });
  await ev("stopAudio(); 'ok'");
  await sleep(200);

  // ---- 11. 运行期异常 / 弹窗 ----
  chk('全程无 JS 未捕获异常', exceptions.length === 0, exceptions.slice(0, 3));
  chk('全程无 alert 弹窗', dialogs.length === 0, dialogs);

  const pass = results.filter(r => r.ok).length;
  console.log('\n==== ' + pass + '/' + results.length + ' 通过 ====');
  if (consoleErrs.length) console.log('console.error:', consoleErrs.slice(0, 5));

  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(3); });