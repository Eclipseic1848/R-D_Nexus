import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { makeBusinessReplay, noteBusinessReplayEdit } from '../../server/assistants/business-replay.mjs';
import { digest } from '../../server/index.mjs';
import { evaluateHistory, historyErrors } from '../../scripts/agent-eval/history.mjs';
import { replayTrace } from '../../scripts/agent-eval/traces.mjs';

const sdk = (role, content, extra) => ({ type: 'message', message: { role, content: JSON.stringify(content), ...extra } });
const ask = content => sdk('user', content);
const answer = content => sdk('assistant', content, { stopReason: 'stop' });

test('历史四类模型用原输入核对业务约束，缺旧依据不算通过', async () => {
  const revision = { baseline: { id: 'r1' }, candidate: { id: 'r2' }, impactTypes: ['Task'] };
  const cases = [
    ['project-execution', { project: { id: 'p1' }, task: { id: 't1', delayed: true, blocked: false } },
      { assessment: '任务延期', suggestion: '核对下一批原件' }, { assessment: '任务延期' }],
    ['requirement-change-impact', revision, { summary: '新增批次', suggestions: { Task: '核对批次' } },
      { summary: '新增批次', suggestions: { Report: '维护报告' } }],
    ['inspection-rectification', { finding: { id: 'f1' }, inspection: { id: 'i1' }, evidence: [] },
      { title: '整改顺序', requirements: '先校准', verification: '逐件复验' }, { title: '整改顺序', requirements: '先校准' }],
    ['product-version-planning', { source: { revision: { id: 'r2' } }, reference: '已发布', target: '拟发布' },
      { reply: '候选版补齐', items: [{ title: '导出', status: 'gap', evidence: [{ sourceId: 'd1', quote: '本版未支持导出' }] }] },
      { reply: '候选版补齐', items: [{ title: '导出', status: 'gap', evidence: [{ sourceId: 'd1', quote: '本版已支持导出' }] }] }],
  ];
  const tool = 'read_version_evidence', docs = { documents: [{ id: 'd1', text: '本版未支持导出。', proof: 'version' }] };
  const evidence = [{ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tool', name: tool }] } },
    sdk('toolResult', docs, { toolCallId: 'tool', toolName: tool })];
  for (const [type, input, good, bad] of cases) {
    const tools = type === 'product-version-planning' ? evidence : [];
    const counts = await replayTrace([ask(input), ...tools, answer(good), ask(input), ...tools, answer(bad), ask({}), answer(good)], type);
    assert.equal(counts.businessContractPassed, 1, type);
    assert.equal(counts.businessCandidateRejected, 1, type);
    assert.equal(counts.businessEvidenceMissing, 1, type);
  }
});

test('新业务回执只保存指纹和来源版本，报告区分来源变化、旧回执与已存结果改动', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-business-history-'));
  const db = new DatabaseSync(join(dir, 'snapshot.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE assistant_threads(username TEXT, json TEXT);
    CREATE TABLE records(json TEXT);
    CREATE TABLE users(username TEXT,name TEXT,role TEXT,personId TEXT,managementOrgId TEXT,active INTEGER,expiresAt INTEGER);
    INSERT INTO users VALUES('staff','经办人','admin','p',NULL,1,NULL);`);
  const user = { role: 'admin', personId: 'p' }, capability = 'inspection.rectify';
  const source = { id: 'f1', type: 'InspectionFinding', version: 3, data: {} };
  const reply = { role: 'assistant', content: '不可出现在统计结果中的评测原话',
    inspectionRectification: { finding: { id: source.id }, recommendation: { verification: '逐件复验' } } };
  const receipt = version => makeBusinessReplay({ capability, user, reply, digest, records: [{ ...source, version }], sourceIds: [source.id] });
  assert.doesNotMatch(JSON.stringify(receipt(3)), /不可出现在统计结果中的评测原话|逐件复验/u);
  const edited = { ...reply, businessReplay: receipt(3), inspectionRectification: { ...reply.inspectionRectification,
    recommendation: { verification: '复查最后一批' } } };
  noteBusinessReplayEdit(capability, edited, digest);
  db.prepare('INSERT INTO records VALUES(?)').run(JSON.stringify(source));
  for (const response of [reply, { ...reply, businessReplay: receipt(3) }, { ...reply, businessReplay: receipt(1) },
    { ...reply, businessReplay: receipt(3), content: '改动终稿' }, edited]) {
    db.prepare("INSERT INTO assistant_threads VALUES('staff', ?)").run(JSON.stringify({ capabilityId: capability,
      messages: [{ role: 'user', content: '拟订整改' }, response] }));
  }
  const report = evaluateHistory(join(dir, 'snapshot.sqlite'));
  assert.deepEqual(report.businessReplay[capability],
    { legacyNoReceipt: 1, recordedBasisMatched: 1, sourcesChanged: 1, storedResultChanged: 1, humanEditedBasisMatched: 1 });
  assert.equal(historyErrors(report).length, 1);
  assert.doesNotMatch(JSON.stringify(report), /逐件复验|拟订整改|staff|f1/u);
});
