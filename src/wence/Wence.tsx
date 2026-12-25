import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { api, newRequestId } from '../api/api.js';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import OlderConversations, { mergeConversations } from '../conversations/OlderConversations.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from '../assistants/AssistantReplyActions.tsx';
import { useConversationDraft, type ConversationDrafts } from '../conversations/conversation-drafts.ts';
import { parseWorkspaceRoute, workspaceRoute } from '../workspace/workspace-route.js';
import { wenceExamples, type WenceProfile } from '../../shared/wence/wence-profiles.ts';
import './wence.css';

type Entry = { id: string; title: string; updatedAt: string };
type Cursor = { id: string; updatedAt: string } | null;
type Thread = Entry & { messages: { id: string; role: 'user' | 'assistant'; message: string;
  trace?: ReplyMeta['trace']; replyMeta?: ReplyMeta; references?: {id: string; title: string; downloadUrl?: string; route?: string; excerpt?: string}[]; links?: { route: string; label: string }[] }[] };
type History = { threads: Entry[]; next: Cursor; profile?: WenceProfile };
type EvidenceRecord = { id: string; title: string; type: string;
  fields: Record<string, string | number | boolean | { id: string; title: string }[]> };

const draftScope = (id: string | null) => JSON.stringify(['wence', id]);

function WenceEvidence({ id, back }: { id: string; back: () => void }) {
  const [record, setRecord] = useState<EvidenceRecord | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    void api('/wence?' + new URLSearchParams({ evidenceId: id })).then(({ evidence }) => {
      if (live) setRecord(evidence);
    }, (cause: Error) => {
      if (live) setError(cause.message);
    });
    return () => { live = false; };
  }, [id, attempt]);
  return <section data-tour-page={record ? 'wence/evidence' : undefined} className="panel wence-dialogue wence-evidence" aria-label="业务依据">
    <button type="button" className="back-link" onClick={back}><ArrowLeft size={14} aria-hidden="true" />返回对话</button>
    <h2 ref={heading} tabIndex={-1}>{record?.title || '业务依据'}</h2>
    {error ? <p role="alert">{error} <button type="button" className="text-button" onClick={() => { setError(''); setAttempt(n => n + 1); }}>重新读取</button></p>
      : record ? <><p>{record.type}</p><dl className="bd-fields">
        {Object.entries(record.fields).map(([name, value]) => <div key={name} className="bd-field">
          <dt>{name}</dt><dd className="bd-description">{Array.isArray(value) ? value.map(item => item.title).join('、')
            : typeof value === 'boolean' ? (value ? '是' : '否') : value}</dd>
        </div>)}
      </dl></> : <p role="status">正在读取依据…</p>}
  </section>;
}

export default function Wence({ open, navigate, threadId, evidenceId, selectConversation, drafts }: {
  open: (recordId: string) => void; navigate: (path: string) => void;
  threadId: string | null; evidenceId: string | null; selectConversation: (id: string | null) => void; drafts: ConversationDrafts;
}) {
  const [loadedThread, setThread] = useState<Thread | null>(null);
  const thread = loadedThread?.id === threadId ? loadedThread : null;
  const reading = Boolean(threadId && !thread);
  const [readAttempt, setReadAttempt] = useState(0);
  const [history, setHistory] = useState<History>({ threads: [], next: null });
  const profile = history.profile;
  const stream = useAssistantStream(threadId ?? '', true);
  const key = draftScope(threadId);
  const [draft, setDraft] = useConversationDraft(drafts, key);
  const [beforeExample, setBeforeExample] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const outgoing = useRef<{ id: string; text: string; threadId?: string } | null>(null);
  const view = useRef(0);
  const historyVersion = useRef(0);
  const viewedEvidence = useRef(false);
  useLayoutEffect(() => {
    setBusy(false);
    setError('');
    setBeforeExample('');
    outgoing.current = null;
    return () => { view.current++; };
  }, [threadId]);
  useLayoutEffect(() => {
    if (!evidenceId && viewedEvidence.current) input.current?.focus();
    viewedEvidence.current = Boolean(evidenceId);
  }, [evidenceId]);
  async function loadHistory(cursor: Cursor = null) {
    const version = cursor ? historyVersion.current : ++historyVersion.current;
    // 重读首页时旧游标已失效，同时卸载旧分页按钮的等待和错误状态。
    if (!cursor) setHistory(current => current.next ? { ...current, next: null } : current);
    setHistoryError('');
    try {
      const next: History = await api('/wence' + (cursor ? '?' + new URLSearchParams({ beforeTime: cursor.updatedAt, beforeId: cursor.id }) : ''));
      if (version === historyVersion.current) setHistory(previous => cursor ? {
        ...next, profile: next.profile ?? previous.profile, threads: mergeConversations(previous.threads, next.threads),
      } : next);
    } catch (cause) {
      if (version !== historyVersion.current) return;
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
      if (!live) return;
      setThread(result.thread);
      if (!result.thread.messages.length) {
        setHistory(current => ({ ...current, threads: current.threads.filter(item => item.id !== threadId) }));
      }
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
  function restoreQuestion() {
    setDraft(beforeExample);
    setBeforeExample('');
    input.current?.focus();
  }
  const dialogueRoute = () => workspaceRoute('wence', new URLSearchParams(threadId ? { conversation: threadId } : ''));
  function referenceRoute(route: string) {
    const target = parseWorkspaceRoute(route);
    if (target.route === 'wence' && target.params.has('evidence') && threadId) {
      target.params.set('conversation', threadId);
      return workspaceRoute(target.route, target.params);
    }
    return route;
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
      if (id !== result.thread.id) selectConversation(result.thread.id);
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
  return <div className="wence-shell history-split" data-tour-page={!evidenceId && profile && !reading && !error ? 'wence' : undefined} data-tour-tab={profile?.role}>
    {evidenceId ? <WenceEvidence key={evidenceId} id={evidenceId} back={() => navigate(dialogueRoute())} />
    : <section className="panel wence-dialogue" aria-label="问策对话">
      {threadId || stream.status ? <div className="wence-messages" role="log" aria-label="对话消息">
        {thread && !thread.messages.length && !stream.status &&
          <p role="status">这段对话暂无可查看的内容。你可以在下方重新提问。</p>}
        {thread?.messages.map(message => <article key={message.id} className={'wence-turn ' + message.role}>
          <h2>{message.role === 'user' ? '你' : '问策Agent'}</h2>
          {message.role === 'assistant' && <AssistantProcessTrace trace={message.trace ?? message.replyMeta?.trace} />}
          {message.role === 'assistant' ? <AssistantReplyBody text={message.message} /> : <p>{message.message}</p>}
          {message.references?.length ? <ul aria-label="业务依据">
            {message.references.map(reference => <li key={JSON.stringify([reference.id, reference.title, reference.downloadUrl, reference.excerpt])}>
              {reference.downloadUrl ? <a href={reference.downloadUrl}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></a>
                : reference.route ? <button type="button" className="text-button" onClick={() => navigate(referenceRoute(reference.route!))}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>
                  : <button type="button" className="text-button" onClick={() => open(reference.id)}>{reference.title}<ArrowUpRight size={14} aria-hidden="true" /></button>}
              {reference.excerpt && <blockquote>{reference.excerpt}</blockquote>}
            </li>)}
          </ul> : null}
          {message.links?.map(link => <button type="button" className="text-button" key={link.route} onClick={() => navigate(link.route)}>{link.label}</button>)}
          {message.role === 'assistant' && <AssistantReplyActions meta={message.replyMeta} text={[
            message.message,
            message.references?.length && ['业务依据', ...message.references.map(reference => {
              const route = reference.route ? referenceRoute(reference.route) : 'record/' + reference.id;
              const url = new URL(reference.downloadUrl || '#' + encodeURIComponent(route), window.location.href).href;
              return [reference.title + ' · ' + url, reference.excerpt].filter(Boolean).join('\n');
            })].join('\n'),
            message.links?.length && ['办理入口', ...message.links.map(link =>
              `${link.label} · ${new URL('#' + encodeURIComponent(link.route), window.location.href).href}`)].join('\n'),
          ].filter(Boolean).join('\n\n')} />}
        </article>)}
        {stream.status && <article className="wence-turn user"><h2>你</h2><p>{outgoing.current?.text}</p></article>}
        <AssistantStreamFeedback stream={stream} inComposer />
        <div ref={end} />
      </div> : profile ? <div className="wence-welcome">
        <p className="wence-description">{profile.role === 'center' ? '从研发中心的业务记录找依据，追问原因，比较下一步怎么做。' : profile.label}</p>
        <ul className="wence-examples" aria-label="提问示例">
          {wenceExamples(profile).map(([topic, question]) => <li key={topic}><button type="button" disabled={busy} onClick={() => {
            setBeforeExample(previous => previous || draft);
            setDraft(question);
            input.current?.focus();
          }}>
            <span><strong>{topic}</strong><span>{question}</span></span><ArrowRight aria-hidden="true" size={15} />
          </button></li>)}
        </ul>
      </div> : !historyError && <p role="status">正在读取提问示例…</p>}
      {reading && !error && <p role="status">正在读取对话…</p>}
      {error && <p role="alert">{error} {reading && <button type="button" className="text-button" onClick={() => setReadAttempt(n => n + 1)}>重新读取</button>}</p>}
      {beforeExample && <button type="button" className="text-button" disabled={busy} onClick={restoreQuestion}>恢复原问题</button>}
      <form className="wence-form message-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label className="wence-input-label" htmlFor="wence-question">向问策Agent 提问</label>
        <FollowUpInput stream={stream} id="wence-question" ref={input} rows={3} maxLength={6000} value={draft} readOnly={busy}
          followUp={!busy && !reading && !error && lastTurn?.role === 'assistant' ? lastTurn.replyMeta : undefined} onAccept={setDraft}
          placeholder={profile?.role === 'center' ? '你想了解研发中心的哪件事？' : '你想了解哪件事？'} onChange={event => { setBeforeExample(''); setDraft(event.target.value); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
            if (beforeExample && !busy && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
              event.preventDefault(); restoreQuestion();
            }
          }} />
        <ComposerAction stream={stream} pending={busy} disabled={busy || reading || !draft.trim()} />
      </form>
    </section>}
    <aside className="panel wence-history history-rail personal-history" aria-label="历史对话">
      <ConversationHistory id="personal-chat-history" layout="left" threads={history.threads} activeId={threadId} disabled={busy}
        emptyState={historyError ? false : undefined}
        onChoose={choose}
        onDeleted={id => {
          setHistory(current => ({ ...current, threads: current.threads.filter(item => item.id !== id) }));
          void loadHistory();
          drafts.write(draftScope(id), '');
          if (threadId === id) choose('');
        }}>
        {historyError && <p role="alert">{historyError} <button className="text-button" onClick={() => void loadHistory()}>重试</button></p>}
        {history.next && <OlderConversations cursor={history.next} disabled={busy} label="更早的对话" load={loadHistory} />}
      </ConversationHistory>
    </aside>
  </div>;
}
