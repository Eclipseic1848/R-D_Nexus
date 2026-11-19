import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createApp } from '../server/index.mjs';

const fixturePassword = randomBytes(18).toString('base64url');
async function start(filename = ':memory:') {
  const app = createApp({ filename, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
    let cookie;
    return async (path, body, method = 'POST') => {
      const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, body: await response.json() };
    };
  };
  return { app, client };
}
async function login(client, username) { assert.equal((await client('/login', { username, password: fixturePassword })).status, 200); }
const proposalOf = result => result.body.thread.messages.findLast(message => message.proposal)?.proposal;
const draftInput = { capabilityId: 'requirement.draft', contextId: 'PRJ-A', message: '统一记录客户提出的验收条件\n保留评审原文及修订记录', fields: { acceptanceCriteria: '需求有负责人、可定位来源及确定验收条件' } };

test('工作流助手确认后才写档案，同一提案并发重试不重复创建，取消不写业务记录', async () => {
  const running = await start();
  try {
    const manager = running.client(); await login(manager, 'manager');
    const config = await manager('/assistant');
    assert.equal(config.body.mode, 'workflow'); assert.equal(config.body.capabilities.length, 5);
    const before = running.app.store.records().length;
    const drafted = await manager('/assistant/chat', draftInput);
    assert.equal(drafted.status, 200, JSON.stringify(drafted.body)); assert.equal(running.app.store.records().length, before);
    const proposal = proposalOf(drafted), threadId = drafted.body.thread.id;
    assert.equal(proposal.status, 'pending'); assert.equal(proposal.operations[0].type, 'Requirement');
    const path = `/assistant/proposals/${proposal.id}/confirm`;
    const attempts = await Promise.all([manager(path, { threadId, operations: [{ kind: 'create', type: 'Approval', data: {} }] }), manager(path, { threadId })]);
    attempts.forEach(result => assert.equal(result.status, 200, JSON.stringify(result.body)));
    assert.deepEqual(attempts[0].body.recordIds, attempts[1].body.recordIds);
    const id = attempts[0].body.recordIds[0];
    const created = (await manager(`/records/${id}`)).body.record;
    assert.equal(created.type, 'Requirement'); assert.equal(created.data.description, draftInput.message);
    assert.equal(created.data.acceptanceCriteria, draftInput.fields.acceptanceCriteria);
    assert.equal(running.app.store.audits().filter(row => row.action === 'assistant.confirm').length, 1);
    assert.equal(proposalOf(attempts[0]).status, 'applied');
    const pending = await manager('/assistant/chat', { ...draftInput, message: '本次只检查取消流程' });
    const cancel = `/assistant/proposals/${proposalOf(pending).id}/cancel`, cancelInput = { threadId: pending.body.thread.id };
    const count = running.app.store.records().length;
    assert.equal((await manager(cancel, cancelInput)).status, 200);
    assert.equal((await manager(cancel, cancelInput)).status, 200);
    assert.equal((await manager(cancel.replace('/cancel', '/confirm'), cancelInput)).status, 409);
    assert.equal(running.app.store.records().length, count);
    const oldThread = pending.body.thread;
    const messages = Array.from({ length: 100 }, (_, index) => ({ id: `history-${index}`, role: 'user', content: `前期核对事项 ${index + 1}`, createdAt: oldThread.createdAt }));
    running.app.store.saveThread('manager', { ...oldThread, messages });
    const continued = await manager('/assistant/chat', { ...draftInput, threadId: oldThread.id });
    assert.equal(continued.status, 200);
    assert.equal(continued.body.thread.id, oldThread.id);
    assert.equal(continued.body.thread.messages.length, 102);
  } finally { await running.app.close(); }
});

test('项目任务与日报提案写入真实合法对象，查询只返回授权记录且不改变状态', async () => {
  const running = await start();
  try {
    const manager = running.client(), member = running.client(), viewer = running.client();
    await login(manager, 'manager'); await login(member, 'member'); await login(viewer, 'viewer');
    const taskPlan = await manager('/assistant/chat', { capabilityId: 'project.tasks', contextId: 'PRJ-A', message: '按清单建立任务', fields: { taskTitles: '核对验收记录\n补齐验证报告' } });
    assert.equal(taskPlan.status, 200);
    const savedTasks = await manager(`/assistant/proposals/${proposalOf(taskPlan).id}/confirm`, { threadId: taskPlan.body.thread.id });
    assert.equal(savedTasks.status, 200, JSON.stringify(savedTasks.body)); assert.equal(savedTasks.body.recordIds.length, 2);
    for (const id of savedTasks.body.recordIds) assert.equal((await manager(`/records/${id}`)).body.record.data.taskInProject, 'PRJ-A');
    const originalTask = (await member('/records/TASK-031')).body.record;
    const daily = await member('/assistant/chat', { capabilityId: 'daily.compose', contextId: 'TASK-031', message: '复核接口联调结果并整理变更说明', fields: { effortValue: 3, reportedDate: '2026-11-11' } });
    assert.equal(daily.status, 200);
    const savedDaily = await member(`/assistant/proposals/${proposalOf(daily).id}/confirm`, { threadId: daily.body.thread.id });
    assert.equal(savedDaily.status, 200, JSON.stringify(savedDaily.body));
    const log = (await member(`/records/${savedDaily.body.recordIds[0]}`)).body.record;
    assert.equal(log.type, 'WorkLog'); assert.equal(log.data.workAssignee, 'PERSON-CHEN'); assert.equal(log.data.effortValue, 3);
    assert.deepEqual((await member('/records/TASK-031')).body.record, originalTask);
    assert.equal((await member('/assistant/chat', { capabilityId: 'daily.compose', contextId: 'TASK-031', message: '日期校验', fields: { effortValue: 3, reportedDate: '2026-99-99' } })).status, 400);
    const count = running.app.store.records().length;
    for (const [capabilityId, contextId] of [['version.check', 'VER-012'], ['requirement.impact', 'REQ-017']]) {
      const answer = await viewer('/assistant/chat', { capabilityId, contextId, message: '查看当前关联事实', fields: {} });
      assert.equal(answer.status, 200); assert.ok(answer.body.thread.messages.at(-1).references.length); assert.equal(proposalOf(answer), undefined);
    }
    assert.equal(running.app.store.records().length, count);
  } finally { await running.app.close(); }
});

test('助手拒绝只读角色写入、跨账号提案和跨范围项目，变更或删除上下文使提案失效', async () => {
  const running = await start();
  try {
    const manager = running.client(), viewer = running.client(), admin = running.client();
    await login(manager, 'manager'); await login(viewer, 'viewer'); await login(admin, 'admin');
    assert.equal((await viewer('/assistant')).body.capabilities.length, 2);
    assert.equal((await viewer('/assistant/chat', draftInput)).status, 403);
    assert.equal((await manager('/assistant/chat', { capabilityId: 'project.tasks', contextId: 'PRJ-C', message: '未经授权创建任务', fields: { taskTitles: '越权任务' } })).status, 403);
    const drafted = await manager('/assistant/chat', draftInput), proposal = proposalOf(drafted);
    const id = drafted.body.thread.id;
    assert.equal((await viewer('/assistant')).body.threads.length, 0);
    assert.equal((await viewer('/assistant/chat', { ...draftInput, threadId: id })).status, 404);
    assert.equal((await viewer(`/assistant/proposals/${proposal.id}/confirm`, { threadId: id })).status, 404);
    assert.equal((await admin(`/assistant/proposals/${proposal.id}/cancel`, { threadId: id })).status, 404);
    const project = (await manager('/records/PRJ-A')).body.record;
    assert.equal((await manager('/records/PRJ-A', { data: { ...project.data, description: '项目计划已调整' }, version: project.version }, 'PUT')).status, 200);
    const before = running.app.store.records().length;
    assert.equal((await manager(`/assistant/proposals/${proposal.id}/confirm`, { threadId: id })).status, 409);
    assert.equal(running.app.store.records().length, before);
    assert.equal((await manager('/assistant')).body.threads.find(thread => thread.id === id).messages.at(-1).proposal.status, 'pending');
    const newProject = await manager('/records', { type: 'Project', data: { entityId: 'ASSISTANT-TEMP-PROJECT', nameZh: '可取消项目' } });
    assert.equal(newProject.status, 201);
    const doomed = await manager('/assistant/chat', { capabilityId: 'project.tasks', contextId: 'ASSISTANT-TEMP-PROJECT', message: '建立任务', fields: { taskTitles: '待确认任务' } });
    assert.equal((await manager('/records/ASSISTANT-TEMP-PROJECT', { version: 1 }, 'DELETE')).status, 200);
    assert.equal((await manager(`/assistant/proposals/${proposalOf(doomed).id}/confirm`, { threadId: doomed.body.thread.id })).status, 409);
  } finally { await running.app.close(); }
});

test('对话重启后保留，权限改变后所有返回路径隐藏原系统内容与提案', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rd-assistant-')), filename = join(directory, 'workspace.sqlite');
  let running;
  try {
    running = await start(filename);
    let manager = running.client(), admin = running.client(); await login(manager, 'manager'); await login(admin, 'admin');
    const created = await admin('/records', { type: 'Project', data: { entityId: 'CONFIDENTIAL-PROJECT', nameZh: '保密材料交付项目', ownedBy: 'PERSON-MANAGER', securityLevel: 'confidential' } });
    assert.equal(created.status, 201);
    const drafted = await manager('/assistant/chat', { ...draftInput, contextId: 'CONFIDENTIAL-PROJECT', message: '整理当前项目的需求' });
    assert.equal(drafted.status, 200);
    const threadId = drafted.body.thread.id, proposalId = proposalOf(drafted).id;
    await running.app.close(); running = await start(filename);
    manager = running.client(); admin = running.client(); await login(manager, 'manager'); await login(admin, 'admin');
    assert.ok((await manager('/assistant')).body.threads.some(thread => thread.id === threadId));
    const record = (await admin('/records/CONFIDENTIAL-PROJECT')).body.record;
    assert.equal((await admin('/records/CONFIDENTIAL-PROJECT', { version: record.version, data: { ...record.data, ownedBy: 'PERSON-ADMIN', securityLevel: 'restricted' } }, 'PUT')).status, 200);
    const historical = (await manager('/assistant')).body.threads.find(thread => thread.id === threadId);
    assert.doesNotMatch(JSON.stringify(historical), /保密材料交付项目|CONFIDENTIAL-PROJECT/);
    assert.equal(historical.messages.at(-1).proposal, undefined);
    assert.equal((await manager(`/assistant/proposals/${proposalId}/confirm`, { threadId })).status, 404);
    const cancelled = await manager(`/assistant/proposals/${proposalId}/cancel`, { threadId });
    assert.equal(cancelled.status, 200); assert.doesNotMatch(JSON.stringify(cancelled.body.thread), /保密材料交付项目|CONFIDENTIAL-PROJECT/);
  } finally {
    if (running) await running.app.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir())); assert.ok(directory.includes('rd-assistant-'));
    await rm(directory, { recursive: true, force: true });
  }
});
