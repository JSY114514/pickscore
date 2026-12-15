# 拾谱 PICKSCORE v0.11.1

声音 → 五线谱（MusicXML / ABC / MIDI）+ 专业简谱（SVG）+ 出版级印刷谱（Verovio，A4 分页）。本地跑，不上传云端。

v0.11 的主线：**把时间轴修准**。MusicXML 改成按十六分格自建（不走 music21），133 小节全为 4.000 拍、全曲 532 拍，Verovio 0 warning、6 页；跟播换算改成问内核 ms/拍，逐音命中 432/434；播放器接上 97 条踏板区间（延音到抬脚）+ 更长的混响尾巴；翻页改成预排，不再堵主线程。

## 版本记录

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

双击 `D:\拾谱\server\启动.bat`（桌面快捷方式「拾谱（本地）」）：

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
| POST | `/api/rebuild` | JSON：`notes`、`bpm`、`keyName`、`keyFifths`、`timeSig`、`title`、`pedals`、`musicxml` → 重排后的 `abc`、`abcMap`、`jianpuSvg`（可选 `musicxml`）；供前端点谱改音实时刷新 |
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