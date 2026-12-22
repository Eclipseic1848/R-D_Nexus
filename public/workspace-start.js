// 与工作区按模块读取使用相同的首屏地址，避免完整数据和模块数据各下载一次。
const preload = document.createElement('link');
preload.rel = 'preload';
preload.as = 'fetch';
preload.crossOrigin = 'anonymous';
preload.href = '/api/state?includeCatalog=1&includeAudit=0&compactKnowledge=1';
const entry = /^#(D0[1-9]|D1[01]|work|home)(?:[/?]|%2F|%3F|$)/.exec(location.hash);
if (entry) preload.href += '&module=' + entry[1];
else if (!location.hash || /^#(?:analysis|project-planning|product-version-planning)(?:[/?]|%2F|%3F|$)/.test(location.hash)) preload.href += '&module=D02';
else if (!/^#work-report(?:\/|%2F)log(?:[/?]|%2F|%3F|$)/.test(location.hash)
  && /^#(?:inbox|wence|personal-memory|skill-center|feedback-admin|workbench|knowledge-library|indicator-inquiry|work-report|audit)(?:[/?]|%2F|%3F|$)/.test(location.hash)) preload.href += '&module=navigation';
document.head.append(preload);

window.addEventListener('error', event => {
  if (event.target !== window && !event.target?.matches?.('script[type="module"]')) return;
  const start = document.getElementById('workspace-start');
  if (!start) return;
  start.querySelector('p').textContent = '暂时无法打开研枢，请检查网络后重试。';
  const retry = start.querySelector('a');
  retry.href = window.location.href;
  retry.hidden = false;
  retry.onclick = event => {
    event.preventDefault();
    window.location.reload();
  };
}, true);
