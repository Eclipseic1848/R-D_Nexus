import { useEffect, useState } from 'react';
import { ArrowLeft, Plus, Sparkles } from 'lucide-react';
import type { WorkReportRow, WorkReportView } from '../server/work-report.ts';
import { api, newRequestId, shanghaiDate } from './api.js';
import { readDraft, resolveWorkReportDate, writeDraft } from './report-draft.ts';
import './WorkReport.css';

type Props = {
  accountId: string;
  initialDate?: string;
  preferredWorkId?: string;
  initialLogId?: string;
  backLabel: string;
  back: () => void;
  open: (recordId: string) => void;
  refresh: () => Promise<void>;
};
type LocalDraft = Pick<WorkReportView['draft'], 'version' | 'sourceText' | 'rows'>;

const emptyRow = (workId: string | null = null): WorkReportRow => (
  { id: newRequestId(), workId, description: '', hours: null }
);
const workType = (type: string) => ['Task', 'DeploymentActivity'].includes(type) ? '任务'
  : ['Project', 'POCProject'].includes(type) ? '项目'
    : '活动';
const validHours = (hours: number | null) => hours != null && hours > 0 && hours <= 24;

export default function WorkReportPage(props: Props) {
  const [date, setDate] = useState(() => resolveWorkReportDate(props.initialDate, history.state, props.accountId, shanghaiDate()));

  function changeDate(next: string) {
    history.replaceState({ ...history.state, workReport: { accountId: props.accountId, date: next } }, '');
    setDate(next);
  }

  return <div className="work-report">
    <WorkReportDay key={date} {...props} date={date} changeDate={changeDate} />
  </div>;
}

function WorkReportDay({ accountId, date, changeDate, preferredWorkId, initialLogId, backLabel, back, open, refresh }: Props & {
  date: string;
  changeDate: (date: string) => void;
}) {
  const [view, setView] = useState<WorkReportView | null>(null);
  const [proposal, setProposal] = useState<WorkReportRow[] | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const draftKey = JSON.stringify(['work-report', accountId, date]);

  useEffect(() => {
    let active = true;
    api(`/work-reports?date=${encodeURIComponent(date)}`).then((loaded: WorkReportView) => {
      if (!active) return;
      const local = readDraft<LocalDraft>(draftKey);
      const { candidates } = loaded;
      const draft = local ? { ...loaded.draft, ...local } : loaded.draft;
      const eligible = preferredWorkId && candidates.some(item => item.id === preferredWorkId);
      const prefill = eligible && !draft.rows.some(row => row.workId === preferredWorkId);
      setView({ ...loaded, draft: prefill ? { ...draft, rows: [...draft.rows, emptyRow(preferredWorkId)] } : draft });
      setDirty(!!local && JSON.stringify(draft) !== JSON.stringify(loaded.draft));
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [date, draftKey, preferredWorkId, loadAttempt]);

  const draft = view?.draft;
  const candidates = view?.candidates ?? [];
  const workNames = new Map(candidates.map(item => [item.id, item.name]));
  const rows = draft?.rows ?? [];
  const ready = rows.filter(row => row.workId && workNames.has(row.workId)
    && row.description.trim() && validHours(row.hours));
  const completed = view?.submitted ?? [];
  const firstLog = completed.find(item => item.id === initialLogId);
  const logs = firstLog ? [firstLog, ...completed.filter(item => item.id !== initialLogId)] : completed;

  function changeDraft(next: { sourceText?: string; rows?: WorkReportRow[] }) {
    if (!draft) return;
    const updated = { ...draft, ...next };
    const { version, sourceText, rows } = updated;
    writeDraft<LocalDraft>(draftKey, { version, sourceText, rows });
    setView(current => current && { ...current, draft: updated });
    setDirty(true);
    setMessage('');
  }

  function changeRow(id: string, fields: Partial<WorkReportRow>) {
    changeDraft({ rows: rows.map(row => row.id === id ? { ...row, ...fields } : row) });
    setRowErrors(previous => ({ ...previous, [id]: '' }));
  }

  async function storeDraft() {
    if (!draft) return null;
    const local = readDraft<LocalDraft>(draftKey);
    const saved: WorkReportView = await api('/work-reports/draft', {
      date, version: draft.version, sourceText: draft.sourceText, rows: draft.rows,
    }, 'PUT');
    if (JSON.stringify(readDraft<LocalDraft>(draftKey)) === JSON.stringify(local)) writeDraft(draftKey);
    setView(saved);
    setDirty(false);
    return saved;
  }

  async function save() {
    setBusy('save'); setError(''); setMessage('');
    try {
      await storeDraft();
      setMessage('已保存当天草稿');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  async function leaveDay(next: () => void) {
    if (busy) return;
    if (!dirty) { next(); return; }
    const address = location.href;
    setBusy('leaving'); setError('');
    try {
      await storeDraft();
      if (location.href === address) next();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  async function organize() {
    if (!draft) return;
    setBusy('organize'); setError(''); setMessage('');
    try {
      const organized: { rows: WorkReportRow[] } = await api('/work-reports/organize', {
        date, version: draft.version, sourceText: draft.sourceText,
        ...(preferredWorkId && workNames.has(preferredWorkId) && { preferredWorkId }),
      });
      if (!organized.rows.length) setMessage('工作原文暂未整理出可填写的事项');
      setProposal(organized.rows.length ? organized.rows : null);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  function useProposal() {
    if (!proposal) return;
    const remaining = rows.filter(row => row.description.trim() || row.hours != null || row.workId !== preferredWorkId);
    changeDraft({ rows: [...remaining, ...proposal] });
    setProposal(null);
  }

  async function submit() {
    const rowIds = ready.map(row => row.id);
    if (!rowIds.length) return;
    setBusy('submit'); setError(''); setMessage(''); setRowErrors({});
    try {
      const saved = await storeDraft();
      if (!saved) return;
      const result: WorkReportView = await api('/work-reports/submit', { date, version: saved.draft.version, rowIds });
      setView(result);
      const results = result.results || [];
      const failed = results.filter(item => item.error);
      setRowErrors(Object.fromEntries(failed.map(item => [item.rowId, item.error || ''])));
      const count = results.filter(item => item.recordId).length;
      if (count) setMessage(`已提交 ${count} 项日报，剩余 ${result.draft.rows.length} 项待补`);
      await refresh();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  return <>
    <header className="page-heading"><div>
      <button className="back-link" type="button" disabled={!!busy} onClick={() => { void leaveDay(back); }}><ArrowLeft size={14} />{backLabel}</button>
      <h1>帮我填日报</h1>
    </div></header>
    <section className="panel content-panel work-report-date">
      <div className="field">
        <label htmlFor="work-report-date">工作日期</label>
        <input id="work-report-date" type="date" value={date} disabled={!!busy} onChange={event => {
          const next = event.target.value;
          if (next && next !== date) void leaveDay(() => changeDate(next));
        }} />
      </div>
      {view && <p>填报人 <strong>{view.person.name}</strong></p>}
    </section>
    {error && <div><p className="error" role="alert">{error}</p>
      {!view && <button type="button" onClick={() => { setError(''); setLoadAttempt(attempt => attempt + 1); }}>重新读取</button>}
    </div>}
    {message && <p className="work-report-message" role="status">{message}</p>}
    {!view && !error && <p role="status">正在读取当天日报…</p>}
    {view && draft && <div className="work-report-layout">
      <section className="panel content-panel work-report-editor">
        <div className="field">
          <label htmlFor="work-report-original">工作原文</label>
          <textarea id="work-report-original" rows={4} value={draft.sourceText} disabled={!!busy} onChange={event => {
            setProposal(null);
            changeDraft({ sourceText: event.target.value });
          }} />
        </div>
        <div className="button-row">
          <button type="button" disabled={!!busy || !draft.sourceText.trim()} onClick={organize}><Sparkles size={15} />{busy === 'organize' ? '正在整理…' : '整理工作原文'}</button>
        </div>
        {proposal && <section className="work-report-proposal" aria-label="整理结果">
          <h2>整理结果</h2>
          <ul>{proposal.map(row => <li key={row.id}>
            <strong>{row.description}</strong>
            <span>{row.workId ? workNames.get(row.workId) || '待选择归属' : '待选择归属'} · {row.hours == null ? '待填写人时' : `${row.hours} 人时`}</span>
          </li>)}</ul>
          <div className="button-row">
            <button type="button" disabled={!!busy} onClick={useProposal}>加入填报条目</button>
            <button type="button" disabled={!!busy} onClick={() => setProposal(null)}>取消本次整理</button>
          </div>
        </section>}
        <div className="work-report-list-heading">
          <h2>填报条目</h2>
          <button type="button" disabled={!!busy} onClick={() => changeDraft({ rows: [...rows, emptyRow()] })}><Plus size={15} />添加填报条目</button>
        </div>
        {(!candidates.length || rows.some(row => !row.workId || !workNames.has(row.workId))) && (
          <p id="work-report-work-help" className="muted">{candidates.length
            ? '请为待提交条目选择关联工作。暂未确定归属的条目可以保存为草稿。'
            : '当天没有可关联的工作。可以先保存草稿，请主管在「组织与人才 → 工作安排」中安排这项工作后再提交。'}</p>
        )}
        {rows.map((row, index) => {
          const hoursError = row.hours != null && !validHours(row.hours);
          const rowError = hoursError ? '请填写大于 0 且不超过 24 的实际人时。' : rowErrors[row.id];
          return <fieldset className="work-report-row" key={row.id} disabled={!!busy}>
          <legend>第 {index + 1} 项</legend>
          <div className="work-report-row-fields">
            <div className="field">
              <label htmlFor={`work-report-work-${row.id}`}>关联工作</label>
              <select id={`work-report-work-${row.id}`} value={row.workId || ''}
                aria-describedby={!row.workId || !workNames.has(row.workId) ? 'work-report-work-help' : undefined}
                onChange={event => changeRow(row.id, { workId: event.target.value || null })}>
                <option value="">暂未确定</option>
                {row.workId && !workNames.has(row.workId) && <option value={row.workId} disabled>请重新选择关联工作</option>}
                {candidates.map(item => <option key={item.id} value={item.id}>{item.name} · {workType(item.type)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`work-report-hours-${row.id}`}>实际人时</label>
              <input id={`work-report-hours-${row.id}`} type="number" max="24" step="any" value={row.hours ?? ''}
                aria-invalid={hoursError || undefined} aria-describedby={hoursError ? `work-report-error-${row.id}` : undefined}
                onChange={event => changeRow(row.id, { hours: event.target.value === '' ? null : event.target.valueAsNumber })} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`work-report-description-${row.id}`}>工作内容</label>
            <textarea id={`work-report-description-${row.id}`} rows={2} value={row.description} onChange={event => changeRow(row.id, { description: event.target.value })} />
          </div>
          {rowError && <p id={`work-report-error-${row.id}`} className="error" role="alert">{rowError}</p>}
          <button type="button" className="text-button" aria-label={`移除第 ${index + 1} 项`} onClick={() => changeDraft({ rows: rows.filter(item => item.id !== row.id) })}>移除此项</button>
          </fieldset>;
        })}
        <div className="button-row work-report-actions">
          <button type="button" disabled={!!busy || (!draft.sourceText.trim() && !rows.length && !dirty)} onClick={save}>{busy === 'save' ? '正在保存…' : '保存草稿'}</button>
          <button type="button" className="primary" disabled={!!busy || !ready.length} onClick={submit}>{busy === 'submit' ? '正在提交…' : '提交齐备条目'}</button>
        </div>
      </section>
      <section className="panel content-panel work-report-submitted">
        <h2>当天已填</h2>
        {logs.length === 0 ? <p className="muted">当天暂无已填日报</p> : <ul>
          {logs.map(item => <li key={item.id}>
            <div><strong>{workNames.get(item.workId || '') || item.name}</strong><span className="badge">{item.status}</span></div>
            <p>{item.description}</p>
            <div><span>{item.hours} 人时</span><button className="text-button" type="button" onClick={() => open(item.id)}>{item.status === '已退回' ? '打开原日报修改' : '查看原日报'}</button></div>
          </li>)}
        </ul>}
      </section>
    </div>}
  </>;
}
