import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { api, getApi } from '../api/api.js';
import { DetailDialog } from '../components/DetailDialog.js';
import './annual.css';

const sections = { tasks: '任务安排', reports: '工作日报', records: '业务档案', flows: '岗位流程' };
const months = Array.from({ length: 15 }, (_, i) => (i < 12 ? '2026-' : '2027-') + String(i % 12 + 1).padStart(2,'0'));
type Section = keyof typeof sections;
type Row = { id: string; name: string; title: string; owner?: string; stamp?: string; status: string; hours?: number; done?: boolean };
type Result = {
  identity: { org: string; alias: string; role: string; job: string }; items: Row[]; total: number;
  types?: { type: string; name: string }[]; page: number; pageSize: number; completed?: number;
};
type Detail = Row & {
  description?: string; project?: string; criteria?: string; end?: string; revision?: number; note?: string;
  history: { at: string; action: string; actor: string; state: string; note: string }[];
  actions: { id: string; label: string; fields: { label: string; required?: boolean }[] }[];
};
const time = new Intl.DateTimeFormat('zh-CN', { timeZone:'Asia/Shanghai', dateStyle:'medium', timeStyle:'short' });
const message = (error: unknown) => error instanceof Error ? error.message : '读取失败，请重试';

function AnnualDetail({ row, section, dismiss, refresh }: { row: Row; section: Section; dismiss: () => void; refresh: () => void }) {
  const [item, setItem] = useState<Detail>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState('');
  const [receipt, setReceipt] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    getApi('/annual?' + new URLSearchParams({ section, id:row.id }), controller.signal).then((value: Detail) => {
      setItem(value);
      setNote(value.note || '');
    }).catch((err: unknown) => { if (!controller.signal.aborted) setError(message(err)); });
    return () => controller.abort();
  }, [row.id, section]);
  const chosen = item?.actions.find(a => a.id === action) || item?.actions[0];
  const field = chosen?.fields[0];
  async function submit() {
    if (!item || !chosen || busy) return;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      const next: Detail = await api('/annual', { section, id:item.id, revision:item.revision, action:chosen.id, note });
      setReceipt(chosen.label + '已办理');
      setNote('');
      setAction('');
      setItem(next);
      refresh();
    } catch (err) { setError(message(err)); } finally { setBusy(false); }
  }
  return <DetailDialog title={row.title} label={row.name} busy={busy} onDismiss={dismiss}>
    <div className="annual-detail">
      {!item && !error && <p role="status">正在读取详情…</p>}
      {item && <>
        <div className="annual-meta"><b>{item.status}</b>{item.owner && <span>{item.owner}</span>}
          {item.project && <span>{item.project}</span>}{item.stamp && <span>{item.stamp}{item.end && ' 至 ' + item.end}</span>}
          {!!item.hours && <span>{item.hours} 小时</span>}</div>
        {item.description && <p>{item.description}</p>}
        {item.criteria && <p>验收要求　{item.criteria}</p>}
        {receipt && <strong role="status">{receipt}</strong>}
        {chosen && <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          {item.actions.length > 1 && <label>办理事项<select disabled={busy} value={chosen.id} onChange={e => setAction(e.target.value)}>
            {item.actions.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select></label>}
          {field && <label>{field.label}<textarea required={field.required} rows={3} maxLength={2000} disabled={busy}
            value={note} onChange={e => setNote(e.target.value)} /></label>}
          <button className="primary" disabled={busy}>{busy ? '正在办理…' : chosen.label}</button>
        </form>}
        {!!item.history.length && <section><h3>办理记录</h3>
          {item.history.map((event, i) => <article key={i}>
            <b>{event.action} · {event.state}</b><small>{event.actor}　{time.format(new Date(event.at))}</small>
            {event.note && <p>{event.note}</p>}
          </article>)}
        </section>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </DetailDialog>;
}

const baseFilters = { month:'', type:'', own:'', q:'', page:'1' };
export default function AnnualWorkspace() {
  const [section, setSection] = useState<Section>('tasks');
  const [filters, setFilters] = useState(baseFilters);
  const [word, setWord] = useState('');
  const [selected, setSelected] = useState<Row>();
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const flows = section === 'flows';
  const identity = result?.identity;
  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    setError('');
    getApi('/annual?' + new URLSearchParams({ section, ...filters }), controller.signal).then((data: Result) => {
      if (!controller.signal.aborted) setResult(data);
    }).catch((err: unknown) => { if (!controller.signal.aborted) setError(message(err)); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [section, filters, refresh]);
  function find(values: Partial<typeof filters>) {
    setFilters({ ...filters, page:'1', ...values });
  }
  return <section className="annual" aria-label="年度业务" data-tour-ready="annual">
    <div className="annual-heading">
      <div><CalendarDays size={19} aria-hidden="true" /><b>2026 年度及次年一季度</b><span>独立账套</span></div>
      {identity && <span>{identity.org} · {identity.alias} · {identity.job}（{identity.role}）</span>}
    </div>
    <div className="annual-nav" role="group" aria-label="年度栏目">
      {(Object.keys(sections) as Section[]).map(id => <button key={id} aria-pressed={section===id}
        onClick={() => { if (section===id) return; setSection(id); setWord(''); setFilters({ ...baseFilters }); setResult(undefined); setPending(true); }}>
        {sections[id]}</button>)}
    </div>
    <form className="annual-filters" onSubmit={e => { e.preventDefault(); find({ q:word }); }}>
      <input type="search" aria-label="查找事项" placeholder="按名称查找" value={word} maxLength={80} onChange={e => setWord(e.target.value)} />
      {!flows && <>
        <select aria-label="月份" value={filters.month} onChange={e => find({ month:e.target.value })}>
          <option value="">全部月份</option>{months.map(m => <option key={m}>{m}</option>)}
        </select>
        {section==='records' && <select aria-label="档案类型" value={filters.type} onChange={e => find({ type:e.target.value })}>
          <option value="">全部类型</option>{result?.types?.map(t => <option key={t.type} value={t.type}>{t.name}</option>)}
        </select>}
        <label><input type="checkbox" checked={!!filters.own} onChange={e => find({ own:e.target.checked ? '1' : '' })} />仅看我的</label>
      </>}
      <button className="primary"><Search size={16} aria-hidden="true" />查询</button>
    </form>
    {error ? <p role="alert">{error}　<button className="secondary" onClick={() => setRefresh(v=>v+1)}>重试</button></p>
      : pending || !result ? <p role="status">正在读取{sections[section]}…</p>
      : <>
        <div className="annual-pager">
          <span role="status">共 {result.total.toLocaleString('zh-CN')} 项{flows && ' · 已办理 ' + result.completed + ' 项'}</span>
          <button className="icon-button" aria-label="上一页" disabled={result.page<=1} onClick={()=>find({page:String(result.page-1)})}><ChevronLeft size={18} /></button>
          {result.page} / {Math.max(1, Math.ceil(result.total / result.pageSize))}
          <button className="icon-button" aria-label="下一页" disabled={result.page*result.pageSize>=result.total} onClick={()=>find({page:String(result.page+1)})}><ChevronRight size={18} /></button>
        </div>
        {!result.items.length && <p>没有符合条件的事项，请调整筛选条件。</p>}
        {result.items.map(row => <button className="annual-row" key={row.id} onClick={()=>setSelected(row)}>
          <span>{row.title}<small>{row.name}</small></span>
          <span>{row.owner}{!!row.hours && ' · ' + row.hours + ' 小时'}</span>
          <span>{row.stamp || (row.done ? '已办理' : '可办理')}</span>
          <b>{row.status}</b><ChevronRight size={16} aria-hidden="true" />
        </button>)}
      </>}
    {selected && <AnnualDetail row={selected} section={section} dismiss={()=>setSelected(undefined)} refresh={()=>setRefresh(v=>v+1)} />}
  </section>;
}
