import { ArrowUpRight } from 'lucide-react';

const actionLabels = {
  'version.review': '返回版本办理发布评审',
  'version.approve': '返回版本办理发布批准',
  'version.release': '返回版本登记发布',
  'version.release.confirm': '返回版本补登最终结果',
};
const resultLabels = { fail: '验证未通过', blocked: '验证受阻' };

export function releaseTestPlans(release) {
  const tests = release.tests || [];
  if (!release.plans) return [{ plan: release.plan, report: release.report, hasReport: release.checks?.report, tests }];
  const groups = new Map();
  for (const row of release.plans) {
    if (row.plan) groups.set(row.plan.id, { ...row, tests: [] });
  }
  for (const test of tests) groups.get(test.planId)?.tests.push(test);
  return [...groups.values()];
}

export function releaseTestStatus(test) {
  if (test.passed) return '验证通过';
  return test.result ? resultLabels[test.result.resultCode?.toLowerCase()] || '待复核验证' : '暂无有效验证结果';
}

export function VersionReleaseChecklist({ release, references, open }) {
  const checks = release.checks || {};
  const names = new Map(references.map(item => [item.id, item.name]));
  for (const revision of release.revisions) names.set(revision.id, revision.title);
  const link = (id, title) => <button type="button" className="aw-execution-link" onClick={() => open(id)}>{title}<ArrowUpRight size={12} /></button>;
  const record = (item, exists, missing = '尚未关联') => item ? <span className="aw-release-reference">
    {link(item.id, item.title)}{item.status && <small>{item.status}</small>}
  </span> : exists ? '已关联' : missing;
  const action = release.actions.find(item => item.applicable && actionLabels[item.id]);
  const renderDecision = ({ decision, activity, applicable }, existed) => decision || activity
    ? <div className="aw-release-references">{decision && record(decision)}{activity && record(activity)}{!applicable && <small>待按当前范围复核</small>}</div>
    : existed ? applicable ? '已办理' : '待按当前范围复核' : '尚未办理';
  return <section className="aw-execution" aria-label="发布检查清单">
    <header><h3>发布检查清单</h3><strong className={release.ready ? 'aw-release-ready' : 'aw-release-missing'}>{release.ready ? '发布材料已齐备' : '发布材料有缺项'}</strong></header>
    {release.issues.length > 0 && <section className="aw-execution-risk" aria-label="发布缺项">
      <h4>发布缺项</h4>
      <ul>{release.issues.map(({ code, label, sourceIds }, index) => <li key={`${code}:${sourceIds.join(',')}:${index}`}>
        <b>{label}</b>
        <div className="aw-release-references">{sourceIds.map(id => names.has(id) && <span key={id}>{link(id, names.get(id))}</span>)}</div>
      </li>)}</ul>
    </section>}
    <section className="aw-execution-risk" aria-label="基线与需求">
      <h4>基线与需求</h4>
      <dl className="aw-release-grid">
        <div><dt>冻结配置基线</dt><dd>{record(release.baseline, checks.baseline, '未齐备')}</dd></div>
        <div><dt>适用需求修订</dt><dd>{release.revisions.length ? release.revisions.map(item => <div key={item.id}>{record(item)}</div>) : record(null, checks.revisions)}</dd></div>
      </dl>
    </section>
    <section className="aw-execution-risk" aria-label="测试与验证">
      <h4>测试与验证</h4>
      {releaseTestPlans(release).map(({ plan, report, hasReport, tests }) => <div key={plan?.id || 'plan'} role="group" aria-label={plan?.title || '测试计划'}>
        <dl className="aw-release-grid">
          <div><dt>测试计划</dt><dd>{record(plan, checks.plan)}</dd></div>
          <div><dt>冻结测试报告</dt><dd>{record(report, hasReport, '未齐备')}</dd></div>
        </dl>
        {tests.length > 0 && <ul aria-label="计划用例与实际结果">{tests.map(test => <li key={`${test.revisionId}:${test.case.id}`}>
          <div className="aw-execution-record">{link(test.case.id, test.case.title)}<span>{releaseTestStatus(test)}</span></div>
          <dl className="aw-release-grid">
            {names.has(test.revisionId) && <div><dt>适用修订</dt><dd>{link(test.revisionId, names.get(test.revisionId))}</dd></div>}
            {test.result && <div><dt>验证结果</dt><dd>{record(test.result)}</dd></div>}
            {test.execution && <div><dt>测试执行</dt><dd>{record(test.execution)}</dd></div>}
          </dl>
        </li>)}</ul>}
      </div>)}
      {!release.tests.length && checks.tests && <p>已关联计划用例</p>}
    </section>
    <section className="aw-execution-risk" aria-label="缺陷与变更">
      <h4>缺陷与变更</h4>
      <dl className="aw-release-grid">
        <div><dt>阻塞缺陷</dt><dd>{release.defects.length ? release.defects.map(item => <div key={item.id}>{record(item)}</div>) : checks.defects ? '存在阻塞缺陷' : '无阻塞缺陷'}</dd></div>
        <div><dt>待审批变更</dt><dd>{release.changes.length ? release.changes.map(item => <div key={item.id}>{record(item)}</div>) : checks.changes ? '存在待审批变更' : '无待审批变更'}</dd></div>
      </dl>
    </section>
    <section className="aw-execution-risk" aria-label="发布评审与批准">
      <h4>发布评审与批准</h4>
      <dl className="aw-release-grid">
        <div><dt>发布评审</dt><dd>{renderDecision(release.review, checks.review)}</dd></div>
        <div><dt>发布批准</dt><dd>{renderDecision(release.approval, checks.approval)}</dd></div>
      </dl>
      <div className="aw-release-action">
        <button type="button" className="aw-execution-link" onClick={() => open(release.version.id)}>{actionLabels[action?.id] || '返回产品版本'}<ArrowUpRight size={12} /></button>
        {action?.enabled && <small>可办理 · {action.label}</small>}
      </div>
    </section>
  </section>;
}
