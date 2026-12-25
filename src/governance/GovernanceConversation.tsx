import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useContext, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api } from '../api/api.js';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from '../assistants/AssistantReplyActions.tsx';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import type { ConversationCursor } from '../conversations/OlderConversations.tsx';
import type { GovernanceCandidate, GovernanceFinding } from '../../server/governance/governance-review.ts';
import { ConversationDraftContext, useConversationDraft } from '../conversations/conversation-drafts.ts';

type Saved = { id: string; title: string };
type Thread = Saved & { messages: { id: string; role: string; content: string; replyMeta?: ReplyMeta; references: { id: string; name: string }[] }[] };
type Scope = { contextId?: string; catalogKind?: string; catalogId?: string; candidate?: GovernanceCandidate };
const recordHref = (id: string) => '#' + encodeURIComponent(`record/${id}`);

export function GovernanceConversation({ scope, findings, recent, initialCursor }: {
  scope: Scope; findings: GovernanceFinding[]; recent: Saved[]; initialCursor?: ConversationCursor | null;
}) {
  const [history, setHistory] = useState(recent);
  const [nextCursor, setNextCursor] = useState(initialCursor);
  const [thread, setThread] = useState<Thread | null>(null);
  const stream = useAssistantStream(JSON.stringify([scope, thread?.id]));
  const [answerFinding, setAnswerFinding] = useState('');
  const drafts = useContext(ConversationDraftContext)!;
  const findingKey = (id?: string) => JSON.stringify(['governance.review.finding', scope, id]);
  const [savedFinding, setSelected] = useConversationDraft(drafts, findingKey(thread?.id));
  const selected = findings.some(item => item.id === savedFinding) ? savedFinding : '';
  const questionKey = JSON.stringify(['governance.review', scope, thread?.id, selected]);
  const [question, setQuestion] = useConversationDraft(drafts, questionKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!question.trim() || busy) return;
    setError(''); setBusy(true);
    try {
      const { thread: next }: { thread: Thread } = await stream.request('/governance-review/chat', { ...scope, message: question.trim(),
        findingId: selected || undefined, threadId: thread?.id, previousMessageId: thread?.messages.at(-1)?.id });
      if (drafts.read(questionKey) === question) setQuestion('');
      if (!thread && selected) drafts.write(findingKey(next.id), selected);
      setThread(next); setAnswerFinding(selected);
      setHistory(prior => [{ id: next.id, title: next.title }, ...prior.filter(item => item.id !== next.id)]);
    } catch (failure) { if (!isAssistantStreamAbort(failure)) setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function choose(threadId: string) {
    stream.cancel();
    setError('');
    if (!threadId) { setThread(null); return; }
    setBusy(true);
    try {
      const result = await api('/governance-review/history', { ...scope, threadId });
      setThread(result.thread); setAnswerFinding('');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="panel content-panel governance-conversation" aria-label="治理问答">
    <div className="panel-title"><h2>治理问答</h2></div>
    <ConversationHistory label="选择治理对话" threads={history} emptyState={<p>暂无治理问答</p>}
      activeId={thread?.id} disabled={busy} onChoose={id => void choose(id)} onDeleted={id => {
        setHistory(prior => prior.filter(item => item.id !== id));
        if (id === thread?.id) void choose('');
      }}>
      <OlderConversations cursor={nextCursor} disabled={busy} load={async cursor => {
        const page: { history: Saved[]; nextCursor: ConversationCursor | null } = await api('/governance-review/inspect', {
          ...scope, ...conversationQuery(cursor),
        });
        setHistory(current => mergeConversations(current, page.history));
        setNextCursor(page.nextCursor);
      }} />
    </ConversationHistory>
    <div className="conversation-content">
      {thread && <div className="governance-dialogue" role="log" aria-label="问答记录">{thread.messages.map(item => <article key={item.id}>
        <b>{item.role === 'user' ? '你' : '治理助手'}</b>
        {item.role === 'assistant' && <AssistantProcessTrace trace={item.replyMeta?.trace} />}
        {item.role === 'assistant' ? <AssistantReplyBody text={item.content} /> : <p>{item.content}</p>}
        {!!item.references?.length && <div className="governance-pages" aria-label="回答出处">{item.references.map(ref => <a key={ref.id}
          className="text-button governance-link" href={recordHref(ref.id)} target="_blank" rel="noreferrer">
          {ref.name}<ArrowUpRight size={13} aria-hidden="true" /></a>)}</div>}
        {item.role === 'assistant' && <AssistantReplyActions meta={item.replyMeta} text={[item.content,
          ...(item.references?.map(ref => ref.name + ' · ' + new URL(recordHref(ref.id), location.href).href) ?? [])].filter(Boolean).join('\n')} />}
      </article>)}</div>}
      <AssistantStreamFeedback stream={stream} inComposer />
      <form className="governance-composer" onSubmit={ask}>
        {findings.length > 0 && <label className="field"><span>提问范围</span><select disabled={busy} value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">本次核对</option>{findings.map(item => <option key={item.id} value={item.id}>{item.title} · {item.detail}</option>)}
        </select></label>}
        <div className="field"><label htmlFor="governance-question">{thread ? '继续追问' : '治理问题'}</label>
          <div className="message-composer">
            <FollowUpInput stream={stream} id="governance-question" followUp={!error && selected === answerFinding ? thread?.messages.at(-1)?.replyMeta : undefined} onAccept={setQuestion}
              value={question} rows={2} maxLength={6000} disabled={busy} placeholder="例如，哪两个来源字段发生冲突？" onChange={event => setQuestion(event.target.value)} />
            <ComposerAction stream={stream} label="发送问题" pending={busy} {...assistantPurposeProps('governance.inquire')} disabled={!question.trim() || busy} />
          </div>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </div>
  </section>;
}
