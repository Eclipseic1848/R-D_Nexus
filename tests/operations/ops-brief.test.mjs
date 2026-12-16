import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply, visibleThread } from '../../server/assistants/assistant.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';
import { indicatorInquiry } from '../../server/operations/indicator-inquiry.ts';
import { readOperationsBrief } from '../../server/operations/operations-brief-discussion.mjs';
import { discussBusiness } from '../../server/assistants/business-discussion.mjs';

const user = { id: 'director', role: 'director', personId: 'PERSON-DIRECTOR', managementOrgId: 'ORG-ROOT' };
const month = shanghaiDate().slice(0, 7);
const record = (id, type, data) => ({ id, type, version: 1, frozen: true, data: { entityId: id, nameZh: id, ...data } });
const observed = (id, data) => record(id, 'MetricObservation', { currentStatus: 'STATUS-PUBLISHED', numericValue: 0, ...data });
const records = [
  record('STATUS-ACTIVE', 'ControlledConcept', { nameZh: '进行中' }),
  record('STATUS-PUBLISHED', 'ControlledConcept', { nameZh: '已发布' }),
  record('METRIC-REV', 'MetricDefinition', { nameZh: '月度收入' }),
  observed('OBS-1', { metricDefinition: ['METRIC-REV'], numericValue: 1200, unitCode: '万元', recordedAt: `${month}-05` }),
  observed('OBS-OLD', { metricDefinition: ['METRIC-REV'], numericValue: 900, unitCode: '万元', recordedAt: '2025-01-05' }),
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
    records.find(item => item.id === 'STATUS-PUBLISHED'),
    record('P-OCT', 'TimePeriod', { periodStart: '2026-10-01', periodEnd: '2026-11-01' }),
    record('P-NOV', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    record('P-HIDDEN', 'TimePeriod', { periodStart: '2026-11-01', periodEnd: '2026-12-01' }),
    record('P-CROSS', 'TimePeriod', { periodStart: '2026-10-30', periodEnd: '2026-11-06' }),
    observed('OBS-LATE', { inPeriod: 'P-OCT', recordedAt: '2026-11-01T01:00:00Z' }),
    observed('OBS-NOV', { inPeriod: 'P-NOV', recordedAt: '2026-10-31T03:00:00Z' }),
    observed('OBS-LEGACY', { recordedAt: '2026-10-31T17:00:00Z' }),
    observed('OBS-HIDDEN', { inPeriod: 'P-HIDDEN', recordedAt: '2026-11-01T01:00:00Z' }),
    observed('OBS-CROSS', { inPeriod: 'P-CROSS', recordedAt: '2026-11-01T01:00:00Z' }),
  ];
  const reply = ask(source, (_, item) => item.id !== 'P-HIDDEN');
  assert.match(reply.content, /本月已发布指标 2 项/u);
  assert.deepEqual(reply.references.map(item => item.id), ['OBS-NOV', 'P-NOV', 'OBS-LEGACY']);
  const history = visibleThread({ capabilityId: 'ops.brief', messages: [reply] }, source, user, (_, item) => item.id !== 'P-NOV');
  assert.doesNotMatch(history.messages[0].content, /本月已发布指标/u);
});

test('汇总本月指标、目标和在管项目，排除上月观测和已结项项目', () => {
  const reply = ask();
  assert.match(reply.content, /本月已发布指标 1 项，目标 1 项，在管项目 1 项/u);
  assert.match(reply.content, /月度收入：1,200 万元/u);
  assert.equal(reply.operationsBrief.rows[0].observationId, null);
  assert.match(reply.content, /目标：收入增长/u);
  assert.ok(!reply.references.some(item => ['OBS-OLD', 'PRJ-DONE'].includes(item.id)));
  assert.deepEqual(new Set(reply.references.map(item => item.id)), new Set(['OBS-1', 'OBJ-1', 'PRJ-1', 'METRIC-REV']));
});

test('两处选用相同项目和期间的正式快照，显示未发布状态且不公开草稿数值', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-25T01:00:00Z') });
  const november = record('P-NOV', 'TimePeriod', { nameZh: '十一月', periodStart: '2026-11-01', periodEnd: '2026-12-01' });
  const scope = record('PRJ-ONE', 'Project', { nameZh: '巡检甲' });
  const otherScope = record('PRJ-TWO', 'Project', { nameZh: '巡检乙' });
  const metric = record('METRIC-ORDERS', 'MetricDefinition', { nameZh: '工单按时关单率', formulaText: '按时关单数/到期工单数', versionLabel: '1.0' });
  const snapshot = record('SNAPSHOT', 'DocumentVersion', { description: JSON.stringify({
    period: november.data, sources: [], formula: metric.data.formulaText, formulaVersion: '1.0', cutoff: '2026-11-24',
  }) });
  const observe = (id, data) => observed(id, { metricDefinition: metric.id, observes: scope.id, inPeriod: november.id, ...data });
  const earlier = observe('OBS-EARLY', { numericValue: 0.8, unitCode: 'ratio', recordedAt: '2026-11-09' });
  const current = observe('OBS-NOW', { numericValue: 0.9, unitCode: 'ratio', recordedAt: '2026-11-24',
    supportedBy: [snapshot.id], description: JSON.stringify({ numerator: 9, denominator: 10, formulaVersion: '1.0' }),
  });
  const draft = observe('OBS-DRAFT', { currentStatus: 'STATUS-DRAFT', numericValue: 99, unitCode: '%', recordedAt: '2026-11-25' });
  const review = observe('OBS-REVIEW', { currentStatus: 'STATUS-REVIEW', observes: otherScope.id, numericValue: 93, unitCode: '%' });
  const inputs = [metric, scope, otherScope, november, snapshot, records.find(item => item.id === 'STATUS-PUBLISHED'),
    record('STATUS-DRAFT', 'ControlledConcept', { nameZh: '草稿' }), record('STATUS-REVIEW', 'ControlledConcept', { nameZh: '待复核' })];
  const query = source => indicatorInquiry({ records: source, contextId: metric.id, scopeId: scope.id, periodId: november.id }).facts;
  const drafts = [...inputs, draft, review];
  assert.match(ask(drafts).content, /工单按时关单率：本期尚未发布（巡检甲/u);
  assert.match(ask(drafts).content, /工单按时关单率：待发布（巡检乙/u);
  assert.doesNotMatch(ask(drafts).content, /99%|93%/u);
  assert.equal(query(drafts).status, '本期尚未发布');
  assert.equal(query(drafts).value, null);
  const source = [...drafts, earlier, current];
  const brief = ask(source);
  assert.match(brief.content, /本月已发布指标 1 项/u);
  assert.match(brief.content, /工单按时关单率：90%（巡检甲 · 十一月 · 数据截至 2026-11-24 · 9\/10）/u);
  assert.doesNotMatch(brief.content, /80%|99%|93%/u);
  assert.equal(query(source).observation.id, current.id);
  assert.deepEqual(brief.operationsBrief.rows.map(row => row.observationId), [current.id, review.id]);
  const opened = indicatorInquiry({ records: source, contextId: brief.operationsBrief.rows[0].observationId }).facts;
  assert.deepEqual([opened.scope.id, opened.metric.id, opened.period.id, opened.value], [scope.id, metric.id, november.id, 0.9]);
  assert.equal(query(source).cutoff, '2026-11-24');
  assert.ok(brief.references.some(item => item.id === query(source).snapshot.id));
  assert.ok(!brief.references.some(item => item.id === draft.id || item.id === earlier.id));
  const movedPeriod = source.map(item => item.id === november.id ? { ...item, data: { ...item.data, periodEnd: '2026-12-06' } } : item);
  assert.match(ask(movedPeriod).content, /工单按时关单率：90%/u);
  assert.equal(query(movedPeriod).period.end, '2026-11-30');
  const hidden = ask(source, (_, item) => item.id !== scope.id);
  assert.doesNotMatch(hidden.content, /90%|巡检甲/u);
  assert.ok(!hidden.operationsBrief.rows.some(row => row.observationId === current.id));
});

test('跨指标对话可查整份简报，指定观测核对最近可比期与出处', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T01:00:00Z') });
  const period = (id, start, end) => record(id, 'TimePeriod', { periodStart: start, periodEnd: end });
  const observe = (id, metric, scope, inPeriod, value) => observed(id, { metricDefinition: metric, observes: scope, inPeriod,
    numericValue: value, unitCode: 'ratio', description: JSON.stringify({ formulaVersion: '1' }) });
  const source = [record('STATUS-PUBLISHED', 'ControlledConcept', { nameZh: '已发布' }),
    record('交付及时率', 'MetricDefinition', { versionLabel: '1' }), record('测试通过率', 'MetricDefinition', { versionLabel: '1' }),
    period('十月', '2026-10-01', '2026-11-01'), period('十一月', '2026-11-01', '2026-12-01'), record('甲项目', 'Project'), record('乙项目', 'Project'),
    observe('交付上期', '交付及时率', '甲项目', '十月', 0.8), observe('交付本期', '交付及时率', '甲项目', '十一月', 0.9),
    observe('测试本期', '测试通过率', '甲项目', '十一月', 0.6), observe('受限观测', '测试通过率', '乙项目', '十一月', 0.98)];
  const read = fields => readOperationsBrief(user, source, fields, (_, item) => item.id !== '乙项目', '2026-11-25');
  assert.deepEqual(read({}).本月指标.map(row => row.observationId), ['交付本期', '测试本期']);
  const details = read({ observationId: '交付本期' });
  assert.equal(details.本期读数, '90%');
  assert.equal(details.最近可比期间.差额, '+10 个百分点');
  assert.ok(details.references.some(ref => ref.id === '交付上期'));
  assert.equal(read({ observationId: '测试本期' }).最近可比期间, null);
  assert.deepEqual(read({ observationId: '受限观测' }).references, []);
  assert.doesNotMatch(JSON.stringify(read({})), /乙项目|受限观测|98%/u);
});

test('计入简报的第 31 个项目归档后，历史不再显示之前的汇总', () => {
  const source = Array.from({ length: 31 }, (_, i) => record('P-' + i, 'Project', {}));
  const reply = ask(source);
  assert.match(reply.content, /在管项目 31 项/u);
  source.at(-1).archived = true;
  const history = visibleThread({ capabilityId: 'ops.brief', messages: [reply] }, source, user, () => true);
  assert.doesNotMatch(history.messages[0].content, /在管项目 31 项/u);
});

test('本月无观测时可回答无法比较，项目结论仍需有效出处', async () => {
  const source = [record('PRJ-1', 'Project', { nameZh: '在管项目' }), record('OBJ-1', 'Objective', { nameZh: '本月目标' })];
  const store = { records: () => source, transaction: commit => commit(), saveThread() {}, audit() {} };
  const canRead = () => true;
  const query = (message, value, expectedPreview) => discussBusiness({ capabilityId: 'ops.brief', message }, {
    store, currentUser: () => user, canRead, digest: JSON.stringify,
    read: (actor, visible, fields) => readOperationsBrief(actor, visible, fields, canRead),
    run: async request => {
      assert.match(request.systemPrompt, /noCurrentObservation/u);
      assert.equal(request.previewText(value), expectedPreview);
      return { value };
    },
  });
  const noObservation = '本月暂无已发布的指标观测，无法与上一期比较。';
  const missing = await query('本月按时关单率有可比上期吗？',
    { noCurrentObservation: true, answer: '模型自报的百分比', sourceIds: [] }, noObservation);
  assert.equal(missing.thread.messages.at(-1).content, noObservation);
  assert.deepEqual(missing.thread.messages.at(-1).references, []);
  await assert.rejects(query('在管项目有哪些？', { answer: '新增项目', sourceIds: [] }), { status: 502 });
  await assert.rejects(query('在管项目有哪些？', { answer: '隐藏项目', sourceIds: ['PRJ-HIDDEN'] }), { status: 502 });
  const project = await query('在管项目有哪些？', { answer: '在管项目', sourceIds: ['PRJ-1'] }, '在管项目');
  assert.deepEqual(project.thread.messages.at(-1).references.map(item => item.id), ['PRJ-1']);
});

test('讨论回执记录首读、工具取证和修复轮，未通过业务校验的答复不保存', async () => {
  const source = [record('OBS-1', 'MetricObservation', {}), record('OBS-2', 'MetricObservation', {})];
  const overview = { references: [{ id: 'OBS-1' }], value: 1 };
  const comparison = { references: [{ id: 'OBS-2' }], value: 2 };
  let saved, captured;
  const store = { records: () => source, transaction: commit => commit(), saveThread: (_, thread) => { saved = thread; }, audit() {} };
  const runtime = { runId: 'repair-run' };
  const options = {
    store, currentUser: () => user, canRead: () => true, digest: JSON.stringify,
    read: (actor, records, fields) => fields.observationId ? comparison : overview,
    replay: {
      fields: ({ observationId }) => observationId ? { observationId } : {},
      complete: receipt => { captured = receipt; return { outcome: 'completed' }; },
    },
  };
  const query = { capabilityId: 'ops.brief', message: '核对观测', fields: { unrelated: '不写入回执' } };
  await assert.rejects(discussBusiness(query, { ...options, run: async () => ({ value: { sourceIds: [], answer: '没有出处' }, runtime }) }), { status: 502 });
  await assert.rejects(discussBusiness(query, { ...options, run: async () => {
    source[0] = { ...source[0], version: 2 };
    return { value: { sourceIds: ['OBS-1'], answer: '观测值为 1' }, runtime };
  } }), { status: 409 });
  assert.equal(saved, undefined);
  assert.equal(captured, undefined);
  await discussBusiness(query, { ...options, run: async ({ tools, input }) => {
    if (tools.length) {
      await tools[0].execute({ observationId: 'OBS-2' });
      return { value: { sourceIds: [], answer: '没有出处' } };
    }
    assert.deepEqual(input.已查办理依据, [overview, comparison]);
    return { value: { sourceIds: ['OBS-2'], answer: '观测值为 2' }, runtime };
  } });
  assert.deepEqual(captured.reads, [
    { fields: {}, fingerprint: JSON.stringify(overview), sourceSet: JSON.stringify(['OBS-1']) },
    { fields: { observationId: 'OBS-2' }, fingerprint: JSON.stringify(comparison), sourceSet: JSON.stringify(['OBS-2']) },
  ]);
  assert.deepEqual(captured.sourceIds, ['OBS-1', 'OBS-2']);
  assert.deepEqual(captured.references, comparison.references);
  assert.equal(captured.runtime, runtime);
  assert.deepEqual(saved.messages.at(-1).replay, { outcome: 'completed' });
});
