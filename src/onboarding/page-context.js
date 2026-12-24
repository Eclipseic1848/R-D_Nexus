import { assistantRecordTabs, assistantWorkspaces, businessModules, recordAssistantEntries } from '../management/management.js';
import { isManagementRole } from '../../shared/organization/account-roles.mjs';

export function pageTourContext({ route, title, state, catalog, byId, record, tab, modal, focusedCapability }) {
  const [root, section, target] = route.split('/');
  const role = state.user.role;
  const base = { route, title, role, pageKey: root };
  if (modal) {
    const type = modal.record?.type || modal.initialType || record?.type;
    const action = modal.kind === 'edit' ? modal.record ? 'existing' : 'new' : modal.action?.id;
    return { ...base, modalKind: modal.kind, modalType: type, actionLabel: modal.action?.label,
      title: modal.action?.label || catalog.classes[type]?.name || title,
      pageKey: ['modal', modal.kind, modal.kind === 'password' ? (modal.account ? 'reset' : 'self') : action,
        modal.kind === 'password' ? null : type].filter(Boolean).join('/') };
  }
  if (root === 'record') return record ? { ...base, recordType: record.type, tab, pageKey: ['record', record.type, tab].join('/') } : null;
  if (Object.hasOwn(businessModules, root) || root === 'work') {
    const tabs = businessModules[root]?.tabs || [{ id: 'logs', label: '工作日报' }, { id: 'allocations', label: '工作安排' }];
    const category = (assistantRecordTabs[root]?.id === section && assistantRecordTabs[root]) || tabs.find(item => item.id === section) || tabs[0];
    return { ...base, tab: category.id, title: category.label, pageKey: root + '/' + category.id };
  }
  if (root === 'accounts' && role !== 'admin' || route === 'data/roster' && role !== 'admin'
    || root === 'model-settings' && !state.canConfigureModels
    || root === 'wence' && !state.canUseWence || root === 'feedback-admin' && !state.canManageAssistantFeedback
    || root === 'work-report' && (role === 'viewer' || !state.createTypes?.includes('WorkLog'))
    || root === 'analysis' && !section && !state.createTypes?.includes('Requirement')) return null;

  // 有记录的办理入口沿用列表、详情已经采用的权限判定。
  const objectId = root === 'assistant' || ['workbench', 'resource-scheduling', 'quote-preparation', 'staffing-match', 'work-report', 'indicator-inquiry', 'governance-review'].includes(root)
    ? target : ['project-planning', 'product-version-planning', 'feedback-analysis', 'value-measurement',
      'application-preparation', 'procurement-preparation', 'project-weekly-review'].includes(root) ? section : null;
  const needsRecord = objectId && !(root === 'governance-review' && section === 'ontology');
  if (needsRecord && !recordAssistantEntries(byId[objectId], state, catalog).some(entry => entry.route === route)) return null;
  if ((root === 'resource-scheduling' || root === 'staffing-match') && !objectId && !isManagementRole(role)
    || root === 'procurement-preparation' && !section && !state.createTypes?.includes('ProcurementOrder')
    || root === 'quote-preparation' && !objectId && !state.quotePreparationOpportunityIds?.length) return null;
  if (root === 'assistant') {
    const entry = assistantWorkspaces.find(item => item.capability === focusedCapability);
    if (section && !entry || entry?.available && !entry.listTabs && !target && !state.dailyTaskIds?.includes(section)
      || focusedCapability === 'requirement.draft' && !state.createTypes?.includes('Requirement')) return null;
    return { ...base, capability: focusedCapability, pageKey: 'assistant/' + (focusedCapability || 'workspace') };
  }
  return base;
}
