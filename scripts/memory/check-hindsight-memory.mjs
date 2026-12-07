import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { HindsightClient } from '@vectorize-io/hindsight-client';
import { createHindsightMemory } from '../../server/memory/hindsight-memory.ts';

const backend = createHindsightMemory();
assert.ok(backend, '请配置 RD_NEXUS_HINDSIGHT_URL 和 RD_NEXUS_HINDSIGHT_NAMESPACE');
const client = new HindsightClient({ baseUrl: process.env.RD_NEXUS_HINDSIGHT_URL,
  apiKey: process.env.RD_NEXUS_HINDSIGHT_API_KEY });
const service = await client.getVersion({ signal: AbortSignal.timeout(5000) });
assert.equal(service.api_version, '1.3.1');
const id = randomUUID();
const bank = backend.bank('personal', 'hindsight-smoke-A-' + id);
const other = backend.bank('personal', 'hindsight-smoke-B-' + id);
const question = '帮我准备下次例会提纲，开头先讲什么？';
try {
  await backend.retain(bank, id, '准备周会材料时，先列需要我拍板的事项。', '1');
  assert.ok((await backend.recall(bank, question, [id])).some(hit => hit.id === id && hit.version === '1'));
  await backend.retain(other, id, '汇报采购时，优先讲待签合同。', '1');
  assert.ok((await backend.recall(other, question)).every(hit => !hit.text.includes('拍板')));
  await backend.retain(bank, id, '准备周会材料时，先列交付风险。', '2');
  const corrected = await backend.recall(bank, question, [id]);
  assert.ok(corrected.some(hit => hit.version === '2' && hit.text.includes('交付风险')));
  assert.ok(corrected.every(hit => hit.id === id && hit.version === '2'));
  await backend.forget(bank, id);
  assert.deepEqual(await backend.recall(bank, question, [id]), []);
  console.log(JSON.stringify({ service: service.api_version, bank, document: id,
    verified: ['retain', 'recall', 'account-isolation', 'correct', 'forget'] }));
} finally {
  await backend.forget(bank, id);
  await backend.forget(other, id);
}
