import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Plus, X } from 'lucide-react';
import type {
  ProcurementDraftInput, ProcurementEvidence, ProcurementLineInput, ProcurementOptions,
} from '../server/procurement-preparation.ts';
import { api, newRequestId, previousCalendarDate } from './api.js';
import './procurement-preparation.css';

type Props = {
  orderId?: string;
  back: () => void;
  open: (id: string) => void;
  refresh: () => Promise<void>;
};
type Reference = { id: string; title: string };
type Line = {
  key: string; id?: string; itemId: string; title: string; quantity: string;
  unitCode: string; currency: string; unitPrice: string; priceId: string; note: string;
};
type Options = ProcurementOptions & { draftToken?: string };
type Evidence = ProcurementEvidence & { basisToken: string };
type Source = { evidence?: Evidence; error?: string };
type Price = ProcurementEvidence['prices'][number];

const blankLine = (): Line => ({
  key: newRequestId(), itemId: '', title: '', quantity: '', unitCode: '',
  currency: '', unitPrice: '', priceId: '', note: '',
});
const quantityText = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 15 });
const numberText = (value: number | null | undefined) => value == null ? '' : quantityText.format(value);
const moneyText = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function RecordLink({ item }: { item: Reference }) {
  return <a className="text-button pp-link" href={`#${encodeURIComponent(`record/${item.id}`)}`} target="_blank" rel="noreferrer">
    {item.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function Sources({ evidence, priceId, choose }: { evidence: Evidence; priceId: string; choose: (price: Price) => void }) {
  const { item, inventory, prices, conditions } = evidence;
  return <div className="pp-basis">
    <section aria-label="规格资料">
      <h4>规格资料</h4>
      <RecordLink item={item} />
      {(item.model || item.revision) && <p>{[item.model, item.revision].filter(Boolean).join(' · ')}</p>}
      {item.description && <p className="pp-description">{item.description}</p>}
      {item.evidence.map(doc => <RecordLink key={doc.id} item={doc} />)}
    </section>
    {inventory.length > 0 && <section aria-label="库存记录">
      <h4>库存记录</h4>
      <ul>{inventory.map(row => <li key={row.id}>
        <RecordLink item={row} />
        <span>{[row.basis, [numberText(row.quantity), row.unitCode].filter(Boolean).join(' '), row.date].filter(Boolean).join(' · ')}</span>
        {row.location && <RecordLink item={row.location} />}
        {row.lot && <RecordLink item={row.lot} />}
        {row.evidence.map(doc => <RecordLink key={doc.id} item={doc} />)}
      </li>)}</ul>
    </section>}
    {prices.length > 0 && <section aria-label="供应询价">
      <h4>供应询价</h4>
      <ul>{prices.map(price => <li key={price.id}>
        <RecordLink item={price} />
        <span>{[[numberText(price.unitPrice), price.currency].filter(Boolean).join(' '),
          price.unitCode && `每${price.unitCode}`, price.taxBasis, price.revision, price.scopeKey].filter(Boolean).join(' · ')}</span>
        {(price.start || price.end) && <span>{[price.start, price.end && previousCalendarDate(price.end)].filter(Boolean).join(' 至 ')}</span>}
        {price.supplier && <RecordLink item={price.supplier} />}
        {price.evidence.map(doc => <RecordLink key={doc.id} item={doc} />)}
        {price.id === priceId ? <span className={`badge ${price.usable ? 'green' : 'amber'}`}>{price.usable ? '已采用' : '所选询价已失效'}</span> : price.usable
          ? <button className="text-button" type="button" onClick={() => choose(price)}>采用此询价</button>
          : <span className="muted">当前不可采用</span>}
        {price.id === priceId && !price.evidence.length && <span>补充询价原件</span>}
      </li>)}</ul>
    </section>}
    {conditions.length > 0 && <div className="pp-conditions">
      <h4>待补资料</h4>
      <ul>{conditions.map(condition => <li key={condition}>{condition}</li>)}</ul>
    </div>}
  </div>;
}

export default function ProcurementPreparation({ orderId, back, open, refresh }: Props) {
  const [options, setOptions] = useState<Options | null>(null);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [projectId, setProjectId] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [sources, setSources] = useState<Record<string, Source>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState('');
  const request = useRef<{ body: string; id: string } | null>(null);
  const itemIds = JSON.stringify([...new Set(lines.map(line => line.itemId).filter(Boolean))].sort());

  useEffect(() => {
    let active = true;
    const endpoint = orderId ? `/procurement-preparation?orderId=${encodeURIComponent(orderId)}` : '/procurement-preparation';
    api(endpoint).then((available: Options) => {
      if (!active) return;
      setOptions(available);
      const { draft } = available;
      setTitle(draft?.title ?? '');
      setPurpose(draft?.purpose ?? '');
      setProjectId(draft?.projectId ?? '');
      setLines(draft?.lines.length ? draft.lines.map(line => ({
        ...blankLine(), ...line, quantity: line.quantity?.toString() ?? '', unitPrice: line.unitPrice?.toString() ?? '',
      })) : [blankLine()]);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [orderId]);

  const [sourceRevision, setSourceRevision] = useState(0);
  useEffect(() => {
    let active = true;
    for (const itemId of JSON.parse(itemIds) as string[]) {
      const params = new URLSearchParams({ itemId });
      if (orderId) params.set('orderId', orderId);
      api(`/procurement-preparation/item?${params}`).then((evidence: Evidence) => {
        if (active) setSources(current => ({ ...current, [itemId]: { evidence } }));
      }).catch((failure: Error) => {
        if (active) setSources(current => ({ ...current, [itemId]: { error: failure.message } }));
      });
    }
    return () => { active = false; };
  }, [orderId, itemIds, sourceRevision]);

  function updateLine(key: string, changes: Partial<Line>) {
    setLines(current => current.map(line => line.key === key ? { ...line, ...changes } : line));
    setError('');
  }

  function reloadSources() {
    setSources({});
    setSourceRevision(current => current + 1);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim() || !purpose.trim()) {
      setError('请填写申请标题和采购用途。');
      return;
    }
    const submitted: ProcurementLineInput[] = [];
    for (const [index, line] of lines.entries()) {
      const evidence = sources[line.itemId]?.evidence;
      const price = evidence?.prices.find(item => item.id === line.priceId && item.usable);
      const quantity = Number(line.quantity), unitPrice = Number(line.unitPrice);
      if (!evidence || !line.title.trim() || !Number.isFinite(quantity) || quantity <= 0 || !line.unitCode.trim()
        || !line.currency.trim() || !line.unitPrice.trim() || !Number.isFinite(unitPrice) || unitPrice < 0) {
        setError(`请核对第 ${index + 1} 条明细的采购标的、名称、数量、单位、币种和预算单价。`);
        return;
      }
      if (line.priceId && !price) {
        setError(`第 ${index + 1} 条明细采用的询价已更新，请重新选用询价或填写预算金额依据。`);
        return;
      }
      if ((!price || unitPrice !== price.unitPrice) && !line.note.trim()) {
        setError(`请填写第 ${index + 1} 条明细的金额依据说明。`);
        return;
      }
      submitted.push({
        ...(line.id && { id: line.id }), itemId: line.itemId, title: line.title.trim(), quantity,
        unitCode: line.unitCode.trim(), currency: line.currency.trim().toUpperCase(), unitPrice, note: line.note.trim(),
        ...(line.priceId && { priceId: line.priceId }), basisToken: evidence.basisToken,
      });
    }
    const draft = {
      ...(options?.draft && { orderId: options.draft.id, version: options.draft.version, draftToken: options.draftToken }),
      title: title.trim(), purpose: purpose.trim(), projectId, lines: submitted,
    };
    const body = JSON.stringify(draft);
    if (request.current?.body !== body) request.current = { body, id: newRequestId() };
    const input: ProcurementDraftInput = { ...draft, requestId: request.current.id };
    setError('');
    setBusy(true);
    try {
      const { record } = await api('/procurement-preparation/save', input);
      setSavedId(record.id);
      await refresh();
      open(record.id);
    } catch (failure) {
      const issue = failure as Error & { status?: number };
      setError(issue.message);
      if (issue.status === 409) reloadSources();
    } finally { setBusy(false); }
  }

  return <div className="procurement-preparation">
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" />{orderId ? '返回采购详情' : '返回采购申请与订单'}</button>
      <h1>准备采购申请</h1>
    </div></header>
    {error && (!options || savedId) && <p className="error" role="alert">{error}</p>}
    {!options && !error && <section className="panel content-panel"><p role="status">正在读取采购资料…</p></section>}
    {savedId && <section className="panel content-panel"><h2>采购申请已保存</h2><button type="button" onClick={() => open(savedId)}>查看采购申请</button></section>}
    {options && !savedId && <form className="panel content-panel" noValidate onSubmit={save}>
      <fieldset className="form-grid pp-fields" disabled={busy}>
        <legend>申请信息</legend>
        <label className="field"><span>申请标题</span><input value={title} required onChange={event => setTitle(event.target.value)} /></label>
        <label className="field"><span>关联项目</span><select aria-label="关联项目" value={projectId} onChange={event => setProjectId(event.target.value)}>
          <option value="">选择关联项目</option>{options.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <label className="field wide-field"><span>采购用途</span><textarea value={purpose} required onChange={event => setPurpose(event.target.value)} /></label>
      </fieldset>
      <h2>采购明细</h2>
      {!options.items.length && <p>请在「物料与库存」登记采购规格。</p>}
      {lines.map((line, index) => {
        const source = sources[line.itemId];
        const subtotal = Math.round(Number(line.quantity) * Number(line.unitPrice) * 100) / 100;
        return <fieldset className="pp-line" key={line.key} disabled={busy}>
          <legend>明细 {index + 1}</legend>
          {lines.length > 1 && <button type="button" className="text-button pp-remove" onClick={() => setLines(current => current.filter(item => item.key !== line.key))}>
            <X size={14} aria-hidden="true" />移除明细 {index + 1}
          </button>}
          <label className="field"><span>采购标的</span><select aria-label="采购标的" value={line.itemId} required onChange={event => {
            const itemId = event.target.value;
            const selected = options.items.find(item => item.id === itemId);
            const previousTitle = options.items.find(item => item.id === line.itemId)?.title;
            updateLine(line.key, {
              itemId,
              title: !line.title.trim() || line.title === previousTitle ? selected?.title ?? '' : line.title,
              ...(line.priceId && { priceId: '', unitPrice: '', unitCode: '', currency: '' }),
            });
          }}>
            <option value="">选择采购标的</option>{options.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>
          {line.itemId && !source && <p role="status">正在读取规格、库存及询价…</p>}
          {source?.error && <div><p role="alert">{source.error}</p><button type="button" onClick={reloadSources}>重新读取采购资料</button></div>}
          {source?.evidence && <Sources evidence={source.evidence} priceId={line.priceId} choose={price => updateLine(line.key, {
            priceId: price.id, unitCode: price.unitCode, currency: price.currency, unitPrice: String(price.unitPrice),
          })} />}
          <div className="form-grid">
            <label className="field"><span>明细名称</span><input value={line.title} required onChange={event => updateLine(line.key, { title: event.target.value })} /></label>
            <label className="field"><span>采购数量</span><input type="number" min="0" step="any" value={line.quantity} required onChange={event => updateLine(line.key, { quantity: event.target.value })} /></label>
            <label className="field"><span>计量单位</span><input value={line.unitCode} required onChange={event => updateLine(line.key, { unitCode: event.target.value, priceId: '' })} /></label>
            <label className="field"><span>币种</span><input value={line.currency} required onChange={event => updateLine(line.key, { currency: event.target.value, priceId: '' })} /></label>
            <label className="field"><span>预算单价</span><input type="number" min="0" step="any" value={line.unitPrice} required onChange={event => updateLine(line.key, { unitPrice: event.target.value })} /></label>
            <label className="field"><span>金额依据说明</span><input value={line.note} onChange={event => updateLine(line.key, { note: event.target.value })} /></label>
          </div>
          {line.priceId && <button className="text-button" type="button" onClick={() => updateLine(line.key, { priceId: '' })}>取消采用询价</button>}
          {Number(line.quantity) > 0 && line.unitPrice && line.currency && Number.isFinite(subtotal) && subtotal >= 0
            && <p className="pp-subtotal">预计小计 <strong>{moneyText.format(subtotal)} {line.currency.toUpperCase()}</strong></p>}
        </fieldset>;
      })}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="pp-actions">
        <button type="button" disabled={busy} onClick={() => setLines(current => [...current, blankLine()])}><Plus size={14} aria-hidden="true" />添加采购明细</button>
        <button type="submit" className="primary" disabled={busy || !options.items.length}>{busy ? '正在保存申请…' : '确认并保存申请'}</button>
      </div>
    </form>}
  </div>;
}
