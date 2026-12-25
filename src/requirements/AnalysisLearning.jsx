import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, FileText, Sparkles, X } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api } from '../api/api';
import { workspaceRoute } from '../workspace/workspace-route.js';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions from '../assistants/AssistantReplyActions.tsx';
import './analysis-learning.css';

const path = '/requirement-analysis/learning';

function editOf(draft) {
  return {
    knowledge: draft.knowledge,
    skill: draft.skill,
    keywords: draft.keywords.join('、'),
  };
}

function TextField({ label, value, onChange, rows, maxLength }) {
  const props = { value, onChange: event => onChange(event.target.value), required: true, maxLength };
  return <label className="field">
    <span>{label}</span>
    {rows ? <textarea {...props} rows={rows} /> : <input {...props} />}
  </label>;
}

function LearningDialog({ thread, onClose, canMaintainSkills }) {
  const stream = useAssistantStream(thread.id);
  const dialog = useRef(null);
  const saved = Object.entries(thread.savedItems || {}).map(([itemId, value]) => ({
    id: value.recordId,
    title: thread.analysis?.requirements.find(item => item.id === itemId)?.title || value.recordId,
  }));
  const [recordId, setRecordId] = useState(saved[0]?.id || '');
  const [published, setPublished] = useState([]);
  const [savedDraft, setSavedDraft] = useState(null);
  const [draft, setDraft] = useState(null);
  const [edits, setEdits] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [review, setReview] = useState(null);
  const [source, setSource] = useState(null);
  const [busy, setBusy] = useState('正在查看已发布知识');
  const [error, setError] = useState('');

  function close() {
    dialog.current.close();
    onClose();
  }

  function editDraft(next) {
    setDraft(next);
    setEdits(next ? editOf(next) : null);
    setInstruction('');
    setReview(null);
    setSource(null);
    if (next) setRecordId(next.recordId);
  }

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    let active = true;
    api(`${path}?threadId=${encodeURIComponent(thread.id)}`).then(result => {
      if (!active) return;
      setPublished(result.published);
      setSavedDraft(result.draft);
    }).catch(err => {
      if (active) setError(err.message);
    }).finally(() => {
      if (active) setBusy('');
    });
    return () => {
      active = false;
      element.close();
    };
  }, [thread.id]);

  async function generate(base) {
    setError('');
    setBusy('正在整理知识和办理方法');
    try {
      const result = await stream.request(`${path}/draft`, { threadId: thread.id, recordId: base?.recordId || recordId, basedOnId: base?.id });
      setSavedDraft(result.draft);
      editDraft(result.draft);
    } catch (err) {
      if (!isAssistantStreamAbort(err)) setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function publish(event) {
    event.preventDefault();
    setError('');
    setBusy('正在发布');
    try {
      const result = await api(`${path}/publish`, {
        draftId: draft.id,
        ...edits,
        revisionEvidence: edits.knowledge.evidence,
        keywords: edits.keywords.split(/[、，,\n]/u).map(keyword => keyword.trim()).filter(Boolean),
      });
      const entry = result.publication;
      setPublished(items => [entry, ...items.filter(item => item.recordId !== entry.recordId)]);
      setSavedDraft(null);
      editDraft(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function revise() {
    setBusy('正在按意见修改');
    setError('');
    try {
      const { revision } = await stream.request(path + '/revise', { ...edits, draftId: draft.id, instruction,
        previousTurnId: draft.reviewTurns?.at(-1)?.id,
        keywords: edits.keywords.split(/[、，,\n]/u).map(word => word.trim()).filter(Boolean), revisionEvidence: edits.knowledge.evidence });
      setDraft(current => ({ ...current, reviewTurns: [...(current.reviewTurns || []), revision.turn] }));
      setReview({ ...revision.turn, before: revision.changed ? edits : null });
      if (revision.changed) setEdits({ ...edits, knowledge: { ...revision.knowledge, evidence: revision.evidence }, skill: revision.skill });
      setInstruction('');
    } catch (err) { if (!isAssistantStreamAbort(err)) setError(err.message); }
    finally { setBusy(''); }
  }

  async function openSource(entryId, reference) {
    setBusy('正在读取原文'); setError(''); setSource(null);
    try {
      const { source: original } = await api(path + '/source', { draftId: entryId, reference });
      const file = thread.materials?.find(item => item.id === original.materialId);
      setSource({ ...original, file });
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  }

  function citations(entryId, evidence) {
    return evidence.map((item, index) => <blockquote key={index}>
      <button type="button" className="text-button" disabled={!!busy} onClick={() => openSource(entryId, item)}>
        {item.sourceName}{item.locator && ` · ${item.locator}`}<ArrowUpRight size={13} />
      </button><p>{item.quote}</p>
    </blockquote>);
  }

  function publishedCitations(entry) {
    const materialIds = new Map(), uniqueNames = new Map();
    for (const material of thread.materials || []) {
      uniqueNames.set(material.name, uniqueNames.has(material.name) ? null : material.id);
      for (const part of material.excerpts || []) materialIds.set(part.id, material.id);
    }
    const documents = new Map();
    for (const reference of entry.knowledge.evidence) {
      const materialId = materialIds.get(reference.originalId) ?? uniqueNames.get(reference.sourceName);
      const key = materialId ? `attachment:${materialId}` : `name:${reference.sourceName}`;
      if (!documents.has(key)) documents.set(key, { title: reference.sourceName, locations: new Map() });
      const { locations } = documents.get(key);
      if (!locations.has(reference.locator)) locations.set(reference.locator, []);
      locations.get(reference.locator).push(reference);
    }
    return [...documents].map(([key, { title, locations }]) => <section className="aln-evidence-document" key={key}>
      <h4>{title}</h4>
      {[...locations].map(([location, references]) => <div className="aln-evidence-location" key={location}>
        {location && <h5>{location}</h5>}
        {references.map((item, index) => <blockquote key={index}>
          <button type="button" className="text-button" disabled={!!busy} onClick={() => openSource(entry.id, item)}>
            <span>{item.quote}</span><ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </blockquote>)}
      </div>)}
    </section>);
  }

  function update(group, field) {
    return value => { setReview(null); setEdits(current => ({ ...current, [group]: { ...current[group], [field]: value } })); };
  }

  const guidePage = source ? 'source' : review ? 'revision' : edits ? 'draft' : 'start';
  return <dialog ref={dialog} data-tour-page={!busy && !error ? 'analysis/learning/' + guidePage : undefined} className="dialog aln-dialog" aria-labelledby="aln-title" onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <header>
      <h2 id="aln-title">整理知识与办理方法</h2>
      <span data-tour-replay-slot="" />
      <button type="button" className="icon-button" aria-label="关闭" disabled={!!busy} onClick={close}><X size={19} /></button>
    </header>
    <form onSubmit={publish}>
      <div className="dialog-content aln-content">
        <div className="aln-choose">
          <label className="field">
            <span>来源需求</span>
            <select value={recordId} disabled={!!busy} onChange={event => {
              setRecordId(event.target.value);
              editDraft(null);
              setError('');
            }}>
              {saved.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <button type="button" {...assistantPurposeProps('analysis.learn')} disabled={!recordId || !!busy} onClick={() => generate()}><Sparkles size={15} aria-hidden="true" />{draft ? '重新提炼' : '生成草稿'}</button>
          {!draft && savedDraft && <button type="button" disabled={!!busy} onClick={() => editDraft(savedDraft)}>继续已有草稿</button>}
        </div>
        <AssistantStreamFeedback stream={stream} inComposer={!!edits} />
        {busy && !stream.running && <p className="muted" role="status">{busy}…</p>}
        {error && <p className="rna-input-error" role="alert">{error}</p>}
        {edits && <>
        <fieldset className="aln-review" disabled={!!busy}>
          <AssistantProcessTrace trace={draft.replyMeta?.trace} />
          <div className="aln-fields">
            <section aria-label="知识">
              <h3><BookOpen size={16} />知识</h3>
              <TextField label="标题" value={edits.knowledge.title} onChange={update('knowledge', 'title')} maxLength={100} />
              <TextField label="可复用内容" value={edits.knowledge.body} onChange={update('knowledge', 'body')} rows={4} maxLength={3600} />
              <TextField label="适用范围" value={edits.knowledge.scope} onChange={update('knowledge', 'scope')} rows={2} maxLength={900} />
              <details className="aln-evidence" open>
                <summary>查看原文依据（{edits.knowledge.evidence.length} 条）</summary>
                {citations(draft.id, edits.knowledge.evidence)}
              </details>
            </section>
            <section aria-label="办理方法">
              <h3><Sparkles size={16} />办理方法</h3>
              <TextField label="名称" value={edits.skill.name} onChange={update('skill', 'name')} maxLength={100} />
              <TextField label="何时使用" value={edits.skill.description} onChange={update('skill', 'description')} rows={2} maxLength={500} />
              <TextField label="办理步骤与验收要求" value={edits.skill.body} onChange={update('skill', 'body')} rows={6} maxLength={5400} />
            </section>
          </div>
          <TextField label="复用关键词（用顿号分隔）" value={edits.keywords} onChange={keywords => {
            setReview(null); setEdits(current => ({ ...current, keywords }));
          }} maxLength={180} />
          <AssistantReplyActions meta={draft.replyMeta} text={[draft.knowledge.title, draft.knowledge.body, draft.knowledge.scope,
            draft.skill.name, draft.skill.description, draft.skill.body, draft.keywords.length && `复用关键词：${draft.keywords.join('、')}`,
            draft.knowledge.evidence.length && ['原文依据', ...draft.knowledge.evidence.map(item =>
              [item.sourceName, item.locator, item.quote].filter(Boolean).join(' · '))].join('\n')].filter(Boolean).join('\n\n')} />
        </fieldset>
        <div className="field"><label htmlFor="learning-instruction">修改意见或问题</label>
          <div className="message-composer">
            <FollowUpInput stream={stream} disabled={!!busy} id="learning-instruction" followUp={busy || error ? undefined : (draft.reviewTurns?.at(-1) || draft).replyMeta}
              onAccept={setInstruction} value={instruction} rows={2} onChange={event => setInstruction(event.target.value)} maxLength={6000} />
            <ComposerAction type="button" label="发送意见" stream={stream} {...assistantPurposeProps('analysis.learn.revise')} disabled={!!busy || !instruction.trim()} onClick={revise} />
          </div>
        </div>
        {(review || draft.reviewTurns?.length > 0) && <fieldset className="aln-review" disabled={!!busy}>
          {review && <AssistantProcessTrace trace={review.replyMeta?.trace} />}
          {review && <div role="status"><AssistantReplyBody text={review.answer} />{review.before && <button type="button" onClick={() => {
            setEdits(review.before); setReview(null);
          }}>撤销本次修改</button>}</div>}
          {review && <AssistantReplyActions meta={review.replyMeta} text={review.copyText || review.answer} />}
          {draft.reviewTurns?.length > 0 && <details className="aln-evidence"><summary>修改记录</summary>
            {draft.reviewTurns.map(turn => <blockquote key={turn.id}><b>{turn.instruction}</b>
              <AssistantProcessTrace trace={turn.replyMeta?.trace} /><AssistantReplyBody text={turn.answer} />
              {turn.id !== review?.id && <AssistantReplyActions meta={turn.replyMeta} text={turn.copyText || turn.answer} />}</blockquote>)}
          </details>}
        </fieldset>}
        </>}
        {published.length > 0 && <section className="aln-published" aria-label="已发布">
          <h3>已发布</h3>
          {published.map(entry => <article key={entry.id}>
            <div className="aln-publication-results">
              <section className="aln-publication-result" aria-label="已发布知识">
                <BookOpen size={16} aria-hidden="true" />
                <h4>{entry.knowledge.title}</h4>
                <small>知识 v{entry.version}</small>
                <p>{entry.knowledge.scope}</p>
              </section>
              <section className="aln-publication-result" aria-label="已发布办理方法">
                <Sparkles size={16} aria-hidden="true" />
                <h4>{entry.skill.name}</h4>
                <small>办理方法 v{entry.skill.version}</small>
              </section>
            </div>
            <small className="aln-publication-keywords">适用关键词 · {entry.keywords.join('、')}</small>
            <div className="aln-publication-actions">
              <button type="button" {...assistantPurposeProps('analysis.learn.revise')} disabled={!!busy} onClick={() => generate(entry)}><Sparkles size={15} aria-hidden="true" />基于此版修改</button>
              {canMaintainSkills && <a className="text-button" href={'#' + workspaceRoute('skill-center', { source: entry.recordId })}>关联到 Skill 中心</a>}
            </div>
            <details className="aln-evidence aln-publication-evidence"><summary>查看发布依据</summary>
              {publishedCitations(entry)}
            </details>
          </article>)}
        </section>}
        {source && <section aria-label="依据原文" className="aln-evidence" aria-live="polite">
          <h3>{source.title}</h3><small>{source.location}</small><p style={{ whiteSpace: 'pre-wrap' }}>{source.text}</p>
          {(source.file?.downloadUrl || source.file?.feedbackId) && <a download href={source.file.downloadUrl || '/api/files/' + encodeURIComponent(source.file.id)}>打开原件</a>}
        </section>}
      </div>
      <footer className="form-footer aln-footer">
        {edits && <p className="muted">发布范围为有权查看来源需求的同事。</p>}
        <button type="button" disabled={!!busy} onClick={close}>完成</button>
        {edits && <button type="submit" className="primary" disabled={!!busy}>确认发布</button>}
      </footer>
    </form>
  </dialog>;
}

export function AnalysisLearning({ thread, user, openRecord, canMaintainSkills }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const knowledge = thread?.reuse?.knowledge || [];
  const canLearn = user?.role !== 'viewer' && Object.keys(thread?.savedItems || {}).length > 0;
  if (!canLearn && !knowledge.length) return null;
  return <section className="aln-entry" aria-label="知识与办理方法">
    {knowledge.length > 0 && <details className="aln-reuse" open>
      <summary><FileText size={15} />最近回复引用的知识</summary>
      <ul>
        {knowledge.map(item => <li key={item.id}><BookOpen size={14} /><span>引用知识 v{item.version}</span>
          {item.recordId && openRecord
            ? <button type="button" className="text-button" onClick={() => openRecord(item.recordId)}>{item.title || item.sourceName}<ArrowUpRight size={13} /></button>
            : <strong>{item.title || item.sourceName}</strong>}
        </li>)}
      </ul>
    </details>}
    {canLearn && <button ref={trigger} type="button" {...assistantPurposeProps('analysis.learn')} className="aln-open" onClick={() => setOpen(true)}><Sparkles size={16} aria-hidden="true" />整理知识与办理方法</button>}
    {open && canLearn && <LearningDialog key={thread.id} thread={thread} canMaintainSkills={canMaintainSkills} onClose={() => {
      setOpen(false);
      trigger.current?.focus();
    }} />}
  </section>;
}
