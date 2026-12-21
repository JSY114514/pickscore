/* v0.39.0 真页面测试（Edge headless + CDP）：歌词 · 反复 / 跳房子 / 跳转记号 面板
   1) 工具栏有「歌词·反复」按钮，点开面板
   2) 填歌词 + 加反复段 / 跳房子 / 跳转记号 → 应用 → 简谱 SVG 里出现对应元素
   3) 重新打开面板，行从 state.marks 还原
   4) 删一行再应用 → 对应记号消失；清空全部 → state.lyrics='' / marks=null
   5) 390 宽手机上弹窗不溢出屏幕；全程无页面异常 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9371;
const TARGET = 'http://127.0.0.1:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v39_' + Date.now()),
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
  async function shot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r.result && r.result.data) fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
  }
  let pass = 0, fail = 0;
  const chk = (name, ok, extra) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); };

  await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: TARGET });
  await waitFor("!!(window.synth && window.state && window.BACKEND_OK === true && typeof openJpPub === 'function' && typeof applyJpPub === 'function')", 40000, 200);

  // 载入示例（本地谱，不写曲谱库），切到简谱
  await ev("document.getElementById('btnDemo').click(); 'ok'");
  await waitFor("state.notes && state.notes.length > 0 && editBusy === false", 8000);
  await ev("(function(){ var b=document.querySelector('#viewSeg button[data-view=\"jianpu\"]'); if(b) b.click(); return 'ok' })()");
  await sleep(200);

  // ---------- 1. 按钮 + 面板 ----------
  const hasBtn = await ev("!!document.getElementById('btnJpPub')");
  chk('工具栏有「歌词·反复」按钮', hasBtn);
  await ev("document.getElementById('btnJpPub').click(); 'ok'");
  await sleep(150);
  chk('面板打开', await ev("document.getElementById('jpPubMask').hidden === false"));
  chk('面板标题说明齐全', await ev("document.getElementById('jpPubTitle').textContent.indexOf('跳房子') >= 0 && document.querySelectorAll('#jpPubMask .jppub-add').length === 3"));

  // ---------- 2. 填内容并应用 ----------
  await ev(`(function(){
    document.getElementById('jpLyrics').value = '一 二 三 四 - 五 六 七 八 - -';
    document.getElementById('btnJpRepAdd').click();
    var r = document.querySelector('#jpRepList .jppub-row'); r.querySelector('.rp-a').value = '1'; r.querySelector('.rp-b').value = '2';
    document.getElementById('btnJpVoltaAdd').click();
    var v = document.querySelector('#jpVoltaList .jppub-row'); v.querySelector('.vl-a').value = '3'; v.querySelector('.vl-b').value = '3';
    document.getElementById('btnJpJumpAdd').click();
    var j = document.querySelectorAll('#jpJumpList .jppub-row')[0]; j.querySelector('.jm-bar').value = '1'; j.querySelector('.jm-kind').value = 'segno';
    document.getElementById('btnJpJumpAdd').click();
    var j2 = document.querySelectorAll('#jpJumpList .jppub-row')[1]; j2.querySelector('.jm-bar').value = '4'; j2.querySelector('.jm-kind').value = 'fine';
    document.getElementById('btnJpPubApply').click(); return 'ok';
  })()`);
  const applied = await waitFor("editBusy === false && (state.jianpuSvg || '').indexOf('>一</text>') >= 0 && (state.jianpuSvg || '').indexOf('>Fine</text>') >= 0", 20000, 150);
  chk('应用后简谱出现歌词 / Fine', applied);
  chk('面板应用后自动关闭', await ev("document.getElementById('jpPubMask').hidden === true"));
  const st1 = await ev("({lyr: state.lyrics, rep: (state.marks||{}).repeat, vol: (state.marks||{}).volta, jmp: (state.marks||{}).jumps, svg: state.jianpuSvg})");
  chk('state.lyrics 已写入', st1.lyr.indexOf('一 二 三 四') === 0, st1.lyr);
  chk('state.marks 三张表齐全', st1.rep.length === 1 && st1.rep[0].start === 0 && st1.rep[0].end === 1 && st1.vol.length === 1 && st1.vol[0].label === '1.' && st1.jmp.length === 2, { rep: st1.rep, vol: st1.vol, jmp: st1.jmp });
  chk('SVG 歌词「一」「八」', st1.svg.indexOf('>一</text>') >= 0 && st1.svg.indexOf('>八</text>') >= 0);
  chk('SVG 歌词延音「—」', st1.svg.indexOf('>—</text>') >= 0);
  chk('SVG 反复小节线（粗线 3.4）', st1.svg.indexOf('stroke-width="3.4"') >= 0);
  chk('SVG 跳房子 1. 标签', st1.svg.indexOf('>1.</text>') >= 0);
  chk('SVG Segno 记号', st1.svg.indexOf('stroke-width="1.5" stroke-linecap="round"') >= 0);
  chk('SVG Fine 文字', st1.svg.indexOf('>Fine</text>') >= 0);
  chk('无延音弧折线', await ev("(function(){ var s=state.jianpuSvg||''; var re=/<path d=\"M([\\d.-]+) ([\\d.-]+) C[\\d.-]+ [\\d.-]+, [\\d.-]+ [\\d.-]+, ([\\d.-]+) ([\\d.-]+)\" fill=\"none\" stroke=\"#1A1D23\" stroke-width=\"1\\.[12]\"/g, m, bad=0; while((m=re.exec(s))){ if(Math.abs(+m[2]-+m[4])>0.01) bad++ } return bad })()") === 0);
  await shot('D:\\拾谱\\server\\tmp\\_v39_live_desktop.png');

  // ---------- 3. 重开面板还原 ----------
  await ev("document.getElementById('btnJpPub').click(); 'ok'");
  await sleep(120);
  const restored = await ev("({ta: document.getElementById('jpLyrics').value, rep: document.querySelectorAll('#jpRepList .jppub-row').length, vol: document.querySelectorAll('#jpVoltaList .jppub-row').length, jmp: document.querySelectorAll('#jpJumpList .jppub-row').length, ra: (document.querySelector('#jpRepList .rp-a')||{}).value, rb: (document.querySelector('#jpRepList .rp-b')||{}).value, jk: [].map.call(document.querySelectorAll('#jpJumpList .jm-kind'), function(s){return s.value}), jb: [].map.call(document.querySelectorAll('#jpJumpList .jm-bar'), function(s){return s.value})})");
  chk('面板还原歌词与各行（小节号 1 基）', restored.ta.indexOf('一 二 三') === 0 && restored.rep === 1 && restored.vol === 1 && restored.jmp === 2 && restored.ra === '1' && restored.rb === '2', restored);
  chk('面板还原跳转记号种类 / 小节', restored.jk.join(',') === 'segno,fine' && restored.jb.join(',') === '1,4', [restored.jk, restored.jb]);

  // ---------- 4. 删一行 → 应用；清空 → 应用 ----------
  await ev("(function(){ document.querySelectorAll('#jpJumpList .jppub-row')[0].querySelector('.jppub-del').click(); document.getElementById('btnJpPubApply').click(); return 'ok' })()");
  const delOk = await waitFor("editBusy === false && (state.marks||{}).jumps && state.marks.jumps.length === 1 && (state.jianpuSvg || '').indexOf('stroke-width=\"1.5\" stroke-linecap=\"round\"') < 0", 20000, 150);
  chk('删掉 Segno 行后谱面不再画 Segno', delOk, await ev("({j: (state.marks||{}).jumps})"));
  chk('Fine 仍在', await ev("(state.jianpuSvg||'').indexOf('>Fine</text>') >= 0"));
  await ev("(function(){ document.getElementById('btnJpPub').click(); document.getElementById('btnJpPubClear').click(); document.getElementById('btnJpPubApply').click(); return 'ok' })()");
  const clrOk = await waitFor("editBusy === false && state.lyrics === '' && !state.marks && (state.jianpuSvg || '').indexOf('>一</text>') < 0 && (state.jianpuSvg || '').indexOf('>Fine</text>') < 0", 20000, 150);
  chk('清空全部 → 歌词 / 记号全部从谱面消失', clrOk, await ev("({lyr: state.lyrics, marks: state.marks})"));

  // ---------- 5. 390 宽手机：面板不溢出 ----------
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(200);
  await ev("document.getElementById('btnJpPub').click(); 'ok'");
  await ev(`(function(){
    document.getElementById('jpLyrics').value = '夜 空 中 最 亮 的 星 - - 星 请 指 引 我 前 进 的 方 向';
    document.getElementById('btnJpJumpAdd').click();
    var j = document.querySelector('#jpJumpList .jppub-row'); j.querySelector('.jm-bar').value = '3'; j.querySelector('.jm-kind').value = 'dsCoda';
    return 'ok';
  })()`);
  await sleep(150);
  const mob = await ev("(function(){ var d=document.querySelector('#jpPubMask .jppub-dlg').getBoundingClientRect(); var s=document.querySelector('#jpPubMask .jppub-dlg'); var over=[].filter.call(s.querySelectorAll('input,select,textarea,button'), function(el){ var r=el.getBoundingClientRect(); return r.right > d.right + 1 || r.left < d.left - 1 }); return {dl:d.left, dr:d.right, dw:d.width, vw:innerWidth, docW:document.documentElement.scrollWidth, over:over.length} })()");
  chk('390 宽：弹窗在屏内、不横向溢出', mob.dl >= 0 && mob.dr <= 390.5 && mob.over === 0 && mob.docW <= 392, mob);
  const btn = await ev("(function(){ var b=document.getElementById('btnJpPub').getBoundingClientRect(); return {w:b.width, h:b.height, vis:b.height>0} })()");
  chk('390 宽：歌词·反复按钮可见且够大好点', btn.vis && btn.h >= 34, btn);
  await shot('D:\\拾谱\\server\\tmp\\_v39_live_mobile_panel.png');

  console.log('\n==== 通过 ' + pass + '，失败 ' + fail + ' ====');
  if (exceptions.length) console.log('页面异常：', exceptions.slice(0, 5));
  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });