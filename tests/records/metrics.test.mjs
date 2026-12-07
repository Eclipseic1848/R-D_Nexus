import test from 'node:test';
import assert from 'node:assert/strict';
import { qualitySummary, financialGroups, applicationCasesFor } from '../../src/records/metrics.js';

test('六用例四通过一失败一未执行，按时间先后采用最新结果', () => {
  const records = [{ id: 'p', type: 'TestPlan', data: { planCase: ['1', '2', '3', '4', '5', '6', '1'] } }, { id: 'e', type: 'TestExecution', data: { executionPlan: 'p' } }, ...['Pass', 'Pass', 'Pass', 'Pass', 'Fail'].map((resultCode, i) => ({ id: `r${i}`, type: 'TestResult', data: { resultOfExecution: 'e', resultForCase: `${i + 1}`, resultCode, recordedAt: '2026-11-10T10:00:00Z' } }))];
  const value = qualitySummary(records, 'p');
  assert.equal(value.total, 6); assert.equal(value.executed, 5); assert.equal(value.passRate, .8); assert.equal((value.coverage * 100).toFixed(1), '83.3'); assert.equal(value.notRun, 1);
  records.push({ id: 'r-new', type: 'TestResult', data: { resultOfExecution: 'e', resultForCase: '1', resultCode: 'Blocked', recordedAt: '2026-11-10T04:00:00-08:00' } });
  assert.equal(qualitySummary(records, 'p').passed, 3); assert.equal(qualitySummary(records, 'p').blocked, 1);
});
test('原始成本与分摊以及不同币种独立分组', () => {
  const groups = financialGroups([{ id: 'a', type: 'CostRecord', data: { amount: 1000, currency: 'CNY' } }, { id: 'b', type: 'CostAllocation', data: { amount: 600, currency: 'CNY' } }, { id: 'c', type: 'CostAllocation', data: { amount: 400, currency: 'CNY' } }, { id: 'd', type: 'CostRecord', data: { amount: 100, currency: 'USD' } }]);
  assert.equal(groups.length, 3); assert.deepEqual(groups.map(g => g.amount), [1000, 1000, 100]);
});

test('预算只汇总同一归属与期间，分摊沿用原成本期间，旧预算可单独查看', () => {
  const amount = (id, type, data = {}) => ({ id, type, data: { amountFor: '项目甲', inPeriod: '十一月', currency: 'CNY', amount: 100, ...data } });
  const budget = amount('预算甲', 'Budget');
  const unscoped = amount('旧预算', 'Budget', { inPeriod: null });
  const records = [budget, unscoped, amount('材料', 'CostRecord'), amount('人工', 'CostRecord', { amount: 200 }),
    amount('外币', 'CostRecord', { currency: 'USD' }), amount('项目乙', 'CostRecord', { amountFor: '项目乙', amount: 700 }),
    amount('十月', 'CostRecord', { inPeriod: '十月' }), amount('分摊', 'CostAllocation', { inPeriod: null, allocatedFromCost: '材料' }),
    { ...amount('已移除', 'CostRecord'), deleted: true }];
  const groups = financialGroups(records, budget);
  assert.deepEqual(groups.map(group => group.records.map(record => record.id)), [['预算甲'], ['材料', '人工'], ['外币'], ['分摊']]);
  assert.deepEqual(groups.map(group => group.amount), [100, 300, 100, 100]);
  assert.deepEqual(financialGroups(records, unscoped).flatMap(group => group.records.map(record => record.id)), ['旧预算']);
  assert.deepEqual(financialGroups(records, { id: '价格表', type: 'PriceRecord', data: {} }), []);
});

test('成果办理进展只包括该事项、申报标的或原文直接关联的申报', () => {
  const related = { type: 'ApplicationCase', id: '申报甲', data: { applicationSubject: '成果甲', supportedBy: ['文件甲'] } };
  const unrelated = { type: 'ApplicationCase', id: '申报乙', data: { applicationSubject: '成果乙' } };
  const records = [related, unrelated];
  assert.deepEqual(applicationCasesFor(records, { id: '知识甲', data: {} }), []);
  assert.deepEqual(applicationCasesFor(records, { id: '成果甲', data: {} }), [related]);
  assert.deepEqual(applicationCasesFor(records, { id: '文件甲', data: {} }), [related]);
  assert.deepEqual(applicationCasesFor(records, { id: '审查甲', data: { examinationCase: related.id } }), [related]);
  assert.deepEqual(applicationCasesFor(records, related), [related]);
});
