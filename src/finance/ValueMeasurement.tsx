import { HistoryWorkspace } from '../conversations/ConversationHistory.tsx';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import type { ValueEstimate, ValueMeasurement, ValueMeasurementPreview } from '../../server/finance/value-measurement.ts';
import { api, newRequestId, previousCalendarDate } from '../api/api.js';
import FormDiscussion from '../assistants/FormDiscussion.tsx';
import './value-measurement.css';

type LinkTarget = { id: string; title: string };
type MeasureAction = 'value.calculate' | 'value.confirm';
type Inputs = Record<string, number | string>;
type Review = ValueMeasurementPreview & { previewToken: string; actionId: MeasureAction; input: Inputs; requestId: string };
type Props = { recordId: string; open: (recordId: string) => void; refresh: () => void | Promise<void> };
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 12 });
const currencyNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (value: number, currency: string) => `${currencyNumber.format(value)} ${currency}`;
const units: Record<string, string> = { 'person-hour': '人时', 'person-day': '人日', hour: '小时', each: '件' };
const unitLabel = (unit: string) => units[unit] || unit;

function SourceLink({ item }: { item: LinkTarget }) {
  return <a className="text-button" href={`#${encodeURIComponent(`record/${item.id}`)}`} target="_blank" rel="noreferrer"
    aria-label={`查看${item.title}（新标签页）`}>{item.title}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

function PriceBasis({ title, price }: { title: string; price: ValueMeasurement['baselinePrice'] }) {
  return <div className="vm-fact"><dt>{title}</dt><dd>{price ? <>
    <SourceLink item={price} />
    {price.unitPrice != null && <span>{decimal.format(price.unitPrice)} {price.currency} / {unitLabel(price.unitCode)}</span>}
    <small>{[price.revisionId || `记录第 ${price.version} 版`, price.taxBasis, price.effectiveFrom && `${price.effectiveFrom} 起`, price.effectiveTo && `${previousCalendarDate(price.effectiveTo)} 截止`].filter(Boolean).join(' · ')}</small>
  </> : '待登记'}</dd></div>;
}

function Breakdown({ value }: { value: ValueEstimate }) {
  const { currency, quantityUnit } = value;
  const equation = (quantity: number | null, unitPrice: number | null, revision: string) =>
    quantity == null || unitPrice == null ? '' : `${decimal.format(quantity)} ${unitLabel(quantityUnit)} × ${decimal.format(unitPrice)} ${currency}/${unitLabel(quantityUnit)}${revision ? ` · 版本 ${revision}` : ''}`;
  return <div className="vm-breakdown" aria-label="测算明细">
    <p>{[value.method, value.taxBasis, value.ruleVersion && `规则版本 ${value.ruleVersion}`].filter(Boolean).join(' · ')}</p>
    <dl className="vm-facts">
      <div className="vm-fact"><dt>基准成本</dt><dd><strong>{amount(value.baselineCost, currency)}</strong><small>{equation(value.quantity, value.baselineUnitPrice, value.baselineRevision)}</small></dd></div>
      <div className="vm-fact"><dt>实际可比成本</dt><dd><strong>{amount(value.actualComparableCost, currency)}</strong><small>{equation(value.actualQuantity, value.actualUnitPrice, value.actualRevision)}</small></dd></div>
      <div className="vm-fact"><dt>增量投入</dt><dd><strong>{amount(value.incrementalCost, currency)}</strong></dd></div>
      <div className="vm-fact vm-result"><dt>测算价值</dt><dd><strong>{amount(value.calculatedSaving, currency)}</strong><small>基准成本 − 实际可比成本 − 增量投入</small></dd></div>
    </dl>
  </div>;
}

const blankCalculation = { method: '', quantity: '', actualQuantity: '', incrementalCost: '', evidence: '' };
const blankConfirmation = { usageId: '', share: '', reason: '' };

export default function ValueMeasurement({ recordId, open, refresh }: Props) {
  const endpoint = `/records/${encodeURIComponent(recordId)}/value-measurement`;
  const [source, setSource] = useState<ValueMeasurement | null>(null);
  const [calculation, setCalculation] = useState(blankCalculation);
  const [confirmation, setConfirmation] = useState(blankConfirmation);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState<(Error & { status?: number }) | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    api(endpoint).then((view: ValueMeasurement) => {
      if (!active) return;
      setSource(view);
      if (view.calculation) {
        const previous = view.calculation;
        setCalculation({ method: previous.method, quantity: previous.quantity?.toString() ?? '',
          actualQuantity: previous.actualQuantity?.toString() ?? '', incrementalCost: String(previous.incrementalCost), evidence: '' });
      }
    }).catch((failure: Error & { status?: number }) => { if (active) setReadError(failure); });
    return () => { active = false; };
  }, [endpoint, loadAttempt]);

  async function preview(event: FormEvent<HTMLFormElement>, actionId: MeasureAction, input: Inputs) {
    event.preventDefault();
    setBusy(true); setError(''); setNotice(''); setReview(null);
    try {
      const result = await api(`${endpoint}/preview`, { actionId, input });
      setReview({ ...result, actionId, input, requestId: newRequestId() });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function save(current: Review, version: number) {
    setBusy(true); setError(''); setNotice('');
    try {
      await api(`/records/${encodeURIComponent(recordId)}/actions/${current.actionId}`, {
        version, requestId: current.requestId, input: current.input, previewToken: current.previewToken,
      });
      setReview(null);
      setNotice(current.actionId === 'value.calculate' ? '测算结果已保存' : '研发价值已确认');
      setSource(await api(endpoint));
      await refresh();
    } catch (failure) {
      const error = failure as Error & { status?: number };
      setError(error.message);
      if (error.status === 409) {
        setReview(null);
        setSource(await api(endpoint).catch(() => source));
      }
    }
    finally { setBusy(false); }
  }

  function updateCalculation(key: keyof typeof calculation, value: string) {
    setCalculation(previous => ({ ...previous, [key]: value }));
    setReview(null);
  }
  function updateConfirmation(key: keyof typeof confirmation, value: string) {
    setConfirmation(previous => ({ ...previous, [key]: value }));
    setReview(null);
  }

  if (!source) return <section className="panel content-panel" aria-label="研发价值测算">
    <button className="back-link" type="button" onClick={() => open(recordId)}><ArrowLeft size={15} />返回测算档案</button>
    {readError ? <>
      <p className="error" role="alert">{readError.message}</p>
      {(readError.status == null || readError.status >= 500) && <button type="button" onClick={() => {
        setReadError(null);
        setLoadAttempt(attempt => attempt + 1);
      }}>重新读取测算依据</button>}
    </> : <p role="status">正在读取测算依据…</p>}
  </section>;

  const { record, scope, rule, period, baselinePrice, actualPrice, usages, claims } = source;
  const calculate = source.actions.find(item => item.id === 'value.calculate');
  const confirm = source.actions.find(item => item.id === 'value.confirm');
  const priceDifference = calculation.method === '价格差法';
  const quantityUnit = baselinePrice?.unitCode || '';
  const usageId = confirmation.usageId || (usages.length === 1 ? usages[0].id : '');
  const selectedUsage = usages.find(usage => usage.id === usageId);
  const draftCalculation = review?.actionId === 'value.calculate' ? review : null;
  const draftClaim = review?.actionId === 'value.confirm' ? review : null;
  const basisInputs = source.inputs.filter(item => item.id !== baselinePrice?.id && item.id !== actualPrice?.id);

  return <div className="value-measurement">
    <div className="page-heading"><div>
      <button className="back-link" type="button" onClick={() => open(record.id)}><ArrowLeft size={15} />返回测算档案</button>
      <div className="heading-line"><h1>研发价值测算</h1><span className="badge">{record.status}</span></div>
      <p>{record.title}</p>
    </div></div>
    <HistoryWorkspace label="历史对话">
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="vm-notice" role="status">{notice}</p>}
      <section className="panel content-panel vm-section" aria-label="测算依据">
        <h2>测算依据</h2>
        <dl className="vm-facts">
          <div className="vm-fact"><dt>测算范围</dt><dd>{scope && <SourceLink item={scope} />}<small>{[record.scopeKey, record.costCategory].filter(Boolean).join(' · ')}</small></dd></div>
          <div className="vm-fact"><dt>计入期间</dt><dd>{period ? <><SourceLink item={period} /><small>{period.start} 至 {previousCalendarDate(period.end)}</small></> : '待登记'}</dd></div>
          <div className="vm-fact"><dt>测算规则</dt><dd>{rule && <><SourceLink item={rule} />{rule.versionLabel && <small>版本 {rule.versionLabel}</small>}</>}</dd></div>
          {rule?.formulaText && <div className="vm-fact"><dt>规则口径</dt><dd>{rule.formulaText}</dd></div>}
          <PriceBasis title="基准价格" price={baselinePrice} />
          <PriceBasis title="实际价格" price={actualPrice} />
        </dl>
        {basisInputs.length > 0 && <div className="vm-links"><strong>前后对照资料</strong>{basisInputs.map(item => <SourceLink key={item.id} item={item} />)}</div>}
      </section>
      {source.calculation && <section className="panel content-panel vm-section" aria-label="已保存测算">
        <h2>已保存测算</h2><Breakdown value={source.calculation} />
      </section>}
      <FormDiscussion key={recordId} title="询问测算依据" capabilityId="value.measure" contextId={recordId} fields={{ previewInput: draftCalculation?.input }} />
      {calculate?.enabled && <section className="panel content-panel vm-section" aria-label="复算研发价值">
        <h2>{source.calculation ? '重新测算' : '复算研发价值'}</h2>
        <form onSubmit={event => preview(event, 'value.calculate', {
          method: calculation.method, quantity: Number(calculation.quantity),
          actualQuantity: Number(priceDifference ? calculation.quantity : calculation.actualQuantity),
          quantityUnit, incrementalCost: Number(calculation.incrementalCost), evidence: calculation.evidence,
        })}>
          <fieldset className="form-grid vm-fields" disabled={busy}>
            <label className="field"><span>测算方法</span><select required value={calculation.method} onChange={event => updateCalculation('method', event.target.value)}>
              <option value="">选择测算方法</option><option>价格差法</option><option>效率换算法</option>
            </select></label>
            <label className="field"><span>计量单位</span><input value={unitLabel(quantityUnit)} readOnly /></label>
            <label className="field"><span>{priceDifference ? '可比工作量' : '基准工作量'}</span><input type="number" step="any" min="0" required value={calculation.quantity} onChange={event => updateCalculation('quantity', event.target.value)} /></label>
            {calculation.method === '效率换算法' && <label className="field"><span>实际工作量</span><input type="number" step="any" min="0" required value={calculation.actualQuantity} onChange={event => updateCalculation('actualQuantity', event.target.value)} /></label>}
            <label className="field"><span>增量投入{record.currency && `（${record.currency}）`}</span><input type="number" step="any" min="0" required value={calculation.incrementalCost} onChange={event => updateCalculation('incrementalCost', event.target.value)} /></label>
            <label className="field wide-field"><span>比较依据</span><textarea required rows={3} value={calculation.evidence} onChange={event => updateCalculation('evidence', event.target.value)} /></label>
          </fieldset>
          <button className={draftCalculation ? 'button' : 'primary'} disabled={busy || !quantityUnit} type="submit">复算</button>
          {!quantityUnit && <button className="text-button" type="button" onClick={() => open(record.id)}>查看计价依据</button>}
        </form>
        {draftCalculation?.calculation && <div className="vm-preview">
          <Breakdown value={draftCalculation.calculation} />
          <button className="primary" type="button" disabled={busy} onClick={() => save(draftCalculation, record.version)}>保存测算结果</button>
        </div>}
      </section>}
      {(confirm?.enabled || claims.length > 0) && <section className="panel content-panel vm-section" aria-label="研发价值确认">
        <h2>研发价值确认</h2>
        {confirm?.enabled && (usages.length ? <form onSubmit={event => preview(event, 'value.confirm', {
          usageId, share: Number(confirmation.share) / 100, reason: confirmation.reason,
        })}>
          <fieldset className="form-grid vm-fields" disabled={busy}>
            <label className="field"><span>实际版本使用记录</span><select required value={usageId} onChange={event => updateConfirmation('usageId', event.target.value)}>
              <option value="">选择使用记录</option>{usages.map(usage => <option key={usage.id} value={usage.id}>{usage.title}</option>)}
            </select></label>
            <label className="field"><span>归因比例（%）</span><input type="number" step="any" min="0" max="100" required value={confirmation.share} onChange={event => updateConfirmation('share', event.target.value)} /></label>
            {selectedUsage && <div className="vm-links wide-field"><SourceLink item={selectedUsage} /><SourceLink item={selectedUsage.usedVersion} />{selectedUsage.environment && <SourceLink item={selectedUsage.environment} />}{selectedUsage.evidence.map(item => <SourceLink key={item.id} item={item} />)}<small>{[selectedUsage.reportedDate, selectedUsage.description].filter(Boolean).join(' · ')}</small></div>}
            <label className="field wide-field"><span>复核意见</span><textarea required rows={3} value={confirmation.reason} onChange={event => updateConfirmation('reason', event.target.value)} /></label>
          </fieldset>
          <button className={draftClaim ? 'button' : 'primary'} disabled={busy} type="submit">核对归因金额</button>
        </form> : <p>请登记该测算范围的实际版本使用记录。</p>)}
        {draftClaim?.claim && <div className="vm-preview">
          <p>本次确认金额 <strong>{amount(draftClaim.claim.amount, draftClaim.claim.currency)}</strong></p>
          <button className="primary" type="button" disabled={busy} onClick={() => save(draftClaim, record.version)}>确认研发价值</button>
        </div>}
        {claims.length > 0 && <>
          <ul className="vm-claims">{claims.map(claim => <li key={claim.id}><SourceLink item={claim} />
            <strong>{amount(claim.amount, claim.currency)}</strong>{claim.share != null && <small>归因 {decimal.format(claim.share * 100)}%</small>}</li>)}</ul>
          {usages.filter(usage => source.confirmedUsageIds.includes(usage.id)).map(usage => <div className="vm-links" key={usage.id}>
            <strong>实际使用记录</strong><SourceLink item={usage} /><SourceLink item={usage.usedVersion} />
            {usage.evidence.map(item => <SourceLink key={item.id} item={item} />)}
          </div>)}
        </>}
      </section>}
    </HistoryWorkspace>
  </div>;
}
