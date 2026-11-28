export type TourClose = 'complete' | 'skip' | 'skip-all' | 'dismiss';

const sessionChoices = new Map<string, string>();

export function progressKey(user: string, role: string, page?: string) {
  return 'rd-nexus:onboarding:' + JSON.stringify(page === undefined ? [user, role] : [user, role, page]);
}

export function hasSeenTour(user: string, role: string, page: string) {
  return [progressKey(user, role), progressKey(user, role, page)].some(key => {
    try { return !!localStorage.getItem(key) || sessionChoices.has(key); }
    catch { return sessionChoices.has(key); }
  });
}

export function rememberTour(user: string, role: string, page: string, reason: TourClose) {
  const key = progressKey(user, role, reason === 'skip-all' ? undefined : page);
  try {
    if (localStorage.getItem(key) !== 'complete') localStorage.setItem(key, reason);
  } catch {
    if (sessionChoices.get(key) !== 'complete') sessionChoices.set(key, reason);
  }
}
