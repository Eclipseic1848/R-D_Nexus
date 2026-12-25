import ComposerAction from './ComposerAction.tsx';
import AssistantReplyBody from './AssistantReplyBody.tsx';
import { useContext, useEffect, useId, useState } from 'react';
import { FollowUpInput } from './FollowUpInput.tsx';
import { assistantPurposeProps } from './assistant-purpose.js';
import { api } from '../api/api.js';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from './AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from './AssistantReplyActions.tsx';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import type { ConversationCursor } from '../conversations/OlderConversations.tsx';
import { ConversationDraftContext, useConversationDraft } from '../conversations/conversation-drafts.ts';

type Thread = { id: string; formOrderId?: string; title?: string; updatedAt?: string; messages: { id: string; role: string; content: string; replyMeta?: ReplyMeta; references: { id: string; name: string }[] }[] };
type Props = { title: string; groupTitle?: string; capabilityId: 'procurement.prepare' | 'value.measure'; contextId: string; fields?: { orderId?: string; previewInput?: Record<string, string | number> } };
const recordHref = (id: string) => '#' + encodeURIComponent('record/' + id);

export default function FormDiscussion({ title, groupTitle, capabilityId, contextId, fields }: Props) {
  const questionId = useId();
  const [thread, setThread] = useState<Thread>();
  const [history, setHistory] = useState<Thread[]>([]);
  const [nextCursor, setNextCursor] = useState<ConversationCursor | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const orderId = fields?.orderId;
  const key = JSON.stringify([capabilityId, contextId, orderId, thread?.id]);
  const drafts = useContext(ConversationDraftContext)!;
  const [question, setQuestion] = useConversationDraft(drafts, key);
  const stream = useAssistantStream(key);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ capabilityId, contextId });
    setThread(undefined);
    setHistory([]);
    setNextCursor(null);
    setError('');
    setBusy(true);
    api('/assistant?' + query).then(({ threads, nextCursor: next }: { threads: Thread[]; nextCursor: ConversationCursor | null }) => {
      if (active) {
        const applicable = threads.filter(item => item.formOrderId === orderId);
        setHistory(applicable);
        setNextCursor(next);
      }
    }).catch((failure: Error) => { if (active) setError(failure.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [capabilityId, contextId, orderId]);

  async function ask() {
    if (!question.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await stream.request('/assistant/chat', { capabilityId, contextId, fields, discuss: true,
        threadId: thread?.id, previousMessageId: thread?.messages.at(-1)?.id, message: question.trim() });
      const next = result.thread as Thread;
      setThread(next);
      setHistory(prior => [next, ...prior.filter(item => item.id !== next.id)]);
      if (drafts.read(key) === question) setQuestion('');
    } catch (failure) { if (!isAssistantStreamAbort(failure)) setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="content-panel" aria-label={title}>
    <h3>{title}</h3>
    <ConversationHistory groupTitle={groupTitle} threads={history} activeId={thread?.id} disabled={busy} onChoose={id => {
      stream.cancel();
      setThread(history.find(item => item.id === id));
      requestAnimationFrame(() => document.getElementById(questionId)?.scrollIntoView({ block: 'center' }));
      setError('');
    }} onDeleted={id => {
      setHistory(prior => prior.filter(item => item.id !== id));
      if (thread?.id === id) { setQuestion(''); setThread(undefined); }
    }}>
      <OlderConversations cursor={nextCursor} disabled={busy} load={async cursor => {
        const query = new URLSearchParams({ capabilityId, contextId, ...conversationQuery(cursor) });
        const page: { threads: Thread[]; nextCursor: ConversationCursor | null } = await api('/assistant?' + query);
        setHistory(current => mergeConversations(current, page.threads.filter(item => item.formOrderId === orderId)));
        setNextCursor(page.nextCursor);
      }} />
    </ConversationHistory>
    <div className="conversation-content">
      {thread?.messages.map(message => <article key={message.id}>
        <strong>{message.role === 'user' ? '我的问题' : '助手答复'}</strong>
        {message.role === 'assistant' && <AssistantProcessTrace trace={message.replyMeta?.trace} />}
        {message.role === 'assistant' ? <AssistantReplyBody text={message.content} /> : <p className="aw-message-content">{message.content}</p>}
        {message.references.map(item => <a key={item.id} className="text-button" href={recordHref(item.id)} target="_blank" rel="noreferrer">{item.name}</a>)}
        {message.role === 'assistant' && <AssistantReplyActions meta={message.replyMeta} text={message.references.length
          ? [message.content, '出处\n' + message.references.map(item => `- ${item.name} · ${new URL(recordHref(item.id), window.location.href).href}`).join('\n')].join('\n\n')
          : message.content} />}
      </article>)}
      <AssistantStreamFeedback stream={stream} inComposer />
      <div className="field"><label htmlFor={questionId}>{thread ? '继续追问' : title}</label>
        <div className="message-composer">
          <FollowUpInput stream={stream} id={questionId} followUp={busy || error ? undefined : thread?.messages.at(-1)?.replyMeta} onAccept={setQuestion}
            rows={2} maxLength={6000} value={question} disabled={busy} onChange={event => setQuestion(event.target.value)} />
          <ComposerAction type="button" label="发送问题" stream={stream} pending={busy} {...assistantPurposeProps(capabilityId === 'procurement.prepare' ? 'procurement.inquire' : 'value.inquire')} disabled={busy || !question.trim()} onClick={ask} />
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </section>;
}
