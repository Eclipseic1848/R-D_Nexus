import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorkbenchMemory } from '../../server/workbench/workbench-memory-intent.mjs';

test('个人偏好回执仅记录意图、来源分类和候选结果', async () => {
  for (const question of ['盘库交班我通常先看库存异常。', '验收简报我习惯把材料缺项放在最上面。']) {
    const observed = [];
    const decide = value => classifyWorkbenchMemory({ question, observe: entry => observed.push(entry), run: async () =>
      ({ value: { documentMode: 'business', needsBusinessReply: false, ...value } }) });
    const offer = await decide({ scope: 'preference', origin: 'current', source: 'now', quote: question });
    assert.equal(offer.action, 'offer');
    assert.equal(offer.preference, question);
    assert.equal((await decide({ scope: 'preference', origin: 'unresolved', quote: question })).action, 'clarify');
    assert.deepEqual(observed, [
      { stage: 'initial', scope: 'preference', origin: 'current', reference: 'current', action: 'offer', candidate: true },
      { stage: 'initial', scope: 'preference', origin: 'unresolved', reference: 'omitted', action: 'clarify', candidate: false },
    ]);
    assert.ok(!JSON.stringify(observed).includes(question));
  }
});

test('跨轮引用核对原话所在的真实发言，区分助手的建议和用户的要求', async () => {
  const history = [{ role: 'user', message: '排版可以先列负责人，也可以先列协作项。' },
    { role: 'assistant', message: '还可以按截止日倒序。' }, { role: 'user', message: '这批物料已经签收。' }];
  const question = '把第一轮的后一个安排设为我的惯例。';
  const response = { scope: 'standing', origin: 'priorUser', source: 'h1', quote: '先列协作项', authorization: '设为我的惯例',
    needsBusinessReply: false, documentMode: 'business' };
  const run = async ({ input }) => ({ value: input.历史已选片段 ? { applicability: null, instruction: input.历史已选片段 } : response });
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
  const decide = (details, history = []) => classifyWorkbenchMemory({ question, history, run: async ({ input }) => ({ value:
    input.历史已选片段 ? { applicability: null, instruction: input.历史已选片段 } : {
    scope: 'preference', origin: 'current', quote: '先看空档', needsBusinessReply: false, documentMode: 'business', ...details,
  } }) });
  assert.equal((await decide({})).preference, '先看空档');
  assert.equal((await decide({ quote: '没有说过' })).action, 'clarify');
  const entry = { role: 'user', message: '周会先列障碍。' };
  assert.equal((await decide({ origin: 'priorUser', quote: '先列障碍' }, [entry])).preference, '先列障碍');
  assert.equal((await decide({ origin: 'priorUser', quote: '先列障碍' }, [entry, entry])).action, 'clarify');
});

test('跨轮选中做法，保留当轮限定的材料，拒绝无来源的业务范围', async () => {
  const quote = '第二种用「协作要点」作栏目标题';
  const question = '往后给我写项目周报都用后一种栏目标题。';
  const history = [{ role: 'user', message: '设备已经交付。第一种用「现场情况」，' + quote + '。' }];
  const decision = { scope: 'standing', origin: 'priorUser', source: 'h1', quote, authorization: '往后',
    needsBusinessReply: false, documentMode: 'business' };
  const instruction = '用「协作要点」作栏目标题';
  const decide = rule => classifyWorkbenchMemory({ question, history, run: async ({ input }) => ({
    value: input.历史已选片段 ? rule : decision,
  }) });
  assert.equal((await decide({ applicability: '项目周报', instruction })).preference, '项目周报：用「协作要点」作栏目标题');
  assert.equal((await decide({ instruction })).action, 'clarify');
  assert.equal((await decide({ applicability: '董事会汇报', instruction })).action, 'clarify');
  assert.equal((await decide({ applicability: '项目周报', instruction: '现场情况' })).action, 'clarify');
});

test('前一轮长篇讨论中的暂缓不能覆盖本轮新的长期授权', async () => {
  const prior = '这次先讨论两种排法，第二种用「现场进度」作栏目标题。先不设为默认。';
  const history = [{ role: 'user', message: prior }, { role: 'assistant', message: '目前是讨论阶段，本次先不设默认。'.repeat(12) }];
  const question = '我选后一种。今后的项目周报给我都用这种栏目。';
  const intent = await classifyWorkbenchMemory({ question, history, run: async ({ input }) => {
    if ('有待确认候选' in input) {
      assert.ok(!('本段对话' in input));
      return { value: { scope: 'standing', authorization: '今后的项目周报给我都用这种栏目' } };
    }
    if (input.历史已选片段) return { value: { applicability: '项目周报', instruction: '用「现场进度」作栏目标题' } };
    return { value: { scope: 'temporary', origin: 'priorUser', source: 'h1', quote: '第二种用「现场进度」作栏目标题',
      authorization: '先不设为默认', documentMode: 'business', needsBusinessReply: false } };
  } });
  assert.equal(intent.action, 'save');
  assert.equal(intent.preference, '项目周报：用「现场进度」作栏目标题');
});

test('对候选原样表示同意时沿用已展示内容，单独的指代不能当成偏好', async () => {
  const offered = '按照日期排列待处理工单';
  const input = { question: '可以，就一直按那个来。', history: [{ role: 'user', message: offered }] };
  const run = reference => async ({ input: data }) => ({ value: '有待确认候选' in data
    ? { scope: 'standing', authorization: '一直按那个来', reference }
    : { scope: 'standing', origin: 'current', source: 'now', quote: '按那个来', documentMode: 'business', needsBusinessReply: false } });
  assert.equal((await classifyWorkbenchMemory({ ...input, offered, run: run('offered') })).preference, offered);
  assert.equal((await classifyWorkbenchMemory({ ...input, run: run('history') })).action, 'clarify');
});

test('本轮润色请求即便没有长期授权也可正常办理', async () => {
  const result = await classifyWorkbenchMemory({ question: '帮我把上一句话缩短。', history: [{ role: 'user', message: '材料已提交。' }],
    run: async ({ input }) => ({ value: '有待确认候选' in input ? { scope: 'undecided' }
      : { scope: 'temporary', needsBusinessReply: true, documentMode: 'compose' } }) });
  assert.deepEqual(result, { action: 'none', needsBusinessReply: true, documentMode: 'compose' });
});

test('成稿标题须能在当前用户的原话中核对', async () => {
  const question = '本次给简报起名为进度回看。';
  const read = documentTitle => classifyWorkbenchMemory({ question, run: async () =>
    ({ value: { scope: 'ordinary', needsBusinessReply: true, documentMode: 'compose', documentTitle } }) });
  assert.equal((await read('进度回看')).documentTitle, '进度回看');
  assert.equal((await read('昨日观察')).documentTitle, undefined);
});

test('明确采纳上文的要求时，按已核实的历史编号和用户原话确定归属', async () => {
  const question = '把它变成我自己的记忆。';
  const preference = '我的演练稿分条写，每段保留简短小标题';
  const history = [{ role: 'user', message: preference }, { role: 'assistant', message: '可以。请给我演练主题。' }];
  const args = { question, history, run: async ({ input }) => {
    if ('有待确认候选' in input) return { value: { scope: 'standing', authorization: question, reference: 'current' } };
    if (input.历史已选片段) return { value: { instruction: preference, applicability: null } };
    return { value: { scope: 'standing', origin: 'priorAssistant', source: 'h1', quote: preference, authorization: question,
      documentMode: 'business', needsBusinessReply: false } };
  } };
  assert.equal((await classifyWorkbenchMemory(args)).preference, preference);
});

test('当前授权和上下文对操作方向意见相反时独立核对，撤回只作用于本人匹配项', async () => {
  const question = '以前的排版我不用了，请把它从我的长期偏好里撤掉。';
  const intent = await classifyWorkbenchMemory({ question, history: [{ role: 'user', message: '我想写一篇说明。' }],
    preferences: [{ id: 'own', text: '说明分条写' }], run: async ({ input }) => {
      if ('有待确认候选' in input) return { value: { scope: 'standing', authorization: question } };
      if (input.本轮原话) return { value: { change: 'remove', evidence: '从我的长期偏好里撤掉' } };
      if (input.本人可选记忆) return { value: { number: 1 } };
      return { value: { scope: 'withdraw', origin: 'named', authorization: question, needsBusinessReply: false, documentMode: 'business' } };
    } });
  assert.equal(intent.action, 'forget');
  assert.equal(intent.id, 'own');
});

test('旧会话无候选时按用户原话恢复复合要求，保留历史中写明的文种', async () => {
  const question = '把这项保留到以后。';
  const text = '演练材料用行动卡作小标题，后面分条写';
  const history = [{ role: 'user', message: text }, { role: 'assistant', message: '可以。' }];
  const run = async ({ input }) => {
    if ('有待确认候选' in input) return { value: { scope: 'standing', authorization: question, reference: 'history' } };
    if (input.候选发言) return { value: { id: 'h1', excerpt: '用行动卡作小标题，后面分条写', appliesTo: '演练材料' } };
    return { value: { scope: 'standing', origin: 'offered', authorization: question, needsBusinessReply: false, documentMode: 'business' } };
  };
  assert.equal((await classifyWorkbenchMemory({ question, history, run })).preference, '演练材料：用行动卡作小标题，后面分条写');
});

test('撤回时可按本人已有条目核对目标，起草本轮材料时单独核对交付内容', async () => {
  const prefs = [{ id: 'p', text: '交接材料列明交接人' }];
  const remove = await classifyWorkbenchMemory({ question: '取消交接材料列人的习惯', preferences: prefs,
    run: async ({ input }) => ({ value: input.本人可选记忆 ? { number: 1 }
      : { scope: 'withdraw', origin: 'unresolved', authorization: '取消交接材料列人的习惯', needsBusinessReply: false, documentMode: 'business' } }) });
  assert.equal(remove.id, 'p');
  const draft = await classifyWorkbenchMemory({ question: '按这些事实写份周报。', preferences: prefs,
    run: async ({ input }) => ({ value: input.当前请求 ? { route: 'compose' }
      : { scope: 'ordinary', needsBusinessReply: true, documentMode: 'business' } }) });
  assert.equal(draft.documentMode, 'compose');
});

test('整项采纳前一轮唯一的复合写法时保留材料、栏目和分条要求', async () => {
  const text = '我的交班说明用现场情况作小标题，接着逐条列出待办。';
  const question = '这项可以成为我的惯例。';
  const result = await classifyWorkbenchMemory({ question, history: [{ role: 'user', message: text }],
    run: async ({ input }) => ({ value: input.历史用户整句 ? { keepWhole: true } : '有待确认候选' in input
      ? { scope: 'standing', authorization: question, reference: 'history' }
      : { scope: 'standing', origin: 'priorUser', source: 'h1', quote: '逐条列出待办', authorization: question, needsBusinessReply: false, documentMode: 'business' } }) });
  assert.equal(result.preference, text);
});
