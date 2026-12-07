import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costCheckCandidates, reviewCost } from '../../server/finance/cost-check.ts';
import { recordAssistantEntries } from '../../src/management/management.js';
import { catalog } from '../../server/ontology/catalog.mjs';

const record = (id, type, data = {}, frozen = false) => ({ id, type, version: 1, data: { nameZh: id, ...data }, frozen });
const confirmed = { currentStatus: 'confirmed' };
const money = { currency: 'CNY', taxBasis: '不含税' };
const user = { role: 'manager', personId: 'person' };
const check = (records, contextId = 'project', canRead = () => true) => ({ records, contextId, user, canRead, canWrite: () => true });
const budget = (id, amountFor = 'project', amount = 1000) => record(id, 'Budget', {
  ...money, ...confirmed, amountFor, amount, amountKind: '研发人工成本预算', accountingBasis: '管理核算', inPeriod: 'period',
}, true);
const log = (id, workFor, reportedDate, effortValue, frozen = true) => record(id, 'WorkLog', {
  ...confirmed, workFor, reportedDate, effortValue, effortUnit: 'person-hour', workAssignee: 'person',
}, frozen);
const rate = (id, effectiveFrom, unitPrice, attributes = {}) => record(id, 'PriceRecord', {
  ...money, priceFor: 'project', unitCode: 'person-hour', scopeKey: '研发人工', effectiveFrom, unitPrice, ...attributes,
});
function fixture() {
  return [
    record('confirmed', 'ControlledConcept', { nameZh: '已确认' }), record('person', 'Person'),
    record('project', 'Project'), record('other', 'Project'), record('demand', 'Requirement'), record('anotherDemand', 'Requirement'),
    record('task', 'Task', { taskInProject: 'project', addressesRequirement: ['demand'] }),
    record('otherTask', 'Task', { taskInProject: 'other' }),
    record('period', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    budget('budget'),
  ];
}

test('项目按同期确认日报和生效费率版本核对，不计混合预算、其他项目或期末边界工时', () => {
  const combined = budget('combined');
  combined.data.amountKind = '含人工与设备的项目总预算';
  const records = [
    ...fixture(), combined, log('day1', 'task', '2026-11-01', 2.5), log('day2', 'task', '2026-11-15', 1),
    log('end', 'task', '2026-12-01', 8), log('otherDay', 'otherTask', '2026-11-05', 8),
    log('unconfirmed', 'task', '2026-11-15', 8, false),
    rate('old', '2026-11-01', 200), rate('new', '2026-11-15', 300, { replacesPrice: 'old', revisionId: '11月修订' }),
    rate('wrongUnit', '2026-11-01', 1200, { unitCode: 'person-day' }),
  ];
  const input = check(records);
  assert.equal(costCheckCandidates(input).defaultBudgetId, 'budget');
  const state = { user, records, costCheckContextIds: ['project'] };
  const entries = row => recordAssistantEntries(row, state, catalog).map(item => item.route);
  assert.ok(entries(records.find(row => row.id === 'budget')).includes('assistant/cost-check/project'));
  assert.deepEqual(entries(combined), ['assistant/period-cost/project']);
  const { costCheck, references } = reviewCost(input);
  assert.deepEqual(costCheck.rows.map(row => [row.log.id, row.rate?.id, row.amount]), [['day1', 'old', 500], ['day2', 'new', 300]]);
  assert.equal(costCheck.rows[1].rate.revisionId, '11月修订');
  assert.equal(costCheck.hours, 3.5);
  assert.equal(costCheck.actualAmount, 800);
  assert.equal(costCheck.difference, -200);
  assert.equal(costCheck.canSave, true);
  assert.deepEqual(new Set(references.map(item => item.id)), new Set(['project', 'budget', 'period', 'day1', 'day2', 'task', 'person', 'old', 'new']));
  const restricted = reviewCost(check(records, 'project', (_user, row) => row.id !== 'new'));
  assert.equal(restricted.costCheck.difference, null);
  assert.equal(restricted.costCheck.canSave, false);
  assert.ok(!restricted.references.some(item => item.id === 'new'));
});

test('每笔人工投入精确舍入到分，费率有效区间有歧义时保留待核对明细', () => {
  const records = [...fixture(), log('day', 'task', '2026-11-05', 0.03), rate('a', '2026-11-01', 27.5)];
  assert.equal(reviewCost(check(records)).costCheck.actualAmount, 0.83);
  records.push(rate('b', '2026-11-02', 20));
  const { costCheck } = reviewCost(check(records));
  assert.equal(costCheck.difference, null);
  assert.equal(costCheck.rows[0].rate, null);
  assert.deepEqual(costCheck.issues[0].sourceIds, ['day', 'a', 'b']);
});

test('同一任务跨多个需求的工时由经办人核对归属，项目仍按全量工时计算', () => {
  const records = [...fixture(), budget('demand-budget', 'demand'), log('day', 'task', '2026-11-05', 2),
    rate('demand-rate', '2026-11-01', 300, { priceFor: 'demand' }), rate('project-rate', '2026-11-01', 300)];
  assert.equal(reviewCost(check(records, 'demand')).costCheck.actualAmount, 600);
  records.find(item => item.id === 'task').data.addressesRequirement.push('anotherDemand');
  const { costCheck } = reviewCost(check(records, 'demand'));
  assert.equal(costCheck.issues[0].code, 'worklogScope');
  assert.equal(costCheck.actualAmount, null);
  assert.equal(costCheck.canSave, false);
  assert.equal(reviewCost(check(records)).costCheck.actualAmount, 600);
});

test('缺已确认人工预算时列出待确认预算供经办人前往核对', () => {
  const draftBudget = record('draft-budget', 'Budget', {
    ...money, currentStatus: 'draft', amountFor: 'project', amount: 1000,
    amountKind: '研发人工成本预算', accountingBasis: '管理核算', inPeriod: 'period',
  });
  const records = [...fixture().filter(item => item.id !== 'budget'), draftBudget,
    record('draft', 'ControlledConcept', { nameZh: '草稿' })];
  const result = costCheckCandidates(check(records));
  assert.deepEqual(result.budgets, []);
  assert.deepEqual(result.pendingBudgets.map(item => [item.id, item.status]), [['draft-budget', '草稿']]);
});
