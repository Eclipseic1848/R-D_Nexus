import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Brain, Pencil, Trash2 } from 'lucide-react';
import { api, dateText } from './api.js';
import './personal-memory.css';

type Memory = { id: string; text: string; updatedAt: string };
type Response = { memories: Memory[] };

export function PersonalMemory() {
  const [memories, setMemories] = useState<Memory[]>();
  const [reload, setReload] = useState(0);
  const [current, setCurrent] = useState('');
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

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
    setNotice('');
    try {
      const { memories: result }: Response = await api('/personal-memory',
        { action, id, ...(action === 'update' && { text: draft.trim() }) });
      setMemories(result);
      setCurrent('');
      setConfirm('');
      setNotice(action === 'update' ? '记忆已更正。' : '已忘掉这条偏好。');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function edit(memory: Memory) {
    setCurrent(memory.id);
    setDraft(memory.text);
    setConfirm('');
    setError('');
  }

  function submit(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    if (!busy && draft.trim()) void save('update', id);
  }

  return <section className="panel content-panel memory-settings" aria-labelledby="personal-memory-heading">
    <div className="panel-title"><h2 id="personal-memory-heading"><Brain size={18} aria-hidden="true" /> 已记住的偏好</h2></div>
    <p>在助手里说“以后汇报项目先讲风险”，下次提问时会沿用这条偏好。</p>
    {!!notice && <p role="status">{notice}</p>}
    {!!error && <p className="error" role="alert">{error}
      {!memories && <button type="button" className="text-button" onClick={() => { setError(''); setReload(value => value + 1); }}>重试</button>}</p>}
    {!memories && !error && <p role="status">正在读取记忆…</p>}
    {memories?.length === 0 && <p>暂无个人记忆。</p>}
    {memories?.map(memory => <article key={memory.id} className="memory-entry" aria-label={memory.text}>
      {current === memory.id ? <form onSubmit={event => submit(event, memory.id)}>
        <label className="field"><span>记忆内容</span><textarea rows={2} maxLength={300} value={draft}
          disabled={busy} onChange={event => setDraft(event.target.value)} /></label>
        <div className="inline-links">
          <button type="submit" disabled={!draft.trim() || busy}>保存</button>
          <button type="button" className="text-button" onClick={() => setCurrent('')} disabled={busy}>取消</button>
        </div>
      </form> : <div className="memory-entry-row">
        <div><p>{memory.text}</p><time dateTime={memory.updatedAt}>{dateText(memory.updatedAt)}</time></div>
        <div className="inline-links">
          <button type="button" className="text-button" disabled={busy} onClick={() => edit(memory)}><Pencil size={14} aria-hidden="true" />更正</button>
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
