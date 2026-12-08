const resultReaders = {
  'project.execution': reply => reply.execution?.risks?.map(({ id, assessment, suggestion }) => [id, assessment, suggestion]),
  'requirement.change-impact': reply => reply.changeImpact && [reply.changeImpact.baseline?.id, reply.changeImpact.candidate?.id,
    reply.changeImpact.summary, reply.changeImpact.suggestions],
  'inspection.rectify': reply => reply.inspectionRectification && [reply.inspectionRectification.finding?.id,
    reply.inspectionRectification.recommendation],
  'product-version-planning': reply => reply.copyText,
};

export const businessReplayCapabilities = Object.keys(resultReaders);
const result = (capability, reply) => [reply.content, resultReaders[capability](reply) ?? null];
const scope = user => [user.role, user.personId ?? null, user.managementOrgId ?? null];
const fingerprint = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

export function makeBusinessReplay({ capability, user, reply, records, sourceIds, digest }) {
  const ids = new Set(sourceIds);
  return { version: 1, scope: digest(scope(user)), output: digest(result(capability, reply)),
    sources: records.filter(record => ids.has(record.id)).map(record => [record.id, record.version]) };
}

export function noteBusinessReplayEdit(capability, reply, digest) {
  if (!reply.businessReplay || !businessReplayCapabilities.includes(capability)) return;
  const output = digest(result(capability, reply));
  if (output !== reply.businessReplay.output || reply.businessReplay.humanOutput) reply.businessReplay.humanOutput = output;
}

export function checkBusinessReplay({ capability, owner, reply, records, canRead, digest }) {
  const receipt = reply.businessReplay;
  if (receipt?.version !== 1 || !fingerprint(receipt.scope) || !fingerprint(receipt.output)
    || (Object.hasOwn(receipt, 'humanOutput') && !fingerprint(receipt.humanOutput))
    || !Array.isArray(receipt.sources) || !receipt.sources.length || receipt.sources.some(pair =>
      !Array.isArray(pair) || typeof pair[0] !== 'string' || !Number.isInteger(pair[1]))) return 'evidenceMissing';
  if (digest(result(capability, reply)) !== (receipt.humanOutput ?? receipt.output)) return 'storedResultChanged';
  if (!owner || digest(scope(owner)) !== receipt.scope) return 'permissionChanged';
  const byId = new Map(records.map(record => [record.id, record]));
  const active = record => record && !record.deleted && !record.archived;
  if (receipt.sources.some(([id]) => active(byId.get(id)) && !canRead(owner, byId.get(id), records))) return 'permissionChanged';
  if (receipt.sources.some(([id, version]) => !active(byId.get(id)) || byId.get(id).version !== version)) return 'sourcesChanged';
  return receipt.humanOutput ? 'humanEditedBasisMatched' : 'recordedBasisMatched';
}
