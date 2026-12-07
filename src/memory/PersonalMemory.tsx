import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Pencil, Sparkles, Trash2 } from 'lucide-react';
import { api, dateText } from '../api/api.js';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import './personal-memory.css';

type Memory = { id: string; text: string; updatedAt: string; kind: string; pending?: boolean };
type Response = { memories: Memory[] };

export function PersonalMemory({ startPreference, notify }: { startPreference: () => void; notify: (message: string) => void }) {
  const [memories, setMemories] = useState<Memory[]>();
  const [reload, setReload] = useState(0);
  const [current, setCurrent] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [restoreFocus, setRestoreFocus] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [corrected, setCorrected] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const edits = useRef(new Map<string, HTMLButtonElement>());
  const draft = drafts[current] ?? memories?.find(memory => memory.id === current)?.text ?? '';

  useEffect(() => { if (current) input.current?.focus(); }, [current]);
  useEffect(() => {
    if (!restoreFocus) return;
    edits.current.get(restoreFocus)?.focus();
    setRestoreFocus('');
  }, [restoreFocus]);
  useEffect(() => {
    if (!corrected) return;
    const timer = setTimeout(() => setCorrected(''), 4500);
    return () => clearTimeout(timer);
  }, [corrected]);

  useEffect(() => {
    let active = true;
    api('/personal-memory').then(({ memories }: Response) => {
      if (active) setMemories(memories);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [reload]);

  async function save(action: 'update' | 'remove', id: string) {
    setBusy(true);
    setError('');
    setCorrected('');
    try {
      const { memories: result }: Response = await api('/personal-memory',
        { action, id, ...(action === 'update' && { text: draft.trim() }) });
      setMemories(result);
      if (action === 'update') {
        finishEdit(id);
        setCorrected(id);
      } else {
        clearDraft(id);
        notify('已忘掉这条记忆。');
      }
      setConfirm('');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function edit(memory: Memory) {
    setCurrent(memory.id);
    setConfirm('');
    setError('');
  }

  function clearDraft(id: string) {
    setDrafts(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function finishEdit(id: string) {
    clearDraft(id);
    setCurrent('');
    setRestoreFocus(id);
  }

  function submit(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    if (!busy && draft.trim()) void save('update', id);
  }

  return <section className="panel content-panel memory-settings" aria-labelledby="personal-memory-heading" data-tour-page={memories ? current ? 'personal-memory/edit' : 'personal-memory' : undefined}>
    <h2 id="personal-memory-heading">{memories ? '已保存 ' + memories.length + ' 条个人记忆' : '个人记忆'}</h2>
    {!!error && <p className="error" role="alert">{error}
      {!memories && <button type="button" className="text-button" onClick={() => { setError(''); setReload(value => value + 1); }}>重试</button>}</p>}
    {!memories && !error && <p role="status">正在读取记忆…</p>}
    {memories?.length === 0 && <div className="button-row">
      <p>暂无个人记忆。</p>
      <p>试试对助手说「以后汇报项目先讲风险」。</p>
      <button type="button" {...assistantPurposeProps('workbench')} onClick={startPreference}><Sparkles size={16} aria-hidden="true" />去工作台设置偏好</button>
    </div>}
    {memories?.map(memory => <article key={memory.id} className="memory-entry" aria-label={memory.text}>
      {current === memory.id ? <form onSubmit={event => submit(event, memory.id)}>
        <label className="field"><span>记忆内容</span><textarea ref={input} rows={2} maxLength={300} value={draft}
          disabled={busy} onChange={event => setDrafts({ ...drafts, [memory.id]: event.target.value })} /></label>
        <div className="inline-links">
          <button type="submit" disabled={!draft.trim() || busy}>保存</button>
          <button type="button" className="text-button" onClick={() => finishEdit(memory.id)} disabled={busy}>取消</button>
        </div>
      </form> : <div className="memory-entry-row">
        <div className="memory-entry-content">
          <p>{memory.text}</p>
          <small>{memory.kind}{memory.pending && ' · 待同步'} · <time dateTime={memory.updatedAt}>{dateText(memory.updatedAt).slice(0, 16)}</time>
            <span role="status">{corrected === memory.id && ' · 已更正'}</span>
          </small>
        </div>
        <div className="inline-links">
          <button type="button" className="text-button" disabled={busy} onClick={() => edit(memory)} ref={button => {
            if (button) edits.current.set(memory.id, button);
            else edits.current.delete(memory.id);
          }}><Pencil size={14} aria-hidden="true" />更正</button>
          {confirm === memory.id ? <>
            <button type="button" className="text-button" disabled={busy} onClick={() => { void save('remove', memory.id); }}>确认忘掉</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setConfirm('')}>取消</button>
          </> : <button type="button" className="text-button" disabled={busy} onClick={() => { setConfirm(memory.id); setCurrent(''); }}>
            <Trash2 size={14} aria-hidden="true" />忘掉
          </button>}
        </div>
      </div>}
    </article>)}
  </section>;
}
