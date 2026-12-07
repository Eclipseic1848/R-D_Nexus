// @ts-check
import { api } from '../api/api.js';

const readCatalog = () => api('/catalog').then(response => response.catalog || response);

/** @param {{ version: string } | null} catalog */
export async function readWorkspace(catalog) {
  try {
    if (!catalog) {
      const { catalog: firstCatalog, ...state } = await api('/state?includeCatalog=1&includeAudit=0&compactKnowledge=1');
      return { state, catalog: firstCatalog };
    }
    const state = await api('/state?includeAudit=0&compactKnowledge=1');
    if (state.catalogVersion && state.catalogVersion !== catalog.version) catalog = await readCatalog();
    return { state, catalog };
  } catch (error) {
    if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
    return { state: null, catalog };
  }
}
