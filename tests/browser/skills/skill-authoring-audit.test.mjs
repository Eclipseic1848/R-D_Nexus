import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('维护人可保留未保存正文并核对同源草稿，再有意更新既有修订', { timeout: 45000 }, async t => {
  const password = randomBytes(18).toString('hex');
  const username = 'qa.author';
  const app = createApp({ filename: ':memory:', initialAdmin: { username, name: '验证维护人' }, initialPassword: password,
    skillHub: { url: 'http://127.0.0.1:9', namespace: 'delivery', readToken: 'fixture-read' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeBrowserApp(app));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await returningUserPage(browser, app);
  const header = '---\nname: check\ndescription: 核对材料\nversion: 1.1.0\n---\n\n';
  const existing = { id: 5, revision: 2, source: '验收工作单', license: '内部使用', displayName: '核对验收单',
    skillName: 'check', version: '1.1.0', review: { status: 'REJECTED', reason: '缺少签字条件', version: '1.1.0' } };
  const persisted = { ...existing, markdown: header + '核对工单编号。' };
  const incoming = header + '核对工单编号和负责人签字。';
  await page.route(/\/api\/skill-center(?:[/?]|$)/, async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/api/skill-center') return route.fulfill({ json: { skills: [], canImport: true } });
    if (pathname.endsWith('/preview')) {
      return route.fulfill({ json: { preview: { name: 'check', version: '1.1.0', description: '核对材料' }, missingFiles: [] } });
    }
    assert.ok(pathname.endsWith('/draft'));
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: searchParams.get('id') ? { draft: persisted } : { drafts: [existing] } });
    }
    const input = route.request().postDataJSON();
    if (!input.expectedRevision) return route.fulfill({ status: 409, json: {
      error: '此来源已有草稿，请打开并核对后再更新正文',
      details: { existingDraft: { id: existing.id, revision: existing.revision, displayName: existing.displayName } },
    } });
    assert.equal(input.expectedDraftId, existing.id);
    assert.equal(input.expectedRevision, existing.revision);
    assert.equal(input.markdown, incoming);
    assert.equal(input.displayName, existing.displayName);
    assert.deepEqual(input.assistantScenarios, { analysis: '核对材料', 'project-planning': '核对交付清单并列出待补原件。' });
    assert.equal(input.capabilityChanges, '新增交付清单作为资料来源。');
    return route.fulfill({ json: { id: existing.id, revision: 3, changed: true } });
  });
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await openSidebarItem(page, '平台能力', 'Skill 中心');
  await page.getByRole('button', { name: '维护管理', exact: true }).click();
  await page.getByText('退回待修改', { exact: false }).waitFor();
  await page.getByRole('button', { name: '核对验收单 · 第 2 次修订' }).click();
  const body = page.getByLabel('或粘贴 SKILL.md 内容');
  await body.fill(persisted.markdown + '\n仍在输入的要求。');
  await openSidebarItem(page, '平台能力', '知识库');
  const leave = page.getByRole('dialog', { name: '离开技能草稿' });
  await leave.getByRole('button', { name: '继续编辑' }).click();
  assert.match(await body.inputValue(), /仍在输入的要求/u);
  const create = page.getByRole('button', { name: '新建草稿' });
  await create.click();
  const stay = page.getByRole('button', { name: '继续编辑' });
  await stay.waitFor();
  assert.equal(await stay.evaluate(button => button === document.activeElement), true);
  await stay.click();
  assert.match(await body.inputValue(), /仍在输入的要求/u);
  await create.click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  assert.equal(await body.inputValue(), '');
  await page.getByLabel('选择文件').setInputFiles({ name: '验收方法.md', mimeType: 'text/markdown', buffer: Buffer.from(incoming, 'utf8') });
  await page.getByText('已读入 验收方法.md').waitFor();
  await page.getByRole('button', { name: '核对导入内容' }).click();
  await page.getByLabel('原始来源').fill(existing.source);
  await page.getByRole('button', { name: '保存草稿' }).click();
  await page.getByRole('button', { name: '查看已有草稿' }).click();
  assert.equal(await page.getByLabel('已保存的正文 · 第 2 次修订').inputValue(), persisted.markdown);
  assert.equal(await body.inputValue(), incoming);
  await page.getByRole('button', { name: '沿用已有草稿继续编辑' }).click();
  for (const name of ['原始来源', '许可说明', '中文名称']) {
    assert.equal(await page.getByLabel(name).evaluate(field => field.readOnly), true);
  }
  await page.getByRole('checkbox', { name: '项目计划', exact: true }).check();
  await page.getByLabel('项目计划的业务场景和预期结果').fill('核对交付清单并列出待补原件。');
  await page.getByLabel('资料和工具变更').fill('新增交付清单作为资料来源。');
  await page.getByRole('button', { name: '保存草稿' }).click();
  await page.getByText('已保存草稿，第 3 次修订。').waitFor();
});
