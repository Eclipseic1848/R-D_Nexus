import { shanghaiDate } from '../../shared/time/time.mjs';

const policyId = 'POLICY-KNOWLEDGE-READ';

type Row = { id: string; type: string; deleted?: boolean; archived?: boolean; data: Record<string, unknown> };
const live = (record: Row | undefined): record is Row => !!record && !record.deleted && !record.archived;

export const knowledgeReadGrant = (record: Row) => record.type === 'AccessGrant'
  && Array.isArray(record.data.policyOfGrant) && record.data.policyOfGrant.includes(policyId);

export function canReadSharedKnowledge(record: Row, personId: string | undefined, records: Row[]) {
  if (!personId || record.type !== 'KnowledgeItem' || !live(record)) return false;
  const grants = records.filter(grant => live(grant) && knowledgeReadGrant(grant)
    && grant.data.assignmentScope === record.id && grant.data.assignmentAgent === personId);
  if (!grants.length) return false;
  if (!records.some(item => live(item) && item.id === policyId && item.type === 'PermissionPolicy')) return false;
  const today = shanghaiDate();
  return grants.some(grant => {
    const { effectiveFrom, effectiveTo, currentStatus } = grant.data;
    return (typeof effectiveFrom !== 'string' || effectiveFrom <= today)
      && (typeof effectiveTo !== 'string' || today < effectiveTo)
      && records.some(status => live(status) && status.id === currentStatus
        && status.type === 'ControlledConcept' && status.data.nameZh === '已生效');
  });
}
