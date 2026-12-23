import { useState } from 'react';
import { DetailButton } from '../components/DetailDialog.tsx';
import { ArrowRight, CheckCircle2, FileText, Flag } from 'lucide-react';
import { qualitySummary, financialGroups, applicationCasesFor } from './metrics';
import { isA, titleOf } from '../api/api';

const qualityPlans = (records, record) => records.filter(plan => plan.type === 'TestPlan' && !plan.archived && !plan.deleted
  && (!record || plan.id === record.id || (record.type === 'ProductVersion' && [].concat(plan.data.targetsVersion || []).includes(record.id))));

export function hasRecordInsights(route, record, records, catalog) {
  if (!record) return false;
  if (route === 'D09') return financialGroups(records, record).length > 0;
  if (route === 'D07') return applicationCasesFor(records, record).length > 0;
  if (route === 'D04' && isA(catalog, record.type, 'Project')) return true;
  return (route === 'D05' || record.type === 'ProductVersion') && qualityPlans(records, record).length > 0;
}

function FinanceInsights({ record, records, open, catalog }) {
  const groups = financialGroups(records, record);
  if (!groups.length) return null;
  const byId = new Map(records.map(item => [item.id, item]));
  const amountText = value => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const scopeLabel = (id, field) => id ? (byId.has(id) ? titleOf(byId.get(id)) : `${field}记录不可查看`) : `${field}未填写`;
  return <section className="panel">
    <div className="panel-title"><div><h2>投入与核算口径</h2><p>按归属、统计期间、币种与核算口径分组</p></div></div>
    <div className="finance-groups">{groups.map(group => <DetailButton key={group.key} className="finance-group"
      title={`${catalog.classes[group.type]?.name} · ${amountText(group.amount)} ${group.currency}`} label="组成记录"
      trigger={<>
        <span>{catalog.classes[group.type]?.name}</span>
        <b>{amountText(group.amount)} <small>{group.currency}</small></b>
        <span>{scopeLabel(group.owner, '归属')} · {scopeLabel(group.period, '期间')}</span>
        <span>{[group.tax, group.basis, `${group.records.length} 条组成记录`].filter(Boolean).join(' · ')}</span>
      </>}>
      <p>{scopeLabel(group.owner, '归属')} · {scopeLabel(group.period, '期间')} · {group.records.length} 条组成记录</p>
      <ul className="finance-records">{group.records.map(item => <li key={item.id}>
        <button type="button" className="link" onClick={() => open(item.id)}>{titleOf(item)}</button>
        <span>{Number.isFinite(item.data.amount) ? `${amountText(item.data.amount)} ${group.currency}` : '金额未填写'}</span>
      </li>)}</ul>
    </DetailButton>)}</div>
  </section>;
}

export function DomainInsights({ route, record, records, status, open, catalog }) {
  const plans = qualityPlans(records, record);
  const [planId, setPlanId] = useState('');
  const summary = qualitySummary(records, plans.find(p => p.id === planId)?.id || plans[0]?.id);
  if ((route === 'D05' || record?.type === 'ProductVersion') && summary) return <section className="panel quality-overview"><div className="panel-title"><div><h2>{record?.type === 'TestPlan' ? '测试计划统计' : '版本质量工作台'}</h2><p>按计划用例去重，采用每个用例的最新结果</p></div><select aria-label="质量统计计划" value={summary.plan.id} onChange={e => setPlanId(e.target.value)}>{plans.map(p => <option value={p.id} key={p.id}>{titleOf(p)}</option>)}</select></div><div className="quality-stats">{[['计划用例', summary.total], ['已执行', summary.executed], ['通过', summary.passed], ['失败', summary.failed], ['阻塞', summary.blocked], ['未执行', summary.notRun], ['执行覆盖率', summary.coverage == null ? '不适用' : `${(summary.coverage * 100).toFixed(1)}%`], ['执行通过率', summary.passRate == null ? '不适用' : `${(summary.passRate * 100).toFixed(1)}%`]].map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div><div className="quality-cases">{summary.rows.map(row => <button key={row.id} onClick={() => open(row.result?.id || row.id)}><span className={`result-dot ${row.code}`} /><span>{titleOf(records.find(r => r.id === row.id))}</span><b>{{ pass: '通过', fail: '失败', blocked: '阻塞', notrun: '未执行' }[row.code] || '待核对'}</b><ArrowRight size={13} /></button>)}</div></section>;
  if (route === 'D04' && (!record || isA(catalog, record.type, 'Project'))) {
    const tasks = records.filter(task => isA(catalog, task.type, 'Task') && !task.archived && !task.deleted
      && (!record || task.data.taskInProject === record.id));
    const columns = [['待安排', ['草稿', '待处理', '待开始', '已安排']], ['进行中', ['进行中', '执行中', '处理中']], ['待处理异常', ['已阻塞', '待返工', '待验收']], ['已完成', ['已完成', '已关闭']]];
    return <section className="panel"><div className="panel-title"><div><h2>项目执行看板</h2></div><Flag size={20} /></div><div className="kanban-board">{columns.map(([name, states]) => <div key={name}><h3>{name}<span>{tasks.filter(t => states.includes(status(t))).length}</span></h3>{tasks.filter(t => states.includes(status(t))).map(t => <button key={t.id} title={'编号 ' + t.id} onClick={() => open(t.id)}><b>{titleOf(t)}</b><span>{t.data.plannedEnd || '期限待安排'}<ArrowRight size={12} /></span></button>)}</div>)}</div></section>;
  }
  if (route === 'D09') return <FinanceInsights record={record} records={records} open={open} catalog={catalog} />;
  if (route === 'D07') {
    const cases = applicationCasesFor(records, record);
    if (!cases.length) return null;
    return <section className="panel"><div className="panel-title"><div><h2>成果办理进展</h2><p>材料、审查、费用及证书沿同一申报事项追溯</p></div></div><div className="case-overview">{cases.map(r => <button key={r.id} onClick={() => open(r.id)}><FileText size={25} /><div><b>{titleOf(r)}</b><p>{r.data.applicationKind || '成果申报'} · 内部期限 {r.data.internalDueOn || '待安排'}</p></div><span>{status(r)}</span><ArrowRight size={15} /></button>)}</div></section>;
  }
  if (route === 'work') {
    const logs = records.filter(r => r.type === 'WorkLog');
    const hours = logs.filter(r => ['hour', 'person-hour'].includes(r.data.effortUnit)).reduce((sum, r) => sum + (r.data.effortValue || 0), 0);
    return <section className="work-summary"><CheckCircle2 size={23} /><div><b>工作记录与任务关联</b><p>{logs.length} 份记录 · 已登记 {hours} 小时实际投入</p></div></section>;
  }
  return null;
}
