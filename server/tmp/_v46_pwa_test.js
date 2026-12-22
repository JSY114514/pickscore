/* v0.46.0 手机 PWA 真页面测试（Edge headless + CDP，静态托管 8787 无后端）
   覆盖：manifest/icons/sw 可访问、离线模式标签、安装入口、本地 MIDI 转谱自动入本地曲库、
   曲库打开/改名/删除、刷新后仍在、断网重载仍能启动、390 宽手机布局、全程无异常。 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const https = require('https');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = +(process.env.PWA_CDP_PORT || 9379);
const TARGET = process.env.PWA_TARGET || 'http://127.0.0.1:8787/';
const MIDI = 'D:\\拾谱\\server\\tmp\\midi_test\\eighth_44.mid';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let pass = 0, fail = 0;
  function chk(name, cond, extra) {
    if (cond) { pass++; console.log('  PASS ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
    else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  }
  function getText(url) {
    return new Promise((res, rej) => {
      const mod = url.startsWith('https:') ? https : http;
      mod.get(url, r => {
        let b = '';
        r.setEncoding('utf8');
        r.on('data', c => { b += c; });
        r.on('end', () => res({ status: r.statusCode, body: b }));
      }).on('error', rej);
    });
  }
  // 静态资源可访问
  for (const u of ['manifest.webmanifest', 'sw.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'vendor/abcjs-basic-min.js']) {
    const r = await getText(TARGET + u);
    chk('资源 200: ' + u, r.status === 200, r.status);
  }
  const mf = JSON.parse((await getText(TARGET + 'manifest.webmanifest')).body);
  chk('manifest: standalone / 名称 / 图标', mf.display === 'standalone' && /拾谱/.test(mf.name) && mf.icons.length === 3, mf.display);

  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v46_' + Date.now()),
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
    if (d.method === 'Runtime.exceptionThrown') {
      const x = d.params.exceptionDetails || {};
      exceptions.push((x.exception && x.exception.description) || x.text || 'exc');
    }
  };
  const send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  async function ev(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      const ex = r.result.exceptionDetails;
      throw new Error('eval: ' + (ex.exception ? ex.exception.description : ex.text));
    }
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
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable'); await send('Network.enable');
  await send('Page.navigate', { url: TARGET });
  chk('页面加载并识别为无后端离线模式', await waitFor("window.BACKEND_OK === false && typeof localSaveCurrent === 'function'", 10000));
  let st = await ev("(function(){ return { ver:document.getElementById('verTag').textContent, installHidden:document.getElementById('btnInstall').hidden, sw:'serviceWorker' in navigator }; })()");
  chk('离线模式标签 + 安装按钮显示', /手机离线版/.test(st.ver) && st.installHidden === false && st.sw === true, st);
  chk('Service Worker 已就绪并接管', await ev("navigator.serviceWorker.ready.then(function(r){ return !!r.active; }).catch(function(){ return false; })", 8000));

  // 导入 MIDI → 自动存本地曲库
  const doc = await send('DOM.getDocument', { depth: -1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [MIDI] });
  await ev("document.getElementById('fileInput').dispatchEvent(new Event('change',{bubbles:true})); 'ok'");
  chk('MIDI 本地解析出谱面', await waitFor("document.getElementById('result').classList.contains('on') && state.notes.length > 0", 10000));
  chk('自动保存到本地曲库并拿到 loc id', await waitFor("/^loc/.test(state.scoreId || '')", 5000));
  let saved = await ev("(function(){ return { id:state.scoreId, title:state.title, notes:state.notes.length, eng:document.getElementById('mEngine').textContent }; })()");
  chk('谱面首存信息完整', saved.notes > 0 && /本地/.test(saved.eng), saved);

  // 切到曲谱库
  await ev("document.querySelector('.tab[data-tab=\"hist\"]').click(); 'ok'");
  chk('曲谱库显示本地条目', await waitFor("_histCache.length === 1 && document.querySelectorAll('#histList .hist-row').length === 1", 5000));
  let row = await ev("(function(){ var r=document.querySelector('#histList .hist-row'); return { title:r.querySelector('.hr-title').textContent, btns:r.querySelectorAll('.hr-act .hb').length }; })()");
  chk('曲库行有标题，离线版隐藏分享按钮（仅 打开/改名/删除）', /eighth_44/.test(row.title) && row.btns === 3, row);

  // 改名
  await ev("document.querySelector('#histList .hist-row .hb:nth-child(2)').click(); 'ok'");
  await waitFor("!!document.querySelector('#histList .hr-rename')", 2000);
  await ev("(function(){ var i=document.querySelector('#histList .hr-rename'); i.value='离线改名测试'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return 'ok'; })()");
  chk('本地曲库改名生效', await waitFor("_histCache.length === 1 && _histCache[0].title === '离线改名测试' && document.querySelector('#histList .hr-title').textContent.indexOf('离线改名测试') === 0", 4000));
  let sid = await ev("_histCache[0].id");

  // 刷新后仍在（IndexedDB 持久化）
  await send('Page.reload');
  chk('刷新后重新识别离线模式', await waitFor("window.BACKEND_OK === false && typeof localSaveCurrent === 'function'", 10000));
  await ev("document.querySelector('.tab[data-tab=\"hist\"]').click(); 'ok'");
  chk('刷新后本地曲库仍在且标题保留', await waitFor("_histCache.length === 1 && _histCache[0].title === '离线改名测试'", 6000));

  // 打开本地谱
  await ev("openHistScore(_histCache[0].id); 'ok'");
  chk('本地曲库打开后可还原谱面', await waitFor("state.scoreId === " + JSON.stringify(sid) + " && state.notes.length > 0 && document.getElementById('resTitle').textContent === '离线改名测试'", 6000));

  // 断网重载（Service Worker 缓存兜底）
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.reload');
  chk('断网重载仍能启动并渲染示例谱', await waitFor("typeof state !== 'undefined' && state.abc && document.getElementById('result').classList.contains('on')", 10000));
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await ev("document.querySelector('.tab[data-tab=\"hist\"]').click(); 'ok'");
  chk('恢复网络后本地曲库仍可读', await waitFor("_histCache.length === 1", 5000));

  // 删除
  await ev("window.confirm = function(){ return true; }; document.querySelector('#histList .hist-row .hb.del').click(); 'ok'");
  chk('删除本地曲谱', await waitFor("_histCache.length === 0", 4000));

  // 390 宽手机布局
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  let mob = await ev("(function(){ var b=document.getElementById('btnInstall'); var r=b.getBoundingClientRect(); return { sw:document.documentElement.scrollWidth, iw:window.innerWidth, btnW:r.width, btnH:r.height, visible: r.width>0 && r.height>0 }; })()");
  chk('390 宽：安装按钮可见、无横向溢出', mob.visible && mob.sw <= mob.iw + 1, mob);
  await ev("document.body.classList.add('standalone'); 'ok'");
  let hero = await ev("getComputedStyle(document.querySelector('.hero')).display");
  chk('独立 App 窗口下隐藏宣传 Hero', hero === 'none', hero);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 5));
  console.log('\nRESULT ' + pass + '/' + (pass + fail));
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });