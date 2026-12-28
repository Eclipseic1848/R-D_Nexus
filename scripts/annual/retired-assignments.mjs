// 仅预览可退出在办范围的年度安排。已完结、已由业务人员接手或已被引用的对象继续留在原处。
export function retiredAssignments(db, records, batch) {
  const active = records.filter(row => !row.archived && !row.deleted);
  const retired = new Set(records.filter(r => r.type === 'Person' && r.archived && !r.deleted).map(r => r.id));
  for (const { personId } of db.prepare('SELECT personId FROM users').iterate()) retired.delete(personId);
  if (!retired.size) return [];
  const pending = new Set(active.filter(r => r.type === 'ControlledConcept' && ['待处理', '进行中'].includes(r.data.nameZh))
    .map(r => r.id));
  const groups = new Map(active.filter(r => r.type === 'Task' && pending.has(r.data.currentStatus)
    && retired.has(r.data.ownedBy)).map(r => [r.id, [r]]));
  if (!groups.size) return [];
  for (const r of active) if (r.type === 'WorkAllocation') groups.get(r.data.workFor)?.push(r);

  const imported = new Set(), used = new Set();
  for (const row of db.prepare('SELECT a.subject, a.action, a.result, s.subject AS object FROM audit a LEFT JOIN audit_subjects s ON a.id=s.audit_id').iterate()) {
    if (row.subject === batch && row.action === 'plan.populate' && row.result === '成功') imported.add(row.object);
    else { used.add(row.subject); used.add(row.object); }
  }
  const original = row => row.data.isSynthetic === true && row.version === 1 && !row.frozen
    && row.data.sourcedFrom?.length === 1 && row.data.sourcedFrom[0] === batch
    && imported.has(row.id) && !used.has(row.id);
  const candidates = [...groups.values()].filter(([task, ...allocations]) => original(task)
    && allocations.every(r => original(r) && r.data.workAssignee === task.data.ownedBy));
  if (!candidates.length) return [];
  // 遍历引用一次。仅允许排期对所属任务的内部引用，其他引用均保留整组。
  const ids = new Set(candidates.flat().map(r => r.id));
  function visit(value) {
    if (typeof value === 'string' && ids.has(value)) used.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  }
  for (const { id, type, data } of active) {
    for (const [key, value] of Object.entries(data)) {
      if (key === 'entityId' || (key === 'workFor' && type === 'WorkAllocation' && ids.has(id))) continue;
      visit(value);
    }
  }
  for (const { json } of db.prepare('SELECT json FROM work_report_drafts UNION ALL SELECT json FROM assistant_threads').iterate())
    visit(JSON.parse(json));
  return candidates.filter(group => group.every(row => !used.has(row.id)))
    .map(([task, ...allocations]) => ({ task: task.id, allocations: allocations.map(r => r.id) }));
}
