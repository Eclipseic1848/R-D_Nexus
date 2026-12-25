import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantCapabilities, createAssistantRegistry, specialistTasks } from '../../server/assistants/assistant.mjs';

test('专用入口与目录一致，内部参数和执行统计不进入用户表单', () => {
  const tasks = specialistTasks.definitions;
  assert.equal(tasks.length, 6);
  const visible = assistantCapabilities({ role: 'manager' }).map(item => item.id);
  for (const task of tasks) {
    assert.ok(visible.includes(task.id));
    assert.ok(!('resultKey' in task) && !('parameters' in task) && !('execute' in task));
  }
  const viewer = assistantCapabilities({ role: 'viewer' });
  assert.deepEqual(viewer.filter(row => specialistTasks.has(row.id)).map(row => row.id), ['delivery.check']);
});

test('共用字段校验在执行前拦截错误类型，异步失败按任务计数且原样抛出', async () => {
  let called = 0;
  const result = { role: 'assistant', content: '已核对', references: [], steps: [], report: { ok: true } };
  const registry = createAssistantRegistry([{ id: 'review', contextTypes: [], fields: [], resultKey: 'report',
    parameters: [{ key: 'target', label: '业务对象', type: 'text', required: true }],
    execute: async ({ fields }) => {
      called++;
      if (fields.target === 'archived') throw Object.assign(new Error('已封存'), { status: 404 });
      return fields.target === 'missing' ? { ...result, report: null } : result;
    } }]);
  const run = async target => registry.reply({ capabilityId: 'review', fields: { target } });
  for (const target of [undefined, [], false]) await assert.rejects(run(target), { status: 400 });
  assert.equal(called, 0);
  await assert.rejects(run('archived'), { status: 404 });
  await assert.rejects(run('missing'), { status: 502 });
  assert.deepEqual(await run('ok'), result);
  const stats = registry.statistics().review;
  assert.equal(stats.succeeded, 1);
  assert.equal(stats.failed, 5);
  assert.ok(stats.elapsedMs >= 0);
  stats.failed = 0;
  assert.equal(registry.statistics().review.failed, 5);
  assert.ok(!JSON.stringify(registry.statistics()).includes('archived'));
});

test('同步执行器缺少答复正文时也不能被统计为成功', () => {
  const registry = createAssistantRegistry([{ id: 'invalid', contextTypes: [], fields: [], optionalContext: true,
    readOnly: true, execute: () => ({ content: '' }) }]);
  assert.throws(() => registry.reply({ capabilityId: 'invalid', message: '核对', user: {}, records: [] }), { status: 502 });
  assert.equal(registry.statistics().invalid.failed, 1);
});
