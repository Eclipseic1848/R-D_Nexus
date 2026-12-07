import assert from 'node:assert/strict';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { openSidebarItem } from '../fixtures/sidebar.mjs';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { passwordCredentials } from '../../../server/storage/store.mjs';

test('按岗位进入数据管理、名册、知识起草和问策历史，各流程保留自己的教程', { timeout: 60_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const row = (id, type, data) => ({ id, type, version: 1, data: { nameZh: id, ...data } });
  const product = row('TOUR-PRODUCT', 'Product', { nameZh: '交付工作区', ownedBy: 'TOUR-DIRECTOR' });
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'admin' }, initialPassword: password,
    seed: () => [...seedRecords().map(item => item.id === 'ORG-RD'
      ? { ...item, data: { ...item.data, nameZh: '研发中心' } } : item),
      row('TOUR-DEPT', 'OrganizationalUnit', { nameZh: '产品部', orgUnitOf: 'ORG-RD' }),
      row('TOUR-DIRECTOR', 'Person', { businessCode: ['A03983'], belongsToOrg: ['TOUR-DEPT'] }),
      row('TOUR-POSITION', 'Position', { nameZh: '产品总监' }),
      row('TOUR-EMPLOYMENT', 'Employment', { assignmentAgent: 'TOUR-DIRECTOR', employmentUnit: 'TOUR-DEPT',
        holdsPosition: 'TOUR-POSITION', effectiveFrom: '2024-01-01' }), product],
    wenceRuntimeOptions: { run: async ({ tools }) => {
      const record = await tools.find(tool => tool.name === 'read_center_record').execute({ id: product.id }, { callId: 'onboarding' });
      return { value: { message: '你负责' + record.title + '。', referenceIds: [record.id] } };
    } } });
  const { salt, hash } = await passwordCredentials(password);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash,managementOrgId) VALUES (?,?,?,?,?,?,?)')
    .run('product-director', '产品负责人 RnD', 'manager', 'TOUR-DIRECTOR', salt, hash, 'TOUR-DEPT');
  t.after(() => closeBrowserApp(app));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());

  async function enter(role, group = '数据与治理', module = '数据管理') {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(url);
    await page.getByLabel('账号', { exact: true }).fill(role);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.locator('.tour-overlay').getByRole('button', { name: '跳过', exact: true }).click();
    const nav = page.getByRole('navigation', { name: '主导航' });
    await openSidebarItem(page, group, module);
    return { page, nav };
  }

  async function finishTour(page) {
    const dialog = page.locator('.tour-overlay:modal');
    const titles = [];
    for (let i = 0; i < 10; i++) {
      titles.push(await dialog.getByRole('heading').innerText());
      const done = dialog.getByRole('button', { name: '完成', exact: true });
      if (await done.count()) {
        await done.click();
        await dialog.waitFor({ state: 'detached' });
        return titles;
      }
      await dialog.getByRole('button', { name: '下一步', exact: true }).click();
    }
    assert.fail('教程未结束');
  }

  const employee = await enter('member');
  const employeeSteps = await finishTour(employee.page);
  assert.equal(await employee.page.getByRole('button', { name: '核对治理影响', exact: true }).isEnabled(), true);
  assert.deepEqual(employeeSteps, ['核对治理影响', '导出可见业务档案', '获取业务模板']);
  await openSidebarItem(employee.page, '平台能力', '知识库');
  assert.ok((await finishTour(employee.page)).includes('按原文找资料'));
  await employee.page.getByRole('button', { name: '起草知识', exact: true }).click();
  assert.ok((await finishTour(employee.page)).includes('写下可复用的原文'));
  await employee.page.getByRole('button', { name: '取消', exact: true }).click();
  await employee.page.locator('[data-tour-page="knowledge-library"]').waitFor();
  assert.equal(await employee.page.locator('.tour-overlay:modal').count(), 0);

  await employee.page.goto(url + '/#accounts');
  await employee.page.getByText('当前角色无账户管理权限').waitFor();
  assert.equal(await employee.page.getByRole('button', { name: '新手教程' }).count(), 0);

  const admin = await enter('admin');
  const adminSteps = await finishTour(admin.page);
  assert.ok(adminSteps.includes('核对人员名册'));
  assert.ok(adminSteps.includes('选择要导入的业务文件'));
  assert.ok(adminSteps.includes('先检查导入文件'));
  assert.ok(adminSteps.includes('核对治理影响'));
  await admin.page.getByRole('button', { name: '预览人员名册', exact: true }).click();
  assert.deepEqual(await finishTour(admin.page), ['选择人员名册', '预览名册差异']);
  await admin.nav.getByRole('button', { name: '账户管理', exact: true }).click();
  const accountsSteps = await finishTour(admin.page);
  assert.ok(accountsSteps.includes('核对已有账户') && accountsSteps.includes('核对账户角色'));
  const searchAccounts = admin.page.getByRole('searchbox', { name: '查找账户' });
  await searchAccounts.fill('rnd 产品');
  await admin.page.locator('.account-list article').getByText('产品负责人 RnD', { exact: true }).waitFor();
  assert.equal(await admin.page.locator('.account-list article').count(), 1);
  await searchAccounts.fill('');
  const ownAccount = admin.page.locator('.account-list article').filter({ hasText: /admin ·/u });
  await ownAccount.getByRole('button', { name: '编辑', exact: true }).click();
  const ownSteps = await finishTour(admin.page);
  assert.deepEqual(ownSteps, ['核对正在修改的账户', '核对账户显示姓名', '保存账户修改']);
  assert.ok(await admin.page.locator('#account-role').isDisabled());

  const manager = await enter('product-director', '平台能力', '问策Agent');
  const wence = manager.nav.getByRole('button', { name: '问策Agent', exact: true });
  assert.ok((await finishTour(manager.page)).includes('从你的岗位问题开始'));
  assert.equal(await manager.page.locator('[data-tour-page="wence"]').getAttribute('data-tour-tab'), 'product');
  await manager.page.getByRole('list', { name: '提问示例' }).getByText('版本优先级', { exact: true }).waitFor();
  const question = manager.page.getByLabel('向问策Agent 提问');
  await question.fill('我负责的产品有哪些？');
  await question.press('Enter');
  const log = manager.page.getByRole('log', { name: '对话消息' });
  await log.getByText('你负责' + product.data.nameZh + '。').waitFor();
  await wence.click();
  await manager.page.locator('.wence-history').getByRole('button', { name: /我负责的产品有哪些/u }).first().click();
  await log.getByRole('button', { name: product.data.nameZh }).waitFor();
  await manager.page.getByRole('button', { name: '新手教程', exact: true }).click();
  const historySteps = await finishTour(manager.page);
  assert.ok(historySteps.includes('打开回答的依据'));
  assert.ok(!historySteps.includes('从你的岗位问题开始'));
  await log.getByRole('button', { name: product.data.nameZh }).click();
  const evidenceSteps = await finishTour(manager.page);
  assert.ok(evidenceSteps.includes('核对这条业务依据'), manager.page.url() + ' ' + evidenceSteps.join(' / '));
  await manager.page.getByRole('button', { name: '返回对话', exact: true }).click();
  await log.getByText('你负责' + product.data.nameZh + '。').waitFor();
  assert.equal(await manager.page.locator('.tour-overlay:modal').count(), 0);
});
