import { catalog, isA } from '../ontology/catalog.mjs';
import { isRegisteredSourceCatalog, recordDataForImportComparison } from '../records/provenance.ts';
import { validateRecord } from '../ontology/validate.mjs';
import { workflowCatalog } from '../workflows/workflows.mjs';
import { businessModules } from '../../src/management/management.js';

type ReviewRecord = {
  id: string;
  type: string;
  data: Record<string, unknown>;
  version: number;
  frozen: boolean;
  archived?: boolean;
  deleted?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type GovernanceReference = Pick<ReviewRecord, 'id' | 'type' | 'version'> & { title: string };
export type GovernanceField = { key: string; label: string; type: string };
export type GovernanceFinding = {
  id: string;
  kind: 'term' | 'identity' | 'field';
  title: string;
  detail: string;
  records: GovernanceReference[];
  fields: GovernanceField[];
};
export type GovernanceImpact = {
  type: string;
  label: string;
  fields: GovernanceField[];
  pages: { label: string; route: string }[];
  records: GovernanceReference[];
};
export type GovernanceCatalogKind = 'classes' | 'relations' | 'attributes' | 'rules';
export type GovernanceCandidate = { id?: string; type: string; data: Record<string, unknown>; row?: number };

type Input = {
  records: ReviewRecord[];
  contextId?: string;
  catalogKind?: GovernanceCatalogKind;
  catalogId?: string;
  candidate?: GovernanceCandidate;
};

const contextTypes = ['ControlledConcept', 'EntityReference', 'SourceRecord', 'DataSource', 'EvaluationRule'];
const historyTypes = new Set(['ActionExecution', 'AuditRecord', 'StateRecord', 'Approval', 'Decision']);
export const governanceEvidenceName = '治理核对依据';
export const governanceEvidenceNames = new Set([governanceEvidenceName, '核对来源与身份映射']);
const fieldsByType = catalog.schema.$defs;
const mappingFields = ['sourceNamespace', 'sourceKey', 'mapsToEntity', 'mappingStatus'];
const word = (value: unknown) => typeof value === 'string' ? value : '';
const list = (value: unknown) => Array.isArray(value) ? value : value == null ? [] : [value];
const ids = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === 'string');
const normalizedTerm = (value: unknown) => word(value).normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const reference = ({ id, type, data, version }: ReviewRecord): GovernanceReference => ({ id, type, version, title: word(data.nameZh) || id });
const fieldRef = (type: string, key: string): GovernanceField => ({ type, key, label: catalog.relations[key]?.name || catalog.attributes[key]?.name || key });
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

function pagesFor(type: string) {
  return Object.entries(businessModules).flatMap(([module, definition]) => definition.tabs
    .filter(tab => tab.types.includes(type)).map(tab => ({ label: `${definition.label} · ${tab.label}`, route: `${module}/${tab.id}` })));
}

function mappingKey(data: Record<string, unknown>) {
  const namespace = word(data.sourceNamespace).trim(), key = word(data.sourceKey).trim();
  return namespace && key ? JSON.stringify([namespace, key]) : '';
}

function groupBy(rows: ReviewRecord[], keyOf: (record: ReviewRecord) => string) {
  const groups = new Map<string, ReviewRecord[]>();
  for (const row of rows) {
    const key = keyOf(row), members = groups.get(key);
    if (members) members.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function validShape(value: unknown, schema: { type?: string | string[]; items?: { type?: string | string[] }; anyOf?: typeof schema[] }): boolean {
  const matches = (type: unknown): boolean => type === undefined || (type === 'null' ? value === null
    : type === 'array' ? Array.isArray(value) : type === 'integer' ? Number.isSafeInteger(value)
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === type);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return types.some(matches) && (!schema.anyOf || schema.anyOf.some(option => validShape(value, option)))
    && (!Array.isArray(value) || !schema.items || value.every(item => validShape(item, schema.items!)));
}

export function governanceReview({ records, contextId, catalogKind, catalogId, candidate }: Input) {
  if (candidate && (!Object.hasOwn(catalog.classes, candidate.type) || !candidate.data
      || Array.isArray(candidate.data) || typeof candidate.data !== 'object')) fail(422, '请选择有效的导入记录');
  const live = records.filter(record => !record.archived && !record.deleted);
  const byId = new Map(live.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(word(id));
  const refs = (values: unknown) => ids(values).flatMap(id => { const row = get(id); return row ? [reference(row)] : []; });
  const context = get(contextId);
  if (contextId && (!context || !contextTypes.includes(context.type))) fail(404, '请选择可查看的治理记录');
  const catalogItem = catalogId && catalogKind && (catalogKind === 'rules'
    ? catalog.rules.find((item: { id: string }) => item.id === catalogId)
    : ['classes', 'relations', 'attributes'].includes(catalogKind) && Object.hasOwn(catalog[catalogKind], catalogId) ? catalog[catalogKind][catalogId] : undefined);
  if ((catalogKind || catalogId) && !catalogItem) fail(404, '请选择本体目录中的条目');
  const catalogSelection = catalogItem ? { id: catalogItem.id as string, title: catalogItem.name as string, kind: catalogKind! } : null;
  const findings: GovernanceFinding[] = [];
  const impacts = new Map<string, { fields: Map<string, GovernanceField>; records: Map<string, GovernanceReference> }>();
  const marked = new Set<string>();
  const targetIds = new Set<string>();

  function addImpact(type: string, fieldKeys: string[], record?: GovernanceReference) {
    if (!Object.hasOwn(catalog.classes, type)) return;
    let entry = impacts.get(type);
    if (!entry) {
      entry = { fields: new Map(), records: new Map() };
      impacts.set(type, entry);
    }
    for (const key of fieldKeys) entry.fields.set(key, fieldRef(type, key));
    if (record) entry.records.set(record.id, record);
  }

  function addFinding(finding: GovernanceFinding) {
    findings.push(finding);
    for (const field of finding.fields) addImpact(field.type, [field.key]);
    for (const row of finding.records) {
      addImpact(row.type, [], row);
      marked.add(row.id);
    }
  }

  if (context) {
    const fields = context.type === 'EntityReference' ? mappingFields : context.type === 'SourceRecord'
      ? ['sourceOfRecord', 'sourceKey', 'sourceField', 'sourceSheet', 'sourceCell'] : context.type === 'DataSource' ? ['sourceNamespace']
        : context.type === 'EvaluationRule' ? ['versionLabel', 'formulaText'] : ['nameZh', 'classifiedAs'];
    addImpact(context.type, fields, reference(context));
    marked.add(context.id);
    if (context.type === 'EntityReference' && get(context.data.mapsToEntity)) targetIds.add(word(context.data.mapsToEntity));
  }

  const currentConcepts = live.filter(record => record.type === 'ControlledConcept');
  const superseded = new Set(currentConcepts.flatMap(record => ids(record.data.supersedes)));
  const termKey = (data: Record<string, unknown>) =>
    JSON.stringify([normalizedTerm(data.nameZh), word(data.belongsToOrg), [...new Set(ids(data.classifiedAs))].sort()]);
  const termGroups = groupBy(currentConcepts.filter(record => !superseded.has(record.id) && normalizedTerm(record.data.nameZh)), record => termKey(record.data));
  const catalogAllowsTerm = !catalogSelection || (catalogKind === 'classes' && isA('ControlledConcept', catalogId))
    || (catalogKind !== 'classes' && ['nameZh', 'classifiedAs', 'currentStatus', 'stateValue'].includes(catalogId!));
  const candidateTerm = candidate?.type === 'ControlledConcept' ? candidate.data : null;
  if (catalogAllowsTerm && (!candidate || candidateTerm)) for (const [key, group] of termGroups) {
    const relevant = candidateTerm
      ? group.filter(item => item.id !== (candidate?.id || candidateTerm.entityId) && !ids(candidateTerm.supersedes).includes(item.id)) : group;
    if (candidateTerm ? key !== termKey(candidateTerm) || !relevant.length
      : group.length < 2 || (context && !group.some(item => item.id === context.id))) continue;
    addFinding({ id: `term:${relevant.map(item => item.id).sort().join(',')}`, kind: 'term', title: '存在同名术语',
      detail: candidateTerm ? `拟导入术语「${word(candidateTerm.nameZh)}」与同分类范围内 ${relevant.length} 条在用记录同名，请核对原定义和使用位置。`
        : `同一分类范围内有 ${group.length} 条在用术语记录称为「${reference(group[0]).title}」，请核对原定义及业务使用位置。`,
      records: relevant.map(reference), fields: ['nameZh', 'classifiedAs'].map(key => fieldRef('ControlledConcept', key)) });
  }

  const mappings = live.filter(record => record.type === 'EntityReference' && mappingKey(record.data)
    && word(record.data.mappingStatus) !== 'Rejected' && get(record.data.mapsToEntity));
  const mappingGroups = groupBy(mappings, record => mappingKey(record.data));
  const catalogAllowsMapping = !catalogSelection || (catalogKind === 'classes' && ['EntityReference', 'SourceRecord', 'DataSource'].some(type => isA(type, catalogId)))
    || (catalogKind !== 'classes' && [...mappingFields, 'sourceOfRecord', 'R01'].includes(catalogId!));
  const sourceNamespace = context?.type === 'DataSource' ? word(context.data.sourceNamespace).trim()
    : context?.type === 'SourceRecord' ? word(get(context.data.sourceOfRecord)?.data.sourceNamespace).trim() : '';
  const contextSourceKey = word(context?.data.sourceKey).trim();
  const relevantMapping = (row: ReviewRecord) => !context || row.id === context.id ||
    (sourceNamespace && word(row.data.sourceNamespace).trim() === sourceNamespace &&
      (context.type === 'DataSource' || (contextSourceKey && word(row.data.sourceKey).trim() === contextSourceKey)));
  function mappingFinding(group: ReviewRecord[], incomingData?: Record<string, unknown>) {
    const data = incomingData ?? group[0].data;
    const idsToCheck = [...new Set([data.mapsToEntity, ...group.map(row => row.data.mapsToEntity)])];
    const targets = refs(idsToCheck);
    if (idsToCheck.length < 2) {
      if (context?.type === 'EntityReference' && group.length > 1 && group.some(row => row.id === context.id)) {
        for (const row of group) addImpact(row.type, mappingFields, reference(row));
        for (const target of targets) addImpact(target.type, [], target);
      }
      return;
    }
    if (context?.type === 'EntityReference') for (const target of targets) targetIds.add(target.id);
    addFinding({ id: `identity:${mappingKey(data)}`, kind: 'identity', title: '同一来源编号映射到不同对象',
      detail: `来源「${word(data.sourceNamespace).trim()}」的编号「${word(data.sourceKey).trim()}」存在多个目标，请根据原始来源确定映射对象。`,
      records: [...group.map(reference), ...targets], fields: mappingFields.map(key => fieldRef('EntityReference', key)) });
  }
  if (catalogAllowsMapping && !candidate) for (const group of mappingGroups.values()) {
    if (group.some(relevantMapping)) mappingFinding(group);
  }

  if (candidate) {
    const { type, data, row } = candidate;
    const id = word(candidate.id) || word(data.entityId);
    const old = get(id);
    const position = row ? `导入第 ${row} 行` : '拟导入记录';
    const candidateTitle = word(data.nameZh) || id || catalog.classes[type].name;
    const schema = fieldsByType[type];
    addImpact(type, []);
    const inspectedFields = new Set<string>();
    function fieldIssue(key: string, detail: string, related: GovernanceReference[] = []) {
      inspectedFields.add(key);
      addFinding({ id: `field:${type}:${key}`, kind: 'field', title: `核对${fieldRef(type, key).label}`,
        detail: `${position}「${candidateTitle}」${detail}`, records: related, fields: [fieldRef(type, key)] });
    }
    if (id && old) {
      const before = recordDataForImportComparison(old.data, byId), next = recordDataForImportComparison(data, byId);
      const changed = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(next[key]));
      if (old.type !== type || changed.length) addFinding({ id: `identity:import:${id}`, kind: 'identity', title: '统一标识已有档案',
        detail: `${position}的编号「${id}」与已有档案相同，${old.type !== type ? '业务类型不同' : '业务字段有差异'}，请在原档案核对更正。`, records: [reference(old)],
        fields: ['entityId', ...changed.filter(key => key !== 'entityId')].map(key => fieldRef(type, key)) });
    }
    if (type === 'EntityReference' && mappingKey(data) && word(data.mappingStatus) !== 'Rejected' && get(data.mapsToEntity)) {
      mappingFinding((mappingGroups.get(mappingKey(data)) || []).filter(item => item.id !== id), data);
    }
    for (const key of schema.required || []) if (!Object.hasOwn(data, key)) fieldIssue(key, '缺少必填字段。');
    for (const [key, value] of Object.entries(data)) {
      if (!Object.hasOwn(schema.properties, key)) { fieldIssue(key, `当前${catalog.classes[type].name}未定义此字段。`); continue; }
      if (!validShape(value, schema.properties[key])) { fieldIssue(key, '字段值类型不符合本体定义。'); continue; }
      const relation = catalog.relations[key];
      if (!relation || value == null) continue;
      const wrong = ids(value).filter(targetId => {
        const target = get(targetId);
        return !target || !relation.to.some((allowed: string) => isA(target.type, allowed));
      });
      if (wrong.length) fieldIssue(key, `应关联${relation.to.map((type: string) => catalog.classes[type].name).join('或')}，请核对关联对象。`, refs(wrong));
    }
    if (id && /^[\p{L}\p{N}_.:-]+$/u.test(id) && !inspectedFields.size) {
      const at = '2000-01-01T00:00:00Z';
      const check = { id, type, data: { ...data, isSynthetic: true }, version: 1, archived: false, frozen: false, createdAt: at, updatedAt: at };
      try { validateRecord(check, records); }
      catch (error) {
        const issue = error as { recordId?: string; field?: string; message: string };
        if (issue.recordId === id && issue.field) fieldIssue(issue.field, `：${issue.message}`);
      }
    }
  }

  if (catalogSelection) {
    const ruleActions = catalogKind === 'rules' ? workflowCatalog.filter(action => action.rules.includes(catalogSelection.id)) : [];
    const types: string[] = catalogKind === 'classes' ? [catalogSelection.id]
      : catalogKind === 'rules' ? (ruleActions.length ? [...new Set(ruleActions.flatMap(action => action.types))] : catalogItem.subjects)
        : catalogItem.from;
    const keys = catalogKind === 'attributes' || catalogKind === 'relations' ? [catalogSelection.id]
      : catalogKind === 'classes' ? catalog.effectiveSlots[catalogSelection.id] : [];
    const fieldsFor = (type: string) => ruleActions.length
      ? ruleActions.filter(action => action.types.includes(type)).flatMap(action => action.fields.map((field: { key: string }) => field.key))
        .filter(key => Object.hasOwn(fieldsByType[type].properties, key))
      : keys;
    for (const type of types) addImpact(type, fieldsFor(type));
    for (const row of live) {
      const applies = ruleActions.length ? types.includes(row.type) : types.some(type => isA(row.type, type));
      if (!applies || (catalogKind !== 'classes' && keys.length && !keys.some((key: string) => Object.hasOwn(row.data, key)))) continue;
      addImpact(row.type, fieldsFor(row.type), reference(row));
      if (catalogKind === 'classes') marked.add(row.id);
    }
  }
  for (const row of live) {
    if (isRegisteredSourceCatalog(row) || historyTypes.has(row.type)) continue;
    if (['Document', 'DocumentVersion'].includes(row.type) && governanceEvidenceNames.has(word(row.data.nameZh).replace(/ · 1\.0$/u, ''))) continue;
    const containing = Object.entries(row.data).filter(([key, value]) => catalog.relations[key] && ids(value).some(id => marked.has(id)));
    if (containing.length) addImpact(row.type, containing.map(([key]) => key), reference(row));
  }

  const affected: GovernanceImpact[] = [...impacts].map(([type, { fields, records }]) => ({
    type, label: catalog.classes[type].name, fields: [...fields.values()], pages: pagesFor(type), records: [...records.values()],
  }));
  return { modelVersion: catalog.version as string, context: context ? reference(context) : null, catalogSelection,
    findings, affected, targets: refs([...targetIds]) };
}

export type GovernanceReview = ReturnType<typeof governanceReview>;
