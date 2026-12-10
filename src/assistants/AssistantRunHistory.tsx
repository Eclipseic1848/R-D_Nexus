import AssistantReplyBody from './AssistantReplyBody.tsx';
import AssistantProcessTrace from './AssistantProcessTrace.tsx';
import { useEffect, useState } from 'react';
import { api } from '../api/api.js';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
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
  const [open, setOpen] = useState(true);
  const [runs, setRuns] = useState<Run[]>([]);
  const [activeId, setActiveId] = useState(initialRunId || '');
  const [message, setMessage] = useState('');
  const [cursor, setCursor] = useState<Cursor>(null);
  const current = runs.find(item => item.id === activeId);

  useEffect(() => {
    if (!open) return;
    let current = true;
    const query = new URLSearchParams({ capabilityId, contextId });
    if (initialRunId) query.set('includeId', initialRunId);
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
  }, [capabilityId, contextId, open, latestResult, initialRunId]);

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

  return <>
    <ConversationHistory label="助手办理历史" threads={runs} activeId={activeId} disabled={message === '正在读取历史…'} onChoose={setActiveId}
      onOpenChange={setOpen} onDeleted={id => {
        setRuns(prior => prior.filter(item => item.id !== id));
        if (id === activeId) setActiveId('');
      }}>
      {message && <p role="status">{message}</p>}
      {cursor && <button type="button" className="text-button" disabled={message === '正在读取历史…'} onClick={() => void loadOlder()}>更早的办理记录</button>}
    </ConversationHistory>
    {current && !message && <section aria-label="办理记录">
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
