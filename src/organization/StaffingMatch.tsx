import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, CheckCircle2, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { StaffingMatch, StaffingQuery, StaffingTask } from '../../server/organization/staffing-match.ts';
import { api, newRequestId, previousCalendarDate } from '../api/api.js';
import './staffing-match.css';

type Props = {
  initialTaskId?: string;
  plan?: string;
  back: () => void;
  open: (id: string) => void;
  refresh: () => Promise<void>;
};
type Candidate = StaffingMatch['candidates'][number] & { previewToken: string };
type Preview = Omit<StaffingMatch, 'candidates'> & { candidates: Candidate[] };
type Source = { id: string; title: string };

const statusLabels = {
  recommended: '条件匹配',
  review: '待主管核对',
  unavailable: '当前排期无法安排',
};
const hoursText = (hours: number | null) => hours == null ? '未登记人时' : `${hours} 人时`;
const assessmentLabels: Record<string, string> = { pass: '通过', fail: '未通过' };
const draftFor = (task?: StaffingTask) => ({ start: task?.start || '', end: task?.end || '', hours: task?.hours?.toString() ?? '' });

function RecordLink({ item }: { item: Source }) {
  return <a className="text-button sm-source" href={`#${encodeURIComponent(`record/${item.id}`)}`} target="_blank" rel="noreferrer">
    {item.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function CandidateCard({ item, selected, select, busy }: { item: Candidate; selected: boolean; select: () => void; busy: boolean }) {
  const { person, status, missing, assessments, allocations, unavailablePeriods, hiddenAllocations } = item;
  return <article className="sm-candidate" data-selected={selected}>
    <header>
      {status === 'unavailable' ? <strong>{person.title}</strong> : <label>
        <input aria-label={`安排 ${person.title}`} type="radio" name="staffing-person" checked={selected} disabled={busy} onChange={select} />
        <strong>{person.title}</strong>
      </label>}
      <span className={`badge ${status === 'recommended' ? 'green' : status === 'review' ? 'amber' : 'red'}`}>{statusLabels[status]}</span>
    </header>
    <RecordLink item={{ ...person, title: `${person.title}的人员档案` }} />
    {missing.length > 0 && <ul className="sm-notes">{missing.map(note => <li key={note}>{note}</li>)}</ul>}
    <div className="sm-facts">
      <section aria-label="能力依据">
        <h3>能力依据</h3>
        {assessments.length ? <ul>{assessments.map(assessment => <li key={assessment.id}>
          <strong>{assessment.skill.title}{assessment.result && ` · ${assessmentLabels[assessment.result.toLowerCase()] || assessment.result}`}</strong>
          {(assessment.effectiveFrom || assessment.effectiveTo) && <span>
            {assessment.effectiveFrom && `${assessment.effectiveFrom} 起`}{assessment.effectiveFrom && assessment.effectiveTo && ' · '}
            {assessment.effectiveTo && `${previousCalendarDate(assessment.effectiveTo)} 截止`}
          </span>}
          <RecordLink item={assessment} />
          {assessment.evidence.map(evidence => <RecordLink key={evidence.id} item={evidence} />)}
        </li>)}</ul> : <p className="muted">本次未匹配到能力评价。</p>}
      </section>
      <section aria-label="当前排期">
        <h3>当前排期</h3>
        {allocations.length + unavailablePeriods.length > 0 && <ul>
          {allocations.map(allocation => <li key={allocation.id}>
            <RecordLink item={allocation} />
            {allocation.task && <span>任务 <RecordLink item={allocation.task} /></span>}
            <span>{allocation.start} 至 {allocation.end} · {hoursText(allocation.hours)}</span>
          </li>)}
          {unavailablePeriods.map(period => <li key={period.id}>
            <RecordLink item={period} /><span>{period.start} 至 {period.end}</span>
          </li>)}
        </ul>}
        {hiddenAllocations > 0 && <p>另有 {hiddenAllocations} 项同期安排。</p>}
        {!allocations.length && !unavailablePeriods.length && !hiddenAllocations && <p className="muted">所选日期暂无已登记安排。</p>}
      </section>
    </div>
  </article>;
}

export default function StaffingMatchPage({ initialTaskId, plan, back, open, refresh }: Props) {
  const [tasks, setTasks] = useState<StaffingTask[] | null>(null);
  const [taskId, setTaskId] = useState('');
  const [draft, setDraft] = useState(draftFor());
  const [review, setReview] = useState<{ query: StaffingQuery; preview: Preview; requestId: string } | null>(null);
  const [personId, setPersonId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'match' | 'confirm' | ''>('');
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [receipt, setReceipt] = useState<{ id: string; person: string; query: StaffingQuery } | null>(null);
  const reasonInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    api('/staffing-match').then(({ tasks: available }: { tasks: StaffingTask[] }) => {
      if (!active) return;
      const task = available.find(item => item.id === initialTaskId) || (available.length === 1 ? available[0] : undefined);
      setTasks(available);
      setTaskId(task?.id || '');
      const values = draftFor(task);
      const params = new URLSearchParams(plan);
      if (task?.id === initialTaskId) for (const key of ['start', 'end', 'hours'] as const) values[key] = params.get(key) || values[key];
      setDraft(values);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [initialTaskId, plan, loadAttempt]);

  const task = tasks?.find(item => item.id === taskId);
  const candidate = review?.preview.candidates.find(item => item.person.id === personId && item.status !== 'unavailable');

  function clearReview(keepConfirmation = false) {
    setReview(null);
    if (!keepConfirmation) {
      setPersonId('');
      setReason('');
    }
    setError('');
  }

  async function match(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hours = Number(draft.hours);
    if (!taskId || !draft.start || !draft.end || draft.start > draft.end || !Number.isFinite(hours) || hours <= 0) {
      return setError('请选择任务，填写有效的起止日期和计划投入。');
    }
    const query = { taskId, start: draft.start, end: draft.end, hours };
    clearReview(true);
    setBusy('match');
    try {
      const preview: Preview = await api('/staffing-match/preview', query);
      setReview({ query, preview, requestId: newRequestId() });
    } catch (failure) {
      setError((failure as Error).message);
    } finally { setBusy(''); }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!candidate || !review) return;
    if (!reason.trim()) {
      setError('请填写确认意见。');
      reasonInput.current?.focus();
      return;
    }
    setError(''); setBusy('confirm');
    try {
      const { record } = await api('/staffing-match/confirm', {
        ...review.query, personId, reason: reason.trim(), previewToken: candidate.previewToken, requestId: review.requestId,
      });
      setReceipt({ id: record.id, person: candidate.person.title, query: review.query });
      await refresh();
    } catch (failure) {
      const issue = failure as Error & { status?: number };
      if (issue.status === 409) clearReview(true);
      setError(issue.message);
    } finally { setBusy(''); }
  }

  return <div className="staffing-match">
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} />{initialTaskId ? '返回任务详情' : '返回工作安排'}</button>
      <h1>匹配人员与排期</h1>
    </div></header>
    {!tasks && !error && <section className="panel content-panel"><p role="status">正在读取任务…</p></section>}
    {error && <div><p className="error" role="alert">{error}</p>
      {!tasks && <button type="button" onClick={() => { setError(''); setLoadAttempt(value => value + 1); }}>重新读取任务</button>}
    </div>}
    {receipt && <section className="panel content-panel sm-receipt" aria-label="已确认的工作安排">
      <h2 aria-live="polite"><CheckCircle2 size={18} aria-hidden="true" />人员安排已确认</h2>
      <p>{receipt.person} · {receipt.query.start} 至 {receipt.query.end} · {hoursText(receipt.query.hours)}</p>
      <button type="button" className="primary" onClick={() => open(receipt.id)}>查看已确认的工作安排</button>
    </section>}
    {tasks && !receipt && <section className="panel content-panel" aria-label="任务与计划">
      <h2>任务与计划</h2>
      {tasks.length ? <form noValidate onSubmit={match}>
        <fieldset className="form-grid sm-fields" disabled={!!busy}>
          <label className="field wide-field"><span>任务</span><select value={taskId} required onChange={event => {
            const next = tasks.find(item => item.id === event.target.value);
            setTaskId(event.target.value); setDraft(draftFor(next)); clearReview();
          }}>
            <option value="">选择任务</option>
            {tasks.map(item => <option key={item.id} value={item.id}>{item.title} · {item.project.title}</option>)}
          </select></label>
          {task && <div className="sm-links wide-field"><RecordLink item={task} /><RecordLink item={task.project} /></div>}
          {(['start', 'end', 'hours'] as const).map((key, index) => <label className="field" key={key}>
            <span>{['开始日期', '结束日期', '计划投入（人时）'][index]}</span>
            <input required type={key === 'hours' ? 'number' : 'date'} step={key === 'hours' ? 'any' : undefined} value={draft[key]} onChange={event => {
              setDraft({ ...draft, [key]: event.target.value }); clearReview();
            }} />
          </label>)}
        </fieldset>
        <button type="submit" className="primary" {...assistantPurposeProps('staffing-match')} disabled={!!busy || !taskId}><Sparkles size={16} aria-hidden="true" />匹配人员</button>
        {busy === 'match' && <span className="sm-busy" role="status">正在核对人员与排期…</span>}
      </form> : <p>当前没有可安排的任务。</p>}
    </section>}
    {review && !receipt && <section className="panel content-panel" aria-label="人员匹配结果">
      <h2>候选人员</h2>
      {review.preview.requiredSkills.length > 0 && <div className="sm-links">
        <strong>任务所需技能</strong>{review.preview.requiredSkills.map(item => <RecordLink key={item.id} item={item} />)}
      </div>}
      {review.preview.conditions.length > 0 && <ul className="sm-notes">{review.preview.conditions.map(condition => <li key={condition}>{condition}</li>)}</ul>}
      {review.preview.candidates.length ? <form noValidate onSubmit={confirm}>
        <div className="sm-candidates">{review.preview.candidates.map(item => <CandidateCard key={item.person.id} item={item}
          selected={candidate?.person.id === item.person.id} select={() => { setPersonId(item.person.id); setReason(''); setError(''); }} busy={!!busy} />)}</div>
        {candidate && <section className="sm-confirm" aria-label="确认人员安排">
          <h3>确认安排 {candidate.person.title}</h3>
          <p>{review.query.start} 至 {review.query.end} · {hoursText(review.query.hours)}</p>
          <label className="field"><span>确认意见</span><input ref={reasonInput} required value={reason} disabled={!!busy} onChange={event => setReason(event.target.value)} /></label>
          <button type="submit" className="primary" disabled={!!busy}>确认人员安排</button>
          {busy === 'confirm' && <span className="sm-busy" role="status">正在确认人员安排…</span>}
        </section>}
      </form> : <p>当前没有可核对的人员。</p>}
    </section>}
  </div>;
}
