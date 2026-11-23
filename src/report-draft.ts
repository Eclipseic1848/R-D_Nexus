export function resolveWorkReportDate(initialDate: string | undefined, state: unknown, accountId: string, today: string) {
  if (initialDate) return initialDate;
  const previous = (state as { workReport?: { accountId?: string; date?: string } } | null)?.workReport;
  return previous?.accountId === accountId && typeof previous.date === 'string' ? previous.date : today;
}

export function readDraft<T>(key: string): T | undefined {
  try {
    const value = sessionStorage.getItem(key);
    return value === null ? undefined : JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

export function writeDraft<T>(key: string, value?: T) {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 浏览器禁止暂存时，页面仍可以使用服务端保存。
  }
}
