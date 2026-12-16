// 拾谱 · 谱面渲图工具（Node，持久化到 D 盘，不再放 %TEMP%）
// 用法：
//   node vrv2png.cjs <输入.musicxml|.mei> <输出.png> [页范围 "1" | "1-3" | "all"] [scale=40] [每页小节数(可选)]
// 说明：
//   - Verovio 逐页渲染 SVG，再用 sharp 合成 PNG（多页纵向拼接）。
//   - 直接拼 SVG 字符串会报「多根节点」，所以必须逐页转 PNG 再合成。
const fs = require('fs');
const path = require('path');
const verovio = require('verovio');
const sharp = require('sharp');

const argv = process.argv.slice(2);
if (argv.length < 2) {
  console.error('用法: node vrv2png.cjs <输入> <输出.png> [页范围] [scale]');
  process.exit(1);
}
const inFile = argv[0];
const outFile = argv[1];
const pageSpec = (argv[2] || '1').toLowerCase();
const scale = parseInt(argv[3] || '40', 10);

function parsePages(spec, total) {
  if (spec === 'all') return Array.from({ length: total }, (_, i) => i + 1);
  const out = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
      for (let i = a; i <= Math.min(b, total); i++) out.push(i);
    } else if (/^\d+$/.test(part.trim())) {
      const n = parseInt(part.trim(), 10);
      if (n >= 1 && n <= total) out.push(n);
    }
  }
  return [...new Set(out)].sort((x, y) => x - y);
}

verovio.module.onRuntimeInitialized = async function () {
  try {
    const toolkit = new verovio.toolkit();
    toolkit.setOptions({
      scale: scale,
      adjustPageHeight: true,
      breaks: 'auto',
      footer: 'none',
      header: 'none',
      pageMarginTop: 30,
      pageMarginBottom: 30,
      pageMarginLeft: 30,
      pageMarginRight: 30,
      svgViewBox: true,
    });
    const data = fs.readFileSync(inFile, 'utf8');
    const ok = toolkit.loadData(data);
    if (!ok) {
      console.error('loadData 失败：文件无法解析为 MusicXML/MEI');
      process.exit(2);
    }
    const total = toolkit.getPageCount();
    const pages = parsePages(pageSpec, total);
    if (!pages.length) {
      console.error(`页范围无效，本谱共 ${total} 页`);
      process.exit(3);
    }
    const buffers = [];
    let w = 0, totalH = 0;
    for (const p of pages) {
      const svg = toolkit.renderToSVG(p, {});
      if (!svg || svg.length < 100) {
        console.error(`第 ${p} 页为空`);
        continue;
      }
      const buf = await sharp(Buffer.from(svg), { density: 96 }).png().toBuffer();
      const meta = await sharp(buf).metadata();
      buffers.push({ buf, h: meta.height });
      w = Math.max(w, meta.width);
      totalH += meta.height;
    }
    if (!buffers.length) {
      console.error('没有可输出的页');
      process.exit(4);
    }
    if (buffers.length === 1) {
      fs.writeFileSync(outFile, buffers[0].buf);
    } else {
      let y = 0;
      const comps = buffers.map((b) => {
        const c = { input: b.buf, top: y, left: 0 };
        y += b.h;
        return c;
      });
      await sharp({ create: { width: w, height: totalH, channels: 3, background: '#ffffff' } })
        .composite(comps)
        .png()
        .toFile(outFile);
    }
    const m = await sharp(outFile).metadata();
    console.log(`OK 页数=${pages.length}/${total} 尺寸=${m.width}x${m.height} 输出=${outFile}`);
  } catch (e) {
    console.error('渲染异常：', e && e.message ? e.message : e);
    process.exit(5);
  }
};