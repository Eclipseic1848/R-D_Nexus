import assert from 'node:assert/strict';
import { seedRecords } from '../../server/fixtures/seed.mjs';

export const families = ['归档', '巡查', '投产', '交接', '回归', '核价', '迁移', '签收'];
export const key = (type, i) => `EVAL-${type}-${i}`;
const date = '2024-02-29';
const amount = i => 10.25 + i;
const criterion = i => `${families[i]}后可查看凭据`;
const taskList = i => Array.from({ length: i + 1 }, (_, n) => `核对${families[i]}第${n + 1}项原件`);

export function seedRegistered() {
  const records = seedRecords().filter(row => ['Person', 'ControlledConcept'].includes(row.type));
  for (const [i, title] of families.entries()) {
    const id = type => key(type, i);
    const add = (type, data, frozen = false, idType = type) => records.push({
      id: id(idType), type, frozen, archived: false, version: 1, createdAt: date, updatedAt: date,
      data: { entityId: id(idType), nameZh: title + idType, ownedBy: 'PERSON-MANAGER', isSynthetic: true, ...data },
    });
    add('Project', {});
    add('ProductVersion', { versionLabel: 'R' + i });
    add('Requirement', { targetsVersion: [id('ProductVersion')] });
    add('RequirementRevision', { revisionOfRequirement: id('Requirement'), versionLabel: 'R' + i, acceptanceCriteria: criterion(i) }, true);
    add('RequirementRevision', { revisionOfRequirement: id('Requirement'), supersedes: [id('RequirementRevision')], acceptanceCriteria: criterion(i) + '并可打印' }, false, 'Candidate');
    add('ChangeRequest', { aboutEntity: [id('Candidate')] });
    add('Task', { taskInProject: id('Project'), addressesRequirement: [id('Requirement')], currentStatus: 'STATUS-BLOCKED' });
    add('Inspection', { inspectionOf: [id('Project')] });
    add('InspectionFinding', { foundDuring: id('Inspection'), affects: [id('Task')] });
    add('ApplicationCase', { internalDueOn: date });
    add('TimePeriod', { periodStart: '2024-02-01', periodEnd: '2024-03-01' });
    add('Budget', { currentStatus: 'STATUS-CONFIRMED', amountFor: id('Project'), amountKind: '人工成本', inPeriod: id('TimePeriod'),
      amount: 100 + i, currency: 'CNY', taxBasis: '含税', accountingBasis: '项目核算' }, true);
    add('CostRecord', { currentStatus: 'STATUS-CONFIRMED', amountFor: id('Project'), confirmedDate: date, currency: 'CNY', amount: amount(i) }, true);
    add('Quote', { hasCustomer: id('Customer') });
    add('Contract', { hasCustomer: id('Customer') });
    add('Customer', {});
    add('Deliverable', { deliverableOf: id('Project') });
    add('DeliveryBatch', { quantity: i + 1, unitCode: '台', batchOf: id('Deliverable') });
    add('KnowledgeItem', { answerText: criterion(i) });
    add('Objective', {});
  }
  return records;
}

// 替身仅负责返回业务层所需的模型字段，查依据、核算、生成草稿与入库均由应用执行。
export async function modelResponse({ assistantId, tools, input }) {
  switch (assistantId) {
    case 'daily-worklog': return { value: { progress: input.progress, blockers: input.blockers } };
    case 'project-execution': return { value: { assessment: input.task.title + '受阻', suggestion: '核对任务负责人的最新进展' } };
    case 'requirement-change-impact': return { value: { summary: input.candidate.acceptanceCriteria,
      suggestions: Object.fromEntries(input.impactTypes.map(type => [type, '核对关联工作'])) } };
    case 'test-design': return { value: { cases: [{ title: input.requirement.title, steps: '完成办理后查看凭据',
      expected: input.scenarios[0].quote, quote: input.scenarios[0].quote }] } };
    case 'inspection-rectification': return { value: { title: input.finding.title, requirements: '补齐原件', verification: '逐项对照原件' } };
    case 'business-discussion': {
      const evidence = await tools.find(tool => tool.name === 'read_business_check').execute({});
      const source = evidence.references[0];
      const prefix = input.已有对话.length ? '沿用上轮依据' : '本轮核对依据';
      return { value: { answer: prefix + source.name, sourceIds: [source.id] } };
    }
    case 'knowledge-search': {
      const { passages } = await tools.find(tool => tool.name === 'read_knowledge_source').execute({ recordId: input.context.recordId });
      const passage = passages.find(row => row.text?.includes('可查看凭据') || row.excerpt?.includes('可查看凭据'));
      assert.ok(passage, '原文段落缺失');
      return { value: { status: 'answered', answer: passage.excerpt ?? passage.text, sourceIds: [passage.id] } };
    }
    default: throw new Error('评测模型未配置此执行器');
  }
}

export const registeredContexts = {
  'requirement.draft': 'Project', 'project.tasks': 'Project', 'daily.compose': 'Task', 'version.check': 'ProductVersion',
  'requirement.impact': 'Requirement', 'ops.brief': null, 'application.deadlines': 'ApplicationCase', 'cost.period': 'Project',
  'contract.quote-diff': 'Quote', 'knowledge.search': 'KnowledgeItem', 'test.design': 'RequirementRevision',
  'delivery.check': 'DeliveryBatch', 'project.execution': 'Project', 'requirement.change-impact': 'ChangeRequest',
  'inspection.rectify': 'InspectionFinding', 'cost.check': 'Project',
};
export function example(taskType, i) {
  const fields = {
    'requirement.draft': { acceptanceCriteria: criterion(i) }, 'project.tasks': { taskTitles: taskList(i).join('\n') },
    'daily.compose': { effortValue: i + 0.5, reportedDate: date },
    'cost.period': { periodStart: date, periodEnd: date }, 'project.execution': { taskId: key('Task', i) },
  };
  return { capabilityId: taskType, message: `请核对${families[i]}记录`, fields: fields[taskType] ?? {},
    ...(registeredContexts[taskType] && { contextId: key(registeredContexts[taskType], i) }), ...(taskType === 'daily.compose' && { compose: true }) };
}

export function checkReply(taskType, i, request, reply) {
  const ref = type => assert.ok(reply.references.some(item => item.id === key(type, i)), '缺少来源 ' + type);
  switch (taskType) {
    case 'requirement.draft': {
      const [operation] = reply.proposal.operations;
      assert.equal(operation.type, 'Requirement');
      assert.equal(operation.data.description, request.message.trim());
      assert.equal(operation.data.acceptanceCriteria, request.fields.acceptanceCriteria);
      break;
    }
    case 'project.tasks': {
      const titles = request.fields.taskTitles.split(/\r?\n/u).map(line => line.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/u, ''));
      assert.deepEqual(reply.proposal.operations.map(item => item.data.nameZh), titles);
      assert.ok(reply.proposal.operations.every(item => item.type === 'Task' && item.data.taskInProject === request.contextId));
      break;
    }
    case 'daily.compose': {
      const [entry] = reply.proposal.operations;
      assert.equal(entry.type, 'WorkLog');
      assert.equal(entry.data.effortValue, Number(request.fields.effortValue));
      assert.equal(entry.data.reportedDate, request.fields.reportedDate);
      assert.equal(entry.data.workFor, request.contextId);
      break;
    }
    case 'version.check': assert.equal(reply.versionRelease.version.id, request.contextId); assert.equal(reply.versionRelease.version.versionLabel, 'R' + i); assert.equal(reply.versionRelease.ready, false); break;
    case 'requirement.impact': ref('Task'); ref('RequirementRevision'); break;
    case 'ops.brief': assert.match(reply.operationsBrief.overview, /目标 8 项，在管项目 8 项/u); ref('Objective'); break;
    case 'application.deadlines': ref('ApplicationCase'); assert.ok(reply.content.includes(date)); break;
    case 'cost.period': ref('CostRecord'); assert.ok(reply.content.includes('已确认成本 ' + amount(i).toFixed(2))); break;
    case 'contract.quote-diff': ref('Quote'); ref('Contract'); assert.match(reply.content, /可见报价行 0 条，合同义务 0 条/u); break;
    case 'knowledge.search': assert.equal(reply.knowledgeCitations[0].recordId, request.contextId); assert.ok(reply.content.includes(criterion(i))); break;
    case 'test.design': {
      const [entry] = reply.proposal.operations;
      assert.equal(entry.type, 'TestCase'); assert.deepEqual(entry.data.coversRequirement, [request.contextId]);
      assert.equal(reply.testDesign.cases[0].quote, criterion(i)); break;
    }
    case 'delivery.check': assert.equal(reply.deliveryCheck.remainingQuantity, i + 1); assert.equal(reply.deliveryCheck.acceptedQuantity, 0); ref('Deliverable'); break;
    case 'project.execution': assert.equal(reply.execution.risks[0].id, request.fields.taskId); assert.equal(reply.execution.risks[0].blocked, true); break;
    case 'requirement.change-impact': assert.equal(reply.changeImpact.baseline.id, key('RequirementRevision', i)); assert.equal(reply.changeImpact.candidate.id, key('Candidate', i)); ref('Task'); break;
    case 'inspection.rectify': assert.equal(reply.inspectionRectification.finding.id, request.contextId); ref('Inspection'); ref('Task'); break;
    case 'cost.check': assert.equal(reply.costCheck.scope.id, request.contextId); assert.equal(reply.costCheck.budget.amount, 100 + i); ref('TimePeriod'); break;
    default: throw new Error('新能力缺少业务断言 ' + taskType);
  }
}
