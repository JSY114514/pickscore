// v0.33.0 踏板延音自然衰减：纯函数单测（从 web/app.js 抽函数）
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

// ---------- 4. voiceLoopPlan：只有长音合成音色循环；钢琴 / 真实样本一律不循环 ----------
(function(){
  const a = G.loopPlan(1.25, 0.3, 0.3, false, false);
  ck('短音（0.3s < 1.25×0.85）不循环', a.need === false && a.loop === false);
  const b = G.loopPlan(1.25, 1.5, 1.5, false, false);
  ck('合成钢琴长音（无循环点、非真实）→ need 但不循环（改用更长的自然衰减采样）', b.need === true && b.loop === false);
  const c = G.loopPlan(1.25, 0.3, 3.0, true, false);
  ck('长音合成音色（弦乐，自带无缝循环点）→ 用内置循环', c.need === true && c.loop === true);
  const c2 = G.loopPlan(1.25, 0.3, 0.3, true, false);
  ck('长音合成音色的短音 → 不需要循环', c2.need === false && c2.loop === false);
  const e = G.loopPlan(2.0, 0.5, 3.0, false, true);
  ck('真实样本踏板踩 3s → 绝不循环（靠包络淡出收尾，循环拼接会嗡嗡响）', e.need === true && e.loop === false);
  const e2 = G.loopPlan(2.0, 1.0, 1.5, true, true);
  ck('真实样本即使带循环点也不循环', e2.loop === false);
  const e3 = G.loopPlan(2.0, 0.3, 0.3, false, true);
  ck('真实样本短音 → 不循环', e3.need === false && e3.loop === false);
})();

// ---------- 5. voiceEnvPlan：增益只在起音/收尾动，逐级衰减靠采样波形本身 ----------
(function(){
  const pk = 0.4;
  const a = G.env(pk, 0.5, 0.28, false, 1.25);
  ck('普通音 4 事件：set 0.0001 → lin peak@0.006 → set peak@hold → exp 0.0001@hold+rel',
     a.length === 4 && a[0][0] === 'set' && a[0][1] === 0.0001 && a[1][0] === 'lin' && a[1][1] === pk &&
     Math.abs(a[1][2] - 0.006) < 1e-9 && a[2][0] === 'set' && a[2][1] === pk && Math.abs(a[2][2] - 0.5) < 1e-9 &&
     a[3][0] === 'exp' && a[3][1] === 0.0001 && Math.abs(a[3][2] - 0.78) < 1e-9, a);
  const b = G.env(pk, 3.04, G.relOf(36), false, 6.5);
  ck('合成钢琴踏板延音（长采样）：不再人为冻结衰减，保持到抬脚 3.04s，再按音高 rel 收尾到 0',
     b.length === 4 && b[2][0] === 'set' && b[2][1] === pk && Math.abs(b[2][2] - 3.04) < 1e-9 &&
     Math.abs(b[3][2] - (3.04 + G.relOf(36))) < 1e-9, b);
  ck('  （v0.31.1 的 0.34×/0.13× 人工台阶包络已撤掉）', !b.some(ev => ev[0] === 'exp' && ev[1] > 0.001 && ev[2] < 3.0));
  const s = G.env(pk, 0.5, 0.28, true, 2.0);
  ck('真实样本没撑过采样（hold 0.5 ≤ 0.9×2.0）→ 普通 4 事件包络', s.length === 4 && s[2][0] === 'set' && Math.abs(s[2][2] - 0.5) < 1e-9, s);
  const z = G.env(pk, 3.64, 0.444, true, 2.0);
  ck('真实样本踏板撑 3.64s（> 2s 采样）：收尾必须赶在采样末尾前 —— 终点 z=0.97×2=1.94s，收尾长 r=rel=0.444s',
     z.length === 4 && z[2][0] === 'set' && z[2][1] === pk && Math.abs(z[2][2] - (1.94 - 0.444)) < 1e-9 &&
     z[3][0] === 'exp' && z[3][1] === 0.0001 && Math.abs(z[3][2] - 1.94) < 1e-9, z);
  ck('  音量在保持期不动（靠采样自然衰减），只在末尾最后 0.444s 指数阻尼收到 0（不是硬切）', z[3][2] - z[2][2] === z[3][2] - z[2][2] && Math.abs((z[3][2] - z[2][2]) - 0.444) < 1e-9);
  const d2 = 2.0 / Math.pow(2, -1/12);
  const z2 = G.env(pk, 2.5, 0.3, true, d2);
  ck('真实样本变速音（durPlay 2.118s）：终点 0.97×2.118 = 2.054s（按播放秒算），前 0.3s 保持', Math.abs(z2[3][2] - 0.97 * d2) < 1e-9 && Math.abs(z2[2][2] - (0.97 * d2 - 0.3)) < 1e-9, z2);
  const z3 = G.env(pk, 1.85, 0.12, true, 2.0);
  ck('真实样本抬脚早于采样末尾（hold 1.85 < 0.97×2）：终点仍封顶 1.94s', Math.abs(z3[3][2] - 1.94) < 1e-9 && Math.abs((z3[3][2] - z3[2][2]) - 0.12) < 1e-9, z3);
  const z4 = G.env(pk, 3.0, 0.75, true, 1.0);
  ck('真实样本很短（durPlay 1.0s）且 rel 0.75：收尾长被压到 ≤ 0.6×z，保持段不倒挂', z4[0][0] === 'set' && z4[1][0] === 'lin' && z4[2][2] >= 0.006 && z4[3][2] > z4[2][2] && z4[3][2] <= 0.97 + 1e-9 && (z4[3][2] - z4[2][2]) <= 0.6 * z4[3][2] + 1e-9, z4);
  ck('所有事件时间严格递增、值在 (0, peak]', [a, b, z, z2, z3, z4].every(function(p){
    for (let i = 1; i < p.length; i++) if (!(p[i][2] > p[i - 1][2])) return false;
    for (const ev of p) if (!(ev[1] > 0 && ev[1] <= pk + 1e-12)) return false;
    return true;
  }));
})();
console.log('\n测试结果：' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，' + fail + ' 失败' : ''));
process.exit(fail ? 1 : 0);