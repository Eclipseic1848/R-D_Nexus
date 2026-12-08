import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../../server/storage/store.mjs';
import { withAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { validateAll } from '../../server/ontology/validate.mjs';
import { createProductVersionPlanningWorkspace, isProductVersionPlan } from '../../server/products/product-version-planning.mjs';

function fixture(t) {
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  const before = store.records();
  const byId = id => before.find(record => record.id === id);
  const reference = byId('VER-012');
  const statusId = name => before.find(record => record.type === 'ControlledConcept' && record.data.nameZh === name).id;
  reference.data.currentStatus = statusId('已发布');
  const product = byId(reference.data.versionOf);
  product.data.description = '产品路线图中计划支持邮件发送。';
  const nextVersion = (id, label) => ({ ...reference, id, data: { ...reference.data, entityId: id,
    nameZh: `研发协同平台 ${label}`, versionLabel: label, currentStatus: statusId('草稿') } });
  const version13 = nextVersion('VER-013', 'V1.3');
  const version14 = nextVersion('VER-014', 'V1.4');
  store.save([...before, version13, version14]);
  const fileId = randomUUID();
  const content = Buffer.from('研发协同平台 V1.2 版本说明\n现版能够导出 PDF 报告。\n现版尚不支持 Excel 报告导出。', 'utf8');
  store.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)').run(fileId, reference.id, '版本说明.txt', 'text/plain',
    content.length, createHash('sha256').update(content).digest('hex'), new Date().toISOString(), 'manager', content);
  const manager = { id: 'manager', role: 'manager', personId: 'PERSON-MANAGER' };
  const member = { id: 'member', role: 'member', personId: 'PERSON-CHEN' };
  const hidden = new Set();
  const requirementId = 'REQ-017';
  const commits = [];
  const workspace = createProductVersionPlanningWorkspace({
    store, canRead: (_, record) => record && !hidden.has(record.id), canWrite: user => user.role === 'manager',
    digest: input => createHash('sha256').update(JSON.stringify(input), 'utf8').digest('hex'),
    requirementContext: (_, id) => {
      const records = store.records();
      const describe = record => ({ id: record.id, title: record.data.nameZh, version: record.version,
        description: record.data.description, acceptanceCriteria: record.data.acceptanceCriteria });
      return { source: { requirement: describe(records.find(record => record.id === id)),
        revision: describe(records.find(record => record.id === 'REV-017-2')) } };
    },
    prepareCreate: ({ type, data }, _, user) => ({ id: data.entityId, type, version: 1, archived: false, deleted: false,
      frozen: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      data: { ...data, isSynthetic: true, ownedBy: user.personId } }),
    commit(_, after, user, action) {
      validateAll(after);
      commits.push({ user: user.id, action });
      store.save(after);
    },
    async run(request) {
      assert.equal(request.assistantId, 'product-version-planning');
      const { documents } = await request.tools[0].execute({});
      assert.ok(documents.some(document => document.id === `${fileId}:0` && document.text.includes('现版能够导出 PDF 报告')));
      const quote = value => [{ sourceId: `${fileId}:0`, quote: value }];
      return { value: { reply: 'PDF 沿用，Excel 安排在拟纳入版本。邮件发送待核实。', items: [
        { key: 'pdf', title: 'PDF 导出', status: 'supported', disposition: 'reuse', evidence: quote('现版能够导出 PDF 报告。') },
        { key: 'excel', title: 'Excel 导出', status: 'gap', disposition: 'include', scope: '支持 Excel 下载',
          acceptanceCriteria: '文件按报告表头导出', evidence: quote('现版尚不支持 Excel 报告导出。') },
        { key: 'mail', title: '邮件发送', status: 'supported', disposition: 'reuse', evidence: [
          { sourceId: product.id, quote: '产品路线图中计划支持邮件发送。' },
          { sourceId: `${fileId}:0`, quote: '已经支持邮件发送' },
        ] },
      ] } };
    },
  });
  const selection = { productId: product.id, referenceVersionId: reference.id, targetVersionId: version13.id };
  return { workspace, store, manager, member, requirementId, selection, commits, fileId, hidden };
}

test('按对照版本核对证据，确认后保存拟纳入范围并沿用审批状态', async t => {
  const { workspace, store, manager, member, requirementId, selection, commits, fileId } = fixture(t);
  const before = store.records().find(record => record.id === requirementId);
  const context = workspace.get(manager, requirementId);
  assert.equal(context.source.revision.id, 'REV-017-2');
  assert.equal(context.products[0].versions.find(version => version.id === selection.referenceVersionId).canTarget, false);
  assert.equal(context.canConfirm, true);
  await assert.rejects(workspace.chat(manager, requirementId, { ...selection, targetVersionId: selection.referenceVersionId,
    message: '核对导出能力' }), { status: 409 });
  const first = await withAssistantUsage(() => workspace.chat(manager, requirementId, { ...selection, message: '核对导出能力' }));
  assert.match(first.messages.at(-1).replyMeta.trace.at(-1).details.result, /3 个范围事项，其中 1 个建议本版补齐，1 个建议核实/u);
  const restored = workspace.get(manager, requirementId).threads.find(item => item.id === first.id);
  const thread = await workspace.chat(manager, requirementId, { ...restored.selection, threadId: restored.id, message: '刚提到的导出能力还缺什么？' });
  assert.equal(thread.id, first.id);
  assert.deepEqual(thread.messages.slice(0, 2), first.messages);
  assert.equal(thread.messages.length, 4);
  for (const item of thread.items) {
    assert.ok(thread.messages.at(-1).copyText.includes(item.title));
    if (item.scope) assert.ok(thread.messages.at(-1).copyText.includes(item.scope));
    if (item.acceptanceCriteria) assert.ok(thread.messages.at(-1).copyText.includes(item.acceptanceCriteria));
  }
  assert.deepEqual(thread.items.map(item => [item.status, item.disposition]),
    [['supported', 'reuse'], ['gap', 'include'], ['unknown', 'verify']]);
  assert.equal(thread.items[0].evidence[0].downloadUrl, `/api/files/${fileId}`);
  assert.equal(thread.items[2].evidence.length, 1);
  const confirm = { threadId: thread.id, targetVersionId: 'VER-014', updatedAt: thread.updatedAt, items: thread.items };
  assert.throws(() => workspace.confirm(member, requirementId, confirm), { status: 403 });
  const invalid = confirm.items.map(item => item.key === 'mail' ? { ...item, disposition: 'reuse' } : item);
  assert.throws(() => workspace.confirm(manager, requirementId, { ...confirm, items: invalid }), { status: 409 });
  const { receipt } = workspace.confirm(manager, requirementId, confirm);
  assert.deepEqual(workspace.confirm(manager, requirementId, confirm).receipt, receipt);
  assert.deepEqual(commits, [{ user: 'manager', action: 'product.version.plan.confirm' }]);
  const saved = store.records().find(record => record.id === receipt.recordId);
  assert.equal(isProductVersionPlan(saved), true);
  assert.deepEqual(saved.data.plansFor, ['VER-014']);
  assert.ok(saved.data.aboutEntity.includes(requirementId));
  assert.ok(saved.data.aboutEntity.includes('REV-017-2'));
  assert.match(saved.data.description, /现版尚不支持 Excel 报告导出/u);
  assert.deepEqual(store.records().find(record => record.id === requirementId), before);
  const handoff = workspace.latestPlan(member, requirementId);
  assert.equal(handoff.scope, 'Excel 导出：支持 Excel 下载');
  assert.equal(handoff.acceptanceCriteria, 'Excel 导出：文件按报告表头导出');
  assert.equal(handoff.id, receipt.recordId);
  assert.equal(handoff.targetVersionId, 'VER-014');
  const another = await workspace.chat(manager, requirementId, { ...selection, message: '另拟版本方案' });
  assert.notEqual(another.id, thread.id);
  assert.equal(store.deleteThread(manager.id, thread.id), true);
  assert.deepEqual(workspace.get(manager, requirementId).threads.map(item => item.id), [another.id]);
  assert.deepEqual(workspace.latestPlan(member, requirementId), handoff);
});

test('版本资料变化或失去访问权限后需重新核对', async t => {
  const { workspace, store, manager, requirementId, selection, hidden } = fixture(t);
  const thread = await workspace.chat(manager, requirementId, { ...selection, message: '核对导出能力' });
  const confirm = { threadId: thread.id, targetVersionId: selection.targetVersionId, updatedAt: thread.updatedAt, items: thread.items };
  const reference = store.records().find(record => record.id === selection.referenceVersionId);
  store.save([{ ...reference, version: reference.version + 1 }]);
  assert.throws(() => workspace.confirm(manager, requirementId, confirm), { status: 409 });
  hidden.add(selection.referenceVersionId);
  assert.equal(workspace.get(manager, requirementId).thread, null);
});

test('版本核对生成期间依据更新或收回时不返回旧回复', async t => {
  const { workspace, store, manager, requirementId, selection, hidden } = fixture(t);
  const input = { ...selection, message: '核对导出能力' };
  const chat = (change, currentUser) => workspace.chat(manager, requirementId, input, async () => {
    change();
    return { value: { reply: '已按原来的版本说明核对。', items: [{ title: '导出 PDF', status: 'unknown' }] } };
  }, currentUser);
  await assert.rejects(chat(() => {}, () => null), { status: 401 });
  await assert.rejects(chat(() => {
    const reference = store.records().find(record => record.id === selection.referenceVersionId);
    store.save([{ ...reference, version: reference.version + 1 }]);
  }), { status: 409 });
  await assert.rejects(chat(() => hidden.add(selection.referenceVersionId)), { status: 403 });
  assert.equal(workspace.get(manager, requirementId).threads.length, 0);
});
