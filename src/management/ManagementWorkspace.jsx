import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, FilePlus2, Pencil, Plus, RotateCcw, Search, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react';
import { effectiveManagementOrganizationId, isManagementRole } from '../../shared/organization/account-roles.mjs';
import { csv, dateText, download, exportRecordList, formatIndicatorValue, formatMappingStatus, formatTestOutcome, newRequestId, previousCalendarDate, showsWorkflowStatus, titleOf, workflowStatus } from '../api/api';
import { assistantRecordTabs, assistantWorkspaces, businessModules, formProfiles, recordAssistantEntries } from './management';
import { workModule } from '../../shared/management/modules.mjs';
import { Badge, Empty } from '../app/App';
import { WorkspaceTabs } from '../workspace/WorkspaceTabs';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { globalSearchRank, listState, matchesRecordSearch, recordListNote, workspaceRoute } from '../workspace/workspace-route.js';
import './management.css';

const mobileFields = {
  'D01/people': ['businessCode', 'belongsToOrg'],
  'D01/allocations': ['workAssignee', 'effectiveFrom', 'effortValue'],
  'D01/worklogs': ['reportedDate', 'effortValue', 'workAssignee'],
  'D02/requirements': ['priorityRank', 'plannedEnd'],
  'D03/versions': ['versionLabel', 'versionOf'],
  'D04/projects': ['plannedEnd', 'supportsProduct'],
  'D04/tasks': ['ownedBy', 'plannedEnd', 'taskInProject'],
  'D05/executions': ['resultCode', 'actualEnd', 'recordedAt'],
  'D06/reservations': ['effectiveFrom', 'allocatedResource'],
  'D06/procurement': ['amount', 'suppliedBy', 'procurementLineOf'],
  'D07/applications': ['internalDueOn', 'applicationOffice'],
  'D08/work-orders': ['externalTicketCode', 'plannedEnd'],
  'D09/budgets': ['amount', 'inPeriod', 'amountFor'],
  'D09/costs': ['amount', 'inPeriod', 'amountFor'],
  'D09/allocations': ['amount', 'inPeriod', 'amountFor'],
  'D09/prices': ['priceFor', 'unitPrice', 'effectiveTo'],
  'work/logs': ['reportedDate', 'effortValue', 'workFor'],
  'work/allocations': ['workAssignee', 'effectiveFrom', 'effortValue'],
};
const listNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 12 });
const effortUnits = { hour: '小时', 'person-hour': '人时', 'person-day': '人日' };

function MoreTypes({ types, label, create }) {
  const [expanded, setExpanded] = useState(false);
  const container = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!expanded) return;
    function dismiss(event) {
      if (!container.current?.contains(event.target)) setExpanded(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [expanded]);
  return <div ref={container} className="create-dropdown" onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
  }} onKeyDown={event => {
    if (expanded && event.key === 'Escape') {
      event.preventDefault();
      setExpanded(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="create-more" aria-label="其他新增类型" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}><ChevronDown size={16} /></button>
    {expanded && <div className="create-options">{types.map(type =>
      <button key={type} type="button" data-create-type={type} onClick={() => { setExpanded(false); create(type); }}>
        <FilePlus2 size={14} />新建{label(type)}
      </button>)}</div>}
  </div>;
}

export function ManagementWorkspace({ route, params, updateParams, setPage, pageResults, catalog, records, state, status, navigate, open, create, edit, remove, restore, notify, sameSession }) {
  const { query, owner, stage, type, page, sort } = listState(params);
  const [showFilters, setShowFilters] = useState(false);
  const filtersId = useId();
  const setFilter = (key, value) => updateParams({ [key]: value, page: null });
  const rangeId = useId();
  const [domain, tabId] = route.split('/');
  const recycled = domain === 'recycle';
  const showArchived = params?.get('archived') === 'yes';
  const module = domain === 'work' ? workModule : businessModules[domain];
  const assistantTab = assistantRecordTabs[domain];
  const tabs = assistantTab ? [module.tabs[0], assistantTab, ...module.tabs.slice(1)] : module?.tabs;
  const activeTab = tabs?.find(t => t.id === tabId) || tabs?.[0];
  const byId = Object.fromEntries(records.map(r => [r.id, r]));
  const entriesFor = (r, t) => recordAssistantEntries(r, state, catalog).filter(entry => !t?.assistantPath || entry.route.startsWith(t.assistantPath));
  const recordsByTab = useMemo(() => {
    if (recycled) return {};
    const moduleTabs = assistantTab ? [...module.tabs, assistantTab] : module.tabs;
    const tabsByType = new Map();
    for (const tab of moduleTabs) for (const recordType of tab.types) {
      if (!tabsByType.has(recordType)) tabsByType.set(recordType, []);
      tabsByType.get(recordType).push(tab);
    }
    const grouped = Object.fromEntries(moduleTabs.map(tab => [tab.id, []]));
    for (const record of records) {
      if (record.deleted || (record.archived && !showArchived)) continue;
      for (const tab of tabsByType.get(record.type) || []) {
        if (!tab.assistantPath || (!record.archived && recordAssistantEntries(record, state, catalog).some(entry => entry.route.startsWith(tab.assistantPath)))) {
          grouped[tab.id].push(record);
        }
      }
    }
    return grouped;
  }, [records, recycled, showArchived, assistantTab, module, state, catalog]);
  const source = recycled ? [...records.filter(r => r.deleted), ...(state.recycledKnowledgeDrafts || [])] : recordsByTab[activeTab.id];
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
  const first = (currentPage - 1) * 15;
  const fields = (activeTab?.columns || ['deletedAt']).filter(k => !['nameZh', 'ownedBy', 'currentStatus'].includes(k));
  const dateRange = fields.includes('effectiveFrom') && fields.includes('effectiveTo');
  const columns = fields.filter(key => {
    if (key === 'currency') return !fields.some(field => ['amount', 'unitPrice', 'calculatedSaving'].includes(field));
    if (key === 'unitCode') return !fields.some(field => ['quantity', 'unitPrice', 'numericValue'].includes(field));
    if (key === 'effortUnit') return !fields.includes('effortValue');
    if (key === 'effectiveTo') return !dateRange;
    return true;
  });
  // 窄栏仍保留列表字段，优先呈现本业务最常用的信息。
  const priority = mobileFields[`${domain}/${activeTab?.id}`] || [];
  const compactFields = [...new Set([...priority, 'ownedBy', ...columns])];
  const nameHeading = recycled ? '业务记录' : types.length > 1 && !types.includes(type) ? '名称' : `${label(type || activeTab.createType)}名称`;
  const filterCount = [type, stage, owner, sort !== 'updated', showArchived].filter(Boolean).length;
  const filtered = Boolean(query.trim() || filterCount);
  const clearFilters = () => updateParams({ q: null, type: null, status: null, owner: null, sort: null, archived: null, page: null });
  const columnLabel = key => key === 'ownedBy' ? '负责人' : key === 'effectiveFrom' && dateRange ? (domain === 'D06' ? '预约时段' : '安排期间') : fieldLabel(key);
  const fieldLabel = key => (key === 'effectiveTo' && (activeTab?.createType === 'PriceRecord' || activeTab?.types.includes('CalibrationRecord')) ? '有效截止日'
    : { deletedAt: '删除时间', ownedBy: '负责人', plannedEnd: '计划完成', nameZh: '名称', resultCode: '执行结论', inPeriod: '统计期间' }[key] || formProfiles[activeTab?.createType]?.labels?.[key] || catalog.relations[key]?.name || catalog.attributes[key]?.name || key);
  const fieldValue = (r, key) => {
    const value = r.data[key] ?? r[key];
    if (key === 'resultCode' && ['TestResult', 'TestExecution'].includes(r.type)) return formatTestOutcome(value);
    if (key === 'effectiveTo' && r.type === 'CalibrationRecord') return value ? previousCalendarDate(value) : '未填写';
    if (value && r.type === 'PriceRecord' && key === 'effectiveTo') return previousCalendarDate(value);
    if (r.type === 'EntityReference' && key === 'mappingStatus') return formatMappingStatus(value);
    return value && (key === 'deletedAt' || catalog.schema.$defs[r.type]?.properties[key]?.format === 'date-time') ? dateText(value) : value;
  };
  const listValue = (r, key) => {
    const raw = fieldValue(r, key);
    if (key === 'effectiveFrom' && dateRange) {
      const end = r.data.effectiveTo;
      if (!end || !Number.isFinite(Date.parse(end))) return raw;
      const lastDay = ['ResourceAllocation', 'WorkAllocation'].includes(r.type) ? previousCalendarDate(end) : end;
      return raw ? `${raw} 至 ${lastDay}` : `截至 ${lastDay}`;
    }
    if (!Number.isFinite(raw)) return raw;
    const { currency, effortUnit, unitCode } = r.data;
    if (key === 'numericValue' && r.type === 'MetricObservation') return formatIndicatorValue(raw, unitCode);
    if (key === 'effortValue') return [listNumber.format(raw), effortUnits[effortUnit] || effortUnit].filter(Boolean).join(' ');
    if (key === 'quantity') return [listNumber.format(raw), unitCode].filter(Boolean).join(' ');
    if (['amount', 'unitPrice', 'calculatedSaving'].includes(key)) return [listNumber.format(raw), currency, key === 'unitPrice' && unitCode ? `/ ${unitCode}` : ''].filter(Boolean).join(' ');
    return raw;
  };
  const value = (r, key) => {
    const v = listValue(r, key);
    if (v == null || v === '' || Array.isArray(v) && !v.length) return <span className="muted">—</span>;
    if (catalog.relations[key]) return <div className="management-references">{(Array.isArray(v) ? v : [v]).map(id => byId[id] ? <button className="link" key={id} onClick={() => open(id)}>{titleOf(byId[id])}</button> : <span key={id}>当前无访问权限</span>)}</div>;
    return <span>{Array.isArray(v) ? v.join('、') : String(v)}</span>;
  };
  const exportCurrent = async () => {
    try {
      const scope = recycled ? 'recycle' : showArchived ? 'includingArchived' : 'current';
      const { records: rows, labels } = await exportRecordList(matched.map(item => item.id),
        showStatus ? [...fields, 'currentStatus'] : fields, scope);
      if (!sameSession()) return;
      const allowed = new Map(labels.map(record => [record.id, record]));
      download(`${module?.label || '回收站'}-${activeTab?.label || '记录'}.csv`, csv([['编号', '名称', '类型', ...(showStatus ? ['状态'] : []), '负责人', ...fields.map(fieldLabel)], ...rows.map(r => [r.id, titleOf(r), label(r.type), ...(showStatus ? [workflowStatus(r, allowed.get(r.data.currentStatus))] : []), titleOf(allowed.get(r.data.ownedBy)), ...fields.map(k => catalog.relations[k] ? [].concat(r.data[k] || []).map(id => allowed.has(id) ? titleOf(allowed.get(id)) : '').join('、') : fieldValue(r, k))])]), 'text/csv;charset=utf-8');
      notify(`已导出 ${rows.length} 条记录`);
    } catch (error) { notify(error.message); }
  };
  const content = <>
    {/* 标题与主操作保留在移动端列表。 */}
    <div className="management-toolbar"><div>
      <h2 data-results-title="" tabIndex={-1} aria-describedby={rangeId}>{recycled ? '已删除记录' : activeTab.label}</h2>
      <span id={rangeId} hidden>第 {currentPage} 页，共 {pages} 页，{matched.length ? `第 ${first + 1} 至 ${Math.min(first + 15, matched.length)} 条，` : ''}共 {matched.length} 条</span>
      <p role="status">{filtered && `匹配 ${matched.length} 条，`}共 {source.length} 条</p></div><div className="management-buttons">{weeklyIntake && <button {...assistantPurposeProps('department-weekly-review')} type="button" onClick={() => navigate('department-weekly-review/' + activeTab.id)}><Sparkles size={16} aria-hidden="true" />核对本周人员投入</button>}{staffingList && <button {...assistantPurposeProps('staffing-match')} type="button" onClick={() => navigate(domain === 'work' ? 'staffing-match/work' : 'staffing-match')}><Sparkles size={16} aria-hidden="true" />匹配人员与排期</button>}{schedulingList && <button {...assistantPurposeProps('resource-scheduling')} type="button" onClick={() => navigate('resource-scheduling/' + activeTab.id)}><Sparkles size={16} aria-hidden="true" />核对可用时段</button>}{procurementList && <button {...assistantPurposeProps('procurement.prepare')} type="button" onClick={() => navigate('procurement-preparation')}><Sparkles size={16} aria-hidden="true" />准备采购申请</button>}{listAssistant && <button {...assistantPurposeProps(listAssistant.capability)} type="button" onClick={() => navigate(listAssistant.path)}><Sparkles size={16} aria-hidden="true" />{listAssistant.label}</button>}{quoteList && <button {...assistantPurposeProps('quote.prepare')} type="button" onClick={() => navigate('quote-preparation')}><Sparkles size={16} aria-hidden="true" />准备报价</button>}{indicatorList && <button {...assistantPurposeProps('indicator-inquiry')} type="button" onClick={() => navigate('indicator-inquiry/' + activeTab.id)}><Sparkles size={16} aria-hidden="true" />经营问数</button>}{governanceList && <button {...assistantPurposeProps('governance.review')} type="button" data-governance-review="" onClick={() => navigate(workspaceRoute('governance-review/' + activeTab.id, params))}><Sparkles size={16} aria-hidden="true" />核对治理影响</button>}{requirementPool && <>{state.user.role !== 'viewer' && <button {...assistantPurposeProps('requirement.draft')} onClick={() => navigate('assistant/requirement-draft/')}><Sparkles size={16} aria-hidden="true" />整理需求草稿</button>}<button {...assistantPurposeProps('analysis')} className="primary" onClick={() => navigate('analysis?draft=' + newRequestId())}><Sparkles size={16} aria-hidden="true" />开始分析新需求</button></>}{workReportList && <button {...assistantPurposeProps('work-report')} type="button" onClick={() => navigate(domain === 'D01' ? 'work-report/organization' : 'work-report')}><Sparkles size={16} aria-hidden="true" />帮我填日报</button>}<button data-tour="list-export" onClick={exportCurrent}><ArrowDownToLine size={15} />导出</button>{!recycled && primary && <div className="create-menu"><button className="primary" data-create-type={primary} onClick={() => create(primary)}><Plus size={16} />{primary === 'WorkLog' ? '填写日报' : `新建${label(primary)}`}</button>{available.length > 1 && <MoreTypes key={route} types={available.filter(t => t !== primary)} label={label} create={create} />}</div>}</div></div>
    <div className="management-filters"><label className="search-input"><Search size={16} /><input aria-label="搜索当前记录" placeholder={domain === 'D01' && activeTab.id === 'people' ? '搜索姓名、工号或部门' : `搜索${recycled ? '已删除记录' : activeTab.label}名称、编号`} value={query} onChange={e => setFilter('q', e.target.value)} /></label>
      <button type="button" className="management-filter-toggle" aria-expanded={showFilters} aria-controls={filtersId} onClick={() => setShowFilters(!showFilters)}><SlidersHorizontal size={15} />{filterCount ? `筛选（${filterCount}）` : '筛选'}</button>
      {filtered && <button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>}
      <div id={filtersId} className={showFilters ? 'management-filter-options is-open' : 'management-filter-options'}>{types.length > 1 && <select aria-label="业务类型" value={type} onChange={e => setFilter('type', e.target.value)}><option value="">全部类型</option>{types.map(t => <option key={t} value={t}>{label(t)}</option>)}</select>}{showStatus && <select aria-label="状态筛选" value={stage} onChange={e => setFilter('status', e.target.value)}><option value="">全部状态</option>{[...new Set(source.map(status).filter(Boolean))].map(s => <option key={s}>{s}</option>)}</select>}<select aria-label="负责人筛选" value={owner} onChange={e => setFilter('owner', e.target.value)}><option value="">全部负责人</option>{records.filter(r => r.type === 'Person' && !r.deleted && !r.archived).map(r => <option key={r.id} value={r.id}>{titleOf(r)}</option>)}</select><label className="sort-control"><ArrowUpDown size={14} /><select aria-label="排序方式" value={sort === 'end' && !deadlineField ? 'updated' : sort} onChange={e => setFilter('sort', e.target.value === 'updated' ? '' : e.target.value)}><option value="updated">最近更新</option><option value="name">名称顺序</option>{deadlineField && <option value="end">{fieldLabel(deadlineField)}</option>}</select></label>{!recycled && !activeTab?.assistantPath && <label className="archive-filter"><input type="checkbox" checked={showArchived} onChange={e => setFilter('archived', e.target.checked ? 'yes' : '')} />包含已归档</label>}</div>
    </div>
    <div className="table-wrap"><table className="record-table management-table"><thead><tr><th>{nameHeading}</th>{showStatus && <th>状态</th>}<th className="wide-list-column">负责人</th>{columns.map(k => <th className="wide-list-column" key={k}>{columnLabel(k)}</th>)}<th className="operations-column">操作</th></tr></thead><tbody>{matched.slice(first, first + 15).map(r => {
      const entries = r.archived ? [] : entriesFor(r, activeTab);
      const note = recordListNote(r, query, recycled);
      const title = titleOf(r);
      return <tr key={r.id} data-record-id={r.id}><td>{recycled ? <strong>{title}</strong> : <button className="object-name" title={'编号 ' + r.id} onClick={() => open(r.id)}>{title}</button>}{showStatus && showsWorkflowStatus(r.type) && <span className="management-mobile-status"><Badge>{status(r)}</Badge></span>}{note && <small>{note}</small>}{types.length > 1 && <span className="management-record-type">{label(r.type)}</span>}
      <dl className="management-mobile-fields">{compactFields.filter(k => {
        const item = listValue(r, k);
        return item != null && item !== '' && (!Array.isArray(item) || item.length > 0);
      }).map(k => <div key={k}><dt>{columnLabel(k)}</dt><dd>{value(r, k)}</dd></div>)}</dl>
      {!recycled && entries.length > 0 && <div className="record-assistant-actions">{entries.map(entry => <button {...assistantPurposeProps(entry.purpose)} className="text-button" type="button" key={entry.route} onClick={() => navigate(entry.route)}><Sparkles size={14} aria-hidden="true" />{entry.label}</button>)}</div>}</td>{showStatus && <td className="management-status-column">{showsWorkflowStatus(r.type) && <Badge>{status(r)}</Badge>}</td>}<td className="wide-list-column">{titleOf(byId[r.data.ownedBy])}</td>{columns.map(k => <td className="wide-list-column" key={k}>{value(r, k)}</td>)}<td className="operations-column"><div className="row-operations">{recycled ? r.canRestore && <button className="text-button" aria-label={`恢复 ${title}`} onClick={() => restore(r)}><RotateCcw size={13} />恢复</button> : <><button className="text-button duplicate-detail-link" aria-label={`详情 ${title}`} onClick={() => open(r.id)}>详情</button>{r.canEdit && !r.frozen && <button className="text-button" aria-label={`编辑 ${title}`} onClick={() => edit(r)}><Pencil size={13} />编辑</button>}{!r.archived && r.canDelete && <button className="text-button delete-link" aria-label={`删除 ${title}`} onClick={() => remove(r)}><Trash2 size={13} />删除</button>}</>}</div></td></tr>; })}</tbody></table>{!matched.length && <div className="management-empty"><Empty text={filtered ? '没有符合条件的记录' : recycled ? '回收站为空' : `尚无${activeTab.label}`} />{!filtered && !recycled && primary && <button className="primary" onClick={() => create(primary)}><Plus size={15} />新建{label(primary)}</button>}</div>}</div>
    <div className="pagination"><span>每页 15 条</span><div><button aria-label="上一页" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} /></button><span>{currentPage} / {pages}</span><button aria-label="下一页" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} /></button></div></div>
  </>;
  return <section className="panel management-panel" data-module={domain} data-page={currentPage} ref={pageResults}>
    {recycled ? content : <WorkspaceTabs className="management-tabs" label={module.label + '分类'} active={activeTab.id}
      tabs={tabs.map(tab => ({ ...tab, count: recordsByTab[tab.id].length }))}
      select={id => navigate(domain + '/' + id)}>{content}</WorkspaceTabs>}
  </section>;
}
