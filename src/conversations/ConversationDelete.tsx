import { useLayoutEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from '../api/api.js';
import './conversation-history.css';

export default function ConversationDelete({ threadId, title, icon = false, disabled, onDeleted }: {
  threadId: string; title?: string; icon?: boolean; disabled?: boolean; onDeleted: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const latestDelete = useRef(onDeleted);
  useLayoutEffect(() => { latestDelete.current = onDeleted; }, [onDeleted]);

  async function remove() {
    if (!window.confirm(title ? '删除「' + title + '」？' : '删除这段对话？')) return;
    setBusy(true);
    setError('');
    try {
      await api('/assistant/history/' + encodeURIComponent(threadId), {}, 'DELETE');
      const row = trigger.current?.closest('li');
      const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
      const nextFocus = neighbor?.querySelector<HTMLButtonElement>('.conversation-history-open') ?? row?.closest('details')?.querySelector('summary');
      const restoreFocus = document.activeElement === trigger.current || document.activeElement === document.body;
      latestDelete.current(threadId);
      if (restoreFocus && nextFocus?.isConnected) nextFocus.focus();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" ref={trigger} className={icon ? 'conversation-delete icon-button' : 'text-button'} disabled={busy || disabled}
      aria-label={busy ? '正在删除' : title ? '删除对话 · ' + title : '删除对话'}
      title={icon ? '删除对话' : undefined} onClick={() => void remove()}>
      {icon ? <Trash2 size={16} aria-hidden="true" /> : busy ? '正在删除…' : '删除对话'}
    </button>
    {error && <p role="alert">{error}</p>}
  </>;
}
