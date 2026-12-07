import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('从出勤汇总录入并复核个人应出勤，问策可核对工时和依据', { timeout: 40_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const username = 'lipengbo', personId = 'STAFFING-PERSON', proofId = 'STAFFING-PROOF';
  let attendanceId;
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'rd.admin', name: '隔离系统管理员' }, initialPassword: password,
    wenceRuntimeOptions: { run: async ({ tools }) => {
      const report = await tools.find(tool => tool.name === 'read_center_staffing').execute({
        personId, asOf: '2026-11-27', from: '2026-11-23', through: '2026-11-27',
      }, { callId: 'attendance' });
      assert.equal(report.confirmedPeople, 1);
      assert.equal(report.availableHours, 40);
      assert.deepEqual(report.staffing[0].calendarSources, [attendanceId]);
      return { value: { message: '本周确认应出勤 40 人时。', referenceIds: [attendanceId] } };
    } },
  });
  let browser;
  t.after(async () => { await browser?.close(); await app.close(); });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  let cookie;
  async function post(path, body, status) {
    const response = await fetch(origin + '/api' + path, { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
    assert.equal(response.status, status, await response.text());
    return response;
  }
  const login = await post('/login', { username: 'rd.admin', password }, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const row = (id, type, nameZh, data = {}) => ({ id, type, data: { nameZh, ...data } });
  await post('/import', { sourceName: '隔离任职与出勤依据', records: [
    row('STAFFING-CENTER', 'OrganizationalUnit', '研发中心'),
    row('STAFFING-OFFICE', 'OrganizationalUnit', '总监办', { orgUnitOf: 'STAFFING-CENTER' }),
    row(personId, 'Person', '隔离出勤人员', { belongsToOrg: ['STAFFING-OFFICE'] }),
    row('STAFFING-POSITION', 'Position', '研发中心总监'),
    row('STAFFING-EMPLOYMENT', 'Employment', '隔离任职记录', { assignmentAgent: personId, employmentUnit: 'STAFFING-OFFICE',
      holdsPosition: 'STAFFING-POSITION', effectiveFrom: '2026-01-01', supportedBy: [proofId] }),
    row(proofId, 'Document', '当周出勤核对依据', { belongsToOrg: ['STAFFING-OFFICE'] }),
  ] }, 200);
  await post('/accounts', { username, name: '隔离出勤人员', role: 'director', password, personId, managementOrgId: 'STAFFING-CENTER' }, 201);
  const directorLogin = await post('/login', { username, password }, 200);
  cookie = directorLogin.headers.get('set-cookie').split(';')[0];
  await post('/records/STAFFING-EMPLOYMENT/actions/people.review', {
    version: 1, requestId: randomUUID(), input: { reason: '已核对隔离样本的任职日期。' },
  }, 200);

  browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(5000);
  const button = (container, name) => container.getByRole('button', { name, exact: true });
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button(page, '登录').click();
  await openSidebarItem(page, '组织与资源', '组织人才');
  await page.getByRole('tab', { name: '人才与出勤' }).click();
  await button(page, '其他新增类型').click();
  await button(page, '新建出勤汇总').click();
  const dialog = page.getByRole('dialog');
  const field = name => dialog.getByLabel(name);
  const title = '隔离样本·本周应出勤';
  assert.ok(await dialog.getByRole('searchbox', { name: '搜索出勤对象', exact: true }).isVisible());
  await dialog.locator(`input[name=aboutEntity][value="${personId}"]`).check();
  await dialog.locator('#field-nameZh').fill(title);
  await field('统计开始日期').fill('2026-11-23');
  await field('统计结束边界').fill('2026-11-28');
  assert.equal(await field('工时口径').inputValue(), '');
  await field('工时口径').fill('应出勤工时');
  await dialog.getByRole('spinbutton', { name: /出勤工时/u }).fill('40');
  assert.equal(await field('工时单位').inputValue(), 'person-hour');
  await field('期间数据完整').selectOption('true');
  assert.ok(await dialog.getByRole('searchbox', { name: '搜索待复核依据', exact: true }).isVisible());
  await dialog.locator(`input[name=supportedBy][value="${proofId}"]`).check();
  await button(dialog, '保存出勤汇总').click();
  await dialog.waitFor({ state: 'hidden' });
  attendanceId = app.store.records().find(record => record.type === 'AttendanceSummary' && record.data.nameZh === title)?.id;
  assert.ok(attendanceId);
  await button(page, '复核人员评价与任命').first().click();
  await field('审批意见').fill('已对照当周出勤依据复核。');
  await button(dialog, '复核人员评价与任命').click();
  await dialog.waitFor({ state: 'hidden' });

  await openSidebarItem(page, '平台能力', '问策Agent');
  const question = page.getByRole('textbox', { name: '向问策Agent 提问' });
  await question.fill('核对 11 月 23 日至 27 日的本人应出勤。');
  await question.press('Enter');
  const reply = page.getByRole('log', { name: '对话消息' });
  await reply.getByText('本周确认应出勤 40 人时。', { exact: true }).waitFor();
  await button(reply, title).click();
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
});
