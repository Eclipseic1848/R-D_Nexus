// 独立进程排版和嵌入中文字体，避免大份成果占用业务服务的事件循环。
import { fileURLToPath } from 'node:url';
import { json } from 'node:stream/consumers';
import { previewOffice } from './office.mjs';

const { format, sections } = await json(process.stdin);
const slides = format === 'pptx';
const pages = [];
const limit = slides ? 10 : 37;
let page;

// 每条文字独立换行，续页不截断长标题、连续编号或原文。
function append(value, heading) {
  const width = slides ? (heading ? 28 : 36) : (heading ? 27 : 39);
  const lines = [];
  for (const part of value.replaceAll('\t', '    ').split(/\r?\n/u)) {
    let line = '', used = 0;
    // 编号、英文单词和句末标点尽量同行，只有单个词超宽时才拆开。
    const measure = char => /[a-ln-vx-z0-9 ().,:;/_-]/u.test(char) ? 0.64 : 1;
    for (const token of part.match(/(?:[A-Za-z0-9_./-]+|.)[，。；：？！、）】》]*/gsu) || []) {
      const size = [...token].reduce((n, char) => n + measure(char), 0);
      if (used && size <= width && used + size > width) {
        lines.push(line);
        line = '';
        used = 0;
      }
      for (const char of token) {
        const units = measure(char);
        if (used + units > width) {
          lines.push(line);
          line = '';
          used = 0;
        }
        used += units;
        line += char;
      }
    }
    lines.push(line);
  }
  if (heading && page && page.used + lines.length * 1.5 + 1 > limit) page = null;
  for (const line of lines) {
    const cost = heading ? 1.5 : 1;
    if (!page || page.used + cost > limit) {
      page = { used: 0, rows: [] };
      pages.push(page);
    }
    page.rows.push({ line, heading, position: page.used });
    page.used += cost;
  }
}

for (const section of sections) {
  if (slides) page = null;
  append(section.heading, true);
  for (const line of section.lines) append(line, false);
}

const banner = index => '需求分析     /     ' + (index + 1) + '  ·  ' + pages.length;

async function pdf() {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false,
    info: { Title: sections[0].heading, Author: '研枢' } });
  const font = new URL('../fonts/NotoSansHans-Regular.otf', import.meta.resolve('@embedpdf/fonts-sc'));
  doc.font(fileURLToPath(font));
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const output = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  pages.forEach(({ rows }, index) => {
    doc.addPage();
    doc.fillColor('#2860A2').fontSize(10).text(banner(index), 54, 32, { lineBreak: false });
    doc.rect(54, 55, 487, 1).fill('#B8CCE5');
    for (const { line, heading, position } of rows) {
      doc.fillColor(heading ? '#16497C' : '#273649').fontSize(heading ? 16 : 11.5)
        .text(line, 54, 70 + position * 19.5, { lineBreak: false });
    }
  });
  doc.end();
  return output;
}

async function presentation() {
  const { default: Presentation } = await import('pptxgenjs');
  const deck = new Presentation();
  deck.layout = 'LAYOUT_WIDE';
  deck.author = '研枢';
  deck.title = sections[0].heading;
  deck.theme = { headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei', lang: 'zh-CN' };
  pages.forEach(({ rows, used }, index) => {
    const slide = deck.addSlide();
    const cover = index === 0;
    slide.background = { color: cover ? '15355C' : 'F7FAFD' };
    const offset = cover ? (limit - used) * 0.24 : 0;
    const base = { x: 0.75, w: 11.85, margin: 0, fontFace: 'Microsoft YaHei', lang: 'zh-CN', wrap: false };
    slide.addText(banner(index), { ...base, y: 0.38, h: 0.3, fontSize: 13, color: cover ? 'A9D7FF' : '3169A9' });
    slide.addShape(deck.ShapeType.rect, { x: 0.75, y: 0.88, w: 0.95, h: 0.05,
      fill: { color: '348FCE' }, line: { transparency: 100 } });
    for (const { line, heading, position } of rows) {
      slide.addText(line, { ...base, y: 1.16 + offset + position * 0.57, h: heading ? 0.72 : 0.5,
        bold: heading, fontSize: heading ? 27 : 20, color: cover ? 'FFFFFF' : heading ? '15355C' : '293F5A' });
    }
  });
  return deck.write({ outputType: 'nodebuffer', compression: true });
}

const bytes = await (slides ? presentation() : pdf());
const read = await previewOffice(format, bytes);
const compact = value => value.normalize('NFKC').replace(/\s/gu, '');
if (read.pages.length !== pages.length || pages.some(({ rows }, index) =>
  compact(read.pages[index].lines.join('')) !== compact(banner(index) + rows.map(r => r.line).join('')))) {
  throw new Error('成果文件回读不一致');
}
process.stdout.write(bytes);
