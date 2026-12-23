import AssistantReplyBody from './AssistantReplyBody.tsx';
import AssistantProcessTrace from './AssistantProcessTrace.tsx';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api/api.js';
import ConversationHistory, { usePageHistoryOpen } from '../conversations/ConversationHistory.tsx';
import AssistantReplyActions, { type ReplyMeta } from './AssistantReplyActions.tsx';
import { LoadedSkills } from '../skills/TurnSkillPicker.tsx';

export type RunResult = {
  replyMeta?: ReplyMeta; title?: string; answer?: string; description?: string; note?: string;
  rows?: { id: string; description: string; hours?: number | null }[];
  skillLoads?: { id: string; name: string; version: string }[];
};

export function RunReplyActions({ result }: { result?: RunResult | null }) {
  if (!result) return null;
  const lines = result.rows?.map(row => row.hours == null ? row.description : `${row.description}（${row.hours} 人时）`) ?? [];
  const text = [result.title, result.answer, result.description, result.note, ...lines].filter(Boolean).join('\n')
    || (result.rows?.length === 0 ? '工作原文暂未整理出可填写的事项' : '');
  return <><LoadedSkills skills={result.skillLoads} /><AssistantReplyActions meta={result.replyMeta} text={text} /></>;
}

type Run = {
  id: string; title: string; input?: string; updatedAt: string;
  previousTurns?: { question: string; answer: string }[];
  result: RunResult;
};
type Cursor = { id: string; updatedAt: string } | null;
type RunPage = { threads: Run[]; nextCursor: Cursor };

export default function AssistantRunHistory({ capabilityId, contextId, latestResult, onContinue, initialRunId }: {
  capabilityId: string; contextId: string; latestResult?: RunResult | null;
  onContinue?: (description: string, turns: { question: string; answer: string }[], result: RunResult) => void;
  initialRunId?: string;
}) {
  const open = usePageHistoryOpen();
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeId, setActiveId] = useState(initialRunId || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const detail = useRef<HTMLElement>(null);
  const request = useRef(0);
  const scope = JSON.stringify([capabilityId, contextId]);
  const [loadedScope, setLoadedScope] = useState('');
  const [cursor, setCursor] = useState<Cursor>(null);
  const visible = scope === loadedScope ? runs : [];
  const current = visible.find(item => item.id === activeId);

  useEffect(() => {
    if (!open) return;
    const version = ++request.current;
    const query = new URLSearchParams({ capabilityId, contextId });
    if (initialRunId) query.set('includeId', initialRunId);
    setLoading(true);
    setError('');
    void api('/assistant/run-history?' + query).then(({ threads, nextCursor }: RunPage) => {
      if (version !== request.current) return;
      setLoadedScope(scope);
      setRuns(threads);
      setCursor(nextCursor);
    }, (failure: Error & { status?: number }) => {
      if (version !== request.current) return;
      if (failure.status && failure.status < 500) setRuns([]);
      setCursor(null);
      setError(failure.message);
    }).finally(() => { if (version === request.current) setLoading(false); });
    return () => { request.current++; };
  }, [capabilityId, contextId, open, latestResult, initialRunId, retry, scope]);

  async function loadOlder() {
    if (!cursor) return;
    const version = request.current;
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({ capabilityId, contextId, beforeId: cursor.id, beforeAt: cursor.updatedAt });
      const page: RunPage = await api('/assistant/run-history?' + query);
      if (version !== request.current) return;
      setRuns(items => [...items, ...page.threads]);
      setCursor(page.nextCursor);
    } catch (failure) { if (version === request.current) setError((failure as Error).message); }
    finally { if (version === request.current) setLoading(false); }
  }

  return <>
    <ConversationHistory layout="record" label="助手办理历史" threads={visible} activeId={activeId} disabled={loading} onChoose={id => {
        setActiveId(id);
        if (id) requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'nearest' }));
      }}
      emptyState={loading || error || loadedScope !== scope ? false : undefined}
      groupTitle={capabilityId === 'governance.note' ? '助手办理历史' : undefined} onDeleted={id => {
        setRuns(prior => prior.filter(item => item.id !== id));
        if (id === activeId) setActiveId('');
      }}>
      {loading && <p role="status">正在读取历史…</p>}
      {error ? <div role="alert"><p>{error}</p>{!!visible.length && <p>当前显示上次读取的记录。</p>}
        <button type="button" className="text-button" onClick={() => cursor ? void loadOlder() : setRetry(n => n + 1)}>重试</button></div>
        : cursor && <button type="button" className="text-button" disabled={loading} onClick={() => void loadOlder()}>更早的办理记录</button>}
    </ConversationHistory>
    {current && !loading && <section ref={detail} aria-label="办理记录">
      {current.input && <><h3>本次输入</h3><p className="aw-message-content">{current.input}</p></>}
      <h3>整理结果</h3>
      <AssistantProcessTrace key={current.id} trace={current.result.replyMeta?.trace} />
      {current.result.title && <p>{current.result.title}</p>}
      {[current.result.answer, current.result.description, current.result.note].map((text, index) => text && <AssistantReplyBody key={index} text={text} />)}
      {current.result.rows && <ul>{current.result.rows.map(row => <li key={row.id}>{row.description}
        {row.hours != null && `（${row.hours} 人时）`}</li>)}</ul>}
      <RunReplyActions result={current.result} />
      {onContinue && current.result.description && <button type="button" className="text-button"
        onClick={() => onContinue(current.result.description ?? '', current.previousTurns ?? [], current.result)}>从这份结果继续调整</button>}
    </section>}
  </>;
}
