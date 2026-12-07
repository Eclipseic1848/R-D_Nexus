import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { createApp } from '../../../server/index.mjs';
import { answerFromRetrievedPassage } from './knowledge-model.mjs';

test('两名获授权的运维人员查询同一份手册，撤回授权后收回原件和历史', { timeout: 60_000 }, async t => {
  const manual = resolve('docs/deployment', '研枢服务器部署与协同开发简明手册.docx');
  const password = randomBytes(18).toString('base64url');
  const initialAdmin = { username: 'pilot.admin', name: '试点管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password, knowledgeRuntimeOptions: { run: answerFromRetrievedPassage } });
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const setup = await browser.newContext({ baseURL: origin });
  const post = async (path, data) => {
    const response = await setup.request.post('/api/' + path, { data, headers: { Origin: origin } });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  await post('login', { username: initialAdmin.username, password });
  const people = new Map();
  for (const [username, name] of [['pilot.ops', '试点运维负责人'], ['pilot.backup', '试点备份负责人'], ['pilot.dev', '试点研发工程师']]) {
    const { record } = await post('records', { type: 'Person', data: { nameZh: name } });
    await post('accounts', { username, name, role: 'member', personId: record.id, password });
    people.set(username, record.id);
  }
  const title = '运维交接资料';
  const { record: knowledge } = await post('records', {
    type: 'KnowledgeItem', data: { nameZh: title, securityLevel: 'restricted' },
  });
  await post('records', { type: 'PermissionPolicy', data: { entityId: 'POLICY-KNOWLEDGE-READ', nameZh: '指定知识查看' } });
  const grants = new Map();
  for (const username of ['pilot.ops', 'pilot.backup']) {
    const { record: grant } = await post('records', { type: 'AccessGrant', data: { nameZh: '手册查看授权',
      assignmentAgent: people.get(username), assignmentScope: knowledge.id, policyOfGrant: ['POLICY-KNOWLEDGE-READ'] } });
    const { record: approved } = await post(`records/${grant.id}/actions/governance.authorize`, {
      version: grant.version, requestId: 'authorize-' + username, input: { reason: '负责部署备份' },
    });
    grants.set(username, approved);
  }

  const login = async username => {
    const page = await returningUserPage(browser, app);
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '知识成果' }).click();
    await page.getByRole('tab', { name: /知识与代码/u }).click();
    return page;
  };
  const ask = async (page, entry = page.locator('.management-toolbar')) => {
    await entry.getByRole('button', { name: '查研发知识' }).click();
    await page.getByRole('textbox', { name: '检索问题' }).fill('上线前备份在哪里');
    await page.getByRole('button', { name: '发送', exact: true }).click();
  };
  const admin = await login(initialAdmin.username);
  await admin.getByRole('button', { name: title, exact: true }).click();
  await admin.getByRole('tab', { name: '证据附件', exact: true }).click();
  const chooser = admin.waitForEvent('filechooser');
  await admin.getByRole('button', { name: '上传文件', exact: true }).click();
  await (await chooser).setFiles(manual);
  const downloadName = '下载 ' + basename(manual);
  const uploaded = admin.getByRole('link', { name: downloadName, exact: true });
  const fileUrl = await uploaded.getAttribute('href');
  const ops = await login('pilot.ops');
  await ask(ops);
  const response = ops.locator('.aw-messages');
  await response.getByText(/D:\\rd-nexus\\backups\\server-cutover/u).first().waitFor();
  assert.match(await response.innerText(), /第\s*(?:22|24)\s*段/u);
  const original = response.getByRole('link', { name: '下载 ' + basename(manual), exact: true });
  assert.equal(await original.getAttribute('href'), fileUrl);
  const [received] = await Promise.all([ops.waitForEvent('download'), original.click()]);
  assert.deepEqual(await readFile(await received.path()), await readFile(manual));
  await response.getByRole('region', { name: '原文出处' }).getByRole('button', { name: new RegExp(title, 'u') }).click();
  await ops.getByRole('tab', { name: '证据附件', exact: true }).click();
  assert.equal(await ops.getByRole('link', { name: downloadName, exact: true }).getAttribute('href'), fileUrl);
  assert.equal(await ops.getByRole('button', { name: '上传文件', exact: true }).count(), 0);
  const backup = await login('pilot.backup');
  await ask(backup);
  assert.equal(await backup.locator('.aw-messages').getByRole('link', { name: downloadName, exact: true }).getAttribute('href'), fileUrl);

  const developer = await login('pilot.dev');
  assert.equal(await developer.getByRole('button', { name: title, exact: true }).count(), 0);
  await ask(developer);
  await developer.getByText(/没有找到相关记录/u).waitFor();
  assert.doesNotMatch(await developer.locator('.aw-messages').innerText(), /server-cutover|简明手册|运维交接资料/u);
  assert.equal(await developer.evaluate(async path => (await fetch(path)).status, fileUrl), 404);

  await ask(ops, ops.locator('.heading-actions'));
  await original.waitFor();
  const grant = grants.get('pilot.ops');
  await post(`records/${grant.id}/actions/governance.revoke`, {
    version: grant.version, requestId: 'revoke-pilot-ops', input: { reason: '工作已交接' },
  });
  await ops.getByRole('button', { name: '刷新历史对话' }).click();
  await response.getByRole('alert').waitFor();
  assert.doesNotMatch(await response.innerText(), /server-cutover|简明手册/u);
  assert.equal(await original.count(), 0);
  assert.equal(await ops.evaluate(async path => (await fetch(path)).status, fileUrl), 404);
  assert.equal(await backup.evaluate(async path => (await fetch(path)).status, fileUrl), 200);
});
