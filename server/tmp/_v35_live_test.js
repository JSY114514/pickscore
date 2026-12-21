/* v0.35.0 真页面测试（Edge headless + CDP）：指法标注 + 曲谱分享
   1) 控件：指法开关 #fingerChk、分享按钮 #btnShare、分享弹窗 #shareMask
   2) 打开曲谱库第一条 → 简谱 SVG 自动带指法小字（.92）；关掉开关 → 指法消失 & 落盘 finger=false；再开 → 回来
   3) 工具条「分享」：弹窗出现、链接是 /s/<12位token>、下载离线页 / 新窗口打开按钮就位、复制链接可用
   4) 分享页可访问、含曲名 / 只读标记 / 简谱 SVG / 播放器；?dl=1 是附件下载
   5) 曲谱库行内「分享」按钮：行内已分享徽标出现；取消分享 → 弹窗关闭、徽标消失、旧链接 404
   6) 全程无页面异常；测完恢复（取消分享），不污染曲谱库 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9368;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v35_' + Date.now()),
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

  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: TARGET });
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof shareCurrentScore === 'function' && typeof switchFinger === 'function')", 40000, 200);

  // ---------- 1. 控件 ----------
  const ctl = await ev("(function(){ var f=document.getElementById('fingerChk'), s=document.getElementById('btnShare'), m=document.getElementById('shareMask'); return { f:!!f, fChecked:f&&f.checked, s:!!s, m:!!m, mHidden:m&&m.hidden, st:state.finger, hasUn:!!document.getElementById('shareUnshare'), hasDl:!!document.getElementById('shareDl'), hasOpen:!!document.getElementById('shareOpen') } })()");
  chk('控件齐全：指法勾选框(默认勾) / 分享按钮 / 分享弹窗(默认隐藏)', ctl.f && ctl.fChecked && ctl.s && ctl.m && ctl.mHidden && ctl.st === true && ctl.hasUn && ctl.hasDl && ctl.hasOpen, ctl);
  const verTxt = await ev("(document.getElementById('verTag')||{}).textContent||''");
  chk('页面版本 v0.35.0+', /0\.(35|36|37)\.\d+/.test(verTxt), verTxt);

  // ---------- 2. 曲谱库打开一条 → 指法标注 ----------
  await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
  await waitFor("_histLoading === false && _histCache.length >= 1 && document.querySelectorAll('#histList .hist-row').length >= 1", 8000);
  await sleep(150);
  const rowBtn = await ev("(function(){ var r=document.querySelector('#histList .hist-row'); return { bs:[].map.call(r.querySelectorAll('.hb'), function(b){return b.textContent}), share:!!r.querySelector('.hb.share') } })()");
  chk('曲谱库行有「分享」按钮（打开/改名/分享/删除）', rowBtn.share && rowBtn.bs.length === 4 && rowBtn.bs.indexOf('分享') >= 0, rowBtn.bs);

  const firstId = await ev("_histCache[0].id");
  await ev("document.querySelector('#histList .hist-row .hr-main').click(); 'ok'");
  const opened = await waitFor("state.scoreId === " + JSON.stringify(firstId) + " && state.notes && state.notes.length > 0 && editBusy === false && document.getElementById('result').classList.contains('on')", 12000);
  chk('打开曲谱库第一条成功', opened, await ev("({sid:state.scoreId, notes:(state.notes||[]).length, busy:editBusy})"));
  const hasFinger = await waitFor("(state.jianpuSvg||'').indexOf('fill-opacity=\".92\"') >= 0", 12000, 150);
  const nf1 = await ev("((state.jianpuSvg||'').match(/fill-opacity=\"\\.92\"/g)||[]).length");
  chk('打开后自动重排并带上指法标注（>0 个）', hasFinger && nf1 > 0, nf1);
  chk('指法标注数 ≤ 音符数（每个音最多一指）', nf1 <= await ev("state.notes.length"), { nf: nf1, notes: await ev("state.notes.length") });

  // 切到简谱视图，确认页面里真的画出来了
  await ev("(function(){ var b=document.querySelector('#viewSeg button[data-view=\"jianpu\"]'); if(b) b.click(); return 'ok' })()");
  await sleep(250);
  const jpN = await ev("(document.querySelectorAll('#jpView svg text[fill-opacity=\".92\"]')||[]).length");
  chk('简谱视图 DOM 里有指法小字', jpN > 0, jpN);
  const fDesc = await ev("(function(){ var t=document.querySelector('#jpView svg text[fill-opacity=\".92\"]'); return t ? {txt:t.textContent, fs:t.getAttribute('font-size')} : null })()");
  chk('指法字是 1–5、小字号', !!fDesc && /^[1-5]$/.test(fDesc.txt) && parseFloat(fDesc.fs) <= 11, fDesc);

  // 关掉指法
  await ev("(function(){ var c=document.getElementById('fingerChk'); c.checked=false; c.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  const offOk = await waitFor("state.finger === false && editBusy === false && (state.jianpuSvg||'').indexOf('fill-opacity=\".92\"') < 0", 12000, 150);
  await sleep(200);
  chk('关闭指法：state.finger=false、简谱无指法小字、localStorage 记住', offOk && await ev("localStorage.getItem('ps_finger') === '0'"), await ev("({st:state.finger, ls:localStorage.getItem('ps_finger')})"));
  const jpOff = await ev("(document.querySelectorAll('#jpView svg text[fill-opacity=\".92\"]')||[]).length");
  chk('关闭后简谱视图 DOM 里没有指法小字', jpOff === 0, jpOff);
  // 后端落盘也要是 false
  const blobOff = await ev("fetch('/api/scores/' + encodeURIComponent(state.scoreId), {cache:'no-store'}).then(function(r){return r.json()}).then(function(b){ return !!(b.result||{}).finger })");
  chk('后端曲谱结果同步 finger=false', blobOff === false, blobOff);

  // 再开
  await ev("(function(){ var c=document.getElementById('fingerChk'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true})); return 'ok' })()");
  const onOk = await waitFor("state.finger === true && editBusy === false && (state.jianpuSvg||'').indexOf('fill-opacity=\".92\"') >= 0", 12000, 150);
  chk('重新开启指法：小字回来、localStorage=1', onOk && await ev("localStorage.getItem('ps_finger') === '1'"), await ev("localStorage.getItem('ps_finger')"));

  // ---------- 3. 工具条「分享」 ----------
  await ev("document.getElementById('btnShare').click(); 'ok'");
  const modalOk = await waitFor("!document.getElementById('shareMask').hidden && /^https?:\\/\\/[^/]+(\\/[^/]+)*\\/s\\/[0-9a-f]{12}\\/?$/.test(document.getElementById('shareUrl').value)", 20000, 150);
  const sh1 = await ev("(function(){ var m=document.getElementById('shareMask'), u=document.getElementById('shareUrl').value; return { url:u, name:document.getElementById('shareName').textContent, dl:document.getElementById('shareDl').getAttribute('href'), state:document.getElementById('shareState').textContent, unHidden:!document.getElementById('shareUnshare').hidden, origin:location.origin } })()");
  const tok1 = (sh1.url.split('/s/')[1] || '').replace(/\/+$/, '');
  const isPublic = sh1.url === 'https://jsy114514.github.io/pickscore/s/' + tok1 + '/';
  const isLocal = sh1.url === sh1.origin + '/s/' + tok1;
  chk('点「分享」弹出弹窗、生成 /s/<12位> 链接、显示曲名', modalOk && /^[0-9a-f]{12}$/.test(tok1) && (isPublic || isLocal) && sh1.name === await ev("state.title"), sh1.url);
  chk('弹窗有下载离线页 / 取消分享，状态文字正确', sh1.dl.indexOf('/s/') === 0 && sh1.dl.indexOf('?dl=1') > 0 && sh1.unHidden && sh1.state.indexOf('已开启') >= 0, { dl: sh1.dl, st: sh1.state });

  // 复制链接（stub 掉剪贴板，避免无头环境权限问题）
  await ev("(function(){ window.__copied=''; try{ Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:function(t){ window.__copied=t; return Promise.resolve(); }}}); }catch(e){} document.getElementById('shareCopy').click(); return 'ok' })()");
  await sleep(200);
  const cpRes = await ev("({ copied:window.__copied, btn:document.getElementById('shareCopy').textContent, url:document.getElementById('shareUrl').value })");
  chk('复制链接：调用剪贴板写入同一链接，按钮变「已复制 ✓」', cpRes.copied === cpRes.url && cpRes.btn.indexOf('已复制') >= 0, cpRes);

  // 分享页内容 / 只读 / 离线下载
  const bust = (u) => u + (u.indexOf('?') > 0 ? '&' : '?') + 't=' + Date.now();
  const pollShare = async (expr) => ev("(async function(){ var u=" + JSON.stringify(sh1.url) + "; for (var i=0;i<40;i++){ try { var r = await fetch(u + '?t=' + Date.now() + '&i=' + i, {cache:'no-store'}); if (r.status === 200){ var t = await r.text(); var res = (" + expr + ")(r, t); if (res) return res; } } catch(e){} await new Promise(function(z){setTimeout(z,3000)}); } return null })()");
  const shareFetch = await pollShare("function(r,t){ return { status:r.status, ct:r.headers.get('content-type')||'' } }");
  chk('分享页 URL 公网可访问 (200)（GitHub Pages 首次生效有延迟，轮询最长 120s）', !!shareFetch && shareFetch.status === 200 && shareFetch.ct.indexOf('text/html') >= 0, shareFetch);
  const dlFetch = await ev("fetch(document.getElementById('shareDl').getAttribute('href')).then(function(r){ return r.text().then(function(t){ var cd=r.headers.get('content-disposition')||''; return { status:r.status, cd:cd, hasT: t.indexOf('只读分享页')>=0, hasPlay: t.indexOf('id=\"playBtn\"')>=0, hasFinger: t.indexOf('fill-opacity=\".92\"')>=0, hasTitle: t.indexOf(state.title)>=0 } }) })");
  chk('离线分享页 (?dl=1) 是附件下载、自包含简谱(带指法)+播放器+曲名', dlFetch.status === 200 && dlFetch.cd.indexOf('attachment') >= 0 && dlFetch.hasT && dlFetch.hasPlay && dlFetch.hasFinger && dlFetch.hasTitle, { cd: dlFetch.cd.slice(0, 40), ...dlFetch });
  const pageContent = await pollShare("function(r,t){ return { hasT:t.indexOf('只读分享页')>=0, hasPlay:t.indexOf('id=\"playBtn\"')>=0, hasFinger:t.indexOf('fill-opacity=\".92\"')>=0, hasTitle:t.indexOf(state.title)>=0, hasStaffTab:t.indexOf('data-v=\"staff\"')>=0, hasApiWrite: t.indexOf('/api/scores')>=0, inline:t.indexOf('abcjs_basic')>=0, local:t.indexOf('127.0.0.1')<0 && t.indexOf('localhost')<0 } }");
  chk('在线分享页：只读标记 / 简谱(带指法) / 播放器 / 五线谱页签 / 无写入接口', !!pageContent && pageContent.hasT && pageContent.hasPlay && pageContent.hasFinger && pageContent.hasTitle && pageContent.hasStaffTab && !pageContent.hasApiWrite, pageContent);
  chk('在线分享页内嵌五线谱库、不含本机地址（别人手机/电脑能直接看）', !!pageContent && pageContent.inline && pageContent.local, pageContent);

  // Esc 关闭弹窗
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 'ok'");
  await sleep(120);
  chk('Esc 关闭分享弹窗', await ev("document.getElementById('shareMask').hidden === true"));

  // ---------- 4. 曲谱库行内分享 / 徽标 / 取消分享 ----------
  await ev("(function(){ var t=document.querySelector('.tab[data-tab=\"hist\"]'); t.click(); return 'ok' })()");
  await sleep(300);
  const rowSharedNow = await ev("(function(){ var r=document.querySelector('#histList .hist-row'); return { cur:(r.querySelector('.hr-title')||{}).textContent||'', badge:!!r.querySelector('.hr-shared') } })()");
  chk('当前已分享的曲谱在库里显示「已分享」徽标', rowSharedNow.badge && rowSharedNow.cur.indexOf('已分享') >= 0, rowSharedNow);

  // 行内分享按钮点第一条 → 拿回同一个 token（幂等）
  await ev("document.querySelector('#histList .hist-row .hb.share').click(); 'ok'");
  const rowModal = await waitFor("!document.getElementById('shareMask').hidden && document.getElementById('shareUrl').value.split('/s/').length > 1 && document.getElementById('shareUrl').value.split('/s/')[1].length >= 12", 40000, 150);
  const tok2 = rowModal ? (await ev("document.getElementById('shareUrl').value.split('/s/')[1]")).replace(/\/+$/, '') : '';
  chk('行内「分享」也能打开弹窗，同一首谱拿到同一个 token', rowModal && tok2 === tok1, { tok1, tok2 });

  // 取消分享
  await ev("document.getElementById('shareUnshare').click(); 'ok'");
  const unOk = await waitFor("document.getElementById('shareMask').hidden === true && _histCache.filter(function(x){return x.id===" + JSON.stringify(firstId) + "})[0].shared === false", 30000, 200);
  await sleep(250);
  const afterUn = await ev("(function(){ var r=document.querySelector('#histList .hist-row'); return { badge:!!document.querySelector('#histList .hr-shared'), st:state.shareToken, anyShared:_histCache.some(function(x){return x.shared}) } })()");
  chk('取消分享：弹窗关闭、库里无「已分享」徽标、state.shareToken 清空', unOk && !afterUn.badge && afterUn.st === '' && !afterUn.anyShared, afterUn);
  const dead = await ev("(async function(){ var u=" + JSON.stringify(sh1.url) + "; for (var i=0;i<40;i++){ try { var r = await fetch(u + '?t=' + Date.now() + '&i=' + i, {cache:'no-store'}); if (r.status === 404) return 404; } catch(e){} await new Promise(function(z){setTimeout(z,4000)}); } return 0 })()");
  chk('取消分享后旧链接 404（公网/CDN 也删掉，最长等 160s）', dead === 404, dead);

  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  ws.close(); proc.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：' + e.stack); process.exit(2); });