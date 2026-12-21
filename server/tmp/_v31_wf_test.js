/* v0.31.0 瀑布流试听 真页面测试（Edge headless + CDP）
   1) DOM / 画布尺寸 / 与「试听键盘」并存（两个独立功能都保留）
   2) 空闲静态预览（有谱：预览音符；无谱：提示文字）
   3) 真播放：音符下落（像素变化 + 上下两色像素）、正在发声的音提亮并在琴键条点亮
   4) 暂停冻结（画面不动）；停止回预览
   5) 独奏右手：左手（蓝）的音不画不亮
   6) 显示开关 + localStorage 持久化；关掉键盘不影响瀑布流
   7) 播放中换谱不报错 + 回到新谱预览
   8) 全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9352;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v31_' + Date.now()),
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
  const setScore = (notes, bpm) => ev("(function(){ stopAudio(); state.notes=" + JSON.stringify(notes) + "; state.bpm=" + bpm + "; state.tempos=null; state.gridTimes=null; state.timeSig={beats:4,unit:4}; state.gridSubdiv=4; state.abcMap=null; state.handMode='both'; state.handSpan=14; synth.speed=1; synth.loop=false; REAL_ON=false; vkbRender(); wfRender(); })(); 'ok'");

  // 帧快照：在页面里对一个播放段按 45ms 采样
  const SAMPLER = `new Promise(function(res){
    var out=[]; var n=0;
    var iv=setInterval(function(){
      var cv=document.getElementById('wfCv'), c=cv.getContext('2d');
      var rel=audioCtx.currentTime - synth.t0;
      var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight;
      var hitY=cv.clientHeight - wf.keyH, kh=wf.keyH, g=wf.geom;
      var up=c.getImageData(0,0,cv.width,Math.max(1,Math.round(hitY*sy))).data;
      var mint=0, blue=0, sum=0;
      for (var i=0;i<up.length;i+=4){
        var r=up[i], gg=up[i+1], b=up[i+2];
        sum += (r+gg+b) & 1023;
        if (gg>150 && gg-r>50 && b<gg+60) mint++;
        if (b>170 && b-r>50 && b>gg+20) blue++;
      }
      function px(m, fy){
        var k=g.keys[m]; if(!k) return null;
        var x=Math.round((k.x+k.w/2)*sx), y=Math.round((hitY+kh*fy)*sy);
        var d=c.getImageData(x,y,1,1).data; return [d[0],d[1],d[2]];
      }
      var actNow=(synth.keyEvs||[]).filter(function(e){ return e.t<=rel+0.001 && e.e>rel }).map(function(e){ return e.midi });
      var actWf=(wf.act||[]).filter(function(e){ return e.t<=rel+0.001 && e.e>rel }).map(function(e){ return e.midi });
      out.push({ rel:rel, lastRel:wf.lastRel, mint:mint, blue:blue, sum:sum, k48:px(48,0.8), k72:px(72,0.8), k55:px(55,0.8), k67:px(67,0.8),
                 actWf:actWf, actNow:actNow, vkbOn:document.querySelectorAll('#vkb .pk.on').length });
      if (++n>=78 || (!synth.playing && n>6)){ clearInterval(iv); res(out); }
    }, 45);
  })`;
  const isBlue = p => p && p[2] > p[0] + 50 && p[2] > 150;
  const isGreen = p => p && p[1] > p[0] + 40 && p[1] > 150 && p[1] >= p[2];

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: TARGET });
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await ev("!!(window.synth && window.state && window.BACKEND_OK === true && document.getElementById('wfCv') && document.getElementById('vkb'))"); } catch (e) {}
    if (ok) break; await sleep(250);
  }
  chk('页面加载完成 + #wfWrap / #wfCv / #wfChk 存在', await ev("!!(document.getElementById('wfWrap') && document.getElementById('wfCv') && document.getElementById('wfChk'))"));
  await waitFor("wf.geom && wf.idleShot === true", 5000);
  await sleep(150);

  // ============ 1. 并存与画布尺寸 ============
  let s = await ev("(function(){ var cv=document.getElementById('wfCv'); return { w:cv.clientWidth, h:cv.clientHeight, bw:cv.width, bh:cv.height, scale:cv.width/cv.clientWidth, keyH:wf.keyH, look:wf.look, wfOn:wf.on, vkbOn:vkb.on, vkbKeys:document.querySelectorAll('#vkb .pk').length, wfHidden:document.getElementById('wfWrap').classList.contains('off') }; })()");
  chk('瀑布流与试听键盘并存（两个块都在，各自开关都为开，88 键键盘还在）', s.wfOn === true && s.vkbOn === true && s.vkbKeys === 88 && s.wfHidden === false, s);
  chk('画布有布局尺寸（≈ 容器宽 × 380，高 DPR 后备缓冲）', s.w >= 700 && s.h === 380 && s.bw === Math.round(s.w * s.scale) && s.bh === Math.round(s.h * s.scale), s);
  chk('几何：52 白 + 36 黑、keyH=64、look = (H−keyH)/speed', await ev("(function(){ var ks=Object.keys(wf.geom.keys); var w=0,b=0; ks.forEach(function(m){ if(wf.geom.keys[m].white) w++; else b++; }); return ks.length===88 && w===52 && b===36 && wf.keyH===64 && Math.abs(wf.look-(wf.H-wf.keyH)/wf.speed)<1e-9; })()"));

  // ============ 2. 空闲：示例谱有一帧静态预览 ============
  s = await ev("(function(){ var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var hitY=cv.clientHeight-wf.keyH; var up=c.getImageData(0,0,cv.width,Math.round(hitY*sy)).data; var nonbg=0; for(var i=0;i<up.length;i+=4){ if (Math.abs(up[i]-12)>12 || Math.abs(up[i+2]-32)>12) nonbg++; } function r(m,fy){ var k=wf.geom.keys[m]; var d=c.getImageData(Math.round((k.x+k.w/2)*sx), Math.round((hitY+wf.keyH*fy)*sy),1,1).data; return [d[0],d[1],d[2]]; } return { prev:wf.previewEvs.length, nonbg:nonbg, whitePx:r(60,0.85), blank: document.getElementById('wfCv').width }; })()");
  chk('示例谱空闲态：有静态预览音符（开头几音）+ 画布已绘制（非空、琴键条白键是亮的）', s.prev >= 2 && s.nonbg > 500 && s.whitePx[0] > 190 && s.whitePx[1] > 190 && s.whitePx[2] > 190, s);

  // ============ 3. 真播放：音符下落 + 提亮 + 琴键点亮 ============
  await setScore([{ start: 0, dur: 4, midi: 48, vel: 80 }, { start: 0, dur: 4, midi: 72, vel: 80 }, { start: 8, dur: 4, midi: 55, vel: 80 }, { start: 8, dur: 4, midi: 67, vel: 80 }], 120);
  await sleep(120);
  const idlePrev = await ev("wf.idleShot === true && wf.previewEvs.length >= 2");
  await ev("playNoteSequence(); 'ok'");
  chk('起播成功', await waitFor("synth.playing === true", 5000));
  chk('wfArm：evs 按起音排好（4 条 keyEvs 全进瀑布流）', await ev("wf.evs.length === 4 && wf.evs[0].t <= wf.evs[1].t && wf.evs[2].midi === 55"));
  const snaps = await ev(SAMPLER);
  const playing = snaps.filter(x => x.lastRel !== null && x.lastRel !== undefined);
  const rels = playing.map(x => x.lastRel);
  let mono = true; for (let i = 1; i < rels.length; i++) if (rels[i] < rels[i - 1] - 1e-9) mono = false;
  chk('播放中 wf.lastRel 单调前进（≥ 20 帧有绘制）', playing.length >= 20 && mono, { n: playing.length, mono });
  chk('画布逐帧变化（下落中的音符在动：≥ 10 帧亮度和不相同）', new Set(playing.map(x => x.sum)).size >= 10, new Set(playing.map(x => x.sum)).size);
  chk('上半区两色都出现过：右手薄荷绿 ≥12 帧、左手天蓝 ≥12 帧', playing.filter(x => x.mint > 20).length >= 12 && playing.filter(x => x.blue > 20).length >= 12,
      { mint: playing.filter(x => x.mint > 20).length, blue: playing.filter(x => x.blue > 20).length });
  const allAct = Array.from(new Set([].concat.apply([], snaps.map(x => x.actWf)))).sort((a, b) => a - b);
  chk('wf.act 与理论发声集合一致：覆盖 48/55/67/72', JSON.stringify(allAct) === JSON.stringify([48, 55, 67, 72]), allAct);
  chk('每帧的 actWf 都在理论应唱集合里（同一份 keyEvs）', snaps.every(x => x.actWf.every(m => x.actNow.indexOf(m) >= 0)), snaps.filter(x => !x.actWf.every(m => x.actNow.indexOf(m) >= 0)).slice(0, 2));
  const steady = (m1, m2, lo, hi) => { for (let i = 1; i < snaps.length; i++){ const x = snaps[i], y = snaps[i-1]; if (x.lastRel == null || x.lastRel < lo || (hi && x.lastRel > hi)) continue; if (x.actWf.indexOf(m1) >= 0 && x.actWf.indexOf(m2) >= 0 && y.actWf && y.actWf.indexOf(m1) >= 0 && y.actWf.indexOf(m2) >= 0) return x; } return undefined; };
  const fR = steady(48, 72, 0.06, 0.9);
  chk('同刻双音：左手 48 键位像素变蓝、右手 72 键位像素变绿（琴键条点亮）', fR && isBlue(fR.k48) && isGreen(fR.k72), fR && { k48: fR.k48, k72: fR.k72, lastRel: fR.lastRel });
  const fR2 = steady(55, 67, 1.05, 0);
  chk('后半段：55 变蓝、67 变绿', fR2 && isBlue(fR2.k55) && isGreen(fR2.k67), fR2 && { k55: fR2.k55, k67: fR2.k67 });
  chk('瀑布流与键盘同时在跑（同一帧 wf.act 有音 + #vkb 有亮键）', snaps.some(x => x.actWf.length > 0 && x.vkbOn > 0), snaps.filter(x => x.actWf.length > 0).map(x => x.vkbOn).slice(0, 5));
  chk('自然播完后停止', await waitFor("!synth.playing && !synth.pending", 6000));
  await sleep(120);
  s = await ev("(function(){ var a=wf.act.length, e=wf.idleShot, p=(wf.previewEvs||[]).length; var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var hitY=cv.clientHeight-wf.keyH; var k=wf.geom.keys[60]; var d=c.getImageData(Math.round((k.x+k.w/2)*sx), Math.round((hitY+wf.keyH*0.8)*sy),1,1).data; var bare = (d[0]>190 && Math.abs(d[0]-d[2])<30); return { a:a, e:e, p:p, bare:bare, d:[d[0],d[1],d[2]] }; })()");
  chk('播完回静态预览：act 清空、idleShot=true、预览音符=窗口内 4 条（含 1.0s 的第二拍）、琴键恢复白色', s.a === 0 && s.e === true && s.p === 4 && s.bare === true, s);

  // ============ 4. 暂停冻结 + 继续 ============
  await ev("playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true && audioCtx.currentTime - synth.t0 > 0.25", 5000);
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  await sleep(150);
  const p1 = await ev("(function(){ return { paused:synth.paused, rel:audioCtx.currentTime - synth.t0, lastRel:wf.lastRel, img:document.getElementById('wfCv').toDataURL() }; })()");
  await sleep(320);
  const p2 = await ev("(function(){ return { rel:audioCtx.currentTime - synth.t0, lastRel:wf.lastRel, img:document.getElementById('wfCv').toDataURL() }; })()");
  chk('暂停：音频时钟冻住，wf.lastRel 不变，画布逐字节相同（画面冻结）', p1.paused === true && Math.abs(p2.rel - p1.rel) < 0.02 && p2.lastRel === p1.lastRel && p2.img === p1.img, { r1: p1.rel, r2: p2.rel });
  await ev("document.getElementById('btnPlay').click(); 'ok'");
  const wres = await waitFor("synth.playing === true && !synth.paused && wf.lastRel !== null && (audioCtx.currentTime - synth.t0) > wf.lastRel + 0.02 && wf.lastRel > " + p1.lastRel + " + 0.05", 4000);
  chk('继续：wf.lastRel 重新前进、画面恢复下落', wres, await ev("({playing:synth.playing, paused:synth.paused, rel:audioCtx.currentTime - synth.t0, lastRel:wf.lastRel, p1:" + p1.lastRel + ", dirty:wf.dirty, evsv:wf.evs.length})"));
  await ev("stopAudio(); 'ok'");
  await sleep(120);
  chk('stopAudio 清空 act/evs 并回预览', await ev("wf.act.length === 0 && wf.evs.length === 0 && wf.idleShot === true"));

  // ============ 5. 独奏右手：左手音不画不亮 ============
  await setScore([{ start: 0, dur: 8, midi: 48, vel: 80 }, { start: 0, dur: 8, midi: 72, vel: 80 }], 120);
  await ev("(function(){ var s=document.getElementById('soloR'); s.checked=true; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(100);
  let soloIdle = await ev("(function(){ var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var hitY=cv.clientHeight-wf.keyH; var up=c.getImageData(0,0,cv.width,Math.round(hitY*sy)).data; var mint=0, blue=0; for (var i=0;i<up.length;i+=4){ var r=up[i], g=up[i+1], b=up[i+2]; if (g>150 && g-r>50 && b<g+60) mint++; if (b>170 && b-r>50 && b>g+20) blue++; } return { mint:mint, blue:blue, pv:wf.previewEvs.length }; })()");
  chk('独奏右手（空闲预览）：只有薄荷绿、没有天蓝（左手音不画：2 条预览里只落右手那条）', soloIdle.mint > 20 && soloIdle.blue === 0 && soloIdle.pv === 2, soloIdle);
  await ev("playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true && audioCtx.currentTime - synth.t0 > 0.3", 5000);
  const solo = await ev("(function(){ var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var hitY=cv.clientHeight-wf.keyH; var kh=wf.keyH; var up=c.getImageData(0,0,cv.width,Math.round(hitY*sy)).data; var mint=0, blue=0; for (var i=0;i<up.length;i+=4){ var r=up[i], g=up[i+1], b=up[i+2]; if (g>150 && g-r>50 && b<g+60) mint++; if (b>170 && b-r>50 && b>g+20) blue++; } function px(m){ var k=wf.geom.keys[m]; var d=c.getImageData(Math.round((k.x+k.w/2)*sx), Math.round((hitY+kh*0.8)*sy),1,1).data; return [d[0],d[1],d[2]]; } return { mint:mint, blue:blue, k48:px(48), k72:px(72) }; })()");
  chk('独奏右手播放中：上半区有薄荷绿、无天蓝；48 键不亮、72 键亮绿', solo.mint > 20 && solo.blue === 0 && !isBlue(solo.k48) && isGreen(solo.k72), solo);
  await ev("stopAudio(); (function(){ var s=document.getElementById('soloR'); s.checked=false; s.dispatchEvent(new Event('change',{bubbles:true})); })(); 'ok'");
  await sleep(100);

  // ============ 6. 开关 + 持久化 + 与键盘开关互不影响 ============
  await ev("document.getElementById('wfChk').click(); 'ok'");
  await sleep(60);
  s = await ev("({ on:wf.on, off:document.getElementById('wfWrap').classList.contains('off'), ls:localStorage.getItem('ps_wfOn'), vkbOn:vkb.on })");
  chk('取消勾选「显示瀑布流」：wf.on=false、块隐藏、ps_wfOn=0、键盘不受影响', s.on === false && s.off === true && s.ls === '0' && s.vkbOn === true, s);
  await ev("document.getElementById('wfChk').click(); 'ok'");
  await sleep(80);
  s = await ev("({ on:wf.on, off:document.getElementById('wfWrap').classList.contains('off'), ls:localStorage.getItem('ps_wfOn'), shot:wf.idleShot })");
  chk('重新勾选：wf.on=true、块显示、ps_wfOn=1 且立即画出预览', s.on === true && s.off === false && s.ls === '1' && s.shot === true, s);
  await ev("document.getElementById('vkbChk').click(); 'ok'");
  await sleep(60);
  s = await ev("({ vkb:vkb.on, wf:wf.on, wfOff:document.getElementById('wfWrap').classList.contains('off'), vkbOff:document.getElementById('vkbWrap').classList.contains('off') })");
  chk('关掉试听键盘不影响瀑布流（wf.on 仍 true、瀑布流块仍显示）', s.vkb === false && s.wf === true && s.wfOff === false && s.vkbOff === true, s);
  await ev("document.getElementById('vkbChk').click(); 'ok'");
  await sleep(60);
  chk('再开回试听键盘：两个都开', await ev("vkb.on === true && wf.on === true && !document.getElementById('vkbWrap').classList.contains('off') && !document.getElementById('wfWrap').classList.contains('off')"));

  // ============ 7. 播放中换谱：不报错、回新谱预览 ============
  await setScore([{ start: 0, dur: 4, midi: 60, vel: 80 }, { start: 4, dur: 4, midi: 64, vel: 80 }, { start: 8, dur: 4, midi: 67, vel: 80 }], 120);
  await ev("playNoteSequence(); 'ok'");
  await waitFor("synth.playing === true && (audioCtx.currentTime - synth.t0) > 0.2", 5000);
  await ev("(function(){ stopAudio(); state.notes=[{start:0,dur:8,midi:36,vel:80},{start:0,dur:8,midi:84,vel:80}]; state.bpm=120; state.tempos=null; state.gridTimes=null; vkbRender(); wfRender(); })(); 'ok'");
  await sleep(150);
  s = await ev("(function(){ var mids=(wf.previewEvs||[]).map(function(e){ return e.midi }).sort(function(a,b){return a-b}); var bare=wf.act.length===0 && wf.idleShot===true; var cv=document.getElementById('wfCv'), c=cv.getContext('2d'); var sx=cv.width/cv.clientWidth, sy=cv.height/cv.clientHeight; var hitY=cv.clientHeight-wf.keyH; var k=wf.geom.keys[84]; var d=c.getImageData(Math.round((k.x+k.w/2)*sx), Math.round((hitY+wf.keyH*0.8)*sy),1,1).data; return { mids:mids, bare:bare, px84:[d[0],d[1],d[2]] }; })()");
  chk('播放中换谱后回新谱预览：预览音 = 36/84，琴键为白（未点亮），无残留', s.bare === true && JSON.stringify(s.mids) === JSON.stringify([36, 84]) && s.px84[0] > 190 && Math.abs(s.px84[0] - s.px84[2]) < 30, s);

  // ============ 8. 无谱：提示文字（画布有字，不报错） ============
  await ev("(function(){ stopAudio(); state.notes=[]; wfRender(); })(); 'ok'");
  await sleep(100);
  chk('无谱：previewEvs 为空、不报错（提示文字分支）', await ev("wf.previewEvs.length === 0 && wf.idleShot === true"));

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})();