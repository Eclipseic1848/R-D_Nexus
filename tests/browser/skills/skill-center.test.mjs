import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { expandSidebarGroup, openSidebarItem } from '../fixtures/sidebar.mjs';

test('经办人查看详情、收藏和选用，维护人在来源需求关联和管理办理方法', { timeout: 90_000 }, async t => {
  const skill = { id: 14, namespace: 'delivery', slug: 'check', displayName: '需求验收核对', summary: '检查验收条件',
    ownerDisplayName: '交付组', visibility: 'PUBLIC', status: 'ACTIVE', hidden: false,
    publishedVersion: { id: 502, version: '2.0.0', status: 'PUBLISHED' } };
  const protectedSkill = { ...skill, id: 15, namespace: 'delivery-private', slug: 'source-check', summary: '核对来源需求的附件', visibility: 'NAMESPACE_ONLY' };
  let revoked = false;
  let canManageLifecycle = false;
  let published = true;
  let starred = false;
  let draft, draftFile;
  const registry = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 0, data }));
    if (req.headers.cookie?.includes('SESSION=fixture-skillhub')) {
      const path = '/api/v1/authoring/drafts';
      if (url.pathname === '/api/v1/auth/me') return json({ userId: 'member' });
      if (url.pathname === '/api/v1/namespaces/delivery-private') return json({ id: 30, slug: 'delivery-private' });
      if (url.pathname === '/api/v1/me/stars') return json({ page: 0, size: 100, total: starred ? 1 : 0, items: starred ? [skill] : [] });
      if (url.pathname === path && req.method === 'GET') return json(draft ? [draft] : []);
      if (url.pathname === path + '/51') return json(draft);
      if (url.pathname === path + '/51/files/content') return json(draftFile);
      if (url.pathname.startsWith(path) && req.headers['x-xsrf-token'] === 'fixture+csrf') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (req.method === 'POST' && url.pathname === path) {
          draft = { id: 51, revision: 1, namespaceId: 30, name: input.name, requirement: input.requirement };
          return json(draft);
        }
        if (req.method === 'PUT' && url.pathname === path + '/51/files') {
          const changed = input.content !== draftFile?.content;
          if (changed) draft.revision += 1;
          draftFile = { path: 'SKILL.md', encoding: 'text', content: input.content,
            sha256: createHash('sha256').update(input.content, 'utf8').digest('hex') };
          return json({ draft, file: draftFile, revisionAdvanced: changed });
        }
      }
    }
    const service = req.headers.authorization === 'Bearer service-reader';
    if (!service && req.headers.authorization !== (revoked ? 'Bearer renewed' : 'Bearer member')) { res.writeHead(401).end(); return; }
    const all = service || canManageLifecycle ? [skill, protectedSkill] : [skill];
    let data;
    if (url.pathname === '/api/cli/v1/auth/whoami') data = { handle: 'member', displayName: '需求经办人',
      capabilities: canManageLifecycle ? ['skill:read', 'skill:submit'] : ['skill:read'] };
    else if (url.pathname === '/api/v1/me/namespaces') data = all.map(item => ({
      slug: item.namespace, status: 'ACTIVE', currentUserRole: canManageLifecycle ? 'OWNER' : 'MEMBER',
    }));
    else if (url.pathname === '/api/web/skills') data = { items: all.filter(item =>
      item.namespace === url.searchParams.get('namespace') && item.displayName.includes(url.searchParams.get('q') || '')) };
    else if (url.pathname === '/api/v1/skills/14/star' && !service) {
      if (req.method !== 'GET') starred = req.method === 'PUT';
      data = starred;
    }
    else if (url.pathname === '/api/web/skills/package-preview' && req.method === 'POST' && canManageLifecycle) {
      data = { name: 'check', displayName: '导入的验收核对', description: '检查验收原文', version: '2.1.0' };
    } else {
      const item = all.find(item => item.id === Number(url.searchParams.get('skillId')));
      if (item && (published || item === protectedSkill)) {
        const path = '/api/v1/skills/' + item.namespace + '/' + item.slug;
        if (url.pathname === path) return json({ ...item, canManageLifecycle: !service && canManageLifecycle });
        if (url.pathname === path + '/versions/2.0.0/file') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
          .end('---\nname: ' + item.slug + '\n---\n' + (item === protectedSkill ? '核对该需求附件中的验收清单。' : '逐项核对验收条件和签字人。'));
      }
      res.writeHead(404).end();
      return;
    }
    json(data);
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
      skillHub: enabled ? { url: hubUrl, namespace: 'delivery', sourceNamespace: 'delivery-private', sourceToken: 'service-reader',
        tokenKey: randomBytes(32).toString('hex') } : undefined });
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
    assert.equal(await page.getByRole('heading', { name: '维护管理' }).count(), 0);
    await page.getByRole('button', { name: '新手教程', exact: true }).click();
    const guide = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '跳过全部引导' }) });
    await guide.getByText('管理你的 SkillHub 账户', { exact: true }).waitFor();
    await guide.getByRole('button', { name: '下一步' }).click();
    await guide.getByText('打开你的收藏和办理记录', { exact: true }).waitFor();
    await guide.getByRole('button', { name: '跳过', exact: true }).click();
    const generalCard = page.getByRole('listitem').filter({ has: page.getByText(skill.summary, { exact: true }) });
    const sourceCard = page.getByRole('listitem').filter({ has: page.getByText(protectedSkill.summary, { exact: true }) });
    const detail = page.getByRole('region', { name: '技能详情' });
    await generalCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByText('逐项核对验收条件和签字人。').waitFor();
    await detail.getByText('delivery/check', { exact: true }).waitFor();
    await detail.getByText('交付组').waitFor();
    assert.equal(await detail.getByRole('button', { name: '停用方法' }).count(), 0);
    await detail.getByRole('button', { name: '收藏办理方法' }).click();
    await detail.getByText('已收藏办理方法。').waitFor();
    assert.equal(starred, true);
    await page.getByRole('button', { name: '我的技能', exact: true }).click();
    await generalCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByRole('button', { name: '取消收藏' }).click();
    await page.getByText('还没有收藏办理方法。').waitFor();
    assert.equal(starred, false);
    await page.getByRole('button', { name: '技能广场', exact: true }).click();
    await generalCard.getByRole('button', { name: '查看技能详情' }).waitFor();
    published = false;
    await generalCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByRole('alert').waitFor();
    assert.equal(await detail.getByText('逐项核对验收条件和签字人。').count(), 0);
    assert.equal(await generalCard.getByRole('link', { name: '查看技能详情' }).count(), 0);
    published = true;
    await page.getByRole('button', { name: '我的技能', exact: true }).click();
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
    canManageLifecycle = true;
    await page.goto(origin + '/#skill-center?source=' + recordId);
    await sourceCard.getByRole('button', { name: '关联来源', exact: true }).waitFor();
    assert.equal(await sourceCard.getByRole('button', { name: '在需求分析中使用' }).count(), 0);
    const claimReceipt = page.waitForResponse(response => response.url().endsWith('/api/skill-center/source'));
    await sourceCard.getByRole('button', { name: '关联来源', exact: true }).click();
    const claim = await claimReceipt;
    assert.ok(claim.ok(), await claim.text());
    await page.getByRole('status').filter({ hasText: '关联到来源需求' }).waitFor();
    assert.equal(app.store.db.prepare('SELECT recordId FROM skillhub_sources WHERE skillHubId=?').get('15').recordId, recordId);
    await page.getByRole('heading', { name: '维护管理', exact: true }).waitFor();
    await page.getByText('导入 SKILL.md', { exact: true }).click();
    await page.getByLabel('或粘贴 SKILL.md 内容').fill('---\nname: check\ndescription: 检查验收原文\nversion: 2.1.0\n---\n\n核对交付物与出处。');
    await page.getByRole('button', { name: '核对导入内容' }).click();
    await page.getByRole('heading', { name: '导入的验收核对' }).waitFor();
    assert.equal(await page.getByRole('link', { name: '到 SkillHub 提交技能包' }).getAttribute('href'), hubUrl + '/dashboard/publish');
    assert.equal(await page.getByRole('link', { name: '下载已核对的技能包' }).getAttribute('download'), 'check.zip');
    await page.context().addCookies([
      { name: 'SESSION', value: 'fixture-skillhub', url: origin + '/', httpOnly: true },
      { name: 'XSRF-TOKEN', value: 'fixture%2Bcsrf', url: origin + '/' },
    ]);
    await page.getByRole('button', { name: '保存草稿' }).click();
    await page.getByText('已保存草稿，第 2 次修订。').waitFor();
    await page.getByRole('button', { name: '查看我的草稿' }).click();
    await page.getByRole('button', { name: '导入的验收核对 · 第 2 次修订' }).click();
    assert.match(await page.getByLabel('或粘贴 SKILL.md 内容').inputValue(), /核对交付物与出处/u);
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    await generalCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByLabel('办理原因（必填）').fill('客户已更新验收清单');
    await detail.getByRole('button', { name: '停用方法' }).click();
    await detail.getByText('已停用办理方法。').waitFor();
    assert.equal(await generalCard.getByRole('button', { name: '在需求分析中使用' }).count(), 0);
    await page.goto(origin + '/#analysis');
    const methodMenu = page.getByRole('combobox', { name: '办理方法' });
    await methodMenu.waitFor();
    assert.equal(await methodMenu.locator('option[value="14/delivery/check"]').count(), 0);
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    await generalCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByRole('button', { name: '恢复使用' }).click();
    await detail.getByText('已恢复办理方法。').waitFor();
    await generalCard.getByRole('button', { name: '在需求分析中使用' }).waitFor();
    canManageLifecycle = false;
    await page.reload();
    await sourceCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByText('delivery-private/source-check', { exact: true }).waitFor();
    await detail.getByText('核对该需求附件中的验收清单。').waitFor();
    assert.equal(await detail.getByRole('button', { name: '停用方法' }).count(), 0);
    await detail.getByRole('button', { name: '收藏办理方法' }).click();
    await detail.getByText('已收藏办理方法。').waitFor();
    await page.getByRole('button', { name: '我的技能', exact: true }).click();
    await sourceCard.getByRole('button', { name: '查看技能详情' }).click();
    assert.equal(await generalCard.count(), 0);
    await detail.getByRole('button', { name: '取消收藏' }).click();
    await page.getByText('还没有收藏办理方法。').waitFor();
    await page.getByRole('button', { name: '技能广场', exact: true }).click();
    await sourceCard.getByRole('button', { name: '查看技能详情' }).waitFor();
    const sourceRecord = app.store.records().find(record => record.id === recordId);
    app.store.save([{ ...sourceRecord, archived: true }]);
    await sourceCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByText('当前账号无法查看此办理方法').waitFor();
    assert.equal(await detail.getByText('核对该需求附件中的验收清单。').count(), 0);
    assert.equal(await sourceCard.getByRole('link').count(), 0);
    app.store.save([sourceRecord]);
    revoked = true;
    await page.reload();
    await page.getByRole('alert').filter({ hasText: '个人令牌' }).waitFor();
    await page.getByRole('button', { name: '更新个人令牌' }).click();
    await page.getByLabel('个人令牌').fill('renewed');
    canManageLifecycle = true;
    await page.getByRole('button', { name: '关联账户' }).click();
    await generalCard.getByRole('heading', { name: skill.displayName }).waitFor();
    await sourceCard.getByRole('button', { name: '查看技能详情' }).click();
    await detail.getByLabel('办理原因（必填）').fill('来源方法已由新版流程取代');
    await detail.getByRole('button', { name: '停用方法' }).click();
    await detail.getByRole('button', { name: '归档方法' }).click();
    await detail.getByRole('button', { name: '确认归档' }).click();
    await detail.getByText('已归档办理方法。').waitFor();
    assert.equal(await detail.getByRole('button', { name: '恢复使用' }).count(), 0);
    await page.getByRole('button', { name: '解除关联' }).click();
    await page.getByLabel('个人令牌').waitFor();
    await page.close();
  }
});
