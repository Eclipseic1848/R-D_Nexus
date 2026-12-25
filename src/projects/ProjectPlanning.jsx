import ComposerAction from '../assistants/ComposerAction.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, CalendarDays, ClipboardList, LoaderCircle, Plus, Sparkles, Trash2 } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api, newRequestId } from '../api/api';
import ConversationHistory, { ConversationLayout } from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions from '../assistants/AssistantReplyActions.tsx';
import { LoadedSkills, useConversationSkills, useSkillReceiptFocus } from '../skills/TurnSkillPicker.tsx';
import { projectPlanReplyText } from '../../shared/assistants/planning-reply-text.mjs';
import './project-planning.css';

const blankPlan = { tasks: [], milestones: [], openQuestions: [], summary: '' };
const newProject = '__new-project__';

function PlanSource({ source, openRecord }) {
  if (source.project) return <section className="pplan-source" aria-label="项目目标与交期">
    <div className="pplan-source-title"><button type="button" className="text-button" onClick={() => openRecord(source.project.id)}><ArrowLeft size={15} />返回项目详情</button>
      <strong>{source.project.title}</strong>{source.project.plannedEnd && <span>计划交付 {source.project.plannedEnd}</span>}</div>
    {source.project.description && <p>{source.project.description}</p>}
  </section>;
  const { requirement, revision, versions, assessment, attachments, versionPlan } = source;
  const acceptance = revision ? revision.acceptanceCriteria : assessment?.acceptanceCriteria || requirement.acceptanceCriteria;
  return <section className="pplan-source" aria-label="需求交接资料">
    <div className="pplan-source-title">
      <button type="button" className="text-button" onClick={() => openRecord(requirement.id)}><ArrowLeft size={15} />返回需求详情</button>
      <strong>{requirement.title}</strong>
      <span>{requirement.id}</span>
      {revision && <button type="button" className="text-button" onClick={() => openRecord(revision.id)}>
        {revision.versionLabel ? `修订 ${revision.versionLabel}` : '查看适用修订'}<ArrowUpRight size={14} />
      </button>}
      {versionPlan && <button type="button" className="text-button" onClick={() => openRecord(versionPlan.id)}>
        查看版本范围规划<ArrowUpRight size={14} />
      </button>}
    </div>
    <details>
      <summary>查看确认范围、验收条件和投入依据</summary>
      <dl className="pplan-source-fields">
        {[
          ['确认范围', revision?.description || assessment?.scope || requirement.description],
          ['验收条件', acceptance],
          ['适用版本', versions?.map(version => version.title).join('、')],
          ['本版待开发范围', versionPlan?.scope],
          ['本版验收条件', versionPlan?.acceptanceCriteria],
          ['人员与工时', [assessment?.people, assessment?.hours].filter(Boolean).join(' · ')],
          ['成本与依据', [assessment?.cost, assessment?.estimateBasis].filter(Boolean).join(' · ')],
          ['客户原话', source.customerText],
        ].filter(([, value]) => value).map(([label, value]) => <div key={label}>
          <dt>{label}</dt><dd>{value}</dd>
        </div>)}
      </dl>
      {!!attachments?.length && <ul className="pplan-files">
        {attachments.map(item => <li key={item.id}>{item.downloadUrl
          ? <a href={item.downloadUrl}>{item.title || item.name}</a> : item.title || item.name}</li>)}
      </ul>}
    </details>
  </section>;
}

function PlanItem({ item, index, type, people, tasks, recordSources, change, remove, locked, editable }) {
  const isTask = type === 'tasks';
  const label = isTask ? '任务' : '里程碑';
  return <details className="pplan-item" open={index === 0 ? true : undefined}>
    <summary>{item.title || `待填写${label}`}</summary>
    {editable ? <fieldset disabled={locked} className="pplan-edit">
      <label className="pplan-wide"><span>{label}名称</span><input maxLength={160} value={item.title} onChange={event => change('title', event.target.value)} /></label>
      <label className="pplan-wide"><span>说明与产出</span><textarea rows={2} maxLength={2000} value={item.description || ''} onChange={event => change('description', event.target.value)} /></label>
      <label className="pplan-wide"><span>完成标准</span><textarea rows={2} maxLength={2000} value={item.acceptanceCriteria || ''} onChange={event => change('acceptanceCriteria', event.target.value)} /></label>
      {isTask && <label><span>计划开始</span><input type="date" value={item.plannedStart || ''} onChange={event => change('plannedStart', event.target.value)} /></label>}
      <label><span>{isTask ? '计划完成' : '目标日期'}</span><input type="date" value={item.plannedEnd || ''} onChange={event => change('plannedEnd', event.target.value)} /></label>
      {isTask && <>
        <label><span>预计人时</span><input type="number" min="0" step="any" value={item.hours ?? ''} onChange={event => change('hours', event.target.value === '' ? null : event.target.valueAsNumber)} /></label>
        <label><span>负责人</span>
          <select value={item.ownerId || ''} onChange={event => change('ownerId', event.target.value)}>
            <option value="">待分派</option>{people.map(person => <option key={person.id} value={person.id}>{person.title}</option>)}
          </select>
          {item.ownerSuggestion && <small>建议岗位：{item.ownerSuggestion}</small>}
        </label>
        {tasks.length > 1 && <div className="pplan-wide">
          <strong>前置任务</strong>
          <div className="pplan-dependencies">{tasks.filter(task => task.key !== item.key).map(task => <label key={task.key}>
            <input type="checkbox" checked={(item.dependsOn || []).includes(task.key)} onChange={event => change('dependsOn',
              event.target.checked ? [...(item.dependsOn || []), task.key] : item.dependsOn.filter(key => key !== task.key))} />
            {task.title || '待填写任务'}
          </label>)}</div>
        </div>}
      </>}
      <button type="button" className="text-button pplan-remove" onClick={remove}><Trash2 size={14} />删除{label}</button>
    </fieldset> : <dl className="pplan-source-fields pplan-item-fields">
      {[
        ['说明与产出', item.description], ['完成标准', item.acceptanceCriteria],
        ['计划开始', isTask && item.plannedStart], [isTask ? '计划完成' : '目标日期', item.plannedEnd],
        ['预计人时', isTask && item.hours != null && String(item.hours)],
        ['负责人', isTask && (people.find(person => person.id === item.ownerId)?.title || '待分派')],
        ['建议岗位', isTask && item.ownerSuggestion],
        ['前置任务', isTask && tasks.filter(task => item.dependsOn?.includes(task.key)).map(task => task.title).join('、')],
      ].filter(([, value]) => value).map(([field, value]) => <div key={field}><dt>{field}</dt><dd>{value}</dd></div>)}
    </dl>}
    {!!item.evidence?.length && <details className="pplan-evidence pplan-wide">
      <summary>查看计划引用</summary>
      {item.evidence.map((proof, position) => <blockquote key={`${proof.sourceId}-${position}`}>
        <strong>{recordSources.has(proof.sourceId) ? <a href={'#' + encodeURIComponent('record/' + proof.sourceId)}>{proof.sourceName}</a> : proof.sourceName}{proof.locator && ` · ${proof.locator}`}</strong>
        <p>{proof.quote}</p>
      </blockquote>)}
    </details>}
  </details>;
}

const draftKey = (sourceId, threadId) => JSON.stringify([sourceId, threadId || '']);

export default function ProjectPlanning({ requirementId, drafts, openRecord, onSaved, canUseSkills, initialConversation, initialTurn }) {
  const url = `/project-planning/${encodeURIComponent(requirementId)}`;
  const [context, setContext] = useState(null);
  const [thread, setThread] = useState(null);
  const [entryConversation] = useState(() => {
    const id = window.history.state?.planningConversation;
    return id && drafts.has(draftKey(requirementId, id)) ? id : initialConversation;
  });
  const [threads, setThreads] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [plan, setPlan] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [message, setMessage] = useState('');
  const [targetKey, setTargetKey] = useState('');
  const [project, setProject] = useState('');
  const [projectTitle, setProjectTitle] = useState('');
  const [operation, setOperation] = useState('');
  const busy = Boolean(operation);
  const stream = useAssistantStream(draftKey(requirementId, thread?.id));
  const [modified, setModified] = useState(false);
  const [newSuggestion, setNewSuggestion] = useState(false);
  const [error, setError] = useState('');
  const skills = useConversationSkills('project-planning', Boolean(canUseSkills));
  useSkillReceiptFocus(initialTurn, thread?.messages);

  const { setChoice } = skills;
  const restore = useCallback((next, source) => {
    const key = draftKey(requirementId, next?.id);
    if (next?.receipt) drafts.delete(key);
    const draft = drafts.get(key);
    const changed = draft && draft.updatedAt !== next?.updatedAt;
    setThread(next);
    setPlan(draft?.modified ? draft.plan : next?.plan ?? null);
    setReceipt(next?.receipt || null);
    setTargetKey(changed ? '' : draft?.targetKey ?? '');
    setModified(draft?.modified ?? false);
    setNewSuggestion(Boolean(draft?.newSuggestion || (draft?.modified && changed)));
    setProject(draft?.project ?? source.project?.id ?? '');
    setProjectTitle(draft?.projectTitle ?? '');
    setMessage(draft?.message ?? '');
    setChoice(draft?.skill ?? '');
  }, [drafts, requirementId, setChoice]);

  useEffect(() => {
    let alive = true;
    api(url + (entryConversation ? '?' + new URLSearchParams({ includeId: entryConversation }) : '')).then(result => {
      if (!alive) return;
      setContext(result);
      setThreads(result.threads || []);
      setNextCursor(result.nextCursor);
      restore(result.threads?.find(item => item.id === entryConversation) ?? null, result.source);
    }).catch(err => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [url, entryConversation, restore]);

  useEffect(() => {
    if (!context) return;
    window.history.replaceState({ ...window.history.state, planningConversation: thread?.id }, '');
  }, [context, thread?.id]);

  useEffect(() => {
    if (!context || receipt) return;
    // 核对引用会离开计划页，手工编辑随登录会话保留，仍以服务端最新回执为准。
    drafts.set(draftKey(requirementId, thread?.id), {
      updatedAt: thread?.updatedAt, plan: modified ? plan : null, modified, newSuggestion,
      targetKey, project, projectTitle, message, skill: skills.choice,
    });
  }, [drafts, context, requirementId, thread, receipt, plan, modified, newSuggestion, targetKey, project, projectTitle, message, skills.choice]);

  function chooseConversation(id) {
    const outgoingId = thread?.id || '';
    if (id === outgoingId) return;
    stream.cancel();
    setError('');
    restore(threads.find(item => item.id === id) || null, context.source);
  }

  async function chat(input) {
    const content = input.trim();
    if (!content || busy || receipt || skills.blocked) return;
    setError('');
    setOperation('chat');
    try {
      const { thread: next } = await stream.request(`${url}/chat`, { message: content, ...skills.payload, ...(thread && { threadId: thread.id }),
        ...(targetKey && { targetKey }) });
      if (!thread) drafts.delete(draftKey(requirementId));
      setThread(next);
      setThreads(current => [next, ...current.filter(item => item.id !== next.id)]);
      setReceipt(next.receipt || null);
      if (modified && targetKey) {
        setPlan(current => {
          const update = type => current[type].map(item => item.key === targetKey ? { ...item, ...next.plan[type].find(newItem => newItem.key === targetKey), ownerId: item.ownerId } : item);
          return { ...current, tasks: update('tasks'), milestones: update('milestones') };
        });
      } else if (modified) setNewSuggestion(true);
      else setPlan(next.plan);
      setMessage('');
      skills.reset();
    } catch (err) {
      if (!isAssistantStreamAbort(err)) {
        if (skills.choice && [403, 404, 409].includes(err.status)) skills.refresh();
        setError(err.message);
      }
    } finally {
      setOperation('');
    }
  }

  async function confirm() {
    if (!thread || !plan?.tasks?.length || !project || (project === newProject && !projectTitle.trim()) || busy || receipt) return;
    setError('');
    setOperation('confirm');
    try {
      const result = await api(`${url}/confirm`, {
        threadId: thread.id, updatedAt: thread.updatedAt, plan,
        ...(project === newProject ? { newProjectTitle: projectTitle.trim() } : { projectId: project }),
      });
      drafts.delete(draftKey(requirementId, thread.id));
      setThread(result.thread);
      setThreads(current => [result.thread, ...current.filter(item => item.id !== result.thread.id)]);
      setPlan(result.thread.plan);
      setReceipt(result.receipt);
      setModified(false);
      setNewSuggestion(false);
      await onSaved?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setOperation('');
    }
  }

  function updatePlan(type, items, removedKey) {
    setPlan(current => {
      const next = { ...(current || blankPlan), [type]: items };
      if (removedKey && type === 'tasks') next.tasks = next.tasks.map(task =>
        ({ ...task, dependsOn: (task.dependsOn || []).filter(key => key !== removedKey) }));
      return next;
    });
    setModified(true);
  }

  if (!context) return <section className="pplan-loading" aria-busy={!error}>
    {error ? <><p role="alert">{error}</p><button type="button" onClick={() => openRecord(requirementId)}>返回需求</button></>
      : <p>正在读取需求交接资料…</p>}
  </section>;

  const editable = !receipt && (context.canConfirm || context.canEditDraft);
  const planTitle = receipt ? '已确认项目计划' : editable ? '项目计划草稿' : '项目计划建议';
  const purpose = context.source.project ? 'project-planning.goal' : editable ? 'project-planning' : 'project-planning.view';
  const tasks = plan?.tasks || [], milestones = plan?.milestones || [];
  const recordSources = new Set([context.source.project, context.source.requirement, context.source.revision, ...(context.source.records || [])].filter(Boolean).map(record => record.id));
  const entries = [{ type: 'tasks', title: '任务', items: tasks }, { type: 'milestones', title: '里程碑', items: milestones }];
  const canConfirm = context.canConfirm && !busy && tasks.length > 0 && !!project && (project !== newProject || !!projectTitle.trim());
  return <section className="pplan" aria-label="项目计划助手">
    <h1>项目计划助手</h1>
    <ConversationLayout history={
      <ConversationHistory threads={threads} activeId={thread?.id} disabled={busy}
        onChoose={chooseConversation} onDeleted={id => {
          setThreads(current => current.filter(item => item.id !== id));
          if (thread?.id === id) chooseConversation('');
          drafts.delete(draftKey(requirementId, id));
        }}>
        <OlderConversations cursor={nextCursor} disabled={busy} load={async cursor => {
          const { threads: older, nextCursor: next } = await api(url + '?' + new URLSearchParams(conversationQuery(cursor)));
          setThreads(current => mergeConversations(current, older));
          setNextCursor(next);
        }} />
      </ConversationHistory>
    }>
      <PlanSource source={context.source} openRecord={openRecord} />
      {error && <p className="pplan-error" role="alert">{error}</p>}
      <div className="pplan-layout">
        <section className="pplan-card pplan-conversation" aria-label="计划对话">
          <h2><Sparkles size={18} />计划对话</h2>
          {!receipt && !thread?.messages?.length && <div className="pplan-intro">
            <p>{editable ? '按已确认的范围和验收条件拟订计划。交期、人员或外部依赖已明确时，可一并补充。' : '查看已确认需求的任务与里程碑建议，也可以直接提问，核对交期、依赖或工时。'}</p>
            <button type="button" className="primary" {...assistantPurposeProps(purpose)} disabled={!!busy || skills.blocked} onClick={() => chat(context.source.project ? '请按当前项目目标和交期拆解任务，并核对已有安排。' : '请按这条需求给出任务和里程碑建议。')}><Sparkles size={16} aria-hidden="true" />{editable ? '拟订计划' : '生成计划建议'}</button>
          </div>}
          <ol className="pplan-messages" aria-live="polite">
            {(thread?.messages || []).map(item => <li key={item.id} tabIndex={-1} data-message-id={item.id} className={item.role === 'user' ? 'pplan-user-turn' : ''}>
              <strong>{item.role === 'user' ? '我' : '项目计划助手'}</strong>
              {item.role === 'assistant' && <AssistantProcessTrace trace={item.replyMeta?.trace} />}
              {item.role === 'assistant' ? <AssistantReplyBody text={item.content} /> : <p>{item.content}</p>}
              {item.role === 'assistant' && <LoadedSkills skills={item.skillLoads} />}
              {item.role === 'assistant' && <AssistantReplyActions meta={item.replyMeta}
                text={item.copyText ?? projectPlanReplyText(item.content, item === thread.messages.at(-1) && !thread.receipt ? thread.plan : undefined, context.people || [])} />}
            </li>)}
          </ol>
          <AssistantStreamFeedback stream={stream} inComposer={!receipt} />
          {operation === 'confirm' && <p className="pplan-status" role="status"><LoaderCircle size={15} />正在保存项目计划</p>}
          {!receipt && <form className="pplan-prompt" onSubmit={event => { event.preventDefault(); chat(message); }}>
            {skills.controls(busy)}
            {thread?.plan && <label><span>{editable ? '本轮调整范围' : '本轮追问范围'}</span><select value={targetKey} disabled={!!busy} onChange={event => setTargetKey(event.target.value)}>
              <option value="">{editable ? '按对话要求调整' : '查看整份建议'}</option>
              {[...thread.plan.tasks, ...thread.plan.milestones].map(item => <option key={item.key} value={item.key}>{item.title}</option>)}
            </select></label>}
            <div className="message-composer">
              <FollowUpInput stream={stream} followUp={error ? undefined : thread?.messages.at(-1)?.replyMeta} onAccept={setMessage}
                aria-label="给项目计划助手的消息" placeholder={editable ? '补充交期、人员可用性或任务依赖' : '想了解哪项任务、交期或依赖？'} rows={3}
                value={message} maxLength={12000} onChange={event => setMessage(event.target.value)} disabled={busy} />
              <ComposerAction stream={stream} pending={operation === 'chat'} {...assistantPurposeProps(purpose)} disabled={!message.trim() || busy || skills.blocked} />
            </div>
          </form>}
          {receipt && <p>计划已保存。交期或依赖变更请在承接项目办理。</p>}
        </section>

        <section className="pplan-card pplan-draft" aria-label={planTitle}>
          <h2><ClipboardList size={18} />{planTitle}</h2>
          {!plan && !receipt && <p className="pplan-intro">生成后，在这里核对任务和里程碑。</p>}
          {plan?.summary && <p>{plan.summary}</p>}
          {!!plan?.openQuestions?.length && <div className="pplan-questions">
            <strong>待确认</strong><ul>{plan.openQuestions.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>}
          {newSuggestion && <div className="pplan-questions">
            <p>有新的计划建议。你编辑的草稿仍在下方。</p>
            <button type="button" onClick={() => { setPlan(thread.plan); setModified(false); setNewSuggestion(false); }}>采用最新建议</button>
          </div>}
          {receipt && <div className="pplan-receipt">
            <h3>已保存项目计划</h3>
            <p>已保存 {receipt.taskIds?.length || 0} 项任务和 {receipt.milestoneIds?.length || 0} 个里程碑。</p>
            <button type="button" className="primary" onClick={() => openRecord(receipt.projectId)}>打开承接项目<ArrowUpRight size={15} /></button>
            <ul className="pplan-saved-items">
              {(receipt.taskIds || []).map((id, index) => <li key={id}><button type="button" className="text-button" onClick={() => openRecord(id)}>
                {receipt.taskTitles?.[index] || tasks[index]?.title || `任务 ${index + 1}`}<ArrowUpRight size={14} />
              </button></li>)}
              {(receipt.milestoneIds || []).map((id, index) => <li key={id}><button type="button" className="text-button" onClick={() => openRecord(id)}>
                {receipt.milestoneTitles?.[index] || milestones[index]?.title || `里程碑 ${index + 1}`}<ArrowUpRight size={14} />
              </button></li>)}
            </ul>
          </div>}
          {plan && <>
            {entries.map(({ type, title, items }) => <section className="pplan-items" key={type}>
              <header><h3>{type === 'tasks' ? <ClipboardList size={16} /> : <CalendarDays size={16} />}{title} <span>{items.length}</span></h3>
                {editable && <button type="button" className="text-button" data-tour={type === 'tasks' ? 'project-plan-add-task' : undefined} disabled={!!busy || items.length >= (type === 'tasks' ? 20 : 12)}
                  onClick={() => updatePlan(type, [...items, { key: newRequestId(), title: '', dependsOn: [] }])}><Plus size={15} />添加{title}</button>}
              </header>
              {items.map((item, index) => <PlanItem key={item.key} item={item} index={index} type={type} people={context.people || []} tasks={tasks} recordSources={recordSources}
                locked={!!busy} editable={editable} change={(field, value) => updatePlan(type, items.map(existing => existing.key === item.key ? { ...existing, [field]: value } : existing))}
                remove={() => updatePlan(type, items.filter(existing => existing.key !== item.key), item.key)} />)}
            </section>)}
            {!receipt && context.canConfirm && <div className="pplan-confirm">
              {context.planningHold && <p>{context.planningHold}</p>}
              {!context.planningHold && <>
                {!context.source.project && <label><span>承接项目</span><select value={project} onChange={event => setProject(event.target.value)} disabled={busy}>
                  <option value="">请选择项目</option>
                  {(context.projects || []).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                  <option value={newProject}>新建项目草稿</option>
                </select></label>}
                {project === newProject && <label><span>项目名称</span><input value={projectTitle} maxLength={160} onChange={event => setProjectTitle(event.target.value)} disabled={busy} /></label>}
                <button type="button" className="primary" data-tour="project-plan-confirm" disabled={!canConfirm} onClick={confirm}>确认并保存项目计划</button>
              </>}
            </div>}
          </>}
        </section>
      </div>
    </ConversationLayout>
  </section>;
}
