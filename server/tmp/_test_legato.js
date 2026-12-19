/* v0.23.0 断奏时值补全（legatoFill）回归测试
 * 1) 断奏编码的 MIDI → 按手补到下一个起音；2) 和弦整组补；3) 正常记谱不动；
 * 4) 音符太少不动；5) 超过 4 拍的间隔不补（真休止）；6) 用户那份 MIDI 端到端。 */
const fs = require('fs');
const src = fs.readFileSync('D:/拾谱/web/app.js', 'utf8');
function seg(a, b) { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < 0) throw new Error('区块缺失: ' + a); return src.slice(i, j); }
const code = seg('/* ---------- 0. 全局状态与工具', '/* ---------- 1. 载入 abcjs') + seg('/* ---------- 2. MIDI 解析', '/* ---------- 3. 音频识别');
const api = new Function(code + '\nreturn {parseMidi, midiToUnitNotes, legatoFill, splitHands, HANDS: typeof HAND_SPLIT!=="undefined"?HAND_SPLIT:null};')();

let pass = 0, fail = 0;
function ok(name, cond, extra) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); } }

/* 1) 断奏：一拍一个音，左右手交替，按住时长固定 1（1/32 音符），sb=4 */
{
  const notes = [];
  for (let i = 0; i < 20; i++) notes.push({ start: i * 4, dur: 1, midi: i % 2 ? 72 : 40 });
  const back = api.legatoFill(notes, 4);
  ok('断奏：返回补全数 > 0', back > 0, 'back=' + back);
  const ds = notes.slice(0, 18).map(n => n.dur);
  ok('断奏：前 18 音都补到同手下一个起音（间隔 8）', ds.every(d => d === 8), JSON.stringify(ds));
  ok('断奏：两只手各自最后一个音保持原时值', notes[18].dur === 1 && notes[19].dur === 1, notes[18].dur + ',' + notes[19].dur);
}

/* 2) 和弦整组：三个音同时起，到下一组隔 4，三音都补到 4 */
{
  const notes = [];
  for (let i = 0; i < 16; i++) {
    const st = (i >> 1) * 4;
    if (i % 2 === 0) { notes.push({ start: st, dur: 1, midi: 48 }, { start: st, dur: 1, midi: 52 }, { start: st, dur: 1, midi: 55 }); }
    else notes.push({ start: st, dur: 1, midi: 72 });
  }
  const back = api.legatoFill(notes, 4);
  ok('和弦：命中补全', back > 0);
  const ch = notes.filter(n => n.midi < 60 && n.start < 28);
  ok('和弦：同组三音时值一致且补到间隔 4', ch.every(n => n.dur === 4), JSON.stringify(ch.map(n => n.start + ':' + n.dur)));
  ok('和弦：右手旋律跟进', notes.filter(n => n.midi === 72 && n.start < 28).every(n => n.dur === 4));
}

/* 3) 正常记谱（dur 等于间隔）原样不动 */
{
  const notes = [];
  for (let i = 0; i < 20; i++) notes.push({ start: i * 4, dur: 4, midi: i % 2 ? 72 : 40 });
  const before = JSON.stringify(notes);
  const back = api.legatoFill(notes, 4);
  ok('正常记谱：不触发', back === 0);
  ok('正常记谱：音符原样', JSON.stringify(notes) === before);
}

/* 4) 音符太少不触发 */
{
  const notes = [];
  for (let i = 0; i < 8; i++) notes.push({ start: i * 4, dur: 1, midi: i % 2 ? 72 : 40 });
  ok('少量音符：不触发', api.legatoFill(notes, 4) === 0);
}

/* 5) 超过 4 拍的间隔不补（真休止） */
{
  const notes = [];
  for (let i = 0; i < 18; i++) notes.push({ start: i * 4, dur: 1, midi: i % 2 ? 72 : 40 });
  // 插一个大空档：把后 6 个音整体后移 40 个单位
  for (let i = 12; i < 18; i++) notes[i].start += 40;
  api.legatoFill(notes, 4);
  // 第 11 个音（start=44，右手）下一个同手起音在 88+40=128 → 间隔 84 > 16，不补
  ok('长休止：不跨 4 拍补', notes[11].dur === 1, 'dur=' + notes[11].dur);
  ok('长休止：间隔内的音照常补', notes[12].dur === 8, 'dur=' + notes[12].dur);
}

/* 6) 用户那份 MIDI 端到端 */
{
  const f = 'D:/Users/江勇/Downloads/13442139630822675.mid';
  if (fs.existsSync(f)) {
    const b = fs.readFileSync(f);
    const p = api.parseMidi(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    const ns = api.midiToUnitNotes(p.raw, p.division, 8);
    const hist = {}; ns.forEach(n => hist[n.dur] = (hist[n.dur] || 0) + 1);
    const tiny = (hist[1] || 0);
    ok('用户 MIDI：音符数仍 2523', ns.length === 2523, 'len=' + ns.length);
    ok('用户 MIDI：1/32 碎片从 1649+ 降到 < 60', tiny < 60, 'dur=1 音数 ' + tiny + ' hist=' + JSON.stringify(hist));
    const maxEnd = Math.max(...ns.map(n => n.start + n.dur));
    ok('用户 MIDI：总长未膨胀（≤ 原有 123 小节）', Math.ceil(maxEnd / 32) <= 123, 'bars=' + Math.ceil(maxEnd / 32));
    ok('用户 MIDI：绝大多数是 1/8 与 1/16', (hist[4] || 0) + (hist[2] || 0) + (hist[3] || 0) > 1800, JSON.stringify(hist));
  } else {
    console.log('  SKIP 用户 MIDI 文件不在');
  }
}

console.log('\n' + pass + '/' + (pass + fail) + ' passed' + (fail ? '  *** FAILED ***' : ''));
process.exit(fail ? 1 : 0);