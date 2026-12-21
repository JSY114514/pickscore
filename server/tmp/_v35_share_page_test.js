/* v0.35.0 分享页真浏览器测试：只读页加载 / 试听播放 / 进度条跳转 / 五线谱页签 / 截图 / 无异常
   结束时取消分享（不污染曲谱库）。截图输出 _v35_share_desktop.png / _v35_share_mobile.png */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9369;
const BASE = 'http://127.0.0.1:8000';
const OUT = 'D:\\拾谱\\server\\tmp';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 借曲谱库第一条生成一个临时分享链接
  const list = await (await fetch(BASE + '/api/scores')).json();
  const sid = list.items[0].id;
  const sh = await (await fetch(BASE + '/api/scores/' + encodeURIComponent(sid) + '/share', { method: 'POST' })).json();
  const url = BASE + '/s/' + sh.token;

  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1200,960', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v35sp_' + Date.now()),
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
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };

  try {
    await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url });
    await waitFor("document.readyState === 'complete' && !!document.getElementById('playBtn') && !!document.querySelector('#vJp svg')", 20000, 150);
    const init = await ev("(function(){ return { title:document.title, h1:(document.querySelector('h1')||{}).textContent||'', chips:document.querySelectorAll('.meta span').length, svg:!!document.querySelector('#vJp svg'), finger:(document.getElementById('vJp').innerHTML.match(/fill-opacity=\".92\"/g)||[]).length, btn:(document.getElementById('playBtn')||{}).textContent||'', tot:(document.getElementById('ptot')||{}).textContent||'', tabs:[].map.call(document.querySelectorAll('.tabs button'), function(b){return b.textContent}), noEdit: !document.querySelector('textarea,#btnShare,.tools') } })()");
    chk('分享页加载：标题 / 曲名 / 信息胶囊 / 内嵌简谱 SVG', init.title.indexOf('拾谱分享') >= 0 && init.h1.length > 0 && init.chips >= 4 && init.svg && init.finger > 0, { t: init.title, h1: init.h1, chips: init.chips, finger: init.finger });
    chk('分享页：播放器就位、总时长已算出、简谱/五线谱页签、没有编辑控件', init.btn.indexOf('播放') >= 0 && /\d+:\d\d/.test(init.tot) && init.tabs.join(',') === '简谱,五线谱' && init.noEdit === true, { btn: init.btn, tot: init.tot, tabs: init.tabs });

    // 截图（桌面）
    let shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, '_v35_share_desktop.png'), Buffer.from(shot.result.data, 'base64'));

    // 播放 → 进度走 → 停止
    await ev("document.getElementById('playBtn').click(); 'ok'");
    await sleep(1300);
    const p1 = await ev("(function(){ var f=document.getElementById('pfill'); return { playing:document.getElementById('playBtn').textContent, w:parseFloat(f.style.width)||0, cur:document.getElementById('pcur').textContent } })()");
    chk('点播放：按钮变「■ 停止」、进度条开始走、时间在涨', p1.playing.indexOf('停止') >= 0 && p1.w > 0, p1);
    await ev("document.getElementById('playBtn').click(); 'ok'");
    await sleep(250);
    const p2 = await ev("(function(){ var b=document.getElementById('playBtn'); return { txt:b.textContent, cls:b.className, w:parseFloat(document.getElementById('pfill').style.width)||0, cur:document.getElementById('pcur').textContent } })()");
    chk('再点停止：按钮回「▶ 播放」、进度归零', p2.txt.indexOf('播放') >= 0 && p2.cls.indexOf('stop') < 0 && p2.w === 0 && p2.cur === '0:00', p2);

    // 点进度条 50% 位置 → 从中间开始播
    const rect = await ev("(function(){ var r=document.getElementById('ptrack').getBoundingClientRect(); return {x:r.left+r.width*0.5, y:r.top+r.height/2} })()");
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await sleep(500);
    const p3 = await ev("(function(){ var f=document.getElementById('pfill'); return { playing:document.getElementById('playBtn').textContent, w:parseFloat(f.style.width)||0 } })()");
    chk('点进度条中间：从 ~50% 处直接开始播放', p3.playing.indexOf('停止') >= 0 && p3.w >= 49 && p3.w <= 75, p3);
    await ev("document.getElementById('playBtn').click(); 'ok'");
    await sleep(150);

    // 五线谱页签：能渲染就出现 svg，没网也要给出提示（不报错）
    await ev("(function(){ document.querySelector('.tabs button[data-v=\"staff\"]').click(); return 'ok' })()");
    await waitFor("!!document.querySelector('#staff svg') || !document.getElementById('staffMsg').classList.contains('hide')", 10000, 150);
    const st = await ev("(function(){ return { jpHide:document.getElementById('vJp').classList.contains('hide'), staffSvg:!!document.querySelector('#staff svg'), msgHide:document.getElementById('staffMsg').classList.contains('hide'), msg:document.getElementById('staffMsg').textContent||'' } })()");
    chk('切到五线谱：简谱隐藏，五线谱渲染或给出离线提示', st.jpHide && (st.staffSvg || !st.msgHide), st);
    await ev("(function(){ document.querySelector('.tabs button[data-v=\"jp\"]').click(); return 'ok' })()");
    await sleep(150);
    chk('切回简谱', await ev("!document.getElementById('vJp').classList.contains('hide') && document.getElementById('vStaff').classList.contains('hide')"));

    // 手机宽度截图
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(350);
    shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, '_v35_share_mobile.png'), Buffer.from(shot.result.data, 'base64'));
    const m = await ev("(function(){ var p=document.getElementById('player').getBoundingClientRect(), s=document.getElementById('vJp'); return { pw:Math.round(p.width), vw:innerWidth, sw:s.scrollWidth>s.clientWidth, noHScroll: document.documentElement.scrollWidth <= innerWidth + 1 } })()");
    chk('手机 390 宽：无整页横向溢出、简谱可横向滑动、播放器不超宽', m.noHScroll && m.sw && m.pw <= m.vw, m);

    chk('分享页全程无 JS 异常', exceptions.length === 0, exceptions.slice(0, 3));
  } finally {
    // 取消分享，保持曲谱库干净
    await fetch(BASE + '/api/scores/' + encodeURIComponent(sid) + '/share', { method: 'DELETE' }).catch(() => {});
    try { ws.close(); } catch (e) {}
    proc.kill();
  }
  const dead = await (await fetch(url)).status;
  chk('测试收尾：取消分享后链接 404', dead === 404, dead);
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：' + e.stack); process.exit(2); });