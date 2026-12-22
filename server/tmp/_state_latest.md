# 拾谱 PICKSCORE · 上下文检查点（v0.46.0 当前）

> 用途：上下文被压缩 / 换会话时，先读这一份就能接着干。
> 更新时间：2026-12-21（v0.32.0 瀑布流 2.0：预渲染贴图渲染器 + 跟播提前排页，纯前端；文档 / PDF / 推送已同步）

## 最新 · 2026-12-22 · v0.46.0 手机 PWA 离线版（安卓 + iPhone）+ 本机曲库

- **目标**：手机安卓 / 苹果都能像 App 一样本地打开使用（选定 PWA，不依赖电脑后端）。
- **新增文件**：`web/manifest.webmanifest`、`web/sw.js`（缓存 `pickscore-pwa-v0.46.0`）、`web/icons/icon-192.png` / `icon-512.png` / `apple-touch-icon.png`、`server/tmp/_gen_pwa_icons.py`、`server/tmp/_v46_pwa_test.js`。
- **index/style**：`index.html` 接入 manifest、apple-touch-icon、iOS / Android Web App meta、导航 `#btnInstall`；`style.css` 加 `.btn-install`、手机端保留安装按钮、standalone 隐藏 Hero 与安全区适配。
- **app.js**：`probeBackend` 无后端标「v0.46.0 · 手机离线版」；`initPwa` 注册 SW + 安装引导；IndexedDB `pickscore_pwa/scores` 本机曲库（`localSaveCurrent/localLoadHist/localOpenHistScore`、`_localGet/_localPut/_localDelete`）；`finish` 离线自动保存、静态跳过 `/api/rebuild`；曲谱库离线分支支持打开 / 改名 / 删除，隐藏分享；`shareCurrentScore` 离线提示导出简谱长图。
- **边界**：手机 PWA 不能跑 Python/torch 重型复音音频转录，完整转谱 / 专业改谱 / 打印 / 分享链接仍需电脑后端；本地支持 MIDI 精确转谱、本地音频粗略识别、试听、跟弹、本机曲库。
- **部署**：GitHub Pages `gh-pages` 分支 `/app/` 路径（`https://jsy114514.github.io/pickscore/app/`），根落地页更新为手机版入口。
- **测试**：`_v46_pwa_test.js` 25/25（静态 8787）；`_v45_practice2_test.js` 18/18、`_v29_features_test.js` 45/45 回归；`node --check` app.js/sw.js；health 0.46.0。
- **版本**：`_bump.py 0.46.0`；`_doc_v46.py` + PDF；`_push_v46.py` + `_publish_pwa_v46.py`。

## 分发 · 2026-12-22 · Windows 安装包 / 便携版（v0.46.0）
- **2026-12-22 优化**：裁剪 TF 栈 / torch `*.lib` / cv2 / ~umpy.libs / onnx test / server cache / 重复 ffmpeg 后，包体 3.60 GB → **1.31 GB**（29,362 文件）；7z `-mx=5` 归档 410.86 MB；两个 EXE 均 **415.97 MB**（原 896.5 MB）；安装脚本加磁盘空间检查、`7zG` 进度窗与解压后校验；静默安装 104.9 s、启动 health 0.46.0 `pianoWarm=ready`、首页 200；便携解压 101.6 s。
- **Release 已替换**：PICKSCORE-v0.46.0-Windows-Setup.exe（436,174,394 B）/ -Portable.exe（436,174,266 B），GitHub digest 与本地 sha256 一致；Release 说明与 README 体积文案同步为 416 MB / 1.3 GB。_reupload_v46.py 支持并行上传。
- 新哈希：安装包 `094DE6F4904F23ABB267AA544C951C2DCDEEE1AD7023E9D7FFFDDF5458CB21CD`；便携版 `BFEF6C39324FB591A783167470F7160169BBA2D3BE81D6C46CFBFE1DCF5AA949`。
- 产物：`D:\拾谱\dist\拾谱PICKSCORE-v0.46.0-Windows安装包.exe`（896.5 MB）、`...便携版.exe`（896.5 MB）；源归档 `D:\拾谱\dist\_build\PICKSCORE.7z`（892 MB，无顶层目录）；脚本 `installer.iss` / `portable.iss`。
- 结构：嵌入 `PICKSCORE.7z` + `7z.exe` + `7z.dll`，`CurStepChanged(ssPostInstall)` 解压并校验退出码；安装包默认 `D:\拾谱PICKSCORE`、带快捷方式/卸载；便携版默认 `D:\拾谱PICKSCORE便携版`、不写注册表/无卸载。
- 验证：静默安装 223 s / 39,039 文件 / 3.60 GB；便携解压 225 s / 39,037 文件 / 3.59 GB；内置 python 启动 `/api/health` = 0.46.0，`/` = 200。
- 文档：README 新增「下载安装（v0.46.0）」；GitHub Release v0.46.0 已上传（资源名 ASCII：PICKSCORE-v0.46.0-Windows-Setup.exe / PICKSCORE-v0.46.0-Windows-Portable.exe，GitHub 会去掉中文资源名导致重名）；main 已推 v0.46.0（20/20）。_push_v46.py、_upload_portable_v46.py 在 server/tmp/。

## 上一版 · 2026-12-22 · v0.45.0 跟弹练习 2.0（最佳成绩 + 错音重练 + A–B 循环）

- **目标**：把 follow 跟弹从“能打分”补成“能复盘、能重复练”。
- **前端**：`web/app.js` §7.6.1 增 `practiceStoreKey / practiceAccuracy / practiceLoadBest / practiceSaveBest / practiceFinish / practiceRetryMiss / practiceScoreChanged`；`practice` 加 `best/done/skipped/finished/missedT`；`renderScore` 两处调 `practiceScoreChanged` 刷新换谱后的最佳。
- **交互**：`ps_practice_best`（localStorage）按曲保存 `acc/combo/runs/lastAcc/at`（`id:<scoreId>` 优先，未建档用标题+音符指纹）；完成后提示准确率/最大连击/漏/新纪录；有漏音显示 `#prRetryMiss`「错音重练」从首个漏音 `from` 重播；A–B 循环每遍单独计分、最佳保留。
- **UI**：`web/index.html` 加 `#prBest`、`#prRetryMiss`、`.pr-acts`；`web/style.css` 加 `#prBest` 浅蓝、`.pr-acts` 与手机端按钮靠右。
- **测试**：`_v45_practice2_test.js` 18/18；`_v44_practice_test.js` 14/14；`node --check web/app.js`。
- **版本**：`_bump.py 0.45.0`；`_doc_v45.py` + `_md2html.py` + PDF；`_push_v45.py`。

## 上一版 · 2026-12-22 · v0.44.0 跟弹练习（电脑键盘 / 88 键点击 + 实时评分）

- **目标**：对齐虫虫钢琴的跟弹练习，听完自己弹并实时打分。
- **前端**：`web/app.js` 新增 §7.6.1（在 vkbInit 之后、瀑布流之前）：`PR_KEYMAP`（KeyZ..KeyM=0..11，KeyQ..KeyU=12..23，KeyI..KeyP=24..28）、`practice` 状态、`practiceArm/practiceSkipTo/practicePress/practiceTick/practiceReset/practiceSetOn/practiceInit`；`vkbArm` 调 `practiceArm`，`vkbInit` 调 `practiceInit`，`pianoTick` 旁新增 `practiceTick`，`vkb` pointerdown 调 `practicePress`。
- **UI**：`web/index.html` `#vkbWrap` 加 `#practiceChk` 与 `#prBar`（准确率/完美/不错/漏/错/连击/八度/提示/重来）；`web/style.css` 加 `.prbar` 与手机适配。
- **判定**：`synth.keyEvs` 过滤独奏/静音手后排序；±50 ms 完美、±150 ms 不错、超时漏、错音错；准确率=(完美+0.65×不错)/总数；暂停冻结；每轮 `vkbArm` 重置；中途开启跳过已播音。
- **测试**：`_v44_practice_test.js` 14/14；`node --check app.js`；`_test_perf_cache.py` 11/11。
- **版本**：`_bump.py 0.44.0`；`_doc_v44.py` + `_md2html.py` + PDF；`_push_v44.py`。

## 上一版 · 2026-12-22 · v0.43.0 整体项目优化（性能 / 工程化 / 文档口径）

- **后端性能**：`main.py` 新增 `_SCORE_META_CACHE`（key=路径，value=((mtime_ns,size), meta)，持有 `_SCORE_META_LOCK`），`_score_meta` 命中缓存直接返回副本；`api_scores` 清僵尸项；`score_save` 音频去重改用 `_score_meta`；`api_score_get` 返回 `Response(p.read_bytes(), media_type="application/json; charset=utf-8")`。
- **传输压缩**：`_SmartGZipMiddleware(GZipMiddleware)`，≥1 KB 响应 gzip(level=6)，`/api/sample/` 直接透传不压缩；实测单谱 1,475,721 B → 108,268 B。
- **前端**：`web/index.html` 加 `preconnect` 字体域名；「还干不了什么」文案更新为当前排谱口径。
- **工程化**：`server/tmp/_bump.py` 重写为精确正则（仅 5 处 main.py + 4 处 index.html 当前版本引用），不再改历史注释。
- **测试**：`_test_perf_cache.py` 11/11（含 gzip 字节还原校验）、`_v34_search_test.js` 15/15、`_test_hand_mode.py`、`_test_arp.py` 16/16；健康 `0.43.0`。
- **文档**：`_doc_v43.py` + `_md2html.py` + PDF；`_push_v43.py`。

## 上一版 · 2026-12-22 · v0.42.0 宽和弦自动琶音（滚奏）+ 三连音跨度保护

- **根因**：同刻多音簇在两只 12 半音手下数学上覆盖不了（`6e50ff` 15 处、`ec2b21` 52 处，最优切分仍有单手 15–17+ 半音）；三连音后处理无条件整组同手也可能制造超限手型。
- **`server/hands.py`**：新增 `arp_chords(notes, hand_span=0, hands=None)`，按同手同起音分桶、跨度 > `norm_span` 即返回下标组；`split_hands` 第 4 步三连音归并后校验受影响起音时刻同手跨度，超限回滚（手动锁定不变）。
- **三端渲染**：`jianpu.py` `_Item.arp` + `_layout(span_max)` + `_acc_pad/_item_w` 让位 `ARP_W=8` + `_draw_item` 左侧竖向波浪线；`main.py:build_abc token_of` 加 `!arpeggio!`；`xml_gen.py:build_score_xml` 首个音加 `<arpeggiate/>`。
- **前端**：`web/app.js splitHands` 第 4 步同步跨度回滚；`web/index.html` 手型提示更新 v0.42.0。
- **测试**：`_test_arp.py` 16/16（合成判据 + 三连音回滚 + 曲库三端计数），`_test_hand_span.py/.js` 25/25 前后端逐位一致。
- **版本**：`_bump.py 0.42.0`；`_doc_v42.py` + `_md2html.py` + PDF。

## 上一版 · 2026-12-21 · v0.41.0 排谱大优化（连贯双手）+ 转谱任务队列

- **后端 `server/hands.py`**：`split_hands` 改为 beam search（`HAND_BEAM=12`），状态 `(cost, serial, pos1, pos2, act1, act2, nodeId)` 整段回溯；`HAND_COMFORT_CAP=8` / `HAND_COMFORT_W=90`（同刻 / 按住并集超舒服区平方罚），`HAND_KEYS_W=900`（>3 键软罚）/ `HAND_KEYS_HARD=5`，`HAND_MOVE_FREE=5` / `HAND_MOVE_W=8` / `HAND_LEAP_SAFE=12` / `HAND_LEAP_W=300`，`HAND_REG_W=30`，物理硬上限 `HAND_SPAN_MAX=12`、交叉 20000+500×、前瞻 60000；三连音整组同手，组内锁定音优先、手动锁永不被改写。
- **前端 `web/app.js`**：`splitHands` 同一套整数代价与束宽（7 首曲库 MD5 前后端一致）；新增转谱队列 `JOB.queue` / `JOB.running`、`enqueueAudioFile` / `pumpQueue` / `runAudioItem` / `renderQueue` / `cancelQueuedItem` / `initJobQueueUI`、指针拖拽排序（仅 queued 行 `.qhandle`）、`handleFiles` 多文件异步入队、`handleFile` 音频早路由入队。`index.html` 新增 `#jobQueue`、`fileInput multiple`；`style.css` 追加队列样式与 ≤640px 适配。
- **实测**：`_v41_queue_test.js` 12/12；`_v24_cancel_test.js`（第 4 步更新为队列新行为）29/29；`_test_hand_span.py` / `.js` 25/25；`_test_v29_hands.py`、`_test_v29_hand_parity.js` 35/35、`_test_hand_mode.py`、`_test_hand_collide.py` 全过。
- **版本**：`_bump.py 0.41.0`；`_doc_v41.py` + `_md2html.py` + PDF；`_push_v41.py`。

## 上一版 · 2026-12-21 · v0.40.1 取消转谱即时生效

- **后端 `server/main.py`**：`_CANCEL_PENDING` 待登记取消（未进 `PROG` 先记，`pg_set` 登记时落到 `rec["cancel"]`）；`_JOB_OWNER`/`_JOB_LOCK`/`release_job_slot` 取消时立即归还 `_JOB_SEM`；`guard_job(job=...)` finally 仅释放自己的；`pg_cancel` 返回 `(hit,released,stopped)`，排队 409 被取消时连带停占槽任务；`api_cancel` 返回 `{ok,job,hit,slot,stopped}`；`to_wav`/`download_audio` Popen 轮询取消即 kill；新建 `server/sep_worker.py`（Demucs/UVR 子进程），`_run_sep_worker` 轮询取消并解析 `__RESULT__`；`transcribe_piano` 用 `threading.local()` 线程安全取消钩子；`transcribe` 各阶段与保存前检查取消，被取消不落盘。
- **后端 `server/beats.py`**：`_MODEL_LOCK`（RLock）包住 beat_this 推理。
- **前端 `web/app.js`**：`postCancel(job, tries)` POST keepalive + 未命中 300ms 补发 ×8（网络错误 ×3）。
- **实测**：`_v401_cancel_fast_test.py` 26/26、`_v24_cancel_api.py` 15/15、`_test_hand_mode.py` / `_test_hand_collide.py` / `_test_v29_hands.py` / `_test_hand_span.py` 全过。
- **版本**：`_bump.py 0.40.1`；`_doc_v401.py` + `_md2html.py` + PDF；`_push_v401.py`。

## 上一版 · 2026-12-21 · v0.40.0 左右手分配「双手不交叉」

- **后端 `server/hands.py`**：`HAND_HOLD_CAP = 3`（`active` 追加 `start + min(dur, 3)`）；`_score` 交叉罚（左手最高 > 右手最低：`20000 + 差×500`）；前瞻罚（本组按住时间窗 `st + min(3, maxdur)` 内，后续 onset 组里 `≤54 且 < 本组最低` 只查左手、`≥62 且 > 本组最高` 只查右手；到该 onset 还按着的音 `end > fsj` + 本组 + 未来组放不进同一只手 → 每组 +60000）。
- **前端 `web/app.js`**：`splitHands` 逐位镜像 `HOLD_CAP = 3`、交叉罚、前瞻罚。
- **实测**：7 首曲库（含 你离开的事实 1704 音、shuei 2499 音）按 3 格口径交叉全部 0（改前合计 55 处）；同刻跨度超限仅剩数学无解（全组跨度 >24 或 >6 音）。`_test_hand_span.js` 25/25、`_test_v29_hand_parity.js` 35/35、`_test_hand_span.py`、`_test_v29_hands.py`、`_test_hand_mode.py`、`_test_hand_collide.py` 全过。
- **版本**：`_bump.py 0.40.0`；`_doc_v40.py` + `_md2html.py` + PDF；`_push_v40.py`。

## 上一版 · 2026-12-21 · v0.39.1 分享 / 取消分享秒响应 分享 / 取消分享秒响应

- **后端 `server/main.py`**：`_SHARE_PUB` + `_SHARE_PUB_LOCK`（token → state pending/ok/err/ver/ts）；`_share_publish_bg(blob, tok, force=True)` 后台发布（pending 时只抬版本、发完自动读最新 blob 补发；force=False 且已 ok 且版本不旧 → 跳过）；`_share_blob_by_tok`；`api_score_share` 立即返回 `{token,url,publicUrl,published,pending,publishError}`（`GHP.public_url` 确定性公网地址，GHP 未配置时 published False + 原因）；新增 `GET /api/scores/{sid}/share/status` → `{state: pending|ok|err|unknown, error, publicUrl}`；`_share_drop_token/_share_drop_sid` 清 `_SHARE_PUB`。
- **前端 `web/app.js`**：`_sharePollTimer/_shareStopPoll/_sharePollState(sid, token, title)`（900ms 首查，1s 间隔，最多 25 次）；`openShareModal(sid, token, title, pubUrl, pubErr, pending)` 同步中提示 + 完成后「公网已生效」/ 失败回退本机；`requestShare` 传 pending 并轮询；`closeShareModal` 停轮询；`unshareCurrent` 按钮置灰「取消中…」。
- **实测**：POST share 4.9s → 0.015s；再次打开 0.002s；DELETE share 0.033s；后台 5–7s 后 status ok。`_v391_share_perf_test.js` 9/9（弹窗 25ms / 再次 30ms / 取消 29ms）；回归 `_v35_live_test` 25/25、`_v35_share_page_test` 10/10、`_v36_live_test` 18/18、`_v39_live_test` 21/21。曲谱库 5 条核对无误。
- **版本**：`_bump.py 0.39.1`；`_doc_v391.py` + `_md2html.py` + PDF；`_push_v391.py`。

## 上一版 · 2026-12-21 · v0.39.0 简谱出版级排版（歌词 / 反复跳房子 / 同行多声部 / 跨行连音弧） 简谱出版级排版（歌词 / 反复跳房子 / 同行多声部 / 跨行连音弧）

- **渲染器 `server/jianpu.py`（1,662 行）**：`_layout` 重写（按小节线切段 → 同起同止聚和弦簇 → 排序键 `(st, 延续簇 0/1, -hi, -en)`，`prev_voice` 取各声部最后非休止项，`VOICE_MAX=3`）；`_voice_offsets/_lyric_w/_norm_marks/_lane_specs/_segno/_coda_sym/_repeat_sign`；`render_jianpu(..., lyrics="", marks={})`：歌词（空白分词、CJK 按字拆、拉丁 `-` 拆音节、`-`→`—`、`_` 跳过、`|` 跳下一小节）对 voice 0 非休止列；`tie_carry` 跨行/跨页延音弧；反复粗线 3.4 + 两点；volta 括号；Segno/To Coda/Coda/D.S. al Coda/D.C./Fine。
- **后端 `server/main.py`**：`PrintIn/RebuildIn` 加 `lyrics/marks`；`api_jianpu_print/api_rebuild/_score_rename` 透传；`api_rebuild` 曲库更新与 `autoSave` 写入并回传；`api_transcribe` 返回默认值；新增 `_share_publish_bg` 与后台线程版 `_share_gh_unpublish`（重排/改名/取消分享不等 GitHub 网络）。
- **前端**：`web/app.js` `state.lyrics/marks`、`normMarks`、payload 带 `lyrics/marks`、`applyBackendResult`/本地结果/`loadDemo` 清空、`openJpPub/closeJpPub/_jpPubRead/applyJpPub/initJpPubUI`，启动在 `initShareUI()` 后调 `initJpPubUI()`；`web/index.html` `#btnJpPub` + `#jpPubMask`；`web/style.css` `.jppub-*` + 560/640 宽媒体查询。
- **测试**：`_v39_jianpu_test.py` 60/60、`_v39_api_test.py` 24/24、`_v39_live_test.js` 21/21（桌面 + 390 宽）；`_test_jp_overlap` 16/16；Python `_test_jp_left/_test_jianpu_tempo 12/12/_test_print_pages/_test_hand_mode/_test_hand_collide/_test_hand_span/_test_tuplets/_test_ornaments/_test_midi_vel_jianpu/_v35_finger_collide/_test_edit_consistency/_test_scores/_test_autosave` 全过、`_v35_api_test` 47/47；Node `_v36_live` 18/18、`_v35_live` 25/25、`_v35_share_page` 10/10、`_v34_search` 15/15、`_v34_rename` 12/12、`_v33_scroll` 7/7、`_v32_wf2` 20/20、`_v32_pedal` 17/17、`_v30_vkb` 35/35、`_v29_features` 45/45、`_v27` 23/23（断言改为每行 ≤4 小节等距）、`_v26_edit` 40/40、`_v24_live_regress` 16/16、`_m1_mobile_audit` 无异常；截图 `_v39_live_desktop.png` / `_v39_live_mobile_panel.png` / `_v39_real_top.png` / `_v39_real_mid.png`。
- **恢复**：回归时 `_v35`/dedupe 按 audioSha1 误匹配删除 `20261218-123020-ba20ba`（抖音20261217-019185，155 音）→ 已从 `cache/b40a0f4415a5146e5ee4f037.json` 按原 id/createdAt/audioSha1 恢复并重渲染；曲谱库备份 `server/tmp/_scores_bak_v39/`。
- **版本**：`_bump.py 0.39.0`；行数 app.js 6,899 / index.html 455 / style.css 969 = 8,323；后端 9 模块 8,040；`_doc_v39.py` + `_md2html.py` + PDF；`_push_v39.py`。

## 上一版 · 2026-12-21 · v0.38.0 手机排版优化（390 / 430 宽） 手机排版优化（390 / 430 宽）

- **五线谱**：`web/vendor/abcjs-basic-min.js`（自 `server/vendor/` 复制，483,417 字节）；`web/app.js` `loadAbcjs()` 先加载 `./vendor/abcjs-basic-min.js`，失败回退 CDN；新增 `fitAbcSvg(el)`（`paintPage` 的 `ABCJS.renderAbc` 后）：把 `style transform:scale()` 折进 width/height、清 transform、补 `viewBox="0 0 W H"` + `preserveAspectRatio="xMidYMin meet"`，并把 abcjs 写死的外框 inline `height` 放开 `auto`、`overflow:visible`（否则每页底部空 ~114px）。`staffWidth()` 下限仍 520（4 小节/行）。
- **CSS**：`web/style.css` `.limits{margin:64px auto 80px}`（修左贴边）；`.result-card{padding:22px}`；末尾「v0.38.0 手机排版」`@media(max-width:640px)` 整块：`.wrap{calc(100% - 28px)}`、`.tab` 不换行 12.5px、结果卡 / `.paper` 收 padding、`#jpView{overflow-x:auto}` + `#jpView svg{width:720px !important;height:auto !important}`、`.propaper{justify-content:flex-start}` + `.pro-page{min-width:640px}` + probar 紧凑（34px 按钮、隐藏 psep/pnote、打印 margin-left:auto）、曲谱库紧凑（刷新右上、搜索整行、日期两列 36px、芯片 32px、行内按钮 flex:1 36px 高）、`vkb` 高 92 / `.vkb-in{min-width:760px}` / `wfcv` 高 250、工具栏 `.tgroup>.tlab` 独占行 + 左右手组两列 grid（手型 `:has(#handSpanSel)` 占满）+ 导出两列 grid、`.note-edit` / `.share-mask` 避 safe-area 可滚、`@supports(-webkit-touch-callout:none)` 输入框 16px；`@media(max-width:380px)` 再收一档。
- **HTML**：`web/index.html` viewport 加 `viewport-fit=cover`、`theme-color=#070A12`；结果卡 inline `padding:22px` → `.result-card` 类。
- **体检**：`server/tmp/_m1_mobile_audit.js`（Edge CDP 端口 9381，390×844 dpr2）截图 `_m1_*.png` 12 张 + 诊断；改后 `docW=390 over:[] small:[] exceptions=[]`，docH：首页 4610 / 曲谱库 4918 / 结果页 7228 / 工具区 5378。探针 `_m1_probe*.js`（9382）。`#proZoomIn` 点击 100%→111% 验证缩放正常（`setZoom` 是闭包，早前探针直接调不到，不是 bug）。
- **回归**：Node 单测 10 套（21/19/31/25/32/15/11/30/28/42）；真页面 `_v29_features` 45/45、`_v33_scroll` 7/7、`_v34_search` 15/15、`_v34_rename` 12/12、`_v36_live` 18/18、`_v35_share_page` 10/10、`_v35_live` 25/25、`_v24_export` 16/16、`_v26_edit` 40/40、`_v27` 23/23、`_v30_vkb` 35/35；后端 `_test_jp_overlap` 16/0、`_test_hand_span`、`_test_v29_hands`、`_test_hand_collide`、`_test_hand_mode`、`_test_jp_left`、`_test_print_pages`、`_test_ornaments`、`_test_rebuild12`、`_v35_finger_collide` 全 0、`_v35_api_test` 47/47。`_v35_live_test.js` / `_v36_live_test.js` 版本正则放宽为 `0\.(3[5-9])` / `0\.(3[6-9])`。
- **版本**：`_bump.py 0.38.0`（main.py 42 处 / index.html 8 处）；行数 app.js 6,693 / index.html 422 / style.css 922 = 8,037；后端 9 模块 7,540；`_doc_v38.py` 同步文档 + `_md2html.py` + PDF；`_push_v38.py` 推送。

## 上一版 · 2026-12-21 · v0.37.0 公网分享页（GitHub Pages）+ 分享页内嵌 abcjs

- **公网**：`server/gh_pages.py`（新建，181 行）——GitHub Pages 站点 `https://jsy114514.github.io/pickscore/`，`gh-pages` 分支只有根 `index.html` 落地页 + 分享时写入的 `s/<token>/index.html`；`server/.gh_token`（`ghp_…`，**不推仓库**）或 env `GITHUB_TOKEN`/`GH_TOKEN`。分享链接：`https://jsy114514.github.io/pickscore/s/<12位hex>/`。CDN 生效约 10–30 秒。
- **后端**：`main.py` `import gh_pages as GHP`；`_share_gh_unpublish` / `_share_publish_blob`；`api_score_share` async 锁外 `run_in_threadpool` 发布，返回 `url / publicUrl / published / publishError`；`api_rebuild`（已分享时重发）、`api_score_rename`（同步重发）、`_share_drop_token`/`_share_drop_sid`（unpublish）；`GET /api/share/{token}` 带 `publicUrl`。失败不抛异常，回退本机 `/s/<token>`。
- **离线自包含**：`server/vendor/abcjs-basic-min.js`（483,091 字符，abcjs 6.4.4 MIT）；`share_page.py` `_abcjs_inline()` 整段内嵌（**不要**全局 `</`→`<\/`，会把 abcjs 正则 `/<\/g` 弄成语法错误；只在出现 `</script` 时打断）；分享页五线谱不再依赖 CDN。
- **前端**：`web/app.js` `openShareModal(sid,token,title,pubUrl,pubErr)` 优先公网链接、`#shareTip`/`#shareState` 文案更新（含「首次开启约 10–30 秒生效」）、复制 / 新窗口用 `url`；`requestShare` 传 `j.publicUrl||j.url`、`j.publishError`；`web/index.html` `#shareTip` 默认文案、`#shareDl` title。
- **测试**：`_v37_pages_test.py` 17/17（真发真删：建临时谱→分享→公网 200 含简谱/播放器/内嵌 abcjs/无本机地址→改名同步→改回→改谱 SVG 哈希一致→取消分享本机 404+公网 404→清理）；`_v35_live_test.js` 25/25（适配公网链接、CDN 轮询、内嵌 abcjs 断言、取消分享等 30s）；`_v35_share_page_test.js` 10/10（五线谱必须真渲染）；`_v36_live_test.js` 18/18；后端 `_test_jp_overlap` 16/0、`_test_hand_span`、`_test_v29_hands`、`_test_hand_collide`、`_test_hand_mode`、`_test_jp_left`、`_test_print_pages`、`_test_ornaments`、`_test_rebuild12`、`_v35_api_test` 47/47、`_v35_finger_collide` 全 0；Node 单测 10 套（21/19/31/25/32/15/11/30/28/42）；真页面 `_v34_rename` 12/12、`_v34_search` 15/15、`_v33_scroll` 7/7、`_v29_features` 45/45。
- **版本**：`_bump.py 0.37.0`（main.py 36 处 / index.html 8 处；脚本末尾 print 报编码错但文件已写完，已核 index.html app.js?v=0.37.0、main.py CACHE_VERSION/version 0.37.0）；行数 app.js 6,663 / index.html 422 / style.css 794 = 7,879；后端 9 模块 7,545；`_doc_v37.py` 同步文档 + PDF；`_push_v37.py` 推送。

## 上一版 · 2026-12-21 · v0.36.0 简谱直接点谱改音

- **后端**：`server/jianpu.py` `_Item.nids`；`render_jianpu` 入口 `notes=dict(n,_nid=i)`；`_layout` slots 7 元组 `(midi, seg_end, vel, trip, orn, finger, nid)`（续段 nid=-1）；`_draw_item` 主数字输出 `data-n`（休止 / 续段不带）。其余排版不变。
- **前端**：`web/app.js` 新增 `jpBarOf / paintJpSel / jpSelect / bindJpEdit / bindEditKeys`；点击简谱数字 → 同刻整列选中（Shift 多选）→ `#noteEdit`；播放中点击=跳小节续放；键盘 `↑↓` 半音、`Shift+↑↓` 八度、`1–6` 时值、`Delete` 删音、`Esc` 收起；高亮 `.jp-sel` 在重排 / 刷新 / 撤销 / 重做 / 关面板时同步；`applyBackendResult` 补重排条件加 `_dnoNid`（老谱无 data-n 自动升级）；`web/style.css` 末尾追加 `text[data-n]` hover / `.jp-sel`。
- **测试**：`_v36_live_test.js` 18/18（打开 1400 音曲谱，点简谱、改半音 +1 / 八度 +12 / 降半音 / 十六分 / 和弦整列 / Shift 多选 / Delete / Esc / 撤销回原谱 / 后端文件无残留 / 零异常）；后端 10 套 + 前端单测 10 套 + 真页面 10 项（`_v35_live_test` 版本断言放宽到 0.35+ 后 24/24）全过。
- **版本**：`_bump.py 0.36.0`（main.py 36 处 / index.html 8 处）；行数 app.js 6,650 / index.html 421 / style.css 793 = 7,864；jianpu.py 1,189；`_doc_v36.py` 同步文档 + PDF；`_push_v36.py` 推送。

## 上一版 · 2026-12-21 · v0.35.0 指法标注 + 曲谱分享

- **指法标注**：`server/hands.py` 新增 `assign_fingers(notes, hand_span)`（手别复用 `split_hands`；单音按约 2 半音/指步进、越界折返；和弦按跨度比例映射位置，三和弦自然 1·3·5；右手 pos+1 / 左手 5-pos）。`jianpu.render_jianpu(..., finger=True)`：`_Item.fings`、`_layout` 6 元组、`_draw_item(accent=)` 画 9.5px accent 色指法小字，`_finger_ext/_finger_gap` 计入 `_row_gap / _up_extent / _tie_y` 并给倚音 / 装饰音 / 连音号让位；默认 `finger=False` 输出与旧版一致。`RebuildIn.finger / PrintIn.finger` 透传，rebuild 存 `result.finger` 并回传，rename 保留。前端 `state.finger`（默认 true，`ps_finger`）+ `#fingerChk`；rebuild/print 带 finger，打开旧谱自动补重排。
- **曲谱分享**：`server/share_page.py`（只读分享页，内联 CSS + 纯 WebAudio 播放器）；`main.py` `POST/DELETE /api/scores/{sid}/share`（幂等 12 位 hex token 写入 blob.share + `shares/index.json` 索引，`score_save` 保留 share、删谱 / 淘汰同步清索引）、`GET /api/share/{token}`、`GET /s/{token}`（简谱 / 五线谱页签 + 播放 / 停止 / 进度跳转）、`GET /s/{token}?dl=1`（离线单文件 HTML 附件）。前端 `#btnShare`（未建档先静默 rebuild autoSave）、曲谱库行「分享」（4 键）+ `.hr-shared` 徽标、`#shareMask` 弹窗（复制链接 / 下载离线分享页 / 新窗口打开 / 取消分享 / Esc）。`_score_meta` 加 `shared`；`openHistScore` 带 `blob.share.token` → `state.shareToken`。
- **测试**：`_v35_api_test.py` 47/47；`_v35_live_test.js` 24/24（真页面）；`_v35_share_page_test.js` 10/10（播放 / 跳转 / 五线谱页签 / 390px 截图）；`_v35_finger_collide.py` 6 组 ①–⑤ 全 0；`_v34_rename_test.js` 行按钮 3→4 断言同步后 12/12；回归：前端 10 套单测、后端 9 套、真页面 `_v34_search_test` 15/15 / `_v33_scroll_test` 7/7 / `_v29_features_test` 45/45 / `_v24_export_test` 16/16 / `_v26_edit_test` 40/40 / `_v27_test` 23/23 / `_v30_vkb_test` 35/35 全过。
- **版本 / 文档**：`_bump.py 0.35.0`（main.py 29 处 / index.html 7 处）；前端 7,737 行（app.js 6,529 / index.html 421 / style.css 787）；后端 main.py 3,315 / jianpu.py 1,180 / hands.py 303 / share_page.py 366 行；`_doc_v35.py` 同步文档 + PDF；`_push_v35.py` 推送。
- **截图（tmp，不推）**：`_v35_finger_sample.png`、`_v35_finger_ui.png`、`_v35_hist_ui.png`、`_v35_share_modal.png`、`_v35_share_modal_mobile.png`、`_v35_share_desktop.png`、`_v35_share_mobile.png`。

## 上一版 · 2026-12-21 · v0.34.3 大检查（全量回归 + 新功能边角修复）

- **用户要求**：「大检查几遍，有问题立马修」。
- **回归**：前端单测 11 套全过（events 25 / playback 32 / legato 15 / hand_span 21 / hand_ui 19 / tuplets2 11 / v29_hand_parity 31 / vkb_range 30 / wf 28 / pedal 42 + `_test_v29_hands.py`）；真页面 15 项全过（_v22_live 35 / _v24_live_regress 16 / _v24_export 16 / _v24_cancel 33 / _v26_edit 40 / _v27 23 / _v29_features 45 / _v30_vkb 35 / _v31_wf 29 / _v32_pedal 17 / _v32_wf2 20 / _v33_scroll 7 / _v34_rename 12 / _v34_search 14）。
- **修掉**：① `switchHandSpan` 提示 `v/2` 算出「5 度内」→ 改为 6 度内 / 7 度内 / 一个八度；② 起止日期颠倒明确提示「起始日期晚于结束日期，请调整日期范围」；③ `drawHist` 以 DOM 输入框值为准同步 `_histFilter`；④ `loadHist` 失败清 `#histCount`；⑤ 技术说明书 §3.7 当前架构仍写 14 / 8..24 / 7·8·9·10 度手 / 软罚 2000 → 同步为 v0.34.1 口径。
- **验证**：`_v34_search_test.js` 15/15（新增起止颠倒断言）；手机 400px 截图 `_v34_search_mobile.png` 布局正常。
- **版本 / 文档**：`_bump.py 0.34.3`（main.py ×29、index.html ×6）；前端 7,404 行（app.js 6,296 / index.html 392 / style.css 716）；`_doc_v343.py` 同步文档 + PDF；`_push_v343.py` 推送。

## 上一版 · 2026-12-21 · v0.34.2 曲谱库搜索曲名 + 日期筛选

- **用户反馈**：「谱库一多就很乱，加一个搜索让它能通过搜索曲谱名字就能直接找到，然后让它也能通过日期筛选」。
- **前端（index.html / style.css / app.js）**：`#panel-hist` 里 `.hist-tools`：`#histSearch`（type=search）+ `#histSearchClear` × 按钮、`#histFrom` / `#histTo` 日期、`.hist-chip[data-range]`（today / 7 / 30）+ `#histFilterClear`、`#histCount`。JS：`_histFilter={q,from,to}`、`_histDayKey(ts)`（本地时区 YYYY-MM-DD）、`_histTodayKey`、`_histShiftKey(days)`、`histFiltered()`（曲名忽略大小写、空格多词 AND；日期按 `updatedAt||createdAt` 闭区间）、`syncHistFilterUI()`（计数 / × 显隐 / 快捷按钮高亮）、`applyHistFilter`、`clearHistFilter`、`setHistRange`；`drawHist` 改为渲染过滤结果，无结果给空提示，无记录给原空提示；initUI 绑定 input / change / click / Esc。
- **验证**：`_v34_search_test.js` 14/14（全部通过：控件 / 按名过滤 / 多词 AND / 无结果 / × 清空 / 今天 / 未来日期 / 近 7 天 / 清空筛选 / 搜索+日期 / Esc / 忽略大小写 / 无异常）；截图 `_v34_search_ui.png`。
- **版本 / 文档**：`_bump.py 0.34.2`（main.py ×29、index.html ×6）；前端 7,394 行（app.js 6,286 / index.html 392 / style.css 716）；`_doc_v342.py` 同步 5 份文档 + PDF；`_push_v342.py` 推送。

## 上一版 · 2026-12-21 · v0.34.1 排谱手型收紧为一个八度（12 半音）+ 1·3·5 指法最多 3 键/手

- **用户要求**：「优化排谱逻辑，最多就跨一个八度，不要出现大于八度的情况，我习惯用 1 3 5 这几根手指弹琴」。
- **后端（hands.py）**：`HAND_SPAN_MAX = 12`、`HAND_SPAN_COMFORT = 10`、`HAND_SPAN_LIMIT = 12`、新增 `HAND_MAX_KEYS = 3`；`norm_span` 空/非法/≤0→12，夹 8..12（14/16/18 一律夹回 12）。`_score`：同刻跨度超 12 每半音 1,000,000；与按住音合并跨度超 12 每半音 1,000,000（由 2000 软罚改为硬罚）；同刻 + 按住键数 >3 每键 100,000。
- **前端（app.js / index.html）**：`state.handSpan` 默认 12；`normHandSpan` 默认 12、夹 8..12；`splitHands` 同步 MAX_KEYS 与权重；下拉 3 档 `["8","10","12"]`，默认 12「1·3·5 指法 · 一个八度」；打开旧库条目 `_rawSpan > 12` 时补一次 rebuildScore 重排。main.py `_hand_span` 注释同步（走 `HM.norm_span`）。
- **验证**：`_test_hand_span.py` 全过（曲谱库同刻超限 280→3：531e44 2 处 + 06d90d 1 处，均为按住音占满一只手 + 另一只手 3 音跨 >12 数学无解）；`_test_hand_span.js` 21/21、`_test_v29_hand_parity.js` 31/31、`_test_v29_hands.py` 全过、`_test_hand_ui.js` 19/19、其余单测全过；`_v29_features_test.js` 断言已改为 3 档 / 默认 12 / 10 档重排。
- **版本 / 文档**：`_bump.py 0.34.1`（main.py ×26、index.html ×6）；前端 7,238 行（app.js 6,183 / index.html 374 / style.css 681）；`_doc_v341.py` 同步 5 份文档 + PDF；`_push_v341.py` 推送。

## 上一版 · 2026-12-21 · v0.34.0 曲谱库改名（行内输入框 + 后端 PATCH，同步谱面里的曲名）

- **用户反馈**：「现在的转出来的谱曲是改不了名字的，让它能改名」。
- **后端（main.py）**：`ScoreRenameIn(title)`；`_score_rename(sid, raw_title)`：空白压一格、strip、截 60 字；空名 400「曲名不能为空」、不存在 404；不改 updatedAt；更新 blob.title / result.title、result.abc 第一条 `T:` 行（re.sub `^T:.*$` MULTILINE count=1）、`jianpu.render_jianpu` 重出 result.jianpuSvg、若 result.musicxml 存在则 `build_musicxml` 重出（tmp 目录用完 rmtree）；后两步 try/except 不阻断。路由 `@app.patch("/api/scores/{sid}")` + `@app.post("/api/scores/{sid}/rename")`。实测 PATCH 58 ms，abc T 行 / 简谱 SVG / work-title 均为新名。
- **前端（app.js / style.css）**：drawHist 行按钮「打开 / 改名 / 删除」；`startRenameHist(it, ti)`：ti 换 `input.hr-rename`（预填原名、自动 focus/select、maxLength 60），Enter/blur 保存、Esc 取消、空名或未改不保存；`done` 闸门防重复提交；成功后更新 `it.title`、若 `state.scoreId===it.id` 同步 `state.title` 与 `#resTitle`，再 drawHist。CSS `.hist-row .hr-rename` 深色输入框 + 薄荷绿描边。
- **验证**：`_v34_rename_test.js` 12/12（按钮存在 / 输入框预填聚焦 / Esc 不改 / 回车保存行+后端同步 / updatedAt 不变 / ABC T 行+简谱+MusicXML 新名 / 空名不保存 / 打开后五线谱谱头新名 / 打开状态下改 resTitle 同步 / 改回原名）；后端 PowerShell 直测 PATCH/POST/空名 400/404 通过。
- **版本 / 文档**：`_bump.py 0.34.0`（main.py ×28、index.html ×6）；前端 7,234 行（app.js 6,178 / index.html 375 / style.css 681）；`_doc_v340.py` 同步 5 份文档 + PDF；`_push_v340.py` 推送（含 `_v34_rename_test.js`）。

## 上一版 · 2026-12-21 · v0.33.3 跟播自动翻页滚动不再和用户抢滚动条

- **用户反馈**：「现在我要看瀑布流的话，要翻到底下，然后他会直接往上滑强行看乐曲」。
- **根因**：`followPaint` 翻页时只要页不在视口就 `scrollIntoView({block:'center'})`，不管用户是否自己滚到下面看瀑布流 / 试听键盘；`proHighlight` 高亮滚屏同理。
- **修法**：`follow` 加 `auto:true, progUntil:0`；`followUserScroll()` + 一次性全局监听（`window._followScrollBound`）：`wheel / touchmove / 翻页键` 无条件 `auto=false`，`scroll` 在 `Date.now() > follow.progUntil` 时置 false；`followPaint` 在 `!auto` 时每帧检查跟播页 `r.top∈[32, 0.45×vh] && r.bottom>160` → 恢复 `auto=true`；翻页自动滚仅在 `auto` 且页不在视野时执行，先写 `progUntil=now+950`；`proHighlight` 滚屏加同一闸门。
- **验证**：新增 `_v33_scroll_test.js` 7/7（底部 + 滚轮 → auto=false；从页 0 末尾开播翻到页 1 后 scrollY 仍 2536=底部；滚回页 1 顶部 auto 恢复；切回页 0 自动滚进视野且 auto 仍 true；滚轮立即暂停）；`_test_wf.js` 28/28、`_v31_wf_test.js` 29/29、`_v32_wf2_test.js` 20/20。
- **版本 / 文档**：`_bump.py 0.33.3`（main.py ×27、index.html ×6）；前端 7,176 行（app.js 6,128 / index.html 375 / style.css 673）；`_doc_v333.py` 同步 5 份文档 + PDF；`_push_v333.py` 推送（含 `_v33_scroll_test.js`）。

## 上一版 · 2026-12-21 · v0.33.2 瀑布流白键点亮垫到黑键层下面（相邻黑键不再被亮色盖住）

- **用户反馈**（附截图）：白键音符落到琴键上后，亮绿色竖条夹在黑键中间像黑键亮了；要求白键就像试听键盘那样亮整块白键、落下的白键块在琴键顶上消失。
- **根因**：v0.33.1 点亮键统一画在琴条之上，白键点亮贴图宽 ww−1 盖掉了相邻黑键各 0.31·ww 的探入部分（DOM 是 .wk z-index:1 / .bk z-index:2，黑键永远盖在白键上）。
- **修法**：抽出 `wfPaintBlacks(c,g,kh)`（琴条与 `wfBuildBlacks()` 共用）→ 透明离屏 `wf.blacks`（W×kh，wfResize 缓存）；`wfDraw` 点亮段两遍：白键点亮+闪光 → 贴 `wf.blacks` 盖回整排静态黑键 → 黑键点亮+闪光；下落音符本就在琴条之下，到 hitY 被吃掉只留 12px 柔光。
- **验证**：`_test_wf.js` 28/28、`_v31_wf_test.js` 29/29、`_v32_wf2_test.js` 20/20（资源断言补 wf.blacks）；Node 其余 9 个 + 真页面 v30 35/35、v29 45/45、v32_pedal 17/17 全过；截图 `_v332_white.png` / `_v332_white_zoom.png` 目检：D4/D5 两侧黑键完整压在绿键上、F#4 黑键形状点亮、下落音符在琴键顶边消失。
- **版本 / 文档**：`_bump.py 0.33.2`（main.py ×27、index.html ×6）；前端 7,144 行（app.js 6,096 / index.html 375 / style.css 673）；`_doc_v332.py` 同步研发日志 / 技术说明书 / PDF / README / server README / 本文件；`_push_v332.py` 推送。

## 上一版 · 2026-12-21 · v0.33.1 瀑布流视觉对齐试听键盘（去塑料味 + 白键音符不压黑键列 + C 八度字）

- **用户反馈**：「瀑布流琴键一股塑料味，把试听键盘的琴键借鉴一下」；「白键落下来把黑键一部分占了，不美观不和谐」。
- **改动（web/app.js §7.7）**：`WF_COL` 每色加 `edge`；新增 `wfKeyPath`（只圆底部两角）；`wfBuildStrip` 重写（白键 #F5F8FC→#E2E8F0 描边 #93A1B1、底部圆角 wr=max(2,min(5,kh*0.078))、键缝 1px；黑键 #2A3646→#141B26 描边 #05090F 高 62% 底圆 br=max(2,min(4,kh*0.062))；C 字 600 9.5px #6C7A8B）；`wfBuildBg` 去黑键列通高暗条只留白键分隔线与 C 八度线；`wfNoteRect` 白键 pad k.w*0.04→0.07（音条宽 ww×0.86）；`wfBuildLit` 重写（白 #7BF0D2→#3ED3AE 描边 #2CB594 / #A9CCFF→#6AA6FF 描边 #4E8CE8；黑 #45E0BC→#1F9E83 / #7FB6FF→#3F7EE6；底部 3.5px shade；外发光 pad=12 预渲染、`cv._pad`）；`wfBuildSprites` 高光 .46/.28 + 1px edge 描边；wfDraw 点亮段先白后黑两遍、按 `_pad` 贴、击键闪 0.42、`wfKeyPath`；新增 `wfLabelFont/wfBuildLabels` + `wf.cLabels`，wfDraw 末尾按 `litKeys` 重画 C 字（#6C7A8B / 亮 #083026 700）。
- **验证**：`_test_wf.js` 28/28（白键音条宽断言改 ×0.86/7%）、`_v31_wf_test.js` 29/29、`_v32_wf2_test.js` 20/20；Node 其余 9 个 + 真页面 11 个全过；截图 `_v331_wf_black.png`（黑键谱 61/63/66/68）目检通过。
- **版本 / 文档**：`_bump.py 0.33.1`（main.py ×27、index.html ×6）；前端 7,126 行（app.js 6,078 / index.html 375 / style.css 673）；`_doc_v331.py` 同步研发日志 / 技术说明书 / PDF / README / server README / 本文件；`_push_v331.py` 推送。

## 上一版 · 2026-12-21 · v0.33.0 踏板延音重做（撤循环拼接 → 更长自然衰减采样 + 真实样本末尾阻尼收尾）

- **用户反馈**：「延音变成嗡嗡嗡了、更突兀，音量根本没逐级减弱，一直一样大嗡嗡嗡」。
- **根因**：v0.31.1 的循环：合成钢琴 `|L` 冻结循环（非谐泛音循环缝相位对不上、RMS 恒定）；真实样本 45% 处 0.2 s 循环（5 Hz 锯齿）；弦乐循环点未对齐。
- **修法**：`buildSample(ctx,T,midi,secs)` 钢琴等自然衰减音色不循环，按需生成更长采样（0.5 s 粒度、≤6.5 s、32 kHz；键 `|<midi>|D<n>`）；`getSample(ctx,T,midi,secs)` 去 forceLoop；`voiceEnvPlan(peak,hold,rel,real,durPlay)` 4 事件（真实样本撑过采样：z=min(hold+rel,0.97×durPlay)、r=min(rel,0.6×z)、保持到 z−r）；`voiceLoopPlan(durPlay,noteLen,hold,hasLoop,real)` 只「非真实+hasLoop」循环；弦乐循环段谐波频率量化 `m_k·sr/N` 无缝；`voice()` 用 `buf.sampleRate` 算 loopStart/End、`src.stop` 取包络终点 + 0.06。
- **验证**：`_test_pedal.js` 42/42；`_v32_pedal_test.js` 17/17（不循环 / `|D40` 4.0 s 32 kHz / 波形 RMS 1 s 0.12–0.32×、2.5 s <0.05×、3.5 s <0.01× / 缝里起音 3.02 s / 真实样本 z=1.94、2.055 s，收尾 0.444、0.426 s / 弦乐缝 |d[le]−d[ls]|<0.01 峰值）；Node 10 + 真页面 10 全过。
- **版本 / 文档**：`_bump.py 0.33.0`（main.py ×27、index.html ×6）；前端 7,043 行（app.js 5,995 / index.html 375 / style.css 673）；`_doc_v330.py` 同步研发日志 / 技术说明书 / PDF / README / server README / 本文件；`_push_v330.py` 推送。

## 上一版 · 2026-12-21 · v0.32.1 修「关了瀑布流 / 试听键盘后找不到打开的按键」

- **根因**：`.vkbwrap.off{display:none}` 把标题栏里的 `#wfChk / #vkbChk` 一起藏了，且 `ps_wfOn / ps_vkbOn` 持久化记 0 → 刷新也回不来；关掉的键盘播放中仍被加 `.sticky`（空标题栏吸底）。
- **修法**：`style.css` `.vkbwrap.off` 改为只隐藏 `.wfcv/.vkb/.vkb-tip/.vkb-legend/.vkb-range`（`.off .vkbhead{margin-bottom:0}`、整块 `padding-bottom:11px`），标题栏与勾选框常驻；`app.js` `vkbSetOn` 关掉时 `classList.remove('sticky')`，`playNoteSequence` 加 `&& vkb.on` 才吸底。
- **验证**：`_v32_wf2_test.js` 新增 5 条 → 20/20（隐藏后勾选框标签宽 >60px 且勾选框 ≥10×10px 可见；`click()` 即恢复；键盘恢复后 88 键仍在；关掉去 sticky）；回归 `_v31_wf_test` 29/29、`_v30_vkb_test` 35/35、`_v22_live` 35/35、`_v32_pedal_test` 21/21。
- **版本 / 文档**：`_bump.py 0.32.1`（main.py ×27、index.html ×6）；前端 7,036 行（app.js 5,988 / index.html 375 / style.css 673）；`_doc_v321.py` 同步研发日志 / 技术说明书 / PDF / README / server README / 本文件；`_push_v321.py` 推送 12 文件。

## 上一版 · 2026-12-21 · v0.32.0 瀑布流 2.0（预渲染贴图渲染器 + 跟播提前排页）

- **用户反馈**：「瀑布流没有试听键盘好，太劣质了，而且还会莫名卡一下」。纯前端，后端只改版本号。
- **卡顿根因 / 修法**：① 旧 `wfDraw` 每帧 `shadowBlur=14`（在响音）+ 每音 `createLinearGradient` + 整幅背景渐变重建 + 每帧 `getElementById/getContext` → 全改离屏贴图：`wf.bg`（渐变底 + 黑键暗轨道 + 白键分隔 + C 八度线 + 命中区辉光 + 琴条上沿暗影）、`wf.strip`（立体 88 键条）、`wf.lit`（点亮键 ×4）、`wf.sprites`（`wfBuildSprites` 9 宫格音符 ×8，`wfDrawSpr` 纵向 3 段贴图）、`wf.glow`（径向柔光 ×2）、`wf.topFade`（30px）、`wf.hitGrad`；`wfDraw` 每帧只 `drawImage/fillRect` + 击键闪光 1 次 `wfRR`；`wf.cv/wf.ctx` 缓存；`wfTick` 原地压缩 `wf.act`。② 跟播翻页现场 ABCJS 同步重排 → 新增 `followWarmPages(fromBar)`（`playNoteSequence` 里 `followStart` 后调用；把起播小节往后 3 页每 60ms 分片 `paintPage`）。③ `.vkbwrap.sticky` 96% 不透明仍带 `backdrop-filter:blur(14px)` 压在每帧重绘的画布上 → 吸底态关掉。
- **视觉升级**：画布 300→380（≤640px 240）、`keyH` 44→64（≤640px 40）、`WF_SPEED` 150→170（矮画布 130）、`wf.speed` 动态；音符圆角立体渐变 + 顶部高光、在响音 active 贴图 + 落点柔光；点亮键贴图 + 起音 0.16 s 白色闪光；命中线横向渐变；顶部 30px 渐隐；琴键条立体渐变 + 顶受光 + 描边八度字。
- **测试**：`_v32_wf2_test.js` 真页面 15/15（CDP 打桩 `createLinearGradient/createRadialGradient/shadowBlur>0/getContext/#wfCv 查找` 密集谱播放 2.6s 全 0；wfDraw 均<3 / P95<6 / 最坏<12 ms；无 >250ms 帧；击键闪光 r 峰值 ≥ 稳态+25、0.24s 后 <170；顶 3px ≈ 背景色、60px 亮音符；长谱 ≥4 页 `followWarmPages(0)` 把 0/1/2 页 `_done`）；`_v31_wf_test.js` 改 380/64 断言 + `steady()` 加固起音当帧竞态 → 29/29×3；`_perf_wf.js` 探针 wfDraw 均 0.62→0.48 ms、P95 1.2→0.7、max 1.8→0.9；Node 12 个全过；真页面 `_v30_vkb_test` 35/35、`_v24_*` 16/16/16/33、`_v26_edit_test` 40/40、`_v27_test` 23/23、`_v29_features_test` 45/45、`_v22_live` 35/35、`_v32_pedal_test` 21/21；截图 `_v31_wf_idle/play/play2.png` 重拍。
- **版本 / 文档 / 推送**：`_bump.py 0.32.0`（main.py ×27、index.html ×6）；研发日志 / 技术说明书（头部 v0.32.0、前端 7,030 行、app.js 5,987 / index.html 375 / style.css 668、§3.7 瀑布流 2.0 条、§10.1 标题+v0.32.0 行）/ PDF / README / server README / 本文件；推送脚本 `_push_v320.py`（12 文件）。

## 上一版 · 2026-12-21 · v0.31.1 试听踏板延音自然衰减（循环延音 + 踩住期渐弱 + 按音高阻尼收尾）

- **用户反馈**：「试听有时候混响踏板断的很突兀，不自然，不像真刚那样自然衰减」。纯前端，后端只改版本号。
- **根因**：① 采样只有 1.25 s（合成）/ 2.0 s（真实），踏板 hold 被截到 0.98×采样长后硬接释放；② 增益顶在峰值直到抬脚才 0.32 s 掉到 0（像拔电源）；③ 释放时间一刀切 0.32 s；④ `pedalEnd(hs+0.03)` 换踏板缝里的起音被判没踩住；⑤ `src.stop` 9 s 上限。
- **改动**（`web/app.js`）：`buildSample(ctx,T,midi,forceLoop)` / `getSample(ctx,T,midi,forceLoop)`（缓存键 `|L`）按需给短衰减音色算 `flatA/flatB` 稳态循环段；`voice()` 重写：`hs/pe/pedSus/hold` 先算，`needLong` 决定取 `|L` 变体或真实样本 45% 处按缓冲内基频 `f/rate` 整周期循环（`loopStart/loopEnd` 按缓冲秒）；`pedalReleaseOf(midi)`；`hold ≤ 18 s`、`src.stop ≤ st+20 s`；新增纯函数 `mergePedalSpans(list,gap)`、`pedalEndAt(spans,t,catch)`（缝 ≤0.22 s 算踩住）、`voiceLoopPlan(...)`、`voiceEnvPlan(peak,pedSus,looped,hs,pe,hold,rel)`（循环踏板音：`lin peak@0.006 → exp 0.34×peak@decT(min(hold,0.35+0.85×段长)) → [exp 0.13×peak@hold] → exp 0→@hold+rel`）；`pedSpans` 构建改用 `mergePedalSpans(pedSpans,0.03)`，`pedalEnd(t)=pedalEndAt(pedSpans,t,0.22)`。
- **测试**：`_test_pedal.js` 43/43；`_v32_pedal_test.js` 真页面 21/21（CDP 给 `createGain/createBufferSource` 打桩抓真实增益事件与循环源：3 s 踏板短音 `|L` 循环、5 事件 @2.9/3.04/3.48 s、stop≥3.45 s、低音尾 0.444 s > 高音 0.228 s；缝 0.125 s 起音算踩住；踏板外 4 事件；真实 2.0 s 样本含变速 rate≈0.944 循环点 ls≈0.9 缓冲秒、整周期、stop≥3.9 s）；Node 回归 12 个全过；真页面 `_v31_wf_test` 29/29、`_v30_vkb_test` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test` 33/33、`_v26_edit_test` 40/40、`_v27_test` 23/23、`_v29_features_test` 45/45、`_v22_live` 35/35。
- **版本 / 文档 / 推送**：`_bump.py 0.31.1`（main.py ×27、index.html ×6）；研发日志 / 技术说明书（头部 v0.31.1、前端 6,845 行、app.js 5,805 / index.html 375 / style.css 665、§3.7 踏板延音条、§10.1 标题+v0.31.1 行）/ PDF / README / server README / 本文件；推送脚本 `_push_v311.py`（12 文件）。

## 上一版 · 2026-12-21 · v0.31.0 瀑布流试听（独立功能，与试听键盘并存）

- **用户要求**：「再加一个瀑布流试听和上一个区分开来，两个都保留，瀑布流做一个单独的功能」。纯前端，后端只改版本号。
- **改动**：`web/index.html` 在 `#vkbWrap` **上方**新增 `#wfWrap`（`#wfChk` 开关 + `<canvas id="wfCv">`）；`web/style.css` 新增 `.wfcv`（100%×300px，≤640px 220px）；`web/app.js` 新增 §7.7：`WF_SPEED=150`、`wf` 状态、`wfKeyGeom(W)`、`wfNoteRect(ev,rel,hitY,speed,geom)`、`wfRR`、`wfBuildStrip`、`wfResize`、`wfDraw(rel,preview)`、`wfPreviewEvs`（`playbackTimeline()+buildEvents()`）、`wfDrawIdle`（失败 180ms 重试）、`wfArm/wfClear/wfTick/wfSetOn/wfRender/wfInit`（ResizeObserver）。钩子：`followStart` tick 加 `wfTick`、`startPlayback` 加 `wfArm`、`stopAudio` 加 `wfClear`、`renderScore` 两处加 `wfRender`、`initUI` 末加 `wfInit`；localStorage `ps_wfOn`。
- **坑**：① 预览最初用 `state.notes.start/dur` 当秒（其实是网格刻度）→ 改用 buildEvents；② 首次布局前画布 0 宽 → ResizeObserver + 重试；③ 瀑布流必须放键盘上方，否则被 sticky 键盘盖住。
- **验证**：`_test_wf.js` 28/28、`_v31_wf_test.js` 真页面 29/29；`_v30_vkb_test` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test` 33/33、`_v26_edit_test` 40/40、`_v27_test` 23/23、`_v29_features_test` 45/45、`_v22_live` 35/35（首播进度检查改轮询）；Node 9 个全过；截图 `_v31_wf_idle.png` / `_v31_wf_play.png` / `_v31_wf_play2.png`。
- **版本 / 文档 / 推送**：`_bump.py 0.31.0`（main.py ×27、index.html ×6）；研发日志 / 技术说明书（头部 v0.31.0、前端 6,766 行、app.js 5,726 / index.html 375 / style.css 665、§3.7 瀑布流条、§10.1 标题+v0.31.0 行）/ PDF / README / server README / 本文件；推送脚本 `_push_v310.py`。

## 上一版 · 2026-12-21 · v0.30.1 试听键盘：固定 88 键 + 重复音重击脉冲

- **用户反馈**：「要 88 键的可视化，弹重复音的时候不明显容易让人以为是一直按着」。纯前端，后端只改版本号字符串。
- **改动**：`web/app.js` §7.6 —— `VKB_LO=21 / VKB_HI=108`，`vkbRangeOf()` 恒返回 `{lo:21,hi:108}`；`vkbRender()` 输出 `<div class="vkb-in">` 内 88 键（52 白 36 黑，白键 `100/52%` 均分，黑键压交界），`#vkbRange` 文案 `88 键 · A0 – C8`；新增 `vkbPulse(midi)`（remove `hit` → `void offsetWidth` → add `hit`）；`pianoTick` 在推入事件时 `started[ev.midi]++`，亮灭 diff 后对本帧新起音且仍在亮的 midi 调 `vkbPulse`。`web/style.css`：`.vkb{overflow-x:auto}`、`.vkb-in{min-width:780px}`、`@keyframes vkbHit`（0.19s 下沉 2.5px + `scaleY(.955)` + `brightness(2.05)` → 1）、`.vkb .pk.hit`、`.pk{transform-origin:50% 0}`。
- **验证**：`_test_vkb_range.js` 30/30、`_v30_vkb_test.js` 真页面 35/35（含重复音 MutationObserver hit ×2、`vkbHit` keyframes、换含 C1/C7 谱仍 88 键）；旧回归 Node 9 个 + 真页面 7 个全过；截图 `_v30_vkb_idle/play/sticky.png` 巡检 88 键与吸底。
- **版本 / 文档 / 推送**：`_bump.py 0.30.1`（main.py ×27、index.html ×5）；研发日志 / 技术说明书（头部 v0.30.1、app.js 5,402 / style.css 656、§3.7 试听键盘条、§10.1 标题+v0.30.1 行）/ PDF / README / server README / 本文件；推送脚本 `_push_v301.py`（含 `_test_vkb_range.js`、`_v30_vkb_test.js`）。

## 上一版 · 2026-12-21 · v0.30.0 可视化试听键盘（虫虫钢琴式「试听到哪亮哪个键」）

- **用户要求**：「加一个可视化试听弹琴，和虫虫钢琴那样试听到哪里就弹哪个键」。纯前端，后端零改动。
- **改动**：`web/index.html` `#paper` 下新增 `#vkbWrap`（`#vkbRange` / `#vkbChk` / `#vkb`）；`web/style.css` 追加 `.vkb*` 与 `.vkbwrap.sticky`；`web/app.js` 新增 §7.6：`VKB_WHITE`、`vkb` 状态、`vkbRangeOf(notes)`（全曲音域、两端 ≤1 八度余量、C–C 对齐、≥3 八度、12–108）、`vkbRender()`（29–57 白键 + 0.62 宽黑键，`data-m` = midi，`vkb.el[midi]`）、`vkbSetKey/vkbClear/vkbArm`、`pianoTick(rel)`（`idx/cur` 双指针；`next[midi]=1|2|3` 差异 toggle `on/hr/hl`；`handLevels()<=0.001` 跳过）、`pianoTap(midi)`（当前音色试音 0.32 增益）、`vkbInit/vkbSetOn/vkbTapFlash`。钩子：`synth.keyEvs:null`；`startPlayback` 由 `evs` 生成 `synth.keyEvs = {t, e:t+max(0.14,dur), midi, hand}`（`evHand(e)`）+ `vkbArm()` + `#vkbWrap.sticky`；`followStart` tick 加 `pianoTick(ctx.currentTime - t0)`；`stopAudio` 清 `keyEvs` / 去 `sticky` / `vkbClear()`；`renderScore` 两处 return 前 `vkbRender()`；`initUI` 末 `vkbInit()`。全部 `typeof fn === 'function'` 保护。
- **踩坑（已记研发日志）**：吸底态最初带 `backdrop-filter: blur(16px)`，Edge headless `--disable-gpu` 软件栅格下把主线程拖住 → `_v22_live` 起播 700ms 后 AudioContext 时钟只走 0.01s（进度条=0）；去掉 blur 改不透明底 `#0B1322`。A/B 证明 v0.29.1 旧包在机器有负载时同一条也会偶发（环境敏感），但吸底条不用 blur 对低端机更省。
- **验证**：`_test_vkb_range.js` 24/24（音域 10 + 不变量网格；`pianoTick` 14）；`_v30_vkb_test.js` 真页面 28/28；截图 `_v30_vkb_idle.png` / `_v30_vkb_play.png`；`_v30_stick.js` 吸底 bottom=895=ih-10；回归 Node events 25/25、playback 32/32、legato 15/15、hand_ui 19/19、hand_span 21/21、tuplets2 11/11、v29_hand_parity 31/31；真页面 v24_live_regress 16/16、v24_export 16/16、v24_cancel 33/33、v26_edit 40/40、v27 23/23、v29_features 45/45、v22_live 35/35（含 2 次环境性超时复现）。后端零改动未重跑 Python 套件。
- **版本 / 文档 / 推送**：`_bump.py 0.30.0`（main.py ×27、index.html ×4→5）；研发日志 / 技术说明书（头部 v0.30.0、前端 6,407 行、app.js 5,395 / index.html 364 / style.css 648、§3.7 试听键盘条、§10.1 标题+v0.30.0 行）/ PDF / README / server README / 本文件；推送 `_push_v300.py`（含 `_test_vkb_range.js`、`_v30_vkb_test.js`）。

## 上一版 · 2026-12-20 · v0.29.1 大检查修复（3 处真问题）

- **用户要求**：「大检查一遍」。全量 Python / Node / 真页面回归全过 + 截图巡检新控件无错位，额外查出并修复：
  - `insertNoteAfter/insertRestAfter`：后移 `start` 时同步 `tb += gap`；当前音在 `trip`/`tupl` 组内时插入整组之后（`grpEnd`），不劈开连音。
  - 延时重播竞态：AB 循环 130ms、整曲循环 160ms、`onABChanged`、变速、换音色、真实音色、循环勾选等所有 `setTimeout(playNoteSequence)` 统一记 `synth.loadToken` 并回调校验，间隙内停止/换谱不再自动重起。
  - 前端 `normHandSpan` 改为 `<=0→14`、否则夹 8..24，与 `hands.norm_span` 逐值一致（新增 10 个归一值 parity 测试）。
  - 曲谱库 5 条 `abc/abcMap/jianpuSvg/musicxml` 已按 v0.29 排版重渲染（`_rerender_lib_v280.py`）。
- **验证**：`_v29_features_test.js` 45/45、`_test_v29_hand_parity.js` 31/31；回归 JS 全过、真页面 v27 23/23/v22_live 35/35/v24_* 全过、Python scores/hand_span/v29_api 6/6/jp_overlap 16/16/edit_consistency 全过、剩余全量 `_batch_collide`/`_batch_hand_modes` 66/66/`_audit` 等全过；健康 `0.29.1 pianoWarm=ready busy=False`。推送 `_push_v291.py`。

## 上一版 · 2026-12-20 · v0.29.0 手型跨度/手动锁定 + 制谱级改谱 + A–B 循环慢练

- **用户要求**：「1 2 3 都在这一轮补了」：① 手动改左右手 + 手型跨度可选（8 度手极限 9 度，默认 14 半音）；② 改谱像制谱软件（插音/休止、复制粘贴小节、多选批量）；③ 练习向试听（A–B 小节循环 + 速度慢练）。
- **手型跨度**：`server/hands.py` 重写 `split_hands(notes, hand_span=14)`，新增 `HAND_SPAN_MIN=8`、`HAND_SPAN_LIMIT=24`、`norm_span()`、`fix_of()`（`fixHand` 1 右 / 2 左）；基准归属尊重锁定，同刻评分用 `span_max=norm_span`、`comfort=max(0,span_max-2)`，枚举 cut 后 `_apply_locks` 强制写回，三连音多数决只改未锁定音；无锁默认 14 与旧算法逐位一致。`jianpu.render_jianpu(..., hand_span=0)`、`xml_gen.build_score_xml(..., hand_span=0)`、`main.build_abc/build_musicxml/hands_of` 全透传；`PrintIn/RebuildIn.handSpan`；`api_jianpu_print` notes 白名单加 `fixHand`；`api_rebuild` 保留/保存/回传 `handSpan`。前端 `state.handSpan=14` + `ps_handSpan` + `normHandSpan/setHandSpan/switchHandSpan`（切换先停播、重排后从 `.follow.bar` 重起），`splitHands(notes, spanMax)` 逐位镜像；`#handSpanSel` 12/14/16/18（7/8/9/10 度手）。
- **改谱增强**：`editClip`；helpers `barLenUnits/cloneNote/selStarts/isMultiSel/selBarOr0`；`#noteEdit` 新增 `.ne-hand`（hand:2/0/1 + `#neHandNow`）、`#neBatch`（多选跨时刻显示 batch:down/up/oct-/oct+/dur2/durHalf/hand0/1/2）、`.ne-barops`（ins/rest/copy/paste/pasteNext）；函数 `setNoteHand/batchEditHand/batchShiftPitch/batchScaleDur/insertNoteAfter/insertRestAfter/copyBar/pasteBar/deleteSelectedNotes`（pasteBar 重分配 `trip` 组号、平移 `tb`；插音/休止清新音连音残留字段）；`scoreClick` Shift+点多选。
- **A–B 循环**：`synth.loopPass`；`abLoopRange(tm,bars,a,b)/getABRange/syncLoopFromAB/onABChanged`；`playNoteSequence` AB 模式自动落 A、过滤/截断 B 小节线外音、禁末尾回退；`pump` 到 B 末尾 clearInterval→`loopPass++`→`stopAudio()`→130ms 后从 A 重播；`#abBox/#loopA/#loopB`，输入合法自动勾 `#loopChk`。
- **遮挡收尾**：`_test_jp_overlap` 发现 `06d90d` 右手 1 处 `♭` 贴前音（`_place_bar` min gap 2px 经 squeeze 后不足）；把列间最小间隙 `GAP*0.5`→`GAP*0.75`（3px），16/16 全 0。
- **验证**：新增 `_test_v29_hands.py` 全过、`_test_v29_api.py` 6/6、`_test_v29_hand_parity.js` 21/21、`_v29_features_test.js` 41/41（Edge CDP 真页面，最后循环重起检查改 waitFor 1.5s）；回归 `_v26_edit_test` 40/40、`_v27_test` 23/23、`_v22_live` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test` 33/33；Node `_test_events` 25/25、`_test_playback` 32/32、`_test_legato` 15/15、`_test_hand_ui` 19/19、`_test_hand_span` 21/21、`_test_tuplets2` 11/11、`_test_schedule`/`_test_split` 通过；Python `_test_hand_mode`/`_test_left_api`/`_test_scores`/`_test_edit_consistency` FAIL 0、`_test_hand_collide` 0、`_test_hand_span` 通过、`_test_v27_api` 7/7、`_test_jp_overlap` 16/16、`_test_print_pages`/`_test_midi_vel_jianpu`/`_test_tuplets`/`_test_jianpu_tempo` 12/12/`_test_rebuild_tempo` 7/7/`_test_ornaments`/`_test_jp_left` 通过；健康 `0.29.0 pianoWarm=ready busy=False`。
- **版本 / 文档 / 推送**：`_bump.py 0.29.0`（main.py ×22、index.html ×4）；研发日志/技术说明书（头部 v0.29.0、后端 6,424 / 前端 6,045、hands.py 184 行、手型段、§10.1 标题+v0.29.0 行）/PDF/README/server README/本文件；推送脚本 `_push_v290.py`。

## 最新 · 2026-12-19 · v0.26.2 全量体检（`server/jianpu.py` + 测试）

- **用户要求**：「大检查一遍有问题立马改」。
- **修复 1 — 和弦符号重叠**：542ed2 首行 `Abmaj7`+`Dm7b5`、`Emaj7`+`Cm` 叠字。`server/jianpu.py` 新增 `_text_w(s, fs=12.5)` 估宽；`emit` 每行维护 `chord_right`，后一个和弦 `cx < chord_right+7` → `cx = chord_right+7`，`if cx + cw > width - mr: cx = max(cx, width - mr - cw)`（只右推不回退）；`chord_right = cx + cw`。`_test_jp_overlap.py` 增 `CHORD_RE`/`chord_hits()` 第 5 类检查 `chord×chord`，13/13 仍全过；曲谱库 4 条重渲染（542ed2 100 个和弦重新落位，`Abmaj7` 103.9 → `Dm7b5` 154.4）。
- **修复 2 — 过期测试**：`_test_midi_vel_jianpu.py` 改为现行规格（简谱 SVG 无 `>(pp|mp|mf|f|p)<`；notes vel 40/110 保留；MusicXML 有 `<dynamics>` p·ff），通过。
- **全量体检（全绿）**：Python `_test_hand_collide`(五项 0) `_batch_collide`(0) `_batch_hand_modes`(66/66) `_test_print_pages` `_test_hand_mode` `_test_edit_consistency` `_test_scores` `_test_autosave` `_test_noise_gate`(0/10) `_v24_cancel_api`(15/15) `_test_jp_overlap`(13/13) `_test_left_api` `_test_jp_left` `_test_ornaments` `_test_tuplets` `_test_jianpu_tempo`(12/12) `_test_midi_vel_jianpu` `_test_rebuild_tempo` `_test_rebuild12` `_test_user_midi_render` `_test_tmp_cleanup` `_test_tempo`；Node `_test_events` 25/25 `_test_hand_ui` 19/19 `_test_playback` 32/32 `_test_legato` 15/15 `_test_tuplets2` 11/11 及其余全过；真页面 `_v22_live` 35/35 `_v24_cancel_test` 33/33 `_v24_live_regress` 16/16 `_v24_export_test` 16/16 `_v26_edit_test` 40/40；`_audit.py` 无 ✗；`/api/scores` 4 条 `jianpuSvg` 全部新版几何 0；`uv.err` 无异常。
- **版本 / 文档**：`_bump.py 0.26.2`（main.py ×19、index.html ×4）；研发日志/技术说明书（头部、§0 后端 6,250、§3.8.1 新增、§10.1 标题+行）/PDF/README/server README/本文件；后端重启健康 `0.26.2 pianoWarm=ready busy=False`；推送 `_push_v262.py`。

## 最新 · 2026-12-19 · v0.27.0 移调 + 简谱每行小节数 + 简谱长图 PNG（对标 GitHub dolce / Lingfeng 后首批）

- **用户要求**：「继续开发功能，在 GitHub 上找找」。GitHub 调研 `lodebar2026/dolce`、`li-Ko-Ko/Lingfeng` 后挑三项实现（详见 `研发日志.md` v0.27.0）。
- **全曲移调**：`web/app.js` `MAJOR_KEY_BY_PC` / `MINOR_KEY_BY_PC`（与 `main.py` `MAJOR_KEYS`/`MINOR_KEYS` 一致）、`keyNameToPc`、`transposeChordLabel`（根音+性质+斜杠低音；降号调拼 ♭、升号调拼 ♯）、`updateTrShow`、`transposeScore(semis)`（midi 21–108 夹边；清 `editSel/editCur/editHist/editRedo` 并关面板；在播先 `stopAudio()`；走 `rebuildScore`）；`index.html` 移调组 `#trDown/#trShow/#trUp`。
- **简谱每行小节数**：`server/jianpu.py` `render_jianpu(..., bars_per_line=0)`，自动 `_pack_lines` 后按 `_bpl` 切行，超 `avail` 自动 `_j-=1` 不退版心；`main.py` `RebuildIn/PrintIn.barsPerLine`、rebuild 写库与回传 `barsPerLine`；前端 `state.barsPerLine` + `#jpBarsSel`（自动/4/6/8）+ `ps_jpBars` + `switchJpBars`，`applyBackendResult` 补重排条件加 `_dbars`。
- **简谱长图 PNG**：`#btnJpPng` → `exportJpPng()`：`#jpView svg`（兜底 `state.jianpuSvg`）→ XMLSerializer → Image → 2× canvas → `toBlob('image/png')` → `${title}_简谱长图.png`。
- **顺手修的老 bug**：老库条目 `result.keyFifths=None`（ba20ba G / c66f66 Eb）会让前端当成 0 个升降号；`applyBackendResult` 非数字时按 `keyName` 反查表兜底。
- **验证**：新增 `_test_v27_api.py` 7/7、`_v27_test.js` 23/23；`_test_jp_overlap.py` 13/13；回归 `_v26_edit_test` 40/40（版本断言改为通用 `/0\.\d+\.\d+/`）、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test` 33/33、`_v22_live` 35/35；Python `_test_hand_mode` / `_test_left_api` / `_test_scores` / `_test_edit_consistency` FAIL 0、`_test_print_pages` / `_test_midi_vel_jianpu` / `_audit` 通过。
- **版本 / 文档**：`_bump.py 0.27.0`（main.py ×19、index.html ×4，main.py 内共 22 处 0.27.0）；研发日志/技术说明书（头部、§0 后端 6,270 / 前端 5,505、§3.8.1、§10.1 标题+行）/PDF/README/server README/本文件；后端重启健康 0.27.0；推送 `_push_v270.py`。

## 最新 · 2026-12-19 · v0.28.0 左右手分配按手型跨度（8 度手、极限 9 度 = 14 半音）

- **用户要求**：「优化一下分配逻辑，我是 8 度手极限 9 度」。
- **核心**：`server/hands.py` 重写 `split_hands`（142 行）：旧的 `hand_of` 基准归属保留（≥62 右 / ≤54 左 / 55–61 跟上一个 / 同刻各自判），再按起音时刻分组，维护每只手在按音（`active[h] = (end, midi)`，`end > st`），枚举 `cut`（低音给左手、高音给右手）+ 基准候选，整数代价：同刻跨度 >14 硬罚 1e6/半音、新音+在按音合并 >14 罚 2000/半音、>12 罚 4/半音、左手 >58 / 右手 <58 罚 5/半音、改基准罚 10/音、分界缝隙减 1/半音；三连音整组同手照旧。普通单音和正常和弦基准即最优原样不动。
- **前端镜像**：`web/app.js` `splitHands` 同一套整数代价（源码内 `MAX_SPAN = 14, COMF = 12`，不新增外部常量，保证 `_test_events` / `_test_playback` 的 grab 代码仍可独立运行）；`web/index.html` `handModeSel` 提示补 8 度 / 9 度说明。
- **效果**：4 条曲谱库同刻跨度超限 145 → 0（c66f66 6→0、ba20ba 2→0、542ed2 6→0、531e44 131→0）；按住不放的冲突 c66f66 45→4、ba20ba 26→3、542ed2 47→4、531e44 23→27；改动音数 26 / 17 / 27 / 151；拆分例：A1+A2+A3 → 左 A1+A2 / 右 A3，G3+F#4+F#5+A5 → 左 G3+F#4 / 右 F#5+A5，C2 按住 + G3 → G3 改右。`split_hands` 耗时 4–35 ms。
- **缓存**：`_rerender_lib_v280.py` 用 `/api/rebuild` 重出 4 条曲谱库的 `abc / abcMap / jianpuSvg / musicxml`（notes 等原样保留）。
- **验证**：新增 `_test_hand_span.py` 全过、`_test_hand_span.js` 19/19（后端 vs 前端 4 曲谱 MD5 逐位一致）；`_test_events` 25/25、`_test_playback` 32/32、`_test_legato` 15/15、`_test_hand_ui` 19/19、`_v22_live` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v26_edit_test` 40/40、`_v27_test` 23/23；Python `_test_hand_mode` / `_test_left_api` / `_test_scores` / `_test_edit_consistency` FAIL 0、`_test_hand_collide` 0、`_batch_collide` 失败 0、`_batch_hand_modes` 66/66、`_test_jp_overlap` / `_test_print_pages` / `_test_midi_vel_jianpu` / `_test_v27_api` 7/7 / `_audit` 全过。
- **版本 / 文档**：`_bump.py 0.28.0`（main.py ×22、index.html ×4）；研发日志/技术说明书（头部 v0.28.0、后端 6,356 / 前端 5,570、hands.py 142 行、§左右手判据补 v0.28.0、§10.1 标题+行）/PDF/README/server README/本文件；后端已重启健康 `0.28.0 pianoWarm=ready`；推送 `_push_v280.py`。

---

## 上一版 · 2026-12-19 · v0.26.1 简谱遮挡与延音弧修复（仅 `server/jianpu.py`）

- **用户反馈**：截图圈和弦列「遮挡问题还没解决」，且「那个线跳来跳去很不好看」。截图对应曲谱库 531e44（`gridSubdiv=8`，渲染要传 `sub=8` 才复现）。
- **根因**：固定 `CHORD_GAP=22` → 上层数字下加点压进下层数字、下层数字上加点撞上层；`it.x` 是数字左缘而 ♭ 画在 `x-1` 左侧、`_place_bar` 间距没算下一个音的变音 → 「6♭」；每层下加点都加 `8+under*4.6+6` 偏移掉进下层；相邻同音（含和弦列）都画「列顶弧」+ 连奏补全后同音重击也成弧 → 3 音列顶/2 音列顶差 22px 成锯齿满页瀑布（虫虫《白龙马》《红豆》和弦重复列不画弧）。
- **修复**：`_row_gap(it,i)`/`_layer_off`/`_layer_y` 行距按每层上/下八度点自适应（无点 22、1 个下加点 34.2、两边带点 37.9、多点多层 40–50），`_draw_item/_up_extent/_dn_extent/_tie_y`/倚音/装饰音/连音记号全走 `_layer_y`；上层下加点贴本层 cy+12.5，只有最低层绕减时线；`_acc_pad/_digit_x/_center` 变音盒模型（`it.x` = 含 ♭ 盒左缘，数字从 `x+ACC_W` 起；`_place_bar`/`_beam_runs`/连音等距/倚音避让/延音弧用 `_digit_x/_center`）；小节内与跨小节延音弧只连「单音→单音同 midi」（`len(digits)==1` 两端；`carry` 只记单音行）→ 等高小拱。曲谱库 4 条 `jianpuSvg` 已重渲染写回（`_jp_rerender_lib.py`）。
- **实测**：新 `_test_jp_overlap.py` 13/13（4 曲谱×3 hand + 合成和弦：点×数字 0、♭×数字 0、数字×数字 0、延音弧 y1==y2 全过）；`_test_hand_collide` 三模式五项 0、`_batch_collide` 0、`_batch_hand_modes` 66/66、`_test_print_pages` 装得下、`_test_hand_mode`/`_test_edit_consistency`/`_test_scores` FAIL 0；`_v26_edit_test.js` 40/40（版本断言 `/0\.26\.\d+/`）、`_v24_live_regress` 16/16、`_v24_export_test` 16/16（版本断言 `/0\.\d+\.\d+/`）；`_bump.py 0.26.1`，后端已重启健康 `0.26.1 pianoReady=true busy=false`。文档：研发日志/技术说明书（§3.8.1 新增、§10.1 两行）/PDF/README/server README 已更新。
- **已推送**：`_push_v261.py` 12/12 回读一致（含 jianpu.py、main.py、index.html、文档 PDF、_test_jp_overlap.py 与三个改了版本断言的回归脚本）。向用户汇报并让其 Ctrl+F5。

---

## 上一版 · 2026-12-19 · v0.26.0 专业改谱面板（屏幕钢琴键 / 时值格子 / 和弦逐音 / 调号）

- **用户反馈**：「现在改谱就是最简单的，不能精准改音，只能改时值那些，不能像来音制谱那些软件一样改谱」。
- **改动（纯前端 `web/app.js` + `style.css` + `index.html`；后端无逻辑改动）**：`#noteEdit` 372px 面板；2 个八度屏幕钢琴键（`#neKbd`，`.ne-key.wk/.bk`，`data-m`=midi，`.on` 当前音 / `.ton` 同和弦音，`kbdLo` 24..84 每次 ±12，打开居中当前音）；`♭−1 ♯+1 −8ve +8ve`；时值格子 `data-op="dur:<f>"`（f=4/2/1/0.5/0.25/0.125 → `round(gsub()*f)`）+ `dot`（×1.5）+ 头部 `#neWhere` 显示「第 N 小节 · 右/左手 · 附点八分音符」；和弦 chip `data-op="chip:<音符索引>"` + `add`（+12，超 108 改 −12）+ 删单音（剩单音面板不关、再删才关）；调号 `#neKey`（`KEY_OPTS` value ASCII `Eb`…显示 `♭`；小调不在表里动态插 `1=Cm（当前）`）；撤销/重做 `editHist`/`editRedo` 各 24 步，快照 `{notes,timeSig,keyName,keyFifths}`，`applyBackendResult` 换谱清栈 + 关面板；面板不关连续调：`setPitchTo/setDurTo/addChordTone/deleteSelNote` → `refreshEditor()` → `rebuildSoon(msg, refreshEditor)`（`rebuildScore` 忙时 return，故忙则 90ms 重试）；`rebuildScore(msg, silent, autoSave, done)` 新增第 4 参 done。**当前编辑音记音符索引 `editCur`（不是排序位置 `editSub`）**——按位置记会在 +8ve 排序翻转后删错音（测试抓到的真 bug）；`scoreClick` 设 `editCur=-1`，`addChordTone` 设 `editCur=新索引`，删音后索引重映射并指回最低音。`#editTip` 文案更新。
- **实测**：`_v26_edit_test.js` **40/40**（Edge CDP 真页面）；Node 7 个全过；`_v22_live` 35/35、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v24_cancel_test.js` 33/33、`_v24_cancel_api.py` 15/15；`_audit` 0 ✗；`_test_edit_consistency` / `_test_scores` FAIL 0。v24 回归脚本里写死的 0.24.2 版本断言已改通用 `0.x`。
- **版本 / 文档**：`_bump.py 0.26.0`；研发日志 / 技术说明书（头部、§0 前端 5,297、§3.8 重写、§10.1 行）/ PDF / README / server/README / 本文件；推送 `_push_v260.py`。
- **调试脚本**：`tmp/_v26_editor_block.js`（面板源码块）、`_v26_patch.py`（替换 app.js 段 + 补丁）、`_v26_fix1.py`（editCur 修复）、`_v26_panel_shot.js`（截面板图 `_v26_panel.png`）、`_v26_edit_test.js`。

---

## 上一版 · 2026-12-19 · v0.25.0 专业简谱（对照虫虫钢琴整版重排）

- **用户反馈**：「简谱还是达不到专业的水平，专业谱面只有五线谱，要虫虫钢琴那种级别的简谱排版」。
- **改动（只动 `D:\拾谱\server\jianpu.py`，前端零改动）**：
  - 字体 `FONT = "'Helvetica Neue', Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif"`（`wrap()` 的 `font-family`），数字 `font-size="20" font-weight="600"`、变音 12.5/500。
  - 页眉：标题居中 22px/700（>18 字 19px）+ 副题「简　谱」letter-spacing 3 + 左 `1=X　4/4　♩=BPM` + 右 `拾谱 PICKSCORE`；`header_h = 100 if title else 68`、`cont_top = 48` 续页「（续）」。
  - 系统级：小节线每行只画一次、贯穿 `sys_top..sys_bot`；行首左边界竖线；段首 `sec_start` 双细线；**终止线只画全曲最后一小节**（细 1.1 + 粗 3.2）；`two_rows` 大括号包 `sys_top..sys_bot`；行首小节号 `(a+1)` 10.5px 浅灰 `ml-30` 右对齐 `sys_top+12`。全 SVG 不出现 `stroke-width="2"`（`_test_hand_mode` / `_test_left_api` 断言）。
  - geo 7 元组 `(top, gap, bot, r_up, has_r, has_l, l_up)`；`lead = 8 + lead_ch(16 if chords) + lead_tm(14 if _tm_map or sec_start)`；`top = lead + r_up + 8`（无右手 `lead + l_up + 8`）；`gap = r_dn + l_up + 18`；`line_h = t+g+b + (26 if g>0 else 20)`；`lane_ch = sys_top-7`（和弦 12.5/600 ink .82）、`lane_tm = sys_top - (23 if chords else 7)`（段落字母 accent；`rit./accel.` 同级或再上 14）。**坑：`geo.append` 第 4 项必须是 `r_up` 本身，不能 `max(r_up, l_up)`**（否则单行右手系统的 `sys_top` 被左手和弦顶到半空、和弦压页眉）。
  - 延音弧：删 `_arc_y_at`，新增 `_tie_y(it, yy, layer) = cy - 17`（该层带八度点 `cy-16-6.2*min(o,3)`）与 `_tie_path`（同高对称拱 `h=clamp(6,span*0.45,13)`；跨层 `|Δy|>7` 改桥形两控制点在高端点上方 `h=clamp(5,span*0.28,10)`）；非列顶 tie 统一画列顶、按 (la,lb)/lb 去重；跨小节 `carry` 按 midi 记 `(x+DIGIT_W/2, _tie_y)`；同小节相邻 `pv.end==cu.start` 且 `set(pv.midi)&set(cu.midi)`。
  - 减时线：`_beam_runs(items) -> [(level, x1, x2)]`：lv0 把同小节首尾相接（`abs(next.start-prev.end)<1e-6`）的 `under>=1`（含休止 0）连成通长线，lv1/2 按 `beat` 分组且相接；`_draw_item(..., draw_under=False)` 后统一画 `y+8+lv*4.6`、`stroke-width="1.4"`。
  - 力度记号不再上简谱（`dyn_carry` 仍在但恒空；五线谱/MusicXML 不动）。
  - 常量：`CHORD_GAP 26→22`、`ACC_W 7.5→9`、`DASH_W 21→22`、`DOT_W 8→7`、`GAP 4.5→4`、`PAD 9→8`、`BAR_GAP 7→6`；`_up_extent` 八度点 `n*CHORD_GAP+17+6.2*(min(octu,3)-1)+2`、倚音 `n*CHORD_GAP+25`、orn 30、trip 27；`_dn_extent` `8+under*4.6+2`、下加点 base `8+under*4.6+6`（无减时线 12.5）+ `6.2*(min(octd,3)-1)+1.8`；三/五连音数字 `yy - max(_up_extent(g)) - 3`。
  - 曲谱库 4 条 `result.jianpuSvg` 已用新版重渲染写回（`tmp/_jp_rerender_lib.py`）。
- **验证**：`_test_hand_collide` 三模式五项碰撞全 0；`_batch_collide` 24 样本全 0；`_batch_hand_modes` 66/66；`_test_print_pages`（4 页 / 1 页 / 1 页）装得下；`_test_hand_mode` / `_test_left_api` / `_test_edit_consistency` / `_test_scores` / `_test_autosave` / `_test_noise_gate` / `_test_tmp_cleanup` FAIL 0；`_v24_cancel_api` 15/15；`_audit` 0 ✗；Node 7 个全过（events 25/25、tuplets2 11/11、hand_ui 19/19、playback 32/32、midi_regress 10/10、legato 15/15）；`_v22_live` 35/35、`_v24_live_regress` 16/16。
- **调试脚本**：`tmp/_jp_shot.py`（曲谱库条目导出 `_jpnew_{后6}.html`）、`tmp/_jp_inspect.py`、`tmp/_jp_crop.py`（PIL 裁剪放大）、`tmp/_jp_patch.py`（本次 emit 段替换脚本）、`tmp/_jp_rerender_lib.py`。
- **版本 / 文档**：`_bump.py 0.25.0`（main.py 19 处 + index.html 4 处）；研发日志 v0.25.0 段、技术说明书（头部 0.25.0、§0 规模 6,152 / 4,994、§3.6 专业简谱整节重写、§10.1 标题 v0.20.7 → v0.25.0 + 新行）、PDF 重出、README、server/README、本文件；推送 `_push_v250.py`。
- **未决**：无（用户「专业谱面只有五线谱」若后续想要独立「出版级五线谱视图」再议；目前「专业谱面」tab 即 Verovio 五线谱）。

---

## 上一版 · v0.24.2 取消转谱任务 + 取消后重拖不等待

- 后端 `JobCancelled(BaseException)` + `PROG[job]["cancel"]` + `POST /api/cancel`（499）；前端 `JOB{seq,cur}` + `#btnCancelJob` + `cancelActiveJob` + `pipeGen` + 拖新文件自动取消旧的 + 409 排队 1.2 s 可取消。`_v24_cancel_api` 15/15、`_v24_cancel_test.js` 33/33、`_v24_live_regress` 16/16、`_v24_export_test` 16/16、`_v22_live` 35/35。已推送 13/13。