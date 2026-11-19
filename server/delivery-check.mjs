import { randomUUID } from 'node:crypto';
import { deliveryObligations, formalDeliveryAcceptance, getActions } from './workflows.mjs';

export const deliveryCheckCapability = {
  id: 'delivery.check', label: '交付验收与合同义务助手', description: '核对交付批次、合同条款、验收数量和客户签收依据。',
  contextTypes: ['DeliveryBatch'], fields: [], readOnly: true,
};

const active = record => record && !record.archived && !record.deleted;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const titleOf = record => record.data.nameZh || record.id;
const text = value => typeof value === 'string' ? value.trim() : '';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const quantityOf = record => Number.isFinite(record.data.quantity) ? record.data.quantity : null;
const unitOf = record => record.data.unitCode || '';

function deliverySource({ contextId, records, user, canRead, filesForRecord }) {
  const live = records.filter(active);
  const byId = new Map(live.map(record => [record.id, record]));
  const readable = record => record && canRead(user, record, records);
  const batch = byId.get(contextId);
  if (batch?.type !== 'DeliveryBatch' || !readable(batch)) fail(404, '请选择当前可查看的交付批次');
  const referencedDeliverable = byId.get(batch.data.batchOf);
  const deliverable = referencedDeliverable?.type === 'Deliverable' ? referencedDeliverable : null;
  const related = deliveryObligations(live, deliverable);
  const receiptOwners = live.filter(record => record.id === batch.id || (['Document', 'DocumentVersion'].includes(record.type)
    && list(record.data.aboutEntity).includes(batch.id) && readable(record)));
  const receiptOptions = receiptOwners.flatMap(record => filesForRecord(record.id).map(file => ({
    id: file.id, name: file.name, recordId: record.id, recordTitle: titleOf(record), downloadUrl: `/api/files/${file.id}`,
  })));
  const summary = record => readable(record) ? { id: record.id, title: titleOf(record),
    status: byId.get(record.data.currentStatus)?.data.nameZh || (record.frozen ? '已冻结' : '草稿') } : null;
  const batchView = { ...summary(batch), quantity: quantityOf(batch), unitCode: unitOf(batch), scopeKey: batch.data.scopeKey || '' };
  const deliverableView = readable(deliverable) ? { ...summary(deliverable), quantity: quantityOf(deliverable), unitCode: unitOf(deliverable),
    acceptanceCriteria: text(deliverable.data.acceptanceCriteria) } : null;
  const obligations = readable(deliverable) ? related.filter(readable).map(record => ({
    ...summary(record), quantity: quantityOf(record), unitCode: unitOf(record), clauseText: text(record.data.clauseText),
    acceptanceCriteria: text(record.data.acceptanceCriteria), contract: summary(byId.get(record.data.obligationOf)),
  })) : [];
  const defaultObligation = related.length === 1 ? obligations[0] : null;
  return { live, batch, deliverable, related, byId, readable, batchView, deliverableView, obligations, defaultObligation, receiptOptions };
}

export function deliveryCheckCandidates(args) {
  const { batchView, deliverableView, obligations, defaultObligation, receiptOptions } = deliverySource(args);
  return { batch: batchView, deliverable: deliverableView, obligations, defaultObligationId: defaultObligation?.id ?? null, receiptOptions };
}

export function reviewDelivery(args) {
  const { live, batch, deliverable, related, byId, readable, batchView, deliverableView, obligations, defaultObligation, receiptOptions } = deliverySource(args);
  const { records, user, canWrite, fields } = args;
  const requestedObligation = fields?.obligationId;
  const obligation = (requestedObligation ? obligations.find(item => item.id === requestedObligation) : defaultObligation) ?? null;
  if (requestedObligation && !obligation) fail(400, '请选择本批交付所关联的合同义务');
  const requestedReceipt = fields?.receiptFileId;
  const receipt = requestedReceipt ? receiptOptions.find(item => item.id === requestedReceipt) : null;
  if (requestedReceipt && !receipt) fail(400, '请选择本批交付可查看的签收原件');

  const sourceIds = new Set();
  const readIds = ids => [...new Set(ids)].filter(id => {
    if (!readable(byId.get(id))) return false;
    sourceIds.add(id); return true;
  });
  readIds([batch.id, deliverableView?.id, obligation?.id, obligation?.contract?.id, receipt?.recordId]);
  const issues = [];
  const next = (code, label, ids) => {
    const sourceIds = readIds(ids);
    issues.push({ code, label, sourceIds: sourceIds.length ? sourceIds : [batch.id] });
  };
  if (!deliverableView) next('deliverable', '核对该批次关联的交付成果', [batch.id]);
  if (!obligation && deliverableView) {
    next('obligation', related.length ? '核对适用的合同义务' : '关联本次交付的合同义务', [deliverable.id]);
  }
  if (obligation) {
    if (!obligation.contract) next('contract', '核对实际关联的合同', [obligation.id]);
    else if (['草稿', '待签约'].includes(obligation.contract.status)) next('contractStatus', '补齐合同生效依据', [obligation.contract.id]);
    if (!obligation.clauseText) next('clause', '补充适用的合同条款', [obligation.id, obligation.contract?.id]);
    if (!obligation.acceptanceCriteria && !deliverableView.acceptanceCriteria) next('criteria', '补充适用的验收条件', [obligation.id, deliverable.id]);
    if (obligation.quantity == null || !obligation.unitCode) next('contractQuantity', '补齐合同约定数量及计量单位', [obligation.id]);
    if (batchView.unitCode && obligation.unitCode && batchView.unitCode !== obligation.unitCode) {
      next('unit', '核对批次和合同的计量单位', [batch.id, obligation.id]);
    }
  }
  if (batchView.quantity == null || batchView.quantity <= 0 || !batchView.unitCode) next('quantity', '补齐交付数量及计量单位', [batch.id]);
  const artifactIds = [...new Set([...list(batch.data.hasArtifact), ...list(batch.data.deliveredData)])].filter(id => byId.has(id));
  if (!artifactIds.length) next('artifacts', '补充本批交付成果或数据版本', [batch.id, deliverableView?.id]);
  if (!receipt) next('receipt', '选择客户签收原件', [batch.id]);
  const artifacts = readIds(artifactIds).map(id => ({ id, title: titleOf(byId.get(id)), type: byId.get(id).type }));

  const accepted = formalDeliveryAcceptance(live, batch);
  const acceptances = accepted.acceptances.filter(readable).map(record => {
    const [decisionId] = readIds([record.data.acceptanceDecision]);
    readIds([record.id]);
    return { id: record.id, title: titleOf(record), quantity: record.data.acceptedQuantity, unitCode: unitOf(record),
      scopeKey: record.data.acceptanceScopeKey || '', decisionId: decisionId || null };
  });
  const mayOperate = canWrite(user, batch, records);
  const actions = getActions(batch, live, user).map(({ id, label, applicable, enabled, reason }) => ({
    id, label, applicable: mayOperate && applicable, enabled: mayOperate && enabled, reason: mayOperate ? reason : '无此批次的办理权限',
  }));
  const references = [...sourceIds].map(id => ({ id, name: titleOf(byId.get(id)), type: byId.get(id).type }));
  return { id: randomUUID(), role: 'assistant', content: `已核对「${batchView.title}」的交付和验收依据。`, steps: [], references,
    deliveryCheck: { batch: batchView, deliverable: deliverableView, obligation, artifacts, receipt, acceptedQuantity: accepted.quantity,
      remainingQuantity: batchView.quantity == null ? null : batchView.quantity - accepted.quantity, acceptances, issues, actions },
  };
}
