import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indicatorInquiry, indicatorSourceDetails } from '../../server/operations/indicator-inquiry.ts';
import { answerIndicatorInquiry } from '../../server/operations/indicator-answer.ts';

const row = (id, type, data = {}, extra = {}) => ({ id, type, data: { nameZh: id, ...data }, version: 1, ...extra });
const period = (id, start, end) => row(id, 'TimePeriod', { periodStart: start, periodEnd: end });
const scope = '交付项目', otherScope = '另一个项目';
const metric = row('任务完成率', 'MetricDefinition', {
  formulaText: '已验收完成任务数/项目任务总数', versionLabel: '1.0', populationDefinition: '计算时登记的任务范围',
});
const current = period('十一月', '2026-11-01', '2026-12-01');
const prior = period('十月', '2026-10-01', '2026-11-01');
const overlapping = period('跨月看板', '2026-10-28', '2026-11-03');
const goal = row('交付目标', 'Objective', { currentStatus: '已生效', aboutEntity: [scope], plannedStart: '2026-10-01', plannedEnd: '2026-11-30' });
const result = row('交付关键结果', 'KeyResult', { currentStatus: '已生效', keyResultOf: goal.id, metricDefinition: metric.id, targetValue: 0.8 });
const task = row('任务一', 'Task', { nameZh: '当前任务名称', currentStatus: '待复核' }, { version: 5 });

function observation(id, statisticalPeriod, numerator, denominator, options = {}) {
  const { formulaVersion = '1.0', project = scope, state = '已发布', timestamp = '2026-11-05T03:00:00Z', method = '任务完成率' } = options;
  const source = row(`快照-${id}`, 'DocumentVersion', { description: JSON.stringify({ method, formula: metric.data.formulaText,
    formulaVersion, period: statisticalPeriod.data, population: '计算时登记的任务范围',
    sources: [{ id: task.id, version: 2, data: { nameZh: '计算当时的任务名称', currentStatus: '待复核' }, status: '已完成' }],
  }) }, { frozen: true });
  const observed = row(id, 'MetricObservation', { currentStatus: state, metricDefinition: metric.id,
    observes: project, inPeriod: statisticalPeriod.id, numericValue: denominator ? numerator / denominator : null,
    unitCode: 'ratio', recordedAt: timestamp, aboutEntity: [task.id], supportedBy: [source.id],
    description: JSON.stringify({ method, formulaVersion, numerator, denominator }),
  }, { frozen: state === '已发布' });
  return [observed, source];
}

const records = [metric, current, prior, overlapping, goal, result, task, row(scope, 'Project'), row(otherScope, 'Project'),
  ...['已发布', '已生效', '待复核', '待补数据', '已完成', '草稿'].map(id => row(id, 'ControlledConcept')),
  ...observation('十月已发布', prior, 2, 4),
  ...observation('十一月已发布', current, 3, 4),
  ...observation('十一月待复核', current, 4, 4, { state: '待复核', timestamp: '2026-11-09T01:00:00Z' }),
  ...observation('不同版本已发布', prior, 4, 4, { formulaVersion: '2.0', timestamp: '2026-11-10T01:00:00Z' }),
  ...observation('期间重叠已发布', overlapping, 4, 4),
  ...observation('其他项目已发布', current, 1, 4, { project: otherScope }),
];

test('经营问数在预览和终稿中保留百分比与百分点的正负方向', async () => {
  const view = indicatorInquiry({ records, contextId: metric.id, scopeId: scope, periodId: current.id });
  const sources = { view, read: () => view, periods: () => view.periods, originals: () => [] };
  const examples = [
    ['本期为＋７５％，比目标低了 5 个百分点。', true],
    ['本期为75%，对目标差异为−5个百分点。', true],
    ['本期为－７５％。', false],
    ['对目标差异为＋５个百分点。', false],
  ];
  for (const [answer, accepted] of examples) {
    const response = answerIndicatorInquiry('本期读数和目标差多少？', [], sources, {
      run: async ({ previewText }) => {
        const value = { answer, citations: [] };
        assert.equal(previewText(value), accepted ? answer : undefined);
        return { value };
      },
    });
    if (accepted) assert.equal((await response).answer, answer);
    else await assert.rejects(response, { status: 502 });
  }
});

test('经营问数按追问查询指定对照期间，区分无观测并引用对应快照', async () => {
  const earlier = period('八月', '2026-08-01', '2026-09-01'), missing = period('九月', '2026-09-01', '2026-10-01');
  const available = [...records, earlier, missing, ...observation('八月已发布', earlier, 1, 4)];
  const read = (periodId, comparisonPeriodId) => indicatorInquiry({ records: available, contextId: metric.id, scopeId: scope, periodId, comparisonPeriodId });
  const view = read(current.id);
  const response = await answerIndicatorInquiry('八月至十一月的变化呢？九月也有记录吗？',
    [{ question: '上个月怎么样？', answer: '十月的完成率为 50%。', askedAt: '2026-11-19T00:00:00Z' }],
    { view, periods: () => view.periods, read, originals: (facts, ids) => ids.map(id => indicatorSourceDetails(facts, id, available)).filter(Boolean) }, {
      run: async ({ tools, input }) => {
        assert.match(input.对话[0].answer, /十月/);
        const find = tools.find(tool => tool.name === 'find_indicator_periods');
        const lookup = tools.find(tool => tool.name === 'read_indicator_period');
        const august = (await find.execute({ query: '2026-08' })).periods[0];
        const comparison = await lookup.execute({ periodId: current.id, comparisonPeriodId: august.id });
        assert.equal(comparison.previous.observation.id, '八月已发布');
        assert.equal(comparison.readings.对可比期差异, '+50 个百分点');
        const absent = await lookup.execute({ periodId: missing.id });
        assert.equal(absent.readings.本期, null);
        assert.ok((await lookup.execute({ periodId: '不可见期间' })).error);
        return { value: { answer: '八月到十一月上升了 50 个百分点。九月' + absent.status + '。',
          citations: [comparison.previous.observation.id, comparison.observation.id, absent.period.id] } };
      },
    });
  assert.match(response.answer, /50 个百分点。九月暂无观测/);
  assert.deepEqual(response.citations.map(item => item.id), ['八月已发布', '十一月已发布', '九月']);
});

test('正式观测按指标、项目和期间匹配，按同口径回查差额和冻结任务', () => {
  const view = indicatorInquiry({ records, contextId: goal.id, periodId: current.id });
  assert.deepEqual(view.scopes.map(item => item.id), [scope]);
  assert.equal(view.facts.status, '已发布');
  assert.equal(view.facts.observation.id, '十一月已发布');
  assert.equal(view.facts.value, 0.75);
  assert.equal(view.facts.numerator, 3);
  assert.equal(view.facts.denominator, 4);
  assert.equal(view.facts.target.keyResult.id, result.id);
  assert.equal(Math.round(view.facts.target.delta * 100), -5);
  assert.equal(view.facts.previous.observation.id, '十月已发布');
  assert.equal(view.facts.previous.delta, 0.25);
  assert.deepEqual([view.facts.period.start, view.facts.period.end], ['2026-11-01', '2026-11-30']);
  assert.equal(view.facts.metric.population, '计算时登记的任务范围');
  assert.deepEqual(view.facts.sources, [{ id: task.id, type: 'Task', title: '计算当时的任务名称', version: 2, status: '已完成' }]);
  assert.throws(() => indicatorInquiry({ records, contextId: goal.id, scopeId: otherScope }), { status: 422 });
});

test('查询旧快照沿用原公式和原期间，当前新版目标不套用旧口径差额', () => {
  const newer = records.map(record => record.id === metric.id
    ? { ...record, version: 8, data: { ...record.data, formulaText: '新版任务完成率口径', versionLabel: '2.0' } }
    : record.id === current.id ? { ...record, data: { ...record.data, periodEnd: '2026-12-15' } } : record);
  const reissued = [...newer, ...observation('十一月后续重发', current, 4, 4,
    { formulaVersion: '2.0', timestamp: '2026-11-30T05:00:00Z' })];
  const view = indicatorInquiry({ records: reissued, contextId: '十一月已发布' });
  assert.equal(view.facts.value, 0.75);
  assert.equal(indicatorInquiry({ records: reissued, contextId: '十一月待复核' }).facts.value, 1);
  assert.equal(view.facts.period.end, '2026-11-30');
  assert.equal(view.facts.metric.formulaVersion, '1.0');
  assert.equal(view.facts.metric.formula, metric.data.formulaText);
  assert.equal(view.facts.target.delta, null);
  assert.equal(view.facts.previous.value, 0.5);
  const withoutNewVersion = records.map(record => record.id === metric.id
    ? { ...record, data: { ...record.data, populationDefinition: '统计范围已变更' } } : record);
  assert.equal(indicatorInquiry({ records: withoutNewVersion, contextId: '十一月已发布' }).facts.target.delta, null);
});

test('零分母和待复核各有状态，数值为零的正式观测仍是实际值', () => {
  const future = period('十二月', '2026-12-01', '2027-01-01');
  const supplemented = [...records, future, ...observation('十二月零分母', future, 0, 0, { state: '待补数据' })];
  const empty = indicatorInquiry({ records: supplemented, contextId: metric.id, scopeId: scope, periodId: future.id }).facts;
  assert.equal(empty.status, '不适用');
  assert.equal(empty.denominator, 0);
  assert.equal(empty.value, null);
  assert.equal(empty.target, null);
  const awaiting = indicatorInquiry({ records: [...supplemented.filter(row => row.id !== '十二月零分母'),
    ...observation('十二月待复核', future, 0, 2, { state: '待复核' })], contextId: metric.id, scopeId: scope, periodId: future.id }).facts;
  assert.equal(awaiting.status, '待发布');
  assert.equal(awaiting.value, null);
  assert.equal(awaiting.denominator, null);
  const none = indicatorInquiry({ records: [...records, future], contextId: metric.id, scopeId: scope, periodId: future.id }).facts;
  assert.equal(none.status, '暂无观测');
  assert.equal(none.unit, 'ratio');
  const zero = indicatorInquiry({ records: [...supplemented, ...observation('十二月已发布零', future, 0, 2)],
    contextId: metric.id, scopeId: scope, periodId: future.id }).facts;
  assert.equal(zero.status, '已发布');
  assert.equal(zero.value, 0);
});

test('同项目存在多个有效结果时由用户明确选定，未获授权记录不进入选项', () => {
  const second = row('第二目标结果', 'KeyResult', { ...result.data, targetValue: 0.9 });
  const draft = row('待审批目标结果', 'KeyResult', { ...result.data, currentStatus: '草稿' });
  const choices = [...records.filter(record => ![otherScope, '其他项目已发布'].includes(record.id)), second, draft];
  const query = { records: choices, contextId: goal.id, periodId: current.id };
  const view = indicatorInquiry(query);
  assert.equal(view.facts.target, null);
  assert.deepEqual(view.keyResults.map(item => item.id), [result.id, second.id]);
  assert.equal(indicatorInquiry({ ...query, keyResultId: second.id }).facts.target.value, 0.9);
  assert.throws(() => indicatorInquiry({ ...query, keyResultId: draft.id }), { status: 422 });
  assert.throws(() => indicatorInquiry({ records: choices, contextId: '其他项目已发布' }), { status: 404 });
});

test('实际成本保留币种，同币种但税口径不同的期间不作差', () => {
  const method = '实际成本合计', formula = '同期间已确认实际成本求和';
  const costMetric = row('项目支出', 'MetricDefinition', { formulaText: formula, versionLabel: '1.0' });
  const costData = (targetPeriod, amount, taxBasis) => {
    const source = row(`费用-${targetPeriod.id}`, 'CostRecord', { amount, taxBasis, accountingBasis: '权责发生制' });
    const snapshot = row(`费用快照-${targetPeriod.id}`, 'DocumentVersion', { description: JSON.stringify({
      method, formula, formulaVersion: '1.0', period: targetPeriod.data, sources: [source],
    }) }, { frozen: true });
    const record = row(`实际成本-${targetPeriod.id}`, 'MetricObservation', { currentStatus: '已发布',
      metricDefinition: costMetric.id, observes: scope, inPeriod: targetPeriod.id, numericValue: amount, unitCode: 'CNY',
      description: JSON.stringify({ method, numerator: 0, denominator: 0 }), supportedBy: [snapshot.id],
    }, { frozen: true });
    return [source, snapshot, record];
  };
  const currentCosts = costData(current, 400, '含税');
  const review = priorCosts => indicatorInquiry({ records: [...records, costMetric, ...currentCosts, ...priorCosts], contextId: costMetric.id }).facts;
  const differentTax = review(costData(prior, 200, '不含税'));
  assert.equal(differentTax.value, 400);
  assert.equal(differentTax.unit, 'CNY');
  assert.equal(differentTax.numerator, null);
  assert.equal(differentTax.denominator, null);
  assert.equal(differentTax.previous, null);
  assert.equal(review(costData(prior, 200, '含税')).previous.delta, 200);
});
