import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { currentAssistantStream } from '../../../server/assistants/assistant-stream.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { openSidebarItem } from '../fixtures/sidebar.mjs';

test('知识对照保留冲突双方和不同位置，撤权后追问只引用现有原文', { timeout: 45_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const a = '提交后必须在两天内复核。', b = '提交后必须等到第三天才能复核。';
  const scope = '适用于同一批次的联调工单。';
  const first = '同批工单的复核时限相互冲突。', incorrect = '两份规程的复核时限完全一致。';
  const finish = Promise.withResolvers(), previews = [];
  t.after(() => finish.resolve());
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password,
    knowledgeRuntimeOptions: { run: async ({ tools, input, previewText }) => {
      const read = tools.find(tool => tool.name === 'read_knowledge_source');
      const left = await read.execute({ recordId: 'K-CHECK-A' });
      const right = await read.execute({ recordId: 'K-CHECK-B' });
      const clauses = left.passages.filter(part => ['知识答案', '说明'].includes(part.location));
      const repeated = await read.execute({ recordId: 'K-CHECK-A', location: '知识答案' });
      const sourceIds = [...clauses.map(part => part.id), repeated.passages[0].id];
      if (right.found) sourceIds.push(right.passages[0].id);
      else assert.doesNotMatch(JSON.stringify(input.history), /第三天|K-CHECK-B/u);
      const value = { status: 'answered', answer: right.found ? first : incorrect, sourceIds };
      previews.push(previewText(value));
      currentAssistantStream().delta(previews.at(-1));
      if (!right.found) await finish.promise;
      return { value };
    } },
  });
  t.after(() => closeBrowserApp(app));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const admin = await browser.newContext({ baseURL: origin });
  async function request(path, data, method = 'POST') {
    const response = await admin.request.fetch('/api/' + path, { method, data, headers: { Origin: origin } });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).record;
  }
  await request('login', { username: 'admin', password });
  const create = (entityId, nameZh, answerText, description) =>
    request('records', { type: 'KnowledgeItem', data: { entityId, nameZh, answerText, description } });
  await create('K-CHECK-A', '联调甲规程', a, scope);
  const other = await create('K-CHECK-B', '联调乙规程', b);
  const page = await returningUserPage(browser, app);
  page.setDefaultTimeout(6_000);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill('viewer');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await openSidebarItem(page, '平台能力', '知识库');
  await button('查研发知识').click();
  const ask = async message => {
    await page.getByRole('textbox', { name: '检索问题' }).fill(message);
    await button('发送').click();
  };
  await ask('对照《联调甲规程》和《联调乙规程》，同批工单的复核时限有冲突吗？');
  const citations = page.getByRole('region', { name: '原文出处' });
  await citations.nth(2).waitFor();
  assert.equal(previews[0], first);
  assert.deepEqual(await citations.locator('blockquote').allTextContents(), [a, scope, b]);
  for (const source of await citations.all()) {
    await source.locator('summary').click();
    await source.locator('blockquote').waitFor();
  }

  await request('records/' + other.id, { version: other.version,
    data: { ...other.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }, 'PUT');
  await ask('再比较《联调甲规程》和《联调乙规程》，两份时限一致吗？');
  const messages = page.locator('.aw-messages');
  await messages.getByText(/无法判断条款是否一致|时限完全一致/u).first().waitFor();
  assert.match(previews[1], /无法判断条款是否一致/u);
  assert.doesNotMatch(previews[1], /完全一致|第三天/u);
  finish.resolve();
  await button('发送').waitFor();
  for (const refresh of [false, true]) {
    if (refresh) {
      await page.reload();
      await page.getByRole('button', { name: /^再比较《联调甲规程》/u }).click();
    }
    await messages.getByText(/无法判断条款是否一致/u).first().waitFor();
    assert.deepEqual(await citations.locator('blockquote').allTextContents(), [a, scope]);
    assert.doesNotMatch(await messages.innerText(), /完全一致|第三天|相互冲突/u);
  }
});
