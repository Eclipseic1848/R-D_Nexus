import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evaluateTraces, replayTrace } from '../../scripts/agent-eval/traces.mjs';
import { coverageMatches } from '../../scripts/agent-eval/live-design.mjs';
import { generateTestDesign } from '../../server/quality/test-design.mjs';

const event = message => ({ type: 'message', message });
const input = value => event({ role: 'user', content: typeof value === 'string' ? value : JSON.stringify(value) });
const calls = (...pairs) => event({ role: 'assistant', stopReason: 'toolUse',
  content: pairs.map(([id, name]) => ({ type: 'toolCall', id, name, arguments: {} })) });
const result = (id, name, body, isError = false) => event({ role: 'toolResult', toolCallId: id, toolName: name, isError,
  content: [{ type: 'text', text: JSON.stringify(body) }] });
const final = value => event({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

test('按原轮次的工具编号和名称配对，纠正格式保留已读段落，失败工具结果不提供证据', async () => {
  const counts = await replayTrace([
    input({ question: '查依据' }), calls(['a','search_knowledge'], ['b','read_knowledge_source']),
    result('b','read_knowledge_source', { passages: [{ id: 'bad', excerpt: '失败内容' }] }, true),
    result('a','search_knowledge', { passages: [{ id: 'S7', excerpt: '已登记' }] }),
    final('{"缺少后半段":'), input('请按原格式重新输出。'),
    final({ status: 'answered', sourceIds: ['S7'], answer: ['已', '登记'] }),
    input({ question: '第二轮' }), calls(['a','read_knowledge_source']),
    result('a','search_knowledge', { passages: [{ id: 'S7', excerpt: '配对不符' }] }),
    final({ status: 'answered', sourceIds: ['S7'], answer: '该段未读' }),
    input({ question: '纠正引用', availablePassages: [{ id: 'S9', excerpt: '原文短句' }] }),
    final({ status: 'answered', sourceIds: ['S9'], answer: '已对照' }),
  ], 'knowledge-search');
  assert.equal(counts.requests, 3);
  assert.equal(counts.formatRetries, 1);
  assert.equal(counts.pairedToolResults, 2);
  assert.equal(counts.erroredToolResults, 1);
  assert.equal(counts.turnsWithToolErrorAndParsedFinal, 1);
  assert.equal(counts.callsWithoutResult, 1);
  assert.equal(counts.resultsWithoutCall, 1);
  assert.equal(counts.toolNameMismatch, 1);
  assert.equal(counts.knowledgeCitedPassagesVerified, 2);
  assert.equal(counts.knowledgeCitesUnseenPassage, 1);
  assert.equal(counts.knowledgeContractPassed, 2);
  assert.equal(counts.knowledgeContractFailed, 1);
});

test('格式纠正不能给上一次运行未完成的工具补发回执', async () => {
  const counts = await replayTrace([
    input({ question: '查知识原文' }), calls(['a', 'search_knowledge']),
    input('请重新返回业务结果。'),
    result('a', 'search_knowledge', { passages: [{ id: 'old', excerpt: '孤立的回执' }] }),
    calls(['a', 'search_knowledge']), result('a', 'search_knowledge', { passages: [{ id: 'new', excerpt: '已配对的原文' }] }),
    final({ status: 'answered', sourceIds: ['old', 'new'], answer: '本次核对的出处。' }),
  ], 'knowledge-search');
  assert.equal(counts.requests, 1);
  assert.equal(counts.pairedToolResults, 1);
  assert.equal(counts.callsWithoutResult, 1);
  assert.equal(counts.resultsWithoutCall, 1);
  assert.equal(counts.knowledgeCitedPassagesVerified, 1);
  assert.equal(counts.knowledgeCitesUnseenPassage, 1);
});

test('变更追问按出处、答复和办理结果解析，并将缺终稿的报错工具单列', async () => {
  const message = '[出处]\n{"sourceIds":["R1"]}\n[答复]\n请确认修订。\n[办理结果]\n{"changes":{}}';
  const counts = await replayTrace([
    input({ history: [], facts: {}, sources: [{ id: 'R1' }] }), final(message),
    input({ history: [], facts: {} }), calls(['c','read_review_record']), result('c','read_review_record', {}, true),
  ], 'requirement-change-impact');
  assert.equal(counts.reviewShapePassed, 1);
  assert.equal(counts.invalidFinal, 1);
  assert.equal(counts.turnsWithToolErrorAndNoFinal, 1);
});

test('测试设计按原验收条件逐字核对，覆盖项必须对得上步骤和预期', async () => {
  const counts = await replayTrace([input({ revision: { acceptanceCriteria: '超时后可以重试' }, scenarios: [{ id: 1, quote: '超时' }] }),
    final({ cases: [
      { title: '超时处理', quote: '超时后可以重试', steps: ['触发超时'], expected: ['显示重试'], coverage: [
        { scenarioId: 1, step: '触发超时', expected: '重试' }, { scenarioId: 7, step: '错误', expected: '重试' }] },
      { title: '错误条件', quote: '从来没有断开', steps: '检查', expected: '通过' },
    ] })], 'test-design');
  assert.equal(counts.testCasesWithOriginalQuoteAndSteps, 1);
  assert.equal(counts.testCasesRejected, 1);
  assert.equal(counts.testCoverageVerified, 1);
  assert.equal(counts.testCoverageClaimed, 2);
  assert.equal(counts.testDesignContractPassed, 1);
});

test('项目计划逐条匹配本轮说明与成功的工具回执，缺少原文和引文不存在分别统计', async () => {
  const counts = await replayTrace([
    input({ turns: [{ id: 'u', role: 'user', content: '安排15人时' }] }), calls(['a', 'read_project_source']),
    result('a', 'read_project_source', { documents: [{ id: 'p', text: '提交正式回执' }] }),
    final({ plan: { milestones: [], tasks: [{ evidence: [
      { sourceId: 'u', quote: '15人时' }, { sourceId: 'p', quote: '正式回执' },
      { sourceId: 'p', quote: '旧版回执' }, { sourceId: 'missing', quote: '没有快照' },
    ] }] } }),
  ], 'project-planning');
  assert.equal(counts.planningQuotesVerified, 2);
  assert.equal(counts.planningQuotesNotInOriginal, 1);
  assert.equal(counts.planningQuotesWithoutOriginalInTurn, 1);
});

test('只打开现存业务回执所指向的原会话，已删除回执不进入缺日志统计', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-eval-traces-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE assistant_threads(json TEXT)');
  const save = (kind, sessionId) => db.prepare('INSERT INTO assistant_threads VALUES(?)').run(JSON.stringify({
    kind, runtime: { framework: 'CoreMind', sessionId } }));
  save('deleted-thread', 'a'.repeat(32));
  save('project-planning', 'b'.repeat(32));
  db.close();
  const { counts } = await evaluateTraces(file, dir);
  assert.equal(counts.sessions, 1);
  assert.equal(counts.missing, 1);
});

test('损坏的业务会话和错型草稿单独计数，仍读取后续有效 SDK 回执', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-eval-mixed-traces-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.sqlite'), db = new DatabaseSync(file);
  db.exec(`CREATE TABLE assistant_threads(username TEXT,json TEXT);
    CREATE TABLE users(username TEXT,name TEXT,role TEXT,personId TEXT,managementOrgId TEXT,active INTEGER,expiresAt INTEGER);
    INSERT INTO users VALUES('actor','经办人','admin','p',NULL,1,NULL);
    CREATE TABLE records(json TEXT)`);
  const put = db.prepare("INSERT INTO assistant_threads VALUES('actor',?)");
  for (const raw of ['{', 'null', '[]', JSON.stringify({ capabilityId: 'test.design', messages: {} })]) put.run(raw);
  const id = 'c'.repeat(32), folder = join(dir, id, 'sessions');
  put.run(JSON.stringify({ kind: 'workbench', runtime: { framework: 'CoreMind', sessionId: id } }));
  db.close();
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, id + '.jsonl'), [{ kind: 'header', id }, input({ question: '后续轮次' }), final({ answer: '完成' })]
    .map(entry => JSON.stringify(entry)).join('\n'), 'utf8');
  const report = await evaluateTraces(file, dir);
  assert.equal(report.counts.invalidThread, 3);
  assert.equal(report.counts.draftReadError, 1);
  assert.equal(report.counts.read, 1);
  assert.equal(report.counts.parsed, 1);
});

test('同轮计划核对每项最终引文，早期或已经人工确认的草稿不会冒充模型终态', async () => {
  const tool = 'read_project_source', source = { id: 'p', text: '完成薄膜标定并复核 3 个样片。' };
  const evidence = quote => ({ sourceId: 'p', quote });
  const draft = { key: 'calibrate', title: '薄膜标定', evidence: [evidence('完成薄膜标定'), evidence('复核 9 个样片')] };
  const plan = { tasks: [{ ...draft, evidence: [evidence('完成薄膜标定'), evidence('复核 3 个样片')] }], milestones: [] };
  const entries = ['old', 'latest'].flatMap(id => [input({ turns: [{ id, role: 'user', content: '请核对标定' }] }),
    calls([id, tool]), result(id, tool, { documents: [source] }), final({ plan: { tasks: [draft], milestones: [] } })]);
  for (const humanEdited of [false, true]) {
    const counts = await replayTrace(entries, 'project-planning', { userTurnId: 'latest', plan, humanEdited });
    assert.equal(counts.planDraftWithoutSameTurn, 1);
    assert.equal(counts.planDraftCompared, 1);
    assert.equal(counts.planFinalQuotesVerified, 2);
    assert.equal(counts.planRawQuotesRetained, 1);
    assert.equal(counts.planRawQuotesAbsent, 1);
    assert.equal(counts.planFinalQuotesAddedOrCarried, 1);
    assert.equal(counts.planRawNotInOriginalAbsent, 1);
    assert.equal(counts.planRawVerifiedRetained, 1);
    assert.equal(counts.planDraftHumanProcessed || 0, Number(humanEdited));
  }
});

test('按原修订对照测试草稿的保留、纠正和过滤，同时单列无法定位的候选', async () => {
  const revision = { id: 'film-revision', acceptanceCriteria: '过热时暂停；降温后仅重启一次；人工复位。' };
  const scenarios = ['过热时暂停', '降温后仅重启一次', '人工复位'].map((quote, i) => ({ id: i + 1, quote }));
  const first = { scenarioId: 1, step: '升温到阈值', expected: '暂停' };
  const corrected = { scenarioId: 2, step: '降温并重复发出启动信号', expected: '启动计数为 1' };
  const raw = { title: '薄膜烧结炉', quote: '过热时暂停', steps: [first.step, corrected.step].join('\n'),
    expected: '系统暂停；计数器记录启动计数为 1。', coverage: [first, { ...corrected, step: '降温及启动' }, { scenarioId: 3, step: '无此步骤', expected: '手动'}] };
  const design = { revision, scenarios, cases: [{ ...raw, coverage: [first, corrected] }] };
  const events = [input({ revision, scenarios }), final({ cases: [raw] })];
  const counts = await replayTrace(events, 'test-design', { design });
  assert.equal(counts.testDraftCompared, 1);
  assert.equal(counts.testRawClaimsRetained, 1);
  assert.equal(counts.testRawClaimsCorrected, 1);
  assert.equal(counts.testRawClaimsAbsent, 1);
  assert.equal(counts.testFinalScenarios, 3);
  assert.equal(counts.testFinalScenariosWithEvidence, 2);
  assert.equal(counts.testFinalCasesWithOriginalQuoteAndSteps, 1);
  assert.equal(counts.testDraftMissingScenarioEvidence, 1);
  const different = await replayTrace(events, 'test-design', { design: { ...design, revision: { ...revision, id: 'different' } } });
  assert.equal(different.testDraftWithoutSameTurn, 1);
  assert.ok(!different.testDraftCompared);
  const multiple = await replayTrace([...events, ...events], 'test-design', { design });
  assert.ok(!multiple.testDraftCompared);
});

test('实际轨迹入口按现任经办人、显式业务回执、原件可见性筛选；结果仅含计数', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-eval-draft-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'workspace.sqlite'), db = new DatabaseSync(file);
  db.exec(`CREATE TABLE assistant_threads(username TEXT,json TEXT);
    CREATE TABLE records(id TEXT PRIMARY KEY,json TEXT);
    CREATE TABLE audit(action TEXT,subject TEXT,result TEXT);
    INSERT INTO audit VALUES('assistant.review.contract','test.design','成功'),
      ('assistant.review.contract','requirement.change-impact','失败'),('assistant.chat','test.design','成功');
    CREATE TABLE users(username TEXT,name TEXT,role TEXT,personId TEXT,managementOrgId TEXT,active INTEGER,expiresAt INTEGER);
    INSERT INTO users VALUES('operator','经办人','admin','p',NULL,1,NULL),('retired','原经办人','admin','old',NULL,0,NULL);`);
  const revision = { id: 'r', acceptanceCriteria: '接收两次仅登记一条。' }, scenarios = [{ id: 1, quote: revision.acceptanceCriteria }];
  const accepted = { title: '重复接收', steps: '连续接收两次', expected: '登记一条', quote: revision.acceptanceCriteria,
    coverage: [{ scenarioId: 1, step: '连续接收两次', expected: '登记一条' }] };
  db.prepare('INSERT INTO records VALUES(?,?)').run('r', JSON.stringify({ id: 'r', type: 'RequirementRevision', data: { nameZh: '当前修订' } }));
  for (const [owner, refId, number] of [['operator', 'r', 1], ['operator', 'removed', 2], ['retired', 'r', 3]]) {
    const id = String(number).repeat(32), runtime = { framework: 'CoreMind', sessionId: id };
    const thread = { capabilityId: 'test.design', contextId: 'r', messages: [{ role: 'assistant', references: [{ id: refId }],
      runtime, testDesign: { revision, scenarios, cases: [accepted] } }] };
    db.prepare('INSERT INTO assistant_threads VALUES(?,?)').run(owner, JSON.stringify(thread));
    const folder = join(dir, id, 'sessions');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, id + '.jsonl'), [{ kind: 'header', id }, input({ revision, scenarios }), final({ cases: [accepted] })]
      .map(item => JSON.stringify(item)).join('\n'), 'utf8');
  }
  db.close();
  const report = await evaluateTraces(file, dir);
  assert.equal(report.counts.testDraftCompared, 1);
  assert.equal(report.counts.testDraftAllScenariosAnchored, 1);
  assert.equal(report.draftScope.ownerUnavailable, 1);
  assert.equal(report.draftScope.testDraftNotVisible, 1);
  assert.deepEqual(report.outcomes.reviewAudit, { 'test.design': { succeeded: 1 }, 'requirement.change-impact': { failed: 1 } });
  assert.equal(report.outcomes.byType['test-design'].comparableFinal, 1);
  assert.equal(report.outcomes.counts.withoutComparableFinal, 2);
  assert.equal(report.outcomes.counts.testScenarios, 1);
  assert.ok(!report.outcomes.counts.formatRetryRecovered && !report.outcomes.counts.humanRevisionVerified);
  assert.doesNotMatch(JSON.stringify(report), /重复接收|连续接收|经办人|retired|operator/u);
});

test('换用校准记录独立验收：后台去重只留一条仍可能实际提交两次', async () => {
  const criteria = '断网登记校准记录时显示待同步；恢复联网后该记录只提交一次';
  const records = [{ id: 'req', type: 'Requirement', version: 1, data: { nameZh: '校准记录归档' } },
    { id: 'rev', type: 'RequirementRevision', frozen: true, version: 2, data: { nameZh: '归档规则', revisionOfRequirement: 'req', acceptanceCriteria: criteria } }];
  const args = { records, user: { role: 'member', personId: 'operator' }, contextId: 'rev', canRead: () => true, canWrite: () => true };
  for (const [observed, expected, meetsTask] of [
    ['检查归档列表中的校准记录。', '相同校准记录只有一条。', false],
    ['核对本轮接收日志中的提交次数。', '服务端只接收一次该校准记录的提交。', true],
    ['统计服务端收到的全部提交。', '服务端收到两次提交，归档列表只有一条。', false],
    ['核对提交请求计数。', '提交请求计数为 1。', true],
    ['统计实际向服务端发出的校准请求。', '实际向服务端提交的次数为1次。', true],
    ['查看去重前后的计数。', '服务端收到两次提交后仅入库一次。', false],
    ['核对客户端上传和服务端入库。', '客户端发起两次上传，服务端仅接收并入库一次。', false],
  ]) {
    const scenario = { scenarioId: 2, step: observed, expected };
    const row = { title: '离线校准记录恢复后归档', quote: criteria.split('；')[1], steps: '恢复网络连接。\n执行同步操作。\n' + observed,
      expected, coverage: [scenario] };
    const reply = await generateTestDesign(args, { run: async () => ({ value: { cases: [row] } }) });
    const saved = reply.testDesign.cases[0];
    assert.deepEqual(saved.coverage, [scenario]);
    assert.equal(coverageMatches(saved.coverage[0], saved), meetsTask);
  }
});

test('测试设计回放按独立情形保留额外用例，超出常规数量的重复项不占名额', async () => {
  const scenarios = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, quote: '核对字段' + (i + 1) }));
  const cases = scenarios.map(({ id, quote }) => ({
    title: quote, quote, steps: '查看字段' + id, expected: '显示值' + id,
    coverage: [{ scenarioId: id, step: '查看字段' + id, expected: '显示值' + id }],
  }));
  cases.splice(8, 0, cases[0]);
  const counts = await replayTrace([input({ revision: { acceptanceCriteria: scenarios.map(s => s.quote).join('；') },
    scenarios }), final({ cases })], 'test-design');
  assert.equal(counts.testCasesWithOriginalQuoteAndSteps, 10);
  assert.equal(counts.testCoverageVerified, 10);
  assert.equal(counts.testCasesOverLimit, 1);
});
