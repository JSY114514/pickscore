/* 通用：任意 MIDI → notes JSON（走前端真实 parseMidi + midiToUnitNotes）。
   用法：node _midi2notes.js <midi 路径> [网格 4|8|12] */
const fs = require('fs');

const midiPath = process.argv[2];
const sub = parseInt(process.argv[3] || '4', 10);
if (!midiPath) { console.error('用法: node _midi2notes.js <midi> [sub]'); process.exit(2); }

const src = fs.readFileSync('D:\\拾谱\\web\\app.js', 'utf8');
function seg(a, b) {
  const i = src.indexOf(a), j = src.indexOf(b);
  if (i < 0 || j < 0) throw new Error('区块缺失: ' + a);
  return src.slice(i, j);
}
const code =
  seg('/* ---------- 0. 全局状态与工具', '/* ---------- 1. 载入 abcjs') +
  seg('/* ---------- 2. MIDI 解析', '/* ---------- 3. 音频识别');
const api = new Function(code + '\nreturn {parseMidi, midiToUnitNotes};')();

const b = fs.readFileSync(midiPath);
const parsed = api.parseMidi(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const notes = api.midiToUnitNotes(parsed.raw, parsed.division, sub);
process.stdout.write(JSON.stringify({ notes, sub, keyName: parsed.keyName || 'C',
  keyFifths: parsed.keyFifths || 0,
  timeSig: parsed.timeSig || { beats: 4, unit: 4 },
  bpm: parsed.bpm || 100 }));