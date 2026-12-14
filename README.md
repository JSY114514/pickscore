# 拾谱 PICKSCORE

把录音变成五线谱与简谱。本地运行，不上传云端。

输入：音频文件 / 抖音链接；输出：MusicXML（双谱表 + 踏板）、ABC、MIDI、专业简谱 SVG、**A4 分页打印 / 存 PDF**。

## 组成

| 部分 | 位置 | 技术 |
|---|---|---|
| 前端 | `pickscore.html` | 单文件，深色玻璃风；自写 SMF 解析、自相关基频识别、Krumhansl 调性判定、abcjs 渲染、OSMD 大谱表预览 |
| 后端 | `server/` | FastAPI + Transkun v2（钢琴转录）+ beat_this（拍点/拍号）+ basic-pitch（兜底）+ music21（记谱） |
| 简谱 | `server/jianpu.py` | 纯 Python 生成 SVG，零第三方依赖；支持 A4 分页（整曲 20 页） |
| 分离 | `server/main.py` | demucs 6-stem 抽钢琴轨，audio-separator 去人声 |
| 评测 | `server/bench_fast.py` | 真值比对：声学 F1 + 格位命中率，改代码先跑它 |

## 准确度

以 `piano-midi.de` 的月光三 MIDI 为真值（6538 音）比对，整曲 415 秒全量：

| 指标 | 值 |
|---|---|
| 起音 F1（±80 ms，音高+起音） | **0.9875** |
| Precision | 0.9903 |
| Recall | 0.9847 |
| 量化后格位中位误差 | **8.1 ms** |
| 格位命中（±1 个十六分） | 100% |
| 拍号/速度自动判定 | 4/4 / 166.7 BPM |

v0.4 起用 `beat_this` 跟踪拍点与强拍，量化改成吸附到真实拍网格（含逐拍局部相位校正），不再靠 8 秒块估速。v0.4.1 起支持 A4 分页排版与一键打印。

## 快速开始

```
# 需要 Python 3.11
cd server
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

打开 <http://127.0.0.1:8000/pickscore.html>。

Windows 用户可直接双击 `server\启动.bat`。

首次转录会下载/加载模型（约 17 秒），之后常驻内存。

## 参数

全部集中在 `server/config.py`，支持 `server/settings.json` 与环境变量 `PICKSCOPE_*` 覆盖。主要几项：

- `max_seconds`：0 = 不限时长（默认），设数字则只转前 N 秒
- `separator`：`none` / `vocals` / `piano` / `auto`
- `quantize_block`：量化分块秒数，块内统速、块间重锚
- `time_signature`：`auto` 或 `4/4`、`3/4` 等

## 试听（v0.4.2）

不依赖任何外部音源文件，用 Web Audio 现场合成，纯前端、离线可用。

- **5 种音色**：钢琴 / 电钢琴 / 弦乐 / 古筝 / 八音盒。每种是独立的谐波表（`PeriodicWave`）+ 包络（击弦、初衰、余韵、放弦）+ 低通亮度衰减 + 击弦噪声，不是拿一个三角波凑数。
- **速度**：0.40×–1.20×，慢速跟着练；**节拍器**：木鱼声，每小节第一拍重音，跟随当前拍号；**循环**：播完自动从头。
- **复音自适应增益**：先扫出整曲最大同时发声数，单音幅度按 `2.4 / poly^0.75` 收缩，再经 tanh 软限幅。十指同时按下也不会爆音，单音又不会太小。
- **混响**：程序化生成 2.4 秒脉冲响应（指数衰减噪声）喂给 Convolver，不引外部 IR 文件。

实测（离线渲染真实 PCM 校验，非主观描述）：

| 场景 | 峰值 | 结果 |
|---|---|---|
| 月光三前 20 秒（6501 音片段，最大同时 8 音） | 0.915 | 无削波、无 NaN、无静音段，每秒 RMS 0.18–0.27 |
| 10 音密集和弦 × 5 种音色 | 0.86–0.93 | 全部在 1.0 以内 |
| 节拍器 | 重音 0.378 / 常规 0.235 | 拍拍之间有 94 倍能量差，听得清 |

## 能力边界

- 独奏钢琴：准确度接近满分
- 任意歌曲：需先分离钢琴轨（`separate=piano`），鼓、贝斯、人声会被记成错音
- 分离很慢：demucs 6-stem 在本机（i5-10210U）约 8× 时长

## 文档

`server/README.md` 是详细的维护手册：参数表、目录说明、日常维护、踩坑清单、版本记录。

## 更新到 GitHub

仓库：<https://github.com/JSY114514/pickscore>

双击 `更新到GitHub.bat`：首次会要求粘贴一个 GitHub token（可选保存到本机 `.gh_token`，该文件已排除在仓库外），之后每次自动比对差异、只推改动、并把本地已删除的文件从仓库里删掉。没有变化时会直接提示"仓库已是最新"。

`.venv`、`tmp`、`logs`、`models`、`bin`、`_debug`、`曲谱`、`*.log` 一律不参与同步。

## 许可

自用项目，未声明开源许可。