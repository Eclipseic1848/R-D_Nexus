import { conversationPage, visibleTitle, visibleTurns } from '../conversations/conversation-page.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { defineTool } from 'coremind-ai';
import type { CoreMindToolDefinition } from 'coremind-ai';
import { currentAssistantStream, currentAssistantUsage } from '../assistants/assistant-stream.mjs';
import { toolProgress, withRecordedProgress } from '../assistants/processing-progress.mjs';
import { wenceQueryEvidence } from './query-evidence.mjs';
import { queryOutcome, scopedQueryPreview } from '../assistants/query-evidence.mjs';
import { catalog, isA } from '../ontology/catalog.mjs';
import { applicationReminders } from '../applications/application-reminders.ts';
import { testRequestProgress } from '../../shared/quality/test-request.ts';
import { modelReplyExample, runCoreMindJson } from '../assistants/coremind-runtime.mjs';
import { isSensitivePersonnelRecord } from '../organization/organization-access.ts';
import { ordinaryKnowledgeSources } from '../knowledge/knowledge-library.ts';
import { archivedForBusiness } from '../knowledge/knowledge-access.ts';
import { resourceWindow } from '../organization/resource-scheduling.ts';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';
import { financeView, personnelView } from './wence-metrics.ts';
import { label, scopedRecordFields, strings, wenceCenter, wenceScope } from './wence-scope.ts';
import type { WenceProfile, WenceRecord, WenceUser } from './wence-scope.ts';
import { scopeWenceRole } from './wence-role-policy.ts';

type Reference = { id: string; title: string; downloadUrl?: string; route?: string; excerpt?: string };
type StaffingPeriod = { from: string; through: string; asOf?: string };
type SupportEstimate = {
  personId: string; organizationId?: string; asOf: string; from: string; through: string;
  supportImpact: { supportHours: number; candidateGapHours: number | null; shortfallHours: number | null };
  supportOptions?: ReturnType<typeof personnelView>['supportOptions'];
};
type Turn = { id: string; role: 'user' | 'assistant'; message: string; references?: Reference[]; dependencies?: string[]; access?: string; personalCommand?: boolean; compensation?: boolean; staffingPeriod?: StaffingPeriod | null; supportEstimate?: SupportEstimate; links?: { route: string; label: string }[] };
type Thread = { id: string; kind: 'wence'; updatedAt: string; title: string; messages: Turn[]; requestId?: string };
type Context = { user: WenceUser; records: WenceRecord[]; profile: WenceProfile; canRead: (row: WenceRecord) => boolean };
type Store = {
  threads: (user: string, kind: string, scope: null, capability: null, options: {limit: number; before?: {id: string; updatedAt: string}}) => Thread[];
  thread: (user: string, id: string) => Thread | null;
  saveThread: (user: string, thread: Thread) => void;
};
type Custody = { user: () => Context; store: Store; run: typeof runCoreMindJson; dataRoot?: string;
  command?: (message: string, requestId: string) => {message: string; links: NonNullable<Turn['links']>} | null | Promise<{message: string; links: NonNullable<Turn['links']>} | null>;
  attachments?: (recordId: string) => { id: string; name: string }[];
  knowledge?: (rows: WenceRecord[], query: string) => Promise<{hits: unknown; references: Reference[]}> };

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
const ref = (row: WenceRecord) => ({ id: row.id, title: label(row) });
const referenceRank = (reference: Reference) => reference.downloadUrl ? 2 : reference.route ? 1 : 0;
function preferReference(prior: Reference | undefined, next: Reference) {
  return !prior || referenceRank(next) > referenceRank(prior) ? next : prior;
}
const field = { type: 'string' };
const dateField = { ...field, description: '上海日期 YYYY-MM-DD' };
const hiddenSearch = new Set(['ControlledConcept', 'TimePeriod', 'Employment', 'LeaveRequest', 'WorkLog']);
const normalized = (v: unknown) => typeof v === 'string' ? v.trim().normalize('NFKC').toLowerCase() : '';

// 只有明确限定签约状态时才预取名单。并列查询和否定句由客户依据工具按问题分别核对。
function requestsSignedCustomers(message: string) {
  const clauses = normalized(message).split(/[,。！？!?;\n]/u).map(part => part.trim()).filter(Boolean);
  let signedOnly = false;
  for (const [index, clause] of clauses.entries()) {
    // 续问可以先复述上轮范围，再给出本轮条件。排除项不算另一组待统计客户。
    if (index < clauses.length - 1 && /^(?:刚才|上次|上轮|上一轮|之前|先前)/u.test(clause)) continue;
    const [scope] = clause.split(/排除|剔除|不含|未计入|不(?:要|用|再)?(?:看|列|统计|包括|纳入|计入)/u, 1);
    if (/未签|待签|拟签|(?:意向|潜在)客户|草稿(?:合同|客户)|(?:签约|合同|客户).*草稿/u.test(scope)) return false;
    const signed = /已(?:经)?签(?:约|(?:订|署)?(?:了|的|过)?合同|(?=的?客户))/u.exec(scope);
    if (!signed) continue;
    const before = scope.slice(0, signed.index);
    if (/(?:不|非|别|无需).*(?:只|仅|限|以)|(?:不是|并非|非|除)$/u.test(before)) return false;
    if (/只|仅|限定|限于|范围(?:为|是|:|缩小到)/u.test(before)
      || (before.endsWith('以') && /为准|为限|为范围/u.test(scope.slice(signed.index)))) signedOnly = true;
  }
  return signedOnly;
}

// 排除草稿是筛选条件，只有用户要核对落选项或原因时才提供相应明细。
function requestsExcludedContracts(message: string) {
  return normalized(message).split(/[,。！？!?;()\n]/u).some(clause => {
    const excluded = /未计入|未纳入|不计入|不纳入|排除|剔除/u.exec(clause);
    if (!excluded || /(?:不(?:需要|用|要|必|再)?|无需|别)(?:另行|另外)?(?:说明|解释|列|展示|附|告诉)/u.test(clause)) return false;
    // “哪些”须指向排除项，不能将“客户有哪些”或“排除草稿后有哪些客户”当成追问。
    const before = clause.slice(0, excluded.index);
    const after = clause.slice(excluded.index + excluded[0].length);
    return /(?:哪些|哪几|哪份|为何|为什么|列出|说明|解释)(?:份|个)?(?:合同|记录|草稿)?(?:被|已|会被)?$/u.test(before)
      || /^(?:了|的)?(?:哪些|哪几|哪份|(?:合同|草稿|记录)?的?(?:原因|明细|理由)|(?:合同|记录)有哪些)/u.test(after);
  });
}

// 按类型盘点时，模型有时会把类型名称也当作全文检索词，漏掉名称里没写类型的记录。
function repeatsTypeFilter(question: string, type: unknown, query: unknown) {
  const key = normalized(query);
  if (!key || !/(?:全部|所有|全量|总数|总共|一共)/u.test(question)) return false;
  if (/(?:关键词|关键字|[“「《"'‘]|(?:名称|名字|标题|描述|编号|内容)(?:里|中|要|需|必须|不)*(?:为|有|叫|带|含|包含|包括|是)|名为|带有|含有|含字|字样)/u.test(question)) return false;
  const kind = normalized(type);
  return Object.keys(catalog.classes).some(id => {
    const names = [normalized(id), normalized(catalog.classes[id].name)];
    return names.includes(kind) && names.includes(key);
  });
}

const taskType = (value: unknown) => ['Task', catalog.classes.Task.name].some(type => normalized(type) === normalized(value));
const offset = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : 0;
const date = (v: unknown, fallback: string) => v === undefined ? fallback : validCalendarDate(v) ? v as string : fail(400, '请选择有效的业务日期');
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,100}$/u.test(v);
const projectFinancialTypes = new Set(['Budget', 'CostRecord', 'CostAllocation']);

export function wenceRecords(context: Context) {
  const { user, records, profile } = context;
  const canRead = (row: WenceRecord) => !archivedForBusiness(row) && context.canRead(row);
  if (profile.role === 'center') return wenceScope(user, records, canRead);
  const active = records.filter(row => !row.deleted && !row.archived);
  const center = wenceCenter(user, active);
  return { center, records: center ? scopeWenceRole(profile.role, user, active.filter(canRead), center.id, active, profile.organizationId) : [] };
}

// 失去记录、字段或关联的使用权后，旧答复和灰字预测不再进入当前会话。
function accessStamp(profile: WenceProfile, ids: string[], visible: Map<string, WenceRecord>) {
  if (profile.role === 'center' && !ids.some(id => visible.get(id)?.wenceEvidence === 'limited')) return undefined;
  const shape = ids.map(id => {
    const row = visible.get(id);
    if (!row) return null;
    return [row.wenceEvidence, row.wenceOccupiedWindows, Object.keys(row.data).sort().map(key => catalog.relations[key] ? [key, row.data[key]] : key),
      ...[row.wenceProjectDuty, row.wenceSharedStaffing].filter(Boolean)];
  });
  return createHash('sha256').update(JSON.stringify([profile.role, profile.organizationId, profile.personId, shape]), 'utf8').digest('hex');
}

function visibleTurn(profile: WenceProfile, turn: Turn, visible: Map<string, WenceRecord>) {
  const ids = turn.dependencies ?? [];
  return ids.every(id => visible.has(id)) && turn.access === accessStamp(profile, ids, visible);
}

export function canViewWenceTurn(context: Context, turn: Turn) {
  return visibleTurn(context.profile, turn, new Map(wenceRecords(context).records.map(row => [row.id, row])));
}

function toolsFor(context: Context, sources?: Pick<Custody, 'attachments' | 'knowledge'>, question = '') {
  const { records, center } = wenceRecords(context);
  const { attachments, knowledge } = sources ?? {};
  const { profile } = context, centerAccess = profile.role === 'center';
  const visible = new Map(records.map(row => [row.id, row]));
  const citations = new Map<string, Reference>();
  const knowledgeCitations = new Map<string, Reference[]>();
  const taskSources = new Set<string>();
  const dependencies = new Set<string>();
  function keepCitation(reference: Reference) {
    if (!visible.has(reference.id)) return;
    dependencies.add(reference.id);
    citations.set(reference.id, preferReference(citations.get(reference.id), reference));
  }
  const today = shanghaiDate();
  const managedKnowledge = context.records.filter(row => 'knowledgeLibrary' in row) as Parameters<typeof ordinaryKnowledgeSources>[0];
  const currentKnowledge = new Set(ordinaryKnowledgeSources(managedKnowledge).map(row => row.id));
  const oldKnowledge = new Set(managedKnowledge.filter(row => !currentKnowledge.has(row.id)).map(row => row.id));
  const searchRows = records.filter(row => (centerAccess || !projectFinancialTypes.has(row.type))
    && !isSensitivePersonnelRecord(row.type) && !hiddenSearch.has(row.type) && !oldKnowledge.has(row.id));
  function cite(ids: string[]) {
    for (const id of ids) {
      const record = visible.get(id);
      if (!record) continue;
      dependencies.add(id);
      if (!centerAccess && projectFinancialTypes.has(record.type)) continue;
      keepCitation({ ...ref(record), ...(record.wenceEvidence === 'limited' && { route: 'wence?' + new URLSearchParams({ evidence: id }) }) });
    }
  }
  const customerIds = new Set(records.flatMap(row => strings(row.data.hasCustomer)));
  const customers = records.filter(row => customerIds.has(row.id) && isA(row.type, 'Agent'));
  // 当事方还包括供货方。合同未指定客户时，来源商机中的客户也须是合同当事方。
  const relatedCustomers = (row: WenceRecord) => {
    const direct = strings(row.data.hasCustomer);
    if (row.type === 'Contract') {
      if (direct.length) return direct;
      const parties = strings(row.data.hasParty);
      return strings(row.data.contractFrom).flatMap(id => {
        const source = visible.get(id);
        if (source?.type !== 'Opportunity') return [];
        dependencies.add(id);
        return strings(source.data.hasCustomer).filter(customer => parties.includes(customer));
      });
    }
    return [...direct, ...strings(row.data.requestedBy),
      ...strings(row.data.feedbackAbout).flatMap(id => strings(visible.get(id)?.data.hasCustomer))];
  };
  const contracts = records.filter(row => row.type === 'Contract');
  const signed = new Set(['已生效', '已完成', '履行中', '已签约']);
  const signedOnlyRequest = centerAccess && requestsSignedCustomers(question);
  function customerEvidence(signedOnly: boolean) {
    return customers.flatMap(customer => {
      const relevant = contracts.filter(contract => relatedCustomers(contract).includes(customer.id)).map(contract => {
        const states = strings(contract.data.currentStatus).flatMap(id => {
          const state = visible.get(id);
          return state ? [state] : [];
        });
        const status = states.flatMap(state => strings(state.data.nameZh))[0];
        return { states, facts: { ...ref(contract), signed: states.some(state => signed.has(label(state))), ...(status && { status }) } };
      });
      const accepted = relevant.some(({ facts }) => facts.signed);
      if (signedOnly && !accepted) return [];
      const evidence = records.filter(row => ['Feedback', 'Requirement', 'CustomerRequirement'].includes(row.type)
        && relatedCustomers(row).includes(customer.id));
      cite([customer.id, ...relevant.map(({ facts }) => facts.id), ...evidence.map(row => row.id)]);
      for (const { states } of relevant) for (const state of states) dependencies.add(state.id);
      const selected = relevant.map(({ facts }) => facts).filter(item => !signedOnly || item.signed);
      return [{ ...ref(customer), signed: accepted, contracts: selected, feedback: evidence.map(ref) }];
    });
  }
  function signingEvidence() {
    const all = customerEvidence(false);
    return {
      sourceIds: new Set(all.flatMap(customer => [customer.id, ...customer.feedback.map(item => item.id)])),
      input: {
        当前签约范围: all.filter(customer => customer.signed).map(customer =>
          ({ ...customer, contracts: customer.contracts.filter(contract => contract.signed) })),
        未计入的合同记录: requestsExcludedContracts(question) ? all.flatMap(customer =>
          customer.contracts.filter(contract => !contract.signed).map(contract => ({ ...contract, customer: customer.title }))) : [],
      },
    };
  }
  const search = ({ query, type, offset: start, projectDuty, project, dueOn }: Record<string, unknown>) => {
    const key = normalized(query);
    const kind = normalized(type);
    const typeId = Object.keys(catalog.classes).find(id => [id, catalog.classes[id].name].some(value => normalized(value) === kind));
    const projectIds = project ? new Set(records.filter(row => isA(row.type, 'Project')
      && (row.id === project || normalized(label(row)) === normalized(project))).map(row => row.id)) : undefined;
    if (projectIds && projectIds.size > 1) return { records: [], count: 0, message: '有多个同名项目，请先核对项目编号' };
    const results = searchRows.filter(row => (!projectDuty || row.wenceProjectDuty === projectDuty) && (!kind || (typeId && isA(row.type, typeId)))
      && (!projectIds || strings(row.data.taskInProject ?? row.data.milestoneOf).some(id => projectIds.has(id)))
      && (!dueOn || row.data.plannedEnd === dueOn)
      && (!key || [label(row), ...strings(row.data.businessCode), row.data.description, row.id].some(value => normalized(value).includes(key))));
    const index = offset(start);
    const rows = results.slice(index, index + 15);
    if (!centerAccess) for (const row of results) dependencies.add(row.id);
    cite(rows.map(row => row.id));
    if (dueOn && typeId === 'Task' && results.length <= 5) for (const row of rows) taskSources.add(row.id);
    return { count: results.length, nextOffset: index + rows.length < results.length ? index + rows.length : null,
      records: rows.map(row => ({ ...ref(row), type: catalog.classes[row.type]?.name, projectDuty: row.wenceProjectDuty, status: strings(row.data.currentStatus)
        .map(id => visible.has(id) ? label(visible.get(id)!) : '').filter(Boolean)[0],
        ...((profile.role === 'algorithm' || profile.role === 'project') && (isA(row.type, 'Task') || row.type === 'Milestone') && {
          plannedEnd: row.data.plannedEnd,
          assignees: strings(row.data.workAssignee ?? row.data.ownedBy).flatMap(id => visible.has(id) ? [label(visible.get(id)!)] : []),
          departments: strings(row.data.belongsToOrg).flatMap(id => visible.has(id) ? [label(visible.get(id)!)] : []),
        }) })) };
  };
  const tool = (name: string, description: string, properties: Record<string, unknown>, execute: CoreMindToolDefinition['execute'], required: string[] = []) =>
    defineTool({ name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
      effect: { operations: ['read'], reversible: true }, execute });
  const tools = [
    tool('read_customer_evidence', '按客户核实合同是否已签约、原始反馈及相关需求。合同办理状态见 status；没有状态时说明当前无法核实。询价、报价、草稿或待签约合同不能作为签约依据。问已签范围必须使用本工具。', {
      signedOnly: { type: 'boolean' },
    }, ({ signedOnly }) => ({ customers: customerEvidence(signedOnlyRequest || signedOnly === true) })),
    tool('find_center_records', '按业务类型、名称、描述或编号查当前职责范围内的档案。按类型盘点时只传 type，勿把类型名称重复填入 query。仅按名称、描述或编号检索时才传 query，用 nextOffset 分页。', {
      query: field, type: field, offset: { type: 'integer', minimum: 0 },
      ...(profile.role === 'project' && { projectDuty: { type: 'string', enum: ['本人负责', '本部协作'], description: '仅查询对应项目职责' } }),
      ...(['algorithm', 'project'].includes(profile.role) && { project: { ...field, description: '限制任务或里程碑所属的项目名称或 ID' }, dueOn: dateField }),
    }, search),
    tool('read_center_record', '按记录 ID 或准确名称查看业务详情和范围内的上下游记录。用 relatedOffset 翻阅关系。', {
      id: field, title: { ...field, description: '查询结果中显示的完整业务名称，可代替 ID' }, relatedOffset: { type: 'integer', minimum: 0 },
    }, ({ id, title, relatedOffset }) => {
      const exact = normalized(title);
      const matches = exact ? searchRows.filter(row => normalized(label(row)) === exact) : [];
      const byId = searchRows.find(row => row.id === id);
      if (!byId && matches.length > 1) return { found: false, message: '有多条同名记录，请核对业务编号' };
      const record = byId ?? matches[0];
      if (!record) return { found: false };
      if (['algorithm', 'project'].includes(profile.role) && isA(record.type, 'Task')) taskSources.add(record.id);
      const related = searchRows.flatMap(row => {
        if (row.id === record.id) return [];
        const keys = Object.keys(catalog.relations).filter(key => strings(row.data[key]).includes(record.id)
          || strings(record.data[key]).includes(row.id));
        return keys.length ? [{ ...ref(row), type: catalog.classes[row.type]?.name, relations: keys.map(key => catalog.relations[key].name) }] : [];
      });
      const start = offset(relatedOffset);
      const rows = related.slice(start, start + 20);
      const fieldIds = Object.keys(catalog.relations).flatMap(key => strings(record.data[key]))
        .filter(key => visible.has(key) && !isSensitivePersonnelRecord(visible.get(key)!.type));
      if (!centerAccess) for (const row of related) dependencies.add(row.id);
      cite([record.id, ...fieldIds, ...rows.map(row => row.id)]);
      const originalFiles = attachments && ['Document', 'DocumentVersion'].includes(record.type)
        && (centerAccess || record.wenceEvidence === 'record') ? (source: WenceRecord) => {
          const files = attachments(source.id).map(file => ({ name: file.name, downloadUrl: '/api/files/' + encodeURIComponent(file.id) }));
          if (files.length === 1) keepCitation({ id: source.id, title: label(source) + ' · ' + files[0].name, downloadUrl: files[0].downloadUrl });
          return files;
        } : undefined;
      const fileDetails = originalFiles ? { attachments: originalFiles(record),
        ...(record.type === 'Document' && { versionAttachments: searchRows.filter(row => row.type === 'DocumentVersion'
          && (centerAccess || row.wenceEvidence === 'record') && row.data.documentVersionOf === record.id)
          .map(row => ({ ...ref(row), version: row.data.versionLabel, attachments: originalFiles(row) })) }) } : {};
      return { ...ref(record), type: catalog.classes[record.type]?.name, projectDuty: record.wenceProjectDuty, fields: scopedRecordFields(record, visible),
        ...fileDetails, related: rows,
        nextOffset: start + rows.length < related.length ? start + rows.length : null };
    }),
    tool('read_center_staffing', '按日期和组织核对有效任职、应出勤工时、已知排期、请假、培训、支持及已提交工时。传 organizationId 或组织名称可限定部门，传 personId 可查候选空档、原排期及受影响项目。追加支援时同时传 supportHours 测算最低工时缺口。空档须与本人或负责人确认。', {
      asOf: { ...field, description: '在岗任职核对日（上海日期 YYYY-MM-DD），与同次查询的工时区间分开指定，默认今天。' },
      from: { ...field, description: '应出勤、排期和日报统计首日（上海日期 YYYY-MM-DD），默认今天。' },
      through: { ...field, description: '工时统计末日（上海日期 YYYY-MM-DD，含当日），默认与首日相同。' },
      personId: field, organizationId: field,
      supportHours: { type: 'number', description: '测算指定人员追加支援时，填统计期内新增支援的总人时。按用户给的天数和每日小时数换算。' },
      usePreviousPeriod: { type: 'boolean', description: '沿用上轮统计区间和任职核对日时传 true 并省略起止日期，另传 asOf 可改任职核对日。新查询传 false。' },
    }, ({ asOf, from, through, personId, organizationId, supportHours }) => {
      const start = date(from, today);
      const end = date(through, start);
      if (end < start) return { error: '结束日期早于开始日期' };
      if (supportHours !== undefined && (typeof personId !== 'string' || !personId.trim()
        || typeof supportHours !== 'number' || !Number.isFinite(supportHours) || supportHours <= 0))
        return { error: '测算追加支援请指定人员和大于零的新增人时。' };
      const personnel = centerAccess ? records.filter(row => row.wenceEvidence !== 'limited') : records;
      const org = typeof organizationId === 'string' ? personnel.find(row => ['OrganizationalUnit', 'Team'].includes(row.type)
        && (row.id === organizationId || label(row) === organizationId)) : undefined;
      if (organizationId && !org) return { error: '请先找到研发中心内的有效组织' };
      const report = personnelView(personnel, date(asOf, today), start, end, typeof personId === 'string' ? personId : undefined,
        org?.id ?? profile.organizationId ?? center?.id, typeof supportHours === 'number' ? supportHours : undefined);
      if (org) cite([org.id]);
      cite(report.references);
      if (typeof supportHours !== 'number') return report;
      // 只测算候选空档全部可用时的最低缺口，实报工时不冲抵原排期。
      const candidateGapHours = report.staffing.find(person => person.id === personId)?.candidateGapHours ?? null;
      const shortfallHours = candidateGapHours === null ? null : Number(Math.max(0, supportHours - candidateGapHours).toFixed(10));
      return { ...report, supportImpact: { supportHours, candidateGapHours, shortfallHours } };
    }, ['usePreviousPeriod']),
    tool('read_center_finance', '按统计日期和业务归属核算已确认收入、实际成本、预算、项目与中心结余，合同额、回款、结算及币种分列。总账完整度须由负责人核实。', {
      from: dateField, through: dateField, projectId: field,
    }, ({ from, through, projectId }) => {
      const start = date(from, today.slice(0, 4) + '-01-01');
      const end = date(through, today);
      if (end < start) return { error: '结束日期早于开始日期' };
      const report = financeView(records, start, end, typeof projectId === 'string' ? projectId : undefined);
      cite(report.references);
      return report;
    }),
    tool('read_individual_compensation', '仅当用户本轮明确要求查看指定个人的薪酬金额时，读取该人的授权明细。必须先定位人员 ID。项目人力成本请用经营工具。', {
      personId: field,
    }, ({ personId }) => {
      const person = typeof personId === 'string' ? visible.get(personId) : undefined;
      if (person?.type !== 'Person' || ![label(person), person.id, ...strings(person.data.businessCode)]
        .some(value => question.includes(value))) return { found: false, reason: '请明确要查看哪位同事的薪酬' };
      const rows = records.filter(row => row.type === 'CompensationRecord' && strings(row.data.amountFor).includes(person.id));
      cite([person.id, ...rows.map(row => row.id)]);
      return { person: label(person), results: rows.map(row => ({ ...ref(row),
        amount: row.data.amount, currency: row.data.currency, effectiveFrom: row.data.effectiveFrom, effectiveTo: row.data.effectiveTo })) };
    }, ['personId']),
    tool('read_equipment_window', '核对设备、环境在给定日期区间的已有预约、容量和校准条件。包含起日和止日。', {
      resourceId: field, from: dateField, through: dateField,
    }, ({ resourceId, from, through }) => {
      if (typeof resourceId !== 'string' || !visible.has(resourceId) || !validCalendarDate(from) || !validCalendarDate(through)
        || String(through) < String(from)) return { error: '请提供可查看的设备及有效日期范围' };
      const window = resourceWindow({ user: centerAccess ? { ...context.user, role: 'director' } : context.user,
        records: (centerAccess ? context.records : records).map(row => ({ ...row, version: row.version ?? 1 })),
        canRead: (_user: unknown, row: WenceRecord) => visible.has(row.id), canWrite: () => false,
        resourceId, start: String(from), end: String(through) });
      cite([resourceId, ...window.bookings.map(row => row.id), ...window.calibrations.map(row => row.id)]);
      const shared = visible.get(resourceId)?.wenceOccupiedWindows?.filter(interval => interval.from <= String(through) && interval.to >= String(from)) ?? [];
      return centerAccess ? window : { window: window.window, resource: window.resource, bookings: window.bookings,
        sharedOccupiedWindows: shared.map(interval => ({ from: interval.from < String(from) ? String(from) : interval.from,
          to: interval.to > String(through) ? String(through) : interval.to })),
        calibrations: window.calibrations, resourceUnavailable: window.resourceUnavailable, calibrationConflict: window.calibrationConflict,
        coverage: '当前职责可见的占用和校准记录。其他团队仅显示有权核对的占用时段。' };
    }, ['resourceId', 'from', 'through']),
  ];
  if (knowledge) tools.push(tool('search_center_knowledge', '按问题查询当前适用的部门或中心要求、发布版本和文档原文段落。', {
    query: field,
  }, async ({ query }) => {
    const result = await knowledge(centerAccess ? records : records.filter(row => row.wenceEvidence === 'record'), normalized(query));
    for (const reference of result.references) {
      if (!visible.has(reference.id)) continue;
      keepCitation(reference);
      const passages = knowledgeCitations.get(reference.id) ?? [];
      if (!passages.some(item => item.title === reference.title && item.downloadUrl === reference.downloadUrl
        && item.route === reference.route && item.excerpt === reference.excerpt)) {
        passages.push(reference);
        knowledgeCitations.set(reference.id, passages);
      }
    }
    return result.hits;
  }, ['query']));
  if (profile.role === 'ip') tools.push(tool('read_application_followup', '核对在办申报、已登记回执、办理提醒和待答复轮次。可指定申报记录。', {
    caseId: field,
  }, ({ caseId }) => ({ cases: applicationReminders(records).filter(item => !caseId || item.application.id === caseId)
    .map(({ application, stage, program, receipt, followUp, internalDue }) => {
      const rounds = records.filter(row => row.type === 'ExaminationRound' && row.data.examinationCase === application.id
        && visible.get(String(row.data.currentStatus))?.data.nameZh === '待答复');
      const notices = rounds.flatMap(row => strings(row.data.noticeVersion));
      cite([application.id, ...rounds.map(row => row.id), ...notices, ...(program ? [program.id] : []), ...(receipt ? [receipt.id] : [])]);
      return { ...ref(application), status: stage, followUp,
        ...(internalDue && { internalDueOn: application.data.internalDueOn }),
        ...(program && !followUp && { programDeadline: program.data.programDeadline }),
        ...(receipt && { receipt: { ...ref(receipt), number: receipt.data.receiptNumber, submittedAt: receipt.data.submittedAt } }),
        pendingRounds: rounds.map(row => ({ ...ref(row), number: row.data.roundNumber, replyDueOn: row.data.replyDueOn,
          notice: visible.has(String(row.data.noticeVersion)) ? ref(visible.get(String(row.data.noticeVersion))!) : undefined })),
      };
    }) })));
  if (profile.role === 'quality') tools.push(tool('read_test_request_progress', '按已登记提测材料、冻结执行和结果核对通过、失败、阻塞和待执行用例。', {
    requestId: field,
  }, ({ requestId }) => {
    const request = typeof requestId === 'string' ? visible.get(requestId) : undefined;
    if (request?.type !== 'TestRequest') return { found: false };
    const { cases, results, counts } = testRequestProgress(records, request);
    const rows = cases.map(item => ({ ...ref(item), result: results.get(item.id) }));
    cite([request.id, ...cases.map(item => item.id), ...[...results.values()].map(result => result.id)]);
    return { ...ref(request), counts, cases: rows, coverage: '当前职责可核对的提测用例与已登记结果。' };
  }, ['requestId']));
  const projectFinance = profile.role === 'project' && records.some(row => projectFinancialTypes.has(row.type));
  if (projectFinance) tools.push(tool('read_managed_project_cost', '核对指定本人负责项目的已确认成本与预算，按币种、日期分列。', {
    projectId: field, from: dateField, through: dateField,
  }, ({ projectId, from, through }) => {
    const project = typeof projectId === 'string' ? visible.get(projectId) : undefined;
    const ledger = records.filter(row => projectFinancialTypes.has(row.type) && strings(row.data.amountFor).includes(String(projectId)));
    if (!project || !ledger.length) return { found: false, coverage: '没有当前职责可核对的项目预算或已确认成本。' };
    const start = date(from, today.slice(0, 4) + '-01-01'), end = date(through, today);
    if (end < start) return { error: '结束日期早于开始日期' };
    const report = financeView(records, start, end, project.id);
    cite([project.id, ...ledger.map(row => row.id)]);
    return { ...ref(project), from: start, through: end,
      totals: report.totals.map(({ currency, projects: [item] }) => ({ currency, budget: item.budget, costs: item.costs, difference: item.budgetDifference })),
      pending: report.unconfirmed.map(row => row.reason), coverage: '当前职责可核对的项目预算及已确认成本，按币种分别统计。' };
  }, ['projectId']));
  const restrictedTools = new Set(['read_customer_evidence', 'read_center_finance', 'read_individual_compensation',
    ...(['knowledge', 'ip'].includes(profile.role) ? ['read_center_staffing', 'read_equipment_window'] : []),
    ...(profile.role === 'product' || !['manager', 'director'].includes(context.user.role) ? ['read_equipment_window'] : [])]);
  return { center, visible, citations, knowledgeCitations, oldKnowledge, taskSources, keepCitation, dependencies, today, projectFinance, searchRows, signingEvidence, signedOnlyRequest,
    tools: centerAccess ? tools : tools.filter(item => !restrictedTools.has(item.name)) };
}

export function createWence(context: Custody) {
  function thread(id: string) {
    const item = context.store.thread(context.user().user.id, id);
    if (!item || item.kind !== 'wence') fail(404, '这段对话已删除或不可查看');
    return item;
  }
  function currentHistory(item: Thread, profile: WenceProfile, visible: Map<string, WenceRecord>) {
    return visibleTurns(item.messages, message => visibleTurn(profile, message, visible));
  }
  function show(item: Thread, actor = context.user(), visible = toolsFor(actor).visible) {
    const messages = currentHistory(item, actor.profile, visible);
    return { ...item, title: visibleTitle(item, messages, '问策对话'),
      messages: messages.map(message => withRecordedProgress(message, item.kind)) };
  }
  return {
    list(before?: { id: string; updatedAt: string }) {
      const actor = context.user();
      const { visible, projectFinance } = toolsFor(actor);
      const page = conversationPage(before, options => context.store.threads(actor.user.id, 'wence', null, null, options), row => {
        const messages = currentHistory(row, actor.profile, visible);
        if (!messages.length) return null;
        const question = messages[0].message;
        const title = visibleTitle(row, messages, '问策对话');
        return { id: row.id, updatedAt: row.updatedAt, title: question && title === question.slice(0, 45)
          ? (question.length > 57 ? title + '…' + question.slice(-12) : question) : title };
      });
      return { threads: page.threads, next: page.nextCursor,
        profile: { role: actor.profile.role, label: actor.profile.label, projectFinance } };
    },
    detail: (id: string) => show(thread(id)),
    evidence(id: string) {
      const { visible, searchRows } = toolsFor(context.user());
      const row = searchRows.find(item => item.id === id && item.wenceEvidence === 'limited');
      if (!row) fail(404, '这条出处已不可查看');
      return { ...ref(row), type: catalog.classes[row.type]?.name,
        fields: { ...(row.wenceProjectDuty && { 项目职责: row.wenceProjectDuty }), ...scopedRecordFields(row, visible) } };
    },
    async chat(input: Record<string, unknown>) {
      if (!input || typeof input.message !== 'string' || !input.message.trim() || input.message.length > 6000
        || !isId(input.requestId) || (input.threadId !== undefined && !isId(input.threadId))) fail(400, '请输入有效的问题');
      const message = input.message.trim();
      const actor = context.user();
      const previous = typeof input.threadId === 'string' ? thread(input.threadId) : null;
      if (previous?.requestId === input.requestId) return show(previous);
      const id = previous?.id ?? input.requestId;
      if (!previous && context.store.thread(actor.user.id, id)) return show(thread(id));
      const scope = toolsFor(actor, context, message);
      if (!scope.center) fail(409, '尚未找到唯一的研发中心档案，请核对组织设置');
      currentAssistantUsage()?.status('已确认你的岗位可以查看哪些业务资料');
      const history = previous ? currentHistory(previous, actor.profile, scope.visible) : [];
      if (history.length) currentAssistantUsage()?.status('正在核对前几轮对话和仍可查看的出处');
      const dialogue = history.filter(turn => !turn.personalCommand && !turn.compensation
        && !(turn.dependencies ?? []).some(id => scope.oldKnowledge.has(id))).slice(-12);
      const samePeriod = /^(?:同一(?:周|期间|时间段|统计区间)|沿用上轮(?:的)?(?:统计区间|日期范围))/u.test(message);
      const newPeriod = /\d\s*[年月日号]|\d{1,4}[-/]\d{1,2}|周[一二三四五六日天末]|星期[一二三四五六日天]|[上下整](?:个)?(?:周|星期)|今天|明天|昨天|(?:改|延长|缩短)到/u.test(message);
      // 写周会材料等轮次可能未查询人员。只沿用最近一次仍有权查看的查询，多区间时不猜测。
      const lastStaffing = dialogue.filter(turn => turn.staffingPeriod !== undefined).at(-1);
      const previousPeriod = lastStaffing?.staffingPeriod;
      const earlierReferences = new Map(dialogue.flatMap(turn =>
        (turn.references ?? []).filter(reference => scope.visible.has(reference.id)).map(reference => [reference.id, reference] as const)));
      const reads: {name: string; args: Parameters<CoreMindToolDefinition['execute']>; result: string}[] = [];
      const command = await context.command?.(message, input.requestId);
      const centerAccess = actor.profile.role === 'center';
      const signing = scope.signedOnlyRequest ? scope.signingEvidence() : undefined;
      const canRevealPay = /薪酬|工资|月薪|年薪|薪资/u.test(message);
      const tools = scope.tools
        .filter(item => item.name !== 'read_individual_compensation' || canRevealPay)
        .map(item => ({ ...item, reportsProgress: true, execute: async (...args: Parameters<CoreMindToolDefinition['execute']>) => {
          const live = toolsFor(context.user(), context, message);
          const authorized = live.tools.find(tool => tool.name === item.name);
          if (!authorized) {
            currentAssistantUsage()?.recordStep('本次查询未办理', { source: '当前账号的岗位授权', action: '查询前重新核对岗位范围。', result: '岗位范围已变化，未读取业务资料。' });
            fail(409, '当前职责已有变化，请重新打开问策Agent');
          }
          if (item.name === 'find_center_records' && repeatsTypeFilter(message, args[0].type, args[0].query)) {
            args[0] = { ...args[0] };
            delete args[0].query;
          }
          const meter = currentAssistantUsage();
          const title = toolProgress(item.name, args[0]);
          const step = meter?.status(title, true);
          const complete = (result: unknown) => {
            if (!meter) return;
            const details = wenceQueryEvidence(item.name, args[0], result, live.visible, (id: string) => scope.dependencies.add(id), actor.profile.organizationId ?? live.center?.id);
            const preview = centerAccess ? undefined : scopedQueryPreview(item.name, result, details);
            meter.recordStep(queryOutcome(title, result), details, step, preview);
          };
          const invalid = (error: string) => { complete({ error }); return { error }; };
          if (item.name === 'read_center_staffing') {
            const { usePreviousPeriod, from, through, asOf } = args[0];
            if (usePreviousPeriod !== undefined && typeof usePreviousPeriod !== 'boolean')
              return invalid('请明确是否沿用上轮人员统计区间');
            if (usePreviousPeriod && !previousPeriod) return invalid('没有可沿用的人员统计区间，请指定起止日期');
            if (usePreviousPeriod && (from !== undefined || through !== undefined))
              return invalid('沿用上轮人员统计区间时无需另填起止日期');
            // 兼容未传区间选项的旧调用，明确指定的新日期由本轮工具决定。
            if (previousPeriod && (usePreviousPeriod || (usePreviousPeriod === undefined && samePeriod && !newPeriod)))
              args[0] = { ...args[0], ...previousPeriod, ...(asOf !== undefined && { asOf }) };
          }
          let result;
          try { result = await authorized.execute(...args); }
          catch (error) { complete(null); throw error; }
          for (const reference of live.citations.values()) scope.keepCitation(reference);
          for (const id of live.dependencies) scope.dependencies.add(id);
          for (const id of live.taskSources) scope.taskSources.add(id);
          reads.push({ name: item.name, args, result: JSON.stringify(result) });
          complete(result);
          return result;
        } }));
      const systemPrompt = [
        '你是研枢问策Agent。理解自然提问，结合上下文选择只读业务工具，能比较方案、写管理材料。',
        centerAccess ? '服务对象为研发中心负责人。' : `当前工作范围是「${actor.profile.label}」。使用获准资料和工具回答，区分已核对数据、未覆盖的业务范围和建议。`,
        ...(actor.profile.role === 'ip' ? ['问申报办理阶段、回执或期限时，先调用 read_application_followup。按实际类型判断提交后的提醒，使用有依据的申报或补正日期。草稿未登记回执时说明待办资料。',
          '用户问材料原件时，读取对应文档或版本的附件清单。附件命中和下载地址均表明该版本有附件。文档本身的附件与各版本的附件分开描述。'] : []),
        ...(actor.profile.role === 'quality' ? ['查提测或回归执行进度时，先找提测单，再用 read_test_request_progress 按已登记结果核对。草稿计划不能当作已提测、通过或阻塞的依据。'] : []),
        ...(actor.profile.role === 'product' ? ['问共管依据或负责人时，先读取产品详情中的任命关系，再以生效任命的责任人和角色为准。'] : []),
        ...(actor.profile.role === 'project' ? ['用户问本人负责的项目时，用 find_center_records 的 projectDuty=本人负责 取数。明确区分本人负责与本部协作，只列工具核实的项目和交付，按用户所问范围引用。'] : []),
        ...(['algorithm', 'project'].includes(actor.profile.role) ? ['问某项目在某天到期的任务，用 find_center_records 的 type=Task、project 和 dueOn 按项目和日期查。使用列表返回的日期、人员、所属部门，必要时用完整任务名称打开详情。',
          '日期查询的结论先写当日任务清单。关联记录里其他日期的任务只在用户要求对照时说明，不计入当日清单。也不把它的记录放入当日清单出处。只给用户可核对的业务结果。',
          '追问同一项任务的计划完成日时，沿用上轮出处定位任务，用 read_center_record 核对当前记录的计划结束日期，只保留该任务和支持其结论的出处，写出完整年月日。当前记录缺少计划日期时说明未登记。'] : []),
        '整理周会材料或执行部门、中心约定时，用 search_center_knowledge 核对适用的发布要求。',
        '涉及中心事实时，用业务工具核对。整理上文已有结论时，可沿用对话中已经核对的依据。需要补充事实时，先找最相关的业务记录，再查关键关联。通用方案要说明假设。',
        ...(scope.tools.some(tool => tool.name === 'read_center_staffing') ? [
          '每次核算人员负荷都调用 read_center_staffing。用户同时指定任职核对日和工时区间时，同次传 asOf 和 from、through，usePreviousPeriod 传 false。沿用上轮区间时传 usePreviousPeriod=true，不另填起止日期，若改了任职核对日则传新 asOf。',
          '按同一次查询的日期和结果写明应出勤、已排、实报和待确认空档的具体人时，缺数说明原因。名册人数包括任职未核实人员，在岗人数只取 confirmedPeople。用业务名称表达，不写字段名。',
          '指定人员追加支援时传 personId 和 supportHours。按 supportImpact 的 shortfallHours 回答用足候选空档后仍需协调的最低人时，首句和算式区分新增支援总量与缺口。缺口为空表示暂不能核算。',
          '比较、复核或整理涉及支援的周会材料时，沿用上次测算的人员、日期和支援需求重新查人员负荷，用户改动的条件优先。以本轮结果更正旧答复。按 supportOptions 分别列出优先支援和保留原排期下原任务、支援各排多少、各顺延多少人时。无人替补时顺延对应工作。只有给出方案时才分配人时。'
        ] : []),
        '宽泛问题先核对与问题最相关的少量业务记录，按紧急程度给出结论和覆盖范围。拿到足够支撑结论的依据后就作答，按用户追问再查其他方向。',
        ...(centerAccess ? ['用户限定已签约时只列当前签约范围内的客户、合同和出处，空名单只说明未核实已签约客户。仅在用户要求核对未计入的合同时说明相应明细和原因。立项、拟签合同、报价或同一项目的多条关联记录都不能当作另一家已签客户。',
          '针对人数、工时、财务、个人薪酬、设备优先选对应工具。查特定团队必须把组织名称或编号传给人员工具，以工具返回的名册、有效任职和待核对的计数回答，避免从文字列表另行推算。若在岗数据不足，说明无法确认在岗人数。排期空档只能推荐核实。财务给出范围、币种与缺口，已登记小计不能作为完整年度盈亏。'] : []),
        '管理材料使用用户偏好，清晰区分事实、原因、假设和建议。正式决定到对应业务流程办理。正文用业务名称、业务编号和状态名称。内部记录 ID 和引用统一通过 referenceIds 交给页面展示，正文使用普通换行和列表序号。',
        '先写 message 的业务正文，再写 referenceIds。referenceIds 填入本轮工具返回或前文实际用到的记录 ID，整理周会材料等承接上文的答复也要填。',
        '仅返回 JSON 对象，格式示例：{"message":' + modelReplyExample('先核对目标与完成标准。', '\n\n接着按项目查看在办任务和交付记录。') + ',"referenceIds":[]}。',
      ].join('\n');
      const modelInput = { 今日: scope.today, 业务范围: centerAccess ? label(scope.center) : actor.profile.label, 问题: message,
        ...signing?.input,
        ...(previousPeriod && { 上轮人员统计区间: previousPeriod }),
        对话: dialogue.map(turn => ({ role: turn.role, message: turn.message, references: turn.references })),
        ...(lastStaffing?.supportEstimate && { 上次支援测算: lastStaffing.supportEstimate }) };
      const request = { assistantId: 'wence', sessionId: undefined, systemPrompt, input: modelInput, tools };
      const options = { dataRoot: context.dataRoot };
      async function verifySources(latest: Context, live: ReturnType<typeof toolsFor>) {
        if (JSON.stringify(latest.profile) !== JSON.stringify(actor.profile)
            || live.center?.id !== scope.center?.id || live.center?.version !== scope.center?.version)
          fail(409, '当前职责或研发中心档案已有更新，请重新提问');
        if (signing && JSON.stringify(signing.input) !== JSON.stringify(live.signingEvidence().input))
          fail(409, '签约记录已有更新，请重新提问');
        if (history.length !== (previous ? currentHistory(previous, latest.profile, live.visible).length : 0)
          || dialogue.some(turn => (turn.dependencies ?? []).some(id => live.oldKnowledge.has(id))))
          fail(409, '对话依据的访问范围已有变化，请重新发送');
        for (const read of reads) {
          const next = await live.tools.find(item => item.name === read.name)?.execute(...read.args);
          if (JSON.stringify(next) !== read.result) fail(409, '相关业务记录已有更新，请重新提问');
        }
      }
      currentAssistantStream()?.setPreviewCheck(async () => {
        const latest = context.user();
        await verifySources(latest, toolsFor(latest, context, message));
        return true;
      });
      const { value } = command ? { value: command } : await context.run(request, options).catch(async error => {
        const repairFormat = error?.code === 'invalid_model_result' && (reads.length > 0 || !!signing);
        const finishWithinBudget = error?.code === 'budget_exceeded' && reads.length > 0;
        if (!repairFormat && !finishWithinBudget) throw error;
        const latest = context.user();
        if (latest.user.id !== actor.user.id) fail(401, '请重新登录后继续');
        await verifySources(latest, toolsFor(latest, context, message));
        return context.run({ ...request, tools: [],
          systemPrompt: systemPrompt + '\n检索已完成。根据已核对记录先回答原问题，标明目前覆盖范围和还需核对的事项。',
          input: { ...modelInput, 已核对记录: reads.map(read => ({ 查询: read.name, 结果: JSON.parse(read.result) })) },
        }, options);
      });
      if (typeof value?.message !== 'string' || !value.message.trim()) fail(502, '问策Agent 本轮未给出完整答复，请重新发送');
      const latest = context.user();
      if (latest.user.id !== actor.user.id) fail(401, '请重新登录后继续');
      const live = toolsFor(latest, context, message);
      const meter = currentAssistantUsage();
      const verification = reads.length ? meter?.status('正在复核答复用到的业务记录', true) : undefined;
      await verifySources(latest, live);
      // 模型执行后再次检查会话是否被删除或已收到另一轮答复。
      const current = context.store.thread(actor.user.id, id);
      if (current?.requestId === input.requestId) return show(thread(id));
      if (previous?.messages.at(-1)?.id !== current?.messages.at(-1)?.id) fail(409, '对话已更新，请重新打开后继续');
      const dueDates = new Set(reads.flatMap(({ name, args: [input] }) =>
        name === 'find_center_records' && taskType(input.type) && typeof input.dueOn === 'string' && validCalendarDate(input.dueOn)
          ? [input.dueOn] : []));
      const dueDate = dueDates.size === 1 ? [...dueDates][0] : undefined;
      const answer = value.message.trim();
      // 追问可省略签约条件。本轮工具若同时查了两类客户，保留双方的依据。
      const customerReads = reads.filter(read => read.name === 'read_customer_evidence');
      const roster = signing ?? (customerReads.length && customerReads.every(read => read.args[0].signedOnly === true)
        ? live.signingEvidence() : undefined);
      // 已读的未签合同只支持排除说明。上轮引用和本轮自动附带的出处也按当前名单核对。
      const signedSources = roster && new Set(roster.input.当前签约范围.flatMap(customer => [
        customer.id, ...customer.contracts.filter(item => item.signed).map(item => item.id), ...customer.feedback.map(item => item.id),
      ]));
      if (roster && signedSources && /未计入|未纳入|不计入|不纳入|排除|剔除/u.test(answer)) {
        const signedNames = new Set(roster.input.当前签约范围.map(customer => customer.title));
        for (const item of roster.input.未计入的合同记录)
          if (answer.includes(item.title) || (!signedNames.has(item.customer) && answer.includes(item.customer))) signedSources.add(item.id);
      }
      const inScope = (id: string) => {
        const record = live.visible.get(id);
        if (signedSources && (roster?.sourceIds.has(id) || record?.type === 'Contract') && !signedSources.has(id)) return false;
        return !dueDate || !record || !isA(record.type, 'Task') || record.data.plannedEnd === dueDate;
      };
      const selected = strings(value.referenceIds).flatMap(id => {
        const current = scope.citations.get(id);
        const earlier = earlierReferences.get(id);
        const reference = earlier ? preferReference(current, earlier) : current;
        return reference && live.visible.has(id) && inScope(id) ? [reference] : [];
      });
      const namedTasks = ['algorithm', 'project'].includes(actor.profile.role) ? [...scope.citations.keys()].filter(id => {
        const row = live.visible.get(id);
        const title = normalized(row?.data.nameZh);
        return row && isA(row.type, 'Task') && title && normalized(answer).includes(title);
      }) : [];
      const taskReferences = [...new Set([...namedTasks, ...scope.taskSources])].filter(inScope).slice(0, 5)
        .flatMap(id => live.visible.has(id) && scope.citations.has(id) ? [scope.citations.get(id)!] : []);
      const references = selected.length || taskReferences.length ? [...taskReferences, ...selected]
        : [...scope.citations.values()].filter(reference => inScope(reference.id)).slice(0, 8);
      const unique = [...new Map(references.map(item => [item.id, item])).values()].flatMap(item => {
        const passages = live.knowledgeCitations.get(item.id) ?? scope.knowledgeCitations.get(item.id) ?? [];
        return [item, ...passages.filter(ref => ref.title !== item.title || ref.downloadUrl !== item.downloadUrl
          || ref.route !== item.route || ref.excerpt !== item.excerpt)];
      }).slice(0, 12);
      const compensation = reads.some(read => read.name === 'read_individual_compensation');
      const staffingPeriods = new Map<string, StaffingPeriod>();
      const snapshots = new Set<string>();
      const estimates = new Map<string, SupportEstimate>();
      for (const read of reads) {
        if (read.name !== 'read_center_staffing') continue;
        const { from, through, snapshot, supportImpact, supportOptions, staffing } = JSON.parse(read.result);
        if (from && through) staffingPeriods.set(`${from}/${through}`, { from, through });
        if (snapshot) snapshots.add(snapshot);
        const { personId, organizationId } = read.args[0];
        if (supportImpact && typeof personId === 'string' && staffing[0]?.id === personId) {
          const estimate = { personId, asOf: snapshot, from, through, supportImpact, supportOptions,
            ...(typeof organizationId === 'string' && { organizationId }) };
          estimates.set(JSON.stringify(estimate), estimate);
        }
      }
      const staffingPeriod = staffingPeriods.size === 1 ? staffingPeriods.values().next().value : undefined;
      if (staffingPeriod && snapshots.size === 1) staffingPeriod.asOf = snapshots.values().next().value;
      const dependencies = [...new Set([...scope.dependencies, ...dialogue.flatMap(turn => turn.dependencies ?? [])])];
      const access = accessStamp(actor.profile, dependencies, scope.visible);
      if (access !== accessStamp(latest.profile, dependencies, live.visible) || dependencies.some(id => !live.visible.has(id)))
        fail(409, '对话依据的访问范围已有变化，请重新发送');
      if (verification) meter.recordStep('已复核答复所用资料', {
        source: '本轮查询记录和答复引用的出处', action: '按当前岗位重新核对了 ' + reads.length + ' 次查询的结果。',
        result: unique.length ? '查询结果一致，答复附有 ' + unique.length + ' 处可回查的出处。' : '查询结果一致，本轮没有附带出处。',
      }, verification);
      const item: Thread = { id, kind: 'wence', updatedAt: new Date().toISOString(), title: previous?.title || message.slice(0, 45), requestId: input.requestId,
        messages: [...(previous?.messages || []), { id: randomUUID(), role: 'user', message, dependencies, access, compensation, ...(command && {personalCommand: true}) },
          { id: randomUUID(), role: 'assistant', message: answer, references: unique, dependencies, access, compensation,
            ...(staffingPeriods.size > 0 && { staffingPeriod: staffingPeriod ?? null }),
            ...(estimates.size === 1 && staffingPeriod?.asOf && { supportEstimate: estimates.values().next().value }),
            ...(command && {links: command.links, personalCommand: true}) }] };
      context.store.saveThread(actor.user.id, item);
      return show(thread(id));
    },
  };
}
