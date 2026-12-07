import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';

export function InspectionEvidence({ rectification, open }) {
  const link = item => <button type="button" className="aw-execution-link" onClick={() => open(item.id)}>{item.title}<ArrowUpRight size={12} /></button>;
  const { finding, inspection, affected, evidence } = rectification;
  return <section className="aw-execution" aria-label="巡检发现与依据">
    <header><h3>巡检发现与依据</h3><small>{finding.status}</small></header>
    <div className="aw-execution-risk">
      {link(finding)}
      {finding.description && finding.description !== finding.title && <p>{finding.description}</p>}
      <dl className="aw-release-grid">
        <div><dt>原巡检</dt><dd>{link(inspection)}</dd></div>
        {affected.length > 0 && <div><dt>受影响对象</dt><dd className="aw-release-references">{affected.map(item => <span key={item.id}>{link(item)}</span>)}</dd></div>}
      </dl>
    </div>
    {evidence.length > 0 && <section className="aw-execution-risk" aria-label="原巡检证据">
      <h4>原巡检证据</h4>
      <ul>{evidence.map(item => <li key={item.id}>{link(item)}{item.description && <p>{item.description}</p>}</li>)}</ul>
    </section>}
    {rectification.supplements?.length > 0 && <section className="aw-execution-risk" aria-label="经办人补充与修改要求">
      <h4>经办人补充与修改要求</h4><ul>{rectification.supplements.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </section>}
  </section>;
}

export function InspectionRectificationForm({ rectification, formId, busy, onSubmit }) {
  const projects = rectification.projects.filter(item => item.owners.length);
  const [projectId, setProjectId] = useState(rectification.assignment?.projectId || (projects.length === 1 ? projects[0].id : ''));
  const project = projects.find(item => item.id === projectId);
  const { title, requirements, verification } = rectification.recommendation;
  return <form id={formId} className="aw-execution-follow-up" aria-label="整改与复验草稿" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSubmit({ followUp: {
      projectId, ownerId: fields.get('ownerId'), plannedEnd: fields.get('plannedEnd'),
      title: fields.get('title'), requirements: fields.get('requirements'), verification: fields.get('verification'),
    } });
  }}>
    <fieldset className="aw-capability-fields" disabled={busy}>
      <label className="aw-field aw-field-wide"><span>整改任务名称</span><input aria-label="整改任务名称" name="title" defaultValue={title} maxLength={160} required /></label>
      <label className="aw-field aw-field-wide"><span>整改要求</span><textarea aria-label="整改要求" name="requirements" rows={3} defaultValue={requirements} maxLength={2000} required /></label>
      <label className="aw-field aw-field-wide"><span>复验事项</span><textarea aria-label="复验事项" name="verification" rows={3} defaultValue={verification} maxLength={2000} required /></label>
      <label className="aw-field aw-field-wide"><span>承接项目</span><select name="projectId" aria-label="承接项目" value={projectId} required onChange={event => setProjectId(event.target.value)}>
        <option value="">请选择项目</option>{projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <label className="aw-field"><span>整改负责人</span><select key={projectId} aria-label="整改负责人" name="ownerId" defaultValue={rectification.assignment?.ownerId || ''} required>
        <option value="">请选择负责人</option>{project?.owners.map(owner => <option key={owner.id} value={owner.id}>{owner.title}</option>)}
      </select></label>
      <label className="aw-field"><span>完成期限</span><input aria-label="完成期限" name="plannedEnd" type="date" defaultValue={rectification.assignment?.plannedEnd || ''} required /></label>
    </fieldset>
  </form>;
}
