import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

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
  const unresolvedOrigin = app.store.analysisOrigin(saved[1].target.slice('/api/records/'.length));
  unresolvedOrigin.assessment.evidence[0].sourceId = 'knowledge-' + randomUUID();
  app.store.saveAnalysisOrigin(saved[1].target.slice('/api/records/'.length), unresolvedOrigin);
  assert.equal((await manager(saved[1].originPath)).data.origin.assessment, null);

  const updated = await admin('/api/records/' + source.id, 'PUT', { version: source.version, changes: { ownedBy: 'PERSON-ADMIN' } });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal((await manager('/api/requirement-analysis/' + manuallyRevised.id)).status, 404);
  for (const { originPath, thread } of saved) {
    assert.equal((await manager(originPath)).data.origin.assessment, null);
    assert.equal((await manager('/api/requirement-analysis/' + thread.id)).status, 404);
    assert.equal((await manager(confirmUrl, 'POST', { threadId: thread.id, itemId: 'export-daily', updatedAt: thread.updatedAt, fields: {} })).status, 403);
  }
});
