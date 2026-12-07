import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { assistantPurposeProps } from './assistant-purpose.js';
import { api, isA, titleOf } from '../api/api';

export function FeedbackAnalysis({ record, records, catalog, navigate, refresh }) {
  const [selected, setSelected] = useState([record.id]);
  const [requirement, setRequirement] = useState('');
  const [feedbackQuery, setFeedbackQuery] = useState('');
  const [requirementQuery, setRequirementQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const feedback = records.filter(item => item.type === 'Feedback' && !item.deleted && !item.archived && !item.frozen && item.canEdit);
  const requirements = records.filter(item => isA(catalog, item.type, 'Requirement') && !item.deleted && !item.archived && item.canEdit);
  const byId = new Map(records.map(item => [item.id, item]));
  const linkedNames = value => [value].flat().filter(id => byId.has(id)).map(id => titleOf(byId.get(id)));
  const feedbackDetails = item => [...linkedNames(item.data.requestedBy), ...linkedNames(item.data.feedbackAbout), item.data.reportedDate].filter(Boolean);
  const matches = (query, entries) => query.trim().toLowerCase().split(/\s+/)
    .every(term => entries.join(' ').toLowerCase().includes(term));
  const visibleFeedback = feedback.filter(item => matches(feedbackQuery, [titleOf(item), item.id, ...feedbackDetails(item), item.data.description]));
  const visibleRequirements = requirements.filter(item => item.id === requirement
    || matches(requirementQuery, [titleOf(item), item.id, ...linkedNames(item.data.requestedBy)]));
  async function proceed(event) {
    event.preventDefault();
    const origin = window.location.hash;
    const stillHere = () => mounted.current && window.location.hash === origin;
    setBusy(true); setError('');
    try {
      const result = await api('/feedback-analysis', { feedbackIds: selected, requirementId: requirement });
      if (result.recordId) await refresh();
      if (stillHere()) navigate(result.recordId ? 'record/' + result.recordId : 'analysis/' + result.threadId);
    } catch (failure) {
      if (stillHere()) setError(failure.message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return <section className="panel content-panel">
    <button type="button" className="text-button" onClick={() => navigate('record/' + record.id)}>返回客户反馈</button>
    <form data-tour-ready={feedback.some(item => item.id === record.id) ? 'feedback' : undefined} onSubmit={proceed}>
      <fieldset disabled={busy}><legend>选择客户反馈</legend>
        <label className="field"><span>查找客户反馈</span><input type="search" value={feedbackQuery} onChange={event => setFeedbackQuery(event.target.value)}
          placeholder="反馈名称、客户、涉及对象或日期" /></label>
        <p role="status">已选 {selected.length} 条反馈</p>
        {visibleFeedback.map(item => <div key={item.id}><label><input type="checkbox" checked={selected.includes(item.id)}
          onChange={e => setSelected(e.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} /> {titleOf(item)}</label>
          {feedbackDetails(item).length > 0 && <p className="muted">{feedbackDetails(item).join(' · ')}</p>}
          <a className="text-button" href={`#${encodeURIComponent('record/' + item.id)}`} target="_blank" rel="noreferrer" aria-label={`打开${titleOf(item)}（新标签页）`}>查看原反馈</a>
          {selected.includes(item.id) && item.data.description && <p>{item.data.description}</p>}</div>)}
        {!visibleFeedback.length && <p className="muted">没有匹配的客户反馈。</p>}
      </fieldset>
      <label className="field"><span>查找已有需求</span><input type="search" disabled={busy} value={requirementQuery} onChange={event => setRequirementQuery(event.target.value)}
        placeholder="需求名称、编号或客户" /></label>
      <label className="field"><span>需求归属</span><select disabled={busy} value={requirement} onChange={e => setRequirement(e.target.value)}>
        <option value="">从反馈分析新需求</option>{visibleRequirements.map(item => <option key={item.id} value={item.id}>{titleOf(item)} · {item.id}</option>)}
      </select></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" {...assistantPurposeProps(requirement ? '' : 'feedback.transfer')} disabled={busy || !selected.length}>{!requirement && <Sparkles size={16} aria-hidden="true" />}{busy ? '正在处理…' : requirement ? '确认关联已有需求' : '带入需求分析'}</button>
    </form>
  </section>;
}
