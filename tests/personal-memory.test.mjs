import { memoryTestBackend } from './fixtures/memory-backend.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server/index.mjs';
import { seedRecords } from '../server/seed.mjs';

test('个人记忆服从明确指令，跨登录沿用，账号隔离，可纠正与忘却', async t => {
  const password = randomBytes(18).toString('base64url');
  const prompts = [];
  const modelInputs = [];
  const backend = memoryTestBackend();
  let interruptWrite = false;
  const app = createApp({ memoryBackend: { ...backend, async retain(...args) {
    if (interruptWrite) throw new Error('验收模拟写入中断');
    return backend.retain(...args);
  } }, seed: seedRecords, filename: ':memory:', initialPassword: password,
    initialAdmin: { username: 'admin' },
    workbenchRuntimeOptions: { run: async modelRequest => {
      prompts.push(modelRequest.systemPrompt);
      modelInputs.push(modelRequest.input);
      const message = modelRequest.input.问题;
      const seen = modelRequest.input.待确认的个人偏好 || modelRequest.input.刚保存且仍生效的个人偏好;
      const decision = (action, preference, source) => ({ value: {
        reportIntent: 'memory', memoryAction: action, memoryText: preference, memoryTurn: message.includes(source) ? 0 :
          (modelRequest.input.对话.filter(turn => turn.role === 'user').reverse().findIndex(turn => turn.message.includes(source)) + 1 || -1),
        memoryConsent: message,
      } });
      if (message === '将其变成我的记忆') {
        const source = modelRequest.input.对话.findLast(turn => turn.role === 'user')?.message;
        return decision('save', '有条目的有章节有段落的表达', source);
      }
      if (message === '我希望你在回复中，有条目的有章节有段落的表达')
        return { value: { message: '好的。你还可以要求我写明日期和出处。' } };
      if (message === '这种按部门看成本的方式很合我的习惯') return decision('offer', '按部门看成本', '按部门看成本');
      if (seen && message === '不用了，这回这样就好') return decision('decline');
      if (seen && (message === '就照你说的办，以后都用' || message === '刚才那条记一下')) return decision('accept');
      if (message === '我喜欢先看成本超预算的项目') return decision('offer', '先看成本超预算的项目', '先看成本超预算的项目');
      if (message === '把这条设为默认' && !modelRequest.input.对话.length) return decision('save', '助手擅自添加的内容', '不存在的用户原话');
      if (message === '把刚才的偏好记下') return { value: { reportIntent: 'memory', memoryAction: 'save',
        memoryText: '项目负责人全名', memoryTurn: 1, memoryConsent: message } };
      if (message === '以后用短句，同时给我项目摘要') return { value: { reportIntent: 'none', message: '项目摘要正文。',
        memoryAction: 'save', memoryText: '用短句', memoryTurn: 0, memoryConsent: '以后' } };
      if (message === '告诉我结果就行') return { value: { reportIntent: 'none', message: '【已记为长期偏好】' } };
      if (message === '记住小王这个月薪酬是10000元') return decision('save', '小王这个月薪酬是10000元', message);
      if (['以后看项目时，先展示交付风险', '以后汇报预算先讲月度差额'].includes(message)) return decision('save', message.slice(2), message);
      return { value: { reportIntent: 'none', message: '工作汇总' } };
    } }, knowledgeRuntimeOptions: { run: async modelRequest => {
      prompts.push(modelRequest.systemPrompt);
      return { value: { answer: '请说明要查的对象。', status: 'clarify', sourceIds: [] } };
    } }, businessDiscussionRuntimeOptions: { run: async modelRequest => {
      prompts.push(modelRequest.systemPrompt);
      return { value: { answer: '请核对本期项目成本。', sourceIds: ['PRJ-A'] } };
    } } });
  t.after(() => app.close());
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function request(path, cookie, body, expected = 200, method = 'POST') {
    const result = await fetch(base + path, { headers: { ...(cookie && { Cookie: cookie }),
      'Content-Type': 'application/json' }, ...(body && { method, body: JSON.stringify(body) }) });
    const payload = await result.json();
    assert.equal(result.status, expected, JSON.stringify(payload));
    return { payload, cookie: result.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = async username => (await request('/login', null, { username, password })).cookie;
  const read = async cookie => (await request('/personal-memory', cookie)).payload.memories;
  const ask = async (cookie, message) => (await request('/workbench/chat', cookie, { message })).payload;
  let me = await login('member');
  const other = await login('manager');
  const supervisor = await login('admin');
  await ask(me, '这次先按部门汇报');
  await ask(me, '以后可能还有哪些项目');
  assert.deepEqual(await read(me), []);
  await request('/workbench/chat', me, { message: '记住小王这个月薪酬是10000元' }, 400);
  const saved = await ask(me, '以后看项目时，先展示交付风险');
  assert.match(saved.message, /已记住/u);
  const [memory] = await read(me);
  assert.match(memory.text, /先展示交付风险/u);
  assert.deepEqual(await read(other), []);
  await request('/personal-memory', other, { action: 'remove', id: memory.id }, 404);
  const { payload: centerDraft } = await request('/workbench/chat', me, {
    message: '项目周报先讲风险，这是全中心的项目汇报要求。',
    requestId: 'memory-center-draft-1',
  });
  assert.match(centerDraft.message, /已起草/u);
  const draftId = centerDraft.links[0].id;
  const { payload: ownLibrary } = await request('/knowledge-library', me);
  const draft = ownLibrary.items.find(item => item.id === draftId);
  assert.equal(draft.status, 'draft');
  const { payload: otherLibrary } = await request('/knowledge-library', other);
  assert.equal(otherLibrary.items.some(item => item.id === draftId), false);
  const { payload: approval } = await request('/knowledge-library', me, { action: 'submit', id: draftId, version: draft.version });
  const { payload: released } = await request('/knowledge-library', supervisor,
    { action: 'publish', id: draftId, version: approval.item.version });
  assert.equal(released.item.status, 'published');
  await request('/assistant/history/' + saved.thread.id, me, {}, 200, 'DELETE');
  assert.deepEqual(await read(me), [memory]);
  await request('/logout', me, {});
  me = await login('member');
  await ask(me, '总结一下我的项目');
  assert.match(prompts.at(-1), /先展示交付风险/u);
  const { payload: { thread: knowledge } } = await request('/assistant/chat', me,
    { capabilityId: 'knowledge.search', message: '项目交付文档应该先看什么？' });
  assert.match(prompts.at(-1), /先展示交付风险/u);
  const costQuery = { capabilityId: 'cost.period', discuss: true, contextId: 'PRJ-A', message: '本月成本如何？',
    fields: { periodStart: '2026-11-01', periodEnd: '2026-11-30' } };
  await request('/assistant/chat', me, costQuery);
  assert.match(prompts.at(-1), /先展示交付风险/u);
  await request('/assistant/chat', other, costQuery);
  assert.doesNotMatch(prompts.at(-1), /先展示交付风险/u);
  await ask(me, '这个项目本周实际用了多少工时？');
  assert.doesNotMatch(prompts.at(-1), /先展示交付风险/u);
  await ask(other, '总结一下我的项目');
  assert.doesNotMatch(prompts.at(-1), /先展示交付风险/u);
  await request('/personal-memory', me, { action: 'update', id: memory.id, text: '看项目时先展示本月里程碑' });
  await ask(me, '汇总我的项目');
  assert.match(prompts.at(-1), /先展示本月里程碑/u);
  assert.doesNotMatch(prompts.at(-1), /先展示交付风险/u);
  const { payload: { thread: forgotten } } = await request('/assistant/chat', me,
    { capabilityId: 'knowledge.search', threadId: knowledge.id, message: '忘掉看项目时先展示本月里程碑这个习惯' });
  assert.match(forgotten.messages.at(-1).content, /已忘掉/u);
  await ask(me, '总结一下我的项目');
  assert.doesNotMatch(prompts.at(-1), /先展示本月里程碑/u);
  assert.deepEqual(await read(me), []);
  const { payload: centerLibrary } = await request('/knowledge-library', other);
  assert.equal(centerLibrary.items.find(item => item.id === draftId).status, 'published');
  const retained = await ask(me, '以后汇报预算先讲月度差额');
  const [retainedMemory] = await read(me);
  await request('/personal-memory', me, { action: 'remove', id: retainedMemory.id });
  await request('/workbench/chat', me, { threadId: retained.thread.id, message: '汇报一下我的工作' });
  assert.doesNotMatch(prompts.at(-1), /月度差额/u);
  assert.doesNotMatch(JSON.stringify(modelInputs.at(-1)), /月度差额/u);

  const continueWork = async (threadId, message) =>
    (await request('/workbench/chat', me, { threadId, message })).payload.thread;
  const first = await continueWork(undefined, '这次按部门看成本');
  const temporary = await continueWork(first.id, '本次，按部门看成本。');
  assert.equal(temporary.messages.at(-1).memorySuggestion, undefined);
  const proposed = await continueWork(first.id, '这种按部门看成本的方式很合我的习惯');
  assert.equal(proposed.messages.at(-1).memorySuggestion, '按部门看成本');
  await ask(me, '就照你说的办，以后都用');
  assert.deepEqual(await read(me), []);
  const rejected = await continueWork(first.id, '不用了，这回这样就好');
  assert.match(rejected.messages.at(-1).message, /只用于本次/u);
  const repeated = await continueWork(first.id, '这种按部门看成本的方式很合我的习惯');
  assert.equal(repeated.messages.at(-1).memorySuggestion, undefined);
  const suggested = await continueWork(undefined, '我喜欢先看成本超预算的项目');
  const accepted = await continueWork(suggested.id, '就照你说的办，以后都用');
  assert.match(accepted.messages.at(-1).message, /已记住「先看成本超预算的项目」/u);
  const [approved] = await read(me);
  await request('/personal-memory', me, { action: 'remove', id: approved.id });
  const unclear = await ask(me, '把这条设为默认');
  assert.match(unclear.message, /哪条要求/u);
  await request('/workbench/chat', me, { message: '告诉我结果就行' }, 502);
  const mixedContext = await continueWork(undefined, '项目负责人下午到场，我更喜欢用小标题。');
  const unsafe = await continueWork(mixedContext.id, '把刚才的偏好记下');
  assert.match(unsafe.messages.at(-1).message, /哪条要求/u);
  assert.deepEqual(await read(me), []);
  const mixed = await ask(me, '以后用短句，同时给我项目摘要');
  assert.equal(mixed.message, '项目摘要正文。\n\n已记住「用短句」。');
  const [short] = await read(me);
  await request('/personal-memory', me, { action: 'remove', id: short.id });
  const format = await continueWork(undefined, '我希望你在回复中，有条目的有章节有段落的表达');
  assert.deepEqual(await read(me), []);
  const pref = '有条目的有章节有段落的表达';
  const turn = { threadId: format.id, message: '将其变成我的记忆', requestId: 'save-format' };
  interruptWrite = true;
  const failed = (await request('/workbench/chat', me, turn, 503)).payload;
  assert.match(failed.error, /同步暂未完成/u);
  assert.equal(failed.message, undefined);
  assert.equal((await read(me))[0].pending, true);
  interruptWrite = false;
  const answer = (await request('/workbench/chat', me, turn)).payload;
  assert.equal(answer.message, '已记住「' + pref + '」。');
  assert.equal(answer.links[0].route, 'personal-memory');
  await request('/workbench/chat', me, turn);
  const confirmedAgain = await continueWork(format.id, '刚才那条记一下');
  assert.equal(confirmedAgain.messages.at(-1).message, '已记住「' + pref + '」。');
  assert.deepEqual((await read(me)).map(item => item.text), [pref]);
  assert.deepEqual(await read(other), []);
  await ask(me, '汇总我的项目');
  assert.ok(prompts.at(-1).includes(pref));
});
