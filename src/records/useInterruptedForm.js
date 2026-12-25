import { useCallback, useEffect, useRef } from 'react';

const lifetime = 30 * 60 * 1000;

function scope({ user, catalogVersion, workDatabase }) {
  return JSON.stringify([user.id, user.personId, user.role, user.managementOrgId, catalogVersion, workDatabase]);
}

// 只在当前标签页重新登录期间保留业务表单。密码、账号配置和旧会话回调都不进入草稿。
export function useInterruptedForm({ state, modal, setModal, byId, loadedActions, actionLoad, markDirty }) {
  const editing = useRef(null);
  const pending = useRef(null);
  const timer = useRef(null);
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    pending.current = null;
  }, []);
  useEffect(() => clear, [clear]);

  const trackForm = useCallback((dirty, draft) => {
    markDirty(dirty);
    editing.current = null;
    if (!dirty || modal.onCreated) return;
    const { kind, initialType, initialData, requestId, initialInput, action } = modal;
    const base = draft.base ?? modal.record;
    editing.current = {
      scope: scope(state), hash: location.hash, id: base?.id, version: base?.version,
      actionId: action?.id, form: { kind, initialType, initialData, requestId, initialInput, draft },
    };
  }, [markDirty, modal, state]);

  const interrupt = useCallback(() => {
    if (!editing.current) return;
    clear();
    pending.current = { ...editing.current, expires: Date.now() + lifetime };
    timer.current = setTimeout(clear, lifetime);
    editing.current = null;
  }, [clear]);

  useEffect(() => {
    const saved = pending.current;
    if (!state || !saved) return;
    if (modal || saved.expires <= Date.now() || saved.scope !== scope(state) || saved.hash !== location.hash) return clear();
    const { id, version, actionId, form } = saved;
    const record = byId[id];
    if (id && (!record || record.archived || record.version !== version)) return clear();
    let action;
    if (form.kind === 'action') {
      // 办理权限由重新登录后的记录接口返回，不沿用中断前的按钮状态。
      if (actionLoad === 'loading') return;
      if (loadedActions?.id !== id || loadedActions.version !== version) return clear();
      action = loadedActions.items.find(item => item.id === actionId && item.enabled !== false);
      if (!action) return clear();
    } else if (id ? !record.canEdit || record.frozen : !state.createTypes?.includes(form.initialType)) {
      return clear();
    }
    clear();
    setModal({ ...form, record: form.draft.base ?? record, action });
  }, [state, byId, loadedActions, actionLoad, modal, setModal, clear]);

  return { trackForm, interrupt };
}
