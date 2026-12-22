import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MAX_ANALYSIS_MATERIAL_BYTES, parseAnalysisMaterial } from '../../server/requirements/analysis-materials.mjs';
import { knowledgeAttachmentReader } from '../../server/knowledge/knowledge-attachments.ts';
import { searchKnowledgePassages } from '../../server/knowledge/knowledge-search.mjs';
import { migrateStoreSchema } from '../../server/storage/store-schema.ts';

test('从 UTF-8 和 GB18030 资料提取带行号的内容', async () => {
  const first = await parseAnalysisMaterial({ name: '需求笔记.md', content: Buffer.from('范围为两类图片\r\n要求提供批量检查', 'utf8').toString('base64') });
  assert.deepEqual(first, {
    name: '需求笔记.md',
    excerpts: [{ location: '第 1–2 行', text: '范围为两类图片\n要求提供批量检查' }],
    truncated: false,
  });
  const legacy = await parseAnalysisMaterial({ name: '范围.csv', content: Buffer.from([0xd6, 0xd0, 0xce, 0xc4]) });
  assert.equal(legacy.excerpts[0].text, '中文');
});

test('拒绝过大、错误编码和非文档附件，并标记文本提取上限', async () => {
  await assert.rejects(parseAnalysisMaterial({ name: '尺寸.txt', content: Buffer.alloc(MAX_ANALYSIS_MATERIAL_BYTES + 1) }), /最多 5 MB/u);
  await assert.rejects(parseAnalysisMaterial({ name: '损坏的文档.txt', content: Buffer.from([0, 1, 2]) }), /编码/u);
  await assert.rejects(parseAnalysisMaterial({ name: '照片.png', content: Buffer.from('test', 'utf8') }), /请选择/u);
  await assert.rejects(parseAnalysisMaterial({ name: '内容.txt', content: '!a==' }), /格式有误/u);
  const result = await parseAnalysisMaterial({ name: '审批记录.txt', content: Buffer.from('记录'.repeat(30_000), 'utf8') });
  assert.equal(result.truncated, true);
  assert.ok(result.excerpts.reduce((sum, item) => sum + item.text.length, 0) <= 40_000);
});

const fixtureScript = String.raw`
import base64
import io
import json
import zipfile
from docx import Document
from openpyxl import Workbook
import pypdf

word = Document()
word.add_paragraph("本期范围仅包含批量导入")
word.add_table(rows=1, cols=1).cell(0, 0).text = "验收需提供检查报告"
book = Workbook()
book.active.title = "工时记录"
book.active.append(["实施", 32])
hidden = book.create_sheet("内部暂存")
hidden.sheet_state = "hidden"
hidden.append(["保留的草稿"])

def encoded(document):
    stream = io.BytesIO()
    document.save(stream)
    return base64.b64encode(stream.getvalue()).decode("ascii")

large = io.BytesIO()
with zipfile.ZipFile(large, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("word/document.xml", b" " * (17 * 1024**2))

print(json.dumps({
    "word": encoded(word), "book": encoded(book),
    "large": base64.b64encode(large.getvalue()).decode("ascii"),
}))
`;

const testEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  ['path', 'systemroot', 'windir', 'appdata', 'userprofile', 'homedrive', 'homepath', 'home'].includes(name.toLowerCase())));

test('从 Word 正文和表格、Excel 工作表、幻灯片及 PDF 页获取可回查依据', async t => {
  const output = execFileSync('python', ['-E', '-P', '-X', 'utf8', '-c', fixtureScript], {
    env: testEnv, encoding: 'utf8', timeout: 30_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const samples = JSON.parse(output);
  const pdfContent = onePagePdf();
  const pdfName = '既有产品功能.pdf';
  const [word, book, pdf, slides] = await Promise.all([
    parseAnalysisMaterial({ name: '需求说明.docx', content: samples.word }),
    parseAnalysisMaterial({ name: '工时台账.xlsx', content: samples.book }),
    parseAnalysisMaterial({ name: pdfName, content: pdfContent }),
    parseAnalysisMaterial({ name: '评审结论.pptx', content: readFileSync(new URL('./fixtures/slide-text.pptx', import.meta.url)) }),
  ]);
  assert.deepEqual(word.excerpts, [
    { location: '第 1 段', text: '本期范围仅包含批量导入' },
    { location: '表格 1 第 1 行', text: '验收需提供检查报告' },
  ]);
  assert.deepEqual(book.excerpts, [{ location: '工作表「工时记录」第 1 行', text: 'A: 实施 ｜ B: 32' }]);
  assert.deepEqual(pdf.excerpts, [{ location: '第 1 页', text: '支持批量导入' }]);
  // 样本按第 2、3、1 个文件播放，中间页隐藏。保留组合图形、软换行和表格，忽略讲者备注。
  assert.deepEqual(slides.excerpts, [
    { location: '第 1 张幻灯片', text: '验收范围\n支持批量导入\v含结果校验\n验收按项目进行\n交付物 ｜ 份数\n验收报告 ｜ 2' },
    { location: '第 3 张幻灯片', text: '首期支持两类图片' },
  ]);
  await assert.rejects(parseAnalysisMaterial({ name: '错误格式.pptx', content: samples.word }), /无法读取/u);
  await assert.rejects(parseAnalysisMaterial({ name: '压缩资料.pptx', content: samples.large }), /展开后体积过大/u);
  await assert.rejects(parseAnalysisMaterial({ name: '损坏的资料.docx', content: Buffer.from('test', 'utf8') }), /无法读取/u);
  await assert.rejects(parseAnalysisMaterial({ name: '压缩资料.docx', content: samples.large }), /展开后体积过大/u);
  await assert.rejects(parseAnalysisMaterial({ name: '损坏的资料.pdf', content: Buffer.from('%PDF-1.4\n', 'ascii') }), /无法读取/u);

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateStoreSchema(db);
  const knowledge = { id: 'K-PDF', type: 'KnowledgeItem', data: { nameZh: '已有功能说明' } };
  db.prepare('INSERT INTO records(id,json) VALUES(?,?)').run(knowledge.id, JSON.stringify(knowledge));
  db.prepare('INSERT INTO files(id,recordId,name,content) VALUES(?,?,?,?)').run('pdf-original', knowledge.id, pdfName, pdfContent);
  const attachments = await knowledgeAttachmentReader(db)([knowledge.id]);
  const hit = searchKnowledgePassages('批量导入', [knowledge], attachments).top[0];
  assert.equal(hit?.location, '第 1 页');
  assert.equal(hit.file.id, 'pdf-original');
});

function onePagePdf() {
  const characters = Array.from('支持批量导入', character => character.codePointAt(0).toString(16).padStart(4, '0'));
  const stream = 'BT /F1 12 Tf 30 30 Td <' + characters.join('') + '> Tj ET';
  const unicodeMap = [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /FixtureUnicode def', '/CMapType 2 def',
    '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange',
    characters.length + ' beginbfchar', ...characters.map(code => '<' + code + '> <' + code + '>'), 'endbfchar',
    'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>',
    '<< /Length ' + unicodeMap.length + ' >>\nstream\n' + unicodeMap + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ');
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = pdf.length;
  pdf += 'xref\n0 ' + offsets.length + '\n' + offsets.join('\n')
    + '\ntrailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf, 'utf8');
}
