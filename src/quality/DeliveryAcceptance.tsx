import { ArrowUpRight, Plus, Upload } from 'lucide-react';
import { useRef } from 'react';
import type { DeliveryCheckCandidates, DeliveryReview } from '../../server/quality/delivery-check.ts';

type OpenRecord = (id: string) => void;
type Receipt = DeliveryCheckCandidates['receiptOptions'][number];
type DeliveryInputs = {
  source: DeliveryCheckCandidates;
  obligationId: string;
  receipt?: Receipt;
  previewReceipt: Receipt | null;
  busy: boolean;
  change: (key: 'obligationId' | 'receiptFileId', value: string) => void;
  open: OpenRecord;
  addReceipt?: () => void;
  uploadReceipt?: (file: File) => void;
  uploading?: boolean;
};

function RecordLink({ item, open }: { item: { id: string; title: string }; open: OpenRecord }) {
  return <button type="button" className="aw-execution-link" onClick={() => open(item.id)}>{item.title}<ArrowUpRight size={12} /></button>;
}

function ReceiptLink({ receipt }: { receipt: Receipt }) {
  return <a className="aw-execution-link" href={receipt.downloadUrl} download>打开签收原件<ArrowUpRight size={12} /></a>;
}

export function DeliveryCheckInputs({ source, obligationId, receipt, previewReceipt, busy, change, open, addReceipt, uploadReceipt, uploading }: DeliveryInputs) {
  const picker = useRef<HTMLInputElement>(null);
  return <fieldset className="aw-capability-fields aw-delivery-inputs" disabled={busy}>
    {source.obligations.length > 0 && <label className="aw-field">
      <span>合同义务</span><select aria-label="合同义务" value={obligationId} onChange={event => change('obligationId', event.target.value)}>
        {!source.defaultObligationId && <option value="">请选择适用的合同义务</option>}
        {source.obligations.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </label>}
    <label className={source.obligations.length ? 'aw-field' : 'aw-field aw-field-wide'}>
      <span>签收原件</span><select aria-label="签收原件" value={receipt?.id || ''} onChange={event => change('receiptFileId', event.target.value)}>
        <option value="">暂未确认签收原件</option>
        {source.receiptOptions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.recordTitle}</option>)}
      </select>
    </label>
    {(previewReceipt || addReceipt || uploadReceipt) && <div className="aw-field-wide aw-release-references">
      {previewReceipt && <><ReceiptLink receipt={previewReceipt} /><RecordLink item={{ id: previewReceipt.recordId, title: previewReceipt.recordTitle }} open={open} /></>}
      {uploadReceipt && source.canUploadReceipt && <>
        <button type="button" className="aw-execution-link" disabled={uploading} onClick={() => picker.current?.click()}>
          <Upload size={13} />{uploading ? '正在上传签收原件…' : '上传本批签收原件'}
        </button>
        <input ref={picker} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) uploadReceipt(file);
        }} />
      </>}
      {addReceipt && <button type="button" className="aw-execution-link" onClick={addReceipt}><Plus size={13} />添加签收资料</button>}
    </div>}
  </fieldset>;
}

function quantity(value: number | null, unit: string) {
  return value == null ? '未登记' : [value, unit].filter(part => part !== '' && part != null).join(' ');
}

export function DeliveryAcceptance({ check, references, open }: {
  check: DeliveryReview['deliveryCheck']; references: DeliveryReview['references']; open: OpenRecord;
}) {
  const names = new Map(references.map(item => [item.id, item.name]));
  const { batch, deliverable, obligation, receipt, artifacts, acceptedQuantity, remainingQuantity, acceptances, issues, actions } = check;
  const link = (item: { id: string; title: string }) => <RecordLink item={item} open={open} />;
  const knownLinks = (ids: string[]) => <div className="aw-release-references">{ids.map(id => {
    const title = names.get(id);
    return title === undefined ? null : <span key={id}>{link({ id, title })}</span>;
  })}</div>;
  const availableActions = actions.filter(item => item.applicable && item.enabled);
  return <section className="aw-execution aw-delivery-check" aria-label="交付验收核对">
    <header><h3>交付验收核对</h3><small>{batch.status}</small></header>
    <section className="aw-execution-risk" aria-label="本批验收与结算依据">
      <h4>本批验收与结算依据</h4>
      <div className="aw-execution-record">{link(batch)}{deliverable && link(deliverable)}</div>
      <dl className="aw-release-grid">
        <div><dt>本批交付数量</dt><dd>{quantity(batch.quantity, batch.unitCode)}</dd></div>
        <div><dt>正式通过数量</dt><dd>{quantity(acceptedQuantity, batch.unitCode)}</dd></div>
        <div><dt>剩余数量</dt><dd>{quantity(remainingQuantity, batch.unitCode)}</dd></div>
      </dl>
      {acceptances.length > 0 && <ul aria-label="正式验收记录">{acceptances.map(item => <li key={item.id}>
        <div className="aw-execution-record">{link(item)}<span>{quantity(item.quantity, item.unitCode)}</span></div>
        {item.scopeKey && <small>{item.scopeKey}</small>}
        {item.decisionId && knownLinks([item.decisionId])}
      </li>)}</ul>}
      {acceptedQuantity === 0 && acceptances.length === 0 && <p>暂无正式验收记录。</p>}
    </section>
    <section className="aw-execution-risk" aria-label="合同义务">
      <h4>合同义务</h4>
      {obligation ? <>
        <div className="aw-execution-record">{link(obligation)}{obligation.contract && link(obligation.contract)}</div>
        <dl className="aw-release-grid">
          {obligation.quantity != null && <div><dt>合同约定数量</dt><dd>{quantity(obligation.quantity, obligation.unitCode)}</dd></div>}
          {obligation.clauseText && <div><dt>合同条款</dt><dd>{obligation.clauseText}</dd></div>}
          {obligation.acceptanceCriteria && <div><dt>合同验收条件</dt><dd>{obligation.acceptanceCriteria}</dd></div>}
        </dl>
      </> : <p>尚未确认适用的合同义务。</p>}
      {deliverable?.acceptanceCriteria && deliverable.acceptanceCriteria !== obligation?.acceptanceCriteria && <dl className="aw-release-grid">
        <div><dt>交付验收条件</dt><dd>{deliverable.acceptanceCriteria}</dd></div>
      </dl>}
    </section>
    {artifacts.length > 0 && <section className="aw-execution-risk" aria-label="交付材料">
      <h4>交付材料</h4><ul>{artifacts.map(item => <li key={item.id}>{link(item)}</li>)}</ul>
    </section>}
    <section className="aw-execution-risk" aria-label="签收原件">
      <h4>签收原件</h4>
      {receipt ? <><b>{receipt.name}</b><div className="aw-release-references">
        <ReceiptLink receipt={receipt} />{link({ id: receipt.recordId, title: receipt.recordTitle })}
      </div></> : <p>尚未确认签收原件。</p>}
    </section>
    {issues.length > 0 && <section className="aw-execution-risk" aria-label="待补资料">
      <h4>待补资料</h4><ul>{issues.map(item => <li key={item.code}>{item.label}{knownLinks(item.sourceIds)}</li>)}</ul>
    </section>}
    <div className="aw-execution-risk aw-release-references">
      <button type="button" className="aw-execution-link" onClick={() => open(batch.id)}>{availableActions.length ? '返回交付批次办理' : '返回交付批次'}<ArrowUpRight size={12} /></button>
      {availableActions.map(item => <small key={item.id}>可办理 · {item.label}</small>)}
    </div>
  </section>;
}
