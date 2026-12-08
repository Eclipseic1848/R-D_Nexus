import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defineTool } from 'coremind-ai';
import { backupWork, restoreWork } from '../../scripts/backup/work-backup.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { openStore } from '../../server/storage/store.mjs';

test('升级后从真实 2.4 会话备份续问，保留先前的调用和结果且不重复执行', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rd-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source'), restored = join(root, 'restored'), snapshot = join(root, 'backup');
  openStore(join(source, 'work.sqlite'), () => []).close();
  // 取自 2.4.0 对本机模拟模型的一次真实工具往返，仅将会话头的原机目录替换为 /rd-v240。
  const log = await readFile(new URL('./fixtures/coremind-2.4-tool-session.jsonl', import.meta.url), 'utf8');
  const header = JSON.parse(log.split('\n')[0]);
  const sessions = join(source, 'coremind', header.id, 'sessions');
  const internal = join(sessions, '--rd-v240--');
  await mkdir(internal, { recursive: true });
  const original = join(internal, new Date(header.createdAt).toISOString().replace(/[:.]/gu, '-') + '_' + header.id + '.jsonl');
  await writeFile(original, log, 'utf8');
  await link(original, join(sessions, header.id + '.jsonl'));
  await backupWork(source, snapshot);
  await restoreWork(snapshot, restored);

  const requests = [];
  const model = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    requests.push(JSON.parse(Buffer.concat(data).toString('utf8')).messages);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = { role: 'assistant', content: '{"reply":"已沿用原资料。"}' };
    res.end('data: ' + JSON.stringify({ id: 'probe', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(done => model.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => { model.closeAllConnections(); model.close(done); }));
  let executions = 0;
  const tool = defineTool({ name: 'read_migration_record', description: '读取合成业务资料',
    parameters: { type: 'object', properties: {}, additionalProperties: false }, effect: { operations: ['read'], reversible: true },
    execute: async () => { executions++; return { excerpt: '本地合成业务资料' }; } });
  const answer = await runCoreMindJson({ assistantId: 'coremind-version-probe', sessionId: 'owner:thread',
    systemPrompt: '根据已有业务资料回答。', input: { message: '接着说明这份资料的用途' }, tools: [tool] },
  { dataRoot: join(restored, 'coremind'), baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1', apiKey: '' });
  assert.equal(answer.runtime.sessionId, header.id);
  assert.equal(answer.runtime.resumed, true);
  assert.equal(answer.value.reply, '已沿用原资料。');
  assert.equal(executions, 0);
  assert.equal(requests.length, 1);
  const messages = requests[0];
  const calls = messages.flatMap(msg => msg.tool_calls || []);
  assert.deepEqual(calls.map(call => [call.id, call.function.name]), [['migration-call-01', tool.name]]);
  assert.deepEqual(messages.filter(msg => msg.role === 'tool').map(msg => msg.tool_call_id), [calls[0].id]);
  for (const text of ['查一条升级前的测试资料', '本地合成业务资料', '找到升级前的测试资料。', '接着说明这份资料的用途'])
    assert.equal(JSON.stringify(messages).split(text).length - 1, 1, text);
});
