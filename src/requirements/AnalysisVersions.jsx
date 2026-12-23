import { Files, GitCompareArrows, ListChecks } from 'lucide-react';
import { assessmentLabels } from '../../shared/assistants/planning-reply-text.mjs';

const label = version => version.turn ? '第 ' + version.turn + ' 轮' : '旧会话留存版';
const references = items => items.reduce((n, row) => n + (row.evidence?.length || 0), 0);

function differences(before, after) {
  const remaining = new Map(before.map(item => [item.id, item]));
  const rows = [];
  for (const item of after) {
    const old = remaining.get(item.id);
    if (!old) { rows.push('新增　' + item.title); continue; }
    remaining.delete(item.id);
    const fields = Object.keys(assessmentLabels).filter(key => (old[key] || '') !== (item[key] || ''))
      .map(key => assessmentLabels[key]);
    if (JSON.stringify(old.evidence) !== JSON.stringify(item.evidence)) fields.push('引用');
    if (fields.length) rows.push(item.title + '　' + fields.join('、') + '有调整');
  }
  for (const item of remaining.values()) rows.push('移除　' + item.title);
  return rows;
}

export function AnalysisVersions({ thread, selected, onSelect, busy }) {
  const versions = thread?.versions;
  if (!versions?.length) return null;
  const current = versions.at(-1);
  const version = selected || current;
  const previous = selected || versions.at(-2);
  const review = version.review;
  const items = (version.analysis || thread.analysis).requirements;
  const files = thread.materials.filter(file => version.materialIds.includes(file.id));
  const changes = previous && differences(previous.analysis.requirements, thread.analysis.requirements);
  return <div className="rna-versions">
    {versions.length > 1 ? <label>评估版本
      <select value={version.turn} disabled={busy}
        onChange={event => onSelect(Number(event.target.value) === current.turn ? null : Number(event.target.value))}>
        {versions.map(v => <option key={v.turn} value={v.turn}>{label(v)}{v.current && '（当前）'}</option>)}
      </select>
    </label> : <strong>{label(current)}</strong>}
    {!version.turn && <span>此前只保存了最后一次评估。</span>}
    <div className="rna-counts">
      <span><b>{items.length}</b> 项需求</span>
      <span><b>{references(items)}</b> 条引用</span>
      {review && <span>去重后 <b>{review.unique}</b> 段原文</span>}
    </div>
    {files.length > 0 && <details><summary><Files size={15} aria-hidden="true" />评估时的资料（{files.length}）</summary>
      {files.map(file => <p key={file.id}>{file.name}{file.coverage && ' · ' + file.coverage}</p>)}</details>}
    {previous && <details><summary><GitCompareArrows size={15} aria-hidden="true" />{label(previous)}与当前评估对比</summary>
      <p>需求从 {previous.analysis.requirements.length} 项到 {thread.analysis.requirements.length} 项，
        引用从 {references(previous.analysis.requirements)} 条到 {references(thread.analysis.requirements)} 条。</p>
      {changes.length ? changes.map((line, index) => <p key={index}>{line}</p>) : <p>条目和引用均未变化。</p>}
    </details>}
    {review && <details><summary><ListChecks size={15} aria-hidden="true" />查看核对结果{review.notes.length > 0 && '（初稿有 ' + review.notes.length + ' 处需核对）'}</summary>
      <p>初稿 {review.rawItems} 项需求、{review.rawEvidence} 条候选引用。相同原文支持多项需求时分别计入引用。</p>
      {review.budgets.map(text => <p key={text}>材料预算　{text}</p>)}
      <p>有人工估算依据 {items.filter(item => item.estimateBasis).length} 项，
        已列预计成本 {items.filter(item => item.cost).length} 项，待确认成本 {items.filter(item => !item.cost).length} 项。</p>
      {review.notes.map(text => <p key={text}>{text}</p>)}
      {review.notes.length > 0 && !selected && <p>可在对话中补充原文和计算依据，再核对对应需求。</p>}
    </details>}
    {selected && <span>正在查看历史评估。继续对话会基于当前评估。</span>}
  </div>;
}
