import ontology from './ontology/ontology.json' with { type: 'json' };

const TODAY = '2026-11-10';
const node = (state, id) => state.nodes.find(item => item.id === id);
const revisionNode = (state, revision = state.currentRevision) => state.nodes.find(item => item.type === 'RequirementRevision' && item.revision === revision);
const edge = (source, relation, target) => ({ source, relation, target });
const ensure = (condition, message) => { if (!condition) throw new Error(message); };
const cleanText = (value, label, max = 180) => {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, `${label}不能为空，且不能超过${max}字`);
  return value.trim();
};
const typed = (state, type) => state.nodes.filter(item => item.type === type);
const relationLabel = id => ontology.relations.find(item => item.id === id)?.label || id;
const stamp = sequence => `${TODAY} ${String(10 + Math.floor(sequence / 60)).padStart(2, '0')}:${String(sequence % 60).padStart(2, '0')}`;

function appendHistory(state, title, detail) {
  state.sequence += 1;
  state.history.push({ id: `LOG-${state.sequence}`, title, detail, at: stamp(state.sequence) });
}

export function createDemo() {
  const title = '批量导出报告与客户模板适配';
  const state = {
    modelVersion: ontology.version, currentRevision: 2, sequence: 3,
    nodes: [
      { id: 'SRC-008', type: 'SourceRecord', label: '批量生成交付报告', reference: '客户A需求访谈纪要（演示）' },
      { id: 'REQ-017', type: 'Requirement', label: title, owner: '陈工', priority: '高优先级', due: '2026-11-13' },
      { id: 'REV-017-1', type: 'RequirementRevision', label: title, revision: 1, criteria: [{ id: 'export', label: '支持批量导出报告' }] },
      { id: 'REV-017-2', type: 'RequirementRevision', label: title, revision: 2, criteria: [{ id: 'export', label: '支持批量导出报告' }, { id: 'template', label: '支持客户模板适配' }] },
      { id: 'VER-012', type: 'ProductVersion', label: '报告平台 V1.2' },
      { id: 'PRJ-A', type: 'Project', label: '客户A交付项目' },
      { id: 'TASK-031', type: 'Task', label: '报告导出开发', revision: 2, status: '开发完成', owner: '陈工', reference: '报告导出开发成果（演示）' },
      { id: 'WORK-11010', type: 'WorkRecord', label: '陈工 · 11月10日', revision: 2, actor: '陈工', reference: '已提交开发成果', at: `${TODAY} 09:30` },
      { id: 'EV-001', type: 'TestEvidence', label: '第1版导出验证记录', revision: 1, criterionId: 'export', result: 'pass', reference: '导出验证记录 E-001（演示）', at: `${TODAY} 09:00` },
      { id: 'REUSE-001', type: 'ReuseDecision', label: '未变更导出条件的证据复用确认', revision: 2, criterionId: 'export', evidenceId: 'EV-001', actor: '研发负责人', reason: '第2版评审确认导出条件未变化，明确复用 E-001；不覆盖新增模板条件。' }
    ],
    edges: [
      edge('SRC-008', 'proposes', 'REV-017-1'), edge('SRC-008', 'proposes', 'REV-017-2'),
      edge('REV-017-1', 'revisionOf', 'REQ-017'), edge('REV-017-2', 'revisionOf', 'REQ-017'),
      edge('REV-017-1', 'targetsVersion', 'VER-012'), edge('REV-017-2', 'targetsVersion', 'VER-012'),
      edge('TASK-031', 'implements', 'REV-017-2'), edge('TASK-031', 'taskInProject', 'PRJ-A'),
      edge('WORK-11010', 'reportsOn', 'TASK-031'), edge('EV-001', 'verifies', 'REV-017-1'),
      edge('REUSE-001', 'reusesEvidence', 'EV-001'), edge('REUSE-001', 'appliesTo', 'REV-017-2')
    ],
    history: [
      { id: 'LOG-1', title: '形成第2版需求', detail: '新增客户模板适配条件，保留第1版内容和证据。', at: `${TODAY} 09:10` },
      { id: 'LOG-2', title: '确认未变更条件的证据复用', detail: '研发负责人确认 E-001 仅覆盖未变化的批量导出条件。', at: `${TODAY} 09:20` },
      { id: 'LOG-3', title: '开发任务已完成', detail: '陈工已提交开发成果；新增模板条件仍需验证。', at: `${TODAY} 09:30` }
    ]
  };
  state.nodes.forEach(item => { item.isSynthetic = true; });
  validateGraph(state);
  return state;
}

export function validateGraph(state) {
  const ids = new Set();
  for (const item of state.nodes) {
    ensure(!ids.has(item.id), `对象编号重复：${item.id}`);
    ids.add(item.id);
    const definition = ontology.classes.find(type => type.id === item.type);
    ensure(definition && !definition.viewOnly, `未知事实类型：${item.type}`);
  }
  for (const item of state.edges) {
    const definition = ontology.relations.find(rel => rel.id === item.relation);
    const source = node(state, item.source), target = node(state, item.target);
    ensure(definition && source && target, `关系或对象不存在：${item.relation}`);
    ensure(definition.from.includes(source.type) && definition.to.includes(target.type), `关系类型不匹配：${source.type} ${item.relation} ${target.type}`);
  }
  ensure(revisionNode(state), '当前需求修订不存在');
  for (const evidence of typed(state, 'TestEvidence')) {
    const revision = revisionNode(state, evidence.revision);
    ensure(revision?.criteria.some(item => item.id === evidence.criterionId), '证据引用了不存在的修订或验收条件');
    ensure(['pass', 'fail'].includes(evidence.result), '证据结果无效');
    const links = state.edges.filter(item => item.source === evidence.id && item.relation === 'verifies');
    ensure(links.length === 1 && links[0].target === revision.id, '证据关系与其修订不一致');
  }
  for (const reuse of typed(state, 'ReuseDecision')) {
    const evidence = node(state, reuse.evidenceId), revision = revisionNode(state, reuse.revision);
    ensure(evidence?.type === 'TestEvidence' && revision, '复用确认缺少证据或目标修订');
    ensure(state.edges.some(item => item.source === reuse.id && item.relation === 'reusesEvidence' && item.target === evidence.id)
      && state.edges.some(item => item.source === reuse.id && item.relation === 'appliesTo' && item.target === revision.id), '复用确认缺少有效关联');
  }
  return true;
}

function assessment(state) {
  const revision = revisionNode(state);
  const criteria = revision.criteria.map(criterion => {
    let evidence = typed(state, 'TestEvidence').filter(item => item.revision === revision.revision && item.criterionId === criterion.id).at(-1);
    let reuse;
    if (!evidence) {
      reuse = typed(state, 'ReuseDecision').find(item => item.revision === revision.revision && item.criterionId === criterion.id);
      const original = reuse && node(state, reuse.evidenceId);
      const originalCriterion = original && revisionNode(state, original.revision)?.criteria.find(item => item.id === criterion.id);
      if (original?.result === 'pass' && originalCriterion?.label === criterion.label) evidence = original;
    }
    return { ...criterion, passed: evidence?.result === 'pass', evidenceId: evidence?.id || null, evidence, reuseId: evidence && reuse?.id || null, reused: Boolean(evidence && reuse) };
  });
  const taskComplete = node(state, 'TASK-031').status === '开发完成' && node(state, 'TASK-031').revision === state.currentRevision;
  const ready = taskComplete && criteria.length > 0 && criteria.every(item => item.passed);
  const signature = JSON.stringify(criteria.map(item => [item.id, item.evidenceId, item.reuseId, item.evidence?.result]));
  const accepted = ready && typed(state, 'Acceptance').some(item => item.revision === state.currentRevision && item.signature === signature);
  return { criteria, taskComplete, ready, signature, accepted };
}

export function recordEvidence(state, input = {}) {
  validateGraph(state);
  const revision = revisionNode(state, input.revision);
  ensure(Number.isInteger(input.revision) && revision, '请选择存在的需求修订');
  const criterion = revision.criteria.find(item => item.id === input.criterionId);
  ensure(criterion, '请选择该修订中的验收条件');
  ensure(['pass', 'fail'].includes(input.result), '验证结果只能为通过或未通过');
  const reference = cleanText(input.reference, '证据来源');
  const latest = typed(state, 'TestEvidence').filter(item => item.revision === input.revision && item.criterionId === criterion.id).at(-1);
  if (latest?.result === input.result && latest.reference === reference) return state;
  const next = structuredClone(state), id = `EV-${next.sequence + 1}`;
  next.nodes.push({ id, type: 'TestEvidence', label: `第${input.revision}版 · ${criterion.label}`, revision: input.revision, criterionId: criterion.id, result: input.result, reference, at: stamp(next.sequence + 1), isSynthetic: true });
  next.edges.push(edge(id, 'verifies', revision.id));
  appendHistory(next, '登记验收证据', `第${input.revision}版「${criterion.label}」：${input.result === 'pass' ? '通过' : '未通过'}。来源：${reference}`);
  validateGraph(next);
  return next;
}

export function acceptRequirement(state, input = {}) {
  validateGraph(state);
  const actor = cleanText(input.actor, '确认人', 40), result = assessment(state);
  ensure(result.ready, '当前修订的任务与验收证据尚未齐全，不能确认验收');
  if (result.accepted) return state;
  const next = structuredClone(state), id = `ACCEPT-${next.sequence + 1}`;
  next.nodes.push({ id, type: 'Acceptance', label: `第${next.currentRevision}版验收确认`, revision: next.currentRevision, signature: result.signature, actor, at: stamp(next.sequence + 1), isSynthetic: true });
  next.edges.push(edge(id, 'accepts', revisionNode(next).id));
  appendHistory(next, '确认需求验收', `${actor}确认第${next.currentRevision}版需求满足全部验收条件；不代表产品正式发布。`);
  return next;
}

export function changeRequirement(state, input = {}) {
  validateGraph(state);
  const text = cleanText(input.text, '新增验收条件', 120), current = revisionNode(state);
  ensure(!current.criteria.some(item => item.label === text), '该验收条件已存在');
  const next = structuredClone(state), revision = state.currentRevision + 1, id = `REV-017-${revision}`;
  next.currentRevision = revision;
  next.nodes.push({ id, type: 'RequirementRevision', label: current.label, revision, criteria: [...structuredClone(current.criteria), { id: `criterion-${revision}`, label: text }], isSynthetic: true });
  next.edges.push(edge('SRC-008', 'proposes', id), edge(id, 'revisionOf', 'REQ-017'), edge(id, 'targetsVersion', 'VER-012'), edge('TASK-031', 'implements', id));
  Object.assign(node(next, 'TASK-031'), { revision, status: '待重新评估' });
  appendHistory(next, '确认需求变更', `形成第${revision}版，新增「${text}」。旧修订、证据和验收保留；新版需重新评估和验证。`);
  validateGraph(next);
  return next;
}

export function completeTask(state, input = {}) {
  validateGraph(state);
  const reference = cleanText(input.reference, '工作成果'), actor = cleanText(input.actor, '填报人', 40);
  const next = structuredClone(state), id = `WORK-${next.sequence + 1}`;
  Object.assign(node(next, 'TASK-031'), { revision: next.currentRevision, status: '开发完成', reference });
  next.nodes.push({ id, type: 'WorkRecord', label: `${actor} · 11月10日`, revision: next.currentRevision, actor, reference, at: stamp(next.sequence + 1), isSynthetic: true });
  next.edges.push(edge(id, 'reportsOn', 'TASK-031'));
  appendHistory(next, '登记任务完成', `${actor}提交第${next.currentRevision}版开发成果：${reference}。验收结果仍需单独确认。`);
  return next;
}

function detailFor(state, item) {
  const definition = ontology.classes.find(type => type.id === item.type);
  return {
    编号: item.id, 类型: definition?.label || item.type, 说明: definition?.description || '',
    ...(item.reference ? { 来源: item.reference } : {}),
    ...(item.revision ? { 修订: `第${item.revision}版` } : {}),
    ...(item.status ? { 状态: item.status } : {}),
    ...(item.actor ? { 经办人: item.actor } : {}),
    ...(item.reason ? { 确认理由: item.reason } : {}),
    关联记录: state.edges.filter(link => link.source === item.id || link.target === item.id).map(link => `${link.source} · ${relationLabel(link.relation)} · ${link.target}`).join('\n'),
    数据性质: '合成演示数据'
  };
}

export function getNode(state, id) {
  if (id === 'EVIDENCE-CURRENT') return getView(state).nodes.find(item => item.id === id);
  const item = node(state, id);
  return item ? { ...structuredClone(item), detail: detailFor(state, item) } : null;
}

export function getView(state) {
  validateGraph(state);
  const requirement = node(state, 'REQ-017'), revision = revisionNode(state);
  const result = assessment(state), work = typed(state, 'WorkRecord').at(-1);
  const status = result.accepted ? '已验收' : !result.taskComplete ? '待重新评估' : result.ready ? '待确认验收' : '待验收';
  const summary = result.accepted ? '当前修订已确认验收' : !result.taskComplete ? '需求已变更，任务待重新评估' : result.ready ? '证据已齐全，待确认验收' : '开发已完成，需求待验收';
  const nodes = ['SRC-008', revision.id, 'VER-012', 'TASK-031', 'PRJ-A', work.id].map(id => {
    const item = getNode(state, id);
    return { ...item, caption: item.type === 'RequirementRevision' ? `REQ-017 · 第${item.revision}版` : item.type === 'WorkRecord' ? item.reference : item.id, label: item.type === 'RequirementRevision' ? '批量导出与模板适配' : item.label };
  });
  nodes.push({ id: 'EVIDENCE-CURRENT', type: 'EvidenceSummary', label: `第${state.currentRevision}版验收记录`, caption: `${result.criteria.filter(item => item.passed).length}/${result.criteria.length} 项条件有通过证据`, status: result.criteria.every(item => item.passed) ? '证据齐全' : '待补充', viewOnly: true, detail: { 说明: '此节点汇总当前修订的证据，不代表一条已经存在的验收记录。', 修订: `第${state.currentRevision}版`, 状态: status, 关联记录: result.criteria.map(item => `${item.label}：${item.evidenceId || '缺少证据'}${item.reused ? '（已明确确认复用）' : ''}`).join('\n'), 数据性质: '合成演示数据的汇总视图' } });
  const shown = new Set(nodes.map(item => item.id));
  const edges = state.edges.filter(item => shown.has(item.source) && shown.has(item.target)).map(item => ({ ...item, label: relationLabel(item.relation), pending: false }));
  edges.push({ source: 'EVIDENCE-CURRENT', target: revision.id, relation: 'verifies', label: relationLabel('verifies'), pending: !result.criteria.every(item => item.passed), viewOnly: true });
  const impact = [];
  for (const link of state.edges.filter(item => item.relation === 'implements' && item.target === revision.id)) {
    const relatedTask = node(state, link.source);
    impact.push({ id: relatedTask.id, type: relatedTask.type, label: relatedTask.label, path: `${relatedTask.id} · ${relationLabel(link.relation)} · ${revision.id}` });
    for (const projectLink of state.edges.filter(item => item.source === relatedTask.id && item.relation === 'taskInProject')) {
      const project = node(state, projectLink.target);
      impact.push({ id: project.id, type: project.type, label: project.label, path: `${revision.id} · 实现任务 · ${relatedTask.id} · ${relationLabel(projectLink.relation)} · ${project.id}` });
    }
  }
  for (const link of state.edges.filter(item => item.source === revision.id && item.relation === 'targetsVersion')) {
    const version = node(state, link.target);
    impact.push({ id: version.id, type: version.type, label: version.label, path: `${revision.id} · ${relationLabel(link.relation)} · ${version.id}` });
  }
  const items = [{ state: result.taskComplete ? 'pass' : 'pending', label: result.taskComplete ? '开发任务已完成' : '开发任务待重新评估', detail: `TASK-031 · ${result.taskComplete ? '当前修订成果已提交' : '需确认新条件对应的实施工作'}` }, ...result.criteria.map(item => ({ state: item.passed ? 'pass' : 'pending', label: `${item.label}：${item.passed ? '已验证' : item.evidence ? '验证未通过' : '尚未验证'}`, detail: item.reused ? `第${item.evidence.revision}版证据 · ${item.reuseId} 已明确确认复用` : item.evidence ? `${item.evidence.id} · 第${item.evidence.revision}版 · ${item.evidence.reference}` : `第${state.currentRevision}版缺少对应验收证据` }))];
  return {
    requirement: { id: requirement.id, title: requirement.label, revision: state.currentRevision, owner: requirement.owner, priority: requirement.priority, product: node(state, 'VER-012').label, project: node(state, 'PRJ-A').label, due: requirement.due, status },
    criteria: result.criteria, nodes, edges,
    decision: { status, summary, items, rule: ontology.rules[0].description, ready: result.ready, accepted: result.accepted },
    history: structuredClone(state.history),
    impact,
    model: structuredClone(ontology)
  };
}
