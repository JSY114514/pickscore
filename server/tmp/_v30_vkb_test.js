/* v0.30.0 试听键盘（虫虫钢琴式按键可视化）真页面测试（Edge headless + CDP）
   1) 键盘渲染：白键 / 黑键数量、音域覆盖全部音符、白键 C 标注
   2) 真播放：亮键 = 当前正在发声的音（右手 hr 薄荷绿）；自然播完 / 停止后全灭、吸底取消
   3) 左手 hl 蓝色：同刻双音一右一左
   4) 只右分谱：左手音不亮
   5) 点琴键试音：pianoTap 被调用 + press 高亮
   6) 显示 / 隐藏开关 + localStorage 持久化
   7) 音域变化后键盘重画
   8) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9351;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v30_' + Date.now()),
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
      await sleep(60);
    }
    return false;
  }
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }
  const setScore = (notes, bpm) => ev("(function(){ stopAudio(); state.notes=" + JSON.stringify(notes) + "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; REAL_ON=false; vkbRender(); })(); 'ok'");

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && document.getElementById('vkb'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  chk('页面加载完成 + #vkb 存在', await ev("!!(document.getElementById('vkb') && document.getElementById('vkbChk'))"));
  await waitFor("document.querySelectorAll('#vkb .pk').length > 10", 4000);

  // ============ 1. 键盘渲染 ============
  let s = await ev("(function(){ var w=document.querySelectorAll('#vkb .wk').length, b=document.querySelectorAll('#vkb .bk').length; return { w:w, b:b, lo:vkb.lo, hi:vkb.hi, range:document.getElementById('vkbRange').textContent }; })()");
  chk('示例曲（C4–A4）音域 48–96（C3–C7）：29 白键 + 20 黑键', s.lo === 48 && s.hi === 96 && s.w === 29 && s.b === 20, s);
  chk('音域文字显示 C3 – C7 · 29 白键', /C3\s*–\s*C7/.test(s.range) && /29/.test(s.range), s.range);
  chk('C 白键有标注（C3–C7）', JSON.stringify(await ev("Array.from(document.querySelectorAll('#vkb .pk-lab')).map(function(e){return e.textContent})")) === JSON.stringify(['C3', 'C4', 'C5', 'C6', 'C7']));
  chk('全部音符 midi 都有对应琴键', await ev("state.notes.every(function(n){ return !!document.querySelector('#vkb .pk[data-m=\"'+n.midi+'\"]') })"));
  chk('黑键位置在白键交界处（校验 61 号键 left 落在 60 与 62 白键之间）', await ev("(function(){ function L(m){ return parseFloat(document.querySelector('#vkb .pk[data-m=\"'+m+'\"]').style.left) } return L(61) > L(60) && L(61) < L(62); })()"));

  // ============ 2. 真播放亮键（bpm120 四音 → 约 2.0 s 播完）============
  await setScore([{ start: 0, dur: 4, midi: 64, vel: 80 }, { start: 4, dur: 4, midi: 67, vel: 80 }, { start: 8, dur: 4, midi: 69, vel: 80 }, { start: 12, dur: 4, midi: 72, vel: 80 }], 120);
  await sleep(100);
  await ev("playNoteSequence(); 'ok'");
  chk('起播成功', await waitFor("synth.playing === true", 5000));
  chk('播放中键盘吸底（#vkbWrap.sticky）', await ev("document.getElementById('vkbWrap').classList.contains('sticky')"));
  chk('亮键排程 = 发声事件数（4）且都带 hand', await ev("(synth.keyEvs||[]).length === 4 && synth.keyEvs.every(function(e){ return e.hand === 1 || e.hand === 2 })"));
  const snaps = await ev("new Promise(function(res){ var out=[]; var n=0; var iv=setInterval(function(){ var rel=audioCtx.currentTime - synth.t0; var actual=Array.from(document.querySelectorAll('#vkb .pk.on')).map(function(el){return +el.getAttribute('data-m')}); var exp=[]; (synth.keyEvs||[]).forEach(function(e){ if(e.t<=rel+0.001 && e.e>rel-0.16 && e.hand===1) exp.push(e.midi) }); out.push({rel:rel,actual:actual,exp:exp,hr:document.querySelectorAll('#vkb .pk.on.hr').length, hl:document.querySelectorAll('#vkb .pk.on.hl').length}); if(++n>=70 || (!synth.playing && n>4)){ clearInterval(iv); res(out); } }, 50); })");
  const litSnaps = snaps.filter(x => x.actual.length > 0);
  const allMidis = [].concat.apply([], litSnaps.map(x => x.actual));
  const seen = Array.from(new Set(allMidis)).sort((a, b) => a - b);
  chk('播放期间有按键亮起（≥12 帧有亮键）', litSnaps.length >= 12, litSnaps.length);
  chk('四个音 64/67/69/72 都亮过', JSON.stringify(seen) === JSON.stringify([64, 67, 69, 72]), seen);
  chk('同一时刻最多亮 1 个键（单音旋律）', litSnaps.every(x => x.actual.length <= 1), litSnaps.map(x => x.actual.length));
  chk('每一帧亮键都在理论应亮集合里（exp 含 160ms 容差）', litSnaps.every(x => x.actual.every(m => x.exp.indexOf(m) >= 0)), litSnaps.filter(x => !x.actual.every(m => x.exp.indexOf(m) >= 0)).slice(0, 2));
  chk('全右手：亮键带 hr 类、无 hl 类', litSnaps.some(x => x.hr > 0) && litSnaps.every(x => x.hl === 0));
  chk('自然播完后停止（synth.playing=false）', await waitFor("!synth.playing && !synth.pending", 6000));
  await sleep(80);
  chk('停止后没有亮键 + sticky 取消', await ev("document.querySelectorAll('#vkb .pk.on').length === 0 && !document.getElementById('vkbWrap').classList.contains('sticky')"));

  // ============ 3. 左右手配色：同刻双音一右一左 ============
  await setScore([{ start: 0, dur: 4, midi: 72, vel: 80 }, { start: 0, dur: 4, midi: 48, vel: 80 }], 60);
  await ev("playNoteSequence(); 'ok'");
  chk('双音起播成功（bpm60）', await waitFor("synth.playing === true", 5000));
  await waitFor("audioCtx.currentTime - synth.t0 > 0.04", 3000);
  s = await ev("(function(){ function has(m,c){ var e=document.querySelector('#vkb .pk[data-m=\"'+m+'\"]'); return e.classList.contains(c) } return { r72:has(72,'on')&&has(72,'hr'), l48:has(48,'on')&&has(48,'hl'), r48:has(48,'hr'), l72:has(72,'hl') }; })()");
  chk('同刻双音：72 亮右手 hr（薄荷绿），48 亮左手 hl（天蓝）', s.r72 && s.l48 && !s.r48 && !s.l72, s);
  // 独奏「只右」实时生效：左手键灭
  await ev("(function(){ var c=document.getElementById('soloR'); c.checked=true; applyHandVolume(); })(); 'ok'");
  await sleep(120);
  chk('播放中勾「只右」：左手键立刻灭、右手键仍亮', await ev("!document.querySelector('#vkb .pk[data-m=\"48\"]').classList.contains('on') && document.querySelector('#vkb .pk[data-m=\"72\"]').classList.contains('on')"));
  await ev("document.getElementById('soloR').checked=false; applyHandVolume(); stopAudio(); 'ok'");
  await sleep(80);
  chk('停止后灭', await ev("document.querySelectorAll('#vkb .pk.on').length === 0"));

  // ============ 4. 只右分谱：左手音不亮 ============
  await ev("setHandMode('right', false); playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true", 5000);
  await waitFor("audioCtx.currentTime - synth.t0 > 0.04", 3000);
  s = await ev("(function(){ return { on:Array.from(document.querySelectorAll('#vkb .pk.on')).map(function(e){return +e.getAttribute('data-m')}), l48:document.querySelector('#vkb .pk[data-m=\"48\"]').classList.contains('on') }; })()");
  chk('只右分谱：只有 72 亮，左手 48 不亮', s.on.indexOf(72) >= 0 && !s.l48, s);
  await ev("stopAudio(); setHandMode('both', false); 'ok'");
  await sleep(80);

  // ============ 5. 点琴键试音 ============
  await ev("(function(){ window._tapN=0; if(!window._origTap){ window._origTap = window.pianoTap; window.pianoTap = function(m){ window._tapN++; return window._origTap(m); }; } })(); 'ok'");
  s = await ev("(function(){ var el=document.querySelector('#vkb .pk[data-m=\"67\"]'); el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); return { n:window._tapN, press:el.classList.contains('press') }; })()");
  chk('点琴键：pianoTap(67) 被调用 + press 高亮', s.n === 1 && s.press, s);
  await sleep(260);
  chk('press 高亮 180ms 后自动消失', await ev("!document.querySelector('#vkb .pk[data-m=\"67\"]').classList.contains('press')"));

  // ============ 6. 显示 / 隐藏开关 ============
  await ev("document.getElementById('vkbChk').click(); 'ok'");
  chk('取消勾选：键盘隐藏 + vkb.on=false + localStorage 记 0', await ev("document.getElementById('vkbWrap').classList.contains('off') && vkb.on === false && localStorage.getItem('ps_vkbOn') === '0'"));
  await ev("document.getElementById('vkbChk').click(); 'ok'");
  chk('重新勾选：键盘显示 + vkb.on=true + localStorage 记 1', await ev("!document.getElementById('vkbWrap').classList.contains('off') && vkb.on === true && localStorage.getItem('ps_vkbOn') === '1'"));

  // ============ 7. 音域变化后重画 ============
  s = await ev("(function(){ state.notes=[{start:0,dur:4,midi:24,vel:80},{start:0,dur:4,midi:96,vel:80}]; vkbRender(); return { lo:vkb.lo, hi:vkb.hi, w:document.querySelectorAll('#vkb .wk').length, has24:!!document.querySelector('#vkb .pk[data-m=\"24\"]'), has96:!!document.querySelector('#vkb .pk[data-m=\"96\"]') }; })()");
  chk('含 C1(24) 与 C7(96) 的新音域重画：对齐 C–C、至少 3 个八度、两端都有键', s.has24 && s.has96 && s.lo <= 24 && s.hi >= 96 && s.hi - s.lo >= 48 && s.lo % 12 === 0 && s.hi % 12 === 0, s);
  await ev("loadDemo(); 'ok'");
  chk('loadDemo 后恢复示例音域 48–96', await waitFor("vkb.lo === 48 && vkb.hi === 96", 4000));

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close() } catch (e) {}
  try { proc.kill() } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST_CRASH', e); process.exit(2); });