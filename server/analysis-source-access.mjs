const values = value => Array.isArray(value) ? value : value == null ? [] : [value];

export function analysisSourceAccess(store, canReadRecord) {
  function dependencies(value, visited = new Set()) {
    const ids = new Set(values(value?.knowledgeDependencies));
    const add = id => { ids.add(typeof id === 'string' && id ? id : null); };
    function fromEvidence(reference) {
      const id = reference?.sourceId;
      if (!id || typeof id !== 'string') return;
      if (reference.sourceRecordId || reference.sourceType === 'knowledge' || id.startsWith('knowledge-')) {
        add(reference.sourceRecordId || store.analysisKnowledgeRecordId(id.slice('knowledge-'.length)));
      } else if (id.startsWith('confirmed-')) {
        const recordId = id.slice('confirmed-'.length);
        add(recordId);
        if (!visited.has(recordId)) {
          visited.add(recordId);
          const origin = store.analysisOrigin(recordId);
          if (!origin) add(null);
          else for (const dependency of dependencies(origin, visited)) add(dependency);
        }
      }
    }
    for (const entry of values(value?.reuse?.knowledge)) add(entry.recordId || store.analysisKnowledgeRecordId(entry.id?.slice('knowledge-'.length)));
    const assessments = [...values(value?.analysis?.requirements), ...values(value?.assessment)];
    for (const assessment of assessments) for (const reference of values(assessment.evidence)) fromEvidence(reference);
    return [...ids];
  }

  function canRead(user, value, records, verified = new Set()) {
    for (const id of dependencies(value)) {
      if (!id) return false;
      if (verified.has(id)) continue;
      if (!canReadRecord(user, id, records)) return false;
      verified.add(id);
      if (!canRead(user, store.analysisOrigin(id), records, verified)) return false;
    }
    return true;
  }
  return { dependencies, canRead };
}
