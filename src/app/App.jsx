import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Bell, BookOpen, Box, BriefcaseBusiness, CheckCircle2, CircleAlert, ChevronLeft, ChevronRight, Database, FileText, Flag, FolderKanban, History, Layers, Menu, Network, Plus, Search, Settings2, ShieldCheck, Users, Wallet, X, Trash2, Sparkles } from 'lucide-react';
import { accountRoleNames as roles } from '../../shared/organization/account-roles.mjs';
import { workbenchDueDate, workbenchDueText } from '../../shared/workbench/workbench.ts';
import { validCalendarDate } from '../../shared/time/time.mjs';
import { api, csv, dateText, download, exportRecordList, edgesOf, formatMappingStatus, isA, newRequestId, shanghaiDate, showsWorkflowStatus, titleOf, workflowStatus } from '../api/api';
import { clearRosterPreviews } from '../organization/roster-preview-storage.js';
import { ConversationDraftContext, createConversationDrafts, workbenchDraftKey } from '../conversations/conversation-drafts.ts';
import { pageTourContext } from '../onboarding/page-context.js';
import { AssistantReplyFeedbackScope } from '../assistants/AssistantReplyActions';
import { auditActionName } from '../../shared/audit/audit-action.js';
import { Badge } from '../components/Badge';
import { readWorkspace, workspaceModule } from '../workspace/workspace-refresh.js';
import { SidebarNavigation, SidebarToggle } from '../workspace/SidebarNavigation.tsx';
import { loadPage } from '../workspace/load-page.tsx';
import { RecordForm, ActionForm } from '../records/RecordForm';
import { useInterruptedForm } from '../records/useInterruptedForm';
import { RecordAttachments } from '../records/RecordAttachments';
import { WorkspaceErrorBoundary } from '../workspace/WorkspaceErrorBoundary';
import { RelationGraph, impactOf } from '../ontology/RelationGraph';
import { DomainInsights, hasRecordInsights } from '../records/DomainInsights';
import { ManagementWorkspace } from '../management/ManagementWorkspace';
import { WorkspaceTabs } from '../workspace/WorkspaceTabs';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { BusinessDetail, actionInitialInput } from '../records/BusinessDetail';
import { FeedbackAnalysis } from '../assistants/FeedbackAnalysis';
import { RequirementAnalysis } from '../requirements/RequirementAnalysis';
import { RequirementAnalysisOrigin } from '../requirements/RequirementAnalysisOrigin';
import ProjectPlanning from '../projects/ProjectPlanning';
import ProductVersionPlanning from '../products/ProductVersionPlanning';
import ValueMeasurement from '../finance/ValueMeasurement';
import StaffingMatch from '../organization/StaffingMatch';
import { DepartmentWeeklyReview, ProjectWeeklyReview } from '../operations/WeeklyReview';
import ResourceScheduling from '../organization/ResourceScheduling';
import { assistantRecordTabs, assistantWorkspaces, businessModules, currentPositionTitle, formProfiles, homeRouteFor, recordAssistantEntries } from '../management/management';
import { recentlyUpdatedRecords } from '../../shared/management/home.mjs';
import { globalSearchRank, listState, matchesRecordSearch, recordListNote, parseWorkspaceRoute, readWorkspaceHash, workspaceRoute } from '../workspace/workspace-route.js';

const TourGuide = lazy(() => import('../onboarding/TourGuide'));
const ProcurementPreparation = lazy(() => import('../procurement/ProcurementPreparation'));
const ApplicationPreparation = lazy(() => import('../applications/ApplicationPreparation'));
const QuotePreparation = lazy(() => import('../sales/QuotePreparation'));
const IndicatorInquiry = loadPage(() => import('../operations/IndicatorInquiry'));
const GovernanceReview = lazy(() => import('../governance/GovernanceReview'));
const WorkReport = loadPage(() => import('../work-reports/WorkReport'));
const WorkBench = loadPage(() => import('../workbench/WorkBench'));
const ModelSettingsPage = loadPage(() => import('../assistants/ModelSettingsPage'));
const AssistantFeedbackAdmin = loadPage(() => import('../assistants/AssistantFeedbackAdmin'));
const Wence = loadPage(() => import('../wence/Wence'));
const KnowledgeLibrary = loadPage(() => import('../knowledge/KnowledgeLibrary'));
const SkillCenter = loadPage(() => import('../skills/SkillCenter'));
const PersonalMemory = loadPage(() => import('../memory/PersonalMemory').then(module => ({ default: module.PersonalMemory })));
const PlatformPages = loadPage(() => import('../platform/PlatformPages').then(module => ({ default: module.PlatformPages })));
const AssistantWorkspace = lazy(() => import('../assistants/AssistantWorkspace').then(module => ({ default: module.AssistantWorkspace })));
const workspaceSections = new Set([
  'home', 'workbench', 'wence', 'knowledge-library', 'skill-center', 'personal-memory', 'feedback-admin', 'model-settings', 'inbox', 'search', 'work', 'work-report', 'recycle', 'ontology', 'data', 'accounts', 'audit', 'assistant',
  'analysis', 'feedback-analysis', 'project-planning', 'product-version-planning', 'value-measurement',
  'staffing-match', 'resource-scheduling', 'procurement-preparation', 'application-preparation',
  'quote-preparation', 'indicator-inquiry', 'governance-review', 'project-weekly-review', 'department-weekly-review',
]);

function readWorkspaceRoute() {
  try { return decodeURIComponent(location.hash.slice(1)) || 'D02'; }
  catch { return 'invalid-link'; }
}

const icons = { D01: Users, D02: FileText, D03: Box, D04: FolderKanban, D05: ShieldCheck, D06: Database, D07: BookOpen, D08: BriefcaseBusiness, D09: Wallet, D10: Flag, D11: Settings2 };
const names = Object.fromEntries(Object.entries(businessModules).map(([id, module]) => [id, module.label]));
const detailViews = { summary: '业务信息', trace: '关系追溯', fields: '全部字段', relations: '关联对象', evidence: '证据附件', history: '历史记录', actions: '办理操作', statistics: '统计分析' };
const detailTabs = Object.values(detailViews);
const listLabels = { 'model-settings': '模型配置', 'feedback-admin': '反馈管理', workbench: '我的工作台', wence: '问策Agent', 'knowledge-library': '知识库', 'skill-center': 'Skill 中心', 'personal-memory': '我的记忆', inbox: '我的待办', search: '全局搜索', home: '管理统计', work: '工作填报', recycle: '回收站', audit: '操作审计' };
function listLabel(path) {
  const [domain, category] = path.split('/');
  if (path === 'data/roster') return '人员名册预览';
  if (domain === 'ontology') return '本体中心';
  return businessModules[domain]?.tabs.find(tab => tab.id === category)?.label
    || (assistantRecordTabs[domain]?.id === category ? assistantRecordTabs[domain]?.label : null)
    || listLabels[domain] || names[domain];
}
function recordHome(type, catalog) {
  const domain = homeRouteFor(type, catalog);
  const category = businessModules[domain]?.tabs.find(tab => tab.types.includes(type));
  return category ? domain + '/' + category.id : domain;
}
const order = ['D02', 'D04', 'D03', 'D05', 'D01', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11'];
const preferred = { D01: 'WorkLog', D02: 'Requirement', D03: 'ProductVersion', D04: 'Project', D05: 'TestPlan', D06: 'ResourceAllocation', D07: 'ApplicationCase', D08: 'Opportunity', D09: 'CostRecord', D10: 'Objective', D11: 'SourceRecord' };
export { Badge };
export function Empty({ text = '没有符合条件的记录' }) { return <div className="empty"><Layers size={32} /><b>{text}</b></div>; }
function Modal({ title, children, close, wide, busy, onFocusCapture, restoreOpener = false }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    const opener = restoreOpener ? document.activeElement : null;
    el.showModal();
    return () => { el.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, [restoreOpener]);
  return <dialog ref={ref} aria-label={title} className={`dialog ${wide ? 'wide-dialog' : ''}`} onFocusCapture={onFocusCapture} onCancel={e => { e.preventDefault(); if (!busy) close(); }}><header><h2>{title}</h2><span data-tour-replay-slot="" /><button className="icon-button" aria-label="关闭弹窗" disabled={busy} onClick={close}><X size={20} /></button></header><div className="dialog-content">{children}</div></dialog>;
}
function WorkspaceTitle({ title }) {
  useEffect(() => {
    const platform = document.title;
    document.title = title + ' · 研枢';
    return () => { document.title = platform; };
  }, [title]);
  return null;
}
function Login({ onLogin, notice }) {
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/login', { username, password });
      await onLogin();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return <main className="login-page">
    <div className="login-visual" aria-hidden="true">
      <img src="/rd-login-assembly.jpg" alt="" fetchPriority="high" />
    </div>
    <section className="login-form" aria-labelledby="login-title">
      <div>
        <header className="login-identity">
          <img className="login-company-mark" src="/howso-logo-full.png" alt="南京华苏科技有限公司" width="134" height="38" />
          <h1 id="login-title">研枢</h1>
          <p className="login-platform-name">研发中心管理平台</p>
          <p className="login-purpose">协同办理研发需求、项目、测试与交付。</p>
        </header>
        {notice && <p className="form-intro" role="status">{notice}</p>}
        <form onSubmit={submit}>
          <label className="field">
            <span>账号</span>
            <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={event => setUsername(event.target.value)} required />
          </label>
          <label className="field">
            <span>密码</span>
            <input name="password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary login-submit" disabled={busy}>
            {busy ? '正在登录…' : '登录'}<ArrowRight size={19} aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  </main>;
}

function PasswordForm({ account, username, busy, error, clearError, cancel, save }) {
  const [validation, setValidation] = useState(null);
  const fieldError = name => validation?.field === name ? { 'aria-invalid': true, 'aria-describedby': 'account-password-error' } : {};
  const submit = event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const currentPassword = form.get('currentPassword');
    const newPassword = form.get('newPassword');
    const invalid = (field, message) => {
      event.currentTarget.elements[field].focus();
      setValidation({ field, message });
    };
    if (!account && !currentPassword) {
      invalid('currentPassword', '请输入当前密码');
      return;
    }
    if (newPassword.length < 10 || newPassword.length > 200) {
      invalid('newPassword', '新密码须为10至200个字符');
      return;
    }
    if (newPassword !== form.get('confirmation')) {
      invalid('confirmation', '两次输入的新密码不一致');
      return;
    }
    setValidation(null);
    save(account ? { username: account.username || account.id, newPassword } : { currentPassword, newPassword });
  };
  return <form noValidate onSubmit={submit} onInput={() => { setValidation(null); if (error) clearError(); }}>
    <input name="username" autoComplete="username" value={account ? account.username || account.id : username} readOnly hidden />
    {account && <p className="form-intro">{account.name} · {account.username || account.id}</p>}
    {!account && <label className="field"><span>当前密码</span><input name="currentPassword" type="password" autoComplete="current-password" required disabled={busy} {...fieldError('currentPassword')} /></label>}
    <label className="field"><span>新密码</span><input name="newPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={200} disabled={busy} {...fieldError('newPassword')} /><small>10至200个字符</small></label>
    <label className="field"><span>确认新密码</span><input name="confirmation" type="password" autoComplete="new-password" required maxLength={200} disabled={busy} {...fieldError('confirmation')} /></label>
    {(validation || error) && <p className="error" role="alert" id="account-password-error">{validation?.message || error}</p>}
    <footer className="form-footer"><button type="button" disabled={busy} onClick={cancel}>取消</button><button className="primary" type="submit" disabled={busy}>{busy ? '正在保存…' : account ? '确认重置' : '保存新密码'}</button></footer>
  </form>;
}

function createWorkspaceDrafts() {
  return {
    analysisDrafts: { composers: new Map(), threads: new Map(), reviews: new Map() },
    quoteDrafts: { items: new Map(), selections: new Map() },
    projectPlanDrafts: new Map(),
  };
}

export function App() {
  const [passwordNotice, setPasswordNotice] = useState('');
  const workbenchReport = useRef(null);
  const focusWorkBench = useRef(false);
  const procurementDrafts = useRef(new Map());
  const analysisFromDraft = useRef('');
  const [syncError, setSyncError] = useState('');
  const [existingRecordId, setExistingRecordId] = useState('');
  const [unavailableRecord, setUnavailableRecord] = useState(null);
  const [knowledgeDetail, setKnowledgeDetail] = useState(null);
  const [recordRetry, setRecordRetry] = useState(0);
  const [state, setState] = useState(null), [catalog, setCatalog] = useState(null), [loading, setLoading] = useState(true), [fatal, setFatal] = useState('');
  const [connected, setConnected] = useState(null);
  const [refreshError, setRefreshError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [logoutState, setLogoutState] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const recordDirty = useRef(false);
  const workspaceHistory = useRef(null);
  const scrollPositions = useRef(new Map());
  const listOpeners = useRef(new Map());
  const explicitReturn = useRef(null);
  const pendingReturnFocus = useRef(null);
  const scheduledHash = useRef('');
  const pendingScroll = useRef(null);
  const pendingExit = useRef(null);
  const restoringLocation = useRef(false);
  const lastFormField = useRef(null);
  const markRecordDirty = useCallback(value => { recordDirty.current = value; }, []);
  const [{ route, params }, setLocation] = useState(() => readWorkspaceHash(location.hash));
  const { query, type: typeFilter, stage: statusFilter, owner: ownerFilter, page } = listState(params);
  const view = params.get('view');
  const requestedTab = Object.hasOwn(detailViews, view) ? detailViews[view] : detailViews.summary;
  const [exportError, setExportError] = useState(null);
  const [modal, setModal] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [toast, setToastText] = useState(''), [loadedActions, setLoadedActions] = useState(null), [navOpen, setNavOpen] = useState(false);
  const [actionLoad, setActionLoad] = useState('loading'), [actionRetry, setActionRetry] = useState(0);
  const allRecords = state?.records || [], records = useMemo(() => allRecords.filter(r => !r.deleted), [state?.records]), byId = useMemo(() => Object.fromEntries(records.map(r => [r.id, r])), [records]);
  const { trackForm, interrupt } = useInterruptedForm({ state, modal, setModal, byId, loadedActions, actionLoad, markDirty: markRecordDirty });
  const main = useRef(null), drawer = useRef(null), drawerToggle = useRef(null), searchField = useRef(null);
  const [routeRoot, routeRecord, routeAnchor] = route.split('/');
  const requestedModule = workspaceModule(route, state?.workspaceModule);
  const needsRecords = Boolean(state?.workspaceModule && state.workspaceModule !== requestedModule);
  const pageKey = routeRoot === 'record' ? routeRoot + '/' + routeRecord : routeRoot;
  const previousPage = useRef(pageKey);
  const username = state?.user?.id;
  const pageResults = useRef(null);
  const paging = useRef(false);
  const pendingCategory = useRef('');
  useLayoutEffect(() => {
    if (!paging.current) return;
    paging.current = false;
    const target = pageResults.current?.querySelector('[data-results-title]') || pageResults.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [page]);
  useLayoutEffect(() => {
    if (needsRecords || navOpen || !main.current) return;
    const position = pendingScroll.current;
    const entered = previousPage.current !== pageKey;
    const returnToGovernance = previousPage.current === 'governance-review' && routeRoot === 'D11';
    previousPage.current = pageKey;
    // 分类切换会改变地址，浏览器可能先把焦点移到 body。只恢复用户刚选择的页签。
    if (pendingCategory.current === route) {
      pendingCategory.current = '';
      pendingScroll.current = null;
      pageResults.current?.querySelector('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      return;
    }
    // 从“我的记忆”进入已加载的工作台时，输入框已就绪，保留其键盘焦点。
    if (routeRoot === 'workbench' && document.activeElement instanceof HTMLTextAreaElement && main.current.contains(document.activeElement)) {
      pendingScroll.current = pendingReturnFocus.current = null;
      return;
    }
    if (returnToGovernance) {
      pendingScroll.current = pendingReturnFocus.current = null;
      main.current.querySelector('[data-governance-review]')?.focus();
      return;
    }
    if (route === 'search' && !pendingReturnFocus.current) {
      pendingScroll.current = null;
      searchField.current?.focus();
      return;
    }
    if (position == null) {
      if (entered && routeRoot !== 'record' && !matchMedia('(max-width: 700px)').matches) main.current.focus();
      return;
    }
    pendingScroll.current = null;
    const opener = pendingReturnFocus.current;
    pendingReturnFocus.current = null;
    if (routeRoot !== 'record' || !routeAnchor) {
      let target = opener && main.current.querySelector(`[data-record-id="${CSS.escape(opener.recordId)}"] .object-name`);
      // 记录被改名或办结后可能不再命中列表，优先回到同一行，末行消失时退到上一行。
      if (!target && opener?.rowIndex != null && pageResults.current) {
        const rows = pageResults.current.querySelectorAll('tr[data-record-id] .object-name');
        const pageRemoved = opener.page > Number(pageResults.current.dataset.page);
        target = rows[pageRemoved ? rows.length - 1 : Math.min(opener.rowIndex, rows.length - 1)];
      }
      if (target) target.focus({ preventScroll: true });
      else {
        const heading = main.current.querySelector('h1') || main.current;
        heading.setAttribute('tabindex', '-1');
        heading.focus({ preventScroll: true });
      }
    }
    window.scrollTo(0, position);
    if (pageResults.current?.contains(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' });
  }, [route, navOpen, pageKey, routeRoot, routeAnchor, username, needsRecords]);
  useEffect(() => {
    if (!navOpen || !drawer.current) return;
    const mobile = matchMedia('(max-width: 700px)');
    const closeOnDesktop = () => { if (!mobile.matches) setNavOpen(false); };
    closeOnDesktop();
    if (mobile.matches) {
      const selected = drawer.current.querySelector('nav [aria-current="page"]');
      const first = selected?.getClientRects().length ? selected : drawer.current.querySelector('nav button');
      first?.focus();
    }
    mobile.addEventListener('change', closeOnDesktop);
    return () => mobile.removeEventListener('change', closeOnDesktop);
  }, [navOpen]);
  function closeDrawer() {
    setNavOpen(false);
    requestAnimationFrame(() => drawerToggle.current?.focus());
  }
  function drawerKeys(event) {
    if (!navOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDrawer();
    }
    if (event.key !== 'Tab') return;
    const controls = [...drawer.current.querySelectorAll('a[href], button:not([disabled])')].filter(control => control.getClientRects().length);
    const end = event.shiftKey ? controls[0] : controls[controls.length - 1];
    if (document.activeElement === end) {
      event.preventDefault();
      (event.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
    }
  }
  const cachedCatalog = useRef(null);
  const snapshot = useRef(null);
  const refreshGeneration = useRef(0);
  const fetchingWhileVisible = useRef(false);
  const backgroundRead = useRef(null);
  const session = useRef({ username: null, generation: 0 });
  const sessionGeneration = state?.sessionGeneration;
  const conversationDrafts = useMemo(createConversationDrafts, [sessionGeneration]);
  const { analysisDrafts, quoteDrafts, projectPlanDrafts } = useMemo(createWorkspaceDrafts, [sessionGeneration]);
  const skillFinder = useRef(null);
  const sameSession = useCallback(() => sessionGeneration === session.current.generation, [sessionGeneration]);
  const setToast = useCallback((value, failed = false) => {
    if (sameSession()) setToastText(value && { message: value, failed });
  }, [sameSession]);
  const applyWorkspace = useCallback(workspace => {
    snapshot.current = workspace;
    const nextUser = workspace?.user?.id ?? null;
    if (session.current.username !== nextUser) {
      session.current = { username: nextUser, generation: session.current.generation + 1 };
      recordDirty.current = false;
      pendingExit.current = null;
      setModal(null); setConfirmDiscard(false); setExistingRecordId(''); setError(''); setBusy(false);
      setToastText(''); setNavOpen(false); setLogoutState(''); setLoadedActions(null); setActionLoad('loading');
      setSyncError(''); setRefreshError(''); setPasswordNotice(''); setExportError(null);
      listOpeners.current.clear();
      scrollPositions.current.clear();
      pendingReturnFocus.current = null;
      clearRosterPreviews(nextUser);
      workbenchReport.current = null;
      focusWorkBench.current = false;
      procurementDrafts.current = new Map();
      analysisFromDraft.current = '';
    }
    setState(workspace && { ...workspace, sessionGeneration: session.current.generation });
  }, []);
  const refresh = useCallback(async reason => {
    const generation = ++refreshGeneration.current;
    // 新读取接替时只取消旧的后台 GET，保留首次加载、主动重试和保存流程。
    backgroundRead.current?.abort();
    backgroundRead.current = reason === 'background' ? new AbortController() : null;
    fetchingWhileVisible.current = true;
    const currentModule = () => workspaceModule(readWorkspaceHash(location.hash).route, snapshot.current?.workspaceModule);
    const module = currentModule();
    try {
      const result = await readWorkspace(cachedCatalog.current, module, snapshot.current, backgroundRead.current?.signal);
      if (generation !== refreshGeneration.current) return;
      // 切回已加载的模块不会发新请求。丢弃在途旧页，账号变化和登录失效仍立即处理。
      if (snapshot.current && result.state?.user.id === snapshot.current.user.id
        && result.state.workspaceModule && result.state.workspaceModule !== currentModule()) return;
      cachedCatalog.current = result.catalog;
      if (!result.state && snapshot.current) interrupt();
      setCatalog(result.catalog); applyWorkspace(result.state); setFatal(''); setSyncError(''); setRefreshError(''); setConnected(true);
      return true;
    } catch (failure) {
      if (generation !== refreshGeneration.current || (snapshot.current && module !== currentModule())) return;
      setConnected(false);
      setRefreshError(failure.message);
      throw failure;
    } finally {
      if (generation === refreshGeneration.current) {
        backgroundRead.current = null;
        fetchingWhileVisible.current = false;
        setRetrying(false);
      }
    }
  }, [applyWorkspace, interrupt]);
  useEffect(() => { refresh().catch(err => setFatal(err.message)).finally(() => setLoading(false)); }, [refresh]);
  useEffect(() => {
    if (!needsRecords) return;
    setRefreshError('');
    refresh().catch(() => { /* 读取失败时保留侧栏，由内容区提供重试。 */ });
  }, [needsRecords, requestedModule, refresh]);
  useEffect(() => {
    const index = window.history.state?.workspaceIndex ?? 0;
    window.history.replaceState({ ...window.history.state, workspaceIndex: index }, '');
    workspaceHistory.current = { index, hash: window.location.hash };
    const changed = () => {
      const hash = window.location.hash;
      const appNavigation = scheduledHash.current === hash;
      scheduledHash.current = '';
      const current = workspaceHistory.current;
      const nextIndex = window.history.state?.workspaceIndex;
      if (current.hash === hash && current.index === nextIndex) {
        if (restoringLocation.current) setConfirmDiscard(true);
        // 快速后退时，详情可能已经渲染，而上一次地址变化尚未送达。
        else setLocation(readWorkspaceHash(hash));
        restoringLocation.current = false;
        return;
      }
      if (recordDirty.current) {
        if (Number.isInteger(nextIndex) && nextIndex !== current.index) {
          pendingExit.current = nextIndex - current.index;
          restoringLocation.current = true;
          window.history.go(-pendingExit.current);
        } else {
          window.history.replaceState({ ...window.history.state, workspaceIndex: current.index + 1 }, '');
          window.history.pushState({ workspaceIndex: current.index + 2 }, '', current.hash || window.location.pathname + window.location.search);
          workspaceHistory.current = { index: current.index + 2, hash: current.hash };
          pendingExit.current = -1;
          setConfirmDiscard(true);
        }
        return;
      }
      const resolvedIndex = nextIndex ?? current.index + 1;
      if (readWorkspaceHash(hash).route !== readWorkspaceHash(current.hash).route) {
        if (nextIndex != null) {
          pendingScroll.current = scrollPositions.current.get(resolvedIndex) ?? 0;
          pendingReturnFocus.current = listOpeners.current.get(resolvedIndex) ?? null;
        } else if (appNavigation && explicitReturn.current) {
          const destination = explicitReturn.current;
          explicitReturn.current = null;
          listOpeners.current.set(resolvedIndex, destination);
        } else if (!appNavigation && readWorkspaceHash(hash).route.startsWith('record/')) pendingScroll.current = 0;
      }
      if (nextIndex == null) window.history.replaceState({ ...window.history.state, workspaceIndex: resolvedIndex }, '');
      workspaceHistory.current = { index: resolvedIndex, hash };
      pendingExit.current = null;
      setLocation(readWorkspaceHash(hash));
      setNavOpen(false);
      setModal(null);
      setError('');
    };
    const restoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    const rememberScroll = () => {
      const current = workspaceHistory.current;
      if (current.hash === location.hash) scrollPositions.current.set(current.index, window.scrollY);
    };
    window.addEventListener('scroll', rememberScroll, { passive: true });
    const beforeUnload = event => {
      if (recordDirty.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('hashchange', changed);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.history.scrollRestoration = restoration;
      window.removeEventListener('scroll', rememberScroll);
      window.removeEventListener('hashchange', changed);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
  const retryWorkspace = useCallback(reason => {
    if (fetchingWhileVisible.current) return;
    setRetrying(true);
    refresh(reason).catch(failure => {
      if (route !== 'inbox') setToast(failure.message, true);
    });
  }, [refresh, route, setToast]);
  const previousView = useRef(route);
  useEffect(() => {
    const enterInbox = route === 'inbox' && previousView.current !== route;
    previousView.current = route;
    if (!username) return;
    let pending;
    const leave = () => {
      cancelAnimationFrame(pending);
      fetchingWhileVisible.current = false;
    };
    const recheck = () => {
      if (document.visibilityState === 'hidden') { leave(); return; }
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        retryWorkspace('background');
      });
    };
    if (enterInbox) recheck();
    addEventListener('blur', leave);
    addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      cancelAnimationFrame(pending);
      removeEventListener('blur', leave);
      removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [route, username, retryWorkspace]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 4500); return () => clearTimeout(timer); }, [toast, setToast]);
  const draftTitle = route === 'model-settings' ? '离开模型配置' : route === 'skill-center' ? '离开技能草稿' : '';
  const navigate = id => {
    if (!sameSession()) return;
    const current = workspaceRoute(route, params);
    if (current === id && navOpen) closeDrawer();
    else {
      const keepSource = assistantWorkspaces.some(item => item.listTabs && id.startsWith(item.path));
      const target = keepSource && !id.includes('?') && (listLabel(route) || route.startsWith('record/'))
        ? workspaceRoute(id, { from: current }) : id;
      const nextRoute = parseWorkspaceRoute(target).route;
      pendingCategory.current = nextRoute !== route && document.activeElement.matches('.management-tabs [role="tab"]') ? nextRoute : '';
      if (nextRoute !== route) {
        scrollPositions.current.set(workspaceHistory.current.index, window.scrollY);
        const destination = explicitReturn.current;
        if (destination || nextRoute.startsWith('record/') || matchMedia('(max-width: 700px)').matches) {
          pendingScroll.current = destination?.position ?? 0;
          pendingReturnFocus.current = destination ?? null;
        }
      }
      scheduledHash.current = '#' + encodeURIComponent(target);
      location.hash = scheduledHash.current;
      if (!(draftTitle && recordDirty.current)) setLocation(readWorkspaceHash(location.hash));
    }
  };
  function updateParams(patch) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === '') next.delete(key);
      else next.set(key, value);
    }
    const hash = '#' + encodeURIComponent(workspaceRoute(route, next));
    if (location.hash === hash) return;
    window.history.replaceState(window.history.state, '', hash);
    workspaceHistory.current = { ...workspaceHistory.current, hash };
    setLocation({ route, params: next });
  }
  const finder = skillFinder.current?.key === params.get('finder') && skillFinder.current.generation === sessionGeneration
    ? skillFinder.current : null;
  function browseSkills(assistant) {
    const key = newRequestId();
    skillFinder.current = { key, assistant, route, params: new URLSearchParams(params), generation: sessionGeneration };
    navigate(workspaceRoute('skill-center', { assistant, finder: key }));
  }
  function returnFromSkills(skill) {
    if (!finder) return;
    const original = new URLSearchParams(finder.params);
    if (skill) original.set('skill', skill);
    original.set('skillBack', '1');
    navigate(workspaceRoute(finder.route, original));
  }
  const setFilter = (name, value) => updateParams({ [name]: value, page: null });
  const setPage = value => {
    paging.current = true;
    updateParams({ page: value > 1 ? value : null });
  };
  const setTab = label => updateParams({ view: label === detailViews.summary ? null : Object.keys(detailViews).find(key => detailViews[key] === label) });
  const status = r => workflowStatus(r, byId[r?.data.currentStatus]);
  const recordPage = !needsRecords && routeRoot === 'record';
  const edges = useMemo(() => recordPage && catalog ? edgesOf(records, catalog) : [], [recordPage, records, catalog]);
  const [, recordId, recordFocus] = route.split('/');
  const summary = recordPage ? byId[recordId] : null;
  const knowledgeKey = summary?.knowledgeBodyOmitted ? JSON.stringify([sessionGeneration, recordId, summary.version]) : null;
  const knowledgeLoaded = knowledgeKey && knowledgeDetail?.key === knowledgeKey;
  const record = knowledgeKey
    ? knowledgeLoaded && { ...summary, knowledgeBodyOmitted: false, data: { ...summary.data, answerText: knowledgeDetail.answerText } }
    : summary;
  const recordLookup = username && recordPage && recordId && !record
    ? knowledgeKey || JSON.stringify([sessionGeneration, recordId]) : null;
  useEffect(() => {
    if (!recordLookup) return;
    let active = true;
    const unavailable = transient => {
      if (active && sameSession()) setUnavailableRecord({ lookup: recordLookup, attempt: recordRetry, transient });
    };
    api('/records/' + encodeURIComponent(recordId)).then(({ record: receipt }) => {
      if (!active || !sameSession()) return;
      if (!receipt || receipt.deleted) { unavailable(false); return; }
      if (knowledgeKey) {
        if (receipt.version !== summary.version) {
          setState(current => current && { ...current, records: current.records.map(item => item === summary ? receipt : item) });
        } else {
          setKnowledgeDetail({ key: knowledgeKey, answerText: receipt.data.answerText });
        }
        return;
      }
      setState(current => !current || current.records.some(item => item.id === recordId && !item.deleted) ? current
        : { ...current, records: [...current.records.filter(item => item.id !== recordId), receipt] });
    }, failure => unavailable(failure.status == null || failure.status >= 500));
    return () => { active = false; };
  }, [recordId, recordLookup, recordRetry, sameSession, knowledgeKey, summary]);
  const actions = record && loadedActions?.id === record.id && loadedActions.version === record.version ? loadedActions.items : [];
  useEffect(() => {
    if (!record) return;
    let active = true;
    setLoadedActions(null); setActionLoad('loading');
    api('/records/' + encodeURIComponent(record.id) + '/actions').then(result => {
      if (!active || !sameSession()) return;
      setLoadedActions({ id: record.id, version: record.version, items: (result.actions || result).filter(action => action.applicable !== false) });
      setActionLoad('loaded');
    }).catch(() => { if (active && sameSession()) setActionLoad('failed'); });
    return () => { active = false; };
  }, [record?.id, record?.version, actionRetry, sameSession]);
  const refreshAfterWrite = async changedRecordId => {
    try {
      await refresh();
      return true;
    } catch {
      if (!sameSession()) return false;
      setSyncError('工作区列表暂未更新。');
      if (!changedRecordId) return false;
      const receipt = await api('/records/' + encodeURIComponent(changedRecordId)).catch(() => null);
      if (receipt?.record && sameSession()) setState(current => current && {
        ...current, records: [...current.records.filter(item => item.id !== changedRecordId), receipt.record],
      });
      return false;
    }
  };
  const perform = async (task, onSaved, stillAtSource = () => true) => {
    if (!sameSession() || busy) return;
    setBusy(true); setError(''); setExistingRecordId('');
    try {
      const result = await task();
      if (!sameSession()) return;
      if (stillAtSource()) setModal(null);
      setToast(result?.message || '已保存');
      await refreshAfterWrite(result?.record?.id);
      if (sameSession() && stillAtSource()) onSaved?.(result);
      return result;
    } catch (err) {
      if (!sameSession()) return;
      if (!stillAtSource()) {
        setToast(err.message, true);
        return;
      }
      setError(err.message);
      if (err.details?.recordId) setExistingRecordId(err.details.recordId);
      if (err.status === 401 || err.status === 409) await refreshAfterWrite();
    } finally { if (sameSession()) setBusy(false); }
  };
  const archiveRecord = () => {
    const target = modal.record;
    const origin = workspaceHistory.current;
    return perform(() => api('/records/' + encodeURIComponent(target.id) + '/archive', { version: target.version }),
      () => open(target.id, undefined, undefined, 'history'),
      () => window.location.hash === origin.hash && workspaceHistory.current === origin);
  };
  const saveRecord = (type, data, editing = modal.record) => {
    const target = modal;
    return perform(async () => {
      if (!editing) return api('/records', { type, data, requestId: target.requestId });
      const url = '/records/' + encodeURIComponent(editing.id);
      try {
        const previous = editing.data;
        const missing = value => value === '' || value == null;
        const changes = Object.fromEntries(Object.keys({ ...previous, ...data }).flatMap(key => {
          const value = data[key], before = previous[key];
          if ((missing(value) && missing(before)) || JSON.stringify(value) === JSON.stringify(before)) return [];
          return [[key, missing(value) ? null : value]];
        }));
        return await api(url, { changes, version: editing.version }, 'PUT');
      } catch (failure) {
        if (failure.details?.code === 'record-version-conflict') {
          const latest = await api(url).catch(() => null);
          if (latest?.record) setModal(current => current === target ? { ...current, latest: latest.record } : current);
        }
        throw failure;
      }
    }, result => {
      if (!editing && result.record?.id) {
        if (target.onCreated) target.onCreated(result.record);
        else open(result.record.id);
      }
    });
  };
  const closeRecordModal = () => {
    if (busy) return;
    if (recordDirty.current) setConfirmDiscard(true);
    else setModal(null);
  };
  const continueForm = () => {
    pendingExit.current = null;
    setConfirmDiscard(false);
    requestAnimationFrame(() => lastFormField.current?.focus());
  };
  const discardForm = () => {
    const destination = pendingExit.current;
    pendingExit.current = null;
    if (destination === 'logout') {
      setConfirmDiscard(false);
      void logout();
      return;
    }
    recordDirty.current = false;
    setConfirmDiscard(false);
    setModal(null);
    if (destination) window.history.go(destination);
  };
  const openModal = value => {
    if (!sameSession()) return;
    lastFormField.current = null;
    pendingExit.current = null;
    setConfirmDiscard(false);
    setError(''); setExistingRecordId('');
    setModal(value.kind === 'edit' && !value.record ? { ...value, requestId: newRequestId() } : value);
  };
  const from = params.get('from');
  const source = from && listLabel(parseWorkspaceRoute(from).route) ? from : '';
  const open = (id, focus, action, detailView) => {
    const returnParams = new URLSearchParams(params);
    if (route === 'data/roster' || route.split('/')[0] === 'ontology') returnParams.set('focusRecord', id);
    const origin = listLabel(route) ? workspaceRoute(route, returnParams) : source;
    const detailParams = {};
    if (origin) {
      detailParams.from = origin;
      if (listLabel(route) && workspaceHistory.current) listOpeners.current.set(workspaceHistory.current.index, {
        route: origin, position: window.scrollY, recordId: id, page: Number(pageResults.current?.dataset.page) || currentPage,
        rowIndex: pageResults.current?.querySelector(`tr[data-record-id="${CSS.escape(id)}"]`)?.sectionRowIndex,
      });
    }
    if (action) detailParams.action = action;
    if (detailView) detailParams.view = detailView;
    navigate(workspaceRoute(focus ? 'record/' + id + '/' + focus : 'record/' + id, detailParams));
  };
  const visible = useMemo(() => records.filter(r => !r.archived), [records]);
  const insightRoute = record && homeRouteFor(record.type, catalog);
  const showStatistics = hasRecordInsights(insightRoute, record, visible, catalog);
  const tab = requestedTab === '统计分析' && !showStatistics ? detailViews.summary : requestedTab;
  const activeGroup = catalog?.groups.find(g => g.id === route.split('/')[0]);
  const includeArchived = route === 'search' && params.get('archived') === 'yes';
  const searchable = includeArchived ? records : visible;
  const pendingById = new Map((state?.notifications || []).map(item => [item.id, item]));
  const pending = visible.filter(item => pendingById.has(item.id));
  const inInbox = route === 'inbox';
  const inboxTypes = [...new Set(pending.map(item => item.type))];
  const matched = inInbox || route === 'search'
    ? (inInbox ? pending : searchable).filter(r => (!typeFilter || r.type === typeFilter) && (!statusFilter || status(r) === statusFilter) && (!ownerFilter || r.data.ownedBy === ownerFilter) && matchesRecordSearch(r, query, byId, catalog?.classes[r.type]?.name))
    : [];
  if (route === 'search') matched.sort((a, b) => globalSearchRank(a, query) - globalSearchRank(b, query)
    || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const counts = route === 'inbox' ? pending : searchable;
  const pageCount = Math.max(1, Math.ceil(matched.length / 20));
  const currentPage = Math.min(page, pageCount);
  const create = (type, initialData, onCreated) => {
    const initialType = type || preferred[route.split('/')[0]] || 'Requirement';
    const defaults = initialType === 'WorkLog' ? { workAssignee: state.user.personId ?? undefined, reportedDate: shanghaiDate() } : null;
    openModal({ kind: 'edit', initialType, initialData: defaults ? { ...defaults, ...initialData } : initialData, onCreated });
  };
  const edit = async target => {
    if (!target.knowledgeBodyOmitted) {
      openModal({ kind: 'edit', record: target });
      return;
    }
    const editLocation = location.hash;
    try {
      const { record: latest } = await api('/records/' + encodeURIComponent(target.id));
      if (!sameSession() || location.hash !== editLocation) return;
      if (latest?.canEdit) openModal({ kind: 'edit', record: latest });
      else setToast('这条记录当前无法编辑。', true);
    } catch (failure) {
      if (sameSession() && location.hash === editLocation) setToast(failure.message, true);
    }
  };
  const remove = target => openModal({ kind: 'delete', record: target });
  const restore = target => openModal({ kind: 'restore', record: target });
  const executeAction = async (target, action, input, requestId = newRequestId()) => {
    const result = await perform(() => api(`/records/${encodeURIComponent(target.id)}/actions/${encodeURIComponent(action.id)}`, { input, version: target.version, requestId }));
    const createdId = action.id === 'requirement.change' ? result?.details?.createdId
      : action.id === 'inspection.finish' ? result?.details?.findingId
      : action.id === 'test.request.submit' ? result?.details?.requestId : null;
    if (createdId) open(createdId);
    return result;
  };
  const canMeasureValue = Boolean(record && state.valueMeasurementIds?.includes(record.id));
  const runAction = (action, initialInput = actionInitialInput(action, record, visible), requireReview = false) => {
    if (busy) return;
    if (canMeasureValue && ['value.calculate', 'value.confirm'].includes(action.id)) {
      navigate('value-measurement/' + record.id);
      return;
    }
    if (!action.fields?.length && !requireReview) return executeAction(record, action, {});
    if (action.id === 'requirement.revise') {
      initialInput = { acceptanceCriteria: record.data.acceptanceCriteria || '', versionId: record.data.targetsVersion?.length === 1 ? record.data.targetsVersion[0] : '', ...initialInput };
    }
    openModal({ kind: 'action', action, record, initialInput });
  };
  const pendingAction = params.get('action');
  useEffect(() => {
    if (!pendingAction || !record || loadedActions?.id !== record.id || loadedActions.version !== record.version) return;
    const action = actions.find(item => item.id === pendingAction);
    if (action && action.enabled !== false) {
      updateParams({ action: null });
      runAction(action, undefined, true);
    } else updateParams({ action: null, view: 'actions' });
  }, [pendingAction, record?.id, record?.version, loadedActions]);
  const businessName = type => formProfiles[type]?.label || catalog?.classes[type]?.name || '记录';
  const recordLink = id => byId[id] ? <button className="link" onClick={() => open(id)}>{titleOf(byId[id])}<ArrowUpRight size={12} /></button> : <span>{String(id)}</span>;
  const valueView = (key, value) => value == null || value === '' ? <span className="muted">未填写</span> : catalog.relations[key] ? <div className="inline-links">{(Array.isArray(value) ? value : [value]).map(id => <span key={id}>{recordLink(id)}</span>)}</div> : catalog.attributes[key]?.type === 'dateTime' ? dateText(value) : typeof value === 'boolean' ? value ? '是' : '否' : Array.isArray(value) ? value.join('、') : key === 'mappingStatus' ? formatMappingStatus(value) : String(value);
  const exportList = async () => {
    const origin = workspaceHistory.current;
    setExportError(null);
    try {
      const { records: selected, labels } = await exportRecordList(matched.map(item => item.id),
        ['currentStatus', 'plannedEnd', 'updatedAt'], includeArchived ? 'includingArchived' : 'current');
      if (!sameSession()) return;
      const allowed = new Map(labels.map(item => [item.id, item]));
      const columns = ['编号', '名称', '类型', '状态', '负责人', '计划完成', '更新时间'];
      const rows = selected.map(item => [item.id, titleOf(item), catalog.classes[item.type]?.name,
        workflowStatus(item, allowed.get(item.data.currentStatus)), titleOf(allowed.get(item.data.ownedBy)), item.data.plannedEnd, dateText(item.updatedAt)]);
      download(`${activeGroup?.name || '工作记录'}.csv`, csv([columns, ...rows]), 'text/csv;charset=utf-8');
      setToast('已开始下载业务记录');
    } catch (err) {
      if (sameSession() && workspaceHistory.current.index === origin.index) setExportError({ index: origin.index, message: err.message });
    }
  };
  const inboxToday = inInbox ? shanghaiDate() : '';
  const table = (list, emptyText) => <div className="table-wrap list-results" role="region" data-page={currentPage} aria-label={`第 ${currentPage} 页，共 ${pageCount} 页，${matched.length} 条记录`} ref={pageResults} tabIndex={-1}><table className={inInbox ? 'record-table inbox-table' : 'record-table search-table'}>
    <thead><tr><th>业务对象</th><th>类型</th><th>当前状态</th><th>负责人</th><th>{inInbox ? '截止日期' : '计划完成'}</th><th>{inInbox ? '下一步' : '操作'}</th></tr></thead>
    <tbody>{list.map(r => {
      const note = recordListNote(r, query);
      const next = inInbox ? pendingById.get(r.id) : null;
      const openPending = () => next?.route ? navigate(next.route) : open(r.id, undefined, next?.actionId);
      const dueAt = next && workbenchDueDate(r.data, next.dueAt);
      const due = dueAt && <time dateTime={dueAt} className={dueAt <= inboxToday ? 'inbox-due-urgent' : undefined}>{workbenchDueText(dueAt, inboxToday)}</time>;
      return <tr key={r.id} data-record-id={r.id}>
        <td><button className="object-name" title={'编号 ' + r.id} onClick={() => next?.route ? navigate(next.route) : open(r.id)}>{titleOf(r)}</button>{note && <small>{note}</small>}{due && <small className="inbox-mobile-due">{due}</small>}</td>
        <td>{catalog.classes[r.type]?.name}</td><td>{showsWorkflowStatus(r.type) && <Badge>{status(r)}</Badge>}</td>
        <td><span className="owner-cell"><i>{titleOf(byId[r.data.ownedBy]).slice(0, 1)}</i>{titleOf(byId[r.data.ownedBy])}</span></td><td>{inInbox ? due || '—' : r.data.plannedEnd || '—'}</td>
        <td><button className="text-button" onClick={openPending}>{next?.actionLabel || '查看'}<ChevronRight size={14} /></button>
          {next?.actionReason && <small className="inbox-action-reason">{next.actionReason}</small>}</td>
      </tr>;
    })}</tbody>
  </table>{!list.length && <Empty text={emptyText} />}</div>;
  const loadAfterLogin = () => {
    setLoading(true);
    setPasswordNotice('');
    return refresh().catch(err => setFatal(err.message)).finally(() => setLoading(false));
  };
  const logout = async () => {
    if (logoutState === 'pending') return;
    setLogoutState('pending');
    const finish = () => {
      if (!sameSession()) return;
      refreshGeneration.current++;
      backgroundRead.current?.abort();
      applyWorkspace(null);
    };
    try {
      await api('/logout', {});
      finish();
    } catch (failure) {
      if (failure.status === 401) { finish(); return; }
      try {
        const current = await api('/session');
        if (!sameSession()) return;
        if (!current.user) finish();
        else setLogoutState('active');
      } catch { if (sameSession()) setLogoutState('unknown'); }
    }
  };
  if (loading) return <div className="loading-screen" role="status"><Network size={36} aria-hidden="true" /><p>正在加载工作空间…</p></div>;
  if (fatal) return <div className="loading-screen"><h2>工作空间暂时无法连接</h2><p role="alert">{fatal}</p><button className="primary" onClick={loadAfterLogin}>重新读取工作区</button></div>;
  if (!state?.user || !catalog) return <Login notice={passwordNotice} onLogin={loadAfterLogin} />;
  const analysisThreadId = route.startsWith('analysis/') ? route.slice('analysis/'.length) : undefined;
  const deskKind = routeRecord, deskId = routeAnchor;
  const deskRecord = deskId && ['task', 'resource'].includes(deskKind) ? byId[deskId] : null;
  const feedbackSource = route.startsWith('feedback-analysis/') ? visible.find(item => item.type === 'Feedback' && item.id === route.slice('feedback-analysis/'.length)) : null;
  const isAnalysis = route === 'analysis' || !!analysisThreadId;
  const planningRequirementId = route.startsWith('project-planning/') ? route.slice('project-planning/'.length) : null;
  const versionRequirementId = route.startsWith('product-version-planning/') ? route.slice('product-version-planning/'.length) : null;
  const nextProjectPlan = versionRequirementId && recordAssistantEntries(byId[versionRequirementId], state, catalog)
    .find(entry => entry.route === 'project-planning/' + versionRequirementId);
  const valueRecordId = route.startsWith('value-measurement/') ? route.slice('value-measurement/'.length) : null;
  const [workReportRoute, workReportSource, workReportContextId] = route.split('/');
  const isWorkReport = workReportRoute === 'work-report';
  const workReportLog = workReportSource === 'log' && byId[workReportContextId]?.type === 'WorkLog' ? byId[workReportContextId] : null;
  const fromWorkbench = isWorkReport && workReportSource === 'workbench';
  const sourceDesk = params.get('desk') || 'workbench';
  const reportReturn = /^workbench(?:\/(?:task|resource)\/[^/]+)?$/u.test(sourceDesk) ? sourceDesk : 'workbench';
  const reportDate = fromWorkbench && validCalendarDate(params.get('date')) ? params.get('date') : workReportLog?.data.reportedDate;
  const canFillWorkReport = state.user.role !== 'viewer' && state.createTypes?.includes('WorkLog');
  const weeklyProjectId = route.startsWith('project-weekly-review/') ? route.slice('project-weekly-review/'.length) : '';
  const [weeklyRoute, weeklyOrigin] = route.split('/');
  const isDepartmentWeekly = weeklyRoute === 'department-weekly-review';
  const staffingTaskId = route.startsWith('staffing-match/task/') ? route.slice('staffing-match/task/'.length) : undefined;
  const staffingFromWork = route === 'staffing-match/work';
  const isStaffing = route === 'staffing-match' || staffingFromWork || !!staffingTaskId;
  const isResourceScheduling = route.startsWith('resource-scheduling/');
  const [, resourceSchedulingEntry, resourceSchedulingId] = route.split('/');
  const fromResources = ['resources', 'resource'].includes(resourceSchedulingEntry);
  const procurementOrderId = route.startsWith('procurement-preparation/') ? route.slice('procurement-preparation/'.length) : undefined;
  const isProcurementPreparation = route === 'procurement-preparation' || !!procurementOrderId;
  const preparationCaseId = route.startsWith('application-preparation/') ? route.slice('application-preparation/'.length) : undefined;
  const [quotePreparationRoute, quotePreparationKind, quotePreparationId] = route.split('/');
  const isQuotePreparation = quotePreparationRoute === 'quote-preparation';
  const [inquiryRoute, inquirySource, inquiryRecordId] = route.split('/');
  const isIndicatorInquiry = inquiryRoute === 'indicator-inquiry';
  const [governanceRoute, governanceEntry, governanceTarget, governanceCatalogId] = route.split('/');
  const isGovernanceReview = governanceRoute === 'governance-review';
  const invalidRouteReturn =
    routeRoot === 'project-planning' && (!planningRequirementId || routeAnchor) ? ['D04', '返回项目管理']
    : routeRoot === 'product-version-planning' && (!versionRequirementId || routeAnchor) ? ['D03', '返回产品管理']
    : routeRoot === 'knowledge-library' && route !== 'knowledge-library' ? ['knowledge-library', '返回知识库'] : null;
  const assistantRoute = assistantWorkspaces.find(item => route.startsWith(item.path));
  const assistantContextId = route.startsWith('assistant/') ? route.slice((assistantRoute?.path || 'assistant/').length) : null;
  const focusedAssistant = assistantRoute || (state.dailyTaskIds?.includes(assistantContextId) ? assistantWorkspaces.find(item => item.capability === 'daily.compose') : undefined);
  const focusedCapability = focusedAssistant?.capability;
  const assistantReturn = focusedAssistant?.listTabs
    ? source || (from?.startsWith('record/') && from) || (assistantContextId ? 'record/' + assistantContextId : focusedAssistant.module + '/' + focusedAssistant.listTabs[0]) : '';
  const assistantReturnLabel = assistantReturn && (listLabel(parseWorkspaceRoute(assistantReturn).route) || '记录详情');
  const focusedTitle = weeklyProjectId ? '项目周报' : isDepartmentWeekly ? '部门人员投入复核' : focusedAssistant?.title;
  const group = record ? catalog.groups.find(g => g.members.includes(record.type)) : activeGroup;
  const activeDomain = (weeklyProjectId ? 'D04' : isDepartmentWeekly ? 'D01' : group?.id) || (record && homeRouteFor(record.type, catalog)) || focusedAssistant?.module || (isWorkReport ? workReportSource === 'organization' ? 'D01' : 'work' : (isResourceScheduling || isProcurementPreparation) ? 'D06' : preparationCaseId ? 'D07' : isQuotePreparation ? 'D08' : isIndicatorInquiry ? (inquirySource === 'home' ? 'home' : 'D10') : isGovernanceReview ? (['ontology', 'data'].includes(governanceEntry) ? governanceEntry : 'D11') : isStaffing ? staffingTaskId ? 'D04' : staffingFromWork ? 'work' : 'D01' : valueRecordId ? 'D09' : versionRequirementId ? 'D03' : planningRequirementId ? 'D04' : isAnalysis || feedbackSource ? 'D02' : route.split('/')[0]);
  const title = (routeRoot === 'model-settings' && !state.canConfigureModels || routeRoot === 'feedback-admin' && !state.canManageAssistantFeedback) ? '工作空间' : record ? titleOf(record) : focusedTitle || names[routeRoot] || listLabels[routeRoot] || { 'feedback-analysis': '从反馈整理需求', recycle: '回收站', home: '管理统计', inbox: '我的待办', work: '工作填报', 'work-report': '工作填报', ontology: '本体中心', data: '数据管理', accounts: '账户管理', audit: '操作审计', assistant: '研发工作助手', 'value-measurement': '研发价值测算', 'staffing-match': '匹配人员与排期', 'resource-scheduling': '核对可用时段', 'procurement-preparation': '准备采购申请', 'application-preparation': '核对申报材料', 'quote-preparation': '准备报价', 'indicator-inquiry': '经营问数', 'governance-review': '核对治理影响', analysis: '需求分析', 'project-planning': '项目计划助手', 'product-version-planning': '产品能力与版本规划助手', search: '全局搜索' }[route.split('/')[0]] || '工作空间';
  const returnRoute = record && (source || recordHome(record.type, catalog));
  const returnToList = () => {
    const opener = [...listOpeners.current.entries()].filter(([index, entry]) =>
      index < workspaceHistory.current.index && entry.route === returnRoute
    ).sort(([left], [right]) => right - left)[0]?.[1];
    explicitReturn.current = opener ?? null;
    navigate(returnRoute);
  };
  const related = record ? edges.filter(e => e.source === record.id || e.target === record.id) : [];
  const currentLinks = related.filter(edge => !byId[edge.source].archived && !byId[edge.target].archived);
  const recentlyUpdated = route === 'home' ? state.recentlyUpdated ?? recentlyUpdatedRecords(visible, catalog) : [];
  const primaryAction = record && !record.archived && actions.find(action =>
    action.enabled !== false && (!action.roles || action.roles.includes(state.user.role))
    && !(record.type === 'ValueCalculation' && action.id.startsWith('value.')));
  const tour = !needsRecords && pageTourContext({ route, title, state, catalog, byId, record, tab, modal, focusedCapability });
  return <AssistantReplyFeedbackScope key={state.user.id}><ConversationDraftContext.Provider value={conversationDrafts}><div className="app-shell"><WorkspaceTitle title={title} /><a className="skip-link" href="#workspace-main" onClick={event => { event.preventDefault(); main.current?.focus(); }}>跳到正文</a><aside id="navigation-drawer" ref={drawer} onKeyDown={drawerKeys} className={`sidebar ${navOpen ? 'mobile-open' : ''}`}><div className="sidebar-brand"><a className="brand" href="#D02"><img src="/rd-center-mark.png" alt="" /><div><strong>研发管理</strong><small>HOWSO WORKSPACE</small></div></a><SidebarToggle userId={state.user.id} /></div><SidebarNavigation
    route={route} activeDomain={activeDomain} domainNames={names} domainIcons={icons} state={state}
    position={currentPositionTitle(state.user.personId, records, byId) || roles[state.user.role]}
    pendingCount={pending.length} navigate={navigate} openPassword={() => openModal({ kind: 'password' })}
    logout={() => {
      if (route === 'model-settings' && recordDirty.current) {
        pendingExit.current = 'logout';
        setConfirmDiscard(true);
      } else void logout();
    }} logoutState={logoutState} /></aside>{navOpen && <button type="button" tabIndex={-1} className="nav-backdrop" onClick={closeDrawer} aria-label="关闭导航" />}
  <div className="workspace" inert={navOpen || undefined}><header className="topbar"><button type="button" ref={drawerToggle} className="icon-button mobile-menu" onClick={() => setNavOpen(!navOpen)} aria-label="打开导航" aria-controls="navigation-drawer" aria-expanded={navOpen}><Menu size={20} /></button><div className="breadcrumb">工作空间<ChevronRight size={14} /><span>{record ? names[group?.id] || '业务管理' : title}</span>{record && <><ChevronRight size={14} /><span>{businessName(record.type)}详情</span></>}</div><div className="topbar-right">{tour && (!navOpen || modal?.kind === 'password') && <Suspense fallback={null}><TourGuide key={JSON.stringify([state.user.id, state.user.role, route, tour.pageKey])} user={state.user.id} context={tour} /></Suspense>}<button className="search-trigger" onClick={() => route === 'search' ? searchField.current?.focus() : navigate('search')}><Search size={15} />搜索业务对象<span>全局</span></button><button className="icon-button notification-button" aria-label="查看待办" onClick={() => inInbox ? retryWorkspace() : navigate('inbox')}><Bell size={19} />{pending.length > 0 && <i />}</button><span className="topbar-avatar">{state.user.name?.slice(0, 1)}</span></div></header><main id="workspace-main" ref={main} tabIndex={-1}><WorkspaceErrorBoundary key={JSON.stringify([sessionGeneration, route])} back={() => navigate('D02')}>
  {needsRecords ? <section className="panel content-panel">
    {refreshError ? <><p role="alert">{refreshError}</p><button type="button" disabled={retrying} onClick={retryWorkspace}>重新读取工作区</button></>
      : <p role="status">正在读取业务记录…</p>}
  </section> : <>
  {!isAnalysis && !isWorkReport && !planningRequirementId && !versionRequirementId && !valueRecordId && !isStaffing && !isResourceScheduling && !isProcurementPreparation && !preparationCaseId && !isQuotePreparation && !isIndicatorInquiry && !isGovernanceReview && <div className={record ? 'page-heading record-heading' : 'page-heading'}><div>{focusedCapability && <button className="back-link" onClick={() => assistantReturn ? navigate(assistantReturn) : assistantContextId ? open(assistantContextId) : navigate('D02/requirements')}><ArrowLeft size={14} />{assistantReturn ? '返回' + assistantReturnLabel : focusedAssistant.back}</button>}{record && <button className="back-link" onClick={returnToList}><ArrowLeft size={14} />返回{listLabel(parseWorkspaceRoute(returnRoute).route)}</button>}<div className="heading-line"><h1>{title}</h1>{record && showsWorkflowStatus(record.type) && <Badge>{status(record)}</Badge>}</div>{record && <p>{catalog.classes[record.type]?.name} · {record.id}{record.archived ? ' · 已归档' : ''}</p>}</div><div className="heading-actions">{(routeRoot === 'workbench' || route === 'wence' && state.canUseWence) && <button type="button" className="personal-history-jump" aria-controls="personal-chat-history" onClick={() => {
      const conversationHistory = document.getElementById('personal-chat-history');
      if (!conversationHistory) return;
      conversationHistory.open = true;
      (conversationHistory.querySelector('ul') || conversationHistory.querySelector('summary'))?.focus({ preventScroll: true });
      conversationHistory.scrollIntoView({ block: 'start' });
    }}><History size={15} aria-hidden="true" />历史对话</button>}{record && !record.archived ? <>{record.canEdit && !record.frozen && <button className="record-edit" onClick={() => edit(record)}><Settings2 size={16} />编辑{businessName(record.type)}</button>}{record.canDelete && <button onClick={() => remove(record)}><Trash2 size={16} />删除</button>}{recordAssistantEntries(record, state, catalog).map(entry => <button {...assistantPurposeProps(entry.purpose)} type="button" className="detail-agent-button" key={entry.route} onClick={() => navigate(entry.route)}><Sparkles size={16} />{entry.label}</button>)}{primaryAction && <button className="primary record-primary-action" data-action={primaryAction.id} disabled={busy} onClick={() => runAction(primaryAction)}>{primaryAction.label}<ArrowRight size={16} /></button>}</> : route === 'home' ? <button {...assistantPurposeProps('indicator-inquiry')} type="button" onClick={() => navigate('indicator-inquiry/home')}><Sparkles size={16} />经营问数</button> : ['search', 'inbox'].includes(route) ? <button onClick={exportList}><ArrowDownToLine size={16} />导出</button> : null}</div></div>}

  {feedbackSource?.type === 'Feedback' && <FeedbackAnalysis key={route} record={feedbackSource} records={records} catalog={catalog} navigate={navigate} refresh={refresh} />}
  {routeRoot === 'workbench' && (deskId && !deskRecord ? <Empty text="当前账号无法查看这条业务记录" /> : <WorkBench fallback={<p role="status">正在打开工作台…</p>} key={JSON.stringify([route, params.get('conversation')])} initialThreadId={params.get('conversation') || ''} focusOnEntry={focusWorkBench} drafts={conversationDrafts}
      context={deskRecord ? { id: deskId, title: titleOf(deskRecord), kind: deskKind === 'resource' ? 'resource' : state.staffingTaskIds?.includes(deskId) ? 'staffing' : 'own' } : undefined}
      backToRecord={() => open(deskId)} openLink={(link, threadId) => {
      workbenchReport.current = link.reportDraft || null;
      const target = parseWorkspaceRoute(link.route);
      if (target.route === 'work-report/workbench' && threadId) {
        updateParams({ conversation: threadId });
        target.params.set('conversation', threadId);
        if (route !== 'workbench') target.params.set('desk', route);
        navigate(workspaceRoute(target.route, target.params));
      } else navigate(link.route);
    }} openInbox={() => navigate('inbox')}
      openItem={async item => {
        if (!byId[item.id]) await refresh();
        if (sameSession() && readWorkspaceHash(location.hash).route === route) open(item.id, undefined, item.actionId);
      }} />)}

  {route === 'wence' && (state.canUseWence ? <Wence fallback={<p role="status">正在打开问策Agent…</p>} key={state.user.id} drafts={conversationDrafts} open={open} navigate={navigate} threadId={params.get('conversation')} evidenceId={params.get('evidence')}
      selectConversation={id => {
        const current = readWorkspaceHash(location.hash);
        if (sameSession() && current.route === 'wence' && current.params.get('conversation') === params.get('conversation')) updateParams({ conversation: id, evidence: null });
      }} /> : <Empty text="当前账号无法打开此页面" />)}
  {route === 'knowledge-library' && <KnowledgeLibrary fallback={<p role="status">正在打开知识库…</p>} key={state.user.id} params={params} navigate={navigate} updateParams={updateParams} open={open} drafts={conversationDrafts}
      sourceChoices={visible.filter(item => !item.knowledgeLibrary && !item.managedKnowledge && !item.archived && !item.deleted && item.data.nameZh)
        .map(item => ({ id: item.id, title: titleOf(item) }))}
      search={async id => {
        if (id && !byId[id]) await refresh();
        if (sameSession()) navigate(id ? workspaceRoute('assistant/knowledge/' + id, {
          source: 'entry', from: workspaceRoute('knowledge-library', params),
        }) : 'assistant/knowledge/');
      }} />}
  {route === 'model-settings' && (state.canConfigureModels ? <ModelSettingsPage onDirtyChange={markRecordDirty} fallback={<p role="status">正在读取模型配置…</p>} key={state.user.id} /> : <div className="empty"><b>当前账号无法打开此页面</b><button onClick={() => navigate('workbench')}><ArrowLeft size={16} aria-hidden="true" />返回我的工作台</button></div>)}
  {route === 'feedback-admin' && (state.canManageAssistantFeedback ? <AssistantFeedbackAdmin fallback={<p role="status">正在读取反馈…</p>} key={state.user.id} /> : <Empty text="当前账号无法打开此页面" />)}
  {route === 'skill-center' && (state.canUseSkills ? <SkillCenter fallback={<p role="status">正在打开 Skill 中心…</p>} key={JSON.stringify([state.user.id, params.get('source')])} sourceRecordId={params.get('source') || ''} query={params.get('q') || ''}
      search={q => updateParams({ q, page: '' })} page={Math.max(0, Number.parseInt(params.get('page'), 10) || 0)}
      changePage={nextPage => updateParams({ page: nextPage ? String(nextPage) : '' })}
      favorites={params.get('favorite') === '1'} showFavorites={active => updateParams({ favorite: active ? '1' : '', manage: '', q: '', page: '' })}
      maintenance={params.get('manage') === '1'} showMaintenance={() => updateParams({ manage: '1', favorite: '', page: '' })}
      assistant={params.get('assistant') || ''} filterAssistant={assistant => updateParams({ assistant, page: '' })}
      returnAssistant={finder?.assistant} onReturn={finder ? () => returnFromSkills() : undefined}
      onDraftDirtyChange={markRecordDirty} openRecord={open} useSkill={(skill, assistant) => {
        if (finder?.assistant === assistant) returnFromSkills(skill);
        else if (assistant === 'analysis') navigate(workspaceRoute('analysis', { skill, draft: newRequestId() }));
        else if (assistant === 'knowledge-search') navigate(workspaceRoute('assistant/knowledge/', { skill }));
      }} /> : <Empty text="当前账号无法打开此页面" />)}
  {route === 'personal-memory' && <PersonalMemory fallback={<p role="status">正在打开我的记忆…</p>} key={state.user.id} notify={setToast} startPreference={() => {
      const key = workbenchDraftKey();
      if (!conversationDrafts.read(key)) conversationDrafts.write(key, '以后汇报项目先讲风险。');
      focusWorkBench.current = true;
      navigate('workbench');
    }} />}
  {isAnalysis && <RequirementAnalysis key={JSON.stringify([state.user.id, route, params.get('draft')])} user={state.user} threadId={analysisThreadId} incoming={analysisFromDraft}
    initialSkill={state.canUseSkills ? params.get('skill') || '' : ''} initialTurn={params.get('turn')} canUseSkills={Boolean(state.canUseSkills)}
    browseSkills={() => browseSkills('analysis')} skillReturned={params.get('skillBack') === '1'} clearSkillLink={() => updateParams({ skill: '', skillBack: '' })}
    canMaintainSkills={Boolean(state.canMaintainSkills)}
    entryId={params.get('draft') || route} analysisDrafts={analysisDrafts}
    onThreadDeleted={() => {
      // 删除回执可能晚于页面切换，只在原对话内打开空白分析。
      if (readWorkspaceHash(window.location.hash).route === route) navigate('analysis');
    }}
    refreshWorkspace={() => refresh().catch(failure => setToast(failure.message, true))} openRecord={open} />}

  {versionRequirementId && !invalidRouteReturn && <ProductVersionPlanning key={versionRequirementId} requirementId={versionRequirementId} openRecord={open}
    canUseSkills={state.canUseSkills} initialConversation={params.get('conversation')} initialTurn={params.get('turn')}
    projectPlanningEntry={nextProjectPlan} navigate={navigate} onSaved={async () => { await refresh(); setToast('已保存版本范围规划'); }} />}
  {planningRequirementId && !invalidRouteReturn && <ProjectPlanning drafts={projectPlanDrafts} key={planningRequirementId} requirementId={planningRequirementId}
    canUseSkills={state.canUseSkills} initialConversation={params.get('conversation')} initialTurn={params.get('turn')}
    onSaved={() => refresh().catch(failure => setToast(failure.message))} openRecord={open} />}

  {valueRecordId && <ValueMeasurement key={valueRecordId} recordId={valueRecordId} open={open} refresh={refresh} />}
  {isWorkReport && (canFillWorkReport ? <WorkReport fallback={<p role="status">正在打开工作填报…</p>} key={JSON.stringify([route, reportDate])} accountId={state.user.id} initialDate={reportDate}
      incoming={fromWorkbench ? workbenchReport : undefined}
      preferredWorkId={workReportSource === 'task' ? workReportContextId : workReportLog && !['草稿', '已退回'].includes(status(workReportLog)) ? workReportLog.data.workFor : undefined}
      initialLogId={workReportLog?.id} backLabel={fromWorkbench ? '返回我的工作台' : workReportContextId ? '返回原记录' : '返回日报列表'}
      back={() => workReportContextId ? open(workReportContextId) : navigate(fromWorkbench ? workspaceRoute(reportReturn, { conversation: params.get('conversation') || '' }) : workReportSource === 'organization' ? 'D01/worklogs' : 'work')}
      open={open} refresh={refresh} /> : <Empty text="当前账号可查看授权范围内的日报" />)}
  {weeklyProjectId && <ProjectWeeklyReview key={weeklyProjectId} accountId={state.user.id} projectId={weeklyProjectId} open={open} refresh={refresh} back={() => open(weeklyProjectId)}
    canUseSkills={state.canUseSkills} initialDate={params.get('date') || ''} initialRunId={params.get('conversation') || ''} />}
  {isDepartmentWeekly && <DepartmentWeeklyReview open={open} fromAllocations={weeklyOrigin === 'allocations'} back={() => navigate(weeklyOrigin === 'allocations' ? 'D01/allocations' : 'D01/worklogs')} />}
  {isStaffing && <StaffingMatch key={route} initialTaskId={staffingTaskId} plan={params.toString()} open={open} refresh={refresh}
    back={() => staffingTaskId ? open(staffingTaskId) : navigate(staffingFromWork ? 'work/allocations' : 'D01/allocations')} />}
  {isResourceScheduling && <ResourceScheduling key={route} plan={params.toString()} open={open} refresh={refresh}
    initialResourceId={fromResources ? resourceSchedulingId : undefined}
    allocationId={resourceSchedulingEntry === 'allocation' ? resourceSchedulingId : undefined}
    backLabel={resourceSchedulingId ? fromResources ? '返回资源详情' : '返回预约详情' : fromResources ? '返回设备与环境' : '返回资源预约'}
    back={() => resourceSchedulingId ? open(resourceSchedulingId) : navigate(fromResources ? 'D06/resources' : 'D06/reservations')} />}

  {isProcurementPreparation && <Suspense fallback={<p role="status">正在打开采购申请…</p>}>
    <ProcurementPreparation key={route} orderId={procurementOrderId} open={open} refresh={refreshAfterWrite} drafts={procurementDrafts.current}
      back={() => procurementOrderId ? open(procurementOrderId) : navigate('D06/procurement')} />
  </Suspense>}
  {preparationCaseId && <Suspense fallback={<p role="status">正在打开申报材料…</p>}>
    <ApplicationPreparation key={preparationCaseId} caseId={preparationCaseId} open={open} refresh={refresh} />
  </Suspense>}

  {isQuotePreparation && <Suspense fallback={<p role="status">正在打开报价资料…</p>}>
    <QuotePreparation key={route} open={open} refresh={refreshAfterWrite} drafts={quoteDrafts}
      opportunityId={quotePreparationKind === 'opportunity' ? quotePreparationId : undefined}
      quoteId={quotePreparationKind === 'quote' ? quotePreparationId : undefined}
      back={() => quotePreparationId ? open(quotePreparationId) : navigate('D08/quotes')} />
  </Suspense>}
  {isIndicatorInquiry && <IndicatorInquiry fallback={<p role="status">正在打开经营问数…</p>} key={route} contextId={inquiryRecordId} backLabel={inquiryRecordId ? '返回业务详情' : inquirySource === 'home' ? '返回管理统计' : '返回目标指标'}
      back={() => inquiryRecordId ? open(inquiryRecordId) : navigate(inquirySource === 'home' ? 'home' : `D10/${inquirySource || 'objectives'}`)} />}
  {isGovernanceReview && <Suspense fallback={<p role="status">正在打开治理核对…</p>}>
    <GovernanceReview key={route}
      contextId={governanceEntry === 'record' ? governanceTarget : undefined}
      catalogKind={governanceEntry === 'ontology' ? governanceTarget : undefined}
      catalogId={governanceEntry === 'ontology' ? governanceCatalogId : undefined}
      backLabel={governanceEntry === 'record' ? '返回业务详情' : governanceEntry === 'ontology' ? '返回本体中心' : governanceEntry === 'data' ? '返回数据管理' : '返回数据治理'}
      back={() => governanceEntry === 'record' ? open(governanceTarget) : navigate(governanceEntry === 'ontology' ? `ontology/${governanceTarget}/${governanceCatalogId}` : governanceEntry === 'data' ? 'data' : workspaceRoute(`D11/${governanceEntry || 'sources'}`, params))}
      onSaved={async (id, message) => { await refreshAfterWrite(id); open(id); setToast(message); }} />
  </Suspense>}
  {route === 'home' && <><section className="home-metrics">{[['待办理事项', pending.length, '需要确认与审批', 'inbox'], ['需求档案', visible.filter(r => isA(catalog, r.type, 'Requirement')).length, '从来源追溯到验收', 'D02/requirements'], ['在管项目', visible.filter(r => isA(catalog, r.type, 'Project')).length, '计划、执行与交付', 'D04/projects'], ['产品版本', visible.filter(r => r.type === 'ProductVersion').length, '基线与质量状态', 'D03/versions']].map(([label, num, sub, dest]) => <button key={label} onClick={() => navigate(dest)}><span>{label}<ArrowUpRight size={16} /></span><strong>{num}</strong><small>{sub}</small></button>)}</section><div className="home-columns"><section className="panel"><div className="panel-title"><div><h2>最近更新</h2></div></div>{!recentlyUpdated.length && <Empty text="尚无需求、项目或产品记录" />}{recentlyUpdated.map(r => <button className="focus-row" key={r.id} onClick={() => open(r.id)}><span className="focus-icon"><FileText size={20} /></span><div><strong>{titleOf(r)}</strong><p>{catalog.classes[r.type]?.name} · {titleOf(byId[r.data.ownedBy])}</p></div><Badge>{status(r)}</Badge><ChevronRight size={17} /></button>)}<div className="journey-strip">{['需求确认', '实施任务', '验证与验收', '版本发布'].map((label, i) => <button key={label} onClick={() => navigate(['D02/requirements', 'D04/tasks', 'D05/reviews', 'D05/releases'][i])}><span>{String(i + 1).padStart(2, '0')}</span>{label}{i < 3 && <ChevronRight size={14} />}</button>)}</div></section><section className="panel"><div className="panel-title"><div><h2>待办与关注</h2></div><span className="count-label">{pending.length}</span></div>{pending.slice(0, 5).map(r => <button key={r.id} className="todo-row" onClick={() => open(r.id)}><span className="todo-dot" /><div><strong>{titleOf(r)}</strong><p>{status(r)} · {r.data.plannedEnd || '期限待安排'}</p></div><ChevronRight size={15} /></button>)}{!pending.length && <Empty text="当前没有待确认事项" />}</section></div><section className="panel domain-panel"><div className="panel-title"><div><h2>业务模块</h2></div><button className="text-button" onClick={() => navigate('ontology')}>查看本体模型<Network size={15} /></button></div><div className="domain-grid">{order.map(id => { const Icon = icons[id]; return <button key={id} onClick={() => navigate(id)}><Icon size={21} /><b>{names[id]}</b><span>{visible.filter(r => catalog.groups.find(g => g.id === id)?.members.includes(r.type)).length} 项记录</span><ChevronRight size={14} /></button>; })}</div></section></>}

  {(activeGroup || route === 'work' || route === 'recycle' || route.startsWith('work/')) && <ManagementWorkspace setPage={setPage} pageResults={pageResults} key={routeRoot} route={route} params={params} updateParams={updateParams} catalog={catalog} records={allRecords} state={state} status={status} navigate={navigate} open={open} create={create} edit={edit} remove={remove} restore={restore} notify={setToast} sameSession={sameSession} />}
  {inInbox && refreshError && <div className="error inbox-refresh" role="status">
    <span>待办未更新，当前显示上次读取的内容。{refreshError}</span>
    <button type="button" onClick={retryWorkspace} disabled={retrying}>{retrying ? '正在更新…' : '重新加载待办'}</button>
  </div>}
  {['search', 'inbox'].includes(route) && exportError?.index === workspaceHistory.current.index && <p className="error" role="alert">{exportError.message}</p>}
  {(['search', 'inbox'].includes(route)) && !record && <section className="panel list-panel"><div className="list-tabs"><button aria-pressed={!typeFilter} className={!typeFilter ? 'selected' : ''} onClick={() => setFilter('type', '')}>全部记录 <span>{counts.length}</span></button>{(inInbox ? inboxTypes : activeGroup?.members || ['Requirement', 'Project', 'ProductVersion']).slice(0, 5).map(type => <button key={type} aria-pressed={typeFilter === type} className={typeFilter === type ? 'selected' : ''} onClick={() => setFilter('type', type)}>{catalog.classes[type]?.name}</button>)}</div>
    <div className={inInbox ? 'filterbar' : 'filterbar search-filters'}><label className="search-input"><Search size={16} /><input ref={route === 'search' ? searchField : undefined} aria-label="搜索当前记录" placeholder="搜索名称、编号或业务描述" value={query} onChange={e => setFilter('q', e.target.value)} /></label><select aria-label="对象类型筛选" value={typeFilter} onChange={e => setFilter('type', e.target.value)}><option value="">全部对象类型</option>{Object.values(catalog.classes).filter(c => inInbox ? inboxTypes.includes(c.id) : !activeGroup || activeGroup.members.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select><select aria-label="状态筛选" value={statusFilter} onChange={e => setFilter('status', e.target.value)}><option value="">全部状态</option>{[...new Set(counts.map(status).filter(Boolean))].map(s => <option key={s}>{s}</option>)}</select><select aria-label="负责人筛选" value={ownerFilter} onChange={e => setFilter('owner', e.target.value)}><option value="">全部负责人</option>{visible.filter(r => r.type === 'Person').map(r => <option key={r.id} value={r.id}>{titleOf(r)}</option>)}</select>{route === 'search' && <label className="archive-filter"><input type="checkbox" checked={includeArchived} onChange={e => setFilter('archived', e.target.checked ? 'yes' : '')} />包含已归档</label>}
      {!inInbox && (typeFilter || statusFilter || ownerFilter || includeArchived) &&
        <button type="button" onClick={() => updateParams({ type: null, status: null, owner: null, archived: null, page: null })}>清除筛选</button>}
    </div>{table(matched.slice((currentPage - 1) * 20, currentPage * 20), route === 'inbox' && !pending.length ? '暂无待办事项' : undefined)}<div className="pagination"><span>共 {matched.length} 条 · 每页 20 条</span><div><button aria-label="上一页" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} /></button><span>{currentPage} / {pageCount}</span><button aria-label="下一页" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} /></button></div></div></section>}

  {record && <>{actionLoad === 'failed' && <div className="panel content-panel" role="alert">暂时无法读取办理事项。 <button type="button" onClick={() => setActionRetry(value => value + 1)}>重新读取办理事项</button></div>}{error && !modal && <p className="error" role="alert">{error}</p>}<WorkspaceTabs className="detail-tabs" label="记录详情" tabs={detailTabs.filter(id => id !== '统计分析' || showStatistics).map(id => ({ id, label: id, count: id === '关联对象' ? related.length : undefined }))} active={tab} select={setTab}>
  {tab === '业务信息' && <BusinessDetail record={record} records={visible} catalog={catalog} status={status} focusId={recordFocus}
    open={open} create={create} edit={edit} runAction={runAction} canMeasureValue={canMeasureValue} actions={actions.filter(action => action !== primaryAction)} busy={busy} user={state.user}>
    {isA(catalog, record.type, 'Requirement') && <RequirementAnalysisOrigin key={record.id} recordId={record.id} />}
  </BusinessDetail>}
  {tab === '关系追溯' && <section className="panel"><div className="panel-title"><div><h2>业务关系追溯</h2></div><button onClick={() => openModal({ kind: 'impact' })}><Network size={16} />查看多层关联</button></div><RelationGraph record={record} records={visible} edges={edges} catalog={catalog} open={open} showAll={() => {
    setTab('关联对象');
    requestAnimationFrame(() => main.current?.querySelector('.detail-tabs [aria-selected="true"]')?.focus());
  }} /></section>}
  {tab === '统计分析' && <><DomainInsights route={insightRoute} record={record} records={visible} status={status} open={open} catalog={catalog} /><section className="panel content-panel"><h2>当前记录</h2><p>直接关联 {currentLinks.length} 项业务记录。</p><button onClick={() => setTab('历史记录')}>查看办理历史</button></section></>}
  {tab === '全部字段' && <section className="panel content-panel"><h2>{catalog.classes[record.type]?.name}档案</h2><div className="property-grid">{catalog.effectiveSlots[record.type].filter(key => !['entityId', 'isSynthetic'].includes(key) && (key !== 'currentStatus' || showsWorkflowStatus(record.type))).map(key => <div key={key}><span>{catalog.attributes[key]?.name || catalog.relations[key]?.name || key}{catalog.schema.$defs[record.type].required?.includes(key) && ' *'}</span><div>{valueView(key, record.data[key])}</div></div>)}</div></section>}
  {tab === '关联对象' && <section className="panel"><div className="panel-title"><div><h2>直接关联</h2></div></div><div className="relationship-list">{related.map((e, i) => <div key={i}><span>{recordLink(e.source)}</span><span className="relation-label">{e.label}<ArrowRight size={16} /></span><span>{recordLink(e.target)}</span></div>)}</div>{!related.length && <Empty text="尚无关联对象" />}</section>}
  {tab === '证据附件' && <section className="panel content-panel"><RecordAttachments key={record.id} record={record} />
    {state.user.role !== 'viewer' && !record.knowledgeLibrary && !record.archived && <div className="button-row">
      <button type="button" onClick={() => navigate(workspaceRoute('knowledge-library', { source: record.id }))}>从此记录起草知识</button>
    </div>}
    <h3>关联证据</h3>{['sourcedFrom', 'supportedBy', 'produces'].filter(key => record.data[key]).map(key => <div className="evidence-group" key={key}><b>{catalog.relations[key]?.name}</b>{valueView(key, record.data[key])}</div>)}</section>}
  {tab === '历史记录' && <section className="panel content-panel"><h2>历史与追溯</h2><RecordAuditHistory key={record.id} recordId={record.id} workflows={state.workflowCatalog} />{records.filter(r => r.id !== record.id && (record.data.revisionOfRequirement && r.data.revisionOfRequirement === record.data.revisionOfRequirement || r.data.revisionOfRequirement === record.id)).map(r => <button className="focus-row" key={r.id} onClick={() => open(r.id)}><FileText size={20} /><div><b>{titleOf(r)}</b><p>{r.id}</p></div><Badge>{status(r)}</Badge></button>)}</section>}
  {tab === '办理操作' && <section className="panel content-panel"><h2>可办理操作</h2><div className="operation-grid">{actions.map(a => {
    const opensAssistant = canMeasureValue && ['value.calculate', 'value.confirm'].includes(a.id);
    return <div key={a.id}><ShieldCheck size={21} /><h3>{a.label}</h3>{a.enabled === false ? <small>{a.reason}</small> : a.description && a.description !== a.label && <p>{a.description}</p>}
      <button {...assistantPurposeProps(opensAssistant ? 'value.measure' : undefined)} className="primary" disabled={busy || a.enabled === false} onClick={() => runAction(a)}>
        {opensAssistant && <Sparkles size={15} aria-hidden="true" />}开始办理{!opensAssistant && <ArrowRight size={15} aria-hidden="true" />}
      </button></div>;
  })}</div>{actionLoad === 'loading' && <p role="status">正在读取办理事项…</p>}{actionLoad === 'loaded' && !actions.length && <Empty text="暂无可办理事项" />}{record.canEdit && !record.frozen && <div className="archive-area"><div><b>归档当前对象</b><p>归档后从业务列表移除。</p></div><button className="danger-button" onClick={() => openModal({ kind: 'archive', record })}>归档对象</button></div>}</section>}
  </WorkspaceTabs></>}
  {route.split('/')[0] === 'assistant' && <Suspense fallback={<p role="status" className="panel content-panel">正在打开研发工作助手…</p>}><AssistantWorkspace key={JSON.stringify([route, params.get('conversation')])} catalog={catalog} records={visible} user={state.user} contextId={assistantContextId} focusedCapability={focusedCapability}
    canUseSkills={state.canUseSkills} initialConversation={params.get('conversation')} initialTurn={params.get('turn')}
    initialSkill={params.get('skill') || ''} clearSkillLink={() => updateParams({ skill: '' })}
    startAnalysis={description => { analysisFromDraft.current = description; navigate('analysis?draft=' + newRequestId()); }}
    knowledgeSourceOnly={focusedCapability === 'knowledge.search' && Boolean(assistantContextId) && params.get('source') === 'entry'}
    comparisonType={focusedCapability === 'contract.quote-diff' && !assistantContextId ? (parseWorkspaceRoute(assistantReturn).route === 'D08/quotes' ? 'Quote' : 'Contract') : undefined}
    testDesignRevisionIds={state.testDesignRevisionIds} inspectionRectificationFindingIds={state.inspectionRectificationFindingIds} costCheckContextIds={state.costCheckContextIds}
    addDeliveryReceipt={focusedCapability === 'delivery.check' && state.createTypes.includes('Document')
      ? () => openModal({ kind: 'edit', initialType: 'Document', initialData: { aboutEntity: [assistantContextId] }, lockType: true }) : undefined}
    open={open} refresh={refresh} notify={setToast} /></Suspense>}
  {['ontology', 'accounts', 'data', 'audit'].includes(routeRoot) && <PlatformPages fallback={<p role="status" className="panel content-panel">正在打开页面…</p>} route={route} catalog={catalog} state={state} params={params} updateParams={updateParams} records={route === 'audit' ? records : visible} navigate={navigate} open={open} create={create} refresh={refresh} notify={setToast} sameSession={sameSession} status={status} resetPassword={account => openModal({ kind: 'password', account })} />}
  {route.split('/')[0] === 'feedback-analysis' && !feedbackSource && <section className="panel content-panel">
    <h2>暂时无法打开反馈</h2>
    <p>反馈可能已移除，或不在当前账号的访问范围内。</p>
    <button type="button" onClick={() => navigate('D02/feedback')}>返回客户反馈</button>
  </section>}
  {recordLookup && (unavailableRecord?.lookup !== recordLookup || unavailableRecord.attempt !== recordRetry) && <p role="status" className="panel content-panel">正在打开记录…</p>}
  {!record && (!recordLookup || unavailableRecord?.lookup === recordLookup && unavailableRecord.attempt === recordRetry) && (route.startsWith('record/') || invalidRouteReturn || !activeGroup && !workspaceSections.has(routeRoot)) && <section className="panel content-panel">
    <h2>{route.startsWith('record/') ? '暂时无法打开此记录' : '找不到这个页面'}</h2>
    {recordLookup && unavailableRecord?.transient
      ? <><p role="alert">暂时无法读取这条记录，请检查网络后重试。</p><button type="button" onClick={() => setRecordRetry(value => value + 1)}>重新读取记录</button></>
      : <p>{route.startsWith('record/') ? '记录可能已移除，或不在当前账号的访问范围内。' : '请从业务列表重新打开，或核对链接地址。'}</p>}
    <button type="button" onClick={() => navigate(invalidRouteReturn?.[0] || 'D02')}>{invalidRouteReturn?.[1] || '返回需求池'}</button>
  </section>}
  </>}
  </WorkspaceErrorBoundary>
  {syncError && <div className="panel content-panel" role="status">{syncError} <button type="button" onClick={() => refreshAfterWrite(recordId)}>重新读取</button></div>}
  <footer className="workspace-footer"><span><i className={`online-dot${connected === false ? ' offline' : ''}`} />{connected === false ? '等待重新连接' : syncError ? '等待重新读取' : '已连接'}{route !== 'personal-memory' && ' · ' + records.length + ' 项可见记录'}</span><span>华苏科技 · 研发中心管理平台</span></footer></main></div>
  {modal?.kind === 'password' && <Modal title={modal.account ? '重置密码' : '修改密码'} restoreOpener={!modal.account} busy={busy} close={() => setModal(null)}>
    <PasswordForm account={modal.account} username={state.user.id} busy={busy} error={error} clearError={() => setError('')} cancel={() => setModal(null)} save={async data => {
      const result = await perform(() => api(modal.account ? '/accounts/password' : '/account/password', data));
      if (result && !modal.account && !session.current.username) {
        setPasswordNotice(result.message);
        setNavOpen(false);
        setToast('');
      }
    }} />
  </Modal>}
  {draftTitle && !modal && confirmDiscard && <Modal title={draftTitle} close={continueForm}><p>{route === 'model-settings' ? '模型配置还有未保存的修改。' : '这份草稿还有未保存的修改。'}</p><div className="button-row"><button type="button" autoFocus onClick={continueForm}>继续编辑</button><button type="button" onClick={discardForm}>放弃修改</button></div></Modal>}
  {modal && modal.kind !== 'password' && <Modal title={modal.kind === 'edit' ? modal.record ? `编辑${businessName(modal.record.type)}` : `${modal.initialType === 'WorkLog' ? '填写' : '新建'}${businessName(modal.initialType)}` : modal.kind === 'action' ? modal.action.label : modal.kind === 'impact' ? '多层关联' : modal.kind === 'delete' ? '删除记录' : modal.kind === 'restore' ? '恢复记录' : '确认归档'} close={closeRecordModal} restoreOpener busy={busy} wide={['edit', 'impact'].includes(modal.kind)} onFocusCapture={event => { if (event.target.matches('form input, form select, form textarea')) lastFormField.current = event.target; }}>{confirmDiscard && <section className="form-intro" aria-label="离开已填写的表单"><p>这份表单还有未保存的填写。</p><div className="button-row"><button type="button" autoFocus onClick={continueForm}>继续填写</button><button type="button" onClick={discardForm}>放弃修改</button></div></section>}{error && <div className="error" role="alert">{error}{existingRecordId && <button type="button" className="text-button" onClick={() => { setModal(null); open(existingRecordId); }}>打开已提交的记录</button>}</div>}{modal.kind === 'edit' && <RecordForm catalog={catalog} records={records} record={modal.record} initialType={modal.initialType} initialData={modal.initialData} lockType workDatabase={state.workDatabase} latest={modal.latest} onResolve={() => setError('')} save={saveRecord} busy={busy} cancel={closeRecordModal} draft={modal.draft} onDirtyChange={trackForm} />}{modal.kind === 'action' && <ActionForm action={modal.action} catalog={catalog} record={modal.record} records={records} initialInput={modal.initialInput} draft={modal.draft} onDirtyChange={trackForm} busy={busy} save={(input, requestId) => executeAction(modal.record, modal.action, input, requestId)} />}{modal.kind === 'impact' && <><p className="form-intro">{titleOf(record)}的三层以内关联</p><div className="table-wrap"><table><thead><tr><th>关联对象</th><th>关系路径</th><th>距离</th></tr></thead><tbody>{impactOf(record.id, edges).map(item => <tr key={item.id}><td>{recordLink(item.id)}</td><td>{item.path.join(' / ')}</td><td>{item.depth} 层</td></tr>)}</tbody></table></div></>}{['delete', 'restore'].includes(modal.kind) && <><p>{modal.kind === 'delete' ? '将以下记录移入回收站。' : '将以下记录恢复到原业务列表。'}</p><p className="delete-record-name"><b>{titleOf(modal.record)}</b> · {businessName(modal.record.type)}</p><div className="form-footer"><button onClick={() => setModal(null)} disabled={busy}>取消</button><button className={modal.kind === 'delete' ? 'danger-button' : 'primary'} disabled={busy} onClick={() => perform(async () => { const result = modal.kind === 'delete' ? await api(`/records/${encodeURIComponent(modal.record.id)}`, { version: modal.record.version }, 'DELETE') : await api(`/records/${encodeURIComponent(modal.record.id)}/restore`, { version: modal.record.version }); if (record?.id === modal.record.id) navigate(homeRouteFor(modal.record.type, catalog)); return result; }, modal.kind === 'restore' ? () => open(modal.record.id) : undefined)}>{busy ? '正在处理…' : modal.kind === 'delete' ? '确认删除' : '确认恢复'}</button></div></>}{modal.kind === 'archive' && <><p>将归档“<b>{titleOf(modal.record)}</b>”（{modal.record.id}）。</p><div className="form-footer"><button type="button" onClick={closeRecordModal} disabled={busy}>取消</button><button type="button" className="danger-button" disabled={busy} onClick={archiveRecord}>{busy ? '正在归档…' : '确认归档'}</button></div></>}</Modal>}
  {toast && <div className="toast" role="status">{toast.failed ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}{toast.message}<button aria-label="关闭提示" onClick={() => setToast('')}><X size={15} /></button></div>}</div></ConversationDraftContext.Provider></AssistantReplyFeedbackScope>;
}
function RecordAuditHistory({ recordId, workflows }) {
  const [cursor, setCursor] = useState({});
  const [historyPage, setHistoryPage] = useState(null);
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const search = new URLSearchParams({ record: recordId, ...cursor });
    api('/audit?' + search).then(result => { if (active) setHistoryPage(result); })
      .catch(err => { if (active) setFailure(err.message); });
    return () => { active = false; };
  }, [recordId, cursor, retry]);
  const navigate = value => { setFailure(''); setHistoryPage(null); setCursor(value); };
  if (failure) return <div role="alert"><p>{failure}</p><button type="button" onClick={() => { setFailure(''); setRetry(n => n + 1); }}>重新读取历史记录</button></div>;
  if (!historyPage) return <p role="status">正在读取历史记录…</p>;
  const { items, next, previous } = historyPage;
  if (!items.length) return <Empty text="尚无办理记录" />;
  const labelOf = item => auditActionName(item, workflows);
  return <>
    <div className="audit-list">{items.map((item, i) => <div key={item.id || i}><span className="audit-dot" /><div><b>{labelOf(item)}</b><p>{item.message || item.detail || item.description || item.data?.description || item.recordId || item.targetId}</p><small>{item.actorName || item.actor?.name || item.userName || (typeof item.actor === 'string' ? roles[item.actor] || item.actor : '系统')} · {dateText(item.createdAt || item.at || item.timestamp)}</small></div><Badge>{item.result || item.status || '已记录'}</Badge></div>)}</div>
    <div className="pagination"><span>本页 {items.length} 条记录</span><div><button type="button" aria-label="上一页" disabled={!previous} onClick={() => navigate({ after: previous })}><ChevronLeft size={16} /></button><button type="button" aria-label="下一页" disabled={!next} onClick={() => navigate({ before: next })}><ChevronRight size={16} /></button></div></div>
  </>;
}
