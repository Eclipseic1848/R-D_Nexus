import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, CheckCircle2, ChevronRight, ClipboardList, FileText, FolderOpen, LoaderCircle, MessageSquare, Plus, RefreshCw, SendHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { api, dateText, isA, shanghaiDate, titleOf } from './api';
import './assistant-workspace.css';

const active = record => record && !record.archived && !record.deleted && !record.deletedAt;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const fieldLabels = { nameZh: '名称', description: '业务内容', acceptanceCriteria: '验收条件', ownedBy: '负责人', taskInProject: '所属项目', workAssignee: '填报人员', workFor: '关联工作', effortValue: '实际投入', effortUnit: '投入单位', reportedDate: '工作日期', aboutEntity: '关联业务对象' };
const needsDescription = capability => ['requirement.draft', 'daily.compose'].includes(capability?.id);

export function assistantContexts(capability, records, catalog) {
  if (!capability) return [];
  return records.filter(record => active(record) && capability.contextTypes?.some(type => isA(catalog, record.type, type))
    && (capability.readOnly || record.canEdit !== false) && (!capability.contextIds || capability.contextIds.includes(record.id)));
}

export function initialAssistantCapability(capabilities, context, catalog) {
  const preferred = context && (context.type === 'ProductVersion' ? 'version.check' : isA(catalog, context.type, 'Requirement') || context.type === 'RequirementRevision' ? 'requirement.impact' : isA(catalog, context.type, 'Project') ? 'project.tasks' : isA(catalog, context.type, 'Task') ? 'daily.compose' : '');
  return capabilities.find(item => item.id === preferred) || capabilities[0];
}

export function prepareAssistantRequest(capability, contextId, message, fields, records, catalog) {
  if (!capability) throw new Error('请选择要办理的事项。');
  const daily = capability.id === 'daily.compose';
  const content = message?.trim() || '';
  const blockers = daily ? fields.blockers?.trim() || '' : '';
  if (needsDescription(capability) && !content && !blockers) throw new Error(daily ? '请填写工作进展或遇到的阻塞。' : '请填写需求描述。');
  if (content.length > 6000) throw new Error('正文不能超过6000字。');
  if (!contextId && !capability.optionalContext) throw new Error(daily ? '请选择填报任务。' : '请选择业务对象。');
  if (contextId && !assistantContexts(capability, records, catalog).some(record => record.id === contextId)) throw new Error('请从列表重新选择适用的业务对象。');
  const data = {};
  for (const field of capability.fields || []) {
    const value = daily && field.key === 'reportedDate' ? fields.reportedDate || shanghaiDate() : fields[field.key];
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
    const titles = String(data.taskTitles || '').split(/\r?\n/).map(line => line.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/, '')).filter(Boolean);
    if (!titles.length || titles.length > 20 || titles.some(title => title.length > 120)) throw new Error('每行填写一项任务，一次1至20项，每项名称不超过120字。');
    if (new Set(titles).size !== titles.length) throw new Error('任务名称存在重复，请先核对逐行任务清单。');
  }
  return { capabilityId: capability.id, ...(contextId ? { contextId } : {}), ...(daily && { compose: true }),
    message: daily ? content : content || capability.label, fields: data };
}

export function assistantProposalFields(operation, catalog) {
  const order = ['nameZh', 'description', 'acceptanceCriteria', 'taskInProject', 'workFor', 'ownedBy', 'workAssignee', 'reportedDate', 'effortValue', 'effortUnit', 'aboutEntity'];
  const hidden = ['entityId', 'isSynthetic'];
  return Object.entries(operation.data || {}).filter(([key, value]) => !hidden.includes(key) && value != null).sort(([left], [right]) => (order.includes(left) ? order.indexOf(left) : 99) - (order.includes(right) ? order.indexOf(right) : 99)).map(([key, value]) => ({ key, label: fieldLabels[key] || catalog.attributes[key]?.name || catalog.relations[key]?.name || '补充信息', value, reference: Boolean(catalog.relations[key]) }));
}

export function proposalAdjustment(proposal, priorMessage = '') {
  const operations = proposal.operations || [];
  const first = operations[0]?.data || {};
  if (operations.length && operations.every(item => item.type === 'Task')) return { capabilityId: 'project.tasks', contextId: proposal.contextId || first.taskInProject || '', message: '', fields: { taskTitles: operations.map(item => item.data.nameZh).join('\n') } };
  if (operations[0]?.type === 'Requirement') return { capabilityId: 'requirement.draft', contextId: proposal.contextId || '', message: first.description || priorMessage, fields: { nameZh: first.nameZh || '', acceptanceCriteria: first.acceptanceCriteria || '' } };
  if (operations[0]?.type === 'WorkLog') return { capabilityId: 'daily.compose', contextId: proposal.contextId || first.workFor || '',
    message: proposal.original?.progress ?? (first.description || priorMessage), fields: { effortValue: first.effortValue ?? '',
      reportedDate: first.reportedDate || '', ...(proposal.original?.blockers && { blockers: proposal.original.blockers }) } };
  return null;
}

export function AssistantProposal({ proposal, catalog, records, open, confirm, cancel, adjust, busy, error, canConfirm = true }) {
  const byId = new Map(records.filter(active).map(record => [record.id, record]));
  const pending = proposal.status === 'pending';
  const saved = proposal.status === 'applied';
  const daily = Boolean(proposal.original);
  const dailyForm = daily && pending && canConfirm ? `worklog-${proposal.id}` : undefined;
  const label = saved ? '已保存' : proposal.status === 'cancelled' ? '已取消' : '待确认';
  return <section className={`aw-proposal aw-proposal-${proposal.status}`} aria-label={label} data-proposal-id={proposal.id}>
    <div className="aw-proposal-heading"><span className="aw-proposal-icon">{saved ? <CheckCircle2 size={17} /> : proposal.status === 'cancelled' ? <X size={16} /> : <ClipboardList size={17} />}</span><div><b>{proposal.summary || '业务草稿'}</b><span>{label}</span></div></div>
    <div className="aw-proposal-operations">{(proposal.operations || []).map((operation, index) => <details key={operation.data?.entityId || index} className="aw-operation" open={(proposal.operations || []).length <= 3 || index === 0}>
      <summary><div><b>{operation.data?.nameZh || catalog.classes[operation.type]?.name || '业务记录'}</b><small>{daily ? '任务日报' : (operation.kind === 'create' ? '新增' : '办理') + (catalog.classes[operation.type]?.name || '业务记录')}</small></div><ChevronRight size={14} /></summary>
      <dl>{assistantProposalFields(operation, catalog).map(field => daily && field.key === 'description' ? <div key={field.key}>
        <dt>日报正文</dt><dd>{dailyForm ? <form id={dailyForm} className="aw-field" onSubmit={event => {
          event.preventDefault(); confirm(proposal, { description: new FormData(event.currentTarget).get('description') });
        }}><textarea aria-label="日报正文" name="description" defaultValue={field.value} rows={4} maxLength={6000} disabled={busy} required /></form> : field.value}</dd>
      </div> : <div key={field.key}><dt>{field.label}</dt><dd>{field.reference ? <div className="aw-inline-references">{list(field.value).map(id => byId.has(id) ? <button key={id} type="button" onClick={() => open(id)}>{titleOf(byId.get(id))}<ArrowUpRight size={11} /></button> : <span key={id} className="aw-muted">当前不可查看的关联对象</span>)}</div> : field.key === 'effortUnit' && field.value === 'person-hour' ? '人时' : typeof field.value === 'boolean' ? field.value ? '是' : '否' : Array.isArray(field.value) ? field.value.join('、') : String(field.value)}</dd></div>)}</dl>
    </details>)}</div>
    {error && <p className="aw-inline-error" role="alert">{error}</p>}
    {pending && <div className="aw-proposal-footer"><div>{canConfirm && <button type={dailyForm ? 'submit' : 'button'} form={dailyForm} className="aw-confirm" data-confirm-proposal={proposal.id} disabled={busy} onClick={dailyForm ? undefined : () => confirm(proposal)}><Check size={14} />保存草稿</button>}{canConfirm && adjust && <button type="button" className="aw-adjust" disabled={busy} onClick={() => adjust(proposal)}>{daily ? '修改填报' : '调整内容'}</button>}<button type="button" className="aw-cancel" data-cancel-proposal={proposal.id} disabled={busy} onClick={() => cancel(proposal)}>取消</button></div></div>}
    {saved && (proposal.recordIds || []).length > 0 && <div className="aw-saved-records"><span>{daily ? '查看日报' : '已创建的业务记录'}</span>{proposal.recordIds.map((id, index) => <button key={id} type="button" onClick={() => open(id)}>{titleOf(byId.get(id)) === '未填写' ? proposal.operations?.[index]?.data.nameZh || id : titleOf(byId.get(id))}<ArrowUpRight size={12} /></button>)}</div>}
  </section>;
}

export function AssistantMessage({ message, catalog, records, open, proposalHandlers, proposalBusy, proposalError, user }) {
  const isUser = message.role === 'user';
  return <article className={`aw-message ${isUser ? 'aw-message-user' : 'aw-message-assistant'}`} data-message-id={message.id}>
    <div className={`aw-message-avatar ${isUser ? 'aw-avatar-user' : ''}`}>{isUser ? (user?.name || '我').slice(0, 1) : <SlidersHorizontal size={16} />}</div>
    <div className="aw-message-main"><div className="aw-message-byline"><b>{isUser ? user?.name || '我' : '研发工作助手'}</b>{message.createdAt && <time dateTime={message.createdAt}>{dateText(message.createdAt)}</time>}</div><div className="aw-message-content">{message.content}</div>
      {!isUser && message.references?.length > 0 && <details className="aw-references" aria-label="业务资料引用" open={message.references.length <= 4}><summary><FolderOpen size={13} />引用资料 · {message.references.length}项<ChevronRight size={12} /></summary><div>{message.references.map(reference => <button key={reference.id} type="button" onClick={() => open(reference.id)}><FileText size={12} /><span>{reference.name || reference.id}</span><small>{catalog.classes[reference.type]?.name || '业务对象'}</small><ArrowUpRight size={11} /></button>)}</div></details>}
      {!isUser && message.proposal && <AssistantProposal proposal={message.proposal} catalog={catalog} records={records} open={open} {...proposalHandlers} busy={proposalBusy} error={proposalError?.[message.proposal.id]} canConfirm={user?.role !== 'viewer'} />}
    </div>
  </article>;
}

export function AssistantWorkspace({ catalog, records, user, contextId, dailyOnly, open, refresh, notify }) {
  const [capabilities, setCapabilities] = useState([]), [threads, setThreads] = useState([]), [activeThreadId, setActiveThreadId] = useState(null);
  const [capabilityId, setCapabilityId] = useState(''), [selectedContext, setSelectedContext] = useState(contextId || '');
  const [message, setMessage] = useState(''), [fields, setFields] = useState({}), [loading, setLoading] = useState(true), [submitting, setSubmitting] = useState(false), [proposalBusy, setProposalBusy] = useState(null);
  const [loadError, setLoadError] = useState(''), [inputError, setInputError] = useState(''), [proposalError, setProposalError] = useState({}), [adjustmentNote, setAdjustmentNote] = useState('');
  const inputRef = useRef(), formRef = useRef(), messagesRef = useRef();
  const activeRecords = useMemo(() => records.filter(active), [records]);
  const byId = useMemo(() => new Map(activeRecords.map(record => [record.id, record])), [activeRecords]);
  const capability = capabilities.find(item => item.id === capabilityId);
  const daily = capability?.id === 'daily.compose';
  const thread = threads.find(item => item.id === activeThreadId);
  const context = byId.get(selectedContext);
  const busy = loading || submitting || Boolean(proposalBusy);
  const allowedContexts = useMemo(() => assistantContexts(capability, activeRecords, catalog), [capability, activeRecords, catalog]);
  const chooseCapability = (next, preferredContext = selectedContext) => {
    setCapabilityId(next?.id || ''); setMessage(''); setFields({}); setInputError(''); setAdjustmentNote('');
    setSelectedContext(assistantContexts(next, activeRecords, catalog).some(record => record.id === preferredContext) ? preferredContext : '');
  };
  const mergeThread = next => {
    setThreads(current => [next, ...current.filter(item => item.id !== next.id)]);
    setActiveThreadId(next.id);
  };
  const load = useCallback(async () => {
    setLoading(true); setLoadError('');
    try {
      const data = await api('/assistant');
      const available = data.capabilities.filter(item => !dailyOnly || item.id === 'daily.compose')
        .map(item => item.id === 'daily.compose' ? { ...item, contextIds: dailyOnly ? data.dailyTaskIds.filter(id => id === contextId) : data.dailyTaskIds } : item);
      setCapabilities(available);
      setThreads((data.threads || []).filter(item => !dailyOnly || (item.capabilityId === 'daily.compose' && item.contextId === contextId)));
      setCapabilityId(current => available.some(item => item.id === current) ? current : initialAssistantCapability(available, records.find(record => record.id === contextId), catalog)?.id || '');
    } catch (error) { setLoadError(error.message); } finally { setLoading(false); }
  }, [catalog, contextId, dailyOnly, user?.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (contextId) { setSelectedContext(contextId); setCapabilityId(''); setActiveThreadId(null); setMessage(''); setFields({}); setInputError(''); }
  }, [contextId]);
  useEffect(() => {
    const node = messagesRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [activeThreadId, thread?.messages?.length, proposalBusy]);
  const startNew = () => {
    setActiveThreadId(null); setMessage(''); setFields({}); setInputError(''); setProposalError({}); setAdjustmentNote('');
    inputRef.current?.focus();
  };
  const selectThread = item => {
    setActiveThreadId(item.id); setMessage(''); setFields({}); setInputError(''); setAdjustmentNote('');
    if (capabilities.some(capability => capability.id === item.capabilityId)) setCapabilityId(item.capabilityId);
    setSelectedContext(item.contextId || '');
  };
  const send = async event => {
    event.preventDefault(); if (busy) return;
    let payload;
    try { payload = prepareAssistantRequest(capability, selectedContext, message, fields, activeRecords, catalog); } catch (error) { setInputError(error.message); return; }
    setSubmitting(true); setInputError('');
    try {
      const data = await api('/assistant/chat', { ...payload, ...(activeThreadId ? { threadId: activeThreadId } : {}) });
      mergeThread(data.thread); setMessage(''); setFields({}); setAdjustmentNote('');
    } catch (error) { setInputError(error.message); } finally { setSubmitting(false); }
  };
  const proposalAction = async (proposal, action, input) => {
    if (busy || !thread) return null;
    setProposalBusy(proposal.id); setProposalError(current => ({ ...current, [proposal.id]: '' }));
    try {
      const data = await api(`/assistant/proposals/${encodeURIComponent(proposal.id)}/${action}`, { threadId: thread.id, ...input });
      mergeThread(data.thread);
      if (action === 'confirm') {
        try { await refresh(); } catch { notify?.('草稿已保存，请刷新业务列表查看。'); return data; }
      }
      if (data.message) notify?.(data.message);
      return data;
    } catch (error) { setProposalError(current => ({ ...current, [proposal.id]: error.message })); return null; }
    finally { setProposalBusy(null); }
  };
  const adjust = async proposal => {
    const index = thread.messages.findIndex(item => item.proposal?.id === proposal.id);
    const prior = thread.messages.slice(0, index).reverse().find(item => item.role === 'user')?.content || '';
    const input = proposalAdjustment(proposal, prior);
    if (!input || !capabilities.some(item => item.id === input.capabilityId)) return;
    const result = await proposalAction(proposal, 'cancel');
    if (!result) return;
    setCapabilityId(input.capabilityId); setSelectedContext(input.contextId); setMessage(input.message); setFields(input.fields);
    setInputError(''); setAdjustmentNote('修改下方内容后，选择“整理草稿”。'); inputRef.current?.focus();
  };
  const fieldControl = field => {
    const initial = daily && field.key === 'reportedDate' ? shanghaiDate() : '';
    const props = { id: `assistant-field-${field.key}`, name: field.key, value: fields[field.key] ?? initial, disabled: busy, required: field.required, onChange: event => setFields(current => ({ ...current, [field.key]: event.target.value })) };
    if (field.type === 'textarea') return <textarea {...props} rows={2} placeholder={field.key === 'taskTitles' ? '梳理验收条件\n实现关联查询\n完成回归验证' : '请填写明确、可核对的条件'} />;
    if (field.type === 'reference') return <select {...props}><option value="">请选择</option>{activeRecords.filter(record => !field.targetType || isA(catalog, record.type, field.targetType)).map(record => <option key={record.id} value={record.id}>{titleOf(record)}</option>)}</select>;
    if (field.type === 'select') return <select {...props}><option value="">请选择</option>{(field.options || []).map(option => <option key={typeof option === 'string' ? option : option.value} value={typeof option === 'string' ? option : option.value}>{typeof option === 'string' ? option : option.label}</option>)}</select>;
    return <input {...props} type={['number', 'date'].includes(field.type) ? field.type : 'text'} step={field.type === 'number' ? 'any' : undefined} />;
  };
  return <section className="aw-workspace" aria-label="研发工作助手">
    <aside className="aw-history"><div className="aw-history-heading"><span><MessageSquare size={16} />历史对话</span><button type="button" className="aw-history-refresh" aria-label="刷新历史对话" disabled={busy} onClick={load}><RefreshCw size={13} /></button></div><button type="button" className="aw-new-thread" disabled={busy} onClick={startNew}><Plus size={15} />{dailyOnly ? '新日报' : '新任务'}</button><div className="aw-thread-list">{threads.map(item => <button type="button" key={item.id} className={item.id === activeThreadId ? 'active' : ''} disabled={busy} onClick={() => selectThread(item)}><MessageSquare size={13} /><div><b>{item.title || '工作任务'}</b><span>{dateText(item.updatedAt || item.createdAt)}</span></div>{item.messages?.some(message => message.proposal?.status === 'pending') && <i title="有待确认草稿" />}</button>)}{!threads.length && !loading && <p className="aw-history-empty">暂无历史对话</p>}</div></aside>
    <div className="aw-main"><header className="aw-modebar"><div><span className="aw-mode-mark"><SlidersHorizontal size={15} /></span><b>{thread?.title || (dailyOnly ? '任务日报' : '研发工作助手')}</b></div></header>
      <div className="aw-messages" ref={messagesRef} aria-busy={submitting || Boolean(proposalBusy)}>
        {loadError && <div className="aw-load-error" role="alert"><p>{loadError}</p><button type="button" onClick={load} disabled={loading}><RefreshCw size={14} />重试加载</button></div>}
        {loading && <div className="aw-loading" role="status"><LoaderCircle size={19} className="aw-spin" /><span>正在读取对话…</span></div>}
        {!loading && !loadError && !thread?.messages?.length && <div className="aw-welcome"><span className="aw-welcome-icon"><SlidersHorizontal size={27} /></span><h2>{dailyOnly ? titleOf(context) : '要办理哪项工作？'}</h2>{!dailyOnly && <div className="aw-starters">{capabilities.map(item => <button type="button" key={item.id} className={item.id === capabilityId ? 'active' : ''} onClick={() => chooseCapability(item)}><span>{item.readOnly ? <FolderOpen size={16} /> : <ClipboardList size={16} />}</span><div><b>{item.label}</b></div><ArrowRight size={14} /></button>)}</div>}</div>}
        {thread?.messages?.map(message => <AssistantMessage key={message.id} message={message} catalog={catalog} records={records} open={open} user={user} proposalBusy={busy} proposalError={proposalError} proposalHandlers={{ confirm: (proposal, input) => proposalAction(proposal, 'confirm', input), cancel: proposal => proposalAction(proposal, 'cancel'), adjust }} />)}
        {submitting && <div className="aw-request-status" role="status"><LoaderCircle size={14} className="aw-spin" />{capability?.readOnly ? '正在查询…' : '正在整理草稿…'}</div>}
        {proposalBusy && <div className="aw-request-status" role="status"><LoaderCircle size={14} className="aw-spin" />正在更新草稿…</div>}
      </div>
      <form ref={formRef} className="aw-composer" onSubmit={send}>
        {adjustmentNote && <p className="aw-adjustment-note" role="status">{adjustmentNote}</p>}
        <div className="aw-composer-heading"><span>{capability?.label || '选择办理事项'}</span>{context && <button type="button" onClick={() => open(context.id)}><FolderOpen size={12} />{titleOf(context)}<ArrowUpRight size={11} /></button>}</div>
        {(capability?.fields || []).length > 0 && <div className="aw-capability-fields">{capability.fields.map(field => <label key={field.key} className={`aw-field ${field.type === 'textarea' ? 'aw-field-wide' : ''}`} htmlFor={`assistant-field-${field.key}`}><span>{field.label}{field.required && <i aria-label="必填">*</i>}</span>{fieldControl(field)}</label>)}</div>}
        {needsDescription(capability) && <label className="aw-message-input" htmlFor="assistant-message"><span>{daily ? '工作进展' : '需求描述'}</span><textarea id="assistant-message" ref={inputRef} value={message} onChange={event => setMessage(event.target.value)} disabled={busy} rows={2} maxLength={6000} required={!daily} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); formRef.current?.requestSubmit(); } }} /></label>}
        {daily && <label className="aw-message-input" htmlFor="assistant-blockers"><span>遇到的阻塞</span><textarea id="assistant-blockers" value={fields.blockers ?? ''} onChange={event => setFields(current => ({ ...current, blockers: event.target.value }))} disabled={busy} rows={2} maxLength={3000} /></label>}
        {inputError && <p className="aw-inline-error" role="alert">{inputError}</p>}
        <div className="aw-composer-footer"><button type="submit" className="aw-send" disabled={busy || !capability || Boolean(loadError)}>{submitting ? <LoaderCircle size={15} className="aw-spin" /> : <SendHorizontal size={15} />}{submitting ? '正在处理' : capability?.readOnly ? '查询' : '整理草稿'}</button></div>
      </form>
    </div>
    <aside className="aw-settings"><div className="aw-settings-heading"><SlidersHorizontal size={15} /><h3>{dailyOnly ? '关联任务' : '办理事项'}</h3></div>{!dailyOnly && <><label className="aw-setting-field"><span>事项</span><select value={capabilityId} disabled={busy || !capabilities.length} onChange={event => chooseCapability(capabilities.find(item => item.id === event.target.value))}>{!capabilities.length && <option value="">请选择</option>}{capabilities.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><label className="aw-setting-field"><span>业务对象{capability?.optionalContext && <small>可选</small>}</span><select value={selectedContext} disabled={busy || !capability} onChange={event => { setSelectedContext(event.target.value); setInputError(''); }}><option value="">{capability?.optionalContext ? '不关联项目' : '请选择业务对象'}</option>{allowedContexts.map(record => <option key={record.id} value={record.id}>{titleOf(record)}</option>)}</select>{!allowedContexts.length && capability && !capability.optionalContext && <small className="aw-setting-warning">暂无可办理的{capability.contextTypes?.map(type => catalog.classes[type]?.name || '业务对象').join('、')}。</small>}</label></>}
      {context && <div className="aw-context-card"><span>{catalog.classes[context.type]?.name || '业务对象'}</span><button type="button" onClick={() => open(context.id)}>{titleOf(context)}<ArrowUpRight size={13} /></button><small>{context.id}</small>{context.data.ownedBy && byId.has(context.data.ownedBy) && <p>负责人 · {titleOf(byId.get(context.data.ownedBy))}</p>}</div>}
    </aside>
  </section>;
}
