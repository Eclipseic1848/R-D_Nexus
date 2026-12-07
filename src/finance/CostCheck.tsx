import { ArrowUpRight } from 'lucide-react';
import type { CostCheckCandidates, CostCheckResult } from '../../server/finance/cost-check.ts';

type OpenRecord = (id: string) => void;
const currencyNumber = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 });
const money = (value: number | null, currency: string) => value == null ? '未登记' : `${currencyNumber.format(value)} ${currency}`;
const unitLabel = (unit: string) => unit === 'person-hour' ? '人时' : unit;

export function CostCheckInput({ choices, budgetId, busy, change, open }: {
  choices: CostCheckCandidates;
  budgetId: string;
  busy: boolean;
  change: (budgetId: string) => void;
  open: OpenRecord;
}) {
  if (choices.budgets.length === 0) return <div className="aw-field-wide">
    <p className="aw-adjustment-note" role="status">暂无已确认的人工预算。</p>
    {choices.pendingBudgets.length > 0 && <div className="aw-release-references">
      <small>以下预算待确认，可打开核对后再返回：</small>
      {choices.pendingBudgets.map(budget => <span key={budget.id}>
        <RecordLink item={budget} open={open} /><small>{budget.status}</small>
      </span>)}
    </div>}
  </div>;
  return <label className="aw-field"><span>已确认预算</span><select aria-label="已确认预算" value={budgetId} disabled={busy} onChange={event => change(event.target.value)}>
    {!choices.defaultBudgetId && <option value="">请选择预算</option>}
    {choices.budgets.map(budget => <option key={budget.id} value={budget.id}>{[budget.title, budget.period?.title, money(budget.amount, budget.currency)].filter(Boolean).join(' · ')}</option>)}
  </select></label>;
}

function RecordLink({ item, open }: { item: { id: string; title: string }; open: OpenRecord }) {
  return <button type="button" className="aw-execution-link" onClick={() => open(item.id)}>{item.title}<ArrowUpRight size={12} /></button>;
}

export function CostCheck({ check, references, open }: {
  check: CostCheckResult;
  references: { id: string; name: string }[];
  open: OpenRecord;
}) {
  const { budget, period, rows, issues, hours, actualAmount, difference } = check;
  const names = new Map(references.map(item => [item.id, item.name]));
  const currency = budget?.currency ?? '';
  return <section className="aw-execution" aria-label="投入成本核对结果">
    <header><h3>投入成本核对结果</h3></header>
    {budget && <section className="aw-execution-risk" aria-label="预算与成本差额">
      <dl className="aw-release-grid">
        <div><dt>已确认预算</dt><dd><RecordLink item={budget} open={open} /></dd></div>
        {period && <div><dt>预算期间</dt><dd><RecordLink item={period} open={open} /> {period.start && period.end && <small>{period.start} 至 {period.end} 前</small>}</dd></div>}
        <div><dt>预算金额</dt><dd>{money(budget.amount, currency)}</dd></div>
        <div><dt>已确认工时</dt><dd>{hours == null ? '待核对' : `${decimal.format(hours)} 人时`}</dd></div>
        <div><dt>折算人工成本</dt><dd>{actualAmount == null ? '待核算' : money(actualAmount, currency)}</dd></div>
        <div><dt>成本差额（折算人工成本 − 预算）</dt><dd>{difference == null ? '待核算' : money(difference, currency)}</dd></div>
        <div><dt>核算口径</dt><dd>{[budget.taxBasis, budget.accountingBasis].filter(Boolean).join(' · ')}</dd></div>
      </dl>
    </section>}
    {rows.length > 0 && <section className="aw-execution-risk" aria-label="工时与费率">
      <h4>工时与费率</h4>
      <ul>{rows.map(row => <li key={row.log.id}>
        <div className="aw-execution-record"><RecordLink item={row.log} open={open} /><small>{row.reportedDate}</small></div>
        <dl className="aw-release-grid">
          {row.task && <div><dt>任务</dt><dd><RecordLink item={row.task} open={open} /></dd></div>}
          {row.person && <div><dt>填报人</dt><dd><RecordLink item={row.person} open={open} /></dd></div>}
          {row.hours != null && <div><dt>日报工时</dt><dd>{decimal.format(row.hours)} {unitLabel(row.effortUnit)}</dd></div>}
          {row.rate && <>
            <div><dt>适用费率</dt><dd><RecordLink item={row.rate} open={open} /></dd></div>
            <div><dt>费率版本</dt><dd>{row.rate.revisionId || `第 ${row.rate.version} 版`}</dd></div>
            <div><dt>计价标准</dt><dd>{row.rate.unitPrice == null ? '未登记' : `${decimal.format(row.rate.unitPrice)} ${row.rate.currency} / ${unitLabel(row.rate.unitCode)}`}</dd></div>
          </>}
          {row.amount != null && <div><dt>折算成本</dt><dd>{money(row.amount, currency)}</dd></div>}
        </dl>
      </li>)}</ul>
    </section>}
    {issues.length > 0 && <section className="aw-execution-risk" aria-label="待核对事项">
      <h4>待核对事项</h4><ul>{issues.map((issue, index) => <li key={`${issue.code}:${index}`}>{issue.label}
        <div className="aw-release-references">{issue.sourceIds.map(id => {
          const title = names.get(id);
          return title ? <RecordLink key={id} item={{ id, title }} open={open} /> : null;
        })}</div>
      </li>)}</ul>
    </section>}
  </section>;
}
