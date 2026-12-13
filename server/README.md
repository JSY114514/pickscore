# 拾谱 PICKSCORE 后端 v0.3.0

声音 → 五线谱（MusicXML / ABC / MIDI）+ 专业简谱（SVG）。本地跑，不上传云端。

## 一、启动与停止

双击 `D:\拾谱\server\启动.bat`（桌面快捷方式「拾谱（本地）」已指向它）：

1. 起本地服务 `http://127.0.0.1:8000`
2. 4 秒后自动打开 `http://127.0.0.1:8000/pickscore.html`
3. 关掉黑窗口 = 停止服务

健康检查：<http://127.0.0.1:8000/api/health>，会回显版本、可用引擎、分离能力、当前参数。

## 二、能力边界（别抱错期待）

| 想要 | 现状 | 说明 |
|---|---|---|
| 独奏钢琴 → 双谱表 + 踏板 | **可用，准确度高** | 真值比对 ±80 ms 下 P 0.990 / R 0.985 / F1 0.988 |
| 任意歌曲 → 完整曲谱 | **需先分离钢琴轨** | 鼓、贝斯、弦乐、人声会被记成错音；分离后钢琴轨准确度接近独奏 |
| 任意歌曲 → 自动分离钢琴 | **可用但慢** | demucs 6-stem，本机约 8× 时长（4 分钟歌约 32 分钟） |
| 去人声（伴奏） | 可用，约 4.4× 时长 | audio-separator + UVR-MDX-NET-Inst_HQ_3 |
| 简谱 | 可用，SVG 单文件 | 见第四节 |
| 时长上限 | **已取消** | `max_seconds = 0` 即不截断 |

引擎选择（前端「引擎」下拉 / API `engine`）：

- `piano`：Transkun v2，MAESTRO v3 上 onset+offset F1 0.983。钢琴专用，复调最强。
- `basic`：basic-pitch，单声部/任意乐器兜底，速度约为钢琴引擎的 2 倍。
- `auto`（默认）：先钢琴；音符密度 < 0.25 音/秒时判为"不像钢琴"，自动退 basic-pitch，实际用的引擎写在返回里。

分离选择（前端「人声分离」下拉 / API `separate`）：

- `none`：直接转录（纯钢琴、钢琴独奏录音选这个）
- `vocals`：去人声留伴奏
- `piano`：6-stem 分离出钢琴轨再转录（流行歌、带伴奏的钢琴选这个）
- `auto`：≤ 90 秒自动用 piano；更长的按 none 处理（避免误等半小时）

## 三、参数：`config.py`

所有旋钮集中在 `server/config.py` 的 `DEFAULTS`。三种改法，优先级从低到高：

1. 改 `config.py` 里的默认值
2. 写 `server/settings.json`（只写要覆盖的键，例如 `{"separator": "vocals"}`）
3. 环境变量 `PICKSCOPE_MAX_SECONDS=300`、`PICKSCOPE_JIANPU_WIDTH=1400` …

| 键 | 默认 | 说明 |
|---|---|---|
| `max_seconds` | 0 | 0 = 不限时长；设 300 = 只转前 5 分钟 |
| `seg_size` / `seg_hop` | 16 / 12 | Transkun 分段窗口/步长（秒），内存吃紧时调小 |
| `quantize_block` | 8.0 | 量化分块秒数；块内统一速度、块间重锚，防止长曲越走越歪 |
| `separator` | auto | 分离策略，见上 |
| `sep_model` | UVR-MDX-NET-Inst_HQ_3.onnx | 去人声模型 |
| `demucs_model` | htdemucs_6s | 钢琴分离模型（6 轨：鼓/贝斯/其他/人声/吉他/钢琴） |
| `time_signature` | auto | auto = 按力度重音在 4/4、3/4、2/4、6/8 里挑 |
| `jianpu_width` | 1120 | 简谱画布宽（px），越大一行塞越多小节 |
| `threads` | 0 | 0 = 让 torch 自己定 |
| `keep_tmp` | false | true = 保留 `tmp/` 中间文件，排查问题时开 |

日志：`server/logs/pickscore.log`，单文件 2 MB × 3 份轮转。每个任务记一行（时长、引擎、耗时、音符数、拍号、调性）。

## 四、简谱渲染器 `jianpu.py`

纯 Python 生成 SVG，无第三方依赖，前端直接内联显示，也能另存成图片/打印。

- **调号**：大调写 `1=音名`；小调按关系大调记（C# 小调 → `1=E`，主音落在 6 上）——简谱通行写法，避免满屏升降号。
- **音级表**：半音 → 数字 + 变音记号，0..11 依次 `1 #1 2 b3 3 4 #4 5 b6 6 b7 7`。
- **时值**：减时线（16 分两条、8 分一条）、附点、增时线（全音符补横线），同拍短音自动连成一条减时线。
- **版式**：按小节对齐换行；行高按该行和弦最大层数动态分配（顶部留白给和弦叠写、双手之间留间距）；行首花括号 + 小节号；每小节末画小节线，全曲末画终止双线。
- **八度点**：高八度点在上、低八度点在下；同音相接自动画延音弧。
- **速度**：写「速度 162」而不用 `♩=`，因为多数系统字体缺 `♩` 字形会显示成 `J`。

已知取舍：只渲染音高与时值，不含歌词、力度、反复/跳房子等记号；需要这些走五线谱（MusicXML）那条路。

## 五、目录

```
D:\拾谱\
├─ pickscore.html        前端（单文件，深色玻璃风）
├─ 曲谱\                 导出产物
└─ server\
   ├─ 启动.bat
   ├─ main.py            FastAPI：/api/transcribe、/api/health
   ├─ config.py          参数 + 日志
   ├─ jianpu.py          简谱 SVG
   ├─ tmp\               中间文件（wav / 分离轨 / json / musicxml）
   ├─ logs\              日志
   ├─ models\            UVR 权重、模型索引 json
   ├─ bin\               ffmpeg 硬链接（audio-separator 只认这个名字）
   ├─ _debug\            历史调试脚本，平时不用碰
   └─ .venv\             Python 3.11.9 虚拟环境
```

## 六、日常维护

**每次开机**：双击快捷方式即可。模型常驻内存只在服务活着时有效，重启服务首次转录多花约 17 秒加载。

**空间**：`tmp\` 会堆 wav 与分离轨，一次整首歌约 200–400 MB。服务不在转录时整个删掉即可；或保持 `keep_tmp=false`（默认，任务结束自动清）。

**升级依赖**：`audio-separator`、`demucs`、`basic-pitch` 都是 `--no-deps` 装的，别随手 `pip install -U`，容易弄坏 `onnx` / `protobuf` / `torchvision` 的版本关系。动过环境就跑一遍自检：

```
cd /d D:\拾谱\server
.venv\Scripts\python.exe _smoke.py
```

**换模型**：权重放 `models\`，改 `config.py` 的 `sep_model` / `demucs_model`。下载走 `gh-proxy.com` 或 `cdn.jsdelivr.net`（`raw.githubusercontent.com` 本机不通）。

**改前端**：直接编辑 `D:\拾谱\pickscore.html`，刷新浏览器即可，同端口由后端提供，不用重启服务。

**线上版**（`app_17kwcgcz7wf`）：前端改动要重新 deploy 才同步；本地版始终最新。

## 七、踩过的坑（改代码前先看）

- `<attributes>` 内部顺序必须 `divisions → key → time → staves → clef`，`<staff>` 要排在 `beam/notations/lyric/play` 之前。
- music21 会把同一速度记号写进两条谱表 → 需要 `dedupe_tempo()`。
- 踏板事件要状态机配对，否则出现 109 start / 110 stop 这种不闭合。
- 量化必须分块跟速（`quantize_block`），单一速度会把 415 秒的曲子量化成 1400 小节。
- 开头静音要先裁掉（`trim_lead_silence`），否则整体后移，跟真值比对会误判成"错音"。
- audio-separator 返回相对文件名，必须 `outdir / name` 拼接；它直接调 `ffmpeg`，所以 `bin\` 里要有同名硬链接。
- `onnx 1.23` 要 `protobuf ≥ 5`，本机锁 4.25.9，所以 `onnx` 必须停在 1.16.2。
- 简谱调号别直接写小调主音（`1=C#`），会满屏升降号；取关系大调。
- 字体缺 `♩`，写文字「速度 xxx」。

## 八、版本记录

- **v0.3.0**：取消时长上限；`config.py` 参数集中 + 日志轮转；新增 `jianpu.py` 专业简谱（前端直接渲染）；demucs 6-stem 钢琴分离；拍号自动推导；health 上报参数与分离能力；前端新增「拍号」与三档分离选择。
- **v0.2.3**：双手大谱表（`<staves>2` + 双谱表 clef）+ 踏板 58 对完整配对；人声分离跑通（UVR-MDX-NET）。
- **v0.2.2**：修 `clean_raw` 误杀真音、8 秒分块量化、开头静音偏移；真值 F1 0.988。
- **v0.2.1**：Transkun v2 接入，真值定标。