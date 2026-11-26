import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { answerFromRetrievedPassage } from './knowledge-model.mjs';

test('员工从平台能力的知识库起草中心规则，管理员发布后可核对原文', { timeout: 50000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const administrator = { username: 'library.admin', name: '管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin: administrator, initialPassword: password,
    knowledgeRuntimeOptions: { run: answerFromRetrievedPassage } });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const admin = await browser.newPage();
  async function login(page, username) {
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '知识成果' }).waitFor();
  }
  const post = async (path, data) => {
    const response = await admin.request.post(origin + '/api/' + path, { data, headers: { Origin: origin } });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  await login(admin, administrator.username);
  const { record: center } = await post('records', { type: 'OrganizationalUnit', data: { nameZh: '研发中心' } });
  const { record: person } = await post('records', { type: 'Person', data: { nameZh: '测试员工', belongsToOrg: [center.id] } });
  await post('accounts', { username: 'library.member', name: '测试员工', role: 'member', personId: person.id, password });
  const employee = await browser.newPage();
  await login(employee, 'library.member');
  async function enterLibrary(page) {
    const navigation = page.getByRole('navigation', { name: '主导航' });
    await navigation.getByRole('button', { name: '知识成果', exact: true }).click();
    await page.locator('.management-toolbar').getByRole('button', { name: '查研发知识', exact: true }).waitFor();
    assert.equal(await page.locator('.management-toolbar').getByRole('button', { name: '知识库', exact: true }).count(), 0);
    const library = navigation.getByRole('button', { name: '知识库', exact: true });
    await library.click();
    assert.equal(await library.getAttribute('aria-current'), 'page');
  }
  const title = '研发周报检查规则';
  const excerpt = '周报第一项列出交付风险。';
  await enterLibrary(employee);
  await employee.setViewportSize({ width: 420, height: 820 });
  await employee.getByRole('button', { name: '起草知识' }).click();
  await employee.getByLabel('标题', { exact: true }).fill(title);
  await employee.getByLabel('正文', { exact: true }).fill(excerpt);
  await employee.getByLabel('发布范围').selectOption('center');
  await employee.getByRole('button', { name: '保存草稿' }).click();
  await employee.getByRole('button', { name: '提交发布确认' }).click();
  await employee.getByText('已提交发布确认', { exact: true }).waitFor();
  await enterLibrary(admin);
  await admin.getByLabel('筛选版本').selectOption('drafts');
  await admin.getByRole('button', { name: title }).click();
  await admin.getByRole('button', { name: '确认发布' }).click();
  await admin.getByText('新版本已生效', { exact: true }).waitFor();
  await admin.getByRole('button', { name: '查这份资料' }).click();
  await admin.getByRole('textbox', { name: '检索问题' }).fill('周报检查规则');
  await admin.getByRole('button', { name: '发送', exact: true }).click();
  const source = admin.getByRole('region', { name: '原文出处' });
  await source.getByText(/第 1 版/u).waitFor();
  await source.getByRole('link', { name: /打开知识记录/u }).click();
  const passage = admin.getByText(excerpt, { exact: true });
  await passage.waitFor();
  assert.equal(await passage.evaluate(node => node === document.activeElement), true);
});
