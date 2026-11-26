import { useState } from 'react';

export type ConversationCursor = { id: string; updatedAt: string };

export function conversationQuery(cursor: ConversationCursor) {
  return { beforeAt: cursor.updatedAt, beforeId: cursor.id };
}

export function mergeConversations<T extends { id: string }>(current: T[], older: T[]) {
  const known = new Set(current.map(item => item.id));
  return [...current, ...older.filter(item => !known.has(item.id))];
}

export default function OlderConversations({ cursor, disabled, load }: {
  cursor?: ConversationCursor | null; disabled?: boolean; load: (cursor: ConversationCursor) => Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  if (!cursor) return null;

  async function readOlder(before: ConversationCursor) {
    setLoading(true);
    setError('');
    try { await load(before); }
    catch (cause) { setError((cause as Error).message); }
    finally { setLoading(false); }
  }

  return <>
    <button type="button" className="text-button" disabled={disabled || loading} onClick={() => void readOlder(cursor)}>
      {loading ? '正在读取…' : '更早对话'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}
