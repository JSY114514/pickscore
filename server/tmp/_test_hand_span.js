// v0.28.0 左右手分配（v0.34.1 起手型跨度：默认 / 上限 = 一个八度 12 半音，1·3·5 指法）前端测试
// ① 前端 splitHands 与后端 hands.split_hands 在曲谱库上逐位一致（MD5）
// ② 合成样例：8 度同手、9 度以上拆手、按住不放的跨度冲突拆手、三连音整组同手
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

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
const code = 'var HAND_SPLIT = 58;\n' + grab('handOfMidi') + '\n' + grab('splitHands') + '\nreturn { splitHands: splitHands, handOfMidi: handOfMidi };';
const api = new Function(code)();

let pass = 0, fail = 0;
function ck(name, cond, extra){
  if (cond){ pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}
function syn(pairs){
  return api.splitHands(pairs.map(function(p){ return { start: p[0], dur: p[1], midi: p[2] }; }));
}
ck('8 度三和弦拆手（低归左高归右）', JSON.stringify(syn([[0,4,62],[0,4,67],[0,4,74]])) === '[2,1,1]');
ck('9 度（14 半音）拆手', JSON.stringify(syn([[0,4,62],[0,4,76]])) === '[2,1]');
ck('10 度三和弦拆手（左 2 右 1）', JSON.stringify(syn([[0,4,62],[0,4,67],[0,4,78]])) === '[2,2,1]');
ck('G3+G5 左/右', JSON.stringify(syn([[0,4,55],[0,4,79]])) === '[2,1]');
ck('A1+A2+A3 → L/L/R', JSON.stringify(syn([[0,4,33],[0,4,45],[0,4,57]])) === '[2,2,1]');
ck('E2+A3 拆手', JSON.stringify(syn([[0,4,40],[0,4,57]])) === '[2,1]');
ck('C2 按住时 G3 改右', JSON.stringify(syn([[0,8,36],[2,2,55]])) === '[2,1]');
ck('C3 按住时 G3 仍左', JSON.stringify(syn([[0,8,48],[2,2,55]])) === '[2,2]');
ck('C5 按住时 G3 不塞右', JSON.stringify(syn([[0,8,72],[2,2,55]])) === '[1,2]');
ck('58 → 56 跟随上一音右', JSON.stringify(syn([[0,4,58],[4,4,56],[8,4,47],[12,4,64]])) === '[1,1,2,1]');
ck('三连音整组同手', (function(){ const h = api.splitHands([{start:0,dur:1,midi:62,trip:7},{start:1,dur:1,midi:40,trip:7},{start:2,dur:1,midi:64,trip:7}]); return new Set(h).size === 1; })());

// 与后端逐位一致：4 条曲谱库
const dir = 'D:/拾谱/server/scores';
const files = fs.readdirSync(dir).filter(function(f){ return f.endsWith('.json'); }).sort().map(function(f){ return path.join(dir, f).replace(/\\/g, '/'); });
const py = 'D:/拾谱/server/.venv/Scripts/python.exe';
const pyCode = [
  'import sys, json, hashlib',
  'sys.path.insert(0, "D:/拾谱/server")',
  'import hands',
  'for fp in sys.argv[1:]:',
  '    d = json.load(open(fp, encoding="utf-8"))',
  '    notes = (d.get("result") or {}).get("notes") or []',
  '    hs = hands.split_hands(notes)',
  '    print(hashlib.md5("".join("1" if x == 1 else "2" for x in hs).encode()).hexdigest())'
].join('\n');
const pyOut = execFileSync(py, ['-X', 'utf8', '-c', pyCode].concat(files), { encoding: 'utf8' }).trim().split(/\r?\n/);
files.forEach(function(fp, fi){
  const d = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const notes = (d.result || {}).notes || [];
  const hs = api.splitHands(notes);
  const h = crypto.createHash('md5').update(hs.map(function(x){ return x === 1 ? '1' : '2'; }).join('')).digest('hex');
  ck('前端 vs 后端逐位一致 ' + d.id + '（' + notes.length + ' 音）', h === pyOut[fi], h + ' vs ' + pyOut[fi]);
  // 同刻跨度检查（跳过数学无解：同刻全组跨度 >24 半音或 >6 个音，两只手各 12 半音 / 3 键也放不下）
  let bad = 0;
  const by = {};
  notes.forEach(function(n, i){ (by[n.start] = by[n.start] || []).push(i); });
  Object.keys(by).forEach(function(st){
    const all = by[st].map(function(i){ return notes[i].midi; });
    if (Math.max.apply(null, all) - Math.min.apply(null, all) > 24 || all.length > 6) return;
    [1, 2].forEach(function(hh){
      const ms = by[st].filter(function(i){ return hs[i] === hh; }).map(function(i){ return notes[i].midi; });
      if (ms.length > 1 && Math.max.apply(null, ms) - Math.min.apply(null, ms) > 12) bad++;
    });
  });
  ck('前端同刻每只手跨度 ≤12 半音 ' + d.id, bad === 0, bad);
});
console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
process.exit(fail ? 1 : 0);
