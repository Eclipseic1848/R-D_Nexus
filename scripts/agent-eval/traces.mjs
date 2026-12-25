import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseModelContent } from '../../server/assistants/coremind-runtime.mjs';
import { fromModelRefText, mapJsonRefs } from '../../server/assistants/coremind-record-refs.mjs';
import { changeMarkdownField, restoreModelText, streamedFields } from '../../server/assistants/model-stream.mjs';
import { analyzeRequirement } from '../../server/requirements/requirement-analysis.mjs';
import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';
import { comparePlanDraft, compareTestDraft, compareTurnOutcomes, planSources } from './draft-outcomes.mjs';
import { draftReader } from './draft-scope.mjs';
import { parseStoredThread } from './history.mjs';
import { checkBusinessTrace } from './business-trace.mjs';

const types = new Map(Object.entries({
  'requirement-analysis': 'requirement-analysis', 'project-planning': 'project-planning',
  'product-version-planning': 'product-version-planning', 'test.design': 'test-design',
  'knowledge.search': 'knowledge-search', 'project.execution': 'project-execution',
  'requirement.change-impact': 'requirement-change-impact', 'inspection.rectify': 'inspection-rectification',
}));
const businessTypes = new Set(['project-execution', 'product-version-planning', 'requirement-change-impact', 'inspection-rectification']);
const increment = (counts, name, by = 1) => { counts[name] = (counts[name] || 0) + by; };
const decoded = value => mapJsonRefs(value, fromModelRefText);
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const contentText = content => typeof content === 'string' ? content :
  Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('') : '';

function collectReceipts(value, visit) {
  if (!value || typeof value !== 'object') return;
  if (value.framework === 'CoreMind' && /^[a-f0-9]{32}$/u.test(value.sessionId)) visit(value.sessionId);
  for (const entry of Object.values(value)) collectReceipts(entry, visit);
}

function toolResultBody(message) {
  if (message.details?.passages || message.details?.documents) return message.details;
  try { return JSON.parse(contentText(message.content)); } catch { return message.details; }
}

function checkKnowledge(turn, value, counts) {
  const passages = new Map();
  let queried = Array.isArray(turn.input.availablePassages), incomplete = false;
  function record(rows) {
    for (const row of rows) {
      if (hasText(row?.id) && hasText(row?.excerpt)) passages.set(row.id, row.excerpt);
      else incomplete = true;
    }
  }
  if (queried) record(turn.input.availablePassages);
  for (const { name, body } of turn.outputs) {
    if (name !== 'search_knowledge' && name !== 'read_knowledge_source') continue;
    if (body?.found === false) continue;
    if (!Array.isArray(body?.passages)) { incomplete = true; continue; }
    queried = true;
    record(body.passages);
  }
  if (incomplete || !['answered', 'not_found', 'clarify'].includes(value.status) || !Array.isArray(value.sourceIds)) {
    increment(counts, 'knowledgeUnsupported'); return;
  }
  const valid = hasText(value.answer) && (value.status !== 'not_found' || queried)
    && (value.status !== 'answered' || value.sourceIds.length > 0);
  let missing = 0;
  for (const id of new Set(value.sourceIds)) {
    if (passages.has(id)) increment(counts, 'knowledgeCitedPassagesVerified');
    else { increment(counts, 'knowledgeCitesUnseenPassage'); missing++; }
  }
  increment(counts, valid && !missing ? 'knowledgeContractPassed' : 'knowledgeContractFailed');
}

function checkTestDesign(input, value, counts) {
  const criteria = input.revision?.acceptanceCriteria;
  if (!hasText(criteria) || !Array.isArray(input.scenarios)) { increment(counts, 'testDesignUnsupported'); return; }
  let accepted = 0;
  for (const row of Array.isArray(value.cases) ? value.cases : []) {
    const valid = hasText(row?.quote) && row.quote.trim().length <= 160 && criteria.includes(row.quote.trim())
      && hasText(row.title) && row.title.trim().length <= 160 && hasText(row.steps) && row.steps.trim().length <= 2000
      && hasText(row.expected) && row.expected.trim().length <= 2000;
    if (!valid) { increment(counts, 'testCasesRejected'); continue; }
    if (accepted >= 8) { increment(counts, 'testCasesOverLimit'); continue; }
    accepted++;
    increment(counts, 'testCasesWithOriginalQuoteAndSteps');
    if (Array.isArray(row.coverage)) {
      increment(counts, 'testCoverageClaimed', row.coverage.length);
      increment(counts, 'testCoverageVerified', verifiedCaseEvidence(row.coverage, row.steps, row.expected, input.scenarios).length);
    }
  }
  increment(counts, accepted ? 'testDesignContractPassed' : 'testDesignContractFailed');
}

function checkPlanEvidence(turn, value, counts) {
  if (!Array.isArray(turn.input.turns) || !Array.isArray(value.plan?.tasks) || !Array.isArray(value.plan?.milestones)) {
    increment(counts, 'planningUnsupported'); return;
  }
  const sources = planSources(turn);
  const normalize = text => text.replace(/\s+/gu, ' ').trim();
  let assessed = false;
  for (const row of [...value.plan.tasks, ...value.plan.milestones]) {
    for (const proof of Array.isArray(row?.evidence) ? row.evidence : []) {
      const original = sources.get(proof?.sourceId);
      if (!hasText(original)) increment(counts, 'planningQuotesWithoutOriginalInTurn');
      else {
        assessed = true;
        increment(counts, hasText(proof.quote) && proof.quote.trim().length >= 3 && normalize(original).includes(normalize(proof.quote))
          ? 'planningQuotesVerified' : 'planningQuotesNotInOriginal');
      }
    }
  }
  increment(counts, assessed ? 'planningTurnsWithComparableQuotes' : 'planningTurnsWithoutComparableQuotes');
}

export async function replayTrace(entries, type, storedDraft, outcomes = {}) {
  const counts = {};
  let turn;
  const candidates = [];
  const snapshots = [];
  function closeToolCalls() {
    for (const calls of turn.pending.values()) increment(counts, 'callsWithoutResult', calls.length);
    turn.pending.clear();
  }
  async function finish() {
    if (!turn) return;
    increment(counts, 'requests');
    const review = Array.isArray(turn.input.history) && Object.hasOwn(turn.input, 'facts');
    const agent = review ? type + '-review' : type;
    const parsed = turn.answer && parseModelContent(turn.answer, changeMarkdownField(agent));
    const fields = review || type === 'knowledge-search' ? ['answer'] : streamedFields(type, undefined, turn.input);
    const value = parsed && restoreModelText(parsed, fields, type);
    if (turn.formatRetry) increment(outcomes, value ? 'formatRetryRecovered' : 'formatRetryUnresolved');
    closeToolCalls();
    if (turn.toolError) increment(counts, value ? 'turnsWithToolErrorAndParsedFinal' : 'turnsWithToolErrorAndNoFinal');
    if (!value) { increment(counts, 'invalidFinal'); return; }
    increment(counts, 'parsed');
    const business = businessTypes.has(type) && checkBusinessTrace(decoded({ input: turn.input, outputs: turn.outputs }), decoded(value), type, review);
    if (business) increment(counts, { passed: 'businessContractPassed', failed: 'businessCandidateRejected',
      evidenceMissing: 'businessEvidenceMissing' }[business]);
    if (business || type === 'test-design' || type === 'project-planning') {
      snapshots.push({ turn: decoded({ input: turn.input, outputs: turn.outputs }), value: decoded(value), review, business });
    }
    if (type === 'knowledge-search') return checkKnowledge(turn, value, counts);
    if (review && ['requirement-change-impact', 'test-design', 'inspection-rectification'].includes(type)) {
      // 追问可引用 facts 以及来源依赖，旧消息只保存部分已授权编号。
      increment(counts, hasText(value.answer) && Array.isArray(value.sourceIds)
        && value.sourceIds.every(id => typeof id === 'string') ? 'reviewShapePassed' : 'reviewShapeFailed');
      return;
    }
    if (type === 'test-design' || type === 'project-planning') {
      if (storedDraft) candidates.push({ turn, value });
      return type === 'test-design' ? checkTestDesign(turn.input, value, counts) : checkPlanEvidence(turn, value, counts);
    }
    if (type !== 'requirement-analysis') {
      if (!business || business === 'evidenceMissing') increment(counts, 'noBusinessOracle');
      return;
    }
    const input = decoded(turn.input);
    if (!Array.isArray(input.sources) || !Array.isArray(input.turns)) {
      increment(counts, 'unsupportedAnalysisInput'); return;
    }
    const sources = new Map(input.sources.map(source => [source.id, source]));
    if (input.turns.some(row => row.sourceId && !sources.has(row.sourceId))) {
      increment(counts, 'missingAnalysisSource'); return;
    }
    const messages = input.turns.map(row => ({ ...row, id: row.sourceId, content: sources.get(row.sourceId)?.text ?? row.content }));
    try {
      const result = await analyzeRequirement({ messages, previousAnalysis: input.previousAnalysis,
        materials: [...input.sources, ...(input.confirmedAssessments || [])] }, {
        run: async () => ({ value: decoded(value) }),
      });
      if (!result.reply || !Array.isArray(result.analysis?.requirements)) throw new Error();
      increment(counts, 'analysisContractPassed');
    } catch { increment(counts, 'analysisContractFailed'); }
  }
  for (const entry of entries) {
    const msg = entry.message;
    if (entry.type !== 'message' || !msg) continue;
    if (msg.role === 'user') {
      let input;
      try { input = JSON.parse(contentText(msg.content)); } catch { /* 同一轮的格式纠正提示是纯文本。 */ }
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        await finish();
        turn = { input, answer: null, pending: new Map(), outputs: [], toolError: false };
      } else if (turn) {
        // 格式纠正沿用已核实的出处，但新运行的回执只能配对本次调用。
        closeToolCalls();
        increment(counts, 'formatRetries');
        // 旧口径把所有纯文本都计为格式重试。新增口径只认适配器实际发出的格式纠正指令。
        if (/^请(?:按原请求的分段格式重新输出本轮答复|重新返回刚才那项业务结果)。/u.test(contentText(msg.content)))
          turn.formatRetry = true;
        else increment(outcomes, 'plainInputUnclassified');
        turn.answer = null;
      }
      else increment(counts, 'unboundInputs');
    }
    if (msg.role === 'assistant' && turn) {
      for (const call of (Array.isArray(msg.content) ? msg.content : []).filter(block => block?.type === 'toolCall')) {
        increment(counts, 'toolCalls');
        if (!hasText(call.id) || !hasText(call.name)) { increment(counts, 'callsWithoutResult'); continue; }
        const names = turn.pending.get(call.id) || [];
        if (names.length) increment(counts, 'duplicatePendingCallIds');
        names.push(call.name);
        turn.pending.set(call.id, names);
      }
      // 工具使用前的助手文字及异常中止都不能充作该轮终稿。
      turn.answer = msg.stopReason === 'stop' ? msg.content : null;
    }
    if (msg.role === 'toolResult') {
      increment(counts, 'toolResults');
      const names = turn?.pending.get(msg.toolCallId);
      const index = names?.indexOf(msg.toolName) ?? -1;
      if (index < 0) {
        increment(counts, 'resultsWithoutCall');
        if (names?.length) increment(counts, 'toolNameMismatch');
        continue;
      }
      names.splice(index, 1);
      if (!names.length) turn.pending.delete(msg.toolCallId);
      increment(counts, 'pairedToolResults');
      if (msg.isError) { increment(counts, 'erroredToolResults'); turn.toolError = true; }
      else turn.outputs.push({ name: msg.toolName, body: toolResultBody(msg) });
    }
  }
  await finish();
  compareTurnOutcomes(type, snapshots, storedDraft, outcomes);
  if (type === 'test-design' && candidates.length) {
    if (candidates.length !== 1) increment(counts, 'testDraftWithoutSameTurn', candidates.length);
    else compareTestDraft(decoded(candidates[0].turn.input), decoded(candidates[0].value), storedDraft, counts);
  } else if (type === 'project-planning' && candidates.length) {
    const matching = candidates.filter(candidate => candidate.turn.input.turns?.findLast?.(row => row?.role === 'user')?.id === storedDraft.userTurnId);
    if (matching.length > 1) increment(counts, 'planDraftWithoutSameTurn', candidates.length);
    else for (const candidate of candidates) comparePlanDraft(decoded(candidate.turn), decoded(candidate.value), storedDraft, counts);
  }
  return counts;
}

export async function evaluateTraces(database, sdkRoot, { onOutcome } = {}) {
  const started = performance.now();
  const db = new DatabaseSync(database, { readOnly: true });
  const sessions = new Map(), drafts = new Map(), draftScope = {};
  const counts = {}, byType = {};
  const outcomes = { counts: {}, byType: {}, reviewAudit: null };
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    // 业务重试另开 SDK 会话，纠正审计不含轮次编号。只汇总审计原数，不按姓名或时间猜测配对。
    if (db.prepare("SELECT count(*) AS n FROM pragma_table_info('audit') WHERE name IN ('action','subject','result')").get().n === 3) {
      outcomes.reviewAudit = {};
      const audit = db.prepare(`SELECT subject, result, count(*) AS n FROM audit WHERE action='assistant.review.contract'
        AND subject IN ('test.design','requirement.change-impact') AND result IN ('成功','失败') GROUP BY subject, result`);
      for (const { subject, result, n } of audit.iterate())
        increment(outcomes.reviewAudit[subject] ??= {}, result === '成功' ? 'succeeded' : 'failed', n);
    }
    const readDrafts = draftReader(db);
    const hasOwner = db.prepare("SELECT name FROM pragma_table_info('assistant_threads') WHERE name='username'").get();
    for (const row of db.prepare(hasOwner ? 'SELECT username,json FROM assistant_threads' : 'SELECT json FROM assistant_threads').iterate()) {
      const thread = parseStoredThread(row.json);
      if (!thread) { increment(counts, 'invalidThread'); continue; }
      if (thread.kind === 'deleted-thread') continue;
      const type = types.get(thread.capabilityId) || types.get(thread.kind) || 'other';
      collectReceipts(thread, id => sessions.set(id, type));
      let threadDrafts;
      try { threadDrafts = readDrafts(thread, row.username, draftScope); }
      catch (error) {
        if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
        increment(counts, 'draftReadError');
        continue;
      }
      for (const [id, draft] of threadDrafts) {
        // 一份 SDK 记录只能对应一个可定位的业务快照。
        drafts.set(id, drafts.has(id) ? null : draft);
      }
    }
  } finally { db.close(); }
  for (const [id, type] of sessions) {
    const group = byType[type] ??= {};
    increment(group, 'sessions');
    try {
      // CoreMind 可能为同一文件建第二个硬链接。只读账号留存回执指向的主文件。
      const lines = readFileSync(join(sdkRoot, id, 'sessions', id + '.jsonl'), 'utf8').trimEnd().split(/\r?\n/u);
      const entries = lines.map(line => JSON.parse(line));
      if (entries[0]?.kind !== 'header' || entries[0].id !== id) { increment(group, 'invalidLog'); continue; }
      const session = {};
      const result = await replayTrace(entries, type, drafts.get(id), session);
      // 只向评测调用方提供不可直接打开业务记录的标识和计数，不写入用户正文或 SDK 原始日志。
      if (session.comparableFinal && onOutcome) onOutcome({
        key: createHash('sha256').update(id).digest('hex').slice(0, 16), type, counts: { ...session },
      });
      for (const [key, n] of Object.entries(session)) {
        increment(outcomes.byType[type] ??= {}, key, n);
        increment(outcomes.counts, key, n);
      }
      increment(group, 'read');
      if (!result.requests) increment(group, 'noRequests');
      for (const [key, n] of Object.entries(result)) group[key] = (group[key] || 0) + n;
    } catch (err) { increment(group, err.code === 'ENOENT' ? 'missing' : 'invalidLog'); }
  }
  for (const group of Object.values(byType)) {
    for (const [key, n] of Object.entries(group)) counts[key] = (counts[key] || 0) + n;
  }
  return { counts, byType, draftScope, outcomes, elapsedMs: Math.round(performance.now() - started) };
}
