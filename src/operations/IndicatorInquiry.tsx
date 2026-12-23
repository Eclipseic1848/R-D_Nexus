import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { IndicatorFacts, IndicatorInquiry as Inquiry, IndicatorPeriod, IndicatorReference } from '../../server/operations/indicator-inquiry.ts';
import type { IndicatorTurn } from '../../server/operations/indicator-answer.ts';
import { api, dateText, formatIndicatorValue as valueText } from '../api/api.js';
import ConversationDelete from '../conversations/ConversationDelete.tsx';
import { ConversationLayout, ConversationTitle, HistoryHeading } from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import type { ConversationCursor } from '../conversations/OlderConversations.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions, { type ReplyMeta } from '../assistants/AssistantReplyActions.tsx';
import './indicator-inquiry.css';

type HistoryEntry = { id: string; question: string; askedAt: string };
type View = Inquiry & { history: HistoryEntry[]; nextCursor?: ConversationCursor | null };
type Turn = IndicatorTurn & { replyMeta?: ReplyMeta };
type Reply = HistoryEntry & Turn & { facts: IndicatorFacts; turns?: Turn[]; selection?: Selection };
type Selection = Inquiry['selected'];
type Props = { contextId?: string; backLabel: string; back: () => void; embedded?: boolean };

const endpoint = '/indicator-inquiry';

function periodText(period: IndicatorPeriod) {
  return period.start && period.end ? `${period.title}（${period.start} 至 ${period.end}）` : period.title;
}

const recordHref = (id: string) => '#' + encodeURIComponent('record/' + id);

function copyableAnswer(turn: IndicatorTurn) {
  const sources = turn.citations?.map(item => `- ${item.title} · ${new URL(recordHref(item.id), window.location.href).href}`);
  return sources?.length ? [turn.answer, ['出处', ...sources].join('\n')].join('\n\n') : turn.answer;
}

function RecordLink({ item, children }: { item: IndicatorReference; children?: string }) {
  return <a className="text-button iq-link" href={recordHref(item.id)} target="_blank" rel="noreferrer">
    {children || item.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function InquiryFacts({ facts }: { facts: IndicatorFacts }) {
  const { metric, scope, period, value, unit, status, target, previous, observation, snapshot, sources } = facts;
  const basisChanged = value !== null && target?.delta === null;
  return <>
    <section className="panel content-panel iq-facts" aria-label="本期指标">
      <h2>本期指标</h2>
      <dl className="iq-results">
        <div><dt>本期实际值</dt><dd>{value === null ? status : valueText(value, unit)}</dd></div>
        {target && <>
          <div><dt>关键结果目标值</dt><dd>{valueText(target.value, basisChanged ? '' : unit)}</dd></div>
          {(target.delta !== null || basisChanged) && <div><dt>本期与目标差异</dt><dd>
            {target.delta === null ? '口径已变更' : valueText(target.delta, unit, true)}
          </dd></div>}
        </>}
        {previous && <>
          <div><dt>对照期间实际值</dt><dd>{valueText(previous.value, unit)}</dd></div>
          <div><dt>本期与对照期间差异</dt><dd>{valueText(previous.delta, unit, true)}</dd></div>
        </>}
      </dl>
    </section>
    <section className="panel content-panel iq-facts" aria-label="指标依据">
      <h2>指标依据</h2>
      <dl className="iq-basis">
        <div><dt>指标定义</dt><dd><RecordLink item={metric} />{metric.formulaVersion && <small>口径 {metric.formulaVersion}</small>}</dd></div>
        <div><dt>统计对象</dt><dd><RecordLink item={scope} /></dd></div>
        <div><dt>本期</dt><dd><RecordLink item={period}>{periodText(period)}</RecordLink></dd></div>
        {previous && <div><dt>对照期间</dt><dd><RecordLink item={previous.period}>{periodText(previous.period)}</RecordLink> <RecordLink item={previous.observation}>对照期间观测</RecordLink></dd></div>}
        {observation && <div><dt>本期观测</dt><dd><RecordLink item={observation} /><small>{status}</small></dd></div>}
        {facts.cutoff && <div><dt>数据截至</dt><dd>{facts.cutoff}</dd></div>}
        {target && <div><dt>目标与关键结果</dt><dd><RecordLink item={target.goal} /> <RecordLink item={target.keyResult} /></dd></div>}
        {metric.formula && <div><dt>计算公式</dt><dd>{metric.formula}</dd></div>}
        {metric.population && <div><dt>统计口径</dt><dd>{metric.population}</dd></div>}
        {facts.numerator !== null && facts.denominator !== null && <div><dt>分子与分母</dt><dd>{valueText(facts.numerator, '')} / {valueText(facts.denominator, '')}</dd></div>}
        {snapshot && <div><dt>统计快照</dt><dd><RecordLink item={snapshot} /></dd></div>}
      </dl>
      <h3>原始业务记录</h3>
      {sources.length ? <ul className="iq-sources">
        {sources.map(item => <li key={item.id}><RecordLink item={item} />{item.status && <small>{item.status}</small>}</li>)}
      </ul> : <p className="muted">本期暂无原始业务记录</p>}
    </section>
  </>;
}

export default function IndicatorInquiry({ contextId, backLabel, back, embedded = false }: Props) {
  const [view, setView] = useState<View | null>(null);
  const [filters, setFilters] = useState<Partial<Selection>>({});
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<Reply | null>(null);
  const [rangeRead, setRangeRead] = useState({ loading: true, error: '' });
  const [readAttempt, setReadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const stream = useAssistantStream(JSON.stringify([contextId, filters, reply?.id]));
  const [error, setError] = useState('');
  const { loading, error: rangeError } = rangeRead;
  const latest = useRef<HTMLHeadingElement>(null);
  const turns = reply?.turns || (reply ? [reply] : []);
  useEffect(() => { if (reply && !loading && !rangeError) latest.current?.focus(); }, [reply, loading, rangeError]);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams(contextId ? { contextId } : undefined);
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    api(`${endpoint}?${query}`).then((result: View) => {
      if (!active) return;
      setView(result);
      setRangeRead({ loading: false, error: '' });
    }, (failure: Error) => {
      if (active) setRangeRead({ loading: false, error: failure.message });
    });
    return () => { active = false; };
  }, [contextId, filters, readAttempt]);

  const selected = loading || rangeError ? { ...view?.selected, ...filters } : view?.selected;
  function choose(key: keyof Selection, value: string) {
    stream.cancel();
    setRangeRead({ loading: true, error: '' });
    setError('');
    setReply(null);
    setFilters({ ...selected, [key]: value,
      ...(key === 'metricId' && { scopeId: '', periodId: '', keyResultId: '' }),
      ...(key === 'scopeId' && { periodId: '', keyResultId: '' }),
      ...(key === 'periodId' && { keyResultId: '' }),
    });
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view?.facts || loading || rangeError || busy || !question.trim()) return;
    setError('');
    setBusy(true);
    try {
      const response: Reply = await stream.request(endpoint, { contextId, ...view.selected, question: question.trim(), threadId: reply?.id, turnCount: turns.length });
      setReply(response);
      setQuestion('');
      setView(current => current && { ...current, history: [{ id: response.id, askedAt: response.askedAt, question: response.turns?.[0].question || response.question },
        ...current.history.filter(item => item.id !== response.id)] });
    } catch (failure) { if (!isAssistantStreamAbort(failure)) setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function readAnswer(id: string) {
    stream.cancel();
    setError('');
    setBusy(true);
    try {
      const response: Reply = await api(`${endpoint}/${encodeURIComponent(id)}`);
      const { facts, selection } = response;
      setRangeRead({ loading: true, error: '' });
      setFilters({ metricId: selection?.metricId ?? facts.metric.id, scopeId: selection?.scopeId ?? facts.scope.id,
        periodId: selection?.periodId ?? facts.period.id, keyResultId: selection?.keyResultId ?? (facts.target?.keyResult.id || '') });
      setReply(response);
      setQuestion('');
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const facts = reply?.facts || view?.facts;
  const unavailable = loading || busy;
  const activeReply = loading || rangeError ? null : reply;
  return <div className="indicator-inquiry" data-tour-ready={view && !loading && !rangeError ? 'indicator' : undefined}>
    {embedded ? <header className="iq-dialogue-heading"><h3>经营问数</h3><button type="button" className="text-button" onClick={back}>{backLabel}</button></header>
    : <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" />{backLabel}</button>
      <h1>经营问数</h1>
      {view?.context && <p>{view.context.title}</p>}
    </div></header>}
    {loading && <p role="status">正在读取指标…</p>}
    {rangeError && <div className="error" role="alert"><p>{rangeError}</p>
      <button type="button" disabled={busy} onClick={() => {
        setRangeRead({ loading: true, error: '' });
        setReadAttempt(attempt => attempt + 1);
      }}>重新读取指标</button>
    </div>}
    {view && <ConversationLayout history={(view.history.length > 0 || view.nextCursor) &&
      <section className="iq-facts" aria-label="最近问数">
        <details open className="history-panel">
          <summary className="history-heading"><HistoryHeading label="最近问数" side="left" /></summary>
          <ul className="iq-history">{view.history.map(item => {
            const time = dateText(item.askedAt).slice(0, 16);
            return <li key={item.id} className="conversation-history-row">
              <button className="iq-history-open conversation-history-open" type="button" disabled={unavailable} title={item.question}
                aria-label={item.question} aria-description={time} aria-pressed={reply?.id === item.id} onClick={() => readAnswer(item.id)}>
                <ConversationTitle title={item.question} />
                <time dateTime={item.askedAt}>{time}</time>
              </button>
              <ConversationDelete threadId={item.id} title={item.question} icon disabled={unavailable} onDeleted={id => {
                setView(current => current && { ...current, history: current.history.filter(entry => entry.id !== id) });
                setReply(current => current?.id === id ? null : current);
              }} />
            </li>;
          })}</ul>
          <OlderConversations cursor={view.nextCursor} disabled={unavailable} load={async cursor => {
            const query = new URLSearchParams({ ...conversationQuery(cursor), ...(contextId && { contextId }) });
            const page: View = await api(endpoint + '?' + query);
            setView(current => current && { ...current, history: mergeConversations(current.history, page.history), nextCursor: page.nextCursor });
          }} />
        </details>
      </section>
    }>
      {view.metrics.length > 0 ? <form className="panel content-panel" onSubmit={ask}>
        <div className="form-grid iq-filters">
          <label className="field"><span>指标</span>
            <select value={selected?.metricId} disabled={unavailable} onChange={event => choose('metricId', event.target.value)}>
              <option value="" disabled>选择指标</option>
              {view.metrics.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <label className="field"><span>统计对象</span>
            <select value={selected?.scopeId} disabled={unavailable || !view.scopes.length} onChange={event => choose('scopeId', event.target.value)}>
              <option value="" disabled>{view.scopes.length ? '选择统计对象' : '暂无统计对象'}</option>
              {view.scopes.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <label className="field"><span>统计期间</span>
            <select value={selected?.periodId} disabled={unavailable || !view.periods.length} onChange={event => choose('periodId', event.target.value)}>
              <option value="" disabled>{view.periods.length ? '选择统计期间' : '暂无统计期间'}</option>
              {view.periods.map(item => <option key={item.id} value={item.id}>{periodText(item)}</option>)}
            </select>
          </label>
          {view.keyResults.length > 0 && <label className="field"><span>关键结果</span>
            <select value={selected?.keyResultId} disabled={unavailable} onChange={event => choose('keyResultId', event.target.value)}>
              <option value="" disabled>选择关键结果</option>
              {view.keyResults.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>}
        </div>
        {activeReply && <section className="iq-dialogue" aria-label="问数对话">
          <div className="iq-dialogue-heading"><h2>问数对话</h2><button type="button" className="text-button" disabled={unavailable} onClick={() => { setReply(null); setQuestion(''); }}>新对话</button></div>
          {turns.map((turn, index) => <article key={turn.askedAt + index}>
            <h3 tabIndex={-1} ref={index === turns.length - 1 ? latest : undefined}>{turn.question}</h3>
            <AssistantProcessTrace trace={turn.replyMeta?.trace} />
            <div className="iq-answer"><AssistantReplyBody text={turn.answer} /></div>
            {!!turn.citations?.length && <div className="iq-citations" aria-label="回答出处">
              <span>出处</span>{turn.citations.map(item => <RecordLink key={item.id} item={item} />)}
            </div>}
            <AssistantReplyActions meta={turn.replyMeta} text={copyableAnswer(turn)} />
          </article>)}
        </section>}
        <AssistantStreamFeedback stream={stream} />
        <div className="field wide-field"><label htmlFor="indicator-question">{activeReply ? '继续追问' : '经营问题'}</label>
          <FollowUpInput id="indicator-question" followUp={activeReply && !error ? turns.at(-1)?.replyMeta : undefined} onAccept={setQuestion}
            rows={3} maxLength={400} required value={question} disabled={unavailable} onChange={event => { setQuestion(event.target.value); setError(''); }}
            placeholder={activeReply ? '例如，哪几条原始记录能说明原因？' : '例如，本期进度离目标还有多少差距？'} />
        </div>
        <button className="primary" type="submit" {...assistantPurposeProps('indicator-inquiry')} disabled={unavailable || !!rangeError || !view.facts || !question.trim()}>
          <Sparkles size={16} aria-hidden="true" />{busy ? '正在核对指标…' : activeReply ? '发送追问' : '查看回答'}
        </button>
      </form> : <section className="panel content-panel">暂无关联指标</section>}
      {error && <p className="error" role="alert">{error}</p>}
      {!loading && !rangeError && facts && <InquiryFacts facts={facts} />}
    </ConversationLayout>}
    {!view && error && <p className="error" role="alert">{error}</p>}
  </div>;
}
