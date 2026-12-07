import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { shanghaiDate, validCalendarDate } from '../../shared/time/time.mjs';

type Knowledge = { id: string; seriesId?: string; ownerId?: string };
type Rights = { canSetReview: boolean; canManage: boolean; canGiveFeedback: boolean };
type Decision = 'continue' | 'revise' | 'requestWithdrawal';
type ReviewEvent = {
  id: string; actorId: string; openedAt: string; content: string; decision: Decision; revisionId: string | null;
};
type Feedback = {
  id: string; actorId: string; openedAt: string; content: string; location: string | null; decision: Decision | null;
};

function fail(message: string): never {
  throw Object.assign(new Error(message), { status: 422 });
}

function requiredText(value: unknown, limit: number, message: string) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) fail(message);
  return value.trim();
}

const series = (item: Knowledge) => item.seriesId ?? item.id;

export function createKnowledgeReview(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_review_owners (
    seriesId TEXT PRIMARY KEY, ownerId TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS knowledge_review_dates (
    recordId TEXT PRIMARY KEY, dueOn TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS knowledge_review_versions (
    seriesId TEXT PRIMARY KEY, version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS knowledge_review_events (
    id TEXT PRIMARY KEY, recordId TEXT NOT NULL, actorId TEXT NOT NULL, openedAt TEXT NOT NULL,
    kind TEXT NOT NULL, content TEXT NOT NULL, location TEXT,
    decision TEXT, revisionId TEXT, resolutionId TEXT
  );
  CREATE INDEX IF NOT EXISTS knowledge_review_by_record_kind
    ON knowledge_review_events(recordId,kind);`);

  const owner = db.prepare('SELECT ownerId FROM knowledge_review_owners WHERE seriesId=?');
  const setOwner = db.prepare(`INSERT INTO knowledge_review_owners (seriesId,ownerId) VALUES (?,?)
    ON CONFLICT(seriesId) DO UPDATE SET ownerId=excluded.ownerId`);
  const revision = db.prepare('SELECT version FROM knowledge_review_versions WHERE seriesId=?');
  const bumpRevision = db.prepare(`INSERT INTO knowledge_review_versions (seriesId,version) VALUES (?,1)
    ON CONFLICT(seriesId) DO UPDATE SET version=version+1`);
  const currentVersion = (item: Knowledge) => (revision.get(series(item))?.version as number | undefined) ?? 0;
  const date = db.prepare('SELECT dueOn FROM knowledge_review_dates WHERE recordId=?');
  const saveDate = db.prepare(`INSERT INTO knowledge_review_dates (recordId,dueOn) VALUES (?,?)
    ON CONFLICT(recordId) DO UPDATE SET dueOn=excluded.dueOn`);
  const clearDate = db.prepare('DELETE FROM knowledge_review_dates WHERE recordId=?');
  const events = db.prepare(`SELECT f.id,f.actorId,f.openedAt,f.content,f.location,r.decision
    FROM knowledge_review_events f LEFT JOIN knowledge_review_events r ON f.resolutionId=r.id
    WHERE f.recordId=? AND f.kind='feedback' AND (? OR f.actorId=?)
    ORDER BY f.openedAt DESC,f.rowid DESC`);
  const latestReview = db.prepare(`SELECT id,actorId,openedAt,content,decision,revisionId
    FROM knowledge_review_events WHERE recordId=? AND kind='review'
    ORDER BY openedAt DESC,rowid DESC LIMIT 1`);
  const insertEvent = db.prepare(`INSERT INTO knowledge_review_events
    (id,recordId,actorId,openedAt,kind,content,location,decision,revisionId)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const resolveFeedback = db.prepare(`UPDATE knowledge_review_events SET resolutionId=?
    WHERE recordId=? AND kind='feedback' AND resolutionId IS NULL
      AND id IN (SELECT value FROM json_each(?))`);

  function currentOwner(item: Knowledge): string | undefined {
    return (owner.get(series(item))?.ownerId as string | undefined) ?? item.ownerId;
  }

  function writeDate(item: Knowledge, dueOn: unknown): void {
    if (dueOn === '' || dueOn === null) {
      clearDate.run(item.id);
      return;
    }
    if (typeof dueOn !== 'string' || !validCalendarDate(dueOn)) fail('请选择有效的复审日期');
    saveDate.run(item.id, dueOn);
  }

  return {
    currentOwner,
    checkVersion(item: Knowledge, expected: unknown) {
      if (currentVersion(item) !== expected) {
        throw Object.assign(new Error('复审信息已有更新，请核对最新日期、负责人和反馈后再办理'), { status: 409 });
      }
    },
    setDate(item: Knowledge, dueOn: unknown) {
      writeDate(item, dueOn);
      bumpRevision.run(series(item));
    },
    describe(item: Knowledge, actorId: string, rights: Rights, nameFor: (id: string) => string | undefined) {
      const ownerId = currentOwner(item);
      const dueOn = date.get(item.id)?.dueOn as string | undefined;
      const review = latestReview.get(item.id) as ReviewEvent | undefined;
      const due = !!dueOn && dueOn <= shanghaiDate() && (!review || shanghaiDate(review.openedAt) < dueOn);
      const listed = events.all(item.id, Number(rights.canManage), actorId) as Feedback[];
      return {
        ownerName: ownerId ? nameFor(ownerId) : undefined,
        dueOn, ...rights, due,
        version: rights.canManage || rights.canSetReview ? currentVersion(item) : undefined,
        feedback: listed.map(event => ({
          id: event.id, content: event.content, location: event.location ?? undefined, openedAt: event.openedAt,
          authorName: nameFor(event.actorId), status: event.decision ? 'closed' as const : 'open' as const,
          decision: event.decision ?? undefined,
        })),
        lastReview: rights.canManage && review ? {
          id: review.id, openedAt: review.openedAt, actorName: nameFor(review.actorId),
          decision: review.decision, reason: review.content, revisionId: review.revisionId ?? undefined,
        } : undefined,
      };
    },

    feedback(item: Knowledge, actorId: string, content: unknown, location?: unknown) {
      const id = randomUUID();
      const text = requiredText(content, 4000, '请填写知识条款反馈，最多 4000 字');
      const source = location === undefined || location === '' ? null
        : requiredText(location, 300, '请填写有效的原文位置，最多 300 字');
      insertEvent.run(id, item.id, actorId, new Date().toISOString(), 'feedback', text, source, null, null);
      bumpRevision.run(series(item));
      return { id };
    },

    complete(item: Knowledge, actorId: string, decision: unknown, reason: unknown, feedbackIds: unknown, dueOn?: unknown, revisionId?: string) {
      if (decision !== 'continue' && decision !== 'revise' && decision !== 'requestWithdrawal') fail('请选择复审结论');
      if (!Array.isArray(feedbackIds) || feedbackIds.some(id => typeof id !== 'string')) fail('请核对本次复审的反馈');
      const explanation = requiredText(reason, 4000, '请填写复审依据，最多 4000 字');
      const id = randomUUID();
      const now = new Date().toISOString();
      if (dueOn !== undefined) writeDate(item, dueOn);
      else {
        const scheduled = date.get(item.id)?.dueOn;
        if (decision === 'continue' && typeof scheduled === 'string' && scheduled <= shanghaiDate(now)) clearDate.run(item.id);
      }
      insertEvent.run(id, item.id, actorId, now, 'review', explanation, null, decision, revisionId ?? null);
      resolveFeedback.run(id, item.id, JSON.stringify(feedbackIds));
      bumpRevision.run(series(item));
      return { id };
    },

    transfer(item: Knowledge, actorId: string, ownerId: unknown) {
      const recipient = requiredText(ownerId, 256, '请选择知识负责人');
      const previousOwner = currentOwner(item);
      if (previousOwner !== recipient) {
        setOwner.run(series(item), recipient);
        insertEvent.run(randomUUID(), item.id, actorId, new Date().toISOString(), 'transfer', JSON.stringify({ from: previousOwner, to: recipient }), null, null, null);
        bumpRevision.run(series(item));
      }
    },
  };
}
