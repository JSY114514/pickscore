const fs = require('fs');
const src = fs.readFileSync('D:/拾谱/web/app.js', 'utf8');
function seg(a, b) { const i = src.indexOf(a), j = src.indexOf(b); if (i < 0 || j < 0) throw new Error('区块缺失: ' + a); return src.slice(i, j); }
const code = seg('/* ---------- 0. 全局状态与工具', '/* ---------- 1. 载入 abcjs') + seg('/* ---------- 2. MIDI 解析', '/* ---------- 3. 音频识别');
const api = new Function(code + '\nreturn {parseMidi, midiToUnitNotes};')();
const b = fs.readFileSync('D:/Users/江勇/Downloads/13442139630822675.mid');
const p = api.parseMidi(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const notes = api.midiToUnitNotes(p.raw, p.division, 8);
const hist = {}; notes.forEach(n => hist[n.dur] = (hist[n.dur] || 0) + 1);
console.log('notes', notes.length, 'dur hist', JSON.stringify(hist));
console.log('first 12:', notes.slice(0, 12).map(n => n.start + '/' + n.dur + '/' + n.midi).join(' '));
const mx = Math.max(...notes.map(n => n.start + n.dur)); console.log('maxEnd', mx, 'bars', Math.ceil(mx / 32));
