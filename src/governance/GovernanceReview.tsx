import ComposerAction from '../assistants/ComposerAction.tsx';
import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import { useEffect, useRef, useState } from 'react';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api, newRequestId } from '../api/api.js';
import { GovernanceConversation } from './GovernanceConversation.tsx';
import { DetailButton } from '../components/DetailDialog.js';
import type { ConversationCursor } from '../conversations/OlderConversations.tsx';
import type { GovernanceCandidate, GovernanceField, GovernanceReference, GovernanceReview as Review } from '../../server/governance/governance-review.ts';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import './governance-review.css';
import AssistantRunHistory, { RunReplyActions, type RunResult } from '../assistants/AssistantRunHistory.tsx';

type View = Review & { canSuggest: boolean; canSave: boolean; reviewToken: string; noteScope?: string; history: {id: string; title: string}[];
  nextCursor?: ConversationCursor | null };
type Props = {
  contextId?: string;
  catalogKind?: string;
  catalogId?: string;
  candidate?: GovernanceCandidate;
  backLabel: string;
  back: () => void;
  onSaved: (id: string, message: string) => void | Promise<void>;
};

const endpoint = '/governance-review';
const kindLabel = { term: '术语核对', identity: '身份映射冲突', field: '字段映射冲突' };

function RouteLink({ route, label }: { route: string; label: string }) {
  return <a className="text-button governance-link" href={`#${encodeURIComponent(route)}`} target="_blank" rel="noreferrer">
    {label}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function Records({ records }: { records: GovernanceReference[] }) {
  return <ul className="governance-references">{records.map(item =>
    <li key={item.id}><RouteLink route={`record/${item.id}`} label={item.title} /><small>{item.id} · 第 {item.version} 版</small></li>)}</ul>;
}

function Fields({ fields }: { fields: GovernanceField[] }) {
  return <ul className="governance-references">{fields.map(field =>
    <li key={`${field.type}/${field.key}`}><small>{field.label} · {field.key}</small></li>)}</ul>;
}

export default function GovernanceReview({ contextId, catalogKind, catalogId, candidate, backLabel, back, onSaved }: Props) {
  const [view, setView] = useState<View | null>(null);
  const [targetId, setTargetId] = useState('');
  const stream = useAssistantStream(JSON.stringify([contextId, catalogKind, catalogId, candidate, targetId]));
  const [modification, setModification] = useState('');
  const [note, setNote] = useState('');
  const [suggestion, setSuggestion] = useState<RunResult | null>(null);
  const [instruction, setInstruction] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'suggest' | 'save' | ''>('');
  const heading = useRef<HTMLHeadingElement>(null);
  const saveAttempt = useRef<{ body: string; requestId: string } | null>(null);
  const ready = Boolean(view || error);

  useEffect(() => {
    if (!candidate || !ready) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'center' });
  }, [candidate, ready]);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams();
    if (contextId) query.set('contextId', contextId);
    if (catalogKind) query.set('catalogKind', catalogKind);
    if (catalogId) query.set('catalogId', catalogId);
    const result = candidate ? api(`${endpoint}/inspect`, { candidate }) : api(`${endpoint}?${query}`);
    result.then((loaded: View) => { if (active) setView(loaded); })
      .catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [contextId, catalogKind, catalogId, candidate]);

  const mapping = view?.context?.type === 'EntityReference';
  const canPrepare = view?.canSuggest && (!mapping || targetId) && modification.trim();

  const hasRevision = Boolean(note.trim() && instruction.trim());

  async function suggest() {
    if (!view || !canPrepare || busy) return;
    setBusy('suggest');
    setError('');
    try {
      const result: { note: string } = await stream.request(`${endpoint}/suggest`, {
        contextId, catalogKind, catalogId, candidate, targetId: targetId || undefined,
        ...(hasRevision && { revision: { current: note, instruction } }),
        modification: modification.trim(), reviewToken: view.reviewToken,
      });
      setSuggestion(result);
      setNote(result.note);
      setInstruction('');
    } catch (failure) { if (!isAssistantStreamAbort(failure)) setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view?.canSave || !contextId || !canPrepare || !note.trim() || busy) return;
    setBusy('save');
    setError('');
    try {
      const draft = {
        contextId, targetId: targetId || undefined, modification: modification.trim(), note: note.trim(),
        reviewToken: view.reviewToken,
      };
      const body = JSON.stringify(draft);
      if (saveAttempt.current?.body !== body) saveAttempt.current = { body, requestId: newRequestId() };
      const result: { record: { id: string }; message: string } = await api(`${endpoint}/save`,
        { ...draft, requestId: saveAttempt.current.requestId });
      await onSaved(result.record.id, result.message);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  const title = view?.context?.title || view?.catalogSelection?.title || candidate?.data.nameZh || candidate?.id;
  return <div className="governance-review">
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" />{backLabel}</button>
      <h1 ref={heading} tabIndex={candidate ? -1 : undefined}>核对治理影响</h1>
      {typeof title === 'string' && <p>{title}</p>}
    </div></header>
    <HistoryWorkspace label="历史对话">
      {!view && !error && <p role="status">正在核对治理范围…</p>}
      {view && <>
        <GovernanceConversation scope={{ contextId, catalogKind, catalogId, candidate }} findings={view.findings}
          recent={view.history || []} initialCursor={view.nextCursor} />
        <section className="panel content-panel" aria-label="核对发现">
          <div className="panel-title"><div><h2>核对发现</h2><p>本体版本 {view.modelVersion}</p></div></div>
          {view.findings.length ? view.findings.map(item => <article className="governance-item" key={item.id}>
            <div className="governance-item-heading"><h3>{item.title}</h3><span className="muted">{kindLabel[item.kind]}</span></div>
            <p>{item.detail}</p>
            {item.fields.length > 0 && <Fields fields={item.fields} />}
            {item.records.length > 0 && <Records records={item.records} />}
          </article>) : <p>当前范围未发现术语或映射冲突。</p>}
        </section>
        {view.affected.length > 0 && <section className="panel content-panel" aria-label="影响范围">
          <div className="panel-title"><h2>影响范围</h2></div>
          {view.affected.map(impact => <article key={impact.type} className="governance-item">
            <h3>{impact.label}</h3>
            {impact.fields.length > 0 && <Fields fields={impact.fields} />}
            {impact.pages.length > 0 && <div className="governance-pages">{impact.pages.map(page =>
              <RouteLink key={page.route} route={page.route} label={page.label} />)}</div>}
            {impact.records.length > 0 && <DetailButton title={impact.label} label="关联记录" trigger={`关联记录 · ${impact.records.length} 项`}>
              <Records records={impact.records} />
            </DetailButton>}
          </article>)}
        </section>}
        {view.canSuggest && <form className="panel content-panel" aria-label="治理核对结论" onSubmit={save}>
          <div className="panel-title"><h2>治理核对结论</h2></div>
          <AssistantRunHistory capabilityId="governance.note" contextId={view.noteScope || contextId || (catalogKind && catalogId ? catalogKind + ':' + catalogId : 'data')} latestResult={suggestion} />
          <div className="form-grid">
            {mapping && <label className="field wide-field"><span>拟映射对象</span>
              <select required value={targetId} disabled={!!busy} onChange={event => { setTargetId(event.target.value); setNote(''); setInstruction(''); }}>
                <option value="">选择拟映射对象</option>
                {view.targets.map(item => <option key={item.id} value={item.id}>{item.title} · {item.id}</option>)}
              </select>
            </label>}
            <label className="field wide-field"><span>拟修改内容</span>
              <textarea rows={3} value={modification} disabled={!!busy} required onChange={event => setModification(event.target.value)} />
            </label>
            <label className="field wide-field"><span>核对说明</span>
              <textarea aria-label="核对说明" rows={5} maxLength={6000} value={note} disabled={!!busy} required onChange={event => setNote(event.target.value)} />
            </label>
            {!!note.trim() && <div className="field wide-field"><label htmlFor="governance-instruction">说明修改意见</label>
              <div className="message-composer">
                <FollowUpInput stream={stream} disabled={!!busy} id="governance-instruction" followUp={!error && suggestion?.note === note ? suggestion.replyMeta : undefined}
                  onAccept={setInstruction} rows={2} maxLength={6000} value={instruction}
                  placeholder="例如，只修改关于来源编号的结论" onChange={event => setInstruction(event.target.value)} />
                <ComposerAction type="button" stream={stream} label="按意见修改核对说明" {...assistantPurposeProps('governance.note')}
                  disabled={!canPrepare || !!busy || !hasRevision} onClick={suggest} />
              </div>
            </div>}
            {!hasRevision && <div className="wide-field"><button type="button" {...assistantPurposeProps('governance.note')} disabled={!canPrepare || !!busy} onClick={suggest}>
              <Sparkles size={15} aria-hidden="true" />{busy === 'suggest' ? '正在整理核对说明…' : '拟订核对说明'}
            </button></div>}
          </div>
          <AssistantStreamFeedback stream={stream} inComposer={!!note.trim()} />
          {!stream.status && suggestion?.note === note && <AssistantProcessTrace trace={suggestion.replyMeta?.trace} />}
          {suggestion?.note === note && <RunReplyActions result={suggestion} />}
          {view.canSave && <div className="button-row"><button className="primary" type="submit" disabled={!canPrepare || !note.trim() || !!busy}>
            {busy === 'save' ? '正在保存…' : '保存核对结果'}
          </button></div>}
        </form>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </HistoryWorkspace>
  </div>;
}
