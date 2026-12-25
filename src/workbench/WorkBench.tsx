import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { ArrowRight, Bell, ChevronRight, ClipboardList, LoaderCircle, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api, dateText, newRequestId, shanghaiDate } from '../api/api.js';
import { workbenchDueText, workbenchMessageLimit } from '../../shared/workbench/workbench.ts';
import type { WorkBenchData, WorkBenchItem, WorkBenchLink, WorkBenchTurn } from '../../shared/workbench/workbench.ts';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
import { mergeConversations } from '../conversations/OlderConversations.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from '../assistants/AssistantReplyActions.tsx';
import { useConversationDraft, workbenchDraftKey, type ConversationDrafts } from '../conversations/conversation-drafts.ts';
import './workbench.css';

export type WorkBenchMessage = WorkBenchTurn & { items?: WorkBenchItem[]; links?: WorkBenchLink[]; memorySuggestion?: string; trace?: ReplyMeta['trace']; replyMeta?: ReplyMeta };
type WorkBenchThread = { id: string; title: string; updatedAt: string; messages: WorkBenchMessage[] };
type HistoryPage = { threads: WorkBenchThread[]; nextCursor: { id: string; updatedAt: string } | null };

const questions = ['我今天需要办什么？', '我怎么写工作日报？', '最近有哪些提醒？'];

type OpenItem = (item: WorkBenchItem) => void | Promise<void>;

function ItemRows({ items, today, reminders, openingId, openItem }: {
  items: WorkBenchItem[]; today: string; reminders?: boolean; openingId: string; openItem: OpenItem;
}) {
  const descriptionId = useId();
  return <ul className="workbench-rows">{items.map((item, index) => {
    const due = item.dueAt || '';
    const urgent = Boolean(due && due <= today);
    const time = reminders ? item.updatedAt : item.dueAt;
    return <li key={item.id}>
      <button type="button" aria-label={`${item.title}，${item.actionLabel}`} aria-describedby={`${descriptionId}-${index}`} disabled={Boolean(openingId)} onClick={() => openItem(item)}>
        <span className="workbench-row-copy">
          <strong>{item.title}</strong>
          <span className="workbench-meta" id={`${descriptionId}-${index}`}>
            <span>{item.typeLabel} · {item.actionLabel}</span>
            {time && <time dateTime={time} className={urgent && !reminders ? 'workbench-urgent' : undefined}>
              {reminders ? dateText(time).slice(0, 16) : workbenchDueText(time, today)}
            </time>}
          </span>
        </span>
        {openingId === item.id ? <LoaderCircle size={16} className="workbench-spinner" aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
      </button>
    </li>;
  })}</ul>;
}

export default function WorkBench({ openItem, openInbox, openLink, context, backToRecord, drafts, focusOnEntry, initialThreadId = '' }: {
  openItem: OpenItem; openInbox: () => void; openLink: (link: WorkBenchLink, threadId: string) => void;
  initialThreadId?: string;
  conversation?: RefObject<WorkBenchMessage[]> & { byRecord?: Map<string, WorkBenchMessage[]> };
  drafts: ConversationDrafts; focusOnEntry?: MutableRefObject<boolean>;
  context?: { id: string; title: string; kind: 'resource' | 'staffing' | 'own' }; backToRecord?: () => void;
}) {
  const [data, setData] = useState<WorkBenchData>();
  const [refresh, setRefresh] = useState(0);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [threads, setThreads] = useState<WorkBenchThread[]>([]);
  const [threadId, setThreadId] = useState(initialThreadId);
  const stream = useAssistantStream(JSON.stringify([context?.id, threadId]));
  const messages = threads.find(thread => thread.id === threadId)?.messages ?? [];
  const lastTurn = messages.at(-1);
  const draftScope = (id: string) => workbenchDraftKey(context?.id, id);
  const key = draftScope(threadId);
  const [draft, setDraft] = useConversationDraft(drafts, key);
  const [pending, setPending] = useState('');
  const [chatError, setChatError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyCursor, setHistoryCursor] = useState<HistoryPage['nextCursor']>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [openError, setOpenError] = useState('');
  const [openingId, setOpeningId] = useState('');
  const active = useRef(false);
  const sending = useRef(false);
  const request = useRef<{ message: string; id: string }>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const promptId = useId();
  const errorId = useId();
  const hintId = useId();

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (threadId || context || !focusOnEntry?.current) return;
    focusOnEntry.current = false;
    editor.current?.focus();
  }, [context, focusOnEntry, threadId]);

  useEffect(() => {
    let ignore = false;
    void api('/workbench').then((result: WorkBenchData) => {
      if (!ignore) setData(result);
    }, (error: Error) => {
      if (!ignore) setLoadError(error.message);
    });
    return () => { ignore = true; };
  }, [refresh]);

  useEffect(() => {
    let ignore = false;
    const query = new URLSearchParams();
    if (context) query.set('contextId', context.id);
    if (initialThreadId) query.set('includeId', initialThreadId);
    void api('/workbench/history' + (query.size ? '?' + query : '')).then(({ threads: latest, nextCursor }: HistoryPage) => {
      if (!ignore) {
        setThreads(current => mergeConversations(current, latest));
        setHistoryCursor(nextCursor);
        if (initialThreadId && !latest.some(thread => thread.id === initialThreadId)) {
          setThreadId(current => current === initialThreadId ? '' : current);
        }
      }
    }, (error: Error) => {
      if (!ignore) setHistoryError(error.message);
    }).finally(() => {
      if (!ignore) setLoadingHistory(false);
    });
    return () => { ignore = true; };
  }, [context?.id, historyRefresh, initialThreadId]);

  useEffect(() => {
    const panel = log.current;
    if (!panel) return;
    const answer = panel.querySelector('.workbench-assistant:last-child');
    if (answer) panel.scrollTop += answer.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    else panel.scrollTop = panel.scrollHeight;
  }, [threadId, messages.length, pending]);

  const busy = Boolean(pending && !chatError);
  const restoring = Boolean(threadId && !messages.length && (loadingHistory || historyError));

  function select(id: string) {
    stream.cancel();
    setThreadId(id);
    setPending('');
    setChatError('');
    request.current = null;
    editor.current?.focus();
  }

  async function loadOlder() {
    if (!historyCursor || loadingOlder) return;
    setLoadingOlder(true);
    setHistoryError('');
    try {
      const query = new URLSearchParams({ beforeAt: historyCursor.updatedAt, beforeId: historyCursor.id });
      if (context) query.set('contextId', context.id);
      const { threads: older, nextCursor }: HistoryPage = await api('/workbench/history?' + query);
      if (!active.current) return;
      setThreads(current => mergeConversations(current, older));
      setHistoryCursor(nextCursor);
    } catch (failure) {
      if (active.current) setHistoryError((failure as Error).message);
    } finally {
      if (active.current) setLoadingOlder(false);
    }
  }

  async function ask(value: string, focusEditor = false) {
    const message = value.trim();
    if (!message || restoring || sending.current) return;
    if (request.current?.message !== message) request.current = { message, id: newRequestId() };
    sending.current = true;
    setPending(message);
    setChatError('');
    if (focusEditor || window.matchMedia('(pointer: fine)').matches) editor.current?.focus({ preventScroll: true });
    try {
      const { thread }: { thread: WorkBenchThread } = await stream.request('/workbench/chat', {
        message, threadId: threadId || undefined, requestId: request.current.id, contextId: context?.id,
      });
      if (!active.current) return;
      setThreads(current => [thread, ...current.filter(item => item.id !== thread.id)]);
      setThreadId(thread.id);
      request.current = null;
      const remaining = drafts.read(key);
      if (remaining.trim() === message) drafts.write(key, '');
      else if (!threadId && remaining) {
        drafts.write(draftScope(thread.id), remaining);
        drafts.write(key, '');
      }
      setPending('');
    } catch (error) {
      if (!active.current) return;
      if (isAssistantStreamAbort(error)) {
        setPending('');
        if (!drafts.read(key)) drafts.write(key, message);
      } else setChatError(error instanceof Error ? error.message : '工作助手暂时无法回复，请重试。');
    } finally {
      sending.current = false;
    }
  }

  async function openRecord(item: WorkBenchItem) {
    if (openingId) return;
    setOpeningId(item.id);
    setOpenError('');
    try {
      await openItem(item);
    } catch (error) {
      if (active.current) setOpenError(error instanceof Error ? error.message : '暂时打不开这条记录，请重试。');
    } finally {
      if (active.current) setOpeningId('');
    }
  }

  const today = data?.today ?? shanghaiDate();
  const dueDates = data?.items.map(item => item.dueAt).filter(due => due !== undefined) ?? [];
  const overdue = dueDates.filter(due => due < today).length;
  const dueToday = dueDates.filter(due => due === today).length;
  const itemProps = { today, openingId, openItem: openRecord };
  const detail = [overdue ? `${overdue} 项逾期` : '', dueToday ? `${dueToday} 项今天到期` : ''].filter(Boolean).join('，');
  const purpose = context?.kind === 'resource' ? 'workbench/resource' : context?.kind === 'staffing' ? 'workbench/task'
    : context?.kind === 'own' ? 'workbench.own' : 'workbench';
  const prompts = context?.kind === 'staffing' ? ['这项任务适合安排谁？为什么？', '安排期间有哪些占用或请假？']
    : context?.kind === 'own' ? ['我这周计划和实际投入分别是多少？', '有哪些安排还没填日报？']
    : context?.kind === 'resource' ? ['这台设备本周有哪些预约和校准安排？'] : questions;

  return <div className="workbench history-split" data-tour-page={data && !loadError ? context ? `workbench/${context.kind}` : 'workbench' : undefined}>
    {openError && <p className="workbench-open-error" role="alert">{openError}</p>}
    <section className="workbench-dialogue" aria-labelledby="workbench-assistant-heading">
      <h2 id="workbench-assistant-heading" {...assistantPurposeProps(purpose)}><Sparkles size={18} aria-hidden="true" />工作助手</h2>
      {context && <button type="button" className="text-button" onClick={backToRecord}>{context.title} · 查看详情</button>}
      <div className="workbench-log" role="log" aria-label="工作助手对话" ref={log}>
        {!context && !messages.length && !pending && data && <div className="workbench-intro">
          <p>{`你有 ${data.items.length} 项待办${detail ? `，${detail}` : ''}。`}</p>
        </div>}
        {messages.map((entry, index) => <article key={threadId + ':' + index} className={`workbench-message workbench-${entry.role}`}>
          <span className="workbench-speaker">{entry.role === 'assistant' ? '工作助手' : '你'}</span>
          {entry.role === 'assistant' && <AssistantProcessTrace trace={entry.trace ?? entry.replyMeta?.trace} />}
          {entry.role === 'assistant' ? <AssistantReplyBody text={entry.message} /> : <p>{entry.message}</p>}
          {entry.reportSupplement && <AssistantReplyBody text={entry.reportSupplement} />}
          {entry.memorySuggestion && <p>以后也按「{entry.memorySuggestion}」处理吗？</p>}
          {!!entry.items?.length && <ItemRows items={entry.items} {...itemProps} />}
          {!!entry.links?.length && <div className="workbench-links">{entry.links.map(link => {
            const purpose = assistantPurposeProps(link.reportDraft ? 'work-report.transfer' : link.route);
            const opensAssistant = !link.reportDraft && Boolean(purpose['data-assistant-purpose']);
            return <button type="button" key={link.id} className="text-button" {...purpose} onClick={() => openLink(link, threadId)}>
              {opensAssistant && <Sparkles size={15} aria-hidden="true" />}{link.label}
              {!opensAssistant && <ArrowRight size={15} aria-hidden="true" />}
            </button>;
          })}</div>}
          {entry.role === 'assistant' && <AssistantReplyActions meta={entry.replyMeta} text={[entry.message, entry.reportSupplement,
            ...(entry.items?.map(item => [item.title, item.actionLabel, item.dueAt, new URL('#' + encodeURIComponent('record/' + item.id), location.href).href].filter(Boolean).join(' · ')) ?? []),
            ...(entry.links?.map(link => link.reportDraft ? link.label : link.label + ' · ' + new URL('#' + encodeURIComponent(link.route), location.href).href) ?? [])].filter(Boolean).join('\n')} />}
        </article>)}
        {pending && <article className="workbench-message workbench-user"><span className="workbench-speaker">你</span><p>{pending}</p></article>}
        <AssistantStreamFeedback stream={stream} inComposer />
      </div>
      <div className="workbench-composer">
        {chatError && <div className="workbench-chat-error">
          <p id={errorId} role="alert">{chatError}</p>
          <button type="button" className="text-button" onClick={event => { void ask(pending, event.detail === 0); }}>重试</button>
        </div>}
        {!messages.length && !pending && <div className="workbench-questions" role="group" aria-label="常用问法">
          {prompts.map(question => <button key={question} type="button" {...assistantPurposeProps(purpose)} disabled={busy || restoring} onClick={event => { void ask(question, event.detail === 0); }}>{question}</button>)}
        </div>}
        <form className="message-composer" noValidate onSubmit={event => { event.preventDefault(); void ask(draft); }}>
          <label className="workbench-label" htmlFor={promptId}>向工作助手提问</label>
          <FollowUpInput stream={stream} disabled={busy} id={promptId} ref={editor} className="resize-none" rows={2} placeholder="说说你想处理的工作…" value={draft} maxLength={workbenchMessageLimit}
            followUp={!pending && lastTurn?.role === 'assistant' ? lastTurn.replyMeta : undefined} onAccept={setDraft}
            aria-describedby={chatError ? `${hintId} ${errorId}` : hintId} onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                void ask(draft);
              }
            }} />
          <ComposerAction stream={stream} pending={busy} {...assistantPurposeProps(purpose)} disabled={busy || restoring || !draft.trim()} />
        </form>
        <p className="workbench-label" id={hintId}>Enter 发送 · Shift + Enter 换行</p>
      </div>
    </section>
    <section className="workbench-history history-rail personal-history" aria-label="工作助手历史对话">
      <ConversationHistory id="personal-chat-history" layout="left" threads={threads} activeId={threadId} disabled={busy || loadingHistory} onChoose={select}
        emptyState={loadingHistory || !!historyError ? false : undefined}
        onDeleted={id => {
          setThreads(current => current.filter(item => item.id !== id));
          drafts.write(draftScope(id), '');
          if (threadId === id) select('');
        }}>
        {loadingHistory && <p role="status">正在读取历史对话…</p>}
        {historyCursor && <button type="button" className="text-button" disabled={loadingHistory || loadingOlder || busy} onClick={() => void loadOlder()}>
          {loadingOlder ? '正在读取…' : '更早对话'}
        </button>}
      </ConversationHistory>
      {historyError && <p role="alert">{historyError} <button type="button" className="text-button" onClick={() => {
        setHistoryError('');
        setLoadingHistory(true);
        setHistoryRefresh(value => value + 1);
      }}>重新读取历史</button></p>}
    </section>
    <aside className="workbench-agenda" aria-label="待办与提醒">
      {loadError ? <div className="workbench-agenda-error">
        <p role="alert">{loadError}</p>
        <button type="button" className="text-button" onClick={() => { setLoadError(''); setRefresh(refresh + 1); }}>重新加载</button>
      </div> : !data ? <p className="workbench-progress" role="status"><LoaderCircle size={16} className="workbench-spinner" aria-hidden="true" />正在读取待办与提醒…</p> : <>
        <section aria-labelledby="workbench-tasks-heading">
          <header><h2 id="workbench-tasks-heading"><ClipboardList size={17} aria-hidden="true" />待办事项</h2><small>{data.items.length} 项</small></header>
          {data.items.length ? <ItemRows items={data.items.slice(0, 4)} {...itemProps} /> : <p>目前没有需要办理的事项。</p>}
          <button type="button" className="text-button workbench-inbox-link" onClick={openInbox}>查看全部待办<ArrowRight size={15} aria-hidden="true" /></button>
        </section>
        <section aria-labelledby="workbench-reminders-heading">
          <header><h2 id="workbench-reminders-heading"><Bell size={17} aria-hidden="true" />近期提醒</h2></header>
          {data.reminders.length ? <ItemRows items={data.reminders.slice(0, 4)} reminders {...itemProps} /> : <p>近期没有提醒。</p>}
        </section>
      </>}
    </aside>
  </div>;
}
