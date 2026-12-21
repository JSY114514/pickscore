/* v0.32.0 瀑布流 2.0 真页面测试（Edge headless + CDP）
   1) 画布 380 高 / 琴键条 64（桌面），所有离屏资源预渲染就绪（bg / strip / lit×4 / sprites×8 / glow×2 / topFade / hitGrad）
   2) 播放中每帧零昂贵调用：wfDraw 内不新建 Canvas 渐变、不设置 shadowBlur、不调 getContext/getElementById
      （打桩计数：createLinearGradient / createRadialGradient 计数为 0，shadowBlur 赋值次数为 0，addClass 无）
   3) 密集谱（每格一个 4 音和弦）播放 2.5 s：wfDraw 平均 < 3 ms、P95 < 6 ms、最坏 < 12 ms；帧间隔无 > 250ms 的卡顿
   4) 击键闪光：起音后 0~0.16 s 内键面出现白色提亮像素，0.22 s 后消失
   5) 顶部渐隐存在（音符从暗处浮出）：最上 4 行像素比下方 40px 处更接近背景色
   6) followWarmPages：长谱（>4 页）开播前把接下来 3 页提前排好（_done）
   7) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9357;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v32w_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'
  ], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; }
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push((x.exception && x.exception.description) || x.text || 'exc'); }
  };
  const send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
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

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && document.getElementById('wfCv') && wf.idleShot === true && wf.sprites)"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  chk('页面加载完成，瀑布流资源已建立', await ev("!!(wf.sprites && wf.bg && wf.strip && wf.blacks && wf.lit && wf.glow && wf.topFade && wf.hitGrad)"));

  // ============ 1. 几何 / 资源 ============
  let s = await ev("(function(){ var cv=document.getElementById('wfCv'); return { w:cv.clientWidth, h:cv.clientHeight, bw:cv.width, bh:cv.height, dpr:wf.dpr, kh:wf.keyH, speed:wf.speed, look:wf.look, geom:wf.geom.ww } })()");
  chk('画布 380 高、后备缓冲 = CSS×dpr', s.h === 380 && s.bw === Math.round(s.w * s.dpr) && s.bh === Math.round(s.h * s.dpr), s);
  chk('琴键条 64 高、下落速度 170、look=(H−keyH)/170', s.kh === 64 && s.speed === 170 && Math.abs(s.look - (380 - 64) / 170) < 1e-9, s);
  s = await ev("(function(){ var sp=wf.sprites, ok=0, n=0; ['R','L'].forEach(function(h){ ['w0','w1','b0','b1'].forEach(function(k){ n++; if (sp[h][k] && sp[h][k].cv.width>2 && sp[h][k].cv.height>10) ok++; }) }); var lit=0; ['Rw','Lw','Rb','Lb'].forEach(function(k){ if (wf.lit[k] && wf.lit[k].width>2) lit++; }); return { sp:ok, spn:n, lit:lit, glow:!!(wf.glow.R && wf.glow.L), bgw:wf.bg.width, bgh:wf.bg.height, tf:wf.topFade.width, hit:(wf.hitGrad && wf.hitGrad.addColorStop) ? 1 : 0, strip:(wf.strip && wf.strip.width>100) ? 1 : 0, blacks:(wf.blacks && wf.blacks.width>100) ? 1 : 0 }; })()");
  chk('离屏资源：音符精灵 8/8、点亮键 4/4、柔光 2、背景(996×380)/顶渐隐/琴条/命中线渐变齐全', s.sp === 8 && s.spn === 8 && s.lit === 4 && s.glow && s.bgw > 100 && s.bgh === 380 && s.tf > 0 && s.hit === 1 && s.strip === 1 && s.blacks === 1, s);

  // ============ 打桩：逐帧昂贵调用计数 + wfDraw 耗时 ============
  await ev(`(function(){
    if (window.__wfp) return 'ok';
    var W = window.__wfp = { lin: 0, rad: 0, shadow: 0, getCtx: 0, byId: 0 };
    var P = CanvasRenderingContext2D.prototype;
    var ol = P.createLinearGradient; P.createLinearGradient = function(){ W.lin++; return ol.apply(this, arguments) };
    var or = P.createRadialGradient; P.createRadialGradient = function(){ W.rad++; return or.apply(this, arguments) };
    var d = Object.getOwnPropertyDescriptor(P, 'shadowBlur');
    Object.defineProperty(P, 'shadowBlur', { get: d.get, set: function(v){ if (v) W.shadow++; return d.set.call(this, v) }, configurable: true });
    var ogc = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(){ W.getCtx++; return ogc.apply(this, arguments) };
    var obi = document.getElementById.bind(document);
    document.getElementById = function(id){ if (id === 'wfCv') W.byId++; return obi(id) };
    window.__wfT = []; var ow = wfDraw;
    wfDraw = function(a, b){ var t = performance.now(); var r = ow(a, b); window.__wfT.push(performance.now() - t); return r; };
    W.reset = function(){ W.lin = 0; W.rad = 0; W.shadow = 0; W.getCtx = 0; W.byId = 0; window.__wfT.length = 0; };
    return 'ok';
  })()`);

  // ============ 2/3. 密集谱播放：每格(0.125s)一个 4 音和弦，跨 8 度 ============
  const dense = [];
  for (let k = 0; k < 96; k++) for (const m of [36 + (k % 12), 48 + (k % 7), 60 + (k % 5) * 2, 72 + (k % 9)]) dense.push({ start: k, dur: 4, midi: m, vel: 80 });
  await ev("(function(){ stopAudio(); state.notes=" + JSON.stringify(dense) + "; state.bpm=120; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; synth.timbre='piano'; REAL_ON=false; state.pedals=[]; vkbRender(); wfRender(); return 1 })()");
  await ev("playNoteSequence(); 'ok'");
  chk('密集谱起播成功', await waitFor("synth.playing === true", 5000));
  await ev("__wfp.reset(); 'ok'");
  const perf = await ev("new Promise(function(res){ var dt=[], last=0, t0=performance.now(); function f(now){ if (last) dt.push(now-last); last=now; if (now - t0 < 2600) requestAnimationFrame(f); else { var t=window.__wfT.slice(); dt=dt.slice(2); t.sort(function(a,b){return a-b}); dt.sort(function(a,b){return a-b}); function pc(a,p){ return a[Math.min(a.length-1, Math.floor(a.length*p))] } function sum(a){ var s=0; for(var i=0;i<a.length;i++) s+=a[i]; return s } res({ draws:t.length, mean:+(sum(t)/t.length).toFixed(2), p95:+pc(t,.95).toFixed(2), max:+t[t.length-1].toFixed(2), frames:dt.length, dtMax:+dt[dt.length-1].toFixed(1), dtOver250:dt.filter(function(x){return x>250}).length, lin:window.__wfp.lin, rad:window.__wfp.rad, shadow:window.__wfp.shadow, getCtx:window.__wfp.getCtx, byId:window.__wfp.byId, act: wf.act.length }); } } requestAnimationFrame(f); })");
  chk('播放中有实际绘制（≥ 8 帧）', perf.draws >= 8, perf);
  chk('wfDraw 每帧不做昂贵操作：新建渐变 0、shadowBlur 0、getContext 0、按 id 查画布 0', perf.lin === 0 && perf.rad === 0 && perf.shadow === 0 && perf.getCtx === 0 && perf.byId === 0, perf);
  chk('密集谱 wfDraw 耗时：平均 < 3ms、P95 < 6ms、最坏 < 12ms', perf.mean < 3 && perf.p95 < 6 && perf.max < 12, perf);
  chk('采样 2.6s 帧间隔无 > 250ms 的卡顿帧', perf.dtOver250 === 0, perf);
  await ev("stopAudio(); 'ok'");
  await sleep(120);

  // ============ 4. 击键闪光：起音后键面白亮 → 之后消失 ============
  await ev("(function(){ stopAudio(); state.notes=[{start:0,dur:8,midi:60,vel:80}]; state.bpm=120; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; REAL_ON=false; state.pedals=[]; vkbRender(); wfRender(); return 1 })()");
  await ev("playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true && audioCtx.currentTime - synth.t0 > 0.0", 5000);
  const flash = await ev(`new Promise(function(res){
    var cv=document.getElementById('wfCv'), c=cv.getContext('2d');
    var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight, hitY=cv.clientHeight-wf.keyH, k=wf.geom.keys[60];
    var x=Math.round((k.x+k.w/2)*sx), y=Math.round((hitY+wf.keyH*0.3)*sy);
    var out=[]; var n=0;
    var iv=setInterval(function(){
      var rel=audioCtx.currentTime - synth.t0;
      var d=c.getImageData(x,y,1,1).data;
      // 取同一帧 wfDraw 刚画完（lastRel）时键面 30% 处的像素亮度：起音当帧带白色提亮 → r 通道更高
      out.push({ rel:+rel.toFixed(3), lastRel:+((wf.lastRel==null?-9:wf.lastRel)).toFixed(3), r:d[0], g:d[1], b:d[2] });
      if (++n>=46 || (!synth.playing && n>8)){ clearInterval(iv); res(out); }
    }, 18);
  })`);
  const litF = flash.filter(f => f.lastRel >= 0.0 && f.lastRel < 0.16);
  const later = flash.filter(f => f.lastRel >= 0.24 && f.lastRel < 0.6);
  const meanR = a => a.reduce((s, f) => s + f.r, 0) / Math.max(1, a.length);
  chk('起音后 0~0.16 s 键面被白色提亮（r 通道峰值比稳态高 ≥ 25）', litF.length > 0 && later.length > 0 &&
     Math.max.apply(null, litF.map(f => f.r)) >= Math.max.apply(null, later.map(f => f.r)) + 25 &&
     litF.filter(f => f.r >= later[0].r + 25).length >= 2, { lit: litF.map(f => f.r), later: later.map(f => f.r) });
  chk('0.24 s 后闪光消失（键面回到薄荷绿底色，r < 170）', later.length > 0 && later.every(f => f.r < 170), later.slice(0, 3));
  await ev("stopAudio(); 'ok'");
  await sleep(120);

  // ============ 5. 顶部渐隐（播放中）：音符从暗处浮出，不在上沿硬切 ============
  // bpm 60 → 1 格 0.25s；dur 16 = 4s 长音，rel≈0.1 时顶端远超画布上沿 → 顶部应被渐隐压回背景色，60px 处是亮音符
  await ev("(function(){ stopAudio(); state.notes=[{start:0,dur:16,midi:64,vel:80}]; state.bpm=60; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; REAL_ON=false; state.pedals=[]; vkbRender(); wfRender(); return 1 })()");
  await ev("playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true && wf.lastRel != null && audioCtx.currentTime - synth.t0 > 0.06", 5000);
  s = await ev("(function(){ var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var k=wf.geom.keys[64]; var x=Math.round((k.x+k.w/2)*sx); function px(cy){ var d=c.getImageData(x, Math.round(cy*sy), 1, 1).data; return [d[0],d[1],d[2]]; } return { top:px(2), y60:px(60), lastRel:wf.lastRel }; })()");
  chk('顶部 3px 被渐隐压回背景色（|r−15|≤14 且 |b−56|≤24），60px 处仍是亮音符（g ≥ 170）', Math.abs(s.top[0] - 15) <= 14 && Math.abs(s.top[2] - 56) <= 24 && s.y60[1] >= 170, s);
  await ev("stopAudio(); 'ok'");
  await sleep(120);

  // ============ 6. followWarmPages：长谱提前排好接下来几页 ============
  let abc = "X:1\nT:warm\nM:4/4\nL:1/4\nK:C\n";
  for (let i = 0; i < 48; i++) abc += "CDEF GABc | CDEF GABc | CDEF GABc | CDEF GABc |\n";
  await ev("(function(){ stopAudio(); state.view='staff'; })(); 'ok'");
  await ev("renderScore(" + JSON.stringify(abc) + "); 'ok'");
  await sleep(250);
  const before = await ev("(function(){ var h=document.getElementById('staffView'); var d=[]; for (var i=0;i<h.children.length;i++) if (h.children[i]._done) d.push(i); return { pages:h.children.length, done:d }; })()");
  await ev("followLayout(); followWarmPages(0); 'ok'");
  await sleep(900);
  const after = await ev("(function(){ var h=document.getElementById('staffView'); var d=[]; for (var i=0;i<h.children.length;i++) if (h.children[i]._done) d.push(i); return { pages:h.children.length, done:d, seq:follow.seq.length, pg0: follow.seq[0] && follow.seq[0].page, barPerPage: (pageMeta[0].map[1]||[]).length }; })()");
  chk('长谱多页（≥ 4 页）', after.pages >= 4, { before: before.pages, after: after.pages });
  chk('followWarmPages(0)：前 3 页（0/1/2）都被提前排好（_done）', after.done.indexOf(0) >= 0 && after.done.indexOf(1) >= 0 && after.done.indexOf(2) >= 0, after);

  // ============ 7. v0.32.1：关掉后入口不能消失 —— 标题栏和勾选框留着，能再点开 ============
  s = await ev(`(function(){
    var wfChk=document.getElementById('wfChk'), wfCv=document.getElementById('wfCv');
    wfChk.checked=false; wfChk.dispatchEvent(new Event('change',{bubbles:true}));
    var r=wfChk.getBoundingClientRect(), lab=wfChk.closest('label').getBoundingClientRect();
    var s1={ on:wf.on, off:document.getElementById('wfWrap').classList.contains('off'), cvDisp:getComputedStyle(wfCv).display, chkW:Math.round(r.width), chkH:Math.round(r.height), labW:Math.round(lab.width), ls:localStorage.getItem('ps_wfOn') };
    wfChk.click();
    var s2={ on:wf.on, off:document.getElementById('wfWrap').classList.contains('off'), cvDisp:getComputedStyle(wfCv).display, cvH:wfCv.clientHeight, ls:localStorage.getItem('ps_wfOn') };
    var vkbChk=document.getElementById('vkbChk'), vkbBox=document.getElementById('vkb');
    vkbChk.checked=false; vkbChk.dispatchEvent(new Event('change',{bubbles:true}));
    var vr=vkbChk.getBoundingClientRect(), vlab=vkbChk.closest('label').getBoundingClientRect();
    var s3={ on:vkb.on, off:document.getElementById('vkbWrap').classList.contains('off'), boxDisp:getComputedStyle(vkbBox).display, chkW:Math.round(vr.width), chkH:Math.round(vr.height), labW:Math.round(vlab.width), ls:localStorage.getItem('ps_vkbOn') };
    vkbChk.click();
    var s4={ on:vkb.on, off:document.getElementById('vkbWrap').classList.contains('off'), boxDisp:getComputedStyle(vkbBox).display, keys:document.querySelectorAll('#vkb .pk').length };
    var w=document.getElementById('vkbWrap'); w.classList.add('sticky'); vkbSetOn(false,false); var s5={ sticky:w.classList.contains('sticky') }; vkbSetOn(true,false);
    return { s1:s1, s2:s2, s3:s3, s4:s4, s5:s5 };
  })()`);
  chk('取消勾选瀑布流：画布收掉但「显示瀑布流」勾选框仍可见（标签 >60px、勾选框 ≥10×10px）', s.s1.on === false && s.s1.off === true && s.s1.cvDisp === 'none' && s.s1.chkW >= 10 && s.s1.chkH >= 10 && s.s1.labW > 60 && s.s1.ls === '0', s.s1);
  chk('再点勾选框就能开回瀑布流（不用刷新）', s.s2.on === true && s.s2.off === false && s.s2.cvDisp === 'block' && s.s2.cvH > 0 && s.s2.ls === '1', s.s2);
  chk('取消勾选试听键盘：键盘收掉但「显示键盘」勾选框仍可见（标签 >60px）', s.s3.on === false && s.s3.off === true && s.s3.boxDisp === 'none' && s.s3.chkW >= 10 && s.s3.chkH >= 10 && s.s3.labW > 60 && s.s3.ls === '0', s.s3);
  chk('再点勾选框就能开回试听键盘（88 键仍在）', s.s4.on === true && s.s4.off === false && s.s4.boxDisp === 'block' && s.s4.keys === 88, s.s4);
  chk('关掉试听键盘会取消吸底（标题栏不悬在屏幕底部）', s.s5.sticky === false, s.s5);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== v0.32 瀑布流 2.0 ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });