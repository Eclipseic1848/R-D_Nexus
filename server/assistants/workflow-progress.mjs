import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';

// 办理回执取自本轮实际得到的结果，只展示业务类别、条数和核对结论。
export function recordReviewSources(progress, { assistantId, input }) {
  if (!progress) return;
  if (assistantId === 'project-execution') {
    progress.recordStep('已定位所选任务的排期依据', {
      source: '项目任务、关联里程碑和巡检发现', action: '按所选任务筛出与本轮判断有关的记录',
      result: `本次提交核对的材料包含 ${input.task.milestones.length} 个关联里程碑和 ${input.task.findings.length} 条巡检发现`,
    });
  } else if (assistantId === 'test-design') {
    progress.recordStep('已从需求修订提取验收情形', {
      source: '当前修订的验收条件原文', action: '从原文拆出需要分别验证的情况', result: `列出 ${input.scenarios.length} 个验收情形，供拟订用例时逐项核对`,
    });
  } else if (assistantId === 'requirement-change-impact') {
    progress.recordStep('已取得变更涉及的原修订和新修订', {
      source: '变更申请关联的需求修订', action: '沿替代关系取回两版需求的说明和验收条件',
      path: '变更申请 → 拟生效修订 → 被替代的原修订', result: '已将两版内容和变更原因列入本轮核对资料',
    });
  } else if (assistantId === 'inspection-rectification') {
    progress.recordStep('已从巡检发现取得整改依据', {
      source: '巡检发现与所属巡检记录', action: '查找本次发现登记的证据和受影响对象',
      result: `查到 ${input.evidence.length} 项证据和 ${input.affected.length} 个受影响对象`,
    });
  }
}

export function recordReviewChecks(progress, reply) {
  if (!progress) return;
  const { execution, changeImpact, testDesign, inspectionRectification, deliveryCheck, costCheck } = reply;
  if (execution) {
    const risk = execution.risks[0];
    progress.recordStep('已核对所选任务的风险依据', {
      source: '项目、所选风险任务、关联日报和问题记录',
      action: '按任务查找已登记的进展和受影响的问题，整理风险判断与跟进建议',
      ...(risk.logs.length && { path: '项目 → 所属任务 → 填报该任务的日报' }),
      result: `本次任务关联 ${risk.logs.length} 条日报，引用了 ${risk.issueIds.length} 条问题记录。跟进安排待确认`,
    });
  } else if (changeImpact) {
    const types = { Task: '任务', TestCase: '测试用例', Deliverable: '交付物', ContractObligation: '合同义务' };
    const counts = Object.entries(types).map(([type, label]) => label + ' ' + changeImpact.impacts.filter(item => item.type === type).length + ' 项');
    progress.recordStep('已比对需求的两版修订并追查影响', {
      source: '变更申请、需求、原修订和拟生效修订', path: '变更申请 → 涉及的需求修订 → 被替代的原修订',
      action: '比对范围和验收条件，沿已登记的关系找受影响对象', result: counts.join('、'),
    });
  } else if (testDesign) {
    const { cases, scenarios = [], revision } = testDesign;
    const covered = new Set(cases.flatMap(item => item.quote && revision?.acceptanceCriteria?.includes(item.quote)
      ? verifiedCaseEvidence(item.coverage, item.steps, item.expected, scenarios).map(row => row.scenarioId) : []));
    const gaps = scenarios.length - covered.size;
    progress.recordStep('已将测试用例逐项对回验收条件', {
      source: '当前需求修订的验收原文、用例步骤和预期结果',
      action: '核对用例引文和操作步骤，统计有对应步骤和预期结果的验收情形',
      path: '需求 → 对应修订 → 验收条件',
      result: `生成 ${testDesign.cases.length} 条用例草稿。${scenarios.length} 个验收情形中有 ${covered.size} 个已对应到用例`
        + (gaps ? `，另有 ${gaps} 个待补充操作步骤或预期结果依据` : ''),
    });
  } else if (inspectionRectification) {
    progress.recordStep('已核对巡检发现的影响和整改依据', {
      source: '巡检记录、巡检发现、受影响对象和登记的证据',
      action: '将发现与所属巡检核对，整理整改要求和复验事项', path: '巡检发现 → 所属巡检记录',
      result: `核对 ${inspectionRectification.affected.length} 个受影响对象、${inspectionRectification.evidence.length} 项证据，拟定 1 份整改草稿`,
    });
  } else if (deliveryCheck) {
    progress.recordStep('已核对交付成果与签收依据', {
      source: '所选交付批次、成果、合同义务和签收记录',
      action: '检查交付数量、计量单位、交付成果和验收依据',
      ...(deliveryCheck.deliverable && { path: '交付批次 → 所属交付物' }),
      result: `查到 ${deliveryCheck.artifacts.length} 项成果、${deliveryCheck.acceptances.length} 条验收记录，还有 ${deliveryCheck.issues.length} 项待核对`,
    });
  } else if (costCheck) {
    progress.recordStep('已核对投入工时和计价依据', {
      source: '核算对象、关联日报、适用费率和预算',
      action: '逐条检查投入工时和适用单价，判断是否具备与预算比较的条件',
      ...(costCheck.rows.some(row => row.task) && { path: '投入明细 → 已确认日报 → 日报所属任务' }),
      result: `核对 ${costCheck.rows.length} 条投入明细，发现 ${costCheck.issues.length} 项待核对事项。${costCheck.difference == null ? '本轮未算出预算差额' : '已算出预算差额'}`,
    });
  }
}
