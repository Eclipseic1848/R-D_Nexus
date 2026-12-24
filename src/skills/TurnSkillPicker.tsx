import { ComposerAdd } from '../assistants/ComposerAdd.tsx';
import { lazy, Suspense, useEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { api } from '../api/api.js';
import './turn-skill-picker.css';

const SkillCenter = lazy(() => import('./SkillCenter.js'));

type SkillOption = { id: number; namespace: string; slug: string; displayName: string; version: string; lifecycle?: unknown };
type Options = { skills: SkillOption[]; issue?: string };
type Selection = { assistant: string; key: string; skill?: SkillOption; issue?: string; retryable?: boolean };

export function LoadedSkills({ skills }: { skills?: { id: string; name: string; version: string }[] }) {
  return skills?.length ? <ul className="assistant-skill-loads" aria-label="本轮采用的办理方法">
    {skills.map(item => <li key={item.id}>{item.name} · {item.version}</li>)}
  </ul> : null;
}

export function useSkillReceiptFocus(initialTurn: string | undefined, messages: { id: string }[] | undefined) {
  const opened = useRef('');
  useEffect(() => {
    if (!initialTurn || initialTurn === opened.current || !messages?.some(message => message.id === initialTurn)) return;
    const receipt = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(initialTurn)}"]`);
    if (!receipt) return;
    opened.current = initialTurn;
    receipt.scrollIntoView({ block: 'nearest' });
    receipt.focus({ preventScroll: true });
  }, [initialTurn, messages]);
}

export function useTurnSkill(assistant: string, choice: string, enabled: boolean) {
  const [result, setCatalog] = useState<Options & { assistant: string }>();
  const [selection, setSelection] = useState<Selection>();
  const [attempt, setAttempt] = useState(0);
  const mode = choice === 'none' ? 'none' : choice ? 'manual' : 'auto';
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    function report(issue: string, status?: number) {
      if (active) setCatalog(previous => ({ assistant, issue,
        skills: previous?.assistant === assistant && status !== 401 && status !== 403 ? previous.skills : [] }));
    }
    // 同一轮渲染中已被替换的助手无需再发目录请求。
    queueMicrotask(() => {
      if (!active) return;
      api('/skill-center?' + new URLSearchParams({ favorite: '1', assistant, view: 'picker' })).then((value: Options) => {
        if (value.issue) report(value.issue);
        else if (active) setCatalog({ assistant, skills: value.skills });
      }).catch((error: Error & { status?: number }) => report(error.message, error.status));
    });
    return () => { active = false; };
  }, [assistant, enabled, attempt]);

  useEffect(() => {
    if (!enabled || mode !== 'manual') return;
    let active = true;
    api('/skill-center/selection?' + new URLSearchParams({ skill: choice, assistant })).then((result: { skill: SkillOption }) => {
      if (active) setSelection({ assistant, key: choice, skill: result.skill });
    }).catch((error: Error & { status?: number }) => {
      const retryable = ![400, 401, 403, 404].includes(error.status || 0);
      if (active) setSelection(previous => ({ assistant, key: choice, issue: error.message, retryable,
        skill: retryable && previous?.assistant === assistant && previous.key === choice ? previous.skill : undefined }));
    });
    return () => { active = false; };
  }, [assistant, choice, enabled, mode, attempt]);

  const catalog = enabled && result?.assistant === assistant ? result : undefined;
  const chosen = enabled && selection?.assistant === assistant && selection.key === choice ? selection : undefined;
  const options = (catalog?.skills || []).filter(item => !item.lifecycle).map(item => ({
    value: [item.id, item.namespace, item.slug].join('/'), name: item.displayName || item.slug, version: item.version, code: item.slug,
  }));
  if (chosen?.skill && !options.some(item => item.value === choice)) {
    const { displayName, version, slug } = chosen.skill;
    options.unshift({ value: choice, name: displayName || slug, version, code: slug });
  }
  return {
    mode, options, issue: chosen?.issue || catalog?.issue, retryable: chosen?.retryable || Boolean(catalog?.issue),
    unavailable: mode === 'manual' && (!chosen?.skill || Boolean(chosen.issue)),
    refresh: () => { setSelection(undefined); setAttempt(value => value + 1); },
  };
}

function SkillFinder({ assistant, finish }: { assistant: string; finish: (value?: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState(assistant);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [favorites, setFavorites] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="dialog wide-dialog turn-skill-finder" aria-label="找适用技能" onSubmit={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); finish(); }}>
    <div className="dialog-content"><Suspense fallback={<p role="status">正在读取办理方法…</p>}>
      <SkillCenter assistant={scope} filterAssistant={value => { setScope(value); setPage(0); }}
        returnAssistant={assistant} onReturn={() => finish()} useSkill={(value, target) => { if (target === assistant) finish(value); }}
        query={query} search={value => { setQuery(value); setPage(0); }}
        page={page} changePage={setPage} favorites={favorites} showFavorites={active => { setFavorites(active); setPage(0); }}
        sourceRecordId="" maintenance={false} showMaintenance={() => {}} onDraftDirtyChange={() => {}} />
    </Suspense></div>
  </dialog>, document.body);
}

export function useConversationSkills(assistant: string, enabled: boolean) {
  const [choice, setChoice] = useState('');
  const [finding, setFinding] = useState(false);
  const browse = useRef<HTMLButtonElement>(null);
  const skills = useTurnSkill(assistant, choice, enabled);
  const finish = (value?: string) => {
    setFinding(false);
    if (value) setChoice(value);
    skills.refresh();
    requestAnimationFrame(() => browse.current?.focus());
  };
  return {
    choice, setChoice, reset: () => setChoice(''), blocked: enabled && skills.unavailable, refresh: skills.refresh,
    payload: enabled ? { skillMode: skills.mode, skill: skills.mode === 'manual' ? choice : '' } : {},
    controls: (disabled: boolean) => enabled && <>
      <TurnSkillPicker addMenu choice={choice} setChoice={setChoice} skills={skills} disabled={disabled} browse={() => setFinding(true)} browseRef={browse} />
      {finding && <SkillFinder assistant={assistant} finish={finish} />}
    </>,
  };
}

export function TurnSkillPicker({ addMenu, choice, setChoice, skills, disabled, browse, browseRef }: {
  addMenu?: boolean;
  choice: string;
  setChoice: (value: string) => void;
  skills: ReturnType<typeof useTurnSkill>;
  disabled: boolean;
  browse: () => void;
  browseRef?: Ref<HTMLButtonElement>;
}) {
  return <div className="turn-skill-picker">
    <div className="turn-skill-controls">
      {addMenu && <ComposerAdd {...{ choice, disabled, browse, setChoice }} />}
      <label data-tour="analysis-skill">办理方法
        <select value={choice} disabled={disabled} onChange={event => setChoice(event.target.value)}>
          <option value="">自动选用</option>
          <option value="none">本轮不用技能</option>
          {skills.mode === 'manual' && !skills.options.some(item => item.value === choice) &&
            <option value={choice} disabled>{skills.issue ? '请选择可用的办理方法' : '正在核对所选方法…'}</option>}
          {skills.options.map(item => <option key={item.value} value={item.value}>{item.name} · {item.version}
            {skills.options.some(other => other.value !== item.value && other.name === item.name) && ' · ' + item.code}
          </option>)}
        </select>
      </label>
      <button type="button" className="text-button" ref={browseRef} data-tour="analysis-skill-find" disabled={disabled} onClick={browse}>
        <Search size={15} aria-hidden="true" />找适用技能
      </button>
    </div>
    {skills.issue && <div role="alert" className="turn-skill-error">{skills.issue}
      {skills.retryable && <button type="button" className="text-button" onClick={skills.refresh}>重新读取办理方法</button>}
    </div>}
  </div>;
}
