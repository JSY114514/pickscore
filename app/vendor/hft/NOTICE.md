# hFT-Transformer 模型来源与许可

本目录的 `freq.*.onnx`、`time.*.onnx` 由 Sony hFT-Transformer（https://github.com/sony/hFT-Transformer，MIT 许可）
官方发布的 checkpoint `model_016_003.pkl`（MAESTRO-V3，release `ismir2023` 的 `checkpoint.zip`）导出：

- `freq`：编码器 + 频率方向解码器（每帧独立，输入前后各 32 帧的 log-mel），帧数维度可变
- `time`：时间方向自注意力解码器（128 帧一窗），只保留官方评测用的第二组输出，velocity 直接输出 argmax
- 权重量化方案见 `manifest.json` 的 `variant`；导出、量化、评测脚本在 `scripts/hft/`，记录见 `docs/hft-transformer.md`

模型的训练数据 MAESTRO 的许可为 CC BY-NC-SA 4.0。

论文：Keisuke Toyama et al., "Automatic Piano Transcription with Hierarchical Frequency-Time Transformer", ISMIR 2023.

以下为原项目许可全文：

```
MIT License

Copyright (c) 2023 Sony Group Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
