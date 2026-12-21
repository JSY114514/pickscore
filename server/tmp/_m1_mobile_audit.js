/* 手机排版体检（v0.38 起步）：390 宽真页面截图 + 溢出 / 过小点击区 诊断 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9381;
const TARGET = 'http://127.0.0.1:8000/';
const OUT = 'D:\\拾谱\\server\\tmp';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=390,844', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_m1_' + Date.now()),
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
  async function shot(name, clipY, clipH) {
    const p = { format: 'png', captureBeyondViewport: false };
    const r = await send('Page.captureScreenshot', p);
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
    console.log('  shot ' + name);
  }
  async function scrollTo(expr) {
    await ev("(function(){ var el = " + expr + "; if (el) { var y = el.getBoundingClientRect().top + window.scrollY - 70; window.scrollTo(0, Math.max(0, y)); } return 1 })()");
    await sleep(280);
  }
  const diag = () => ev(`(function(){
    var vw = window.innerWidth;
    var over = [];
    var all = document.querySelectorAll('body *');
    for (var i = 0; i < all.length; i++){
      var e = all[i]; var cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1){
        // 只报不在可横滑容器里的越界元素
        var p = e.parentElement, inScroll = false;
        while (p && p !== document.body){ var pcs = getComputedStyle(p); if (/(auto|scroll)/.test(pcs.overflowX)) { inScroll = true; break; } p = p.parentElement; }
        if (!inScroll) over.push((e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ').join('.') : '')) + ' L' + Math.round(r.left) + ' R' + Math.round(r.right) + ' w' + Math.round(r.width));
      }
    }
    // 小点击区：可点按钮 / tab / chip 高度 < 34 或宽度 < 34
    var small = [];
    var cl = document.querySelectorAll('button, .tab, .chip, .vkb-chk, .hb, .hist-chip, .viewseg button, select, .abbox, .speedbox');
    for (var j = 0; j < cl.length; j++){
      var b = cl[j]; var cs2 = getComputedStyle(b);
      if (cs2.display === 'none' || cs2.visibility === 'hidden') continue;
      var rr = b.getBoundingClientRect();
      if (rr.width === 0 || rr.height === 0) continue;
      if (rr.height < 32 || rr.width < 28) small.push((b.id ? '#' + b.id : b.tagName.toLowerCase() + (b.className ? '.' + String(b.className).split(' ')[0] : '')) + ' ' + Math.round(rr.width) + 'x' + Math.round(rr.height));
    }
    return { vw: vw, docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight, over: over.slice(0, 25), small: small.slice(0, 30) };
  })()`);

  try {
    await send('Runtime.enable'); await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Page.navigate', { url: TARGET });
    await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof histFiltered === 'function')", 40000, 200);
    await sleep(400);

    console.log('== 首页顶部 ==');
    await shot('_m1_home_top.png');
    let d = await diag(); console.log('  diag', JSON.stringify(d));

    await scrollTo("document.querySelector('.work')");
    await shot('_m1_home_work.png');

    // 曲谱库
    await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
    await waitFor("document.querySelectorAll('#histList .hist-row').length >= 1 && _histLoading === false", 10000);
    await sleep(250);
    await scrollTo("document.querySelector('.tabs')");
    await shot('_m1_hist.png');
    d = await diag(); console.log('  diag hist', JSON.stringify(d));

    // 打开曲谱
    await ev("document.querySelector('#histList .hist-row .hr-main').click(); 'ok'");
    const opened = await waitFor("state.scoreId && state.notes && state.notes.length > 0 && editBusy === false && document.getElementById('result').classList.contains('on')", 30000);
    console.log('  opened=' + opened);
    await sleep(700);
    await scrollTo("document.querySelector('.result-head')");
    await shot('_m1_result_top.png');
    d = await diag(); console.log('  diag result', JSON.stringify(d));

    await scrollTo("document.getElementById('vkbWrap')");
    await shot('_m1_vkb.png');
    await scrollTo("document.getElementById('wfWrap')");
    await shot('_m1_wf.png');

    await scrollTo("document.querySelector('.paper')");
    await shot('_m1_paper_staff.png');

    await ev("(function(){ var b=document.querySelector('#viewSeg button[data-view=\"jianpu\"]'); if(b) b.click(); return 'ok' })()");
    await sleep(500);
    await scrollTo("document.querySelector('.paper')");
    await shot('_m1_paper_jp.png');

    await ev("(function(){ var b=document.querySelector('#viewSeg button[data-view=\"pro\"]'); if(b) b.click(); return 'ok' })()");
    await waitFor("!!document.querySelector('#proPaper svg') || (document.querySelector('.pro-empty')||{}).textContent", 15000);
    await sleep(500);
    await scrollTo("document.querySelector('.paper')");
    await shot('_m1_paper_pro.png');

    await scrollTo("document.querySelector('.tools')");
    await shot('_m1_tools.png');
    d = await diag(); console.log('  diag tools', JSON.stringify(d));

    await scrollTo("document.querySelector('.limits')");
    await shot('_m1_limits.png');

    // 分享弹窗（直接调 openShareModal 假数据，避免真发公网页）
    await ev("openShareModal('fake','abcdef123456','测试曲谱名字比较长看看会不会换行','', ''); 'ok'");
    await sleep(400);
    await shot('_m1_share.png');
    await ev("closeShareModal(); 'ok'");

    console.log('exceptions=' + JSON.stringify(exceptions.slice(0, 5)));
  } catch (e) {
    console.error('ERR ' + (e && e.stack || e));
  } finally {
    try { ws.close(); proc.kill(); } catch (e) {}
    process.exit(0);
  }
})();