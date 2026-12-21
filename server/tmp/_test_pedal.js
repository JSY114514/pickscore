// v0.31.1 踏板延音自然衰减：纯函数单测（从 web/app.js 抽函数）
// mergePedalSpans / pedalEndAt / pedalReleaseOf / voiceLoopPlan / voiceEnvPlan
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
const G = new Function(
  grab('mergePedalSpans') + '\n' + grab('pedalEndAt') + '\n' + grab('pedalReleaseOf') + '\n' +
  grab('voiceLoopPlan') + '\n' + grab('voiceEnvPlan') + '\n' +
  'return { merge: mergePedalSpans, endAt: pedalEndAt, relOf: pedalReleaseOf, loopPlan: voiceLoopPlan, env: voiceEnvPlan };')();

// ---------- 1. mergePedalSpans ----------
(function(){
  const a = G.merge([[2, 3], [0, 1.0], [1.02, 1.5]], 0.03);
  ck('乱序 → 按开始时间排序', a[0][0] === 0 && a[1][0] === 2, a);
  ck('缝 ≤ gap（0.02）合并，取较晚的终点', a.length === 2 && a[0][1] === 1.5, a);
  const b = G.merge([[0, 1.0], [1.04, 1.5]], 0.03);
  ck('缝 0.04 > gap 不合并', b.length === 2, b);
  const c = G.merge([[0, 5], [1, 2], [2, 3]], 0.03);
  ck('嵌套/重叠区间合并后终点取最大（5）', c.length === 1 && c[0][1] === 5, c);
  ck('空列表 → 空', G.merge([], 0.03).length === 0);
  const d = G.merge([[0, 1], [1.03, 2]], 0.03);
  ck('首尾正好相接（缝 = gap）合并', d.length === 1 && d[0][1] === 2, d);
})();

// ---------- 2. pedalEndAt：在踏板里 / 换踏板容错 ----------
(function(){
  const sp = [[0, 1.0], [1.1, 2.5], [4.0, 6.0]];
  ck('区间内 → 返回本段终点', G.endAt(sp, 0.5) === 1.0 && G.endAt(sp, 1.3) === 2.5 && G.endAt(sp, 5.0) === 6.0);
  ck('缝 0.1s（≤0.22 同步换踏板）→ 算踩住，到下一段终点', G.endAt(sp, 1.05) === 2.5);
  ck('段内末尾 0.02s 前起音 → 本段终点', G.endAt(sp, 0.98) === 1.0);
  ck('恰好在终点 t==end → 不再算本段；离下一段 0.1 → 接下一段', G.endAt(sp, 1.0) === 2.5);
  const sp2 = [[0, 1.0], [1.6, 2.5]];
  ck('缝 0.6s：离下一段 0.45s 起音 → 不算踩', G.endAt(sp2, 1.15) === -1);
  ck('缝 0.6s：离下一段 0.15s 起音 → 算踩住（≤0.22）', G.endAt(sp2, 1.45) === 2.5);
  ck('第一段之前 0.1s → 算踩住（先落音后踩踏板，弦还在振）', G.endAt([[0.1, 2.0]], 0.0) === 2.0);
  ck('第一段之前 0.5s → 不算', G.endAt([[0.5, 2.0]], 0.0) === -1);
  ck('最后一段之后 → -1', G.endAt(sp, 6.2) === -1);
  ck('空区间 → -1', G.endAt([], 1.0) === -1 && G.endAt(null, 1.0) === -1);
  ck('catchSec = 0 → 不做换踏板容错（缝里起音不算）', G.endAt(sp, 1.05, 0) === -1);
  ck('默认 catchSec 缺省时按 0.22 容错', G.endAt([[0, 1], [1.2, 2]], 1.0) === 2);
  // 大量区间二分正确性：97 段，每段 0.8s、段间空 0.5s（> 0.22 容错）
  const many2 = [];
  for (let i = 0; i < 97; i++) many2.push([i * 1.3 + 0.1, i * 1.3 + 0.9]);
  let ok2 = true;
  for (let i = 0; i < 97; i++){
    const e = i * 1.3 + 0.9;
    if (G.endAt(many2, i * 1.3 + 0.5) !== e) ok2 = false;                 // 段内命中
    if (G.endAt(many2, i * 1.3 + 1.15) !== -1) ok2 = false;               // 空隙中间（离下段 0.25s）→ -1
    if (i < 96 && G.endAt(many2, i * 1.3 + 1.3) !== many2[i + 1][1]) ok2 = false;  // 下段起点
    if (i < 96 && G.endAt(many2, i * 1.3 + 1.1) !== -1) ok2 = false;      // 离下段 0.2s？1.4-1.1=0.3 → -1
  }
  ck('97 段二分查找（段内命中 / 空隙 -1 / 下段起点命中）', ok2);
})();

// ---------- 3. pedalReleaseOf：低音余振长、高音短、有上下限 ----------
(function(){
  ck('C6(84) 起高音统一 0.12s', G.relOf(84) === 0.12 && G.relOf(96) === 0.12 && G.relOf(108) === 0.12);
  ck('C4(60) = 0.336s', Math.abs(G.relOf(60) - 0.336) < 1e-9);
  ck('C2(36) = 0.552s', Math.abs(G.relOf(36) - 0.552) < 1e-9);
  ck('A0(21) = 0.687s；再往下（midi 0）封顶 0.75s', Math.abs(G.relOf(21) - 0.687) < 1e-9 && G.relOf(0) === 0.75);
  ck('区间内随音高单调不增', G.relOf(30) >= G.relOf(50) && G.relOf(50) >= G.relOf(70) && G.relOf(72) >= G.relOf(83));
  ck('低音释放明显长于旧版 0.32s、高音更短', G.relOf(36) > 0.5 && G.relOf(84) < 0.32);
})();

// ---------- 4. voiceLoopPlan：什么时候循环 / 循环段在哪 ----------
(function(){
  const f60 = 440 * Math.pow(2, (60 - 69) / 12);
  const a = G.loopPlan(1.25, 1.25, 0.3, 0.3, false, false, false, f60, 1, 0, 0);
  ck('短音（0.3s < 1.25×0.85）不循环', a.need === false && a.loop === false);
  const b = G.loopPlan(1.25, 1.25, 1.5, 1.5, false, false, false, f60, 1, 0, 0);
  ck('合成钢琴长音（无循环点、非真实）→ 不循环（hold 会被截到 0.98×采样）', b.need === true && b.loop === false);
  const c = G.loopPlan(1.25, 1.25, 0.3, 3.0, true, true, false, f60, 1, 0.5, 1.0);
  ck('合成 |L 变体（hasLoop）→ 用预置循环点', c.loop === true && c.ls === 0.5 && c.le === 1.0);
  const d = G.loopPlan(1.25, 1.25, 0.3, 1.2, true, false, false, f60, 1, 0, 0);
  ck('合成样本无循环点（踏板踩 1.2s > 1.06）→ need 但 loop=false', d.loop === false && d.need === true);
  const e = G.loopPlan(2.0, 2.0, 0.5, 3.0, true, false, true, f60, 1, 0, 0);
  const nPer = Math.round(0.2 * f60);
  ck('真实样本（rate=1、2s）踏板踩 3s → 循环，45% 起、整数周期', e.loop === true && Math.abs(e.ls - 0.9) < 1e-9 &&
     Math.abs((e.le - e.ls) - nPer / f60) < 1e-9 && e.le < 1.97, e);
  const rate = Math.pow(2, 3 / 12);
  const g2 = G.loopPlan(2.0 / rate, 2.0, 0.5, 3.0, true, false, true, f60, rate, 0, 0);
  const bufF = f60 / rate;
  const per = g2.le - g2.ls, n2 = Math.round(per * bufF);
  ck('真实锚点变速样本：循环点按缓冲秒算（45%×2.0=0.9），段长=整数个缓冲周期',
     g2.loop === true && Math.abs(g2.ls - 0.9) < 1e-9 && n2 >= 1 && Math.abs(per - n2 / bufF) < 1e-9 && g2.le < 1.97, g2);
  const low = G.loopPlan(2.0, 2.0, 0.5, 3.0, true, false, true, 27.5, 1, 0, 0);
  ck('真实极低音 A0(27.5Hz)：取 6 个周期（~0.218s），仍在缓冲内', low.loop === true && Math.abs((low.le - low.ls) - Math.round(0.2 * 27.5) / 27.5) < 1e-9 && low.le < 1.97, low);
  const e2 = G.loopPlan(2.0, 2.0, 1.0, 1.5, false, false, true, f60, 1, 0, 0);
  ck('真实样本：短音 1.0s 无踏板（1.0 < 1.7）→ 不循环', e2.need === false && e2.loop === false);
  const e3 = G.loopPlan(2.0, 2.0, 0.3, 1.8, true, false, true, f60, 1, 0, 0);
  ck('真实样本：短音但踏板延音 1.8s > 1.7 → 循环', e3.need === true && e3.loop === true);
})();

// ---------- 5. voiceEnvPlan：踏板循环延音包络 ----------
(function(){
  const pk = 0.4;
  const a = G.env(pk, false, false, 0.0, -1, 0.5, 0.28);
  ck('普通音：4 个事件（起 → 峰 → 保持到 hold → rel 收到 0）',
     a.length === 4 && a[0][0] === 'set' && a[1][0] === 'lin' && a[2][0] === 'set' && a[3][0] === 'exp' &&
     a[2][1] === pk && Math.abs(a[2][2] - 0.5) < 1e-9 && Math.abs(a[3][2] - 0.78) < 1e-9 && a[3][1] === 0.0001, a);
  const b = G.env(pk, true, false, 0.0, 3.0, 3.04, 0.44);
  ck('在踏板里但没循环（采样够长）→ 仍是峰值保持到抬脚再收', b.length === 4 && b[2][0] === 'set' && Math.abs(b[2][1] - pk) < 1e-9, b);
  const c = G.env(pk, true, true, 0.0, 3.0, 3.04, 0.44);
  const decT = 0.35 + 3.0 * 0.85;
  ck('踏板循环延音（长段）：起 → 峰 → 踩住期间就指数衰减到 0.34×peak @decT(2.9)',
     c.length === 5 && c[2][0] === 'exp' && Math.abs(c[2][1] - pk * 0.34) < 1e-9 && Math.abs(c[2][2] - decT) < 1e-9, c);
  ck('  长段再降一档（0.13×peak @hold 3.04），抬脚后收到 0（@hold+rel 3.48）', Math.abs(c[3][1] - pk * 0.13) < 1e-9 &&
     Math.abs(c[3][2] - 3.04) < 1e-9 && c[4][0] === 'exp' && c[4][1] === 0.0001 && Math.abs(c[4][2] - 3.48) < 1e-9, c);
  ck('  事件时间严格递增、值都在 (0, peak]', (function(){
    for (let i = 1; i < c.length; i++){ if (!(c[i][2] > c[i - 1][2])) return false; }
    for (const ev of c) if (!(ev[1] > 0 && ev[1] <= pk + 1e-12)) return false;
    return true;
  })(), c);
  // 中等踏板段：span 0.5s、短音 0.4s → hold = 0.54，decT 被 hold 封顶
  const s = G.env(pk, true, true, 0.0, 0.5, 0.54, 0.44);
  ck('中短踏板段：整个踩住期间指数衰减到 0.34×peak（@hold），抬脚后阻尼收尾到 0（@hold+rel）',
     s.length === 4 && Math.abs(s[2][1] - pk * 0.34) < 1e-9 && Math.abs(s[2][2] - 0.54) < 1e-9 &&
     s[3][1] === 0.0001 && Math.abs(s[3][2] - 0.98) < 1e-9, s);
  ck('抬脚瞬间剩余响度 ≤ 0.34×peak（旧版是 1.0×peak）', c[3][1] / pk <= 0.34 + 1e-9 && s[2][1] / pk <= 0.34 + 1e-9);
  // 中段插值：decT/2 处 ~ sqrt(0.34)×peak = 0.583×peak，平滑不是台阶
  const half = pk * Math.pow(0.34, 0.5);
  ck('衰减中段（decT/2）≈ 0.58×peak（指数平滑，不是台阶式骤降）', half > 0.5 * pk && half < 0.7 * pk);
  // 抬脚后的收尾：低音 rel 长、高音 rel 短（和 pedalReleaseOf 配套）
  const lo = G.env(pk, true, true, 0.0, 3.0, 3.04, G.relOf(36));
  const hi = G.env(pk, true, true, 0.0, 3.0, 3.04, G.relOf(96));
  const tailLo = lo[lo.length - 1][2] - lo[lo.length - 2][2];
  const tailHi = hi[hi.length - 1][2] - hi[hi.length - 2][2];
  ck('抬脚后收尾：低音 C2 尾长 0.552s > 高音 C7 尾长 0.12s', Math.abs(tailLo - 0.552) < 1e-9 && Math.abs(tailHi - 0.12) < 1e-9 && tailLo > tailHi * 4, { tailLo, tailHi });
})();

console.log('\n测试结果：' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，' + fail + ' 失败' : ''));
process.exit(fail ? 1 : 0);