// v0.30.0 试听键盘：从 web/app.js 抽出 vkbRangeOf（音域计算）与 pianoTick（亮键排程）做纯逻辑单测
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

// ---------- 1. vkbRangeOf ----------
const _R = new Function('var VKB_WHITE = [1,0,1,0,1,1,0,1,0,1,0,1];\n' + grab('vkbRangeOf') + '\nreturn vkbRangeOf;')();
ck('空谱兜底 C2–C7 (36–96)', JSON.stringify(_R([])) === JSON.stringify({ lo: 36, hi: 96 }));
ck('null 兜底 36–96', JSON.stringify(_R(null)) === JSON.stringify({ lo: 36, hi: 96 }));
ck('缺 midi 的脏数据被忽略', JSON.stringify(_R([{ midi: null }, {}, { midi: 60 }])) === JSON.stringify({ lo: 48, hi: 96 }));
ck('示例曲 C4–A4 (60–69) → C3–C7 (48–96)', JSON.stringify(_R([{ midi: 60 }, { midi: 69 }])) === JSON.stringify({ lo: 48, hi: 96 }));
ck('单音 C4 (60) → 48–96（至少 3 个八度）', JSON.stringify(_R([{ midi: 60 }])) === JSON.stringify({ lo: 48, hi: 96 }));
ck('C3–C6 (48–84) → C2–C7 (36–96)', JSON.stringify(_R([{ midi: 48 }, { midi: 84 }])) === JSON.stringify({ lo: 36, hi: 96 }));
ck('88 键全音域 21–108 → 12–108（C8 封顶、下限 C0）', JSON.stringify(_R([{ midi: 21 }, { midi: 108 }])) === JSON.stringify({ lo: 12, hi: 108 }));
ck('C1–C7 (24–96) → 12–108', JSON.stringify(_R([{ midi: 24 }, { midi: 96 }])) === JSON.stringify({ lo: 12, hi: 108 }));
ck('低音 A0–D1 (21–26) → 12–60，A0 有键', (function(){ const r = _R([{ midi: 21 }, { midi: 26 }]); return r.lo === 12 && r.hi === 60 && r.lo <= 21 && r.hi >= 26; })());
ck('高音 E7–G7 (100–103) → 60–108，109 不越界', (function(){ const r = _R([{ midi: 100 }, { midi: 103 }]); return r.lo === 60 && r.hi === 108 && r.lo <= 100 && r.hi >= 103; })());
// 音域不变量：0 填充到 C 边界 / 至少 3 个八度 / 12..108 / 覆盖全部音 / 白键数 = 7n+1
let invOk = true, invBad = null;
[12, 21, 24, 36, 48, 55, 60, 61, 64, 72, 84, 96, 105, 108].forEach(function(mn){
  [mn, mn + 1, mn + 12, mn + 24, mn + 60, 108].forEach(function(mx){
    if (mx > 108) return;
    const r = _R([{ midi: mn }, { midi: mx }]);
    const ok = r.lo % 12 === 0 && r.hi % 12 === 0 && r.lo >= 12 && r.hi <= 108 && (r.hi - r.lo) >= 48 && r.hi > r.lo && r.lo <= mn && r.hi >= mx;
    if (!ok){ invOk = false; invBad = invBad || { mn: mn, mx: mx, r: r }; }
  });
});
ck('音域不变量（C 对齐 / ≥3 八度 / 12–108 / 覆盖全部音）全过', invOk, invBad);

// ---------- 2. pianoTick（亮键排程） ----------
const harness = [
  'var vkb = { on: true, el: {}, painted: {}, idx: 0, cur: [] };',
  'var synth = { keyEvs: null };',
  'var handLevels = function(){ return { R: 1, L: 1 }; };',
  grab('vkbSetKey'), grab('vkbClear'), grab('vkbArm'), grab('pianoTick'),
  'return { vkb: vkb, synth: synth, setHL: function(r,l){ handLevels = function(){ return { R: r, L: l }; }; }, arm: vkbArm, tick: pianoTick, clear: vkbClear };'
].join('\n');
const H = new Function(harness)();
const cls = {};
function fakeEl(m){
  const s = new Set();
  cls[m] = s;
  return { classList: { toggle: function(c, on){ if (on) s.add(c); else s.delete(c); } }, has: function(c){ return s.has(c) } };
}
function has(m, c){ return cls[m] && cls[m].has(c); }
[64, 48, 60].forEach(function(m){ H.vkb.el[m] = [fakeEl(m)]; });
H.synth.keyEvs = [
  { t: 0, e: 0.34, midi: 64, hand: 1 },
  { t: 0.5, e: 0.84, midi: 48, hand: 2 },
  { t: 0.5, e: 0.84, midi: 64, hand: 1 }
];
H.arm();
H.tick(-0.1);
ck('起播前（rel<0）没有亮键', !has(64, 'on') && !has(48, 'on'));
H.tick(0);
ck('t=0：64 亮起（右手 hr）', has(64, 'on') && has(64, 'hr') && !has(64, 'hl'));
H.tick(0.33);
ck('t=0.33：64 仍亮（音未结束）', has(64, 'on'));
H.tick(0.35);
ck('t=0.35：64 熄灭（超过 e=0.34）', !has(64, 'on') && !has(64, 'hr'));
H.tick(0.5);
ck('t=0.5：双手同刻 → 48 亮 hl、64 亮 hr', has(48, 'on') && has(48, 'hl') && !has(48, 'hr') && has(64, 'on') && has(64, 'hr'));
H.setHL(1, 0);
H.tick(0.6);
ck('左手音量拖到 0：48 立刻灭、64 仍亮', !has(48, 'on') && has(64, 'on'));
H.setHL(1, 1);
H.tick(0.65);
ck('左手音量恢复：48 重新亮 hl', has(48, 'on') && has(48, 'hl'));
H.tick(0.9);
ck('t=0.9：全部播完，无亮键', !has(48, 'on') && !has(64, 'on'));
// 同音高两手同时按 → 两色都上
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