import { randomUUID } from 'node:crypto';
import { catalog, isA } from './catalog.mjs';
import { approvedRevision } from './project-planning-workspace.mjs';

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

function editableFields(input) {
  const title = text(input?.title), steps = text(input?.steps), expected = text(input?.expected);
  return title && title.length <= 160 && steps && steps.length <= 2000 && expected && expected.length <= 2000
    ? { title, steps, expected } : null;
}

function verifiedQuote(value, acceptanceCriteria) {
  const quote = text(value);
  return quote && quote.length <= 160 && acceptanceCriteria.includes(quote) ? quote : '';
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

export async function generateTestDesign(args, { run } = {}) {
  const { revision, requirement, relations } = testDesignSource(args);
  const source = {
    requirement: { id: requirement.id, title: titleOf(requirement) },
    revision: { id: revision.id, title: titleOf(revision), versionLabel: revision.data.versionLabel || '', acceptanceCriteria: revision.data.acceptanceCriteria },
  };
  const id = randomUUID();
  const execute = run ?? (await import('./coremind-runtime.mjs')).runCoreMindJson;
  const { value, runtime } = await execute({
    assistantId: 'test-design', sessionId: id,
    systemPrompt: '你是研发测试设计助手。根据这份修订的验收条件拟订 1 至 8 条简明可执行的测试用例，优先覆盖语义不同的验收条件。只输出 JSON 对象 {"cases":[{"title":"用例标题","quote":"验收条件的连续原文片段","steps":"操作步骤","expected":"可观察的预期结果"}]}。quote 逐字摘自输入的 acceptanceCriteria，保留原用词和标点，选用能识别本项条件的短片段，最长 160 字。步骤写用户操作，预期写能在页面、导出结果或对应接口直接观察的结论。步骤和预期使用可含换行的文本。',
    input: source,
  });
  const cases = (Array.isArray(value?.cases) ? value.cases : []).flatMap(input => {
    const fields = editableFields(input);
    const quote = verifiedQuote(input?.quote, source.revision.acceptanceCriteria);
    return fields && quote ? [{ id: `${caseIdPrefix}${randomUUID()}`, ...fields, quote }] : [];
  }).slice(0, maxCases);
  if (!cases.length) fail(502, '未整理出可核对验收条件的用例，请重新拟订');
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
  if (!Array.isArray(input) || !input.length || input.length > design.cases.length) fail(400, '请保留至少一条测试用例');
  const proposed = new Map(design.cases.map(item => [item.id, item]));
  const cases = input.map(item => {
    const original = proposed.get(item?.id);
    if (!original) fail(400, '请选择本次拟订的测试用例');
    proposed.delete(original.id);
    const fields = editableFields(item);
    if (!fields) fail(400, '请填写用例标题、操作步骤和可观察的预期结果');
    if (!verifiedQuote(original.quote, revision.data.acceptanceCriteria)) fail(409, '验收条件已更新，请重新拟订测试用例');
    return { id: original.id, ...fields, quote: original.quote };
  });
  return { cases, operations: caseOperations(cases, relations) };
}
