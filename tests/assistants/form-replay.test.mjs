import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantReply } from '../../server/assistants/assistant.mjs';
import { makeReplayReceipt, replayRecordedTurn } from '../../server/assistants/assistant-replay.mjs';
import { digest } from '../../server/index.mjs';

const user = { personId: 'P', role: 'admin' };
const row = (id, type, data = {}) => ({ id, type, version: 1, data: { nameZh: id, ...data } });
const records = [row('P', 'Person'), row('J', 'Project'), row('T', 'Task'),
  row('Q', 'Quote', { hasCustomer: 'C' }), row('A', 'Contract', { hasCustomer: 'C' }),
  row('B', 'Contract', { hasCustomer: 'C' }), row('L', 'QuoteLine', { quoteLineOf: 'Q' })];
const canRead = () => true;
const question = { content: '整理本次工作' };

for (const [capabilityId, contextId, fields] of [
  ['requirement.draft', 'J', { acceptanceCriteria: '交付 2 份清单' }],
  ['project.tasks', 'J', { taskTitles: '1. 1. 标题\n2. 复核' }],
  ['daily.compose', 'T', { effortValue: '0.25' }],
  ['contract.quote-diff', 'Q', { counterpartId: 'B' }],
]) test(capabilityId + ' 只回放必要参数，按业务日复算并独立核对输入和结果', () => {
  const args = { user, capabilityId, contextId, fields: { ...fields, unused: '不应保存' }, records,
    asOf: '2024-02-29', message: question.content, canRead, canWrite: canRead };
  const original = assistantReply(args);
  const record = reply => makeReplayReceipt({ args, reply, sourceIds: reply.references.map(r => r.id), digest });
  const receipt = JSON.parse(JSON.stringify(record(original)));
  const check = changes => replayRecordedTurn({ receipt, original, question, owner: user, records,
    canRead, canWrite: canRead, digest, ...changes });
  assert.equal(check(), 'reconstructed');
  assert.equal(receipt.version, 3);
  assert.ok(!JSON.stringify(receipt).includes('不应保存'));
  assert.equal(check({ question: { content: '其他输入' } }), 'evidenceMissing');
  assert.equal(check({ canRead: () => false }), 'permissionChanged');
  assert.equal(check({ records: records.map(r => r.id === contextId ? { ...r, version: 2 } : r) }), 'sourcesChanged');
  const changed = structuredClone(original);
  if (original.proposal) {
    if (capabilityId === 'daily.compose') assert.equal(original.proposal.operations[0].data.reportedDate, args.asOf);
    changed.proposal.operations[0].data.nameZh = '误改';
    original.proposal.status = 'applied';
    assert.equal(check(), 'reconstructed');
  } else changed.references = changed.references.filter(ref => ref.id !== 'B');
  assert.equal(check({ original: changed }), 'storedResultChanged');
  // 即使回执与错误结果同时生成，仍能从输入核出被替换的任务或比对对象。
  if (capabilityId === 'project.tasks' || capabilityId === 'contract.quote-diff')
    assert.equal(check({ original: changed, receipt: record(changed) }), 'contractMismatch');
});
