import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantCapabilities, assistantDraftType, assistantReply, createAssistantRegistry } from '../../server/assistants/assistant.mjs';
import { restoreAssistantDraft } from '../../shared/assistants/draft-forms.mjs';

test('新增只读查询只需登记执行函数，目录不透出内部配置且执行器只收到可见原件', () => {
  const rows = [
    { id: 'project', type: 'Project', data: { nameZh: '验收项目' } },
    { id: 'visible', type: 'Task', data: { taskInProject: 'project' } },
    { id: 'restricted', type: 'Task', data: { taskInProject: 'project' } },
  ];
  const fields = [{ key: 'prefix', type: 'text', label: '任务前缀' }];
  const descriptor = { id: 'project.count', label: '项目任务数', description: '按前缀查看任务数',
    readOnly: true, contextTypes: ['Project'], fields };
  const registry = createAssistantRegistry([{ ...descriptor, execute(input) {
    const { visible, fields: filter, context } = input;
    assert.equal(input.records, undefined);
    assert.equal(input.draft, undefined);
    const tasks = visible.filter(item => item.data.taskInProject === context.id && item.id.startsWith(filter.prefix));
    return { content: String(tasks.length) };
  } }]);
  assert.deepEqual(structuredClone(registry.definitions), [descriptor]);
  const args = { capabilityId: descriptor.id, message: '核对任务数', fields: { prefix: '' }, user: { role: 'viewer' },
    records: rows, contextId: 'project', canRead: (_, row) => row.id !== 'restricted' };
  const reply = registry.reply(args);
  assert.equal(reply.content, '1');
  assert.deepEqual(reply.references.map(ref => ref.id), ['project']);
  assert.equal(reply.proposal, undefined);
  assert.equal(registry.reply({ ...args, fields: { prefix: 'other' } }).content, '0');
  assert.throws(() => registry.reply({ ...args, canRead: () => false }), { status: 404 });
  assert.throws(() => assistantReply(args), { status: 403 });
});

test('重复任务、重复字段、未知字段类型和未指定的执行器在注册时报告', () => {
  const field = { key: 'label', type: 'text' };
  const descriptor = { id: 'project.read', fields: [field], contextTypes: [], execute: () => ({ content: '完成' }) };
  const register = (...entries) => createAssistantRegistry(entries);
  assert.throws(() => register(descriptor, descriptor), /重复.*project.read/u);
  assert.throws(() => register({ ...descriptor, fields: [field, field] }), /字段重复/u);
  assert.throws(() => register({ ...descriptor, fields: [{ ...field, type: 'unknown' }] }), /定义无效/u);
  assert.throws(() => register({ ...descriptor, execute: null }), /执行方式/u);
  assert.throws(() => register({ ...descriptor, external: true }), /执行方式/u);
  assert.throws(() => register({ ...descriptor, defaultedFields: ['other'] }), /默认字段/u);
});

test('登记的新查询在执行前校验必填、日期及数字，保留业务允许的数字文本', () => {
  let calls = 0;
  const registry = createAssistantRegistry([{ id: 'period.summary', readOnly: true, optionalContext: true,
    fields: [{ key: 'day', type: 'date', required: true }, { key: 'limit', type: 'number' },
      { key: 'tag', type: 'text', required: true }], contextTypes: [],
    execute: ({ fields }) => { calls++; return { content: String(fields.limit) }; },
  }]);
  const fields = { day: '2024-02-29', tag: '交付', limit: '8.5' };
  const ask = changes => registry.reply({ capabilityId: 'period.summary', message: '核对', user: { role: 'viewer' },
    records: [], fields: { ...fields, ...changes } });
  for (const change of [{ day: undefined }, { day: false }, { day: '2025-02-29' }, { limit: [] }, { limit: true },
    { limit: 'NaN' }, { limit: '   ' }, { tag: '  ' }, { tag: {} }]) assert.throws(() => ask(change), { status: 400 });
  assert.equal(calls, 0);
  assert.equal(ask({ unrelated: true }).content, '8.5');
  assert.equal(ask({ limit: 0 }).content, '0');
  assert.equal(calls, 2);
});

test('岗位目录公开草稿表单，已登记的类型保留原输入、归属和确认条件', () => {
  const user = { role: 'manager', personId: 'person' };
  const records = [
    { id: 'person', type: 'Person', version: 1, data: { nameZh: '经办人' } },
    { id: 'project', type: 'Project', version: 3, data: { nameZh: '接口对接' } },
    { id: 'task', type: 'Task', version: 5, data: { nameZh: '登记联调结果' } },
  ];
  const catalog = structuredClone(assistantCapabilities(user));
  const viewer = { role: 'viewer', personId: 'visitor' };
  const readOnly = assistantCapabilities(viewer);
  assert.equal(assistantDraftType('version.check'), undefined);
  for (const [id, type, contextId, fields, keys, title] of [
    ['requirement.draft', 'Requirement', 'project', { acceptanceCriteria: '原件可查' }, ['nameZh', 'acceptanceCriteria'], '核对原件'],
    ['project.tasks', 'Task', 'project', {}, ['taskTitles'], '核对原件'],
    ['daily.compose', 'WorkLog', 'task', { effortValue: '2.5', reportedDate: '2024-02-29' }, ['effortValue', 'reportedDate'], '2024-02-29 · 登记联调结果'],
  ]) {
    const descriptor = catalog.find(item => item.id === id);
    assert.equal(assistantDraftType(id), type);
    assert.deepEqual(descriptor.fields.map(field => field.key), keys);
    assert.ok(!readOnly.some(item => item.id === id));
    const args = { records, user, capabilityId: descriptor.id, contextId, fields, message: '核对原件', canRead: () => true, canWrite: () => true };
    assert.throws(() => assistantReply({ ...args, user: viewer }), { status: 403 });
    assert.throws(() => assistantReply({ ...args, canWrite: () => false }), { status: 403 });
    const { proposal } = assistantReply(args);
    assert.equal(proposal.status, 'pending');
    assert.deepEqual(proposal.recordIds, []);
    assert.equal(proposal.contextId, contextId);
    assert.equal(proposal.operations.length, 1);
    const [operation] = proposal.operations;
    assert.equal(operation.kind, 'create');
    assert.equal(operation.type, type);
    assert.equal(operation.data.nameZh, title);
    assert.equal(operation.data.ownedBy, user.personId);
    assert.deepEqual(proposal.preconditions, [
      { id: contextId, version: records.find(record => record.id === contextId).version },
      { id: user.personId, version: 1 },
    ]);
  }
});

test('新草稿类型的已存字段可仅凭其登记规则回填，专用提案保持独立', () => {
  const saved = { operations: [{ type: 'InspectionNote', data: { code: '检定 A' } }] };
  const forms = { 'inspection.note': { type: 'InspectionNote',
    restore: (_proposal, [data]) => ({ contextId: '', message: '', fields: { code: data.code } }),
  } };
  assert.equal(restoreAssistantDraft(saved), null);
  assert.deepEqual(restoreAssistantDraft(saved, '', forms),
    { capabilityId: 'inspection.note', contextId: '', message: '', fields: { code: '检定 A' } });
});
