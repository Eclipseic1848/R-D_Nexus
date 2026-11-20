import { useState } from 'react';
import { api, isA, titleOf } from './api';

export function FeedbackAnalysis({ record, records, catalog, navigate, refresh }) {
  const [selected, setSelected] = useState([record.id]);
  const [requirement, setRequirement] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const feedback = records.filter(item => item.type === 'Feedback' && !item.deleted && !item.archived && !item.frozen && item.canEdit);
  const requirements = records.filter(item => isA(catalog, item.type, 'Requirement') && !item.deleted && !item.archived && item.canEdit);
  async function proceed(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await api('/feedback-analysis', { feedbackIds: selected, requirementId: requirement });
      if (result.recordId) await refresh();
      navigate(result.recordId ? 'record/' + result.recordId : 'analysis/' + result.threadId);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }
  return <section className="panel content-panel">
    <button type="button" className="text-button" onClick={() => navigate('record/' + record.id)}>返回客户反馈</button>
    <form onSubmit={proceed}>
      <fieldset disabled={busy}><legend>选择客户反馈</legend>
        {feedback.map(item => <div key={item.id}><label><input type="checkbox" checked={selected.includes(item.id)}
          onChange={e => setSelected(e.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} /> {titleOf(item)}</label>
          {selected.includes(item.id) && item.data.description && <p>{item.data.description}</p>}</div>)}
      </fieldset>
      <label className="field"><span>需求归属</span><select disabled={busy} value={requirement} onChange={e => setRequirement(e.target.value)}>
        <option value="">从反馈分析新需求</option>{requirements.map(item => <option key={item.id} value={item.id}>{titleOf(item)} · {item.id}</option>)}
      </select></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={busy || !selected.length}>{busy ? '正在处理…' : requirement ? '确认关联已有需求' : '带入需求分析'}</button>
    </form>
  </section>;
}
