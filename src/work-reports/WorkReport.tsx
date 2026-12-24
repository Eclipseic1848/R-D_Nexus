import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import { useEffect, useRef, useState } from 'react';
import { maximumRows, maximumText } from '../../shared/work-reports/limits.ts';
import type { ClipboardEvent, RefObject } from 'react';
import { ArrowLeft, Plus, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { WorkReportRow, WorkReportView } from '../../server/work-reports/work-report.ts';
import { api, newRequestId, shanghaiDate } from '../api/api.js';
import { readDraft, resolveWorkReportDate, writeDraft } from './report-draft.ts';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import './WorkReport.css';
import AssistantRunHistory, { RunReplyActions, type RunResult } from '../assistants/AssistantRunHistory.tsx';

type Props = {
  accountId: string;
  initialDate?: string;
  incoming?: RefObject<{ date: string; text: string } | null>;
  preferredWorkId?: string;
  initialLogId?: string;
  backLabel: string;
  back: () => void;
  open: (recordId: string) => void;
  refresh: () => Promise<void>;
};
type DraftContent = Pick<WorkReportView['draft'], 'version' | 'sourceText' | 'rows'>;
type LocalDraft = DraftContent & { base?: DraftContent | null };

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const draftContent = ({ version, sourceText, rows }: DraftContent): DraftContent => ({ version, sourceText, rows });
function mergeDraft(working: DraftContent, base: DraftContent | null, latest: WorkReportView): DraftContent {
  const originals = new Map(base?.rows.map(row => [row.id, row]));
  const local = new Map(working.rows.map(row => [row.id, row]));
  const submitted = new Set(latest.submittedRowIds);
  const rows = latest.draft.rows.flatMap(row => {
    const before = originals.get(row.id), mine = local.get(row.id);
    local.delete(row.id);
    if (!mine) return before ? [] : [row];
    if (!before) return [mine];
    return [{
      id: row.id,
      workId: mine.workId === before.workId ? row.workId : mine.workId,
      description: mine.description === before.description ? row.description : mine.description,
      hours: mine.hours === before.hours ? row.hours : mine.hours,
    }];
  });
  rows.push(...[...local.values()].filter(row => !submitted.has(row.id) && !same(originals.get(row.id), row)));
  return { version: latest.draft.version,
    sourceText: working.sourceText === base?.sourceText ? latest.draft.sourceText : working.sourceText, rows };
}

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

function WorkReportDay({ accountId, date, changeDate, preferredWorkId, initialLogId, incoming, backLabel, back, open, refresh }: Props & {
  date: string;
  changeDate: (date: string) => void;
}) {
  const [view, setView] = useState<WorkReportView | null>(null);
  const stream = useAssistantStream(date);
  const [organized, setOrganized] = useState<(Pick<RunResult, 'replyMeta'> & { rows: WorkReportRow[] }) | null>(null);
  const proposal = organized?.rows;
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [conflict, setConflict] = useState<WorkReportView | null>(null);
  const base = useRef<DraftContent | null>(null);
  const draftKey = JSON.stringify(['work-report', accountId, date]);
  const url = `/work-reports?date=${encodeURIComponent(date)}`;

  useEffect(() => {
    let active = true;
    api(url).then((loaded: WorkReportView) => {
      if (!active) return;
      const local = readDraft<LocalDraft>(draftKey);
      const { candidates } = loaded;
      const changedVersion = !!local && local.version !== loaded.draft.version;
      let draft = local ? { ...loaded.draft, ...draftContent(local) } : loaded.draft;
      base.current = changedVersion ? local?.base ?? null : draftContent(loaded.draft);
      if (incoming?.current?.date === date) {
        const { text } = incoming.current;
        incoming.current = null;
        if (draft.sourceText !== text && !draft.sourceText.endsWith('\n' + text)) {
          draft = { ...draft, sourceText: [draft.sourceText, text].filter(Boolean).join('\n') };
          writeDraft<LocalDraft>(draftKey, { ...draftContent(draft), base: base.current });
        }
      }
      setConflict(changedVersion ? loaded : null);
      const eligible = preferredWorkId && candidates.some(item => item.id === preferredWorkId);
      const prefill = eligible && !draft.rows.some(row => row.workId === preferredWorkId);
      setView({ ...loaded, draft: prefill ? { ...draft, rows: [...draft.rows, emptyRow(preferredWorkId)] } : draft });
      setDirty(!same(draft, loaded.draft));
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [url, draftKey, date, preferredWorkId, incoming, loadAttempt]);

  const draft = view?.draft;
  const candidates = view?.candidates ?? [];
  const workNames = new Map(candidates.map(item => [item.id, item.name]));
  const rows = draft?.rows ?? [];
  const overLimit = rows.length > maximumRows || (draft?.sourceText.length ?? 0) > maximumText
    || rows.some(row => row.description.length > maximumText);
  const retained = rows.filter(row => row.description.trim() || row.hours != null || row.workId !== preferredWorkId);
  const capacity = Math.max(0, maximumRows - retained.length);
  const needsSelection = (proposal?.length ?? 0) > capacity;
  const chosen = needsSelection ? proposal?.filter(row => selection.includes(row.id)) : proposal;
  const ready = rows.filter(row => row.workId && workNames.has(row.workId)
    && row.description.trim() && validHours(row.hours));
  const completed = view?.submitted ?? [];
  const firstLog = completed.find(item => item.id === initialLogId);
  const logs = firstLog ? [firstLog, ...completed.filter(item => item.id !== initialLogId)] : completed;

  function changeDraft(next: { sourceText?: string; rows?: WorkReportRow[] }) {
    if (!draft) return;
    const updated = { ...draft, ...next };
    writeDraft<LocalDraft>(draftKey, { ...draftContent(updated), base: base.current });
    setView(current => current && { ...current, draft: updated });
    setDirty(true);
    setMessage('');
  }

  function checkPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const field = event.currentTarget;
    const room = maximumText - field.value.length + field.selectionEnd - field.selectionStart;
    if (event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').length > room) {
      event.preventDefault();
      setMessage(`粘贴内容过长，本次未粘贴。最多还可输入 ${Math.max(0, room)} 字。`);
    }
  }

  function changeRow(id: string, fields: Partial<WorkReportRow>) {
    changeDraft({ rows: rows.map(row => row.id === id ? { ...row, ...fields } : row) });
    setRowErrors(previous => ({ ...previous, [id]: '' }));
  }

  async function storeDraft() {
    if (!draft || overLimit) return null;
    const local = readDraft<LocalDraft>(draftKey);
    const saved: WorkReportView = await api('/work-reports/draft', {
      date, version: draft.version, sourceText: draft.sourceText, rows: draft.rows,
    }, 'PUT');
    if (JSON.stringify(readDraft<LocalDraft>(draftKey)) === JSON.stringify(local)) writeDraft(draftKey);
    base.current = draftContent(saved.draft);
    setView(saved);
    setDirty(false);
    return saved;
  }

  async function showFailure(failure: unknown) {
    const requestError = failure as Error & { status?: number };
    if (requestError.status === 409) {
      const latest: WorkReportView | null = await api(url).catch(() => null);
      if (latest) {
        setConflict(latest);
        setOrganized(null);
        return;
      }
    }
    setError(requestError.message);
  }

  function resolveConflict(keepLocal: boolean) {
    if (!draft || !conflict) return;
    const latest = conflict.draft;
    const next = keepLocal ? mergeDraft(draft, base.current, conflict) : latest;
    const changed = !same(draftContent(next), draftContent(latest));
    base.current = draftContent(latest);
    writeDraft<LocalDraft>(draftKey, changed ? { ...draftContent(next), base: base.current } : undefined);
    setView({ ...conflict, draft: { ...latest, ...next } });
    setDirty(changed);
    setConflict(null);
    setError('');
    setRowErrors({});
  }

  async function save() {
    setBusy('save'); setError(''); setMessage('');
    try {
      await storeDraft();
      setMessage('已保存当天草稿');
    } catch (failure) { await showFailure(failure); }
    finally { setBusy(''); }
  }

  async function leaveDay(next: () => void) {
    if (busy || conflict || overLimit) return;
    if (!dirty) { next(); return; }
    const address = location.href;
    setBusy('leaving'); setError('');
    try {
      await storeDraft();
      if (location.href === address) next();
    } catch (failure) { await showFailure(failure); }
    finally { setBusy(''); }
  }

  async function organize() {
    if (!draft) return;
    setBusy('organize'); setError(''); setMessage('');
    try {
      const result: Pick<RunResult, 'replyMeta'> & { rows: WorkReportRow[] } = await stream.request('/work-reports/organize', {
        date, version: draft.version, sourceText: draft.sourceText,
        ...(preferredWorkId && workNames.has(preferredWorkId) && { preferredWorkId }),
      });
      setSelection([]);
      setOrganized(result);
      if (!result.rows.length) setMessage('工作原文暂未整理出可填写的事项');
    } catch (failure) { if (!isAssistantStreamAbort(failure)) await showFailure(failure); }
    finally { setBusy(''); }
  }

  function useProposal() {
    if (!chosen?.length || chosen.length > capacity) return;
    changeDraft({ rows: [...retained, ...chosen] });
    setOrganized(null);
  }

  async function submit() {
    const rowIds = ready.map(row => row.id);
    if (!rowIds.length) return;
    setBusy('submit'); setError(''); setMessage(''); setRowErrors({});
    try {
      const saved = await storeDraft();
      if (!saved) return;
      const result: WorkReportView = await api('/work-reports/submit', { date, version: saved.draft.version, rowIds });
      base.current = draftContent(result.draft);
      setView(result);
      const results = result.results || [];
      const failed = results.filter(item => item.error);
      setRowErrors(Object.fromEntries(failed.map(item => [item.rowId, item.error || ''])));
      const count = results.filter(item => item.recordId).length;
      if (count) setMessage(`已提交 ${count} 项日报，剩余 ${result.draft.rows.length} 项待补`);
      await refresh();
    } catch (failure) { await showFailure(failure); }
    finally { setBusy(''); }
  }

  return <>
    <header className="page-heading"><div>
      <button className="back-link" type="button" disabled={!!busy || !!conflict || overLimit} onClick={() => { void leaveDay(back); }}><ArrowLeft size={14} />{backLabel}</button>
      <h1>帮我填日报</h1>
    </div></header>
    <HistoryWorkspace>
      <section className="panel content-panel work-report-date" data-tour-page={!conflict && view && draft ? 'work-report' : undefined}>
        <div className="field">
          <label htmlFor="work-report-date">工作日期</label>
          <input id="work-report-date" type="date" value={date} disabled={!!busy || !!conflict || overLimit} onChange={event => {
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
      {conflict && draft && <section className="panel content-panel" aria-labelledby="work-report-conflict" data-tour-page="work-report/conflict">
        <h2 id="work-report-conflict">核对当天草稿更新</h2>
        <p>合并时，未改动的内容沿用已保存版本，双方都改过的内容采用我这页的填写。已提交的条目可在当天已填查看。</p>
        <div className="work-report-layout">
        {([{ title: '最新保存的草稿', content: conflict.draft }, { title: '我这页的草稿', content: draft }]).map(({ title, content }) => <div key={title}>
          <h3>{title}</h3>
          <p style={{ whiteSpace: 'pre-wrap' }}>{content.sourceText || '未填写工作原文'}</p>
          <ul>{content.rows.map(row => <li key={row.id}>{workNames.get(row.workId || '') || '待关联'} · {row.description || '待填写工作内容'} · {row.hours == null ? '待填写人时' : `${row.hours} 人时`}</li>)}</ul>
        </div>)}
        </div>
        <div className="button-row">
          <button type="button" onClick={() => resolveConflict(false)}>采用最新保存的草稿</button>
          <button type="button" className="primary" onClick={() => resolveConflict(true)}>合并并保留我的修改</button>
        </div>
      </section>}
      {!conflict && view && draft && <div className="work-report-layout">
        <section className="panel content-panel work-report-editor">
          <div className="field">
            <label htmlFor="work-report-original">工作原文</label>
            <small id="source-room" className="muted">{draft.sourceText.length} / {maximumText} 字</small>
            <textarea aria-describedby="source-room" maxLength={maximumText} onPaste={checkPaste} id="work-report-original" rows={4} value={draft.sourceText} disabled={!!busy} onChange={event => {
              setOrganized(null);
              changeDraft({ sourceText: event.target.value });
            }} />
          </div>
          <div className="button-row">
            <button type="button" {...assistantPurposeProps('work-report.organize')} disabled={!!busy || !draft.sourceText.trim() || draft.sourceText.length > maximumText} onClick={organize}><Sparkles size={15} />{busy === 'organize' ? '正在整理…' : '整理工作原文'}</button>
          </div>
          <AssistantRunHistory capabilityId="work-report.organize" contextId={date} latestResult={organized} />
          <AssistantStreamFeedback stream={stream} />
          {!stream.status && <AssistantProcessTrace trace={organized?.replyMeta?.trace} />}
          {organized && !proposal?.length && <RunReplyActions result={organized} />}
          {proposal && proposal.length > 0 && <section className="work-report-proposal" aria-label="整理结果">
            <h2>整理结果</h2>
            {needsSelection && <p role="status">{capacity
              ? `可再加入 ${capacity} 项，已选 ${selection.length} 项。请选择要填报的工作。`
              : '填报条目已满，请先移除不需要的条目。'}</p>}
            <ul>{proposal.map(row => <li key={row.id}>
              <strong>{needsSelection ? <label><input type="checkbox" checked={selection.includes(row.id)}
                disabled={!!busy || (!selection.includes(row.id) && selection.length >= capacity)}
                onChange={event => setSelection(event.target.checked ? [...selection, row.id] : selection.filter(id => id !== row.id))} />
                {row.description}</label> : row.description}</strong>
              <span>{row.workId ? workNames.get(row.workId) || '待选择归属' : '待选择归属'} · {row.hours == null ? '待填写人时' : `${row.hours} 人时`}</span>
            </li>)}</ul>
            <RunReplyActions result={organized} />
            <div className="button-row">
              <button type="button" disabled={!!busy || !chosen?.length || chosen.length > capacity} onClick={useProposal}>加入填报条目</button>
              <button type="button" disabled={!!busy} onClick={() => setOrganized(null)}>取消本次整理</button>
            </div>
          </section>}
          <div className="work-report-list-heading">
            <h2>填报条目</h2>
            <small className="muted" aria-live="polite">还可添加 {Math.max(0, maximumRows - rows.length)} 项</small>
            <button type="button" disabled={!!busy || rows.length >= maximumRows} onClick={() => changeDraft({ rows: [...rows, emptyRow()] })}><Plus size={15} />添加填报条目</button>
          </div>
          {(!candidates.length || rows.some(row => !row.workId || !workNames.has(row.workId))) && (
            <p id="work-report-work-help" className="muted">{candidates.length
              ? '请为待提交条目选择关联工作。暂未确定归属的条目可以保存为草稿。'
              : '当天没有可关联的工作。可以先保存草稿，请主管在「组织人才 → 工作安排」中安排这项工作后再提交。'}</p>
          )}
          {rows.map((row, index) => {
            const started = Boolean(row.workId || row.hours != null || row.description.trim());
            const missingHours = started && row.hours == null;
            const invalidHours = row.hours != null && !validHours(row.hours);
            const missingDescription = started && !row.description.trim();
            const hoursHint = missingHours ? '提交前请填写实际人时。' : invalidHours ? '请填写大于 0 且不超过 24 的实际人时。' : '';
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
                  aria-invalid={invalidHours || undefined} aria-describedby={hoursHint ? `work-report-hours-help-${row.id}` : undefined}
                  onChange={event => changeRow(row.id, { hours: event.target.value === '' ? null : event.target.valueAsNumber })} />
                {hoursHint && <small id={`work-report-hours-help-${row.id}`} className={invalidHours ? 'error' : undefined}
                  role={invalidHours ? 'alert' : undefined}>{hoursHint}</small>}
              </div>
            </div>
            <div className="field">
              <label htmlFor={`work-report-description-${row.id}`}>工作内容</label>
              {row.description.length >= maximumText - 100 && <small className="muted">{row.description.length} / {maximumText} 字</small>}
              <textarea maxLength={maximumText} onPaste={checkPaste} id={`work-report-description-${row.id}`} rows={2} value={row.description}
                aria-describedby={missingDescription ? `work-report-description-help-${row.id}` : undefined}
                onChange={event => changeRow(row.id, { description: event.target.value })} />
              {missingDescription && <small id={`work-report-description-help-${row.id}`}>提交前请填写工作内容。</small>}
            </div>
            {rowErrors[row.id] && <p className="error" role="alert">{rowErrors[row.id]}</p>}
            <button type="button" className="text-button" aria-label={`移除第 ${index + 1} 项`} onClick={() => changeDraft({ rows: rows.filter(item => item.id !== row.id) })}>移除此项</button>
            </fieldset>;
          })}
          {overLimit && <p className="error" role="alert">请将填报条目减至 {maximumRows} 项以内，工作原文和每项内容各限 {maximumText} 字。</p>}
          <div className="button-row work-report-actions">
            <button type="button" disabled={!!busy || overLimit || (!draft.sourceText.trim() && !rows.length && !dirty)} onClick={save}>{busy === 'save' ? '正在保存…' : '保存草稿'}</button>
            <button type="button" className="primary" disabled={!!busy || overLimit || !ready.length} onClick={submit}>{busy === 'submit' ? '正在提交…' : '提交齐备条目'}</button>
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
    </HistoryWorkspace>
  </>;
}
