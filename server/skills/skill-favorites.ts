import type { DatabaseSync } from 'node:sqlite';
import { createSkillHubAccounts } from './skillhub-accounts.ts';
import { createSkillHubClient, SkillHubError } from './skillhub.ts';

type Store = { db: DatabaseSync; transaction<T>(operation: () => T): T };
type User = { id: string };
type Hub = Pick<ReturnType<typeof createSkillHubClient>, 'searchPage' | 'star'>;
type Options = { registry: string; namespace: string; tokenKey?: string; hub: Hub };

export function createSkillFavorites(store: Store, { registry, namespace, tokenKey, hub }: Options) {
  const { db } = store;
  const accounts = tokenKey ? createSkillHubAccounts(store, tokenKey, registry) : null;
  const get = db.prepare('SELECT 1 FROM skill_source_stars WHERE username=? AND registry=? AND skillHubId=?');
  const list = db.prepare('SELECT skillHubId FROM skill_source_stars WHERE username=? AND registry=?');
  const put = db.prepare('INSERT OR IGNORE INTO skill_source_stars VALUES (?,?,?)');
  const drop = db.prepare('DELETE FROM skill_source_stars WHERE username=? AND registry=? AND skillHubId=?');
  const linked = db.prepare('SELECT 1 FROM skillhub_accounts WHERE username=? AND origin=?');
  const imported = db.prepare('SELECT 1 FROM skill_favorite_imports WHERE username=? AND registry=?');
  const done = db.prepare('INSERT INTO skill_favorite_imports VALUES (?,?)');
  const removed = db.prepare('SELECT 1 FROM skill_favorite_removals WHERE username=? AND registry=? AND skillHubId=?');
  const preventImport = db.prepare('INSERT OR IGNORE INTO skill_favorite_removals VALUES (?,?,?)');
  const removePending = db.prepare('DELETE FROM skill_favorite_removals WHERE username=? AND registry=?');
  const running = new Map<string, Promise<void>>();

  function finish(userId: string, ids: Set<number>) {
    store.transaction(() => {
      if (imported.get(userId, registry)) return;
      for (const id of ids) {
        if (!removed.get(userId, registry, String(id))) put.run(userId, registry, String(id));
      }
      done.run(userId, registry);
      removePending.run(userId, registry);
    });
  }

  async function importFavorites(userId: string) {
    let token: string | null | undefined;
    try { token = accounts?.token(userId); }
    catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 409) return;
      throw error;
    }
    if (!token) return;
    const starred = new Set<number>();
    try {
      for (let page = 0; ; page++) {
        const { skills, more } = await hub.searchPage('', token, namespace, 60, page);
        const values = await Promise.all(skills.filter(skill => skill.namespace === namespace).map(async skill => {
          try { return await hub.star(skill.id, token) ? skill.id : null; }
          catch (error) {
            if (error instanceof SkillHubError && [403, 404].includes(error.status)) return null;
            throw error;
          }
        }));
        for (const id of values) if (id !== null) starred.add(id);
        if (!more) break;
      }
    } catch (error) {
      if (!(error instanceof SkillHubError)) throw error;
      if ([401, 403].includes(error.status)) finish(userId, new Set());
      return;
    }
    finish(userId, starred);
  }

  return {
    favorite(user: User, id: number, method?: string) {
      const key = [user.id, registry, String(id)];
      if (method === 'PUT') put.run(...key);
      if (method === 'DELETE') store.transaction(() => {
        drop.run(...key);
        if (!imported.get(user.id, registry) && linked.get(user.id, registry)) preventImport.run(...key);
      });
      return !!get.get(...key);
    },
    ids(user: User) {
      return new Set(list.all(user.id, registry).map(row => String(row.skillHubId)));
    },
    importLegacy(user: User): Promise<void> {
      if (!accounts || imported.get(user.id, registry) || !linked.get(user.id, registry)) return Promise.resolve();
      const pending = running.get(user.id);
      if (pending) return pending;
      const current = importFavorites(user.id).finally(() => running.delete(user.id));
      running.set(user.id, current);
      return current;
    },
  };
}
