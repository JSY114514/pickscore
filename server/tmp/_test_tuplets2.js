/* 五连音 / 七连音判据自测：真的该判、假的不能判。
   真五连音的 tick 是 division/5×k，量化到 12 格后是 round(k×2.4) = 0,2,5,7,10。
   真七连音的 tick 是 division/7×k，量化到 12 格后是 round(k×1.714) = 0,2,3,5,7,9,10。 */
const fs = require('fs');
const src = fs.readFileSync('D:\\拾谱\\web\\app.js', 'utf8');

function seg(a, b) {
  const i = src.indexOf(a), j = src.indexOf(b);
  if (i < 0 || j < 0) throw new Error('区块缺失: ' + a);
  return src.slice(i, j);
}
const api = new Function(
  seg('/* ---------- 0. 全局状态与工具', '/* ---------- 1. 载入 abcjs') +
  seg('/* ---------- 2. MIDI 解析', '/* ---------- 3. 音频识别') +
  '\nreturn {markTriplets, markTuplets};')();

let pass = 0, fail = 0;
function ck(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ' + extra : '')) }
}

function mk(arr) {
  return arr.map(function (a) { return { start: a[0], dur: a[1], midi: a[2] || 60 } });
}

const SB = 12;

// 1) 真五连音：一拍里 5 个，tick 落在 0/2/5/7/10
(function () {
  const n = mk([[0, 2, 60], [2, 3, 62], [5, 2, 64], [7, 3, 65], [10, 2, 67]]);
  api.markTuplets(n, SB);
  ck('真五连音被判成 5', n.filter(x => x.tupl === 5).length === 5,
     '得到 ' + n.filter(x => x.tupl === 5).length);
  ck('五连音 tpos 依次 0..4',
     n.map(x => x.tpos).join(',') === '0,1,2,3,4', n.map(x => x.tpos).join(','));
})();

// 2) 真七连音：一拍里 7 个，tick 落在 0/2/3/5/7/9/10
(function () {
  const n = mk([[0, 1, 60], [2, 2, 62], [3, 1, 64], [5, 2, 65],
                [7, 2, 67], [9, 2, 69], [10, 1, 71]]);
  api.markTuplets(n, SB);
  ck('真七连音被判成 7', n.filter(x => x.tupl === 7).length === 7,
     '得到 ' + n.filter(x => x.tupl === 7).length);
})();

// 3) 反例：5 个十六分跨两拍（间隔 3 格，本身是合法等分）
(function () {
  const n = mk([[0, 3, 60], [3, 3, 62], [6, 3, 64], [9, 3, 65], [12, 3, 67]]);
  api.markTuplets(n, SB);
  ck('5 个十六分不判五连音', n.filter(x => x.tupl).length === 0,
     '误判 ' + n.filter(x => x.tupl).length);
})();

// 4) 反例：一拍 4 个等分（普通四十六分）
(function () {
  const n = mk([[0, 3, 60], [3, 3, 62], [6, 3, 64], [9, 3, 65]]);
  api.markTuplets(n, SB);
  ck('一拍 4 个等分不判连音', n.filter(x => x.tupl).length === 0);
})();

// 5) 反例：一拍 6 个等分（六连音/三连音的十六分写法），不是 5 也不是 7
(function () {
  const n = mk([[0, 2, 60], [2, 2, 62], [4, 2, 64], [6, 2, 65], [8, 2, 67], [10, 2, 69]]);
  api.markTuplets(n, SB);
  ck('一拍 6 个等分不判 5/7 连音', n.filter(x => x.tupl).length === 0,
     '误判 ' + n.filter(x => x.tupl).length);
})();

// 6) 反例：组首没贴拍头（从第 3 格起）
(function () {
  const n = mk([[3, 2, 60], [5, 3, 62], [8, 2, 64], [10, 3, 65], [1 + 12, 2, 67]]);
  api.markTuplets(n, SB);
  ck('组首偏离拍头不判', n.filter(x => x.tupl === 5).length === 0);
})();

// 7) 反例：组内时值差太多（长短严重不齐）
(function () {
  const n = mk([[0, 1, 60], [2, 6, 62], [5, 1, 64], [7, 5, 65], [10, 1, 67]]);
  api.markTuplets(n, SB);
  ck('时值差过大不判', n.filter(x => x.tupl === 5).length === 0);
})();

// 8) 三连音不受影响
(function () {
  const n = mk([[0, 4, 60], [4, 4, 62], [8, 4, 64]]);
  api.markTriplets(n, SB);
  ck('三连音照常补 trip', n.filter(x => x.trip).length === 3);
  api.markTuplets(n, SB);
  ck('三连音不会被再判成 5/7', n.filter(x => x.tupl).length === 0);
})();

// 9) 组后还有音留在本拍内（6/8 之类）
(function () {
  const n = mk([[0, 1, 60], [2, 1, 62], [5, 1, 64], [7, 1, 65], [10, 1, 67], [11, 1, 69]]);
  api.markTuplets(n, SB);
  ck('组后残留音不判', n.filter(x => x.tupl === 5).length === 0);
})();

console.log('');
console.log('通过 ' + pass + ' / ' + (pass + fail));
if (fail) process.exit(1);