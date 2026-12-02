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
