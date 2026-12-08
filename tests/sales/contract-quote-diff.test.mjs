import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../../server/assistants/assistant.mjs';
import { compareContractQuote } from '../../server/sales/contract-quote-diff.ts';

const user = { id: 'sales', role: 'manager', personId: 'PERSON-SALES', managementOrgId: 'ORG-SALES' };
const record = (id, type, data) => ({ id, type, version: 1, frozen: true, data: { entityId: id, nameZh: id, ...data } });
const records = [
  record('Q-1', 'Quote', { nameZh: '一期报价', hasCustomer: ['CUST-1'] }),
  record('K-1', 'Contract', { nameZh: '一期合同', hasCustomer: ['CUST-1'] }),
  record('L-1', 'QuoteLine', { nameZh: '服务器', quoteLineOf: ['Q-1'], quantity: 2, unitCode: '台', serviceTerm: '1年' }),
  record('L-2', 'QuoteLine', { nameZh: '实施服务', quoteLineOf: ['Q-1'], quantity: 1, unitCode: '项' }),
  record('O-1', 'ContractObligation', { nameZh: '服务器', obligationOf: ['K-1'], quantity: 3, unitCode: '台', serviceTerm: '1年' }),
  record('O-2', 'ContractObligation', { nameZh: '培训服务', obligationOf: ['K-1'], quantity: 1, unitCode: '项' }),
  record('Q-2', 'Quote', { nameZh: '独立报价', hasCustomer: ['CUST-2'] }),
];
const ask = (contextId, canRead = () => true, source = records, fields = {}) => assistantReply({
  records: source, user, fields, capabilityId: 'contract.quote-diff', contextId, message: '比对报价与合同差异', canRead, canWrite: () => false,
});

test('同一客户的报价行与合同义务逐项比对差异', () => {
  const reply = ask('Q-1');
  assert.match(reply.content, /1 份报价、1 份合同/u);
  assert.match(reply.content, /数量不一致：服务器/u);
  assert.match(reply.content, /合同未列：实施服务/u);
  assert.match(reply.content, /报价未列：培训服务/u);
  assert.equal(compareContractQuote(records[0], records).summary, '核对 2 条报价明细、2 项合同义务，发现 3 项差异、0 项待核对');
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['Q-1', 'K-1', 'L-1', 'L-2', 'O-1', 'O-2']));
});

test('找不到同客户合同时明确说明无法比对', () => {
  const reply = ask('Q-2');
  assert.match(reply.content, /无法比对/u);
  assert.deepEqual(reply.references.map(item => item.id), ['Q-2']);
});

test('无权查看的合同和报价行不参与比对', () => {
  const reply = ask('Q-1', (_user, item) => item.id !== 'K-1' && item.id !== 'O-1');
  assert.match(reply.content, /无法比对/u);
  assert.ok(!reply.references.some(item => ['K-1', 'O-1'].includes(item.id)));
});

test('旧单据可从唯一可见商机核对客户，有显式客户时按单据核对', () => {
  const quote = record('Q-OLD', 'Quote', { nameZh: '历史报价', forOpportunity: 'OP' });
  const origin = record('OP', 'Opportunity', { hasCustomer: 'CUST-1' });
  const contract = records[1];
  const related = ask(quote.id, undefined, [quote, origin, contract]);
  assert.deepEqual(related.references.map(item => item.id), [quote.id, contract.id, origin.id]);
  const hidden = ask(quote.id, (_, item) => item.id !== origin.id, [quote, origin, contract]);
  assert.match(hidden.content, /无法确定.*客户/u);
  assert.deepEqual(hidden.references.map(item => item.id), [quote.id]);
  const otherCustomer = { ...quote, data: { ...quote.data, hasCustomer: 'CUST-2' } };
  assert.doesNotMatch(ask(quote.id, undefined, [otherCustomer, origin, contract]).content, /一期合同/u);
});

test('同客多份合同先选对方单据，选定后只比所选合同且前后顺序不影响结论', () => {
  const source = [...records, record('K-3', 'Contract', { nameZh: '售后合同', hasCustomer: 'CUST-1' }),
    record('O-3', 'ContractObligation', { nameZh: '服务器', quantity: 9, obligationOf: 'K-3' })];
  const pending = ask('Q-1', undefined, source);
  assert.match(pending.content, /选择.*合同/u);
  assert.equal(compareContractQuote(records[0], source).summary, '有 2 份可选合同，需先选定一份再比对');
  assert.doesNotMatch(pending.content, /数量不一致|未列|未发现/u);
  assert.deepEqual(new Set(pending.references.map(item => item.id)), new Set(['Q-1', 'K-1', 'K-3']));
  for (const rows of [source, [...source].reverse()]) {
    const compared = ask('Q-1', undefined, rows, { counterpartId: 'K-3' });
    assert.match(compared.content, /售后合同[\s\S]*报价 2，合同 9/u);
    assert.ok(compared.references.every(item => !['K-1', 'O-1', 'O-2'].includes(item.id)));
  }
  for (const id of ['Q-1', 'L-1', 'K-3', 'missing']) {
    assert.throws(() => ask('Q-1', (_, item) => item.id !== 'K-3', source, { counterpartId: id }), { status: 404 });
  }
  assert.throws(() => ask('K-1', undefined, source, { counterpartId: 'Q-2' }), { status: 404 });
});

test('明细缺失、同名多行和缺字段都提示具体待核对项', () => {
  const empty = ask('K-1', undefined, records.slice(0, 2));
  assert.match(empty.content, /明细|合同义务/u);
  assert.doesNotMatch(empty.content, /0 项差异|未发现|未列/u);
  const repeated = [...records, record('O-repeat', 'ContractObligation', { nameZh: ' 服务器 ', quantity: 8, obligationOf: 'K-1' })];
  const ambiguous = ask('Q-1', undefined, repeated);
  assert.match(ambiguous.content, /同名[\s\S]*服务器|服务器[\s\S]*同名/u);
  assert.doesNotMatch(ambiguous.content, /数量不一致/u);
  const same = [records[0], records[1], records[2], { ...records[4], data: { ...records[4].data, quantity: 2 } }];
  const optional = ask('Q-1', undefined, same);
  assert.match(optional.content, /数量、单位、服务期限[\s\S]*一致/u);
  assert.doesNotMatch(optional.content, /条款|待核对/u);
  const incomplete = ask('Q-1', undefined, [...same.slice(0, 3), { ...same[3], data: { ...same[3].data, clauseText: '按验收清单办理' } }]);
  assert.match(incomplete.content, /条款[\s\S]*(未填写|缺)|未填写[\s\S]*条款/u);
  assert.doesNotMatch(incomplete.content, /0 项差异|未发现/u);
});

test('状态按可见的实际档案显示，完整明细一致时才给出一致结论；撤去末行权限后隐藏历史', () => {
  const scoped = [
    { ...records[0], data: { ...records[0].data, currentStatus: 'STATUS-DRAFT' } },
    { ...records[1], data: { ...records[1].data, currentStatus: 'STATUS-SIGNED' } },
    record('STATUS-DRAFT', 'ControlledConcept', { nameZh: '草稿' }),
    record('STATUS-SIGNED', 'ControlledConcept', { nameZh: '已生效' }),
  ];
  for (let i = 0; i < 25; i++) {
    const data = { nameZh: '明细' + i, quantity: i + 1, unitCode: '项', serviceTerm: '6个月', clauseText: '按验收条款履行' };
    scoped.push(record('QL-' + i, 'QuoteLine', { ...data, quoteLineOf: 'Q-1' }),
      record('OB-' + i, 'ContractObligation', { ...data, obligationOf: 'K-1' }));
  }
  const reply = ask('K-1', undefined, scoped, { counterpartId: 'Q-1' });
  assert.match(reply.content, /一期报价」（草稿）[\s\S]*一期合同」（已生效）/u);
  assert.match(reply.content, /数量、单位、服务期限、条款[\s\S]*一致/u);
  assert.match(reply.content, /条款中的金额仅供比对单据文字[\s\S]*「登记签约价格」关联报价行和签约原件/u);
  assert.doesNotMatch(reply.content, /已批准/u);
  assert.ok(reply.references.some(item => item.id === 'OB-24'));
  const history = visibleThread({ capabilityId: 'contract.quote-diff', contextId: 'K-1', messages: [reply] }, scoped, user, (_, item) => item.id !== 'OB-24');
  assert.deepEqual(history.messages[0].references, []);
  assert.doesNotMatch(history.messages[0].content, /一期合同|条款文字一致/u);
});
