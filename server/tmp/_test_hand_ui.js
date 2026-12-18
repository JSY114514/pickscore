// 前端左右手分谱状态机自测：从 app.js 抽 setHandMode / switchHandMode 跑。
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

// 迁移块（顶层的 try { ... } catch (e) {}，紧随 state 定义）
const migStart = SRC.indexOf('// 左右手分谱上次的选择');
const migEnd = SRC.indexOf('var HAND_LABEL');
if (migStart < 0 || migEnd < 0) throw new Error('找不到迁移块');
const MIG = SRC.slice(migStart, migEnd);

const code = 'var HAND_LABEL = { both: "双手合谱", right: "右手分谱", left: "左手分谱" };\n' +
  grab('setHandMode') + '\n' + grab('switchHandMode') +
  '\nmodule.exports = { setHandMode, switchHandMode };';
const mod = { exports: {} };
new Function('state', 'document', 'localStorage', 'BACKEND_OK', 'toastEdit', 'rebuildScore', 'HAND_LABEL', 'module', code);

function makeEnv(initial, backendOk, notes) {
  const store = Object.assign({}, initial || {});
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const state = { handMode: 'both', notes: notes || [], gridSubdiv: 8 };
  new Function('state', 'localStorage', MIG)(state, localStorage);
  const sel = { value: state.handMode };
  const document = { getElementById: (id) => (id === 'handModeSel' ? sel : null) };
  let toasts = [], rebuilds = [];
  const toastEdit = (m) => toasts.push(m);
  const rebuildScore = (m, silent) => rebuilds.push([m, silent]);
  const ok = { v: backendOk };
  const mod2 = { exports: {} };
  new Function('state', 'document', 'localStorage', 'BACKEND_OK', 'toastEdit', 'rebuildScore', 'HAND_LABEL', 'module', code)(
    state, document, localStorage, ok.v, toastEdit, rebuildScore, { both: '双手合谱', right: '右手分谱', left: '左手分谱' }, mod2);
  return { state, store, sel, toasts, rebuilds, api: mod2.exports, setOk: (b) => { ok.v = b; } };
}

let pass = 0, fail = 0;
function ck(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}

console.log('===== 1. localStorage 迁移 =====');
{
  const e1 = makeEnv({ ps_handMode: 'left' });
  ck('ps_handMode=left 恢复', e1.state.handMode === 'left', e1.state.handMode);
  const e2 = makeEnv({ ps_handMode: 'right' });
  ck('ps_handMode=right 恢复', e2.state.handMode === 'right');
  const e3 = makeEnv({ ps_jpLeft: '0' });
  ck('老键 ps_jpLeft=0 迁移 right', e3.state.handMode === 'right', e3.state.handMode);
  const e4 = makeEnv({ ps_handMode: 'junk', ps_jpLeft: '0' });
  ck('坏值回落老键 right', e4.state.handMode === 'right');
  const e5 = makeEnv({ ps_jpLeft: '1' });
  ck('老键 ps_jpLeft=1 保持 both', e5.state.handMode === 'both');
  const e6 = makeEnv({});
  ck('全空默认 both', e6.state.handMode === 'both');
}

console.log('===== 2. setHandMode =====');
{
  const e = makeEnv({});
  e.api.setHandMode('right', true);
  ck('state 改 right', e.state.handMode === 'right');
  ck('下拉框同步', e.sel.value === 'right', e.sel.value);
  ck('写 ps_handMode', e.store.ps_handMode === 'right', e.store.ps_handMode);
  e.api.setHandMode('left', false);
  ck('persist=false 不写盘', e.store.ps_handMode === 'right' && e.state.handMode === 'left');
  e.api.setHandMode('garbage', true);
  ck('非法值归一 both', e.state.handMode === 'both' && e.sel.value === 'both');
}

console.log('===== 3. switchHandMode =====');
{
  const e = makeEnv({}, true, [{ start: 0, dur: 4, midi: 60 }]);
  e.api.switchHandMode('left');
  ck('有音符 + 后端在 → 触发 rebuild', e.rebuilds.length === 1 && /左手分谱/.test(e.rebuilds[0][0]), JSON.stringify(e.rebuilds));
  ck('state/store 已更新', e.state.handMode === 'left' && e.store.ps_handMode === 'left');
  e.api.switchHandMode('left');
  ck('重复选同一项不重排', e.rebuilds.length === 1);
  e.api.switchHandMode('both');
  ck('切回 both 提示文案', e.rebuilds.length === 2 && /双手合谱/.test(e.rebuilds[1][0]), e.rebuilds[1] && e.rebuilds[1][0]);
}
{
  const e = makeEnv({}, true, []);
  e.api.switchHandMode('right');
  ck('无音符只记偏好不重排', e.rebuilds.length === 0 && e.state.handMode === 'right' && e.store.ps_handMode === 'right');
}
{
  const e = makeEnv({}, false, [{ start: 0, dur: 4, midi: 60 }]);
  e.api.switchHandMode('right');
  ck('静态模式：还原为 both', e.state.handMode === 'both' && e.sel.value === 'both', e.state.handMode + '/' + e.sel.value);
  ck('静态模式：toast 提示', e.toasts.length === 1 && /本地后端/.test(e.toasts[0]), JSON.stringify(e.toasts));
  ck('静态模式：不重排、不写盘', e.rebuilds.length === 0 && !e.store.ps_handMode);
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
if (fail) process.exit(1);