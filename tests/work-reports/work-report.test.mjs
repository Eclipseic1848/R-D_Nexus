import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/index.mjs';
import { nextCalendarDate, shanghaiDate } from '../../shared/time/time.mjs';

const day = '2026-11-20';
const selectedDay = `?date=${day}`;
const workspace = '/api/work-reports';
const initialAdmin = { username: 'report.admin', name: '填报验收管理员' };

async function start(options = {}) {
  const initialPassword = options.initialPassword || randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialAdmin, ...options, initialPassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function login(username) {
    const response = await fetch(origin + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: initialPassword }) });
    assert.equal(response.status, 200, username);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    return async (path, method = 'GET', body, expected = 200) => {
      const res = await fetch(origin + path, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await res.json();
      assert.equal(res.status, expected, `${method} ${path}: ${result.error ?? res.status}`);
      return result;
    };
  }
  return { app, login, initialPassword };
}

async function setup(running) {
  const admin = await running.login(initialAdmin.username);
  const create = async (type, data) => (await admin('/api/records', 'POST', { type, data }, 201)).record;
  const org = await create('OrganizationalUnit', { nameZh: '研发部' });
  const account = async (username, name, role) => {
    const person = await create('Person', { nameZh: name, belongsToOrg: [org.id] });
    await admin('/api/accounts', 'POST', { username, name, role, personId: person.id, password: running.initialPassword }, 201);
    return { person, http: await running.login(username) };
  };
  const owner = await account('report.member', '填报员工', 'member');
  const coworker = await account('report.other', '同事', 'member');
  const manager = await account('report.manager', '部门经理', 'manager');
  const viewer = await account('report.viewer', '只读访客', 'viewer');
  const project = await create('Project', { nameZh: '接口项目', ownedBy: manager.person.id, participatedBy: [owner.person.id] });
  const task = await create('Task', { nameZh: '接口联调', ownedBy: owner.person.id, taskInProject: project.id });
  const training = await create('TrainingActivity', { nameZh: '新人培训' });
  const expired = await create('Activity', { nameZh: '已结束活动' });
  const unrelated = await create('Project', { nameZh: '未参与项目', ownedBy: coworker.person.id });
  const allocated = (work, effectiveTo) => create('WorkAllocation', { nameZh: '活动安排',
    workAssignee: owner.person.id, workFor: work.id, effectiveFrom: '2026-11-19', effectiveTo,
    effortValue: 4, effortUnit: 'person-hour' });
  const action = (http, item, id, input = {}, expected = 200) => http(`/api/records/${item.id}/actions/${id}`, 'POST', {
    requestId: randomUUID(), version: item.version, input,
  }, expected);
  await action(owner.http, task, 'task.start');
  await action(manager.http, await allocated(training, '2026-11-21'), 'work.assign', { reason: '实际安排' });
  await action(manager.http, await allocated(expired, day), 'work.assign', { reason: '实际安排' });
  return { admin, owner, coworker, manager, viewer, project, task, training, unrelated, action };
}

test('按本人及工作日期私存，逐条提交可恢复、并发幂等，原日报继续退回及确认', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rd-work-report-'));
  const filename = join(directory, 'work.sqlite');
  let running = await start({ filename });
  try {
    const { admin, owner, coworker, manager, viewer, project, task, training, action } = await setup(running);
    const { http } = owner;
    assert.equal((await http(workspace)).date, shanghaiDate());
    assert.deepEqual(new Set((await http(workspace + selectedDay)).candidates.map(item => item.id)), new Set([project.id, task.id, training.id]));
    await viewer.http(workspace, 'GET', undefined, 403);
    const { record: sharedTask } = await admin('/api/records', 'POST', {
      type: 'Task', data: { nameZh: '共同处理的任务', taskInProject: project.id, ownedBy: coworker.person.id },
    }, 201);
    const today = shanghaiDate();
    const { record: sharedWork } = await admin('/api/records', 'POST', { type: 'WorkAllocation', data: {
      nameZh: '今天协作安排', workAssignee: owner.person.id, workFor: sharedTask.id,
      effectiveFrom: today, effectiveTo: nextCalendarDate(today), effortValue: 1, effortUnit: 'person-hour',
    } }, 201);
    await action(manager.http, sharedWork, 'work.assign', { reason: '安排员工协同办理' });
    const taskEntries = await http('/api/state');
    assert.ok(taskEntries.workReportTaskIds.includes(sharedTask.id));
    assert.ok(!taskEntries.dailyTaskIds.includes(sharedTask.id));
    assert.deepEqual((await viewer.http('/api/state')).workReportTaskIds, []);

    const first = { id: randomUUID(), workId: task.id, description: '已联调接口', hours: 20.5 };
    const pending = { id: randomUUID(), workId: null, description: '归属待补', hours: 2 };
    const over = { id: randomUUID(), workId: training.id, description: '参加培训', hours: 4 };
    const draft = { date: day, version: 0, sourceText: '员工私有的工作记录', rows: [first, pending, over] };
    const saved = await http(workspace + '/draft', 'PUT', draft);
    assert.deepEqual(saved.draft.rows, draft.rows);
    assert.equal((await (await running.login('report.member'))(workspace + selectedDay)).draft.sourceText, draft.sourceText);
    for (const other of [coworker.http, manager.http]) {
      assert.deepEqual((await other(workspace + selectedDay)).draft.rows, []);
      assert.doesNotMatch(JSON.stringify(await other('/api/state')), /员工私有的工作记录/);
    }
    await http(workspace + '/draft', 'PUT', draft, 409);
    const submitted = await http(workspace + '/submit', 'POST', { date: day, version: saved.draft.version, rowIds: [first.id, pending.id, over.id] });
    const firstRecord = submitted.results[0].recordId;
    assert.ok(firstRecord);
    assert.match(submitted.results[1].error, /可填报/);
    assert.match(submitted.results[2].error, /累计工时/);
    assert.equal(submitted.submitted[0].status, '已提交');
    assert.deepEqual(submitted.draft.rows.map(item => item.id), [pending.id, over.id]);
    const firstSubmit = { date: day, version: saved.draft.version, rowIds: [first.id] };
    const retries = await Promise.all([http(workspace + '/submit', 'POST', firstSubmit), http(workspace + '/submit', 'POST', firstSubmit)]);
    assert.ok(retries.every(item => item.results[0].recordId === firstRecord && item.submitted.length === 1));
    assert.equal((await manager.http('/api/state')).notifications.find(item => item.id === firstRecord).actionId, 'worklog.confirm');
    const { record: toReturn } = await manager.http(`/api/records/${firstRecord}`);
    const { record: returned } = await action(manager.http, toReturn, 'worklog.return', { reason: '请核对联调工时' });
    assert.equal((await http(workspace + selectedDay)).submitted[0].status, '已退回');
    const { record: edited } = await http(`/api/records/${firstRecord}`, 'PUT', { version: returned.version,
      data: { ...returned.data, effortValue: 5 } });
    const { record: inReview } = await action(http, edited, 'worklog.submit');
    await action(manager.http, inReview, 'worklog.confirm', { reason: '核对完成' });
    const confirmed = await http(workspace + selectedDay);
    assert.equal(confirmed.submitted[0].status, '已确认');
    const ready = await http(workspace + '/draft', 'PUT', { ...confirmed.draft, date: day,
      rows: [{ ...pending, workId: training.id }, over] });
    const concurrent = await Promise.all([1, 2].map(() => http(workspace + '/submit', 'POST', {
      date: day, version: ready.draft.version, rowIds: [pending.id],
    })));
    assert.ok(concurrent[0].results[0].recordId);
    assert.equal(concurrent[0].results[0].recordId, concurrent[1].results[0].recordId);
    assert.equal(concurrent[1].submitted.length, 2);
    await running.app.close();
    const initialPassword = running.initialPassword;
    running = await start({ filename, initialPassword });
    const reopened = await running.login('report.member');
    const persisted = await reopened(workspace + selectedDay);
    assert.deepEqual(persisted.draft.rows.map(item => item.id), [over.id]);
    assert.equal((await reopened(workspace + '/submit', 'POST', firstSubmit)).results[0].recordId, firstRecord);
  } finally { await running.app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('普通日报与工作填报按同一上限核对，已提交的投入和日期修改不能超额', async t => {
  const running = await start();
  t.after(() => running.app.close());
  const { owner, task, manager, action } = await setup(running);
  const { http } = owner;
  const row = { id: randomUUID(), workId: task.id, description: '联调', hours: 8 };
  const { draft } = await http(workspace + '/draft', 'PUT', { date: day, version: 0, sourceText: '', rows: [row] });
  const { results } = await http(workspace + '/submit', 'POST', { date: day, version: draft.version, rowIds: [row.id] });
  const { record: first } = await http('/api/records/' + results[0].recordId);
  const submit = async (reportedDate, effortValue) => {
    const { record } = await http('/api/records', 'POST', { type: 'WorkLog', data: {
      nameZh: '联调复验', workAssignee: owner.person.id, workFor: task.id, reportedDate, effortValue, effortUnit: 'person-hour',
    } }, 201);
    return (await action(http, record, 'worklog.submit')).record;
  };
  const second = await submit(day, 8), tomorrow = await submit(nextCalendarDate(day), 9);
  for (const [log, changes] of [[second, { effortValue: 17 }], [tomorrow, { reportedDate: day }], [first, { effortUnit: 'hour' }]]) {
    await http('/api/records/' + log.id, 'PUT', { version: log.version, changes }, 422);
    assert.equal((await http('/api/records/' + log.id)).record.version, log.version);
  }
  const { record: revised } = await http('/api/records/' + second.id, 'PUT', { version: second.version, changes: { effortValue: 16 } });
  for (const log of [first, revised]) {
    const { record } = await action(manager.http, log, 'worklog.confirm', { reason: '复核当日投入' });
    assert.equal(record.frozen, true);
  }
  assert.deepEqual((await http(workspace + selectedDay)).submitted.map(item => item.status), ['已确认', '已确认']);
});

test('恢复已提交日报按当前日期下的工时重新核对，超过上限保留在回收站', async t => {
  const running = await start();
  t.after(() => running.app.close());
  const { owner, task, action } = await setup(running);
  const { http } = owner;
  const submit = async effortValue => {
    const { record } = await http('/api/records', 'POST', { type: 'WorkLog', data: {
      nameZh: '联调复验', workAssignee: owner.person.id, workFor: task.id, reportedDate: day, effortValue, effortUnit: 'person-hour',
    } }, 201);
    return (await action(http, record, 'worklog.submit')).record;
  };
  const first = await submit(12);
  const path = '/api/records/' + first.id;
  const { record: removed } = await http(path, 'DELETE', { version: first.version });
  const second = await submit(18);
  const restore = expected => http(path + '/restore', 'POST', { version: removed.version }, expected);
  assert.match((await restore(422)).error, /累计工时/);
  assert.equal((await http(path)).record.deleted, true);
  assert.deepEqual((await http(workspace + selectedDay)).submitted.map(item => item.hours), [18]);
  await http('/api/records/' + second.id, 'PUT', { version: second.version, changes: { effortValue: 12 } });
  await restore(200);
  assert.deepEqual((await http(workspace + selectedDay)).submitted.map(item => item.hours), [12, 12]);
});

test('整理多条只采原文实际工时，返回可编辑建议，模型等待期间拒绝旧版本', async () => {
  let taskId, trainingId, release, entered;
  const running = await start({ workReportRuntimeOptions: { run: async ({ input }) => {
    if (input.sourceText === '正在修改的日报') {
      entered();
      await new Promise(resolve => { release = resolve; });
      return { value: { rows: [{ description: '更新前整理' }] } };
    }
    return { value: { rows: [
      { workId: taskId, description: '已联调接口', sourceQuote: '给甲项目联调3小时', duration: '3小时', hours: 18 },
      { workId: trainingId, description: '完成新人培训', sourceQuote: '参加新人培训2个小时', duration: '2个小时' },
      { workId: 'UNAVAILABLE', description: '待提供账号', sourceQuote: '等待账号授权', duration: '4小时' },
      { description: '重复的时间引用', sourceQuote: '给甲项目联调3小时', duration: '3小时' },
    ] }, runtime: { framework: 'CoreMind', version: 'test-version', model: 'test-model', runId: 'test-run' } };
  } } });
  try {
    const { owner, task, training } = await setup(running);
    taskId = task.id;
    trainingId = training.id;
    const source = {
      date: day, version: 0, sourceText: '给甲项目联调3小时，参加新人培训2个小时，等待账号授权',
    };
    const organize = await owner.http(workspace + '/organize', 'POST', source);
    const audit = running.app.store.audits().find(item => item.action === 'assistant.model.run' && item.subject === 'employee-work-report');
    assert.equal(audit.actor, 'report.member');
    assert.match(audit.detail, /CoreMind test-version，模型 test-model，运行编号 test-run/u);
    assert.ok(!audit.detail.includes(source.sourceText));
    assert.deepEqual(organize.rows.map(item => [item.workId, item.hours]), [[task.id, 3], [training.id, 2], [null, null], [null, null]]);
    const check = organize.replyMeta.trace.find(step => step.message === '已逐条核对工作归属和工时');
    assert.equal(check.details.path, '工作条目 → 当天可填报的工作');
    assert.equal(check.details.result, '整理出 4 条，2 条待选归属，2 条待填工时。');
    assert.ok(!JSON.stringify(check).includes(source.sourceText));
    assert.equal((await owner.http(workspace + selectedDay)).draft.version, 0);
    assert.deepEqual(await owner.http(workspace + '/organize', 'POST', source), organize);
    const historyUrl = '/api/assistant/run-history?capabilityId=work-report.organize&contextId=' + day;
    const { threads } = await owner.http(historyUrl);
    assert.equal(threads.length, 1);
    assert.equal(threads[0].input, source.sourceText);
    assert.deepEqual(threads[0].result, organize);
    assert.deepEqual(await owner.http('/api/assistant/history/' + threads[0].id, 'DELETE'), { deleted: true });
    assert.deepEqual(await owner.http(historyUrl), { threads: [], nextCursor: null });
    const inModel = new Promise(resolve => { entered = resolve; });
    const old = owner.http(workspace + '/organize', 'POST', { date: day, version: 0, sourceText: '正在修改的日报' }, 409);
    await inModel;
    await owner.http(workspace + '/draft', 'PUT', { date: day, version: 0, sourceText: '新保存的原始记录', rows: organize.rows });
    release();
    await old;
    assert.equal((await owner.http(workspace + selectedDay)).draft.sourceText, '新保存的原始记录');
  } finally { await running.app.close(); }
});

test('批量提交只读一次业务快照，逐项累计工时并保留失败行和幂等回执', async t => {
  const running = await start();
  t.after(() => running.app.close());
  const { owner: { http }, task } = await setup(running);
  const { store } = running.app;
  const rows = Array.from({ length: 30 }, (_, i) => ({
    id: randomUUID(), workId: task.id, description: '核对交付清单第' + (i + 1) + '项',
    hours: i === 2 ? 24 : 0.5,
  }));
  const { draft } = await http(workspace + '/draft', 'PUT', { date: day, rows, sourceText: '', version: 0 });
  const request = { date: day, version: draft.version, rowIds: rows.map(row => row.id) };
  const reads = t.mock.method(store, 'records');
  const first = await http(workspace + '/submit', 'POST', request);
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(first.submitted.length, 29);
  assert.match(first.results[2].error, /累计工时/);
  assert.deepEqual(first.draft.rows, [rows[2]]);
  const ids = first.results.filter(row => row.recordId).map(row => row.rowId);
  const retry = await http(workspace + '/submit', 'POST', { ...request, rowIds: ids });
  assert.equal(retry.submitted.length, 29);
  assert.deepEqual(retry.results, first.results.filter(row => row.recordId));
  const records = store.records();
  assert.equal(records.filter(item => item.type === 'ActionExecution' && item.data.executesAction === 'ACTION-worklog-submit').length, 29);
  assert.ok(records.filter(item => item.type === 'WorkLog').every(item => item.data.sourcedFrom?.length));
});
