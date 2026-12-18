// 从 app.js 里抽出 buildEvents / ornEvents 直接跑，验证三连音时间轴与装饰音发声。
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

const state = { gridSubdiv: 12 };
// 1 格 = 0.05 s（12 格/拍 → 0.6 s/拍 → 100 BPM）
const tm = { tOf: (u) => u * 0.05, barLen: 48 };

const HSM = SRC.match(/var HAND_SPLIT\s*=\s*(\d+)/);
const code = 'var HAND_SPLIT = ' + (HSM ? HSM[1] : 58) + ';\n' +
  grab('handOfMidi') + '\n' + grab('splitHands') + '\n' +
  grab('ornEvents') + '\n' + grab('buildEvents') +
  '\nmodule.exports = { buildEvents, ornEvents };';
const mod = { exports: {} };
new Function('state', 'module', code)(state, mod);
const { buildEvents } = mod.exports;

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + '   ' + (detail || '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= (tol || 1e-6);

console.log('===== 1. 三连音（12 格制，start 0/4/8）=====');
{
  const notes = [
    { start: 0, dur: 4, midi: 60, vel: 80, trip: 1, tpos: 0, tb: 0 },
    { start: 4, dur: 4, midi: 62, vel: 80, trip: 1, tpos: 1, tb: 0 },
    { start: 8, dur: 4, midi: 64, vel: 80, trip: 1, tpos: 2, tb: 0 },
  ];
  const ev = buildEvents(notes, tm);
  check('3 个事件', ev.length === 3, '得到 ' + ev.length);
  check('t=0/0.2/0.4', near(ev[0].t, 0) && near(ev[1].t, 0.2) && near(ev[2].t, 0.4),
        JSON.stringify(ev.map(e => +e.t.toFixed(3))));
  check('每音 0.2 s', ev.every(e => near(e.dur, 0.2, 1e-6)), JSON.stringify(ev.map(e => +e.dur.toFixed(3))));
}

console.log('===== 2. 旧行为对照：4 格制下不该被搞坏 =====');
{
  state.gridSubdiv = 4;
  const notes = [
    { start: 0, dur: 4, midi: 60, vel: 80 },
    { start: 4, dur: 4, midi: 62, vel: 80 },
  ];
  const ev = buildEvents(notes, tm);
  check('2 个事件', ev.length === 2);
  check('t=0 / 0.2', near(ev[0].t, 0) && near(ev[1].t, 0.2));
  state.gridSubdiv = 12;
}

console.log('===== 3. 倚音 =====');
{
  const notes = [{ start: 12, dur: 4, midi: 72, vel: 90, gr: [69] }];
  const ev = buildEvents(notes, tm).sort((a, b) => a.t - b.t);
  check('共 2 个事件（倚音 + 主音）', ev.length === 2, '得到 ' + ev.length);
  check('倚音在主音之前', ev[0].t < ev[1].t, JSON.stringify(ev.map(e => +e.t.toFixed(3))));
  check('倚音更轻', ev[0].vel < ev[1].vel);
  check('主音时间没被挪', near(ev[1].t, 0.6) && near(ev[1].midi, 72));
}

console.log('===== 4. 颤音 =====');
{
  const notes = [{ start: 0, dur: 24, midi: 72, vel: 85, orn: 'trill' }];
  const ev = buildEvents(notes, tm).sort((a, b) => a.t - b.t);
  check('事件数 ≥ 6', ev.length >= 6, '得到 ' + ev.length);
  check('在 72 / 74 之间交替', ev.slice(0, 4).every(e => e.midi === 72 || e.midi === 74));
  check('以主音收尾', ev[ev.length - 1].midi === 72);
  const span = ev[ev.length - 1].t + ev[ev.length - 1].dur - ev[0].t;
  check('总长接近 1.2 s', near(span, 1.2, 0.06), span.toFixed(3));
}

console.log('===== 5. 上波音 / 下波音 / 回音 =====');
{
  const up = buildEvents([{ start: 0, dur: 8, midi: 67, vel: 80, orn: 'umordent' }], tm).sort((a, b) => a.t - b.t);
  check('上波音 3 个音', up.length === 3, '得到 ' + up.length);
  check('音高 67-69-67', up[0].midi === 67 && up[1].midi === 69 && up[2].midi === 67,
        JSON.stringify(up.map(e => e.midi)));

  const dn = buildEvents([{ start: 0, dur: 8, midi: 67, vel: 80, orn: 'mordent' }], tm).sort((a, b) => a.t - b.t);
  check('下波音 67-66-67', dn[0].midi === 67 && dn[1].midi === 66 && dn[2].midi === 67,
        JSON.stringify(dn.map(e => e.midi)));

  const tn = buildEvents([{ start: 0, dur: 8, midi: 67, vel: 80, orn: 'turn' }], tm).sort((a, b) => a.t - b.t);
  check('回音 4 个音 69-67-66-67', tn.length === 4 && tn.map(e => e.midi).join(',') === '69,67,66,67',
        JSON.stringify(tn.map(e => e.midi)));
}

console.log('===== 6. 装饰音不会把总时长撑爆 =====');
{
  const notes = [
    { start: 0, dur: 4, midi: 60, vel: 80 },
    { start: 4, dur: 4, midi: 62, vel: 80, gr: [59, 60], orn: 'trill' },
    { start: 8, dur: 4, midi: 64, vel: 80 },
  ];
  const ev = buildEvents(notes, tm);
  const last = Math.max(...ev.map(e => e.t + e.dur));
  check('最后一个音不超过 0.6 s 太多', last <= 0.66, last.toFixed(3));
  check('事件数 = 1 + 2(倚音) + 颤音若干 + 1', ev.length > 5, '得到 ' + ev.length);
}

console.log('===== 7. 五连音 / 七连音（试听按真实等分铺）=====');
{
  // 五连音：一拍 12 格，5 个音量化后是 0/2/5/7/10
  const five = [0, 2, 5, 7, 10].map((s, i) => ({ start: s, dur: 2, midi: 60 + i, vel: 80 }));
  const ev5 = buildEvents(five, tm).sort((a, b) => a.t - b.t);
  check('五连音 5 个事件', ev5.length === 5, '得到 ' + ev5.length);
  check('等分 0/0.12/0.24/0.36/0.48',
        [0, 0.12, 0.24, 0.36, 0.48].every((v, i) => near(ev5[i].t, v, 1e-6)),
        JSON.stringify(ev5.map(e => +e.t.toFixed(3))));
  check('每音 0.12 s', ev5.every(e => near(e.dur, 0.12, 1e-6)));

  // 七连音：间隔 12/7≈1.71，量化成 1/2 混着
  const seven = [0, 2, 3, 5, 7, 9, 10].map((s, i) => ({ start: s, dur: 1, midi: 60 + i, vel: 80 }));
  const ev7 = buildEvents(seven, tm).sort((a, b) => a.t - b.t);
  check('七连音 7 个事件', ev7.length === 7, '得到 ' + ev7.length);
  check('等分间隔 0.0857 s',
        near(ev7[1].t - ev7[0].t, 12 / 7 * 0.05, 1e-6),
        (ev7[1].t - ev7[0].t).toFixed(4));

  // 反例：一拍 4 个音（正常十六分）不能被当成连音
  const four = [0, 3, 6, 9].map((s, i) => ({ start: s, dur: 3, midi: 60 + i, vel: 80 }));
  const ev4 = buildEvents(four, tm).sort((a, b) => a.t - b.t);
  check('一拍 4 个音按原位置播（不被误判）', near(ev4[1].t, 0.15), JSON.stringify(ev4.map(e => +e.t.toFixed(3))));
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
process.exit(fail ? 1 : 0);