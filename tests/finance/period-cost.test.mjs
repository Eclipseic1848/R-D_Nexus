import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../../server/assistants/assistant.mjs';

const user = { id: 'pm', role: 'manager', personId: 'PERSON-PM', managementOrgId: 'ORG-PM' };
const record = (id, type, data, frozen = true) => ({ id, type, version: 1, frozen, data: { entityId: id, nameZh: id, ...data } });
const records = [
  record('STATUS-CONFIRMED', 'ControlledConcept', { nameZh: '已确认' }),
  record('PRJ-1', 'Project', { nameZh: '一期项目' }),
  record('PRJ-2', 'Project', { nameZh: '共享平台项目' }),
  record('TP-NOV', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
  record('BUDGET-1', 'Budget', { amountFor: ['PRJ-1'], amount: 1000, currency: 'CNY', inPeriod: ['TP-NOV'], currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-1', 'CostRecord', { amountFor: ['PRJ-1'], amount: 300, currency: 'CNY', confirmedDate: '2026-11-05', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-2', 'CostRecord', { amountFor: ['PRJ-1'], amount: 200, currency: 'CNY', confirmedDate: '2026-11-20', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-OUT', 'CostRecord', { amountFor: ['PRJ-1'], amount: 999, currency: 'CNY', confirmedDate: '2026-10-01', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-DRAFT', 'CostRecord', { amountFor: ['PRJ-1'], amount: 888, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }, false),
  record('COST-SHARED', 'CostRecord', { amountFor: 'PRJ-2', amount: 90, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }),
  record('ALLOC-1', 'CostAllocation', { amountFor: ['PRJ-1'], allocatedFromCost: 'COST-SHARED', amount: 50, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }),
];
const ask = (fields = { periodStart: '2026-11-01', periodEnd: '2026-11-30' }, source = records, canRead = () => true) => assistantReply({
  records: source, user, capabilityId: 'cost.period', contextId: 'PRJ-1', message: '汇总本月成本', fields,
  canRead, canWrite: () => true, includeCostLedger: true,
});

test('按期间汇总已确认成本和分摊，并与已确认预算比对', () => {
  const reply = ask();
  assert.deepEqual(reply.costLedger.map(item => item.id).sort(), ['ALLOC-1', 'BUDGET-1', 'COST-1', 'COST-2']);
  assert.deepEqual(reply.costPeriod, { periodStart: '2026-11-01', periodEnd: '2026-11-30' });
  assert.match(reply.content, /2026-11-01 至 2026-11-30/u);
  assert.match(reply.content, /已确认成本 550\.00，预算 1000\.00，差额 -450\.00/u);
  assert.ok(reply.content.includes('550.00 − 1000.00 = -450.00'));
  assert.match(reply.content, /成本记录 2 条、分摊 1 条、已确认预算 1 条/u);
  assert.doesNotMatch(reply.content, /预算按相交统计期间的全额列示/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'TP-NOV', 'BUDGET-1', 'COST-1', 'COST-2', 'ALLOC-1']));
});

test('同一来源成本在本项目计一次，其他项目的分摊仍计入', () => {
  const duplicate = record('ALLOC-SAME', 'CostAllocation', { amountFor: 'PRJ-1', allocatedFromCost: 'COST-1', amount: 300, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' });
  const reply = ask(undefined, [...records, duplicate]);
  assert.match(reply.content, /已确认成本 550\.00，预算 1000\.00，差额 -450\.00/u);
  assert.match(reply.content, /成本记录 2 条、分摊 1 条/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'TP-NOV', 'BUDGET-1', 'COST-1', 'COST-2', 'ALLOC-1']));
});

test('分摊按上海登记日归入期间，期外的来源成本不会排除分摊', () => {
  const allocation = {
    ...record('ALLOC-NOV', 'CostAllocation', { amountFor: 'PRJ-1', allocatedFromCost: 'COST-OUT', amount: 40, currency: 'CNY', inPeriod: 'TP-NOV', currentStatus: 'STATUS-CONFIRMED' }),
    createdAt: '2026-10-31T16:30:00Z',
  };
  const reply = ask({ periodStart: '2026-11-01', periodEnd: '2026-11-01' }, [...records, allocation]);
  assert.match(reply.content, /已确认成本 40\.00，预算 1000\.00，差额 -960\.00/u);
  assert.match(reply.content, /预算按相交统计期间的全额列示/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'TP-NOV', 'BUDGET-1', 'ALLOC-NOV']));
});

test('期间无效或无记录的月份给出明确说明', () => {
  assert.throws(() => ask({ periodStart: '2026-12-01', periodEnd: '2026-11-01' }), /有效的期间/u);
  const empty = ask({ periodStart: '2026-09-01', periodEnd: '2026-09-30' });
  assert.match(empty.content, /没有已确认的成本或预算记录/u);
});

test('期间结束日排他，老预算缺少可确认的统计期间时单列待核对', () => {
  const last = ask({ periodStart: '2026-11-30', periodEnd: '2026-11-30' });
  assert.match(last.content, /预算 1000\.00/u);
  const next = ask({ periodStart: '2026-12-01', periodEnd: '2026-12-01' });
  assert.match(next.content, /没有已确认的成本或预算记录/u);
  assert.doesNotMatch(next.content, /1000/u);
  const base = records.find(item => item.type === 'Budget').data;
  const extra = [
    record('INVALID', 'TimePeriod', { periodStart: '2026-11-10', periodEnd: '2026-11-01' }),
    record('HIDDEN', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    ...[['旧预算', null], ['无效期间预算', 'INVALID'], ['多期间预算', ['TP-NOV','HIDDEN']], ['缺期间依据的预算', 'HIDDEN']].map(([id, period]) =>
      record(id, 'Budget', { ...base, nameZh: id, inPeriod: period, amount: 9999 })),
  ];
  const reply = ask(undefined, [...records, ...extra], (_, item) => item.id !== 'HIDDEN');
  assert.match(reply.content, /已确认成本 550\.00，已归期预算 1000\.00，预算差额待核对/u);
  for (const budget of extra.filter(item => item.type === 'Budget')) assert.ok(reply.content.includes(budget.id));
  assert.doesNotMatch(JSON.stringify(reply), /9999|HIDDEN|-450\.00/u);
});

test('汇总引用覆盖统计期间和最后一笔成本，撤权后历史不再展示原金额', () => {
  const first = records.find(item => item.id === 'COST-1');
  const more = Array.from({ length: 42 }, (_, i) => record('零星费用' + i, 'CostRecord', { ...first.data, amount: 1 }));
  const source = [...records, ...more];
  const reply = ask(undefined, source);
  assert.match(reply.content, /已确认成本 592\.00/u);
  for (const id of ['TP-NOV', '零星费用41']) {
    assert.ok(reply.references.some(item => item.id === id));
    const after = visibleThread({ capabilityId: 'cost.period', contextId: 'PRJ-1', messages: [reply] }, source, user, (_, item) => item.id !== id);
    assert.match(after.messages[0].content, /访问权限已变更/u);
    assert.equal(after.messages[0].costPeriod, undefined);
    assert.doesNotMatch(JSON.stringify(after), /592\.00|1000\.00/u);
  }
});
