// @ts-check
import { getApi } from '../api/api.js';

/** @param {AbortSignal} [signal] */
const readCatalog = signal => getApi('/catalog', signal).then(response => response.catalog || response);

/** @param {string} root @param {string} [loaded] */
export function workspaceModule(root, loaded = '') {
  if (/^(D0[1-9]|D1[01]|work)$/.test(root)) return root;
  if (root === 'analysis') return loaded || 'D02';
  // 这些页面有独立接口，待办数据随任一模块返回。
  return ['inbox', 'wence', 'personal-memory', 'skill-center', 'feedback-admin'].includes(root) ? loaded || 'navigation' : '';
}

/**
 * @param {{ version: string } | null} catalog
 * @param {string} [module]
 * @param {{workspaceModule?: string, recordVersion?: string, records: unknown[]}|null} [previous]
 * @param {AbortSignal} [signal]
 */
export async function readWorkspace(catalog, module = '', previous = null, signal) {
  try {
    const scope = module ? '&module=' + encodeURIComponent(module) : '';
    if (!catalog) {
      const { catalog: firstCatalog, ...state } = await getApi('/state?includeCatalog=1&includeAudit=0&compactKnowledge=1' + scope, signal);
      return { state, catalog: firstCatalog };
    }
    const version = module && previous?.workspaceModule === module && previous.recordVersion;
    const state = await getApi('/state?includeAudit=0&compactKnowledge=1' + scope + (version ? '&known=' + version : ''), signal);
    if (version && previous && !state.records && state.recordVersion === version) state.records = previous.records;
    if (state.catalogVersion && state.catalogVersion !== catalog.version) catalog = await readCatalog(signal);
    return { state, catalog };
  } catch (error) {
    if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
    return { state: null, catalog };
  }
}
