import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, CheckCircle2, Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import type { ResourceSchedule, ResourceScheduleQuery, ResourceSchedulingOptions } from '../../server/organization/resource-scheduling.ts';
import { api, newRequestId } from '../api/api.js';
import './resource-scheduling.css';

type Props = {
  initialResourceId?: string;
  plan?: string;
  allocationId?: string;
  backLabel: string;
  back: () => void;
  open: (id: string) => void;
  refresh: () => Promise<void>;
};
type Reference = { id: string; title: string };
type Preview = ResourceSchedule & { previewToken: string };
const blank = { resourceId: '', allocatedTo: '', start: '', end: '', quantity: '', unitCode: '', capacity: '' };
type Field = keyof typeof blank;
const period = (start: string, end: string) => [start, end && end !== start ? end : ''].filter(Boolean).join(' 至 ');
const resourceNumber = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 15 });
const quantityText = (quantity: number | null, unit: string) => quantity == null ? '待核对' : `${resourceNumber.format(quantity)} ${unit}`;

function RecordLink({ item }: { item: Reference }) {
  return <a className="text-button rs-link" href={`#${encodeURIComponent(`record/${item.id}`)}`} target="_blank" rel="noreferrer">
    {item.title}<ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

function ScheduleBasis({ report }: { report: Preview }) {
  const { resource, beneficiary, reservation, window, quantity, unitCode, capacity, peak, slots, bookings, hiddenBookings, calibrations, hiddenCalibrations, issues } = report;
  return <>
    <div className="rs-result-heading">
      <div><h2>核对结果</h2><p>{period(window.start, window.end)} · 申请 {quantityText(quantity, unitCode)}</p></div>
      <span className={`badge ${report.canConfirm ? 'green' : 'amber'}`}>{report.canConfirm ? '可预约' : '需调整'}</span>
    </div>
    <div className="rs-links"><RecordLink item={resource} /><RecordLink item={beneficiary} />
      {reservation && <RecordLink item={reservation} />}{resource.related?.map(item => <RecordLink key={item.id} item={item} />)}
    </div>
    {issues.length > 0 && <ul className="rs-notes">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
    <div className="rs-basis">
      <section aria-label="时段与容量">
        <h3>时段与容量</h3>
        <p>确认容量 {quantityText(capacity, unitCode)} · 峰值占用 {quantityText(peak, unitCode)}</p>
        <ul>{slots.map(slot => <li key={slot.start}><strong>{period(slot.start, slot.end)}</strong>
          <span>已占用 {quantityText(slot.used, unitCode)} · 可用 {quantityText(slot.remaining, unitCode)}</span>
        </li>)}</ul>
      </section>
      <section aria-label="同期预约">
        <h3>同期预约</h3>
        {bookings.length > 0 && <ul>{bookings.map(booking => <li key={booking.id}>
          <RecordLink item={booking} />
          <span>{period(booking.start, booking.end)} · {quantityText(booking.quantity, booking.unitCode)} · {booking.status}</span>
          {booking.beneficiary && <RecordLink item={booking.beneficiary} />}
        </li>)}</ul>}
        {hiddenBookings > 0 && <p>另有 {hiddenBookings} 项同期预约。</p>}
        {!bookings.length && !hiddenBookings && <p className="muted">该时段暂无其他预约。</p>}
      </section>
      {(calibrations.length > 0 || hiddenCalibrations > 0 || ['Equipment', 'ComputeNode'].includes(resource.type)) && <section aria-label="设备校准">
        <h3>设备校准</h3>
        {calibrations.length > 0 && <ul>{calibrations.map(item => <li key={item.id}>
          <RecordLink item={item} />
          <span>{[period(item.start, item.end), item.status, item.covers && '覆盖预约'].filter(Boolean).join(' · ')}</span>
          {item.evidence.map(evidence => <RecordLink key={evidence.id} item={evidence} />)}
        </li>)}</ul>}
        {hiddenCalibrations > 0 && <p>另有 {hiddenCalibrations} 条校准记录。</p>}
        {!calibrations.length && !hiddenCalibrations && <p className="muted">尚无校准记录。</p>}
      </section>}
    </div>
  </>;
}

export default function ResourceScheduling({ initialResourceId, allocationId, plan, backLabel, back, open, refresh }: Props) {
  const [options, setOptions] = useState<ResourceSchedulingOptions | null>(null);
  const [input, setInput] = useState(blank);
  const [review, setReview] = useState<{ query: ResourceScheduleQuery; report: Preview; requestId: string } | null>(null);
  const [reason, setReason] = useState('');
  const [receipt, setReceipt] = useState<{ id: string; report: Preview } | null>(null);
  const [busy, setBusy] = useState<'review' | 'confirm' | ''>('');
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [invalid, setInvalid] = useState<{ field: Field; message: string } | null>(null);

  useEffect(() => {
    if (!invalid) return;
    const control = document.getElementById('reservation-' + invalid.field);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: 'center' });
  }, [invalid]);

  useEffect(() => {
    let active = true;
    const path = allocationId ? `/resource-scheduling?allocationId=${encodeURIComponent(allocationId)}` : '/resource-scheduling';
    api(path).then((data: ResourceSchedulingOptions) => {
      if (!active) return;
      setOptions(data);
      const proposed = { ...blank, resourceId: initialResourceId ?? '' };
      const params = new URLSearchParams(plan);
      if (data.resources.some(item => item.id === initialResourceId)) {
        for (const key of ['start', 'end', 'unitCode', 'capacity', 'quantity'] as const) proposed[key] = params.get(key) ?? '';
        proposed.allocatedTo = data.uses.find(item => item.id === params.get('allocatedTo'))?.id ?? '';
      }
      setInput(data.draft ? {
        ...blank, ...data.draft, quantity: data.draft.quantity?.toString() ?? '',
      } : proposed);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [initialResourceId, allocationId, plan, loadAttempt]);

  function update(key: Field, value: string) {
    setInput(current => ({ ...current, [key]: value }));
    setReview(null);
    setError('');
    if (invalid?.field === key || (key === 'start' && invalid?.field === 'end')) setInvalid(null);
  }

  function fieldProps(key: Field) {
    const id = 'reservation-' + key;
    return {
      id, required: true, value: input[key],
      'aria-invalid': invalid?.field === key || undefined,
      'aria-describedby': invalid?.field === key ? id + '-error' : undefined,
    };
  }

  function fieldError(key: Field) {
    return invalid?.field === key && <div className="error" role="alert" id={'reservation-' + key + '-error'}>{invalid.message}</div>;
  }

  function inputField(key: Field, label: string, type: 'date' | 'number' | 'text') {
    return <div className="field">
      <label htmlFor={'reservation-' + key}>{label}</label>
      <input {...fieldProps(key)} type={type} step={type === 'number' ? 'any' : undefined} onChange={event => update(key, event.target.value)} />
      {fieldError(key)}
    </div>;
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const quantity = Number(input.quantity), capacity = Number(input.capacity), unitCode = input.unitCode.trim();
    if (!input.resourceId) return setInvalid({ field: 'resourceId', message: '请选择预约资源。' });
    if (!input.allocatedTo) return setInvalid({ field: 'allocatedTo', message: '请选择使用人员或工作。' });
    if (!input.start) return setInvalid({ field: 'start', message: '请填写开始日期。' });
    if (!input.end) return setInvalid({ field: 'end', message: '请填写结束日期。' });
    if (input.end < input.start) {
      const [year, month, day] = input.start.split('-').map(Number);
      return setInvalid({ field: 'end', message: `结束日期不能早于 ${year} 年 ${month} 月 ${day} 日。` });
    }
    if (!Number.isFinite(quantity) || quantity <= 0) return setInvalid({ field: 'quantity', message: '请填写大于零的申请数量。' });
    if (!unitCode) return setInvalid({ field: 'unitCode', message: '请填写数量单位。' });
    if (!input.capacity.trim() || !Number.isFinite(capacity) || capacity < 0) {
      return setInvalid({ field: 'capacity', message: '请填写确认容量，容量可以为零。' });
    }
    const query = { ...input, quantity, capacity, unitCode, ...(allocationId && { allocationId }) };
    setError('');
    setReview(null);
    setBusy('review');
    try {
      const report: Preview = await api('/resource-scheduling/preview', query);
      setReview({ query, report, requestId: newRequestId() });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(''); }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!review?.report.canConfirm) return;
    if (!reason.trim()) {
      setError('请填写确认意见。');
      event.currentTarget.querySelector('input')?.focus();
      return;
    }
    setError('');
    setBusy('confirm');
    try {
      const { record } = await api('/resource-scheduling/confirm', {
        ...review.query, reason: reason.trim(), requestId: review.requestId, previewToken: review.report.previewToken,
      });
      setReceipt({ id: record.id, report: review.report });
      await refresh();
    } catch (failure) {
      const issue = failure as Error & { status?: number };
      if (issue.status === 409) setReview(null);
      setError(issue.message);
    } finally { setBusy(''); }
  }

  return <div className="resource-scheduling">
    <header className="page-heading"><div>
      <button className="back-link" type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" />{backLabel}</button>
      <h1>核对可用时段</h1>
    </div></header>
    {!options && !error && <section className="panel content-panel"><p role="status">正在读取预约资料…</p></section>}
    {error && <div><p className="error" role="alert">{error}</p>
      {!options && <button type="button" onClick={() => { setError(''); setLoadAttempt(value => value + 1); }}>重新读取预约资料</button>}
    </div>}
    {receipt && <section className="panel content-panel rs-receipt" aria-label="已确认资源预约">
      <h2 aria-live="polite"><CheckCircle2 size={18} aria-hidden="true" />资源预约已确认</h2>
      <p>{receipt.report.resource.title} · {period(receipt.report.window.start, receipt.report.window.end)} · {quantityText(receipt.report.quantity, receipt.report.unitCode)}</p>
      <button type="button" className="primary" onClick={() => open(receipt.id)}>查看资源预约</button>
    </section>}
    {options && !receipt && <section className="panel content-panel" aria-label="预约安排">
      <h2>预约安排</h2>
      {options.resources.length && options.uses.length ? <form noValidate onSubmit={preview}>
        <fieldset className="form-grid rs-fields" disabled={!!busy}>
          <div className="field">
            <label htmlFor="reservation-resourceId">预约资源</label>
            <select {...fieldProps('resourceId')} onChange={event => update('resourceId', event.target.value)}>
              <option value="">选择预约资源</option>{options.resources.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            {fieldError('resourceId')}
          </div>
          <div className="field">
            <label htmlFor="reservation-allocatedTo">使用人员或工作</label>
            <select {...fieldProps('allocatedTo')} onChange={event => update('allocatedTo', event.target.value)}>
              <option value="">选择使用人员或工作</option>{options.uses.map(item => <option key={item.id} value={item.id}>{item.title}{item.project ? ` · ${item.project.title}` : ''}</option>)}
            </select>
            {fieldError('allocatedTo')}
          </div>
          {inputField('start', '开始日期', 'date')}
          {inputField('end', '结束日期', 'date')}
          {inputField('quantity', '申请数量', 'number')}
          {inputField('unitCode', '数量单位', 'text')}
          {inputField('capacity', '确认容量', 'number')}
        </fieldset>
        <button type="submit" className="primary" {...assistantPurposeProps('resource-scheduling')} disabled={!!busy}><Sparkles size={16} aria-hidden="true" />核对可用时段</button>
        {busy === 'review' && <span className="rs-busy" role="status">正在核对…</span>}
      </form> : <p>请先登记预约资源和使用人员或工作。</p>}
    </section>}
    {review && !receipt && <section className="panel content-panel" aria-label="预约核对结果">
      <ScheduleBasis report={review.report} />
      {review.report.canConfirm && <form className="rs-confirm" noValidate onSubmit={confirm}>
        <label className="field"><span>确认意见</span><input required value={reason} disabled={!!busy} onChange={event => setReason(event.target.value)} /></label>
        <button type="submit" className="primary" disabled={!!busy}>确认资源预约</button>
        {busy === 'confirm' && <span className="rs-busy" role="status">正在确认…</span>}
      </form>}
    </section>}
  </div>;
}
