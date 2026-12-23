import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisText, deliveryPrediction, planDelivery } from '../../server/requirements/analysis-delivery.mjs';

const empty = { messages: [] };
const assessment = { requirements: [{ title: '巡检', missingInformation: '谁负责签字？' }] };
const history = { messages: [{ role: 'assistant', artifacts: [
  { format: 'docx', version: 1, title: '巡检报告', options: { owner: true } },
  { format: 'xlsx', version: 2, title: '巡检清单', options: { includeEvidence: false } },
] }] };

test('只响应本轮明确的文件请求，识别格式并排除作为输入的附件', () => {
  for (const [message, formats] of [
    ['请生成 PDF 和 PPT 汇报材料', ['pdf', 'pptx']],
    ['把原来的 PPT 转成 PDF', ['pdf']],
    ['请将结果做成演示文稿', ['pptx']],
    ['按合同.pdf 导出 Word 和 PPTX', ['pptx', 'docx']],
    ['帮我生成一个word', ['docx']],
    ['帮我直接导出excel吧', ['xlsx']],
    ['你能输出一份word给我吗？', ['docx']],
    ['你把这个转成excel', ['xlsx']],
    ['就按补齐后的 8 条，帮我生成一个真正的 xlsx 文件', ['xlsx']],
    ['我要一份可以下载的 Excel', ['xlsx']],
    ['转成 Excel 给我', ['xlsx']],
    ['请把拆解结果整理成excel表格', ['xlsx']],
    ['请把分析结果输出成word和excel给我下载', ['docx', 'xlsx']],
    ['请按验收条件导出一份 Excel', ['xlsx']],
    ['重新分析采购书.docx 后导出 Excel', ['xlsx']],
    ['把 Excel 转成 Word', ['docx']],
    ['把之前生成的 Word 换成 Excel', ['xlsx']],
    ['不要 Word，只要 Excel。', ['xlsx']],
    ['客户要求系统支持导出 Excel。请把评估生成 Word。', ['docx']],
  ]) assert.deepEqual(planDelivery(empty, message)?.targets?.map(item => item.format), formats, message);
  assert.deepEqual(planDelivery(history, '导出', ['docx']).targets.map(item => item.format), ['docx']);
  for (const bad of [[], ['html'], ['docx', 'docx'], 'xlsx']) {
    assert.throws(() => planDelivery(empty, '导出', bad), { status: 400 });
  }
});

test('客户要做的功能、普通追问、源文件格式和禁止导出的话不触发文件生成', () => {
  for (const message of [
    '请根据原始 PPT 分析需求', '系统应支持导出 PDF', '不要生成 PDF 和 PPT', '请把上传的 PPT 和 PDF 中的条款拆开',
    '客户希望每天自动导出 Excel 报表，请分析需求。',
    '新需求：巡检员可将结果导出到 Excel', '给浏览器增加 Excel 导出的功能',
    '业务人员每天自动生成 Word 报告。', '能否支持导出 Excel？',
    '先按现有 8 条给出可粘贴的结构化正文（Word 文档格式）',
    '要求系统能生成 Word 报告，核对一下我们是否支持。',
    '请评估“导出Excel”功能需要多少工时？',
    '用户可以下载 Excel 清单，文档模板需要支持 Word。',
    '系统能否生成 Excel？', '能不能导出 Excel 的功能需要改造吗？',
    '现有 Excel 的负责人列是谁？', '请修改需求标题为月度巡检。',
    '请给我分析一下上传的 Excel 中有哪些问题。', '按报价单.xlsx 更新评估。',
    '别导出，直接在对话里说。', '请不要生成 Word 和 Excel。', '不用给我生成 Excel，只看评估。',
    '请提供 password 字段的校验规则。', '给我 password 字段的校验规则。',
  ]) assert.equal(planDelivery(history, message), undefined, message);
});

test('只修改指定文件，沿用原有选项，修改和取消可以不重复说文件格式', () => {
  assert.deepEqual(planDelivery(history, 'Excel 增加负责部门列，把待确认事项单独放到一个工作表').targets,
    [{ format: 'xlsx', version: 3, title: '巡检清单', options: { includeEvidence: false, department: true, separateQuestions: true } }]);
  assert.deepEqual(planDelivery(history, '把 Word 标题改为《需求评估说明（评审版）》，将待确认事项单列一节').targets,
    [{ format: 'docx', version: 2, title: '需求评估说明（评审版）', options: { owner: true, separateQuestions: true } }]);
  assert.equal(planDelivery(empty, '按汇报摘要模板导出 PDF').targets[0].options.template, 'brief');
  assert.throws(() => planDelivery(empty, '导出', ['pdf'], 'unknown'), { status: 400 });
  assert.equal(planDelivery(history, '再加一列负责人').targets[0].options.owner, true);
  assert.equal(planDelivery(history, '把待确认事项并回主表').targets[0].options.separateQuestions, false);
  assert.deepEqual(planDelivery(history, '把 Excel 里的负责人列删除，保留出处').targets[0].options,
    { includeEvidence: true, owner: false });
  assert.ok(planDelivery(history, 'Excel 增加合同编号列').guidance);
});

test('保留普通业务文案和流式正文末尾空格，不展示模型虚构的交付链接或外发承诺', () => {
  for (const text of [
    '客户目前不支持导出 Excel，需确认验收标准。\n',
    '已核实产品支持导出 Excel，待核实文件大小限制。',
    '系统已支持导出 Excel 报表。用户可下载文件。', '下载链接有效期由项目经理确认。',
    '原件包含 Word、Excel 与 PDF。  ', '  正在核对第 6 行，  ',
  ]) assert.equal(analysisText(text), text);
  assert.equal(analysisText('需确认签发人。我已生成 Excel 文件。'), '需确认签发人。');
  assert.equal(analysisText('请核对范围，我已生成 Word 文件。'), '请核对范围。');
  assert.equal(analysisText('我已生成 Word 文件，还需核对范围。'), '还需核对范围。');
  assert.equal(analysisText('我会把 Word 发到你的邮箱。'), '');
  assert.equal(analysisText('已核实两项。[点击下载](sandbox:/mnt/data/report.docx)'), '已核实两项。');
  assert.equal(analysisText('我已生成 PPT。链接 https://example.com/draft.pdf。'), '');
  assert.equal(analysisText('链接 https://example.com/output.xlsx。'), '');
});

test('导出后建议反映当前文件设置，普通业务建议保持原样', () => {
  const suggestion = options => deliveryPrediction('', assessment, [{ info: { format: 'xlsx', options } }]);
  const next = suggestion({});
  assert.match(next, /待确认/u);
  assert.notEqual(suggestion({ separateQuestions: true }), next);
  assert.equal(deliveryPrediction('再核对 Excel 中的验收标准。', assessment), '再核对 Excel 中的验收标准。');
  assert.doesNotMatch(deliveryPrediction('发到我的邮箱。', assessment), /邮箱/u);
  assert.equal(deliveryPrediction('请导出 Word。', { requirements: [] }), '');
});
