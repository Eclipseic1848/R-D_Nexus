import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, CheckCircle2, ChevronLeft, ChevronRight, Download, FileJson, Layers, Network, Plus, Search, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { accountRoleNames, canChooseManagementOrganization, effectiveManagementOrganizationId, isManagementRole } from '../../shared/organization/account-roles.mjs';
import { MAX_BUSINESS_SPREADSHEET_BYTES } from '../../shared/imports/business-import.mjs';
import { api, download, dateText, shanghaiDate, shanghaiDateTime, shanghaiInstant, titleOf } from '../api/api';
import { rosterPreviewKey } from '../organization/roster-preview-storage.js';
import { auditActionName } from '../../shared/audit/audit-action.js';
import { DetailButton } from '../components/DetailDialog.tsx';
import { WorkspaceTabs } from '../workspace/WorkspaceTabs';
import { businessModules } from '../management/management';

const GovernanceReview = lazy(() => import('../governance/GovernanceReview'));
const OntologyGraph = lazy(() => import('../ontology/OntologyGraph.tsx'));

const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const contains = (value, query) => String(value || '').toLowerCase().includes(query.trim().toLowerCase());
const fieldName = field => field.id === 'isSynthetic' ? '数据生成标记' : field.name;
const isA = (catalog, type, parent) => {
  const seen = new Set();
  while (catalog.classes[type] && !seen.has(type)) {
    if (type === parent) return true;
    seen.add(type); type = catalog.classes[type].parent;
  }
  return false;
};
const fieldTypes = { string: '文本', integer: '整数', decimal: '数值', number: '数值', date: '日期', dateTime: '时间', boolean: '是 / 否', duration: '时长' };
const noDirectCreate = new Set(['ActionExecution', 'AuditRecord', 'StateRecord', 'Approval', 'Decision']);
const maxBusinessSpreadsheetMB = MAX_BUSINESS_SPREADSHEET_BYTES / (1024 * 1024);
const spreadsheetMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function Empty({ children = '没有符合条件的内容' }) {
  return <div className="empty"><Layers size={28} /><b>{children}</b></div>;
}

function Pager({ page, setPage, total, size = 20 }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="pagination"><span>共 {total} 项</span><div><button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button><span>{page} / {pages}</span><button type="button" aria-label="下一页" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></div></div>;
}

function useReturnedRecordFocus(params) {
  const id = params.get('focusRecord');
  useEffect(() => {
    if (!id) return;
    const frame = requestAnimationFrame(() => document.querySelector(`[data-return-record="${CSS.escape(id)}"]`)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [id]);
}

function TypeLinks({ types, catalog, select }) {
  return <div className="inline-links">{list(types).map(type => <button type="button" className="text-button" key={type} onClick={() => select(type)}>{catalog.classes[type]?.name || type}</button>)}</div>;
}

function OntologyPage({ route, catalog, state, records, open, create, navigate, params, updateParams }) {
  useReturnedRecordFocus(params);
  const [, initialTab = 'classes', initialId] = route.split('/');
  const requestedTab = params.get('tab') || initialTab;
  const tab = ['classes', 'relations', 'attributes', 'rules', 'applications', 'graph'].includes(requestedTab) ? requestedTab : 'classes';
  const query = params.get('q') ?? (!params.has('tab') && tab !== 'classes' ? initialId || '' : '');
  const definition = params.get('definition');
  const group = params.get('group') || '';
  const selectedId = params.get('selected') || (initialTab === 'classes' && initialId) || 'Requirement';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const instancePage = Math.max(1, Number(params.get('instances')) || 1);
  const setPage = value => updateParams({ page: value });
  const setInstancePage = value => updateParams({ instances: value });
  const classes = Object.values(catalog.classes);
  const workflows = state.workflowCatalog || [];
  const selectType = type => updateParams({ tab: 'classes', selected: type, q: null, definition: null, group: null, page: null, instances: null });
  const review = id => <button type="button" className="text-button" {...assistantPurposeProps(`governance-review/ontology/${tab}/${id}`)} onClick={() => navigate(`governance-review/ontology/${tab}/${id}`)}><Sparkles size={14} aria-hidden="true" />核对治理影响</button>;
  const source = tab === 'classes' ? classes : tab === 'relations' ? Object.values(catalog.relations) : tab === 'attributes' ? Object.values(catalog.attributes) : tab === 'rules' ? catalog.rules : tab === 'applications' ? catalog.applications : [];
  const filtered = source.filter(item => (!definition || item.id === definition) && contains(`${item.id} ${item.name} ${item.definition || item.rule || ''} ${(item.from || item.subjects || []).map(type => catalog.classes[type]?.name).join(' ')}`, query)
    && (!group || tab !== 'classes' || (group === 'Core' ? item.group === 'Core' : catalog.groups.find(entry => entry.id === group)?.members.includes(item.id))));
  const selected = filtered.find(item => item.id === selectedId) || filtered[0];
  const classSchema = tab === 'classes' && selected ? catalog.schema.$defs[selected.id] : null;
  const instances = tab === 'classes' && selected ? records.filter(record => isA(catalog, record.type, selected.id)) : [];
  const ancestors = [];
  if (tab === 'classes' && selected) {
    let parent = catalog.classes[selected.parent];
    while (parent && !ancestors.some(item => item.id === parent.id)) { ancestors.unshift(parent); parent = catalog.classes[parent.parent]; }
  }
  const tabs = [['classes', '业务对象', classes.length], ['relations', '对象关系', Object.keys(catalog.relations).length], ['attributes', '数据属性', Object.keys(catalog.attributes).length], ['rules', '管理规则', catalog.rules.length], ['applications', '管理应用', catalog.applications.length], ['graph', '模型图']];
  return <>
    <section className="panel content-panel" data-tour-page={`ontology/${tab}`}>
      <div className="panel-title"><div><h2>研发本体模型</h2><p>模型版本 {catalog.sourceVersion} · {catalog.groups.length} 个业务领域</p></div><Network size={22} /></div>
      <WorkspaceTabs className="detail-tabs" label="本体内容" tabs={tabs.map(([id, label, count]) => ({ id, label, count }))} active={tab} select={id => updateParams({ tab: id, q: null, definition: null, page: null, instances: null })}>
      {tab === 'graph' ? <Suspense fallback={<p role="status">正在打开模型图…</p>}><OntologyGraph catalog={catalog} params={params} updateParams={updateParams} navigate={navigate} /></Suspense> : <>
      <div className="filterbar"><label className="search-input"><Search size={16} /><input aria-label="搜索本体模型" placeholder="搜索名称、标识或定义" value={query} onChange={event => updateParams({ tab, q: event.target.value, definition: null, page: null, instances: null })} /></label>{tab === 'classes' && <select aria-label="筛选本体领域" value={group} onChange={event => updateParams({ group: event.target.value, page: null, instances: null })}><option value="">全部业务领域</option><option value="Core">基础对象</option>{catalog.groups.map(item => <option key={item.id} value={item.id}>{businessModules[item.id]?.label || item.name}</option>)}</select>}{definition && <button type="button" className="text-button" onClick={() => updateParams({ definition: null, q: null, page: null })}>查看全部</button>}<span className="muted">{filtered.length} 项</span></div>
      {tab === 'classes' && <div className="model-layout">
        <div className="class-list" role="group" aria-label="业务对象类型，使用上下方向键切换">{filtered.map((item, index) => <button type="button"
          className={item.id === selected?.id ? 'selected' : ''} key={item.id}
          aria-pressed={item.id === selected?.id} tabIndex={item.id === selected?.id ? 0 : -1}
          onClick={() => updateParams({ selected: item.id, instances: null })}
          onKeyDown={event => {
            const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: filtered.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = event.currentTarget.parentElement?.children[next];
            if (target instanceof HTMLButtonElement) { target.click(); target.focus(); }
          }}><b>{item.name}</b><small>{item.id}</small></button>)}{!filtered.length && <Empty />}</div>
        {selected && <div className="class-detail">
          <div className="panel-title"><div><h2>{selected.name}</h2><p>{selected.id} · {selected.group === 'Core' ? '基础对象' : businessModules[catalog.groups.find(item => item.id === selected.group || item.name === selected.group)?.id]?.label || selected.group}</p></div><div className="heading-actions">{review(selected.id)}{state.createTypes?.includes(selected.id) && <button type="button" className="primary" onClick={() => create(selected.id)}><Plus size={15} />新增{selected.name}</button>}</div></div>
          <p>{selected.definition}</p>
          <div className="inline-links"><span className="muted">继承路径</span>{ancestors.map(item => <span key={item.id}><button type="button" className="text-button" onClick={() => selectType(item.id)}>{item.name}</button> / </span>)}<b>{selected.name}</b></div>
          <h3>属性、关系与约束</h3>
          <div className="table-wrap model-fields" role="region" tabIndex={0} aria-label="属性、关系与约束"><table><thead><tr><th>字段</th><th>类型 / 关联对象</th><th>填写约束</th><th>定义与口径</th></tr></thead><tbody>{(catalog.effectiveSlots[selected.id] || []).map(id => {
            const field = catalog.attributes[id] || catalog.relations[id];
            const schema = classSchema.properties[id];
            const required = classSchema.required?.includes(id);
            return <tr key={id}><td><b>{fieldName(field)}</b><small>{id}</small>{!field.from.includes(selected.id) && <small className="muted">继承字段</small>}</td><td>{catalog.relations[id] ? <TypeLinks types={field.to} catalog={catalog} select={selectType} /> : fieldTypes[field.type] || field.type}</td><td>{required ? '必填' : '选填'} · {field.count}{schema.minItems && <small>至少 {schema.minItems} 个关联</small>}{schema.minimum !== undefined && <small>最小值 {schema.minimum}</small>}{schema.maximum !== undefined && <small>最大值 {schema.maximum}</small>}</td><td>{field.definition || field.rule}{schema.pattern && <details><summary className="disclosure-row">格式约束</summary><code>{schema.pattern}</code></details>}</td></tr>;
          })}</tbody></table></div>
          <div className="panel-title"><div><h3>业务记录</h3><p>含下级类型，共 {instances.length} 项</p></div></div>
          {instances.slice((instancePage - 1) * 8, instancePage * 8).map(record => <button type="button" key={record.id} className="focus-row" data-return-record={record.id} onClick={() => open(record.id)}><div><b>{titleOf(record)}</b><p>{record.id} · {catalog.classes[record.type].name}</p></div><ArrowUpRight size={16} /></button>)}
          {!instances.length ? <Empty>暂无此类记录</Empty> : <Pager page={instancePage} setPage={setInstancePage} total={instances.length} size={8} />}
        </div>}
      </div>}
      {['relations', 'attributes'].includes(tab) && <><div className="table-wrap responsive-rows"><table><thead><tr><th>{tab === 'relations' ? '关系' : '属性'}</th><th>适用对象</th><th>{tab === 'relations' ? '关联目标' : '数据类型'}</th><th>数量约束</th><th>定义与约束</th></tr></thead><tbody>{filtered.slice((page - 1) * 20, page * 20).map(item => <tr key={item.id}><td><b>{fieldName(item)}</b><small>{item.id}</small>{review(item.id)}</td>
        <td data-label="适用对象"><TypeLinks types={item.from} catalog={catalog} select={selectType} /></td>
        <td data-label={tab === 'relations' ? '关联目标' : '数据类型'}>{tab === 'relations' ? <TypeLinks types={item.to} catalog={catalog} select={selectType} /> : fieldTypes[item.type] || item.type}</td><td data-label="数量约束">{item.count}</td>
        <td data-label="定义与约束">{item.definition || item.rule}{item.inverse && item.inverse !== '—' && <small>逆关系：{catalog.relations[item.inverse]?.name || item.inverse}</small>}{item.traits && item.traits !== '普通' && <small>{item.traits}</small>}</td></tr>)}</tbody></table></div>{!filtered.length && <Empty />}<Pager page={page} setPage={setPage} total={filtered.length} /></>}
      {tab === 'rules' && <div className="rule-catalog">{filtered.map(rule => {
        const actions = workflows.filter(action => action.rules?.includes(rule.id));
        return <article className="panel content-panel" key={rule.id}><div className="panel-title"><div><h3>{rule.id} · {rule.name}</h3><p>{rule.definition}</p></div>{review(rule.id)}</div><TypeLinks types={rule.subjects} catalog={catalog} select={selectType} /><p><b>预检查：</b>{rule.automated_prechecks}</p><p><b>办理要求：</b>{rule.platform_work}</p><DetailButton title={rule.name} label="相关办理动作" trigger={`相关办理动作 · ${actions.length} 项`}>{actions.length ? actions.map(action => <div className="rule-action" key={action.id}><b>{action.label}</b><p>{action.from?.length ? action.from.join('、') : '适用状态'} → {action.to || '记录办理结果'}</p><TypeLinks types={action.types} catalog={catalog} select={selectType} /><small>需填写：{action.fields?.map(field => field.label).join('、') || '按档案要求办理'}</small></div>) : <p className="muted">暂无关联办理事项</p>}</DetailButton></article>;
      })}{!filtered.length && <Empty />}<DetailButton title="自动检查" trigger={`查看 ${catalog.prechecks.length} 项自动检查`}>{catalog.prechecks.map(check => <div className="rule-action" key={check.id}><h4>{check.id} · {check.name}</h4><p>{check.implemented}</p></div>)}</DetailButton></div>}
      {tab === 'applications' && <div className="operation-grid">{filtered.map(application => <article className="panel content-panel" key={application.id}><BookOpen size={22} /><h3>{application.name}</h3><b>{application.question}</b><p>{application.definition}</p><TypeLinks types={application.members} catalog={catalog} select={selectType} />{catalog.scenes.filter(scene => scene.id === application.scene).map(scene => <DetailButton key={scene.id} title={scene.name} label="关系路径" trigger={`${scene.name} · 关系路径`}><p>{scene.description}</p><button type="button" className="text-button" onClick={() => navigate(`ontology?tab=graph&graphView=scene&graphScene=${encodeURIComponent(scene.id)}`)}>在模型图查看</button>{scene.edges.map(([from, relation, to], index) => <p key={`${relation}-${index}`}>{catalog.classes[from]?.name} — {catalog.relations[relation]?.name || relation} — {catalog.classes[to]?.name}</p>)}</DetailButton>)}</article>)}{!filtered.length && <Empty />}</div>}
      </>}
      </WorkspaceTabs>
    </section>
  </>;
}

const accountRoleMatrix = [
  ['admin', '管理账户、维护组织人事档案、导入数据和查看审计', '维护授权与主数据，业务审批由有权岗位办理'],
  ['director', '办理中心管理事务及相应审批，复核中心及下属部门的薪酬、绩效和文化评价', '授权中心及下级组织、本人负责的项目'],
  ['manager', '办理日常事务及相应审批', '授权组织及下级组织、本人负责的项目'],
  ['member', '维护本人业务记录、办理分派任务和填报', '常规记录可查阅，按本人职责办理'],
  ['viewer', '查阅常规业务记录', '只读'],
];

function accountStatus(account, now) {
  if (!account.active) return '已停用';
  return account.expiresAt && Date.parse(account.expiresAt) <= now ? '授权已到期' : '已启用';
}

function AccountsPanel({ state, records, catalog, create, refresh, notify, resetPassword }) {
  const initial = () => ({ username: '', name: '', role: 'member', personId: '', managementOrgId: '', password: '', active: true, expiresAt: '' });
  const [accounts, setAccounts] = useState([]);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState(initial);
  const newAccountDraft = useRef(null);
  const editBaseline = useRef(null);
  const [latestAuthorization, setLatestAuthorization] = useState(null);
  const [editingName, setEditingName] = useState('');
  const editing = Boolean(editingName);
  const [pendingEdit, setPendingEdit] = useState(null);
  const editDialog = useRef(null);
  const [pendingDisable, setPendingDisable] = useState(null);
  const [disableError, setDisableError] = useState('');
  const disableDialog = useRef(null);
  const disableSource = useRef(null);
  const accountSearch = useRef(null);
  useEffect(() => {
    if (!pendingEdit) return;
    const dialog = editDialog.current;
    dialog.showModal();
    return () => dialog.close();
  }, [pendingEdit]);
  useEffect(() => {
    if (!pendingDisable) return;
    const dialog = disableDialog.current;
    dialog.showModal();
    return () => dialog.close();
  }, [pendingDisable]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const source = disableSource.current;
    if (pendingDisable || busy || !source) return;
    (source.isConnected ? source : accountSearch.current)?.focus();
    disableSource.current = null;
  }, [pendingDisable, busy]);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [writeResult, setWriteResult] = useState('');
  const [loaded, setLoaded] = useState(false);
  const editSource = useRef(null);
  const formTitle = useRef(null);
  useEffect(() => {
    let active = true;
    api('/accounts').then(result => { if (active) { setAccounts(result.accounts); setLoaded(true); } }).catch(failure => { if (active) setListError(failure.message); });
    return () => { active = false; };
  }, []);
  const change = (field, value) => setForm(current => ({
    ...current, [field]: value, ...((field === 'role' || field === 'personId') && { managementOrgId: '' }),
  }));
  const personRecords = records.filter(record => isA(catalog, record.type, 'Person') && !record.deleted && !record.archived);
  const people = personRecords.filter(record => editing || !state.workDatabase || !accounts.some(account => account.personId === record.id));
  const now = Date.now();
  const filteredAccounts = accounts.filter(account => {
    const text = (`${account.name} ${account.username || account.id} ${accountRoleNames[account.role] || ''} `
      + `${accountStatus(account, now)} ${account.expiresAt ? dateText(account.expiresAt) : '长期有效'}`).toLowerCase();
    return !query.trim() || query.trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
  });
  const organizations = records.filter(record => !record.deleted && !record.archived
    && (isA(catalog, record.type, 'Organization') || isA(catalog, record.type, 'OrganizationalUnit')));
  const orgById = new Map(organizations.map(record => [record.id, record]));
  const managementOptions = state.workDatabase && isManagementRole(form.role)
    ? organizations.filter(record => canChooseManagementOrganization(form.role, form.personId, record.id, records))
    : [];
  const selectedManagementOrgId = form.managementOrgId;
  const invalidManagementOrg = selectedManagementOrgId && !managementOptions.some(record => record.id === selectedManagementOrgId);
  const managementScope = account => {
    const organization = orgById.get(effectiveManagementOrganizationId(account, records));
    if (organization) return `${titleOf(organization)}及下级组织、本人负责的项目`;
    return account.managementOrgId ? '管理组织已失效，请重新选择。可办理本人事项和本人负责的项目' : '本人事项及本人负责的项目';
  };
  const createPerson = () => create('Person', { nameZh: form.name }, person => {
    setForm(current => ({ ...current, personId: person.id, name: titleOf(person), managementOrgId: '' }));
  });
  const focusForm = () => {
    requestAnimationFrame(() => {
      formTitle.current?.focus({ preventScroll: true });
      formTitle.current?.scrollIntoView({ block: 'start' });
    });
  };
  const edit = (account, source) => {
    if (!editing) newAccountDraft.current = { ...form, password: '' };
    const local = account.expiresAt ? shanghaiDateTime(account.expiresAt) : '';
    const fields = { username: account.username || account.id, name: account.name, role: account.role, personId: account.personId,
      managementOrgId: account.managementOrgId || '', password: '', active: account.active, expiresAt: local };
    editBaseline.current = { ...fields, version: account.version };
    setForm(fields);
    setLatestAuthorization(null);
    editSource.current = source;
    setEditingName(account.name); setError(''); setPendingDisable(null);
    focusForm();
  };
  const chooseAccount = (account, source) => {
    if (editing && (account.username || account.id) === form.username) {
      focusForm();
    } else if (editing && Object.keys(form).some(field => form[field] !== editBaseline.current[field])) {
      setPendingEdit({ account, source });
    } else edit(account, source);
  };
  const continueEditing = () => {
    setPendingEdit(null);
    focusForm();
  };
  const readAccounts = async () => {
    try {
      setAccounts((await api('/accounts')).accounts); setLoaded(true); setListError(''); setWriteResult('');
    } catch (failure) { setListError(failure.message); }
  };
  const accountWritten = async (account, message) => {
    setAccounts(current => current.some(item => item.username === account.username)
      ? current.map(item => item.username === account.username ? account : item) : [...current, account]);
    setWriteResult(message);
    notify(message);
    await readAccounts();
    await refresh().catch(() => {});
  };
  const editedFields = () => Object.fromEntries(['name', 'role', 'personId', 'managementOrgId', 'expiresAt']
    .filter(key => form[key] !== editBaseline.current[key]).map(key => [key, form[key]]));
  const reviewLatest = () => {
    const changes = editedFields();
    if (changes.role || changes.personId) changes.managementOrgId = form.managementOrgId;
    edit(latestAuthorization, editSource.current);
    setForm(current => ({ ...current, ...changes }));
  };
  const rememberLatest = failure => {
    const latest = failure.details?.currentAccount;
    if (latest) setAccounts(current => current.map(account => account.username === latest.username ? latest : account));
    return latest;
  };
  const save = async (event) => {
    event.preventDefault();
    if (latestAuthorization) return;
    setBusy(true); setError('');
    try {
      const body = editing ? { username: form.username, version: editBaseline.current.version, ...editedFields() } : { ...form };
      if (Object.hasOwn(body, 'expiresAt')) body.expiresAt = form.expiresAt ? shanghaiInstant(form.expiresAt) : null;
      if (!isManagementRole(form.role) || !state.workDatabase) delete body.managementOrgId;
      else if (!editing || Object.hasOwn(body, 'managementOrgId')) body.managementOrgId = form.managementOrgId || null;
      const { account } = await api('/accounts', body);
      setForm(editing ? newAccountDraft.current || initial() : initial());
      newAccountDraft.current = null;
      setEditingName('');
      await accountWritten(account, editing ? '账户授权已保存' : '新账户已建立');
    } catch (failure) {
      setError(failure.message);
      setLatestAuthorization(rememberLatest(failure) || null);
    } finally { setBusy(false); }
  };
  const toggle = async account => {
    setBusy(true); setError(''); setDisableError('');
    try {
      const { account: updated } = await api('/accounts', {
        username: account.username || account.id, version: account.version, active: !account.active,
      });
      setPendingDisable(null);
      await accountWritten(updated, account.active ? '账户已停用' : '账户已启用');
    } catch (failure) {
      rememberLatest(failure);
      if (account.active) setDisableError(failure.message); else setError(failure.message);
    } finally { setBusy(false); }
  };
  const readFailure = listError && <div className="account-read-error">
    {writeResult && <p role="status">{writeResult}。</p>}
    <p className="error" role="alert">{listError}</p>
    <button type="button" disabled={busy} onClick={async () => { setBusy(true); await readAccounts(); setBusy(false); }}>重新读取账户列表</button>
  </div>;
  return <section className="panel content-panel accounts-panel" data-tour-page={loaded ? editing ? 'accounts/edit' : 'accounts' : undefined}><div className="panel-title"><div><h2>账户与授权</h2></div><ShieldCheck size={22} /></div>
    <details className="account-permissions"><summary className="disclosure-row">查看角色权限矩阵</summary>
      <div className="table-wrap"><table aria-label="角色权限矩阵">
        <thead><tr><th scope="col">角色</th><th scope="col">可办理事项</th><th scope="col">业务范围</th></tr></thead>
        <tbody>{accountRoleMatrix.map(([role, activities, scope]) => <tr key={role}>
          <th scope="row">{accountRoleNames[role]}</th><td>{activities}</td><td>{scope}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
    <label className="field account-search"><span>查找账户</span><input ref={accountSearch} type="search" value={query} onChange={event => setQuery(event.target.value)}
      placeholder="姓名、账号、角色或状态" /></label>
    <div className="account-list">
      {!loaded && !listError && <p className="muted" role="status">正在加载账户…</p>}
      {!writeResult && readFailure}
      {loaded && !accounts.length && <p className="muted">尚未开通账户。</p>}
      {loaded && accounts.length > 0 && <p className="muted">共 {filteredAccounts.length} 个账户</p>}
      {filteredAccounts.map(account => {
      return <article key={account.username || account.id}><div><b>{account.name}</b><small>{account.username || account.id} · {accountRoleNames[account.role]}</small><small>{accountStatus(account, now)} · {account.expiresAt ? `至 ${dateText(account.expiresAt)}` : '长期有效'}</small>
        {state.workDatabase && isManagementRole(account.role) && <small>管理范围 · {managementScope(account)}</small>}
      </div><div className="button-row"><button type="button" className="text-button" data-tour="account-edit" disabled={busy} onClick={event => chooseAccount(account, event.currentTarget)}>编辑</button>{(account.username || account.id) !== state.user.id && <button type="button" className="text-button" disabled={busy} onClick={() => resetPassword(account)}>重置密码</button>}<button type="button" className="text-button" disabled={busy || (account.username || account.id) === state.user.id} onClick={event => {
        if (!account.active) return toggle(account);
        disableSource.current = event.currentTarget;
        setDisableError('');
        setPendingDisable(account);
      }}>{account.active ? '停用' : '启用'}</button></div></article>;
    })}
      {loaded && accounts.length > 0 && !filteredAccounts.length && <p className="muted">没有匹配的账户。</p>}
    </div>
    {pendingEdit && <dialog ref={editDialog} className="dialog" aria-labelledby="switch-account-title" onCancel={event => { event.preventDefault(); continueEditing(); }}>
      <header><h2 id="switch-account-title">切换编辑账户？</h2></header>
      <div className="dialog-content">
        <p>{editingName} 的账户授权还有未保存的修改。</p>
        <div className="form-footer"><button type="button" autoFocus onClick={continueEditing}>继续编辑</button><button type="button" onClick={() => {
          edit(pendingEdit.account, pendingEdit.source);
          setPendingEdit(null);
        }}>放弃修改并切换</button></div>
      </div>
    </dialog>}
    {pendingDisable && <dialog ref={disableDialog} className="dialog" data-tour-page="accounts/disable" aria-labelledby="disable-account-title" onCancel={event => { event.preventDefault(); if (!busy) setPendingDisable(null); }}>
      <header><h2 id="disable-account-title">确认停用 {pendingDisable.name}？</h2><span data-tour-replay-slot="" /></header>
      <div className="dialog-content">
        <p>账号 {pendingDisable.username || pendingDisable.id} 将退出系统，启用后可重新登录。</p>
        {disableError && <p className="error" role="alert">{disableError}</p>}
        <div className="form-footer"><button type="button" autoFocus disabled={busy} onClick={() => setPendingDisable(null)}>取消</button><button type="button" className="danger-button" disabled={busy} onClick={() => toggle(pendingDisable)}>确认停用</button></div>
      </div>
    </dialog>}
    <form className="account-form" onSubmit={save}><h3 ref={formTitle} tabIndex={-1}>{editing ? `编辑 ${editingName} 的账户授权` : '新增账户'}</h3>
      <label className="field"><span>账号</span><input value={form.username} disabled={editing || busy} required minLength={3} maxLength={40} pattern={"[a-zA-Z0-9_.\\-]{3,40}"} autoComplete="username" onChange={event => change('username', event.target.value)} /><small>3至40位字母、数字、点、横线或下划线</small></label>
      <label className="field"><span>姓名</span><input id="account-name" value={form.name} disabled={busy} required maxLength={80} onChange={event => change('name', event.target.value)} /></label>
      <label className="field"><span>角色</span><select id="account-role" value={form.role} disabled={busy || editing && form.username === state.user.id} onChange={event => change('role', event.target.value)}>{Object.entries(accountRoleNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <div className="field"><label htmlFor="account-person">关联人员档案</label><select id="account-person" value={form.personId} required disabled={busy || editing && state.workDatabase} onChange={event => change('personId', event.target.value)}><option value="">选择人员</option>{people.map(record => <option key={record.id} value={record.id}>{titleOf(record)} · {record.id}</option>)}</select>{!editing && <div><button type="button" className="text-button" disabled={busy} onClick={createPerson}><Plus size={14} />新建人员</button></div>}</div>
      {state.workDatabase && isManagementRole(form.role) && <div className="field">
        <label htmlFor="account-management-org">{form.role === 'director' ? '管理中心' : '管理组织'}</label>
        <select id="account-management-org" value={selectedManagementOrgId} required={form.role === 'director'} disabled={busy} aria-describedby="account-management-scope" onChange={event => change('managementOrgId', event.target.value)}>
          <option value="">{form.role === 'director' ? '选择管理中心' : '沿用人员所属组织'}</option>
          {invalidManagementOrg && <option value={selectedManagementOrgId} disabled>原管理组织已失效</option>}
          {managementOptions.map(record => <option key={record.id} value={record.id}>{titleOf(record)}</option>)}
        </select>
        <small id="account-management-scope">管理范围 · {managementScope({ ...form, managementOrgId: selectedManagementOrgId })}</small>
      </div>}
      {!editing && <label className="field"><span>初始密码</span><input type="password" value={form.password} disabled={busy} required minLength={10} maxLength={200} autoComplete="new-password" onChange={event => change('password', event.target.value)} /><small>10至200个字符</small></label>}
      <label className="field"><span>授权截止时间</span><input type="datetime-local" step="any" value={form.expiresAt} disabled={busy || editing && form.username === state.user.id} onChange={event => change('expiresAt', event.target.value)} /><small>留空表示长期有效</small></label>
      <div className="button-row"><button className="primary" type="submit" disabled={busy || !!latestAuthorization}>{busy ? '正在保存…' : editing ? '保存授权' : '创建账户'}</button>{editing && <button type="button" disabled={busy} onClick={() => { setEditingName(''); setForm(newAccountDraft.current || initial()); newAccountDraft.current = null; setError(''); setLatestAuthorization(null); editSource.current?.focus(); }}>取消编辑</button>}</div>
      {writeResult && readFailure}
      {error && <p className="error" role="alert">{error}</p>}
      {latestAuthorization && <div className="button-row">
        <span>最新授权 · {latestAuthorization.name} · {accountRoleNames[latestAuthorization.role]} · {accountStatus(latestAuthorization, now)}
          {' · '}{latestAuthorization.expiresAt ? dateText(latestAuthorization.expiresAt) : '长期有效'}
          {state.workDatabase && isManagementRole(latestAuthorization.role) && ' · ' + managementScope(latestAuthorization)}</span>
        <button type="button" disabled={busy} onClick={reviewLatest}>按最新授权继续编辑</button>
      </div>}
    </form>
  </section>;
}

function DataPage({ catalog, state, refresh, notify, navigate, open, sameSession }) {
  const [text, setText] = useState('');
  const [filename, setFilename] = useState('');
  const [templateType, setTemplateType] = useState('Requirement');
  const [preview, setPreview] = useState(null);
  const [previewRows, setPreviewRows] = useState([]);
  const [reviewRow, setReviewRow] = useState('');
  const [candidate, setCandidate] = useState(null);
  const reviewEntry = useRef(null);
  const [selected, setSelected] = useState(new Set());
  const [importErrors, setImportErrors] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const allowed = state.user.role === 'admin';
  const resetInput = value => { setText(value); setPreview(null); setPreviewRows([]); setReviewRow(''); setCandidate(null); setImportErrors(null); setSubmitted(null); setRefreshFailed(false); setSelected(new Set()); setError(''); setPage(1); };
  const readFile = async file => {
    if (!file || !allowed || busy) return;
    resetInput(''); setFilename('');
    if (file.size > 8 * 1024 * 1024) { setError(`${file.name} 超过 8 MB，请拆分后导入。`); return; }
    setBusy(true);
    try {
      const reader = new TextDecoder('utf-8', { fatal: true });
      setText(reader.decode(await file.arrayBuffer()));
      setFilename(file.name);
    } catch { setError(`${file.name} 读取失败，请重新选择 UTF-8 编码的 JSON 文件。`); }
    finally { setBusy(false); }
  };
  const checkRows = async (rows, sourceName) => {
    setBusy(true); setError(''); setSubmitted(null);
    try {
      const result = await api('/import/preview', { records: rows, sourceName: sourceName || '粘贴导入' });
      setPreview({ ...result, sourceName: sourceName || '粘贴导入' }); setImportErrors(null); setPage(1);
      setPreviewRows(rows.flatMap((record, index) => typeof record?.type === 'string' && record.data && typeof record.data === 'object' && !Array.isArray(record.data)
        ? [{ id: record.id || record.data.entityId || '', type: record.type, data: record.data, row: record.row || index + 1 }] : []));
      setReviewRow(''); setCandidate(null);
      const invalidIds = new Set(result.errors.map(item => item.id).filter(Boolean));
      setSelected(new Set(result.records.filter(record => !invalidIds.has(record.id)).map(record => record.id)));
    } catch (failure) { setError(`${sourceName}：${failure.message}`); } finally { setBusy(false); }
  };
  const prepare = async () => {
    setError(''); setSubmitted(null);
    let rows;
    try {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('JSON格式无法解析，请检查引号、逗号与括号。'); }
      rows = Array.isArray(parsed) ? parsed : parsed?.records;
      if (!Array.isArray(rows)) throw new Error('文件须包含 records 数组，或直接提供记录数组。');
    } catch (failure) { setError(failure.message); return; }
    await checkRows(rows, filename || '粘贴导入');
  };
  const readExcel = async file => {
    if (!file || !allowed || busy) return;
    resetInput(''); setFilename('');
    if (file.size > MAX_BUSINESS_SPREADSHEET_BYTES) {
      setError(`${file.name} 超过 ${maxBusinessSpreadsheetMB} MB，请拆分后导入。`);
      return;
    }
    setBusy(true);
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'));
        reader.readAsDataURL(file);
      });
      const converted = await api('/import/excel', { name: file.name, content, type: templateType });
      await checkRows(converted.records, file.name);
    } catch (failure) {
      if (Array.isArray(failure.details) && failure.details.length) setImportErrors(failure.details);
      setError(`${file.name}：${failure.message}`);
    } finally { setBusy(false); }
  };
  const refreshImportedList = async () => {
    setRefreshFailed(false);
    try { await refresh(); } catch { setRefreshFailed(true); }
  };
  const importSelected = async () => {
    const chosen = preview.records.filter(record => selected.has(record.id));
    setBusy(true); setError(''); setImportErrors(null); setRefreshFailed(false);
    try {
      const result = await api('/import', { records: chosen, sourceName: preview.sourceName });
      setSubmitted({ ...result, sourceName: preview.sourceName }); setPreview(null); setSelected(new Set()); setCandidate(null);
      await refreshImportedList();
    } catch (failure) {
      if (Array.isArray(failure.details) && failure.details.length) setImportErrors(failure.details);
      else setError(failure.message);
    } finally { setBusy(false); }
  };
  const [exportError, setExportError] = useState('');
  const [exportRefreshFailed, setExportRefreshFailed] = useState(false);
  const refreshAfterExport = async () => {
    setExportRefreshFailed(false);
    try { await refresh(); } catch { setExportRefreshFailed(true); }
  };
  const exportRecords = async () => {
    setBusy(true); setExportError('');
    setExportRefreshFailed(false);
    try {
      const data = await api('/export');
      if (!sameSession()) return;
      download(`研发管理档案_${shanghaiDate()}.json`, JSON.stringify(data, null, 2));
      notify('已导出业务记录');
      await refreshAfterExport();
    } catch (failure) { setExportError(failure.message); } finally { setBusy(false); }
  };
  const jsonTemplate = () => {
    const schema = catalog.schema.$defs[templateType];
    const id = '';
    const data = { entityId: id, nameZh: '' };
    for (const key of schema.required || []) {
      if (key === 'entityId') continue;
      const types = list(schema.properties[key].type);
      data[key] = types.includes('array') ? [] : types.some(type => ['number', 'integer'].includes(type)) ? null : '';
    }
    download(`${catalog.classes[templateType].name}_导入模板.json`, JSON.stringify({ records: [{ id, type: templateType, data }] }, null, 2));
    notify('已下载模板，请核对名称、字段与关联对象后导入');
  };
  const excelTemplate = async () => {
    setBusy(true); setError('');
    try {
      const { content } = await api(`/import/excel-template?type=${encodeURIComponent(templateType)}`);
      download(`${catalog.classes[templateType].name}_导入模板.xlsx`, Uint8Array.from(atob(content), character => character.charCodeAt(0)), spreadsheetMime);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const errors = importErrors || preview?.errors || [];
  const importType = <label className="field"><span>业务对象类型</span>
    <select value={templateType} disabled={busy} onChange={event => setTemplateType(event.target.value)} aria-describedby={allowed ? 'excel-default-type' : undefined}>
      {Object.values(catalog.classes).filter(item => !noDirectCreate.has(item.id)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
    {allowed && <small id="excel-default-type">仅用于 Excel 中未填写业务类型的行，也用于下载模板。</small>}
  </label>;
  const knownInvalid = new Set((preview?.errors || []).map(item => item.id).filter(Boolean));
  return <div className={allowed ? "platform-data-layout" : "data-export-layout"} data-tour-page={candidate ? 'data/row-review' : preview ? 'data/preview' : 'data'}>
    {allowed && <section className="panel content-panel"><div className="panel-title"><h2>数据导入</h2><Upload size={23} /></div>
        <div className="button-row"><button type="button" data-tour="roster-preview" onClick={() => navigate('data/roster')}>预览人员名册<ArrowUpRight size={15} aria-hidden="true" /></button></div>
        {importType}
        <label className="field"><span>Excel 业务导入（.xlsx）</span><input type="file" accept=".xlsx" disabled={busy || !allowed} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) readExcel(file); }} />
          <small>使用导入模板填写，最大 {maxBusinessSpreadsheetMB} MB。多项编号用顿号、逗号、分号或换行分隔。</small></label>
        <label className="file-drop" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); readFile(event.dataTransfer.files[0]); }}>
          <Upload size={26} aria-hidden="true" />
          <b id="import-file-name" role="status">{filename ? '已载入 ' + filename : '选择或拖入 JSON 文件'}</b>
          <span>支持档案导出文件和 records 记录数组 · 最大 8 MB</span>
          <span className="file-choose">{filename ? '重新选择文件' : '选择导入文件'}</span>
          <input aria-label={filename ? '重新选择文件' : '选择导入文件'} aria-describedby="import-file-name" type="file" accept=".json,application/json"
            disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; readFile(file); }} />
        </label>
        <label className="field"><span>导入内容</span><textarea rows={9} spellCheck={false} value={text} disabled={busy} onChange={event => { setFilename(''); resetInput(event.target.value); }} placeholder="粘贴JSON内容，或在上方选择文件" /></label>
        <p className="muted">重复记录自动跳过。编号已存在且内容有变化时，请在对应记录上编辑。</p>
        <div className="button-row"><button type="button" className="primary" disabled={busy || !text.trim()} data-tour="check-import" onClick={prepare}><ShieldCheck size={16} />{busy ? '正在处理…' : '检查导入文件'}</button></div>
      {error && <p className="error" role="alert">{error}</p>}
      {submitted && <div className="import-result" role="status"><CheckCircle2 size={20} /><b>已导入 {submitted.added} 条记录{refreshFailed && '，列表刷新失败。'}</b><span>来源 · {submitted.sourceName}</span>{submitted.duplicates > 0 && <span>跳过 {submitted.duplicates} 条重复记录</span>}
        {refreshFailed && <div className="button-row"><button type="button" disabled={busy} onClick={async () => { setBusy(true); await refreshImportedList(); setBusy(false); }}>重新加载列表</button></div>}
      </div>}
      {preview && <div className="import-result"><h3>导入预检 · {preview.sourceName}</h3><div className="model-summary"><div><span>候选新增</span><strong>{preview.added}</strong></div><div><span>完全重复</span><strong>{preview.duplicates}</strong></div><div><span>校验问题</span><strong>{preview.rejected}</strong></div></div>
        {previewRows.length > 0 && <div className="button-row"><label className="field"><span>待核对记录</span><select value={reviewRow} disabled={busy} onChange={event => setReviewRow(event.target.value)}>
          <option value="">选择导入记录</option>{previewRows.map(record => <option key={record.row} value={record.row}>第 {record.row} 行 · {titleOf(record)}</option>)}
        </select></label><button ref={reviewEntry} type="button" {...assistantPurposeProps('governance.import')} disabled={!reviewRow || busy} onClick={() => setCandidate(previewRows.find(record => String(record.row) === reviewRow))}>
          <Sparkles size={15} aria-hidden="true" />核对治理影响
        </button></div>}
        <p className="muted">勾选需要导入的记录。</p>
        {preview.records.length > 0 && <><label className="field"><span><input type="checkbox" aria-label="选择全部候选记录" disabled={busy} checked={preview.records.length > 0 && selected.size === preview.records.length} onChange={event => { setSelected(new Set(event.target.checked ? preview.records.map(record => record.id) : [])); setImportErrors(null); }} /> 全选候选记录 · 已选 {selected.size} 条</span></label><div className="table-wrap"><table><thead><tr><th>选择</th><th>编号 / 名称</th><th>对象类型</th><th>预检查结果</th></tr></thead><tbody>{preview.records.slice((page - 1) * 20, page * 20).map(record => <tr key={record.id}><td><input type="checkbox" aria-label={`选择${titleOf(record)}`} checked={selected.has(record.id)} disabled={busy} onChange={event => { const next = new Set(selected); if (event.target.checked) next.add(record.id); else next.delete(record.id); setSelected(next); setImportErrors(null); }} /></td><td><b>{titleOf(record)}</b><small>{record.id}</small></td><td>{catalog.classes[record.type]?.name || record.type}</td><td>{knownInvalid.has(record.id) ? '需修正' : preview.valid ? '预检查通过' : '所选记录需复核'}</td></tr>)}</tbody></table></div><Pager page={page} setPage={setPage} total={preview.records.length} /><div className="button-row"><button type="button" className="primary" disabled={busy || !selected.size} onClick={importSelected}>导入 {selected.size} 条</button></div></>}
        {!preview.records.length && !preview.errors.length && <p>没有新增记录，文件中的档案均已存在。</p>}
      </div>}
      {errors.length > 0 && <div className="error" role="alert"><b>请核对以下导入问题</b><ul>{errors.map((item, index) => <li key={`${item.id || item.row}-${index}`}>{item.row ? `第 ${item.row} 行` : item.id ? `对象 ${item.id}` : '关联校验'}{item.field ? ` · ${catalog.attributes[item.field]?.name || catalog.relations[item.field]?.name || item.field}` : ''}：{item.error || item.message}</li>)}</ul></div>}
    </section>}
    <aside className="data-sidebar"><section className="panel content-panel"><h2>数据治理</h2><button type="button" {...assistantPurposeProps('governance-review/data')} onClick={() => navigate('governance-review/data')}><Sparkles size={15} aria-hidden="true" />核对治理影响</button></section><section className="panel content-panel"><div className="panel-title"><div><h2>档案导出</h2></div><Download size={23} /></div><button type="button" disabled={busy} data-tour="export" onClick={exportRecords}><Download size={16} />下载JSON档案</button>{exportError && <p className="error" role="alert">{exportError}</p>}
      {exportRefreshFailed && <div><p role="status">档案已开始下载，工作区暂未更新。</p><button type="button" disabled={busy} onClick={async () => {
        setBusy(true); await refreshAfterExport(); setBusy(false);
      }}>重新读取工作区</button></div>}</section><section className="panel content-panel"><div className="panel-title"><div><h2>导入模板</h2></div><FileJson size={23} /></div>{allowed ? <p>模板类型 · {catalog.classes[templateType].name}</p> : importType}<div className="button-row">{allowed && <button type="button" disabled={busy} onClick={excelTemplate}><Download size={16} />下载 Excel 模板</button>}<button type="button" data-tour="template" onClick={jsonTemplate}><Download size={16} />下载 JSON 模板</button></div></section>{allowed && <section className="panel content-panel"><h2>账户与授权</h2><button type="button" onClick={() => navigate('accounts')}>管理账户<ArrowUpRight size={15} /></button></section>}</aside>
    {candidate && <div className="governance-import-review"><Suspense fallback={<p role="status">正在打开治理核对…</p>}>
      <GovernanceReview key={candidate.row} candidate={candidate} backLabel="返回导入预检" back={() => {
        setCandidate(null);
        reviewEntry.current?.focus({ preventScroll: true });
        reviewEntry.current?.scrollIntoView({ block: 'center' });
      }}
        onSaved={async (id, message) => { await refresh(); open(id); notify(message); }} />
    </Suspense></div>}
  </div>;
}

const rosterStates = { new: '新增', changed: '有变化', same: '相同', ambiguous: '有歧义' };
const rosterFields = { name: '姓名', center: '中心', department: '部门', position: '现职' };
function readRosterDraft(key) {
  try {
    const value = sessionStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  } catch { return null; }
}
function RosterPreviewPage({ state, navigate, open, params }) {
  useReturnedRecordFocus(params);
  const draftKey = rosterPreviewKey(state.user.id);
  const [restored] = useState(() => readRosterDraft(draftKey));
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(restored?.preview || null);
  const [filter, setFilter] = useState(restored?.filter || '');
  const [page, setPage] = useState(restored?.page || 1);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const rows = preview?.rows.filter(row => !filter || row.status === filter) || [];
  const selectFile = selected => {
    setFile(selected); setError(''); setPreview(null); setFilter(''); setPage(1);
    try { sessionStorage.removeItem(draftKey); } catch { /* 浏览器禁止暂存时仍可正常预览 */ }
  };
  const keepPreview = (next, nextFilter = filter, nextPage = page) => {
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ preview: next, filter: nextFilter, page: nextPage }));
    } catch { /* 浏览器禁止暂存时仍可正常预览 */ }
  };
  const compare = async event => {
    event.preventDefault();
    if (!file || busy) return;
    if (file.size > 5 * 1024 * 1024) { setError('请选择 5 MB 以内的 Excel 名册。'); return; }
    setBusy(true); setError(''); setPreview(null);
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('读取名册失败，请重新选择文件。'));
        reader.readAsDataURL(file);
      });
      if (!active.current) return;
      const result = await api('/roster/preview', { name: file.name, content });
      if (active.current) { setPreview(result); keepPreview(result); }
    } catch (failure) {
      if (active.current) setError(failure.message);
    } finally {
      if (active.current) setBusy(false);
    }
  };
  return <section className="panel content-panel" data-tour-page={preview ? 'data/roster/results' : 'data/roster'}>
    <div className="panel-title"><div><h2>人员名册差异预览</h2><p>按工号核对平台里的人员、部门和现职。</p></div><button type="button" onClick={() => navigate('data')}>返回数据管理</button></div>
    <form noValidate onSubmit={compare}>
      <label className="field"><span>Excel 人员名册</span><input type="file" accept=".xlsx" required disabled={busy} onChange={event => selectFile(event.target.files[0] || null)} /></label>
      <div className="button-row"><button className="primary" type="submit" disabled={busy || !file}><ShieldCheck size={16} aria-hidden="true" />{busy ? '正在核对…' : '预览名册差异'}</button></div>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    {preview && !file && <p className="muted" role="status">已恢复上次名册预览；可直接查看人员档案，重新选择文件可再次核对。</p>}
    {preview && <div className="import-result">
      <div className="model-summary" aria-label="名册核对结果">{Object.entries(rosterStates).map(([key, label]) => <button type="button" key={key} className={key === filter ? 'selected' : ''} aria-pressed={key === filter} onClick={() => { const next = key === filter ? '' : key; setFilter(next); setPage(1); keepPreview(preview, next, 1); }}><span>{label}</span><strong>{preview.counts[key]}</strong></button>)}</div>
      <div className="table-wrap"><table aria-label="人员名册差异"><thead><tr><th scope="col">工作表行</th><th scope="col">工号</th>{Object.values(rosterFields).map(label => <th key={label} scope="col">{label}</th>)}<th scope="col">核对结果</th></tr></thead><tbody>
        {rows.slice((page - 1) * 20, page * 20).map(row => <tr key={`${row.sheet}:${row.row}`}>
          <td>第 {row.row} 行<small>{row.sheet}</small></td><td>{row.employeeCode || '—'}</td>
          {Object.keys(rosterFields).map(key => <td key={key}>
            {key === 'name' && row.personId ? <button type="button" className="text-button" data-return-record={row.personId} onClick={() => open(row.personId)}>{row.incoming.name || '打开人员档案'}</button> : row.incoming[key] || '—'}
            {row.current && row.current[key] !== row.incoming[key] && <small>平台 {row.current[key] || '未登记'}</small>}
          </td>)}
          <td><span className={`badge ${row.status === 'ambiguous' || row.status === 'changed' ? 'amber' : row.status === 'new' ? 'green' : ''}`}>{rosterStates[row.status]}</span>{row.reason && <small>{row.reason}</small>}{row.changes?.length > 0 && <small>{row.changes.join('、')}</small>}</td>
        </tr>)}
      </tbody></table></div>
      {!rows.length && <Empty>当前分类没有人员</Empty>}
      <Pager page={page} setPage={value => { setPage(value); keepPreview(preview, filter, value); }} total={rows.length} />
    </div>}
  </section>;
}

function AuditPage({ state, records, open, params, updateParams }) {
  const query = params.get('q') || '', action = params.get('action') || '', outcome = params.get('outcome') || '';
  const page = params.get('page') || '1';
  const search = new URLSearchParams({ q: query, action, outcome, page }).toString();
  const [response, setResponse] = useState(null);
  const [retry, setRetry] = useState(0);
  const result = response?.data;
  const loading = response?.search !== search || response?.retry !== retry;
  const error = loading ? '' : response.error;
  const previousResult = result && response.dataSearch !== search;
  const items = previousResult && (!loading || response.error) ? [] : result?.items || [];
  const previousQuery = useRef(query);
  useEffect(() => {
    let active = true;
    // 只为连续输入留出间隔，首次打开、翻页、切换筛选和重试立即查询。
    const delay = previousQuery.current === query ? 0 : 220;
    previousQuery.current = query;
    const timer = setTimeout(() => {
      api('/audit?' + search).then(data => { if (active) setResponse({ search, retry, data, dataSearch: search }); })
        .catch(failure => { if (active) setResponse(previous => ({ ...previous, search, retry, error: failure.message })); });
    }, delay);
    return () => { active = false; clearTimeout(timer); };
  }, [query, search, retry]);
  const setFilter = (key, value) => updateParams({ [key]: value, page: null });
  const labelOf = item => auditActionName(item, state.workflowCatalog);
  const byId = new Map(records.map(record => [record.id, record]));
  return <section className="panel content-panel" data-tour-page={result && !error ? 'audit' : undefined}><div className="panel-title"><div><h2>操作与办理记录</h2></div><ShieldCheck size={22} /></div><div className="filterbar"><label className="search-input"><Search size={16} /><input aria-label="搜索审计记录" placeholder="搜索操作人、对象或办理说明" value={query} onChange={event => setFilter('q', event.target.value)} /></label><select aria-label="筛选操作类型" value={action} onChange={event => setFilter('action', event.target.value)}><option value="">全部操作</option>{[...new Set([...(result?.actions || []), action])].filter(Boolean).map(value => <option key={value} value={value}>{labelOf({ action: value })}</option>)}</select><select aria-label="筛选操作结果" value={outcome} onChange={event => setFilter('outcome', event.target.value)}><option value="">全部结果</option>{[...new Set([...(result?.outcomes || []), outcome])].filter(Boolean).map(value => <option key={value} value={value}>{value}</option>)}</select></div>{loading && <p role="status">{result ? `正在更新操作审计…${previousResult && items.length ? ' 以下为上一次查询结果。' : ''}` : '正在读取操作审计…'}</p>}<div className="table-wrap responsive-rows"><table><thead><tr><th>操作时间</th><th>操作人</th><th>操作</th><th>业务对象</th><th>结果</th><th>办理说明</th></tr></thead><tbody>{items.map(item => <tr key={item.id}><td>{dateText(item.at)}</td>
    <td data-label="操作人">{item.actorName || item.actor}{item.actorName && item.actorName !== item.actor && <small>{item.actor}</small>}</td><td data-label="操作">{labelOf(item)}</td>
    <td data-label="业务对象">{byId.has(item.subject) ? <button type="button" className="text-button" onClick={() => open(item.subject)}>{titleOf(byId.get(item.subject))}<ArrowUpRight size={13} /></button> : item.subject || '工作空间'}</td><td data-label="结果"><span className={`badge ${item.result === '成功' ? 'green' : 'amber'}`}>{item.result}</span></td><td data-label="办理说明">{item.detail || '—'}</td></tr>)}</tbody></table></div>{error && <div role="alert"><p>{error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>重新读取审计</button></div>}{!loading && !error && result && (!items.length ? <Empty>没有符合条件的操作记录</Empty> : <Pager page={result.page} setPage={value => updateParams({ page: value > 1 ? value : null })} total={result.total} />)}</section>;
}

function QueryPage({ catalog, state, records, open, navigate, status }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const byId = useMemo(() => new Map(records.map(record => [record.id, record])), [records]);
  const mode = /版本.*发布|发布.*条件/.test(query) ? 'release' : /^我的待办$/.test(query) ? 'mine' : /^待办与风险$/.test(query) ? 'pending' : 'search';
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matched = records.filter(record => mode === 'release' ? record.type === 'ProductVersion'
    : mode === 'mine' || mode === 'pending' ? /待|受阻|阻塞|退回|风险/.test(status(record)) && (mode === 'pending' || record.data.ownedBy === state.user.personId || record.data.workAssignee === state.user.personId)
      : tokens.length && tokens.every(token => `${record.id} ${titleOf(record)} ${record.data.description || ''} ${catalog.classes[record.type]?.name || ''}`.toLowerCase().includes(token)));
  const search = value => { setInput(value); setQuery(value.trim()); setPage(1); };
  const recordButton = record => <button type="button" className="text-button" key={record.id} onClick={() => open(record.id)}>{titleOf(record)}<ArrowUpRight size={13} /></button>;
  return <>
    <section className="panel content-panel query-panel"><div className="panel-title"><div><h2>业务查询</h2></div><Search size={24} /></div><form className="filterbar" onSubmit={event => { event.preventDefault(); search(input); }}><label className="search-input"><Search size={18} /><input aria-label="输入业务查询" value={input} onChange={event => setInput(event.target.value)} placeholder="输入需求名称、项目编号或业务关键词" /></label><button className="primary" type="submit" disabled={!input.trim()}>查询</button></form><div className="button-row">{['我的待办', '待办与风险', '版本发布条件'].map(value => <button type="button" key={value} onClick={() => search(value)}>{value}</button>)}</div></section>
    {!query ? <section className="panel content-panel"><h3>常用入口</h3><div className="operation-grid">{[['D02', '需求管理', '查看需求修订、关联任务与验收依据'], ['D04', '项目管理', '核对工作计划、里程碑与投入'], ['D03', '产品管理', '查看版本、基线与发布记录']].map(([route, label, description]) => <button type="button" key={route} onClick={() => navigate(route)}><b>{label}</b><p>{description}</p><ArrowUpRight size={16} /></button>)}</div></section> : <section className="panel content-panel query-results"><div className="panel-title"><div><h2>{mode === 'release' ? '版本发布依据' : mode === 'mine' ? '我的待办' : mode === 'pending' ? '待办与风险' : '匹配的业务对象'}</h2><p>“{query}” · {matched.length} 项结果</p></div><span className="count-label">{matched.length}</span></div>
      {matched.slice((page - 1) * 20, page * 20).map(record => {
        const links = Object.entries(record.data).flatMap(([key, value]) => catalog.relations[key] ? list(value).filter(id => byId.has(id)).map(id => ({ key, record: byId.get(id) })) : []);
        const revisions = mode === 'release' ? records.filter(item => item.type === 'RequirementRevision' && list(item.data.targetsVersion).includes(record.id)) : [];
        const executions = mode === 'release' ? records.filter(item => item.type === 'TestExecution' && list(item.data.targetsVersion).includes(record.id)) : [];
        const results = mode === 'release' ? records.filter(item => item.type === 'TestResult' && executions.some(execution => execution.id === item.data.resultOfExecution)) : [];
        const blocking = mode === 'release' ? records.filter(item => item.type === 'Defect' && list(item.data.blocks).includes(record.id) && !/已关闭|已解决|已完成/.test(status(item))) : [];
        const baselines = mode === 'release' ? records.filter(item => item.type === 'Baseline' && list(item.data.baselineFor).includes(record.id)) : [];
        const cases = new Set(executions.flatMap(item => list(item.data.executesCase)));
        const latestResults = new Map();
        for (const result of results.slice().sort((a,b) => Date.parse(a.data.recordedAt || a.createdAt) - Date.parse(b.data.recordedAt || b.createdAt))) latestResults.set(result.data.resultForCase, result);
        const verifiedCases = new Set([...latestResults.values()].filter(item => /^(PASS|通过|已通过)$/i.test(item.data.resultCode || '')).map(item => item.data.resultForCase));
        const reasons = [['编号', record.id], ['名称', titleOf(record)], ['描述', record.data.description], ['类型', catalog.classes[record.type]?.name]].filter(([, value]) => tokens.some(token => contains(value, token))).map(([label]) => label);
        return <article className="panel content-panel" key={record.id}><div className="panel-title"><div><button type="button" className="object-name" onClick={() => open(record.id)}>{titleOf(record)}<ArrowUpRight size={16} /></button><p>{record.id} · {catalog.classes[record.type]?.name} · {status(record)}</p></div></div><p>{record.data.description || '业务说明尚未填写'}</p>
          {mode === 'release' ? <><div className="model-summary"><div><span>需求修订</span><strong>{revisions.length}</strong></div><div><span>配置基线</span><strong>{baselines.length}</strong></div><div><span>最新结果通过的用例</span><strong>{verifiedCases.size} / {cases.size}</strong></div><div><span>未关闭阻断缺陷</span><strong>{blocking.length}</strong></div></div><p className="muted">每个用例取当前版本的最新测试结果。</p><div className="inline-links">{[...revisions, ...baselines, ...blocking].slice(0, 12).map(recordButton)}</div><details><summary>查看版本发布条件</summary>{(state.workflowCatalog || []).filter(action => action.types?.includes('ProductVersion') && /发布/.test(action.label)).map(action => <div key={action.id}><h4>{action.label}</h4><p>适用状态：{action.from.join('、') || '按当前档案判断'}；办理材料：{action.fields.map(field => field.label).join('、')}</p><p>{action.rules.map(id => catalog.rules.find(rule => rule.id === id)?.name || id).join('；')}</p></div>)}</details></> : <><p className="muted">{mode === 'search' ? `匹配依据：${reasons.join('、')}` : `办理依据：当前状态为“${status(record)}”${record.data.plannedEnd ? `，计划完成日期 ${record.data.plannedEnd}` : ''}`}</p><div className="inline-links">{links.slice(0, 5).map(({ key, record: linked }) => <span key={`${key}-${linked.id}`}>{catalog.relations[key].name}：{recordButton(linked)}</span>)}</div></>}
          <div className="button-row"><button type="button" onClick={() => open(record.id)}>查看档案与办理依据<ArrowUpRight size={15} /></button></div></article>;
      })}
      {!matched.length && <Empty>{mode === 'mine' ? '当前没有分配给你的待办事项' : '没有找到匹配对象，可缩短关键词后重试'}</Empty>}<Pager page={page} setPage={setPage} total={matched.length} /></section>}
  </>;
}

export function PlatformPages(props) {
  if (props.route === 'ontology' || props.route.startsWith('ontology/')) return <OntologyPage key={props.route} {...props} />;
  if (props.route === 'accounts') return props.state.user.role === 'admin' ? <div className="accounts-workspace"><AccountsPanel {...props} /></div> : <Empty>当前角色无账户管理权限</Empty>;
  if (props.route === 'data') return <DataPage {...props} />;
  if (props.route === 'data/roster') return props.state.user.role === 'admin' ? <RosterPreviewPage key={props.state.user.id} {...props} /> : <Empty>当前角色无人员名册预览权限</Empty>;
  if (props.route === 'audit') return <AuditPage {...props} />;
  if (props.route === 'assistant') return <QueryPage {...props} />;
  return null;
}
