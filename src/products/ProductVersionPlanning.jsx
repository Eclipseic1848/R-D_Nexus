import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ClipboardList, LoaderCircle, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api } from '../api/api';
import ConversationHistory, { ConversationLayout } from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions from '../assistants/AssistantReplyActions.tsx';
import { LoadedSkills, useConversationSkills, useSkillReceiptFocus } from '../skills/TurnSkillPicker.tsx';
import { versionCoverage as coverage, versionDispositions as dispositions, versionPlanReplyText } from '../../shared/assistants/planning-reply-text.mjs';
import '../projects/project-planning.css';

const blankSelection = { productId: '', referenceVersionId: '', targetVersionId: '' };
const initialSelection = products => ({ ...blankSelection, productId: products.length === 1 ? products[0].id : '' });

function VersionScopeItem({ item, change, openRecord, first }) {
  return <details className="pplan-item" open={first ? true : undefined}>
    <summary>{item.title} · {coverage[item.status]}</summary>
    <fieldset className="pplan-edit">
      <label><span>本版安排</span><select aria-label="本版安排" value={item.disposition} onChange={event => change('disposition', event.target.value)}>
        {Object.entries(dispositions).filter(([key]) => key !== 'reuse' || item.status === 'supported')
          .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label className="pplan-wide"><span>本版范围</span><textarea rows={3} maxLength={2000} value={item.scope || ''} onChange={event => change('scope', event.target.value)} /></label>
      <label className="pplan-wide"><span>验收条件</span><textarea rows={3} maxLength={2000} value={item.acceptanceCriteria || ''} onChange={event => change('acceptanceCriteria', event.target.value)} /></label>
      {!!item.evidence?.length && <details className="pplan-evidence pplan-wide">
        <summary>查看依据</summary>
        {item.evidence.map((proof, index) => <blockquote key={`${proof.sourceId}-${index}`}>
          {proof.downloadUrl ? <a href={proof.downloadUrl}>{proof.title}</a>
            : proof.recordId ? <button type="button" className="text-button" onClick={() => openRecord(proof.recordId)}>{proof.title}<ArrowUpRight size={14} /></button>
              : <strong>{proof.title}</strong>}
          <p>{proof.quote}</p>
        </blockquote>)}
      </details>}
    </fieldset>
  </details>;
}

export default function ProductVersionPlanning({ requirementId, openRecord, projectPlanningEntry, navigate, onSaved, canUseSkills, initialConversation, initialTurn }) {
  const url = `/product-version-planning/${encodeURIComponent(requirementId)}`;
  const [context, setContext] = useState(null);
  const [thread, setThread] = useState(null);
  const drafts = useRef(new Map());
  const [threads, setThreads] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [selection, setSelection] = useState(blankSelection);
  const [savedPlan, setSavedPlan] = useState(null);
  const [edits, setEdits] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const stream = useAssistantStream(JSON.stringify([requirementId, thread?.id]));
  const [error, setError] = useState('');
  const skills = useConversationSkills('product-version-planning', Boolean(canUseSkills));
  useSkillReceiptFocus(initialTurn, thread?.messages);

  useEffect(() => {
    let alive = true;
    api(url + (initialConversation ? '?' + new URLSearchParams({ includeId: initialConversation }) : '')).then(result => {
      if (!alive) return;
      setContext(result);
      setThreads(result.threads || []);
      setNextCursor(result.nextCursor);
      setSavedPlan(result.latestPlan || null);
      const reopened = initialConversation && result.threads?.find(item => item.id === initialConversation);
      if (reopened) setThread(reopened);
      setSelection(reopened?.selection ?? initialSelection(result.products));
    }).catch(err => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [url, initialConversation]);

  function chooseConversation(id) {
    const outgoingId = thread?.id || '';
    if (id === outgoingId) return;
    if (!thread?.receipt) drafts.current.set(outgoingId, { selection, edits, message, skill: skills.choice });
    stream.cancel();
    setError('');
    const next = threads.find(item => item.id === id) || null;
    const draft = next?.receipt ? undefined : drafts.current.get(id);
    setThread(next);
    setSelection(draft?.selection ?? next?.selection ?? initialSelection(context.products));
    setEdits(draft?.edits ?? {});
    setMessage(draft?.message ?? '');
    skills.setChoice(draft?.skill ?? '');
  }

  const product = context?.products.find(item => item.id === selection.productId);
  const versions = product?.versions || [];
  const target = versions.find(item => item.id === selection.targetVersionId && item.canTarget);
  const canCheck = !!target && versions.some(item => item.id === selection.referenceVersionId);
  const matchesReview = !!thread && thread.selection.productId === selection.productId && thread.selection.referenceVersionId === selection.referenceVersionId;
  const items = (thread?.items || []).map(item => ({ ...item, ...edits[item.key] }));
  const receipt = thread?.receipt;

  async function chat(input) {
    const content = input.trim();
    if (!content || !canCheck || busy || skills.blocked) return;
    setError('');
    setBusy('check');
    try {
      const { thread: next } = await stream.request(`${url}/chat`, { ...selection, ...skills.payload, message: content, ...(matchesReview && { threadId: thread.id }) });
      if (!matchesReview) {
        if (thread) drafts.current.set(thread.id, { selection: thread.selection, edits, message: '' });
        else drafts.current.delete('');
      }
      setThread(next);
      setThreads(current => [next, ...current.filter(item => item.id !== next.id)]);
      if (!matchesReview) setEdits({});
      setMessage('');
      skills.reset();
    } catch (err) {
      if (!isAssistantStreamAbort(err)) {
        if (skills.choice && [403, 404, 409].includes(err.status)) skills.refresh();
        setError(err.message);
      }
    }
    finally { setBusy(''); }
  }

  async function confirm() {
    if (!matchesReview || !target || !items.length || !context.canConfirm || busy || receipt) return;
    setError('');
    setBusy('save');
    try {
      const result = await api(`${url}/confirm`, { threadId: thread.id, updatedAt: thread.updatedAt, targetVersionId: target.id, items });
      drafts.current.delete(thread.id);
      setThread(result.thread);
      setThreads(current => [result.thread, ...current.filter(item => item.id !== result.thread.id)]);
      setSavedPlan({ id: result.receipt.recordId, targetVersionId: target.id, title: '版本范围规划' });
      setEdits({});
      await onSaved?.();
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  }

  if (!context) return <section className="pplan-loading" aria-busy={!error}>
    {error ? <><p role="alert">{error}</p><button type="button" onClick={() => openRecord(requirementId)}>返回需求详情</button></>
      : <p role="status">正在读取需求和产品版本…</p>}
  </section>;

  const { source } = context;
  const savedVersion = context.products.flatMap(item => item.versions).find(item => item.id === savedPlan?.targetVersionId);
  const conversation = matchesReview && !!thread.messages?.length && <ol className="pplan-messages" aria-live="polite">
    {thread.messages.map(item => <li key={item.id} tabIndex={-1} data-message-id={item.id} className={item.role === 'user' ? 'pplan-user-turn' : ''}>
      <strong>{item.role === 'user' ? '我' : '产品版本规划助手'}</strong>
      {item.role === 'assistant' && <AssistantProcessTrace trace={item.replyMeta?.trace} />}
      {item.role === 'assistant' ? <AssistantReplyBody text={item.content} /> : <p>{item.content}</p>}
      {item.role === 'assistant' && <LoadedSkills skills={item.skillLoads} />}
      {item.role === 'assistant' && <AssistantReplyActions meta={item.replyMeta}
        text={item.copyText ?? versionPlanReplyText(item.content, item === thread.messages.at(-1) && !thread.receipt ? thread.items : undefined)} />}
    </li>)}
  </ol>;
  return <section className="pplan" aria-label="产品能力与版本规划助手">
    <h1>产品能力与版本规划助手</h1>
    <ConversationLayout history={
      <ConversationHistory threads={threads} activeId={thread?.id} disabled={Boolean(busy)}
        onChoose={chooseConversation} onDeleted={id => {
          setThreads(current => current.filter(item => item.id !== id));
          if (thread?.id === id) chooseConversation('');
          drafts.current.delete(id);
        }}>
        <OlderConversations cursor={nextCursor} disabled={Boolean(busy)} load={async cursor => {
          const { threads: older, nextCursor: next } = await api(url + '?' + new URLSearchParams(conversationQuery(cursor)));
          setThreads(current => mergeConversations(current, older));
          setNextCursor(next);
        }} />
      </ConversationHistory>
    }>
      <section className="pplan-source" aria-label="已确认需求">
        <div className="pplan-source-title">
          <button type="button" className="text-button" onClick={() => openRecord(requirementId)}><ArrowLeft size={15} />返回需求详情</button>
          <strong>{source.requirement.title}</strong>
          {source.revision && <button type="button" className="text-button" onClick={() => openRecord(source.revision.id)}>修订 {source.revision.versionLabel || source.revision.title}<ArrowUpRight size={14} /></button>}
        </div>
        <dl className="pplan-source-fields">
          {source.scope && <div><dt>确认范围</dt><dd>{source.scope}</dd></div>}
          {source.acceptanceCriteria && <div><dt>验收条件</dt><dd>{source.acceptanceCriteria}</dd></div>}
        </dl>
      </section>
      {error && <p className="pplan-error" role="alert">{error}</p>}
      {savedPlan && <section className="pplan-card" aria-label="已保存的版本范围规划">
        <h2><ClipboardList size={18} />已保存的版本范围规划</h2>
        {savedVersion && <p>拟纳入版本 · {savedVersion.title}</p>}
        <div className="pplan-source-title">
          <button type="button" className="primary" onClick={() => openRecord(savedPlan.id)}>查看版本范围规划<ArrowUpRight size={15} /></button>
          {savedVersion && <button type="button" className="text-button" onClick={() => openRecord(savedVersion.id)}>查看拟纳入版本<ArrowUpRight size={14} /></button>}
          {projectPlanningEntry && <button type="button" className="text-button" {...assistantPurposeProps(projectPlanningEntry.purpose)} onClick={() => navigate(projectPlanningEntry.route)}><Sparkles size={14} aria-hidden="true" />{projectPlanningEntry.label}</button>}
        </div>
      </section>}
      {(receipt || (!context.canConfirm && conversation)) && <section className="pplan-card" aria-label="版本核对对话">
        <h2><Sparkles size={18} />版本核对对话</h2>
        {conversation}
        {receipt?.recordId && receipt.recordId !== savedPlan?.id && <button type="button" className="text-button" onClick={() => openRecord(receipt.recordId)}>
          查看这次版本范围规划<ArrowUpRight size={14} />
        </button>}
      </section>}
      {!receipt && context.canConfirm && <>
        <section className="pplan-card" aria-label="选择产品版本">
          <h2>选择产品版本</h2>
          <fieldset disabled={!!busy} className="pplan-edit">
            <label className="pplan-wide"><span>产品</span><select aria-label="产品" value={selection.productId} onChange={event => setSelection({ ...blankSelection, productId: event.target.value })}>
              <option value="">请选择产品</option>{context.products.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select></label>
            <label><span>对照版本</span><select aria-label="对照版本" value={selection.referenceVersionId} disabled={!product} onChange={event => setSelection(current => ({ ...current, referenceVersionId: event.target.value }))}>
              <option value="">请选择对照版本</option>{versions.map(item => <option key={item.id} value={item.id}>{item.title} · {item.status}</option>)}
            </select></label>
            <label><span>拟纳入版本</span><select aria-label="拟纳入版本" value={selection.targetVersionId} disabled={!product} onChange={event => setSelection(current => ({ ...current, targetVersionId: event.target.value }))}>
              <option value="">请选择拟纳入版本</option>{versions.filter(item => item.canTarget).map(item => <option key={item.id} value={item.id}>{item.title} · {item.status}</option>)}
            </select></label>
          </fieldset>
          {product && !versions.some(item => item.canTarget) && <p>请先在产品详情建立可安排需求的产品版本。 <button type="button" className="text-button" onClick={() => openRecord(product.id)}>打开产品详情<ArrowUpRight size={14} /></button></p>}
        </section>
        <div className="pplan-layout">
          <section className="pplan-card" aria-label="能力核对对话">
            <h2><Sparkles size={18} />能力核对</h2>
            {conversation}
            <AssistantStreamFeedback stream={stream} inComposer />
            {busy === 'save' && <p className="pplan-status" role="status"><LoaderCircle size={15} />正在保存版本范围规划</p>}
            <form className="pplan-prompt" noValidate onSubmit={event => {
              event.preventDefault();
              chat(message.trim() || '请根据已确认需求核对对照版本的能力和缺口，拟订目标版本范围。');
            }}>
              {skills.controls(Boolean(busy))}
              <div className="message-composer">
                <FollowUpInput stream={stream} followUp={matchesReview && thread.selection.targetVersionId === selection.targetVersionId && !error && canCheck ? thread.messages.at(-1)?.replyMeta : undefined} onAccept={setMessage}
                  aria-label="补充核对资料" placeholder="可补充版本说明、测试记录或已核实的差异" rows={3} maxLength={12000}
                  value={message} onChange={event => setMessage(event.target.value)} disabled={!!busy} />
                {matchesReview || busy === 'check'
                  ? <ComposerAction stream={stream} label="发送补充" {...assistantPurposeProps('product-version-planning')} pending={busy === 'check'} disabled={!canCheck || !!busy || skills.blocked || !message.trim()} />
                  : <button ref={stream.action} type="submit" className="primary" {...assistantPurposeProps('product-version-planning')} disabled={!canCheck || !!busy || skills.blocked}><Sparkles size={15} aria-hidden="true" />核对已有能力</button>}
              </div>
            </form>
          </section>
          <section className="pplan-card" aria-label="核对版本范围">
            <h2><ClipboardList size={18} />版本范围</h2>
            {matchesReview && items.length > 0 ? <>
              <fieldset className="pplan-scope-items" disabled={!!busy}>
                {items.map((item, index) => <VersionScopeItem key={item.key} item={item} first={index === 0} openRecord={openRecord}
                  change={(field, value) => setEdits(current => ({ ...current, [item.key]: { ...current[item.key], [field]: value } }))} />)}
              </fieldset>
              <div className="pplan-confirm"><button type="button" className="primary" disabled={!target || !!busy} onClick={confirm}>确认版本范围</button></div>
            </> : <p className="pplan-intro">{thread && !matchesReview ? '请核对新选择的对照版本。' : '核对后可逐项确定本版安排。'}</p>}
          </section>
        </div>
      </>}
      {!context.canConfirm && !savedPlan && <p>尚无已保存的版本范围规划。</p>}
    </ConversationLayout>
  </section>;
}
