/* v0.41.0 回归（Edge headless + CDP 真页面）：转谱任务队列
   1) 一次选 3 个音频 → 第 1 个在转，后 2 个进队列并显示（可见任务）
   2) 拖第三行到第二行上面 → JOB.queue 顺序交换
   3) 精准取消某个排队项 → 只移除该项，正在跑的任务不受影响（JOB.cur/后端 busy 不变）
   4) 取消正在跑的 → 下一个排队项自动开始
   5) 再取消 → 队列清空、后端空闲、曲谱库数量不变 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9361;
const BASE = 'http://127.0.0.1:8000';
const WAV_A = 'D:\\拾谱\\server\\tmp\\_v24_cancel_A.wav';
const WAV_B = 'D:\\拾谱\\server\\tmp\\_v24_cancel_B.wav';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function hget(p) { const r = await fetch(BASE + p, { cache: 'no-store' }); return r.json(); }
async function waitFor(fn, ms, step = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { let v = null; try { v = await fn(); } catch (e) {} if (v) return v; await sleep(step); }
  return null;
}

(async () => {
  if (!fs.existsSync(WAV_A) || !fs.existsSync(WAV_B)) { console.error('缺少测试音频（先跑 _v24_cancel_api.py 生成）'); process.exit(2); }
  const h0 = await hget('/api/health');
  if (h0.busy) { console.error('后端忙，先等空闲'); process.exit(2); }
  const nScores0 = (await hget('/api/scores')).items.length;
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v41q_' + Date.now()),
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
  let pass = 0, fail = 0;
  function chk(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); } }

  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Page.navigate', { url: BASE + '/' });
  await waitFor(() => ev("!!(window.synth && window.state && document.getElementById('jobQueue'))"), 40000, 250);
  await ev("(function(){ var e=document.getElementById('engineSel'); if(e) e.value='piano'; var s=document.getElementById('sepSel'); if(s) s.value='none'; return 'ok'; })()");
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  await send('DOM.setFileInputFiles', { files: [WAV_A, WAV_B, WAV_A], nodeId: q.result.nodeId });

  const snapshot = () => ev(`(function(){
    var rows = Array.prototype.slice.call(document.querySelectorAll('#jobQueue .qrow'));
    return {
      curJob: JOB.cur ? JOB.cur.job : null,
      runningName: JOB.running ? JOB.running.name : null,
      queueNames: JOB.queue.map(function(it){ return it.name }),
      queueIds: JOB.queue.map(function(it){ return it.id }),
      rows: rows.map(function(r){ return { cls: r.className, name: (r.querySelector('.qname')||{}).textContent || '', qid: r.dataset.qid || '' } }),
      on: document.getElementById('jobQueue').classList.contains('on'),
      curStatus: JOB.cur && JOB.cur.item ? JOB.cur.item.status : '',
      runStatus: JOB.running ? JOB.running.status : ''
    };
  })()`);

  const st1 = await waitFor(async () => { const s = await snapshot(); return (s.curJob && s.queueNames.length === 2) ? s : null; }, 15000, 150);
  chk('三个音频：第 1 个在转，后 2 个进队列', !!st1 && st1.on && st1.rows.length === 3 && st1.rows[0].cls.indexOf('running') >= 0 && st1.rows[1].cls.indexOf('queued') >= 0 && st1.rows[2].cls.indexOf('queued') >= 0, st1);
  const job1 = st1.curJob;
  const qNames0 = st1.queueNames.slice();
  const qIds0 = st1.queueIds.slice();

  // 2) 拖第三行到第二行上面
  await ev("document.getElementById('jobQueue').scrollIntoView({block:'center'}); 'ok'");
  await sleep(200);
  const rects = await ev("(function(){ var hs=document.querySelectorAll('#jobQueue .qrow.queued .qhandle'); var rr=[]; for(var i=0;i<hs.length;i++){ var b=hs[i].getBoundingClientRect(); rr.push({x:b.left+b.width/2, y:b.top+b.height/2, rowTop:hs[i].closest('.qrow').getBoundingClientRect().top, rowH:hs[i].closest('.qrow').getBoundingClientRect().height}); } return rr; })()");
  if (rects && rects.length === 2) {
    const from = rects[1], to = rects[0];
    const targetY = to.rowTop + to.rowH * 0.2;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    for (let k = 1; k <= 6; k++) {
      const yy = from.y + (targetY - from.y) * k / 6;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: yy, button: 'left', buttons: 1 });
      await sleep(35);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x, y: targetY, button: 'left', clickCount: 1 });
    await sleep(250);
  }
  const st2 = await snapshot();
  chk('拖动排队项：顺序互换', st2.queueNames.length === 2 && st2.queueNames[0] === qNames0[1] && st2.queueNames[1] === qNames0[0], { before: qNames0, after: st2.queueNames, rects });
  chk('拖动只改排队顺序：正在跑的任务不变', st2.curJob === job1 && st2.runStatus === 'running', { cur: st2.curJob, want: job1 });

  // 3) 精准取消排队中的第二项（现在队列里是原第 3 行，qNames0[0]）
  const st2b = await snapshot();
  const cancelTargetName = st2b.queueNames[1];
  await ev("(function(){ var rows=document.querySelectorAll('#jobQueue .qrow.queued'); var r=rows[1]; var b=r.querySelector('.qcbtn'); b.click(); return 'ok'; })()");
  await sleep(200);
  const st3 = await snapshot();
  chk('精准取消排队项：只移除该一份', st3.queueNames.length === 1 && st3.queueNames[0] === st2b.queueNames[0] && st3.queueNames.indexOf(cancelTargetName) < 0, { before: st2b.queueNames, target: cancelTargetName, after: st3.queueNames });
  chk('精准取消排队项：正在跑的任务完全不受影响', st3.curJob === job1 && st3.runStatus === 'running', { cur: st3.curJob, run: st3.runStatus, status: st3.curStatus });
  const hDuring = await hget('/api/health');
  const pDuring = await hget('/api/progress?job=' + encodeURIComponent(job1));
  chk('精准取消排队项：后端仍在跑原任务（不是 cancel）', hDuring.busy === true && !pDuring.cancelled, { busy: hDuring.busy, cancelled: pDuring.cancelled });
  chk('队列 DOM 行数 = 1 正在 + 1 排队', st3.rows.length === 2, st3.rows);

  // 4) 取消正在跑的 → 剩余排队项自动开始
  await ev("document.getElementById('btnCancelJob').click(); 'ok'");
  const st4 = await waitFor(async () => { const s = await snapshot(); return (s.curJob && s.curJob !== job1 && s.queueNames.length === 0) ? s : null; }, 15000, 150);
  chk('取消正在跑的：下一个排队项自动开始，队列清空', !!st4 && st4.rows.length === 1 && st4.rows[0].cls.indexOf('running') >= 0, st4);
  const job2 = st4 ? st4.curJob : '';

  // 5) 取消第二个 → 空闲、队列隐藏、曲谱未多存
  await sleep(300);
  await ev("document.getElementById('btnCancelJob').click(); 'ok'");
  const idle = await waitFor(async () => { const s = await snapshot(); const h = await hget('/api/health'); return (!s.curJob && !s.runStatus && s.queueNames.length === 0 && h.busy === false) ? { s, h } : null; }, 20000, 200);
  chk('全部取消后：页面队列清空、后端空闲', !!idle, idle ? { cur: idle.s.curJob, q: idle.s.queueNames, busy: idle.h.busy } : null);
  await sleep(300);
  const vis = await ev("(function(){ var b=document.getElementById('jobQueue'); return { on:b.classList.contains('on'), n:b.querySelectorAll('.qrow').length, disp:getComputedStyle(b).display }; })()");
  chk('队列清空后自动隐藏', vis.on === false && vis.n === 0, vis);
  const nScores1 = (await hget('/api/scores')).items.length;
  chk('被取消的任务不会写进曲谱库', nScores1 === nScores0, { before: nScores0, after: nScores1 });
  chk('页面无 JS 未捕获异常', exceptions.length === 0, exceptions);

  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });