import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { expandSidebarGroup, openSidebarItem } from '../fixtures/sidebar.mjs';

test('经办人从 Skill 中心回看原轮、选择新会话的办理方法并管理账户关联', { timeout: 60_000 }, async t => {
  const skill = { id: 14, namespace: 'delivery', slug: 'check', displayName: '需求验收核对', summary: '检查验收条件',
    status: 'ACTIVE', hidden: false, publishedVersion: { id: 502, version: '2.0.0', status: 'PUBLISHED' } };
  let revoked = false;
  let canManageLifecycle = false;
  const registry = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.headers.authorization !== (revoked ? 'Bearer renewed' : 'Bearer member')) { res.writeHead(401).end(); return; }
    let data;
    if (url.pathname === '/api/cli/v1/auth/whoami') data = { handle: 'member', displayName: '需求经办人',
      capabilities: canManageLifecycle ? ['skill:read', 'skill:submit'] : ['skill:read'] };
    else if (url.pathname === '/api/web/skills' && url.searchParams.get('namespace') === 'delivery') {
      data = { items: skill.displayName.includes(url.searchParams.get('q') || '') ? [skill] : [] };
    } else if (url.pathname === '/api/v1/skills/delivery/check') data = { ...skill, canManageLifecycle };
    else if (url.pathname === '/api/web/skills/package-preview' && req.method === 'POST' && canManageLifecycle) {
      data = { name: 'check', displayName: '导入的验收核对', description: '检查验收原文', version: '2.1.0' };
    }
    else { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
  });
  await new Promise(ready => registry.listen(0, '127.0.0.1', ready));
  t.after(() => new Promise(resolve => { registry.close(resolve); registry.closeAllConnections(); }));
  const hubUrl = 'http://127.0.0.1:' + registry.address().port;
  const password = randomBytes(18).toString('hex');
  const user = { username: 'skill.user', name: '研枢经办人' };
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  for (const enabled of [false, true]) {
    const app = createApp({ filename: ':memory:', initialAdmin: user, initialPassword: password,
      skillHub: enabled ? { url: hubUrl, namespace: 'delivery', tokenKey: randomBytes(32).toString('hex') } : undefined });
    const recordId = 'REQ-SKILL';
    if (enabled) {
      app.store.save([{ id: recordId, type: 'Requirement', data: { nameZh: '巡检验收需求' } }]);
      app.store.saveThread(user.username, { id: 'source-chat', kind: 'requirement-analysis', title: '巡检验收需求',
        updatedAt: '2026-12-01T02:13:00Z', materials: [], savedItems: { criteria: { recordId } }, messages: [
          { id: 'question', role: 'user', content: '请核对巡检验收条件。', createdAt: '2026-12-01T02:10:00Z' },
          { id: 'skill-reply', role: 'assistant', content: '已核对巡检验收条件。', createdAt: '2026-12-01T02:11:00Z',
            skillLoads: [{ id: 'skillhub-14-501', name: skill.displayName, version: '1.0.0' }] },
          { id: 'follow-up', role: 'user', content: '验收由谁签字？', createdAt: '2026-12-01T02:12:00Z' },
          { id: 'last-reply', role: 'assistant', content: '请项目负责人签字。', createdAt: '2026-12-01T02:13:00Z' },
        ] });
      app.store.saveAnalysisOrigin(recordId, { threadId: 'source-chat', itemId: 'criteria', username: user.username });
      app.store.db.prepare('INSERT INTO analysis_learning VALUES (?,?,?,?,?,?,?,?)').run('method', user.username,
        'source-chat', recordId, 'published', 1, new Date().toISOString(), JSON.stringify({ recordId, skill: { id: 'criteria-v1' } }));
    }
    await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
    t.after(() => closeBrowserApp(app));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    const page = await returningUserPage(browser, app);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expandSidebarGroup(page, '平台能力');
    if (!enabled) {
      assert.equal(await page.getByRole('button', { name: 'Skill 中心' }).count(), 0);
      await page.goto(origin + '/#skill-center');
      await page.getByText('当前账号无法打开此页面').waitFor();
      await page.close();
      continue;
    }
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    await page.getByLabel('个人令牌').fill('member');
    await page.getByRole('button', { name: '关联账户' }).click();
    await page.getByRole('heading', { name: skill.displayName }).waitFor();
    assert.equal(await page.getByRole('link', { name: '我的收藏' }).getAttribute('href'), hubUrl + '/dashboard/stars');
    assert.equal(await page.getByRole('button', { name: '关联来源' }).count(), 0);
    assert.equal(await page.getByText('导入 SKILL.md', { exact: true }).count(), 0);
    const recent = page.getByRole('region', { name: '近期使用' });
    await recent.getByText('需求验收核对 · 1.0.0', { exact: true }).waitFor();
    await recent.getByRole('link', { name: '巡检验收需求' }).click();
    await page.waitForURL('**/#analysis/source-chat?turn=skill-reply');
    const messages = page.getByRole('log', { name: '对话消息' });
    await messages.getByText('请项目负责人签字。', { exact: true }).waitFor();
    await messages.locator('article:focus').getByText('已核对巡检验收条件。', { exact: true }).waitFor();
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    await page.getByRole('searchbox').fill('无匹配');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByText('没有找到匹配的办理方法。').waitFor();
    await page.getByRole('button', { name: '清除搜索' }).click();
    await page.getByRole('button', { name: '在需求分析中使用' }).click();
    const selected = page.getByRole('combobox', { name: '办理方法' });
    await selected.locator('option', { hasText: skill.displayName }).waitFor({ state: 'attached' });
    assert.equal(await selected.inputValue(), '14/delivery/check');
    await page.goto(origin + '/#skill-center?source=' + recordId);
    await page.getByRole('button', { name: '关联来源', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '请由该技能的维护人关联来源需求' }).waitFor();
    canManageLifecycle = true;
    const claimReceipt = page.waitForResponse(response => response.url().endsWith('/api/skill-center/source'));
    await page.getByRole('button', { name: '关联来源', exact: true }).click();
    const claim = await claimReceipt;
    assert.ok(claim.ok(), await claim.text());
    await page.getByRole('status').filter({ hasText: '关联到来源需求' }).waitFor();
    assert.equal(app.store.db.prepare('SELECT recordId FROM skillhub_sources WHERE skillHubId=?').get('14').recordId, recordId);
    await page.getByText('导入 SKILL.md', { exact: true }).click();
    await page.getByLabel('或粘贴 SKILL.md 内容').fill('---\nname: check\ndescription: 检查验收原文\nversion: 2.1.0\n---\n\n核对交付物与出处。');
    await page.getByRole('button', { name: '核对导入内容' }).click();
    await page.getByRole('heading', { name: '导入的验收核对' }).waitFor();
    assert.equal(await page.getByRole('link', { name: '到 SkillHub 提交技能包' }).getAttribute('href'), hubUrl + '/dashboard/publish');
    assert.equal(await page.getByRole('link', { name: '下载已核对的技能包' }).getAttribute('download'), 'check.zip');
    revoked = true;
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    await page.getByRole('alert').filter({ hasText: '个人令牌' }).waitFor();
    await page.getByRole('button', { name: '更新个人令牌' }).click();
    await page.getByLabel('个人令牌').fill('renewed');
    await page.getByRole('button', { name: '关联账户' }).click();
    await page.getByRole('heading', { name: skill.displayName }).waitFor();
    await page.getByRole('button', { name: '解除关联' }).click();
    await page.getByLabel('个人令牌').waitFor();
    await page.close();
  }
});
