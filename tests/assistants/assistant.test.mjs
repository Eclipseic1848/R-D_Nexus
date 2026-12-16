import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { serveAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { discussBusiness } from '../../server/assistants/business-discussion.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { shanghaiDate } from '../../shared/time/time.mjs';
import { evaluateHistory } from '../../scripts/agent-eval/history.mjs';

const fixturePassword = randomBytes(18).toString('base64url');
async function start(filename = ':memory:', options = {}) {
  const app = createApp({ filename, seed: seedRecords, initialPassword: fixturePassword, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const client = () => {
    let cookie;
    return async (path, body, method = 'POST') => {
      const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, headers: response.headers, body: response.headers.get('content-type')?.includes('application/json')
        ? await response.json() : await response.text() };
    };
  };
  return { app, client };
}
async function login(client, username) { assert.equal((await client('/login', { username, password: fixturePassword })).status, 200); }
const proposalOf = result => result.body.thread.messages.findLast(message => message.proposal)?.proposal;
const draftInput = { capabilityId: 'requirement.draft', contextId: 'PRJ-A', message: '统一记录客户提出的验收条件\n保留评审原文及修订记录', fields: { acceptanceCriteria: '需求有负责人、可定位来源及确定验收条件' } };

test('助手控制参数错型时在查业务原件、读写历史和请求模型前拒绝，合法参数仍核对历史', async t => {
  const run = t.mock.fn(async () => assert.fail('无效请求触发了模型'));
  const { app, client } = await start(':memory:', { knowledgeRuntimeOptions: { run } });
  t.after(() => app.close());
  const ask = client();
  await login(ask, 'manager');
  const reads = t.mock.method(app.store, 'records');
  const history = t.mock.method(app.store, 'thread');
  const writes = t.mock.method(app.store, 'saveThread');
  for (const invalid of [
    { capabilityId: '　' }, { capabilityId: null }, { capabilityId: ['project.tasks'] },
    { replacesProposalId: false }, { replacesProposalId: '　' }, { reviewOf: {} },
    { sourceOnly: 1 }, { capabilityId: 'knowledge.search', sourceOnly: 'true' },
  ]) {
    const result = await ask('/assistant/chat', { ...draftInput, threadId: '旧会话', ...invalid });
    assert.equal(result.status, 400);
  }
  for (const operation of [reads, history, writes, run]) assert.equal(operation.mock.callCount(), 0);
  assert.equal((await ask('/assistant/chat', { ...draftInput, threadId: '旧会话' })).status, 404);
  assert.ok(history.mock.callCount() > 0);
  assert.equal((await ask('/assistant/chat', draftInput)).status, 200);
  assert.ok(reads.mock.callCount() > 0);
  assert.ok(writes.mock.callCount() > 0);
});

test('业务讨论首次查阅的来源移出可见范围时，处理记录也不发送该来源的明细', async () => {
  const events = [];
  const response = Object.assign(new EventEmitter(), { writeHead() {}, write: chunk => events.push(chunk) });
  const row = { id: 'source', version: 1, type: 'Project', data: { nameZh: '范围变更的项目' } };
  let allowed = true;
  const result = serveAssistantStream(response, '/api/assistant/chat', check => {
    try { return check ? check() : true; } catch { return false; }
  }, () => discussBusiness({ capabilityId: 'ops.brief', message: '本月的指标如何？' }, {
    store: { records: () => [row] }, currentUser: () => ({ id: 'member' }), canRead: () => allowed, digest: JSON.stringify,
    read(_actor, _rows, _fields, progress) {
      const references = allowed ? [{ id: row.id, name: row.data.nameZh, type: row.type }] : [];
      if (progress) {
        progress.recordStep('已读取来源', { source: row.data.nameZh, result: '读到 2 笔项目预算' });
        allowed = false;
      }
      return { references };
    },
    run: async () => ({ value: { answer: '已核对', sourceIds: [row.id] } }),
  }));
  await assert.rejects(result, { status: 409 });
  assert.doesNotMatch(events.join(''), /范围变更的项目|2 笔项目预算/u);
});

test('同一份助手历史可核对规则结果和模型依据，并随当前权限与会话删除生效', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rd-replay-http-'));
  const filename = join(dir, 'isolated.sqlite');
  const run = async request => {
    const earlier = await request.tools[0].execute({ periodStart: '2026-10-01', periodEnd: '2026-10-31' });
    return { value: { answer: '已核对当期和上一期的项目成本。', sourceIds: [earlier.references[0].id] } };
  };
  const { app, client } = await start(filename, { businessDiscussionRuntimeOptions: { run } });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const owner = client();
  await login(owner, 'admin');
  const days = { periodStart: '2026-11-01', periodEnd: '2026-11-30' };
  const questions = [
    { capabilityId: 'ops.brief' },
    { capabilityId: 'cost.period', contextId: 'PRJ-A', fields: days },
    { capabilityId: 'requirement.impact', contextId: 'REQ-017' },
    { capabilityId: 'cost.period', contextId: 'PRJ-A', fields: { ...days, unused: '无关属性' }, discuss: true },
  ];
  const threads = [];
  for (const question of questions) {
    const { status, body } = await owner('/assistant/chat', { ...question, message: '按原业务记录核对' });
    assert.equal(status, 200, JSON.stringify(body));
    const { id } = body.thread;
    const trace = body.thread.messages.at(-1).replyMeta.trace;
    if (question.capabilityId === 'requirement.impact') {
      const step = trace.find(item => item.message === '已沿业务关联查找需求的影响范围');
      assert.match(step.details.path, /^需求 → (沿|反查)“/u);
      assert.match(step.details.result, /条直接关联和 \d+ 条第二层关联/u);
    }
    if (question.discuss) assert.equal(trace.filter(item => item.message === '已按期间核算成本和预算').length, 2);
    threads.push(id);
    assert.ok(!Object.hasOwn(body.thread.messages.at(-1), 'replay'));
    const receipt = app.store.thread('admin', id).messages.at(-1).replay;
    assert.equal(receipt.businessDate, shanghaiDate());
    assert.equal(receipt.finalState, 'completed');
    assert.equal(receipt.capabilityId, question.capabilityId);
    assert.ok(!JSON.stringify(receipt).includes('无关属性'));
    if (question.discuss) assert.deepEqual(receipt.reads.map(read => read.fields), [days, { periodStart: '2026-10-01', periodEnd: '2026-10-31' }]);
  }
  const replay = () => evaluateHistory(filename, { seeded: true }).recordedReplay;
  assert.deepEqual(replay(), {
    'ops.brief': { reconstructed: 1 }, 'cost.period': { reconstructed: 1, basisReconstructed: 1 },
    'requirement.impact': { reconstructed: 1 },
  });
  const original = app.store.records().find(record => record.id === 'REQ-017');
  app.store.db.prepare('UPDATE records SET json=? WHERE id=?').run(JSON.stringify({ ...original, version: original.version + 1 }), original.id);
  assert.deepEqual(replay()['requirement.impact'], { sourcesChanged: 1 });
  app.store.db.prepare("UPDATE users SET role='viewer' WHERE username='admin'").run();
  assert.deepEqual(replay()['cost.period'], { permissionChanged: 2 });
  assert.deepEqual(replay()['requirement.impact'], { permissionChanged: 1 });
  assert.equal((await owner('/assistant/history/' + threads[2], {}, 'DELETE')).status, 200);
  assert.equal(app.store.thread('admin', threads[2]), null);
  assert.equal(replay()['requirement.impact'], undefined);
  assert.equal(app.store.db.prepare('SELECT json FROM assistant_threads WHERE id=?').get(threads[2]).json, '{"kind":"deleted-thread"}');
});

test('申报期限与版本检查重放原日的规则及逐次查询，区分来源、权限和保存结果变化', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-19T15:50:00Z') });
  const dir = await mkdtemp(join(tmpdir(), 'rd-deadline-release-replay-'));
  const filename = join(dir, 'isolated.sqlite');
  const application = 'application.deadlines', version = 'version.check';
  const contexts = { [application]: 'APP-SW-012', [version]: 'VER-012' };
  const run = async request => {
    const facts = request.input.本次办理依据;
    const read = await request.tools[0].execute(facts.versionRelease ? {} : { caseId: contexts[application] });
    if (facts.versionRelease) assert.equal(read.versionRelease.version.id, contexts[version]);
    else assert.equal(read.申报.id, contexts[application]);
    return { value: { answer: '已按本次业务材料逐项核对。', sourceIds: [read.references[0].id] } };
  };
  const { app, client } = await start(filename, { businessDiscussionRuntimeOptions: { run } });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const owner = client();
  await login(owner, 'admin');
  const rows = [];
  for (const [capabilityId, id] of Object.entries(contexts)) {
    for (const discuss of [false, true]) {
      const contextId = discuss && capabilityId === application ? undefined : id;
      const response = await owner('/assistant/chat', { capabilityId, contextId, message: '核对办理依据', discuss });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const thread = app.store.thread('admin', response.body.thread.id);
      const receipt = thread.messages.at(-1).replay;
      assert.equal(receipt?.businessDate, '2026-11-19');
      assert.ok(receipt.sources.some(([recordId]) => recordId === id));
      if (discuss && capabilityId === application) assert.deepEqual(receipt.reads.map(r => r.fields), [{}, { caseId: id }]);
      rows.push({ capabilityId, discuss, thread });
    }
  }
  t.mock.timers.setTime(new Date('2026-11-19T16:05:00Z').getTime());
  const read = () => evaluateHistory(filename, { seeded: true }).recordedReplay;
  const expectCounts = counts => {
    const report = read();
    for (const id of Object.keys(contexts)) assert.deepEqual(report[id], counts, id);
  };
  expectCounts({ reconstructed: 1, basisReconstructed: 1 });
  for (const id of Object.values(contexts)) {
    const row = app.store.records().find(r => r.id === id);
    app.store.db.prepare('UPDATE records SET json=? WHERE id=?').run(JSON.stringify({ ...row, version: row.version + 1 }), id);
  }
  expectCounts({ sourcesChanged: 2 });
  app.store.db.prepare("UPDATE users SET role='viewer' WHERE username='admin'").run();
  expectCounts({ permissionChanged: 2 });
  for (const { capabilityId, thread } of rows.filter(row => !row.discuss)) {
    const saved = thread.messages.at(-1);
    if (capabilityId === version) saved.versionRelease.ready = !saved.versionRelease.ready;
    else saved.content += '另一份保留结果';
    app.store.db.prepare('UPDATE assistant_threads SET json=? WHERE id=?').run(JSON.stringify(thread), thread.id);
  }
  expectCounts({ storedResultChanged: 1, permissionChanged: 1 });
  for (const { thread } of rows) {
    assert.equal((await owner('/assistant/history/' + thread.id, {}, 'DELETE')).status, 200);
  }
  expectCounts(undefined);
});

test('讨论的模型完成与业务终态分别记录，拒绝的内容不写入会话', async t => {
  const privateQuestion = '需要内部核对的办理问题';
  const rejectedAnswer = '模型返回但未通过核对的草稿';
  const runIds = [];
  let failRetry = false;
  const run = async () => {
    if (failRetry && runIds.length === 1) throw Object.assign(new Error('助手服务未完成'), { status: 502 });
    const runId = randomUUID();
    runIds.push(runId);
    return { value: { answer: rejectedAnswer, sourceIds: ['不在业务依据中的记录'] },
      runtime: { framework: 'CoreMind', version: '2.4.0', model: 'deepseek-flash', runId } };
  };
  const { app, client } = await start(':memory:', { businessDiscussionRuntimeOptions: { run } });
  t.after(() => app.close());
  const admin = client();
  await login(admin, 'admin');
  const ask = input => admin('/assistant/chat', { discuss: true, message: privateQuestion, ...input });
  const actions = action => app.store.audits().filter(item => item.action === action);
  for (const input of [
    { capabilityId: 'ops.brief' },
    { capabilityId: 'cost.period', contextId: 'PRJ-A', fields: { periodStart: '2026-11-01', periodEnd: '2026-11-30' } },
    { capabilityId: 'requirement.impact', contextId: 'REQ-017' },
  ]) {
    runIds.length = 0;
    const response = await ask(input);
    assert.equal(response.status, 502, JSON.stringify(response.body));
    assert.equal(runIds.length, 2);
    const outcome = actions('assistant.business.result')[0];
    assert.equal(outcome.subject, input.capabilityId);
    assert.equal(outcome.result, '失败');
    assert.equal(outcome.detail, '业务依据校验未通过，运行编号 ' + runIds[1]);
    assert.ok(actions('assistant.model.run').some(item => item.result === '成功' && item.detail.endsWith(runIds[1])));
    assert.equal(app.store.threads('admin', 'workflow', null, input.capabilityId).length, 0);
  }
  const count = actions('assistant.business.result').length;
  runIds.length = 0;
  failRetry = true;
  assert.equal((await ask({ capabilityId: 'ops.brief' })).status, 502);
  assert.equal(actions('assistant.business.result').length, count);
  const audits = JSON.stringify(app.store.audits());
  assert.ok(!audits.includes(privateQuestion));
  assert.ok(!audits.includes(rejectedAnswer));
  assert.ok(!audits.includes('不在业务依据中的记录'));
});

test('知识查询可以跨条目找依据，切换来源保留旧会话，撤权后隐藏来源问答', async () => {
  const run = async ({ input, tools }) => {
    const { passages } = await tools.find(tool => tool.name === 'search_knowledge').execute({ query: input.question });
    const source = passages.find(item => item.recordId === 'K-ANSWER');
    return { value: source ? { status: 'answered', answer: source.excerpt, sourceIds: [source.id] }
      : { status: 'not_found', answer: '没有查到相关依据。', sourceIds: [] } };
  };
  const { app, client } = await start(':memory:', { knowledgeRuntimeOptions: { run } });
  try {
    const viewer = client(), admin = client();
    await login(viewer, 'viewer');
    await login(admin, 'admin');
    const create = async (id, title, answer) => {
      const response = await admin('/records', { type: 'KnowledgeItem', data: { entityId: id, nameZh: title, answerText: answer } });
      assert.equal(response.status, 201, JSON.stringify(response.body));
    };
    await create('K-ORIGIN', '网络问题复盘', '连接异常');
    await create('K-ANSWER', '集群维护', '网络恢复后执行集群自检');
    const query = extra => viewer('/assistant/chat', { capabilityId: 'knowledge.search', message: '集群自检', ...extra });
    const first = await query({ contextId: 'K-ORIGIN' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const detail = first.body.thread;
    assert.deepEqual(detail.messages.at(-1).references.map(ref => ref.id), ['K-ANSWER']);
    const next = await query({ threadId: detail.id, contextId: 'K-ORIGIN', message: 'xyzunknown' });
    assert.equal(next.body.thread.id, detail.id);
    assert.deepEqual(next.body.thread.messages.at(-1).references, []);
    const list = await query({ threadId: detail.id });
    assert.equal(list.status, 200);
    assert.notEqual(list.body.thread.id, detail.id);
    assert.equal(list.body.thread.contextId, null);
    const threads = async () => (await viewer('/assistant?capabilityId=knowledge.search')).body.threads;
    assert.equal((await threads()).find(thread => thread.id === detail.id).messages.length, 4);
    const source = (await admin('/records/K-ORIGIN')).body.record;
    assert.equal((await admin('/records/K-ORIGIN', { version: source.version, data: { ...source.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }, 'PUT')).status, 200);
    const history = await threads();
    const hidden = history.find(thread => thread.id === detail.id);
    assert.equal(hidden.contextId, null);
    assert.doesNotMatch(JSON.stringify(hidden), /K-ORIGIN|K-ANSWER|集群自检|xyzunknown/u);
    assert.match(history.find(thread => thread.id === list.body.thread.id).messages.at(-1).content, /集群自检/u);
  } finally { await app.close(); }
});

test('对照知识时只有标题或说明的一方不能支撑一致结论，两份条款原文可保留差异', async () => {
  const run = async ({ input, tools, previewText }) => {
    const read = tools.find(tool => tool.name === 'read_knowledge_source');
    const realPair = input.question.includes('执行细则');
    const { passages: [first] } = await read.execute({ recordId: 'K-CHECK-RULE', location: '知识答案' });
    const { passages: [second] } = await read.execute(realPair
      ? { recordId: 'K-CHECK-DIFFERENCE', location: '知识答案' }
      : { recordId: 'DOC-CHECK-OVERVIEW', location: '说明' });
    const { passages: [extra] } = await read.execute(realPair
      ? { recordId: 'DOC-DIFFERENCE-OVERVIEW', location: '说明' }
      : { recordId: 'K-CHECK-DIFFERENCE', location: '知识答案' });
    const value = { status: 'answered', sourceIds: [first.id, second.id, extra.id],
      answer: realPair ? '两份规定的时限不同。巡检执行细则另有历史说明。' : '这是同一份资料，两份规定完全一致。' };
    assert.equal(previewText(value).includes('现有依据不足'), !realPair);
    return { value };
  };
  const { app, client } = await start(':memory:', { knowledgeRuntimeOptions: { run } });
  try {
    const admin = client(), viewer = client();
    await login(admin, 'admin');
    await login(viewer, 'viewer');
    const data = [
      ['KnowledgeItem', { entityId: 'K-CHECK-RULE', nameZh: '巡检复核规程', answerText: '提交后两天内完成复核。' }],
      ['Document', { entityId: 'DOC-CHECK-OVERVIEW', nameZh: '巡检说明', description: '记录巡检复核时限与经办岗位。' }],
      ['KnowledgeItem', { entityId: 'K-CHECK-DIFFERENCE', nameZh: '巡检执行细则 · 1.1', answerText: '提交后三天内完成复核。' }],
      ['Document', { entityId: 'DOC-DIFFERENCE-OVERVIEW', nameZh: '巡检执行细则', description: '巡检执行细则的历史说明。' }],
    ];
    for (const [type, fields] of data) {
      const created = await admin('/records', { type, data: fields });
      assert.equal(created.status, 201, JSON.stringify(created.body));
    }
    const ask = message => viewer('/assistant/chat', { capabilityId: 'knowledge.search', message });
    for (const question of ['保留巡检复核规程，改用《巡检执行细则 · 1.1》，请对照时限', '比较巡检复核规程与巡检执行细则 · 1.1 的时限']) {
      const result = await ask(question);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const reply = result.body.thread.messages.at(-1);
      assert.equal(reply.content, '两份规定的时限不同。巡检执行细则另有历史说明。');
      assert.deepEqual(reply.knowledgeCitations.map(part => part.recordId), ['K-CHECK-RULE', 'K-CHECK-DIFFERENCE', 'DOC-DIFFERENCE-OVERVIEW']);
    }
    for (const question of ['比较巡检复核规程与巡检说明的时限', '《巡检复核规程》和《巡检说明》说的是一回事吗？各自原来是怎么写的？']) {
      const result = await ask(question);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const reply = result.body.thread.messages.at(-1);
      assert.match(reply.content, /《巡检说明》目前只查到.*未查到待比较的条款正文/u);
      assert.match(reply.content, /现有依据不足以确认是否来自同一份原件/u);
      assert.match(reply.content, /提交后两天内完成复核/u);
      assert.doesNotMatch(reply.content, /提交后三天内完成复核/u);
      assert.doesNotMatch(reply.content, /这是同一份资料|完全一致/u);
      assert.deepEqual(reply.knowledgeCitations.map(part => part.recordId), ['K-CHECK-RULE', 'DOC-CHECK-OVERVIEW']);
      assert.deepEqual(reply.references.map(ref => ref.id), ['K-CHECK-RULE', 'DOC-CHECK-OVERVIEW']);
    }
  } finally { await app.close(); }
});

test('同一知识记录下两份指定附件可直接比较，附带的归档说明不算比较对象', async () => {
  const files = [];
  const run = async ({ tools, previewText }) => {
    const read = tools.find(tool => tool.name === 'read_knowledge_source');
    const { passages: [first] } = await read.execute({ recordId: 'K-ATTACHMENTS', fileId: files[0] });
    const { passages: [second] } = await read.execute({ recordId: 'K-ATTACHMENTS', fileId: files[1] });
    const { passages: [extra] } = await read.execute({ recordId: 'DOC-ARCHIVE-OVERVIEW', location: '说明' });
    const value = { status: 'answered', sourceIds: [first.id, second.id, extra.id], answer: '新旧规定的复核时限分别是三天和两天。' };
    assert.equal(previewText(value), value.answer);
    return { value };
  };
  const { app, client } = await start(':memory:', { knowledgeRuntimeOptions: { run } });
  try {
    const admin = client(), viewer = client();
    await login(admin, 'admin');
    await login(viewer, 'viewer');
    assert.equal((await admin('/records', { type: 'KnowledgeItem', data: { entityId: 'K-ATTACHMENTS', nameZh: '复核规程归档' } })).status, 201);
    assert.equal((await admin('/records', { type: 'Document', data: { entityId: 'DOC-ARCHIVE-OVERVIEW', nameZh: '归档介绍', description: '登记复核规程的历史版本。' } })).status, 201);
    for (const [name, content] of [['旧版规程.txt', '两天内复核。'], ['新版规程.txt', '三天内复核。']]) {
      const uploaded = await admin('/files', { recordId: 'K-ATTACHMENTS', name, content: Buffer.from(content, 'utf8').toString('base64') });
      assert.equal(uploaded.status, 201);
      files.push(uploaded.body.file.id);
    }
    const result = await viewer('/assistant/chat', { capabilityId: 'knowledge.search', message: '对照《旧版规程.txt》与《新版规程.txt》的复核时限。' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const reply = result.body.thread.messages.at(-1);
    assert.match(reply.content, /三天和两天/u);
    assert.deepEqual(reply.knowledgeCitations.filter(source => source.fileId).map(source => source.fileId), files);
  } finally { await app.close(); }
});

test('知识问答核对文件出处、承接原件追问，拒绝过期会话和中途撤权后的回复', async () => {
  const fileText = '变更发布前，请生成恢复点。备份目录为 /srv/platform/backups。';
  let respond;
  const { app, client } = await start(':memory:', { knowledgeRuntimeOptions: { run: request => respond(request) } });
  try {
    const viewer = client(), admin = client();
    await login(viewer, 'viewer'); await login(admin, 'admin');
    const id = 'KB-RELEASE';
    assert.equal((await admin('/records', { type: 'KnowledgeItem', data: { entityId: id, nameZh: '运维知识' } })).status, 201);
    const uploaded = await admin('/files', { recordId: id, name: '发布规程.txt', content: Buffer.from(fileText, 'utf8').toString('base64') });
    assert.equal(uploaded.status, 201);
    const ask = (message, extra) => viewer('/assistant/chat', { capabilityId: 'knowledge.search', message, ...extra });
    const answer = source => ({ value: { status: 'answered', answer: '备份放在 /srv/platform/backups。', sourceIds: [source.id] } });
    respond = async ({ input, tools }) => {
      assert.equal(input.question, '投产之前留的副本放在哪儿？');
      const { passages } = await tools.find(tool => tool.name === 'search_knowledge').execute({ query: '发布前备份目录' });
      return answer(passages.find(hit => hit.fileId === uploaded.body.file.id));
    };
    const first = await ask('投产之前留的副本放在哪儿？');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const reply = first.body.thread.messages.at(-1);
    const [citation] = reply.knowledgeCitations;
    assert.equal(citation.excerpt, fileText);
    assert.match(citation.location, /第 1 行/u);
    assert.match(reply.replyMeta.trace.find(step => step.message === '已核实最终答复采用的知识出处').details.source, /发布规程\.txt.*第 1 行/u);
    assert.equal((await viewer('/files/' + citation.fileId)).body, fileText);
    const follow = { threadId: first.body.thread.id, previousMessageId: reply.id };
    const entered = Promise.withResolvers(), finish = Promise.withResolvers();
    respond = async ({ input, tools }) => {
      assert.equal(input.history.at(-1).sources[0].fileId, citation.fileId);
      const result = await tools.find(tool => tool.name === 'read_knowledge_source').execute(input.history.at(-1).sources[0]);
      if (input.question === '慢一些返回') { entered.resolve(); await finish.promise; }
      return answer(result.passages[0]);
    };
    const slower = ask('慢一些返回', follow);
    await entered.promise;
    const fast = await ask('依据是哪一行？', follow);
    assert.equal(fast.status, 200);
    finish.resolve();
    assert.equal((await slower).status, 409);
    assert.equal((await ask('另一个旧标签的追问', follow)).status, 409);
    respond = async ({ tools, input }) => {
      const { passages } = await tools.find(tool => tool.name === 'read_knowledge_source').execute(input.history.at(-1).sources[0]);
      const row = (await admin('/records/' + id)).body.record;
      assert.equal((await admin('/records/' + id, { version: row.version, data: { ...row.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }, 'PUT')).status, 200);
      return answer(passages[0]);
    };
    const revoked = await ask('帮我复述一遍', { threadId: follow.threadId, previousMessageId: fast.body.thread.messages.at(-1).id });
    assert.equal(revoked.status, 409);
    assert.equal((await viewer('/files/' + citation.fileId)).status, 404);
    const history = (await viewer('/assistant?capabilityId=knowledge.search')).body.threads[0];
    assert.equal(history.messages.length, 4);
    assert.doesNotMatch(JSON.stringify(history), /srv\/platform|发布规程|KB-RELEASE/u);
    assert.ok(history.messages.every(turn => !turn.replyMeta?.trace && !turn.trace));
    respond = async () => ({ value: { status: 'answered', answer: '一个虚构出处', sourceIds: ['不存在'] } });
    assert.equal((await ask('从哪里看？')).status, 502);
  } finally { await app.close(); }
});

test('测试阶段助手连续调用不受历史用量限制，仍校验岗位并记录审计', async () => {
  let calls = 0;
  const run = async ({ input }) => {
    calls++;
    if (input.progress === '模拟失败') throw Object.assign(new Error('服务暂不可用'), { status: 502 });
    return { value: { progress: '已核对联调进展', blockers: '' } };
  };
  const { app, client } = await start(':memory:', { dailyRuntimeOptions: { run } });
  try {
    const member = client(), viewer = client();
    await login(member, 'member');
    await login(viewer, 'viewer');
    const input = { capabilityId: 'daily.compose', compose: true, contextId: 'TASK-031', message: '核对了联调进展',
      fields: { reportedDate: '2026-11-22', effortValue: 1 } };
    const ask = (who, extra = {}) => who('/assistant/chat', { ...input, ...extra });
    const usage = () => app.store.audits().filter(audit => audit.action === 'assistant.model.run');
    assert.equal((await ask(viewer)).status, 403);
    assert.equal((await ask(member, { fields: { effortValue: 0 } })).status, 400);
    assert.equal(usage().length, 0);
    // 使用本日调用审计模拟曾耗尽的旧配额，不实际调用模型填充历史。
    app.store.transaction(() => {
      for (let index = 0; index < 60; index++) app.store.audit('member', 'assistant.model.run', 'daily.compose', '成功', '旧审计');
    });
    const responses = await Promise.all(Array.from({ length: 7 }, () => ask(member)));
    for (const response of responses) {
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.headers.get('retry-after'), null);
    }
    assert.equal((await ask(member, { compose: false })).status, 200);
    assert.equal(calls, 7);
    assert.equal((await ask(member, { message: '模拟失败' })).status, 502);
    assert.equal(calls, 8);
    const latest = usage().filter(item => item.detail !== '旧审计');
    assert.equal(latest.filter(item => item.result === '成功').length, 7);
    assert.equal(latest.filter(item => item.result === '失败').length, 1);
    assert.ok(latest.every(item => item.actor === 'member' && /模型调用耗时 \d+ 毫秒/u.test(item.detail)));
    assert.ok(latest.every(item => !item.detail.includes('CoreMind')));
    assert.ok(!JSON.stringify(latest).includes('核对了联调进展'));
  } finally { await app.close(); }
});

test('工作流助手确认后才写档案，同一提案并发重试不重复创建，取消不写业务记录', async () => {
  const running = await start();
  try {
    const manager = running.client(); await login(manager, 'manager');
    const config = await manager('/assistant');
    assert.equal(config.body.mode, 'workflow');
    assert.ok(config.body.capabilities.some(item => item.id === 'requirement.draft'));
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

test('调整提案只在新稿生成后替换，失败及重复送达保留一致的历史', async () => {
  const { app, client } = await start();
  try {
    const manager = client(); await login(manager, 'manager');
    const original = await manager('/assistant/chat', draftInput);
    const proposal = proposalOf(original), threadId = original.body.thread.id;
    const adjustment = { ...draftInput, threadId, replacesProposalId: proposal.id, message: '补充跨部门验收内容' };
    assert.equal((await manager('/assistant/chat', { ...adjustment, fields: {} })).status, 400);
    assert.equal(app.store.thread('manager', threadId).messages[1].proposal.status, 'pending');
    const replies = await Promise.all([manager('/assistant/chat', adjustment), manager('/assistant/chat', adjustment)]);
    replies.forEach(reply => assert.equal(reply.status, 200, JSON.stringify(reply.body)));
    const replacements = replies.map(proposalOf);
    assert.equal(replacements[0].id, replacements[1].id);
    assert.equal(replies[0].body.thread.messages.length, 4);
    assert.equal(replies[0].body.thread.messages[1].proposal.replacement.proposalId, replacements[0].id);
    assert.equal((await manager('/assistant/chat', { ...adjustment, message: '从旧版本另写一稿' })).status, 409);
    assert.equal((await manager(`/assistant/proposals/${proposal.id}/confirm`, { threadId })).status, 409);
    assert.equal((await manager(`/assistant/proposals/${replacements[0].id}/confirm`, { threadId })).status, 200);
  } finally { await app.close(); }
});

test('版本检查保留审批结论并隐藏无权查看的阻塞记录', async () => {
  const hidden = new Set(['CASE-017-2', 'DEFECT-017']);
  const seed = () => {
    const records = seedRecords();
    for (const record of records.filter(item => hidden.has(item.id))) {
      Object.assign(record.data, { nameZh: '受限验证材料', securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' });
    }
    return records;
  };
  const running = await start(':memory:', { seed });
  try {
    const viewer = running.client(); await login(viewer, 'viewer');
    const reply = await viewer('/assistant/chat', { capabilityId: 'version.check', contextId: 'VER-012', message: '检查发布准备' });
    assert.equal(reply.status, 200);
    const message = reply.body.thread.messages.at(-1);
    const release = message.versionRelease;
    assert.equal(release.ready, false);
    assert.equal(release.checks.defects, true);
    assert.deepEqual(release.defects, []);
    assert.deepEqual(release.issues.find(issue => issue.code === 'testResult'), {
      code: 'testResult', label: '缺少有效测试证据', sourceIds: ['PLAN-017'],
    });
    assert.equal(release.actions.some(action => action.applicable || action.enabled), false);
    for (const id of hidden) assert.ok(!JSON.stringify(message).includes(id));
    assert.ok(!JSON.stringify(message).includes('受限验证材料'));
  } finally { await running.app.close(); }
});

test('员工为本人已完成的任务补填日报，核对正文后保存并由项目经理确认', async () => {
  const taskId = 'TASK-031', activeId = 'TASK-DAILY-ACTIVE', draftId = 'TASK-DAILY-DRAFT', frozenId = 'TASK-DAILY-FROZEN';
  const seed = () => {
    const records = seedRecords();
    const task = records.find(record => record.id === taskId);
    const assigned = { ownedBy: 'PERSON-CHEN', taskInProject: 'PRJ-A' };
    records.push(
      { ...task, id: activeId, data: { ...assigned, entityId: activeId, nameZh: '版本联调', currentStatus: 'STATUS-ACTIVE' } },
      { ...task, id: draftId, data: { ...assigned, entityId: draftId, nameZh: '筛选条件优化草稿', currentStatus: 'STATUS-DRAFT' } },
      { ...task, id: frozenId, frozen: true, data: { ...assigned, entityId: frozenId, nameZh: '排期已冻结的任务', currentStatus: 'STATUS-ACTIVE' } },
    );
    return records;
  };
  const original = { progress: '已联调筛选条件，尚未验证导出字段。', blockers: '缺少跨项目只读账号。' };
  let calls = 0;
  const run = async ({ input, assistantId }) => {
    assert.equal(assistantId, 'daily-worklog');
    calls++;
    if (input.blockers === '等待接口授权。') return { value: { progress: '该项测试通过。', blockers: '接口授权待开通。' } };
    if (!input.progress) return { value: {} };
    assert.deepEqual(input, original);
    return {
      runtime: { framework: 'CoreMind', model: 'deepseek-flash', runId: 'daily-test-run' },
      value: { progress: '筛选条件已完成联调，导出字段待验证。', blockers: '跨项目验证缺少只读账号。', effortValue: 24, reportedDate: '2030-01-01', workAssignee: 'PERSON-MANAGER' },
    };
  };
  const running = await start(':memory:', { seed, dailyRuntimeOptions: { run } });
  try {
    const member = running.client(), manager = running.client();
    await login(member, 'member'); await login(manager, 'manager');
    for (const path of ['/assistant', '/state']) {
      const ids = (await member(path)).body.dailyTaskIds;
      assert.ok(ids.includes(taskId));
      assert.ok(ids.includes(activeId));
      assert.ok(!ids.includes(draftId));
      assert.ok(!ids.includes(frozenId));
      assert.ok(!(await manager(path)).body.dailyTaskIds.includes(taskId));
    }
    const submittedTask = await member(`/records/${activeId}/actions/task.complete`, {
      version: 1, requestId: 'daily-task-awaiting-acceptance', input: { evidence: '已提交版本联调记录。' },
    });
    assert.equal(submittedTask.status, 200, JSON.stringify(submittedTask.body));
    assert.ok((await member('/assistant')).body.dailyTaskIds.includes(activeId));
    const draft = { capabilityId: 'daily.compose', compose: true, contextId: taskId, message: original.progress,
      fields: { blockers: original.blockers, effortValue: 3.5, reportedDate: '2026-11-13' } };
    const logCount = running.app.store.records().filter(record => record.type === 'WorkLog').length;
    assert.equal((await manager('/assistant/chat', draft)).status, 403);
    assert.equal((await member('/assistant/chat', { ...draft, contextId: draftId })).status, 403);
    assert.equal((await member('/assistant/chat', { ...draft, fields: { ...draft.fields, reportedDate: '' } })).status, 400);
    assert.equal((await member('/assistant/chat', { ...draft, fields: { ...draft.fields, effortValue: 25 } })).status, 400);
    assert.equal((await member('/assistant/chat', { ...draft, fields: { ...draft.fields, effortValue: true } })).status, 400);
    assert.equal(calls, 0);
    assert.equal((await member('/assistant/chat', { ...draft, message: '' })).status, 502);
    assert.equal((await member('/assistant')).body.threads.length, 0);
    const response = await member('/assistant/chat', draft);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const proposal = proposalOf(response);
    assert.deepEqual(proposal.original, original);
    assert.equal(response.body.thread.messages.at(-1).runtime.runId, 'daily-test-run');
    const data = proposal.operations[0].data;
    assert.equal(data.description, '工作进展\n筛选条件已完成联调，导出字段待验证。\n\n遇到的阻塞\n跨项目验证缺少只读账号。');
    assert.equal(data.effortValue, 3.5);
    assert.equal(data.reportedDate, '2026-11-13');
    assert.equal(data.workFor, taskId);
    assert.equal(data.workAssignee, 'PERSON-CHEN');
    assert.equal(running.app.store.records().filter(record => record.type === 'WorkLog').length, logCount);
    const confirmPath = `/assistant/proposals/${proposal.id}/confirm`;
    const threadId = response.body.thread.id;
    assert.equal((await member(confirmPath, { threadId, description: [] })).status, 400);
    const description = '已完成筛选条件联调。导出字段待验证，计划申请跨项目只读账号。';
    const saved = await member(confirmPath, { threadId, description, effortValue: 7, reportedDate: '2026-11-14' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(proposalOf(saved).operations[0].data.description, description);
    assert.deepEqual(proposalOf(saved).original, original);
    const [id] = saved.body.recordIds;
    const getLog = async client => (await client(`/records/${id}`)).body.record;
    const log = await getLog(member);
    assert.equal(log.data.description, description);
    assert.equal(log.data.effortValue, 3.5);
    assert.equal(log.data.reportedDate, '2026-11-13');
    assert.equal(log.data.workFor, taskId);
    assert.equal((await member(`/records/${id}/actions/worklog.submit`, { version: log.version, requestId: 'daily-test-submit', input: {} })).status, 200);
    const submitted = await getLog(manager);
    const approval = await manager(`/records/${id}/actions/worklog.confirm`, { version: submitted.version, requestId: 'daily-test-confirm', input: { reason: '核对联调内容和实际工时。' } });
    assert.equal(approval.status, 200, JSON.stringify(approval.body));
    const approved = await getLog(manager);
    assert.equal(approved.data.currentStatus, 'STATUS-CONFIRMED');
    assert.equal(approved.frozen, true);
    assert.equal((await member(`/records/${taskId}`)).body.record.data.currentStatus, 'STATUS-DONE');
    const blockerOnly = await member('/assistant/chat', { ...draft, message: '', threadId,
      fields: { ...draft.fields, blockers: '等待接口授权。' } });
    assert.equal(blockerOnly.status, 200);
    assert.equal(proposalOf(blockerOnly).operations[0].data.description, '遇到的阻塞\n接口授权待开通。');
    assert.equal(blockerOnly.body.thread.messages.find(message => message.proposal?.id === proposal.id).proposal.status, 'applied');
  } finally { await running.app.close(); }
});

test('项目经理核对延期、阻塞与进展，确认后跟进任务进入经办人待办', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-19T16:00:00Z') });
  const milestoneId = 'MILESTONE-PROJECT-EXECUTION', unrelatedMilestoneId = 'MILESTONE-PROJECT-OTHER';
  const seed = () => {
    const records = seedRecords();
    const task = records.find(record => record.id === 'TASK-031');
    const milestone = records.find(record => record.type === 'Milestone');
    const issue = records.find(record => record.type === 'Issue');
    Object.assign(issue.data, { affects: [task.id], description: '原始回执缺少登记日期。', ownedBy: 'PERSON-CHEN' });
    for (const item of records.filter(record => record.type === 'Task')) item.data.plannedEnd = '2026-11-30';
    Object.assign(task.data, { currentStatus: 'STATUS-BLOCKED', plannedEnd: '2026-11-19',
      aboutEntity: [milestoneId, 'REC-INSPECTION-FINDING-001'], description: '整改来自出库签收时间缺失的巡检发现。' });
    for (const [id, title, currentStatus, projectId, plannedEnd] of [
      ['TASK-RISK-DUE-TODAY', '当天截止的项目任务', 'STATUS-ACTIVE', 'PRJ-A', '2026-11-20'],
      ['TASK-RISK-FINISHED', '已完成的项目任务', 'STATUS-DONE', 'PRJ-A', '2026-11-19'],
      ['TASK-RISK-FOREIGN', '其他项目的阻塞任务', 'STATUS-BLOCKED', 'PRJ-C', '2026-11-19'],
    ]) records.push({ ...task, id, data: { entityId: id, nameZh: title, ownedBy: 'PERSON-CHEN', taskInProject: projectId, currentStatus, plannedEnd } });
    records.push({ ...milestone, id: milestoneId, data: { entityId: milestoneId, nameZh: '导出联调完成', milestoneOf: 'PRJ-A', currentStatus: 'STATUS-ACTIVE', plannedEnd: '2026-11-23' } });
    records.push({ ...milestone, id: unrelatedMilestoneId, data: { entityId: unrelatedMilestoneId, nameZh: '权限审核完成', milestoneOf: 'PRJ-A', currentStatus: 'STATUS-ACTIVE', plannedEnd: '2026-11-24' } });
    return records;
  };
  let calls = 0;
  const run = async ({ assistantId, input, systemPrompt }) => {
    calls++;
    assert.equal(assistantId, 'project-execution');
    assert.match(systemPrompt, /"assessment":"风险判断","suggestion":"具体跟进措施","composerPrediction":"/u);
    assert.equal(input.asOf, '2026-11-20');
    assert.ok(!JSON.stringify(input).includes(unrelatedMilestoneId));
    assert.equal(input.task.blocked, true);
    if (input.task.id === 'TASK-033') {
      assert.deepEqual(input.task.owner, { id: 'PERSON-LI', title: '李晨' });
      assert.deepEqual(input.task.logs.map(log => log.id), ['LOG-LI-1110']);
      assert.deepEqual(input.task.milestones, []);
      return { value: { assessment: '历史修订回归验证受阻。', suggestion: '核对跨版本筛选缺陷。' } };
    }
    assert.equal(input.task.id, 'TASK-031');
    assert.deepEqual(input.task.owner, { id: 'PERSON-CHEN', title: '陈昱' });
    assert.equal(input.task.description, '整改来自出库签收时间缺失的巡检发现。');
    assert.ok(input.task.findings.some(item => item.id === 'REC-INSPECTION-FINDING-001' && item.title === '部署回执缺少客户签收时间'));
    assert.ok(input.task.issues.some(issue => issue.description === '原始回执缺少登记日期。'));
    assert.equal(input.task.delayed, true);
    assert.equal(input.task.logs.find(log => log.id === 'LOG-CHEN-1110').status, '待评审');
    assert.ok(!input.task.logs.some(log => log.id === 'LOG-LI-1110'));
    assert.deepEqual(input.task.milestones.map(milestone => milestone.id), [milestoneId]);
    return {
      value: { assessment: '导出接口受阻且超过计划日。', suggestion: '核对待评审的联调结果并安排复测。', ownerId: 'PERSON-ADMIN', plannedEnd: '2030-01-01' },
      runtime: { framework: 'CoreMind', model: 'deepseek-flash', sessionId: 'execution-fixture' },
    };
  };
  const running = await start(':memory:', { seed, projectExecutionRuntimeOptions: { run } });
  try {
    const member = running.client(), manager = running.client();
    await login(member, 'member'); await login(manager, 'manager');
    assert.ok((await manager('/assistant')).body.capabilities.some(item => item.id === 'project.execution'));
    assert.ok(!(await member('/assistant')).body.capabilities.some(item => item.id === 'project.execution'));
    const review = { capabilityId: 'project.execution', contextId: 'PRJ-A', fields: { taskId: 'TASK-031' }, message: '核对项目进展' };
    assert.equal((await member('/assistant/chat', review)).status, 403);
    assert.equal((await manager('/assistant/chat', { ...review, contextId: 'PRJ-C' })).status, 403);
    assert.equal((await member('/assistant/project-execution/PRJ-A')).status, 403);
    assert.equal((await manager('/assistant/project-execution/PRJ-C')).status, 403);
    const candidates = await manager('/assistant/project-execution/PRJ-A');
    assert.equal(candidates.status, 200);
    assert.deepEqual(candidates.body.risks.map(risk => risk.id), ['TASK-031', 'TASK-033']);
    const clearProject = await manager('/assistant/project-execution/PRJ-B');
    assert.equal(clearProject.status, 200);
    assert.deepEqual(clearProject.body.risks, []);
    assert.equal((await manager('/assistant/chat', { ...review, fields: { taskId: 'TASK-RISK-DUE-TODAY' } })).status, 400);
    assert.equal(calls, 0);
    const taskCount = running.app.store.records().filter(record => record.type === 'Task').length;
    const result = await manager('/assistant/chat', review);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const reply = result.body.thread.messages.at(-1);
    assert.deepEqual(reply.execution.risks.map(risk => risk.id), ['TASK-031']);
    assert.equal(result.body.thread.title, reply.execution.risks[0].title);
    assert.equal(reply.runtime.sessionId, 'execution-fixture');
    assert.equal(reply.execution.risks[0].suggestion, '核对待评审的联调结果并安排复测。');
    assert.equal(reply.execution.risks[0].ownerId, 'PERSON-CHEN');
    for (const id of ['TASK-031', 'LOG-CHEN-1110', milestoneId, unrelatedMilestoneId]) assert.ok(reply.references.some(item => item.id === id));
    assert.ok(!reply.references.some(item => item.id === 'LOG-LI-1110'));
    assert.ok(reply.execution.milestones.some(item => item.id === unrelatedMilestoneId));
    assert.equal(running.app.store.records().filter(record => record.type === 'Task').length, taskCount);
    const confirmPath = `/assistant/proposals/${reply.proposal.id}/confirm`;
    const followUp = { taskId: 'TASK-031', title: '复测项目导出接口', description: '先核对日报中的联调结果，再完成阻塞项复测。',
      ownerId: 'PERSON-CHEN', plannedEnd: '2026-11-23' };
    const threadId = result.body.thread.id;
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, ownerId: 'PERSON-ADMIN' } })).status, 400);
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, taskId: 'TASK-RISK-FOREIGN' } })).status, 400);
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, plannedEnd: '2026-02-30' } })).status, 400);
    const save = await manager(confirmPath, { threadId, followUp });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    const [id] = save.body.recordIds;
    const retry = await manager(confirmPath, { threadId, followUp });
    assert.deepEqual(retry.body.recordIds, [id]);
    const record = (await member(`/records/${id}`)).body.record;
    assert.equal(record.data.taskInProject, 'PRJ-A');
    assert.deepEqual(record.data.aboutEntity, ['TASK-031']);
    assert.ok(record.data.supportedBy.includes('LOG-CHEN-1110'));
    assert.ok(record.data.supportedBy.includes(milestoneId));
    assert.ok(record.data.supportedBy.includes(running.app.store.records().find(row => row.type === 'Issue' && row.data.description === '原始回执缺少登记日期。').id));
    assert.ok(!record.data.supportedBy.includes(unrelatedMilestoneId));
    assert.equal(record.data.ownedBy, followUp.ownerId);
    assert.equal(record.data.description, followUp.description);
    assert.equal(record.data.plannedEnd, followUp.plannedEnd);
    const state = (await member('/state')).body;
    assert.ok(state.notifications.some(item => item.id === id && item.status === '待处理'));
    assert.equal((await member(`/records/${id}/actions/task.start`, { version: record.version, requestId: 'project-execution-follow-up-start', input: {} })).status, 200);
    assert.equal((await member('/records/TASK-031')).body.record.data.currentStatus, 'STATUS-BLOCKED');
    assert.equal(running.app.store.records().filter(record => record.type === 'Task').length, taskCount + 1);
    const second = await manager('/assistant/chat', { ...review, fields: { taskId: 'TASK-033' } });
    assert.equal(second.status, 200);
    assert.equal(calls, 2);
    const secondThread = second.body.thread;
    assert.equal(secondThread.title, '完成历史修订回归验证');
    assert.deepEqual(secondThread.messages.at(-1).execution.risks.map(risk => risk.id), ['TASK-033']);
    const admin = running.client();
    await login(admin, 'admin');
    const person = (await admin('/records/PERSON-LI')).body.record;
    assert.equal((await admin('/records/PERSON-LI', { version: person.version, data: { ...person.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }, 'PUT')).status, 200);
    const histories = (await manager('/assistant')).body.threads;
    assert.ok(!histories.find(thread => thread.id === secondThread.id).messages.some(message => message.execution));
    const history = histories.find(thread => thread.id === threadId).messages.find(message => message.execution);
    assert.ok(!history.execution.owners.some(owner => owner.id === person.id));
    assert.equal(history.execution.risks.find(risk => risk.id === 'TASK-031').ownerId, 'PERSON-CHEN');
  } finally { await running.app.close(); }
});

test('核对需求新旧修订及明确影响关系，批准后沿用提案分派跟进任务', async () => {
  const seed = () => {
    const records = seedRecords();
    const task = records.find(item => item.id === 'TASK-031');
    const delivery = records.find(item => item.type === 'Deliverable');
    const obligation = records.find(item => item.type === 'ContractObligation');
    records.push({ ...task, id: 'TASK-CHANGE-UNRELATED', data: {
      entityId: 'TASK-CHANGE-UNRELATED', nameZh: '同项目同版本的独立任务', taskInProject: 'PRJ-A', targetsVersion: ['VER-012'],
    } });
    const copy = (record, id, data) => ({ ...record, id, data: { ...data, entityId: id } });
    records.push(copy(delivery, 'DEL-CHANGE', { nameZh: '导出验收材料', deliverableOf: ['OBL-CHANGE'], aboutEntity: ['REV-017-2'] }));
    records.push(copy(delivery, 'DEL-UNRELATED', { nameZh: '本项目独立交付件', deliverableOf: ['PRJ-A'], aboutEntity: ['OBL-UNRELATED'] }));
    records.push(copy(obligation, 'OBL-CHANGE', { nameZh: '导出验证材料交付承诺', obligationOf: obligation.data.obligationOf }));
    records.push(copy(obligation, 'OBL-UNRELATED', { nameZh: '独立合同承诺', obligationOf: obligation.data.obligationOf }));
    return records;
  };
  const acceptanceCriteria = '按当前需求修订导出时，文件内带上修订编号，并保留原有验收证据查询。';
  let misnestedPredictions = 0;
  const run = async ({ assistantId, input, tools, previewText, systemPrompt }) => {
    if (assistantId === 'requirement-change-impact-review') {
      const task = input.facts.impacts.find(item => item.id === 'TASK-031');
      assert.equal(previewText({ answer: task.title, sourceIds: [task.id] }), task.title);
      assert.equal(previewText({ answer: task.title, sourceIds: ['OBL-UNRELATED'] }), undefined);
      assert.ok(task.evidence.length);
      assert.ok(input.facts.impacts.some(item => item.id === 'CASE-017-1'));
      const read = tools.find(tool => tool.name === 'read_review_record');
      assert.equal((await read.execute({ id: task.id })).title, task.title);
      assert.deepEqual(await read.execute({ id: 'OBL-UNRELATED' }), { found: false });
      const edits = {
        '只改任务建议，保留摘要': { summary: '已修改跟进建议，影响摘要保持不变。', suggestions: { Task: '复核导出任务。' } },
        '更新导出任务建议': { Task: '复核导出任务。' },
        '改写摘要中的相应原句': { summary: { before: '原摘要里不存在的句子', after: '改成导出修订版本。' } },
        '摘要里的修订编号改为受控修订编号': { summary: { before: '修订编号', after: '受控修订编号' } },
      };
      if (Object.hasOwn(edits, input.question)) return { value: { answer: '已核对本轮修改。', sourceIds: [task.id], changes: edits[input.question] } };
      if (input.question === '只把导出任务的跟进建议换成抽查三份台账') {
        const corrected = misnestedPredictions++ === 1;
        if (corrected) {
          assert.match(systemPrompt, /composerPrediction.*顶层/u);
          assert.ok(!input.history.some(item => item.content.includes('不应进入回执的预测正文')));
        }
        return { value: { answer: '抽查三份导出台账。', sourceIds: [task.id],
          changes: corrected ? { suggestions: { Task: '抽查三份导出台账。' } } : { composerPrediction: '不应进入回执的预测正文' } } };
      }
      if (input.question === '优先跟哪项？') assert.ok(input.history.some(item => item.content === '哪些任务和用例受影响？'));
      return { value: { answer: task.title, sourceIds: [task.id, 'CASE-017-1'],
        changes: input.question === '调整任务跟进建议' ? { suggestions: { Task: '先逐条确认影响任务的适用修订。' } } : {} } };
    }
    assert.equal(assistantId, 'requirement-change-impact');
    assert.equal(input.baseline.id, 'REV-017-2');
    assert.equal(input.baseline.versionLabel, 'r2');
    assert.equal(input.candidate.versionLabel, 'R3');
    assert.equal(input.candidate.description, input.baseline.description);
    assert.notEqual(input.baseline.acceptanceCriteria, acceptanceCriteria);
    assert.equal(input.candidate.acceptanceCriteria, acceptanceCriteria);
    assert.deepEqual(input.impactTypes, ['Task', 'TestCase', 'Deliverable', 'ContractObligation']);
    const example = JSON.parse(systemPrompt.slice(systemPrompt.indexOf('\n{') + 1, systemPrompt.lastIndexOf('}') + 1));
    assert.deepEqual(Object.keys(example.suggestions), input.impactTypes);
    return { value: { summary: ['导出文件', '新增修订编号。'], suggestions: {
      Task: ['调整导出', '字段清单。'], TestCase: ['验证文件标注的修订编号。'], Deliverable: '更新验收材料中的导出文件。', ContractObligation: '复核对应验证材料的提交范围。',
    } }, runtime: { framework: 'CoreMind', model: 'deepseek-flash', sessionId: 'change-impact-fixture' } };
  };
  const running = await start(':memory:', { seed, changeImpactRuntimeOptions: { run } });
  try {
    const member = running.client(), manager = running.client();
    await login(member, 'member'); await login(manager, 'manager');
    const requirement = (await manager('/records/REQ-017')).body.record;
    const created = await manager('/records/REQ-017/actions/requirement.change', {
      version: requirement.version, requestId: 'change-impact-open', input: { acceptanceCriteria, reason: '导出材料须能追溯适用修订。' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const changeId = created.body.details.createdId;
    const change = (await manager(`/records/${changeId}`)).body.record;
    const query = { capabilityId: 'requirement.change-impact', contextId: changeId, message: '核对变更影响' };
    assert.equal((await member('/assistant/chat', query)).status, 403);
    const result = await manager('/assistant/chat', query);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { id: threadId, messages } = result.body.thread;
    const { changeImpact, proposal, references, runtime } = messages.at(-1);
    assert.equal(runtime.sessionId, 'change-impact-fixture');
    assert.equal(changeImpact.change.status, '待审批');
    assert.equal(changeImpact.candidate.acceptanceCriteria, acceptanceCriteria);
    const impacted = new Map(changeImpact.impacts.map(item => [item.id, item]));
    for (const id of ['TASK-031', 'CASE-017-1', 'DEL-CHANGE', 'OBL-CHANGE']) {
      assert.ok(impacted.get(id).evidence.length);
      assert.ok(references.some(item => item.id === id));
    }
    for (const id of ['TASK-CHANGE-UNRELATED', 'DEL-UNRELATED', 'OBL-UNRELATED']) assert.ok(!impacted.has(id));
    const promiseChain = impacted.get('OBL-CHANGE').evidence;
    assert.ok(promiseChain.some(edge => edge.fromId === 'DEL-CHANGE' && edge.toId === 'OBL-CHANGE' && edge.relation === 'deliverableOf'));
    assert.ok(promiseChain.some(edge => edge.fromId === 'DEL-CHANGE' && edge.toId === 'REV-017-2'));
    assert.ok(changeImpact.projects.find(project => project.id === 'PRJ-A').owners.some(owner => owner.id === 'PERSON-CHEN'));
    const editing = (await manager('/assistant/chat', query)).body.thread;
    const editRequest = { ...query, threadId: editing.id, previousMessageId: editing.messages.at(-1).id, reviewOf: editing.messages.at(-1).id };
    for (const message of ['只改任务建议，保留摘要', '更新导出任务建议', '改写摘要中的相应原句'])
      assert.equal((await manager('/assistant/chat', { ...editRequest, message })).status, 502, message);
    const edit = await manager('/assistant/chat', { ...editRequest, message: '摘要里的修订编号改为受控修订编号' });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    const corrected = edit.body.thread.messages.at(-1).changeImpact;
    assert.equal(corrected.summary, changeImpact.summary.replace('修订编号', '受控修订编号'));
    assert.deepEqual(corrected.suggestions, changeImpact.suggestions);
    const recoveryThread = (await manager('/assistant/chat', query)).body.thread;
    const recoverySource = recoveryThread.messages.at(-1);
    const correctedReview = await manager('/assistant/chat', { ...query, threadId: recoveryThread.id,
      previousMessageId: recoverySource.id, reviewOf: recoverySource.id, message: '只把导出任务的跟进建议换成抽查三份台账' });
    assert.equal(correctedReview.status, 200, JSON.stringify(correctedReview.body));
    assert.equal(misnestedPredictions, 2);
    const recoveredMessages = correctedReview.body.thread.messages;
    assert.equal(recoveredMessages.length, recoveryThread.messages.length + 2);
    assert.equal(recoveredMessages.find(item => item.id === recoverySource.id).proposal.status, 'cancelled');
    assert.equal(recoveredMessages.at(-1).changeImpact.summary, changeImpact.summary);
    assert.deepEqual(recoveredMessages.at(-1).changeImpact.suggestions, { ...changeImpact.suggestions, Task: '抽查三份导出台账。' });
    const auditedRecovery = running.app.store.audits().filter(item => item.action === 'assistant.review.contract');
    assert.ok(auditedRecovery.some(item => item.result === '成功' && /变更字段不合规/u.test(item.detail)));
    assert.ok(auditedRecovery.some(item => item.result === '失败'));
    assert.ok(auditedRecovery.every(item => !item.detail.includes('不应进入回执的预测正文')));
    let lastMessageId = messages.at(-1).id;
    for (const question of ['哪些任务和用例受影响？', '优先跟哪项？']) {
      const response = await manager('/assistant/chat', { ...query, threadId, reviewOf: messages.at(-1).id, previousMessageId: lastMessageId, message: question });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const answer = response.body.thread.messages.at(-1);
      assert.deepEqual(answer.references.map(item => item.id), ['TASK-031', 'CASE-017-1']);
      lastMessageId = answer.id;
    }
    const reviewAssignment = { sourceId: 'TASK-031', projectId: 'PRJ-A', ownerId: 'PERSON-CHEN', plannedEnd: '2026-11-30', description: '人工补充：按经办人逐项核对' };
    const revised = await manager('/assistant/chat', { ...query, threadId, reviewOf: messages.at(-1).id, previousMessageId: lastMessageId,
      message: '调整任务跟进建议', reviewFields: { assignment: reviewAssignment } });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    const latest = revised.body.thread.messages.at(-1);
    assert.deepEqual(latest.changeImpact.suggestions, { ...changeImpact.suggestions, Task: '先逐条确认影响任务的适用修订。' });
    assert.deepEqual(latest.changeImpact.assignment, reviewAssignment);
    assert.equal((await manager('/assistant/proposals/' + latest.proposal.id + '/cancel', { threadId })).status, 200);
    const taskCount = running.app.store.records().filter(record => record.type === 'Task').length;
    const followUp = { projectId: 'PRJ-A', sourceId: 'OBL-CHANGE', title: '核对导出材料交付承诺', description: '更新含修订编号的验证材料后核对交付范围。', ownerId: 'PERSON-CHEN', plannedEnd: '2026-11-30' };
    const confirmPath = `/assistant/proposals/${proposal.id}/confirm`;
    assert.equal((await manager(confirmPath, { threadId, followUp })).status, 409);
    assert.equal(running.app.store.records().filter(record => record.type === 'Task').length, taskCount);
    const approved = await manager(`/records/${changeId}/actions/change.approve`, {
      version: change.version, requestId: 'change-impact-approve', input: { reason: '确认增加修订编号并更新验收依据。' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const candidate = (await manager(`/records/${changeImpact.candidate.id}`)).body.record;
    assert.equal(candidate.data.revisionId, '3');
    assert.equal((await manager('/assistant')).body.threads.find(thread => thread.id === threadId).messages.findLast(item => item.changeImpact).changeImpact.change.status, '已批准');
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, sourceId: 'OBL-UNRELATED' } })).status, 400);
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, ownerId: 'PERSON-ADMIN' } })).status, 400);
    const saved = await manager(confirmPath, { threadId, followUp });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const [id] = saved.body.recordIds;
    assert.deepEqual((await manager(confirmPath, { threadId, followUp })).body.recordIds, [id]);
    const task = (await member(`/records/${id}`)).body.record;
    assert.deepEqual(task.data.aboutEntity, [changeId, 'REV-017-2', candidate.id, 'OBL-CHANGE']);
    assert.deepEqual(task.data.addressesRequirement, ['REQ-017']);
    assert.equal(task.data.ownedBy, followUp.ownerId);
    assert.equal(task.data.plannedEnd, followUp.plannedEnd);
    assert.equal((await member('/state')).body.notifications.find(item => item.id === id).actionId, 'task.start');
  } finally { await running.app.close(); }
});

test('测试经办人从已确认修订核对原文、编辑用例并保持适用版本的引用', async () => {
  const quote = '可从任一需求定位对应版本';
  const seed = () => {
    const records = seedRecords();
    const revision = records.find(record => record.id === 'REV-017-2');
    const id = 'REV-TEST-DRAFT';
    records.push({ ...revision, id, frozen: false, data: { ...revision.data, entityId: id, versionLabel: 'R1', currentStatus: 'STATUS-DRAFT' } });
    return records;
  };
  let calls = 0;
  const run = async ({ assistantId, input, systemPrompt }) => {
    calls++;
    if (assistantId === 'test-design-review') {
      const sourceIds = [input.facts.revision.id];
      if (input.question === '补充新的用例') {
        if (!input.verifiedRevision) return { value: { answer: '我再核对一下本次引用的记录。', sourceIds, changes: [] } };
        assert.equal(input.verifiedRevision.acceptanceCriteria, input.facts.revision.acceptanceCriteria);
        return { value: { answer: '已补充重复提交用例。', sourceIds,
          changes: [{ action: 'add', title: '重复提交后核对', quote, steps: '连续两次提交同一修订', expected: '保留同一修订编号' }] } };
      }
      if (input.question === '引用其他资料') return { value: { answer: '其他记录', sourceIds: ['陌生记录'], changes: [] } };
      if (input.question === '调整用例并说明重复上传的处理') {
        if (systemPrompt.includes('没有有据的修改时')) {
          return { value: { answer: '适用修订未规定重复上传的处理，待确认。', sourceIds, changes: [] } };
        }
        return { value: { answer: '重复上传会被拦截。', sourceIds, changes: [
          { title: '重复上传被拦截', quote: '重复上传必须拦截', steps: '重复上传文件', expected: '拦截' },
        ] }, runtime: { skillLoads: [{ id: 'skillhub-6-11', name: '测试场景', version: '1.0.0' }] } };
      }
      assert.ok(input.history.some(item => item.content === '补充新的用例'));
      return { value: { answer: '已调整该条预期。', sourceIds, changes: [{ id: input.facts.cases.at(-1).id, expected: '两次返回相同修订编号' }] } };
    }
    assert.equal(assistantId, 'test-design');
    const schema = JSON.parse(systemPrompt.slice(systemPrompt.indexOf('{\n')));
    assert.deepEqual(Object.keys(schema.cases[0]), ['quote', 'title', 'steps', 'expected', 'coverage']);
    assert.equal(input.requirement.id, 'REQ-017');
    assert.equal(input.revision.id, 'REV-017-2');
    assert.ok(input.revision.acceptanceCriteria.includes(quote));
    return { value: { cases: [
      { title: '从需求定位版本', quote, steps: '打开需求并查看关联版本', expected: '能查看对应版本编号' },
      { title: '检查修订依据', quote: '保留修订依据', steps: '打开历史修订', expected: '显示有关修订的依据' },
      { title: '未约定场景', quote: '打开审批成本预测', steps: '触发预测', expected: '显示金额' },
    ] }, runtime: { framework: 'CoreMind', model: 'deepseek-flash', sessionId: 'test-design-fixture' } };
  };
  const running = await start(':memory:', { seed, testDesignRuntimeOptions: { run } });
  try {
    const member = running.client(), manager = running.client(), viewer = running.client();
    await login(member, 'member'); await login(manager, 'manager'); await login(viewer, 'viewer');
    assert.deepEqual((await member('/state')).body.testDesignRevisionIds, ['REV-017-2']);
    assert.deepEqual((await viewer('/state')).body.testDesignRevisionIds, []);
    assert.equal((await member('/records/REV-017-2')).body.record.canEdit, false);
    const request = { capabilityId: 'test.design', contextId: 'REV-017-2', message: '拟订测试用例' };
    assert.equal((await viewer('/assistant/chat', request)).status, 403);
    assert.equal((await member('/assistant/chat', { ...request, contextId: 'REV-TEST-DRAFT' })).status, 409);
    assert.equal(calls, 0);
    const count = running.app.store.records().filter(record => record.type === 'TestCase').length;
    const result = await member('/assistant/chat', request);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { id: threadId, messages } = result.body.thread;
    const { testDesign, proposal, references, runtime } = messages.at(-1);
    const coverageReceipt = messages.at(-1).replyMeta.trace.find(step => step.message === '已将测试用例逐项对回验收条件');
    assert.match(coverageReceipt.details.result, /生成 2 条用例草稿/u);
    assert.equal(runtime.sessionId, 'test-design-fixture');
    assert.deepEqual(testDesign.cases.map(item => item.quote), [quote, '保留修订依据']);
    assert.deepEqual(references.map(item => item.id), ['REQ-017', 'REV-017-2']);
    const review = (previous, message, fields) => member('/assistant/chat', { ...request, threadId, message,
      previousMessageId: previous.id, reviewOf: previous.id, reviewFields: fields });
    const manual = testDesign.cases.map((item, i) => i ? item : { ...item, title: '手动编辑的首条用例' });
    const old = messages.at(-1);
    assert.equal((await review(old, '引用其他资料')).status, 502);
    const added = await review(old, '补充新的用例', { cases: manual, included: [manual[0].id] });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const addedEntry = added.body.thread.messages.at(-1);
    assert.ok(!added.body.thread.messages.some(item => item.content.includes('我再核对一下本次引用的记录')));
    assert.deepEqual(addedEntry.testDesign.cases.slice(0, 2), manual);
    assert.deepEqual(addedEntry.testDesign.included, [manual[0].id, addedEntry.testDesign.cases.at(-1).id]);
    assert.equal((await review(old, '补充新的用例')).status, 409);
    const changed = await review(addedEntry, '只改刚补的那条预期');
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const changedEntry = changed.body.thread.messages.at(-1);
    assert.deepEqual(changedEntry.testDesign.cases, [...manual, { ...addedEntry.testDesign.cases.at(-1), expected: '两次返回相同修订编号' }]);
    const reconsidered = await review(changedEntry, '调整用例并说明重复上传的处理');
    assert.equal(reconsidered.status, 200, JSON.stringify(reconsidered.body));
    const reconsideredEntry = reconsidered.body.thread.messages.at(-1);
    assert.match(reconsideredEntry.content, /未规定重复上传/u);
    assert.equal(reconsideredEntry.proposal, undefined);
    assert.deepEqual(reconsideredEntry.skillLoads, [{ id: 'skillhub-6-11', name: '测试场景', version: '1.0.0' }]);
    assert.deepEqual(reconsidered.body.thread.messages.find(item => item.id === changedEntry.id).testDesign.cases, changedEntry.testDesign.cases);
    for (const entry of [changedEntry, addedEntry]) {
      const cancelled = await member('/assistant/proposals/' + entry.proposal.id + '/cancel', { threadId });
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
      const restored = cancelled.body.thread.messages.find(item => item.proposal?.id === entry.proposal.previousReviewId);
      assert.equal(restored.proposal.status, 'pending');
      assert.equal(restored.testDesign.cases[0].title, manual[0].title);
    }
    assert.equal(running.app.store.records().filter(record => record.type === 'TestCase').length, count);
    const confirmPath = `/assistant/proposals/${proposal.id}/confirm`;
    const edited = { id: testDesign.cases[0].id, title: '在需求详情核对版本', steps: '打开需求详情\n点击版本关联', expected: '版本页显示适用的版本编号' };
    assert.equal((await member(confirmPath, { threadId, cases: [] })).status, 400);
    assert.equal((await member(confirmPath, { threadId, cases: [{ ...edited, id: 'CASE-017-1' }] })).status, 400);
    const saved = await member(confirmPath, { threadId,
      cases: [{ ...edited, quote: '伪造的条件', coversRequirement: ['REV-TEST-DRAFT'] }] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.recordIds, [edited.id]);
    assert.deepEqual((await member(confirmPath, { threadId, cases: [edited] })).body.recordIds, [edited.id]);
    const record = (await member(`/records/${edited.id}`)).body.record;
    assert.equal(record.type, 'TestCase');
    assert.equal(record.data.nameZh, edited.title);
    assert.match(record.data.testCaseKey, /^TC-[0-9A-F]{12}$/u);
    assert.equal(record.data.description, `验收条件原文\n${quote}\n\n操作步骤\n${edited.steps}\n\n预期结果\n${edited.expected}`);
    assert.equal(record.data.ownedBy, 'PERSON-CHEN');
    assert.deepEqual(record.data.coversRequirement, ['REV-017-2']);
    assert.deepEqual(record.data.tracesRequirement, ['REQ-017']);
    assert.equal(running.app.store.records().filter(record => record.type === 'TestCase').length, count + 1);

    const requirement = (await manager('/records/REQ-017')).body.record;
    const change = await manager('/records/REQ-017/actions/requirement.change', {
      version: requirement.version, requestId: 'test-design-change',
      input: { acceptanceCriteria: '通过修订编号查阅历史附件。', reason: '调整新版本的验收范围。' },
    });
    assert.equal(change.status, 200, JSON.stringify(change.body));
    const changeId = change.body.details.createdId;
    const changeRecord = (await manager(`/records/${changeId}`)).body.record;
    const approval = await manager(`/records/${changeId}/actions/change.approve`, {
      version: changeRecord.version, requestId: 'test-design-change-approval', input: { reason: '已核对变更范围。' },
    });
    assert.equal(approval.status, 200, JSON.stringify(approval.body));
    const cases = running.app.store.records().filter(record => record.type === 'TestCase');
    const updated = cases.find(item => item.data.supersedes?.includes(edited.id));
    assert.deepEqual(updated.data.coversRequirement, [approval.body.details.revisionId]);
    assert.equal(updated.data.description, `操作步骤\n${edited.steps}\n\n预期结果\n${edited.expected}`);
    assert.equal(cases.find(item => item.id === edited.id).data.description, record.data.description);
    const legacy = cases.find(item => item.id === 'CASE-017-1');
    assert.equal(cases.find(item => item.data.supersedes?.includes(legacy.id)).data.description, legacy.data.description);
  } finally { await running.app.close(); }
});

test('巡检发现分派整改和复验，验收任务后沿原流程复核关闭', async () => {
  const inspectionId = 'REC-INSPECTION-001', manualId = 'FINDING-MANUAL-LINK';
  const seed = () => {
    const records = seedRecords();
    const sample = records.find(record => record.type === 'InspectionFinding');
    records.push({ ...sample, id: manualId, data: { ...sample.data, entityId: manualId, nameZh: '上一轮已整改的登记问题',
      currentStatus: 'STATUS-PENDING-FINDING', resolvedBy: ['TASK-031'] } });
    const status = records.find(record => record.id === 'STATUS-DRAFT');
    records.push({ ...status, id: 'STATUS-PENDING-FINDING', data: { ...status.data, entityId: 'STATUS-PENDING-FINDING', nameZh: '待处理' } });
    return records;
  };
  const original = '版本联调检查中，验收清单的历史筛选截图缺少适用修订编号。';
  let calls = 0;
  const run = async ({ assistantId, input, previewText }) => {
    calls++;
    if (assistantId === 'inspection-rectify-review') {
      assert.ok(input.facts.evidence[0].description.includes('筛选截图'));
      assert.equal(previewText({ answer: original, sourceIds: [input.facts.finding.id] }), original);
      assert.equal(previewText({ answer: original, sourceIds: ['陌生记录'] }), undefined);
      return { value: { answer: '按照现场补充更新了复验事项。', sourceIds: [input.facts.finding.id], changes: { verification: '复核夜间班次截图中的修订编号。' } } };
    }
    assert.equal(assistantId, 'inspection-rectification');
    assert.equal(input.finding.status, '待处理');
    assert.equal(input.inspection.id, inspectionId);
    assert.deepEqual(input.affected.map(item => item.id), ['TASK-032']);
    assert.deepEqual(input.evidence.map(item => item.description), [original]);
    return { value: { title: '补齐验收清单中的修订编号', requirements: '在历史筛选截图补充适用修订编号。',
      verification: '打开验收清单逐项核对截图编号与适用修订一致。' },
    runtime: { framework: 'CoreMind', model: 'deepseek-flash', sessionId: 'inspection-fixture' } };
  };
  const running = await start(':memory:', { seed, inspectionRectificationRuntimeOptions: { run } });
  try {
    const manager = running.client(), member = running.client();
    await login(manager, 'manager'); await login(member, 'member');
    const get = async (client, id) => (await client(`/records/${id}`)).body.record;
    const act = async (client, id, action, input) => {
      const record = await get(client, id);
      return client(`/records/${id}/actions/${action}`, { version: record.version, requestId: `inspection-${id}-${action}`, input });
    };
    const findingResult = await act(manager, inspectionId, 'inspection.finish', { finding: '验收截图缺少适用修订编号', affectedId: 'TASK-032', evidence: original });
    assert.equal(findingResult.status, 200, JSON.stringify(findingResult.body));
    const findingId = findingResult.body.details.findingId;
    const firstFinding = await get(manager, findingId);
    const previousState = running.app.store.records().find(record => record.type === 'StateRecord'
      && record.data.stateOf === findingId && record.data.stateDimension === '业务办理' && !record.data.effectiveTo);
    assert.ok(previousState);
    const [sourceId] = firstFinding.data.supportedBy;
    assert.ok((await manager('/state')).body.inspectionRectificationFindingIds.includes(findingId));
    assert.ok(!(await manager('/state')).body.inspectionRectificationFindingIds.includes(manualId));
    const request = { capabilityId: 'inspection.rectify', contextId: findingId, message: '拟订整改与复验' };
    assert.equal((await member('/assistant/chat', request)).status, 403);
    const taskCount = running.app.store.records().filter(record => record.type === 'Task').length;
    const result = await manager('/assistant/chat', request);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(calls, 1);
    const { id: threadId, messages } = result.body.thread;
    const { inspectionRectification, proposal, references, runtime } = messages.at(-1);
    assert.equal(runtime.sessionId, 'inspection-fixture');
    assert.ok(references.some(item => item.id === sourceId));
    assert.deepEqual(inspectionRectification.projects.map(item => item.id), ['PRJ-A']);
    assert.equal(running.app.store.records().filter(record => record.type === 'Task').length, taskCount);
    const followUp = { projectId: 'PRJ-A', ownerId: 'PERSON-CHEN', plannedEnd: '2026-11-30', title: '核对验收清单截图编号',
      requirements: '补齐历史筛选截图的适用修订编号。', verification: '复查全部受影响截图，编号与所选修订一致。' };
    const question = '现场补充：仅夜间班次出现问题，只调整复验。';
    const changed = await manager('/assistant/chat', { ...request, threadId, reviewOf: messages.at(-1).id, previousMessageId: messages.at(-1).id,
      message: question, reviewFields: { recommendation: followUp, assignment: followUp } });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const updated = changed.body.thread.messages.at(-1);
    assert.equal(updated.inspectionRectification.recommendation.requirements, followUp.requirements);
    assert.deepEqual(updated.inspectionRectification.supplements, [question]);
    assert.equal(updated.inspectionRectification.assignment.ownerId, followUp.ownerId);
    assert.equal((await manager('/assistant/proposals/' + proposal.id + '/confirm', { threadId, followUp })).status, 409);
    followUp.verification = updated.inspectionRectification.recommendation.verification;
    const confirmPath = `/assistant/proposals/${updated.proposal.id}/confirm`;
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, projectId: 'PRJ-B' } })).status, 403);
    assert.equal((await manager(confirmPath, { threadId, followUp: { ...followUp, verification: '' } })).status, 400);
    assert.deepEqual(await get(manager, findingId), firstFinding);
    const saved = await manager(confirmPath, { threadId, followUp });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const [taskId] = saved.body.recordIds;
    assert.deepEqual((await manager(confirmPath, { threadId, followUp })).body.recordIds, [taskId]);
    const processing = await get(manager, findingId);
    assert.equal(processing.version, firstFinding.version + 1);
    assert.deepEqual(processing.data.resolvedBy, [taskId]);
    assert.equal((await get(manager, processing.data.currentStatus)).data.nameZh, '处理中');
    const states = running.app.store.records().filter(record => record.type === 'StateRecord' && record.data.stateOf === findingId);
    const currentState = states.find(record => record.data.stateValue === processing.data.currentStatus && !record.data.effectiveTo);
    assert.ok(currentState?.data.effectiveFrom);
    const closedState = states.find(record => record.id === previousState.id);
    assert.equal(closedState.data.effectiveTo, currentState.data.effectiveFrom);
    assert.equal(closedState.version, previousState.version + 1);
    const managerState = (await manager('/state')).body;
    assert.ok(!managerState.inspectionRectificationFindingIds.includes(findingId));
    assert.ok(managerState.inspectionRectificationHistoryIds.includes(findingId));
    assert.equal((await manager('/assistant')).body.threads.find(thread => thread.id === threadId).messages.find(message => message.inspectionRectification).inspectionRectification.finding.status, '处理中');
    const task = await get(member, taskId);
    assert.deepEqual(task.data.aboutEntity, [findingId]);
    assert.deepEqual(task.data.supportedBy, [sourceId]);
    assert.equal(task.data.ownedBy, followUp.ownerId);
    assert.equal(task.data.taskInProject, followUp.projectId);
    assert.equal(task.data.plannedEnd, followUp.plannedEnd);
    assert.equal(task.data.description, `整改要求\n${followUp.requirements}\n\n复验事项\n${followUp.verification}`);
    assert.equal((await member('/state')).body.notifications.find(item => item.id === taskId).actionId, 'task.start');
    const closeAction = async id => (await manager(`/records/${id}/actions`)).body.actions.find(item => item.id === 'issue.close');
    assert.equal((await closeAction(findingId)).enabled, false);
    assert.equal((await act(manager, findingId, 'issue.close', { evidence: '尝试提前关闭。' })).status, 403);
    assert.equal((await act(member, taskId, 'task.start', {})).status, 200);
    const proof = '整改已补齐三张截图的适用修订，复验逐图比对后均一致。';
    assert.equal((await act(member, taskId, 'task.complete', { evidence: proof })).status, 200);
    assert.equal((await closeAction(findingId)).enabled, false);
    assert.equal((await act(manager, taskId, 'task.accept', { reason: '已逐项核对整改与复验记录。' })).status, 200);
    assert.equal((await closeAction(findingId)).enabled, true);
    assert.equal((await manager('/state')).body.notifications.find(item => item.id === findingId).actionId, 'issue.close');
    assert.equal((await act(manager, findingId, 'issue.close', { evidence: '复核截图和编号均与实际修订一致，确认关闭。' })).status, 200);
    const final = await get(manager, findingId);
    assert.equal((await get(manager, final.data.currentStatus)).data.nameZh, '已关闭');
    const [originId, closureId] = final.data.supportedBy;
    assert.equal(originId, sourceId);
    assert.equal((await get(manager, closureId)).data.description, '复核截图和编号均与实际修订一致，确认关闭。');
    const [proofId] = (await get(manager, taskId)).data.produces;
    assert.equal((await get(manager, proofId)).data.description, proof);
    for (let index = 0; index < 31; index++) running.app.store.saveThread('manager', {
      id: `other-workflow-${index}`, capabilityId: 'version.check', contextId: 'VER-012', updatedAt: '2099-01-01T00:00:00Z', messages: [],
    });
    assert.ok(!(await manager('/assistant')).body.threads.some(thread => thread.id === threadId));
    assert.ok((await manager('/state')).body.inspectionRectificationHistoryIds.includes(findingId));
    const historyPath = `/assistant?capabilityId=inspection.rectify&contextId=${encodeURIComponent(findingId)}`;
    const history = (await manager(historyPath)).body.threads;
    assert.deepEqual(history.map(thread => thread.id), [threadId]);
    assert.equal(history[0].messages.find(message => message.inspectionRectification).inspectionRectification.finding.status, '已关闭');
    assert.deepEqual(proposalOf({ body: { thread: history[0] } }).recordIds, [taskId]);
    assert.deepEqual((await member(historyPath)).body.threads, []);
    assert.equal((await closeAction(manualId)).enabled, true);
    assert.equal((await act(manager, manualId, 'issue.close', { evidence: '复核原整改任务已经完成。' })).status, 200);
    assert.equal(running.app.store.records().filter(record => record.type === 'Task').length, taskCount + 1);
  } finally { await running.app.close(); }
});

test('首屏外的指定对话沿用账号、助手、单据类型和上下文筛选，重新核对引用权限', async t => {
  const { app, client } = await start();
  t.after(() => app.close());
  const manager = client(), viewer = client();
  await login(manager, 'manager');
  await login(viewer, 'viewer');
  const quote = (await manager('/state')).body.records.find(item => item.type === 'Quote' && !item.deleted && !item.archived);
  const thread = { id: randomUUID(), title: '旧报价依据', capabilityId: 'contract.quote-diff', contextId: quote.id,
    updatedAt: '2026-10-01T00:00:00Z', messages: [{ id: randomUUID(), role: 'assistant', content: '原报价', references: [{ id: quote.id }] }] };
  app.store.saveThread('manager', thread);
  for (let i = 0; i < 30; i++) app.store.saveThread('manager', {
    ...thread, id: randomUUID(), updatedAt: '2026-11-01T00:00:00Z', messages: [],
  });
  const read = async (user, filters) => {
    const result = await user('/assistant?' + new URLSearchParams({ capabilityId: thread.capabilityId, includeId: thread.id, ...filters }));
    assert.equal(result.status, 200);
    return result.body.threads.find(row => row.id === thread.id);
  };
  assert.equal((await read(manager, {})).messages[0].content, '原报价');
  assert.equal((await read(manager, { contextType: 'Quote' })).id, thread.id);
  assert.equal(await read(manager, { contextType: 'Contract' }), undefined);
  assert.equal(await read(manager, { contextId: '' }), undefined);
  assert.equal(await read(manager, { capabilityId: 'knowledge.search' }), undefined);
  assert.equal(await read(viewer, {}), undefined);
  app.store.save([{ ...quote, data: { ...quote.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }]);
  assert.equal(await read(manager, { contextType: 'Quote' }), undefined);
  assert.doesNotMatch(JSON.stringify(await read(manager, {})), /原报价|旧报价依据/u);
});

test('助手拒绝只读角色写入、跨账号提案和跨范围项目，变更或删除上下文使提案失效', async () => {
  const running = await start();
  try {
    const manager = running.client(), viewer = running.client(), admin = running.client();
    await login(manager, 'manager'); await login(viewer, 'viewer'); await login(admin, 'admin');
    const capabilityList = (await viewer('/assistant')).body.capabilities;
    assert.deepEqual(capabilityList.map(item => item.id), ['version.check', 'requirement.impact', 'ops.brief', 'application.deadlines', 'cost.period', 'contract.quote-diff', 'knowledge.search', 'delivery.check']);
    assert.ok(capabilityList.every(item => item.readOnly));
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
