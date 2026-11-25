import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, FilePlus2, Pencil, Plus, RotateCcw, Search, Sparkles, Trash2 } from 'lucide-react';
import { effectiveManagementOrganizationId, isManagementRole } from '../shared/account-roles.mjs';
import { api, csv, dateText, download, formatIndicatorValue, formatMappingStatus, showsWorkflowStatus, titleOf } from './api';
import { assistantRecordTabs, assistantWorkspaces, businessModules, formProfiles, recordAssistantEntries } from './management';
import { Badge, Empty } from './App';
import { WorkspaceTabs } from './WorkspaceTabs';
import { globalSearchRank, listState, matchesRecordSearch } from './workspace-route.js';
import './management.css';

export function ManagementWorkspace({ route, params, updateParams, catalog, records, state, status, navigate, open, create, edit, remove, restore, notify }) {
  const { query, owner, stage, type, page, sort } = listState(params);
  const [showMore, setShowMore] = useState(false);
  const setFilter = (key, value) => updateParams({ [key]: value, page: null });
  const setPage = value => updateParams({ page: value > 1 ? value : null });
  const [domain, tabId] = route.split('/');
  const recycled = domain === 'recycle';
  const showArchived = params?.get('archived') === 'yes';
  const module = domain === 'work' ? { label: '工作填报', tabs: [{ id: 'logs', label: '工作日报', types: ['WorkLog'], createType: 'WorkLog', columns: ['workFor', 'reportedDate', 'effortValue'] }, { id: 'allocations', label: '工作安排', types: ['WorkAllocation'], createType: 'WorkAllocation', columns: ['workAssignee', 'workFor', 'effortValue'] }] } : businessModules[domain];
  const assistantTab = assistantRecordTabs[domain];
  const tabs = assistantTab ? [module.tabs[0], assistantTab, ...module.tabs.slice(1)] : module?.tabs;
  const activeTab = tabs?.find(t => t.id === tabId) || tabs?.[0];
  const byId = Object.fromEntries(records.map(r => [r.id, r]));
  const entriesFor = (r, t) => recordAssistantEntries(r, state, catalog).filter(entry => !t?.assistantPath || entry.route.startsWith(t.assistantPath));
  const belongsToTab = (r, t) => !r.deleted && (!r.archived || (showArchived && !t.assistantPath)) && t.types.includes(r.type) && (!t.assistantPath || entriesFor(r, t).length > 0);
  const source = records.filter(r => recycled ? r.deleted : belongsToTab(r, activeTab));
  const types = activeTab?.types || [...new Set(source.map(r => r.type))];
  const showStatus = recycled || types.some(showsWorkflowStatus);
  const available = activeTab?.assistantPath ? [] : types.filter(t => (state.createTypes || []).includes(t));
  const primary = available.includes(activeTab?.createType) ? activeTab.createType : available[0];
  const manages = isManagementRole(state.user.role);
  const weeklyIntake = domain === 'D01' && ['allocations', 'worklogs'].includes(activeTab.id) && !!effectiveManagementOrganizationId(state.user, records);
  const staffingList = activeTab?.id === 'allocations' && ['D01', 'work'].includes(domain) && manages;
  const schedulingList = domain === 'D06' && ['resources', 'reservations'].includes(activeTab.id) && manages;
  const procurementList = domain === 'D06' && activeTab.id === 'procurement' && state.createTypes?.includes('ProcurementOrder');
  const listAssistant = assistantWorkspaces.find(item => item.module === domain && item.listTabs?.includes(activeTab?.id));
  const quoteList = domain === 'D08' && activeTab.id === 'quotes' && state.quotePreparationOpportunityIds?.length > 0;
  const indicatorList = domain === 'D10' && activeTab.id !== 'rules';
  const governanceList = domain === 'D11' && ['sources', 'foundations'].includes(activeTab.id);
  const requirementPool = domain === 'D02' && activeTab.id === 'requirements' && state.createTypes?.includes('Requirement');
  const workReportList = ((domain === 'work' && activeTab?.id === 'logs') || (domain === 'D01' && activeTab?.id === 'worklogs'))
    && state.user.role !== 'viewer' && state.createTypes?.includes('WorkLog');
  const label = t => formProfiles[t]?.label || catalog.classes[t]?.name || '记录';
  const deadlineField = ['internalDueOn', 'programDeadline', 'plannedEnd'].find(key => activeTab?.columns?.includes(key));
  const matched = source.filter(r => (!type || r.type === type) && (!owner || r.data.ownedBy === owner) && (!showStatus || !stage || status(r) === stage) && matchesRecordSearch(r, query, byId)).sort((a, b) => {
    if (sort === 'name') return titleOf(a).localeCompare(titleOf(b), 'zh-CN');
    if (sort === 'end' && deadlineField) return (a.data[deadlineField] || '9999').localeCompare(b.data[deadlineField] || '9999');
    return (query.trim() ? globalSearchRank(a, query) - globalSearchRank(b, query) : 0) || (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });
  const pages = Math.max(1, Math.ceil(matched.length / 15)), currentPage = Math.min(page, pages);
  const columns = (activeTab?.columns || ['deletedAt']).filter(k => !['nameZh', 'ownedBy', 'currentStatus'].includes(k)).slice(0, 3);
  useEffect(() => { setShowMore(false); }, [route]);
  const fieldLabel = key => ({ deletedAt: '删除时间', ownedBy: '负责人', plannedEnd: '计划完成', nameZh: '名称' }[key] || formProfiles[activeTab?.createType]?.labels?.[key] || catalog.relations[key]?.name || catalog.attributes[key]?.name || key);
  const fieldValue = (r, key) => {
    const value = r.data[key] ?? r[key];
    if (r.type === 'MetricObservation' && key === 'numericValue' && Number.isFinite(value)) return formatIndicatorValue(value, r.data.unitCode);
    if (r.type === 'EntityReference' && key === 'mappingStatus') return formatMappingStatus(value);
    return value && (key === 'deletedAt' || catalog.attributes[key]?.type === 'dateTime') ? dateText(value) : value;
  };
  const value = (r, key) => {
    const v = fieldValue(r, key);
    if (v == null || v === '' || Array.isArray(v) && !v.length) return <span className="muted">—</span>;
    if (catalog.relations[key]) return <div className="management-references">{(Array.isArray(v) ? v : [v]).map(id => byId[id] ? <button className="link" key={id} onClick={() => open(id)}>{titleOf(byId[id])}</button> : <span key={id}>当前无访问权限</span>)}</div>;
    return <span>{Array.isArray(v) ? v.join('、') : String(v)}</span>;
  };
  const exportCurrent = async () => {
    try {
      const result = await api('/export'), allowed = new Map((result.records || result).map(r => [r.id, r]));
      const rows = matched.map(r => allowed.get(r.id)).filter(r => r && (recycled ? r.deleted : !r.deleted && (!r.archived || showArchived)));
      download(`${module?.label || '回收站'}-${activeTab?.label || '记录'}.csv`, csv([['编号', '名称', '类型', ...(showStatus ? ['状态'] : []), '负责人', ...columns.map(fieldLabel)], ...rows.map(r => [r.id, titleOf(r), label(r.type), ...(showStatus ? [showsWorkflowStatus(r.type) ? allowed.get(r.data.currentStatus)?.data.nameZh || '草稿' : ''] : []), titleOf(allowed.get(r.data.ownedBy)), ...columns.map(k => catalog.relations[k] ? [].concat(r.data[k] || []).map(id => allowed.has(id) ? titleOf(allowed.get(id)) : '').join('、') : fieldValue(r, k))])]), 'text/csv;charset=utf-8');
      notify(`已导出 ${rows.length} 条记录`);
    } catch (error) { notify(error.message); }
  };
  const content = <>
    {/* 标题与主操作保留在移动端列表。 */}
    <div className="management-toolbar"><div><h2>{recycled ? '已删除记录' : activeTab.label}</h2><p>共 {source.length} 项</p></div><div className="management-buttons">{weeklyIntake && <button type="button" onClick={() => navigate('department-weekly-review/' + activeTab.id)}>核对本周人员投入</button>}{staffingList && <button type="button" onClick={() => navigate(domain === 'work' ? 'staffing-match/work' : 'staffing-match')}><Sparkles size={16} />匹配人员与排期</button>}{schedulingList && <button type="button" onClick={() => navigate('resource-scheduling/' + activeTab.id)}><Sparkles size={16} />核对可用时段</button>}{procurementList && <button type="button" onClick={() => navigate('procurement-preparation')}><Sparkles size={16} />准备采购申请</button>}{listAssistant && <button type="button" onClick={() => navigate(listAssistant.path)}><Sparkles size={16} />{listAssistant.label}</button>}{quoteList && <button type="button" onClick={() => navigate('quote-preparation')}><Sparkles size={16} />准备报价</button>}{indicatorList && <button type="button" onClick={() => navigate('indicator-inquiry/' + activeTab.id)}><Sparkles size={16} />经营问数</button>}{governanceList && <button type="button" onClick={() => navigate('governance-review/' + activeTab.id)}><Sparkles size={16} />核对治理影响</button>}{requirementPool && <>{state.user.role !== 'viewer' && <button onClick={() => navigate('assistant/requirement-draft/')}><Sparkles size={16} />整理需求草稿</button>}<button className="primary" onClick={() => navigate('analysis')}><Sparkles size={16} />开始分析新需求</button></>}{workReportList && <button type="button" onClick={() => navigate(domain === 'D01' ? 'work-report/organization' : 'work-report')}><Sparkles size={16} />帮我填日报</button>}<button onClick={exportCurrent}><ArrowDownToLine size={15} />导出</button>{!recycled && primary && <div className="create-menu"><button className="primary" data-create-type={primary} onClick={() => create(primary)}><Plus size={16} />{primary === 'WorkLog' ? '填写日报' : `新建${label(primary)}`}</button>{available.length > 1 && <><button className="create-more" aria-label="其他新增类型" aria-expanded={showMore} onClick={() => setShowMore(!showMore)}><ChevronDown size={16} /></button>{showMore && <div className="create-options">{available.filter(t => t !== primary).map(t => <button key={t} data-create-type={t} onClick={() => { setShowMore(false); create(t); }}><FilePlus2 size={14} />新建{label(t)}</button>)}</div>}</>}</div>}</div></div>
    <div className="management-filters"><label className="search-input"><Search size={16} /><input aria-label="搜索当前记录" placeholder={domain === 'D01' && activeTab.id === 'people' ? '搜索姓名、工号或部门' : `搜索${recycled ? '已删除记录' : activeTab.label}名称、编号`} value={query} onChange={e => setFilter('q', e.target.value)} /></label>{types.length > 1 && <select aria-label="业务类型" value={type} onChange={e => setFilter('type', e.target.value)}><option value="">全部类型</option>{types.map(t => <option key={t} value={t}>{label(t)}</option>)}</select>}{showStatus && <select aria-label="状态筛选" value={stage} onChange={e => setFilter('status', e.target.value)}><option value="">全部状态</option>{[...new Set(source.map(status).filter(Boolean))].map(s => <option key={s}>{s}</option>)}</select>}<select aria-label="负责人筛选" value={owner} onChange={e => setFilter('owner', e.target.value)}><option value="">全部负责人</option>{records.filter(r => r.type === 'Person' && !r.deleted && !r.archived).map(r => <option key={r.id} value={r.id}>{titleOf(r)}</option>)}</select><label className="sort-control"><ArrowUpDown size={14} /><select aria-label="排序方式" value={sort === 'end' && !deadlineField ? 'updated' : sort} onChange={e => setFilter('sort', e.target.value === 'updated' ? '' : e.target.value)}><option value="updated">最近更新</option><option value="name">名称顺序</option>{deadlineField && <option value="end">{fieldLabel(deadlineField)}</option>}</select></label>{!recycled && !activeTab?.assistantPath && <label className="archive-filter"><input type="checkbox" checked={showArchived} onChange={e => setFilter('archived', e.target.checked ? 'yes' : '')} />包含已归档</label>}</div>
    <div className="table-wrap"><table className="record-table management-table"><thead><tr><th>{recycled ? '业务记录' : `${label(activeTab.createType)}名称`}</th>{showStatus && <th>状态</th>}<th className="wide-list-column">负责人</th>{columns.map(k => <th className="wide-list-column" key={k}>{fieldLabel(k)}</th>)}<th className="operations-column">操作</th></tr></thead><tbody>{matched.slice((currentPage - 1) * 15, currentPage * 15).map(r => { const entries = r.archived ? [] : entriesFor(r, activeTab); return <tr key={r.id} data-record-id={r.id}><td>{recycled ? <strong>{titleOf(r)}</strong> : <button className="object-name" onClick={() => open(r.id)}>{titleOf(r)}</button>}<small>{r.id}{r.archived ? ' · 已归档' : ''}{r.frozen ? ' · 已冻结' : ''}{types.length > 1 ? ` · ${label(r.type)}` : ''}</small>{!recycled && entries.length > 0 && <div className="record-assistant-actions">{entries.slice(0, 1).map(entry => <button className="text-button" type="button" key={entry.route} onClick={() => navigate(entry.route)}><Sparkles size={14} />{entry.label}</button>)}{entries.length > 1 && <details><summary>更多助手</summary>{entries.slice(1).map(entry => <button className="text-button" type="button" key={entry.route} onClick={() => navigate(entry.route)}><Sparkles size={14} />{entry.label}</button>)}</details>}</div>}</td>{showStatus && <td>{showsWorkflowStatus(r.type) && <Badge>{status(r)}</Badge>}</td>}<td className="wide-list-column">{titleOf(byId[r.data.ownedBy])}</td>{columns.map(k => <td className="wide-list-column" key={k}>{value(r, k)}</td>)}<td className="operations-column"><div className="row-operations">{recycled ? r.canRestore && <button className="text-button" onClick={() => restore(r)}><RotateCcw size={13} />恢复</button> : <><button className="text-button duplicate-detail-link" onClick={() => open(r.id)}>详情</button>{r.canEdit && !r.frozen && <button className="text-button" onClick={() => edit(r)}><Pencil size={13} />编辑</button>}{!r.archived && r.canDelete && <button className="text-button delete-link" onClick={() => remove(r)}><Trash2 size={13} />删除</button>}</>}</div></td></tr>; })}</tbody></table>{!matched.length && <div className="management-empty"><Empty text={query || stage || owner || type ? '没有符合条件的记录' : recycled ? '回收站为空' : `尚无${activeTab.label}`} />{!query && !recycled && primary && <button className="primary" onClick={() => create(primary)}><Plus size={15} />新建{label(primary)}</button>}</div>}</div>
    <div className="pagination"><span>共 {matched.length} 条 · 每页 15 条</span><div><button aria-label="上一页" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} /></button><span>{currentPage} / {pages}</span><button aria-label="下一页" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} /></button></div></div>
  </>;
  return <section className="panel management-panel" data-module={domain}>
    {recycled ? content : <WorkspaceTabs className="management-tabs" label={module.label + '分类'} active={activeTab.id}
      tabs={tabs.map(tab => ({ ...tab, count: records.filter(record => belongsToTab(record, tab)).length }))}
      select={id => navigate(domain + '/' + id)}>{content}</WorkspaceTabs>}
  </section>;
}
