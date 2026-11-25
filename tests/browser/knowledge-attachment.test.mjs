import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';

test('运维负责人可从手册原文查到上线前备份路径，另一员工查不到', { timeout: 45_000 }, async t => {
  const manual = resolve('docs', '研枢服务器部署与协同开发简明手册.docx');
  const password = randomBytes(18).toString('base64url');
  const initialAdmin = { username: 'pilot.admin', name: '试点管理员' };
  const app = createApp({ filename: ':memory:', initialAdmin, initialPassword: password });
  t.after(() => app.close());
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
  for (const [username, name] of [['pilot.ops', '试点运维负责人'], ['pilot.dev', '试点研发工程师']]) {
    const { record } = await post('records', { type: 'Person', data: { nameZh: name } });
    await post('accounts', { username, name, role: 'member', personId: record.id, password });
    people.set(username, record.id);
  }
  const title = '运维交接资料';
  const { record: knowledge } = await post('records', {
    type: 'KnowledgeItem', data: { nameZh: title, ownedBy: people.get('pilot.ops'), securityLevel: 'restricted' },
  });

  const login = async username => {
    const page = await browser.newPage();
    await page.goto(origin);
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '知识与成果' }).click();
    await page.getByRole('tab', { name: /知识与代码/u }).click();
    return page;
  };
  const ask = async (page, entry = page.locator('.management-toolbar')) => {
    await entry.getByRole('button', { name: '查研发知识' }).click();
    await page.getByRole('textbox', { name: '检索问题' }).fill('上线前备份在哪里');
    await page.getByRole('button', { name: '查询', exact: true }).click();
  };
  const ops = await login('pilot.ops');
  await ops.getByRole('button', { name: title, exact: true }).click();
  await ops.getByRole('tab', { name: '证据附件', exact: true }).click();
  const chooser = ops.waitForEvent('filechooser');
  await ops.getByRole('button', { name: '上传文件', exact: true }).click();
  await (await chooser).setFiles(manual);
  const download = ops.getByRole('link', { name: '下载 ' + basename(manual), exact: true });
  await download.waitFor();
  const fileUrl = await download.getAttribute('href');
  await ops.getByRole('button', { name: /^返回/u }).click();
  await ask(ops);
  const response = ops.locator('.aw-messages');
  await response.getByText(/D:\\rd-nexus\\backups\\server-cutover/u).first().waitFor();
  assert.match(await response.innerText(), /第\s*(?:22|24)\s*段/u);
  const original = response.getByRole('link', { name: '下载 ' + basename(manual), exact: true });
  assert.equal(await original.getAttribute('href'), fileUrl);
  const [received] = await Promise.all([ops.waitForEvent('download'), original.click()]);
  assert.deepEqual(await readFile(await received.path()), await readFile(manual));
  await response.getByLabel('业务资料引用').getByRole('button', { name: new RegExp(title, 'u') }).click();
  await ops.getByRole('tab', { name: '证据附件', exact: true }).click();
  assert.equal(await download.getAttribute('href'), fileUrl);

  const developer = await login('pilot.dev');
  assert.equal(await developer.getByRole('button', { name: title, exact: true }).count(), 0);
  await ask(developer);
  await developer.getByText(/没有找到相关记录/u).waitFor();
  assert.doesNotMatch(await developer.locator('.aw-messages').innerText(), /server-cutover|简明手册|运维交接资料/u);
  assert.equal(await developer.evaluate(async path => (await fetch(path)).status, fileUrl), 404);

  await ask(ops, ops.locator('.heading-actions'));
  await original.waitFor();
  const changed = await setup.request.put('/api/records/' + knowledge.id, {
    headers: { Origin: origin },
    data: { version: knowledge.version, data: { ...knowledge.data, ownedBy: people.get('pilot.dev') } },
  });
  assert.ok(changed.ok(), await changed.text());
  await ops.getByRole('button', { name: '刷新历史对话' }).click();
  await response.getByRole('alert').waitFor();
  assert.doesNotMatch(await response.innerText(), /server-cutover|简明手册/u);
  assert.equal(await original.count(), 0);
});
