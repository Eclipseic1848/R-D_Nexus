import type { DatabaseSync } from 'node:sqlite';

type Source = { skillHubId: string; recordId: string };
type SourceStore = { db: DatabaseSync; transaction<T>(work: () => T): T };
type PublishedEntry = { recordId: string; skill: { id: string }; [key: string]: unknown };
type CanClaim = (recordId: string, publishedEntry: PublishedEntry) => boolean;

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function createSkillHubSources(store: SourceStore) {
  const { db } = store;
  const findSkill = db.prepare('SELECT skillHubId FROM skillhub_sources WHERE recordId=?');
  const findRecord = db.prepare('SELECT recordId FROM skillhub_sources WHERE skillHubId=?');
  const published = db.prepare(`SELECT json FROM analysis_learning WHERE recordId=? AND status='published'
    ORDER BY version DESC, updatedAt DESC LIMIT 1`);
  const insert = db.prepare('INSERT INTO skillhub_sources(skillHubId, recordId) VALUES (?, ?)');

  return {
    bySkillHubId(skillHubId: string): Source | null {
      const recordId = findRecord.get(skillHubId)?.recordId;
      return typeof recordId === 'string' ? { skillHubId, recordId } : null;
    },
    byRecordId(recordId: string): Source | null {
      const skillHubId = findSkill.get(recordId)?.skillHubId;
      return typeof skillHubId === 'string' ? { skillHubId, recordId } : null;
    },
    claim({ skillHubId, recordId }: Source, canClaim: CanClaim): Source {
      if (![skillHubId, recordId].every(id => typeof id === 'string' && id.length > 0 && id === id.trim())) {
        fail(400, '请选择办理方法和来源需求');
      }
      return store.transaction(() => {
        const json = published.get(recordId)?.json;
        const entry: PublishedEntry | null = typeof json === 'string' ? JSON.parse(json) : null;
        if (entry?.recordId !== recordId || !entry.skill?.id) fail(404, '该需求没有已发布的办理方法');
        if (canClaim(recordId, entry) !== true) fail(403, '当前账号无权认领该需求的办理方法');
        const existing = findSkill.get(recordId)?.skillHubId;
        if (existing === skillHubId) return { skillHubId, recordId };
        if (existing || findRecord.get(skillHubId)) fail(409, '办理方法或来源需求已有认领记录');
        insert.run(skillHubId, recordId);
        return { skillHubId, recordId };
      });
    },
  };
}
