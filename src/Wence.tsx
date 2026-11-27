import AssistantReplyBody from './AssistantReplyBody.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Send } from 'lucide-react';
import { api, newRequestId } from './api.js';
import ConversationHistory from './ConversationHistory.tsx';
import { FollowUpInput } from './FollowUpInput.tsx';
import OlderConversations, { mergeConversations } from './OlderConversations.tsx';
import { AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from './AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from './AssistantReplyActions.tsx';
import { useConversationDraft, type ConversationDrafts } from './conversation-drafts.ts';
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
  replyMeta?: ReplyMeta; references?: {id: string; title: string; downloadUrl?: string; route?: string}[]; links?: { route: string; label: string }[] }[] };
type History = { threads: Entry[]; next: Cursor };

const draftScope = (id: string | null) => JSON.stringify(['wence', id]);

export default function Wence({ open, navigate, threadId, selectConversation, drafts }: {
  open: (recordId: string) => void; navigate: (path: string) => void;
  threadId: string | null; selectConversation: (id: string | null) => void; drafts: ConversationDrafts;
}) {
  const [loadedThread, setThread] = useState<Thread | null>(null);
  const thread = loadedThread?.id === threadId ? loadedThread : null;
  const reading = Boolean(threadId && !thread);
  const [readAttempt, setReadAttempt] = useState(0);
  const [history, setHistory] = useState<History>({ threads: [], next: null });
  const stream = useAssistantStream(threadId ?? '', true);
  const key = draftScope(threadId);
  const [draft, setDraft] = useConversationDraft(drafts, key);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const outgoing = useRef<{ id: string; text: string; threadId?: string } | null>(null);
  const view = useRef(0);
  const historyVersion = useRef(0);
  useLayoutEffect(() => {
    setBusy(false);
    setError('');
    outgoing.current = null;
    return () => { view.current++; };
  }, [threadId]);
  async function loadHistory(cursor: Cursor = null) {
    const version = cursor ? historyVersion.current : ++historyVersion.current;
    setHistoryError('');
    try {
      const next: History = await api('/wence' + (cursor ? '?' + new URLSearchParams({ beforeTime: cursor.updatedAt, beforeId: cursor.id }) : ''));
      if (version === historyVersion.current) setHistory(previous => cursor ? { ...next, threads: mergeConversations(previous.threads, next.threads) } : next);
    } catch (cause) {
      if (cursor) throw cause;
      setHistoryError((cause as Error).message);
    }
  }
  useEffect(() => { void loadHistory(); }, []);
  useEffect(() => {
    if (!threadId) {
      setThread(null);
      return;
    }
    if (thread) return;
    let live = true;
    setError('');
    void api('/wence?threadId=' + encodeURIComponent(threadId)).then(result => {
      if (live) setThread(result.thread);
    }, (cause: Error) => {
      if (live) setError(cause.message);
    });
    return () => { live = false; };
  }, [threadId, thread, readAttempt]);
  useEffect(() => { if (thread?.messages.length) end.current?.scrollIntoView({ block: 'nearest' }); }, [thread]);

  function choose(id: string) {
    selectConversation(id || null);
    input.current?.focus();
  }
  async function send() {
    const text = draft.trim();
    if (!text || busy || reading) return;
    const origin = view.current;
    const id = threadId ?? undefined;
    if (outgoing.current?.text !== text || outgoing.current?.threadId !== id) outgoing.current = { id: newRequestId(), text, threadId: id };
    const requestId = outgoing.current.id;
    setBusy(true);
    setError('');
    try {
      const result = await stream.request('/wence/chat', { message: text, threadId: id, requestId });
      if (drafts.read(key).trim() === text) drafts.write(key, '');
      if (view.current !== origin) return;
      setThread(result.thread);
      selectConversation(result.thread.id);
      outgoing.current = null;
      void loadHistory();
    } catch (cause) {
      if (view.current === origin && !isAssistantStreamAbort(cause)) setError((cause as Error).message);
    } finally {
      if (view.current === origin) {
        setBusy(false);
        input.current?.focus();
      }
    }
  }
  const lastTurn = thread?.messages.at(-1);
  return <div className="wence-shell">
    <section className="panel wence-dialogue" aria-label="问策对话">
      {threadId || stream.status ? <div className="wence-messages" role="log" aria-label="对话消息">
        {thread?.messages.map(message => <article key={message.id} className={'wence-turn ' + message.role}>
          <h2>{message.role === 'user' ? '你' : '问策Agent'}</h2>
          {message.role === 'assistant' ? <AssistantReplyBody text={message.message} /> : <p>{message.message}</p>}
          {message.references?.length ? <ul aria-label="业务依据">
            {message.references.map(reference => <li key={reference.id}>
              {reference.route ? <button type="button" className="text-button" onClick={() => navigate(reference.route!)}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>
                : reference.downloadUrl ? <a href={reference.downloadUrl}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></a>
                  : <button type="button" className="text-button" onClick={() => open(reference.id)}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>}
            </li>)}
          </ul> : null}
          {message.links?.map(link => <button type="button" className="text-button" key={link.route} onClick={() => navigate(link.route)}>{link.label}</button>)}
          {message.role === 'assistant' && <AssistantReplyActions meta={message.replyMeta} text={message.message} />}
        </article>)}
        {stream.status && <article className="wence-turn user"><h2>你</h2><p>{outgoing.current?.text}</p></article>}
        <AssistantStreamFeedback stream={stream} />
        <div ref={end} />
      </div> : <div className="wence-welcome">
        <p className="wence-description">从研发中心的业务记录找依据，追问原因，比较下一步怎么做。</p>
        <ul className="wence-examples" aria-label="提问示例">
          {examples.map(([topic, question]) => <li key={topic}><button type="button" disabled={busy} onClick={() => { setDraft(question); input.current?.focus(); }}>
            <span><strong>{topic}</strong><span>{question}</span></span><ArrowRight aria-hidden="true" size={15} />
          </button></li>)}
        </ul>
      </div>}
      {reading && !error && <p role="status">正在读取对话…</p>}
      {error && <p role="alert">{error} {reading && <button type="button" className="text-button" onClick={() => setReadAttempt(n => n + 1)}>重新读取</button>}</p>}
      <form className="wence-form" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label className="wence-input-label" htmlFor="wence-question">向问策Agent 提问</label>
        <FollowUpInput id="wence-question" ref={input} rows={3} maxLength={6000} value={draft} readOnly={busy}
          followUp={!busy && !reading && !error && lastTurn?.role === 'assistant' ? lastTurn.replyMeta : undefined} onAccept={setDraft}
          placeholder="你想了解研发中心的哪件事？" onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        <button className="primary" type="submit" disabled={busy || reading || !draft.trim()}><Send size={16} aria-hidden="true" />发送</button>
      </form>
    </section>
    <aside className="panel wence-history" aria-label="历史对话">
      {historyError && <p role="alert">{historyError} <button className="text-button" onClick={() => void loadHistory()}>重试</button></p>}
      <ConversationHistory id="personal-chat-history" threads={history.threads} activeId={threadId} disabled={busy}
        onChoose={choose}
        onDeleted={id => {
          setHistory(current => ({ ...current, threads: current.threads.filter(item => item.id !== id) }));
          drafts.write(draftScope(id), '');
          if (threadId === id) choose('');
        }}>
        <OlderConversations cursor={history.next} disabled={busy} label="更早的对话" load={loadHistory} />
      </ConversationHistory>
    </aside>
  </div>;
}
