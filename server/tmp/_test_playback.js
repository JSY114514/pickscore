// v0.22.0 试听板块自测：从 app.js 里抽出纯函数直接跑。
// 覆盖：① 事件带 hand（和 hands.py 同一判据）② 试听跟随分谱（只看/只放那只手）
//       ③ 从中间起播的裁剪与 hand 保留 ④ 节拍器起播窗口（不再从第 1 拍算起）
//       ⑤ playbackTimeline 的倍速 / 小节数
const fs = require('fs');
const SRC = fs.readFileSync('D:/拾谱/web/app.js', 'utf8');

function grab(name) {
  const i = SRC.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('找不到函数 ' + name);
  const j = SRC.indexOf('{', i);
  let depth = 0, end = -1;
  for (let k = j; k < SRC.length; k++) {
    const c = SRC[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = k + 1; break; } }
  }
  if (end < 0) throw new Error(name + ' 括号没配平');
  return SRC.slice(i, end);
}

const state = { gridSubdiv: 4 };
const synth = { speed: 1 };
const HSM = SRC.match(/var HAND_SPLIT\s*=\s*(\d+)/);
const code = 'var HAND_SPLIT = ' + (HSM ? HSM[1] : 58) + ';\n' +
  grab('gsub') + '\n' +
  grab('handOfMidi') + '\n' + grab('splitHands') + '\n' +
  grab('ornEvents') + '\n' + grab('buildEvents') + '\n' +
  grab('evHand') + '\n' + grab('prepareEvents') + '\n' +
  grab('beatWindow') + '\n' +
  grab('makeTimeMap') + '\n' + grab('playbackTimeline') +
  '\nmodule.exports = { buildEvents, evHand, prepareEvents, beatWindow, makeTimeMap, playbackTimeline, splitHands };';
const mod = { exports: {} };
new Function('state', 'synth', 'module', code)(state, synth, mod);
const { buildEvents, evHand, prepareEvents, beatWindow, playbackTimeline, makeTimeMap } = mod.exports;

let pass = 0, fail = 0;
function ck(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '   ' + detail : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= (tol || 1e-6);

// 1 格 = 0.05 s（4 格/拍 → 0.2 s/拍 → 300 BPM 只用于把算术做小，不影响判据）
const tm = { tOf: (u) => u * 0.05, barLen: 16, grid: false };

console.log('===== 1. 事件带 hand（55–61 边界音跟上一个，不再按 midi>=58 一刀切）=====');
const notes = [
  { start: 0,  dur: 4, midi: 58, vel: 80 },   // 首音 58 → 右
  { start: 4,  dur: 4, midi: 56, vel: 80 },   // 55–61 跟上一个 → 右（midi < 58！）
  { start: 8,  dur: 4, midi: 47, vel: 80 },   // ≤54 → 左
  { start: 12, dur: 4, midi: 64, vel: 80 },   // ≥62 → 右
];
{
  const ev = buildEvents(notes, tm).sort((a, b) => a.t - b.t);
  ck('4 个事件', ev.length === 4, '得到 ' + ev.length);
  ck('hand = [1,1,2,1]', ev.map(e => e.hand).join(',') === '1,1,2,1', ev.map(e => e.hand).join(','));
  ck('56 的 hand=1（不是按 58 阈值算出来的 2）', ev.find(e => e.midi === 56).hand === 1);
}

console.log('===== 2. prepareEvents：hand 不丢 + 分谱只放那只手 =====');
{
  const all = buildEvents(notes.slice(), tm);
  const both = prepareEvents(all, 0, 'both');
  ck('both：4 个事件全留', both.length === 4, '得到 ' + both.length);
  ck('both：每个事件都带 hand', both.every(e => e.hand === 1 || e.hand === 2), JSON.stringify(both.map(e => e.hand)));
  ck('both：56 仍是右手 hand=1', both.find(e => e.midi === 56).hand === 1);

  const right = prepareEvents(all, 0, 'right');
  ck('right：只剩右手 3 个', right.length === 3 && right.every(e => e.hand === 1), JSON.stringify(right.map(e => e.midi)));
  ck('right：含 56、不含 47', right.some(e => e.midi === 56) && !right.some(e => e.midi === 47));

  const left = prepareEvents(all, 0, 'left');
  ck('left：只剩左手 1 个（47）', left.length === 1 && left[0].midi === 47 && left[0].hand === 2, JSON.stringify(left));
}

console.log('===== 3. 从中间起播（base）的裁剪：跨过 base 的长音从 0 秒起，hand 保留 =====');
{
  const ns = [
    { start: 0,  dur: 8, midi: 48, vel: 80 },   // 0–0.4 s 左手长音，跨过 base=0.3
    { start: 0,  dur: 4, midi: 60, vel: 80 },   // 0–0.2 s，已被 base 越过 → 丢
    { start: 8,  dur: 4, midi: 64, vel: 80 },   // 0.4 s 起
  ];
  const all = buildEvents(ns, tm);
  const ev = prepareEvents(all, 0.3, 'both');
  ck('2 个事件（早早结束的那个丢掉）', ev.length === 2, JSON.stringify(ev));
  const long = ev.find(e => e.midi === 48);
  ck('跨 base 的长音 t=0 dur≈0.10', long && near(long.t, 0) && near(long.dur, 0.10, 1e-6), long && (long.t + '/' + long.dur));
  ck('长音 hand 仍是 2', long && long.hand === 2, long && long.hand);
  const n64 = ev.find(e => e.midi === 64);
  ck('后面的音 t = 0.4 - 0.3 = 0.10', n64 && near(n64.t, 0.10, 1e-6) && n64.hand === 1, n64 && (n64.t + '/' + n64.hand));
  ck('right 模式下长音被滤掉只剩 64', prepareEvents(all, 0.3, 'right').length === 1);
  ck('left 模式下只剩长音 48', prepareEvents(all, 0.3, 'left').length === 1 &&
     prepareEvents(all, 0.3, 'left')[0].midi === 48);
}

console.log('===== 4. 三连音整组同手（hand 在 prepareEvents 里仍一致）=====');
{
  state.gridSubdiv = 12;
  const tn = [
    { start: 0, dur: 4, midi: 60, vel: 80, trip: 1, tpos: 0 },
    { start: 4, dur: 4, midi: 55, vel: 80, trip: 1, tpos: 1 },
    { start: 8, dur: 4, midi: 54, vel: 80, trip: 1, tpos: 2 },
  ];
  const all = buildEvents(tn, tm);
  ck('3 个三连音事件 hand 一致', all.length === 3 && all.every(e => e.hand === all[0].hand), JSON.stringify(all.map(e => e.hand)));
  const h = all[0].hand;
  ck('right 模式全收 / left 模式全不收', prepareEvents(all, 0, 'right').length === (h === 1 ? 3 : 0) &&
     prepareEvents(all, 0, 'left').length === (h === 2 ? 3 : 0));
  state.gridSubdiv = 4;
}

console.log('===== 5. evHand 兜底 =====');
{
  ck('hand=1 优先（哪怕 midi=56）', evHand({ hand: 1, midi: 56 }) === 1);
  ck('hand=2 优先（哪怕 midi=70）', evHand({ hand: 2, midi: 70 }) === 2);
  ck('hand=0 → 按 58 阈值：56 归左', evHand({ hand: 0, midi: 56 }) === 2);
  ck('hand=0 → 按 58 阈值：58 归右', evHand({ hand: 0, midi: 58 }) === 1);
}

console.log('===== 6. beatWindow：节拍器从起播位置之后的第一拍开始 =====');
{
  // 一拍 4 格 = 0.2 s，4 拍一小节，8 拍共 1.6 s
  const bw0 = beatWindow(tm, 4, 0, 8);
  ck('base=0：8 拍，从 i=0 t=0 起', bw0.length === 8 && bw0[0].i === 0 && near(bw0[0].t, 0));
  ck('8 拍时间 0…1.4', near(bw0[7].t, 1.4, 1e-6), bw0[7].t);

  const bw = beatWindow(tm, 4, 0.5, 8);          // 跳到 0.5 s（第 3 拍中间）
  ck('base=0.5：第一拍是 i=3（t=0.6），不是 i=0', bw.length === 5 && bw[0].i === 3 && near(bw[0].t, 0.6, 1e-6),
     JSON.stringify(bw.slice(0, 2)));
  ck('相对起播偏移 = t - base = 0.1 s', near(bw[0].t - 0.5, 0.1, 1e-6));
  ck('重拍仍在 i%4==0（i=4，t=0.8）', bw.some(b => b.i === 4 && near(b.t, 0.8, 1e-6) && b.i % 4 === 0));
  ck('base 超过结尾 → 空', beatWindow(tm, 4, 5, 8).length === 0);
  ck('beatGrid=0 → 空', beatWindow(tm, 0, 0, 8).length === 0);
}

console.log('===== 7. playbackTimeline：小节数与倍速 =====');
{
  Object.assign(state, {
    bpm: 100, timeSig: { beats: 4, unit: 4 }, tempos: null, gridTimes: null,
    gridSubdiv: 4, abcMap: null,
    notes: [{ start: 0, dur: 16, midi: 60 }, { start: 16, dur: 16, midi: 62 }],  // 2 小节
  });
  synth.speed = 1;
  const tl = playbackTimeline();
  ck('2 小节', tl.bars === 2, tl.bars);
  ck('1.00×：一小节 2.4 s', near(tl.tm.tOf(tl.tm.barLen), 2.4, 1e-6), tl.tm.tOf(tl.tm.barLen));
  synth.speed = 0.5;
  const tl2 = playbackTimeline();
  ck('0.50×：一小节 4.8 s（时间轴跟着倍速拉长）', near(tl2.tm.tOf(tl2.tm.barLen), 4.8, 1e-6), tl2.tm.tOf(tl2.tm.barLen));
  synth.speed = 1;
  state.abcMap = { bars: 5 };
  ck('abcMap.bars 优先', playbackTimeline().bars === 5);
  delete state.abcMap;
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
process.exit(fail ? 1 : 0);