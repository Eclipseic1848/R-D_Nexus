import { useEffect, useLayoutEffect, useState } from 'react';
import { CircleCheck, Eye, EyeOff, KeyRound, PlugZap } from 'lucide-react';
import { api, getApi } from '../api/api.js';
import { modelChoices, testScope, type ModelSelection, type ModelSettings, type ModelTest, type Provider } from '../../shared/assistants/model-settings.ts';
import './model-settings.css';

const names = { deepseek: 'DeepSeek', qwen: 'Qwen' };
const providers = Object.keys(names) as Provider[];
const path = '/model-settings';
type Result = { receipt?: string; error?: string };

// 现有内网站点通过 HTTP 提供页面，新密钥先用服务进程的临时公钥封装。
async function sealKey(test: ModelTest, key: string) {
  const [{ default: nacl }, { publicKey }] = await Promise.all([import('tweetnacl'), getApi(path + '/transfer')]);
  const recipient = Uint8Array.from(atob(publicKey), c => c.charCodeAt(0));
  const pair = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const message = new TextEncoder().encode(JSON.stringify([testScope(test), key]));
  const box = nacl.box(message, nonce, recipient, pair.secretKey);
  return btoa(String.fromCharCode(...pair.publicKey, ...nonce, ...box));
}

export default function ModelSettingsPage({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [current, setCurrent] = useState<ModelSettings>();
  const [draft, setDraft] = useState<ModelSelection>();
  const [keys, setKeys] = useState({ deepseek: '', qwen: '' });
  const [visible, setVisible] = useState<Provider>();
  const [results, setResults] = useState<Partial<Record<Provider, Result>>>({});
  const [testing, setTesting] = useState<Provider>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);

  function show(settings: ModelSettings) {
    setCurrent(settings);
    const { active, deepseek, qwen, workspace, revision } = settings;
    setDraft({ active, deepseek, qwen, workspace, revision });
    setKeys({ deepseek: '', qwen: '' });
    setVisible(undefined);
    setResults({});
    setError('');
    setNotice('');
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

  function invalidate(id: Provider) {
    setResults(old => ({ ...old, [id]: undefined }));
    setNotice('');
  }
  async function test(id: Provider) {
    if (!draft || testing || busy) return;
    setTesting(id);
    setVisible(undefined);
    invalidate(id);
    try {
      const input: ModelTest = { provider: id, model: draft[id], revision: draft.revision,
        workspace: id === 'qwen' ? draft.workspace : '' };
      const key = keys[id].trim();
      if (key) input.sealed = await sealKey(input, key);
      const { receipt } = await api(path + '/test', input);
      setResults(old => ({ ...old, [id]: { receipt } }));
    } catch (reason) {
      setResults(old => ({ ...old, [id]: { error: (reason as Error).message } }));
    } finally {
      setTesting(undefined);
    }
  }

  const changed = current && draft && (Object.keys(draft) as (keyof ModelSelection)[]).some(key => draft[key] !== current[key]);
  const edited = changed || providers.some(id => keys[id].trim());
  useLayoutEffect(() => {
    onDirtyChange(edited);
    return () => onDirtyChange(false);
  }, [edited, onDirtyChange]);
  const pending = providers.find(id => keys[id].trim() && !results[id]?.receipt);
  const ready = (id: Provider) => !!(current?.configured[id] || results[id]?.receipt);
  const disabled = busy || !!testing;
  const canSave = draft && edited && !disabled && !pending && ready(draft.active)
    && !providers.some(id => results[id]?.error && (id === draft.active || draft[id] !== current?.[id] || (id === 'qwen' && draft.workspace !== current?.workspace)));

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const receipts = Object.fromEntries(providers.filter(id => results[id]?.receipt).map(id => [id, results[id]?.receipt]));
      const saved: ModelSettings = await api(path, { ...draft, receipts }, 'PUT');
      show(saved);
      setNotice('配置已保存，下一条消息将使用 ' + saved[saved.active] + '。');
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="助手模型配置" className="panel content-panel model-settings" data-tour-page={current ? 'model-settings' : undefined}>
    {current && draft && <form onSubmit={event => { event.preventDefault(); void save(); }} onChange={() => setNotice('')}>
      <div className="model-current">
        <h2>当前模型 <strong>{names[current.active]} · {current[current.active]}</strong></h2>
        <p>所有助手共用此配置。保存后从下一条消息开始生效，正在生成的答复会继续完成。</p>
      </div>
      <fieldset className="model-options" disabled={disabled}>
        <legend>选择默认模型</legend>
        {providers.map(id => {
          const saved = current.configured[id];
          const result = results[id];
          const reveal = visible === id;
          return <div className="model-option" key={id} data-selected={draft.active === id}>
            <label className="model-choice">
              <input type="radio" name="provider" checked={draft.active === id} disabled={!ready(id)}
                onChange={() => setDraft({ ...draft, active: id })} />
              {names[id]}
              <span aria-hidden="true">{draft.active === id
                ? current.active === id ? '当前默认' : '待保存'
                : ready(id) ? '设为默认' : ''}</span>
            </label>
            <span className="model-key" data-ready={saved || !!result?.receipt}>
              {saved || result?.receipt ? <CircleCheck size={16} aria-hidden /> : <KeyRound size={16} aria-hidden />}
              {result?.receipt ? '新密钥待保存' : saved ? '密钥已配置' : '未配置密钥'}
            </span>
            <div className="model-key-field">
              <label htmlFor={'key-' + id}>API Key</label>
              <div>
                <input id={'key-' + id} aria-label={names[id] + ' API Key'} type={reveal ? 'text' : 'password'}
                  value={keys[id]} autoComplete="new-password" spellCheck={false} maxLength={512} autoCapitalize="none"
                  placeholder={saved ? '留空保留原密钥，输入新密钥可更换' : '输入 ' + names[id] + ' API Key'}
                  onChange={e => { setKeys({ ...keys, [id]: e.target.value }); invalidate(id); }} />
                <button type="button" disabled={!keys[id]} aria-label={(reveal ? '隐藏' : '显示') + names[id] + ' 新密钥'}
                  onClick={() => setVisible(reveal ? undefined : id)}>
                  {reveal ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
                </button>
              </div>
            </div>
            <label>模型型号
              <select aria-label={names[id] + ' 型号'} value={draft[id]}
                onChange={e => { setDraft({ ...draft, [id]: e.target.value }); invalidate(id); }}>
                {modelChoices[id].map(model => <option key={model}>{model}</option>)}
              </select>
            </label>
            {id === 'qwen' && <label>百炼业务空间 ID（北京）
              <input value={draft.workspace} maxLength={63} autoComplete="off" placeholder="留空使用北京通用接入点"
                onChange={e => { setDraft({ ...draft, workspace: e.target.value.trim() }); invalidate(id); }} />
            </label>}
            <div className="model-test">
              <button type="button" disabled={!saved && !keys[id].trim()} aria-label={'测试 ' + names[id] + ' 连接'}
                onClick={() => void test(id)}><PlugZap size={16} aria-hidden />{testing === id ? '测试中…' : '测试连接'}</button>
              <span role="status" className={result?.error ? 'error' : ''}>
                {result?.error || (result ? '连接成功' : testing === id ? '正在等待模型回复' : '')}
              </span>
            </div>
          </div>;
        })}
      </fieldset>
      <p className="model-usage">测试连接会发一条简短消息，可能产生少量费用。更换密钥前请先测试连接。</p>
      <div className="model-actions">
        <button className="primary" type="submit" disabled={!canSave}>保存配置</button>
        {(edited || results.deepseek || results.qwen) && <button type="button" disabled={disabled} onClick={() => show(current)}>撤销更改</button>}
        {pending ? <span>请先测试 {names[pending]} 的新密钥</span> : changed && <span role="status">保存后使用 {draft[draft.active]}</span>}
      </div>
    </form>}
    {busy && <p role="status">正在保存或读取配置…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <div role="alert" className="error">{error} <button type="button" onClick={() => setReload(n => n + 1)}>重新读取</button></div>}
  </section>;
}
