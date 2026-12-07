import { completedApplicationStatuses } from './application-preparation.ts';
import { validCalendarDate } from '../../shared/time/time.mjs';

type Row = { id: string; type: string; frozen?: boolean; archived?: boolean; deleted?: boolean; data: Record<string, unknown> };
const submitted = new Set(['已提交', '待补正', '审查中']);
const finished = new Set([...completedApplicationStatuses, '已办结', '部分到账']);

export function applicationReminders(readable: Row[]) {
  const live = readable.filter(item => !item.archived && !item.deleted);
  const byId = new Map(live.map(item => [item.id, item]));
  const receipts = new Map<string, Row>();
  const replyDates = new Map<string, string>();
  for (const item of live) {
    if (item.type === 'ExaminationRound' && byId.get(String(item.data.currentStatus))?.data.nameZh === '待答复') {
      const id = String(item.data.examinationCase), due = item.data.replyDueOn;
      const prior = replyDates.get(id);
      if (typeof due === 'string' && validCalendarDate(due) && (!prior || due < prior)) replyDates.set(id, due);
    }
    if (item.type !== 'FilingSubmission' || !item.frozen || !item.data.receiptNumber || !item.data.submittedAt) continue;
    const id = String(item.data.submissionFor);
    const prior = receipts.get(id);
    if (!prior || Date.parse(String(item.data.submittedAt)) > Date.parse(String(prior.data.submittedAt))) receipts.set(id, item);
  }
  return live.flatMap(application => {
    if (application.type !== 'ApplicationCase') return [];
    const stage = String(byId.get(String(application.data.currentStatus))?.data.nameZh || '');
    if (finished.has(stage)) return [];
    const subject = byId.get(String(application.data.applicationSubject));
    const program = subject?.type === 'FundingProgram' ? subject : undefined;
    const funding = !!program || (!subject && /资金|荣誉/u.test(String(application.data.applicationKind || '')));
    const receipt = receipts.get(application.id);
    const filed = !!receipt || submitted.has(stage);
    return [{ application, stage, program, receipt, replyDue: replyDates.get(application.id),
      followUp: funding && filed, internalDue: !filed || (!!subject && !funding) }];
  });
}
