import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createWeKnoraClient } from '../../server/knowledge/weknora.ts';

const [sample, query, expectedClause] = process.argv.slice(2);
assert(sample && /\.pdf$/iu.test(sample) && query?.trim() && expectedClause?.trim(),
  '用法：node --env-file=<隔离服务配置> scripts/knowledge/check-weknora.mjs <样本.pdf> <问题> <预期条款原文>');
const client = createWeKnoraClient();
assert(client, '请配置隔离 WeKnora 服务');
const initial = await client.upload(basename(sample), await readFile(sample));
const deadline = Date.now() + 120_000;
let document = initial;
while (['pending', 'processing', 'finalizing'].includes(document.status) && Date.now() < deadline) {
  await delay(2000);
  document = await client.document(initial.id);
}
assert.equal(document.status, 'completed', 'WeKnora 解析未完成：' + document.status);
const hits = await client.search(query, [document.id]);
const normalize = text => text.replace(/\s+/gu, '');
const expected = normalize(expectedClause);
const matched = hits.find(hit => hit.documentId === document.id && normalize(hit.content).includes(expected));
assert(matched, '实际限域检索未命中预期条款');
console.log(JSON.stringify({
  knowledgeBaseId: process.env.RD_NEXUS_WEKNORA_LIBRARY_ID,
  documentId: document.id, parseStatus: document.status, chunkId: matched.id,
  clause: expectedClause, locations: matched.locations.map(({ label, page }) => ({ label, page })),
}, null, 2));
