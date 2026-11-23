import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../server/assistant.mjs';

const user = { id: 'pm', role: 'manager', personId: 'PERSON-PM', managementOrgId: 'ORG-PM' };
const record = (id, type, data, frozen = true) => ({ id, type, version: 1, frozen, data: { entityId: id, nameZh: id, ...data } });
const records = [
  record('STATUS-CONFIRMED', 'ControlledConcept', { nameZh: '已确认' }),
  record('PRJ-1', 'Project', { nameZh: '一期项目' }),
  record('PRJ-2', 'Project', { nameZh: '共享平台项目' }),
  record('TP-NOV', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-11-30' }),
  record('BUDGET-1', 'Budget', { amountFor: ['PRJ-1'], amount: 1000, currency: 'CNY', inPeriod: ['TP-NOV'], currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-1', 'CostRecord', { amountFor: ['PRJ-1'], amount: 300, currency: 'CNY', confirmedDate: '2026-11-05', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-2', 'CostRecord', { amountFor: ['PRJ-1'], amount: 200, currency: 'CNY', confirmedDate: '2026-11-20', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-OUT', 'CostRecord', { amountFor: ['PRJ-1'], amount: 999, currency: 'CNY', confirmedDate: '2026-10-01', currentStatus: 'STATUS-CONFIRMED' }),
  record('COST-DRAFT', 'CostRecord', { amountFor: ['PRJ-1'], amount: 888, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }, false),
  record('COST-SHARED', 'CostRecord', { amountFor: 'PRJ-2', amount: 90, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }),
  record('ALLOC-1', 'CostAllocation', { amountFor: ['PRJ-1'], allocatedFromCost: 'COST-SHARED', amount: 50, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' }),
];
const ask = (fields = { periodStart: '2026-11-01', periodEnd: '2026-11-30' }, source = records) => assistantReply({
  records: source, user, capabilityId: 'cost.period', contextId: 'PRJ-1', message: '汇总本月成本', fields,
  canRead: () => true, canWrite: () => true,
});

test('按期间汇总已确认成本和分摊，并与已确认预算比对', () => {
  const reply = ask();
  assert.match(reply.content, /2026-11-01 至 2026-11-30/u);
  assert.match(reply.content, /已确认成本 550\.00，预算 1000\.00，差额 -450\.00/u);
  assert.match(reply.content, /成本记录 2 条、分摊 1 条、已确认预算 1 条/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'BUDGET-1', 'COST-1', 'COST-2', 'ALLOC-1']));
});

test('同一来源成本在本项目计一次，其他项目的分摊仍计入', () => {
  const duplicate = record('ALLOC-SAME', 'CostAllocation', { amountFor: 'PRJ-1', allocatedFromCost: 'COST-1', amount: 300, currency: 'CNY', confirmedDate: '2026-11-10', currentStatus: 'STATUS-CONFIRMED' });
  const reply = ask(undefined, [...records, duplicate]);
  assert.match(reply.content, /已确认成本 550\.00，预算 1000\.00，差额 -450\.00/u);
  assert.match(reply.content, /成本记录 2 条、分摊 1 条/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'BUDGET-1', 'COST-1', 'COST-2', 'ALLOC-1']));
});

test('分摊按上海登记日归入期间，期外的来源成本不会排除分摊', () => {
  const allocation = {
    ...record('ALLOC-NOV', 'CostAllocation', { amountFor: 'PRJ-1', allocatedFromCost: 'COST-OUT', amount: 40, currency: 'CNY', inPeriod: 'TP-NOV', currentStatus: 'STATUS-CONFIRMED' }),
    createdAt: '2026-10-31T16:30:00Z',
  };
  const reply = ask({ periodStart: '2026-11-01', periodEnd: '2026-11-01' }, [...records, allocation]);
  assert.match(reply.content, /已确认成本 40\.00，预算 1000\.00，差额 -960\.00/u);
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['PRJ-1', 'BUDGET-1', 'ALLOC-NOV']));
});

test('期间无效或无记录的月份给出明确说明', () => {
  assert.throws(() => ask({ periodStart: '2026-12-01', periodEnd: '2026-11-01' }), /有效的期间/u);
  const empty = ask({ periodStart: '2026-09-01', periodEnd: '2026-09-30' });
  assert.match(empty.content, /没有已确认的成本或预算记录/u);
});
