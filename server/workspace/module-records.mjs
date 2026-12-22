import { isA } from '../ontology/catalog.mjs';
import { assistantRecordTabs, businessModules, workModule } from '../../shared/management/modules.mjs';

// 组织范围、负责人和侧栏当前岗位在各个业务模块都会用到。
const organization = ['Person', 'Organization', 'OrganizationalUnit', 'Team', 'Employment', 'Position'];
const moduleTypes = new Map(Object.entries({ ...businessModules, work: workModule }).map(([key, module]) => [
  key, new Set([...organization, ...module.tabs.flatMap(tab => tab.types), ...(assistantRecordTabs[key]?.types ?? [])]),
]));
moduleTypes.set('navigation', new Set(organization));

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
