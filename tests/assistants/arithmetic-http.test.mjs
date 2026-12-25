import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { memoryIntentFixture } from '../fixtures/memory-backend.mjs';

async function fixture(t, run) {
  const password = randomBytes(18).toString('hex');
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, initialAdmin: { username: 'admin' },
    wenceRuntimeOptions: { run }, workbenchRuntimeOptions: { run, intentRun: memoryIntentFixture } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const post = (url, body, headers) => fetch(base + url, { method: 'POST',
    body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } });
  const login = await post('/login', { username: 'admin', password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { app, ask: (area, message, threadId, headers) =>
    post('/' + area + '/chat', { requestId: randomUUID(), message, threadId }, { cookie, ...headers }) };
}

for (const area of ['wence', 'workbench']) {
  test(area + ' 复核错误算式后再入历史，追问依据复核结果', async t => {
    const prompts = [];
    const { ask } = await fixture(t, async ({ input, systemPrompt }) => {
      prompts.push(systemPrompt);
      if (prompts.length === 3) {
        assert.match(JSON.stringify(input), /可用余量为 2 小时/u);
        assert.doesNotMatch(JSON.stringify(input), /＝ 6 小时/u);
      }
      const message = ['可用余量为 6 小时（36 − 34）。36 − 34 ＝ 6 小时。',
        '可用余量为 2 小时。36 − 34 ＝ 2 小时。', '合计 6 小时，4 ＋ 2 ＝ 6。'][prompts.length - 1];
      return { value: { message, referenceIds: [], reportIntent: 'none', itemIds: [], linkIds: [] } };
    });
    const response = await ask(area, '请核对两个小组的工时余量。第一组剩余 4 小时，第二组原可用 30 小时，已安排 34 小时。\n\n补充要求：第二组可用工时改为 36 小时。');
    assert.equal(response.status, 200);
    const { thread } = await response.json();
    assert.equal(thread.messages.length, 2);
    assert.match(thread.messages.at(-1).message, /余量为 2 小时/u);
    assert.match(prompts[1], /36 - 34 = 2/u);
    const follow = await ask(area, '合计剩余多少小时？', thread.id);
    assert.equal(follow.status, 200);
    const { thread: next } = await follow.json();
    assert.equal(next.messages.length, 4);
    assert.match(next.messages.at(-1).message, /合计 6 小时/u);
    assert.equal(prompts.length, 3);
  });
}

test('连续两次错误不落库，不向用户发送错误定稿', async t => {
  let calls = 0;
  const { app, ask } = await fixture(t, async () => {
    calls++;
    return { value: { message: '合计 80 人天，(7 + 8) × 4 = 80。', referenceIds: [] } };
  });
  const res = await ask('wence', '两组分别有 7 人和 8 人，四天合计多少人天？', undefined, { Accept: 'text/event-stream' });
  const body = await res.text();
  assert.match(body, /event: error/u);
  assert.doesNotMatch(body, /event: result|合计 80 人天/u);
  assert.equal(calls, 2);
  assert.equal(app.store.threads('admin', 'wence').length, 0);
});

test('流式问策真实调用计算工具，矛盾算式不会预览，纠正轮次累计计量', { timeout: 30000 }, async t => {
  const calls = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const tool = calls.length === 1;
    const emit = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      id: 'calc', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason && { usage: { prompt_tokens: 25, completion_tokens: 10 } }),
    }) + '\n\n');
    if (tool) emit({ tool_calls: [{ index: 0, id: 'x', type: 'function', function: {
      name: 'calculate_numbers', arguments: JSON.stringify({ expressions: ['2.5*8', '24 - (2.5*8)'] }),
    } }] });
    else {
      emit({ content: JSON.stringify({ message: calls.length === 2 ? '剩余 24 − 20 ＝ 8 小时。' : '剩余 24 − 20 ＝ 4 小时。',
        referenceIds: [] }) });
      await new Promise(done => setTimeout(done, 120));
    }
    emit({}, tool ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-arithmetic-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(done => provider.close(done));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const options = { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' };
  const { ask } = await fixture(t, request => runCoreMindJson(request, options));
  const res = await ask('wence', '可用 24 小时，已分配 2.5 人天，每人天 8 小时，还剩多少小时？',
    undefined, { Accept: 'text/event-stream' });
  const body = await res.text();
  assert.equal(calls.length, 3, body.slice(-480));
  assert.ok(calls[0].tools.some(tool => tool.function.name === 'calculate_numbers'));
  const result = calls[1].messages.find(message => message.role === 'tool');
  assert.deepEqual(JSON.parse(result.content).map(row => row.result), ['20', '4']);
  assert.match(JSON.stringify(calls[2].messages), /24 - 20 = 4/u);
  assert.doesNotMatch(body, /＝ 8 小时/u);
  assert.match(body, /已核算数值/u);
  assert.match(body, /event: result/u);
  assert.match(body, /＝ 4 小时/u);
  assert.match(body, /"calls":3/u);
});

test('工作台先报出的数量与后续连等式不同，只保存重新核对后的结论', async t => {
  const answers = ['**用量**：9.5 千克 → 2 × 3 + 5 = 6 + 5 = 11 千克。', '用量：2 × 3 + 5 = 6 + 5 = 11 千克。'];
  const { ask } = await fixture(t, async ({ systemPrompt }) => {
    if (answers.length === 1) assert.match(systemPrompt, /2 \* 3 \+ 5 = 11/u);
    return { value: { message: answers.shift(), reportIntent: 'none', itemIds: [], linkIds: [] } };
  });
  const result = await ask('workbench', '两组各用 3 千克，另用 5 千克，共需要多少千克？');
  assert.equal(result.status, 200);
  const { thread } = await result.json();
  assert.equal(answers.length, 0);
  assert.equal(thread.messages.at(-1).message, '用量：2 × 3 + 5 = 6 + 5 = 11 千克。');
});
