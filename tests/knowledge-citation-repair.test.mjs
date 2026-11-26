import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCoreMindJson } from '../server/coremind-runtime.mjs';
import { chatWithKnowledge } from '../server/knowledge-agent.mjs';

const record = { id: 'manual', type: 'KnowledgeItem', version: 1, data: { nameZh: '部署手册' } };
const file = { id: 'linux', name: 'Linux 备份说明.md', excerpts: Array.from({ length: 14 }, (_, i) =>
  ({ location: '第 ' + (i + 1) + ' 行', text: i === 12 ? '正式站备份保存在 /srv/rd-nexus/backups。' : '上线核对事项 ' + (i + 1) })) };
const question = '正式站更新前想先留个可恢复的副本，应该去哪里找备份？';
const invalid = { status: 'answered', answer: '备份在 /srv/rd-nexus/backups。', sourceIds: ['S1', 'S6', 'S9', 'S11', 'S13', 'S15'] };

function setup(run) {
  const saved = [];
  return { saved, ask: () => chatWithKnowledge({ message: question }, { currentUser: () => ({ id: 'operator' }),
    store: { records: () => [record], transaction: fn => fn(), saveThread: (_, thread) => saved.push(thread), audit() {} },
    canRead: () => true, readAttachments: async () => [file], run }) };
}

test('知识助手通过真实 CoreMind 处理格式修正后的虚构引用，再由模型按已读原文校准', async t => {
  const requests = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const i = requests.length;
    const delta = i <= 2 ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read-' + i, type: 'function',
      function: { name: 'read_knowledge_source', arguments: JSON.stringify({ recordId: record.id, fileId: file.id, offset: (i - 1) * 8 }) } }] }
      : { role: 'assistant', content: i === 3 ? '{"status":' : JSON.stringify(i === 4 ? invalid : { ...invalid, sourceIds: ['S13'] }) };
    const frame = (part, reason) => 'data: ' + JSON.stringify({ id: 'kb', model: 'deepseek-flash', choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(delta, null) + frame({}, i <= 2 ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const root = await mkdtemp(join(tmpdir(), 'rd-knowledge-citations-'));
  t.after(async () => {
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const { saved, ask } = setup(request => runCoreMindJson(request, { apiKey: '', dataRoot: root, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' }));
  const result = await ask();
  assert.equal(requests.length, 5);
  const content = requests.at(-1).messages.at(-1).content;
  const repair = JSON.parse(typeof content === 'string' ? content : content.find(part => part.type === 'text').text);
  assert.deepEqual(repair.previousSourceIds, invalid.sourceIds);
  assert.deepEqual(repair.availablePassages.map(item => item.id), Array.from({ length: 14 }, (_, i) => 'S' + (i + 1)));
  assert.equal(repair.availablePassages[12].excerpt, file.excerpts[12].text);
  const answer = result.thread.messages.at(-1);
  assert.deepEqual(answer.knowledgeCitations.map(({ fileId, location, excerpt }) => ({ fileId, location, excerpt })),
    [{ fileId: file.id, location: file.excerpts[12].location, excerpt: file.excerpts[12].text }]);
  assert.equal(answer.runtime.toolResults.length, 2);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].messages.length, 2);
});

test('知识助手再次引用未读段落时不保存该轮答复', async () => {
  let calls = 0;
  const { saved, ask } = setup(async ({ tools }) => {
    calls++;
    await tools.find(tool => tool.name === 'read_knowledge_source').execute({ recordId: record.id, fileId: file.id });
    return { value: invalid };
  });
  await assert.rejects(ask(), error => error.status === 502);
  assert.equal(calls, 2);
  assert.deepEqual(saved, []);
});
