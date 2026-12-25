import ComposerAction from '../assistants/ComposerAction.tsx';
import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import { useEffect, useRef, useState } from 'react';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { ApplicationFollowUpInput, ApplicationPreparation as Preparation } from '../../server/applications/application-preparation.ts';
import { api, newRequestId } from '../api/api.js';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import './application-preparation.css';
import AssistantRunHistory, { RunReplyActions, type RunResult } from '../assistants/AssistantRunHistory.tsx';

type Props = { caseId: string; open: (id: string) => void; refresh: () => Promise<void> };
type View = Preparation & { basisToken: string };
type Reference = { id: string; title: string };

function Source({ record }: { record: Reference }) {
  return <a className="text-button ap-source" href={`#${encodeURIComponent(`record/${record.id}`)}`} target="_blank" rel="noreferrer">
    {record.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

export default function ApplicationPreparation({ caseId, open, refresh }: Props) {
  const path = `/records/${encodeURIComponent(caseId)}/application-preparation`;
  const stream = useAssistantStream(caseId);
  const [view, setView] = useState<View | null>(null);
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [ruleId, setRuleId] = useState('');
  const [roundId, setRoundId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [instruction, setInstruction] = useState('');
  const [dueOn, setDueOn] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState<(Error & { status?: number }) | null>(null);
  const [busy, setBusy] = useState<'suggest' | 'save' | ''>('');
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [receipt, setReceipt] = useState('');
  const [suggestion, setSuggestion] = useState<RunResult | null>(null);
  const request = useRef<{ body: string; id: string } | null>(null);

  useEffect(() => {
    let active = true;
    api(path).then((next: View) => {
      if (!active) return;
      setView(next);
      setSelections(previous => Object.fromEntries(Object.entries(previous).filter(([id, material]) =>
        next.requirements.some(item => item.id === id) && next.materials.some(item => item.id === material))));
      setRuleId(previous => next.requirements.some(item => item.id === previous) ? previous : '');
      setRoundId(previous => next.rounds.some(item => item.id === previous) ? previous : '');
    }).catch((failure: Error & { status?: number }) => { if (active) setReadError(failure); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [path, revision]);

  const selected = Object.entries(selections).filter(([, item]) => item).map(([ruleId, materialId]) => ({ ruleId, materialId }));
  const round = view?.rounds.find(item => item.id === roundId);
  const internalDate = dueOn ?? (round?.internalDueOn || view?.application.internalDueOn || '');
  const basis = {
    basisToken: view?.basisToken,
    selections: selected,
    ...(ruleId && { ruleId }),
    ...(roundId && { roundId }),
  };

  function handleFailure(failure: unknown) {
    const issue = failure as Error & { status?: number };
    setError(issue.message);
    if (issue.status === 409) reload();
  }

  function reload() {
    setReadError(null);
    setRefreshing(true);
    setRevision(previous => previous + 1);
  }

  const hasRevision = Boolean(instruction.trim());

  async function suggest() {
    setBusy('suggest');
    setError('');
    try {
      const revision = hasRevision && { title, description, instruction: instruction.trim() };
      const result: { title: string; description: string } = await stream.request(`${path}/suggest`, { ...basis, ...(revision && { revision }) });
      setSuggestion(result);
      setTitle(result.title);
      setDescription(result.description);
      setInstruction('');
    } catch (failure) { if (!isAssistantStreamAbort(failure)) handleFailure(failure); }
    finally { setBusy(''); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view || busy || refreshing) return;
    if (!title.trim() || !description.trim()) {
      setError('请填写待办标题和办理说明。');
      return;
    }
    const draft = { ...basis, basisToken: view.basisToken, title: title.trim(), description: description.trim(), ...(internalDate && { dueOn: internalDate }) };
    const body = JSON.stringify(draft);
    if (request.current?.body !== body) request.current = { body, id: newRequestId() };
    const input: ApplicationFollowUpInput = { ...draft, requestId: request.current.id };
    setError('');
    setBusy('save');
    try {
      const result = await api(`${path}/follow-up`, input);
      setReceipt(result.record.id);
      await refresh();
    } catch (failure) { handleFailure(failure); }
    finally { setBusy(''); }
  }

  return <div className="application-preparation">
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={() => open(caseId)}><ArrowLeft size={15} aria-hidden="true" />返回申报详情</button>
      <h1>核对申报材料</h1>
      {view && <p>{view.application.title} · {view.application.status}</p>}
    </div>{view && <a className="text-button ap-source" {...assistantPurposeProps('application.progress')} href={`#${encodeURIComponent(`assistant/application-deadlines/${caseId}`)}`}
      target="_blank" rel="noreferrer" aria-label="问申报进度与材料（在新标签打开）"><Sparkles size={15} aria-hidden="true" />问申报进度与材料<ArrowUpRight size={13} aria-hidden="true" /></a>}</header>
    <HistoryWorkspace>
      {!view && !readError && <p role="status">正在读取申报材料…</p>}
      {readError && <div>
        <p className="error" role="alert">{readError.message}</p>
        {(readError.status == null || readError.status >= 500) && <button type="button" onClick={reload}>重新读取申报材料</button>}
      </div>}
      {error && (!view?.canSave || receipt) && <p className="error" role="alert">{error}</p>}
      {view && <>
        <section className="panel content-panel" aria-label="申报事项">
          <h2>申报事项</h2>
          <dl className="ap-facts">
            {view.subject && <div><dt>申报成果</dt><dd><Source record={view.subject} /></dd></div>}
            {view.office && <div><dt>受理机构</dt><dd><Source record={view.office} /></dd></div>}
            {view.application.kind && <div><dt>申报类别</dt><dd>{view.application.kind}</dd></div>}
            {view.application.procedure && <div><dt>办理程序</dt><dd>{view.application.procedure}</dd></div>}
            {view.application.jurisdiction && <div><dt>适用地区或法域</dt><dd>{view.application.jurisdiction}</dd></div>}
            {view.application.internalDueOn && <div><dt>内部办理期限</dt><dd>{view.application.internalDueOn}</dd></div>}
            {view.programDeadline && <div><dt>申报计划截止日</dt><dd>{view.programDeadline}</dd></div>}
            {view.projects.length > 0 && <div><dt>关联项目</dt><dd>{view.projects.map(project => <Source key={project.id} record={project} />)}</dd></div>}
          </dl>
          {view.conditions.length > 0 && <div className="ap-conditions"><h3>待核对事项</h3><ul>{view.conditions.map(condition => <li key={condition}>{condition}</li>)}</ul></div>}
        </section>
        <section className="panel content-panel" aria-label="申报要求与材料">
          <h2>申报要求与材料</h2>
          {view.requirements.length === 0 && <><p>请在申报详情关联适用申报要求。</p>
            {view.materials.map(material => <div key={material.id} className="ap-material">
              <Source record={material} />{material.document && <Source record={material.document} />}
              {material.evidence.map(item => <Source key={item.id} record={item} />)}
            </div>)}
          </>}
          {view.requirements.map(rule => {
            const linked = view.materials.filter(material => rule.materialIds.includes(material.id));
            const others = view.materials.filter(material => !rule.materialIds.includes(material.id));
            const chosen = view.materials.find(material => material.id === selections[rule.id]);
            return <article key={rule.id} className="ap-requirement">
              <h3><Source record={rule} />{rule.revision && <span className="muted">{rule.revision}</span>}</h3>
              {rule.description && <p className="ap-description">{rule.description}</p>}
              {rule.evidence.map(item => <Source key={item.id} record={item} />)}
              {view.materials.length > 0 && <label className="field ap-material-choice">
                <span>选用材料</span>
                <select aria-label={`为${rule.title}选择材料`} value={selections[rule.id] ?? ''}
                  disabled={!!busy || refreshing || !view.canSave} onChange={event => setSelections(previous => ({ ...previous, [rule.id]: event.target.value }))}>
                  <option value="">请选择材料</option>
                  {linked.length > 0 && <optgroup label="已关联本项要求">{linked.map(material => <option key={material.id} value={material.id}>{material.title}{material.revision && ` · ${material.revision}`}</option>)}</optgroup>}
                  {others.length > 0 && <optgroup label="其他申报材料">{others.map(material => <option key={material.id} value={material.id}>{material.title}{material.revision && ` · ${material.revision}`}</option>)}</optgroup>}
                </select>
              </label>}
              {linked.length === 0 && !chosen && <p className="muted">待补本项材料</p>}
              {chosen ? <div className="ap-material"><Source record={chosen} />{chosen.document && <Source record={chosen.document} />}
                {chosen.evidence.map(item => <Source key={item.id} record={item} />)}</div>
                : linked.map(material => <div key={material.id} className="ap-material">
                  <Source record={material} />{material.document && <Source record={material.document} />}
                  {material.evidence.map(item => <Source key={item.id} record={item} />)}
                </div>)}
            </article>;
          })}
        </section>
        {view.roles.length > 0 && <section className="panel content-panel" aria-label="申报角色依据">
          <h2>申报角色依据</h2>
          {view.roles.map(role => <div key={role.id} className="ap-material">
            <Source record={role} />{role.role && <Source record={role.role} />}{role.person && <Source record={role.person} />}
            {role.evidence.map(item => <Source key={item.id} record={item} />)}
          </div>)}
        </section>}
        {view.rounds.length > 0 && <section className="panel content-panel" aria-label="审查与补正">
          <h2>审查与补正</h2>
          {view.rounds.map(item => <article key={item.id} className="ap-requirement">
            <h3><Source record={item} /><span className="badge">{item.status}</span></h3>
            {item.notice && <Source record={item.notice} />}
            <dl className="ap-facts">
              {item.noticeKind && <div><dt>通知类型</dt><dd>{item.noticeKind}</dd></div>}
              {item.receivedOn && <div><dt>收到日期</dt><dd>{item.receivedOn}</dd></div>}
              {item.replyDueOn && <div><dt>正式答复截止日</dt><dd>{item.replyDueOn}</dd></div>}
              {item.internalDueOn && <div><dt>内部提醒日期</dt><dd>{item.internalDueOn}</dd></div>}
            </dl>
          </article>)}
        </section>}
        {receipt && <section className="panel content-panel">
          <h2 role="status">申报待办已保存</h2>
          <button type="button" className="primary" onClick={() => open(receipt)}>查看待办</button>
        </section>}
        {view.canSave && !receipt && <section className="panel content-panel" aria-label="申报待办">
          <h2>申报待办</h2>
          <AssistantRunHistory capabilityId="application.note" contextId={caseId} latestResult={suggestion} />
          <form noValidate onSubmit={save}>
            <fieldset className="form-grid ap-fields" disabled={!!busy}>
              {view.requirements.length > 0 && <label className="field"><span>关联申报要求</span>
                <select aria-label="关联申报要求" value={ruleId} onChange={event => setRuleId(event.target.value)}>
                  <option value="">选择申报要求</option>
                  {view.requirements.map(rule => <option key={rule.id} value={rule.id}>{rule.title}</option>)}
                </select>
              </label>}
              {view.rounds.length > 0 && <label className="field"><span>关联审查轮次</span>
                <select aria-label="关联审查轮次" value={roundId} onChange={event => { setRoundId(event.target.value); setDueOn(null); }}>
                  <option value="">选择审查轮次</option>
                  {view.rounds.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
              </label>}
              <label className="field"><span>待办标题</span><input required maxLength={240} value={title} onChange={event => setTitle(event.target.value)} /></label>
              <label className="field"><span>内部期限</span><input type="date" value={internalDate} onChange={event => setDueOn(event.target.value)} /></label>
              <label className="field wide-field"><span>办理说明</span><textarea required maxLength={6000} value={description} onChange={event => setDescription(event.target.value)} /></label>
            </fieldset>
            {!!(title || description || instruction) && <div className="field wide-field"><label htmlFor="application-instruction">修改意见</label>
              <div className="message-composer">
                <FollowUpInput stream={stream} disabled={!!busy} id="application-instruction" followUp={!busy && !refreshing && !error && suggestion?.title === title && suggestion.description === description ? suggestion.replyMeta : undefined}
                  onAccept={setInstruction} rows={2} maxLength={6000} value={instruction} placeholder="例如，只调整办理说明，写清本次要补交的材料"
                  onChange={event => setInstruction(event.target.value)} />
                <ComposerAction type="button" stream={stream} label="按意见修改待办" {...assistantPurposeProps('application.note')}
                  disabled={!!busy || refreshing || !hasRevision} onClick={suggest} />
              </div>
            </div>}
            {error && <p className="error" role="alert">{error}</p>}
            <AssistantStreamFeedback stream={stream} inComposer={!!(title || description || instruction)} />
            {!stream.status && suggestion?.title === title && suggestion.description === description && <AssistantProcessTrace trace={suggestion.replyMeta?.trace} />}
            {suggestion?.title === title && suggestion.description === description && <RunReplyActions result={suggestion} />}
            <div className="ap-actions">
              {!hasRevision && <button type="button" {...assistantPurposeProps('application.note')} disabled={!!busy || refreshing} onClick={suggest}><Sparkles size={15} aria-hidden="true" />{busy === 'suggest' ? '正在整理待办…' : '拟订待办'}</button>}
              <button type="submit" className="primary" disabled={!!busy || refreshing}>{busy === 'save' ? '正在保存待办…' : '保存申报待办'}</button>
            </div>
          </form>
        </section>}
      </>}
    </HistoryWorkspace>
  </div>;
}
