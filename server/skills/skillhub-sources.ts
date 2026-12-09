import type { DatabaseSync } from 'node:sqlite';

type Source = { skillHubId: string; recordId: string; registry: string | null; namespace: string | null;
  slug: string | null; registryVersionId: string | null; nativeSkillId: string | null };
type Claim = Pick<Source, 'skillHubId' | 'recordId'> & { registry: string; namespace: string; slug: string; registryVersionId: string };
type SourceStore = { db: DatabaseSync; transaction<T>(work: () => T): T };
type PublishedEntry = { recordId: string; skill: { id: string }; [key: string]: unknown };
type CanClaim = (recordId: string, publishedEntry: PublishedEntry) => boolean;

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function createSkillHubSources(store: SourceStore) {
  const { db } = store;
  const findSkill = db.prepare('SELECT * FROM skillhub_sources WHERE recordId=?');
  const findRecord = db.prepare('SELECT * FROM skillhub_sources WHERE skillHubId=?');
  const scoped = db.prepare('SELECT * FROM skillhub_sources WHERE registry=? AND namespace=?');
  const published = db.prepare(`SELECT json FROM analysis_learning WHERE recordId=? AND status='published'
    ORDER BY version DESC, updatedAt DESC LIMIT 1`);
  const insert = db.prepare(`INSERT INTO skillhub_sources(skillHubId,recordId,registry,namespace,slug,registryVersionId,nativeSkillId)
    VALUES(?,?,?,?,?,?,?)`);
  const complete = db.prepare(`UPDATE skillhub_sources SET registry=?,namespace=?,slug=?,registryVersionId=?,nativeSkillId=?
    WHERE recordId=? AND skillHubId=? AND registry IS NULL`);

  function requirePublished(recordId: string, canClaim: CanClaim) {
    const json = published.get(recordId)?.json;
    const entry: PublishedEntry | null = typeof json === 'string' ? JSON.parse(json) : null;
    if (entry?.recordId !== recordId || !entry.skill?.id) fail(404, '该需求没有已发布的办理方法');
    if (canClaim(recordId, entry) !== true) fail(403, '当前账号无权认领该需求的办理方法');
    return entry;
  }

  return {
    requirePublished,
    bySkillHubId(skillHubId: string): Source | null {
      const row = findRecord.get(skillHubId) as Source | undefined;
      return row ? { ...row } : null;
    },
    byRecordId(recordId: string): Source | null {
      const row = findSkill.get(recordId) as Source | undefined;
      return row ? { ...row } : null;
    },
    list(registry: string, namespace: string) {
      return scoped.all(registry, namespace) as Source[];
    },
    claim({ skillHubId, recordId, registry, namespace, slug, registryVersionId }: Claim, canClaim: CanClaim, audit = () => {}): Source {
      if (![skillHubId, recordId, registry, namespace, slug, registryVersionId]
        .every(id => typeof id === 'string' && id.length > 0 && id === id.trim())) {
        fail(400, '请选择办理方法和来源需求');
      }
      return store.transaction(() => {
        const entry = requirePublished(recordId, canClaim);
        const existing = findSkill.get(recordId) as Source | undefined;
        if (existing?.skillHubId === skillHubId) {
          if (!existing.registry) {
            complete.run(registry, namespace, slug, registryVersionId, entry.skill.id, recordId, skillHubId);
            audit();
            return { skillHubId, recordId, registry, namespace, slug, registryVersionId, nativeSkillId: entry.skill.id };
          }
          if (existing.registry === registry && existing.namespace === namespace && existing.slug === slug) return { ...existing };
        }
        if (existing || findRecord.get(skillHubId)) fail(409, '办理方法或来源需求已有认领记录');
        insert.run(skillHubId, recordId, registry, namespace, slug, registryVersionId, entry.skill.id);
        audit();
        return { skillHubId, recordId, registry, namespace, slug, registryVersionId, nativeSkillId: entry.skill.id };
      });
    },
  };
}
