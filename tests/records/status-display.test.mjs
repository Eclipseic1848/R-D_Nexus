import assert from 'node:assert/strict';
import test from 'node:test';
import { knowledgePublicationStatus } from '../../shared/knowledge/knowledge-status.ts';
import { showsWorkflowStatus, workflowStatus, csv } from '../../src/api/api.js';

test('基础档案不显示流程状态，业务对象保留流程状态', () => {
  for (const type of ['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Position', 'Entity', 'TimePeriod', 'ControlledConcept', 'Environment']) {
    assert.equal(showsWorkflowStatus(type), false, type);
  }
  for (const type of ['Requirement', 'Project', 'Task', 'ProductVersion', 'TestRequest', 'Budget', 'DeliveryBatch']) {
    assert.equal(showsWorkflowStatus(type), true, type);
  }
});

test('知识列表和导出沿用知识生命周期，归档优先于撤回', () => {
  for (const [knowledgeLibrary, expected] of [
    [{ status: 'draft' }, '草稿'],
    [{ status: 'submitted' }, '待发布'],
    [{ status: 'published' }, '已发布'],
    [{ status: 'withdrawn' }, '已撤回'],
    [{ status: 'withdrawn', archive: { at: '2026-12-06' } }, '已归档'],
  ]) {
    const label = workflowStatus({ type: 'KnowledgeItem', knowledgeLibrary });
    assert.equal(label, knowledgePublicationStatus(knowledgeLibrary));
    assert.equal(label, expected);
    assert.ok(csv([[label]]).includes(expected));
  }
  assert.equal(knowledgePublicationStatus({ status: 'published', active: false }), '已发布 · 历史版本');
});
