// 只登记有固定路径的查询入口，路径参数和业务内容不进入日志。
const pages = ['annual', 'assistant', 'workbench', 'wence', 'work-reports', 'governance-review', 'indicator-inquiry', 'weekly-review/department'] as const;
export type Reading = typeof pages[number];
export function readingPage(path: string) {
  return pages.find(page => path === '/api/' + page);
}
