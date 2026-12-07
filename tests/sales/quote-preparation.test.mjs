import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quoteLineAmount } from '../../server/finance/money.ts';
import { parseQuoteDraft, quotePreparation } from '../../server/sales/quote-preparation.ts';
import { revisedText } from '../../server/assistants/business-text-revision.mjs';

test('报价草稿只替换唯一对应的原文，多处及交叠的匹配需重新定位', () => {
  const draft = '现场实施。\n维保：半年。\n价格沿用报价表。';
  assert.equal(revisedText(draft, [{ original: '半年', replacement: '一年' }]), '现场实施。\n维保：一年。\n价格沿用报价表。');
  for (const edits of [[{ original: '。', replacement: '；' }], [{ original: '一年', replacement: '三年' }],
    [{ original: '维保：半年', replacement: '质保一年' }, { original: '半年', replacement: '一年' }]]) {
    assert.throws(() => revisedText(draft, edits), { status: 502 });
  }
});

const record = (id, type, data = {}, extra = {}) => ({ id, type, data: { nameZh: id, ...data }, version: 1, ...extra });
const cost = (id, amountFor, data = {}, extra = {}) => record(id, 'CostRecord', {
  amountFor, amount: 4200, currency: 'CNY', taxBasis: '不含税', accountingBasis: '权责', recordBasis: 'Actual',
  inPeriod: '期间', currentStatus: '已确认', ...data,
}, { frozen: true, ...extra });

const opportunity = record('商机', 'Opportunity', {
  hasCustomer: ['客户', '联合客户'], description: '新增研发协作平台', convertedToRequirement: ['需求'], supportedBy: ['客户范围原件'],
});
const otherOpportunity = record('同客户其他商机', 'Opportunity', { hasCustomer: ['客户'] });
const quote = record('报价方案', 'Quote', {
  businessCode: ['BJ-001'], currentStatus: '草稿', forOpportunity: ['商机'], effectiveFrom: '2026-11-19', effectiveTo: '2026-12-01',
});
const records = [
  opportunity, otherOpportunity, quote,
  record('客户', 'Organization'), record('联合客户', 'Organization'), record('其他客户', 'Organization'),
  record('已确认', 'ControlledConcept'), record('草稿', 'ControlledConcept'), record('期间', 'TimePeriod'),
  record('需求', 'CustomerRequirement', { description: '交付报表和培训' }),
  record('会议纪要', 'CustomerInteraction', { forOpportunity: ['商机'], hasCustomer: ['客户'], description: '部署到园区内网', supportedBy: ['客户范围原件'] }),
  record('其他客户沟通', 'CustomerInteraction', { forOpportunity: ['商机'], hasCustomer: ['其他客户'] }),
  record('项目', 'POCProject', { forOpportunity: ['商机'], hasCustomer: ['联合客户'], produces: ['方案'] }),
  record('异客户项目', 'Project', { forOpportunity: ['商机'], hasCustomer: ['其他客户'] }),
  record('其他项目', 'Project', { forOpportunity: ['同客户其他商机'], hasCustomer: ['客户'] }),
  record('方案', 'Document', { description: '单节点部署和培训方案' }),
  record('旧方案', 'DocumentVersion', { documentVersionOf: '方案', versionLabel: 'R0' }),
  record('方案一版', 'DocumentVersion', { documentVersionOf: '方案', versionLabel: 'R1', supersedes: ['旧方案'], supportedBy: ['附件'] }),
  record('附件', 'Document'),
  record('出差凭证', 'Document', { aboutEntity: ['项目'] }),
  record('出差凭证原件', 'DocumentVersion', { documentVersionOf: '出差凭证', aboutEntity: ['项目'] }),
  record('客户范围', 'Document', { aboutEntity: ['项目'] }),
  record('客户范围原件', 'DocumentVersion', { documentVersionOf: '客户范围' }),
  record('其他项目方案', 'Document', { aboutEntity: ['其他项目'] }),
  record('产品', 'Product'),
  record('版本', 'ProductVersion', { versionOf: '产品' }),
  cost('项目人工', '项目'),
  cost('客户现场', '商机', { amount: 112.50, currency: 'USD', taxBasis: '含税' }),
  cost('历史已发生', '项目', { recordBasis: null, amountKind: '已发生差旅成本', supportedBy: ['出差凭证原件'] }),
  cost('成本预测', '项目', { recordBasis: 'Forecast' }),
  cost('未确认成本预测', '项目', { recordBasis: 'Forecast', currentStatus: '草稿' }, { frozen: false }),
  cost('草稿成本', '项目', { currentStatus: '草稿' }, { frozen: false }),
  cost('异客户成本', '异客户项目'),
  cost('其他商机成本', '其他项目'),
  record('旧明细', 'QuoteLine', { quoteLineOf: '报价方案', quotedItem: '产品', quantity: 1, unitCode: '套', supportedBy: ['项目人工'] }),
  record('其他明细', 'QuoteLine', { quoteLineOf: '另一报价', quotedItem: '产品', quantity: 1 }),
];

const workspace = (overrides = {}) => quotePreparation({ records, opportunities: [opportunity, otherOpportunity],
  opportunityId: '商机', ...overrides });

const input = (context, changes = {}) => ({
  opportunityId: '商机', basisToken: context.basisToken, quoteId: context.draft?.id, requestId: '提交批次',
  title: '园区内网研发协作报价', description: '部署并提供培训', start: '2026-11-19', end: '2026-11-30',
  lines: [{ itemId: '产品', title: '软件与部署', quantity: 2.5, unitCode: '套', currency: 'CNY',
    taxBasis: '含税', unitPrice: '95.25', serviceTerm: '', note: '按一次性交付范围和经办确认单价测算', costIds: ['项目人工'] }],
  ...changes,
});

test('商机取其客户范围、技术方案和已确认成本口径，旧报价保留原编号和可补充明细', () => {
  const context = workspace({ opportunityId: undefined, quoteId: '报价方案' });
  assert.equal(context.opportunity.id, '商机');
  assert.deepEqual(new Set(context.opportunity.customers.map(item => item.id)), new Set(['客户', '联合客户']));
  assert.deepEqual(new Set(context.requirements.map(item => item.id)), new Set(['需求', '会议纪要']));
  assert.deepEqual(context.requirements.find(item => item.id === '会议纪要').evidence.map(item => item.id), ['客户范围原件']);
  assert.deepEqual(context.plans.map(item => [item.id, item.revision]), [['方案一版', 'R1']]);
  assert.equal(context.plans.find(item => item.id === '方案一版').evidence[0].id, '附件');
  assert.deepEqual(context.pricedItems.map(item => item.id), ['产品']);
  assert.deepEqual(new Set(context.costs.map(item => item.id)), new Set(['项目人工', '客户现场', '历史已发生', '成本预测']));
  assert.equal(context.costs.find(item => item.id === '客户现场').currency, 'USD');
  assert.equal(context.costs.find(item => item.id === '历史已发生').basis, '实际成本');
  assert.deepEqual(context.costs.find(item => item.id === '历史已发生').evidence.map(item => item.id), ['出差凭证原件']);
  assert.equal(context.costs.find(item => item.id === '成本预测').basis, '预测成本');
  assert.equal(context.costs.find(item => item.id === '项目人工').scope.id, '项目');
  assert.equal(context.costs.find(item => item.id === '项目人工').period.id, '期间');
  assert.equal(context.draft.code, 'BJ-001');
  assert.equal(context.draft.end, '2026-11-30');
  assert.deepEqual(context.draft.lines.map(line => [line.id, line.unitPrice, line.costIds]), [['旧明细', '', ['项目人工']]]);
});

test('经办人单价逐行精确舍入，已知成本仅做依据，不合并不同币种和税口径', () => {
  const context = workspace();
  const { lines: [line] } = input(context);
  const result = parseQuoteDraft(input(context, { lines: [
    { ...line, amount: 4200 },
    { ...line, quantity: 1, unitPrice: '1.005', costIds: [] },
    { ...line, quantity: 1, unitPrice: 10, taxBasis: '不含税' },
    { ...line, quantity: 1, unitPrice: 9, currency: 'usd', costIds: ['客户现场'] },
  ] }), context);
  assert.deepEqual(result.lines.map(entry => entry.amount), [238.13, 1.01, 10, 9]);
  assert.deepEqual(result.totals, [
    { amount: 239.14, currency: 'CNY', taxBasis: '含税' },
    { amount: 10, currency: 'CNY', taxBasis: '不含税' },
    { amount: 9, currency: 'USD', taxBasis: '含税' },
  ]);
  assert.equal(result.end, '2026-12-01');
  assert.equal(quoteLineAmount('', '5'), null);
  assert.equal(quoteLineAmount('4', '0'), 0);
});

test('草稿更新由其明细及依据版本检测，不受商机选择列表影响，保存按当前范围核对', () => {
  const context = workspace({ quoteId: '报价方案' });
  const { lines: [line] } = input(context);
  assert.equal(workspace({ quoteId: '报价方案', opportunities: [opportunity] }).basisToken, context.basisToken);
  const changed = workspace({ quoteId: '报价方案', records: records.map(item => item.id === '旧明细' ? { ...item, version: 2 } : item) });
  assert.throws(() => parseQuoteDraft(input(context), changed), { status: 409 });
  for (const invalid of [
    { id: '其他明细' }, { itemId: '版本' }, { taxBasis: 'Unknown' }, { costIds: ['其他商机成本'] }, { serviceTerm: '一年' }, { note: '' },
  ]) {
    assert.throws(() => parseQuoteDraft(input(context, { lines: [{ ...line, ...invalid }] }), context), { status: 422 });
  }
  assert.doesNotThrow(() => parseQuoteDraft(input(context, { lines: [{ ...line, id: '旧明细', serviceTerm: 'P1Y' }] }), context));
});

test('多个关联商机由经办人选择，归档商机不阻止打开原报价', () => {
  const relatedQuote = record('多商机报价', 'Quote', { businessCode: 'BJ-002', forOpportunity: ['商机', '同客户其他商机'] });
  const context = workspace({ records: [...records, relatedQuote], opportunityId: undefined, quoteId: relatedQuote.id });
  assert.equal(context.draft.code, 'BJ-002');
  assert.equal(context.opportunity, null);
  assert.deepEqual(new Set(context.opportunities.map(item => item.id)), new Set(['商机', '同客户其他商机']));
  const archived = workspace({ records: records.map(item => item === opportunity ? { ...item, archived: true } : item),
    opportunities: [otherOpportunity], opportunityId: undefined, quoteId: quote.id });
  assert.equal(archived.draft.id, quote.id);
  assert.equal(archived.opportunity, null);
  assert.deepEqual(archived.opportunities, []);
});
