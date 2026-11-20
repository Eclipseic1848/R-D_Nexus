import { ArrowLeft, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api.js';
import type { DepartmentWeeklyView, ProjectWeeklyView } from '../server/weekly-review.ts';

type SharedProps = { back: () => void; open: (id: string) => void };
type LoadResponse<T> = { data: T | null; error: string };

const categories = ['已验收产出', '里程碑偏差', '阻塞事项', '待协调事项'] as const;
const types = { planned: '周内计划', crossWeek: '跨周安排', submitted: '待确认', confirmed: '已确认', returned: '已退回' };
const hours = (value: number | null) => value === null ? '待核对' : value + ' 人时';
const queryDate = (date: string) => date ? '?date=' + encodeURIComponent(date) : '';
const periodText = (period: { start: string; end: string }) => period.start + ' 至 ' + period.end;

function useReview<T>(path: string) {
  const [result, setResult] = useState<LoadResponse<T>>({ data: null, error: '' });
  useEffect(() => {
    let current = true;
    setResult({ data: null, error: '' });
    api(path).then((data: T) => { if (current) setResult({ data, error: '' }); })
      .catch((error: Error) => { if (current) setResult({ data: null, error: error.message }); });
    return () => { current = false; };
  }, [path]);
  return result;
}

export function ProjectWeeklyReview({ projectId, back, open, refresh }: SharedProps & { projectId: string; refresh: () => Promise<void> }) {
  const root = '/weekly-review/project/' + encodeURIComponent(projectId);
  const [date, setDate] = useState('');
  const { data, error } = useReview<ProjectWeeklyView>(root + queryDate(date));
  return <section>
    <button className="back-link" type="button" onClick={back}><ArrowLeft size={14} />返回项目详情</button>
    <div className="panel content-panel">
      <label className="field"><span>工作周</span><input type="date" value={date || data?.period.start || ''}
        onChange={event => setDate(event.target.value)} /></label>
      {error ? <p role="alert" className="error">{error}</p> : data
        ? <ProjectReport key={date || data.period.start} path={root} initial={data} open={open} refresh={refresh} />
        : <p role="status">正在读取项目周报依据…</p>}
    </div>
  </section>;
}

function ProjectReport({ path, initial, open, refresh }: { path: string; initial: ProjectWeeklyView; open: SharedProps['open']; refresh: () => Promise<void> }) {
  const [view, setView] = useState(initial);
  const [description, setDescription] = useState(initial.saved?.description ?? '');
  const [operation, setOperation] = useState<'organize' | 'save' | ''>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (operation) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const action = submitter?.value === 'organize' ? 'organize' : 'save';
    setOperation(action); setError(''); setNotice('');
    try {
      const result = await api(path + '/' + action, { date: view.period.start, basisToken: view.basisToken,
        ...(action === 'save' && { description }) });
      if (action === 'organize') setDescription(result.description);
      else {
        setView(result);
        setNotice('项目周报已保存');
        await refresh();
      }
    } catch (failure) { setError((failure as Error).message); }
    finally { setOperation(''); }
  }
  return <>
    <h2>{view.project.title} · {periodText(view.period)}</h2>
    {categories.map(category => {
      const facts = view.facts.filter(item => item.category === category);
      return <section key={category}>
        <h3>{category}</h3>
        {!facts.length && <p className="muted">本周暂无相应记录。</p>}
        {facts.map((item, index) => <details key={index}>
          <summary>{item.text}</summary>
          <div className="button-row">{item.references.map(reference => <button type="button" key={reference.id}
            onClick={() => open(reference.id)}>{reference.title}</button>)}</div>
        </details>)}
      </section>;
    })}
    <form onSubmit={submit}>
      <label className="field"><span>周报正文</span><textarea value={description} rows={9} maxLength={6000}
        disabled={!!operation} onChange={event => setDescription(event.target.value)} /></label>
      <div className="button-row">
        <button type="submit" value="organize" disabled={!!operation || !view.facts.length}><Sparkles size={15} />
          {operation === 'organize' ? '正在整理…' : '整理项目周报'}</button>
        <button type="submit" value="save" disabled={!!operation || !description.trim()} className="primary">
          {operation === 'save' ? '正在保存…' : '保存项目周报'}</button>
        {view.saved && <button type="button" onClick={() => open(view.saved!.id)}>查看已保存周报</button>}
      </div>
    </form>
    {view.saved?.references.length ? <details><summary>已保存周报的依据</summary><div className="button-row">
      {view.saved.references.map(link => <button type="button" key={link.id} onClick={() => open(link.id)}>{link.title}</button>)}
    </div></details> : null}
    {notice && <p role="status">{notice}</p>}{error && <p role="alert" className="error">{error}</p>}
  </>;
}

export function DepartmentWeeklyReview({ back, open, fromAllocations }: SharedProps & { fromAllocations: boolean }) {
  const [date, setDate] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  if (organizationId) params.set('organizationId', organizationId);
  const { data, error } = useReview<DepartmentWeeklyView>('/weekly-review/department?' + params);
  return <section>
    <button className="back-link" type="button" onClick={back}><ArrowLeft size={14} />{fromAllocations ? '返回工作安排' : '返回日报与工时'}</button>
    <div className="panel content-panel">
      {error && <p role="alert" className="error">{error}</p>}
      {!data && !error && <p role="status">正在读取人员投入…</p>}
      {data && <>
        <div className="form-grid">
          <label className="field"><span>工作周</span><input type="date" value={date || data.period.start} onChange={event => setDate(event.target.value)} /></label>
          <label className="field"><span>管理组织</span><select value={data.organization.id} onChange={event => setOrganizationId(event.target.value)}>
            {data.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.title}</option>)}
          </select></label>
        </div>
        <h2>{data.organization.title} · {periodText(data.period)}</h2>
        <div className="table-wrap"><table className="record-table">
          <thead><tr><th>人员</th><th>周内计划</th><th>已提交待确认</th><th>已确认</th><th>已退回</th><th>待核对</th></tr></thead>
          <tbody>{data.people.map(person => <tr key={person.id}>
            <td>{person.title}</td><td>{hours(person.planned)}</td><td>{hours(person.submitted)}</td>
            <td>{hours(person.confirmed)}</td><td>{hours(person.returned)}</td><td>
              <details><summary>查看投入明细</summary>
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
              </details>
            </td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </div>
  </section>;
}