import type { DatabaseSync } from 'node:sqlite';

type Store = {
  db: DatabaseSync;
  transaction<T>(work: () => T): T;
  audit(actor: string, action: string, subject: string, result: string, detail: string): unknown;
};
type Decision = { versionId: number; actor: string; changedAt: string; reason: string };
type Restriction = Decision & { status: 'paused' | 'archived' };
type Entry = Restriction | (Decision & { status: 'active' });
type Change = {
  registry: string; skillHubId: number | string; versionId: number;
  action: 'pause' | 'resume' | 'activate' | 'archive'; actor: string; reason?: string;
};

function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

export function createSkillUseLifecycle(store: Store) {
  const read = store.db.prepare('SELECT status, versionId, actor, changedAt, reason FROM skill_use_lifecycle WHERE registry=? AND skillHubId=?');
  const save = store.db.prepare(`INSERT INTO skill_use_lifecycle(registry,skillHubId,status,versionId,actor,changedAt,reason) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(registry,skillHubId) DO UPDATE SET status=excluded.status, versionId=excluded.versionId,
    actor=excluded.actor, changedAt=excluded.changedAt, reason=excluded.reason`);

  function entry(registry: string, skillHubId: number | string) {
    const row = read.get(registry, String(skillHubId)) as Entry | undefined;
    return row && { ...row };
  }
  return {
    get(registry: string, skillHubId: number | string): Restriction | null {
      const row = entry(registry, skillHubId);
      return row && row.status !== 'active' ? row : null;
    },
    change({ registry, skillHubId, versionId, action, actor, reason = '' }: Change): Restriction | null {
      if (!Number.isSafeInteger(versionId) || versionId <= 0) fail(400, '请选择当前已发布的办理方法版本');
      if (typeof reason !== 'string') fail(400, '请填写办理原因');
      const note = reason.trim();
      return store.transaction(() => {
        const previous = entry(registry, skillHubId);
        let status: Entry['status'];
        if (action === 'archive') {
          if (previous?.status === 'archived') return previous;
          if (previous?.status !== 'paused') fail(409, '请先停用办理方法，再归档');
          status = 'archived';
          versionId = previous.versionId;
        } else {
          if (previous?.status === 'archived') fail(409, '该办理方法已归档');
          if (action === 'pause') {
            if (previous?.status === 'paused') {
              if (previous.versionId === versionId) return previous;
              fail(409, '停用记录属于较早的发布版本');
            }
            if (!note) fail(400, '请填写停用原因');
            status = 'paused';
          } else if (action === 'resume') {
            if (!previous) fail(409, '该办理方法没有停用记录');
            if (previous.versionId !== versionId) fail(409, '停用时的版本已被替代，无法恢复');
            if (previous.status === 'active') return null;
            status = 'active';
          } else if (action === 'activate') {
            if (previous?.status === 'active' && previous.versionId === versionId) return null;
            if (previous?.status !== 'paused' || previous.versionId === versionId) fail(409, '没有待启用的新版办理方法');
            status = 'active';
          } else {
            fail(400, '请选择停用、恢复、启用新版或归档');
          }
        }
        const changedAt = new Date().toISOString();
        save.run(registry, String(skillHubId), status, versionId, actor, changedAt, note);
        const label = { pause: '停用办理方法', resume: '恢复办理方法', activate: '启用新版办理方法', archive: '归档办理方法' }[action];
        const previousPause = action === 'activate' ? `，原停用版本 ID ${previous?.versionId}` : '';
        store.audit(actor, 'skill.use.' + action, '办理方法 #' + skillHubId, '成功',
          `${label}，发布版本 ID ${versionId}${previousPause}${note ? '，' + note : ''}`);
        return status === 'active' ? null : { status, versionId, actor, changedAt, reason: note };
      });
    },
  };
}
