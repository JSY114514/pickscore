/* ===================== v0.80.0：更新记录入口 ===================== */
var PS_CHANGELOG = [
  { version: 'v0.80.0', date: '2026-12-27', current: true, items: [
    '改谱小键盘按真实钢琴重做：黑键 2+3 布局、只在 A0–C8 内、当前音自动在窗口内并新增「定位当前音」',
    '手机快速滑动渲染优化：关掉触屏毛玻璃重合成、谱面分页离屏跳过绘制与绘制层隔离',
    '新增「瀑布流改谱」视图：像瀑布流一样选音、改音、分配左右手与批量设手；倚音虚线小条可见可改',
    '简谱合手提示：左手深蓝、双手同时落键处橙色 + 淡色对齐条 + 图例（可开关）；连音弧统一为两端等高小拱；宽和弦按琶音处理并自动消除可疑跨度误报',
    '新增独立「听歌模式」：曲库直接播放、全屏播放器、循环/随机/定时、进度记忆；Android App 接入原生前台播放服务、通知栏与锁屏/耳机媒体键控制',
    '新增独立「MIDI 音色扩展」模块：88 键（A0–C8）全覆盖、加载进度、不再掉回合成音；延迟诊断/延迟优先/蓝牙耳机提示',
    'MIDI 全局常驻状态胶囊 + 按键检查（任何页面都能看连接状态与最近信号）',
    '弦乐、小提琴、大提琴等长音音色按实际时值收音，修复延音糊成一片；分享页试听改用真实钢琴采样',
    '改谱草稿自动保存/恢复、撤销栈补全；新增可疑音符体检、工程包导出/导入',
    '防卡死资源护栏（低内存拦截、超时看门狗、孤儿任务清理）；新增更新记录入口；拆出听歌/工程包/可疑体检/更新记录 4 个模块（app.js 主体拆分继续）',
    '修复听歌模式暂停后总时长显示 0、切音色误切歌、播放模式偶发不切歌；平板/手机滑动更稳；发布脚本补齐 PWA 模块与移动端版本一致性检查'
  ]},
  { version: 'v0.79.0', date: '2026-12-26', items: [
    '改谱面板和弦可逐音点选；小键盘八度跟随当前音并高亮',
    '面板可拖动，不再挡住要改的音符；「＋加音」改为琴键/ MIDI 加单音',
    '插单音优先填休止、删错音可撤销（Ctrl+Z / 悬浮撤销）；修复旧回执覆盖撤销',
    '清理旧版本安装包，释放磁盘空间'
  ]},
  { version: 'v0.78.0', date: '2026-12-26', items: [
    '简谱默认严格按五线谱双手两行；多手联弹独立入口，用户自己选择',
    '修复手机同 Wi-Fi 连不上电脑后端；远程连接 429 自动退避与提示'
  ]},
  { version: 'v0.77.0', date: '2026-12-26', items: [
    '新增 13 种音色（共 24 种，含真实钢琴与管弦/其他音色）',
    '安卓 App 原生蓝牙 BLE / USB MIDI 接入'
  ]}
];
function openChangelog(){
  var m = document.getElementById('chlogMask'), b = document.getElementById('chlogBody');
  if (!m || !b) return;
  var h = '';
  PS_CHANGELOG.forEach(function(g){
    h += '<section class="chlog-sec' + (g.current ? ' cur' : '') + '">';
    h += '<div class="chlog-hd"><b>' + g.version + '</b><span>' + g.date + '</span>' + (g.current ? '<em>当前版本</em>' : '') + '</div><ul>';
    g.items.forEach(function(it){ h += '<li>' + it + '</li>' });
    h += '</ul></section>';
  });
  b.innerHTML = h;
  m.hidden = false;
  document.documentElement.classList.add('chlog-open');
}
function closeChangelog(){
  var m = document.getElementById('chlogMask');
  if (m) m.hidden = true;
  document.documentElement.classList.remove('chlog-open');
}
(function(){
  function bind(){
    var btn = document.getElementById('btnChangelog'), m = document.getElementById('chlogMask'), x = document.getElementById('chlogClose');
    if (btn && !btn._bound){ btn._bound = 1; btn.addEventListener('click', function(e){ e.preventDefault(); openChangelog() }) }
    if (x && !x._bound){ x._bound = 1; x.addEventListener('click', function(e){ e.preventDefault(); closeChangelog() }) }
    if (m && !m._bound){
      m._bound = 1;
      m.addEventListener('click', function(e){ if (e.target === m) closeChangelog() });
      document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !m.hidden) closeChangelog() });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
  setTimeout(bind, 30);
})();
