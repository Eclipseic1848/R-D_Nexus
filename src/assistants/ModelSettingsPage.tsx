import { useEffect, useState } from 'react';
import { CircleCheck, KeyRound } from 'lucide-react';
import { api, getApi } from '../api/api.js';
import { modelChoices, type ModelSelection, type ModelSettings, type Provider } from '../../shared/assistants/model-settings.ts';
import './model-settings.css';

const names = { deepseek: 'DeepSeek', qwen: 'Qwen' };
const keys = { deepseek: 'DEEPSEEK_API_KEY', qwen: 'DASHSCOPE_API_KEY' };
const path = '/model-settings';

export default function ModelSettingsPage() {
  const [current, setCurrent] = useState<ModelSettings>();
  const [draft, setDraft] = useState<ModelSelection>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);

  function show(settings: ModelSettings) {
    setCurrent(settings);
    const { active, deepseek, qwen, workspace, revision } = settings;
    setDraft({ active, deepseek, qwen, workspace, revision });
  }
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    setNotice('');
    getApi(path, controller.signal).then(settings => {
      if (!controller.signal.aborted) show(settings);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [reload]);

  async function save() {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const saved: ModelSettings = await api(path, draft, 'PUT');
      show(saved);
      setNotice('配置已保存，下一条消息将使用 ' + saved[saved.active] + '。');
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const changed = current && draft && (Object.keys(draft) as (keyof ModelSelection)[]).some(key => draft[key] !== current[key]);
  return <section aria-label="助手模型配置" className="panel content-panel model-settings" data-tour-page={current ? 'model-settings' : undefined}>
    {current && draft && <form onSubmit={event => { event.preventDefault(); void save(); }} onChange={() => setNotice('')}>
      <div className="model-current">
        <h2>当前模型 <strong>{names[current.active]} · {current[current.active]}</strong></h2>
        <p>所有助手共用此配置。保存后从下一条消息开始生效，正在生成的答复会继续完成。</p>
      </div>
      <fieldset className="model-options" disabled={busy}>
        <legend>默认服务</legend>
        {(['deepseek', 'qwen'] as Provider[]).map(id => {
          const ready = current.configured[id];
          return <div className="model-option" key={id} data-selected={draft.active === id}>
            <label className="model-choice">
              <input type="radio" name="provider" checked={draft.active === id} disabled={!ready}
                onChange={() => setDraft({ ...draft, active: id })} />
              {names[id]}
            </label>
            <span className="model-key" data-ready={ready}>
              {ready ? <CircleCheck size={16} aria-hidden /> : <KeyRound size={16} aria-hidden />}
              {ready ? '密钥已配置' : '未配置密钥'}
            </span>
            <label>模型型号
              <select aria-label={names[id] + ' 型号'} value={draft[id]} onChange={e => setDraft({ ...draft, [id]: e.target.value })}>
                {modelChoices[id].map(model => <option key={model}>{model}</option>)}
              </select>
            </label>
            {id === 'qwen' && <label>百炼业务空间 ID（北京）
              <input value={draft.workspace} maxLength={63} autoComplete="off" placeholder="留空使用北京通用接入点"
                onChange={e => setDraft({ ...draft, workspace: e.target.value.trim() })} />
            </label>}
            {!ready && <p>启用前请在服务器配置 <code>{keys[id]}</code> 并重启服务。</p>}
          </div>;
        })}
      </fieldset>
      <div className="model-actions">
        <button className="primary" type="submit" disabled={busy || !changed || !current.configured[draft.active]}>保存配置</button>
        {changed && <button type="button" disabled={busy} onClick={() => { show(current); setError(''); }}>撤销更改</button>}
        {changed && <span>保存后使用 {draft[draft.active]}</span>}
      </div>
    </form>}
    {busy && <p role="status">{current ? '正在保存或读取配置…' : '正在读取模型配置…'}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <div role="alert" className="error">{error} <button type="button" onClick={() => setReload(n => n + 1)}>重新读取</button></div>}
  </section>;
}
