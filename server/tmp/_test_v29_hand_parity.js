// v0.29.0 左右手：手型跨度可选 + 手动锁定 fixHand，前端 splitHands 与后端 hands.split_hands 逐位一致
const fs = require('fs');
const path = require('path');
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
const code = 'var HAND_SPLIT = 58;\n' + grab('normHandSpan') + '\n' + grab('handOfMidi') + '\n' + grab('splitHands') + '\nreturn {splitHands: splitHands, normHandSpan: normHandSpan};';
const _F = new Function(code)();
const splitHands = _F.splitHands;
const normHandSpan = _F.normHandSpan;

let pass = 0, fail = 0;
function ck(name, cond, extra){
  if (cond){ pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
}
const py = 'D:/拾谱/server/.venv/Scripts/python.exe';
function pyRun(fixtures){
  const pyCode = [
    'import sys, json',
    'sys.path.insert(0, "D:/拾谱/server")',
    'import hands',
    'fixtures = json.loads(sys.argv[1])',
    'out = []',
    'for f in fixtures:',
    '    out.append(hands.split_hands(f["notes"], f.get("span", 14)))',
    'print(json.dumps(out))'
  ].join('\n');
  return JSON.parse(execFileSync(py, ['-X', 'utf8', '-c', pyCode, JSON.stringify(fixtures)], { encoding: 'utf8' }).trim());
}

// 合成 fixtures
const fixtures = [];
for (const sp of [12, 14, 16, 18, 24]){
  fixtures.push({ name: '16 半音双音 span=' + sp, span: sp,
    notes: [{start:0,dur:8,midi:38},{start:0,dur:8,midi:54}] });
}
fixtures.push({ name: '高音锁左手', notes: [{start:0,dur:4,midi:70,fixHand:2}] });
fixtures.push({ name: '低音锁右手', notes: [{start:0,dur:4,midi:45,fixHand:1}] });
fixtures.push({ name: '锁左 + 自由高音', notes: [{start:0,dur:4,midi:50,fixHand:2},{start:0,dur:4,midi:70}] });
fixtures.push({ name: '三连音含手动锁', notes: [
  {start:0,dur:1,midi:62,trip:7},
  {start:1,dur:1,midi:40,trip:7,fixHand:1},
  {start:2,dur:1,midi:64,trip:7}] });

const dir = 'D:/拾谱/server/scores';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
files.forEach(fp => {
  const d = JSON.parse(fs.readFileSync(path.join(dir, fp), 'utf8'));
  const notes = ((d.result || {}).notes || []).slice(0, 40).map(n => Object.assign({}, n));
  if (notes.length >= 20){
    // 每隔 5 个音手动翻转一只手的归属，覆盖真实曲谱里的固定音
    for (let i = 2; i < notes.length; i += 5) notes[i].fixHand = (i % 2 ? 1 : 2);
    fixtures.push({ name: '库 ' + d.id + ' 手动覆盖 span=14', span: 14, notes: notes });
    fixtures.push({ name: '库 ' + d.id + ' 手动覆盖 span=18', span: 18, notes: notes });
  }
});

const pout = pyRun(fixtures);
fixtures.forEach((f, i) => {
  const js = splitHands(f.notes, f.span);
  ck(f.name + ' 前后端一致', JSON.stringify(js) === JSON.stringify(pout[i]), { js: js, py: pout[i] });
});

// 手动锁定必须生效：固定值等于 fixHand
const h = splitHands(fixtures[5].notes, 14);
ck('前端：高音锁左手', h[0] === 2, h);
ck('前端：锁左 + 自由高音 → 自由音去右', JSON.stringify(splitHands(fixtures[7].notes, 14)) === '[2,1]');

// 手型跨度归一：前后端同口径（<=0→14，其余夹 8..24）
const spanCases = [-1, 0, 4, 8, 12, 14, 18, 24, 30, 'x'];
const pySpanCode = [
  'import sys, json',
  'sys.path.insert(0, "D:/拾谱/server")',
  'import hands',
  'vals = json.loads(sys.argv[1])',
  'out = []',
  'for v in vals:',
  '    out.append(hands.norm_span(v))',
  'print(json.dumps(out))'
].join('\n');
const pySpans = JSON.parse(execFileSync(py, ['-X', 'utf8', '-c', pySpanCode, JSON.stringify(spanCases)], { encoding: 'utf8' }).trim());
spanCases.forEach((v, i) => {
  ck('normHandSpan(' + JSON.stringify(v) + ') 与后端一致 → ' + pySpans[i], normHandSpan(v) === pySpans[i], normHandSpan(v));
});

console.log('\n==== ' + pass + '/' + (pass + fail) + ' 通过 ====');
process.exit(fail ? 1 : 0);