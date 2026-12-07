import assert from 'node:assert/strict';
import { createDemo, getView, getNode, recordEvidence, acceptRequirement, changeRequirement, completeTask, validateGraph } from '../../src/ontology/demo-model.js';

const initial = createDemo();
const snapshot = structuredClone(initial);
assert.equal(getView(initial).decision.ready, false);
assert.deepEqual(getView(initial).criteria.map(item => item.passed), [true, false]);
assert.equal(getView(initial).criteria[0].reuseId, 'REUSE-001');
assert.equal(getNode(initial, 'EVIDENCE-CURRENT').viewOnly, true);
assert.deepEqual(getView(initial).impact.map(item => item.id).sort(), ['PRJ-A', 'TASK-031', 'VER-012']);
const withoutProject = structuredClone(initial);
withoutProject.edges = withoutProject.edges.filter(item => item.relation !== 'taskInProject');
assert.equal(getView(withoutProject).impact.some(item => item.id === 'PRJ-A'), false);
assert.throws(() => acceptRequirement(initial, { actor: '负责人' }), /尚未齐全/);

// 旧修订中的证据不能填补新修订才出现的条件。
assert.throws(() => recordEvidence(initial, { revision: 1, criterionId: 'template', result: 'pass', reference: '旧版记录' }), /验收条件/);
const oldEvidence = recordEvidence(initial, { revision: 1, criterionId: 'export', result: 'pass', reference: '补录旧版导出证据' });
assert.equal(getView(oldEvidence).decision.ready, false);
assert.equal(getView(oldEvidence).criteria[1].passed, false);

const completeEvidence = recordEvidence(initial, { revision: 2, criterionId: 'template', result: 'pass', reference: '模板适配测试 T-002' });
assert.equal(getView(completeEvidence).decision.ready, true);
assert.equal(getView(completeEvidence).decision.accepted, false);
assert.equal(recordEvidence(completeEvidence, { revision: 2, criterionId: 'template', result: 'pass', reference: '模板适配测试 T-002' }), completeEvidence);
const accepted = acceptRequirement(completeEvidence, { actor: '研发负责人' });
assert.equal(getView(accepted).decision.accepted, true);

const changed = changeRequirement(accepted, { text: '支持导出文件水印' });
assert.equal(getView(changed).requirement.revision, 3);
assert.equal(getView(changed).decision.accepted, false);
assert.deepEqual(getView(changed).criteria.map(item => item.passed), [false, false, false]);
assert.equal(getNode(changed, 'TASK-031').status, '待重新评估');
assert.ok(getNode(changed, 'REV-017-2'));
assert.ok(changed.nodes.some(item => item.type === 'Acceptance' && item.revision === 2));
let reverified = changed;
for (const criterion of getView(reverified).criteria) reverified = recordEvidence(reverified, { revision: 3, criterionId: criterion.id, result: 'pass', reference: `第3版验证：${criterion.label}` });
assert.equal(getView(reverified).decision.ready, false);
reverified = completeTask(reverified, { actor: '陈工', reference: '第3版实施评估和开发成果' });
assert.equal(getView(reverified).decision.ready, true);
assert.equal(getView(acceptRequirement(reverified, { actor: '研发负责人' })).decision.accepted, true);

// 失败证据不被早先的通过结果掩盖，改变证据集合后必须重新确认。
const failed = recordEvidence(accepted, { revision: 2, criterionId: 'template', result: 'fail', reference: '模板回归失败 T-003' });
assert.equal(getView(failed).criteria[1].passed, false);
assert.equal(getView(failed).decision.accepted, false);
const wrongType = structuredClone(initial);
wrongType.edges.push({ source: 'PRJ-A', relation: 'verifies', target: 'REV-017-2' });
assert.throws(() => validateGraph(wrongType), /关系类型不匹配/);
const wrongRevision = structuredClone(initial);
wrongRevision.edges.find(item => item.source === 'EV-001' && item.relation === 'verifies').target = 'REV-017-2';
assert.throws(() => validateGraph(wrongRevision), /修订不一致/);
const wrongReuse = structuredClone(initial);
wrongReuse.edges = wrongReuse.edges.filter(item => item.relation !== 'reusesEvidence');
assert.throws(() => validateGraph(wrongReuse), /复用确认缺少有效关联/);

for (const action of [
  () => recordEvidence(initial, { revision: 2, criterionId: 'template', result: 'pass', reference: ' ' }),
  () => recordEvidence(initial, { revision: 99, criterionId: 'template', result: 'pass', reference: '记录' }),
  () => recordEvidence(initial, { revision: 2, criterionId: 'template', result: 'unknown', reference: '记录' }),
  () => changeRequirement(initial, { text: '支持客户模板适配' }),
  () => completeTask(initial, { actor: '', reference: '成果' })
]) assert.throws(action);
assert.deepEqual(initial, snapshot);
assert.equal(validateGraph(reverified), true);
console.log('领域自检通过：修订隔离、显式证据复用、验收确认、变更失效、关系类型、输入校验和原数据不变。');
