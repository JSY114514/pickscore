# 谱刻 PICKSCORE · 历史运维档案（v0.16 之前）

> **本文档是 v0.16.0 时期的版本，正文里的量化链路（1/16 网格）、MusicXML 生成方式（music21）、前端结构（`pickscore.html` 单文件）都已过时。**
> 现状与准确描述以项目根的两份为准：`技术说明书.md`（架构/算法/API/运维）与 `研发日志.md`（逐版本「问题 → 判断 → 验证」，含证伪的死路）。
> 保留本文是为了那段时期的实测数据（F1、字节数、格位误差）和踩坑清单；正文里提到的 `bench_fast.py:124` 3 元组解包遗留已在后续版本修复。下面「版本记录」只补最近三版摘要。

声音 → 五线谱（MusicXML / ABC / MIDI）+ 专业简谱（SVG）+ 出版级印刷谱（Verovio，A4 分页）。本地跑，不上传云端。

v0.15 的主线是**把量化网格做成自适应的**：默认 1/16，遇到真正的 32 分内容自动加密到 1/32，两套网格下谱面、试听、跟播、导出全部严格对齐。加密后 CPE 巴赫 0.756 → 0.802、舒伯特《菩提树》0.768 → 0.792；顺手把三连音（8 tick）与 32 分格（3 tick）叠在一起会撑坏小节线的旧账彻底还清（CPE 34 小节 32 平、流行曲 117 小节全平），简谱也终于有了和弦符号，冷启动不再干等 20 秒。

v0.14 的主线是**准**：压测样本从 7 首扩到 15 首（拉格泰姆、32 分伴奏的艺术歌曲、无调性慢板、文艺复兴复调都进了），顺着低分曲目查出两个真 bug —— 量化层「单调强制 +1」会让密集曲子整首被拉长 14%，评测按相对首拍的网格折回秒数时丢掉首拍偏移。改完 15 首平均 F1 **0.868**（平移后 0.931），15 首里 11 首 ≥ 0.93。v0.14.1 则用一首真实的流行钢琴曲（《你离开的事实》）走全链路，抓出两个只影响谱头、但一眼就能看出不专业的错：简谱 `1=X` 从 F 往上整段低半音、在线改谱把调号抹成 C。

v0.16 的主线是**拍号**：上一版 15 首压测里拍号只对 6/15，是唯一还明显短板的一块。这版把它做到 **10/15**，F1 一分没掉（0.875 / 平移后 0.938 / 音高 0.999）。判据从「数 downbeats」换成「起音 + 1.2×低音的重音周期 + 3+3 结构 + 低音交叉验证」，推翻 4/4 需要强度 ≥0.35 且领先 ≥0.10，弱证据一律留在 4/4。顺带挖出一个更底层的错：beat_this 会把八分音符当拍（克拉拉·舒曼波兰舞曲被测成 220 BPM / 真值 120），整首时值与 BPM 全翻倍 —— 新增 `_fix_pulse` 在 BPM ≥190 时插中点加密网格、BPM 减半，这首回到 125 BPM。

## 文档

- `技术说明书.md`（项目根）：架构、算法、API、performance、运维与故障处置
- `研发日志.md`（项目根）：逐版本「问题 → 判断 → 验证」，含已证伪的死路

## 版本记录

- **v0.46.0**：手机 PWA 离线版。新增 manifest / Service Worker / 图标 / 安装按钮，GitHub Pages `/pickscore/app/` 可直接装到安卓与 iPhone 主屏幕；无后端时 MIDI 本地转谱、试听、跟弹与本机曲库（IndexedDB）可用，断网也能启动。`_v46_pwa_test.js` 25/25。
- **v0.45.0**：跟弹练习 2.0。每首曲最佳成绩（准确率 / 连击 / 遍数）存 localStorage，完成后自动结算并提示新纪录；漏音后出现「错音重练」从首个漏音处重播（只练后续音）；A–B 循环每遍单独计分、最佳保留。`_v45_practice2_test.js` 18/18。
- **v0.44.0**：跟弹练习。试听键盘新增「跟弹练习」开关，电脑键盘 / 点击 88 键跟着试听弹，`synth.keyEvs` 同源任务表 ±50 ms 完美 / ±150 ms 不错 / 漏 / 错，HUD 实时显示准确率、连击、八度，支持 `[ ]` 换八度、重来、暂停冻结评分。`_v44_practice_test.js` 14/14。
- **v0.43.0**：整体项目优化。`/api/scores` 元信息缓存（按 mtime/size 失效，实测 185 ms → 热 7 ms）、`score_save` 去重走缓存；`/api/scores/{sid}` 直接回原文件字节；`_SmartGZipMiddleware` 压缩 JSON（1.45 MB → 108 KB）且跳过 `/api/sample/*` wav；`_bump.py` 精确替换保留历史注释；首页能力边界文案更新。测试 `_test_perf_cache.py` 11/11、`_v34_search_test.js` 15/15。
- **v0.42.0**：宽和弦自动琶音（滚奏）+ 三连音跨度保护。`hands.arp_chords` 统一识别同手同刻跨度 > 手型上限（12 半音）的宽和弦：简谱左侧画竖向波浪线、ABC 加 `!arpeggio!`、MusicXML 加 `<arpeggiate/>`；`split_hands` 三连音整组归并前校验跨度，会制造超限手型则回滚（前端 `splitHands` 同步）；`6e50ff` 16 组、`ec2b21` 57 组宽和弦三端标记全覆盖，`_test_arp.py` 16/16、`_test_hand_span.py/.js` 25/25。
- **v0.41.0**：排谱大优化（连贯双手）+ 转谱任务队列。`hands.py:split_hands` 改束宽 12 beam search（手位中心移动代价：5 半音免费、超出平方罚，超 12 半音重罚；舒适跨度 8 半音平方罚，物理极限仍 12 半音 / 5 键；三连音整组同手且手动锁优先），前端 `splitHands` 逐位一致；7 首曲库同刻跨度超限 238→0、交叉 0。前端新增多文件入队、`#jobQueue` 任务列表（正在转 + 排队中）、排队项 ⋮⋮ 拖拽排序、精准取消排队项、取消运行项自动 pump 下一项。测试：`_v41_queue_test.js` 12/12、`_v24_cancel_test.js` 29/29、`_test_hand_span` 25/25、`_test_v29_hand_parity` 35/35、`_test_hand_mode` / `_test_hand_collide` 全过。
- **v0.40.1**：取消转谱即时生效。`main.py` 新增待登记取消 `_CANCEL_PENDING`、`_JOB_OWNER`/`release_job_slot` 立即归还槽位、`pg_cancel` 连带停掉排队占槽任务、可取消 `to_wav`/`download_audio`、新建 `sep_worker.py` 子进程分离、`transcribe_piano` 线程本地取消钩子与多处检查点、`api_cancel` 返回 `{ok,job,hit,slot,stopped}`；`beats.py` 加 `_MODEL_LOCK`；`web/app.js` `postCancel` 未命中补发。`_v401_cancel_fast_test.py` 26/26、`_v24_cancel_api.py` 15/15 回归全过。
- **v0.40.0**：左右手分配双手不交叉。`server/hands.py` 新增 `HAND_HOLD_CAP = 3`（手型判断按最近 3 格）、`_score` 加交叉罚（`20000 + 差×500`）与按 onset 分组前瞻罚（未来按住窗口内明确低/高音接不住每组 60000）；`web/app.js` `splitHands` 逐位镜像。7 首曲库按 3 格口径交叉 55 → 0；`_test_hand_span.js` 25/25、`_test_v29_hand_parity.js` 35/35、`_test_hand_span.py` / `_test_v29_hands.py` / `_test_hand_mode.py` / `_test_hand_collide.py` 全过。
- **v0.39.1**：分享 / 取消分享秒响应。`server/main.py` 新增 `_SHARE_PUB` 状态表与 `_share_publish_bg(blob, tok, force=False)` 后台发布，`api_score_share` 立即返回 `publicUrl / published / pending`，新增 `GET /api/scores/{sid}/share/status`；`web/app.js` `openShareModal` 支持 pending 文案、`_sharePollState` 轮询同步状态、`unshareCurrent` 按钮置灰防重入。实测 `POST share` 0.015s、再次打开 0.002s、`DELETE share` 0.033s；新增 `_v391_share_perf_test.js` 9/9。
- **v0.39.0**：简谱出版级排版。`server/jianpu.py` 重写 `_layout`（音符级分声部 + 和弦簇 + 延续簇先行，`VOICE_MAX=3`），新增 `tie_carry` 跨行/跨页延音弧、`_assign_lyrics` 歌词对齐、`_norm_marks` / `_lane_specs` / `_repeat_sign` / `_segno` / `_coda_sym` 反复·跳房子·D.S./Coda/Fine，`render_jianpu` 加 `lyrics` / `marks` 参数；`server/main.py` `PrintIn/RebuildIn` 透传并持久化，分享同步改后台线程 `_share_publish_bg` / `_share_gh_unpublish`；`web/app.js` 加 `state.lyrics/marks`、`normMarks`、`openJpPub/applyJpPub/initJpPubUI`，`web/index.html` 加 `#btnJpPub` / `#jpPubMask`，`web/style.css` 加 `.jppub-*`；新增 `_v39_jianpu_test.py`（60）、`_v39_api_test.py`（24）、`_v39_live_test.js`（21）。
- **v0.38.0**：手机排版。`web/vendor/abcjs-basic-min.js` 本地优先加载；`web/app.js` 新增 `fitAbcSvg(el)`（把 abcjs 的 transform scale 折进 width/height 并补 `viewBox`，等比缩到整宽、同时放开 abcjs 写在外框上的 inline height）；`web/index.html` viewport-fit=cover / theme-color / `.result-card`；`web/style.css` 修 `.limits` 左边距覆盖居中 + 追加 `@media(max-width:640px)` 手机规则（标签栏不换行、曲谱库紧凑、`#jpView` 720 横滑、`.pro-page` 640 横滑 + 紧凑工具条、试听键盘 / 瀑布流卡片紧凑、工具栏两列 grid、弹窗 safe-area、iOS 输入框 16px）；`server/tmp/_m1_mobile_audit.js` 390 宽体检 `over:[] small:[] exceptions:[]`。
- **v0.37.0**：公网分享页。新增 `server/gh_pages.py`（GitHub Pages 发布 / 删除 / 状态；`ensure_branch` 建 `gh-pages` 孤立分支 + 开 Pages，`publish` PUT `s/<token>/index.html`，`unpublish` 删除；令牌读 env `GITHUB_TOKEN`/`GH_TOKEN` 或 `server/.gh_token`）；`server/main.py` `api_score_share` async 锁外发布、返回 `url/publicUrl/published/publishError`，`api_rebuild` / `api_score_rename` 已分享自动重发，`_share_drop_token` / `_share_drop_sid` 同步删公网页，`GET /api/share` 带 `publicUrl`；`server/share_page.py` `_abcjs_inline()` 内嵌 `server/vendor/abcjs-basic-min.js`（abcjs 6.4.4 MIT，离线画五线谱，勿全局替换 `</`）；`web/app.js` `openShareModal` 优先公网链接、状态带生效提示，无公网回退本机 + 引导离线分享页。测试 `_v37_pages_test.py` 17/17，`_v35_live_test.js` 25/25，回归全过。
- **v0.36.0**：简谱直接点谱改音。`server/jianpu.py` `_Item.nids` + `render_jianpu` 给每个音带 `_nid`、主数字写 `data-n`（跨小节延音续段 / 休止不带，坐标不变）；`web/app.js` `jpSelect / paintJpSel / bindJpEdit / bindEditKeys / jpBarOf`（点简谱数字选中，和弦 / 同刻整列、Shift 多选，复用 `#noteEdit`；`↑↓` 半音、`Shift+↑↓` 八度、`1–6` 时值、`Delete` 删音、`Esc` 收起；播放中点=跳小节；撤销 / 重做清高亮；`applyBackendResult` 老谱缺 `data-n` 自动静默重排）；`web/style.css` `text[data-n]` / `.jp-sel`。测试 `_v36_live_test.js` 18/18，回归全过。
- **v0.35.0**：自动指法标注（`hands.assign_fingers`，1–5 指标在简谱数字上方，右手 1 拇指→5 小指 / 左手镜像，三和弦 1·3·5，按 `hand_span` 与 `split_hands`，前缀 `finger` 全链路透传落盘，前端 `#fingerChk` + `ps_finger`）；曲谱分享（`POST/DELETE /api/scores/{sid}/share` 幂等 token + `shares/index.json`、`GET /s/{token}` 只读页含简谱 / 五线谱 / WebAudio 试听、`?dl=1` 离线单文件、`GET /api/share/{token}`；前端导出组分享按钮 + 曲谱库行分享 + 已分享徽标 + 弹窗）。测试 `_v35_api_test.py` 47/47、`_v35_live_test.js` 24/24、`_v35_share_page_test.js` 10/10、`_v35_finger_collide.py` 0 碰撞。
- **v0.34.3**：大检查。全量回归 11 套单测 + 15 项真页面测试全过；修 `switchHandSpan` 提示文案（6 度内 / 7 度内 / 一个八度）、起止日期颠倒明确提示、`drawHist` 以 DOM 输入值为准、`loadHist` 失败清计数；技术说明书架构章节同步 v0.34.1 手型口径。`_v34_search_test.js` 15/15。
- **v0.34.2**：曲谱库搜索 + 日期筛选。`.hist-tools` 工具条：`#histSearch` 曲名搜索（输入即过滤、忽略大小写、空格多词 AND、× / Esc 清空）、`#histFrom` / `#histTo` 起止日期 + 快捷按钮今天 / 近 7 天 / 近 30 天 / 清空筛选、`#histCount` 计数；`histFiltered()` 与 `_histDayKey` 按 `updatedAt || createdAt` 本地日期闭区间过滤；无结果空提示；筛选在刷新 / 改名 / 删除后保持。`_v34_search_test.js` 14/14。
- **v0.34.1**：排谱手型收紧为一个八度。`hands.py` `HAND_SPAN_MAX = 12`、`HAND_SPAN_LIMIT = 12`、`HAND_MAX_KEYS = 3`；`_score` 同刻 / 按住音跨度 >12 每半音 1,000,000、键数 >3 每键 100,000。前端 `state.handSpan` 默认 12、`normHandSpan` 夹 8..12、下拉 8 / 10 / 12；旧库 `handSpan > 12` 打开自动重排。曲谱库同刻超限 280→3。
- **v0.34.0**：曲谱库改名。后端 `PATCH /api/scores/{sid}`（别名 `POST /api/scores/{sid}/rename`）`_score_rename`：标题压空白截 60 字、空名 400、404、不动 updatedAt；同步 `result.title` / `result.abc` 的 `T:` 行 / 重出 `jianpuSvg` 与 `musicxml`（失败不阻断）。前端每行「改名」按钮 + 行内 `.hr-rename` 输入框（Enter/失焦保存、Esc 取消、空名不保存），当前打开的谱改名后 `state.title` 与 `#resTitle` 同步。`_v34_rename_test.js` 12/12。
- **v0.33.3**：跟播自动翻页滚动不再和用户抢滚动条。`follow` 加 `auto / progUntil`；`wheel / touchmove / 翻页键` 无条件置 `auto=false`，`scroll` 仅在程序滚动窗口（0.95 s）外才置 false；`followPaint` 在跟播页页顶回到窗口上半部自动恢复；`proHighlight` 高亮滚屏同样加闸门。`_v33_scroll_test.js` 7/7。
- **v0.33.2**：瀑布流白键点亮垫到黑键层下面。抽出 `wfPaintBlacks`，新增透明离屏 `wf.blacks`（整排静态黑键）；`wfDraw` 点亮段改为「白键点亮+闪光 → 贴黑键层盖回 → 黑键点亮+闪光」（对齐试听键盘 `.wk z-index:1 / .bk z-index:2`），白键亮整块白键、相邻黑键完好压在上面不再像黑键亮了；下落音符在 `hitY` 被琴条吃掉。`_test_wf.js` 28/28、`_v31_wf_test.js` 29/29、`_v32_wf2_test.js` 20/20。
- **v0.33.1**：瀑布流视觉对齐试听键盘。`wfBuildStrip` 照搬 `.vkb` 配色/描边/底部圆角（`wfKeyPath`），`wfBuildLit` 同款蓝绿/蓝渐变 + `edge` 描边 + 预渲染外发光 `_pad`（先白后黑两遍绘制）；`wfNoteRect` 白键音条宽 = 白键×0.86（pad 7%）不再压黑键列，`wfBuildBg` 去黑键列通高暗条；音符贴图加 1px 描边；`wf.cLabels` 点亮键上重画 C 八度字。`_test_wf.js` 28/28、`_v31_wf_test.js` 29/29、`_v32_wf2_test.js` 20/20。
- **v0.33.0**：踏板延音重做。撤掉循环拼接（嗡嗡声来源）：合成钢琴按需生成更长自然衰减采样（`|D<n>` ≤6.5 s / 32 kHz，音量逐级下降）；`voiceEnvPlan(peak,hold,rel,real,durPlay)` 真实样本末尾前按音高阻尼收干净；`voiceLoopPlan` 只有弦乐等非真实自带循环点才循环（循环缝谐波量化对齐）。`_test_pedal.js` 42/42、`_v32_pedal_test.js` 17/17。
- **v0.32.1**：修「关了之后找不到打开的按键」。`.vkbwrap.off` 只隐藏 `.wfcv/.vkb/.vkb-tip/.vkb-legend/.vkb-range`，标题栏 + `#wfChk/#vkbChk` 常驻；`vkbSetOn(false)` 去 `.sticky`、`playNoteSequence` 吸底加 `&& vkb.on`；`_v32_wf2_test.js` 20/20。
- **v0.32.0**：瀑布流 2.0（纯前端）。画布 380 / 琴键条 64 / 速度 170 px/s；全离屏贴图渲染器（`wf.bg/wf.strip/wf.lit/wf.sprites/wf.glow/wf.topFade/wf.hitGrad`，`wfDrawSpr` 9 宫格贴图，`wfDraw` 每帧零渐变/零 shadowBlur/零 DOM 查询）；击键 0.16 s 闪光、落点柔光、顶部渐隐、琴轨/八度线对齐；`followWarmPages` 开播预热接下来 3 页（`paintPage` 分片）；`.vkbwrap.sticky` 关 `backdrop-filter`。验证：`_v32_wf2_test.js` 15/15、`_v31_wf_test.js` 29/29、旧回归全过；健康 `0.32.0`。
- **v0.31.1**：试听踏板延音自然衰减（纯前端）。循环延音（合成 `|L` 循环变体 / 真实样本按缓冲内基频 45% 处整周期循环）、踩住期指数渐弱 `0.34×→0.13×peak`、抬脚按音高收尾 `pedalReleaseOf`（0.12–0.75 s）、`mergePedalSpans` 合并 + `pedalEndAt` 换踏板 0.22 s 容错、`hold≤18 s / stop≤20 s`；纯函数 `mergePedalSpans/pedalEndAt/pedalReleaseOf/voiceLoopPlan/voiceEnvPlan`。验证：`_test_pedal.js` 43/43、`_v32_pedal_test.js` 真页面 21/21、旧回归全过；健康 `0.31.1`。
- **v0.31.0**：瀑布流试听（Synthesia 式下落音符，与试听键盘并存的两个独立功能）。纯前端：`#wfWrap/#wfCv/#wfChk`（试听键盘上方，开关 `ps_wfOn`）Canvas 2D 绘制，数据同源 `synth.keyEvs`，`wfTick` 每帧下落（150px/s，起音时刻底边落命中线）、在响音提亮 + 底部 88 键琴条点亮、独奏/推子 0 不画、暂停冻结、空闲用 `buildEvents` 画预览、`ResizeObserver` 适配尺寸。验证：`_test_wf.js` 28/28、`_v31_wf_test.js` 真页面 29/29、旧回归全过（`_v22_live` 首播进度改轮询后 35/35）；健康 `0.31.0`。
- **v0.30.1**：试听键盘改固定 88 键（A0–C8，52 白 36 黑，`.vkb-in` 内层 + `.vkb{overflow-x:auto}` 窄屏横滑，换谱不重建）+ 重复音重击脉冲（`vkbPulse(midi)` + `@keyframes vkbHit` 0.19 s 下沉提亮；`pianoTick` 记 `started[midi]` 对本帧新起音且仍亮的键脉冲，按住不放不脉冲）。验证：`_test_vkb_range.js` 30/30、`_v30_vkb_test.js` 真页面 35/35、旧回归全过；健康 `0.30.1`。
- **v0.30.0**：可视化试听键盘（虫虫钢琴式）。纯前端：`#vkbWrap/#vkb` 谱面下方钢琴键盘（音域 `vkbRangeOf` 覆盖全曲、C–C 对齐、至少 3 个八度、12–108）；`startPlayback` 用与发声同一份 `evs` 生成 `synth.keyEvs`，`followStart` rAF 每帧 `pianoTick(currentTime - t0)` 亮键 —— 右手 `hr` 薄荷绿 / 左手 `hl` 天蓝 / 同刻双色，短音至少亮 0.14 s，`handLevels()` 为 0 的手不亮（独奏/推子 0 同步），暂停随 AudioContext 冻住；`stopAudio/vkbArm` 清键；播放中 `#vkbWrap.sticky` 吸底（纯色底，不用 backdrop-filter）；点琴键 `pianoTap` 用当前音色试音；`#vkbChk` 隐藏 + `ps_vkbOn`。验证：`_test_vkb_range.js` 24/24、`_v30_vkb_test.js` 28/28；回归 `_v26_edit_test` 40/40、`_v27_test` 23/23、`_v29_features_test` 45/45、`_v24_*`、Node 全过（`_v22_live` 35/35，环境性起播超时经 A/B 旧包复现）；健康 `0.30.0`。
- **v0.29.1**：大检查修复三处 —— ① `insertNoteAfter`/`insertRestAfter` 顺延后续音时同步平移 `tb`，且当前音在 `trip`/`tupl` 连音组内时插到整组之后不劈组；② 所有延时重播（A–B 循环 130ms、整曲循环 160ms、AB 编辑/变速/换音色/真实音色/循环勾选）加 `synth.loadToken` 代次校验，间隙内按停止后不再自动重起；③ 前端 `normHandSpan` 改为 `<=0→14`、越界夹 8..24，与后端 `norm_span` 一致。测试 `_v29_features_test.js` 45/45、`_test_v29_hand_parity.js` 31/31，其余全量回归全过；曲谱库 5 条缓存重出；健康 `0.29.1`。
- **v0.26.2**：全量体检 + 和弦符号避让（仅 `server/jianpu.py`，版本号 0.26.1→0.26.2）。新增 `_text_w(s, 12.5)` 估算和弦符号宽度；`emit` 每行维护 `chord_right`，后一个和弦 `cx < chord_right+7` 右推（超右版心也只右推不回退）——修掉 542ed2 首行 `Abmaj7`+`Dm7b5`、`Emaj7`+`Cm` 叠字；曲谱库 4 条 `jianpuSvg` 重渲染写回。`_test_jp_overlap.py` 增第 5 类 `chord×chord` 检查仍 13/13。过期测试 `_test_midi_vel_jianpu.py` 按 v0.25.0 规格改写（简谱不印力度字 / notes vel 保留 / MusicXML 带 `<dynamics>` p·ff）并通过。全量体检：全部 Python / Node / 真页面（v22 35/35、v24_cancel 33/33、v24_live 16/16、v24_export 16/16、v26_edit 40/40）通过；`/api/scores` 4 条缓存全部新版无遮挡；`_audit` 无 ✗；健康 `0.26.2`。
- **v0.26.1**：简谱遮挡与延音弧修复（仅 `server/jianpu.py`，前端零改动，版本号 0.26.0→0.26.1）。`_row_gap`/`_layer_off`/`_layer_y`：和弦层距按每层八度点自适应（无点 22、上层 1 个下加点 34.2、两边带点 37.9、多点多层 40–50），`_draw_item`/`_up_extent`/`_dn_extent`/`_tie_y`/倚音/装饰音/连音记号统一走 `_layer_y`；上层数字下加点贴本层 `cy+12.5`，只有最低层绕减时线；`_acc_pad`/`_digit_x`/`_center` 变音记号盒模型（`it.x` = 含 ♭ 的盒左缘，`_place_bar`/`_beam_runs`/连音等距/倚音避让/延音弧按数字本体算），♭ 不再粘前一列；小节内与跨小节延音弧只连「单音→单音同 midi」（等高等高小拱），和弦重复列不画弧（与 ABC/五线谱一致），`carry` 只记单音行；曲谱库 4 条 `jianpuSvg` 重渲染写回。新增 `_test_jp_overlap.py`（SVG 坐标几何自检：八度点×数字 / 变音记号×数字 / 数字×数字 / 延音弧 y1==y2，4 曲谱×3 hand + 合成和弦 13/13 全过，旧版 531e44 有 1110 点压字、800 ♭ 压字、15 跳弧）。回归全过：`_test_hand_collide` 0、`_batch_collide` 0、`_batch_hand_modes` 66/66、`_test_print_pages`、`_test_hand_mode`、`_test_edit_consistency`、`_test_scores`、`_v26_edit_test.js` 40/40、`_v24_live_regress` 16/16、`_v24_export_test` 16/16；健康 `0.26.1`。
- **v0.26.0**：专业改谱面板（纯前端 `web/app.js` + `style.css` + `index.html`）。`#noteEdit` 改 372px 面板：2 个八度屏幕钢琴键（14 白 + 10 黑，百分比绝对定位，`data-m` = midi，当前音 `.on` / 同和弦音 `.ton`，`‹ 八度` `八度 ›` 翻，打开自动居中当前音）点键即精准设音高；`♭−1 ♯+1 −8ve +8ve`；时值格子 `全 二分 四分 八分 十六 三二`（`dur = round(gsub() * f)`）+ `附点`（×1.5）；和弦 chip 逐音编辑（`data-op="chip:<音符索引>"`）+ `＋加音`（+12，超 108 改 −12）+ 删单音（剩单音面板不关、再删才关）；调号下拉 `KEY_OPTS` 12 大调（value ASCII `Eb` 等、显示 `♭`；库里小调动态插 `1=Cm（当前）`）；拍号沿用；撤销 / 重做各 24 步（快照含 notes / timeSig / keyName / keyFifths，换谱清空两栈 + 关面板）；当前编辑音按音符索引 `editCur` 记（按位置记会在 +8ve 排序翻转后删错音）；改完面板不关连续调：`setPitchTo` / `setDurTo` / `addChordTone` / `deleteSelNote` → `refreshEditor()` → `rebuildSoon(msg, refreshEditor)`（`rebuildScore` 忙时直接 return，故忙则 90ms 重试；`rebuildScore(msg, silent, autoSave, done)` 新增 done 回调）。`index.html` `#editTip` 文案更新。实测：`_v26_edit_test.js` 40/40（Edge CDP 真页面：面板/琴键/点键改音/八分/附点/撤销×3/重做×3/加音/逐音♭−1/+8ve 不漂/删单音/调号 Eb→K:Eb/拍号 3/4→M:3/4/换谱清栈/0 异常）；Node 7 个全过；`_v22_live` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test.js` 33/33、`_v24_cancel_api.py` 15/15；`_audit` 0 ✗；`_test_edit_consistency` / `_test_scores` FAIL 0；`_bump.py 0.26.0`；健康 `0.26.0 / pianoReady=true / busy=false`。
- **v0.25.0**：专业简谱（对照虫虫钢琴简谱整版重排，`server/jianpu.py`，前端零改动）。`FONT` 换粗黑无衬线（Helvetica Neue / Arial / PingFang / YaHei）、数字 `font-size="20" font-weight="600"`、变音 12.5px/500；页眉居中 22px/700 标题 +「简　谱」副题 + `1=X　4/4　♩=BPM` 左右元信息行 + `谱刻 PICKSCORE`，`header_h = 100`（无标题 68），续页「（续）」；每系统只画一次小节线贯穿 `sys_top..sys_bot`（手 + 左整高）、行首左边界竖线、段首双细线、**终止线只画全曲最后一小节**；`two_rows` 大括号包 `sys_top..sys_bot`；行首 `(a+1)` 小节号；geo 改 7 元组 `(top, gap, bot, r_up, has_r, has_l, l_up)` + `lead = 8 + lead_ch + lead_tm`、系统上方两条文字道（和弦 `sys_top-7`、段落字母 / `rit.` `sys_top-23` 或 `-7`）；删 `_arc_y_at` → `_tie_y` + `_tie_path`（同高对称拱 h=clamp(6, span*0.45, 13)，跨层 |Δy|>7 改桥形 h=clamp(5, span*0.28, 10)），非列顶 tie 统一画在列顶、按 (la,lb)/lb 去重；`_beam_groups` → `_beam_runs`：第一层减时线把同小节首尾相接的 `under>=1`（含休止 0）连成通长线，二三层按拍断；力度记号不再画在简谱上；`CHORD_GAP 26→22`、`ACC_W 7.5→9`、`DASH_W 21→22`、`DOT_W 8→7`、`GAP 4.5→4`、`PAD 9→8`、`BAR_GAP 7→6`；`_up_extent` 八度点 `n*CHORD_GAP+17+6.2*(min(octu,3)-1)+2`、倚音 `n*CHORD_GAP+25`；`_dn_extent` `8+under*4.6+2` / 下加点 base `8+under*4.6+6`（无减时线 12.5）；三连音 / 五连音数字贴最高内容上方 3px。坑：`geo` 第 4 项必须存右手自身 `r_up`（写成 `max(r_up, l_up)` 会让单行右手系统的 `sys_top` 被左手大和弦顶到半空、和弦符号压页眉）。曲谱库 4 条旧缓存 `result.jianpuSvg` 用新版重渲染写回。实测：`_test_hand_collide` 三模式五项碰撞全 0、`_batch_collide` 24 样本全 0、`_batch_hand_modes` 66/66、`_test_print_pages` 各页不溢出、`_v24_cancel_api` 15/15、其余 Python 回归 FAIL 0、`_audit` 0 ✗、Node 7 个全过、`_v22_live` 35/35、`_v24_live_regress` 16/16；健康 `0.25.0 / pianoReady=true`。
- **v0.24.2**：取消转谱任务 + 取消后重拖不等待。后端 `server/main.py`：`class JobCancelled(BaseException)`（不被沿途 `except Exception` 换引擎兜底吞掉）+ 取消标记挂 `PROG[job]["cancel"]` + 新增 `POST /api/cancel?job=`（返回 `{ok, job, hit}`）、`/api/progress` 带 `cancelled`；可打断点：上传分块循环每块、`_p` 进度回调首行（各阶段边界）、`transcribe_piano` 给 `model.transcribeFrames` 套一层每段推理前查（transkun 内部按 16 s 窗口分段循环，粒度 = 一段推理，`finally` 恢复实例属性）、`transcribe_basic` / `api_from_url` 同；`JobCancelled` → HTTP **499「已取消」**；`guard_job` 的 finally 照常释放 `_JOB_SEM`。前端 `web/app.js` / `index.html` / `style.css`：`#prog` 里加「取消」按钮 `#btnCancelJob`；全局 `JOB = {seq, cur}` + `showCancelBtn` / `cancelActiveJob(msg)`（`xhr.abort()`、`AbortController.abort()`、`POST api/cancel`、1.6 s 后收起提示且计时器核对 `seq`）；`postForm` 加 `ctl` 与 `onabort`；`startPipe` 加 `pipeGen` 代数丢弃在途 `/api/progress` 响应（修「取消后旧文案又写回进度区」）；`handleFile` 开头取消旧任务（**转谱中拖新文件旧的自动取消**），409 排队改 1.2 s 步进可取消，`hadPrev` 时文案「正在停止上一份（它已跑 N 秒），本份马上开始…（点「取消」可放弃）」；抖音链接分支同样可取消；文件框 `change` 后清 `value` 让重选同一文件也生效。实测：`_v24_cancel_api.py` 15/15（真 Transkun：499、20 s 内停、日志「转谱任务被用户取消」、busy 立刻 false、新任务不 409）；`_v24_cancel_test.js` 33/33（Edge CDP 真页面：按钮出现→点取消→立刻拖新文件→转谱中拖新文件→排队中取消）；`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v22_live` 35/35；Node 7 个 / Python 10 个 FAIL 0；健康 `0.24.2 / pianoReady=true`。
- **v0.24.1**：站内导出的 MIDI 再导入变满页 32 分音符（前端 `web/app.js`，后端无逻辑改动）。① `exportMidi()` 导出前拷一份 `legatoFill(exp, gsub())` 按手补全断奏时值（与导入同一判据、不动 `state.notes`），以前直接写原始实奏时长（音频转谱的 dur 偏短，断奏占比高）→ 导出的 MIDI 拖回本站 / DAW 就是 32 分 + 休止；② 导出补写拍号 `FF 58 04 nn dd cc bb` 与调号 `FF 59 02 sf mi`（以前只有速度，3/4 与降号调 round-trip 会丢）；③ note-on 力度取 `n.vel`（缺省 96）。④ `applyBackendResult` 对后端返回的 `notes` 也过 `legatoFill`，命中（`_legFilled > 0`）就触发 `/api/rebuild` 按补全时值重排 ABC/简谱/MusicXML（打开旧断奏条目自动修复）。实测：`_v24_export_test.js` 16/16（合成断奏 3/4·Eb·120BPM 导出 → 拍号 3/4、sf=-3、tempo 500000、时值 240→480 tick；round-trip 再导入拍号/调号/BPM/时值全回、断奏 0）；`_v24_live_regress` 16/16、`_v22_live` 35/35；Node 7 个全过；`_audit` 0 ✗；健康 `0.24.1 / pianoReady=true`。
- **v0.24.0**：试听换谱竞态修复（前端 `web/app.js`，后端无改动）。① **换谱不停播**：`applyBackendResult` / `finish` / `loadDemo` 顶部统一 `stopAudio(); scoreGen++`，`handleFile` 开头 `stopAudio()`；新增全局 `scoreGen` 换谱代数，`rebuildScore` 捕获 `g0` 并在 `.then` / `.catch` 首行 `if (g0 !== scoreGen) return;`，过期重排结果整包丢弃（`editBusy` 照常复位）；`applyBackendResult` / `handleFile` 里的延迟重排轮询每轮核对代数；`openHistScore` 加 `_histOpenSeq` 序号，进入即停播，连点只认最后一次。② **真实音色被卡回合成**：`playNoteSequence` 开头固话 `tb = synth.timbre`，本次会话的 `realOff` 判定 / `loadRealFor` / `pickSample` 全用 `tb`；`timbreSel` / `realChk` change 补 `else if (synth.pending){ stopAudio(); setTimeout(playNoteSequence, 60); }`；`realOff` 改存到期时间戳（`REAL_OFF_TTL = 12000` ms），`isRealOff(timbre)` 过期失效，`probeReal` 成功 `delete realOff[timbre]`、探测超时 2600 → 4000 ms，`loadRealFor` 早退 / 整批失败同用 TTL；`loadSample` 用 `decodeAudioData(ab.slice(0), …)` 解码副本，`urlBufs` 缓存字节不再被 detach 作废。验证：新增 `_v24_live_regress.js` 16/16（A 在播中点开 B → 全停、按钮回「▶ 试听」、再播放 B 全 real；连点两谱只认最后一条；pending 途中改 strings 全 real；在途 `/api/rebuild` 晚到不覆盖新谱）；`_v24_live2.js` 四时序全 real；`_v22_live` 35/35；Node 7 个 / Python 12 个全过；健康 `0.24.0 / pianoReady=true`。
- **v0.23.0**：断奏 MIDI 时值补全 + 试听音色本地优先。① **断奏编码 MIDI**（Synthesia / 视频抓轨：按键时长固定 120 tick = 1/32 音符、1649/2523 音 `dur` < 到下一音间隔）照原样排谱是满页 32 分音符 + 32 分休止、试听全断音。新增纯函数 `legatoFill(notes, sb)`（前端 `app.js` §2，`midiToUnitNotes` 内调用）：`dur < 到下一全局起音间隔 × 0.75` 的音占比 ≥35% 且 measured ≥ 12 才触发；按 `splitHands`（与 `hands.py` 同一判据）分左右手，把每个音补到「同手下一个起音」，和弦整组同补，间隔 > 4 拍不补。那份 MIDI `dur` 直方图变 `1:13 2:277 3:302 4:1368 6:68 8:292 …`，2523 音 / 123 小节不变；简谱 14135 → 10368 px。② **新增 `GET /api/sample/{timbre}/{midi}`**：`server/cache/sf/GeneralUser.sf2`（30 MB，**不入库**）+ `tinysoundfont` 渲染 5 种音色（piano=0 / epiano=4 / strings=48 / guzheng=107 / musicbox=10）锚点样本为 32 kHz 单声道 2.0 s WAV（尾部 120 ms 淡出、归一到 0.9），缓存 `cache/sf_samples/`，7 天 `Cache-Control`；缺 SF2 / 未装 tinysoundfont → 404。**坑**：tinySoundFont 在 Windows 打不开中文路径 → 必须 `sfload(路径.read_bytes())`；`MuseScore_General.sf2` bytes 加载失败、`_Full` 输出近乎静音，只选 GeneralUser。③ 前端：`anchorUrls` 本地样本排第一；`getUrlBuf` 同 URL 只下一次（探针字节复用）；`probeReal(timbre)` 每音色只探一次（A4，2.6 s 超时，全挂标 `realOff`）；`playNoteSequence` **最多等 2 s** 后用合成音起播（`setTimeout(beginPlay, 2000)` + `.then(beginPlay, beginPlay)`）；MIDI 导入后 `setTimeout(warmReal, 900)`。实测（Edge CDP 真页面）点试听 681 ms 起播、29 锚点全走本地、0 网络失败；全部阻断时 716 ms 合成音起播并提示。新增 `_test_legato.js` 15/15、`_v23_play_diag.js`、`_v23_play_block.js`、`_v23_fill_check.js`；回归 `_v22_live` 35/35、`_test_playback` 32/32、`_test_events` 25/25、`_test_hand_ui` 19/19、`_midi_regress` 10/10、Python 12 脚本 FAIL 0；健康 `0.23.0 / pianoReady=true`。
- **v0.22.0**：试听板块优化。① 修「起播裁剪丢 `hand`」：`playNoteSequence` 裁 base 时重建事件对象没带 `hand`，`voice()` 退回 `midi >= 58` 的旧阈值，55–61 边界音与三连音组在独奏 / 推子上分错轨；抽 `prepareEvents(all, base, handMode)` 保留 `hand` + `evHand` 兜底。② 修「节拍器 seek 后从第 1 拍响 / 中途开启补响」：`beatWindow(tm, beatGrid, base, totalBeats)` 只取起播位置之后的拍。③ 试听跟随分谱（右手分谱 / 左手分谱只放那只手，按钮文案与提示同步，切换在放则从当前小节重起）。④ 新增暂停 / 继续（`AudioContext.suspend` / `resume`，不重新取音色）、`■ 停止`、可拖进度条 `#playSeek`、快捷键（空格播放/暂停、Esc 停止、←→ 上一小节/下一小节）。⑤ `playbackTimeline()` 试听与进度条共用，fallback 小节数 `floor+1` → `ceil`。新增 `_test_playback.js` 32/32；`_test_events` 25/25、`_test_hand_ui` 19/19；健康 `0.22.0 / pianoReady=true`。
- **v0.21.1**：日常维护检修 —— 修启动清理误删回归夹具。`_cleanup_old_tmp()` 原来把 `tmp` 下所有超过 `tmp_keep_days=2` 的目录一律 `rmtree`，而回归夹具目录 `midi_test` / `midi_bad` / `midi_png` / `stress` / `_uvrtest` / `abcjs_test` 也在 `tmp` 里，2 天没写入就会在下次重启被整目录删掉（`midi_bad\user_notes8.json`、`midi_test\*.mid` 都是回归依赖）。改成只清 `tempfile.mkdtemp` 残留（`^tmp[a-z0-9_]{8}$`）。顺手清掉 72 个历史泄漏空目录、16 个 Edge headless 临时目录（1.8 MB）与 4 个探针脚本。新增 `_test_tmp_cleanup.py` 19/19；全量回归 16 个脚本全过；健康 `0.21.1 / pianoReady=true`。
- **v0.21.0**：左右手分谱。把 v0.20.11 的「简谱含左手」开关升级成真正的三态分谱：`hand = both | right | left`，五线谱（ABC 单声部 `V:1 clef=treble|bass`，无 `%%score`）、简谱（`render_jianpu` 真过滤那一只手，不是把全部音挤一行 —— v0.20.11 的 `two_staff=False` 正是这个假分谱）、MusicXML（`<staves>1</staves>`、单谱号、无 `<backup>`）、打印、试听分轨、在线改谱一起切换，标题自动加「· 右手分谱 / 左手分谱」。新建 `server/hands.py` 作全站唯一左右手判据（≥62 右 / ≤54 左 / 55–61 跟上一个 / 同刻起音各自判 / 三连音整组同手），替换 `main.hand_of`、`jianpu` 内联版和前端试听 `midi>=58` 三套判据（在用户那份 1400 音里差 12 个音）。接口 `RebuildIn.hand` / `PrintIn.hand`（`leftHand` 保留兼容：`False` ≡ `right`），响应与曲谱库条目回写 `hand`；前端 `state.handMode` + `localStorage.ps_handMode`（旧 `ps_jpLeft='0'` 迁移为 `right`）+ 下拉框 `handModeSel`。顺手修两个真 bug：① `xml_gen` 小节收支对平时「拉长音符」可能盖住下一音起点（1400 音第 114 小节 24+72+6=102 tick），改成只允许 `off+nv == bar_ticks` 的收尾音拉长，三模式 91 小节全部 96 tick；② `jianpu` 单行谱 `bot` 漏算下伸（写死 `l_dn if has_l else 0.0`），左手分谱下一行行顶压到上一行下加点（①3 处）、双声部「整行无左手」的系统顶到下一副大括号（⑤39），改成按行取实际下伸后三模式五项碰撞全 0。实测（1400 音，右手 843 / 左手 557）：简谱 623,787 / 293,523 / 330,478 字节；打印 5 / 3 / 3 页；三模式五项碰撞全 0，22 个 MIDI × 3 模式 66/66 全 0；回归 `_midi_regress` 10/10、`_test_events` 25/25、`_test_tuplets2` 11/11、`_test_hand_mode` 49/49、`_test_edit_consistency`、`_test_left_api`、`_test_scores`、`_test_autosave`、`_batch_collide` 全过。
- **v0.20.11**：简谱左手开关 + 技术说明书补齐。左手低音区在简谱里只能堆下加点（1400 音里 519 个带点，最多堆 3–4 个），数字中心距已到 15 px = `DIGIT_W` 的密度极限 —— 这是简谱表达复音的固有天花板。改法是把 `render_jianpu` 早有的 `two_staff` 透成接口字段：`RebuildIn.leftHand` / `PrintIn.leftHand`（默认 `true`），前端「左右手」组加「简谱含左手」勾选，关掉只排右手、左手仍在五线谱与试听里，选择记 `localStorage` 且换歌保持。实测同一份谱 626,035 → 419,857 字节、31 → 17 行、休止 `0` 509 → 131。顺带修 `_arc_y_at` 和弦列余量 22 → 26 px（22 正好等于字身高度，只排右手时有一条弧擦着 `1` 的左上角 0.3 px）。新增 `_test_left_api.py` 7/7，两种模式五项碰撞全 0，24 样本批检全 0。技术说明书从 v0.20.6 补到 v0.20.11：新增 §3.3.3 连音判据收紧、§3.10 曲谱库、§10.1 版本摘要，§9 加 12 条回归命令清单，PDF 12 页 / 913 KB → 15 页 / 1,082 KB。
- **v0.20.10**：曲谱库加 `autoSave` 门槛，堵住批处理灌垃圾。`api_rebuild` 原来「无 `scoreId` 就自动建档」，结果 `_batch_collide.py` 跑 24 个样本、打印预览、改谱重排全都往库里塞东西，实测一次跑完整套测试库里多出 22 条 `midi_bad` / `midi_test` 的垃圾条目。改成 `RebuildIn.autoSave: bool = False`，只有前端 `handleFile` 的 MIDI 分支显式传 `autoSave: true` 才建档，改谱三处调用一律不传；音频路径走 `api_transcribe` 不受影响。清掉库里的 21 条垃圾，新增 `_test_autosave.py` 3/3 验证三种情形，`_batch_collide.py` 跑完库里 1→1 变化 0。
- **v0.20.9**：曲谱库 + 识别精度三处收紧。① **新增曲谱库**：转过的谱自动落一份到 `server/scores/`，一份谱一个 JSON（ABC / abcMap / 简谱 SVG / MusicXML / 音符 / 速度 / 调号），页面新开「曲谱库」标签页，点一条直接打开不用重解；按音频指纹去重、只留最近 40 首、写盘走 `.tmp` 再替换；改谱时带上 `scoreId` 会把库里那条一起更新。② **三连音判据太松**：`detectTriplet` 兜底容差 0.16 实际覆盖了十六分格 17%–83% 整片区域，摇摆/附点/微时序全被判成三连音、整首误切 12 格，干净的十六分被重排成 3 格/2 格交替，听感整体错位；容差收到 0.07、比例 0.15→0.22，主判据要求两组、补上十六分三连音（`division/6`）。③ **五连/七连判据两头都不对**：`tol=0.55×step` 会把 5 个十六分吞进五连音，收到 0.34 又认不出七连音（真实间隔只能落 1 或 2，与 1.714 差 0.714）；改成 `tol=0.75×step` + 组内时值差 ≤1 且 ≤`step+1.2` + **实测平均间隔不能落在整数格上**（`|obs-round(obs)|<0.25` 判为非 tuplet）。新增 `_test_tuplets2.js` 11/11。④ **非法时值让 abcjs 丢音**：`snapDur` 只修差 ≤1 格的，用户那份 1400 音里有 24 个是 10/19/26/53/78 这种，abcjs 报 `Duration not representable` 直接把音丢掉；改为一律收拢到最近合法值，24 → 0。⑤ **转录噪声被当音**：新增 `_gate_noise`，22 ms 以下一律丢、45 ms 以下且力度 <45 也丢（`config.py` 的 `noise_gate` 可调），正常断奏 60 ms 不动。⑥ 在线改谱体检正常，补 `_test_edit_consistency.py` 11/11（改音后 MusicXML 音高集合必须与 notes 一致、ABC 与简谱必须跟着变、简谱数字个数不变）。
- **v0.20.5**：简谱排版三处真错。① **和弦上下顺序整个画反**：`_layout` 按 `-z[0]` 降序排和弦，`digits[0]` 成了最高音，而 `_draw_item` 的 `cy = y - i*CHORD_GAP` 让 i=0 落在最下 —— 两下一凑，低音被画到高音头顶。实测 C4 E4 G4 修前是 `1` 最高、`5` 最低，改成升序后 `5` 在上 `1` 在下；这份 MIDI 有 425 个和弦起点、最多 5 音同时按，顺序一反满页错位。② **行距没算右手下加点**：`gap` 只按左手和弦高度撑（固定 52px 起），右手有 356 个 +1 八度点、最深到 58px（-1 层 + 3 条减时线），两行必定糊在一起；改成 `gap = 右手最深 + 左手最高 + 16`，行顶/行末也按 `_up_extent` / `_dn_extent` 实算。③ **下加点离数字太远**：`base = cy + 26` 是常数，四分音符没有减时线也往下飘 26px，看着像一行无主的散点；改成有减时线时 `8 + under*4.6 + 7`、没有时 `13`。④ 顺手修跨小节延音弧：新增 `_arc_y_at`，tie 弧按它连的**那个音**算高度，不再从和弦顶端起飞（复核 210 条 path，最长跨度 207px≈一小节，落差全 ≤26px）。
- **v0.20.4**：调性判定重写 + 1/32 网格 + MIDI 补 MusicXML。① **`detectKey` 只按 Krumhansl 轮廓打分，分不清「主音」和「哪些音在调里」**：实测一份 Eb 大调 MIDI（C 31.5% / Bb 15.8% / G 13.5% / Eb 11.8% / D 11.7% / F 8.0% / Ab 7.7%，E/A/B/C#/F# 全为 0）被推成 C 大调 —— C 得分 425.6、Eb 424.3，C 险胜。改为先比**调外音比例**（Eb 调外音 0%、C 调 35.3%），比例接近才用轮廓分兜底。② **降号调拼写**：`midiToAbc` 以前只有 `^` 没有 `_`，Eb/Ab/Bb 一律写成 `#D`/`#G`/`#A`；新增 `KEY_SIGS` 12 个调（含 F/Bb/Eb/Ab/Db）+ `BLACK_SPELL` 双拼写，同一份谱临时记号从 **584 个降到 1 个**。③ **1/32 网格**：新增 `detectFineGrid`，起音落在 1/8 拍却不在 1/4 拍时用 8 格/拍；同一份谱 4 格下总时值膨胀 19%、连音线 441 条，8 格下误差 −3.9%、连音线 259 条。④ **MIDI 没有 MusicXML**：「专业谱面」对 MIDI 永远是空的（该视图靠 Verovio 渲 MusicXML），现在 MIDI 出谱后补一次 `/api/rebuild` 让后端生成；顺手补 `state.musicxml = null`（以前不清，先转录音频再拖 MIDI 会看到上一首的专业谱）和 `state.keyFifths`（以前恒传 0，改一个音符调号就掉）。
- **v0.20.3**：鼓轨拦截。通道 10 是 GM 打击乐，那里的「音高」字节是鼓件编号（35 底鼓 / 38 军鼓 / 42 闭镲 / 49 吊镲），不是音高，排进五线谱就是一串无意义的音。`parseMidi` 现在给每个音符带上通道号，收起时整轨剔除：纯鼓 MIDI 直接拒绝并说清原因（"这是鼓轨 MIDI：N 个音符全在通道 10…"），旋律+鼓混在一起的文件只剔鼓、旋律照常出谱（实测混鼓样本 4 旋律音 + 8 击鼓 → 出 4 音，`drumsDropped=8`）。
- **v0.20.2**：MIDI 转谱专项。① **曲末悬垂音丢失**：`parseMidi` 只收「成对 noteOn/noteOff」的音，轨末没关掉的音直接丢弃 —— 真实导出工具常这样，于是整首的收尾音凭空消失；现在按轨末位置收尾。② **SMPTE 时基被当 PPQ**：`division` 高位为 1 表示帧率时基（不是每拍 tick），实测 `0xE728` 被读成 59176，整首时值全错；现在明确拒绝并提示另存为 PPQ 时基。③ **同音重击丢音**：`open[key]` 用 `ch:note` 作键，没关就重击会覆盖前一个音；改成按标准语义先把前一个关掉。④ **velocity 丢失**：`midiToUnitNotes` 只回 `start/dur/midi`，MIDI 里明明有力度却全丢，转谱出来的简谱打印、在线改谱、试听都没有力度；现在带 `vel`（0–127）。⑤ `division=0` 补除零防御。新增 `midi_bad/` 11 个恶劣样本 + `_test_bad_midi.js`。
- **v0.20.1**：换歌残留 / 缓存盲区 / 让位条件化。① `finish()` 漏清 `state.tempoMarks`，「先转录有渐慢的曲子 → 再换 MIDI」时旧曲的 `rit.` 会标到新谱第 12 小节；`loadDemo()` 漏清 `jianpuSvg`/`chords`/`tempos`/`gridTimes`/`timeSig`，点示例会显示上一首的简谱、打印会带上上一首的和弦。② `_code_stamp` 只扫 4 个文件，补进 `chords.py`、`config.py`。③ MusicXML 的 `<offset>24</offset>` 改成**本小节头真有和弦时才加**，无和弦时 `rit.` 留在小节头（语义更准）。④ `tempo_marks` 原来在 `/api/transcribe` 里被算 4 遍，改成算一次复用。⑤ 示例曲 `#mNotes` 写死 24，实际 42 音（48 位置 / 6 休止）。正结论：abcjs 会把同一音符的多个注记自动垂直堆叠，ABC 端不需要像 Verovio 那样避让。
- **v0.20.0**：速度曲线乐句级平滑 + 四端标 `rit.`/`accel.`。① `_tempo_curve` 从三点中值改成「五点中值 + (1,2,1) 加权均值」，把整句渐慢的锯齿抹成斜坡。② 新增 `beats.tempo_marks()`，判据「连续 ≥3 小节单向变化 且 总幅度 ≥6%」，返回 `[{bar, kind, pct}]`。③ 四端消费：ABC（`voice==1` 插注解）、MusicXML（`<words font-style="italic">`）、简谱（独立一层 `yy-62`）、在线改谱（`tempoMarks` 字段）。④ 踩坑：JSON 过来的 key 是字符串 `"2"`，查表用 int 永远取不到，三端都得 `int()` 归一化；直调 Python 正常、过 HTTP 才红。⑤ 负结论：这个 Verovio 构建不响应 `<words>` 的 `default-y` / `relative-y`，只能靠 `<offset>` 水平让开。
- **v0.19.0**：五连音 / 七连音全链路上谱（ABC `(5:4:5` / `(7:4:7`、MusicXML `time-modification`、简谱标 5/7），颤音门槛从「必须 5 个音」放宽到「4 个音且总跨度 ≤0.30 s」，简谱倚音加碰撞避让。
- **v0.17–v0.18**（未单独标号，按日期记在 `研发日志.md`）：试听侧补齐（三连音错位、装饰音不发声）、三连音上谱（1/12 刻度）与中央 C 被左手吞掉、MIDI 转谱轨道数读错、分离链路模型落持久目录、C 盘治理、代码体检与死代码清理。

- **v0.16.0**：拍号自动判别专项（**6/15 → 10/15**）。① **拍点八度错**：beat_this 把八分音符当拍（克拉拉·舒曼波兰舞曲 220 BPM / 真值 120），整首时值只有一半、BPM 翻倍、拍号算成 6 拍；新增 `_fix_pulse`（BPM ≥190 时插中点加密网格、BPM 减半、强拍相位对齐偶数格），这首 BPM 220 → **125**。② **判据重写**：重音向量 = 起音数 + **1.2×低音数（midi≤55）**（钢琴左手基本落小节线，只看起音数 3/4 与 4/4 常判反）；2/3/4 拍取最佳相位对比，**6/8 必须过「3+3」独立判据**（第 1、第 4 拍都带重音且高于其余四拍），否则 6 就是两个 3/4 小节的假象；推翻 4/4 要**强度 ≥0.35 且领先 ≥0.10（2 拍 0.12）**，再加**低音交叉验证**，低音不同意就回 4/4（除非起音证据 ≥0.6 且领先 ≥0.3）。③ **弱证据留 4/4**：巴赫 BWV66.6（P3 0.32 / P4 0.25）、贝多芬 op.18-4（P2 0.24 / P4 0.20）这类「谁也没赢」的曲子不再被翻成 3/4、2/4。④ **返工记录**：第一版把拍号判在加密后的网格上，插值中点没有起音 → P2 1.60 / P3 0.14，clara 被判 2/4；拍号必须在**原始拍点**上判，顺序是「判拍号 → 修脉冲 → 算 bar_units」。⑤ **回归**：平均 F1 0.875、平移后 0.938、音高 0.999、调性 13/15、**拍号 10/15**（修对肖邦 3/4、舒伯特 3/4、勋伯格回 4/4）。⑥ **仍错 5 首**：clara 3/4（起音指 4 / 低音指 3，打架时保守取 4）、乔普林与 jig 的 2/4（2/4 与 4/4 在音频上不可分）、帕莱斯特里纳 4/2（候选周期里没有 8）、贝多芬 op.18-3 2/2（小节长度相同，仅记法不同）。⑦ **3/4 谱面验收**：舒伯特 48 小节、47 小节正好 72 tick、Verovio 首屏 3 拍一小节、和弦层全落位。⑧ **流行曲不受影响**：《你离开的事实》4/4 / 125 BPM / 1649 音 / 117 小节 / MusicXML **395,040 B**（与 v0.15.0 字节数一致）/ 简谱 540,158 B / 117 小节两轨各 96 tick 全平。
- **v0.15.0**：1/32 网格（自适应）+ 三连音/小节线旧账 + 简谱和弦。① **加密判据**：「换细网格后吸附残差变小」被实测证伪（CPE 4.2→6.4 ms 反而更差，演奏微时序淹没了差异），改用纯几何量「奇数 32 分点占比」：CPE 12.5%、舒伯特 12.4%、巴赫 BWV66.6 9.7%（被残差闸门拒）、贝多芬 op.18-3 1.5%、肖邦玛祖卡 0.0%；双闸门 `音数≥120 且占比≥8%` + `加密后音数≥95%` + `八分格残差不差 15%`。三首流行曲占比均 <3%，全部保持 1/16。② **A/B 同源对照**：CPE 巴赫 0.756 → **0.802**（P .884→.949）、舒伯特《菩提树》0.768 → **0.792**。③ **三连音险些归零**：判据阈值全按 1/16 硬写，加密后等效放宽一倍，CPE 三连音 40 组 → 0 组；阈值乘 `f = subdiv/4`，格位改 `base, rem = sub//3, sub - (sub//3)*3`（1/16→1/1/2，1/32→3/3/2），修回 33 组。④ **小节收支**：三连音 8 tick 与 32 分格 3 tick 两套相位，紧跟其后的普通音被截成 5 tick（合法表里没有）→ 兜底成 3，小节少 1~2 tick。五处连修：三连音占满 8 tick 让后续音让位、让位后按 tick 重排（不重排会让「不许叠」拿错邻居，一小节多 9 tick 的反弹就是这么来的）、`decompose` 硬币表补 8（三连音八分本身合法）、同格多事件合并成和弦（旧代码先后各写一遍）、按「收尾终点」对账而不是「时值和」（中间空隙印成休止不影响收支）。结果 CPE 34 小节 32 平（余 2 处 +1/−2 tick，24 是 8 与 3 的最小公倍数，1~2 tick 找不到合法时值可拆），《你离开的事实》117 小节全平。⑤ **简谱和弦层**：`render_jianpu(..., chords=)` 在上声部上方单开一层，行首留 18 px、段落字母与力度记号各让 14 px；`/api/jianpu-print` 也接 `chords`。⑥ **冷启动预热**：startup 起 daemon 线程预读模型，启动 30 s 后 `pianoReady: true`（以前一直是 false，首次要等 15~20 s）。⑦ **尺子错**：`_strun.py` 折回秒数写死 `/4.0`，加密后舒伯特 F1 显示 0.039，改成 `/gridSubdiv` 回到 0.801；同时逐个排查整条链路的隐藏 1/16 假设（前端 `makeTimeMap` / MIDI ppq / 踏板格位 / 时长、ABC `L:1/32`、简谱 `beat=sub`、MusicXML `U = TPQ//sub`）。⑧ **15 首回归**：平均 F1 **0.875**（↑0.007）、平移后 **0.938**（↑0.007）、音高 **0.999**、调性 13/15、拍号 6/15。⑨ **真实曲**：《你离开的事实》1649 音 / 117 小节 / Gm / 125 BPM / 踏板 95 / 倚音 37 / 和弦 107 段 / `gridSubdiv=4` / MusicXML 395 KB / 简谱 543 KB / Verovio 7 页。⑩ **已知短板**：拍号 6/15（重音周期与 chroma 判据均被证伪）；CPE 与舒伯特召回 0.69（32 分密集 + 重踏板，要动识别层不是量化层）。
- **v0.14.1**：真实流行曲验收 + 两个谱头 bug。① **简谱 `1=X` 偏低半音**（`jianpu.py`）：名字表写成 13 个音名（`E` 两次）去索引 12 个半音，凡从 `F` 往上全错一格 —— Gm 印成 `1=A`（应 `1=♭B`）、F#m 印成 `1=G#`；换成降号表/升号表两张 12 音表 + `_key_letter()` 按调名与升降号习惯择一，自检 20 条全过。② **在线改谱调号丢失**（`/api/rebuild`）：`keyFifths` 默认 `0`，只给 `keyName` 的调用方会写出 `<fifths>0</fifths>`，调号凭空消失、省掉的升降号全变临时记号；默认改 `None`，缺失时 `fifths_of()` 从 24 调表反查（`Gm→-2`、`Ebm→-6`），冒烟 MusicXML / 简谱 / ABC 三者一致。③ **曲名可传**：`/api/transcribe` 新增可选 `title`（优先于文件名），并纳入缓存键，避免换名命中旧谱头。④ **真实曲数据**：《你离开的事实》1649 音 / 117 小节 / Gm / 4/4 / 125 BPM / 223.7 s、踏板 95、倚音 37、左右手 33%/47%、中间声部 21%，MusicXML 387 KB、Verovio 7 页；连跑三次逐项一致。⑤ **否决的自查法**：用 `librosa` 起音包络核「谱面音处有无弹奏」在带踏板的钢琴录音上失效（包络是稀疏尖峰，中位数 0，随机点反而更高），没有真值不硬造指标。
- **v0.14.0**：压测扩样 + 两个真 bug。① **量化累积拉伸**（`beats.py`）：簇→格收尾原来是 `units[k] <= units[k-1]` 就 `+1`，一秒 13 个起音的曲子里大量簇落在同一格，+1 会一级级累积 —— CPE 巴赫整首被拉长 14%、末音 583 格超过网格总量 547 格；改成只压倒退（相等就同格）。CPE 巴赫平移后 F1 **0.126 → 0.739**、拉格泰姆 0.933 → 0.939。② **评测口径**：响应新增 `gridStart`（第一拍绝对秒数），`gridTimes` 是相对首拍的，评测折回秒数必须加它，否则整首偏一格（贝多芬 op.18-4 **0.306 → 0.938**、巴赫 bwv66.6 0.200 → 0.950、韦伯恩 0.000 → 0.945）。③ **在线改谱保留三连音**：`/api/rebuild` 重建 note 时只透传 `orn`/`gr`，`trip`/`tb`/`tpos` 丢失 = 改一个无关的音就把整首三连音抹平；现在原样带回，验收 XML 161,293 B、`tuplet` 起止各 6 对、`time-mod` 32 处、ABC `(3:2:2` 5 处。④ **压测 15 首**：新增 joplin 拉格泰姆 / 巴赫 bwv10 众赞歌 / 贝多芬 op.18-4 / 蒙特威尔第牧歌 / 舒伯特《菩提树》/ 克拉拉·舒曼波兰舞曲 / 韦伯恩无调性慢板 / CPE 巴赫；平均 F1 **0.868**、平移后 **0.931**、音高 **0.999**、调性 **13/15**、拍号 **6/15**。⑤ **否决三案**：闸门融合（只补 5–8 音、F1 −0.007，漏掉的那 5% basic-pitch 也没有）、chroma 和声变化判拍号（14 组只对 4 组）、拍点吸到起音再量化（舒伯特 +0.073 / CPE 巴赫 −0.056，方向不一致）。⑥ **误差归因**：2476 个真值音里时间偏出容差只占 **2.3%**，12.3% 是模型漏音/音高错 —— 量化层已近极限；32 分密度曲子受 1/16 网格限制（上限约 0.74），要再进一步得做 `subdiv=8` 自适应细分，留待 v1.0 后。
- **v0.13.1**：三连音上谱 + 缓存指纹。① **判据重写**（`beats.py`）：旧判据「这一拍恰好 3 簇」在真实钢琴上永不成立（拍头必有低音/和弦）；改为按拍 3–5 簇内层三重枚举，主力闸门是「两段间隔都接近 1/3 拍（±0.35 格）」+「三音必须落在同一拍内」，另加音区闸门（±12 半音，防伴奏低音被吃进三连音截成 8 tick）。② **格式层**：MusicXML 走 `key = tb×6 + tpos×8`、`end = key+8`，发 `<tuplet start/stop bracket="yes">` 与 `time-modification 3/2`；ABC 出 `(3:2:2` + 三音各写 `"2"`；简谱把三连音规整成连着三格（中间不再夹「0」）、一条减时线、上方斜体「3」。③ **缓存键加 `CODE_STAMP`**（四个源文件的 mtime+size 指纹）：以前改完算法不改版本号就会回放旧缓存（本轮实测踩到——改完仍返回 `trip 0`）。④ **验收**（理想拍点，摘掉识别层误差）：判据 16/16 组；MusicXML 每小节两声部各 **96/96 tick**，tuplet 起止 **16/16 配对**；Verovio timemap **末条 qstamp = 32**（8 小节×4，不漂）、SVG 有 tuplet 类；abcjs 折算两声部各 **8.0000 全音符**；简谱三音等距无「0」夹心。⑤ **回归**：七首压测平均 F1 **0.732**（上一版 0.734）、平移后 **0.957**、音高 **0.999**、调性 6/7、拍号 2/7，逐项持平；真实曲 `colelams.mp3` 与 v0.12.1 一致（`trip` 0 处，这首本身没有三连音）。⑥ **已知未修**：拍长折半后沿用折半前的 meter（真值 4/4 的样本被判 3/4），下一步按新拍长重新投票。
- **v0.12.1**：压测 + 拍长折半。① **压力测试**：从 music21 语料库挑 7 首（巴赫众赞歌 / 贝多芬 op.18-3 / 肖邦玛祖卡 / 莫扎特奏鸣曲 / 爱尔兰 jig / 帕莱斯特里纳 / 勋伯格）合成 44.1 kHz wav + 逐音真值，50→60 ms 容差贪心匹配打分：平均 F1 **0.734**、允许曲首弱起整体平移后 **0.958**、音高 **0.999**、调性 **6/7**、拍号 **2/7**。② **拍长折半**：候选挑选加「2× 且分数接近时取拍点更密的那套」（粗拍点永远能解释细拍点的音，反之不行），`_quantize_once` 再累计吸附残差兜底（残差腰斩才翻倍，仅限 ≤115 BPM），肖邦玛祖卡 **F1 0.257 → 0.972**、BPM 94 → 187。③ **三连音结论订正**：实验证明 `<time-modification>` 生效、timemap 的 qstamp 精确（三连八分一小节 qstamp=4），真正的限制是「按 `<type>` 计时、忽略 `<duration>`」+ 我们网格只有 1/16 拍，装不下 1/3；要上三连音得先把网格提到 1/12，留下版。④ **拍号手改**：改谱面板加 2/4·3/4·4/4·6/8 一键重排（后端 `RebuildIn.timeSig` 本来就有）；重音周期投票实测不可靠（勋伯格 4/4 被投成 3 倍周期），故不采用。⑤ **分段耗时打点** `[T]`：18 s 短曲整链 150 s，其中 Transkun 98 s、refine_onset 27 s（含 numba JIT）、music21 判调约 13 s —— 冷启动是主要开销。真实曲重跑 852 音 / 133 小节 / A 大调 / 148 BPM / 踏板 97 / 倚音 38，与 v0.11.1 一致。
- **v0.11.1**：简谱遮挡。① 力度记号改成几何判定：每个音算 `_up_extent`（高八度点从和弦顶端往上数）/`_dn_extent`（下加点、减时线），力度取横向覆盖范围内所有音的最大上伸/下深，上声部往上让、下声部一律放到下声部下方（两行之间那块地归上声部的低八度点，实测原来差 1 px 就压上）；② 段落字母 A/B 改为放在力度记号上方 15 px；③ 延音弧 `_arc_y()` 从和弦顶端（含高八度点）起 22 px，原来对最上面的音是 `yy-22`，正好横穿它上面那个音；④ 八度点离字头 17 → 19 px。验收用几何检查器（SVG 包围盒按字号分类求交，只报跨类重叠 >0.8 px）：分页版 102 对 → **0**，屏幕长页 **0**，出界 0，力度记号仍是 80 个。
- **v0.11.0**：四件用户实听反馈。① 跟播位置对不上（时快时慢）：根因是 MusicXML 时间轴本身错的 —— music21 把同声部同时发声的音写成串行（无 `<chord/>`、无 `<backup>`），133 节里 12 节超长（第 4 节 16 拍），全曲谱面 723 拍 vs 真实 532 拍；新增 `xml_gen.py` 直接按格自建 MusicXML：每小节严格等于 bar_len、跨小节拆延音线、同起点成和弦、两轨之间一律 `<backup>`、空隙写休止符而非 `<forward>`；② 换算：`proCalibrate()` 从 `renderToTimemap()` 末条取真实 ms/拍（实测 500.000，旧代码按 60000/148 假设，差 23%），再经 `gridTimes` 折回演奏秒；③ 卡顿：6 页 SVG 与逐音时刻后台预排，播放中翻页只换 innerHTML，高亮改查表并去抖；④ 音色：`pedals`（97 条秒区间）此前完全未用，现折到播放时间轴做延音（覆盖 90.3%，首点误差 ≤0.028 s），混响从 2.2 s/0.10 改成 3.2 s/0.18。**关键教训**：这个 Verovio WASM 构建按 `<type>+<dot/>` 算时长，忽略 `<duration>` 与 `<time-modification>`，所以只能写「type 能精确表达」的时值，三连音按 1/1/2 似写；踏板记号要按十六分格对齐，否则会把空隙切碎导致一 tick 一 tick 地漂。
- **v0.10.0**：往第一梯队靠的三件事。① 出版级排版：Python 版 Verovio wheel 在 Windows 上没有字体二进制（setResourcePath 恒 False，补 Bravura/Leipzig/Tinos 五轮全无效），官方也无 Windows 二进制，MuseScore/LilyPond 未装且无管理员 —— 改走浏览器端 web/vendor/verovio-toolkit-wasm.js（7.4 MB 单文件，wasm 内嵌），新增「专业谱面」视图：A4 分页、真符杠、大括号连谱、系统左侧小节号、Ped./*、力度与圆滑线，可缩放、翻页、整篇 A4 打印；② 圆滑线：判据「同一只手 + 相邻起点 ≤6 格 + 音高跨度 ≤5 半音 + 链长 3–8 + 不跨多小节线 + 和弦不参与」，ABC 出 ( )（61 对），MusicXML 出 <slur>；关键教训是 **MusicXML 的 <note> 书写顺序不等于时值顺序**，按「第几次出现」配对会错 15 对，最终改成在该文件自身序列上算；③ 逐音符高亮 + 左右手音量：`getElementsAtTime` 取当前音符、`getTimeForElement` 反查跳转；左右手各接一路增益（HAND_SPLIT=58），拖滑块时正在响的音即刻变化，另有「只右 / 只左」；④ 顺手修 POST /api/rebuild 不重出 MusicXML 的 bug，速度记号从 Verovio 的方块改成 ♩ = 148 文字。
- **v0.9.0**：跟谱试听 + 1.00× 真原速。① 时间轴：`makeTimeMap` 原来按「逐小节实测 BPM」累加，133 个小节的抹平误差会累积（真实曲算出 216.6 s，网格真值 217.0 s，常量 BPM 215.4 s）；现在 `beats.quantize` 多返回 `grid`（每个十六分格的拍点真实秒数），payload 增 `gridTimes`（551 点，相对首点）与 `gridSubdiv:4`，前端按相邻拍点分段线性插值再除倍速，1.00× 谱面终点 **217.0 s**（音频 223.8 s，尾部约 7 s 静音）、1.50× 144.7 s；② 跟播：往每张页面 SVG 插 `<g class="ps-follow">`，坐标用谱面用户单位，缩放/翻页/改谱重排都不用重算；小节横坐标取 `el_type==='bar'` 的 `abselem.x`（行首小节线 abcjs 不发射，用该行最左非 bar 元素补边，每页稳定 4 段），纵坐标从 `g.abcjs-staff path` 的 `d` 里取 y 的 min/max（`abselem.top/bottom` 是音级偏移不是像素），实测 rect `y=104.74 h=126.7` 正好盖住两行大谱表；③ 配色用带 alpha 的十六进制内联属性（`rgba()` 在 sharp/librsvg 与打印里不渲染）；④ 交互：播放中点谱=跳该小节（`seekPlaybackBar`）、停止时点谱=改该音，换速度/换音色按小节接着放（按秒会在新倍速下跳偏），`#playPos` 显示「第 N/133 小节 · 0:42 / 3:37」；⑤ 顺手补 `API_BASE` 缺失后的回归与 `node --check`、函数重名检查。**遗留**：`bench_fast.py:124` 仍是 3 元组解包，单独跑会崩（不影响服务）。
- **v0.8.0**：钢琴大谱表 + 在线改谱。① 双声部：`%%score {1 2}` + 高/低音谱号，按 `hand_of()` 分左右手（≥62 右、≤54 左、55–61 跟随上一只手），两轨各自单声部化、借格给倚音、补休止，133 小节两轨格数错 0；② 力度：每小节平均 velocity 落六档 `pp…ff`，只在变档的小节头标，统一写在低音谱表下方一行；③ 踏板：abcjs 6.4.4 的 `!ped!`/`!pedal!` **不渲染**（实测与无记号渲染长度一致），改用 `"_Ped."` 文本注解，每个踩下都标、松开只在空满整小节时标 `*`（97 + 1）；④ 装饰音上谱：MusicXML 注入 `<ornaments>`（trill-mark / mordent / inverted-mordent / turn），简谱在数字上方画 `tr ∿ ∼ ∽`；⑤ 在线改谱：`POST /api/rebuild` 收 notes+bpm+调性+拍号+踏板重排整谱（几十毫秒），前端点谱面音符弹浮层改 `♭/♯/八度/时值/删除/撤销`，靠后端 `trace=True` 输出的 `abcMap` 定位（覆盖 852/852）；⑥ 顺手修了 `API_BASE` 从未定义导致改谱与「打印简谱」都抛 `ReferenceError` 的老 bug。**未做：圆滑线自动标注**——量化后单声部化让相邻音几乎全连，自动画弧满篇都是、比不画更难读，专业做法是人工标。
- **v0.7.1**：调性补全 + 装饰音四类。① 调性：以前 `SHARP_KEYS` 只有 7 个升号调，F / Bb / Eb / Ab / Db 一律落回 C 大调（谱头错、降号音写成升号、MusicXML 的 `<fifths>` 连符号都丢），现在 24 个调枚举成 `MAJOR_KEYS` / `MINOR_KEYS`，`sig_letters()` 推调号字母，`midi_to_abc(flat=)` 走降号拼法，调号内的异名音（F# 的 E#、Ebm 的 Cb）回写本位字母；24 调自检全通过。② 装饰音：从只有倚音扩到**颤音 / 上波音 / 下波音 / 回音**四类，判据看真实秒数与音高序列（颤音 ≥5 个交替音、间隔 ≤0.13 s；波音三音 ≤0.35 s；回音四音 ≤0.50 s），识别到就合成一个主音并标 `!trill!` / `!uppermordent!` / `!mordent!` / `!turn!`，payload 给 `ornCount`。真实曲重转：852 音符 / A 大调 / 倚音 38 / 上波音 1 / 133 小节全对齐。
- **v0.7.0**：补上三件真缺的。① 倚音：单音簇、真实时值 ≤0.10 s、紧贴下一个起音（≤0.13 s）判为装饰音，不占十六分格，时值从上一个音里借（小节总格数不变），五线谱写 `{g}` 前缀，试听听得到那一下；② 自由速度：拍点本身记着演奏的伸缩，逐小节换算成 BPM（三点中值平滑、与全局差 <2% 归位）输出 `tempos`，前端 `makeTimeMap` 按曲线排时间轴，试听不再整首一个死速度（这首实测 128.4–159.0 BPM，跨 30.6）；③ 抖音链接：`/api/from-url` 本来就能跑，坏在进度区藏在上传面板里、文案还写着"需要服务端"，现在进度提到卡片级、按钮接上轮询、四步说明改成真实状态。这首重转：852 音符 / 40 处倚音 / 133 小节格数 100% 对齐（2128/2128）。
- **v0.6.0**：前后端彻底分开。前端从 `pickscore.html` 单文件拆成 `web/index.html` + `web/style.css` + `web/app.js`，后端只托管 `web/` 目录（以前把整个项目目录当静态站挂出去，`server/main.py`、`cache/`、`.venv` 全能在 8000 端口翻到，`/server/main.py` 现在 404）。老地址 `/pickscore.html` 307 跳到 `/`。排版上修了两个真实缺陷：`.chip` 在样式表里定义了两次，上传区三个格式标签被工具栏的按钮样式覆盖成大方块（改名 `.fmt`）；「它做不到的事」第一张卡少一个 `</div>`，后三张卡被嵌套进去。另外结果区 12 个按钮拆成「试听 / 导出」两组，引擎三参数改成三列对齐的卡片，结果元信息改成胶囊条。
- **v0.5.3**：谱面按制谱规矩排。三处实质改动：① 拍号改成众数投票（强拍漏一个不再把整首带偏），6 拍候选再看半小节次级重音区分 6/8 与 3/4，重音法补上相位搜索（弱起不再整首错位）；② 五线谱以前写死 `M:4/4`、所有音用空格隔开 —— 3/4 小节线全错位、符杠一根都没有、复调长音把一小节撑到 26 格，现在 `M:` 跟真实拍号、单声部化保证每小节满格、符杠按拍分组、跨小节长音拆两段用 `-` 连成延音线、每行 4 小节；③ 简谱加小节线前呼吸位（7 px）、跨小节延音弧（134 处）、按织体密度自动切段并标 A–H 段落字母与双小节线。
- **v0.5.2**：修「生成出来的谱子对不上原曲」。根因是拍点跟踪在漏拍多的演奏上给出了稀疏拍点（某首 225 秒的曲子最大空档 7.3 秒），量化把整首压成 68% 时长、165 秒后音符全丢。现在同时跑 `beat_this` 和 `librosa` 两套拍点，用「起音落到十六分网格的平均毫秒偏差 + 尾巴未覆盖惩罚」择优（月光三 18 ms 选 beat_this、用户这首 33 ms 选 librosa、短片 16 ms 选 beat_this），`_repair` 再补掉突兀空档；量化后加压缩保护：谱面终点不足音频 85% 就回退按真实时间量化。这首曲子从 59 BPM / 152 秒谱面 / 对不上 → 148 BPM / 214 秒（覆盖 95%）/ 891 音符，音级吻合 0.391 vs 错位基线 0.296。
- **v0.5.1**：修「拖文件进去没反应」——根因是进度区 `.progress` 一直是 `display:none`，`handleFile` 走后台分支时没有一次 `setProgress()` 把它点亮，于是要么什么都不显示、要么 409（后端还在跑上一份）被静默吞掉。现在 `drawPipe()` 自己负责点亮进度区并滚到视野内；拖拽改成整页接收（拖偏了不会再让浏览器直接打开文件）；加后缀白名单，拖错格式给一句话；409 自动重试 3 次（5/10/15 秒）且重试期间暂停轮询、不再被「接收文件…」盖掉；错误提示留 6 秒。后端加任务看门狗：`_JOB_START` 记录占用时刻，超 40 分钟判定僵尸并接管，`/api/health` 新增 `busy`/`busySec`。
- **v0.5.0**：转谱过程可视化 + 速度可预期 —— 后端加 `GET /api/progress?job=`，`transcribe()` 全链路埋点（解码 → 识别 → 起音 → 拍点 → 量化 → 定调 → 排版），前端顶部出「流水线灯带」，边跑边点亮；顺带修掉一个真 bug：`api_transcribe` 是 `async def` 却在事件循环里跑阻塞推理，转谱期间整个服务被堵死，轮询根本回不来 —— 现在重活全部 `run_in_threadpool`，服务全程可响应。附带「已用 / 预计还需」时间显示，识别倍率按每次实测自动校准（`localStorage.ps_rate`），下次开跑更准。上传改用 XHR 拿真实上传进度。
- **v0.4.8**：试听改真实采样音源 —— 钢琴用 Salamander Grand Piano（逐键实录，每 3 个半音一个样本 + playbackRate 变调），电钢/弦乐/古筝/八音盒用 MIDI.js GM 音色库；取不到自动退回合成；带预热、进度提示和「真实音色」开关（仅前端，后端仍 0.4.7）。
- **v0.4.7**：试听引擎重写（预合成采样 + 三连音精确摆位 + 力度 + 五线谱分页），简谱排版按拍分组、分行用 DP。详见「精度审计.md」第十四节。
- **v0.4.6**：时值截断改为「同音高再击 + 小节线」，长音不再被上方跑动切碎（≥四分音符占比 1.2%→4.2%），时值吻合率 83.6%；三连音判据定稿（并簇 + 每拍恰三簇 + 0/1.33/2.67 模板 + 拍长可信度 + 成段/统计闸门），月光三与两首 MAESTRO 实录 0 误标；简谱侧同一组三连音强制归同一只手。
- **v0.4.5**：三连音检测与简谱标注（`trip`/`tpos` + 上方小「3」），带整曲统计闸门（候选 <3 组不标），月光三 0 误标；`/api/health` 的 `benchmark.onsetF1` 更新为三首 MAESTRO 均值 0.9912。
- **v0.4.4**：补 MAESTRO 两首验证集（三首平均起音 F1 0.9912）；音尾缩放实测为负收益，`sustain_k` 改回 1.0。
## 一、启动与停止

双击 `D:\拾谱\server\启动.bat`（桌面快捷方式「谱刻（本地）」）：

1. 起本地服务 `http://127.0.0.1:8000`
2. 4 秒后自动打开 `http://127.0.0.1:8000/`（老地址 `/pickscore.html` 307 跳过去）
3. 关掉黑窗口 = 停止服务

健康检查：<http://127.0.0.1:8000/api/health>，回显版本、引擎、分离能力、`beatTracker`、`quantizer`、当前参数。

## 二、实测精度（可复现，别信嘴）

真值：`tmp/moonlight3_ref.mid`（piano-midi.de 的月光三，6538 音）+ 与之同源的 `tmp/moonlight3.wav`（413.9 s）。
**只有这两个文件是同源**，`moonlight3_orig.wav` 是另一个演奏版本，拿它当真值会得到 F1≈0.15 的假象。

| 项目 | 结果 |
|---|---|
| 整曲声学 F1（±80 ms，音高+起音） | **0.9875**（P 0.9903 / R 0.9847） |
| 整曲音符数 | 6501 / 真值 6538（99.4%） |
| 量化后格位中位误差 | **8.1 ms** |
| 格位命中（±1 个十六分） | 100%，99 分位 0.48 格 |
| 拍号 / 速度自动判定 | 4/4 / 166.7 BPM（真值 4/4） |
| 调性 | C# 小调（简谱写 `1=E`） |
| 60 秒片段 clean / phone | F1 0.9843 / 0.9833（合成劣化几乎不掉点） |
| 整曲端到端耗时（i5-10210U） | 303 s，其中转录 217 s、节拍 29 s |

评测台：

```
cd /d D:\拾谱\server
.venv\Scripts\python.exe bench_fast.py clean       :: 60 秒片段，最准
.venv\Scripts\python.exe bench_fast.py phone       :: 手机录音劣化
.venv\Scripts\python.exe bench_fast.py reverb 60 60
.venv\Scripts\python.exe bench_fast.py lofi  60 60
```

结果写 `tmp/bf/last.json`（P/R/F1/F1_quant/格位误差）。改任何量化或后处理代码，先跑它。

## 三、能力边界（别抱错期待）

| 想要 | 现状 | 说明 |
|---|---|---|
| 独奏钢琴 → 双谱表 + 踏板 + 力度 | **可用，准确度高** | 见上表 |
| 任意歌曲 → 完整曲谱 | **需先分离钢琴轨** | 鼓、贝斯、人声会被记成错音 |
| 任意歌曲 → 自动分离钢琴 | **可用但慢** | demucs 6-stem，本机约 8× 时长（4 分钟歌约 32 分钟） |
| 去人声（伴奏） | 可用，约 4.4× 时长 | audio-separator + UVR-MDX-NET-Inst_HQ_3 |
| 简谱 | 可用，SVG 单文件 | 见第六节 |
| 时长上限 | **已取消** | `max_seconds = 0` |

引擎（前端「引擎」/ API `engine`）：`piano`（Transkun v2，复调最强）、`basic`（basic-pitch 兜底）、`auto`（密度 < 0.25 音/秒判为"不像钢琴"自动退 basic）。

分离（前端「人声分离」/ API `separate`）：`none` 直转、`vocals` 去人声、`piano` 6-stem 抽钢琴轨、`auto`（≤90 s 用 piano）。

## 四、v0.4 的量化链路（`beats.py`）

1. `track()`：`beat_this` 出拍点与强拍 → BPM、拍号（强拍间拍数的众数，只接受 2/3/4/6）。
2. `quantize(raw, info, subdiv=4)`：每个起音吸附到 `j*4 + round(f*4 − φ)`，**φ 是逐拍局部相位**（±2 拍池化取中位）。
3. 首个强拍对齐到小节线；时值按局部拍长换算，并截断到下一个起音之前。
4. 权重只读本地 `models/torch/beat_this-final0.ckpt`，缺文件**不联网**（否则 `File2Beats` 会卡几分钟）。

**关键经验**：beat_this 的拍点比真实起音早约 40 ms（≈0.6 个十六分），不做相位校正整首会偏半格。这条是量到 8.1 ms 误差的前提。

拍号推不出来时退回 `quantize_sections()`（起音间隔估速 + 8 秒分块重锚）。

## 五、参数：`config.py`

优先级：`DEFAULTS` < `server/settings.json` < 环境变量 `PICKSCOPE_*`。

| 键 | 默认 | 说明 |
|---|---|---|
| `max_seconds` | 0 | 0 = 不限时长 |
| `seg_size` / `seg_hop` | 16 / 12 | Transkun 分段窗口/步长（秒）；hop 改小更准更慢 |
| `use_beat_tracker` | true | 拍网格量化；关掉退回起音间隔估速 |
| `separator` | auto | 分离策略 |
| `demucs_model` | htdemucs_6s | 钢琴分离（6 轨） |
| `demucs_shifts` | 1 | 2 更稳，慢一倍 |
| `jianpu_width` | 1120 | 简谱画布宽（px） |
| `max_upload_mb` | 300 | 单次上传上限 |
| `max_url_download_mb` | 200 | 链接下载上限 |
| `allow_private_hosts` | false | 允许链接指向内网/本机（防 SSRF，默认拦） |
| `single_job` | true | 同时只跑一个重任务（8 GB 内存，并行会换页） |
| `cors_origins` | `*` | 允许网页跨域调本机后端 |
| `tmp_keep_days` | 2 | 启动时清理 tmp 里超期残留 |
| `keep_tmp` | false | true = 保留中间文件排错 |

日志：`server/logs/pickscore.log`，2 MB × 3 轮转，每个任务一行（时长/引擎/音符数/拍号/调性/耗时）。

## 六、简谱渲染器 `jianpu.py`

纯 Python 生成 SVG，无三方依赖，前端内联显示，也能另存打印。

- **调号**：小调按关系大调记（C# 小调 → `1=E`），避免满屏升降号。
- **音级表**：`1 #1 2 b3 3 4 #4 5 b6 6 b7 7`。
- **时值**：减时线、附点、增时线；同拍短音连成一条减时线。
- **休止符**：`0`，含整小节休止与行尾补空。
- **延音**：跨小节自动切断 + 段间延音弧 + 行内接力。
- **力度**：p / mp / mf / f，只在变化处标；记号位置会自动避让首音和弦的变音记号与高八度点。
- **版式**：按小节内容密度算最小宽 → 贪心装行 → 缩放 1.0–1.65 → 行内按时间比例落字 → 最小间距压制 → 越界整体左移。小节号在左边距，八度点在 `cy-17`。
- **速度**：写「速度 162」不用 `♩=`（多数系统字体缺字形）。

整曲实测：1120 × 28858 画布、9553 个文本元素、**越界 0**、同行间距过窄 1 处（两个休止符 8.1 px，可接受）。

### 6.1 A4 分页（v0.4.1）

`render_jianpu(..., page_height=0)`：传 0 出单张长图（前端内联显示用），传正数返回 **SVG 列表**，每个元素一页。

- 分页判据 `acc + 行高 > page_height - 26`，不切断行。
- 续页顶部留 48 px（`cont_top`）并标「标题（续）」；末页右下角落页码 `i / n`。
- A4 竖版换算：版心 190 mm 宽 → 画布 1120 px；277 mm 高 → `page_height ≈ 1630`。

整曲实测：**20 页、逐页 0 越界**（y ≤ 1644、x ≤ 1120），接口响应 1.82 MB / 0.28 秒。

已知取舍：不含歌词、反复/跳房子、圆滑线；需要这些走 MusicXML 那条路。

## 七、五线谱（MusicXML）

`pretty_midi → music21 → 后处理`：大谱表 `<staves>2</staves>` + 双层谱号 + 逐音 `<staff>`（≥62 右手 / ≤54 左手 / 55–61 跟随）+ 调号 `<fifths>` + 踏板方向（按小节对齐，`upb` 随拍号变）+ 力度（小节均值的 p/mp/mf/f，只在变化处插）+ 速度去重。

整曲实测：271 小节、232 个 tie、76 个力度记号，music21 回读正常。

## 八、接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 版本、引擎、分离、`beatTracker`、`quantizer`、`jianpuPrint`、`maxSeconds` |
| POST | `/api/transcribe` | multipart：`file`、`engine`、`separate`；超上限 413，忙 409 |
| POST | `/api/from-url` | JSON：`url`、`engine`、`separate`；只收 http/https，内网地址拦 |
| POST | `/api/jianpu-print` | JSON：`notes`、`bpm`、`keyName`、`timeSig{beats,unit}`、`title`、`width` → A4 分页简谱 HTML（自动弹打印） |
| POST | `/api/rebuild` | JSON：`notes`、`bpm`、`keyName`、`keyFifths`、`timeSig`、`title`、`pedals`、`musicxml`、`scoreId` → 重排后的 `abc`、`abcMap`、`jianpuSvg`（可选 `musicxml`）、`scoreId`；供前端点谱改音实时刷新。不给 `scoreId` 时会自动建一条曲谱库记录 |
| GET | `/api/scores` | 曲谱库列表：`{ok, items:[{id,title,noteCount,audioSec,bpm,keyName,timeSig,sizeKB,createdAt,updatedAt}], keep}` |
| GET | `/api/scores/{id}` | 取一份完整曲谱（含 `result.notes / abc / jianpuSvg / musicxml`） |
| DELETE | `/api/scores/{id}` | 删一份；id 只接受 `[0-9A-Za-z_-]{1,64}`，不合法 400、不存在 404 |
| GET | `/api/sample/{timbre}/{midi}` | v0.23.0 本地音色样本：`timbre ∈ piano/epiano/strings/guzheng/musicbox`、`midi 21..108` → `audio/wav` 32 kHz 2.0 s；需 `cache/sf/GeneralUser.sf2`（或 `tmp/GeneralUser.sf2`）+ `pip install tinysoundfont numpy`，缺则 404（前端自动回退外网/合成） |
| GET | `/` | 跳到 `pickscore.html`（同端口静态托管） |

安全相关（v0.4 加固）：上传按 1 MB 分块计数、超 `max_upload_mb` 直接 413；文件名只取字母数字后缀；链接下载限 scheme、限大小、`--no-exec --restrict-filenames --socket-timeout`；解析到内网/回环地址直接拒；同一时刻只跑一个重任务；启动清理超期 tmp。

## 九、目录

```
D:\拾谱\
├─ pickscore.html        前端（单文件，深色玻璃风）
├─ 曲谱\                 导出产物
├─ 推送到GitHub.ps1      一键提交推送
└─ server\
   ├─ 启动.bat
   ├─ main.py            FastAPI + 转录链路
   ├─ beats.py           拍点跟踪 + 拍网格量化
   ├─ jianpu.py          简谱 SVG
   ├─ config.py          参数 + 日志
   ├─ bench_fast.py      快速评测台
   ├─ bench.py           全量评测
   ├─ models\            UVR 权重、beat_this 权重
   ├─ scores\            曲谱库（转过的谱，一份一个 JSON，只留最近 40 首）
   ├─ tmp\               中间文件
   ├─ logs\              日志
   ├─ bin\               ffmpeg 硬链接
   ├─ _debug\            历史调试脚本
   └─ .venv\             Python 3.11.9
```

## 十、日常维护

**开机**：双击快捷方式。模型常驻内存只在服务活着时有效，重启后首次转录多约 17 秒加载。

**空间**：`tmp\` 一次整首歌约 200–400 MB，默认任务结束自动删；服务不转录时整目录删掉也无所谓。

**升级依赖**：`audio-separator`、`demucs`、`basic-pitch`、`beat_this` 都是 `--no-deps` 装的，别随手 `pip install -U`，容易弄坏 `onnx` / `protobuf` / `torchvision` 的版本关系。动过环境先跑：

```
cd /d D:\拾谱\server
.venv\Scripts\python.exe _smoke.py
.venv\Scripts\python.exe bench_fast.py clean
```

**换模型**：权重放 `models\`，改 `config.py` 的 `sep_model` / `demucs_model`。`beat_this` 权重位置见 `beats.py`，缺了会直接报错而不是偷偷联网。

**改前端**：编辑 `D:\拾谱\pickscore.html`，刷新浏览器即可（同端口由后端托管）。线上版要重新 deploy 才同步。

## 十一、踩过的坑（改代码前先看）

- 真值评测必须用与 MIDI 同源的 wav，否则 F1 会假到 0.15。
- beat_this 拍点早约 40 ms，必须做局部相位校正。
- `beats.py` 不检查本地权重就会联网下载并卡几分钟。
- `<attributes>` 顺序必须 `divisions → key → time → staves → clef`；`<staff>` 排在 `beam/notations/lyric/play` 之前。
- `<direction>` 要插在 `</attributes>` 之后，直接插在 `<measure>` 后面 MuseScore 可能报错。
- 每小节十六分单位数随拍号变（4/4=16、3/4=12、6/8=12），踏板/力度对齐不能写死 16。
- music21 会把同一速度写进两条谱表 → `dedupe_tempo()`。
- 开头静音要先裁（`trim_lead_silence`），否则整体后移。
- audio-separator 返回相对文件名要拼 `outdir`；它直接调 `ffmpeg`，`bin\` 里要有同名硬链接。
- `onnx` 必须停 1.16.2（`protobuf` 锁 4.25.9）。
- reverb 合成用 `scipy.signal.fftconvolve`，`np.convolve` 会卡死。
- 后台跑长任务要 `Start-Process` + 轮询，工具级命令上限 5 分钟；脚本 print 记得 `flush=True`。
- Edge 无头截图要独立 `--user-data-dir`，且用户已开 Edge 时容易失败（这条目前只能靠 `tmp/svg_audit.py` 做版面审计）。
- MAESTRO 没有单文件直链（`v3.0.0/2015/xx.wav` 一律 404），只能从 108 GB 整包 zip 里用 HTTP Range 读中央目录再抠条目，见 `tmp/get_maestro2.py`；GCS 国内约 0.03–0.45 MB/s，一首 20 MB 的曲子要等 5–10 分钟。
- 这个 venv 的 pandas C 扩展是坏的（`import pandas` 直接抛 ImportError），解析 CSV 一律用标准库 `csv`。

## 十二、版本记录

- **v0.4.4**：新增 `sustain_k`（音尾校正系数，默认 1.0 = 关闭）。这一版主要是把一次失败的尝试记进档案：把音尾按 0.6 缩短，在最松口径（offset_ratio=1.0）能到 0.9867，但严格口径（0.2/0.5）掉到 0.6981/0.8082，判定为负收益，默认保持关闭。行为与 v0.4.3 一致，前端仅版本号变化。
- **v0.4.3**：新增「精度」下拉（`mode=fast/refine`），refine 用 16/12 与 16/8 各跑一遍再 `merge_runs` 并集去重（补 ~29 音，F1 0.9875→0.9879）；转录结果加缓存（`cache/`，按音频 sha1+引擎+分离+模式，最多 120 份）；health 增 `modes` 与 `benchmark`；新增标准评测台 `bench_std.py`（mir_eval + 音高 Hz 换算）与根目录 `精度审计.md`（十一条改进路线实测）；接入 MAESTRO 第三方验证集（肖邦练习曲 Op.10 No.9 起音 F1 0.9883、巴赫平均律 BWV 850 0.9977，P 均为 1.0000，加月光三三首平均 0.9912）。**注意：mir_eval 的 pitch_tolerance 单位是音分，音高必须传 Hz，传 MIDI 号会虚高约 0.3pp。**
- **v0.4.2**：试听重写为 Web Audio 合成器（5 音色 / 速度 0.4–1.2× / 节拍器 / 循环 / 程序化混响 / 复音自适应增益 + tanh 软限幅）；整曲 20 秒实渲染峰值 0.915 无削波。前端改动，后端仅同步版本号。
- **v0.4.1**：A4 分页排版（`render_jianpu(page_height=…)`，整曲 20 页、逐页 0 越界）；新增 `POST /api/jianpu-print` 与前端「打印 / 存 PDF」按钮；health 增 `jianpuPrint`。
- **v0.4.0**：`beat_this` 拍点跟踪 + 拍网格量化（局部相位）；评测台 `bench_fast.py`；简谱整文件重写（休止符/跨小节延音/力度/密度-比例排版/记号避让）；MusicXML 加力度与拍号自适应踏板；接口加固（上传限额、SSRF 拦截、单任务锁、tmp 清理、CORS）；整曲 F1 0.9875、格位误差 8.1 ms。
- **v0.3.0**：取消时长上限；`config.py` 参数集中 + 日志轮转；专业简谱；demucs 6-stem 分离；拍号自动推导。
- **v0.2.3**：双手大谱表 + 踏板配对；人声分离跑通。
- **v0.2.2**：修 `clean_raw` 误杀真音、8 秒分块量化、开头静音偏移；F1 0.988。
- **v0.2.1**：Transkun v2 接入，真值定标。
