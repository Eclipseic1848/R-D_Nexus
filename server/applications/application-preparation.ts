import { isA } from '../ontology/catalog.mjs';
import { runCoreMindJson } from '../assistants/coremind-runtime.mjs';
import { validCalendarDate } from '../../shared/time/time.mjs';

type ApplicationRecord = {
  id: string;
  type: string;
  version: number;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
  data: Record<string, unknown>;
};
type ApplicationUser = { role: string; personId?: string | null };
type ApplicationAccess = (user: ApplicationUser, record: ApplicationRecord, records: ApplicationRecord[]) => boolean;
type ApplicationSource = {
  caseId: string;
  records: ApplicationRecord[];
  user: ApplicationUser;
  canRead: ApplicationAccess;
  canWrite: ApplicationAccess;
};

export type ApplicationFollowUpInput = {
  basisToken: string;
  selections: { ruleId: string; materialId: string }[];
  title: string;
  description: string;
  dueOn?: string;
  ruleId?: string;
  roundId?: string;
  requestId: string;
};

const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
  : typeof value === 'string' && value ? [value] : [];
const live = (record?: ApplicationRecord): record is ApplicationRecord => !!record && !record.archived && !record.deleted;
const reference = ({ id, version, type, data }: ApplicationRecord) => ({ id, title: string(data.nameZh) || id, version, type });
const calendar = (value: unknown) => validCalendarDate(value) ? string(value) : '';
export const completedApplicationStatuses = new Set(['已完成', '已关闭', '已取消', '已归档', '已终止', '已撤回', '已授权', '已登记', '已核定', '已到账']);
const recordStatus = (record: ApplicationRecord, status?: ApplicationRecord) => status ? reference(status).title : (record.frozen ? '已冻结' : '草稿');

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function canPrepareApplication(record: ApplicationRecord, records: ApplicationRecord[], user: ApplicationUser, canWrite: ApplicationAccess) {
  if (!live(record) || record.type !== 'ApplicationCase' || record.frozen || user.role === 'viewer') return false;
  const status = records.find(item => item.id === record.data.currentStatus && live(item));
  return !completedApplicationStatuses.has(recordStatus(record, status)) && canWrite(user, record, records);
}

export function applicationPreparation({ caseId, records, user, canRead, canWrite }: ApplicationSource) {
  const current = records.filter(live);
  const byId = new Map(records.map(record => [record.id, record]));
  const get = (id: unknown) => byId.get(string(id));
  const readable = (record?: ApplicationRecord): record is ApplicationRecord => live(record) && canRead(user, record, records);
  const linked = (value: unknown) => [...new Set(ids(value))].map(get).filter(readable);
  const visibleReference = (record?: ApplicationRecord) => readable(record) ? reference(record) : null;
  const evidenceOf = (record: ApplicationRecord) => linked(record.data.supportedBy).map(reference);
  const statusOf = (record: ApplicationRecord) => {
    const status = get(record.data.currentStatus);
    return recordStatus(record, readable(status) ? status : undefined);
  };

  const application = get(caseId);
  if (!readable(application) || application.type !== 'ApplicationCase') fail(404, '请选择可查看的成果申报');
  const data = application.data;
  const subject = get(data.applicationSubject);
  if (!readable(subject)) fail(404, '申报成果不在当前可查看范围');
  const office = visibleReference(get(data.applicationOffice));
  const projects = linked(data.applicationProject).map(reference);
  const rules = linked(data.governedBy).filter(record => isA(record.type, 'EvaluationRule') || isA(record.type, 'Standard'));
  const scopeRecords = [application, subject, ...linked(subject.data.protects)];
  const scopeIds = new Set(scopeRecords.map(record => record.id));
  const evidenceIds = new Set(scopeRecords.flatMap(record => ids(record.data.supportedBy)));
  const processEvidenceIds = new Set(records.flatMap(record => {
    if (record.type === 'ExaminationRound') return ids(record.data.noticeVersion);
    if (record.type === 'FilingSubmission' || record.type === 'Decision' && ids(record.data.decisionAbout).includes(application.id))
      return ids(record.data.supportedBy);
    return [];
  }));
  const casesMentioned = (record: ApplicationRecord) => ids(record.data.aboutEntity).filter(id => get(id)?.type === 'ApplicationCase');
  const linkedMaterials = current.flatMap(record => {
    if (record.type !== 'DocumentVersion' || !readable(record) || processEvidenceIds.has(record.id)) return [];
    const document = get(record.data.documentVersionOf);
    if (document && !readable(document)) return [];
    const revisionCases = casesMentioned(record);
    const materialCases = revisionCases.length || !document ? revisionCases : casesMentioned(document);
    if (materialCases.length && !materialCases.includes(application.id)) return [];
    const productVersions = ids(record.data.aboutEntity).filter(id => get(id)?.type === 'ProductVersion');
    if (productVersions.length && [...scopeIds].some(id => get(id)?.type === 'ProductVersion')
        && !productVersions.some(id => scopeIds.has(id))) return [];
    const related = (item: ApplicationRecord) => scopeIds.has(item.id) || evidenceIds.has(item.id)
      || ids(item.data.aboutEntity).some(id => scopeIds.has(id));
    if (!related(record) && !(document && related(document))) return [];
    const ruleIds = [record, ...(document ? [document] : [])]
      .flatMap(item => [...ids(item.data.governedBy), ...ids(item.data.aboutEntity)]);
    return [{ record, document, ruleIds }];
  });
  const materials = linkedMaterials.map(({ record, document }) => ({
    ...reference(record), revision: string(record.data.revisionId) || string(record.data.versionLabel),
    document: visibleReference(document), evidence: evidenceOf(record),
  }));
  const requirements = rules.map(rule => ({
    ...reference(rule),
    description: string(rule.data.description) || string(rule.data.formulaText),
    revision: string(rule.data.versionLabel) || string(rule.data.revisionId),
    evidence: evidenceOf(rule),
    materialIds: linkedMaterials.filter(item => item.ruleIds.includes(rule.id)).map(item => item.record.id),
  }));
  const rounds = current.filter(record => record.type === 'ExaminationRound' && record.data.examinationCase === application.id && readable(record))
    .sort((left, right) => Number(right.data.roundNumber) - Number(left.data.roundNumber)).map(record => ({
      ...reference(record), noticeKind: string(record.data.noticeKind), notice: visibleReference(get(record.data.noticeVersion)),
      receivedOn: calendar(record.data.noticeReceivedOn), replyDueOn: calendar(record.data.replyDueOn),
      internalDueOn: calendar(record.data.internalDueOn), status: statusOf(record),
    }));
  const roles = current.filter(record => record.type === 'RoleAssignment' && [application.id, subject.id].includes(string(record.data.assignmentScope)) && readable(record))
    .map(record => ({ ...reference(record), person: visibleReference(get(record.data.assignmentAgent)),
      role: visibleReference(get(record.data.assignmentRole)), evidence: evidenceOf(record) }));
  const conditions: string[] = [];
  if (!office) conditions.push('补充申报受理机构');
  if (!requirements.length) conditions.push('关联本案适用的申报要求及版本');
  if (!materials.length) conditions.push('关联本案拟使用的材料修订');
  if (!roles.some(item => item.person && item.role && item.evidence.length)) conditions.push('核对申报主体、承担角色及其依据');

  return {
    application: { ...reference(application), status: statusOf(application), kind: string(data.applicationKind),
      procedure: string(data.procedureKind), jurisdiction: string(data.jurisdiction), internalDueOn: calendar(data.internalDueOn) },
    subject: reference(subject), office, projects, requirements, materials, rounds, roles,
    programDeadline: subject.type === 'FundingProgram' ? calendar(subject.data.programDeadline) : '',
    conditions, canSave: canPrepareApplication(application, records, user, canWrite),
  };
}

export type ApplicationPreparation = ReturnType<typeof applicationPreparation>;

export const applicationFollowUpKind = 'ApplicationMaterialFollowUp';

export function isApplicationFollowUp(record: ApplicationRecord, records: ApplicationRecord[]) {
  return record.type === 'Issue' && record.data.recordBasis === applicationFollowUpKind && records.some(item =>
    item.type === 'ActionExecution' && item.data.executesAction === 'ACTION-application-follow-up-save'
    && ids(item.data.aboutEntity).includes(record.id));
}

export function applicationFollowUpBasis(view: ApplicationPreparation, input: Partial<ApplicationFollowUpInput>) {
  if (!Array.isArray(input.selections)) fail(422, '请核对每项适用要求和对应材料');
  const selectedRule = view.requirements.find(rule => rule.id === input.ruleId);
  const round = view.rounds.find(item => item.id === input.roundId);
  if ((input.ruleId && !selectedRule) || (input.roundId && !round)) fail(422, '请选择本案的适用要求或审查轮次');
  const selections = new Map<string, ApplicationPreparation['materials'][number]>();
  for (const item of input.selections) {
    const material = view.materials.find(candidate => candidate.id === item?.materialId);
    if (!material || !view.requirements.some(rule => rule.id === item?.ruleId) || selections.has(item.ruleId)) {
      fail(422, '请选择本案材料，并逐项确认对应的要求');
    }
    selections.set(item.ruleId, material);
  }
  const rules = view.requirements.filter(rule => selections.has(rule.id) || rule.id === selectedRule?.id);
  const sources = new Set([view.subject.id]);
  const materialNotes = rules.map(rule => {
    const material = selections.get(rule.id);
    sources.add(rule.id);
    for (const item of rule.evidence) sources.add(item.id);
    if (material) {
      sources.add(material.id);
      if (material.document) sources.add(material.document.id);
      for (const item of material.evidence) sources.add(item.id);
    }
    return `${rule.title}${rule.revision ? `（${rule.revision}）` : ''} · ${material
      ? `${material.title}${material.revision ? `（${material.revision}）` : ''}` : '待补材料'}`;
  });
  if (round) {
    sources.add(round.id);
    if (round.notice) sources.add(round.notice.id);
  }
  const deadlineNotes = [
    view.application.internalDueOn && `申报内部期限 ${view.application.internalDueOn}`,
    view.programDeadline && `批次申报截止日 ${view.programDeadline}`,
    round?.internalDueOn && `本轮内部期限 ${round.internalDueOn}`,
    round?.replyDueOn && `正式答复截止日 ${round.replyDueOn}`,
  ].filter(Boolean);
  return { selectedRule, rules, round, selections, deadlineNotes, sourceIds: [...sources], materialNotes: [...materialNotes, ...deadlineNotes] };
}

const applicationDraftPrompt = `你协助经办人拟订一条申报材料待办。若指定“待办目标”，标题和说明都只围绕该要求，标题写出该要求名称。依据本轮通知和实际选用的材料，写清核对、补齐或复核的下一步。没有选用材料时，说明需要补齐或确认哪项材料。成果或材料版本号、日期只引用对应记录中的明确值。只返回一个 JSON 对象，包含 title（可执行的待办标题）和 description（办理说明）。`;

export async function draftApplicationFollowUp(view: ApplicationPreparation,
  basis: ReturnType<typeof applicationFollowUpBasis>, { run = runCoreMindJson, dataRoot, revision }: {
    run?: typeof runCoreMindJson; dataRoot?: string; revision?: { title?: unknown; description?: unknown; instruction?: unknown };
  } = {}) {
  const current = revision && { title: string(revision.title), description: string(revision.description), instruction: string(revision.instruction) };
  if (current && (!current.instruction || current.instruction.length > 6000 || current.title.length > 240 || current.description.length > 6000)) {
    fail(422, '请核对待办标题、办理说明和修改意见。');
  }
  const prompt = current ? applicationDraftPrompt + ' 本轮按修改意见修订当前草稿，只返回这次要改的字段；保留其他已核对内容。' : applicationDraftPrompt;
  const { value } = await run({ assistantId: 'application-follow-up', sessionId: undefined, systemPrompt: prompt, input: {
    application: view.application.title, subject: view.subject.title, office: view.office?.title,
    待办目标: basis.selectedRule?.title,
    requirements: (basis.selectedRule ? [basis.selectedRule] : basis.rules).map(rule => ({
      title: rule.title, description: rule.description,
      material: basis.selections.get(rule.id),
    })),
    notes: basis.deadlineNotes,
    ...(basis.rules.length === 0 && { conditions: view.conditions }),
    round: basis.round?.notice?.title,
    ...(current && { 当前草稿: { title: current.title, description: current.description }, 修改意见: current.instruction }),
  } }, { dataRoot });
  const title = string(value.title ?? current?.title), description = string(value.description ?? current?.description);
  if (!title || title.length > 240 || !description || description.length > (current ? 6000 : 3000)) fail(502, '待办未整理完整，请重新拟订');
  return { title, description };
}
