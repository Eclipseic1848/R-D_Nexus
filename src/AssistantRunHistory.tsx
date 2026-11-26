import { useEffect, useState } from 'react';
import { api, dateText } from './api.js';
import ConversationDelete from './ConversationDelete.tsx';

type Run = {
  id: string; title: string; input?: string; updatedAt: string;
  previousTurns?: { question: string; answer: string }[];
  result: { title?: string; answer?: string; description?: string; note?: string;
    rows?: { id: string; description: string; hours?: number | null }[] };
};
type Cursor = { id: string; updatedAt: string } | null;
type RunPage = { threads: Run[]; nextCursor: Cursor };

export default function AssistantRunHistory({ capabilityId, contextId, onContinue }: {
  capabilityId: string; contextId: string;
  onContinue?: (description: string, turns: { question: string; answer: string }[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeId, setActiveId] = useState('');
  const [message, setMessage] = useState('');
  const [cursor, setCursor] = useState<Cursor>(null);
  const current = runs.find(item => item.id === activeId);

  useEffect(() => {
    if (!open) return;
    let current = true;
    const query = new URLSearchParams({ capabilityId, contextId });
    setMessage('正在读取历史…');
    void api('/assistant/run-history?' + query).then(({ threads, nextCursor }: RunPage) => {
      if (!current) return;
      setRuns(threads);
      setCursor(nextCursor);
      setMessage('');
    }, (failure: Error) => {
      if (!current) return;
      setRuns([]);
      setCursor(null);
      setMessage(failure.message);
    });
    return () => { current = false; };
  }, [capabilityId, contextId, open]);

  async function loadOlder() {
    if (!cursor) return;
    setMessage('正在读取历史…');
    try {
      const query = new URLSearchParams({ capabilityId, contextId, beforeId: cursor.id, beforeAt: cursor.updatedAt });
      const page: RunPage = await api('/assistant/run-history?' + query);
      setRuns(items => [...items, ...page.threads]);
      setCursor(page.nextCursor);
      setMessage('');
    } catch (failure) { setMessage((failure as Error).message); }
  }

  return <details onToggle={event => {
    setOpen(event.currentTarget.open);
    setActiveId('');
  }}>
    <summary>助手办理历史</summary>
    {message ? <p role="status">{message}</p> : runs.length === 0 ? <p>暂无办理记录</p> : <label className="field">
      <span>选择记录</span><select value={activeId} onChange={event => setActiveId(event.target.value)}>
        <option value="">请选择</option>
        {runs.map(item => <option key={item.id} value={item.id}>{item.title} · {dateText(item.updatedAt).slice(0, 16)}</option>)}
      </select>
    </label>}
    {cursor && <button type="button" className="text-button" disabled={message === '正在读取历史…'} onClick={() => void loadOlder()}>更早的办理记录</button>}
    {current && !message && <section aria-label="办理记录">
      {current.input && <><h3>本次输入</h3><p className="aw-message-content">{current.input}</p></>}
      <h3>整理结果</h3>
      {[current.result.title, current.result.answer, current.result.description, current.result.note].filter(Boolean)
        .map((text, index) => <p key={index} className="aw-message-content">{text}</p>)}
      {current.result.rows && <ul>{current.result.rows.map(row => <li key={row.id}>{row.description}
        {row.hours != null && `（${row.hours} 人时）`}</li>)}</ul>}
      {onContinue && current.result.description && <button type="button" className="text-button"
        onClick={() => onContinue(current.result.description ?? '', current.previousTurns ?? [])}>从这份结果继续调整</button>}
      <ConversationDelete key={current.id} threadId={current.id} onDeleted={id => {
        setRuns(prior => prior.filter(item => item.id !== id));
        setActiveId('');
      }} />
    </section>}
  </details>;
}
