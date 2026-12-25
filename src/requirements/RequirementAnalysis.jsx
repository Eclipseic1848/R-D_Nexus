import { ComposerAdd } from '../assistants/ComposerAdd.tsx';
import ComposerAction from '../assistants/ComposerAction.tsx';
import { flushSync } from 'react-dom';
import { DetailDialog } from '../components/DetailDialog.tsx';
import AssistantReplyBody from '../assistants/AssistantReplyBody.tsx';
import { FollowUpInput } from '../assistants/FollowUpInput.tsx';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, FileSpreadsheet, FileText, ListChecks, LoaderCircle, Paperclip, Pencil, Sparkles, X } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api, download } from '../api/api';
import { AnalysisArtifact, MoreFormats, templates } from './AnalysisArtifacts.tsx';
import { AnalysisVersions } from './AnalysisVersions';
import AnalysisDivider from './AnalysisDivider.tsx';
import { AnalysisLearning } from './AnalysisLearning';
import ConversationHistory from '../conversations/ConversationHistory.tsx';
import OlderConversations, { conversationQuery, mergeConversations } from '../conversations/OlderConversations.tsx';
import { AssistantProcessTrace, AssistantStreamFeedback, isAssistantStreamAbort, useAssistantStream } from '../assistants/AssistantStream.jsx';
import AssistantReplyActions from '../assistants/AssistantReplyActions.tsx';
import { TurnSkillPicker, useTurnSkill } from '../skills/TurnSkillPicker.tsx';
import { assessmentLabels, requirementReplyText } from '../../shared/assistants/planning-reply-text.mjs';
import { conversationSummary } from '../../shared/conversations/conversation-summary.ts';
import './requirement-analysis.css';

const maxMaterialBytes = 5 * 1024 * 1024;
const exportMessages = { docx: '导出 Word 评估报告', xlsx: '导出 Excel 需求清单', pdf: '导出 PDF 评估报告', pptx: '导出 PPT 评估汇报' };
const estimates = ['people', 'hours', 'cost'];
const reviewFields = ['title', 'description', 'scope', 'acceptanceCriteria', ...estimates, 'estimateBasis', 'capability', 'feasibility', 'missingInformation'];
const fileKey = file => `${file.name}:${file.size}:${file.lastModified}`;
const materialUrl = material => material.feedbackId ? '/api/files/' + encodeURIComponent(material.id) : material.downloadUrl;

function encodeMaterial(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, content: reader.result.split(',')[1] });
    reader.onerror = () => reject(new Error(`读取「${file.name}」失败，请重新选择文件。`));
    reader.readAsDataURL(file);
  });
}

function AssessmentField({ label, value }) {
  if (!value || (Array.isArray(value) && !value.length)) return null;
  return <div className="rna-field"><dt>{label}</dt><dd>{Array.isArray(value) ? <ul>{value.map((line, index) => <li key={index}>{line}</li>)}</ul> : value}</dd></div>;
}

function Evidence({ evidence, thread, inline = false }) {
  const [open, setOpen] = useState(false);
  if (!evidence?.length) return null;
  function locate(id) {
    flushSync(() => setOpen(false));
    document.getElementById('rna-message-' + id)?.focus();
  }
  return <div className="rna-evidence" aria-label="判断依据">
    <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <FileText size={14} />查看依据 <span>{evidence.length} 条</span><ChevronRight size={14} />
    </button>
    {open && <DetailDialog title="判断依据" onDismiss={() => setOpen(false)}>
      <ul className="rna-citations">{evidence.map((item, index) => {
        const message = thread?.messages?.find(row => row.role === 'user' && row.id === item.sourceId);
        const material = thread?.materials?.find(file => file.excerpts?.some(part => part.id === item.sourceId));
        const href = material && materialUrl(material);
        return <li key={`${item.sourceId}-${index}`}>
          <strong>{item.sourceName}</strong>
          <small>{[item.locator, ...(item.fields || []).map(field => assessmentLabels[field])].filter(Boolean).join(' · ')}</small>
          <blockquote>{item.quote}</blockquote>
          {message && (inline ? <details><summary>查看对话原文</summary><blockquote>{message.content}</blockquote></details>
            : <button className="text-button" type="button" onClick={() => locate(message.id)}>
              定位对话原文<ArrowUpRight size={14} /></button>)}
          {href && <a className="text-button" href={href} download>打开原件<ArrowUpRight size={14} /></a>}
        </li>;
      })}</ul>
    </DetailDialog>}
  </div>;
}

function Assessment({ thread, busy, canSave, edit, openRecord, onExport, exporting }) {
  const [turn, setTurn] = useState(null);
  const selected = thread?.versions?.find(v => v.turn === turn && !v.current);
  const analysis = selected?.analysis || thread?.analysis;
  const savedItems = selected?.savedItems || thread?.savedItems;
  const requirements = analysis?.requirements || [];
  const lastAnalysisAt = selected?.at || thread?.messages.findLast(item => item.role === 'assistant' && !item.analysisRetained)?.createdAt;
  return <section className="rna-panel rna-assessment" aria-label="当前评估" aria-busy={busy}>
    <header className="rna-panel-header">
      <h2><ListChecks size={17} />{selected ? '历史评估' : '当前评估'}</h2>
      {busy && <span className="rna-updating" role="status">{exporting ? '正在导出' : '正在更新'}</span>}
      {requirements.length > 0 && <div className="rna-exports" role="group" aria-label={selected ? '导出历史评估' : '导出当前评估'}>
        <button type="button" title={exportMessages.docx} disabled={busy} onClick={() => onExport('docx', selected?.turn)}>
          <FileText size={15} aria-hidden="true" />导出 Word
        </button>
        <button type="button" title={exportMessages.xlsx} disabled={busy} onClick={() => onExport('xlsx', selected?.turn)}>
          <FileSpreadsheet size={15} aria-hidden="true" />导出 Excel
        </button>
        <MoreFormats busy={busy} turn={selected?.turn} onExport={onExport} />
      </div>}
    </header>
    <div className="rna-assessment-body">
      <AnalysisVersions thread={thread} selected={selected} onSelect={setTurn} busy={busy} />
      {!analysis && <div className="rna-empty-assessment">
        <p>分析结果会在这里更新。</p>
        <small>可逐项核对需求范围、验收条件和承接依据。</small>
      </div>}
      {analysis?.summary && <div className="rna-summary"><AssistantReplyBody text={analysis.summary} /></div>}
      {requirements.map((requirement, index) => <article className="rna-requirement" key={requirement.id}>
        <div className="rna-requirement-heading">
          {requirements.length > 1 && <span className="rna-index" aria-hidden="true">{index + 1}</span>}
          <h3>{requirement.title}</h3>
          {!selected && canSave && <button type="button" className="text-button" disabled={busy} onClick={() => edit(requirement.id)}><Pencil size={14} />修改并确认</button>}
        </div>
        {savedItems?.[requirement.id] && <div className="rna-saved">
          <span>{lastAnalysisAt > savedItems[requirement.id].savedAt ? '新分析待确认' : '已保存到需求池'}</span>
          <button type="button" className="text-button" onClick={() => openRecord(savedItems[requirement.id].recordId)}>查看需求<ArrowUpRight size={14} /></button>
        </div>}
        {requirement.description && <p className="rna-requirement-description">{requirement.description}</p>}
        <dl className="rna-fields">
          <AssessmentField label={assessmentLabels.scope} value={requirement.scope} />
        </dl>
        <dl className="rna-estimates">
          {estimates.map(field => <AssessmentField key={field} label={assessmentLabels[field]} value={requirement[field] || '待补充'} />)}
        </dl>
        <Evidence evidence={requirement.evidence} thread={thread} />
        <dl className="rna-fields">
          {['acceptanceCriteria', 'capability', 'feasibility'].map(field => <AssessmentField key={field} label={assessmentLabels[field]} value={requirement[field]} />)}
          <AssessmentField label={assessmentLabels.estimateBasis} value={requirement.estimateBasis} />
        </dl>
        {requirement.missingInformation?.length > 0 && <dl className="rna-fields rna-missing"><AssessmentField label="待确认" value={requirement.missingInformation} /></dl>}
      </article>)}
    </div>
  </section>;
}

// 只有已知为保留评估的对话才沿用原草稿版本。服务端提交仍严格校验最新会话时间。
function draftVersion(thread) {
  const last = thread.messages.at(-1);
  return last?.analysisRetained && last.createdAt === thread.updatedAt ? thread.assessmentAt || thread.updatedAt : thread.updatedAt;
}

function ReviewDialog({ item, thread, draft, saved, saving, error, onChange, onClose, onSave, onReload, openRecord }) {
  const dialog = useRef(null);
  const alert = useRef(null);
  const [reviewed, setReviewed] = useState(false);
  const values = { ...item, ...draft?.fields };
  const changed = draft && draft.updatedAt !== draftVersion(thread) && Object.keys(draft.fields).length > 0;
  const details = error?.details;
  const latest = details?.latest ?? (changed ? Object.fromEntries(Object.keys(draft.fields).map(field => [field, item[field]])) : null);
  const reload = details?.conflict === 'analysis';
  const locked = reload || details?.conflict === 'review';
  const needsBasis = estimates.some(field => values[field]?.trim() && values[field].trim() !== (item[field] || '').trim());
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    element.querySelector('input')?.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    setReviewed(false);
    alert.current?.focus();
  }, [error]);

  return <dialog className="dialog rna-review-dialog" ref={dialog} data-tour-page="analysis/confirm" aria-labelledby="rna-review-title" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }}>
    <header>
      <h2 id="rna-review-title">修改并确认需求</h2>
      <span data-tour-replay-slot="" />
      <button type="button" className="icon-button" aria-label="关闭编辑" disabled={saving} onClick={onClose}><X size={20} /></button>
    </header>
    <form onSubmit={event => {
      event.preventDefault();
      if (!locked && (!latest || reviewed)) onSave(details?.version);
    }}>
      <div className="dialog-content rna-review-content">
        {(error || changed) && <p className="rna-input-error" role="alert" tabIndex={-1} ref={alert}>
          {error?.message || '评估已有更新，请对照最新评估核对之前的修改。'}
        </p>}
        {latest && !locked && <section className="rna-review-compare">
          <h3>{details?.latest ? '最新需求详情' : '最新评估'}</h3>
          {Object.entries(latest).map(([field, value]) => <div key={field}>
            <strong>{assessmentLabels[field]}</strong>
            <p>{value || '未填写'}</p>
            <button type="button" className="text-button" disabled={saving}
              onClick={() => onChange({ [field]: value || '', ...(details?.latest && field === 'description' && { scope: '' }) })}>
              采用最新{assessmentLabels[field]}</button>
          </div>)}
          <label><input type="checkbox" checked={reviewed} disabled={saving} onChange={event => setReviewed(event.target.checked)} />
            已核对最新内容，按下方表单保存</label>
        </section>}
        <fieldset className="rna-review-fields" disabled={saving}>
          {reviewFields.map(field => <label key={field} className={`field ${estimates.includes(field) ? '' : 'rna-review-wide'}`}>
            <span>{assessmentLabels[field]}{field === 'estimateBasis' && needsBasis ? '（必填）' : ''}</span>
            {field === 'title'
              ? <input required maxLength={160} value={values[field] || ''} onChange={event => onChange({ [field]: event.target.value })} />
              : <textarea rows={estimates.includes(field) ? 2 : 3} required={field === 'estimateBasis' && needsBasis} maxLength={4000} value={values[field] || ''}
                  placeholder={field === 'estimateBasis' ? '填写对应的计算方式或材料出处' : undefined}
                  onChange={event => onChange({ [field]: event.target.value })} />}
          </label>)}
        </fieldset>
        <Evidence evidence={item.evidence} thread={thread} inline />
      </div>
      <footer className="form-footer rna-review-footer">
        <button type="button" disabled={saving} onClick={onClose}>返回评估</button>
        {reload && <button type="button" onClick={onReload}>查看最新评估</button>}
        {saved && (details?.conflict === 'record' || details?.conflict === 'review') && <button type="button" disabled={saving} onClick={() => openRecord(saved.recordId)}>
          {details?.conflict === 'review' ? '打开需求办理变更' : '核对需求详情'}</button>}
        <button type="submit" className="primary" disabled={saving || locked || Boolean(latest && !reviewed) || !values.title?.trim() || (needsBasis && !values.estimateBasis?.trim())}>
          {saving ? '正在保存…' : saved ? '确认并更新需求' : '确认并保存到需求池'}
        </button>
      </footer>
    </form>
  </dialog>;
}

const newComposerKey = entryId => 'new/' + entryId;
const threadComposerKey = id => 'thread/' + id;
const historyUrl = '/requirement-analysis?view=summary';

export function RequirementAnalysis({ user, threadId, entryId, analysisDrafts, openRecord, refreshWorkspace, incoming, onThreadDeleted, initialSkill = '', initialTurn, canUseSkills, canMaintainSkills, browseSkills, skillReturned, clearSkillLink }) {
  const [threads, setThreads] = useState([]);
  const [thread, setThread] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [activeId, setActiveId] = useState(() => threadId ?? analysisDrafts.threads.get(entryId) ?? '');
  const { composers, reviews } = analysisDrafts;
  const composerKey = activeId ? threadComposerKey(activeId) : newComposerKey(entryId);
  const [, refreshComposer] = useReducer(revision => revision + 1, 0);
  const loadGeneration = useRef(null);
  useEffect(() => {
    if (threadId || !incoming?.current) return;
    const message = incoming.current;
    incoming.current = '';
    composers.set(newComposerKey(entryId), { message });
    refreshComposer();
  }, [composers, entryId, incoming, threadId]);
  const [historyRequest, setHistoryRequest] = useState({ loading: true, blocking: Boolean(activeId) });
  const loading = historyRequest.blocking && historyRequest.loading;
  const loadError = historyRequest.blocking && historyRequest.error;
  const [missingThread, setMissingThread] = useState(false);
  const [inputError, setInputError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState(null);
  const stream = useAssistantStream(composerKey);
  const [editingId, setEditingId] = useState('');
  const pendingOpen = useRef(null);
  useLayoutEffect(() => () => { pendingOpen.current = null; }, [activeId, editingId]);
  async function openLatestRequirement(id) {
    // 核对其他经办人的修改时先刷新详情与办理状态。切换对话或关闭弹窗后不再跳转。
    const request = Symbol();
    pendingOpen.current = request;
    if (await refreshWorkspace() && pendingOpen.current === request) openRecord(id);
  }
  const [reviewError, setReviewError] = useState(null);
  const [saving, setSaving] = useState(false);
  const messageList = useRef(null);
  const openedTurn = useRef(null);
  const input = useRef(null);
  const focusAfterChoice = useRef(false);
  const skillBrowse = useRef(null);
  const fileInput = useRef(null);
  const form = useRef(null);
  const { message = '', materials = [], skill = initialSkill } = composers.get(composerKey) || {};
  const skillChoices = useTurnSkill('analysis', skill, Boolean(canUseSkills));
  useEffect(() => {
    if (!canUseSkills || loading || loadError || missingThread || (!initialSkill && !skillReturned)) return;
    if (initialSkill) {
      composers.set(composerKey, { ...composers.get(composerKey), skill: initialSkill });
      refreshComposer();
    }
    if (skillReturned) {
      openedTurn.current = initialTurn;
      skillBrowse.current?.focus();
    }
    clearSkillLink();
  }, [canUseSkills, initialSkill, initialTurn, loading, loadError, missingThread, composers, composerKey, clearSkillLink, skillReturned]);
  const editing = thread?.analysis?.requirements?.find(item => item.id === editingId);
  const draft = reviews.get(activeId)?.get(editingId);
  const messages = thread?.messages || [];
  const materialNames = new Map(thread?.materials?.map(item => [item.id, item.name]));
  const canSubmit = !loading && !submitting && !saving && !loadError;
  const canSend = canSubmit && (!canUseSkills || !skillChoices.unavailable)
    && (message.trim() || materials.length);

  const load = useCallback(async (requestedId, { blocking = Boolean(requestedId), detailOnly = false } = {}) => {
    const generation = Symbol();
    loadGeneration.current = generation;
    setHistoryRequest({ loading: true, blocking, detailOnly });
    if (requestedId) setThread(null);
    try {
      // 直达原会话时并行读取目录和正文。点选历史只读当前正文，保留翻过的页面。
      const [page, result] = await Promise.all([
        !detailOnly && api(historyUrl),
        requestedId && api(`/requirement-analysis/${encodeURIComponent(requestedId)}`).catch(error => {
          if (error.status !== 404 || detailOnly) throw error;
          return {};
        }),
      ]);
      if (generation !== loadGeneration.current) return;
      setHistoryRequest({});
      if (page) setNextCursor(page.nextCursor);
      if (!requestedId) {
        // 新建时只补入历史。首轮或追问可能先完成，保留本地的最新对话和选择。
        setThreads(current => mergeConversations(current, page.threads));
        return;
      }
      const requested = result.thread;
      setThread(requested);
      setThreads(current => {
        const rows = page ? page.threads : current;
        if (!requested) return rows;
        const summary = conversationSummary(requested);
        return rows.some(row => row.id === requested.id)
          ? rows.map(row => row.id === requested.id ? summary : row)
          : [summary, ...rows];
      });
      if (requested?.feedbackIds?.length && !requested.analysis) {
        const key = threadComposerKey(requested.id);
        if (!composers.has(key)) composers.set(key, { message: '请根据以上客户反馈和原始附件整理需求。' });
      }
      setActiveId(requested?.id || '');
      setMissingThread(Boolean(requestedId && !requested));
    } catch (error) {
      if (generation === loadGeneration.current) {
        const denied = [401, 403].includes(error.status);
        setHistoryRequest({ error: error.message, blocking: blocking || denied, detailOnly: detailOnly && !denied });
      }
    }
  }, [composers]);

  useEffect(() => {
    load(threadId ?? analysisDrafts.threads.get(entryId));
    return () => { loadGeneration.current = null; };
  }, [analysisDrafts, entryId, load, threadId, user?.id]);
  useEffect(() => {
    const list = messageList.current;
    if (initialTurn && openedTurn.current !== initialTurn) {
      const target = document.getElementById('rna-message-' + initialTurn);
      if (target && list?.contains(target)) {
        openedTurn.current = initialTurn;
        target.scrollIntoView({ block: 'nearest' });
        target.focus({ preventScroll: true });
        return;
      }
    }
    if (list) list.scrollTop = list.scrollHeight;
  }, [activeId, initialTurn, messages.length, pending]);
  useLayoutEffect(() => {
    if (focusAfterChoice.current && !loading && !loadError) {
      focusAfterChoice.current = false;
      input.current?.focus();
    }
  }, [activeId, loading, loadError]);

  function chooseThread(id) {
    if (!id && !activeId) {
      input.current?.focus();
      return;
    }
    if (id && id === activeId && loading) return;
    stream.cancel();
    if (!threadId) analysisDrafts.threads.set(entryId, id);
    setActiveId(id);
    if (canUseSkills) skillChoices.refresh();
    setInputError('');
    focusAfterChoice.current = true;
    if (id) {
      load(id, { detailOnly: true });
    } else {
      loadGeneration.current = null;
      setThread(null);
      if (historyRequest.detailOnly) setHistoryRequest({});
    }
  }

  function updateThread(updated) {
    setThread(updated);
    setThreads(current => [conversationSummary(updated), ...current.filter(item => item.id !== updated.id)]);
  }

  function updateComposer(changes) {
    const next = { ...composers.get(composerKey), ...changes };
    composers.set(composerKey, next);
    refreshComposer();
  }

  function closeReview() {
    setEditingId('');
    setReviewError(null);
  }

  function updateDraft(changes, conflict) {
    const fields = { ...draft?.fields };
    for (const [field, value] of Object.entries(changes)) {
      if (value === (editing[field] || '')) delete fields[field];
      else fields[field] = value;
    }
    if (!reviews.has(activeId)) reviews.set(activeId, new Map());
    reviews.get(activeId).set(editingId, {
      updatedAt: conflict ? draftVersion(thread) : draft?.updatedAt ?? draftVersion(thread),
      fields, conflict: conflict ?? draft?.conflict,
    });
    refreshComposer();
  }

  async function saveReview(reviewedVersion) {
    if (saving || !editing) return;
    setSaving(true);
    try {
      const { thread: updated } = await api('/requirement-analysis/confirm', {
        threadId: thread.id, updatedAt: thread.updatedAt, itemId: editingId, fields: draft?.fields || {}, reviewedVersion,
      });
      updateThread(updated);
      reviews.get(activeId)?.delete(editingId);
    } catch (error) {
      if (error.details?.conflict) updateDraft({}, error);
      setReviewError(error);
      setSaving(false);
      return;
    }
    try {
      await refreshWorkspace();
    } finally {
      closeReview();
      setSaving(false);
    }
  }

  function reloadReview() {
    closeReview();
    load(thread.id);
  }

  function addMaterials(event) {
    const next = [...new Map([...materials, ...event.target.files].map(file => [fileKey(file), file])).values()];
    event.target.value = '';
    if (next.length > 10 || next.reduce((sum, file) => sum + file.size, 0) > maxMaterialBytes) {
      setInputError('每次最多发送 10 份资料，合计不超过 5 MB。');
      return;
    }
    updateComposer({ materials: next });
    setInputError('');
  }

  async function downloadArtifact(file) {
    setInputError('');
    try {
      const response = await fetch(file.downloadUrl, { credentials: 'same-origin' });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        setInputError(error.error || '暂时无法下载，请重新打开这次分析再试。');
        return;
      }
      const content = await response.blob();
      if (content.size !== file.size) {
        setInputError('文件没有下载完整，请重新下载。');
        return;
      }
      download(file.name, content, content.type);
    } catch {
      setInputError('下载中断，请检查网络后重新下载。');
    }
  }

  async function send(exportFormat, analysisTurn, exportTemplate) {
    if (exportFormat ? !canSubmit : !canSend) return;
    // 导出仅使用已完成的评估，输入框的文字、资料和技能留给下一次追问。
    const prefix = analysisTurn === 0 ? '旧会话留存版 · ' : analysisTurn ? '第 ' + analysisTurn + ' 轮 · ' : '';
    const template = exportTemplate ? '按' + templates[exportTemplate] + '模板' : '';
    const content = exportFormat ? prefix + template + exportMessages[exportFormat] : message.trim();
    const files = exportFormat ? [] : materials;
    const sentDraft = composers.get(composerKey);
    const generation = loadGeneration.current;
    setSubmitting(true);
    setInputError('');
    setPending({ content, names: files.map(file => file.name), exportFormat });
    try {
      const attached = await Promise.all(files.map(encodeMaterial));
      if (generation !== loadGeneration.current) return;
      const { thread: updated } = await stream.request('/requirement-analysis/chat', {
        ...(activeId && { threadId: activeId }), message: content, materials: attached,
        ...(analysisTurn != null && { analysisTurn }),
        ...(exportFormat ? { exportFormats: [exportFormat], exportTemplate, skillMode: 'none' }
          : canUseSkills && { skillMode: skillChoices.mode, skill: skillChoices.mode === 'manual' ? skill : '' }),
      });
      updateThread(updated);
      if (!threadId) analysisDrafts.threads.set(entryId, updated.id);
      setActiveId(updated.id);
      if (exportFormat) {
        const file = updated.messages.at(-1)?.artifacts?.find(item => item.format === exportFormat);
        if (file) await downloadArtifact(file);
        return;
      }
      if (composers.get(composerKey) === sentDraft) composers.delete(composerKey);
      refreshComposer();
      if (canUseSkills) skillChoices.refresh();
    } catch (error) {
      if (!isAssistantStreamAbort(error)) {
        setInputError(error.message);
        if (!exportFormat && skillChoices.mode === 'manual' && [403, 404, 409].includes(error.status)) skillChoices.refresh();
      }
    } finally {
      setPending(null);
      setSubmitting(false);
    }
  }

  const historyStatus = !historyRequest.blocking && (historyRequest.loading
    ? <p className="rna-progress" role="status"><LoaderCircle size={16} />正在读取历史对话</p>
    : historyRequest.error && <div className="rna-load-error"><p role="alert">{historyRequest.error}</p>
      <button type="button" disabled={submitting || saving} onClick={() => load()}>重试读取对话</button>
    </div>);

  return <>
    <header className="page-heading"><div className="heading-line"><h1>分析需求</h1></div></header>
    {missingThread ? <section className="panel content-panel">
      <h2>无法打开原对话</h2>
      <p role="alert">这段需求分析对话已无法查看。</p>
      <div className="button-row"><a className="button" href="#D02">返回需求池</a><a className="button primary" href="#analysis">开始新分析</a></div>
    </section> : <>
    <div className="rna-workspace" data-tour-page={!loading && !loadError ? 'analysis' : undefined}>
    <section className="rna-panel rna-conversation" id="rna-chat" aria-label="需求分析对话">
      <header className="rna-panel-header">
        <h2><Sparkles size={17} />对话</h2>
      </header>
      <div className="rna-messages" role="log" aria-label="对话消息" ref={messageList}>
        {loading && <p className="rna-progress" role="status"><LoaderCircle size={16} />正在读取对话</p>}
        {loadError && <div className="rna-load-error"><p role="alert">{loadError}</p>
          <button type="button" onClick={() => load(activeId || threadId, { blocking: true, detailOnly: historyRequest.detailOnly })}>重试读取对话</button>
        </div>}
        {!loading && !loadError && !messages.length && !pending && <div className="rna-welcome">
          <h3>客户想做什么？</h3>
          <p>粘贴客户原话，或上传需求文档。助手会帮你拆分需求、找出要确认的问题，再评估能否承接和需要多少投入。</p>
        </div>}
        {messages.map(item => {
          const names = (item.materialIds || []).map(id => materialNames.get(id)).filter(Boolean);
          return <article key={item.id} id={'rna-message-' + item.id} tabIndex={-1} className={`rna-message rna-message-${item.role}`}>
            <strong>{item.role === 'user' ? '你' : <><Sparkles size={15} aria-hidden="true" />需求助手</>}</strong>
            {item.role === 'assistant' && <AssistantProcessTrace trace={item.replyMeta?.trace} />}
            {item.content && (item.role === 'assistant' ? <AssistantReplyBody text={item.content} /> : <p>{item.content}</p>)}
            {item.role === 'assistant' && item.artifacts?.map(file =>
              <AnalysisArtifact key={file.id} file={file} onDownload={downloadArtifact} />)}
            {item.skillDescription && <details className="rna-method"><summary>技能选用说明</summary>{item.skillDescription}</details>}
            {item.role === 'assistant' && item.skillLoads?.length > 0 &&
              <ul className="rna-turn-skills" aria-label="本轮采用的办理方法">
                {item.skillLoads.map(methodUsed => <li key={methodUsed.id}>{methodUsed.name} · {methodUsed.version}</li>)}
              </ul>}
            {names.length > 0 && <small>{names.join('、')}</small>}
            {item.role === 'assistant' && <AssistantReplyActions meta={item.replyMeta}
              text={item.copyText ?? requirementReplyText(item.content, item === messages.at(-1) ? thread?.analysis : undefined)} />}
          </article>;
        })}
        {pending && <article className="rna-message rna-message-user">
          <strong>你</strong>
          {pending.content && <p>{pending.content}</p>}
          {pending.names.length > 0 && <small>{pending.names.join('、')}</small>}
        </article>}
        <AssistantStreamFeedback stream={stream} inComposer />
      </div>
      {thread?.materials?.length > 0 && <details className="rna-material-history">
        <summary><Paperclip size={14} />本次资料 <span>{thread.materials.length} 份</span></summary>
        <ul>{thread.materials.map(material => {
          const href = materialUrl(material);
          return <li key={material.id}>{href ? <a href={href} download>{material.name}</a> : material.name}
            {material.originalOnly && <small> · 查看原件</small>}
            {material.coverage && <small> · {material.coverage}</small>}
            {material.truncated && <small> · 已读取部分内容</small>}
          </li>;
        })}</ul>
      </details>}
      <form className="rna-composer message-composer" ref={form} onSubmit={event => { event.preventDefault(); send(); }}>
        {materials.length > 0 && <div className="rna-attachments" aria-label="待发送资料">
          {materials.map(file => <span key={fileKey(file)}><FileText size={14} />{file.name}
            <button type="button" aria-label={`移除 ${file.name}`} disabled={submitting} onClick={() => { updateComposer({ materials: materials.filter(item => item !== file) }); setInputError(''); }}><X size={13} /></button>
          </span>)}
        </div>}
        <FollowUpInput stream={stream} followUp={inputError || loadError ? undefined : messages.at(-1)?.replyMeta}
          onAccept={prediction => updateComposer({ message: prediction })} ref={input} aria-label="需求或追问" value={message} onChange={event => updateComposer({ message: event.target.value })} disabled={loading || submitting || !!loadError} rows={3} placeholder={thread ? '回答助手的问题，或继续追问人数、工期和成本…' : '粘贴客户原话，或说明要分析的需求…'} onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); form.current.requestSubmit(); }
        }} />
        {inputError && <p className="rna-input-error" role="alert">{inputError}</p>}
        <div className="rna-composer-actions message-tools">
          <input type="file" ref={fileInput} hidden multiple accept=".txt,.md,.csv,.pdf,.docx,.xlsx,.pptx" onChange={addMaterials} />
          <ComposerAdd upload={() => fileInput.current.click()} disabled={loading || submitting || !!loadError}
            browse={canUseSkills ? browseSkills : undefined} choice={skill}
            setChoice={value => { updateComposer({ skill: value }); setInputError(''); }} />
          {canUseSkills && <TurnSkillPicker choice={skill} skills={skillChoices} disabled={loading || submitting}
            browse={browseSkills} browseRef={skillBrowse} setChoice={value => { updateComposer({ skill: value }); setInputError(''); }} />}
          <ComposerAction stream={stream} pending={submitting} {...assistantPurposeProps('analysis')} disabled={!canSend} />
        </div>
      </form>
    </section>
      <AnalysisDivider userId={user.id} />
      <Assessment key={thread?.id} thread={thread} busy={!canSubmit}
        onExport={send} exporting={pending?.exportFormat}
        canSave={user?.role !== 'viewer'} edit={setEditingId} openRecord={openLatestRequirement} />
      {(threads.length > 0 || nextCursor || historyStatus) && <div className="rna-panel rna-history">
        <ConversationHistory layout="left" threads={threads} activeId={activeId} emptyState={historyStatus}
          disabled={submitting || saving || (!historyRequest.detailOnly && (historyRequest.loading || !!loadError))} onChoose={chooseThread} onDeleted={id => {
            setThreads(current => current.filter(item => item.id !== id));
            composers.delete(threadComposerKey(id));
            reviews.delete(id);
            if (id === activeId) {
              closeReview();
              chooseThread('');
            }
            if (id === threadId) onThreadDeleted?.();
          }}>
          {threads.length > 0 && historyStatus}
          <OlderConversations cursor={nextCursor} disabled={loading || submitting || saving} load={async cursor => {
            const { threads: older, nextCursor: next } = await api(historyUrl + '&' + new URLSearchParams(conversationQuery(cursor)));
            setThreads(current => mergeConversations(current, older));
            setNextCursor(next);
          }} />
        </ConversationHistory>
      </div>}
    </div>
    {thread && <AnalysisLearning thread={thread} user={user} openRecord={openRecord} canMaintainSkills={canMaintainSkills} />}
    {editing && !loading && <ReviewDialog item={editing} thread={thread} draft={draft} saved={thread.savedItems?.[editingId]} saving={saving}
      error={reviewError || (draft?.updatedAt === draftVersion(thread) ? draft?.conflict : null)} openRecord={openLatestRequirement}
      onChange={updateDraft} onClose={closeReview} onSave={saveReview} onReload={reloadReview} />}
    </>}
  </>;
}
