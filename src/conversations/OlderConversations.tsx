import { useRef, useState } from 'react';

export type ConversationCursor = { id: string; updatedAt: string };

export function conversationQuery(cursor: ConversationCursor) {
  return { beforeAt: cursor.updatedAt, beforeId: cursor.id };
}

export function mergeConversations<T extends { id: string }>(current: T[], older: T[]) {
  const known = new Set(current.map(item => item.id));
  const merged = [...current];
  for (const item of older) {
    if (known.has(item.id)) continue;
    known.add(item.id);
    merged.push(item);
  }
  return merged;
}

export default function OlderConversations({ cursor, disabled, load, label = '更早对话' }: {
  cursor?: ConversationCursor | null; disabled?: boolean; label?: string; load: (cursor: ConversationCursor) => Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  if (!cursor) return null;

  async function readOlder(before: ConversationCursor) {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    setError('');
    try { await load(before); }
    catch (cause) { setError((cause as Error).message); }
    finally { inFlight.current = false; setLoading(false); }
  }

  return <>
    <button type="button" className="text-button" disabled={disabled || loading} onClick={() => void readOlder(cursor)}>
      {loading ? '正在读取…' : label}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}
