import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../server/assistant.mjs';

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
const ask = (contextId, canRead = () => true) => assistantReply({
  records, user, capabilityId: 'contract.quote-diff', contextId, message: '比对报价与合同差异', canRead, canWrite: () => true,
});

test('同一客户的报价行与合同义务逐项比对差异', () => {
  const reply = ask('Q-1');
  assert.match(reply.content, /1 份报价、1 份合同/u);
  assert.match(reply.content, /数量不一致：服务器/u);
  assert.match(reply.content, /合同未列：实施服务/u);
  assert.match(reply.content, /报价未列：培训服务/u);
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
