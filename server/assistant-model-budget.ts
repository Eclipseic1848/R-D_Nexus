import type { DatabaseSync } from 'node:sqlite';
import { nextCalendarDate, shanghaiDate } from './time.mjs';

const minute = 60_000;
const perMinute = 6;
const perDay = 60;

export function createAssistantModelBudget(store: { db: DatabaseSync; transaction: <T>(operation: () => T) => T }) {
  const { db } = store;
  db.exec("CREATE INDEX IF NOT EXISTS audit_assistant_model ON audit(actor, subject, at) WHERE action = 'assistant.model.run'");
  const usage = db.prepare(`
    SELECT count(CASE WHEN at >= ? THEN 1 END) AS today,
           count(CASE WHEN at > ? THEN 1 END) AS recent,
           min(CASE WHEN at > ? THEN at END) AS earliest
    FROM audit WHERE actor = ? AND subject = ? AND action = 'assistant.model.run' AND at >= ?
  `);
  const record = db.prepare("INSERT INTO audit(at,actor,action,subject,result,detail) VALUES(?,?,'assistant.model.run',?,'处理中','')");
  const finish = db.prepare('UPDATE audit SET result = ?, detail = ? WHERE id = ?');
  const iso = (time: number) => new Date(time).toISOString();
  const startOfDay = (day: string) => Date.parse(day + 'T00:00:00+08:00');
  const secondsUntil = (deadline: number, now: number) => Math.max(1, Math.ceil((deadline - now) / 1000));

  return {
    reserve(username: string, capabilityId: string) {
      // 按已登记的调用计数，服务重启和并发请求不会清空或多占额度。
      return store.transaction(() => {
        const now = Date.now();
        const day = shanghaiDate(new Date(now));
        const dayStart = startOfDay(day);
        const minuteStart = iso(now - minute);
        const count = usage.get(iso(dayStart), minuteStart, minuteStart, username, capabilityId, iso(Math.min(dayStart, now - minute))) as {
          today: number; recent: number; earliest: string | null;
        };
        if (count.today >= perDay) return { limit: 'day', retryAfter: secondsUntil(startOfDay(nextCalendarDate(day)), now) } as const;
        if (count.recent >= perMinute && count.earliest) return { limit: 'minute', retryAfter: secondsUntil(Date.parse(count.earliest) + minute, now) } as const;
        return { limit: null, rowId: record.run(iso(now), username, capabilityId).lastInsertRowid, now };
      });
    },
    finish(rowId: number | bigint, startedAt: number, result: '成功' | '失败') {
      finish.run(result, '模型调用耗时 ' + Math.max(0, Date.now() - startedAt) + ' 毫秒', rowId);
    },
  };
}
