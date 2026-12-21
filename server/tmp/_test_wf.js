// v0.31.0 瀑布流试听：88 键几何 / 音符条矩形 / wfTick 窗口推进（从 web/app.js 抽函数做纯逻辑单测）
const fs = require('fs');
const SRC = fs.readFileSync('D:/拾谱/web/app.js', 'utf8');
function grab(name){
  const i = SRC.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('找不到函数 ' + name);
  const j = SRC.indexOf('{', i);
  let depth = 0, end = -1;
  for (let k = j; k < SRC.length; k++){
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}'){ depth--; if (depth === 0){ end = k + 1; break; } }
  }
  if (end < 0) throw new Error(name + ' 括号没配平');
  return SRC.slice(i, end);
}
let pass = 0, fail = 0;
function ck(name, cond, extra){
  if (cond){ pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}

const G = new Function(
  'var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,11];\n'.replace('11', '1') +
  'var VKB_LO = 21, VKB_HI = 108;\n' + grab('wfKeyGeom') + '\n' + grab('wfNoteRect') +
  '\nreturn { geom: wfKeyGeom, rect: wfNoteRect };')();

// ---------- 1. wfKeyGeom：88 键 = 52 白 + 36 黑，铺满画布宽 ----------
(function(){
  const W = 1040, g = G.geom(W);
  const ms = Object.keys(g.keys).map(Number).sort((a, b) => a - b);
  let w = 0, b = 0, ok = true;
  for (const m of ms){
    if (g.keys[m].white) w++; else b++;
    if (g.keys[m].x < -1e-6 || g.keys[m].x + g.keys[m].w > W + 1e-6) ok = false;
  }
  ck('88 键：21–108 全在（52 白 + 36 黑）', ms.length === 88 && ms[0] === 21 && ms[ms.length - 1] === 108 && w === 52 && b === 36, { n: ms.length, w, b });
  ck('白键等宽 = W/52 且首尾贴边', Math.abs(g.ww - W / 52) < 1e-9 && Math.abs(g.keys[21].x) < 1e-9 && Math.abs(g.keys[108].x + g.keys[108].w - W) < 1e-9);
  ck('所有键都在画布内', ok);
  // 白键连续无缝
  const whites = ms.filter(m => g.keys[m].white);
  let seam = 0;
  for (let i = 1; i < whites.length; i++){
    if (Math.abs(g.keys[whites[i]].x - (g.keys[whites[i - 1]].x + g.keys[whites[i - 1]].w)) > 1e-9) seam++;
  }
  ck('52 个白键首尾相接无缝', seam === 0, { seam });
  // 黑键：宽 0.62 白键，中心压在白键交界（例：61 C#4 在 60/62 之间；22 A#0 在 21/23 之间）
  const bk = g.keys[61], b0 = g.keys[22];
  ck('黑键 61 宽 0.62×白键、中心 = 60 与 62 白键交界 x', Math.abs(bk.w - g.ww * 0.62) < 1e-9 && Math.abs((bk.x + bk.w / 2) - (g.keys[62].x)) < 1e-9, { c: bk.x + bk.w / 2, edge: g.keys[62].x });
  ck('最低黑键 22 中心 = 21 与 23 白键交界 x', Math.abs((b0.x + b0.w / 2) - (g.keys[23].x)) < 1e-9);
  ck('黑键都标 white:0，白键都标 white:1', g.keys[60].white === 1 && g.keys[61].white === 0 && g.keys[108].white === 1);
})();

// ---------- 2. wfNoteRect：下落位置 / 命中 / 可见范围 ----------
(function(){
  const W = 1040, H = 300, kh = 44, hitY = H - kh, sp = 150, g = G.geom(W);
  const ww = g.ww;
  let r = G.rect({ t: 0, e: 1, midi: 60, hand: 1 }, 0, hitY, sp, g);
  ck('起音时刻 rel=t：底边正好落在命中线 hitY，active=true', r && Math.abs(r.y + r.h - hitY) < 1e-9 && r.active === true, r);
  ck('时值 1s → 高度 = speed×1 = 150', r && Math.abs(r.h - 150) < 1e-9, r && r.h);
  r = G.rect({ t: 1, e: 2, midi: 60, hand: 1 }, 0, hitY, sp, g);
  ck('未来 1s 的音：底边 = hitY − 150，还在上方下落', r && Math.abs((r.y + r.h) - (hitY - sp * 1)) < 1e-9 && r.active === false, r);
  ck('白键音条宽 = 白键宽 × 0.86（左右各留 7% 边，不越界到黑键列）', Math.abs(r.w - ww * 0.86) < 1e-9 && Math.abs(r.x - (g.keys[60].x + ww * 0.07)) < 1e-9, { w: r.w, ww });
  const rb = G.rect({ t: 0, e: 1, midi: 61, hand: 2 }, 0, hitY, sp, g);
  ck('黑键音条 = 黑键列宽（0.62×白键，不留边）', rb && Math.abs(rb.w - ww * 0.62) < 1e-9 && Math.abs(rb.x - g.keys[61].x) < 1e-9, rb);
  // 可见范围
  ck('还在画布上方（t 太远）→ null', G.rect({ t: 5, e: 6, midi: 60 }, 0, hitY, sp, g) === null);
  ck('已沉到命中线以下（e < rel）→ null', G.rect({ t: -2, e: -0.5, midi: 60 }, 0, hitY, sp, g) === null);
  ck('刚好结束在 rel → null（松键后不再画）', G.rect({ t: -1, e: 0, midi: 60 }, 0, hitY, sp, g) === null);
  ck('非法 midi（200）→ null', G.rect({ t: 0, e: 1, midi: 200 }, 0, hitY, sp, g) === null);
  // 极短音：最小 6px，底边仍对齐起音位置
  r = G.rect({ t: 1, e: 1.01, midi: 72 }, 0, hitY, sp, g);
  ck('极短音最小高 6px 且底边对齐起音位置', r && r.h === 6 && Math.abs((r.y + r.h) - (hitY - sp * 1)) < 1e-9, r);
  // 下落线性：rel 每前进 dt，音符条整体上移 speed×dt（h 不变）
  const r0 = G.rect({ t: 1.2, e: 1.8, midi: 64 }, 0.9, hitY, sp, g);
  const r1 = G.rect({ t: 1.2, e: 1.8, midi: 64 }, 1.0, hitY, sp, g);
  ck('rel 前进 0.1s → 音符条下移 15px（朝命中线落）、高度不变', r0 && r1 && Math.abs((r1.y - r0.y) - 15) < 1e-9 && Math.abs(r0.h - r1.h) < 1e-9, { y0: r0 && r0.y, y1: r1 && r1.y });
  // 命中区间判定
  ck('rel 在 [t,e)：active=true；rel<t 或 rel>=e 都是 false',
     G.rect({ t: 0.5, e: 1, midi: 60 }, 0.5, hitY, sp, g).active === true &&
     G.rect({ t: 0.5, e: 1, midi: 60 }, 0.49, hitY, sp, g).active === false &&
     G.rect({ t: 0.5, e: 1, midi: 60 }, 1.0, hitY, sp, g) === null);
})();

// ---------- 3. wfArm / wfTick：窗口推进（复用 keyEvs、按住/暂停不重画） ----------
(function(){
  const harness = [
    'var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,1];',
    'var VKB_LO = 21, VKB_HI = 108;',
    'var wf = { on: true, W: 1000, H: 300, dpr: 1, keyH: 44, speed: 150, look: (300-44)/150, geom: null, strip: null, evs: [], previewEvs: [], idx: 0, act: [], lastRel: null, dirty: false, idleShot: false };',
    'var synth = { keyEvs: [], playing: true };',
    'var frames = [];',
    'function wfResize(){ return true }',
    'function wfDraw(rel, preview){ frames.push({ rel: rel, preview: preview, midis: wf.act.map(function(e){ return e.midi; }) }); }',
    'function wfDrawIdle(){ frames.push({ idle: true }); }',
    grab('wfArm'), grab('wfTick'), grab('wfClear'),
    'return { wf: wf, synth: synth, frames: frames, arm: wfArm, tick: wfTick, clear: wfClear };'
  ].join('\n');
  const H = new Function(harness)();
  // 故意乱序给（同 t 不同 midi）：arm 后要按 t/midi 排好
  H.synth.keyEvs = [
    { t: 2.0, e: 3.0, midi: 67, hand: 1 },
    { t: 0.0, e: 0.5, midi: 60, hand: 1 },
    { t: 0.0, e: 0.5, midi: 48, hand: 2 },
    { t: 1.0, e: 2.2, midi: 64, hand: 2 },
    { t: 6.0, e: 6.14, midi: 72, hand: 1 }
  ];
  H.arm();
  ck('wfArm：按起音时间排好（同 t 按 midi）', H.wf.evs.map(e => e.midi).join(',') === '48,60,64,67,72' && H.wf.idx === 0 && H.wf.act.length === 0);
  H.tick(0);
  ck('tick(0)：窗口内（t ≤ look≈1.707）只推入 48/60/64，远处 67/72 还没进来', H.wf.act.map(e => e.midi).join(',') === '48,60,64', H.wf.act.map(e => e.midi));
  const n1 = H.frames.length;
  H.tick(0);
  H.tick(0);
  ck('暂停（rel 不变）不重画：frames 不增加', H.frames.length === n1);
  H.tick(0.6);
  ck('rel=0.6：已结束的 48/60（e=0.5）被清掉；64 在响 + 67(t=2.0≤0.6+look) 进入窗口', H.wf.act.map(e => e.midi).join(',') === '64,67', H.wf.act.map(e => e.midi));
  H.tick(1.0);
  ck('rel=1.0：64 在响 + 67 在窗口里；远处 72(t=6.0) 还没进来', H.wf.act.map(e => e.midi).join(',') === '64,67', H.wf.act.map(e => e.midi));
  ck('每次重画都把当前 rel 传给 wfDraw（非 preview）', H.frames[H.frames.length - 1].rel === 1.0 && H.frames[H.frames.length - 1].preview === false);
  H.tick(7.0);
  ck('rel=7.0：全部结束 → act 清空，idx 走到末尾', H.wf.act.length === 0 && H.wf.idx === 5);
  H.clear();
  ck('wfClear：清空 evs/act 并回静态预览（drawIdle）', H.wf.evs.length === 0 && H.wf.act.length === 0 && H.frames[H.frames.length - 1].idle === true);
  // 键盘关掉不影响瀑布流（两个独立开关）
  H.synth.keyEvs = [{ t: 0, e: 1, midi: 60, hand: 1 }];
  H.arm();
  H.wf.on = false;
  const n2 = H.frames.length;
  H.tick(0.1);
  ck('wf.on=false 时 wfTick 直接返回不画（独立开关）', H.frames.length === n2);
})();

console.log('\n==== 瀑布流 ' + pass + '/' + (pass + fail) + ' 通过 ====');
process.exit(fail ? 1 : 0);