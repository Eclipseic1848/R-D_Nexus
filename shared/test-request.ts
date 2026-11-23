type MaterialRecord = {
  id: string;
  type: string;
  data: Record<string, unknown>;
  archived?: boolean;
  deleted?: boolean;
  frozen?: boolean;
};

const ids = (value: unknown) => (Array.isArray(value) ? value : [value])
  .filter((id): id is string => typeof id === 'string' && id.length > 0);

export function testRequestMaterials(records: MaterialRecord[], versionId: string, planId: string, environmentId: string) {
  const byId = new Map(records.filter(item => !item.archived && !item.deleted).map(item => [item.id, item]));
  const get = (id: string, type: string) => {
    const item = byId.get(id);
    return item?.type === type ? item : undefined;
  };
  const version = get(versionId, 'ProductVersion');
  const plan = get(planId, 'TestPlan');
  const environment = get(environmentId, 'Environment');
  const revisionIds = [...new Set(ids(plan?.data.planRequirement))];
  const caseIds = [...new Set(ids(plan?.data.planCase))];
  const revisions = revisionIds.map(id => get(id, 'RequirementRevision')).filter(item => item != null);
  const cases = caseIds.map(id => get(id, 'TestCase')).filter(item => item != null);
  const name = (item: MaterialRecord) => item.data.nameZh || item.id;
  const missing: string[] = [];
  if (!version) missing.push('缺少产品版本');
  if (!plan) missing.push('请选择本版本的测试计划');
  else {
    if (!ids(plan.data.targetsVersion).includes(versionId)) missing.push('测试计划与提测版本不匹配');
    if (!ids(plan.data.ownedBy).some(id => get(id, 'Person'))) missing.push('测试计划缺少测试负责人');
    if (!revisionIds.length || revisions.length !== revisionIds.length) missing.push('测试计划缺少可核对的需求修订');
    if (revisions.some(item => ids(item.data.targetsVersion).length && !ids(item.data.targetsVersion).includes(versionId)))
      missing.push('测试计划包含其他版本的需求修订');
    if (!caseIds.length || cases.length !== caseIds.length) missing.push('测试计划缺少可核对的测试用例');
    if (cases.some(item => !ids(item.data.coversRequirement).length || ids(item.data.coversRequirement).some(id => !revisionIds.includes(id))))
      missing.push('测试用例覆盖的需求修订与计划不匹配');
    for (const revision of revisions) {
      if (!cases.some(item => ids(item.data.coversRequirement).includes(revision.id)))
        missing.push(`「${name(revision)}」缺少测试用例`);
    }
  }
  if (!environment) missing.push('请选择测试环境');
  else if (plan && !ids(plan.data.plannedEnvironment).includes(environment.id)) missing.push('测试环境不在测试计划范围内');
  return { version, plan, environment, revisions, cases, materialIds: [...revisionIds, ...caseIds], missing };
}

const resultCodes = ['Pass', 'Fail', 'Blocked'] as const;
type ResultCode = typeof resultCodes[number];

export function testRequestProgress(records: MaterialRecord[], request: MaterialRecord) {
  const live = records.filter(item => !item.archived && !item.deleted);
  const materials = new Set(ids(request.data.aboutEntity));
  const cases = live.filter(item => item.type === 'TestCase' && materials.has(item.id));
  const versionId = ids(request.data.targetsVersion)[0], environmentId = ids(request.data.plannedEnvironment)[0];
  const executions = new Map(live.filter(item => item.type === 'TestExecution' && item.frozen
    && item.data.executionRequest === request.id && item.data.executionPlan === request.data.requestPlan
    && ids(item.data.targetsVersion).includes(versionId) && item.data.testedIn === environmentId
    && item.data.actualEnd).map(item => [item.id, item]));
  const results = new Map<string, { id: string; code: ResultCode }>();
  for (const item of live) {
    if (item.type !== 'TestResult' || !item.frozen) continue;
    const caseId = ids(item.data.resultForCase)[0], execution = executions.get(ids(item.data.resultOfExecution)[0]);
    const code = resultCodes.find(value => value === item.data.resultCode);
    if (code && execution && materials.has(caseId) && ids(execution.data.executesCase).includes(caseId)
        && ids(execution.data.produces).includes(item.id)) results.set(caseId, { id: item.id, code });
  }
  const counts = { Pass: 0, Fail: 0, Blocked: 0, pending: 0 };
  for (const item of cases) counts[results.get(item.id)?.code || 'pending']++;
  return { cases, results, counts };
}
