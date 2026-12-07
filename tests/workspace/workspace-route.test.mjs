import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globalSearchRank, listState, matchesRecordSearch, readWorkspaceHash, workspaceRoute } from '../../src/workspace/workspace-route.js';

test('工作区链接保留列表来路、筛选、分页和原详情锚点', () => {
  const from = workspaceRoute('D01/people', { q: '研发部 00123', page: 2, owner: 'PERSON-QA', status: '待确认' });
  const record = 'record/LINKED-REPORT/acceptance-REV-012';
  const location = readWorkspaceHash('#' + encodeURIComponent(workspaceRoute(record, { from, view: 'evidence' })));
  assert.equal(location.route, record);
  assert.equal(location.params.get('view'), 'evidence');
  assert.equal(location.params.get('from'), from);
  const list = readWorkspaceHash('#' + encodeURIComponent(location.params.get('from')));
  assert.equal(list.route, 'D01/people');
  assert.deepEqual(listState(list.params), {
    query: '研发部 00123', type: '', stage: '待确认', owner: 'PERSON-QA', sort: 'updated', page: 2,
  });
  assert.equal(listState(new URLSearchParams('page=-5')).page, 1);
  assert.equal(readWorkspaceHash('#D02').route, 'D02');
});

test('人员按保留前导零的工号和可见部门查找，业务对象排在技术记录前', () => {
  const employee = { id: 'PERSON-A', type: 'Person', data: { nameZh: '王晓', businessCode: '00123', belongsToOrg: ['ORG-A', 'ORG-HIDDEN'] } };
  const organization = { id: 'ORG-A', type: 'OrganizationalUnit', data: { nameZh: '研发一部', businessCode: 'DEV-A' } };
  const internal = { id: 'AUDIT-A', type: 'AuditRecord', data: { nameZh: '创建王晓档案' } };
  assert.equal(matchesRecordSearch(employee, '００１２３ 研发一部', { 'ORG-A': organization }), true);
  assert.equal(matchesRecordSearch(employee, 'DEV-A', { 'ORG-A': organization }), true);
  assert.equal(matchesRecordSearch(employee, '研发二部', {}), false);
  assert.ok(globalSearchRank(employee, '') < globalSearchRank(internal, ''));
  assert.ok(globalSearchRank(employee, '00123') < globalSearchRank(internal, '00123'));
  assert.equal(globalSearchRank(internal, 'AUDIT-A'), 0);
});
