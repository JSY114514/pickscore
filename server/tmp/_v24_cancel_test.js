/* v0.24.2 回归（Edge headless + CDP 真页面 + 真后端）——「取消转谱」：
   1) 拖音频进页面 → 进度区出现「取消」按钮，任务进识别阶段
   2) 点「取消」→ 文案立刻变「已取消 · 可以重新选文件了」、按钮收起、JOB.cur 清空、不写「✕ 出错」
      → 后端 busy 归 false（槽位释放）、POST /api/cancel hit、前端 XHR 以 cancelled 结束
   3) 取消后马上拖另一份音频 → 不被 409 挡、直接进识别；旧「已取消」计时器不会把新任务进度藏掉
   4) 转谱中直接拖新文件 → 旧的自动取消（后端收到 cancel 标记）并立刻开新任务，不排队
   5) 后端忙时拖文件 → 进排队提示（带「点取消可放弃」）→ 点取消立刻退队、不再发请求；后端任务被取消后空闲 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9342;
const BASE = 'http://127.0.0.1:8000';
const TARGET = BASE + '/';
const WAV_A = 'D:\\拾谱\\server\\tmp\\_v24_cancel_A.wav';
const WAV_B = 'D:\\拾谱\\server\\tmp\\_v24_cancel_B.wav';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function hget(p) { const r = await fetch(BASE + p, { cache: 'no-store' }); return r.json(); }
async function waitFor(fn, ms, step = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { let v = null; try { v = await fn(); } catch (e) {} if (v) return v; await sleep(step); }
  return null;
}

(async () => {
  if (!fs.existsSync(WAV_A) || !fs.existsSync(WAV_B)) { console.error('缺少测试音频（先跑 _v24_cancel_api.py 生成）'); process.exit(2); }
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio',
    '--window-size=1400,1000', '--user-data-dir=' + path.join(os.tmpdir(), '_edge_v24c_' + Date.now()),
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
  await send('Page.navigate', { url: TARGET });
  await waitFor(() => ev("!!(window.synth && window.state && state.notes && state.notes.length && document.getElementById('result').classList.contains('on'))"), 40000, 250);

  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileInput' });
  const setFile = async (p) => { await send('DOM.setFileInputFiles', { files: [p], nodeId: q.result.nodeId }); };

  const verTag = await ev("document.getElementById('verTag').textContent");
  chk('页面版本号 0.x', /0\.\d+\.\d+/.test(verTag), verTag);
  chk('取消按钮存在且初始隐藏（无 .on、display:none）', await ev("(function(){ var b=document.getElementById('btnCancelJob'); return !!b && !b.classList.contains('on') && getComputedStyle(b).display==='none'; })()"));

  // 固定引擎/分离设置 = 可预期的 path；并给 postForm 打点
  await ev(`(function(){
    var e=document.getElementById('engineSel'); if(e) e.value='piano';
    var s=document.getElementById('sepSel'); if(s) s.value='none';
    window.__pf=[];
    var _pf=window.postForm;
    window.postForm=function(url,fd,onUp,ctl){
      var rec={job:((url.match(/job=([^&]+)/)||[])[1]||''), ok:null, err:null, cancelled:false, t:Date.now()};
      __pf.push(rec);
      return _pf(url,fd,onUp,ctl).then(function(r){ rec.ok=true; rec.t1=Date.now(); return r; },
        function(e){ rec.err=(e&&e.message)||String(e); rec.cancelled=!!(e&&e.cancelled); rec.t1=Date.now(); throw e; });
    };
    return 'ok';
  })()`);
  const pg = () => ev(`({progOn:document.getElementById('prog').classList.contains('on'), label:document.getElementById('progLabel').textContent, cancelOn:document.getElementById('btnCancelJob').classList.contains('on'), cur:(window.JOB&&JOB.cur)?JOB.cur.job:null, seq:JOB.seq, pf:__pf.slice()})`);
  const stageOf = async (job) => { try { const p = await hget('/api/progress?job=' + encodeURIComponent(job)); return p.stage || ''; } catch (e) { return ''; } };
  const busy = async () => { try { return !!(await hget('/api/health')).busy; } catch (e) { return null; } };

  const h0 = await hget('/api/health');
  chk('后端 0.x 且空闲', /^\d+\.\d+\.\d+/.test(h0.version || '') && h0.busy === false, { v: h0.version, b: h0.busy });

  // ---------- 1) 拖 A，出现取消按钮，进识别 ----------
  await setFile(WAV_A);
  const up1 = await waitFor(async () => { const s = await pg(); return (s.cur && s.cancelOn && s.progOn) ? s : null; }, 10000, 100);
  chk('开始转谱：进度区亮起、出现「取消」按钮、JOB.cur 有任务', !!up1, up1);
  const jobA = up1 ? up1.cur : '';
  const trA = await waitFor(async () => (await stageOf(jobA)) === 'transcribe', 60000, 250);
  chk('任务 A 进入识别阶段（Transkun 正在跑）', !!trA, await stageOf(jobA));

  // ---------- 2) 点「取消」 ----------
  await sleep(600);
  const tCancel = Date.now();
  await ev("document.getElementById('btnCancelJob').click(); 'ok'");
  await sleep(250);
  let s = await pg();
  chk('点取消：文案立刻变「已取消 · 可以重新选文件了」', s.label.indexOf('已取消') >= 0 && s.label.indexOf('重新选') >= 0, s.label);
  chk('点取消：按钮收起、JOB.cur 清空', s.cancelOn === false && s.cur === null, { c: s.cancelOn, cur: s.cur });
  chk('点取消：XHR 立刻以 cancelled 结束', (s.pf.find(r => r.job === jobA) || {}).cancelled === true, s.pf);
  await sleep(900);
  s = await pg();
  chk('取消 1 秒后仍是「已取消」、没有写「✕」报错', s.label.indexOf('已取消') >= 0 && s.label.indexOf('✕') < 0, s.label);
  const freed = await waitFor(async () => (await busy()) === false, 30000, 300);
  chk('取消后后端槽位释放（/api/health busy=false）', !!freed, { busy: await busy(), ms: Date.now() - tCancel });
  const pA = await hget('/api/progress?job=' + encodeURIComponent(jobA));
  chk('后端进度标明 cancelled=true', pA.cancelled === true, pA);

  // ---------- 3) 取消后马上拖 B（此时「已取消」1.6 秒计时器还没到） ----------
  await setFile(WAV_B);
  const up2 = await waitFor(async () => { const s2 = await pg(); return (s2.cur && s2.cur !== jobA) ? s2 : null; }, 10000, 100);
  chk('取消后马上拖新文件：新任务 B 立刻开跑（未排队）', !!up2, up2);
  const jobB = up2 ? up2.cur : '';
  await sleep(1400);   // 越过旧「已取消」1.6 秒计时器
  s = await pg();
  chk('旧「已取消」计时器没把新任务的进度区藏掉（progOn=true）', s.progOn === true && s.cur === jobB && s.cancelOn === true, { on: s.progOn, cur: s.cur, c: s.cancelOn, label: s.label });
  const trB = await waitFor(async () => (await stageOf(jobB)) === 'transcribe', 60000, 250);
  chk('新任务 B 直接进入识别（没被 409 挡住）', !!trB, await stageOf(jobB));
  const pfb = (await pg()).pf.filter(r => r.job === jobB);
  chk('B 的 postForm 无 409 报错', pfb.length >= 1 && pfb.every(r => r.err === null), pfb);

  // ---------- 4) 转谱中直接拖新文件 → 旧的自动取消、开新任务 ----------
  await sleep(500);
  await ev("window.__lbls=[]; window.__lblT=setInterval(function(){ __lbls.push(document.getElementById('progLabel').textContent); if(__lbls.length>600) __lbls.shift(); }, 120); 'ok'");
  await setFile(WAV_A);
  const up3 = await waitFor(async () => { const s3 = await pg(); return (s3.cur && s3.cur !== jobB) ? s3 : null; }, 5000, 100);
  chk('转谱中拖新文件：旧的自动作废、新任务 A2 立刻开始', !!up3, up3);
  const jobA2 = up3 ? up3.cur : '';
  s = await pg();
  const rb = s.pf.find(r => r.job === jobB) || {};
  chk('旧的 B：前端请求以「已取消」abort', rb.cancelled === true && rb.err === '已取消', rb);
  chk('旧的 B：没有把「✕」抢写到进度区', s.label.indexOf('✕') < 0, s.label);
  const trA2 = await waitFor(async () => (await stageOf(jobA2)) === 'transcribe', 60000, 250);
  chk('新任务 A2 直接进入识别（不排队；文案不含「排队」）', !!trA2 && (await pg()).label.indexOf('排队') < 0, { st: await stageOf(jobA2), label: (await pg()).label });
  const pB = await hget('/api/progress?job=' + encodeURIComponent(jobB));
  chk('后端 B 的进度标明 cancelled=true（取消标记送达）', pB.cancelled === true, pB);
  // A2 可能撞一次 409（B 还要跑完当前那段 ~若干秒推理才停、释放槽位），应自动按「正在停止上一份」等待后成功
  await sleep(500);
  const pfa2 = (await pg()).pf.filter(r => r.job === jobA2);
  const lastA2 = pfa2[pfa2.length - 1] || {};
  chk('A2 的 postForm：撞 409 后重试（≤2 次），最后一次被后端接收正在跑（err=null，无其它错误）',
      pfa2.length >= 1 && lastA2.err === null && pfa2.slice(0, -1).every(r => /409/.test(r.err || '')) && pfa2.filter(r => r.err).length <= 2, pfa2);
  const lbls = await ev("(function(){ clearInterval(window.__lblT); return window.__lbls; })()");
  const hit409 = pfa2.some(r => r.err);
  chk('若 A2 等了槽位：期间文案是「正在停止上一份（它已跑 N 秒）…（点「取消」可放弃）」、不出现 ✕',
      !hit409 || (lbls.some(t => t.indexOf('正在停止上一份') >= 0 && t.indexOf('取消') >= 0) && !lbls.some(t => t.indexOf('✕') >= 0)), lbls.filter((t, i, a) => a.indexOf(t) === i).slice(-6));

  // ---------- 5) 后端忙（外部占着任务）时拖文件 → 排队提示可取消 ----------
  // 先取消 A2 让槽位空出来（同时验证第二次取消按钮一样好使）
  await ev("document.getElementById('btnCancelJob').click(); 'ok'");
  await sleep(300);
  s = await pg();
  chk('第二次点取消：文案「已取消」、按钮收起', s.label.indexOf('已取消') >= 0 && s.cancelOn === false && s.cur === null, s);
  const freed2 = await waitFor(async () => (await busy()) === false, 30000, 300);
  chk('A2 取消后 busy=false', !!freed2);

  // node 侧直接占住后端
  const nj = 'nodeq_' + Date.now().toString(36);
  const buf = fs.readFileSync(WAV_B);
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'audio/wav' }), '_v24_cancel_B.wav');
  const nodeJobPromise = fetch(BASE + '/api/transcribe?job=' + nj + '&engine=piano&separate=0&mode=fast&title=nodeq-' + nj,
    { method: 'POST', body: fd }).then(async r => ({ status: r.status, body: (await r.text()).slice(0, 120) })).catch(e => ({ status: -1, body: String(e) }));
  const nodeTr = await waitFor(async () => (await stageOf(nj)) === 'transcribe', 60000, 250);
  chk('外部任务占住后端（进入识别）', !!nodeTr, await stageOf(nj));

  const pfBefore = (await pg()).pf.length;
  await setFile(WAV_A);
  const qlabel = await waitFor(async () => { const s4 = await pg(); return (s4.label.indexOf('排队') >= 0 || s4.label.indexOf('正在停止') >= 0) ? s4 : null; }, 8000, 100);
  chk('后端忙时拖文件：进入等待提示且提示可取消（按钮在）', !!qlabel && qlabel.label.indexOf('取消') >= 0 && qlabel.cancelOn === true, qlabel && qlabel.label);
  chk('文案是「处理上一份·排队中」且提示可取消', !!qlabel && qlabel.label.indexOf('取消') >= 0 && qlabel.label.indexOf('排队') >= 0, qlabel && qlabel.label);
  await sleep(300);
  await ev("document.getElementById('btnCancelJob').click(); 'ok'");
  await sleep(300);
  s = await pg();
  chk('排队中取消：文案「已取消」、按钮收起、JOB.cur 清空', s.label.indexOf('已取消') >= 0 && s.cancelOn === false && s.cur === null, s);
  const pfAfterCancel = s.pf.length;
  await sleep(2600);
  s = await pg();
  chk('排队中取消后：不再重试发请求、也不再写排队文案', s.pf.length === pfAfterCancel && s.label.indexOf('排队') < 0 && s.cur === null, { n0: pfAfterCancel, n1: s.pf.length, label: s.label });

  // 收尾：取消 node 占用的任务
  const rc = await (await fetch(BASE + '/api/cancel?job=' + nj, { method: 'POST' })).json();
  const nr = await nodeJobPromise;
  chk('node 占位任务被取消：hit=true、返回 499', rc.hit === true && nr.status === 499, { rc, nr });
  const freed3 = await waitFor(async () => (await busy()) === false, 30000, 300);
  chk('收尾后 busy=false', !!freed3);

  await sleep(2300);
  s = await pg();
  chk('最终界面干净：进度区已收起、无取消按钮、无报错文案', s.progOn === false && s.cancelOn === false && s.label.indexOf('✕') < 0, s);
  chk('全程无页面异常', exceptions.length === 0, exceptions.slice(0, 3));
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
  try { ws.close(); } catch (e) {}
  try { proc.kill(); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(3); });