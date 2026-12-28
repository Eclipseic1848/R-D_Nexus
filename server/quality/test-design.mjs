import { randomUUID } from 'node:crypto';
import { catalog, isA } from '../ontology/catalog.mjs';
import { approvedRevision } from '../projects/project-planning-workspace.mjs';
import { caseStepLines, verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';
import { modelReplyExample } from '../assistants/coremind-runtime.mjs';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';

export const testDesignCapability = {
  id: 'test.design', label: '测试设计助手', description: '根据已确认修订的验收条件拟订用例。',
  contextTypes: ['RequirementRevision'], fields: [],
};

const quoteHeading = '验收条件原文\n';
const stepsDivider = '\n\n操作步骤\n';
const resultsDivider = '\n\n预期结果\n';
const caseIdPrefix = 'TestCase-';
const defaultCaseCount = 8;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const active = record => record && !record.archived && !record.deleted;
const text = value => typeof value === 'string' ? value.trim() : '';
const titleOf = record => record.data.nameZh || record.id;

function sourceFor(revision, records, user, canRead, canWrite) {
  if (!active(revision) || !approvedRevision(revision, records) || !text(revision.data.acceptanceCriteria) || !canRead(user, revision, records)) return null;
  const requirement = records.find(item => item.id === revision.data.revisionOfRequirement);
  if (!active(requirement) || !isA(requirement.type, 'Requirement') || !canRead(user, requirement, records)) return null;
  const relations = { coversRequirement: [revision.id], tracesRequirement: [requirement.id], ownedBy: user.personId };
  if (!canWrite(user, { id: '', type: 'TestCase', data: relations }, records)) return null;
  return { revision, requirement, relations };
}

export function testDesignRevisionIds(user, records, canRead, canWrite) {
  if (user.role === 'viewer') return [];
  return records.filter(record => record.type === 'RequirementRevision' && sourceFor(record, records, user, canRead, canWrite)).map(record => record.id);
}

function testDesignSource({ contextId, records, user, canRead, canWrite }) {
  if (user.role === 'viewer') fail(403, '请由测试经办人拟订用例');
  const revision = records.find(item => item.id === contextId);
  const source = sourceFor(revision, records, user, canRead, canWrite);
  if (!source) fail(409, '请选择可办理且已确认验收条件的需求修订');
  return source;
}

function editableFields(input) {
  const title = text(input?.title), steps = text(input?.steps), expected = text(input?.expected);
  return title && title.length <= 160 && steps && steps.length <= 2000 && expected && expected.length <= 2000
    ? { title, steps, expected } : null;
}

function verifiedQuote(value, acceptanceCriteria) {
  const quote = text(value);
  return quote && quote.length <= 160 && acceptanceCriteria.includes(quote) ? quote : '';
}

const observationRule = '每项预期应直接证明所验的对象和结果。涉及条件或时点时，分别核对条件成立前后的值，不能用流程成功代替字段核对。';

async function repairCoverage(cases, scopes, scenarios, execute) {
  const repairs = cases.flatMap((item, caseIndex) => {
    // 同一用例中，多项操作只摘了相同的局部结论时，保留操作，分别回查对应的结果。
    // 不同输入可以有同一完整预期，例如两类非法输入都被拒绝。
    const shared = new Set(item.coverage.filter(c => c.expected.trim() !== item.expected.trim()
      && item.coverage.some(other => other.scenarioId !== c.scenarioId && other.expected.trim() === c.expected.trim()))
      .map(c => c.scenarioId));
    item.coverage = item.coverage.filter(c => !shared.has(c.scenarioId));
    return scopes[caseIndex].flatMap(claim => {
      const scenario = scenarios.find(row => row.id === claim?.scenarioId);
      if (!scenario || !text(claim.step) || !text(claim.expected)
        || item.coverage.some(known => known.scenarioId === scenario.id)) return [];
      const [anchored] = verifiedCaseEvidence([{ ...claim, expected: item.expected }], item.steps, item.expected, scenarios);
      const expected = !shared.has(scenario.id) && item.expected.includes(claim.expected) ? claim.expected : '';
      // 单看摘录成立、整份用例却没有该情形，说明多个情形认领了同一行。重新定位时不能预先锁定这一行。
      const conflict = anchored && expected;
      if (conflict && new Set(caseStepLines(item.steps)).size < 2) return [];
      return [{ caseIndex, scenario, step: conflict ? undefined : anchored?.step, expected }];
    });
  });
  if (!repairs.length) return;
  const usage = currentAssistantUsage(), prediction = usage?.prediction;
  let value;
  try {
    ({ value } = await execute({
      assistantId: 'test-design-coverage',
      systemPrompt: '给已有用例定位验收依据。按对应验收情形选择操作整行的行号，并从预期摘录连续原文，保留用词和标点。'
        + observationRule
      + '已经核对的摘录直接沿用。同一用例不同情形必须对应不同操作整行，不能选用无关步骤凑数。找不到匹配的原文就省略该项。不要生成新的操作或预期。'
        + '返回 JSON：{"quotes":[{"index":0,"stepLine":1,"expected":"预期连续原文"}]}。stepLine 从 1 开始。',
      input: repairs.map(({ caseIndex, scenario, step, expected }, index) => ({
        index, caseIndex, scenario: scenario.quote, steps: caseStepLines(cases[caseIndex].steps).map((text, line) => ({ line: line + 1, text })),
        expected: cases[caseIndex].expected,
        ...(step && { verifiedStep: step }), ...(expected && { verifiedExpected: expected }),
      })),
    }));
  } catch {
    currentAssistantStream()?.signal.throwIfAborted();
    return;
  } finally {
    if (usage) usage.prediction = prediction;
  }
  const proposed = cases.map(() => []);
  for (const entry of Array.isArray(value?.quotes) ? value.quotes : []) {
    const source = Number.isInteger(entry?.index) ? repairs[entry.index] : null;
    if (!source) continue;
    const { caseIndex, scenario } = source, item = cases[caseIndex];
    const step = source.step || (Number.isInteger(entry.stepLine) && entry.stepLine >= 1 ? caseStepLines(item.steps)[entry.stepLine - 1] : undefined);
    const [checked] = verifiedCaseEvidence([{ scenarioId: scenario.id, step,
      expected: source.expected || entry.expected }], item.steps, item.expected, scenarios);
    if (checked && !item.coverage.some(claim => claim.scenarioId === checked.scenarioId || claim.step.trim() === checked.step.trim())) {
      proposed[caseIndex].push(checked);
    }
  }
  // 先一起核对再采纳，返回顺序不能决定冲突步骤归谁。
  for (const [index, candidates] of proposed.entries()) {
    const item = cases[index];
    for (const checked of verifiedCaseEvidence(candidates, item.steps, item.expected, scenarios)) {
      if (!item.coverage.some(c => c.scenarioId === checked.scenarioId)) item.coverage.push(checked);
    }
  }
}

function acceptanceScenarios(criteria) {
  const clauses = criteria.split(/[；;。！？\r\n]+/u)
    .map(clause => clause.trim().replace(/^(?:\d+[）.)、]|[（(]\d+[）)])\s*/u, ''));
  const quotes = clauses.flatMap(clause => clause.split(/、|或(?:者)?/u)).map(text).filter(Boolean);
  return [...new Set(quotes)].map((quote, index) => ({ id: index + 1, quote }));
}

function caseOperations(cases, relations) {
  return cases.map(({ id, title, quote, steps, expected }) => ({ kind: 'create', type: 'TestCase', data: {
    entityId: id, nameZh: title, testCaseKey: `TC-${id.slice(caseIdPrefix.length).replaceAll('-', '').slice(0, 12).toUpperCase()}`,
    description: `${quoteHeading}${quote}${stepsDivider}${steps}${resultsDivider}${expected}`,
    ...relations,
  } }));
}

export function testCaseDescriptionForRevision(description, acceptanceCriteria) {
  if (!description?.startsWith(quoteHeading)) return description;
  const index = description.indexOf(stepsDivider, quoteHeading.length);
  if (index === -1 || !description.includes(resultsDivider, index + stepsDivider.length)) return description;
  const quote = description.slice(quoteHeading.length, index);
  return acceptanceCriteria?.includes(quote) ? description : description.slice(index + 2);
}

// 历史评测与新草稿共用原文核对和选取规则。回放时不生成业务编号，也不发起模型调用。
export function selectTestDesignCases(source, value) {
  const rows = Array.isArray(value?.cases) ? value.cases : [];
  const candidates = rows.flatMap(input => {
    const fields = editableFields(input);
    const quote = verifiedQuote(input?.quote, source.revision.acceptanceCriteria);
    if (!fields || !quote) return [];
    const item = { ...fields, quote,
      coverage: verifiedCaseEvidence(input.coverage, fields.steps, fields.expected, source.scenarios) };
    return [{ item, candidates: Array.isArray(input.coverage) ? input.coverage : [] }];
  });
  // 常规数量之外只保留确实补足独立情形的用例，重复结果不占用后续情形的位置。
  const accepted = candidates.slice(0, defaultCaseCount);
  const covered = new Set(accepted.flatMap(({ item }) => item.coverage.map(row => row.scenarioId)));
  for (const candidate of candidates.slice(defaultCaseCount)) {
    if (accepted.length >= source.scenarios.length) break;
    if (!candidate.item.coverage.some(row => !covered.has(row.scenarioId))) continue;
    accepted.push(candidate);
    for (const row of candidate.item.coverage) covered.add(row.scenarioId);
  }
  return { accepted, rejected: rows.length - candidates.length, overLimit: candidates.length - accepted.length };
}

export async function generateTestDesign(args, { run, currentArgs } = {}) {
  const { revision, requirement, relations } = testDesignSource(args);
  const isCurrent = () => {
    const latest = testDesignSource(currentArgs());
    return latest.revision.id === revision.id && latest.revision.version === revision.version
      && latest.requirement.id === requirement.id && latest.requirement.version === requirement.version;
  };
  if (currentArgs) currentAssistantStream()?.setPreviewCheck(isCurrent);
  const source = {
    requirement: { id: requirement.id, title: titleOf(requirement) },
    revision: { id: revision.id, title: titleOf(revision), versionLabel: revision.data.versionLabel || '', acceptanceCriteria: revision.data.acceptanceCriteria },
    scenarios: acceptanceScenarios(revision.data.acceptanceCriteria),
  };
  const id = randomUUID();
  const execute = run ?? (await import('../assistants/coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'test-design', sessionId: id,
    systemPrompt: '你是研发测试设计助手。按需求修订和列出的验收情形拟订可执行用例。通常合并为 1 至 ' + defaultCaseCount + ' 条，需要独立验证更多情形时可按情形各写一条。并列条件分别设计操作和输入，steps 中每行只写一种具体操作和输入。'
      + '逐项核对所有验收情形，分别观察的状态、时点和字段分行写步骤，不要用同一句操作同时验证多个情形。同一用例可以合并情形，每个情形都要有自己的操作和可观察的预期，仅将用例实际验证的情形列入 coverage。'
      + observationRule
      + '状态类用例写清如何建立初始状态、执行操作并观察结果，分别换行。次数、时限和上下限按验收原文的对象实测：步骤说明在哪里计数或计时，预期给出同一对象的数值。'
      + '如果验收限制的是动作次数，请观察该动作的实际发生次数；去重后的记录条数或最终状态无法单独证明次数。'
      + '每条用例先逐字引用 acceptanceCriteria 的连续原文，最长 160 字，再写标题、步骤和预期。coverage 的每条对应 scenarios 中一个情形。'
      + 'coverage.step 从完成后的操作步骤里逐字摘录完整一行，保留用词和标点，expected 必须是本用例预期结果的连续原文。两个情形分别关联不同的具体操作或输入。'
      + '缺少独立步骤或对应预期时省略该条。按下列字段顺序和换行格式输出 JSON：\n'
      + JSON.stringify({ cases: [{ quote: '验收条件的连续原文片段', title: '用例标题',
        steps: JSON.parse(modelReplyExample('填入这个情形的测试数据。\n', '执行相应操作。')),
        expected: JSON.parse(modelReplyExample('说明可观察到的结果，', '以及对应的处理状态。')),
        coverage: [{ scenarioId: 1, step: '逐字摘录 steps 的对应整行', expected: '摘自该用例 expected 的对应结果' }] }] }, null, 2),
    input: source,
  });
  if (currentArgs && !isCurrent()) fail(409, '测试设计依据已有更新，请重新打开');
  const { accepted } = selectTestDesignCases(source, value);
  const cases = accepted.map(({ item }) => ({ id: caseIdPrefix + randomUUID(), ...item }));
  if (!cases.length) fail(502, '未整理出可核对验收条件的用例，请重新拟订');
  await repairCoverage(cases, accepted.map(row => row.candidates), source.scenarios, execute);
  if (currentArgs && !isCurrent()) fail(409, '测试设计依据已有更新，请重新打开');
  return {
    id, role: 'assistant', content: `已拟订 ${cases.length} 条测试用例。`, steps: [], runtime,
    references: [requirement, revision].map(record => ({ id: record.id, name: titleOf(record), type: record.type })),
    testDesign: { ...source, cases },
    proposal: { id: randomUUID(), kind: testDesignCapability.id, status: 'pending', summary: '测试用例草稿',
      operations: caseOperations(cases, relations), catalogVersion: catalog.version, contextId: revision.id,
      preconditions: [{ id: revision.id, version: revision.version }], recordIds: [] },
  };
}

export function prepareTestDesign(args, design, input) {
  const { revision, requirement, relations } = testDesignSource(args);
  if (revision.id !== design.revision.id || requirement.id !== design.requirement.id) fail(409, '适用修订已变更，请重新拟订测试用例');
  const scenarios = design.scenarios || [];
  if (!Array.isArray(input) || !input.length || input.length > design.cases.length + scenarios.length) fail(400, '请保留至少一条测试用例');
  const proposed = new Map(design.cases.map(item => [item.id, item]));
  const supplemental = new Map(scenarios.map(scenario => [`scenario-${scenario.id}`, scenario]));
  const cases = input.map(item => {
    const original = proposed.get(item?.id);
    const scenario = supplemental.get(item?.id);
    if (!original && !scenario) fail(400, '请选择本次拟订的测试用例');
    proposed.delete(item.id);
    supplemental.delete(item.id);
    const fields = editableFields(item);
    if (!fields) fail(400, '请填写用例标题、操作步骤和可观察的预期结果');
    const quote = verifiedQuote(original?.quote || scenario?.quote.slice(0, 160), revision.data.acceptanceCriteria);
    if (!quote) fail(409, '验收条件已更新，请重新拟订测试用例');
    const coverage = scenario
      ? [{ scenarioId: scenario.id, step: fields.steps, expected: fields.expected }]
      : verifiedCaseEvidence(original.coverage, fields.steps, fields.expected, scenarios);
    return { id: original?.id || `${caseIdPrefix}${randomUUID()}`, ...fields, quote, coverage };
  });
  return { cases, operations: caseOperations(cases, relations) };
}

export function testDesignRevision(args, source, fields = {}) {
  const { revision, relations } = testDesignSource(args);
  const design = source.testDesign;
  const cases = fields.cases ? prepareTestDesign(args, design, fields.cases).cases : design.cases;
  const inputIds = (fields.cases || cases).map(item => item.id);
  const included = fields.included ?? design.included ?? inputIds;
  if (!Array.isArray(included) || included.some(id => !inputIds.includes(id))) fail(400, '请选择当前草稿中的用例');
  const selected = cases.filter((item, index) => included.includes(inputIds[index])).map(item => item.id);
  if (!selected.length) fail(400, '请保留至少一条用例');
  return {
    previous: { testDesign: { ...design, cases, included: selected }, operations: caseOperations(cases, relations) },
    facts: { revision: design.revision, requirement: design.requirement, scenarios: design.scenarios, cases },
    format: '按问题答复。如需修订用例，changes 是数组。新增用例给出 title、quote、steps、expected、coverage，quote 必须是验收条件的连续原文。边界情况只把修订已有的行为写为预期；修订未约定的处理方式如实写待确认。需要核对原句时，在本轮调用 read_review_record 再完成改稿。修改既有用例给出 id 及仅需改动的 title、steps、expected 或 coverage。可用 action 标明 add 或 update。只说明本次具体变动，已保留的用例由清单展示。只改预期时不能重写步骤或新增用例。修订操作或预期时同时核对已有 coverage，保留仍有效的对应关系。每个情形要逐字引用不同的操作整行和预期中的连续原文。纯追问返回空数组。' + observationRule,
    apply(changes) {
      if (!Array.isArray(changes)) fail(502, '用例修改内容不完整，请重试');
      if (!changes.length) return null;
      const next = [...cases], included = [...selected], seen = new Set();
      for (const patch of changes) {
        const existing = patch?.id ? cases.find(item => item.id === patch.id) : null;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)
          || Object.keys(patch).some(key => !['action', 'id', 'title', 'quote', 'steps', 'expected', 'coverage'].includes(key))
          || (patch.action !== undefined && patch.action !== (patch.id ? 'update' : 'add'))
          || (patch.id && (!existing || seen.has(patch.id) || (patch.quote && patch.quote !== existing.quote)))) fail(502, '未能定位要修改的用例，请重试');
        if (existing) seen.add(existing.id);
        const updated = editableFields({ ...existing, ...patch });
        const quote = verifiedQuote(existing?.quote || patch.quote, revision.data.acceptanceCriteria);
        if (!updated || !quote) fail(502, '用例缺少可核对的原文、步骤或预期，请重试');
        const item = { id: existing?.id || caseIdPrefix + randomUUID(), ...updated, quote,
          coverage: verifiedCaseEvidence(patch.coverage ?? existing?.coverage, updated.steps, updated.expected, design.scenarios) };
        if (existing) next[next.findIndex(row => row.id === existing.id)] = item;
        else { next.push(item); included.push(item.id); }
      }
      return { testDesign: { ...design, cases: next, included }, operations: caseOperations(next, relations) };
    },
  };
}
