import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAttachedDeliverables } from '../../server/requirements/attached-deliverables.ts';

const proof = quote => ({ sourceId: '采购附件', quote, fields: ['scope', 'acceptanceCriteria'] });
const clause = '随数据交付一份质检报告。';
const parent = { id: 'p', title: '档案数据整理', scope: '整理并交付档案数据',
  acceptanceCriteria: '核对数量与完整性，附一份质检报告。', missingInformation: '待明确报告模板。',
  evidence: [proof('下列各项分别采购、独立验收。'), proof('交付档案数据。' + clause)] };
const report = { id: 'r', title: '质检报告（文档交付）', scope: '与数据同时提交的质检报告。',
  acceptanceCriteria: '核对质检报告是否随数据交付。', capability: '不适用（文档交付）。',
  missingInformation: '待明确报告模板。', evidence: [proof(clause)] };

test('随附文档只关联到已覆盖同一交付原文的主项，保留交付物、原文和原条目', () => {
  const items = [parent, report];
  const before = structuredClone(items);
  const result = groupAttachedDeliverables(items, [parent]);
  assert.deepEqual(result.requirements, [parent]);
  assert.deepEqual(result.attachments, [{ item: report, parent }]);
  assert.deepEqual(items, before);
  assert.deepEqual(groupAttachedDeliverables(result.requirements).attachments, []);
});

test('不依赖报告名称、原需求顺序或特定数量，允许在主项的范围里约定随附文档', () => {
  const manual = { id: 'm', title: '运维手册', scope: '书面手册', acceptanceCriteria: '清点份数',
    evidence: [proof('随设备提供两份运维手册。')] };
  const equipment = { id: 'e', title: '终端', scope: '终端及运维手册', acceptanceCriteria: '通电测试',
    evidence: [proof('交付终端，随设备提供两份 运维手册。')] };
  const result = groupAttachedDeliverables([manual, equipment, report, parent]);
  assert.deepEqual(result.requirements, [equipment, parent]);
  assert.deepEqual(result.attachments, [{ item: manual, parent: equipment }, { item: report, parent }]);
});

test('单独验收、计价或既有条目保留，不能凭主项提到同名报告就合并', () => {
  for (const item of [
    { ...report, acceptanceCriteria: '与数据分别验收' },
    { ...report, scope: '质检报告单独计价' },
    { ...report, missingInformation: '质检报告另行报价，金额待确认。' },
    { ...report, cost: '按约定报价结算' },
    { ...report, evidence: [...report.evidence, proof('另行开展安全复核。')] },
    { ...report, evidence: [{ ...proof(clause), sourceId: '其他采购附件' }] },
    { ...report, evidence: [] },
  ]) {
    assert.deepEqual(groupAttachedDeliverables([parent, item]).requirements, [parent, item]);
  }
  const items = [parent, report];
  assert.deepEqual(groupAttachedDeliverables(items, [report]).requirements, items);
});

test('独立功能、无唯一所属需求及未明确随附的文档均保留', () => {
  const independent = '须提供质检报告。';
  const onDemand = '随时提供质检报告。';
  const reverse = '随质检报告提交验收记录。';
  for (const items of [
    [parent, { ...report, title: '质检报告自动生成工具' }],
    [report, parent, { ...parent, id: 'p2' }],
    [report, { ...report, id: 'r2' }],
    [report],
    [{ ...parent, evidence: [proof('交付档案数据。' + independent)] }, { ...report, evidence: [proof(independent)] }],
    [{ ...parent, evidence: [proof(onDemand)] }, { ...report, evidence: [proof(onDemand)] }],
    [{ ...parent, evidence: [proof(reverse)] }, { ...report, evidence: [proof(reverse)] }],
    [{ ...parent, evidence: [proof(clause + '报告单独验收。')] }, report],
  ]) {
    assert.deepEqual(groupAttachedDeliverables(items), { requirements: items, attachments: [] });
  }
});
