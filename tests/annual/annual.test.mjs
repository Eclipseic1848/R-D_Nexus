import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { canWrite } from '../../server/index.mjs';
import { dailyTaskIds } from '../../server/assistants/assistant.mjs';
import { inboxItems, runAction } from '../../server/workflows/workflows.mjs';

test('年度安排使用已有成员的人员编号，原待办、日报候选和开始任务操作共用一条记录', () => {
  const {roster,rows} = fixture();
  const records = [...roster,...rows];
  assert.equal(rows.some(r => ['Approval','Decision','Person','Employment'].includes(r.type)),false);
  const summary = rows.find(r => r.id === 'summary');
  assert.equal(summary.data.workAssignee,'PERSON-CHEN');
  assert.equal(summary.data.effortValue,undefined);
  const member = {id:'member',role:'member',personId:'PERSON-CHEN'};
  const task = rows.find(r => r.id === 'assignment');
  assert.ok(task.data.sourcedFrom.length);
  assert.ok(dailyTaskIds(member,records,canWrite).includes(task.id));
  assert.ok(!dailyTaskIds({...member,personId:'PERSON-MANAGER'},records,canWrite).includes(task.id));
  assert.equal(inboxItems([task],records,member)[0].actionId,'task.start');
  const changed = runAction(records,task.id,'task.start',{},member).records;
  const state = changed.find(r => r.id === task.id).data.currentStatus;
  assert.equal(changed.find(r => r.id === state).data.nameZh,'进行中');
});
