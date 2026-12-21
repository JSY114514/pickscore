/* v0.33.3 真页面测试（Edge headless + CDP）：跟播自动翻页滚动不再和用户抢滚动条
   1) 看瀑布流（滚到底部）时：曲子翻页不会把页面强行滚回谱面；follow.auto=false、follow.page 正常翻页
   2) 用户把跟播页滚回窗口上半部：follow.auto 自动恢复 true
   3) 恢复后翻页照常自动滚进视野（程序滚出来的 scroll 不误判为用户滚动）
   4) 滚轮：立刻暂停自动滚动（follow.auto=false）
   5) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9361;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v33scroll_' + Date.now()),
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
    while (Date.now() - t0 < (ms || 8000)) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(iv || 60); }
    return false;
  }
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };

  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: TARGET });
  const ready = await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof followPaint === 'function' && typeof follow === 'object' && document.getElementById('staffView').children.length >= 2 && (follow.seq || []).length > 0)", 40000, 200);
  if (!ready) {
    // follow.seq 可能在开播时才建：先点一次播放再停
    await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof follow === 'object' && document.getElementById('staffView').children.length >= 2)", 40000, 200);
    await ev("(function(){ try { playNoteSequence(); } catch(e){} return 'ok' })()");
    await waitFor("(follow.seq || []).length > 0 && synth.playing === true", 8000, 80);
    await ev("stopAudio(); 'ok'");
    await sleep(150);
  }
  const base = await ev("(function(){ var sv=document.getElementById('staffView'); return { pages: pageMeta.length, seq: follow.seq.length, hasAuto: ('auto' in follow) } })()");
  chk('页面加载完成，多页谱面 + follow.auto 字段存在', base.pages >= 2 && base.seq > 0 && base.hasAuto === true, base);

  // ============ 1. 滚到底部看瀑布流，再开播：翻页不许把人拽回谱面 ============
  // 模拟用户滚到底部（看瀑布流）：滚轮事件 + 页面滚动
  await ev("window.scrollTo(0, document.documentElement.scrollHeight); window.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, bubbles: true })); 'ok'");
  await sleep(250);
  const atBottom = await ev("({ y: Math.round(window.scrollY), max: Math.round(document.documentElement.scrollHeight - window.innerHeight), auto: follow.auto })");
  chk('滚到底部（看瀑布流）即暂停自动跟滚：follow.auto=false', atBottom.auto === false && atBottom.y >= atBottom.max - 4, atBottom);

  // 从第 0 页倒数第 2 小节开播 → 很快翻到第 1 页
  const startBar = await ev("(function(){ var n=((pageMeta[0].map||{})[1]||[]).length; return Math.max(0, n - 2) })()");
  await ev("(function(){ seekPlaybackBar(" + startBar + "); return 'ok' })()");
  const turning = await waitFor("synth.playing === true && follow.on === true && follow.page >= 1", 20000, 80);
  await sleep(350);   // 给 smooth scroll（如果有人误触发）足够时间跑出来
  const afterTurn = await ev("({ page: follow.page, y: Math.round(window.scrollY), max: Math.round(document.documentElement.scrollHeight - window.innerHeight), auto: follow.auto })");
  chk('翻到第 1 页后页面仍停在底部（没被强行滚回谱面）', turning && afterTurn.page >= 1 && afterTurn.y >= afterTurn.max - 6, afterTurn);
  await ev("stopAudio(); 'ok'");
  await sleep(120);

  // ============ 2. 用户滚回谱面 → 自动跟滚恢复 ============
  await ev("(function(){ var el=document.getElementById('staffView').children[1]; var top=el.getBoundingClientRect().top + window.scrollY; window.scrollTo(0, Math.max(0, top - 90)); return 'ok' })()");
  await sleep(200);
  // 手动驱动一次 followPaint（真实播放中由 rAF 每帧调用）
  await ev("(function(){ var b=-1; for (var i=0;i<follow.seq.length;i++){ if (follow.seq[i].page===1){ b=i; break } } if (b>=0) followPaint(b, 0); return 'ok' })()");
  const rearmed = await ev("(function(){ var r=document.getElementById('staffView').children[1].getBoundingClientRect(); return { auto: follow.auto, top: Math.round(r.top) } })()");
  chk('用户把跟播页滚回窗口上半部：follow.auto 自动恢复 true', rearmed.auto === true && rearmed.top >= 32 && rearmed.top <= 900 * 0.45, rearmed);

  // ============ 3. 恢复后对照：视口在别的页时，翻页照常自动滚进视野 ============
  await sleep(120);
  const beforeAuto = await ev("Math.round(window.scrollY)");
  // 直接让跟播跳到第 0 页（当前视口在第 1 页，第 0 页在视口上方）
  await ev("(function(){ var b=0; for (var i=0;i<follow.seq.length;i++){ if (follow.seq[i].page===0){ b=i; break } } followPaint(b, 0); return 'ok' })()");
  await sleep(800);
  const afterAuto = await ev("(function(){ var r=document.getElementById('staffView').children[0].getBoundingClientRect(); return { y: Math.round(window.scrollY), top: Math.round(r.top), bot: Math.round(r.bottom), auto: follow.auto, vh: window.innerHeight } })()");
  chk('自动跟滚恢复：翻页时页 0 被滚进视野，程序滚动不误判为用户滚动（auto 仍为 true）',
      afterAuto.auto === true && afterAuto.top < afterAuto.vh - 40 && afterAuto.bot > 40 && Math.abs(afterAuto.y - beforeAuto) > 30, afterAuto);

  // ============ 4. 滚轮事件：立刻暂停自动滚动 ============
  await ev("(function(){ window.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true })); return 'ok' })()");
  await sleep(60);
  chk('滚轮事件立刻暂停自动滚动（follow.auto=false）', (await ev("follow.auto")) === false);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== v0.33.3 跟播滚动 不与用户抢滚动条 ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();