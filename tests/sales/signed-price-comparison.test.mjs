import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantReply, visibleThread } from '../../server/assistants/assistant.mjs';

const row = (id, type, data) => ({ id, type, data: { nameZh: id, ...data }, frozen: true });
const approved = row('APPROVED', 'ControlledConcept', { nameZh: '已批准' });
const active = row('ACTIVE', 'ControlledConcept', { nameZh: '已生效' });
const quote = row('报价一版', 'Quote', { hasCustomer: ['客户'], currentStatus: approved.id });
const contract = row('生效合同', 'Contract', { hasCustomer: ['客户'], currentStatus: active.id });
const line = row('报价设备', 'QuoteLine', { quoteLineOf: quote.id, quantity: 2, unitCode: '台', unitPrice: 12000, currency: 'CNY', taxBasis: '含税' });
const obligation = row('签约设备', 'ContractObligation', { obligationOf: contract.id, quantity: 2, unitCode: '台', supportedBy: ['签约价'] });
const source = row('签约原件', 'Document', {});
const evidence = row('原件摘录', 'DocumentVersion', { aboutEntity: [obligation.id, contract.id, line.id, source.id], fileLocation: '/api/files/ab228ebf-515f-47f4-baae-6e8e65b228b1', description: '签署原件.xlsx' });
const price = row('签约价', 'PriceRecord', { scopeKey: '合同签约单价', recordBasis: 'Actual', priceFor: obligation.id,
  aboutEntity: [line.id], supportedBy: [source.id, evidence.id], unitPrice: 11500, currency: 'CNY', taxBasis: '含税', unitCode: '台' });
const base = [quote, contract, approved, active, line, obligation, source, evidence, price];
const ask = (records = base, canRead = () => true) => assistantReply({ records, user: { id: '经办', role: 'viewer' }, canRead, canWrite: () => false,
  capabilityId: 'contract.quote-diff', contextId: quote.id, fields: { counterpartId: contract.id }, message: '核对合同与报价' });
const patch = (record, data) => base.map(item => item === record ? { ...item, data: { ...item.data, ...data } } : item);

test('逐项读取所选签约依据，配对可以异名，按签约金额减报价金额算差额', () => {
  const reply = ask();
  assert.match(reply.content, /报价设备.*签约设备/u);
  assert.match(reply.content, /24000\.00.*23000\.00.*-1000\.00/u);
  assert.doesNotMatch(reply.content, /合同未列|报价未列/u);
  for (const item of [quote, contract, line, obligation, price, source, evidence])
    assert.ok(reply.references.some(ref => ref.id === item.id), item.id);
  const adjusted = { ...price, id: '调后单价', data: { ...price.data, unitPrice: 10000, replacesPrice: price.id } };
  const update = ask([...patch(obligation, { supportedBy: [adjusted.id] }), adjusted]);
  assert.match(update.content, /24000\.00.*20000\.00.*-4000\.00/u);
  assert.ok(!update.references.some(ref => ref.id === price.id));
});

test('含税不同、币种不一和计价单位不同均单列口径且不算差额，零单价与未登记单价有别', () => {
  const service = base.map(item => item === line ? { ...line, data: { ...line.data, quantity: 1, unitPrice: 3600, unitCode: '项' } }
    : item === obligation ? { ...obligation, data: { ...obligation.data, quantity: 1, unitCode: '项' } }
    : item === price ? { ...price, data: { ...price.data, unitPrice: 3600, unitCode: '项', taxBasis: '不含税' } } : item);
  const mismatchedTax = ask(service);
  assert.match(mismatchedTax.content, /3600 CNY\/项（含税）.*3600 CNY\/项（不含税）.*税口径不一致/u);
  assert.doesNotMatch(mismatchedTax.content, /金额差额/u);
  for (const [field, value, reason] of [['taxBasis', '不含税', '税口径'], ['currency', 'USD', '币种'], ['unitCode', '套', '单位']]) {
    const reply = ask(patch(price, { [field]: value }));
    assert.match(reply.content, new RegExp(reason + '不一致', 'u'));
    assert.doesNotMatch(reply.content, /金额差额 [+-]?\d/u);
  }
  assert.match(ask(patch(line, { unitPrice: null })).content, /报价单价.*(缺|待|未)/u);
  assert.doesNotMatch(ask(patch(line, { unitPrice: null })).content, /24000\.00/u);
  assert.match(ask(patch(price, { unitPrice: 0 })).content, /24000\.00.*0\.00.*-24000\.00/u);
  const decimal = patch(price, { unitPrice: 1.005 }).map(item => item === line ? { ...line, data: { ...line.data, quantity: 1, unitPrice: 1.015 } }
    : item === obligation ? { ...obligation, data: { ...obligation.data, quantity: 1 } } : item);
  assert.match(ask(decimal).content, /1\.02.*1\.01.*-0\.01/u);
});

test('原件或价格撤权后隐藏金额，供应商价格、未确认单据和其他报价行均不取用', () => {
  for (const id of [source.id, evidence.id, price.id]) {
    const allowed = (_, item) => item.id !== id;
    assert.doesNotMatch(ask(base, allowed).content, /11500|23000|-1000/u);
    const old = visibleThread({ capabilityId: 'contract.quote-diff', contextId: quote.id, messages: [ask()] }, base, { role: 'viewer' }, allowed);
    assert.doesNotMatch(JSON.stringify(old), /11500|23000|-1000|签署原件/u);
  }
  for (const records of [patch(price, { scopeKey: '供应商采购价' }), patch(price, { aboutEntity: ['其他报价行'] }),
    patch(quote, { currentStatus: '' }), patch(contract, { currentStatus: '' }), patch(evidence, { aboutEntity: ['其他合同'] })])
    assert.doesNotMatch(ask(records).content, /11500|23000|-1000/u);
});
