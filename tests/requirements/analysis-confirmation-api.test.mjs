import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';
import { createSkillCenter } from '../../server/skills/skill-center.mjs';

const fixturePassword = randomBytes(18).toString('base64url');
const rawFile = Buffer.from('5 人时，400 元/人时', 'utf8');

function seedThread(store, username) {
  const id = randomUUID();
  const materialId = randomUUID();
  const thread = {
    id, kind: 'requirement-analysis', title: '导出数据分析', updatedAt: '2026-11-18T08:00:00.000Z',
    messages: [
      { id: randomUUID(), role: 'user', content: '客户希望每天自动导出数据' },
      { id: randomUUID(), role: 'assistant', content: '待确认导出格式和验收口径' },
    ],
    materials: [
      { id: materialId, name: '当前测算.txt', excerpts: [{ id: 'quote-1', location: '第 1 行', text: rawFile.toString('utf8') }] },
      { id: randomUUID(), name: '早期需求资料.pdf', excerpts: [{ id: 'quote-2', location: '第 3 页', text: '导出文件可在常用表格应用打开' }] },
    ],
    analysis: {
      summary: '初步范围',
      requirements: [{
        id: 'export-daily', title: '定时导出', description: '每天生成导出文件', scope: '导出当日记录',
        acceptanceCriteria: '生成正确的 CSV', hours: '5 人时', cost: '2000 元',
        evidence: [{
          sourceId: 'quote-1', sourceName: '当前测算.txt', locator: '第 1 行',
          quote: rawFile.toString('utf8'), fields: ['hours', 'cost'],
        }],
      }],
    },
  };
  store.saveThread(username, thread);
  store.saveAnalysisMaterial(id, materialId, rawFile);
  return thread;
}

async function login(base, username) {
  const session = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: fixturePassword }),
  });
  assert.equal(session.status, 200);
  await session.json();
  const cookie = session.headers.get('set-cookie').split(';')[0];
  return async (path, method = 'GET', body) => {
    const response = await fetch(base + path, {
      method, headers: { Cookie: cookie, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const json = response.headers.get('content-type').includes('application/json');
    return { status: response.status, data: json ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
}

test('有适用技能但零收藏时，员工确认需求和送审，经理审批，重试不重复写入', async t => {
  const skill = { id: 75, namespace: 'delivery', slug: 'acceptance', displayName: '需求验收条件核对',
    status: 'ACTIVE', hidden: false, publishedVersion: { id: 81, version: '1.0.0', status: 'PUBLISHED' } };
  let reads = 0;
  const market = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.endsWith('/file')) {
      reads++;
      return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('核对验收条件。');
    }
    const data = pathname === '/api/web/skills' ? { items: [skill], total: 1 } : skill;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
  });
  await new Promise(resolve => market.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => market.close(resolve)));
  const skillHub = { url: 'http://127.0.0.1:' + market.address().port, namespace: skill.namespace, readToken: 'fixture-read' };
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword,
    skillHub, memoryBackend: null, weknoraClient: null });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const [member, manager] = await Promise.all(['member', 'manager'].map(username => login(base, username)));
  for (const actor of [member, manager]) {
    const catalog = (await actor('/api/skill-center?assistant=analysis')).data;
    assert.equal(catalog.hasFavorites, false);
    assert.deepEqual(catalog.skills.map(item => [item.id, item.version, item.starred]), [[75, '1.0.0', false]]);
    assert.deepEqual((await actor('/api/skill-center/selection?assistant=analysis')).data.skills, []);
  }

  // 在同一隔离库运行需求分析服务，模型只提供有客户原话支持的评估，确认与审批走业务接口。
  const center = createSkillCenter(app.store, skillHub, {});
  const workspace = createAnalysisWorkspace(app.store, { retrieve: () => ({ knowledge: [] }) }, undefined, undefined, center.selectForTurn);
  const message = '每天导出当日记录，CSV 行数应与查询结果一致。';
  const acceptanceCriteria = 'CSV 行数应与查询结果一致';
  const thread = await workspace.chat((await member('/api/state')).data.user, { message }, {
    run: async ({ input, skills }) => {
      assert.deepEqual(skills, []);
      assert.equal(input.sources[0].text, message);
      return { value: { reply: '请核对导出验收条件。', analysis: { requirements: [{
        title: '每日导出记录', acceptanceCriteria,
        evidence: [{ sourceId: input.sources[0].id, quote: acceptanceCriteria, fields: ['acceptanceCriteria'] }],
      }] } } };
    },
  });
  const requirements = () => app.store.records().filter(item => item.type === 'Requirement' && item.data.nameZh === '每日导出记录');
  assert.equal(requirements().length, 0);
  const confirm = () => member('/api/requirement-analysis/confirm', 'POST', {
    threadId: thread.id, itemId: thread.analysis.requirements[0].id, updatedAt: thread.updatedAt, fields: {},
  });
  const created = await confirm();
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { recordId } = created.data;
  assert.equal((await confirm()).data.recordId, recordId);
  assert.deepEqual(requirements().map(item => item.id), [recordId]);
  const record = async id => (await member('/api/records/' + id)).data.record;
  const status = async item => (await record(item.data.currentStatus)).data.nameZh;
  const draft = await record(recordId);
  assert.equal(await status(draft), '草稿');
  assert.equal(draft.data.acceptanceCriteria, acceptanceCriteria);
  const action = (actor, item, name, input, requestId = randomUUID()) => actor(
    '/api/records/' + item.id + '/actions/requirement.' + name, 'POST', { requestId, version: item.version, input });
  const revision = await action(member, draft, 'revise', { acceptanceCriteria, versionId: 'VER-012', evidence: message });
  assert.equal(revision.status, 200, JSON.stringify(revision.data));
  assert.equal((await action(member, revision.data.record, 'submit', { evidence: '已核对原需求' })).status, 200);
  const pending = await record(revision.data.details.revisionId);
  assert.equal(await status(pending), '待评审');
  assert.equal((await record(pending.data.supportedBy[0])).data.description, message);
  const opinion = { reason: '导出结果可按原始查询逐行验收' };
  assert.equal((await action(member, pending, 'approve', opinion)).status, 403);
  assert.equal((await record(pending.id)).version, pending.version);
  const requestId = randomUUID();
  const approve = () => action(manager, pending, 'approve', opinion, requestId);
  const approved = await approve();
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal((await approve()).data.replayed, true);
  assert.equal(await status(await record(recordId)), '已批准');
  const saved = await record(pending.id);
  assert.equal(await status(saved), '已批准');
  assert.equal(saved.frozen, true);
  assert.equal(saved.data.acceptanceCriteria, acceptanceCriteria);
  assert.ok(pending.data.supportedBy.every(id => saved.data.supportedBy.includes(id)));
  const origin = (await manager('/api/records/' + recordId + '/analysis-origin')).data.origin;
  assert.equal(origin.customerText, message);
  assert.equal(origin.assessment.evidence[0].quote, acceptanceCriteria);
  const decisions = app.store.records().filter(item => item.type === 'Decision' && item.data.decisionAbout.includes(saved.id));
  assert.deepEqual(decisions.map(item => [item.data.ownedBy, item.data.decisionReason]), [['PERSON-MANAGER', opinion.reason]]);
  const history = (await member('/api/requirement-analysis/' + thread.id)).data.thread;
  assert.deepEqual(history.reuse.skills, []);
  assert.equal(history.messages.at(-1).skillLoads, undefined);
  assert.equal(reads, 0);
});

test('重开需求分析历史详情可回看本人评价和原因，改评及撤回后按最新结果显示', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword, memoryBackend: null, weknoraClient: null });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const [manager, viewer] = await Promise.all(['manager', 'viewer'].map(username => login(base, username)));
  const thread = seedThread(app.store, 'manager');
  const path = '/api/requirement-analysis/' + thread.id;
  const { id } = (await manager(path)).data.thread.messages[1].replyMeta;
  for (const [rating, reason] of [['down', '缺少验收口径'], ['up', ''], [null, '']]) {
    const saved = await manager('/api/assistant/reply-feedback', 'PUT', { id, rating, reason });
    assert.deepEqual(saved, { status: 200, data: { rating, reason } });
    const meta = (await manager(path)).data.thread.messages[1].replyMeta;
    assert.deepEqual([meta.id, meta.rating, meta.reason], [id, rating, reason]);
    if (reason) assert.equal((await viewer(path)).status, 404);
  }
});

test('HTTP确认需求、重试、回看依据和原对话，并保护权限与版本', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const [manager, viewer, admin] = await Promise.all(['manager', 'viewer', 'admin'].map(username => login(base, username)));
  const thread = seedThread(app.store, 'manager');
  const viewerThread = seedThread(app.store, 'viewer');
  const beforeConfirmation = (await manager('/api/requirement-analysis/' + thread.id)).data.thread;
  const original = beforeConfirmation.materials[0].downloadUrl;
  assert.deepEqual(await manager(original), { status: 200, data: rawFile });
  assert.equal((await viewer(original)).status, 404);
  assert.equal((await admin(original)).status, 404);
  assert.equal((await manager(original.replace(thread.id, viewerThread.id))).status, 404);
  assert.equal(Object.hasOwn(beforeConfirmation.materials[1], 'downloadUrl'), false);
  const fields = { title: '自动导出每日数据', scope: '每日导出新增记录', hours: '6 人时', estimateBasis: '另计 1 人时完成定时任务验证' };
  const input = { threadId: thread.id, itemId: 'export-daily', updatedAt: thread.updatedAt, fields };
  const confirmUrl = '/api/requirement-analysis/confirm';

  assert.equal((await viewer(confirmUrl, 'POST', { ...input, threadId: viewerThread.id })).status, 403);
  const created = await manager(confirmUrl, 'POST', input);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const recordId = created.data.recordId;
  const recordUrl = `/api/records/${recordId}`;
  const savedThread = created.data.thread;
  assert.equal(savedThread.savedItems[input.itemId].recordId, recordId);
  assert.equal(savedThread.analysis.requirements[0].id, input.itemId);
  assert.equal(savedThread.analysis.requirements[0].hours, fields.hours);

  const retry = await manager(confirmUrl, 'POST', input);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.recordId, recordId);
  const record = (await manager(recordUrl)).data.record;
  assert.equal(record.type, 'Requirement');
  assert.equal(record.data.nameZh, fields.title);
  assert.match(record.data.description, /每日导出新增记录/);
  assert.equal(record.data.acceptanceCriteria, '生成正确的 CSV');

  const origin = (await manager(recordUrl + '/analysis-origin')).data.origin;
  assert.equal(origin.customerText, '客户希望每天自动导出数据');
  assert.equal(origin.threadId, thread.id);
  assert.equal(origin.assessment.hours, fields.hours);
  assert.equal(origin.assessment.estimateBasis, fields.estimateBasis);
  assert.deepEqual(origin.assessment.evidence[0].fields, ['cost']);
  assert.equal(origin.assessment.evidence[0].quote, rawFile.toString('utf8'));
  assert.equal(origin.materials[1].excerpts[0].location, '第 3 页');
  assert.equal(Object.hasOwn(origin.materials[1], 'downloadUrl'), false);
  const download = await manager(origin.materials[0].downloadUrl);
  assert.equal(download.status, 200);
  assert.deepEqual(download.data, rawFile);
  assert.equal((await manager(recordUrl + '/files')).data.files.length, 1);

  const returnUrl = `/api/requirement-analysis/${thread.id}`;
  assert.equal((await manager(returnUrl)).data.thread.messages[0].content, origin.customerText);
  assert.equal((await viewer(returnUrl)).status, 404);
  assert.equal(Object.hasOwn((await viewer(recordUrl + '/analysis-origin')).data.origin, 'threadId'), false);

  const edited = await manager(confirmUrl, 'POST', {
    ...input, updatedAt: savedThread.updatedAt, fields: { title: '按日自动导出记录' },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.recordId, recordId);
  assert.equal((await manager(recordUrl + '/files')).data.files.length, 1);
  const latest = (await manager(recordUrl)).data.record;
  assert.equal(latest.data.nameZh, '按日自动导出记录');
  assert.equal(latest.version, record.version + 1);
  const editedOrigin = (await manager(recordUrl + '/analysis-origin')).data.origin;
  assert.ok(editedOrigin.assessment.editedFields.includes('hours'));
  assert.equal(editedOrigin.assessment.estimateBasis, fields.estimateBasis);

  const manual = await admin(recordUrl, 'PUT', {
    version: latest.version,
    data: { ...latest.data, nameZh: '需求详情二次修改', securityLevel: 'restricted' },
  });
  assert.equal(manual.status, 200, JSON.stringify(manual.data));
  assert.equal((await viewer(recordUrl + '/analysis-origin')).status, 404);
  assert.equal((await viewer(origin.materials[0].downloadUrl)).status, 404);
  const conflict = await manager(confirmUrl, 'POST', {
    ...input, updatedAt: edited.data.thread.updatedAt, fields: { title: '分析中的旧草稿' },
  });
  assert.equal(conflict.status, 409);
  assert.equal((await manager(recordUrl)).data.record.data.nameZh, '需求详情二次修改');

  const extraId = randomUUID();
  const extra = { id: extraId, name: '尚未采纳的聊天附件.txt', excerpts: [] };
  const oldThread = app.store.thread('manager', thread.id);
  app.store.saveThread('manager', { ...oldThread, materials: [...oldThread.materials, extra] });
  app.store.saveAnalysisMaterial(thread.id, extraId, Buffer.from('未采纳的后续材料', 'utf8'));
  const extraUrl = returnUrl + '/materials/' + extraId;
  assert.equal((await manager(extraUrl)).status, 200);
  const remove = '/api/assistant/history/' + thread.id;
  assert.equal((await admin(remove, 'DELETE')).status, 404);
  assert.equal((await manager(remove, 'DELETE')).status, 200);
  assert.equal((await manager(returnUrl)).status, 404);
  assert.equal((await manager(original)).status, 404);
  assert.equal((await manager(extraUrl)).status, 404);
  assert.equal((await manager(confirmUrl, 'POST', input)).status, 404);
  const retained = (await manager(recordUrl + '/analysis-origin')).data.origin;
  assert.equal(Object.hasOwn(retained, 'threadId'), false);
  assert.equal(retained.confirmedBy, '研发经理');
  assert.equal(retained.confirmedAt, editedOrigin.confirmedAt);
  assert.equal(retained.assessment.evidence[0].quote, rawFile.toString('utf8'));
  assert.equal(retained.materials.some(item => item.id === extraId), false);
  assert.equal((await manager(retained.materials[0].downloadUrl)).status, 200);
});

test('客户反馈能带原件确认新需求，多条反馈也能幂等归入已有需求并保持读取范围', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const admin = await login(base, 'admin'), viewer = await login(base, 'viewer');
  const original = app.store.records().find(row => row.type === 'Feedback');
  const secondId = 'FB-CASE-TWO';
  app.store.save([{ ...original, id: secondId, data: { ...original.data, entityId: secondId, nameZh: '第二次反馈', description: '按月份导出检索结果' } }]);
  const feedbackIds = [original.id, secondId];
  const upload = await admin('/api/files', 'POST', { recordId: secondId, name: '客户原件.txt', mediaType: 'text/plain', content: rawFile.toString('base64') });
  assert.equal(upload.status, 201);
  const endpoint = '/api/feedback-analysis';
  assert.equal((await viewer(endpoint, 'POST', { feedbackIds })).status, 403);
  const start = await admin(endpoint, 'POST', { feedbackIds });
  assert.equal(start.status, 201);
  const thread = app.store.thread('admin', start.data.threadId);
  assert.deepEqual(thread.feedbackIds, feedbackIds);
  assert.equal(thread.messages[1].feedbackId, secondId);
  assert.equal(thread.materials[0].excerpts[0].text, rawFile.toString('utf8'));
  const model = seedThread(app.store, 'admin').analysis;
  app.store.saveThread('admin', { ...thread, analysis: model });
  const input = { threadId: thread.id, itemId: model.requirements[0].id, updatedAt: thread.updatedAt, fields: {} };
  const created = await admin('/api/requirement-analysis/confirm', 'POST', input);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const requirementId = created.data.recordId;
  const repeated = await admin('/api/requirement-analysis/confirm', 'POST', input);
  assert.equal(repeated.data.recordId, requirementId);
  const requirementUrl = '/api/records/' + requirementId;
  const snapshot = app.store.analysisOrigin(requirementId);
  assert.deepEqual(snapshot.feedbackIds, feedbackIds);
  const origin = await admin(requirementUrl + '/analysis-origin');
  assert.ok(origin.data.origin.customerText.includes(original.data.nameZh) && origin.data.origin.customerText.includes('按月份导出检索结果'));
  assert.equal(origin.data.origin.materials[0].downloadUrl, '/api/files/' + upload.data.file.id);
  const publicOrigin = await viewer(requirementUrl + '/analysis-origin');
  assert.equal(publicOrigin.status, 200);
  assert.ok(publicOrigin.data.origin.customerText.includes('按月份导出检索结果'));
  assert.equal(publicOrigin.data.origin.materials[0].excerpts[0].text, rawFile.toString('utf8'));
  for (let i = 0; i < 2; i++) assert.equal((await admin(endpoint, 'POST', { feedbackIds, requirementId: 'REQ-017' })).status, 200);
  for (const id of feedbackIds) {
    const feedback = (await admin('/api/records/' + id)).data.record;
    assert.deepEqual(feedback.data.convertedToRequirement, [requirementId, 'REQ-017']);
  }
  const requirement = (await admin(requirementUrl)).data.record;
  const edit = await admin(requirementUrl, 'PUT', {
    version: requirement.version, data: { ...requirement.data, nameZh: '核对后的需求标题', aboutEntity: [] },
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.deepEqual(edit.data.record.data.aboutEntity, feedbackIds);
  assert.equal((await viewer(requirementUrl + '/analysis-origin')).status, 200);
  const feedbackUrl = '/api/records/' + secondId;
  const feedback = (await admin(feedbackUrl)).data.record;
  const privateFeedback = await admin(feedbackUrl, 'PUT', {
    version: feedback.version,
    data: { ...feedback.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN', convertedToRequirement: [] },
  });
  assert.equal(privateFeedback.status, 200, JSON.stringify(privateFeedback.data));
  assert.ok(privateFeedback.data.record.data.convertedToRequirement.includes(requirementId));
  assert.equal((await viewer(requirementUrl + '/analysis-origin')).status, 404);
  assert.equal((await viewer(origin.data.origin.materials[0].downloadUrl)).status, 404);
  assert.equal((await admin(requirementUrl + '/analysis-origin')).status, 200);

  // 模拟历史数据已通过普通编辑丢失双向字段，冻结的分析确认仍能保全读取边界。
  const detachedRequirement = app.store.records().find(row => row.id === requirementId);
  const detachedFeedback = app.store.records().find(row => row.id === secondId);
  app.store.save([
    { ...detachedRequirement, data: { ...detachedRequirement.data, aboutEntity: [] } },
    { ...detachedFeedback, data: { ...detachedFeedback.data, convertedToRequirement: [] } },
  ]);
  const { feedbackIds: _savedFeedbackIds, ...legacySnapshot } = snapshot;
  app.store.saveAnalysisOrigin(requirementId, legacySnapshot);
  assert.equal((await viewer(requirementUrl)).status, 404);
  assert.equal((await viewer(requirementUrl + '/analysis-origin')).status, 404);
  assert.equal((await admin(requirementUrl + '/analysis-origin')).data.origin.materials[0].excerpts[0].text, rawFile.toString('utf8'));
});


test('核对多条已发布需求及其来源只读一次业务记录，再次请求按最新权限判断', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const admin = await login(base, 'admin');
  const rows = app.store.records().filter(record => record.type === 'Requirement' && !record.archived && !record.deleted).slice(0, 2);
  assert.equal(rows.length, 2);
  const add = app.store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)');
  for (const { id } of rows) {
    add.run(randomUUID(), 'admin', 'review', id, 'published', 1, '2026-11-18T08:00:00.000Z', JSON.stringify({ recordId: id }));
  }
  const reads = t.mock.method(app.store, 'records');
  const published = async () => {
    const result = await admin('/api/requirement-analysis/learning?threadId=review');
    assert.equal(result.status, 200);
    return result.data.published.map(entry => entry.recordId).sort();
  };
  assert.deepEqual(await published(), rows.map(row => row.id).sort());
  assert.equal(reads.mock.callCount(), 1);
  app.store.save([{ ...rows[0], archived: true }]);
  reads.mock.resetCalls();
  assert.deepEqual(await published(), [rows[1].id]);
  assert.equal(reads.mock.callCount(), 1);
});

test('同时打开学习草稿和发布版本共用业务记录，多个来源按当前账号核验', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const admin = await login('http://127.0.0.1:' + app.server.address().port, 'admin');
  const [source, dependency] = app.store.records().filter(row => row.type === 'Requirement' && !row.archived && !row.deleted);
  for (const status of ['published', 'draft']) {
    const id = randomUUID();
    app.store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)')
      .run(id, 'admin', 'learning-page', source.id, status, 1, '2026-11-18T08:00:00.000Z',
        JSON.stringify({ id, recordId: source.id, knowledgeDependencies: [dependency.id] }));
  }
  const reads = t.mock.method(app.store, 'records');
  const accounts = t.mock.method(app.store, 'accounts');
  const get = () => admin('/api/requirement-analysis/learning?threadId=learning-page');
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.data.published.length, 1);
  assert.equal(response.data.draft.recordId, source.id);
  assert.deepEqual([reads.mock.callCount(), accounts.mock.callCount()], [1, 0]);
  app.store.save([{ ...dependency, archived: true }]);
  assert.deepEqual((await get()).data, { published: [], draft: null });
});

test('分析引文沿用知识所属需求的实时授权，兼容原有知识标识', async t => {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: fixturePassword });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const [manager, member, admin] = await Promise.all(['manager', 'member', 'admin'].map(username => login(base, username)));
  const known = await admin('/api/records', 'POST', { type: 'Requirement',
    data: { nameZh: '专用导出估算依据', ownedBy: 'PERSON-MANAGER', securityLevel: 'restricted' } });
  assert.equal(known.status, 201, JSON.stringify(known.data));
  const source = known.data.record;
  const libraryId = randomUUID();
  app.store.db.prepare("INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)")
    .run(libraryId, 'manager', 'history', source.id, 'published', 1, '2026-11-18T08:00:00.000Z', JSON.stringify({ recordId: source.id }));

  const confirmUrl = '/api/requirement-analysis/confirm';
  const saved = [];
  for (const legacy of [false, true]) {
    const thread = seedThread(app.store, 'manager');
    const quote = thread.analysis.requirements[0].evidence[0];
    quote.sourceId = 'knowledge-' + libraryId;
    quote.quote = '专用估算依据每次需 3 人时';
    if (!legacy) {
      quote.sourceRecordId = source.id;
      quote.sourceType = 'knowledge';
      thread.knowledgeDependencies = [source.id];
    }
    app.store.saveThread('manager', thread);
    const confirmed = await manager(confirmUrl, 'POST', { threadId: thread.id, itemId: 'export-daily', updatedAt: thread.updatedAt,
      fields: { title: legacy ? '既有导出需求' : '当前导出需求' } });
    assert.equal(confirmed.status, 201, JSON.stringify(confirmed.data));
    const target = '/api/records/' + confirmed.data.recordId;
    const originPath = target + '/analysis-origin';
    if (legacy) {
      const snapshot = app.store.analysisOrigin(confirmed.data.recordId);
      delete snapshot.knowledgeDependencies;
      app.store.saveAnalysisOrigin(confirmed.data.recordId, snapshot);
    }
    assert.equal((await manager(originPath)).data.origin.assessment.evidence[0].quote, quote.quote);
    assert.equal((await member(target)).status, 200);
    const view = (await member(originPath)).data.origin;
    assert.equal(view.assessment, null);
    assert.equal(view.assessmentRestricted, true);
    saved.push({ target, originPath, thread: confirmed.data.thread });
  }

  const manuallyRevised = seedThread(app.store, 'manager');
  manuallyRevised.analysis.requirements[0].evidence[0].sourceId = 'knowledge-' + libraryId;
  app.store.saveThread('manager', manuallyRevised);
  const revised = await manager(confirmUrl, 'POST', {
    threadId: manuallyRevised.id, itemId: 'export-daily', updatedAt: manuallyRevised.updatedAt,
    fields: { title: '人工调整的导出需求', hours: '7 人时', cost: '2500 元', estimateBasis: '独立核对人工和费用口径' },
  });
  assert.equal(revised.status, 201, JSON.stringify(revised.data));
  assert.deepEqual(revised.data.thread.analysis.requirements[0].evidence, []);
  const orphan = seedThread(app.store, 'manager');
  orphan.analysis.requirements[0].evidence[0].sourceId = 'knowledge-' + randomUUID();
  app.store.saveThread('manager', orphan);
  assert.equal((await manager('/api/requirement-analysis/' + orphan.id)).status, 404);
  const readRecords = t.mock.method(app.store, 'records');
  const readMaterials = t.mock.method(app.store, 'availableAnalysisMaterials');
  async function historyIds() {
    readRecords.mock.resetCalls();
    const page = await manager('/api/requirement-analysis');
    assert.equal(page.status, 200);
    assert.equal(readRecords.mock.callCount(), 1, '同一页的来源验权只读取一次业务记录');
    readRecords.mock.resetCalls();
    readMaterials.mock.resetCalls();
    const summary = await manager('/api/requirement-analysis?view=summary');
    assert.equal(summary.status, 200);
    assert.equal(readRecords.mock.callCount(), 1);
    assert.equal(readMaterials.mock.callCount(), 0, '摘要无需读取附件下载状态');
    assert.deepEqual(summary.data, {
      threads: page.data.threads.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
      nextCursor: page.data.nextCursor,
    });
    return page.data.threads.map(thread => thread.id).sort();
  }
  assert.deepEqual(await historyIds(), [...saved.map(row => row.thread.id), manuallyRevised.id].sort());
  const unresolvedOrigin = app.store.analysisOrigin(saved[1].target.slice('/api/records/'.length));
  unresolvedOrigin.assessment.evidence[0].sourceId = 'knowledge-' + randomUUID();
  app.store.saveAnalysisOrigin(saved[1].target.slice('/api/records/'.length), unresolvedOrigin);
  assert.equal((await manager(saved[1].originPath)).data.origin.assessment, null);

  const updated = await admin('/api/records/' + source.id, 'PUT', { version: source.version, changes: { ownedBy: 'PERSON-ADMIN' } });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.deepEqual(await historyIds(), [], '新的请求必须按变更后的权限逐条检查来源');
  assert.equal((await manager('/api/requirement-analysis/' + manuallyRevised.id)).status, 404);
  for (const { originPath, thread } of saved) {
    assert.equal((await manager(originPath)).data.origin.assessment, null);
    assert.equal((await manager('/api/requirement-analysis/' + thread.id)).status, 404);
    assert.equal((await manager(confirmUrl, 'POST', { threadId: thread.id, itemId: 'export-daily', updatedAt: thread.updatedAt, fields: {} })).status, 403);
  }
});
