import { useEffect, useState, type ComponentType, type ReactNode } from 'react';

type PageModule<P> = { default: ComponentType<P> };

// 页面要在挂载后读取业务数据。代码块到达就挂载，避免等待 Suspense 的重试间隔。
export function loadPage<P extends object>(load: () => Promise<PageModule<P>>) {
  let loaded: PageModule<P> | undefined;
  return function WorkspacePage({ fallback, ...props }: P & { fallback: ReactNode }) {
    const [page, setPage] = useState<PageModule<P> | { error: unknown } | undefined>(() => loaded);
    useEffect(() => {
      if (page) return;
      let active = true;
      load().then(module => {
        loaded = module;
        if (active) setPage(module);
      }, error => {
        if (active) setPage({ error });
      });
      return () => { active = false; };
    }, [page]);
    if (!page) return fallback;
    if ('error' in page) throw page.error;
    const Page = page.default;
    return <Page {...props as P} />;
  };
}
