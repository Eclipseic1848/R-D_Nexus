import ComposerAction from '../assistants/ComposerAction.tsx';
import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import { useEffect, useRef, useState } from 'react';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Plus, Sparkles, X } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { QuoteDraftLine, QuotePreparation as Preparation } from '../../server/sales/quote-preparation.ts';
import { amountInCents, quoteLineAmount } from '../../server/finance/money.ts';
import { api, newRequestId, shanghaiDate } from '../api/api.js';
import { formatQuoteDuration, parseQuoteDuration } from './quote-duration.ts';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import './quote-preparation.css';
import AssistantRunHistory, { RunReplyActions, type RunResult } from '../assistants/AssistantRunHistory.tsx';

type Props = {
  opportunityId?: string;
  quoteId?: string;
  open: (id: string) => void;
  refresh: (recordId: string) => Promise<boolean>;
  back: () => void;
  drafts: {
    items: Map<string, { view: Preparation; fields: DraftFields }>;
    selections: Map<string, string>;
  };
};
type Line = QuoteDraftLine & { key: string };
type Reference = { id: string; title: string };
type DraftFields = { title: string; description: string; start: string; end: string; lines: Line[] };
type Choice = 'mine' | 'latest';
type Conflict = { key: string; label: string; mine: string; latest: string };
type Detail = Preparation['requirements'][number];
type Totals = { currency: string; taxBasis: string; cents: bigint };

const blankLine = (key = newRequestId()): Line => ({
  key, itemId: '', title: '', quantity: '', unitCode: '', currency: '',
  taxBasis: '', unitPrice: '', serviceTerm: '', note: '', costIds: [],
});
const taxOptions = ['含税', '不含税'];
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const endpoint = '/quote-preparation';
const quoteFields = [
  ['title', '报价标题'], ['description', '报价说明'], ['start', '生效日期'], ['end', '有效截止日'],
] as const;
const lineFields = [
  ['itemId', '报价标的'], ['title', '明细名称'], ['quantity', '报价数量'], ['unitCode', '计量单位'],
  ['currency', '币种'], ['taxBasis', '税口径'], ['unitPrice', '报价单价'], ['serviceTerm', '服务期限'],
  ['note', '金额依据说明'], ['costIds', '费用依据'],
] as const;

function readQuote(selected: string, quoteId?: string): Promise<Preparation> {
  const query = new URLSearchParams();
  if (selected) query.set('opportunityId', selected);
  if (quoteId) query.set('quoteId', quoteId);
  return api(`${endpoint}?${query}`);
}

function RecordLink({ item }: { item: Reference }) {
  return <a className="text-button qp-link" href={`#${encodeURIComponent(`record/${item.id}`)}`} target="_blank" rel="noreferrer">
    {item.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function Evidence({ items }: { items: Reference[] }) {
  return items.length > 0 && <ul className="qp-evidence">{items.map(item => <li key={item.id}><RecordLink item={item} /></li>)}</ul>;
}

function SourceDetails({ items }: { items: Detail[] }) {
  return items.map(item => <article className="qp-source" key={item.id}>
    <div className="qp-source-title"><RecordLink item={item} />{item.revision && <span>{item.revision}</span>}</div>
    {item.description && <p>{item.description}</p>}
    <Evidence items={item.evidence} />
  </article>);
}

function Sources({ view }: { view: Preparation }) {
  return <aside className="panel content-panel qp-sources" aria-label="报价依据">
    <h2>报价依据</h2>
    {view.opportunity && <section aria-label="客户范围">
      <h3>客户范围</h3>
      <RecordLink item={view.opportunity} />
      {view.opportunity.customers.map(item => <RecordLink key={item.id} item={item} />)}
      {view.opportunity.description && <p>{view.opportunity.description}</p>}
      <SourceDetails items={view.requirements} />
    </section>}
    <section aria-label="技术方案">
      <h3>技术方案</h3>
      {view.plans.length ? <SourceDetails items={view.plans} /> : <p className="muted">尚未关联技术方案</p>}
    </section>
    <section aria-label="已确认成本">
      <h3>已确认成本</h3>
      {view.costs.length ? view.costs.map(cost => <article className="qp-source" key={cost.id}>
        <RecordLink item={cost} />
        <p className="qp-money">{money.format(cost.amount)} {cost.currency} {cost.taxBasis}</p>
        <p>{[cost.basis, cost.accountingBasis].filter(Boolean).join(' · ')}</p>
        {cost.scope && <RecordLink item={cost.scope} />}
        {cost.period && <RecordLink item={cost.period} />}
        <Evidence items={cost.evidence} />
      </article>) : <p className="muted">暂无已确认成本</p>}
    </section>
  </aside>;
}

function initialFields(view: Preparation): DraftFields {
  const { draft, opportunity } = view;
  return {
    title: draft?.title ?? (opportunity ? `${opportunity.title}报价` : ''),
    description: draft?.description ?? '', start: draft?.start || shanghaiDate(), end: draft?.end ?? '',
    lines: draft?.lines.map(({ version: _version, ...line }, index) => ({
      ...line, key: line.id ?? `existing-${index}`, taxBasis: taxOptions.includes(line.taxBasis) ? line.taxBasis : '',
      quantity: String(line.quantity), unitPrice: String(line.unitPrice), serviceTerm: formatQuoteDuration(line.serviceTerm),
      costIds: [...line.costIds].sort(),
    })) ?? [],
  };
}

function withLine(fields: DraftFields): DraftFields {
  return fields.lines.length ? fields : { ...fields, lines: [blankLine('initial-line')] };
}

function mergeDraft(base: DraftFields, mine: DraftFields, latest: DraftFields, choices: Record<string, Choice>, view: Preparation) {
  const conflicts: Conflict[] = [];
  const references = new Map([...view.pricedItems, ...view.costs].map(item => [item.id, item.title]));
  const display = (value: string | number | string[]) => {
    const items = Array.isArray(value) ? value : [value];
    return items.map(item => references.get(String(item)) ?? item).join('、') || '未填写';
  };
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const compare = <T,>(key: string, label: string, initial: T, local: T, updated: T, format: (value: T) => string) => {
    if (equal(initial, local)) return updated;
    if (equal(initial, updated) || equal(local, updated)) return local;
    conflicts.push({ key, label, mine: format(local), latest: format(updated) });
    return choices[key] === 'latest' ? updated : local;
  };
  const merged = { ...latest };
  for (const [key, label] of quoteFields) merged[key] = compare(key, label, base[key], mine[key], latest[key], display);
  const localLines = mine.lines.filter(line => !equal(line, blankLine('initial-line')));
  const lineSummary = (line?: Line) => line
    ? lineFields.map(([field, label]) => `${label} ${display(line[field])}`).join(' · ')
    : '已移除明细';
  const keys = new Set([...latest.lines, ...localLines, ...base.lines].map(line => line.key));
  merged.lines = [];
  for (const key of keys) {
    const initial = base.lines.find(line => line.key === key);
    const local = localLines.find(line => line.key === key);
    const updated = latest.lines.find(line => line.key === key);
    const name = initial?.title || updated?.title || local?.title || '报价明细';
    if (!initial || !local || !updated || initial.itemId !== local.itemId || initial.itemId !== updated.itemId) {
      const line = compare(key, name, initial, local, updated, lineSummary);
      if (line) merged.lines.push(updated ? line : { ...line, id: undefined });
      continue;
    }
    merged.lines.push({
      ...updated,
      ...Object.fromEntries(lineFields.map(([field, label]) => [field, compare(
        `${key}:${field}`, `${name} · ${label}`, initial[field], local[field], updated[field], display,
      )])),
    });
  }
  const availableCosts = new Set(view.costs.map(cost => cost.id));
  merged.lines = merged.lines.map(line => ({ ...line, costIds: line.costIds.filter(id => availableCosts.has(id)) }));
  return { fields: withLine(merged), conflicts };
}

function quoteTotals(lines: Line[]) {
  const totals = new Map<string, Totals>();
  for (const line of lines) {
    const amount = quoteLineAmount(line.quantity, line.unitPrice);
    const currency = line.currency.trim().toUpperCase(), { taxBasis } = line;
    if (amount == null || !/^[A-Z]{3}$/.test(currency) || !taxBasis) continue;
    const key = JSON.stringify([currency, taxBasis]);
    totals.set(key, { currency, taxBasis, cents: (totals.get(key)?.cents ?? 0n) + amountInCents(amount) });
  }
  return [...totals.values()];
}

export default function QuotePreparation({ opportunityId, quoteId, open, refresh, back, drafts }: Props) {
  const [selected, setSelected] = useState(() => opportunityId ?? drafts.selections.get(quoteId ?? '') ?? '');
  const stream = useAssistantStream(JSON.stringify([selected, quoteId]));
  const [view, setView] = useState<Preparation | null>(null);
  const [fields, setFields] = useState<DraftFields | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState<'suggest' | 'save' | ''>('');
  const [stale, setStale] = useState(false);
  const [savedId, setSavedId] = useState('');
  const [suggestion, setSuggestion] = useState<RunResult | null>(null);
  const [latest, setLatest] = useState<Preparation | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [notice, setNotice] = useState('');
  const [instruction, setInstruction] = useState('');
  const [dirty, setDirty] = useState(false);
  const request = useRef<{ body: string; id: string } | null>(null);
  const conflictHeading = useRef<HTMLHeadingElement>(null);
  const review = latest && view && fields
    ? mergeDraft(initialFields(view), fields, initialFields(latest), choices, latest) : null;

  useEffect(() => {
    let active = true;
    readQuote(selected, quoteId).then(next => {
      if (!active) return;
      const saved = next.opportunity && drafts.items.get(JSON.stringify([next.opportunity.id, quoteId]));
      if (saved) {
        const changed = saved.view.basisToken !== next.basisToken;
        setView(changed ? saved.view : next);
        setFields(saved.fields);
        setDirty(true);
        if (changed) { setLatest(next); setStale(true); }
      } else {
        setView(next);
        setFields(next.opportunity ? withLine(initialFields(next)) : null);
        setDirty(false);
      }
    }).catch((failure: Error) => { if (active) setLoadError(failure.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [drafts, selected, quoteId, loadAttempt]);

  const draftKey = JSON.stringify([view?.opportunity?.id, quoteId]);
  useEffect(() => {
    if (dirty && !loading && !loadError && !savedId && view?.opportunity && fields) drafts.items.set(draftKey, { view, fields });
  }, [drafts, draftKey, dirty, loading, loadError, savedId, view, fields]);

  useEffect(() => { if (latest) conflictHeading.current?.focus(); }, [latest]);

  function update(changes: Partial<DraftFields>) {
    setDirty(true);
    setFields(current => current && { ...current, ...changes });
    setError('');
  }

  function updateLine(key: string, changes: Partial<QuoteDraftLine>) {
    setDirty(true);
    setFields(current => current && { ...current, lines: current.lines.map(line => line.key === key ? { ...line, ...changes } : line) });
    setError('');
  }

  function choose(id: string) {
    drafts.selections.set(quoteId ?? '', id);
    setError('');
    setLoadError('');
    setInstruction('');
    setStale(false);
    setLatest(null);
    setChoices({});
    setNotice('');
    setLoading(true);
    setSuggestion(null);
    setSelected(id);
  }

  function resume(next: Preparation, merged: DraftFields) {
    setView(next);
    setFields(merged);
    setStale(false);
    setLatest(null);
    setNotice('已合并最新报价资料，可以继续填写和保存。');
  }

  async function reload() {
    if (!view || !fields || loading) return;
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const next = await readQuote(selected, quoteId);
      if (!next.opportunity) {
        setError('关联商机已更新。请在报价详情核对商机。');
        return;
      }
      const merged = mergeDraft(initialFields(view), fields, initialFields(next), {}, next);
      if (merged.conflicts.length) {
        setChoices({});
        setLatest(next);
      } else {
        resume(next, merged.fields);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally { setLoading(false); }
  }

  function handleFailure(failure: unknown) {
    const issue = failure as Error & { status?: number };
    setNotice('');
    setError(issue.message);
    setStale(issue.status === 409);
  }

  const basis = view?.opportunity && {
    opportunityId: view.opportunity.id, ...(quoteId && { quoteId }), basisToken: view.basisToken,
  };
  const hasRevision = Boolean(fields?.description.trim() && instruction.trim());

  async function suggest() {
    if (!basis || !fields) return;
    setBusy('suggest');
    setError('');
    try {
      const revision = hasRevision ? { current: fields.description, instruction } : undefined;
      const result: { description: string } = await stream.request(`${endpoint}/suggest`, { ...basis, revision });
      setSuggestion(result);
      update({ description: result.description });
      setInstruction('');
    } catch (failure) { if (!isAssistantStreamAbort(failure)) handleFailure(failure); }
    finally { setBusy(''); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields || !basis || loading || busy || stale) return;
    const lines: QuoteDraftLine[] = [];
    for (const [index, { key: _key, ...line }] of fields.lines.entries()) {
      const serviceTerm = parseQuoteDuration(line.serviceTerm);
      if (serviceTerm == null) {
        setError(`请核对第 ${index + 1} 条明细的服务期限，例如 6个月或1年。`);
        return;
      }
      lines.push({ ...line, serviceTerm });
    }
    const draft = { ...basis, ...fields, lines };
    const body = JSON.stringify(draft);
    if (request.current?.body !== body) request.current = { body, id: newRequestId() };
    const origin = window.location.hash;
    setBusy('save');
    setError('');
    try {
      const { record } = await api(`${endpoint}/save`, { ...draft, requestId: request.current.id });
      if (drafts.items.get(draftKey)?.fields === fields) drafts.items.delete(draftKey);
      if (drafts.selections.get(quoteId ?? '') === basis.opportunityId) drafts.selections.delete(quoteId ?? '');
      setSavedId(record.id);
      if (await refresh(record.id) && window.location.hash === origin) open(record.id);
    } catch (failure) { handleFailure(failure); }
    finally { setBusy(''); }
  }

  const totals = fields ? quoteTotals(fields.lines) : [];
  const removedIds = new Set(view?.draft?.lines.filter(line => line.id && !fields?.lines.some(item => item.id === line.id)).map(line => line.id));
  const title = quoteId ? '调整报价草稿' : '准备报价';
  const selectedId = selected || view?.opportunity?.id || '';
  const editable = view?.opportunity && fields && !loading && !loadError && !savedId;
  return <div className="quote-preparation" data-tour-ready={view && !loading ? 'quote' : undefined}>
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" />
        {quoteId ? '返回报价详情' : opportunityId ? '返回商机详情' : '返回报价'}
      </button>
      <h1>{title}</h1>
      {view?.draft && <p>{view.draft.title} · {view.draft.status}</p>}
    </div></header>
    <HistoryWorkspace>
      {!opportunityId && view && view.opportunities.length > 0 && !savedId && <section className="panel content-panel">
        <label className="field qp-opportunity"><span>关联商机</span>
          <select value={selectedId} disabled={loading || !!busy} onChange={event => choose(event.target.value)}>
            {!selectedId && <option value="">选择商机</option>}
            {view.opportunities.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
          </select>
        </label>
      </section>}
      {loading && <p role="status">正在读取报价资料…</p>}
      {!loading && !loadError && view && !view.opportunity && !view.opportunities.length && <p>请在商机页登记报价对应的商机。</p>}
      {loadError && <div><p className="error" role="alert">{loadError}</p>
        <button type="button" onClick={() => { setLoadError(''); setLoading(true); setLoadAttempt(value => value + 1); }}>重新读取报价资料</button>
      </div>}
      {error && !editable && <p className="error" role="alert">{error}</p>}
      {savedId && <section className="panel content-panel"><h2>报价草稿已保存</h2><button type="button" onClick={() => open(savedId)}>查看报价草稿</button></section>}
      {editable && view && <div className="qp-layout">
        <Sources view={view} />
        <form className="panel content-panel qp-editor" onSubmit={save}>
          {notice && <p className="form-intro" role="status">{notice}</p>}
          {review && latest && <section className="business-form-section qp-conflicts" aria-labelledby="quote-conflict-title">
            <h2 id="quote-conflict-title" ref={conflictHeading} tabIndex={-1}>核对同事的更新</h2>
            {review.conflicts.map(conflict => <fieldset key={conflict.key}>
              <legend>{conflict.label}</legend>
              {([['latest', '最新内容'], ['mine', '我的填写']] as const).map(([choice, label]) => <label key={choice}>
                <input type="radio" name={`quote-${conflict.key}`} checked={choices[conflict.key] === choice}
                  onChange={() => setChoices(current => ({ ...current, [conflict.key]: choice }))} />
                {label} · {conflict[choice]}
              </label>)}
            </fieldset>)}
            <button type="button" className="primary" disabled={review.conflicts.some(conflict => !choices[conflict.key])}
              onClick={() => resume(latest, review.fields)}>合并并继续填写</button>
          </section>}
          <fieldset className="qp-fields" disabled={!!busy || stale}>
            <legend>报价信息</legend>
            <div className="form-grid">
              <label className="field wide-field"><span>报价标题</span><input required value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
              <label className="field"><span>生效日期</span><input required type="date" value={fields.start} onChange={event => update({ start: event.target.value })} /></label>
              <label className="field"><span>有效截止日</span><input required type="date" min={fields.start} value={fields.end} onChange={event => update({ end: event.target.value })} /></label>
              <label className="field wide-field"><span>报价说明</span><textarea rows={4} maxLength={6000} value={fields.description} onChange={event => update({ description: event.target.value })} /></label>
            </div>
            {!hasRevision && <button type="button" {...assistantPurposeProps('quote.note')} onClick={suggest}><Sparkles size={16} aria-hidden="true" />{busy === 'suggest' ? '正在整理报价说明…' : '拟订报价说明'}</button>}
          </fieldset>
          {!!fields.description.trim() && <div className="field wide-field"><label htmlFor="quote-instruction">修改意见</label>
            <div className="message-composer">
              <FollowUpInput stream={stream} disabled={!!busy || stale} id="quote-instruction" followUp={!busy && !stale && !error && suggestion?.description === fields.description ? suggestion.replyMeta : undefined}
                onAccept={setInstruction} rows={2} maxLength={6000} value={instruction} placeholder="例如，只改第二段的维保范围" onChange={event => setInstruction(event.target.value)} />
              <ComposerAction type="button" stream={stream} label="按意见修改报价说明" {...assistantPurposeProps('quote.note')}
                disabled={!!busy || stale || !hasRevision} onClick={suggest} />
            </div>
          </div>}
          <AssistantStreamFeedback stream={stream} inComposer={!!fields.description.trim()} />
          {!stream.status && suggestion?.description === fields.description && <AssistantProcessTrace trace={suggestion.replyMeta?.trace} />}
          {suggestion?.description === fields.description && <RunReplyActions result={suggestion} />}
          <h2>报价明细</h2>
          {(quoteId || view.opportunity?.id) && <AssistantRunHistory capabilityId="quote.note" contextId={quoteId || view.opportunity?.id || ''} latestResult={suggestion} />}
          {fields.lines.map((line, index) => {
            const amount = quoteLineAmount(line.quantity, line.unitPrice);
            return <fieldset className="qp-line" key={line.key} disabled={!!busy || stale}>
              <legend>明细 {index + 1}</legend>
              {fields.lines.length > 1 && <button type="button" className="text-button qp-remove" onClick={() => update({ lines: fields.lines.filter(item => item.key !== line.key) })}>
                <X size={14} aria-hidden="true" />移除明细 {index + 1}
              </button>}
              <div className="form-grid">
                <label className="field"><span>报价标的</span><select required value={line.itemId} onChange={event => {
                  const itemId = event.target.value;
                  updateLine(line.key, { itemId, title: line.title || view.pricedItems.find(item => item.id === itemId)?.title || '' });
                }}>
                  <option value="">选择产品、能力或资源</option>
                  {view.pricedItems.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
                </select></label>
                <label className="field"><span>明细名称</span><input required value={line.title} onChange={event => updateLine(line.key, { title: event.target.value })} /></label>
                <label className="field"><span>报价数量</span><input required type="number" min="0" step="any" value={line.quantity} onChange={event => updateLine(line.key, { quantity: event.target.value })} /></label>
                <label className="field"><span>计量单位</span><input required value={line.unitCode} onChange={event => updateLine(line.key, { unitCode: event.target.value })} /></label>
                <label className="field"><span>报价单价</span><input required type="number" min="0" step="any" value={line.unitPrice} onChange={event => updateLine(line.key, { unitPrice: event.target.value })} /></label>
                <label className="field"><span>币种</span><input required pattern="[A-Za-z]{3}" placeholder="CNY" value={line.currency} onChange={event => updateLine(line.key, { currency: event.target.value.toUpperCase() })} /></label>
                <label className="field"><span>税口径</span><select required value={line.taxBasis} onChange={event => updateLine(line.key, { taxBasis: event.target.value })}>
                  <option value="">选择税口径</option>{taxOptions.map(item => <option key={item}>{item}</option>)}
                </select></label>
                <label className="field"><span>服务期限</span><input placeholder="例如 6个月" value={line.serviceTerm} onChange={event => updateLine(line.key, { serviceTerm: event.target.value })} /></label>
                <label className="field wide-field"><span>金额依据说明</span><textarea required rows={2} value={line.note} onChange={event => updateLine(line.key, { note: event.target.value })} /></label>
              </div>
              {view.costs.length > 0 && <fieldset className="qp-costs">
                <legend>费用依据</legend>
                {view.costs.map(cost => <label key={cost.id}><input type="checkbox" value={cost.id} checked={line.costIds.includes(cost.id)} onChange={event => updateLine(line.key, {
                  costIds: event.target.checked ? [...line.costIds, cost.id].sort() : line.costIds.filter(id => id !== cost.id),
                })} />{cost.title}</label>)}
              </fieldset>}
              {amount != null && line.currency && <p className="qp-subtotal">报价小计 <strong>{money.format(amount)} {line.currency}</strong></p>}
            </fieldset>;
          })}
          {totals.length > 0 && <section className="qp-totals" aria-label="报价合计">
            <h3>报价合计</h3>
            <dl>{totals.map(group => <div key={JSON.stringify([group.currency, group.taxBasis])}>
              <dt>{group.currency} · {group.taxBasis}</dt>
              <dd>{money.format(Number(group.cents) / 100)}</dd>
            </div>)}</dl>
          </section>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="qp-actions">
            {stale && !review && <button type="button" onClick={reload}>重新读取报价资料</button>}
            <button type="button" disabled={!!busy || stale} onClick={() => update({ lines: [...fields.lines, blankLine()] })}><Plus size={15} aria-hidden="true" />添加报价明细</button>
            {removedIds.size > 0 && <button type="button" disabled={!!busy || stale} onClick={() => update({
              lines: [...fields.lines, ...initialFields(view).lines.filter(line => removedIds.has(line.id))],
            })}>恢复已移除明细</button>}
            <button type="submit" className="primary" disabled={!!busy || stale}>{busy === 'save' ? '正在保存报价草稿…' : '确认并保存报价草稿'}</button>
          </div>
        </form>
      </div>}
    </HistoryWorkspace>
  </div>;
}
