import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';

test('模型请求保留显式温度包括零，未指定时沿用服务商默认值', async t => {
  const requests = [];
  const provider = createServer(async (req, res) => {
    const body = JSON.parse(Buffer.concat(await req.toArray()).toString('utf8'));
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const content = JSON.stringify({ reply: '核对结束。', analysis: null });
    res.end('data: ' + JSON.stringify({ id: 'settings', model: body.model,
      choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => provider.close(done)));
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-model-options-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const options = { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' };
  const request = { assistantId: 'requirement-analysis', systemPrompt: '核对需求。', input: {} };
  for (const args of [{ temperature: 0 }, { temperature: 0.35 }, {}]) {
    await runCoreMindJson({ ...request, ...args }, options);
  }
  assert.deepEqual(requests.map(req => req.temperature), [0, 0.35, undefined]);
  assert.equal(requests[0].max_tokens, requests[2].max_tokens);
  assert.equal(requests[0].model, requests[2].model);
});
