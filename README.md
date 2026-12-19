# 拾谱 PICKSCORE

**把声音，排成谱。** 弹过的东西，不该只留在空气里。

本地运行的钢琴听写与制谱工具：把 **音频 / MIDI / 抖音视频链接** 转成可看、可听、可改、可打印的 **五线谱 + 数字简谱**。全程离线，不上传云端。

[![27 秒演示](https://img.shields.io/badge/%E2%96%B6-27%20%E7%A7%92%E6%BC%94%E7%A4%BA-1f6feb)](docs/assets/demo.mp4)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.11](https://img.shields.io/badge/Python-3.11-3776ab.svg)](INSTALL.md)
[![local](https://img.shields.io/badge/100%25%20%E6%9C%AC%E5%9C%B0-%E4%B8%8D%E4%B8%8A%E4%BC%A0-2ea043.svg)](#能力边界)

**识谱准确度 0.9912**（起音 F1，3 首真值曲目共 9292 音全量比对，其中 2 首为 Google MAESTRO 实录）· 单机 CPU 可跑 · Windows / macOS / Linux

<p>
  <a href="docs/assets/demo.mp4"><img src="docs/assets/demo_poster.jpg" width="270" alt="拾谱宣传片"></a>
</p>

▶ [观看 27 秒宣传片](docs/assets/demo.mp4)　·　⚡ [60 秒跑起来](#快速开始)

<img src="docs/assets/home.jpg" width="820" alt="拾谱首页">

## 能做什么

- **三种输入**：拖入音频文件（mp3 / wav / m4a…）、拖入 MIDI、粘贴抖音分享链接；Windows 下整页可拖拽。
- **两套谱面同步生成**：五线谱（钢琴大谱表）+ 纯 Python 手绘的数字简谱 SVG；另有 Verovio 出版级排版视图「专业谱面」。
- **左右手真分谱**：双手合谱 / 右手分谱 / 左手分谱一键切换，五线谱、简谱、专业谱面、打印和试听一起切；标题自动加「· 右手分谱 / 左手分谱」。
- **在线改谱**：点谱上的音符就能改错音（升降、八度、时值、删除、撤销），后端毫秒级重排整谱，并同步更新曲谱库。
- **曲谱库**：转过的谱自动落一份 JSON 到 `server/scores/`（最多保留最近 40 首），随时打开旧谱，不用重新识别；同一份音频按指纹去重。
- **细节还原**：三连音、五连音、七连音、倚音、颤音 / 波音 / 回音、力度记号（pp–ff）、踏板 Ped./\*、圆滑线、自由速度与渐慢 / 渐快（rit. / accel.）。
- **识谱跟播试听**：5 种音色（钢琴 / 电钢琴 / 弦乐 / 古筝 / 八音盒），**本地音色优先**（后端 SoundFont 渲染，断网也能用）；暂停 / 继续、变速、节拍器、循环、可拖进度条、左右手分轨音量（分谱时只放那一只手），谱面逐音高亮，点谱面可跳转小节；快捷键：空格播放/暂停、Esc 停止、←→ 翻小节。
- **断奏 MIDI 自动补时值**（v0.23.0）：Synthesia / 视频抓轨类 MIDI 只记「按键时长」，直接排谱会是满页 32 分音符 + 32 分休止；导入时自动识别并按左右手补到下一个起音，谱面与试听同步还原成连续八分 / 十六分。
- **换谱即停、音色不卡**（v0.24.0）：曲谱库试听中点开另一首会立即停掉旧曲，只放新谱；取音色途中换音色 / 换谱自动按新音色重起，真实音色不再被一次超时永久判死。
- **导出 MIDI 可无损再导入**（v0.24.1）：导出时按手补全断奏时值、写入拍号与调号，站内导出的 MIDI 再拖回来（或进 DAW）不会变成满页 32 分音符，3/4 与降号调也不丢；音频转谱里的断奏时值同样自动按手补全。
- **转谱可随时取消**（v0.24.2）：进度区带「取消」按钮（上传 / 排队 / 识别中都能点），误选了音频立刻停、后端马上释放任务槽；转谱中途直接拖入新文件，旧的自动取消、新的立即开跑，不用再排队干等。
- **专业简谱（v0.25.0）**：简谱整版重排成虫虫钢琴那种出版级版式 —— 居中粗黑标题 +「简　谱」副题 + `1=X 4/4 ♩=` 元信息行；粗黑无衬线数字；双行谱小节线贯穿右手 + 左手整高，行首大括号 + `(n)` 小节号，终止线只画在全曲最后；延音弧贴着对应和弦层走的小弧，减时线整段通长；和弦符号在系统上方单独一层。
- **专业改谱面板（v0.26.0）**：点五线谱音符弹出改谱面板 —— **屏幕钢琴键**（2 个八度可翻）点一下就把音精准改到那个键；时值格子 全/二分/四分/八分/十六/三十二 + 附点；和弦可逐音点选改、`＋加音`、单删；还能改拍号 / 调号（1=C…D♭）；撤销 / 重做；改完面板不关可以连续调。
- **导出**：MusicXML（可直接导入 MuseScore / Sibelius）、ABC、标准 MIDI、矢量简谱 SVG；A4 分页打印 / 存 PDF。

## 截图

| 五线谱（大谱表） | 数字简谱 · 右手分谱 |
|---|---|
| <img src="docs/assets/staff.jpg" width="330"> | <img src="docs/assets/jianpu-right.jpg" width="470"> |

| 数字简谱 · 左手分谱 | 首页 |
|---|---|
| <img src="docs/assets/jianpu-left.jpg" width="470"> | <img src="docs/assets/home.jpg" width="330"> |

## 快速开始

需要 **Python 3.11**（Windows / Linux / macOS 均可，CPU 就能跑，不需要显卡）。完整步骤、模型权重下载与排错见 **[INSTALL.md](INSTALL.md)**。

```bash
cd server
python -m venv .venv
# Windows: .venv\Scripts\pip install -r requirements.txt
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

打开 <http://127.0.0.1:8000/>（Windows 用户也可直接双击 `server\启动.bat`，会自动起服务并打开页面）。

首次转录会自动下载并加载模型（首次需下载权重；本机冷启动约 45–60 秒），之后常驻内存；健康检查见 <http://127.0.0.1:8000/api/health>。

## 技术架构

| 部分 | 位置 | 说明 |
|---|---|---|
| 前端 | `web/index.html`、`style.css`、`app.js`（+ `vendor/verovio-toolkit-wasm.js`） | 深色玻璃风单页应用；自写 SMF 解析、基频识别、调性判定、在线改谱交互；abcjs 渲染五线谱，后端纯 Python 自绘 SVG 渲染数字简谱，Verovio WASM 渲染出版级谱面 |
| 后端 | `server/main.py` | FastAPI；负责转谱、分离、量化、重建谱面（`/api/rebuild`）、打印、曲谱库 |
| 转录 | `server/` | Transkun v2（钢琴专用，复调最强）+ basic-pitch（兜底）；`beat_this` / librosa 拍点与拍号；demucs 6-stem 抽钢琴轨、audio-separator 去人声 |
| 量化与节拍 | `server/beats.py` | 拍网格吸附（含逐拍相位校正）、自适应 1/16 ↔ 1/32 网格、连音判据、速度曲线与 rit./accel. |
| 记谱 | `server/jianpu.py`、`xml_gen.py`、`chords.py`、`hands.py` | 纯 Python 手绘简谱 SVG（零第三方依赖）；自建 MusicXML（严格小节收支、双谱表对齐）；和弦与左右手统一判据 |
| 评测 | `server/bench_fast.py` | 真值比对：起音 F1、格位误差、拍号 / 调性，改代码前先跑 |

### 识别链路

音频解码 →（可选）分离人声 / 钢琴轨 → 钢琴转录（Transkun / basic-pitch）→ 噪声音符过滤 → 拍点、拍号、BPM 判定 → 量化到拍网格（1/16，必要时自动加密到 1/32）→ 左右手划分 → 调性判定 → 五线谱 / 简谱 / MusicXML 生成。

## 准确度

独奏钢琴，以 `piano-midi.de` 月光三 MIDI 为真值（6538 音）整曲全量比对：

| 指标 | 值 |
|---|---|
| 起音 F1（±80 ms，音高 + 起音） | **0.9875** |
| Precision / Recall | 0.9903 / 0.9847 |
| 量化后格位中位误差 | **8.1 ms** |
| 格位命中（±1 个十六分） | 100% |
| 拍号 / 速度自动判定 | 4/4 / 166.7 BPM |

第三方验证集（Google MAESTRO v3.0.0 测试集 Disklavier 实录）：

| 曲目 | 时长 | 真值音 | P | R | 起音 F1 |
|---|---|---|---|---|---|
| 贝多芬 月光三（piano-midi.de） | 413.9 s | 6538 | 0.9903 | 0.9847 | 0.9875 |
| 肖邦 练习曲 Op.10 No.9（MAESTRO） | 124.8 s | 1256 | 1.0000 | 0.9769 | 0.9883 |
| 巴赫 平均律 D 大调前奏与赋格（MAESTRO） | 174.8 s | 1498 | 1.0000 | 0.9953 | **0.9977** |

三首平均起音 F1 **0.9912**。**短板在音尾**：真实录音踏板混响重，松键时刻判定更吃力（严格口径 0.85–0.96）。另外用 15 首多风格合成曲（拉格泰姆、艺术歌曲、众赞歌、无调性慢板等）做过压力测试，平均 F1 0.875（允许曲首整体平移后 0.938），拍号自动判别 10/15。完整实验数据与已证伪的方案见 [精度审计.md](精度审计.md) 与 [研发日志.md](研发日志.md)。

## 能力边界

- **独奏钢琴**：准确度接近满分，这是主场景。
- **任意歌曲**：需要先分离钢琴轨（`separate=piano`），鼓、贝斯、人声会被记成错音；纯钢琴录音选 `none` 更快更准。
- **分离很慢**：demucs 6-stem 耗时约 8 倍曲长（视 CPU 而定，4 分钟的歌可能要半小时以上）。
- **音尾（松键时刻）**偏弱，见上。
- **简谱复音天花板**：左手低音区在简谱里只能堆八度点（最多 3–4 层），所以才有「右手分谱 / 左手分谱」—— 左手低音区建议直接看五线谱或单独左手分谱。
- **不做**：多乐器总谱、人声转谱、鼓轨转谱（通道 10 的纯鼓 MIDI 会被明确拒绝）。

## 配置

参数集中在 `server/config.py`，支持 `server/settings.json` 与环境变量 `PICKSCOPE_*` 覆盖。常用项：

- `max_seconds`：0 = 不限时长（默认），设为数字则只转前 N 秒
- `separator`：`none` / `vocals` / `piano` / `auto`
- `time_signature`：`auto` 或 `4/4`、`3/4`、`6/8` 等
- `noise_gate`：转录噪声过滤门槛

## 文档

- [INSTALL.md](INSTALL.md)：安装指南（环境、依赖、模型权重、启动与排错）
- [技术说明书.md](技术说明书.md)：架构、算法、接口、运维与故障处置（PDF 版：[技术说明书.pdf](技术说明书.pdf)）
- [研发日志.md](研发日志.md)：逐版本「问题 → 判断 → 验证」，含已证伪的死路
- [精度审计.md](精度审计.md)：识别精度的历史实验档案（v0.4.3–v0.6.0 口径，仍被引用的识别层基线）
- [server/README.md](server/README.md)：v0.16 之前的历史运维档案（含早期实测数据与踩坑清单；当前运维以技术说明书 §9 为准）

## 致谢

本项目站在这些开源工作上：Transkun、basic-pitch、beat_this、librosa、demucs、audio-separator、FastAPI、abcjs、Verovio、music21。
模型权重遵循各自的上游许可，本项目只在本地调用，不随仓库分发。

## 许可

[MIT License](LICENSE) © 2026 JSY114514