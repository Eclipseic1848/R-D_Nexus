import { inMemoryTestBackend, memoryTestBackend } from '../fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { readKnowledgeLibrary } from '../../server/knowledge/knowledge-library.ts';
import { answerFromRetrievedPassage } from '../browser/knowledge/knowledge-model.mjs';

test('知识清单批量读取人员和状态名称，归档人员和下次请求的变更不沿用旧值', () => {
  let reads = 0;
  const records = Array.from({ length: 80 }, (_, i) => ({ id: 'item-' + i, type: 'KnowledgeItem',
    data: { nameZh: '验收' + i, ownedBy: 'person', currentStatus: 'ready' } }));
  records.push({ id: 'person', type: 'Person', data: { nameZh: '经办人' } },
    { get id() { reads++; return 'ready'; }, type: 'ControlledConcept', data: { nameZh: '已生效' } });
  const context = { user: { role: 'viewer' }, store: { records: () => records, accounts: () => [] }, canRead: () => true };
  const { items } = readKnowledgeLibrary(context);
  assert.equal(items.length, 80);
  assert.ok(items.every(row => row.ownerName === '经办人' && row.sourceStatus === '已生效'));
  assert.ok(reads < 10, '同一状态不应为每条知识重新遍历记录');
  records.at(-2).archived = true;
  records.at(-1).data.nameZh = '待核对';
  const page = readKnowledgeLibrary(context, new URLSearchParams({ filter: 'reference' }));
  assert.equal(page.items.length, 15);
  assert.ok(page.items.every(row => row.ownerName === '' && row.sourceStatus === '待核对'));
});

async function libraryFixture(t, { memoryBackend = inMemoryTestBackend(), weknoraClient = null } = {}) {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ memoryBackend, weknoraClient, filename: ':memory:', initialPassword: password,
    initialAdmin: { username: 'library.admin', name: '管理员' }, knowledgeRuntimeOptions: { run: answerFromRetrievedPassage } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  function browser() {
    let cookie = '';
    return async (path, body, status = 200, method = 'POST') => {
      const response = await fetch(origin + '/api/' + path, body === undefined ? { headers: { cookie } }
        : { method, headers: { cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = response.headers.get('content-type') === 'application/octet-stream' ? await response.text() : await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      return result;
    };
  }
  const admin = browser();
  await admin('login', { username: 'library.admin', password });
  const beforeSetup = await admin('knowledge-library');
  assert.equal(beforeSetup.canDraft, false);
  assert.equal(beforeSetup.draftSetup, 'configure');
  const { record: center } = await admin('records', { type: 'OrganizationalUnit', data: { nameZh: '研发中心' } }, 201);
  const { record: testDept } = await admin('records', { type: 'OrganizationalUnit', data: { nameZh: '测试部', orgUnitOf: center.id } }, 201);
  const { record: researchDept } = await admin('records', { type: 'OrganizationalUnit', data: { nameZh: '研发部', orgUnitOf: center.id } }, 201);
  const people = new Map();
  async function createAccount(username, role, organization) {
    const { record: person } = await admin('records', { type: 'Person', data: { nameZh: username, belongsToOrg: [organization.id] } }, 201);
    people.set(username, person.id);
    await admin('accounts', { username, name: username, role, personId: person.id, password,
      ...(role === 'manager' && { managementOrgId: organization.id }) }, 201);
    const request = browser();
    await request('login', { username, password });
    return request;
  }
  const author = await createAccount('library.writer', 'member', testDept);
  const reviewer = await createAccount('library.manager', 'manager', testDept);
  return { app, admin, author, reviewer, testDept, researchDept, createAccount, people, password };
}

test('知识草稿首次保存重试按内容核对，原稿变更后保留最新版并重新核对查看权限', async t => {
  const { admin, author, reviewer, testDept, people } = await libraryFixture(t);
  const path = 'knowledge-library';
  const { record: source } = await admin('records', { type: 'Document', data: { nameZh: '起草依据' } }, 201);
  const input = { action: 'save', scope: 'department', organizationId: testDept.id, requestId: 'knowledge-save',
    title: '交付手册', body: '最初内容', sourceId: source.id };
  const { item } = await author(path, input);
  assert.equal((await author(path, { ...input, body: ' 最初内容 ', topic: '' })).item.id, item.id);
  const changed = { ...input, body: '修订内容' };
  const conflict = await author(path, changed, 409);
  assert.deepEqual(conflict.details, { recordId: item.id, version: 1, canResume: true });
  assert.equal((await author(path, { ...input, scope: 'center' }, 409)).details.canResume, false);
  assert.equal((await author(path + '?filter=drafts')).total, 1);
  const { item: updated } = await author(path, { ...changed, id: item.id, version: 1 });
  assert.equal(updated.body, changed.body);
  assert.equal((await author(path, input, 409)).details.version, updated.version);
  await author(path, { action: 'submit', id: item.id, version: updated.version });
  assert.equal((await author(path, input, 409)).details.canResume, false);
  assert.equal((await reviewer(path + '?entry=' + item.id)).item.body, changed.body);
  await admin('records/' + source.id, { version: source.version, data: { ...source.data, securityLevel: 'restricted',
    ownedBy: people.get('library.manager') } }, 200, 'PUT');
  const denied = await author(path, { ...input, sourceId: '' }, 404);
  assert.equal(denied.details, undefined);
  assert.doesNotMatch(JSON.stringify(denied), /最初内容|修订内容/u);
});

test('知识复审只交接给能查看原件的同部门人员，提交时复核当前权限', async t => {
  const { admin, author, reviewer, testDept, people } = await libraryFixture(t);
  const path = 'knowledge-library';
  const { record: source } = await admin('records', { type: 'Document', data: { nameZh: '复审依据',
    ownedBy: people.get('library.manager') } }, 201);
  const { item } = await reviewer(path, { action: 'save', scope: 'department', organizationId: testDept.id,
    title: '巡检记录手册', body: '核对巡检日期。', sourceId: source.id });
  const entry = path + '?entry=' + item.id;
  const submit = (action, version, fields) => reviewer(path, { action, id: item.id, version, ...fields });
  const { item: submitted } = await submit('submit', item.version);
  const { item: published } = await submit('publish', submitted.version);
  const { item: original } = await reviewer(entry);
  const candidate = owner => owner.id === 'library.writer';
  assert.ok(original.review.owners.some(candidate));
  const transfer = { action: 'transferReview', id: item.id, version: published.version,
    reviewVersion: original.review.version, ownerId: 'library.writer' };
  const { record: hidden } = await admin('records/' + source.id, { version: source.version,
    data: { ...source.data, securityLevel: 'restricted' } }, 200, 'PUT');
  await reviewer(path, transfer, 409);
  const { item: blocked } = await reviewer(entry);
  assert.ok(!blocked.review.owners.some(candidate));
  assert.equal(blocked.review.ownerName, original.review.ownerName);
  assert.equal((await author(entry)).item, null);
  await admin('records/' + source.id, { version: hidden.version, data: source.data }, 200, 'PUT');
  const { item: handed } = await reviewer(path, transfer);
  assert.equal(handed.review.ownerName, 'library.writer');
  await reviewer(path, { action: 'giveFeedback', id: item.id, content: '复核巡检时间' });
  const notice = (await author('state')).notifications.find(row => row.id === item.id && row.actionLabel === '复审知识');
  assert.equal(notice?.route, entry);
  const { item: current } = await author(notice.route);
  assert.ok(current.review.canCompleteReview);
  await author(path, { action: 'completeReview', id: item.id, version: current.version,
    reviewVersion: current.review.version, decision: 'continue', reason: '已核对原件', feedbackIds: current.review.feedback.map(row => row.id) });
  assert.equal((await reviewer(entry)).item.review.lastReview.actorName, 'library.writer');
});

test('知识详情等待原件时被退回，审核人不再收到草稿和复审资料', async t => {
  let duringRead;
  const { author, reviewer, testDept } = await libraryFixture(t, { weknoraClient: {
    async upload() { return { id: 'document', status: 'completed' }; },
    async document(id) {
      if (duringRead) await duringRead();
      return { id, status: 'completed' };
    },
  } });
  const path = 'knowledge-library';
  const { item } = await author(path, { action: 'save', scope: 'department', organizationId: testDept.id,
    title: '操作手册', body: '内部流程' });
  await author('files', { recordId: item.id, name: '操作手册.pdf', mediaType: 'application/pdf',
    content: Buffer.from('%PDF-1.4', 'utf8').toString('base64') }, 201);
  const { item: submitted } = await author(path, { action: 'submit', id: item.id, version: item.version });
  const entry = path + '?entry=' + item.id;
  assert.equal((await reviewer(entry)).item.documents[0].status, 'ready');
  duringRead = () => reviewer(path, { action: 'return', id: item.id, version: submitted.version, reason: '修订流程' });
  assert.equal((await reviewer(entry)).item, null);
  duringRead = undefined;
  assert.equal((await author(entry)).item.returned.reason, '修订流程');
});

test('撤回和归档的知识不再查询附件解析状态，原件仍可回查', async t => {
  let uploads = 0, reads = 0;
  const removed = [];
  const { author, reviewer, testDept } = await libraryFixture(t, { weknoraClient: {
    async upload() { uploads++; return { id: 'document', status: 'completed' }; },
    async document(id) { reads++; return { id, status: 'completed' }; },
    async remove(id) { removed.push(id); },
  } });
  const path = 'knowledge-library';
  const { item } = await author(path, { action: 'save', scope: 'department', organizationId: testDept.id, title: '操作手册' });
  const { file } = await author('files', { recordId: item.id, name: '操作手册.pdf', mediaType: 'application/pdf',
    content: Buffer.from('%PDF-1.4', 'utf8').toString('base64') }, 201);
  const entry = path + '?entry=' + item.id;
  assert.equal((await author(entry)).item.documents[0].status, 'ready');
  const { item: submitted } = await author(path, { action: 'submit', id: item.id, version: item.version });
  const { item: published } = await reviewer(path, { action: 'publish', id: item.id, version: submitted.version });
  const before = reads;
  let version = published.version;
  for (const action of ['withdraw', 'archive']) {
    const result = await reviewer(path, { action, id: item.id, version, reason: '流程已调整' });
    version = result.item.version;
    assert.equal((await reviewer(entry)).item.documents, undefined);
    assert.equal(await author('files/' + file.id), '%PDF-1.4');
    assert.equal(reads, before);
    assert.equal(uploads, 1);
    assert.deepEqual(removed, ['document']);
  }
});

test('知识库按部门审批，生效修订与旧版出处可分别查阅', async t => {
  const memoryBackend = memoryTestBackend();
  const { app, admin, author, reviewer, testDept, researchDept, createAccount, people, password } = await libraryFixture(t, { memoryBackend });
  const other = await createAccount('library.other', 'manager', researchDept);
  const viewer = await createAccount('library.viewer', 'viewer', testDept);
  const path = 'knowledge-library';
  assert.equal((await author(path)).canDraft, true);
  const viewerLibrary = await viewer(path);
  assert.equal(viewerLibrary.canDraft, false);
  assert.equal(viewerLibrary.draftSetup, undefined);
  await viewer(path, { action: 'save', scope: 'department', organizationId: testDept.id,
    title: '不允许起草', body: '只读账号不能创建草稿。' }, 403);
  const { item: draft } = await author(path, { action: 'save', scope: 'department', organizationId: testDept.id,
    title: '提测检查清单', body: '提测前校验绿灯。', category: 'manual', topic: '测试管理' });
  assert.equal((await reviewer(path)).items.some(item => item.id === draft.id), false);
  const { item: draftDetail } = await author(path + '?entry=' + draft.id);
  assert.equal(draftDetail.review.canManage, true);
  assert.equal(draftDetail.review.canSetReview, true);
  assert.equal(draftDetail.review.canCompleteReview, false);
  await author(path, { action: 'completeReview', id: draft.id, version: draft.version, reviewVersion: draftDetail.review.version,
    decision: 'continue', reason: '草稿未发布', feedbackIds: [] }, 403);
  const { file: attachment } = await author('files', { recordId: draft.id, name: '测试附件.txt', mediaType: 'text/plain',
    content: Buffer.from('检查规则原件。', 'utf8').toString('base64') }, 201);
  const draftPath = 'records/' + draft.id;
  await author(draftPath, { version: draft.version }, 200, 'DELETE');
  const { records, recycledKnowledgeDrafts } = await author('state');
  const removed = recycledKnowledgeDrafts.find(item => item.id === draft.id);
  assert.equal(removed.canRestore, true);
  assert.equal(removed.data.nameZh, draft.title);
  assert.equal(removed.data.answerText, undefined);
  assert.equal(records.some(item => item.id === draft.id), false);
  assert.equal((await reviewer('state')).recycledKnowledgeDrafts.some(item => item.id === draft.id), false);
  const { record: expired } = await author('records', { type: 'Requirement', data: { nameZh: '已撤回需求', ownedBy: people.get('library.writer') } }, 201);
  await author('records/' + expired.id, { version: expired.version }, 200, 'DELETE');
  const selection = { ids: [draft.id, expired.id], fields: ['deletedAt', 'description', 'currentStatus'], scope: 'recycle' };
  const scoped = await author('export', selection);
  assert.deepEqual(scoped.records.map(record => record.id), [draft.id, expired.id]);
  assert.ok(scoped.records.every(record => typeof record.deletedAt === 'string'
    && record.data.answerText === undefined && record.data.description === undefined));
  assert.deepEqual((await reviewer('export', selection)).records.map(record => record.id), [expired.id]);
  const recycled = await author('export?recycle=1');
  assert.ok(recycled.records.some(item => item.id === expired.id));
  const exportedDraft = recycled.records.find(item => item.id === draft.id);
  assert.equal(exportedDraft?.data.nameZh, draft.title);
  assert.equal(exportedDraft?.data.answerText, undefined);
  assert.equal(recycled.labels.find(item => item.id === exportedDraft?.data.ownedBy)?.data.nameZh, 'library.writer');
  assert.equal((await reviewer('export?recycle=1')).records.some(item => item.id === draft.id), false);
  assert.equal((await author('export')).records.some(item => item.id === draft.id), false);
  await author(draftPath + '/files', undefined, 404);
  await author(draftPath + '/restore', { version: removed.version });
  const restored = (await author(path)).items.find(item => item.id === draft.id);
  assert.equal(restored.body, draft.body);
  assert.equal((await author(draftPath + '/files')).files[0].id, attachment.id);
  const { item: firstSubmission } = await author(path, { action: 'submit', id: draft.id, version: restored.version });
  await reviewer(path, { action: 'return', id: draft.id, version: firstSubmission.version }, 422);
  const { item: returned } = await reviewer(path, { action: 'return', id: draft.id, version: firstSubmission.version, reason: '核对测试术语' });
  assert.equal((await author(path + '?entry=' + draft.id)).item.returned.reason, '核对测试术语');
  const { item: submitted } = await author(path, { action: 'submit', id: draft.id, version: returned.version });
  await other(path, { action: 'publish', id: draft.id, version: submitted.version }, 404);
  const departmentBank = memoryBackend.bank('shared', 'department:' + testDept.id);
  assert.deepEqual(await memoryBackend.recall(departmentBank, '提测前检查什么？', [draft.id]), []);
  const { item: published } = await reviewer(path, { action: 'publish', id: draft.id, version: submitted.version });
  assert.ok((await memoryBackend.recall(departmentBank, '提测前检查什么？', [draft.id]))
    .some(hit => hit.id === published.id && hit.version === String(published.version)));
  assert.equal(published.revision, 1);
  await other('records/' + published.id, undefined, 404);
  assert.equal((await viewer(path + '?filter=current&category=manual&q=测试管理')).items[0].id, published.id);
  const entryPath = path + '?entry=' + published.id;
  const reads = t.mock.method(app.store, 'records');
  const { item: beforeSchedule } = await author(entryPath);
  const detailReads = reads.mock.callCount();
  assert.equal(beforeSchedule.review.canCompleteReview, true);
  const scheduling = { action: 'setReviewDate', id: published.id, version: published.version, reviewVersion: beforeSchedule.review.version };
  const { item: scheduled } = await author(path, { ...scheduling, dueOn: '2099-06-01' });
  assert.deepEqual([detailReads, reads.mock.callCount() - detailReads], [1, 1], '同步详情和复审日期保存各自只读取一次业务记录');
  reads.mock.restore();
  assert.equal(scheduled.review.dueOn, '2099-06-01');
  await reviewer(path, { ...scheduling, dueOn: '2099-06-02' }, 409);
  assert.equal((await reviewer(entryPath)).item.review.dueOn, '2099-06-01');
  const { item: withFeedback } = await viewer(path, { action: 'giveFeedback', id: published.id, content: '请更新检查项', location: '第 2 页' });
  await author(path, { action: 'completeReview', id: published.id, version: published.version, reviewVersion: scheduled.review.version,
    decision: 'revise', reason: '同事反馈到达前的结论', feedbackIds: [] }, 409);
  assert.equal((await viewer(entryPath)).item.review.feedback[0].status, 'open');
  assert.equal(await author(path + '?filter=drafts').then(result => result.items.some(item => item.seriesId === published.seriesId)), false);
  assert.equal(withFeedback.review.feedback[0].location, '第 2 页');
  assert.ok((await author('state')).notifications.some(notice => notice.id === published.id && notice.actionLabel === '复审知识'));

  const { item: current } = await author(entryPath);
  const { item: revision } = await author(path, { action: 'completeReview', id: published.id, version: published.version,
    reviewVersion: current.review.version, feedbackIds: current.review.feedback.map(item => item.id),
    decision: 'revise', reason: '根据反馈更新检查项' });
  assert.equal((await author(path + '?entry=' + published.id)).item.review.lastReview.revisionId, revision.id);
  assert.equal((await reviewer(path + '?entry=' + published.id)).item.review.lastReview.revisionId, undefined);
  assert.equal((await viewer(path + '?entry=' + published.id)).item.review.feedback[0].decision, 'revise');
  const { files: revisedFiles } = await author('records/' + revision.id + '/files');
  assert.equal(revisedFiles[0].sha256, attachment.sha256);
  assert.notEqual(revisedFiles[0].id, attachment.id);
  const { item: withoutOldFile } = await author(path, {
    action: 'removeAttachment', id: revision.id, version: revision.version, fileId: revisedFiles[0].id,
  });
  assert.equal((await author('records/' + revision.id + '/files')).files.length, 0);
  assert.equal((await reviewer('records/' + published.id + '/files')).files[0].id, attachment.id);
  assert.equal((await reviewer(path)).items.find(item => item.id === published.id).active, true);
  const { item: edited } = await author(path, { action: 'save', id: revision.id, version: withoutOldFile.version,
    title: '提测检查清单', body: '提测前校验蓝灯。' });
  const { item: next } = await author(path, { action: 'submit', id: revision.id, version: edited.version });
  const { item: versionTwo } = await reviewer(path, { action: 'publish', id: revision.id, version: next.version });
  const { item: previous } = await author(entryPath);
  assert.equal(previous.review.canCompleteReview, false);
  assert.equal(previous.review.lastReview.revisionId, revision.id);
  const { record: reference } = await admin('records', { type: 'Document', data: { nameZh: '小组讨论原稿' } }, 201);
  const referenceEntry = (await admin(path)).items.find(item => item.id === reference.id);
  assert.equal(referenceEntry.active, false);
  assert.equal(referenceEntry.status, 'existing');
  assert.equal(referenceEntry.sourceStatus, '草稿');
  const { items } = await reviewer(path);
  assert.equal(items.find(item => item.id === published.id).active, false);
  assert.equal(items.find(item => item.id === versionTwo.id).active, true);
  const { thread } = await reviewer('assistant/chat', { capabilityId: 'knowledge.search', message: '提测检查清单' });
  const citations = thread.messages.at(-1).knowledgeCitations;
  assert.equal(citations[0].recordId, versionTwo.id);
  assert.equal(citations[0].revision, 2);
  await reviewer('assistant/chat', { capabilityId: 'knowledge.search', contextId: published.id, message: '提测检查清单' }, 404);
  assert.equal((await reviewer(path + '?entry=' + published.id)).item.body, '提测前校验绿灯。');

  await admin('records', { type: 'PermissionPolicy', data: { entityId: 'POLICY-KNOWLEDGE-READ', nameZh: '指定知识查看' } }, 201);
  const { record: grant } = await admin('records', { type: 'AccessGrant', data: { nameZh: '提测清单跨部门查看',
    assignmentAgent: people.get('library.other'), assignmentScope: versionTwo.id, policyOfGrant: ['POLICY-KNOWLEDGE-READ'] } }, 201);
  const { record: approved } = await admin('records/' + grant.id + '/actions/governance.authorize', {
    version: grant.version, requestId: 'library-grant-read', input: { reason: '需要核对提测清单' },
  });
  const { thread: crossDept } = await other('assistant/chat', { capabilityId: 'knowledge.search', message: '提测检查清单' });
  assert.match(crossDept.messages.at(-1).content, /蓝灯/u);
  await admin('records/' + grant.id + '/actions/governance.revoke', {
    version: approved.version, requestId: 'library-grant-revoke', input: { reason: '共享结束' },
  });
  const { threads } = await other('assistant?capability=knowledge.search');
  const recalled = threads.find(item => item.id === crossDept.id);
  assert.doesNotMatch(JSON.stringify(recalled), /蓝灯|提测检查清单/u);
  await other('records/' + versionTwo.id + '/files', undefined, 404);
  assert.equal((await other(path + '?entry=' + versionTwo.id)).item, null);
  assert.equal((await other(path + '?filter=current&q=' + encodeURIComponent('蓝灯'))).total, 0);
  const { items: summaries, total, pageSize } = await reviewer(path + '?filter=current&q=' + encodeURIComponent('蓝灯'));
  assert.equal(total, 1);
  assert.equal(pageSize, 15);
  assert.equal(summaries[0].id, versionTwo.id);
  assert.equal(summaries[0].body, undefined);
  assert.equal(summaries[0].hit.match, '蓝灯');
  const detail = await reviewer(path + '?entry=' + versionTwo.id);
  assert.equal(detail.item.body, '提测前校验蓝灯。');
  assert.deepEqual(detail.versions, [{ id: published.id, revision: 1 }]);

  const centerDraft = await author(path, { action: 'save', scope: 'center', title: '中心会议纪要', body: '先确认交付目标。' });
  const centerReview = await author(path, { action: 'submit', id: centerDraft.item.id, version: centerDraft.item.version });
  const { item: centerPublished } = await admin(path, { action: 'publish', id: centerReview.item.id, version: centerReview.item.version });
  assert.equal(centerPublished.scope, 'center');
  assert.equal((await other(path)).items.some(item => item.id === centerPublished.id && item.active), true);

  const { item: obsolete } = await author(path, { action: 'revise', id: versionTwo.id, version: versionTwo.version });
  await author('records/' + obsolete.id, { version: obsolete.version }, 200, 'DELETE');
  const { item: replacement } = await author(path, { action: 'revise', id: versionTwo.id, version: versionTwo.version });
  assert.notEqual(replacement.id, obsolete.id);
  const trashed = (await author('state')).recycledKnowledgeDrafts.find(item => item.id === obsolete.id);
  await author('records/' + obsolete.id + '/restore', { version: trashed.version }, 409);

  const account = app.store.accounts().find(item => item.id === 'library.writer');
  app.store.saveAccount({ ...account, role: 'viewer' });
  await author('login', { username: 'library.writer', password });
  assert.equal((await author('state')).recycledKnowledgeDrafts.length, 0);
  assert.equal((await author(path)).items.find(item => item.id === versionTwo.id).canRevise, false);
  await author(path, { action: 'revise', id: versionTwo.id, version: versionTwo.version }, 403);
  const versionInput = { id: versionTwo.id, version: versionTwo.version };
  await other(path, { action: 'withdraw', ...versionInput, reason: '清单失效' }, 404);
  await reviewer(path, { action: 'withdraw', ...versionInput }, 422);
  await reviewer(path, { action: 'archive', ...versionInput, reason: '留存依据' }, 409);
  const { item: withdrawn } = await reviewer(path, { action: 'withdraw', ...versionInput, reason: '清单失效' });
  assert.equal(withdrawn.status, 'withdrawn');
  assert.equal(withdrawn.withdrawal.reason, '清单失效');
  assert.equal(withdrawn.withdrawal.by, 'library.manager');
  assert.ok(Date.parse(withdrawn.withdrawal.at));
  assert.equal((await reviewer(path + '?filter=current')).items.some(item => item.id === published.id), false);
  assert.deepEqual(await memoryBackend.recall(departmentBank, '提测检查清单', [published.id, versionTwo.id]), []);
  const { thread: afterWithdrawal } = await reviewer('assistant/chat', { capabilityId: 'knowledge.search', message: '提测检查清单' });
  assert.ok(!afterWithdrawal.messages.at(-1).knowledgeCitations?.some(item => [published.id, versionTwo.id].includes(item.recordId)));

  const archiveAction = { action: 'archive', id: withdrawn.id, version: withdrawn.version, reason: '留存此前的采纳依据' };
  await viewer(path, archiveAction, 403);
  const { item: archived } = await reviewer(path, archiveAction);
  assert.equal(archived.archive.reason, archiveAction.reason);
  assert.equal(archived.archive.by, 'library.manager');
  assert.ok(Date.parse(archived.archive.at));
  assert.equal(archived.canArchive, false);
  assert.equal(archived.revision, 2);
  assert.equal(archived.active, false);
  const { records: listRecords } = await reviewer('state?compactKnowledge=1');
  const sharedArchive = listRecords.find(item => item.id === archived.id);
  assert.equal(sharedArchive.archived, false);
  assert.equal(sharedArchive.knowledgeLibrary.status, 'withdrawn');
  assert.equal(sharedArchive.knowledgeLibrary.archive.reason, archiveAction.reason);
  const { records: exported } = await reviewer('export');
  assert.deepEqual(exported.find(item => item.id === archived.id).knowledgeLibrary, sharedArchive.knowledgeLibrary);
  assert.equal((await reviewer(path + '?filter=current')).items.some(item => item.id === published.id), false);
  assert.equal((await reviewer(path + '?filter=previous')).items.some(item => item.id === archived.id), false);
  assert.deepEqual((await reviewer(path + '?filter=archived')).items.map(item => item.id), [archived.id]);
  assert.equal((await reviewer(path + '?entry=' + archived.id)).item.body, '提测前校验蓝灯。');
  assert.equal((await other(path + '?entry=' + archived.id)).item, null);
  assert.equal((await other(path + '?filter=archived')).total, 0);

  const { item: oldArchive } = await reviewer(path, { action: 'archive', id: published.id, version: published.version, reason: '保留旧版原件' });
  assert.equal(oldArchive.canRevise, false);
  assert.equal(await reviewer('files/' + attachment.id), '检查规则原件。');
  await other('files/' + attachment.id, undefined, 404);
});
