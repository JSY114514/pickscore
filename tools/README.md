# tools · 谱面渲图（Node）

把 `/api/rebuild` 产出的 MusicXML 渲成 PNG，用于验收谱面（拍号、符杠、和弦名、踏板线）。**不要放在 `%TEMP%` 下运行**——2026-12-16 清 C 盘时，旧版放在 `%TEMP%\ps_hl` 被一起删掉了，所以固定放在 `D:\拾谱\tools`。

## 首次安装

```powershell
Set-Location D:\拾谱\tools
$env:npm_config_cache = "D:\缓存\npm"   # npm 缓存也放 D 盘
npm install verovio sharp --no-audit --no-fund
```

依赖：`verovio`（WASM 排版引擎，LGPL-3.0）、`sharp`（SVG → PNG）。`node_modules` 不入库。

## 用法

```powershell
node vrv2png.cjs <输入.musicxml> <输出.png> [页范围] [scale]
```

- 页范围：`1`、`1-3`、`1,3`、`all`，默认 `1`。
- scale：默认 `40` → 页宽 1120；**要和历史 PNG 对齐请用 `30`（页宽 840）**。
- 多页会纵向拼接成一张长图。

示例：

```powershell
node vrv2png.cjs D:\拾谱\server\tmp\v160_34.musicxml D:\拾谱\tools\out.png "1-2" 30
```

## 两个已知限制

1. **必须逐页转 PNG 再合成**。把多页 SVG 字符串直接拼起来会报「多根节点」，Verovio 不接受。
2. **`sharp` 的 `density` 固定 96**。改成 300 会把 840 宽的页面放大到 3500 宽，和既有截图口径不一致。