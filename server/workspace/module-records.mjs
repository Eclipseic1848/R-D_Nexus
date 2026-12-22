import { isA } from '../ontology/catalog.mjs';
import { assistantRecordTabs, businessModules, workModule } from '../../shared/management/modules.mjs';

// 组织范围、负责人和侧栏当前岗位在各个业务模块都会用到。
const organization = ['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Employment', 'Position'];
const moduleTypes = new Map(Object.entries({ ...businessModules, work: workModule }).map(([key, module]) => [
  key, new Set([...organization, ...module.tabs.flatMap(tab => tab.types), ...(assistantRecordTabs[key]?.types ?? [])]),
]));
moduleTypes.set('navigation', new Set(organization));
moduleTypes.set('home', moduleTypes.get('navigation'));

export function projectModule(state, module) {
  const types = moduleTypes.get(module);
  if (!types) return;
  const pending = new Set(state.notifications.map(item => item.id));
  state.workspaceModule = module;
  // 仅从已完成权限过滤的记录生成引用，保留原顺序和跨模块待办。
  state.records = state.records.map(record => {
    const { id, type, data, archived, deleted, knowledgeBodyOmitted } = record;
    if (types.has(type) || pending.has(id)) return record;
    // 项目计划的操作入口与教程按可编辑、未冻结两个条件判定。
    return { id, type, data: { nameZh: data.nameZh }, archived: archived || undefined,
      ...(isA(type, 'Project') && { canEdit: record.canEdit, frozen: record.frozen }),
      deleted: deleted || undefined, knowledgeBodyOmitted, managedKnowledge: record.knowledgeLibrary ? true : undefined };
  });
}

// 两个模块都用本次已验权的记录与待办生成。版本还覆盖记录顺序，避免合并已撤回或错位的行。
export function prepareModuleResponse(state, module, params, digest) {
  const { records, user, notifications } = state;
  const version = view => digest(JSON.stringify([user.id, user.role, user.personId, view.workspaceModule, view.records]));
  projectModule(state, module);
  if (!state.workspaceModule) return;
  state.recordVersion = version(state);
  const known = params.get('known');
  if (!known) return;
  if (known === state.recordVersion) {
    delete state.records;
    return;
  }
  const from = params.get('from');
  if (!moduleTypes.has(from) || from === module) return;
  const previous = { records, notifications };
  projectModule(previous, from);
  if (known !== version(previous)) return;

  // 详情沿用原对象；同一记录在两个模块都是摘要时内容也相同。升为详情和退回摘要都要下发。
  state.recordChanges = state.records.filter((record, i) =>
    (record === records[i]) !== (previous.records[i] === records[i]));
  delete state.records;
}
