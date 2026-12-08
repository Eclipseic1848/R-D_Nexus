import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { evaluateHistory, historyErrors } from '../../scripts/agent-eval/history.mjs';
import { assistantReply } from '../../server/assistants/assistant.mjs';
import { makeReplayReceipt } from '../../server/assistants/assistant-replay.mjs';
import { digest } from '../../server/index.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rd-agent-history-'));
  const path = join(dir, 'isolated.sqlite');
  const db = new DatabaseSync(path);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`CREATE TABLE assistant_threads(username TEXT,json TEXT);
    CREATE TABLE records(json TEXT); CREATE TABLE audit(action TEXT,result TEXT,detail TEXT,subject TEXT DEFAULT '');
    CREATE TABLE users(username TEXT,name TEXT,role TEXT,personId TEXT,managementOrgId TEXT,active INTEGER,expiresAt INTEGER)`);
  return { path, db };
}

test('历史命令区分旧轮次、来源更新、回执损坏、已存终稿变化和未知会话', t => {
  const { path, db } = fixture(t);
  const user = { id: 'owner', role: 'admin', personId: 'P' };
  db.prepare("INSERT INTO users VALUES('owner','经办人','admin','P',NULL,1,NULL)").run();
  db.prepare('INSERT INTO records VALUES(?)').run(JSON.stringify({ id: 'R', type: 'Requirement', version: 2, data: { nameZh: '需求' } }));
  const question = { role: 'user', content: '核对需求关联' };
  const reply = { role: 'assistant', content: '核对结果', references: [] };
  const capabilityId = 'requirement.impact';
  const receipt = makeReplayReceipt({ args: { capabilityId, contextId: 'R', asOf: '2026-11-28', user,
    records: [{ id: 'R', version: 1 }] }, reply, sourceIds: [], digest });
  const row = db.prepare("INSERT INTO assistant_threads VALUES('owner',?)");
  const set = result => {
    db.exec('DELETE FROM assistant_threads');
    row.run(JSON.stringify({ capabilityId, contextId: 'R', messages: [question, result] }));
  };
  const cli = () => spawnSync(process.execPath,
    ['scripts/agent-eval/history.mjs', '--database', path], { encoding: 'utf8' });
  set({ ...reply, replay: receipt });
  const errors = () => historyErrors(evaluateHistory(path));
  assert.deepEqual(errors(), []);
  assert.deepEqual(evaluateHistory(path).recordedReplay[capabilityId], { sourcesChanged: 1 });
  set({ ...reply, content: '被改过的存档', replay: receipt });
  assert.equal(cli().status, 1);
  assert.deepEqual(evaluateHistory(path).recordedReplay[capabilityId], { storedResultChanged: 1 });
  for (const replay of [null, {}, { ...receipt, capabilityId: '缺少类型定义' }, { ...receipt, scope: null },
    { ...receipt, catalogVersion: '' }, { ...receipt, output: null }, { ...receipt, fields: [] },
    { ...receipt, reads: [{ fields: {}, fingerprint: '' }] }]) {
    set({ ...reply, replay });
    assert.equal(errors().length, 1);
    assert.deepEqual(evaluateHistory(path).recordedReplay[capabilityId], { evidenceMissing: 1 });
  }
  set(reply);
  assert.deepEqual(errors(), []);
  row.run(JSON.stringify({ kind: '未识别的会话结构' }));
  assert.equal(cli().status, 1);
});

test('逐轮回执中的执行失败计入报告，后续可重算的记录仍能完成', t => {
  const { path, db } = fixture(t);
  const user = { id: 'owner', role: 'admin', personId: 'P' };
  db.prepare("INSERT INTO users VALUES('owner','经办人','admin','P',NULL,1,NULL)").run();
  const capabilityId = 'ops.brief';
  const args = { capabilityId, user, records: [], asOf: '2026-11-28', fields: {} };
  const reply = { role: 'assistant', content: '经营核对结果', references: [] };
  const replay = makeReplayReceipt({ args, reply, sourceIds: [], digest });
  for (const message of ['第一轮', '第二轮']) {
    db.prepare("INSERT INTO assistant_threads VALUES('owner',?)").run(JSON.stringify({
      capabilityId, messages: [{ role: 'user', content: message }, { ...reply, replay }],
    }));
  }
  const report = evaluateHistory(path, { executeRule: ({ message }) => {
    if (message === '第一轮') throw new Error('内部异常明细');
    return reply;
  } });
  assert.deepEqual(report.recordedReplay[capabilityId], { executionError: 1, reconstructed: 1 });
  assert.ok(historyErrors(report).some(line => line.includes(capabilityId) && line.includes('1')));
  assert.equal(JSON.stringify(report).includes('内部异常明细'), false);
});

test('历史评测从只读快照执行规则，分开缺原输入、模型存档、已删除与无生成记录', t => {
  const { path, db } = fixture(t);
  const privateValue = '不应写进聚合的私人内容';
  const put = input => db.prepare('INSERT INTO assistant_threads VALUES(?,?)').run(privateValue, JSON.stringify(input));
  db.prepare("INSERT INTO users VALUES(?,?,'admin','tester',NULL,1,NULL)").run(privateValue, privateValue);
  db.prepare('INSERT INTO records VALUES(?)').run(JSON.stringify({ id: 'R', type: 'Requirement', version: 1, data: { nameZh: '需求' } }));
  const question = { role: 'user', content: privateValue };
  const answer = { role: 'assistant', content: '「需求」暂无关联记录。', references: [{ id: 'R', name: '需求', type: 'Requirement' }] };
  const thread = { capabilityId: 'requirement.impact', contextId: 'R', messages: [question, answer] };
  put(thread);
  put({ ...thread, messages: [question, { ...answer, content: '以前的结果' }] });
  put({ ...thread, messages: [question, { ...answer, businessReadIds: [] }] });
  put({ ...thread, capabilityId: 'requirement.draft' });
  put({ kind: 'assistant-run', capabilityId: 'governance.note', input: {}, result: { note: '已整理' } });
  put({ kind: 'indicator-inquiry', response: { question: privateValue, answer: '已答复' } });
  put({ kind: 'requirement-analysis', messages: [question], feedbackIds: ['F'] });
  put({ kind: 'requirement-analysis', messages: [{ ...question, id: 'U' }, answer],
    analysis: { requirements: [{ id: 'R1', title: '核对摘要', evidence: [
      { sourceId: 'U', quote: privateValue }, { sourceId: 'outside', quote: '另一个来源' }, { sourceId: 'U', quote: '来源不含此句' },
    ] }] } });
  put({ kind: 'workbench', messages: [question] });
  put({ kind: 'deleted-thread' });
  put({ kind: 'unknown-' + privateValue });
  db.prepare('INSERT INTO assistant_threads VALUES(?,?)').run(privateValue, '{');
  const audit = db.prepare("INSERT INTO audit(action,result,detail) VALUES('assistant.model.run',?,?)");
  audit.run('成功', '模型调用耗时 121 毫秒，' + privateValue);
  audit.run('失败', '模型调用耗时 322 毫秒');
  audit.run('失败', '模型调用耗时 238 毫秒，失败分类 输出格式，CoreMind 2.4.0');
  audit.run('失败', '模型调用耗时 91 毫秒，失败分类 ' + privateValue);
  audit.run('失败', '模型调用耗时 100 毫秒，失败分类 模型服务暂时异常，CoreMind 2.4.0');
  db.close();
  const digest = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const original = digest();
  const report = evaluateHistory(path);
  assert.equal(digest(), original);
  assert.equal(report.rows, 12);
  assert.equal(report.deleted, 1);
  assert.equal(report.unknown, 1);
  assert.equal(report.malformed, 1);
  assert.deepEqual(report.storedContract, { valid: 7, invalid: 1, pending: 1 });
  assert.deepEqual(report.analysisEvidence, { exactQuote: 1, sourceUnavailable: 1, quoteNotInStoredSource: 1 });
  assert.deepEqual(report.ruleReplay, { matched: 1, differentOnCurrentSnapshot: 1, unavailableModelOrUnpaired: 1 });
  assert.equal(report.unavailableTurns.originalFormOrModeNotRetained, 1);
  assert.deepEqual(report.modelCallAudit, { succeeded: 1, failed: 4, unknown: 0, measured: 5, p50Ms: 121, p95Ms: 322,
    failureClasses: { 历史未分类: 2, 输出格式: 1, 模型服务暂时异常: 1 } });
  assert.ok(!JSON.stringify(report).includes(privateValue));
});

test('错误的反馈来源列表计为损坏终态，仍处理后续的有效历史', t => {
  const { path, db } = fixture(t);
  const put = db.prepare("INSERT INTO assistant_threads VALUES('owner',?)");
  const messages = [{ role: 'user', content: '反馈原话' }];
  for (const feedbackIds of ['F', [null], ['F']]) {
    put.run(JSON.stringify({ kind: 'requirement-analysis', messages, feedbackIds }));
  }
  put.run(JSON.stringify({ kind: 'indicator-inquiry', response: { question: '来源', answer: '已核对' } }));
  const report = evaluateHistory(path);
  assert.deepEqual(report.storedContract, { valid: 1, invalid: 2, pending: 1 });
  assert.ok(historyErrors(report).length);
});

test('核验运行时原指纹，按原项目周和申报对象重新计算办理依据，分开缺失与不匹配', t => {
  const { path, db } = fixture(t);
  const add = thread => db.prepare('INSERT INTO assistant_threads VALUES(?,?)').run('owner', JSON.stringify(thread));
  const row = (id, type, data) => ({ id, type, data: { nameZh: id, ownedBy: 'owner', ...data }, version: 1 });
  db.prepare("INSERT INTO users VALUES('owner','主管','manager','owner',NULL,1,NULL)").run();
  for (const entity of [row('P', 'Project'), row('A', 'ApplicationCase', { applicationSubject: 'S' }), row('S', 'SoftwareCopyright')]) {
    db.prepare('INSERT INTO records VALUES(?)').run(JSON.stringify(entity));
  }
  // 独立固定向量：UTF-8 SHA-256([{"text":"核对"},["A","B"],{"rows":[{"description":"核对原件","hours":1.5}]}])。
  const input = { text: '核对' }, fingerprint = 'd17bfc5a2644e676dbfa527dd5a2b2f6092bed9fa65431429f9288b30c36bc96';
  const run = { kind: 'assistant-run', capabilityId: 'work-report.organize', sourceIds: ['A','B'], input, fingerprint };
  const result = { rows: [{ id: '生成的行号', description: '核对原件', hours: 1.5 }], replyMeta: { id: '保存后生成的用量回执' } };
  add({ ...run, result });
  add({ ...run, result: { ...result, rows: [{ ...result.rows[0], id: '另一个行号' }] } });
  add({ ...run, sourceIds: ['A'], result });
  add({ ...run, input: { text: '另一项提交' }, result });
  add({ ...run, result: { rows: [{ ...result.rows[0], hours: 2 }] } });
  add({ ...run, result, sourceIds: undefined });
  const archived = { kind: 'assistant-run', result: { description: '仅作来源复核' } };
  add({ ...archived, capabilityId: 'project-weekly-review', contextId: 'P:2024-02-26',
    input: { basisToken: '2fae9b0fd3677a7403eabcbfe672ca1b0c35897bf05b641f168a92a11b42fb9e' } });
  add({ ...archived, capabilityId: 'application.note', contextId: 'A',
    input: { basisToken: '332e42a38d3577c592d6265a61d50d4f33844b6e8caa9bfead65f9249410dc18' } });
  add({ ...archived, capabilityId: 'application.note', contextId: 'A', input: { basisToken: '已变更的依据' } });
  add({ ...archived, capabilityId: 'application.note', contextId: 'A', input: {} });
  db.close();
  const report = evaluateHistory(path, { seeded: true });
  assert.deepEqual(report.runFingerprint, { matched: 2, mismatch: 3, invalidReceipt: 1, notRecorded: 4 });
  assert.deepEqual(report.runBasisReplay, { matched: 2, differentOnCurrentSnapshot: 1, unavailableParameters: 1 });
});

test('跨 UTC 日期的简报用当时的上海日期复算，语料摘要只取当前执行的正文和引用', t => {
  const { path, db } = fixture(t);
  db.prepare("INSERT INTO users VALUES('owner','经办人','admin','owner',NULL,1,NULL)").run();
  const origin = { createdAt: '2024-02-28T18:00:00Z', role: 'assistant', references: [],
    content: '截至 2024-02-29 的经营概况：本月已发布指标 0 项，目标 0 项，在管项目 0 项。\n本月暂无指标观测。' };
  const history = { id: 'thread', capabilityId: 'ops.brief', messages: [{ role: 'user', id: 'turn', content: '本月简报' }, origin] };
  db.prepare("INSERT INTO assistant_threads VALUES('owner',?)").run(JSON.stringify(history));
  const first = evaluateHistory(path);
  assert.deepEqual(first.ruleReplay, { matchedWithHistoricalDate: 1 });
  assert.match(first.ruleOutputDigest, /^[0-9a-f]{64}$/u);
  assert.equal(first.ruleOutputDigest, evaluateHistory(path).ruleOutputDigest);
  const dates = [];
  const candidate = evaluateHistory(path, { executeRule: args => {
    dates.push(args.asOf);
    return assistantReply(args);
  } });
  assert.deepEqual(dates, [undefined, '2024-02-29']);
  assert.equal(candidate.ruleOutputDigest, first.ruleOutputDigest);
  origin.content = '一份不同的原始归档';
  db.prepare('UPDATE assistant_threads SET json=?').run(JSON.stringify(history));
  const changedOriginal = evaluateHistory(path);
  assert.deepEqual(changedOriginal.ruleReplay, { differentOnCurrentSnapshot: 1 });
  assert.equal(changedOriginal.ruleOutputDigest, first.ruleOutputDigest);
  db.prepare('INSERT INTO records VALUES(?)').run(JSON.stringify({ id:'P', type:'Project', version:1, data:{nameZh:'项目'} }));
  assert.notEqual(evaluateHistory(path).ruleOutputDigest, first.ruleOutputDigest);
  db.close();
});
