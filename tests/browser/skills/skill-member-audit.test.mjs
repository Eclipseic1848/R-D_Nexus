import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { passwordCredentials } from '../../../server/storage/store.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('员工在窄屏用键盘搜索、收藏、回查和就地恢复读取', { timeout: 45000 }, async t => {
  const password = randomBytes(18).toString('hex');
  const employee = { username: 'qa.skill.member', name: '验证员工', role: 'member', personId: 'SKILL-AUDIT-MEMBER' };
  const skill = { id: 7, namespace: 'delivery', slug: 'inspection-check', displayName: '巡检工单验收核对',
    summary: '核对关单原件与签字条件。', version: '1.1.0', versionId: 21, assistantScopes: ['analysis'] };
  const recent = { threadId: 'member-skill-history', messageId: 'skill-review', skillId: 'skillhub-7-20',
    name: skill.displayName, version: '1.0.0', title: '巡检来源需求回查', time: '2026-12-01T02:11:00Z' };
  const markdown = '## 验收清单\n\n[原件检查说明](https://example.invalid/reference)\n\n'
    + '| 首次提交材料和对应附件编号 | 退回修改要求与负责人复核结果 | 关单签字及正式归档日期 |\n'
    + '| --- | --- | --- |\n| 工单原件完整 | 复核通过 | 已签字 |';
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'qa.skill.audit', name: '验证维护人' },
    initialPassword: password, skillHub: { url: 'http://127.0.0.1:9', namespace: 'delivery', readToken: 'fixture-read' } });
  app.store.save([{ id: employee.personId, type: 'Person', data: { nameZh: employee.name } }]);
  app.store.saveAccount({ ...employee, expiresAt: null, managementOrgId: null, active: true }, await passwordCredentials(password));
  app.store.saveThread(employee.username, { id: recent.threadId, kind: 'requirement-analysis', title: recent.title,
    updatedAt: recent.time, materials: [], messages: [
      { id: 'question', role: 'user', content: '请核对巡检验收条件。', createdAt: recent.time },
      { id: recent.messageId, role: 'assistant', content: '原件和签字已核对。', createdAt: recent.time,
        skillLoads: [{ id: recent.skillId, name: skill.displayName, version: recent.version }] },
    ] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeBrowserApp(app));
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app, { viewport: { width: 390, height: 844 } });
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  let starred = false, detailAttempts = 0, selectionAttempts = 0;
  await page.route(/\/api\/skill-center(?:[/?]|$)/, async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith('/detail')) {
      if (++detailAttempts === 1) return route.fulfill({ status: 503, json: { error: '暂时无法读取技能详情。' } });
      return route.fulfill({ json: { skill, body: markdown, starred, lifecycle: null } });
    }
    if (pathname.endsWith('/selection')) {
      if (++selectionAttempts === 1) return route.fulfill({ status: 503, json: { error: '暂时无法读取所选办理方法。' } });
      return route.fulfill({ json: { skill } });
    }
    if (pathname.endsWith('/star')) {
      starred = route.request().method() === 'PUT';
      return route.fulfill({ json: { starred } });
    }
    const favorites = searchParams.has('favorite'), query = searchParams.get('q') || '';
    return route.fulfill({ json: { skills: (!favorites || starred) && skill.displayName.includes(query) ? [{ ...skill, starred }] : [],
      assistantOptions: [{ id: 'analysis', label: '需求分析' }], hasFavorites: starred,
      ...(favorites && { recent: [recent] }) } });
  });
  const press = async control => { await control.focus(); await page.keyboard.press('Enter'); };
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(employee.username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await press(page.getByRole('button', { name: '打开导航' }));
  await openSidebarItem(page, '平台能力', 'Skill 中心');

  const search = page.getByRole('searchbox');
  await search.fill('无匹配项');
  await search.press('Enter');
  await page.getByRole('status').filter({ hasText: '没有找到匹配的办理方法' }).waitFor();
  assert.equal(await search.evaluate(input => input === document.activeElement), true);
  await press(page.getByRole('button', { name: '清除搜索' }));
  assert.equal(await search.evaluate(input => input === document.activeElement), true);
  await search.fill('巡检');
  await search.press('Enter');
  await page.getByRole('status').filter({ hasText: '本页找到 1 项办理方法' }).waitFor();
  await press(page.getByRole('button', { name: '收藏并启用：' + skill.displayName, exact: true }));
  assert.equal(await page.getByRole('button', { name: '取消收藏：' + skill.displayName, exact: true }).getAttribute('aria-pressed'), 'true');
  await press(page.getByRole('button', { name: '我的技能', exact: true }));
  await page.waitForURL(url => decodeURIComponent(url.hash) === '#skill-center?favorite=1');
  await page.waitForFunction(() => document.querySelector('.skill-search input')?.value === '');
  const title = page.getByRole('heading', { name: '已收藏的办理方法' });
  const history = page.getByRole('region', { name: '近期使用' });
  const favoritePosition = await title.boundingBox(), historyPosition = await history.boundingBox();
  assert.ok(favoritePosition.y < historyPosition.y);
  // 先切到广场再返回取消结果，广场保留在架条目，仅移除星标。
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/skill-center/star', async route => {
    held.resolve();
    await release.promise;
    await route.fallback();
  }, { times: 1 });
  await press(page.getByRole('button', { name: '取消收藏：' + skill.displayName, exact: true }));
  await held.promise;
  await press(page.getByRole('button', { name: '技能广场', exact: true }));
  await page.getByRole('heading', { name: skill.displayName, exact: true }).waitFor();
  release.resolve();
  const star = page.getByRole('button', { name: '收藏并启用：' + skill.displayName, exact: true });
  await star.waitFor();
  assert.equal(await star.getAttribute('aria-pressed'), 'false');
  await press(star);
  await page.getByRole('button', { name: '取消收藏：' + skill.displayName, exact: true }).waitFor();
  await press(page.getByRole('button', { name: '我的技能', exact: true }));
  await history.waitFor();
  await press(page.getByRole('button', { name: '取消收藏：' + skill.displayName, exact: true }));
  await page.getByRole('status').filter({ hasText: '已取消收藏' }).waitFor();
  await page.getByRole('status').filter({ hasText: '还没有收藏办理方法' }).waitFor();
  assert.equal(await title.evaluate(heading => heading === document.activeElement), true);
  await press(history.getByRole('link', { name: recent.title }));
  await page.waitForURL('**/#analysis/' + recent.threadId + '?turn=' + recent.messageId);
  await page.locator('article:focus').getByText('原件和签字已核对。').waitFor();

  await press(page.getByRole('button', { name: '打开导航' }));
  await openSidebarItem(page, '平台能力', 'Skill 中心');
  const trigger = page.getByRole('button', { name: '查看技能详情' });
  await press(trigger);
  const detail = page.getByRole('dialog', { name: '技能详情' });
  await press(detail.getByRole('button', { name: '重新读取详情' }));
  assert.equal(await detail.getByRole('link', { name: '原件检查说明' }).getAttribute('href'), 'https://example.invalid/reference');
  const table = detail.getByRole('region', { name: '办理方法表格' });
  assert.equal(await table.getByRole('columnheader').count(), 3);
  assert.equal(await table.getByRole('cell', { name: '已签字' }).count(), 1);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await detail.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 844);
    const dimensions = await table.evaluate(node => ({
      tableScroll: node.scrollWidth, tableWidth: node.clientWidth, pageScroll: document.documentElement.scrollWidth,
    }));
    assert.ok(dimensions.pageScroll <= width, '宽表格不应撑开整页');
    if (dimensions.tableScroll > dimensions.tableWidth) {
      await table.focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(node => node.scrollLeft > 0, await table.elementHandle(), { timeout: 2000 });
    }
  }
  await press(detail.getByRole('button', { name: '关闭技能详情' }));
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await press(page.getByRole('button', { name: '收藏并启用：' + skill.displayName, exact: true }));
  await press(page.getByRole('button', { name: '在需求分析中使用' }));
  const retry = page.getByRole('button', { name: '重新读取办理方法' });
  await press(retry);
  const picker = page.getByRole('combobox', { name: '办理方法' });
  await picker.getByRole('option', { name: skill.displayName + ' · ' + skill.version }).waitFor({ state: 'attached' });
  assert.equal(await picker.inputValue(), '7/delivery/inspection-check');
  assert.equal(detailAttempts, 2);
  assert.equal(selectionAttempts, 2);
});
