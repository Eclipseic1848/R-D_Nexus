import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { previewOffice, renderOffice } from '../../server/artifacts/office.mjs';

const input = {
  title: '质检与归档', summary: '先复核，再归档。',
  requirements: [
    { title: '复核', description: '=1+2', scope: '检验单', acceptanceCriteria: '逐条回查\n保留原始编号',
      owner: '张主管', department: '质检部', people: '2 人', hours: '16 人时', cost: '3200 元', estimateBasis: '按原报价核算',
      capability: '已支持回查', feasibility: '排期待定', missingInformation: '谁负责签发？',
      evidence: [
        { sourceName: '采购书.txt', locator: '第 6 行', quote: '=原始编号', fields: ['acceptanceCriteria'] },
        { sourceName: '报价单', locator: '第 2 行', quote: '每人时 200 元', fields: ['cost'] },
      ] },
    { title: '归档', description: '#REF!', scope: '已复核记录', hours: 0 },
  ],
};

test('PDF 与 PPT 长段落分页后中文正文、出处和页序可回读，摘要排除未选字段', async () => {
  const scope = '零件复核与联合检验，保留编号。'.repeat(154) + '末页交接 ABC-019';
  for (const format of ['pdf', 'pptx']) {
    const bytes = await renderOffice({ ...input, format, requirements: [{ ...input.requirements[0], scope }],
      options: { includeEstimates: false, separateQuestions: true } });
    assert.equal(bytes.subarray(0, 2).toString(), format === 'pdf' ? '%P' : 'PK');
    const { pages } = await previewOffice(format, bytes);
    assert.ok(pages.length >= 2);
    const text = pages.map(({ lines }, i) => {
      assert.equal(lines[0].replace(/\s/gu, ''), '需求分析/' + (i + 1) + '·' + pages.length);
      return lines.slice(1).join('');
    }).join('');
    assert.ok(text.includes(scope));
    assert.match(text, /采购书.txt · 第 6 行/u);
    assert.match(text, /待确认事项.*谁负责签发/u);
    assert.doesNotMatch(text, /报价单|3200|16 人时/u);
  }
  for (const format of ['pdf', 'pptx', 'docx', 'xlsx']) {
    const bytes = await renderOffice({ ...input, format, options: { template: 'brief', includeEstimates: false, includeEvidence: false } });
    const body = JSON.stringify(await previewOffice(format, bytes));
    assert.match(body, /排期待定/u);
    assert.doesNotMatch(body, /报价单|采购书|3200|=1\+2/u);
  }
  await assert.rejects(previewOffice('pdf', Buffer.from('无效文件')), { status: 503 });
});

// 独立打开实际二进制，校验包内关系、正文和工作表，而非只看文件后缀。
function inspect(bytes, format) {
  assert.ok(Buffer.isBuffer(bytes));
  const reader = [
    'import io, json, sys, zipfile',
    'data = io.BytesIO(sys.stdin.buffer.read())',
    'assert zipfile.ZipFile(data).testzip() is None',
    'if sys.argv[1] == "docx":',
    '    from docx import Document',
    '    result = [p.text for p in Document(data).paragraphs]',
    'else:',
    '    from openpyxl import load_workbook',
    '    book = load_workbook(data)',
    '    assert all(s.sheet_properties.pageSetUpPr.fitToPage and s.page_setup.fitToWidth == 1 for s in book)',
    '    assert not any(c.data_type in ("f","e") or c.hyperlink for s in book for row in s for c in row)',
    '    result = {s.title: list(s.values) for s in book}',
    'print(json.dumps(result, ensure_ascii=False))',
  ].join('\n');
  return JSON.parse(execFileSync('python', ['-E', '-P', '-X', 'utf8', '-c', reader, format],
    { input: bytes, encoding: 'utf8', windowsHide: true, timeout: 30_000 }));
}

test('Excel 保留七列清单、逐项投入、可核对的出处和原样文本', async () => {
  const sheets = inspect(await renderOffice({ ...input, format: 'xlsx' }), 'xlsx');
  const [headers, first, second] = sheets.需求清单;
  assert.deepEqual(headers, ['序号', '需求标题', '业务描述', '范围', '验收条件', '投入依据', '待确认']);
  assert.deepEqual(first.slice(0, 5), [1, '复核', '=1+2', '检验单', input.requirements[0].acceptanceCriteria]);
  assert.match(first[5], /2 人[\s\S]*16 人时[\s\S]*3200 元[\s\S]*按原报价核算/u);
  assert.equal(first[6], '谁负责签发？');
  assert.equal(second[2], '#REF!');
  assert.match(second[5], /0/u);
  assert.ok(!second[5].includes('3200'));
  assert.ok(['复核', '采购书.txt', '第 6 行', '=原始编号'].every(text => sheets.出处[1].includes(text)));
  assert.match(JSON.stringify(sheets.分析概览), /先复核，再归档。.*已支持回查.*排期待定/u);
});

test('Word 保留长中文、各项投入、责任人和证据，把未决事项列在独立章节', async () => {
  const description = '连续正文'.repeat(900);
  const bytes = await renderOffice({ ...input, format: 'docx',
    requirements: [{ ...input.requirements[0], description }, input.requirements[1]],
    options: { owner: true, department: true, separateQuestions: true, subtitle: '项目评审版' } });
  const body = inspect(bytes, 'docx').join('\n');
  for (const text of [input.title, '项目评审版', input.summary, description, '负责人　张主管', '负责部门　质检部', '负责部门　待确认', '2 人',
    '16 人时', '3200 元', '按原报价核算', '第 6 行', '=原始编号', '已支持回查', '排期待定']) assert.ok(body.includes(text), text);
  assert.match(body, /归档[\s\S]*待确认事项[\s\S]*谁负责签发？/u);
  assert.equal(body.split('谁负责签发？').length, 2);
});

test('可选列与独立待确认表生效，关闭投入后也不导出专属的报价凭据', async () => {
  const options = { owner: true, department: true, separateQuestions: true, columns: ['title', 'scope'], includeEstimates: false };
  const sheets = inspect(await renderOffice({ ...input, format: 'xlsx', options }), 'xlsx');
  assert.deepEqual(sheets.需求清单, [['需求标题', '范围', '负责人', '负责部门'],
    ['复核', '检验单', '张主管', '质检部'], ['归档', '已复核记录', '待确认', '待确认']]);
  assert.ok(sheets.待确认事项[1].includes('谁负责签发？'));
  assert.equal(sheets.出处.length, 2);
  assert.doesNotMatch(JSON.stringify(sheets), /3200 元|报价单|按原报价/u);
  const word = inspect(await renderOffice({ ...input, format: 'docx', options: { ...options, includeEvidence: false } }), 'docx');
  assert.doesNotMatch(word.join('\n'), /采购书|=原始编号|3200 元|报价单|按原报价/u);
});

test('长文本不会被 Excel 静默截断，无法生成的格式和内容不得返回文件', async () => {
  const scope = '中文说明'.repeat(8400) + '结尾';
  const result = inspect(await renderOffice({ ...input, format: 'xlsx', requirements: [{ title: '归档', scope }] }), 'xlsx');
  assert.equal(result.需求清单.slice(1).map(row => row[3]).join(''), scope);
  await assert.rejects(renderOffice({ ...input, format: 'html' }));
  await assert.rejects(renderOffice({ ...input, format: 'docx', requirements: [] }));
  await assert.rejects(renderOffice({ ...input, format: 'xlsx', title: '无效\u0000标题' }));
});
