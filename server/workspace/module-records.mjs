import { recordReference } from '../../shared/management/record-reference.mjs';
import { isA } from '../ontology/catalog.mjs';
import { assistantRecordTabs, businessModules, workModule } from '../../shared/management/modules.mjs';

// 组织范围、负责人和侧栏当前岗位在各个业务模块都会用到。
const organization = ['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Employment', 'Position'];
const moduleTypes = new Map(Object.entries({ ...businessModules, work: workModule }).map(([key, module]) => [
  key, new Set([...organization, ...module.tabs.flatMap(tab => tab.types), ...(assistantRecordTabs[key]?.types ?? [])]),
]));
moduleTypes.set('navigation', new Set(organization));
moduleTypes.set('home', moduleTypes.get('navigation'));

// 详情和旧客户端请求完整工作区，保留所有历史入口。
export function moduleIncludesType(module, type) {
  return moduleTypes.get(module)?.has(type) ?? true;
}

// 数据治理的来源和日志详情包括长原文。只读行保留列表展示、筛选、排序和搜索所需字段。
const logFields = new Map(['SourceRecord', 'ActionExecution', 'StateRecord', 'AuditRecord'].map(type => {
  const tab = businessModules.D11.tabs.find(item => item.types.includes(type));
  return [type, [...tab.columns, 'ownedBy', 'currentStatus', 'description', 'businessCode', 'testCaseKey', 'externalTicketCode']];
}));

function moduleRow(record, types, pending) {
  if (pending.has(record.id)) return record;
  if (!types.has(record.type)) return recordReference(record, isA(record.type, 'Project'));
  const fields = logFields.get(record.type);
  if (!fields || record.canEdit || record.canDelete || record.canRestore) return record;
  const data = {};
  for (const key of fields) if (Object.hasOwn(record.data, key)) data[key] = record.data[key];
  return { ...record, data };
}

export function projectModule(state, module, pending = new Set(state.notifications.map(item => item.id))) {
  const types = moduleTypes.get(module);
  if (!types) return;
  state.workspaceModule = module;
  state.records = state.records.map(record => moduleRow(record, types, pending));
}

export function prepareModuleResponse(state, module, params, digest, snapshotId) {
  const types = moduleTypes.get(module);
  if (!types) return;
  const { records, user, notifications } = state;
  const pending = new Set(notifications.map(item => item.id));
  // 快照固定原文；可见顺序决定关联的过滤结果。权限、知识正文和待办仍按这次请求核对。
  const scope = digest(JSON.stringify([snapshotId, user.id, user.role, user.personId, [...pending],
    records.map(r => [r.id, r.canEdit, r.canDelete, r.canRestore, r.knowledgeBodyOmitted])]));
  const navigation = moduleTypes.get('navigation');
  let referencesOnly;
  function version(key) {
    if (moduleTypes.get(key) !== navigation) return digest(scope + ':' + key);
    // 导航和管理统计没有业务详情。仅更新时间变化时仍复用原引用，最近更新列表独立刷新。
    referencesOnly ??= records.map(record => moduleRow(record, navigation, pending));
    return digest(JSON.stringify([user.id, user.role, user.personId, key, referencesOnly]));
  }
  state.workspaceModule = module;
  state.recordVersion = version(module);
  const known = params.get('known');
  if (known === state.recordVersion) {
    delete state.records;
    return;
  }
  const from = params.get('from');
  const previous = moduleTypes.get(from);
  if (!previous || from === module || known !== version(from)) {
    if (types === navigation) state.records = referencesOnly;
    else projectModule(state, module, pending);
    return;
  }

  // 旧页面仍接收整行。支持按位置还原摘要的页面无需重复下载编号和标题，项目摘要另含编辑权限。
  const references = params.get('referenceRows') === '1';
  const rows = [];
  state.recordChanges = [];
  records.forEach((record, i) => {
    if (types.has(record.type) === previous.has(record.type) || pending.has(record.id)) return;
    if (references && !types.has(record.type) && !isA(record.type, 'Project')) rows.push(i);
    else state.recordChanges.push(moduleRow(record, types, pending));
  });
  if (rows.length) state.referenceRows = rows;
  delete state.records;
}
