# 安装指南 · 谱刻 PICKSCORE

> 适用于 v0.71.0。全程本地运行、不上传云端；CPU 即可，不需要显卡。

## 1. 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10/11、Linux、macOS |
| Python | **3.11**（实测 3.11.9；其他版本依赖轮子可能不齐） |
| 硬件 | 4 核 CPU / 8 GB 内存起；无需 GPU |
| 磁盘 | 约 3 GB（Python 依赖约 2 GB + 模型权重约 150 MB + 运行缓存） |
| 可选 | Node.js 22+（仅 `tools/` 下的谱面渲图验收需要，日常使用不装） |

FFmpeg **不用单独安装**：依赖里的 `imageio-ffmpeg` 自带二进制，Windows 首次启动会在 `server/bin/` 自动创建 `ffmpeg.exe`。

## 2. 获取代码

```bash
git clone https://github.com/JSY114514/pickscore.git
cd pickscore
```

不使用 git 的话，在 GitHub 页面点 **Code → Download ZIP** 解压即可。

## 3. 创建虚拟环境

Windows（PowerShell）：

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

如果提示禁止运行脚本：先执行 `Set-ExecutionPolicy -Scope Process Bypass`，再重新激活。

macOS / Linux：

```bash
cd server
python3.11 -m venv .venv
source .venv/bin/activate
```

## 4. 安装依赖

先装 CPU 版 PyTorch（`requirements.txt` 里锁的是 `+cpu` 版本）：

```bash
pip install --upgrade pip
pip install torch==2.7.1+cpu torchaudio==2.7.1+cpu torchvision==0.22.1+cpu --extra-index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
```

macOS 没有 `+cpu` 后缀，把上面第一条换成：

```bash
pip install torch==2.7.1 torchaudio==2.7.1 torchvision==0.22.1
```

然后把 `requirements.txt` 里 `torch==2.7.1+cpu`、`torchaudio==2.7.1+cpu`、`torchvision==0.22.1+cpu` 三行去掉（已装好），再执行 `pip install -r requirements.txt`。

> 下载慢可加国内镜像：`pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple`。
> 安装约 2 GB，耐心等；`pip check` 若报 `audio-separator` / `demucs` 的个别可选子依赖缺失，不影响主链路。

## 5. 准备模型权重

| 模型 | 获取方式 |
|---|---|
| Transkun v2（钢琴转录主力） | 随 `transkun` pip 包自带，无需下载 |
| basic-pitch（兜底引擎） | 随 pip 包自带 |
| beat_this（拍点 / 拍号） | **需手动放一份 81 MB 权重**（见下） |
| UVR-MDX 去人声 / demucs 抽钢琴 | 首次用到对应分离功能时自动下载到 `server/models/uvr` |

节拍模型（强烈建议装，否则自动降级到起音间隔估速，拍号与 BPM 精度会下降）：

```powershell
# 在项目根目录执行（Windows PowerShell）
New-Item -ItemType Directory -Force server\models\torch | Out-Null
curl.exe -L -o server\models\torch\beat_this-final0.ckpt "https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt"
```

macOS / Linux：

```bash
mkdir -p server/models/torch
curl -L -o server/models/torch/beat_this-final0.ckpt "https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt"
```

下载完成后文件应约 81 MB（81,058,141 字节）。也可以浏览器打开该链接下载后改名为 `beat_this-final0.ckpt` 放进 `server/models/torch/`。

## 6. 启动

Windows：直接双击 `server\启动.bat`（自动起服务并打开浏览器）。

或手动启动（在 `server` 目录、已激活虚拟环境）：

```bash
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

浏览器打开 <http://127.0.0.1:8000/>。

首次启动会预热钢琴模型，等 **30–60 秒**；访问 <http://127.0.0.1:8000/api/health> 看到下面的结果即就绪：

```json
{"ok": true, "version": "0.21.1", "pianoReady": true, "beatTracker": true}
```

## 7. 快速自检（可选）

服务在跑时，另开一个终端：

```powershell
cd server
.\.venv\Scripts\python.exe tmp\_audit.py          # 版本、路由、前端调用一致性
.\.venv\Scripts\python.exe tmp\_test_tmp_cleanup.py  # 启动清理逻辑 19 项
```

## 8. 常见问题

- **`torch==2.7.1+cpu` 找不到包**：说明漏了 `--extra-index-url https://download.pytorch.org/whl/cpu`。
- **`pianoReady` 一直是 false**：模型预热未完成或模型文件缺失，看 `server/logs/pickscore.log`；冷启动最长约 60 秒。
- **`/api/health` 里 `beatTracker` 为 false**：`server/models/torch/beat_this-final0.ckpt` 缺失或路径不对，按第 5 步补上。
- **端口 8000 被占用**：把 `--port` 改成 8001，并同步修改前端默认后端地址；或先关掉占用 8000 的进程。
- **首次转音频很慢**：属于正常预热 + CPU 推理；4 分钟流行曲约 2–3 分钟，纯钢琴选「不分离」会更快。
- **想跑 `tools/` 的谱面渲图**：进入 `tools` 执行 `npm install`，需要 Node.js 22+。

## 9. 许可

代码以 [MIT License](LICENSE) 开源。模型权重各有上游许可，不随仓库分发。