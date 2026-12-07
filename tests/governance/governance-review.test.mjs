import assert from 'node:assert/strict';
import test from 'node:test';
import { governanceReview } from '../../server/governance/governance-review.ts';
import { governanceFacts, governanceScope } from '../../server/governance/governance-discussion.mjs';

const at = '2026-11-19T08:00:00Z';
const row = (type, id, data = {}, state = {}) => ({
  id, type, version: 1, archived: false, frozen: false, createdAt: at, updatedAt: at,
  data: { entityId: id, nameZh: id, isSynthetic: true, ...data }, ...state,
});

test('导入行问答只查本行涉及的资料，切换行或本体字段会切换会话范围', () => {
  const records = [row('Project', 'PRJ-A', { nameZh: '台账项目' }), row('Project', 'PRJ-B')];
  const candidate = { id: 'PRJ-A', type: 'Project', row: 2, data: { entityId: 'PRJ-A', nameZh: '新名称' } };
  const facts = governanceFacts(records, { candidate }, {});
  assert.equal(facts.导入行.原字段值.nameZh, '新名称');
  const original = governanceFacts(records, { candidate }, { recordId: 'PRJ-A' });
  assert.equal(original.原始字段[0].字段.nameZh, '台账项目');
  assert.deepEqual(governanceFacts(records, { candidate }, { recordId: 'PRJ-B' }).references, []);
  assert.notEqual(governanceScope({ candidate }, JSON.stringify), governanceScope({ candidate: { ...candidate, row: 3 } }, JSON.stringify));
  assert.notEqual(governanceScope({ catalogKind: 'attributes', catalogId: 'nameZh' }, JSON.stringify),
    governanceScope({ catalogKind: 'attributes', catalogId: 'sourceKey' }, JSON.stringify));
});

test('两条映射归一后从各自入口都能核对两个原始字段和同一目标', () => {
  const mapping = { sourceNamespace: '巡检台账', sourceKey: 'XJ-PZ-187', mapsToEntity: 'REQ-1', mappingStatus: 'Proposed' };
  const records = [row('Requirement', 'REQ-1'), row('EntityReference', 'MAP-A', mapping), row('EntityReference', 'MAP-B', mapping),
    row('EntityReference', 'MAP-C', { ...mapping, sourceKey: '另一个编号' })];
  for (const contextId of ['MAP-A', 'MAP-B']) {
    const view = governanceFacts(records, { contextId }, {});
    assert.deepEqual(view.核对发现, []);
    assert.equal(view.冲突判定.存在冲突, false);
    assert.deepEqual(view.references.map(item => item.id).sort(), ['MAP-A', 'MAP-B', 'REQ-1']);
    for (const recordId of ['MAP-A', 'MAP-B']) {
      assert.equal(governanceFacts(records, { contextId }, { recordId }).原始字段[0].字段.mapsToEntity, 'REQ-1');
    }
  }
});

test('同分类内识别同名术语，保留正常修订并定位实际使用记录', () => {
  const records = [
    row('ControlledConcept', 'TERM-OLD', { nameZh: ' 已核查 ' }),
    row('ControlledConcept', 'TERM-CURRENT', { nameZh: '已核查', supersedes: ['TERM-OLD'] }),
    row('ControlledConcept', 'TERM-OTHER', { nameZh: '已核查' }),
    row('ControlledConcept', 'TERM-DIFFERENT-CLASS', { nameZh: '已核查', classifiedAs: ['TERM-SCHEME'] }),
    row('ControlledConcept', 'TERM-SCHEME'),
    row('Project', 'PRJ-SCOPE'),
    row('Task', 'TASK-REFERENCING', { taskInProject: 'PRJ-SCOPE', currentStatus: 'TERM-CURRENT' }),
    row('Task', 'TASK-NOT-REFERENCING', { taskInProject: 'PRJ-SCOPE' }),
    row('AuditRecord', 'TERM-AUDIT', { auditFor: ['TERM-CURRENT'] }),
    row('DocumentVersion', 'TERM-REVIEW', { nameZh: '治理核对依据 · 1.0', aboutEntity: ['TERM-CURRENT'] }, { frozen: true }),
  ];
  const review = governanceReview({ records, contextId: 'TERM-CURRENT' });
  assert.equal(review.findings.length, 1);
  assert.equal(review.findings[0].kind, 'term');
  assert.deepEqual(review.findings[0].records.map(item => item.id), ['TERM-CURRENT', 'TERM-OTHER']);
  const tasks = review.affected.find(item => item.type === 'Task');
  assert.deepEqual(tasks.records.map(item => item.id), ['TASK-REFERENCING']);
  assert.ok(tasks.fields.some(item => item.key === 'currentStatus'));
  assert.ok(tasks.pages.some(item => item.route === 'D04/tasks'));
  assert.ok(!review.affected.some(item => ['AuditRecord', 'DocumentVersion'].includes(item.type)));
});

test('身份冲突按源命名空间和稳定源键定位，原来源字段名作为证据保留', () => {
  const records = [
    row('DataSource', 'SOURCE-1', { sourceNamespace: 'CRM/商机' }),
    row('SourceRecord', 'SOURCE-ROW', { sourceOfRecord: 'SOURCE-1', sourceKey: 'crm-076', sourceField: ' 商机对应编号 ' }),
    row('Opportunity', 'OP-A'), row('Opportunity', 'OP-B'), row('Opportunity', 'OP-PRIVATE'),
    row('EntityReference', 'MAP-1', { sourceNamespace: 'CRM/商机', sourceKey: 'crm-076', mappingStatus: 'Confirmed', mapsToEntity: 'OP-A' }),
    row('EntityReference', 'MAP-2', { sourceNamespace: ' CRM/商机 ', sourceKey: ' crm-076 ', mappingStatus: 'Proposed', mapsToEntity: 'OP-B' }),
    row('EntityReference', 'MAP-3', { sourceNamespace: 'CRM/合同', sourceKey: 'crm-076', mappingStatus: 'Confirmed', mapsToEntity: 'OP-PRIVATE' }),
    row('EntityReference', 'MAP-4', { sourceNamespace: 'CRM/商机', sourceKey: 'crm-076', mappingStatus: 'Rejected', mapsToEntity: 'OP-PRIVATE' }),
    row('EntityReference', 'MAP-5', { sourceNamespace: 'CRM/商机', sourceKey: 'CRM-076', mappingStatus: 'Confirmed', mapsToEntity: 'OP-PRIVATE' }),
  ];
  const review = governanceReview({ records, contextId: 'MAP-2' });
  assert.equal(review.findings.length, 1);
  assert.deepEqual(review.findings[0].records.map(item => item.id), ['MAP-1', 'MAP-2', 'OP-A', 'OP-B']);
  assert.deepEqual(review.targets.map(item => item.id), ['OP-B', 'OP-A']);
  assert.ok(review.affected.find(item => item.type === 'EntityReference').pages.some(item => item.route === 'D11/sources'));
  assert.deepEqual(governanceReview({ records, contextId: 'SOURCE-ROW' }).findings.map(item => item.kind), ['identity']);
  assert.deepEqual(governanceReview({ records, contextId: 'MAP-3' }).findings, []);
});

test('导入行核对已有档案、未知字段、值类型及关系目标，按目录定位业务页面', () => {
  const records = [row('Project', 'PRJ-SCOPE'), row('Product', 'PRODUCT-A'),
    row('Task', 'TASK-A', { taskInProject: 'PRJ-SCOPE', nameZh: '部署联调' })];
  const candidate = { id: 'TASK-A', type: 'Task', row: 6, data: {
    entityId: 'TASK-A', nameZh: '联调', taskInProject: 'PRODUCT-A', plannedEnd: 20261120, '工单编码': 'AB-10',
  } };
  const review = governanceReview({ records, candidate });
  const identity = review.findings.find(item => item.kind === 'identity');
  assert.deepEqual(identity.records.map(item => item.id), ['TASK-A']);
  assert.match(identity.detail, /第 6 行/);
  const fields = review.findings.filter(item => item.kind === 'field');
  assert.deepEqual(fields.map(item => item.fields[0].key), ['taskInProject', 'plannedEnd', '工单编码']);
  assert.deepEqual(fields[0].records.map(item => item.id), ['PRODUCT-A']);
  assert.ok(review.affected.find(item => item.type === 'Task').pages.some(item => item.route === 'D04/tasks'));
  const relation = governanceReview({ records, catalogKind: 'relations', catalogId: 'taskInProject' });
  assert.deepEqual(relation.catalogSelection, { id: 'taskInProject', title: '任务所属项目', kind: 'relations' });
  assert.deepEqual(relation.affected.find(item => item.type === 'Task').records.map(item => item.id), ['TASK-A']);
  const selectedClass = governanceReview({ records, catalogKind: 'classes', catalogId: 'Task' });
  const task = selectedClass.affected.find(item => item.type === 'Task');
  assert.ok(task.fields.some(item => item.key === 'taskInProject'));
  assert.ok(task.fields.some(item => item.key === 'nameZh'));
  assert.throws(() => governanceReview({ records, catalogKind: 'classes', catalogId: '__proto__' }), { status: 404 });
  const date = governanceReview({ records, candidate: { id: 'TASK-DATE', type: 'Task', data: {
    entityId: 'TASK-DATE', taskInProject: 'PRJ-SCOPE', plannedEnd: '2026-02-31',
  } } });
  assert.equal(date.findings[0].fields[0].key, 'plannedEnd');
  assert.match(date.findings[0].detail, /日期必须是有效的/);
});

test('规则影响按已绑定办理动作限定记录与真实页面', () => {
  const records = [
    row('Project', 'PRJ-A'), row('Task', 'TASK-A', { taskInProject: 'PRJ-A' }),
    row('Requirement', 'REQ-A', { acceptanceCriteria: '完成部署验证' }),
  ];
  const review = governanceReview({ records, catalogKind: 'rules', catalogId: 'R01' });
  assert.ok(review.affected.length < 20);
  assert.ok(!review.affected.some(item => ['Task', 'Project'].includes(item.type)));
  const requirements = review.affected.find(item => item.type === 'Requirement');
  assert.deepEqual(requirements.records.map(item => item.id), ['REQ-A']);
  assert.ok(requirements.fields.some(item => item.key === 'acceptanceCriteria'));
  assert.ok(requirements.pages.some(item => item.route === 'D02/requirements'));
});

test('导入核对只呈现选中行所属的字段、术语或身份冲突', () => {
  const mapping = { sourceNamespace: '项目台账', sourceKey: 'P-001', mappingStatus: 'Proposed' };
  const records = [row('Project', 'P-A'), row('Project', 'P-B'),
    row('EntityReference', 'MAP-A', { ...mapping, mapsToEntity: 'P-A' }),
    row('EntityReference', 'MAP-B', { ...mapping, mapsToEntity: 'P-B' }),
    row('ControlledConcept', 'TERM-A', { nameZh: '阶段复核' }), row('ControlledConcept', 'TERM-B', { nameZh: '阶段复核' }),
    row('ControlledConcept', 'TERM-C', { nameZh: '例行维护' }),
  ];
  const project = governanceReview({ records, candidate: { id: 'P-NEW', type: 'Project', data: { entityId: 'P-NEW', ownerName: '项目负责人' } } });
  assert.deepEqual(project.findings.map(item => item.kind), ['field']);
  assert.deepEqual(project.affected.map(item => item.type), ['Project']);
  const term = governanceReview({ records, candidate: { id: 'TERM-NEW', type: 'ControlledConcept', data: { entityId: 'TERM-NEW', nameZh: '例行维护' } } });
  assert.deepEqual(term.findings.map(item => item.kind), ['term']);
  assert.deepEqual(term.findings[0].records.map(item => item.id), ['TERM-C']);
  const identity = governanceReview({ records, candidate: { id: 'MAP-NEW', type: 'EntityReference',
    data: { entityId: 'MAP-NEW', ...mapping, sourceKey: 'P-DIFFERENT', mapsToEntity: 'P-A' } } });
  assert.deepEqual(identity.findings, []);
});
