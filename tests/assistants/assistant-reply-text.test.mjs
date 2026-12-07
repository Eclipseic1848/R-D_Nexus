import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { serveAssistantStream } from '../../server/assistants/assistant-stream.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';

test('叙述正文保留分段、列表和句内连续性，短答直接给出一句', async t => {
  const split = ['本次先核', '对两项。', '\n\n### 待确认事项\n\n', '- 工时归属\n', '- 交付日期'];
  const brief = '今天没有到期事项。';
  const prompts = [];
  const provider = createServer(async (req, res) => {
    const payload = JSON.parse(Buffer.concat(await req.toArray()).toString('utf8'));
    prompts.push(payload.messages[0].content);
    const output = prompts.length === 1 ? { message: brief } : prompts.length === 2 ? { reply: split } : { sourceIds: ['业务依据'], answer: split };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ id: 'format', model: 'deepseek-flash',
      choices: [{ index: 0, delta: { content: JSON.stringify(output) }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-reply-text-'));
  t.after(async () => { await new Promise(done => provider.close(done)); await rm(dataRoot, { recursive: true, force: true }); });
  const options = { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' };
  const request = { assistantId: 'workbench', systemPrompt: '回复经办人。', input: {} };
  assert.equal((await runCoreMindJson(request, options)).value.message, brief);
  for (const [assistantId, field] of [['project-planning', 'reply'], ['knowledge-search', 'answer']]) {
    const events = [];
    const res = Object.assign(new EventEmitter(), { writeHead() {}, write: frame => events.push(frame) });
    const { value } = await serveAssistantStream(res, '/api/assistant/chat', () => true, () =>
      runCoreMindJson({ ...request, assistantId, ...(field === 'answer' && {
        previewText: proposal => proposal.sourceIds?.[0] === '业务依据' ? proposal.answer : undefined,
      }) }, options));
    assert.equal(value[field], split.join(''));
    const streamed = events.filter(event => event.startsWith('event: delta\n')).map(event => JSON.parse(event.split('\ndata: ')[1]).text);
    assert.equal(streamed.join(''), value[field]);
  }
  for (const prompt of prompts) {
    assert.match(prompt, /简短.*直接/u);
    assert.ok(prompt.includes('\\n\\n'));
    assert.match(prompt, /列表.*小标题/u);
  }
});
