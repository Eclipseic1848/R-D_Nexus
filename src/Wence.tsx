import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Plus, Send } from 'lucide-react';
import { api, dateText, newRequestId } from './api.js';
import ConversationDelete from './ConversationDelete.tsx';
import './wence.css';

const examples = [
  ['团队调度', '下个月哪个团队排期最紧？调一个人会影响哪些项目？'],
  ['客户与产品', '哪些客户反复提了相似需求？值得排进标准版本吗？'],
  ['交付与质量', '下月承诺的交付，哪几项最需要我出面协调？卡在哪儿？'],
  ['成本与目标', '今年哪些项目花得比预算多？对应目标完成得怎么样？'],
  ['资源与采购', '两个项目都在等测试设备，能错峰用吗？还需要采购吗？'],
  ['复盘与依据', '上次复盘定的措施见效了吗？把当时的决定和指标原始记录找给我。'],
];
type Entry = { id: string; title: string; updatedAt: string };
type Cursor = { id: string; updatedAt: string } | null;
type Thread = Entry & { messages: { id: string; role: 'user' | 'assistant'; message: string;
  references?: {id: string; title: string; downloadUrl?: string; route?: string}[]; links?: { route: string; label: string }[] }[] };
type History = { threads: Entry[]; next: Cursor };

export default function Wence({ open, navigate, threadId, selectConversation }: {
  open: (recordId: string) => void; navigate: (path: string) => void;
  threadId: string | null; selectConversation: (id: string | null) => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [history, setHistory] = useState<History>({ threads: [], next: null });
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const outgoing = useRef<{ id: string; text: string; threadId?: string } | null>(null);
  async function loadHistory(cursor: Cursor = null) {
    setHistoryError('');
    try {
      const next: History = await api('/wence' + (cursor ? '?' + new URLSearchParams({ beforeTime: cursor.updatedAt, beforeId: cursor.id }) : ''));
      setHistory(previous => cursor ? { ...next, threads: [...previous.threads, ...next.threads] } : next);
    } catch (cause) {
      setHistoryError((cause as Error).message);
    }
  }
  useEffect(() => { void loadHistory(); }, []);
  useEffect(() => {
    if (!threadId) {
      setThread(null);
      return;
    }
    if (thread?.id === threadId) return;
    let live = true;
    void api('/wence?threadId=' + encodeURIComponent(threadId)).then(result => {
      if (live) setThread(result.thread);
    }, (cause: Error) => {
      if (live) setError(cause.message);
    });
    return () => { live = false; };
  }, [threadId, thread?.id]);
  useEffect(() => { if (thread?.messages.length) end.current?.scrollIntoView({ block: 'nearest' }); }, [thread]);

  async function choose(id: string) {
    setError('');
    setBusy(true);
    try {
      const result = await api('/wence?threadId=' + encodeURIComponent(id));
      setThread(result.thread);
      selectConversation(id);
      setDraft('');
      input.current?.focus();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function startNew() {
    setThread(null);
    selectConversation(null);
    setDraft('');
    setError('');
    outgoing.current = null;
    input.current?.focus();
  }
  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    const threadId = thread?.id;
    if (outgoing.current?.text !== text || outgoing.current?.threadId !== threadId) outgoing.current = { id: newRequestId(), text, threadId };
    const requestId = outgoing.current.id;
    setBusy(true);
    setError('');
    try {
      const result = await api('/wence/chat', { message: text, threadId, requestId });
      setThread(result.thread);
      selectConversation(result.thread.id);
      setDraft('');
      outgoing.current = null;
      void loadHistory();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }
  return <div className="wence-shell">
    <section className="panel wence-dialogue" aria-label="问策对话">
      {thread ? <div className="wence-messages" role="log" aria-label="对话消息">
        {thread.messages.map(message => <article key={message.id} className={'wence-turn ' + message.role}>
          <h2>{message.role === 'user' ? '你' : '问策Agent'}</h2>
          <p>{message.message}</p>
          {message.references?.length ? <ul aria-label="业务依据">
            {message.references.map(reference => <li key={reference.id}>
              {reference.route ? <button type="button" className="text-button" onClick={() => navigate(reference.route!)}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>
                : reference.downloadUrl ? <a href={reference.downloadUrl}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></a>
                  : <button type="button" className="text-button" onClick={() => open(reference.id)}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>}
            </li>)}
          </ul> : null}
          {message.links?.map(link => <button type="button" className="text-button" key={link.route} onClick={() => navigate(link.route)}>{link.label}</button>)}
        </article>)}
        <div ref={end} />
      </div> : <p className="wence-description">从研发中心的业务记录找依据，追问原因，比较下一步怎么做。</p>}
      <form className="wence-form" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label className="wence-input-label" htmlFor="wence-question">向问策Agent 提问</label>
        <textarea id="wence-question" ref={input} rows={3} maxLength={6000} value={draft} readOnly={busy}
          placeholder="你想了解研发中心的哪件事？" onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        <button className="primary" type="submit" disabled={busy || !draft.trim()}><Send size={16} aria-hidden="true" />发送</button>
      </form>
      {busy && <p role="status">正在处理…</p>}
      {error && <p role="alert">{error}</p>}
      {!thread && <ul className="wence-examples" aria-label="提问示例">
        {examples.map(([topic, question]) => <li key={topic}><button type="button" disabled={busy} onClick={() => { setDraft(question); input.current?.focus(); }}>
          <span><strong>{topic}</strong><span>{question}</span></span><ArrowRight aria-hidden="true" size={15} />
        </button></li>)}
      </ul>}
    </section>
    <aside className="panel wence-history" aria-label="历史对话">
      <header><h2>历史对话</h2><button type="button" className="text-button" disabled={busy} onClick={startNew}><Plus size={15} aria-hidden="true" />新对话</button></header>
      {historyError && <p role="alert">{historyError} <button className="text-button" onClick={() => void loadHistory()}>重试</button></p>}
      {history.threads.length > 0 ? <ul>{history.threads.map(item => <li key={item.id} className={item.id === thread?.id ? 'current' : ''}>
        <button type="button" disabled={busy} onClick={() => void choose(item.id)} aria-current={item.id === thread?.id ? 'true' : undefined}>
          {item.title}<small>{dateText(item.updatedAt)}</small>
        </button>
      </li>)}</ul> : !historyError && <p>暂无历史对话</p>}
      {history.next && <button type="button" className="text-button" disabled={busy} onClick={() => void loadHistory(history.next)}>更早的对话</button>}
      {thread && <ConversationDelete threadId={thread.id} disabled={busy} onDeleted={() => { startNew(); void loadHistory(); }} />}
    </aside>
  </div>;
}
