import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowRight, FileText, Link2, Paperclip, Sparkles } from 'lucide-react';
import { DetailButton } from '../components/DetailDialog.tsx';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';
import { api, dateText } from '../api/api';
import { workspaceRoute } from '../workspace/workspace-route.js';
import './requirement-analysis-origin.css';

const estimateFields = [
  ['people', '人员投入'],
  ['hours', '预计工时'],
  ['cost', '预计成本'],
];
const judgmentFields = [
  ['capability', '已有能力'],
  ['feasibility', '能否承接'],
  ['missingInformation', '待确认事项'],
];

function Attachment({ material }) {
  return <li className="rao-attachment">
    <div className="rao-attachment-heading">
      <span><Paperclip size={15} aria-hidden="true" />{material.name}</span>
      {material.downloadUrl && <a href={material.downloadUrl} download aria-label={`打开附件 ${material.name}`}><ArrowDownToLine size={14} aria-hidden="true" />打开附件</a>}
    </div>
    {material.excerpts?.length > 0 && <DetailButton title={material.name} label="提取内容"
      trigger={material.truncated ? '查看提取内容 · 部分内容' : '查看提取内容'}>
      <ul className="rao-quotes">{material.excerpts.map(excerpt => <li key={excerpt.id}>
        <small>{excerpt.location}</small>
        <blockquote>{excerpt.text}</blockquote>
      </li>)}</ul>
    </DetailButton>}
  </li>;
}

function Estimate({ assessment, field, label }) {
  const edited = assessment.editedFields?.includes(field);
  const evidence = edited ? [] : (assessment.evidence || []).filter(item => item.fields?.includes(field));
  return <div className="rao-estimate">
    <dt>{label}{edited && <small>人工确认</small>}</dt>
    <dd>
      <p>{assessment[field] || '待补充'}</p>
      {evidence.length > 0 && <DetailButton title={`${label}依据`} trigger={`查看${label}依据`}>
        <ul className="rao-quotes">{evidence.map((item, index) => <li key={`${item.sourceId}-${index}`}>
          <small>{[item.sourceName, item.locator].filter(Boolean).join(' · ')}</small>
          <blockquote>{item.quote}</blockquote>
        </li>)}</ul>
      </DetailButton>}
    </dd>
  </div>;
}

export function RequirementAnalysisOrigin({ recordId }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    api(`/records/${encodeURIComponent(recordId)}/analysis-origin`)
      .then(({ origin }) => { if (current) setResult({ recordId, origin }); })
      .catch(() => { if (current) setResult({ recordId, error: true }); });
    return () => { current = false; };
  }, [recordId, attempt]);

  if (result?.recordId !== recordId || (!result.origin && !result.error)) return null;
  const { origin } = result;
  const judgments = judgmentFields.filter(([field]) => origin?.assessment?.[field]);
  const groupedSources = origin?.feedbackSources || [];
  const groupedIds = new Set(groupedSources.map(source => source.id));
  const remainingMaterials = (origin?.materials || []).filter(material => !groupedIds.has(material.feedbackId));

  return <section className="bd-section rao-panel" aria-label="需求来源与估算依据">
    <header className="bd-section-heading">
      <h2><FileText size={17} aria-hidden="true" />需求来源与估算依据</h2>
      {(origin?.threadId || origin?.canManageSkillSource) && <div className="rao-actions">
        {origin.threadId && <a className="button" {...assistantPurposeProps('analysis.resume')} href={`#${encodeURIComponent(`analysis/${origin.threadId}`)}`}><Sparkles size={15} aria-hidden="true" />继续追问</a>}
        {origin.canManageSkillSource && <a className="button" href={'#' + workspaceRoute('skill-center', { source: recordId })}><Link2 size={15} aria-hidden="true" />关联到 Skill 中心</a>}
      </div>}
    </header>
    {result.error ? <div className="rao-content rao-error">
      <span role="alert">暂时无法读取分析来源</span>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
    </div> : <div className="rao-content">
      {origin.confirmedBy && origin.confirmedAt && <p className="muted">由 {origin.confirmedBy} 于 {dateText(origin.confirmedAt)} 确认</p>}
      {groupedSources.length ? <div>
        <h3>客户原话与原件</h3>
        {groupedSources.map(source => {
          const materials = origin.materials.filter(material => material.feedbackId === source.id);
          return <section className="rao-feedback" key={source.id}>
            <h4><a className="text-button" href={`#${encodeURIComponent('record/' + source.id)}`} target="_blank" rel="noreferrer"
              aria-label={`查看原反馈 ${source.title}（新标签页）`}>{source.title}<ArrowRight size={12} aria-hidden="true" /></a></h4>
            <blockquote className="rao-customer">{source.text}</blockquote>
            {materials.length > 0 && <ul className="rao-attachments">{materials.map(material => <Attachment key={material.id} material={material} />)}</ul>}
          </section>;
        })}
      </div> : origin.customerText && <div>
        <h3>客户原话</h3>
        <blockquote className="rao-customer">{origin.customerText}</blockquote>
      </div>}
      {remainingMaterials.length > 0 && <div>
        <h3>附件</h3>
        <ul className="rao-attachments">{remainingMaterials.map(material => <Attachment key={material.id} material={material} />)}</ul>
      </div>}
      {origin.assessmentRestricted && <p className="muted">本次估算含当前账号无权查看的依据。</p>}
      {origin.assessment && <div>
        <h3>投入估算</h3>
        <dl className="rao-estimates">{estimateFields.map(([field, label]) => <Estimate key={field} field={field} label={label} assessment={origin.assessment} />)}</dl>
        {origin.assessment.estimateBasis && <div className="rao-manual-basis">
          <h4>人工估算依据</h4>
          <p>{origin.assessment.estimateBasis}</p>
        </div>}
      </div>}
      {judgments.length > 0 && <div>
        <h3>承接判断</h3>
        <dl className="rao-judgments">{judgments.map(([field, label]) => <div key={field}>
          <dt>{label}</dt>
          <dd>{origin.assessment[field]}</dd>
        </div>)}</dl>
      </div>}
    </div>}
  </section>;
}
