import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectionRectificationFindingIds } from '../../server/quality/inspection-rectification.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { inboxItem, inboxItems } from '../../server/workflows/workflows.mjs';

test('同一批巡检发现共用权限查询，下一次刷新重新核对负责人和项目权限', () => {
  const findings = Array.from({ length: 12 }, (_, i) => ({ id: 'f' + i, type: 'InspectionFinding', data: { foundDuring: 'inspection' } }));
  const records = [
    { id: 'inspection', type: 'Inspection', data: { inspectionOf: ['project'] } },
    { id: 'project', type: 'Project', data: { ownedBy: 'owner' } },
    { id: 'owner', type: 'Person', data: {} }, ...findings,
  ];
  let ownerChecks = 0, projectWritable = true;
  const read = (_, row) => { if (row.id === 'owner') ownerChecks++; return true; };
  const write = (_, row) => row.id !== 'project' || projectWritable;
  const ids = () => inspectionRectificationFindingIds({ role: 'manager' }, records, read, write);
  assert.deepEqual(ids(), findings.map(row => row.id));
  assert.equal(ownerChecks, 1);
  projectWritable = false;
  assert.deepEqual(ids(), []);
  projectWritable = true;
  records.find(row => row.id === 'owner').archived = true;
  assert.deepEqual(ids(), []);
});

test('按快照批量计算的待办和逐条计算一致，归档或删除后按新状态办理', () => {
  const records = seedRecords();
  const check = user => {
    const live = records.filter(row => !row.deleted);
    assert.deepEqual(inboxItems(live, records, user), live.map(row => inboxItem(row, live, user)).filter(Boolean));
  };
  for (const [role, personId] of [['admin', 'PERSON-ADMIN'], ['manager', 'PERSON-MANAGER'], ['member', 'PERSON-CHEN']]) check({ role, personId });
  records.filter(row => ['TestPlan', 'Baseline'].includes(row.type)).forEach(row => { row.archived = true; });
  records.find(row => row.type === 'Task').deleted = true;
  check({ role: 'manager', personId: 'PERSON-MANAGER' });
});
