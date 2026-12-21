// v0.30.1 试听键盘：88 键音域 + pianoTick 亮键 / 重复音重击脉冲（从 web/app.js 抽函数做纯逻辑单测）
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

// ---------- 1. vkbRangeOf：固定 88 键 A0(21)–C8(108) ----------
const _R = new Function('var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,1];\nvar VKB_LO = 21, VKB_HI = 108;\n' + grab('vkbRangeOf') + '\nreturn vkbRangeOf;')();
const EIGHTY = JSON.stringify({ lo: 21, hi: 108 });
ck('空谱 → 88 键 21–108', JSON.stringify(_R([])) === EIGHTY);
ck('null → 88 键 21–108', JSON.stringify(_R(null)) === EIGHTY);
ck('示例曲 C4–A4 (60–69) → 88 键 21–108（不再按曲目收缩）', JSON.stringify(_R([{ midi: 60 }, { midi: 69 }])) === EIGHTY);
ck('单音 C4 → 88 键 21–108', JSON.stringify(_R([{ midi: 60 }])) === EIGHTY);
ck('全音域 21–108 → 88 键', JSON.stringify(_R([{ midi: 21 }, { midi: 108 }])) === EIGHTY);
ck('脏数据 / 超界 midi 也返回 88 键', JSON.stringify(_R([{ midi: null }, {}, { midi: 0 }, { midi: 127 }])) === EIGHTY);
// 88 键结构：52 白 + 36 黑，最小 A0(21)、最大 C8(108)，C1..C8 八个标注
(function(){
  const W = [1,0,1,0,1,1,0,1,0,1,0,1];
  const r = _R([]); let w = 0, b = 0; const labels = [];
  for (let m = r.lo; m <= r.hi; m++){
    if (W[((m % 12) + 12) % 12]){ w++; if (m % 12 === 0) labels.push('C' + (Math.floor(m / 12) - 1)); }
    else b++;
  }
  ck('88 键 = 52 白 + 36 黑', w === 52 && b === 36 && w + b === 88, { w: w, b: b });
  ck('最低键 A0(21) 白键、最高键 C8(108) 白键', ((21 % 12) + 12) % 12 === 9 && W[9] === 1 && 108 % 12 === 0 && W[0] === 1);
  ck('白键标注 C1–C8 共 8 个', JSON.stringify(labels) === JSON.stringify(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']), labels);
})();

// ---------- 2. pianoTick（亮键 + 重击脉冲） ----------
const harness = [
  'var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,1];',
  'var VKB_LO = 21, VKB_HI = 108;',
  'var vkb = { on: true, el: {}, painted: {}, idx: 0, cur: [] };',
  'var synth = { keyEvs: null };',
  'var handLevels = function(){ return { R: 1, L: 1 }; };',
  grab('vkbSetKey'), grab('vkbClear'), grab('vkbArm'), grab('vkbPulse'), grab('pianoTick'),
  'return { vkb: vkb, synth: synth, setHL: function(r,l){ handLevels = function(){ return { R: r, L: l }; }; }, arm: vkbArm, tick: pianoTick, clear: vkbClear };'
].join('\n');
const H = new Function(harness)();
const cls = {}, hits = {};
function fakeEl(m){
  const s = new Set();
  cls[m] = s; hits[m] = 0;
  return {
    offsetWidth: 100,
    classList: {
      toggle: function(c, on){ if (on) s.add(c); else s.delete(c); },
      contains: function(c){ return s.has(c) },
      add: function(c){ if (c === 'hit') hits[m]++; s.add(c); },
      remove: function(c){ s.delete(c) }
    }
  };
}
function has(m, c){ return !!cls[m] && cls[m].has(c); }
function rst(){ [64, 48, 60, 67, 69, 72].forEach(function(m){ hits[m] = 0 }); }
[64, 48, 60, 67, 69, 72].forEach(function(m){ H.vkb.el[m] = [fakeEl(m)]; });

// --- 基础亮灭 ---
H.synth.keyEvs = [
  { t: 0, e: 0.34, midi: 64, hand: 1 },
  { t: 0.5, e: 0.84, midi: 48, hand: 2 },
  { t: 0.5, e: 0.84, midi: 64, hand: 1 }
];
rst(); H.arm();
H.tick(-0.1);
ck('起播前（rel<0）没有亮键、没有脉冲', !has(64, 'on') && !has(48, 'on') && hits[64] === 0);
H.tick(0);
ck('t=0：64 亮起（右手 hr）+ 第 1 次脉冲', has(64, 'on') && has(64, 'hr') && !has(64, 'hl') && hits[64] === 1);
H.tick(0.33);
ck('t=0.33：64 仍亮、脉冲不重复', has(64, 'on') && hits[64] === 1);
H.tick(0.35);
ck('t=0.35：64 熄灭（超过 e=0.34）', !has(64, 'on') && !has(64, 'hr'));
H.tick(0.5);
ck('t=0.5：双手同刻 → 48 亮 hl、64 亮 hr，各脉冲一次', has(48, 'on') && has(48, 'hl') && !has(48, 'hr') && has(64, 'on') && has(64, 'hr') && hits[48] === 1 && hits[64] === 2);
H.setHL(1, 0);
H.tick(0.6);
ck('左手音量拖到 0：48 立刻灭、64 仍亮', !has(48, 'on') && has(64, 'on'));
H.setHL(1, 1);
H.tick(0.65);
ck('左手音量恢复：48 重新亮 hl', has(48, 'on') && has(48, 'hl'));
H.tick(0.9);
ck('t=0.9：全部播完，无亮键', !has(48, 'on') && !has(64, 'on'));

// --- 重复音：同一个键连着弹两次，亮键不断但每次都要重新脉冲 ---
rst();
H.synth.keyEvs = [
  { t: 0, e: 0.5, midi: 64, hand: 1 },
  { t: 0.5, e: 1.0, midi: 64, hand: 1 }
];
H.arm();
H.tick(0.1);
const h1 = hits[64];
H.tick(0.3); H.tick(0.45);
const h2 = hits[64];
H.tick(0.5);
const litAtRestrike = has(64, 'on'), h3 = hits[64];
H.tick(0.7);
const h4 = hits[64];
H.tick(1.05);
ck('重复音：第 1 次起音脉冲 1 次', h1 === 1, h1);
ck('重复音：按住期间（0.3 / 0.45）不再脉冲', h2 === 1, h2);
ck('重复音：0.5 再次起音 → 键仍亮 + 第 2 次脉冲（不是一直按着）', litAtRestrike && h3 === 2, { lit: litAtRestrike, h: h3 });
ck('重复音：第 2 个音按住期间不再脉冲（0.7）', h4 === 2, h4);
ck('重复音：1.05 播完全灭', !has(64, 'on'));

// --- 同刻不同音各脉冲一次；连着不同音互不影响 ---
rst();
H.synth.keyEvs = [
  { t: 0, e: 0.5, midi: 64, hand: 1 },
  { t: 0, e: 0.5, midi: 67, hand: 1 },
  { t: 0.5, e: 1.0, midi: 69, hand: 1 }
];
H.arm();
H.tick(0.05);
ck('同刻和弦 64+67 各脉冲 1 次', hits[64] === 1 && hits[67] === 1 && hits[69] === 0);
H.tick(0.55);
ck('换到下一个音 69：64/67 灭了且没被再脉冲，69 脉冲 1 次', !has(64, 'on') && !has(67, 'on') && hits[64] === 1 && hits[67] === 1 && has(69, 'on') && hits[69] === 1);

// --- 静音的手新起音不脉冲 ---
rst();
H.setHL(1, 0);
H.synth.keyEvs = [{ t: 0, e: 1, midi: 48, hand: 2 }];
H.arm();
H.tick(0.1);
ck('左手静音时 48 不亮也不脉冲', !has(48, 'on') && hits[48] === 0);
H.setHL(1, 1);

// --- 同音高两手同时按 → 两色都上 ---
H.synth.keyEvs = [{ t: 1, e: 2, midi: 60, hand: 1 }, { t: 1, e: 2, midi: 60, hand: 2 }];
H.arm();
H.tick(1.1);
ck('同一 midi 两手都按 → 60 同时带 hr 和 hl', has(60, 'on') && has(60, 'hr') && has(60, 'hl'));
// 停止（clear）→ 全灭；再 arm 后从头开始
H.clear();
ck('vkbClear 后无亮键', !has(60, 'on') && !has(60, 'hr') && !has(60, 'hl'));
H.arm();
H.tick(0.1);
ck('arm 后旧排程不再亮（idx 归零，新 keyEvs 从 t=1 开始）', !has(60, 'on'));
// vkb.on=false 时整帧跳过
H.synth.keyEvs = [{ t: 0, e: 5, midi: 64, hand: 1 }];
H.arm(); H.vkb.on = false; H.tick(1);
ck('键盘隐藏（vkb.on=false）时不点亮', !has(64, 'on'));
H.vkb.on = true;
// 没有排程时清掉残留
H.arm(); H.tick(0); H.synth.keyEvs = null; H.tick(0.1);
ck('排程被清空（停止）后残留亮键被清掉', !has(64, 'on'));

console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
process.exit(fail ? 1 : 0);