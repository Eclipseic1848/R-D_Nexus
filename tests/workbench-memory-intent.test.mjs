import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorkbenchMemory } from '../server/workbench-memory-intent.mjs';

test('跨轮引用核对原话所在的真实发言，区分助手的建议和用户的要求', async () => {
  const history = [{ role: 'user', message: '排版可以先列负责人，也可以先列协作项。' },
    { role: 'assistant', message: '还可以按截止日倒序。' }, { role: 'user', message: '这批物料已经签收。' }];
  const question = '把第一轮的后一个安排设为我的惯例。';
  const response = { scope: 'standing', origin: 'priorUser', source: 'h1', quote: '先列协作项', authorization: '设为我的惯例',
    needsBusinessReply: false, documentMode: 'business' };
  const run = async () => ({ value: response });
  const act = () => classifyWorkbenchMemory({ question, history, run });
  const first = await act();
  assert.equal(first.action, 'save');
  assert.equal(first.preference, '先列协作项');
  Object.assign(response, { source: 'h2', quote: '按截止日倒序' });
  assert.equal((await act()).action, 'clarify');
  Object.assign(response, { source: 'h1', quote: '先列负责人', authorization: '同意保存所有做法' });
  assert.equal((await act()).action, 'clarify');
});

test('撤回上轮保存的记忆必须对应本人的有效条目', async () => {
  const stored = { id: 'owned', text: '会议纪要分项列出负责人' };
  const value = { scope: 'withdraw', origin: 'saved', authorization: '撤下', needsBusinessReply: false, documentMode: 'business' };
  const args = { question: '把这条从我的习惯里撤下。', saved: stored.text, savedId: stored.id, preferences: [stored],
    run: async ({ input }) => ({ value: input.本人可选记忆 ? { number: 0 } : value }) };
  assert.equal((await classifyWorkbenchMemory(args)).id, stored.id);
  assert.equal((await classifyWorkbenchMemory({ ...args, preferences: [] })).action, 'clarify');
  assert.equal((await classifyWorkbenchMemory({ ...args, savedId: 'foreign' })).action, 'clarify');
});

test('模型指定当前用户发言时从本轮核对原话，缺省历史编号时须唯一匹配', async () => {
  const question = '我读排班表喜欢先看空档。';
  const decide = (details, history = []) => classifyWorkbenchMemory({ question, history, run: async () => ({ value: {
    scope: 'preference', origin: 'current', quote: '先看空档', needsBusinessReply: false, documentMode: 'business', ...details,
  } }) });
  assert.equal((await decide({})).preference, '先看空档');
  assert.equal((await decide({ quote: '没有说过' })).action, 'clarify');
  const entry = { role: 'user', message: '周会先列障碍。' };
  assert.equal((await decide({ origin: 'priorUser', quote: '先列障碍' }, [entry])).preference, '先列障碍');
  assert.equal((await decide({ origin: 'priorUser', quote: '先列障碍' }, [entry, entry])).action, 'clarify');
});
