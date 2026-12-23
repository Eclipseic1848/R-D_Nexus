import { defineTool } from 'coremind-ai';
import type { CoreMindToolDefinition } from 'coremind-ai';
import { businessModules } from '../../src/management/management.js';
import { catalog, isA } from '../ontology/catalog.mjs';
import { isSensitivePersonnelRecord } from '../organization/organization-access.ts';
import { archivedForBusiness } from '../knowledge/knowledge-access.ts';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { schedulingTools } from './workbench-scheduling.ts';
import type { SchedulingQueries } from './workbench-scheduling.ts';
import type { WorkReportView } from '../work-reports/work-report.ts';
import type { WorkBenchData, WorkBenchItem, WorkBenchLink } from '../../shared/workbench/workbench.ts';

type WorkspaceRecord = { id: string; type: string; data: Record<string, unknown>; updatedAt?: string; archived?: boolean; deleted?: boolean };
export type WorkbenchToolContext = {
  desk: WorkBenchData;
  records: WorkspaceRecord[];
  personId?: string | null;
  readReport?: (date: string) => WorkReportView;
  scheduling?: SchedulingQueries;
};

const internalTypes = new Set(['ActionExecution', 'ActionDefinition', 'AuditRecord', 'StateRecord', 'ControlledConcept', 'PermissionPolicy', 'AccessGrant']);
const modules = Object.entries(businessModules);
const sections = modules.flatMap(([moduleId, module]) => module.tabs.map(tab => ({
  ...tab, route: moduleId + '/' + tab.id, section: module.label,
})));
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const stringParam = { type: 'string' };
const offsetParam = { type: 'integer', minimum: 0 };
const readTool = (name: string, description: string, properties: Record<string, unknown>,
  execute: CoreMindToolDefinition['execute'], required: string[] = []) => defineTool({
  name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
  effect: { operations: ['read'], reversible: true }, execute,
});
const page = <T,>(rows: T[], offset: unknown) => {
  const start = typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  return { total: rows.length, nextOffset: start + 20 < rows.length ? start + 20 : null, rows: rows.slice(start, start + 20) };
};

export function createWorkbenchTools({ desk, records, personId, readReport, scheduling }: WorkbenchToolContext) {
  const items = new Map<string, WorkBenchItem>();
  const links = new Map<string, WorkBenchLink>();
  const active = records.filter(record => !record.deleted && !archivedForBusiness(record));
  const byId = new Map(active.map(record => [record.id, record]));
  const searchable = active.filter(record => !internalTypes.has(record.type) && !isSensitivePersonnelRecord(record.type));
  const searchableById = new Map(searchable.map(record => [record.id, record]));
  const typeLabel = (type: string): string => catalog.classes[type]?.name || type;
  const title = (record: WorkspaceRecord) => text(record.data.nameZh) || record.id;
  const status = (record: WorkspaceRecord) => text(byId.get(text(record.data.currentStatus))?.data.nameZh);
  function remember(item: WorkBenchItem) {
    items.set(item.id, item);
    return item;
  }
  function recordItem(record: WorkspaceRecord) {
    return remember({ id: record.id, title: title(record), type: record.type, typeLabel: typeLabel(record.type),
      status: status(record), actionLabel: '查看详情', actionEnabled: true, updatedAt: record.updatedAt || '' });
  }
  function link(route: string, label: string) {
    const entry = { id: route, route, label };
    links.set(route, entry);
    return entry;
  }
  const tools = [
    readTool('read_my_inbox', '查询本人可办事项。all 为全部待办（含无期限），today 仅今天截止，overdue 已逾期，recent 是最近更新的提醒。各范围可分别查询总数、截止日和下一步。', {
      scope: { type: 'string', enum: ['all', 'today', 'overdue', 'recent'] }, query: stringParam, offset: offsetParam,
    }, ({ scope, query, offset }) => {
      const candidates = scope === 'recent' ? desk.reminders : desk.items;
      const keyword = text(query).toLowerCase();
      const matching = candidates.map(item => isSensitivePersonnelRecord(item.type)
        ? { ...item, title: item.typeLabel, actionReason: undefined } : item).filter(item =>
        (scope !== 'today' || item.dueAt === desk.today) && (scope !== 'overdue' || Boolean(item.dueAt && item.dueAt < desk.today))
        && [item.title, item.typeLabel, item.status, item.actionLabel, item.id].some(field => field.toLowerCase().includes(keyword)));
      const { total, nextOffset, rows } = page(matching, offset);
      return { today: desk.today, total, nextOffset, items: rows.map(remember), itemIds: rows.map(item => item.id) };
    }),
    readTool('search_business_records', '在当前用户可见的业务档案中查找任务、需求、项目、客户等记录。query 按标题、编号、业务编码匹配；type 可填中文或英文类型。mine 仅查本人负责或承办的记录。', {
      query: stringParam, type: stringParam, mine: { type: 'boolean' }, offset: offsetParam,
    }, ({ query, type, mine, offset }) => {
      const keyword = text(query).toLowerCase(), kind = text(type);
      const typeId = kind && (Object.keys(catalog.classes).find(id => typeLabel(id) === kind) || kind);
      const matches = searchable.filter(record => (!typeId || isA(record.type, typeId))
        && (!mine || Boolean(personId && (record.data.ownedBy === personId || record.data.workAssignee === personId)))
        && [title(record), record.id, ...[record.data.businessCode].flat()].some(value => text(value).toLowerCase().includes(keyword)));
      const { total, nextOffset, rows } = page(matches, offset);
      return { total, nextOffset, items: rows.map(recordItem), itemIds: rows.map(item => item.id) };
    }),
    readTool('read_business_record', '按编号查业务详情，读取该记录的说明、验收条件、业务字段及当前可见的关联记录。', { id: stringParam }, ({ id }) => {
      const record = searchableById.get(text(id));
      if (!record) return { found: false };
      const columns = sections.filter(tab => tab.types.includes(record.type)).flatMap(tab => tab.columns);
      const fields: Record<string, string | number | boolean> = {};
      for (const key of new Set(['description', 'acceptanceCriteria', 'plannedStart', 'plannedEnd', ...columns])) {
        if (!catalog.attributes[key] || ['nameZh', 'contactReference'].includes(key)) continue;
        const value = record.data[key];
        if (typeof value === 'string' && value) fields[catalog.attributes[key].name] = value.slice(0, 1800);
        else if (typeof value === 'number' || typeof value === 'boolean') fields[catalog.attributes[key].name] = value;
      }
      const related: { relation: string; record: WorkBenchItem }[] = [];
      function include(key: string, target: WorkspaceRecord) {
        if (related.length < 20) related.push({ relation: catalog.relations[key].name, record: recordItem(target) });
      }
      for (const [key, value] of Object.entries(record.data)) {
        if (!catalog.relations[key]) continue;
        for (const otherId of [value].flat()) {
          const target = searchableById.get(text(otherId));
          if (target && target.id !== record.id) include(key, target);
        }
      }
      for (const other of searchable) {
        if (related.length >= 20) break;
        if (other.id === record.id) continue;
        for (const [key, value] of Object.entries(other.data)) {
          if (catalog.relations[key] && [value].flat().includes(record.id)) include(key, other);
        }
      }
      return { record: recordItem(record), fields, related, itemIds: [record.id, ...new Set(related.map(row => row.record.id))] };
    }, ['id']),
    readTool('find_business_entry', '查找平台实际菜单与入口。query 可填模块、页签或记录类型名称；不指定时列出业务模块。', { query: stringParam }, ({ query }) => {
      const keyword = text(query).toLowerCase();
      const entries = keyword ? sections.filter(tab => [tab.section, tab.label, ...tab.types.map(typeLabel)].some(value =>
        value.toLowerCase().includes(keyword))).map(tab => link(tab.route, tab.section + ' · ' + tab.label))
        : modules.map(([route, module]) => link(route, module.label));
      if (keyword && ['工作填报', '工作日报', '帮我填日报'].some(label => label.includes(keyword))) {
        entries.unshift(link('work', '工作填报'));
        if (readReport) entries.unshift(link('work-report', '帮我填日报'));
      }
      return { entries, linkIds: entries.map(entry => entry.id) };
    }),
    readTool('read_my_work_report', '获取本人指定日期的工作日报、可关联工作、已填条目、草稿及填报步骤。linkIds 提供该日填报入口。nextOffset 可读取后续条目，条目正文返回前 1000 字。', {
      date: { type: 'string', description: '工作日期 YYYY-MM-DD，默认上海今天' },
      offset: offsetParam,
    }, ({ date, offset }) => {
      const day = date === undefined ? desk.today : text(date);
      if (!validCalendarDate(day)) return { error: '请提供有效工作日期 YYYY-MM-DD' };
      if (!readReport || !personId) return { date: day, canReport: false, steps: [], itemIds: [], linkIds: [] };
      const report = readReport(day);
      if (report.person.id !== personId) return { date: day, canReport: false, steps: [], itemIds: [], linkIds: [] };
      const choices = page(report.candidates.filter(item => searchableById.has(item.id)), offset);
      const steps = ['从「工作填报 → 帮我填日报」进入，选择日期并填写工作原文', '点「整理工作原文」，核对后点「加入填报条目」，也可直接添加填报条目',
        choices.total ? '每条核对关联工作、工作内容和实际人时，点「提交齐备条目」；尚未确定归属可先保存草稿'
          : '当天没有可关联工作。核对工作内容和实际人时后，目前只能点「保存草稿」。'];
      const logs = page(report.submitted.filter(item => searchableById.get(item.id)?.data.workAssignee === personId), offset);
      const drafts = page(report.draft.rows, offset);
      const candidates = choices.rows;
      const submitted = logs.rows.map(item => ({
        id: item.id, name: item.name, description: item.description.slice(0, 1000), hours: item.hours, status: item.status,
        workId: searchableById.has(item.workId) ? item.workId : null,
      }));
      const itemIds = [...candidates, ...submitted].map(row => row.id);
      for (const id of itemIds) recordItem(searchableById.get(id)!);
      const draft = { sourceText: report.draft.sourceText, rows: drafts.rows.map(row => ({
        workId: row.workId && searchableById.has(row.workId) ? row.workId : null, description: row.description.slice(0, 1000), hours: row.hours,
      })) };
      const entry = link('work-report/workbench?date=' + day, '填写 ' + day + ' 日报');
      return { date: day, canReport: true, steps, candidates, submitted, draft, itemIds, linkIds: [entry.id],
        candidateCount: choices.total, submittedCount: logs.total, draftRowCount: drafts.total,
        nextOffset: choices.nextOffset ?? logs.nextOffset ?? drafts.nextOffset,
        ...(choices.total === 0 && { arrangement: '请主管在「组织人才 → 工作安排」中安排这项工作，关联后再提交。' }) };
    }),
  ];
  if (scheduling) tools.push(...schedulingTools(scheduling, personId || '', desk.today, id => {
    const record = searchableById.get(id);
    if (!record) return false;
    const item = recordItem(record);
    if (record.type === 'LeaveRequest') item.title = '已批准请假';
    return true;
  }, link));
  return { tools, items, links };
}
