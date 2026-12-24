import { useLayoutEffect, useRef, useState } from 'react';
import { Activity, BookOpen, Boxes, BriefcaseBusiness, CalendarDays, ChevronDown, ChevronRight, ClipboardCheck, Clock3, Database, History, KeyRound, Layers, LayoutGrid, LogOut, MessageSquare, Network, PanelLeftClose, PanelLeftOpen, Settings2, SlidersHorizontal, Sparkles, Trash2, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import './sidebar-navigation.css';

const sections = [
  { id: 'delivery', name: '研发交付', icon: Layers, pages: ['D02', 'D04', 'D03', 'D05', 'D07'] },
  { id: 'resources', name: '组织与资源', icon: Users, pages: ['D01', 'D06'] },
  { id: 'business', name: '经营管理', icon: BriefcaseBusiness, pages: ['D08', 'D09', 'D10'] },
  { id: 'platform', name: '平台能力', icon: Boxes, pages: ['wence', 'knowledge-library', 'skill-center', 'home', 'ontology'] },
  { id: 'governance', name: '数据与治理', icon: Settings2, pages: ['D11', 'data', 'audit', 'recycle', 'accounts', 'model-settings', 'feedback-admin'] },
];

const pages: Record<string, [string, LucideIcon]> = {
  annual: ['年度业务', CalendarDays], workbench: ['我的工作台', Sparkles], inbox: ['我的待办', ClipboardCheck], work: ['工作填报', Clock3],
  wence: ['问策Agent', Sparkles], 'knowledge-library': ['知识库', BookOpen], 'skill-center': ['Skill 中心', LayoutGrid], home: ['管理统计', Activity], ontology: ['本体中心', Network],
  data: ['数据管理', Database], audit: ['操作审计', History], recycle: ['回收站', Trash2], accounts: ['账户管理', Users],
  'model-settings': ['模型配置', SlidersHorizontal], 'feedback-admin': ['反馈管理', MessageSquare], 'personal-memory': ['我的记忆', BookOpen],
};

export function SidebarToggle({ userId }: { userId: string }) {
  const key = 'rd-nexus:compact-navigation:' + userId;
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(key) === '1'; }
    catch { return false; }
  });
  const label = compact ? '展开主导航' : '收起主导航';
  const Icon = compact ? PanelLeftOpen : PanelLeftClose;
  return <button type="button" className="icon-button sidebar-toggle" aria-controls="navigation-drawer"
    aria-expanded={!compact} aria-label={label} title={label} onClick={() => {
      setCompact(!compact);
      try {
        if (compact) localStorage.removeItem(key);
        else localStorage.setItem(key, '1');
      } catch { /* 浏览器禁止保存时仍可在本页收展 */ }
    }}>
    <Icon size={19} aria-hidden="true" />
  </button>;
}

type Props = {
  route: string;
  activeDomain: string;
  domainNames: Record<string, string>;
  domainIcons: Record<string, LucideIcon>;
  state: { user: { name: string; role: string }; canUseAnnual?: boolean; canUseWence: boolean; canUseSkills?: boolean; canConfigureModels?: boolean; canManageAssistantFeedback: boolean };
  position: string;
  pendingCount: number;
  navigate: (id: string) => void;
  openPassword: () => void;
  logout: () => void;
  logoutState: string;
};

export function SidebarNavigation({ route, activeDomain, domainNames, domainIcons, state, position,
  pendingCount, navigate, openPassword, logout, logoutState }: Props) {
  const canOpen = (id: string) => (id !== 'wence' || state.canUseWence)
    && (id !== 'skill-center' || state.canUseSkills === true)
    && (id !== 'accounts' || state.user.role === 'admin')
    && (id !== 'model-settings' || state.canConfigureModels === true)
    && (id !== 'feedback-admin' || state.canManageAssistantFeedback);
  const currentGroup = canOpen(activeDomain) ? sections.find(section => section.pages.includes(activeDomain))?.id : undefined;
  const [openGroup, setOpenGroup] = useState(currentGroup);
  const [accountOpen, setAccountOpen] = useState(activeDomain === 'personal-memory');
  const accountButton = useRef<HTMLButtonElement>(null);
  const groupList = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    setOpenGroup(currentGroup);
    setAccountOpen(activeDomain === 'personal-memory');
  }, [route, activeDomain, currentGroup]);

  useLayoutEffect(() => {
    if (openGroup && openGroup === currentGroup) {
      const active = groupList.current?.querySelector<HTMLElement>('[aria-current="page"]');
      if (active && getComputedStyle(active).visibility === 'visible') active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [route, currentGroup, openGroup, activeDomain]);

  useLayoutEffect(() => {
    if (!accountOpen) return;
    const account = accountButton.current?.parentElement;
    const revealAccount = () => {
      if (account?.contains(document.activeElement)) document.activeElement?.scrollIntoView({ block: 'nearest' });
    };
    revealAccount();
    window.addEventListener('resize', revealAccount);
    return () => window.removeEventListener('resize', revealAccount);
  }, [accountOpen]);

  function pageButton(id: string) {
    const [name, Icon] = pages[id] ?? [domainNames[id], domainIcons[id]];
    const selected = activeDomain === id;
    const purpose = id === 'workbench' || id === 'wence' ? assistantPurposeProps(id) : {};
    return <button key={id} type="button" className="sidebar-link" aria-current={selected ? 'page' : undefined}
      {...purpose} onClick={() => navigate(id)}>
      <Icon size={20} aria-hidden="true" /><span className="sidebar-label">{name}</span>
      {id === 'inbox' && <span className="nav-count">{pendingCount}</span>}
    </button>;
  }

  return <nav aria-label="主导航" className="sidebar-navigation">
    <div className="sidebar-shortcuts" data-tour="sidebar-shortcuts">
      {['workbench', 'inbox', 'work', ...(state.canUseAnnual ? ['annual'] : [])].map(pageButton)}
    </div>
    <div className="sidebar-scroll-area">
    <div className="sidebar-groups" ref={groupList}>
      {sections.map(({ id, name, icon: Icon, pages: children }) => {
        const expanded = openGroup === id;
        const Arrow = expanded ? ChevronDown : ChevronRight;
        return <div key={id}>
          <button type="button" className="sidebar-group-toggle" aria-expanded={expanded} aria-controls={'sidebar-' + id}
            data-tour={id === 'delivery' ? 'sidebar-delivery' : undefined}
            onClick={() => { setAccountOpen(false); setOpenGroup(expanded ? undefined : id); }}>
            <Icon size={20} aria-hidden="true" /><span className="sidebar-label">{name}</span><Arrow className="sidebar-chevron" size={16} aria-hidden="true" />
          </button>
          <div id={'sidebar-' + id} className="sidebar-children" hidden={!expanded}>
            {children.filter(canOpen).map(pageButton)}
          </div>
        </div>;
      })}
    </div>
    <div className="sidebar-account" onKeyDown={event => {
      if (event.key === 'Escape' && accountOpen) {
        event.preventDefault(); event.stopPropagation();
        setAccountOpen(false); accountButton.current?.focus();
      }
    }}>
      <button type="button" ref={accountButton} className="sidebar-account-toggle" data-tour="sidebar-account"
        aria-label="我的账户" aria-describedby="sidebar-account-identity" aria-expanded={accountOpen} aria-controls="sidebar-account-actions"
        onClick={() => setAccountOpen(!accountOpen)}>
        <span className="avatar" aria-hidden="true">{state.user.name?.slice(0, 1)}</span>
        <span className="sidebar-account-label sidebar-label"><strong>我的账户</strong><small id="sidebar-account-identity" title={state.user.name + ' · ' + position}>{state.user.name} · {position}</small></span>
        <ChevronDown className="sidebar-chevron" size={16} aria-hidden="true" />
      </button>
      <div id="sidebar-account-actions" className="sidebar-account-actions" hidden={!accountOpen}>
        {pageButton('personal-memory')}
        <button type="button" className="sidebar-link" onClick={openPassword}><KeyRound size={17} aria-hidden="true" /><span className="sidebar-label">修改密码</span></button>
        <button type="button" className="sidebar-link" disabled={logoutState === 'pending'} onClick={logout}><LogOut size={17} aria-hidden="true" /><span className="sidebar-label">退出登录</span></button>
      </div>
    </div>
    {['active', 'unknown'].includes(logoutState) && <p role="alert" className="logout-error">{logoutState === 'active' ? '当前仍已登录。请重试退出。' : '暂时无法确认退出结果。连接恢复后请重试。'}</p>}
    </div>
  </nav>;
}
