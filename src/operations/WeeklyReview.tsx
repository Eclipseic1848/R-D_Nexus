import ComposerAction from '../assistants/ComposerAction.tsx';
import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { DetailButton } from '../components/DetailDialog.js';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api } from '../api/api.js';
import { readDraft, writeDraft } from '../work-reports/report-draft.ts';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import './WeeklyReview.css';
import AssistantRunHistory, { RunReplyActions, type RunResult } from '../assistants/AssistantRunHistory.tsx';
import type { DepartmentWeeklyView, ProjectWeeklyView } from '../../server/operations/weekly-review.ts';
import { useConversationSkills } from '../skills/TurnSkillPicker.tsx';

type SharedProps = { back: () => void; open: (id: string) => void };
type LoadResponse<T> = { path: string; data: T | null; error: string };
type WeeklyDraft = { description: string; basisToken?: string; savedDescription?: string };

const categories = ['已验收产出', '里程碑偏差', '阻塞事项', '待协调事项'] as const;
const types = { planned: '周内计划', crossWeek: '跨周安排', submitted: '待确认', confirmed: '已确认', returned: '已退回' };
const hours = (value: number | null) => value === null ? '待核对' : value + ' 人时';
const queryDate = (date: string) => date ? '?date=' + encodeURIComponent(date) : '';
const periodText = (period: { start: string; end: string }) => period.start + ' 至 ' + period.end;

function useReview<T>(path: string) {
  const [result, setResult] = useState<LoadResponse<T>>({ path: '', data: null, error: '' });
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setResult({ path, data: null, error: '' });
    api(path).then((data: T) => { if (current) setResult({ path, data, error: '' }); })
      .catch((error: Error) => { if (current) setResult({ path, data: null, error: error.message }); });
    return () => { current = false; };
  }, [path, loadAttempt]);
  return { ...(result.path === path ? result : { data: null, error: '' }), retry: () => setLoadAttempt(attempt => attempt + 1) };
}

export function ProjectWeeklyReview({ accountId, projectId, back, open, refresh, canUseSkills = false, initialDate = '', initialRunId }: SharedProps & {
  accountId: string; projectId: string; refresh: () => Promise<void>;
  canUseSkills?: boolean; initialDate?: string; initialRunId?: string;
}) {
  const root = '/weekly-review/project/' + encodeURIComponent(projectId);
  const [date, setDate] = useState(initialDate);
  const { data, error, retry } = useReview<ProjectWeeklyView>(root + queryDate(date));
  return <section data-tour-ready={data ? 'project-week' : undefined}>
    <button className="back-link" type="button" onClick={back}><ArrowLeft size={14} />返回项目详情</button>
    <HistoryWorkspace>
      <div className="panel content-panel">
        <label className="field"><span>工作周</span><input type="date" value={date || data?.period.start || ''}
          onChange={event => setDate(event.target.value)} /></label>
        {error ? <div><p role="alert" className="error">{error}</p><button type="button" onClick={retry}>重新读取</button></div> : data
          ? <ProjectReport key={data.period.start} path={root} initial={data} open={open} refresh={refresh}
            canUseSkills={canUseSkills} initialRunId={date === initialDate ? initialRunId : undefined}
            draftKey={JSON.stringify(['project-weekly-report', accountId, projectId, data.period.start])} />
          : <p role="status">正在读取项目周报依据…</p>}
      </div>
    </HistoryWorkspace>
  </section>;
}

function ProjectReport({ path, initial, open, refresh, draftKey, canUseSkills, initialRunId }: {
  path: string; initial: ProjectWeeklyView; open: SharedProps['open']; refresh: () => Promise<void>; draftKey: string;
  canUseSkills: boolean; initialRunId?: string;
}) {
  const [view, setView] = useState(initial);
  const stream = useAssistantStream(draftKey);
  const skills = useConversationSkills('project-weekly-review', canUseSkills);
  const [draft, setDraft] = useState<WeeklyDraft | undefined>(() => {
    const stored = readDraft<WeeklyDraft | string>(draftKey);
    // 旧版只暂存正文，无法确定它依据的周报版本，需与当前内容核对。
    return typeof stored === 'string' ? { description: stored } : stored;
  });
  const description = draft?.description ?? view.saved?.description ?? '';
  const [proposal, setProposal] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<{ question: string; answer: string; result?: RunResult }[]>([]);
  const [lastResult, setLastResult] = useState<RunResult | null>(null);
  const [selection, setSelection] = useState('');
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const [operation, setOperation] = useState<'organize' | 'revise' | 'save' | 'reload' | ''>('');
  const [needsReload, setNeedsReload] = useState(false);
  const needsReview = !!draft && draft.basisToken !== view.basisToken;
  const stale = needsReload || needsReview;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (proposal !== null) previewHeading.current?.focus();
  }, [proposal]);

  function keepDraft(next: WeeklyDraft | undefined) {
    writeDraft(draftKey, next);
    setDraft(next);
  }

  function editDescription(next: string, basis = view) {
    const savedDescription = basis.saved?.description ?? '';
    keepDraft(next === savedDescription ? undefined : { description: next, basisToken: basis.basisToken, savedDescription });
    setSelection(''); setProposal(null);
    setNotice('');
  }

  async function reloadBasis() {
    setOperation('reload');
    setError('');
    setNotice('');
    try {
      const latest: ProjectWeeklyView = await api(path + queryDate(view.period.start));
      const changed: string[] = categories.filter(category => JSON.stringify(view.facts.filter(item => item.category === category))
        !== JSON.stringify(latest.facts.filter(item => item.category === category)));
      if (view.project.title !== latest.project.title) changed.unshift('项目信息');
      const savedNow = latest.saved?.description ?? '';
      if (draft && draft.savedDescription !== savedNow) changed.unshift('已保存周报');
      if (draft && (draft.savedDescription === savedNow || description === savedNow)) editDescription(description, latest);
      setView(latest);
      setProposal(null);
      setNeedsReload(false);
      setNotice(changed.length ? `已重新核对，${changed.join('、')}有更新。` : '已重新核对本周依据。');
    } catch (failure) { setError((failure as Error).message); }
    finally { setOperation(''); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (operation || stale) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const action = submitter?.value === 'organize' ? 'organize' : submitter?.value === 'revise' ? 'revise' : 'save';
    if (action !== 'save' && skills.blocked) return;
    setOperation(action); setError(''); setNotice('');
    try {
      const send = action === 'save' ? api : stream.request;
      const result = await send(path + '/' + action, { date: view.period.start, basisToken: view.basisToken,
        ...(action !== 'save' && skills.payload),
        ...(action === 'save' && { description }),
        ...(action === 'revise' && { description: proposal ?? description, question, selection: proposal === null ? selection : '',
          history: history.map(({ question, answer }) => ({ question, answer })) }) });
      if (action !== 'save') { setLastResult(result); skills.reset(); }
      if (action === 'organize') setProposal(result.description);
      else if (action === 'revise') {
        setHistory(current => [...current, { question, answer: result.answer, result }]); setQuestion('');
        if (result.description !== description || proposal !== null) setProposal(result.description);
      }
      else {
        const current = readDraft<WeeklyDraft>(draftKey);
        if (current?.description === description && current.basisToken === view.basisToken) writeDraft(draftKey);
        setDraft(undefined);
        setView(result);
        setProposal(null);
        setNotice('项目周报已保存');
        await refresh();
      }
    } catch (failure) {
      if (isAssistantStreamAbort(failure)) return;
      const issue = failure as Error & { status?: number };
      setNeedsReload(issue.status === 409);
      setError(issue.status === 409 ? '周报依据已更新，请重新核对后保存。' : issue.message);
    }
    finally { setOperation(''); }
  }
  return <>
    <h2>{view.project.title} · {periodText(view.period)}</h2>
    <AssistantRunHistory capabilityId="project-weekly-review" contextId={view.project.id + ':' + view.period.start} latestResult={lastResult} initialRunId={initialRunId} onContinue={
      operation || stale ? undefined : (description, turns, result) => {
        setLastResult(result);
        setProposal(description);
        setHistory(turns.map((turn, index) => index === turns.length - 1 && turn.answer === result.answer ? { ...turn, result } : turn));
        setSelection('');
      }
    } />
    {categories.map(category => {
      const facts = view.facts.filter(item => item.category === category);
      return <section key={category}>
        <h3>{category}</h3>
        {!facts.length && <p className="muted">本周暂无相应记录。</p>}
        {facts.map((item, index) => <DetailButton key={index} className="text-button weekly-fact" trigger={item.text}
          title={category} label="周报依据">
          <p>{item.text}</p>
          <div className="button-row">{item.references.map(reference => <button type="button" key={reference.id}
            onClick={() => open(reference.id)}>{reference.title}</button>)}</div>
        </DetailButton>)}
      </section>;
    })}
    <form onSubmit={submit}>
      {needsReview && <section className="weekly-proposal" aria-label="核对周报草稿">
        <p role="alert">请对照最新依据和已保存周报，核对下方的草稿。</p>
        {view.saved && <label className="field"><span>最新已保存周报</span>
          <textarea readOnly rows={6} value={view.saved.description} /></label>}
        <div className="button-row">
          <button type="button" onClick={() => editDescription(description)}>已核对，保留我的修改</button>
          <button type="button" onClick={() => editDescription(view.saved?.description ?? '')}>
            {view.saved ? '采用最新已保存周报' : '放弃草稿'}</button>
        </div>
      </section>}
      <label className="field"><span>周报正文</span><textarea value={description} rows={9} maxLength={6000}
        disabled={!!operation} onChange={event => needsReview
          ? keepDraft({ ...draft, description: event.target.value }) : editDescription(event.target.value)}
        onSelect={event => { const area = event.currentTarget; setSelection(area.value.slice(area.selectionStart, area.selectionEnd)); }} /></label>
      {skills.controls(!!operation)}
      <div className="button-row">
        <button type="submit" value="organize" {...assistantPurposeProps('project-weekly-review')} disabled={!!operation || stale || !view.facts.length || skills.blocked}><Sparkles size={15} />
          {operation === 'organize' ? '正在整理…' : '整理项目周报'}</button>
        <button type="submit" value="save" disabled={!!operation || stale || !description.trim()} className="primary">
          {operation === 'save' ? '正在保存…' : '保存项目周报'}</button>
        {view.saved && <button type="button" onClick={() => open(view.saved!.id)}>查看已保存周报</button>}
      </div>
      {(description.trim() || proposal) && <>
        {history.map((turn, index) => <div key={index}><strong>{turn.question}</strong>
          <AssistantProcessTrace trace={turn.result?.replyMeta?.trace} /><AssistantReplyBody text={turn.answer} />
          <RunReplyActions result={turn.result ?? { answer: turn.answer }} /></div>)}
        <div className="field"><label htmlFor="weekly-instruction">周报调整要求</label>
          {selection && !proposal && <p>选中原文：{selection}</p>}
          <div className="message-composer weekly-adjustment">
            <FollowUpInput stream={stream} id="weekly-instruction" followUp={!stale && !error && lastResult?.description === (proposal ?? description) ? lastResult.replyMeta : undefined}
              onAccept={setQuestion} rows={2} maxLength={1500} value={question} disabled={!!operation}
              onChange={event => setQuestion(event.target.value)} placeholder="例如，只修改风险段，说明延期对交付的影响" />
            <ComposerAction value="revise" label="发送调整要求" stream={stream} pending={operation === 'revise'} {...assistantPurposeProps('weekly.revise')} disabled={!!operation || stale || !question.trim() || skills.blocked} />
          </div>
        </div>
      </>}
      <AssistantStreamFeedback stream={stream} inComposer={!!(description.trim() || proposal)} />
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {needsReload && <button type="button" disabled={!!operation} onClick={reloadBasis}>
        {operation === 'reload' ? '正在核对依据…' : '重新核对依据'}
      </button>}
    </form>
    {proposal !== null && <section className="weekly-proposal" aria-labelledby="weekly-proposal-title">
      <h3 id="weekly-proposal-title" ref={previewHeading} tabIndex={-1}>整理稿预览</h3>
      {proposal === lastResult?.description && !lastResult.answer && <AssistantProcessTrace trace={lastResult.replyMeta?.trace} />}
      <AssistantReplyBody text={proposal} />
      {proposal === lastResult?.description && !lastResult.answer && <RunReplyActions result={lastResult} />}
      <div className="button-row">
        <button type="button" disabled={!!operation || stale} onClick={() => { editDescription(proposal); setProposal(null); }}>用整理稿替换正文</button>
        <button type="button" disabled={!!operation} onClick={() => setProposal(null)}>保留当前正文</button>
      </div>
    </section>}
    {view.saved?.references.length ? <details><summary>已保存周报的依据</summary><div className="button-row">
      {view.saved.references.map(link => <button type="button" key={link.id} onClick={() => open(link.id)}>{link.title}</button>)}
    </div></details> : null}
  </>;
}

type IntakePerson = DepartmentWeeklyView['people'][number];

const intakeColumns = [
  ['planned', '周内计划'],
  ['submitted', '已提交待确认'],
  ['confirmed', '已确认'],
  ['returned', '已退回'],
] as const;

function IntakeDetails({ person, open }: { person: IntakePerson; open: SharedProps['open'] }) {
  return <DetailButton title={person.title} label="投入明细" trigger="查看投入明细">
    {person.crossWeek && <p>跨周安排保留整段计划，单列在明细中。</p>}
    {!!person.incomplete && <p>{person.incomplete} 条人时待核对。</p>}
    {person.missing.map(item => <p key={item.id}>可查范围内暂无对应的已提交或已确认日报：<button type="button" className="text-button"
      onClick={() => open(item.id)}>{item.title}</button></p>)}
    {person.entries.map(entry => <p key={entry.id}>
      <button type="button" className="text-button" onClick={() => open(entry.id)}>{entry.title}</button>
      {' · ' + (entry.project?.title || '无唯一项目归属') + ' · ' + entry.work.title + ' · '
        + (entry.from === entry.to ? entry.from : entry.from + ' 至 ' + entry.to) + ' · '
        + types[entry.kind] + ' ' + hours(entry.hours)}
    </p>)}
    {!person.entries.length && <p>此周暂无可查的工作安排或日报。</p>}
  </DetailButton>;
}

export function DepartmentWeeklyReview({ back, open, fromAllocations }: SharedProps & { fromAllocations: boolean }) {
  const [date, setDate] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  if (organizationId) params.set('organizationId', organizationId);
  const { data, error, retry } = useReview<DepartmentWeeklyView>('/weekly-review/department?' + params);
  return <section data-tour-ready={data ? 'department-week' : undefined}>
    <button className="back-link" type="button" onClick={back}><ArrowLeft size={14} />{fromAllocations ? '返回工作安排' : '返回日报与工时'}</button>
    <div className="panel content-panel weekly-intake">
      {error && <div><p role="alert" className="error">{error}</p><button type="button" onClick={retry}>重新读取</button></div>}
      {!data && !error && <p role="status">正在读取人员投入…</p>}
      {data && <>
        <div className="form-grid">
          <label className="field"><span>工作周</span><input type="date" value={date || data.period.start} onChange={event => setDate(event.target.value)} /></label>
          <label className="field"><span>管理组织</span><select value={data.organization.id} onChange={event => setOrganizationId(event.target.value)}>
            {data.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.title}</option>)}
          </select></label>
        </div>
        <h2>{data.organization.title} · {periodText(data.period)}</h2>
        <div className="table-wrap weekly-intake-table"><table className="record-table">
          <thead><tr><th>人员</th>{intakeColumns.map(([key, label]) => <th key={key}>{label}</th>)}<th>待核对</th></tr></thead>
          <tbody>{data.people.map(person => <tr key={person.id}>
            <th scope="row">{person.title}</th>
            {intakeColumns.map(([key]) => <td key={key}>{hours(person[key])}</td>)}
            <td><IntakeDetails person={person} open={open} /></td>
          </tr>)}</tbody>
        </table></div>
        <ul className="weekly-intake-people" aria-label="人员投入">
          {data.people.map(person => <li key={person.id}>
            <h3>{person.title}</h3>
            <dl>{intakeColumns.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{hours(person[key])}</dd></div>)}</dl>
            <IntakeDetails person={person} open={open} />
          </li>)}
        </ul>
      </>}
    </div>
  </section>;
}
