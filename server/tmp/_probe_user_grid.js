/* 探针：看一份 MIDI 在前端真实判据下会落成几格、算不算三连音。
   用法：node _probe_user_grid.js <file.mid> */
const fs = require('fs');
const src = fs.readFileSync('D:\\拾谱\\web\\app.js', 'utf8');

function seg(a, b) {
  const i = src.indexOf(a), j = src.indexOf(b);
  if (i < 0 || j < 0) throw new Error('区块缺失: ' + a);
  return src.slice(i, j);
}
const code =
  seg('/* ---------- 0. 全局状态与工具', '/* ---------- 1. 载入 abcjs') +
  seg('/* ---------- 2. MIDI 解析', '/* ---------- 3. 音频识别');

const api = new Function(code +
  '\nreturn {parseMidi, detectTriplet, detectFineGrid, midiToUnitNotes, markTriplets, markTuplets};')();

const f = process.argv[2];
const b = fs.readFileSync(f);
const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const p = api.parseMidi(ab);

console.log('文件      ' + f.split(/[\\/]/).pop());
console.log('音符      ' + p.raw.length);
console.log('division  ' + p.division);
const trip = api.detectTriplet(p.raw, p.division);
const fine = api.detectFineGrid(p.raw, p.division);
console.log('三连音    ' + trip);
console.log('细网格    ' + fine);
const sub = trip ? 12 : (fine ? 8 : 4);
console.log('落格      ' + sub + ' 格/拍');

const notes = api.midiToUnitNotes(p.raw, p.division, sub);
const before = notes.filter(n => n.tupl).length;
api.markTriplets(notes, sub);
api.markTuplets(notes, sub);
const t5 = notes.filter(n => n.tupl === 5).length;
const t7 = notes.filter(n => n.tupl === 7).length;
const t3 = notes.filter(n => n.trip).length;
console.log('量化音符  ' + notes.length);
console.log('三连音音  ' + t3 + '   五连音 ' + t5 + '   七连音 ' + t7);

// 时值分布：非法的（snapDur 修不回来的）有几个
const legal = new Set([1,2,3,4,6,8,12,16,24,32,48,64,96]);
const bad = notes.filter(n => !legal.has(n.dur)).length;
console.log('非法时值  ' + bad + ' / ' + notes.length);