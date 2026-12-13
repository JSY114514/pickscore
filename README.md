# 拾谱 PICKSCORE

把录音变成五线谱与简谱。本地运行，不上传云端。

输入：音频文件 / 抖音链接；输出：MusicXML（双谱表 + 踏板）、ABC、MIDI、专业简谱 SVG。

## 组成

| 部分 | 位置 | 技术 |
|---|---|---|
| 前端 | `pickscore.html` | 单文件，深色玻璃风；自写 SMF 解析、自相关基频识别、Krumhansl 调性判定、abcjs 渲染、OSMD 大谱表预览 |
| 后端 | `server/` | FastAPI + Transkun v2（钢琴转录）+ basic-pitch（兜底）+ music21（记谱） |
| 简谱 | `server/jianpu.py` | 纯 Python 生成 SVG，零第三方依赖 |
| 分离 | `server/main.py` | demucs 6-stem 抽钢琴轨，audio-separator 去人声 |

## 准确度

以 `piano-midi.de` 的月光三 MIDI 为真值（6538 音）比对，±80 ms 容差下：

| 指标 | 值 |
|---|---|
| Precision | 0.990 |
| Recall | 0.985 |
| F1 | 0.988 |
| 节奏形态余弦相似度 | 1.000 |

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

## 能力边界

- 独奏钢琴：准确度接近满分
- 任意歌曲：需先分离钢琴轨（`separate=piano`），鼓、贝斯、人声会被记成错音
- 分离很慢：demucs 6-stem 在本机（i5-10210U）约 8× 时长

## 文档

`server/README.md` 是详细的维护手册：参数表、目录说明、日常维护、踩坑清单、版本记录。

## 许可

自用项目，未声明开源许可。