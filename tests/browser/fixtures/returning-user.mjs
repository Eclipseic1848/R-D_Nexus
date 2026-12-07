import { progressKey } from '../../../src/onboarding/progress.ts';

export async function returningUserPage(client, app, options) {
  const page = await client.newPage(options);
  const keys = app.store.accounts().map(({ id, role }) => progressKey(id, role));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  // 业务回归用已选择「跳过全部引导」的账号；首次使用由引导专项测试覆盖。
  await page.addInitScript(({ site, choices }) => {
    if (location.origin === site) {
      for (const key of choices) localStorage.setItem(key, 'skip-all');
    }
  }, { site: origin, choices: keys });
  return page;
}
