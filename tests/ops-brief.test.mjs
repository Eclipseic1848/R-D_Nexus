import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../server/assistant.mjs';
import { shanghaiDate } from '../server/time.mjs';

const user = { id: 'director', role: 'director', personId: 'PERSON-DIRECTOR', managementOrgId: 'ORG-ROOT' };
const month = shanghaiDate().slice(0, 7);
const record = (id, type, data) => ({ id, type, version: 1, frozen: true, data: { entityId: id, nameZh: id, ...data } });
const records = [
  record('STATUS-ACTIVE', 'ControlledConcept', { nameZh: '进行中' }),
  record('METRIC-REV', 'MetricDefinition', { nameZh: '月度收入' }),
  record('OBS-1', 'MetricObservation', { metricDefinition: ['METRIC-REV'], numericValue: 1200, unitCode: '万元', recordedAt: `${month}-05` }),
  record('OBS-OLD', 'MetricObservation', { metricDefinition: ['METRIC-REV'], numericValue: 900, unitCode: '万元', recordedAt: '2025-01-05' }),
  record('OBJ-1', 'Objective', { nameZh: '收入增长' }),
  record('PRJ-1', 'Project', { currentStatus: 'STATUS-ACTIVE' }),
  record('PRJ-DONE', 'Project', { currentStatus: 'STATUS-ACTIVE', nameZh: '已结项项目' }),
];
records.find(item => item.id === 'PRJ-DONE').data.currentStatus = 'STATUS-DONE';
records.push(record('STATUS-DONE', 'ControlledConcept', { nameZh: '已结项' }));
const ask = (source = records, canRead = () => true) => assistantReply({
  records: source, user, capabilityId: 'ops.brief', message: '生成本月经营简报',
  canRead, canWrite: () => true,
});

test('本月简报按统计期间归属，历史无期间记录按上海时间归属', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-02T01:00:00Z') });
  const source = [
    record('P-OCT', 'TimePeriod', { periodStart: '2026-10-01', periodEnd: '2026-11-01' }),
    record('P-NOV', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    record('P-HIDDEN', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    record('P-CROSS', 'TimePeriod', { periodStart: '2026-10-30', periodEnd: '2026-11-06' }),
    record('OBS-LATE', 'MetricObservation', { inPeriod: 'P-OCT', recordedAt: '2026-11-01T01:00:00Z' }),
    record('OBS-NOV', 'MetricObservation', { inPeriod: 'P-NOV', recordedAt: '2026-10-31T03:00:00Z' }),
    record('OBS-LEGACY', 'MetricObservation', { recordedAt: '2026-10-31T17:00:00Z' }),
    record('OBS-HIDDEN', 'MetricObservation', { inPeriod: 'P-HIDDEN', recordedAt: '2026-11-01T01:00:00Z' }),
    record('OBS-CROSS', 'MetricObservation', { inPeriod: 'P-CROSS', recordedAt: '2026-11-01T01:00:00Z' }),
  ];
  const reply = ask(source, (_, item) => item.id !== 'P-HIDDEN');
  assert.match(reply.content, /本月指标观测 2 条/u);
  assert.deepEqual(reply.references.map(item => item.id), ['OBS-NOV', 'OBS-LEGACY', 'P-NOV']);
  const history = visibleThread({ capabilityId: 'ops.brief', messages: [reply] }, source, user, (_, item) => item.id !== 'P-NOV');
  assert.doesNotMatch(history.messages[0].content, /本月指标观测/u);
});

test('汇总本月指标、目标和在管项目，排除上月观测和已结项项目', () => {
  const reply = ask();
  assert.match(reply.content, /本月指标观测 1 条，目标 1 项，在管项目 1 项/u);
  assert.match(reply.content, /月度收入：1200 万元/u);
  assert.match(reply.content, /目标：收入增长/u);
  assert.ok(!reply.references.some(item => ['OBS-OLD', 'PRJ-DONE'].includes(item.id)));
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['OBS-1', 'OBJ-1', 'PRJ-1', 'METRIC-REV']));
});

test('计入简报的第 31 个项目归档后，历史不再显示之前的汇总', () => {
  const source = Array.from({ length: 31 }, (_, i) => record('P-' + i, 'Project', {}));
  const reply = ask(source);
  assert.match(reply.content, /在管项目 31 项/u);
  source.at(-1).archived = true;
  const history = visibleThread({ capabilityId: 'ops.brief', messages: [reply] }, source, user, () => true);
  assert.doesNotMatch(history.messages[0].content, /在管项目 31 项/u);
});
