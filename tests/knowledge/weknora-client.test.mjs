import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createWeKnoraClient } from '../../server/knowledge/weknora.ts';

test('研枢通过 WeKnora 官方文件和检索接口按文档查询并保留来源定位', async t => {
  const requests = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, key: req.headers['x-api-key'], body: Buffer.concat(chunks).toString('utf8') });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/knowledge/file')) {
      res.end(JSON.stringify({ success: true, data: { id: 'one', parse_status: 'pending' } }));
    } else if (req.url.endsWith('/hybrid-search')) {
      res.end(JSON.stringify({ success: true, data: [
        { id: 'first', knowledge_id: 'one', content: '提交测试用例清单', source_locators: [{ page: 2 }, { block: 3 }] },
        { id: 'outside', knowledge_id: 'two', content: '其他部门资料' },
      ] }));
    } else {
      res.end(JSON.stringify({ success: true, data: { id: 'one', parse_status: 'completed' } }));
    }
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const client = createWeKnoraClient({ RD_NEXUS_WEKNORA_URL: `http://127.0.0.1:${upstream.address().port}`,
    RD_NEXUS_WEKNORA_API_KEY: 'test-token', RD_NEXUS_WEKNORA_LIBRARY_ID: 'dept-kb', RD_NEXUS_WEKNORA_RERANK_MODEL_ID: 'rerank' });
  assert.equal((await client.upload('check.pdf', Buffer.from('%PDF-sample', 'utf8'))).status, 'pending');
  assert.equal((await client.document('one')).status, 'completed');
  assert.deepEqual(await client.search('送测', []), []);
  const hits = await client.search('送测', ['one']);
  assert.deepEqual(requests.map(req => [req.method, req.url, req.key]), [
    ['POST', '/api/v1/knowledge-bases/dept-kb/knowledge/file', 'test-token'],
    ['GET', '/api/v1/knowledge/one', 'test-token'],
    ['POST', '/api/v1/knowledge-bases/dept-kb/hybrid-search', 'test-token'],
  ]);
  assert.match(requests[0].body, /name="file"; filename="check.pdf"/u);
  assert.deepEqual(JSON.parse(requests[2].body), { query_text: '送测', knowledge_ids: ['one'], match_count: 12,
    rerank: { enabled: true, model_id: 'rerank' } });
  assert.deepEqual(hits.map(hit => [hit.documentId, hit.locations.map(item => item.label)]), [['one', ['第 2 页', '正文第 3 块']]]);
});
