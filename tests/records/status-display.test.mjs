import assert from 'node:assert/strict';
import test from 'node:test';
import { showsWorkflowStatus } from '../../src/api/api.js';

test('基础档案不显示流程状态，业务对象保留流程状态', () => {
  for (const type of ['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Position', 'Entity', 'TimePeriod', 'ControlledConcept', 'Environment']) {
    assert.equal(showsWorkflowStatus(type), false, type);
  }
  for (const type of ['Requirement', 'Project', 'Task', 'ProductVersion', 'TestRequest', 'Budget', 'DeliveryBatch']) {
    assert.equal(showsWorkflowStatus(type), true, type);
  }
});
