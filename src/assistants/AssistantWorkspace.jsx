import ComposerAction from './ComposerAction.tsx';
import { assistantDraftForms, restoreAssistantDraft } from '../../shared/assistants/draft-forms.mjs';
import AssistantReplyBody from './AssistantReplyBody.tsx';
import { LoadedSkills, useConversationSkills, useSkillReceiptFocus } from '../skills/TurnSkillPicker.tsx';
import { FollowUpInput } from './FollowUpInput.tsx';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { assistantPurposeProps } from './assistant-purpose.js';
import { ArrowRight, ArrowUpRight, Check, CheckCircle2, ChevronRight, ClipboardList, FileText, FolderOpen, LoaderCircle, Plus, RefreshCw, SendHorizontal, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { api, dateText, isA, newRequestId, shanghaiDate, titleOf } from '../api/api';
import { contractCounterparts } from '../../shared/sales/contract-comparison.ts';
import { discussionCapabilities } from '../../shared/assistants/discussion-capabilities.mjs';
import { projectTaskTitles } from '../../shared/projects/project-task-titles.mjs';
import { verifiedCaseEvidence } from '../../shared/quality/test-design-coverage.ts';
import { CostCheck, CostCheckInput } from '../finance/CostCheck.tsx';
import { DeliveryAcceptance, DeliveryCheckInputs } from '../quality/DeliveryAcceptance.tsx';
import { InspectionEvidence, InspectionRectificationForm } from '../quality/InspectionRectification';
import { releaseTestPlans, releaseTestStatus, VersionReleaseChecklist } from '../products/VersionReleaseChecklist';
import OperationsBrief from '../operations/OperationsBrief';
import ConversationDelete from '../conversations/ConversationDelete.tsx';
import { ConversationTitle, HistoryHeading } from '../conversations/ConversationHistory.tsx';
import { ConversationDraftContext, createConversationDrafts } from '../conversations/conversation-drafts.ts';
import { readDraft, writeDraft } from '../work-reports/report-draft.ts';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from './AssistantStream.jsx';
import AssistantReplyActions from './AssistantReplyActions.tsx';
import './assistant-workspace.css';

const active = record => record && !record.archived && !record.deleted && !record.deletedAt;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const adjustmentKey = (userId, threadId) => `assistant-adjustment:${userId}:${threadId}`;
const fieldLabels = { nameZh: '名称', description: '业务内容', acceptanceCriteria: '验收条件', ownedBy: '负责人', taskInProject: '所属项目', workAssignee: '填报人员', workFor: '关联工作', effortValue: '实际投入', effortUnit: '投入单位', reportedDate: '工作日期', aboutEntity: '关联业务对象' };
const needsDescription = capability => ['requirement.draft', 'daily.compose', 'knowledge.search'].includes(capability?.id);
const businessQueries = ['knowledge.search', 'contract.quote-diff', 'application.deadlines', 'cost.period', 'ops.brief'];
const executionCapability = 'project.execution';
const changeImpactCapability = 'requirement.change-impact';
const testDesignCapability = 'test.design';
const releaseCheckCapability = 'version.check';
const inspectionCapability = 'inspection.rectify';
const deliveryCheckCapability = 'delivery.check';
const deliveryCheckTitle = '交付验收与合同义务助手';
const costCheckCapability = 'cost.check';
const costCheckTitle = '投入成本核对助手';
const releaseCheckLabel = '检查发布准备';
const reviewLabels = { [executionCapability]: '核对项目进展', [changeImpactCapability]: '核对变更影响', [testDesignCapability]: '拟订测试用例',
  'contract.quote-diff': '开始核对', 'application.deadlines': '查询期限',
  'cost.period': '查询期间成本', 'ops.brief': '查看本月经营简报',
  [releaseCheckCapability]: releaseCheckLabel, [inspectionCapability]: '拟订整改与复验', [deliveryCheckCapability]: '核对交付验收', [costCheckCapability]: '核对投入成本' };
const changeImpactTypes = { Task: '任务', TestCase: '测试用例', Deliverable: '交付项', ContractObligation: '合同义务' };
const executionTaskOf = thread => thread?.capabilityId === executionCapability
  ? thread.messages.findLast(item => item.execution?.risks.length === 1)?.execution.risks[0] : undefined;
const deliveryCheckOf = thread => thread?.capabilityId === deliveryCheckCapability
  ? thread.messages.findLast(item => item.deliveryCheck)?.deliveryCheck : undefined;
const costCheckOf = thread => thread?.capabilityId === costCheckCapability
  ? thread.messages.findLast(item => item.costCheck)?.costCheck : undefined;

export function restoredCostPeriod(answer, projectId) {
  const project = answer?.references?.find(item => item.id === projectId);
  if (!project) return;
  if (answer.costPeriod) return answer.costPeriod;
  const heading = '「' + project.name + '」';
  if (!answer.content?.startsWith(heading)) return;
  const dates = /^(?:在 )?(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2}) (?:的期间成本：|没有已确认的成本或预算记录。)/u.exec(answer.content.slice(heading.length));
  if (dates) return { periodStart: dates[1], periodEnd: dates[2] };
}

function threadTitle(thread) {
  if (thread.capabilityId === 'cost.period') {
    const answer = thread.messages.findLast(item => item.role === 'assistant');
    const project = answer?.references?.find(item => item.id === thread.contextId);
    const dates = restoredCostPeriod(answer, thread.contextId);
    if (dates) return project.name + ' · ' + dates.periodStart + ' 至 ' + dates.periodEnd;
  }
  if (thread.capabilityId === 'ops.brief' && thread.createdAt) return shanghaiDate(thread.createdAt).slice(0, 7) + ' 经营简报';
  if (thread.capabilityId === 'contract.quote-diff' || thread.capabilityId === 'application.deadlines') {
    const sources = thread.messages.findLast(item => item.role === 'assistant')?.references || [];
    if (thread.capabilityId === 'contract.quote-diff') {
      const quotes = sources.filter(item => item.type === 'Quote');
      const contracts = sources.filter(item => item.type === 'Contract');
      if (quotes.length === 1 && contracts.length === 1) return quotes[0].name + ' · ' + contracts[0].name;
    } else {
      const application = sources.find(item => item.id === thread.contextId);
      if (application) return application.name + ' · 申报期限';
      if (!thread.contextId && thread.title === reviewLabels['application.deadlines']) return '全部申报期限';
    }
  }
  const delivery = deliveryCheckOf(thread);
  if (delivery) return delivery.receipt ? `签收依据 · ${delivery.receipt.name}` : '未确认签收原件';
  return costCheckOf(thread)?.budget?.title || executionTaskOf(thread)?.title || thread.title || '工作任务';
}

export function assistantContexts(capability, records, catalog) {
  if (!capability) return [];
  return records.filter(record => active(record) && capability.contextTypes?.some(type => isA(catalog, record.type, type))
    && (capability.readOnly || [testDesignCapability, costCheckCapability].includes(capability.id) || record.canEdit !== false)
    && (!capability.contextIds || capability.contextIds.includes(record.id)));
}

export function initialAssistantCapability(capabilities, context, catalog) {
  const preferred = context && (context.type === 'ChangeRequest' ? changeImpactCapability : context.type === 'ProductVersion' ? 'version.check' : isA(catalog, context.type, 'Requirement') || context.type === 'RequirementRevision' ? 'requirement.impact' : isA(catalog, context.type, 'Project') ? 'project.tasks' : isA(catalog, context.type, 'Task') ? 'daily.compose' : '');
  return capabilities.find(item => item.id === preferred) || capabilities[0];
}

export function prepareAssistantRequest(capability, contextId, message, fields, records, catalog) {
  if (!capability) throw new Error('请选择要办理的事项。');
  const daily = capability.id === 'daily.compose';
  const content = message?.trim() || '';
  const blockers = daily ? fields.blockers?.trim() || '' : '';
  if (needsDescription(capability) && !content && !blockers) throw new Error(daily ? '请填写工作进展或遇到的阻塞。' : '请填写问题或需求描述。');
  if (content.length > 6000) throw new Error('正文不能超过6000字。');
  if (!contextId && !capability.optionalContext) throw new Error(daily ? '请选择填报任务。' : '请选择业务对象。');
  if (contextId && !assistantContexts(capability, records, catalog).some(record => record.id === contextId)) throw new Error('请从列表重新选择适用的业务对象。');
  const data = {};
  const messageField = assistantDraftForms[capability.id]?.messageField;
  for (const field of capability.fields || []) {
    let value = daily && field.key === 'reportedDate' ? fields.reportedDate || shanghaiDate() : fields[field.key];
    if (field.key === messageField && (value == null || value === '')) value = content;
    if (value == null || String(value).trim() === '') {
      if (field.required) throw new Error(`请填写${field.label}。`);
      continue;
    }
    if (field.type === 'number') {
      if (!Number.isFinite(Number(value))) throw new Error(`${field.label}须为有效数字。`);
      data[field.key] = Number(value);
    } else if (field.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new Error(`${field.label}不是有效日期。`);
      data[field.key] = value;
    } else data[field.key] = String(value).trim();
    if (field.type === 'reference' && !records.some(record => active(record) && record.id === value && (!field.targetType || isA(catalog, record.type, field.targetType)))) throw new Error(`${field.label}不存在或不可用。`);
  }
  if (daily) {
    if (!(data.effortValue > 0 && data.effortValue <= 24)) throw new Error('实际投入须大于0且不超过24小时。');
    if (blockers) data.blockers = blockers;
  }
  if (capability.id === 'project.tasks') {
    const titles = projectTaskTitles(String(data.taskTitles || ''));
    if (!titles.length || titles.length > 20 || titles.some(title => title.length > 120)) throw new Error('每行填写一项任务，一次1至20项，每项名称不超过120字。');
    if (new Set(titles).size !== titles.length) throw new Error('任务名称存在重复，请先核对逐行任务清单。');
  }
  if (capability.id === 'cost.period' && data.periodStart > data.periodEnd) throw new Error('期间开始日期不能晚于结束日期。');
  if (capability.id === executionCapability) {
    if (!fields.taskId) throw new Error('请选择要核对的风险任务。');
    data.taskId = fields.taskId;
  }
  if (capability.id === deliveryCheckCapability) {
    if (fields.obligationId) data.obligationId = fields.obligationId;
    if (fields.receiptFileId) data.receiptFileId = fields.receiptFileId;
  }
  if (capability.id === costCheckCapability) {
    if (!fields.budgetId && !content) throw new Error('请选择已确认预算。');
    if (fields.budgetId) data.budgetId = fields.budgetId;
  }
  if (capability.id === 'contract.quote-diff') {
    const choices = contractCounterparts(records.find(item => item.id === contextId), records);
    const id = fields.counterpartId || (choices.length === 1 ? choices[0].id : '');
    if (choices.length > 1 && !id) throw new Error('请选择要核对的另一份单据。');
    if (id && !choices.some(item => item.id === id)) throw new Error('请重新选择同一客户的单据。');
    if (id) data.counterpartId = id;
  }
  return { capabilityId: capability.id, ...(contextId ? { contextId } : {}), ...(daily && { compose: true }),
    message: daily ? content : content || reviewLabels[capability.id] || capability.label, fields: data };
}

export function assistantProposalFields(operation, catalog) {
  const order = ['nameZh', 'description', 'acceptanceCriteria', 'taskInProject', 'workFor', 'ownedBy', 'workAssignee', 'reportedDate', 'effortValue', 'effortUnit', 'aboutEntity'];
  const hidden = ['entityId', 'isSynthetic'];
  return Object.entries(operation.data || {}).filter(([key, value]) => !hidden.includes(key) && value != null).sort(([left], [right]) => (order.includes(left) ? order.indexOf(left) : 99) - (order.includes(right) ? order.indexOf(right) : 99)).map(([key, value]) => ({ key, label: fieldLabels[key] || catalog.attributes[key]?.name || catalog.relations[key]?.name || '补充信息', value, reference: Boolean(catalog.relations[key]) }));
}

export { restoreAssistantDraft as proposalAdjustment };

function ExecutionEvidence({ execution, findings, open }) {
  if (!execution.risks.length && !execution.milestones.length) return null;
  const link = record => <button type="button" className="aw-execution-link" onClick={() => open(record.id)}>{record.title}<ArrowUpRight size={12} /></button>;
  return <section className="aw-execution" aria-label="项目进展与风险">
    {!!execution.risks.length && <header><h3>延期与受阻任务</h3><small>截至 {execution.asOf}</small></header>}
    {execution.risks.map(risk => <article className="aw-execution-risk" key={risk.id}>
      <div className="aw-execution-record">{link(risk)}<span>{[risk.delayed && '已延期', risk.status].filter(Boolean).join(' · ')}</span></div>
      {risk.plannedEnd && <small>计划完成 · {risk.plannedEnd}</small>}
      {risk.assessment && <AssistantReplyBody text={risk.assessment} />}
      {findings.map(finding => <div className="aw-execution-record" key={finding.id}><span>巡检发现</span>{link({ id: finding.id, title: finding.name })}</div>)}
      {!!risk.logs.length && <details className="aw-execution-logs" open={risk.logs.length === 1}>
        <summary>实际进展</summary>
        <ul>{risk.logs.map(log => <li key={log.id}>
          <div className="aw-execution-record">{link(log)}<span>{[log.reportedDate, log.status].filter(Boolean).join(' · ')}</span></div>
          {log.description && <p>{log.description}</p>}
        </li>)}</ul>
      </details>}
    </article>)}
    {!!execution.milestones.length && <section className="aw-execution-milestones" aria-label="项目里程碑">
      <h3>项目里程碑</h3>
      <ul>{execution.milestones.map(item => <li key={item.id} className="aw-execution-record">
        {link(item)}<span>{[item.plannedEnd, item.status].filter(Boolean).join(' · ')}</span>
      </li>)}</ul>
    </section>}
  </section>;
}

function FollowUpInputs({ suggestion, owners, assignment }) {
  return <>
    <label className="aw-field aw-field-wide"><span>跟进措施</span><textarea aria-label="跟进措施" name="description" rows={3} maxLength={2000} defaultValue={assignment?.description ?? suggestion} required /></label>
    <label className="aw-field"><span>跟进负责人</span><select aria-label="跟进负责人" name="ownerId" defaultValue={assignment?.ownerId || ''} required>
      <option value="">请选择负责人</option>
      {owners.map(owner => <option key={owner.id} value={owner.id}>{owner.title}</option>)}
    </select></label>
    <label className="aw-field"><span>完成期限</span><input aria-label="完成期限" name="plannedEnd" type="date" defaultValue={assignment?.plannedEnd || ''} required /></label>
  </>;
}

function ExecutionFollowUp({ execution, formId, busy, onSubmit }) {
  const [risk] = execution.risks;
  return <form id={formId} className="aw-execution-follow-up" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSubmit({ followUp: {
      taskId: risk.id, title: `跟进 ${risk.title}`.slice(0, 160), description: fields.get('description'),
      ownerId: fields.get('ownerId'), plannedEnd: fields.get('plannedEnd'),
    } });
  }}>
    <fieldset className="aw-capability-fields" disabled={busy}>
      <div className="aw-field aw-field-wide"><span>风险任务</span>{risk.title}</div>
      <FollowUpInputs suggestion={risk.suggestion} owners={execution.owners} />
    </fieldset>
  </form>;
}

function ChangeImpactEvidence({ impact, references, message, open }) {
  const names = new Map(references.map(item => [item.id, item.name]));
  const link = (id, title = names.get(id)) => title && <button type="button" className="aw-execution-link" onClick={() => open(id)}>{title}<ArrowUpRight size={12} /></button>;
  const revision = (label, item) => <article>
    <h4>{label}{item.versionLabel && <small> · {item.versionLabel}</small>}</h4>
    {link(item.id, item.title)}
    {item.description && <p>{item.description}</p>}
    {item.acceptanceCriteria && <dl><dt>验收条件</dt><dd>{item.acceptanceCriteria}</dd></dl>}
  </article>;
  return <>
    <section className="aw-execution" aria-label="修订对照">
      <header><h3>修订对照</h3>{link(impact.requirement.id, impact.requirement.title)}</header>
      <div className="aw-change-revisions">
        {revision('变更前修订', impact.baseline)}
        {revision('拟变更修订', impact.candidate)}
      </div>
    </section>
    {impact.impacts.length > 0 && <section className="aw-execution" aria-label="影响对象与依据">
      <header><h3>影响对象与依据</h3></header>
      {impact.summary && impact.summary !== message && <div className="aw-execution-risk"><AssistantReplyBody text={impact.summary} /></div>}
      {Object.entries(changeImpactTypes).map(([type, label]) => {
        const items = impact.impacts.filter(item => item.type === type);
        if (!items.length) return null;
        return <article key={type} className="aw-execution-risk">
          <h4>{label}</h4>
          <ul>{items.map(item => <li key={item.id}>
            {link(item.id, item.title)}
            <ul className="aw-change-paths">{item.evidence.map(path => <li key={`${path.fromId}:${path.relation}:${path.toId}`}>
              {path.fromId === item.id ? item.title : link(path.fromId)}
              <span>{path.label}</span>
              {path.toId === item.id ? item.title : link(path.toId)}
            </li>)}</ul>
          </li>)}</ul>
          {impact.suggestions[type] && <div className="aw-change-suggestion"><b>跟进建议</b><AssistantReplyBody text={impact.suggestions[type]} /></div>}
        </article>;
      })}
    </section>}
  </>;
}

function ChangeImpactFollowUp({ impact, formId, busy, onSubmit }) {
  const [projectId, setProjectId] = useState(impact.assignment?.projectId ?? (impact.projects.length === 1 ? impact.projects[0].id : ''));
  const [sourceId, setSourceId] = useState(impact.assignment?.sourceId ?? (impact.impacts.length === 1 ? impact.impacts[0].id : ''));
  const project = impact.projects.find(item => item.id === projectId);
  const source = impact.impacts.find(item => item.id === sourceId);
  return <form id={formId} className="aw-execution-follow-up" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSubmit({ followUp: {
      projectId, sourceId, title: `跟进 ${source.title}`.slice(0, 160), description: fields.get('description'),
      ownerId: fields.get('ownerId'), plannedEnd: fields.get('plannedEnd'),
    } });
  }}>
    <fieldset className="aw-capability-fields" disabled={busy}>
      <label className="aw-field aw-field-wide"><span>关联项目</span><select name="projectId" aria-label="关联项目" value={projectId} required onChange={event => setProjectId(event.target.value)}>
        <option value="">请选择项目</option>
        {impact.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <label className="aw-field aw-field-wide"><span>跟进依据</span><select name="sourceId" aria-label="跟进依据" value={sourceId} required onChange={event => setSourceId(event.target.value)}>
        <option value="">请选择依据</option>
        {impact.impacts.map(item => <option key={item.id} value={item.id}>{changeImpactTypes[item.type]} · {item.title}</option>)}
      </select></label>
      {project && source && <FollowUpInputs key={`${projectId}:${sourceId}`} suggestion={impact.suggestions[source.type] || ''} owners={project.owners}
        assignment={impact.assignment?.sourceId === sourceId && impact.assignment.projectId === projectId ? impact.assignment : undefined} />}
    </fieldset>
  </form>;
}

function TestDesignSource({ design, open }) {
  return <section className="aw-execution" aria-label="用例设计来源">
    <header><h3>用例设计来源</h3></header>
    <div className="aw-execution-risk">
      {[design.requirement, design.revision].map(item => <div key={item.id} className="aw-execution-record">
        <button type="button" className="aw-execution-link" onClick={() => open(item.id)}>{item.title}<ArrowUpRight size={12} /></button>
        {item.versionLabel && <span>{item.versionLabel}</span>}
      </div>)}
    </div>
  </section>;
}

function TestDesignForm({ design, formId, busy, onSubmit }) {
  const [included, setIncluded] = useState(() => new Set(design.included || design.cases.map(item => item.id)));
  const [cases, setCases] = useState(design.cases);
  const focusAfterAdd = useRef('');
  useLayoutEffect(() => {
    if (focusAfterAdd.current) {
      document.getElementById(formId + '-' + focusAfterAdd.current)?.focus();
      focusAfterAdd.current = '';
    }
  }, [formId, included]);
  const scenarios = design.scenarios || [];
  const selectedCases = cases.filter(item => included.has(item.id));
  const evidenceByScenario = new Map();
  for (const item of selectedCases) {
    const entries = item.scenarioId && item.steps.trim() && item.expected.trim()
      ? [{ scenarioId: item.scenarioId, step: item.steps, expected: item.expected }]
      : verifiedCaseEvidence(item.coverage, item.steps, item.expected, scenarios);
    for (const entry of entries) {
      if (!evidenceByScenario.has(entry.scenarioId)) evidenceByScenario.set(entry.scenarioId, entry);
    }
  }
  function supplement(scenario) {
    const id = `scenario-${scenario.id}`;
    focusAfterAdd.current = id;
    if (!cases.some(item => item.id === id)) setCases([...cases, { id, scenarioId: scenario.id, quote: scenario.quote, title: '', steps: '', expected: '' }]);
    setIncluded(new Set([...included, id]));
  }
  function editCase(id, field, value) {
    setCases(current => current.map(item => item.id === id ? { ...item, [field]: value } : item));
  }
  return <form id={formId} className="aw-test-design" aria-label="验收用例草稿" onSubmit={event => {
    event.preventDefault();
    onSubmit({ cases: selectedCases.map(({ id, title, steps, expected }) => ({ id, title, steps, expected })) });
  }}>
    {scenarios.length > 0 && <details className="aw-test-coverage" open={evidenceByScenario.size < scenarios.length}>
      <summary>核对验收情形 · {scenarios.length - evidenceByScenario.size} 项待补</summary>
      <ul>{scenarios.map(scenario => {
        const evidence = evidenceByScenario.get(scenario.id);
        return <li key={scenario.id} aria-label={scenario.quote}>
          <p>{scenario.quote}</p>
          {evidence ? <dl className="aw-test-quote"><dt>操作输入</dt><dd>{evidence.step}</dd><dt>预期结果</dt><dd>{evidence.expected}</dd></dl>
            : <div><span className="badge amber">待补</span>{!included.has(`scenario-${scenario.id}`) && <button type="button" className="text-button" disabled={busy} onClick={() => supplement(scenario)}>补写用例</button>}</div>}
        </li>;
      })}</ul>
    </details>}
    {cases.map(item => {
      const selected = included.has(item.id);
      return <article key={item.id} aria-label={item.title} data-case-id={item.id} className="aw-test-case">
        <label className="aw-test-choose"><input type="checkbox" checked={selected} disabled={busy || (selected && included.size === 1)} onChange={event => {
          const next = new Set(included);
          if (event.target.checked) next.add(item.id);
          else next.delete(item.id);
          setIncluded(next);
        }} />纳入用例</label>
        <dl className="aw-test-quote"><dt>验收条件原文</dt><dd>{item.quote}</dd></dl>
        <fieldset className="aw-capability-fields" disabled={busy || !selected}>
          <label className="aw-field aw-field-wide"><span>用例名称</span><input name="title" aria-label="用例名称" id={formId + '-' + item.id} value={item.title} onChange={event => editCase(item.id, 'title', event.target.value)} maxLength={160} required /></label>
          <label className="aw-field aw-field-wide"><span>操作步骤</span><textarea name="steps" aria-label="操作步骤" value={item.steps} onChange={event => editCase(item.id, 'steps', event.target.value)} rows={3} maxLength={2000} required /></label>
          <label className="aw-field aw-field-wide"><span>预期结果</span><textarea name="expected" aria-label="预期结果" value={item.expected} onChange={event => editCase(item.id, 'expected', event.target.value)} rows={2} maxLength={2000} required /></label>
        </fieldset>
      </article>;
    })}
  </form>;
}

function currentReviewFields(entry) {
  const proposalId = entry.proposal?.id;
  if (entry.changeImpact) {
    const form = document.getElementById('follow-up-' + proposalId);
    if (form) return { assignment: Object.fromEntries(new FormData(form)) };
  }
  if (entry.testDesign) {
    const form = document.getElementById('test-cases-' + proposalId);
    if (!form) return;
    const rows = [...form.querySelectorAll('[data-case-id]')];
    return { cases: rows.map(row => ({ id: row.dataset.caseId, title: row.querySelector('[name="title"]').value,
      steps: row.querySelector('[name="steps"]').value, expected: row.querySelector('[name="expected"]').value })),
      included: rows.filter(row => row.querySelector('input[type="checkbox"]').checked).map(row => row.dataset.caseId) };
  }
  if (entry.inspectionRectification) {
    const form = document.getElementById('rectify-' + proposalId);
    if (!form) return;
    const { title, requirements, verification, projectId, ownerId, plannedEnd } = Object.fromEntries(new FormData(form));
    return { recommendation: { title, requirements, verification }, assignment: { projectId, ownerId, plannedEnd } };
  }
}

export function AssistantProposal({ proposal, execution, changeImpact, testDesign, inspectionRectification, catalog, records, open, confirm, cancel, adjust, busy, error, canConfirm = true, readOnly = false }) {
  const byId = new Map(records.filter(active).map(record => [record.id, record]));
  const pending = proposal.status === 'pending';
  const saved = proposal.status === 'applied';
  const daily = Boolean(proposal.original);
  const riskFollowUp = proposal.kind === executionCapability;
  const changeFollowUp = proposal.kind === changeImpactCapability;
  const followUp = riskFollowUp || changeFollowUp;
  const testCases = proposal.kind === testDesignCapability;
  const rectification = proposal.kind === inspectionCapability;
  const costReview = proposal.kind === costCheckCapability;
  const statusOf = id => byId.get(byId.get(id)?.data.currentStatus)?.data.nameZh;
  const changeStatus = changeImpact && statusOf(changeImpact.change.id);
  const changeApproved = changeStatus === '已批准' && statusOf(changeImpact.candidate.id) === '已批准';
  const ready = (riskFollowUp && execution?.risks.length === 1) || (changeFollowUp && changeApproved);
  const dailyForm = daily && pending && canConfirm ? `worklog-${proposal.id}` : undefined;
  const followUpForm = ready && pending && canConfirm ? `follow-up-${proposal.id}` : undefined;
  const testForm = testCases && testDesign && pending && canConfirm ? `test-cases-${proposal.id}` : undefined;
  const finding = inspectionRectification && byId.get(inspectionRectification.finding.id);
  const rectificationForm = rectification && finding && !list(finding.data.resolvedBy).length && pending && canConfirm ? `rectify-${proposal.id}` : undefined;
  const formId = dailyForm || followUpForm || testForm || rectificationForm;
  const canApply = canConfirm && (!followUp || followUpForm) && (!testCases || testForm) && (!rectification || rectificationForm);
  const label = saved ? '已保存' : proposal.replacement ? '已替换' : proposal.status === 'cancelled' ? '已取消' : changeFollowUp && !changeApproved ? changeStatus || '待确认' : '待确认';
  return <section className={`aw-proposal aw-proposal-${proposal.status}`} aria-label={label} data-proposal-id={proposal.id}>
    <div className="aw-proposal-heading"><span className="aw-proposal-icon">{saved ? <CheckCircle2 size={17} /> : proposal.status === 'cancelled' ? <X size={16} /> : <ClipboardList size={17} />}</span><div><b>{costReview ? '核对结果' : proposal.summary || '业务草稿'}</b><span>{label}</span></div></div>
    {!costReview && !((testCases || rectification) && pending) && <div className="aw-proposal-operations">{(proposal.operations || []).map((operation, index) => <details key={operation.data?.entityId || index} className="aw-operation" open={(proposal.operations || []).length <= 3 || index === 0}>
      <summary><div><b>{operation.data?.nameZh || catalog.classes[operation.type]?.name || '业务记录'}</b><small>{daily ? '任务日报' : (operation.kind === 'create' ? '新增' : '办理') + (catalog.classes[operation.type]?.name || '业务记录')}</small></div><ChevronRight size={14} /></summary>
      <dl>{assistantProposalFields(operation, catalog).map(field => daily && field.key === 'description' ? <div key={field.key}>
        <dt>日报正文</dt><dd>{dailyForm ? <form id={dailyForm} className="aw-field" onSubmit={event => {
          event.preventDefault(); confirm(proposal, { description: new FormData(event.currentTarget).get('description') });
        }}><textarea aria-label="日报正文" name="description" defaultValue={field.value} rows={4} maxLength={6000} disabled={busy} required /></form> : field.value}</dd>
      </div> : <div key={field.key}><dt>{field.label}</dt><dd>{field.reference ? <div className="aw-inline-references">{list(field.value).map(id => byId.has(id) ? <button key={id} type="button" onClick={() => open(id)}>{titleOf(byId.get(id))}<ArrowUpRight size={11} /></button> : <span key={id} className="aw-muted">当前不可查看的关联对象</span>)}</div> : field.key === 'effortUnit' && field.value === 'person-hour' ? '人时' : typeof field.value === 'boolean' ? field.value ? '是' : '否' : Array.isArray(field.value) ? field.value.join('、') : String(field.value)}</dd></div>)}</dl>
    </details>)}</div>}
    {changeFollowUp && pending && changeStatus === '待审批' && <div className="aw-proposal-approval">
      <button type="button" className="aw-execution-link" onClick={() => open(changeImpact.change.id)}>查看变更审批<ArrowUpRight size={12} /></button>
    </div>}
    {followUpForm && (riskFollowUp
      ? <ExecutionFollowUp execution={execution} formId={followUpForm} busy={busy} onSubmit={input => confirm(proposal, input)} />
      : <ChangeImpactFollowUp impact={changeImpact} formId={followUpForm} busy={busy} onSubmit={input => confirm(proposal, input)} />)}
    {testForm && <TestDesignForm design={testDesign} formId={testForm} busy={busy} onSubmit={input => confirm(proposal, input)} />}
    {rectificationForm && <InspectionRectificationForm rectification={inspectionRectification} formId={rectificationForm} busy={busy} onSubmit={input => confirm(proposal, input)} />}
    {error && <p className="aw-inline-error" role="alert">{error}</p>}
    {pending && !readOnly && (!rectification || canConfirm) && <div className="aw-proposal-footer"><div>{canApply && <button type={formId ? 'submit' : 'button'} form={formId} className="aw-confirm" data-confirm-proposal={proposal.id} disabled={busy} onClick={formId ? undefined : () => confirm(proposal)}><Check size={14} />{costReview ? '保存核对结果' : rectification ? '确认并安排整改' : testCases ? '确认并保存用例' : followUp ? '确认跟进措施' : '保存草稿'}</button>}{canConfirm && adjust && !followUp && !testCases && !rectification && !costReview && <button type="button" className="aw-adjust" disabled={busy} onClick={() => adjust(proposal)}>{daily ? '修改填报' : '调整内容'}</button>}<button type="button" className="aw-cancel" data-cancel-proposal={proposal.id} disabled={busy} onClick={() => cancel(proposal)}>取消</button></div></div>}
    {saved && (proposal.recordIds || []).length > 0 && <div className="aw-saved-records"><span>{costReview ? '查看核对结果' : rectification ? '查看整改任务' : testCases ? '查看测试用例' : daily ? '查看日报' : followUp ? '查看跟进任务' : '已创建的业务记录'}</span>{proposal.recordIds.map((id, index) => <button key={id} type="button" onClick={() => open(id)}>{titleOf(byId.get(id)) === '未填写' ? proposal.operations?.[index]?.data.nameZh || id : titleOf(byId.get(id))}<ArrowUpRight size={12} /></button>)}</div>}
  </section>;
}

function copyableReply(message) {
  const { operationsBrief: brief, proposal, testDesign, inspectionRectification, changeImpact, execution,
    versionRelease: release, costCheck: cost, deliveryCheck: delivery } = message;
  const line = (...parts) => parts.filter(Boolean).join('\n');
  const record = item => item && [item.title, item.status].filter(Boolean).join(' · ');
  const section = (title, ...parts) => parts.some(Boolean) && line(title, ...parts);
  const sections = [brief ? line(brief.overview, ...(brief.rows.length ? brief.rows.map(row => row.text) : ['本月暂无指标观测。']), brief.goals)
    : message.content, proposal?.summary];
  if (testDesign?.cases?.length) {
    for (const item of testDesign.cases) sections.push(line(item.title, '验收条件：' + item.quote, '操作步骤：' + item.steps, '预期结果：' + item.expected));
  } else {
    for (const { data } of proposal?.operations || []) sections.push(line(data?.nameZh, data?.description, data?.acceptanceCriteria));
  }
  const recommendation = inspectionRectification?.recommendation;
  if (recommendation) sections.push(line(recommendation.title, '整改要求：' + recommendation.requirements, '复验事项：' + recommendation.verification));
  if (release) {
    const decision = row => row && line(record(row.decision), record(row.activity),
      (row.decision || row.activity) && !row.applicable && '待按当前范围复核');
    sections.push(line(release.ready ? '发布材料已齐备' : '发布材料有缺项', ...release.issues.map(issue => issue.label)),
      section('基线与需求', record(release.baseline), ...(release.revisions || []).map(record)),
      section('测试与验证', ...releaseTestPlans(release).map(({ plan, report, hasReport, tests }) => line(
        release.plans ? '测试计划 · ' + record(plan) : record(plan),
        release.plans ? '冻结测试报告 · ' + (record(report) || (hasReport ? '已关联' : '未齐备')) : record(report),
        ...tests.map(test => line(record(test.case), releaseTestStatus(test), record(test.execution), record(test.result)))))),
      section('缺陷与变更', ...(release.defects || []).map(record), ...(release.changes || []).map(record)));
    const review = decision(release.review), approval = decision(release.approval);
    if (review) sections.push(line('发布评审', review));
    if (approval) sections.push(line('发布批准', approval));
  }
  for (const risk of execution?.risks || []) sections.push(line(risk.title, risk.assessment, risk.suggestion));
  if (changeImpact) {
    sections.push(changeImpact.summary);
    for (const [type, label] of Object.entries(changeImpactTypes)) {
      const items = changeImpact.impacts.filter(item => item.type === type);
      if (items.length) sections.push(line(label, ...items.map(item => item.title), changeImpact.suggestions[type]));
    }
  }
  if (delivery || cost) {
    const amount = (label, value, unit) => value != null && [label, value, unit].join(' ').trimEnd();
    if (delivery) {
      const { batch, acceptedQuantity, remainingQuantity, obligation, deliverable, acceptances, receipt, artifacts } = delivery;
      sections.push(line(batch.title, amount('本批交付数量', batch.quantity, batch.unitCode),
        amount('正式通过数量', acceptedQuantity, batch.unitCode), amount('剩余数量', remainingQuantity, batch.unitCode),
        deliverable?.title, deliverable?.acceptanceCriteria, obligation?.title, obligation?.contract?.title,
        amount('合同约定数量', obligation?.quantity, obligation?.unitCode), obligation?.clauseText, obligation?.acceptanceCriteria),
      ...(acceptances || []).map(item => line(item.title, amount('验收数量', item.quantity, item.unitCode), item.scopeKey)),
      ...(artifacts || []).map(item => item.title),
      receipt ? line('签收原件', receipt.name, receipt.recordTitle) : '尚未确认签收原件。');
    }
    if (cost?.budget) {
      const { budget, period, hours, actualAmount, difference, rows } = cost;
      const unit = value => value === 'person-hour' ? '人时' : value;
      sections.push(line(budget.title, period?.title, amount('预算金额', budget.amount, budget.currency), amount('已确认工时', hours, '人时'),
        amount('折算人工成本', actualAmount, budget.currency), amount('成本差额（折算人工成本 − 预算）', difference, budget.currency),
        period?.start && period.end && `${period.start} 至 ${period.end} 前`, budget.taxBasis, budget.accountingBasis),
      ...(rows || []).map(row => line(row.log.title, row.reportedDate, row.task?.title, row.person?.title,
        amount('日报工时', row.hours, unit(row.effortUnit)), row.rate?.title,
        row.rate && (row.rate.revisionId || `第 ${row.rate.version} 版`),
        amount('计价标准', row.rate?.unitPrice, row.rate && `${row.rate.currency} / ${unit(row.rate.unitCode)}`),
        amount('折算成本', row.amount, budget.currency))));
    }
    sections.push(...(delivery || cost).issues.map(issue => issue.label));
  }
  for (const source of message.knowledgeCitations || []) sections.push([source.fileName || source.recordName, source.location, source.excerpt].filter(Boolean).join(' · '));
  return [...new Set(sections.filter(Boolean))].join('\n\n');
}

export function AssistantMessage({ message, catalog, records, open, proposalHandlers, proposalBusy, proposalError, user, releaseOnly, canStartRectification = true, readOnly = false }) {
  const isUser = message.role === 'user';
  const checkedVersion = releaseOnly && message.versionRelease?.version;
  const content = checkedVersion ? `${checkedVersion.title} · ${checkedVersion.status}` : message.content;
  return <article className={`aw-message ${isUser ? 'aw-message-user' : 'aw-message-assistant'}`} data-message-id={message.id}
    tabIndex={isUser ? undefined : -1} aria-label={isUser ? undefined : '助手回复'}>
    <div className={`aw-message-avatar ${isUser ? 'aw-avatar-user' : ''}`}>{isUser ? (user?.name || '我').slice(0, 1) : <Sparkles size={16} aria-hidden="true" />}</div>
    <div className="aw-message-main"><div className="aw-message-byline"><b>{isUser ? user?.name || '我' : message.knowledgeCitations || message.knowledgeSources ? '知识检索助手' : message.costCheck ? costCheckTitle : message.deliveryCheck ? deliveryCheckTitle : message.inspectionRectification ? '质量巡检整改助手' : message.versionRelease ? '版本发布检查助手' : message.testDesign ? '测试设计助手' : message.changeImpact ? '需求变更影响助手' : message.execution ? '项目执行与风险助手' : '研发工作助手'}</b>{message.createdAt && <time dateTime={message.createdAt}>{dateText(message.createdAt)}</time>}</div>
      {!isUser && <AssistantProcessTrace trace={message.trace ?? message.replyMeta?.trace} />}
      {!isUser && message.operationsBrief ? <OperationsBrief brief={message.operationsBrief} /> : <div className="aw-message-content">{isUser ? content : <AssistantReplyBody text={content} />}</div>}
      {!isUser && <LoadedSkills skills={message.skillLoads} />}
      {!isUser && message.personalLinks?.length > 0 && <div className="inline-links">{message.personalLinks.map(link =>
        <a className="text-button" key={link.id} href={'#' + link.route}>{link.label}<ArrowUpRight size={12} aria-hidden="true" /></a>)}</div>}
      {!isUser && message.execution && <ExecutionEvidence execution={message.execution} findings={(message.references || []).filter(item => item.type === 'InspectionFinding')} open={open} />}
      {!isUser && message.changeImpact && <ChangeImpactEvidence impact={message.changeImpact} references={message.references || []} message={message.content} open={open} />}
      {!isUser && message.testDesign && <TestDesignSource design={message.testDesign} open={open} />}
      {!isUser && message.versionRelease && <VersionReleaseChecklist release={message.versionRelease} references={message.references || []} open={open} />}
      {!isUser && message.inspectionRectification && <InspectionEvidence rectification={message.inspectionRectification} open={open} />}
      {!isUser && message.deliveryCheck && <DeliveryAcceptance check={message.deliveryCheck} references={message.references || []} open={open} />}
      {!isUser && message.costCheck && <CostCheck check={message.costCheck} references={message.references || []} open={open} />}
      {!isUser && message.knowledgeCitations?.map((source, index) => <section className="aw-references" aria-label="原文出处" key={index}>
        <details><summary>{source.fileName || source.recordName}{source.revision ? ' · 第 ' + source.revision + ' 版' : ''} · {source.location}</summary><blockquote>{source.excerpt}</blockquote></details>
        <div>
          {source.revision ? <a className="aw-execution-link" aria-label={'打开知识记录 · ' + source.recordName}
            href={'#knowledge-library?' + new URLSearchParams({ entry: source.recordId, location: source.location })}>打开知识记录</a>
            : <button className="aw-execution-link" type="button" aria-label={'打开知识记录 · ' + source.recordName} onClick={() => open(source.recordId)}>打开知识记录</button>}
          {source.fileId && source.page && <a className="aw-execution-link"
            href={'/api/files/' + encodeURIComponent(source.fileId) + '?inline=1#page=' + source.page}>打开原文</a>}
          {source.fileId && <a className="aw-execution-link" href={'/api/files/' + encodeURIComponent(source.fileId)} aria-label={'下载 ' + source.fileName} download>下载原件</a>}
        </div>
      </section>)}
      {!isUser && message.knowledgeSources?.map(file => <a key={file.fileId} className="aw-execution-link" href={'/api/files/' + encodeURIComponent(file.fileId)} download>
        <FileText size={14} />下载 {file.fileName}<ArrowUpRight size={12} />
      </a>)}
      {!isUser && !(releaseOnly && message.versionRelease) && !message.execution && !message.changeImpact && !message.testDesign && !message.inspectionRectification && !message.deliveryCheck && !message.costCheck && !message.knowledgeCitations && message.references?.length > 0 && <details className="aw-references" aria-label="业务资料引用" open={message.references.length <= 4}><summary><FolderOpen size={13} />引用资料 · {message.references.length}项<ChevronRight size={12} /></summary><div>{message.references.map(reference => <button key={reference.id} type="button" onClick={() => open(reference.id)}><FileText size={12} /><span>{reference.name || reference.id}</span><small>{catalog.classes[reference.type]?.name || '业务对象'}</small><ArrowUpRight size={11} /></button>)}</div></details>}
      {!isUser && message.proposal && <AssistantProposal proposal={message.proposal} execution={message.execution} changeImpact={message.changeImpact} testDesign={message.testDesign} inspectionRectification={message.inspectionRectification} catalog={catalog} records={records} open={open} {...proposalHandlers} busy={proposalBusy} error={proposalError?.[message.proposal.id]} readOnly={readOnly} canConfirm={!readOnly && user?.role !== 'viewer' && (message.proposal.kind !== inspectionCapability || canStartRectification) && (!message.costCheck || message.costCheck.canSave)} />}
      {!isUser && <AssistantReplyActions meta={message.replyMeta} text={copyableReply(message)} />}
    </div>
  </article>;
}

export function AssistantWorkspace({ catalog, records, user, contextId, focusedCapability, knowledgeSourceOnly, comparisonType, testDesignRevisionIds, inspectionRectificationFindingIds, addDeliveryReceipt, costCheckContextIds, open, refresh, notify, startAnalysis, canUseSkills, initialConversation, initialTurn, initialSkill, clearSkillLink }) {
  const sessionDrafts = useContext(ConversationDraftContext);
  const drafts = useMemo(() => sessionDrafts ?? createConversationDrafts(), [sessionDrafts]);
  // 历史条目只记本页标识。返回原件前的对话和输入均留在本次登录会话内。
  const [visit] = useState(() => globalThis.history?.state?.assistantVisit || newRequestId());
  const [capabilities, setCapabilities] = useState([]), [threads, setThreads] = useState([]);
  const [activeThreadId, setActiveThreadId] = useState(() => drafts.read(visit) || initialConversation || null);
  useLayoutEffect(() => {
    window.history.replaceState({ ...window.history.state, assistantVisit: visit }, '');
    drafts.write(visit, activeThreadId || '');
  }, [activeThreadId, drafts, visit]);
  // 切换对话沿用已加载的分页，仅在重新读取历史时携带当前选择。
  const selectedThread = useRef(activeThreadId);
  useLayoutEffect(() => { selectedThread.current = activeThreadId; }, [activeThreadId]);
  const [capabilityId, setCapabilityId] = useState(''), [selectedContext, setSelectedContext] = useState(contextId || '');
  const skillAssistant = capabilityId === testDesignCapability ? 'test-design' : capabilityId === 'knowledge.search' ? 'knowledge-search' : '';
  const skills = useConversationSkills(skillAssistant, Boolean(canUseSkills && skillAssistant));
  const setSkillChoice = skills.setChoice;
  useEffect(() => { setSkillChoice(''); }, [skillAssistant, activeThreadId, setSkillChoice]);
  useEffect(() => {
    if (!initialSkill || !canUseSkills || !skillAssistant) return;
    setSkillChoice(initialSkill);
    clearSkillLink();
  }, [initialSkill, canUseSkills, skillAssistant, clearSkillLink, setSkillChoice]);
  const stream = useAssistantStream(JSON.stringify([capabilityId, selectedContext, activeThreadId]));
  const [message, setMessage] = useState(''), [fields, setFields] = useState({}), [loading, setLoading] = useState(true), [submitting, setSubmitting] = useState(false), [proposalBusy, setProposalBusy] = useState(null);
  const [executionCandidates, setExecutionCandidates] = useState(null);
  const [deliveryCandidates, setDeliveryCandidates] = useState(null);
  const [costCandidates, setCostCandidates] = useState(null);
  const [candidateRetry, setCandidateRetry] = useState(0);
  const [historyCursor, setHistoryCursor] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [historyFilter, setHistoryFilter] = useState('all');
  // 同一对话可以先保存再追加草稿。只要还有待办，就优先归入待确认。
  const historyRows = useMemo(() => threads.map(item => {
    const status = item.messages?.some(entry => entry.proposal?.status === 'pending') ? 'pending'
      : item.messages?.some(entry => entry.proposal?.status === 'applied') ? 'applied' : null;
    return { item, status };
  }), [threads]);
  const filteredRows = historyFilter === 'all' ? historyRows : historyRows.filter(row => row.status === historyFilter);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const [receiptUploading, setReceiptUploading] = useState(false);
  const [loadError, setLoadError] = useState(''), [inputError, setInputError] = useState(''), [proposalError, setProposalError] = useState({}), [adjustingProposalId, setAdjustingProposalId] = useState('');
  const inputRef = useRef(), formRef = useRef(), messagesRef = useRef(), sendRef = useRef();
  const [completedReply, setCompletedReply] = useState(null);
  const activeRecords = useMemo(() => records.filter(active), [records]);
  const byId = useMemo(() => new Map(activeRecords.map(record => [record.id, record])), [activeRecords]);
  const capability = capabilities.find(item => item.id === capabilityId);
  const daily = capability?.id === 'daily.compose';
  const execution = capability?.id === executionCapability;
  const delivery = capability?.id === deliveryCheckCapability;
  const cost = capability?.id === costCheckCapability;
  const riskOnly = focusedCapability === executionCapability;
  const changeOnly = focusedCapability === changeImpactCapability;
  const testOnly = focusedCapability === testDesignCapability;
  const releaseOnly = focusedCapability === releaseCheckCapability;
  const inspectionOnly = focusedCapability === inspectionCapability;
  const deliveryOnly = focusedCapability === deliveryCheckCapability;
  const costOnly = focusedCapability === costCheckCapability;
  const draftOnly = focusedCapability === 'requirement.draft';
  const linksOnly = focusedCapability === 'requirement.impact';
  const knowledgeOnly = focusedCapability === 'knowledge.search';
  const comparisonOnly = focusedCapability === 'contract.quote-diff';
  const deadlinesOnly = focusedCapability === 'application.deadlines';
  const periodOnly = focusedCapability === 'cost.period';
  const briefOnly = focusedCapability === 'ops.brief';
  const businessQuery = businessQueries.includes(focusedCapability);
  const comparing = capabilityId === 'contract.quote-diff';
  const projectTasksOnly = focusedCapability === 'project.tasks';
  const canStartRectification = !inspectionOnly || inspectionRectificationFindingIds?.includes(contextId);
  const dailyHistoryOnly = focusedCapability === 'daily.compose';
  const reviewOnly = riskOnly || changeOnly || testOnly || releaseOnly || inspectionOnly || deliveryOnly || costOnly || dailyHistoryOnly;
  const reviewAction = reviewLabels[capabilityId];
  const discussing = discussionCapabilities.includes(capabilityId) && Boolean(message.trim());
  const viewTitle = periodOnly || briefOnly ? reviewLabels[focusedCapability] : comparisonOnly ? '核对合同与报价' : deadlinesOnly ? '查看申报期限' : knowledgeOnly ? '知识检索助手' : costOnly ? costCheckTitle : deliveryOnly ? deliveryCheckTitle : inspectionOnly ? '质量巡检整改助手' : releaseOnly ? '版本发布检查助手' : testOnly ? '测试设计助手' : changeOnly ? '需求变更影响助手' : riskOnly ? '项目执行与风险助手' : projectTasksOnly ? '项目任务编排' : draftOnly ? '需求草稿' : linksOnly ? '需求关联查询' : dailyHistoryOnly ? '日报整理记录' : '研发工作助手';
  const thread = threads.find(item => item.id === activeThreadId);
  useSkillReceiptFocus(initialTurn, thread?.messages);
  const reviewKey = { [testDesignCapability]: 'testDesign', [changeImpactCapability]: 'changeImpact', [inspectionCapability]: 'inspectionRectification' }[capabilityId];
  const reviewEntry = reviewKey && thread?.contextId === selectedContext && thread.messages.findLast(entry => entry[reviewKey] && entry.proposal?.status !== 'cancelled');
  const period = capabilityId === 'cost.period';
  const month = shanghaiDate().slice(0, 7);
  const [yearNumber, monthNumber] = month.split('-').map(Number);
  const priorPeriod = period && thread?.contextId === selectedContext ? restoredCostPeriod(thread?.messages.findLast(item => item.role === 'assistant'), selectedContext) : undefined;
  const costDates = period ? { periodStart: month + '-01', periodEnd: new Date(Date.UTC(yearNumber, monthNumber, 0)).toISOString().slice(0, 10), ...priorPeriod, ...fields } : null;
  const reviewedTask = thread?.contextId === selectedContext ? executionTaskOf(thread) : undefined;
  const projectCandidates = executionCandidates?.contextId === selectedContext ? executionCandidates : null;
  const choices = projectCandidates?.risks || [];
  const taskId = choices.find(item => item.id === (fields.taskId ?? reviewedTask?.id))?.id
    || (!reviewedTask && choices.length === 1 ? choices[0].id : '');
  const deliverySource = deliveryCandidates?.contextId === selectedContext ? deliveryCandidates.source : null;
  const deliveryError = deliveryCandidates?.contextId === selectedContext ? deliveryCandidates.error : '';
  const checkedDelivery = thread?.contextId === selectedContext ? deliveryCheckOf(thread) : undefined;
  const selectedObligation = fields.obligationId ?? checkedDelivery?.obligation?.id;
  const obligationId = deliverySource?.obligations.find(item => item.id === selectedObligation)?.id
    || deliverySource?.defaultObligationId || '';
  const receipt = deliverySource?.receiptOptions.find(item => item.id === (fields.receiptFileId ?? checkedDelivery?.receipt?.id));
  const previewReceipt = delivery && receipt && receipt.id !== checkedDelivery?.receipt?.id ? receipt : null;
  const costSource = costCandidates?.contextId === selectedContext ? costCandidates.source : null;
  const costError = costCandidates?.contextId === selectedContext ? costCandidates.error : '';
  const checkedBudget = thread?.contextId === selectedContext ? costCheckOf(thread)?.budget : undefined;
  const budgetId = costSource?.budgets.find(item => item.id === (fields.budgetId ?? checkedBudget?.id))?.id
    || costSource?.defaultBudgetId || '';
  const context = byId.get(selectedContext);
  const routeContextType = byId.get(contextId)?.type;
  const counterparts = comparing && context ? contractCounterparts(context, activeRecords) : [];
  const counterpartType = context?.type === 'Quote' ? '合同' : '报价';
  const priorPartners = comparing && thread?.contextId === selectedContext
    ? thread?.messages.findLast(item => item.role === 'assistant')?.references?.filter(ref => counterparts.some(item => item.id === ref.id)) : [];
  const counterpartId = counterparts.length === 1 ? counterparts[0].id
    : fields.counterpartId ?? (priorPartners?.length === 1 ? priorPartners[0].id : '');
  const documentLabel = item => [item.data.nameZh, item.data.versionLabel, byId.get(item.data.currentStatus)?.data.nameZh, item.id].filter(Boolean).join(' · ');
  const busy = loading || submitting || Boolean(proposalBusy);
  const askingKnowledge = capabilityId === 'knowledge.search';
  const sendingQuestion = discussing || (reviewEntry && Boolean(message.trim())) || askingKnowledge;
  const hasQuestion = askingKnowledge || discussionCapabilities.includes(capabilityId) || Boolean(reviewEntry) || execution;
  const followUp = thread?.capabilityId === capabilityId && (thread?.contextId || '') === selectedContext
    && !inputError && !loadError && !adjustingProposalId
    && (!delivery || !checkedDelivery || (checkedDelivery.obligation?.id || '') === obligationId)
    && (!execution || reviewedTask?.id === taskId) && (!cost || !checkedBudget || checkedBudget.id === budgetId)
    && (!period || !priorPeriod || (priorPeriod.periodStart === costDates.periodStart && priorPeriod.periodEnd === costDates.periodEnd))
    ? thread?.messages.at(-1)?.replyMeta : undefined;
  const scrollOnProposal = reviewOnly ? null : proposalBusy;
  const allowedContexts = useMemo(() => assistantContexts(capability, activeRecords, catalog), [capability, activeRecords, catalog]);
  const inputKey = (kind, threadId, project = '') => JSON.stringify(['assistant-input', kind,
    threadId || [contextId, comparisonType, knowledgeSourceOnly, project]]);
  const inputSlot = inputKey(capabilityId, activeThreadId, draftOnly ? selectedContext : '');
  const projectKey = JSON.stringify(['assistant-project', contextId]);
  const lastProject = drafts.read(projectKey);
  const draftProject = lastProject && allowedContexts.some(item => item.id === lastProject) ? lastProject : '';
  const restoredSlot = useRef('');
  useLayoutEffect(() => {
    if (!capability || loading || loadError || adjustingProposalId || (activeThreadId && !thread)) return;
    if (draftOnly && !activeThreadId) {
      if (!restoredSlot.current && draftProject && draftProject !== selectedContext) {
        setSelectedContext(draftProject);
        return;
      }
      drafts.write(projectKey, selectedContext);
    }
    if (restoredSlot.current !== inputSlot) {
      restoredSlot.current = inputSlot;
      const saved = JSON.parse(drafts.read(inputSlot) || 'null');
      if (saved && (!saved.contextId || allowedContexts.some(item => item.id === saved.contextId))) {
        setSelectedContext(saved.contextId);
        setMessage(saved.message);
        setFields(saved.fields);
        return;
      }
    }
    const hasInput = message || Object.values(fields).some(value => value != null && value !== '');
    drafts.write(inputSlot, hasInput ? JSON.stringify({ contextId: selectedContext, message, fields }) : '');
  }, [drafts, draftOnly, draftProject, projectKey, inputSlot, thread, activeThreadId, capability, allowedContexts, adjustingProposalId, loading, loadError, selectedContext, message, fields]);
  const chooseContext = next => {
    setSelectedContext(next);
    setInputError('');
    if (adjustingProposalId || !(draftOnly || businessQueries.includes(capability?.id))) return;
    setActiveThreadId(null);
    // 首次关联项目时带入已填内容。已有项目草稿则分别恢复，避免覆盖。
    if (draftOnly && !selectedContext && !activeThreadId && !drafts.read(inputKey(capabilityId, null, next))) {
      drafts.write(inputSlot, '');
      return;
    }
    setMessage('');
    setFields({});
  };
  const chooseCapability = (next, preferredContext = selectedContext) => {
    if (next?.id !== capabilityId) setActiveThreadId(null);
    setCapabilityId(next?.id || ''); setMessage(''); setFields({}); setInputError(''); setAdjustingProposalId('');
    setSelectedContext(assistantContexts(next, activeRecords, catalog).some(record => record.id === preferredContext) ? preferredContext : '');
  };
  const historyRead = useRef(0);
  const mergeThread = next => {
    // 办理期间可能触发窗口刷新，较早发出的历史查询不能覆盖本轮回执。
    historyRead.current++;
    setLoading(false);
    setThreads(current => [next, ...current.filter(item => item.id !== next.id)]);
    setActiveThreadId(next.id);
  };
  const historyPath = useCallback(cursor => {
    const params = new URLSearchParams();
    if (focusedCapability) {
      params.set('capabilityId', focusedCapability);
      if (contextId) params.set('contextId', contextId);
      else if (comparisonType) params.set('contextType', comparisonType);
      else if (!draftOnly && !knowledgeOnly && !periodOnly) params.set('contextId', '');
    }
    if (cursor) {
      params.set('beforeAt', cursor.updatedAt);
      params.set('beforeId', cursor.id);
    } else if (selectedThread.current) params.set('includeId', selectedThread.current);
    return '/assistant' + (params.size ? '?' + params : '');
  }, [comparisonType, contextId, draftOnly, focusedCapability, knowledgeOnly, periodOnly]);
  const clearSelection = useCallback((nextContext = contextId || '') => {
    setActiveThreadId(null); setSelectedContext(nextContext); setCompletedReply(null);
    setMessage(''); setFields({}); setInputError(''); setProposalError({}); setAdjustingProposalId('');
  }, [contextId]);
  const load = useCallback(async () => {
    const request = ++historyRead.current;
    setLoading(true); setLoadError(''); setOlderError('');
    try {
      const data = await api(historyPath());
      if (request !== historyRead.current) return;
      const available = data.capabilities.filter(item => !focusedCapability || item.id === focusedCapability).map(item => {
        if (item.id === 'daily.compose') return { ...item, contextIds: focusedCapability ? data.dailyTaskIds.filter(id => id === contextId) : data.dailyTaskIds };
        if (item.id === testDesignCapability) return { ...item, contextIds: testDesignRevisionIds };
        if (item.id === inspectionCapability) return { ...item, contextIds: inspectionRectificationFindingIds };
        if (item.id === costCheckCapability) return { ...item, contextIds: costCheckContextIds };
        return item;
      });
      setCapabilities(available);
      setThreads(data.threads);
      setHistoryCursor(data.nextCursor);
      const reopened = data.threads.find(item => item.id === selectedThread.current);
      if (reopened) setSelectedContext(reopened.contextId || contextId || '');
      else if (selectedThread.current) clearSelection();
      setCapabilityId(current => reopened?.capabilityId || (available.some(item => item.id === current) ? current : initialAssistantCapability(available, routeContextType && { type: routeContextType }, catalog)?.id || ''));
    } catch (error) {
      if (request !== historyRead.current) return;
      setLoadError(error.message);
      if ([401, 403, 404].includes(error.status)) {
        setThreads([]); setHistoryCursor(null); clearSelection();
      }
    } finally { if (request === historyRead.current) setLoading(false); }
  }, [catalog, contextId, focusedCapability, historyPath, clearSelection, routeContextType, testDesignRevisionIds, inspectionRectificationFindingIds, costCheckContextIds]);
  const loadOlder = async () => {
    const request = historyRead.current;
    setOlderLoading(true); setOlderError('');
    try {
      const data = await api(historyPath(historyCursor));
      if (request !== historyRead.current) return;
      setThreads(current => {
        const loaded = new Set(current.map(item => item.id));
        return [...current, ...data.threads.filter(item => !loaded.has(item.id))];
      });
      setHistoryCursor(data.nextCursor);
    } catch (error) { if (request === historyRead.current) setOlderError(error.message); }
    finally { setOlderLoading(false); }
  };
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (activeThreadId && adjustingProposalId) writeDraft(adjustmentKey(user?.id, activeThreadId), {
      proposalId: adjustingProposalId, capabilityId, contextId: selectedContext, message, fields,
    });
  }, [activeThreadId, adjustingProposalId, capabilityId, fields, message, selectedContext, user?.id]);
  useEffect(() => {
    if (!execution || !selectedContext) return;
    let current = true;
    api(`/assistant/project-execution/${encodeURIComponent(selectedContext)}`).then(({ risks }) => {
      if (current) setExecutionCandidates({ contextId: selectedContext, risks });
    }).catch(error => {
      if (current) setExecutionCandidates({ contextId: selectedContext, error: error.message });
    });
    return () => { current = false; };
  }, [execution, selectedContext, catalog, candidateRetry]);
  useEffect(() => {
    if (!delivery || !selectedContext) return;
    let current = true;
    api(`/assistant/delivery-check/${encodeURIComponent(selectedContext)}`).then(source => {
      if (current) setDeliveryCandidates({ contextId: selectedContext, source });
    }).catch(error => {
      if (current) setDeliveryCandidates({ contextId: selectedContext, error: error.message });
    });
    return () => { current = false; };
  }, [delivery, selectedContext, catalog, candidateRetry]);
  useEffect(() => {
    if (!cost || !selectedContext) return;
    let current = true;
    api(`/assistant/cost-check/${encodeURIComponent(selectedContext)}`).then(source => {
      if (current) setCostCandidates({ contextId: selectedContext, source });
    }).catch(error => {
      if (current) setCostCandidates({ contextId: selectedContext, error: error.message });
    });
    return () => { current = false; };
  }, [cost, selectedContext, catalog, candidateRetry]);
  const retryCandidates = () => {
    if (execution) setExecutionCandidates(null);
    if (delivery) setDeliveryCandidates(null);
    if (cost) setCostCandidates(null);
    setCandidateRetry(attempt => attempt + 1);
  };
  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    const result = reviewOnly && node.querySelector('.aw-message-assistant:last-of-type');
    node.scrollTop = result ? node.scrollTop + result.getBoundingClientRect().top - node.getBoundingClientRect().top - 10 : node.scrollHeight;
  }, [activeThreadId, thread?.messages?.length, scrollOnProposal, reviewOnly]);
  useEffect(() => {
    if (completedReply && document.activeElement === sendRef.current) {
      messagesRef.current?.querySelector(`[data-message-id="${CSS.escape(completedReply.id)}"]`)?.focus();
    }
  }, [completedReply]);
  const startNew = () => {
    stream.cancel();
    clearSelection(draftOnly ? draftProject : businessQuery ? contextId : selectedContext);
    inputRef.current?.focus();
  };
  const selectThread = item => {
    stream.cancel();
    setCompletedReply(null);
    const saved = readDraft(adjustmentKey(user?.id, item.id));
    const adjustment = saved && item.messages.some(entry => entry.proposal?.id === saved.proposalId && entry.proposal.status === 'pending') ? saved : null;
    if (saved && !adjustment) writeDraft(adjustmentKey(user?.id, item.id));
    if (activeThreadId === item.id && !adjustment) return;
    const selectedCapability = adjustment?.capabilityId || item.capabilityId;
    setActiveThreadId(item.id); setMessage(adjustment?.message || ''); setFields(adjustment?.fields || {}); setInputError('');
    setAdjustingProposalId(adjustment?.proposalId || '');
    if (capabilities.some(candidate => candidate.id === selectedCapability)) setCapabilityId(selectedCapability);
    setSelectedContext(adjustment?.contextId ?? item.contextId ?? '');
  };
  const uploadReceipt = async file => {
    if (receiptUploading) return;
    if (!file.size || file.size > 5 * 1024 * 1024) { notify?.('请选择 5 MB 以内且有内容的文件。'); return; }
    setReceiptUploading(true);
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'));
        reader.readAsDataURL(file);
      });
      const result = await api(`/assistant/delivery-check/${encodeURIComponent(selectedContext)}/receipt`, {
        name: file.name, mediaType: file.type || 'application/octet-stream', content,
      });
      setDeliveryCandidates({ contextId: selectedContext, source: result.candidates });
      setFields(current => ({ ...current, receiptFileId: result.receiptId }));
      notify?.('签收原件已上传，请核对后确认');
    } catch (error) { notify?.(error.message); }
    finally { setReceiptUploading(false); }
  };
  const send = async event => {
    event.preventDefault(); if (busy || skills.blocked) return;
    let payload;
    const requestFields = costDates || (comparing ? { counterpartId } : execution ? { taskId } : delivery ? { obligationId, receiptFileId: receipt?.id } : cost ? { budgetId } : fields);
    try { payload = prepareAssistantRequest(capability, selectedContext, message, requestFields, activeRecords, catalog); } catch (error) { setInputError(error.message); return; }
    if (formRef.current.contains(document.activeElement)) sendRef.current?.focus({ preventScroll: true });
    setCompletedReply(null);
    setSubmitting(true); setInputError('');
    try {
      const threadId = !discussing && ((businessQueries.includes(capabilityId) && capabilityId !== 'knowledge.search') || releaseOnly || delivery || cost || (execution && reviewedTask?.id !== taskId)) ? null : activeThreadId;
      const data = await stream.request('/assistant/chat', {
        ...(knowledgeOnly && knowledgeSourceOnly && { sourceOnly: true }),
        ...(reviewEntry && message.trim() && { reviewOf: reviewEntry.id, previousMessageId: thread.messages.at(-1).id,
          reviewFields: currentReviewFields(reviewEntry) }),
        ...(discussing && { discuss: true, previousMessageId: thread?.messages.at(-1)?.id }),
        ...(execution && threadId && { previousMessageId: thread?.messages.at(-1)?.id }),
        ...(capabilityId === 'knowledge.search' && threadId && { previousMessageId: thread?.messages.at(-1)?.id }),
        ...payload, ...skills.payload, ...(threadId ? { threadId } : {}), ...(adjustingProposalId && { replacesProposalId: adjustingProposalId }),
      });
      if (adjustingProposalId) writeDraft(adjustmentKey(user?.id, threadId));
      drafts.write(inputSlot, '');
      mergeThread(data.thread); setMessage(''); setFields(costDates || (comparing ? { counterpartId } : {})); setAdjustingProposalId('');
      skills.reset();
      const reply = data.thread.messages.findLast(entry => entry.role === 'assistant');
      if (reply) setCompletedReply({ id: reply.id, label: draftOnly ? '需求草稿已生成' : '本轮回复已完成' });
    } catch (error) {
      if (isAssistantStreamAbort(error)) return;
      if (skills.choice && [403, 404, 409].includes(error.status)) skills.refresh();
      if ((capabilityId === 'knowledge.search' || reviewEntry) && [403, 404, 409].includes(error.status)) await load();
      setInputError(error.message);
    } finally { setSubmitting(false); }
  };
  const proposalAction = async (proposal, action, input) => {
    if (busy || !thread) return null;
    setProposalBusy(proposal.id); setProposalError(current => ({ ...current, [proposal.id]: '' }));
    try {
      const data = await api(`/assistant/proposals/${encodeURIComponent(proposal.id)}/${action}`, { threadId: thread.id, ...input });
      mergeThread(data.thread);
      if (proposal.id === adjustingProposalId) discardAdjustment();
      if (action === 'confirm') {
        try { await refresh(); } catch {
          notify?.(proposal.kind === costCheckCapability ? '核对结果已保存，请刷新查看。' : proposal.kind === inspectionCapability ? '整改任务已保存，请刷新巡检发现查看。' : proposal.kind === testDesignCapability ? '用例已保存，请刷新验收用例。' : reviewLabels[proposal.kind] ? '跟进任务已保存，请刷新项目查看。' : '草稿已保存，请刷新业务列表查看。');
          return data;
        }
      }
      if (data.message) notify?.(data.message);
      return data;
    } catch (error) { setProposalError(current => ({ ...current, [proposal.id]: error.message })); return null; }
    finally { setProposalBusy(null); }
  };
  const discardAdjustment = () => {
    writeDraft(adjustmentKey(user?.id, activeThreadId));
    setAdjustingProposalId(''); setMessage(''); setFields({}); setInputError('');
    setSelectedContext(thread?.contextId || '');
  };
  const adjust = proposal => {
    const index = thread.messages.findIndex(item => item.proposal?.id === proposal.id);
    const prior = thread.messages.slice(0, index).reverse().find(item => item.role === 'user')?.content || '';
    const input = restoreAssistantDraft(proposal, prior);
    if (!input || !capabilities.some(item => item.id === input.capabilityId)) return;
    if (proposal.id === adjustingProposalId) { inputRef.current?.focus(); return; }
    setCapabilityId(input.capabilityId); setSelectedContext(input.contextId); setMessage(input.message); setFields(input.fields);
    setInputError(''); setAdjustingProposalId(proposal.id);
    (inputRef.current || formRef.current?.querySelector('#assistant-field-taskTitles'))?.focus();
  };
  const fieldControl = field => {
    const initial = costDates?.[field.key] ?? (daily && field.key === 'reportedDate' ? shanghaiDate() : '');
    const props = { id: `assistant-field-${field.key}`, name: field.key, value: fields[field.key] ?? initial, disabled: busy, required: field.required, onChange: event => setFields(current => ({ ...current, [field.key]: event.target.value })) };
    if (field.type === 'textarea') return <textarea {...props} rows={2} placeholder={field.key === 'taskTitles' ? '梳理验收条件\n实现关联查询\n完成回归验证' : '请填写明确、可核对的条件'} />;
    if (field.type === 'reference') return <select {...props}><option value="">请选择</option>{activeRecords.filter(record => !field.targetType || isA(catalog, record.type, field.targetType)).map(record => <option key={record.id} value={record.id}>{titleOf(record)}</option>)}</select>;
    if (field.type === 'select') return <select {...props}><option value="">请选择</option>{(field.options || []).map(option => <option key={typeof option === 'string' ? option : option.value} value={typeof option === 'string' ? option : option.value}>{typeof option === 'string' ? option : option.label}</option>)}</select>;
    return <input {...props} type={['number', 'date'].includes(field.type) ? field.type : 'text'} step={field.type === 'number' ? 'any' : undefined} />;
  };
  const submitBlocked = busy || skills.blocked || !capability || Boolean(loadError) || (askingKnowledge && !message.trim())
    || (execution && !taskId) || (delivery && !deliverySource) || (cost && !budgetId && !discussing)
    || (comparing && !counterpartId) || (period && !selectedContext);
  return <section className={`aw-workspace${reviewOnly ? ' aw-workspace-review' : ''}${canStartRectification && !dailyHistoryOnly && (focusedCapability || capability) ? ' aw-workspace-focused' : ''}`} data-focused={focusedCapability || undefined} data-tour-ready={!loading && !loadError && (capability || threads.length) ? 'assistant' : undefined} aria-label={viewTitle}>
    <div className="aw-main"><header className={thread ? 'aw-modebar' : 'aw-modebar aw-modebar-initial'}><div><span className="aw-mode-mark"><Sparkles size={15} aria-hidden="true" /></span><b>{thread && businessQuery ? threadTitle(thread) : thread?.title || viewTitle}</b></div></header>
      <span className="aw-completion-status" role="status">{completedReply?.label}</span>
      <div className="aw-messages" ref={messagesRef} aria-busy={submitting || Boolean(proposalBusy)}>
        {loadError && <div className="aw-load-error" role="alert"><p>{loadError}</p><button type="button" onClick={load} disabled={loading}><RefreshCw size={14} />重试加载</button></div>}
        {loading && <div className="aw-loading" role="status"><LoaderCircle size={19} className="aw-spin" /><span>正在读取对话…</span></div>}
        {!loading && !loadError && !thread?.messages?.length && <div className="aw-welcome"><span className="aw-welcome-icon"><Sparkles size={27} aria-hidden="true" /></span><h2>{dailyHistoryOnly || !canStartRectification ? '选择一段历史对话' : draftOnly ? '整理需求草稿' : knowledgeOnly ? '想查什么研发知识？' : comparisonOnly ? '选择单据核对差异' : deadlinesOnly ? '申报期限' : briefOnly ? '本月经营简报' : periodOnly ? '项目期间成本' : focusedCapability ? titleOf(context) : '要办理哪项工作？'}</h2>{!focusedCapability && <div className="aw-starters">{capabilities.map(item => <button {...assistantPurposeProps(item.id)} type="button" key={item.id} className={item.id === capabilityId ? 'active' : ''} onClick={() => chooseCapability(item)}><span><Sparkles size={16} aria-hidden="true" /></span><div><b>{item.label}</b></div><ArrowRight size={14} /></button>)}</div>}</div>}
        {thread?.messages?.map(entry => <AssistantMessage key={entry.id} message={entry} catalog={catalog} records={records} open={open} user={user} releaseOnly={releaseOnly} canStartRectification={canStartRectification} readOnly={dailyHistoryOnly} proposalBusy={busy} proposalError={proposalError} proposalHandlers={{ confirm: (proposal, input) => proposalAction(proposal, 'confirm', input), cancel: proposal => proposalAction(proposal, 'cancel'), adjust }} />)}
        <AssistantStreamFeedback stream={stream} inComposer={hasQuestion} />
        {proposalBusy && <div className="aw-request-status" role="status"><LoaderCircle size={14} className="aw-spin" />{cost ? '正在保存核对结果…' : '正在更新草稿…'}</div>}
      </div>
      {canStartRectification && !dailyHistoryOnly && <form ref={formRef} className="aw-composer" onSubmit={send}>
        {adjustingProposalId && <p className="aw-adjustment-note" role="status">正在修改草稿。<button type="button" onClick={discardAdjustment} disabled={busy}>放弃本次修改</button></p>}
        <div className="aw-composer-heading"><span>{capability?.label || (focusedCapability ? viewTitle : '选择办理事项')}</span>{context && <button type="button" onClick={() => open(context.id)}><FolderOpen size={12} />{titleOf(context)}<ArrowUpRight size={11} /></button>}</div>
        {skills.controls(Boolean(busy))}
        {comparisonType && <label className="aw-field"><span>{comparisonType === 'Quote' ? '报价' : '合同'}</span>
          <select value={selectedContext} disabled={busy} onChange={event => { setSelectedContext(event.target.value); setFields({}); setActiveThreadId(null); setInputError(''); }}>
            <option value="">请选择{comparisonType === 'Quote' ? '报价' : '合同'}</option>
            {allowedContexts.filter(item => item.type === comparisonType).map(item => <option key={item.id} value={item.id}>{documentLabel(item)}</option>)}
          </select></label>}
        {periodOnly && !contextId && <label className="aw-field"><span>项目</span>
          <select value={selectedContext} disabled={busy} required onChange={event => { setSelectedContext(event.target.value); setFields(costDates || {}); setActiveThreadId(null); setInputError(''); }}>
            <option value="">请选择项目</option>{allowedContexts.map(item => <option key={item.id} value={item.id}>{documentLabel(item)}</option>)}
          </select></label>}
        {comparing && context && (counterparts.length ? <label className="aw-field"><span>对照{counterpartType}</span>
          <select value={counterpartId} disabled={busy} onChange={event => { setFields({ counterpartId: event.target.value }); setActiveThreadId(null); setInputError(''); }}>
            {counterparts.length > 1 && <option value="">请选择{counterpartType}</option>}
            {counterparts.map(item => <option key={item.id} value={item.id}>{documentLabel(item)}</option>)}
          </select></label> : <p className="aw-adjustment-note" role="status">未找到同一客户的可见{counterpartType}。</p>)}
        {execution && selectedContext && (choices.length ? <label className="aw-field"><span>风险任务</span>
          <select aria-label="风险任务" value={taskId} disabled={busy} onChange={event => { setFields({ taskId: event.target.value }); setInputError(''); }}>
            <option value="">请选择风险任务</option>
            {choices.map(item => <option key={item.id} value={item.id}>{item.title} · {[item.delayed && '已延期', item.status].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label> : projectCandidates?.error ? <div className="aw-inline-error aw-candidate-error"><span role="alert">{projectCandidates.error}</span><button type="button" onClick={retryCandidates}>重新读取资料</button></div>
          : <p className="aw-adjustment-note" role="status">{projectCandidates ? '当前没有延期或受阻任务。' : '正在读取风险任务…'}</p>)}
        {delivery && selectedContext && (deliverySource ? <DeliveryCheckInputs source={deliverySource} obligationId={obligationId} receipt={receipt} previewReceipt={previewReceipt}
          busy={busy} open={open} addReceipt={addDeliveryReceipt} uploadReceipt={uploadReceipt} uploading={receiptUploading}
          change={(key, value) => { setFields(current => ({ ...current, [key]: value })); setInputError(''); }} />
          : deliveryError ? <div className="aw-inline-error aw-candidate-error"><span role="alert">{deliveryError}</span><button type="button" onClick={retryCandidates}>重新读取资料</button></div>
          : <p className="aw-adjustment-note" role="status">正在读取交付资料…</p>)}
        {cost && selectedContext && (costSource ? <CostCheckInput choices={costSource} budgetId={budgetId} busy={busy} open={open} change={value => { setFields({ budgetId: value }); setInputError(''); }} />
          : costError ? <div className="aw-inline-error aw-candidate-error"><span role="alert">{costError}</span><button type="button" onClick={retryCandidates}>重新读取资料</button></div>
          : <p className="aw-adjustment-note" role="status">正在读取预算…</p>)}
        {(capability?.fields || []).length > 0 && <div className="aw-capability-fields">{capability.fields.map(field => <label key={field.key} className={`aw-field ${field.type === 'textarea' ? 'aw-field-wide' : ''}`} htmlFor={`assistant-field-${field.key}`}><span>{field.label}{field.required && <i aria-label="必填">*</i>}</span>{fieldControl(field)}</label>)}</div>}
        <div className={hasQuestion ? 'message-composer' : undefined}>
          {needsDescription(capability) && <div className="aw-message-input"><label htmlFor="assistant-message">{daily ? '工作进展' : capability?.id === 'knowledge.search' ? '检索问题' : capability?.readOnly ? '核对说明' : '需求描述'}</label>
            <FollowUpInput stream={stream} id="assistant-message" followUp={capability.id === 'knowledge.search' ? followUp : undefined} onAccept={setMessage}
              placeholder={knowledgeOnly && thread ? '可以继续问原文、适用条件或具体做法' : undefined} ref={inputRef} value={message} onChange={event => setMessage(event.target.value)} disabled={busy} rows={2} maxLength={6000} required={!daily} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); formRef.current?.requestSubmit(); } }} /></div>}
          {discussionCapabilities.includes(capability?.id) && <div className="aw-message-input"><label htmlFor="business-question">业务问题</label>
            <FollowUpInput stream={stream} id="business-question" followUp={followUp} onAccept={setMessage} value={message} onChange={event => setMessage(event.target.value)} disabled={busy} rows={2} maxLength={6000} /></div>}
          {reviewEntry && <div className="aw-message-input"><label htmlFor="review-question">追问或修改要求</label>
            <FollowUpInput stream={stream} id="review-question" followUp={followUp} onAccept={setMessage} value={message}
              onChange={event => setMessage(event.target.value)} disabled={busy} rows={2} maxLength={6000} /></div>}
          {draftOnly && startAnalysis && <button {...assistantPurposeProps('analysis')} type="button" className="text-button" disabled={busy} onClick={() => startAnalysis([
            fields.nameZh, message, fields.acceptanceCriteria && '验收要求：' + fields.acceptanceCriteria,
            selectedContext && '关联项目：' + titleOf(activeRecords.find(item => item.id === selectedContext)),
          ].filter(Boolean).join('\n\n'))}><Sparkles size={14} aria-hidden="true" />用对话分析需求</button>}
          {execution && <div className="aw-message-input"><label htmlFor="execution-question">风险问题或最新进展</label>
            <FollowUpInput stream={stream} id="execution-question" followUp={followUp} onAccept={setMessage} rows={2} value={message} disabled={busy} maxLength={6000} onChange={event => setMessage(event.target.value)} /></div>}
          {daily && <label className="aw-message-input" htmlFor="assistant-blockers"><span>遇到的阻塞</span><textarea id="assistant-blockers" value={fields.blockers ?? ''} onChange={event => setFields(current => ({ ...current, blockers: event.target.value }))} disabled={busy} rows={2} maxLength={3000} /></label>}
          {inputError && <p className="aw-inline-error" role="alert">{inputError}</p>}
          <div className="aw-composer-footer">
            {hasQuestion && (sendingQuestion || submitting || (execution && message.trim()))
              ? <ComposerAction ref={sendRef} className="aw-send" stream={stream} pending={submitting} disabled={submitBlocked}
                  label={sendingQuestion ? '发送' : reviewAction} {...assistantPurposeProps(capability?.id || focusedCapability)} />
              : <button {...assistantPurposeProps(!previewReceipt && (capability?.id || focusedCapability))} ref={sendRef} type="submit" className="aw-send" aria-disabled={submitting || undefined} disabled={!submitting && submitBlocked}>
                {submitting ? <LoaderCircle size={15} className="aw-spin" /> : previewReceipt ? <SendHorizontal size={15} aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
                {submitting ? '正在处理' : previewReceipt ? '确认选用签收原件' : reviewAction || (capability?.readOnly ? '查询' : '整理草稿')}
              </button>}
          </div>
        </div>
      </form>}
    </div>
    <aside className="aw-history" aria-label="历史对话">
      <button type="button" className="aw-history-heading history-heading" aria-expanded={historyOpen}
        aria-label={historyOpen ? '收起历史对话' : '展开历史对话'} aria-controls="aw-history-content" onClick={() => setHistoryOpen(expanded => !expanded)}>
        <HistoryHeading label="历史对话" side="left" />
      </button>
      <div id="aw-history-content" hidden={!historyOpen}>
        <div className="aw-history-actions">
          {!dailyHistoryOnly && canStartRectification && <button {...assistantPurposeProps(capability?.id || focusedCapability)} type="button" className="history-new aw-new-thread" disabled={busy} onClick={startNew}>
            <Plus size={15} />{inspectionOnly ? '新整改草稿' : testOnly ? '新用例设计' : changeOnly ? '新变更核对' : riskOnly ? '新风险核对' : projectTasksOnly ? '新任务编排' : draftOnly ? '新需求草稿' : linksOnly || businessQuery ? '新查询' : '新对话'}
          </button>}
          <button type="button" className="aw-history-refresh" aria-label="刷新历史对话" title="刷新历史对话" disabled={busy || olderLoading} onClick={load}><RefreshCw size={16} /></button>
        </div>
        {(historyFilter !== 'all' || historyRows.some(row => row.status)) && <div className="aw-history-filters" role="group" aria-label="按草稿状态筛选">
          {Object.entries({ all: '全部', pending: '待确认', applied: '已保存' }).map(([value, label]) =>
            <button type="button" key={value} aria-pressed={historyFilter === value} onClick={() => setHistoryFilter(value)}>{label}</button>)}
        </div>}
        <ul className="aw-thread-list">
          {filteredRows.map(({ item, status }) => {
            const title = threadTitle(item);
            const date = item.updatedAt || item.createdAt;
            const time = dateText(date).slice(0, 16);
            const pending = status === 'pending'
              ? item.capabilityId === costCheckCapability ? '核对结果待保存' : '有待确认草稿'
              : '';
            return <li className="aw-thread-row conversation-history-row" key={item.id}>
              <button {...assistantPurposeProps(dailyHistoryOnly ? 'daily.history' : item.capabilityId)} type="button" className="aw-thread-open conversation-history-open"
                title={title} aria-label={title} aria-description={[time, pending].filter(Boolean).join('，')}
                aria-pressed={item.id === activeThreadId} disabled={busy} onClick={() => selectThread(item)}>
                <ConversationTitle title={title} />
                <span className="aw-thread-meta"><time dateTime={date}>{time}</time>{pending && <i title={pending} aria-hidden="true" />}</span>
              </button>
              <ConversationDelete threadId={item.id} title={title} icon disabled={busy || olderLoading} onDeleted={id => {
                setThreads(current => current.filter(entry => entry.id !== id));
                drafts.write(inputKey(item.capabilityId, id), '');
                writeDraft(adjustmentKey(user?.id, id));
                if (id === activeThreadId) startNew();
              }} />
            </li>;
          })}
          {!filteredRows.length && !loading && <li className="aw-history-empty">{historyFilter === 'all' ? '暂无历史对话'
            : (historyCursor ? '已加载的对话中没有' : '暂无') + (historyFilter === 'pending' ? '待确认的草稿' : '已保存的草稿')}</li>}
        </ul>
        {olderError && <p className="aw-inline-error" role="alert">{olderError}</p>}
        {historyCursor && <button type="button" className="aw-older-threads" disabled={busy || olderLoading} onClick={loadOlder}>{olderLoading ? '正在读取更早对话…' : '加载更早对话'}</button>}
      </div>
    </aside>
    <aside className={businessQuery ? "aw-settings aw-knowledge-settings" : "aw-settings"}><div className="aw-settings-heading"><SlidersHorizontal size={15} /><h3>{periodOnly ? '核算项目' : briefOnly ? '简报范围' : comparisonOnly ? '本次核对' : deadlinesOnly ? '申报范围' : knowledgeOnly ? context ? '查询来源' : '检索范围' : costOnly ? '核算范围' : deliveryOnly ? '当前批次' : inspectionOnly ? '巡检发现' : releaseOnly ? '当前版本' : testOnly ? '验收来源' : changeOnly ? '当前变更' : riskOnly || projectTasksOnly ? '当前项目' : draftOnly ? '需求来源' : linksOnly ? '当前需求档案' : focusedCapability ? '关联任务' : '办理事项'}</h3></div>{(!focusedCapability || draftOnly) && <>{!draftOnly && <label className="aw-setting-field"><span>事项</span><select {...assistantPurposeProps(capabilityId)} value={capabilityId} disabled={busy || !capabilities.length} onChange={event => chooseCapability(capabilities.find(item => item.id === event.target.value))}>{!capabilities.length && <option value="">请选择</option>}{capabilities.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}<label className="aw-setting-field"><span>{draftOnly ? '关联项目' : '业务对象'}{(draftOnly || capability?.optionalContext) && <small>可选</small>}</span><select value={selectedContext} disabled={busy || !capability} onChange={event => chooseContext(event.target.value)}><option value="">{capability?.optionalContext && !capability.contextTypes?.length ? '无需选择' : capability?.id === 'application.deadlines' ? '全部可见申报' : capability?.id === 'knowledge.search' ? '不关联记录' : draftOnly || capability?.optionalContext ? '不关联项目' : '请选择业务对象'}</option>{allowedContexts.map(record => <option key={record.id} value={record.id}>{titleOf(record)}</option>)}</select>{!allowedContexts.length && capability && !capability.optionalContext && <small className="aw-setting-warning">暂无可办理的{capability.contextTypes?.map(type => catalog.classes[type]?.name || '业务对象').join('、')}。</small>}</label></>}
      {deadlinesOnly && !context && <div className="aw-context-card">本人可查看的成果申报</div>}
      {briefOnly && <div className="aw-context-card">本人可查看的指标观测、目标和项目</div>}
      {periodOnly && !context && !loading && <div className="aw-context-card">可查看的项目 · {allowedContexts.length} 项</div>}
      {knowledgeOnly && !context && <div className="aw-context-card">本人可查看的知识条目、经验教训、论文及其文字附件</div>}
      {comparisonOnly && !context && !loading && <div className="aw-context-card">可查看的{comparisonType === 'Quote' ? '报价' : '合同'} · {allowedContexts.filter(item => item.type === comparisonType).length} 份</div>}
      {context && <div className="aw-context-card"><span>{catalog.classes[context.type]?.name || '业务对象'}</span><button type="button" onClick={() => open(context.id)}>{titleOf(context)}<ArrowUpRight size={13} /></button><small>{context.id}</small>{context.data.ownedBy && byId.has(context.data.ownedBy) && <p>负责人 · {titleOf(byId.get(context.data.ownedBy))}</p>}</div>}
    </aside>
  </section>;
}
