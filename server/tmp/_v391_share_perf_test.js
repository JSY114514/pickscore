/* v0.39.1 分享响应速度真页面测试
   1) 建一条临时曲谱 → 调 shareScoreById 弹分享窗：< 800ms 内弹出（原先后端等 GitHub 发布要 5–30s）
   2) 弹窗立刻显示公网链接 + 「正在同步到公网」提示；随后自动变「公网已生效」
   3) 再点一次分享：秒开且不再 pending
   4) 点「取消分享」：< 800ms 内弹窗关闭、曲谱 shared=false；原 /s/<tok> 立刻 404
   清理临时曲谱 */
const { spawn } = require('child_process');
const path = require('path'); const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9375; const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v391_' + Date.now()),
    '--remote-debugging-port=' + PORT, 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json(); break; } catch (e) { await sleep(250); } }
  const tgt = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pend = new Map(); const exceptions = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); p(d); return; } if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails || {}; exceptions.push(x.text || 'exc'); } };
  const send = (method, params = {}) => new Promise(res => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  async function ev(expr) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result && r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception || {}).description || r.result.exceptionDetails.text); return r.result.result.value; }
  async function waitFor(expr, ms, iv) { const t0 = Date.now(); while (Date.now() - t0 < (ms || 8000)) { try { if (await ev(expr)) return Date.now() - t0; } catch (e) {} await sleep(iv || 40); } return -1; }
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:8000/' });
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof shareScoreById === 'function' && typeof _sharePollState === 'function')", 40000, 150);

  // 建临时谱
  const sid = await ev(`(async function(){
    var notes=[]; for(var i=0;i<24;i++) notes.push({start:i*4,dur:4,midi:60+(i%12),vel:80});
    var r=await fetch(API_BASE+'/api/rebuild',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({notes:notes,bpm:120,keyName:'C',timeSig:{beats:4,unit:4},title:'__v391_perf__',gridSubdiv:4,hand:'both',handSpan:12,finger:false,scoreId:'',autoSave:true})});
    var j=await r.json(); return j.scoreId||'';
  })()`);
  chk('临时曲谱已建', !!sid, sid);

  // 第一次分享：计弹窗出现耗时
  await ev("window.__t0 = performance.now(); shareScoreById({id:" + JSON.stringify(sid) + ",title:'__v391_perf__'}); 1");
  const tOpen = await waitFor("document.getElementById('shareMask').hidden === false", 8000, 20);
  chk('点分享 → 弹窗秒开（< 800ms）', tOpen >= 0 && tOpen < 800, tOpen + 'ms');
  const st1 = await ev("({url:document.getElementById('shareUrl').value, state:document.getElementById('shareState').textContent, tip:document.getElementById('shareTip').textContent})");
  chk('弹窗立刻给出公网链接（https://…/s/<tok>/）', /^https:\/\/jsy114514\.github\.io\/pickscore\/s\/[0-9a-f]{12}\/$/.test(st1.url), st1.url);
  chk('同步中提示存在（正在同步 / 已生效二选一）', /正在同步|已生效/.test(st1.state), st1.state);
  const becameOk = await waitFor("/已生效/.test(document.getElementById('shareState').textContent)", 40000, 300);
  chk('后台发布完成后自动提示「公网已生效」', becameOk >= 0, becameOk + 'ms');

  // 第二次点分享（已发布且没改动）：应秒开、非 pending
  await ev("document.getElementById('shareClose').click(); 1"); await sleep(120);
  await ev("shareScoreById({id:" + JSON.stringify(sid) + ",title:'__v391_perf__'}); 1");
  const tOpen2 = await waitFor("document.getElementById('shareMask').hidden === false", 5000, 20);
  await sleep(60);
  const st2 = await ev("({url:document.getElementById('shareUrl').value, state:document.getElementById('shareState').textContent})");
  chk('再次打开分享：秒开且直接显示已生效', tOpen2 >= 0 && tOpen2 < 500 && /已生效/.test(st2.state), { ms: tOpen2, state: st2.state });

  // 取消分享：计关闭耗时
  const tok = st2.url.split('/s/')[1].replace(/\//g, '');
  const tUn0 = Date.now();
  await ev("document.getElementById('shareUnshare').click(); 1");
  const tClose = await waitFor("document.getElementById('shareMask').hidden === true", 6000, 20);
  chk('点取消分享 → 弹窗立刻关闭（< 800ms）', tClose >= 0 && tClose < 800, tClose + 'ms');
  const after = await ev(`(async function(){
    var a=await fetch(API_BASE+'/api/scores/${sid}'); var b=await a.json();
    var s=await fetch(API_BASE+'/s/${tok}'); return {shared: !!(b.share&&b.share.token), s404: s.status===404};
  })()`);
  chk('取消后本地分享立即失效（/s/<tok> 404）', after.shared === false && after.s404 === true, after);

  // 清理
  await ev(`fetch(API_BASE+'/api/scores/${sid}',{method:'DELETE'}).then(function(r){return r.status})`);
  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== 通过 ' + pass + '，失败 ' + fail + ' ====');
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });