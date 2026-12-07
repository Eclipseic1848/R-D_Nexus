import { validCalendarDate } from '../../server/time.mjs';

export function workbenchDueDate(record: Record<string, unknown>, noticeDue?: string | null) {
  if (noticeDue === null) return undefined;
  return [noticeDue, record.internalDueOn, record.plannedEnd]
    .find((day): day is string => typeof day === 'string' && validCalendarDate(day));
}

export function workbenchDueText(due: string, today: string) {
  if (due < today) return '逾期 · ' + due;
  return due === today ? '今天到期' : due + ' 到期';
}

export const workbenchMessageLimit = 6000;
export const workbenchHistoryLimit = 8;

export type WorkBenchItem = {
  id: string;
  title: string;
  status: string;
  actionId?: string;
  actionLabel: string;
  actionEnabled: boolean;
  actionReason?: string;
  type: string;
  typeLabel: string;
  updatedAt: string;
  dueAt?: string;
};

export type WorkBenchData = {
  today: string;
  items: WorkBenchItem[];
  reminders: WorkBenchItem[];
};

export type WorkBenchTurn = {
  role: 'user' | 'assistant';
  message: string;
  reportSupplement?: string;
  itemIds?: string[];
  linkIds?: string[];
};

export type WorkBenchLink = { id: string; label: string; route: string; reportDraft?: { date: string; text: string } };

export type WorkBenchReply = {
  message: string;
  reportSupplement?: string;
  itemIds: string[];
  items: WorkBenchItem[];
  links: WorkBenchLink[];
};
