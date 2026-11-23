import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../server/assistant.mjs';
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
const ask = () => assistantReply({
  records, user, capabilityId: 'ops.brief', message: '生成本月经营简报',
  canRead: () => true, canWrite: () => true,
});

test('汇总本月指标、目标和在管项目，排除上月观测和已结项项目', () => {
  const reply = ask();
  assert.match(reply.content, /本月指标观测 1 条，目标 1 项，在管项目 1 项/u);
  assert.match(reply.content, /月度收入：1200 万元/u);
  assert.match(reply.content, /目标：收入增长/u);
  assert.ok(!reply.references.some(item => ['OBS-OLD', 'PRJ-DONE'].includes(item.id)));
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['OBS-1', 'OBJ-1', 'PRJ-1']));
});
