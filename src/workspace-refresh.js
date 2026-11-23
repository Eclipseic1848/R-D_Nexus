// @ts-check
import { api } from './api.js';

const readCatalog = () => api('/catalog').then(response => response.catalog || response);

/** @param {{ version: string } | null} catalog */
export async function readWorkspace(catalog, checkSession = false) {
  try {
    if (checkSession && !(await api('/session')).user) return { state: null, catalog };
    if (!catalog) {
      const [state, firstCatalog] = await Promise.all([api('/state'), readCatalog()]);
      return { state, catalog: firstCatalog };
    }
    const state = await api('/state');
    if (state.catalogVersion && state.catalogVersion !== catalog.version) catalog = await readCatalog();
    return { state, catalog };
  } catch (error) {
    if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
    return { state: null, catalog };
  }
}
