import { randomUUID } from 'node:crypto';
import { catalog, isA } from './catalog.mjs';
import { approvedRevision } from './project-planning-workspace.mjs';
import { caseStepLines, verifiedCaseEvidence } from '../shared/test-design-coverage.ts';
import { modelReplyExample } from './coremind-runtime.mjs';
import { currentAssistantStream, currentAssistantUsage } from './assistant-stream.mjs';

export const testDesignCapability = {
  id: 'test.design', label: '测试设计助手', description: '根据已确认修订的验收条件拟订用例。',
  contextTypes: ['RequirementRevision'], fields: [],
};

const quoteHeading = '验收条件原文\n';
const stepsDivider = '\n\n操作步骤\n';
const resultsDivider = '\n\n预期结果\n';
const caseIdPrefix = 'TestCase-';
const maxCases = 8;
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

function separateModelSteps(steps, coverage, expected, scenarios) {
  if (!scenarios || !Array.isArray(coverage) || !coverage.length) return steps;
  const verified = verifiedCaseEvidence(coverage, steps, expected, scenarios);
  if (verified.length === coverage.length) return steps;
  // 已成立的整行声明仍是一个步骤，避免同一原句被不同情形再次认领。
  const keep = new Set(verified.map(claim => claim.step.trim()));
  const pairs = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"' };
  const quotes = [];
  const boundary = /["“”‘’「」『』]|[。！？]+(?=[ \t]*[^\s。！？；;])/gu;
  function separate(token) {
    if (token === quotes.at(-1)) quotes.pop();
    else if (pairs[token]) quotes.push(pairs[token]);
    else if (!quotes.length && /^[。！？]/u.test(token)) return token + '\n';
    return token;
  }
  const separated = steps.split(/([；;\r\n]+)/u)
    .map(line => keep.has(line.trim()) ? line : line.replace(boundary, separate)).join('');
  // 满额的合法用例保留原文，避免仅因排版导致经办人无法保存。
  return separated.length <= 2000 ? separated : steps;
}

function editableFields(input, scenarios) {
  const title = text(input?.title), steps = text(input?.steps), expected = text(input?.expected);
  return title && title.length <= 160 && steps && steps.length <= 2000 && expected && expected.length <= 2000
    ? { title, steps: separateModelSteps(steps, input.coverage, expected, scenarios), expected } : null;
}

function verifiedQuote(value, acceptanceCriteria) {
  const quote = text(value);
  return quote && quote.length <= 160 && acceptanceCriteria.includes(quote) ? quote : '';
}

async function repairCoverage(cases, scopes, scenarios, execute) {
  const repairs = cases.flatMap((item, caseIndex) => {
    return scopes[caseIndex].flatMap(claim => {
      const scenario = scenarios.find(row => row.id === claim?.scenarioId);
      if (!scenario || !text(claim.step) || !text(claim.expected)
        || item.coverage.some(known => known.scenarioId === scenario.id)) return [];
      const [anchored] = verifiedCaseEvidence([{ ...claim, expected: item.expected }], item.steps, item.expected, scenarios);
      const expected = item.expected.includes(claim.expected) ? claim.expected : '';
      if (anchored && expected) return [];
      return [{ caseIndex, scenario, step: anchored?.step, expected }];
    });
  });
  if (!repairs.length) return;
  const usage = currentAssistantUsage(), prediction = usage?.prediction;
  let value;
  try {
    ({ value } = await execute({
      assistantId: 'test-design-coverage',
      systemPrompt: '给已有用例定位验收依据。按对应验收情形选择操作整行的行号，并从预期摘录连续原文，保留用词和标点。'
        + '已经核对的摘录直接沿用。找不到匹配的原文就省略该项。不要生成新的操作或预期。'
        + '返回 JSON：{"quotes":[{"index":0,"stepLine":1,"expected":"预期连续原文"}]}。stepLine 从 1 开始。',
      input: repairs.map(({ caseIndex, scenario, step, expected }, index) => ({
        index, scenario: scenario.quote, steps: caseStepLines(cases[caseIndex].steps).map((text, line) => ({ line: line + 1, text })),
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
  for (const entry of Array.isArray(value?.quotes) ? value.quotes : []) {
    const source = Number.isInteger(entry?.index) ? repairs[entry.index] : null;
    if (!source) continue;
    const { caseIndex, scenario } = source, item = cases[caseIndex];
    const step = source.step || (Number.isInteger(entry.stepLine) && entry.stepLine >= 1 ? caseStepLines(item.steps)[entry.stepLine - 1] : undefined);
    const [checked] = verifiedCaseEvidence([{ scenarioId: scenario.id, step,
      expected: source.expected || entry.expected }], item.steps, item.expected, scenarios);
    if (checked && !item.coverage.some(claim => claim.scenarioId === checked.scenarioId || claim.step.trim() === checked.step.trim())) {
      item.coverage.push(checked);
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
  const execute = run ?? (await import('./coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'test-design', sessionId: id,
    systemPrompt: '你是研发测试设计助手。按需求修订和列出的验收情形拟订 1 至 8 条可执行用例。并列条件分别设计操作和输入，steps 中每行只写一种具体操作和输入。'
      + '在这 8 条内尽量覆盖每个验收情形。同一用例可以合并情形，每个情形都要有自己的操作和可观察的预期，仅将用例实际验证的情形列入 coverage。'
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
  const accepted = (Array.isArray(value?.cases) ? value.cases : []).flatMap(input => {
    const fields = editableFields(input, source.scenarios);
    const quote = verifiedQuote(input?.quote, source.revision.acceptanceCriteria);
    if (!fields || !quote) return [];
    const item = { id: caseIdPrefix + randomUUID(), ...fields, quote,
      coverage: verifiedCaseEvidence(input.coverage, fields.steps, fields.expected, source.scenarios) };
    return [{ item, candidates: Array.isArray(input.coverage) ? input.coverage : [] }];
  }).slice(0, maxCases);
  const cases = accepted.map(({ item }) => item);
  if (!cases.length) fail(502, '未整理出可核对验收条件的用例，请重新拟订');
  await repairCoverage(cases, accepted.map(({ candidates }) => candidates), source.scenarios, execute);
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
    format: '按问题答复。如需修订用例，changes 是数组。新增用例给出 title、quote、steps、expected、coverage，quote 必须是验收条件的连续原文。边界情况只把修订已有的行为写为预期；修订未约定的处理方式如实写待确认。需要核对原句时，在本轮调用 read_review_record 再完成改稿。修改既有用例给出 id 及仅需改动的 title、steps、expected 或 coverage。可用 action 标明 add 或 update。只说明本次具体变动，已保留的用例由清单展示。只改预期时不能重写步骤或新增用例。纯追问返回空数组。',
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
        const editedSteps = patch.steps !== undefined && patch.steps !== existing?.steps;
        const updated = editableFields({ ...existing, ...patch }, editedSteps ? design.scenarios : undefined);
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
