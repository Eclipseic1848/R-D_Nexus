import { useState } from 'react';
import { api } from './api.js';

export default function ConversationDelete({ threadId, disabled, onDeleted }: {
  threadId: string; disabled?: boolean; onDeleted: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    if (!window.confirm('删除这段对话？已确认的业务记录会保留。')) return;
    setBusy(true);
    setError('');
    try {
      await api('/assistant/history/' + encodeURIComponent(threadId), {}, 'DELETE');
      onDeleted(threadId);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="text-button" disabled={busy || disabled} onClick={() => void remove()}>
      {busy ? '正在删除…' : '删除对话'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}
