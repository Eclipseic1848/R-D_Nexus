// @ts-check
import { getApi } from '../api/api.js';
import { recordReference } from '../../shared/management/record-reference.mjs';

/** @param {AbortSignal} [signal] */
const readCatalog = signal => getApi('/catalog', signal).then(response => response.catalog || response);

/** @param {string} route @param {string} [loaded] */
export function workspaceModule(route, loaded = '') {
  const [root, source] = route.split('/');
  if (/^(D0[1-9]|D1[01]|work|home)$/.test(root)) return root;
  if (['analysis', 'project-planning', 'product-version-planning'].includes(root)) return loaded || 'D02';
  // 从已有日报补写时要先读取原日期、状态和工作事项。
  if (root === 'work-report' && source === 'log') return '';
  // 这些页面由各自接口取数，导航、待办和来源摘要随任一模块返回。
  return ['annual', 'inbox', 'wence', 'personal-memory', 'skill-center', 'feedback-admin', 'model-settings', 'workbench',
    'knowledge-library', 'indicator-inquiry', 'work-report', 'audit'].includes(root) ? loaded || 'navigation' : '';
}

/**
 * @param {{ version: string } | null} catalog
 * @param {string} [module]
 * @param {{workspaceModule?: string, recordVersion?: string, records: {id: string}[]}|null} [previous]
 * @param {AbortSignal} [signal]
 */
export async function readWorkspace(catalog, module = '', previous = null, signal) {
  try {
    const scope = module ? '&module=' + encodeURIComponent(module) : '';
    if (!catalog) {
      const { catalog: firstCatalog, ...state } = await getApi('/state?includeCatalog=1&includeAudit=0&compactKnowledge=1' + scope, signal);
      return { state, catalog: firstCatalog };
    }
    const from = module && previous?.workspaceModule;
    const version = from && previous?.recordVersion;
    const known = version ? '&known=' + encodeURIComponent(version) + (from !== module ? '&from=' + encodeURIComponent(from) : '') : '';
    const references = version && from !== module ? '&referenceRows=1' : '';
    const state = await getApi('/state?includeAudit=0&compactKnowledge=1' + references + scope + known, signal);
    if (version && previous && !state.records) {
      if (state.recordChanges) {
        const changes = new Map();
        for (const record of state.recordChanges) changes.set(record.id, record);
        state.records = previous.records.map(record => changes.get(record.id) ?? record);
        for (const i of state.referenceRows ?? []) state.records[i] = recordReference(previous.records[i]);
        delete state.referenceRows;
        delete state.recordChanges;
      } else if (state.recordVersion === version) state.records = previous.records;
    }
    if (state.catalogVersion && state.catalogVersion !== catalog.version) catalog = await readCatalog(signal);
    return { state, catalog };
  } catch (error) {
    if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
    return { state: null, catalog };
  }
}
