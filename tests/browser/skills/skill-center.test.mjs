import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { passwordCredentials } from '../../../server/storage/store.mjs';
import { closeBrowserApp } from '../fixtures/close-app.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';
import { expandSidebarGroup, openSidebarItem } from '../fixtures/sidebar.mjs';

const maintainer = { username: 'skill.author', name: '研枢维护人' };
const reviewer = { username: 'skill.reviewer', name: '研枢发布负责人', role: 'director', personId: 'SKILL-REVIEWER' };
const employee = { username: 'skill.member', name: '研枢经办人', role: 'member', personId: 'SKILL-MEMBER' };
const registryUrl = 'http://127.0.0.1:9';
const recordId = 'REQ-SKILL';
const basic = { id: 14, namespace: 'delivery', slug: 'check', displayName: '需求验收核对', summary: '检查验收条件',
  ownerDisplayName: '交付组', version: '2.0.0', versionId: 502, assistantScopes: ['analysis'] };
const source = { ...basic, id: 15, namespace: 'delivery-private', slug: 'source-check', summary: '核对来源需求的附件' };
const similar = { ...source, id: 16, slug: 'another-source-check', displayName: '需求验收原件复核' };
const recent = [{ threadId: 'source-chat', messageId: 'skill-reply', skillId: 'skillhub-14-501',
  name: basic.displayName, version: '1.0.0', title: '巡检验收需求', time: '2026-12-01T02:11:00Z' }];
const later = { ...recent[0], messageId: 'new-version-reply', skillId: 'skillhub-14-502', version: '2.0.0' };
const extra = { ...basic, id: 35, slug: 'last-method', displayName: '第 21 项办法' };
const knowledge = { ...basic, id: 36, slug: 'knowledge-synthesis', displayName: '对照多份研发知识', assistantScopes: ['knowledge-search'] };
const assistantOptions = [{ id: 'analysis', label: '需求分析' }, { id: 'project-planning', label: '项目计划助手' },
  { id: 'knowledge-search', label: '查研发知识' }];
const preview = { name: source.slug, displayName: '导入的验收核对', description: '检查验收原文' };
const submission = (version, body) => '---\nname: ' + source.slug + '\ndescription: 检查验收原文\nversion: ' + version + '\n---\n\n' + body;

async function login(page, origin, user, password) {
  await page.goto(origin);
  await page.getByLabel('账号', { exact: true }).fill(user.username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expandSidebarGroup(page, '平台能力');
}

function catalogFixture() {
  let draft, draftReview, associated = false, sourceReadable = true;
  let failOtherReview = true;
  const firstSourceReview = { id: 998, skillName: source.slug, displayName: source.displayName, version: '1.0.0',
    status: 'PENDING', submittedAt: '2026-12-01T02:10:00Z', markdown: '核对该需求附件中的验收清单。' };
  let publishedVersion = firstSourceReview.version;
  let publishedVersionId = source.versionId;
  const lifecycle = new Map();
  const reviews = new Map([[firstSourceReview.id, firstSourceReview]]);
  const otherReview = { id: 999, skillName: 'parallel-review', displayName: '并行待审稿', version: '3.0.0', status: 'PENDING', canDecide: true,
    submittedAt: '2026-12-01T02:11:00Z', markdown: '用于验证稿件切换。' };
  async function connect(page, role) {
    const stars = new Set();
    const canImport = role === 'maintainer';
    const canMaintain = role === 'reviewer';
    const requestUrls = [];
    page.on('request', request => requestUrls.push(new URL(request.url()).origin));
    await page.route(/\/api\/skill-center(?:[/?]|$)/, async route => {
      const req = route.request();
      const url = new URL(req.url());
      const method = req.method();
      const input = req.postDataJSON();
      const respond = (json, status = 200) => route.fulfill({ status, json });
      const selected = input?.skill || url.searchParams.get('skill') || '';
      const item = selected.startsWith('15/') ? source : selected.startsWith('16/') ? similar
        : selected.startsWith('35/') ? extra : selected.startsWith('36/') ? knowledge : basic;
      const mark = skill => ({ ...skill, ...(skill === source && { version: publishedVersion, versionId: publishedVersionId }), lifecycle: lifecycle.get(skill.id),
        ...(skill === source && associated && { sourceRecordId: recordId }) });
      const path = url.pathname.split('/').at(-1);
      if (path === 'skill-center') {
        const claiming = url.searchParams.has('source');
        const favorites = url.searchParams.has('favorite');
        const assistant = url.searchParams.get('assistant');
        const managingPublished = canMaintain && url.searchParams.get('manage') === '1';
        const secondPage = url.searchParams.get('page') === '1';
        const skills = (claiming ? (associated ? [source] : firstSourceReview.status === 'PENDING_SOURCE_LINK' ? [source, similar] : [similar]) : favorites ? [basic, extra, knowledge, ...(associated && sourceReadable ? [source] : [])]
          : assistant === 'knowledge-search' ? [knowledge]
          : secondPage || url.searchParams.get('q') === extra.displayName ? [extra]
          : [basic, ...(associated && sourceReadable ? [source] : [])])
          .map(mark).filter(skill => skill.displayName.includes(url.searchParams.get('q') || '')
            && (!assistant || skill.assistantScopes.includes(assistant))
            && (!favorites || stars.has(skill.id)) && (managingPublished || favorites || skill.lifecycle?.status !== 'archived'));
        return respond({ skills: skills.map(skill => ({ ...skill, starred: stars.has(skill.id) })), assistantOptions, hasFavorites: Boolean(stars.size),
          more: !claiming && !favorites && !assistant && !secondPage && !url.searchParams.get('q'),
          ...(claiming && { sourceTitle: '巡检验收需求' }), ...(favorites && { recent: [recent[0], later] }), canImport, canMaintain });
      }
      if (path === 'selection') return stars.has(item.id)
        ? respond({ skill: item }) : respond({ error: '请先收藏并启用该办理方法。' }, 404);
      if (path === 'detail') {
        if (item === source && (!sourceReadable || !canMaintain && lifecycle.get(item.id)?.status === 'archived')) {
          return respond({ error: '当前账号无法查看此办理方法' }, 404);
        }
        const sourcePreview = url.searchParams.get('source') === recordId;
        return respond({ skill: mark(item), body: item === source ? '核对该需求附件中的验收清单。'
          : item === similar ? '核对附录中的交付明细。' : '逐项核对验收条件和签字人。',
          starred: stars.has(item.id), canManage: canMaintain, lifecycle: lifecycle.get(item.id) || null,
          canAssociate: sourcePreview && !associated });
      }
      if (path === 'star') {
        if (method === 'PUT') stars.add(item.id);
        else stars.delete(item.id);
        return respond({ starred: stars.has(item.id) });
      }
      if (path === 'source' && canImport) {
        assert.deepEqual(input, { skill: '15/delivery-private/source-check', recordId, expectedVersionId: publishedVersionId });
        assert.equal(firstSourceReview.status, 'PENDING_SOURCE_LINK');
        associated = true;
        firstSourceReview.status = 'PUBLISHED';
        return respond({ recordId });
      }
      if (path === 'lifecycle' && canMaintain) {
        if (input.expectedVersionId !== mark(item).versionId) return respond({ error: `已发布新版本 ${publishedVersion}，请重新核对后办理` }, 409);
        const result = ['resume', 'activate'].includes(input.action) ? null : { status: input.action === 'pause' ? 'paused' : 'archived',
          versionId: mark(item).versionId, reason: input.reason || lifecycle.get(item.id)?.reason };
        lifecycle.set(item.id, result);
        return respond({ lifecycle: result });
      }
      if (path === 'preview' && canImport) {
        const version = /^version: (.+)$/m.exec(input.markdown)?.[1] ?? null;
        return respond({ preview: { ...preview, version }, missingFiles: [] });
      }
      if (path === 'draft' && canImport) {
        if (method === 'POST') {
          assert.equal(input.recordId, recordId);
          assert.equal(input.expectedRevision, draft?.revision);
          assert.equal(req.headers()['x-xsrf-token'], undefined);
          const changed = draft?.markdown !== input.markdown;
          draft = { id: 51, revision: (draft?.revision || 1) + Number(changed), displayName: input.displayName,
            version: /^version: (.+)$/m.exec(input.markdown)?.[1], markdown: input.markdown };
          return respond({ id: draft.id, revision: draft.revision, changed });
        }
        const saved = { ...draft, review: draftReview };
        return respond(url.searchParams.has('id') ? { draft: saved } : { drafts: draft ? [saved] : [] });
      }
      if (path === 'submit' && canImport) {
        assert.deepEqual(input, { id: 51, recordId, version: draft.version, expectedRevision: draft.revision,
          changelog: draft.version === '2.1.0' ? '' : '补充通过条件' });
        draftReview = { status: 'PENDING', version: input.version };
        const id = reviews.size + 1;
        reviews.set(id, { id, skillName: preview.name, displayName: draft.displayName, ...draftReview, submitter: maintainer.name,
          submittedAt: '2026-12-01T02:11:00Z', changelog: input.changelog, markdown: draft.markdown });
        return respond({ status: draftReview.status });
      }
      if (path === 'reviews' && canMaintain) {
        if (method === 'PUT') {
          const changed = reviews.get(input.id);
          assert.equal(changed.status, 'PENDING');
          assert.equal(input.reason, input.action === 'reject' ? '需补充通过条件' : '');
          Object.assign(changed, { status: input.action === 'reject' ? 'REJECTED' : associated ? 'PUBLISHED' : 'PENDING_SOURCE_LINK', reason: input.reason });
          if (changed.status === 'PUBLISHED') advanceSourceVersion(changed.version);
          draftReview = { status: changed.status, version: changed.version, reason: changed.reason };
          return respond({ status: changed.status });
        }
        const id = Number(url.searchParams.get('id'));
        if (id === otherReview.id) {
          if (failOtherReview) {
            failOtherReview = false;
            return respond({ error: '并行稿件暂时无法读取' }, 503);
          }
          return respond({ review: otherReview });
        }
        if (id) {
          const review = reviews.get(id);
          const lastReturned = [...reviews.values()].find(previous => previous.status === 'REJECTED' && previous.id < id);
          return respond({ review: { ...review, canDecide: review.status === 'PENDING', source: { id: recordId, name: '巡检验收需求' },
            ...(lastReturned && { previousRejection: { reason: lastReturned.reason, version: lastReturned.version,
              reviewedAt: '2026-12-01T02:12:00Z' } }) } });
        }
        return respond({ reviews: [...reviews.values(), otherReview] });
      }
      return respond({ error: '本岗位无法办理' }, 403);
    });
    return () => assert.deepEqual([...new Set(requestUrls)].filter(value => value === registryUrl), []);
  }
  function advanceSourceVersion(version) {
    publishedVersion = version;
    publishedVersionId += 1;
  }

  return { connect, advanceSourceVersion, sourceLinked: () => associated, setSourceReadable: readable => { sourceReadable = readable; } };
}

test('从研枢完成技能选用、草稿送审、退回重审与发布管理', { timeout: 90_000 }, async t => {
  const password = randomBytes(18).toString('hex');
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  async function start(skillHub) {
    const app = createApp({ filename: ':memory:', initialAdmin: maintainer, initialPassword: password, skillHub });
    await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
    t.after(() => closeBrowserApp(app));
    return { app, origin: 'http://127.0.0.1:' + app.server.address().port };
  }
  const disabled = await start();
  const noSkill = await returningUserPage(browser, disabled.app);
  await login(noSkill, disabled.origin, maintainer, password);
  assert.equal(await noSkill.getByRole('button', { name: 'Skill 中心' }).count(), 0);
  await noSkill.goto(disabled.origin + '/#skill-center');
  await noSkill.getByText('当前账号无法打开此页面').waitFor();
  await noSkill.close();

  const { app, origin } = await start({ url: registryUrl, namespace: 'delivery', sourceNamespace: 'delivery-private',
    sourceToken: 'fixture-reader', readToken: 'fixture-read', tokenKey: randomBytes(32).toString('hex'),
    serviceAccounts: { maintainer: { username: 'maintenance', password: 'fixture' }, reviewer: { username: 'reviewer', password: 'fixture' } } });
  const credentials = await passwordCredentials(password);
  for (const user of [reviewer, employee]) {
    app.store.save([{ id: user.personId, type: 'Person', data: { nameZh: user.name } }]);
    app.store.saveAccount({ ...user, expiresAt: null, managementOrgId: null, active: true }, credentials);
  }
  app.store.save([{ id: recordId, type: 'Requirement', data: { nameZh: '巡检验收需求' } }]);
  app.store.saveThread(employee.username, { id: 'source-chat', kind: 'requirement-analysis', title: '巡检验收需求',
    updatedAt: '2026-12-01T02:13:00Z', materials: [], messages: [
      { id: 'question', role: 'user', content: '请核对巡检验收条件。', createdAt: '2026-12-01T02:10:00Z' },
      { id: 'skill-reply', role: 'assistant', content: '已核对巡检验收条件。', createdAt: '2026-12-01T02:11:00Z',
        skillLoads: [{ id: 'skillhub-14-501', name: basic.displayName, version: '1.0.0' }] },
      { id: 'version-question', role: 'user', content: '请按新版本核对。', createdAt: '2026-12-01T02:11:10Z' },
      { id: 'new-version-reply', role: 'assistant', content: '已按新版完成。', createdAt: '2026-12-01T02:11:20Z',
        skillLoads: [{ id: 'skillhub-14-502', name: basic.displayName, version: '2.0.0' }] },
      { id: 'follow-up', role: 'user', content: '验收由谁签字？', createdAt: '2026-12-01T02:12:00Z' },
      { id: 'last-reply', role: 'assistant', content: '请项目负责人签字。', createdAt: '2026-12-01T02:13:00Z' },
    ] });
  app.store.saveAnalysisOrigin(recordId, { username: employee.username, threadId: 'source-chat', itemId: 'inspection',
    customerText: '请核对巡检验收条件。', materials: [] });
  app.store.db.prepare('INSERT INTO analysis_learning VALUES(?,?,?,?,?,?,?,?)').run('source-method', employee.username,
    'source-chat', recordId, 'published', 1, recent[0].time, JSON.stringify({ recordId, skill: { name: source.slug } }));

  const fixture = catalogFixture();
  async function signedIn(user, role) {
    const page = await returningUserPage(browser, app);
    const assertNoRegistryRequest = await fixture.connect(page, role);
    await login(page, origin, user, password);
    await openSidebarItem(page, '平台能力', 'Skill 中心');
    return { page, assertNoRegistryRequest };
  }
  const member = await signedIn(employee, 'employee');
  const author = await signedIn(maintainer, 'maintainer');
  const approver = await signedIn(reviewer, 'reviewer');
  const center = page => page.locator('.skill-center');
  const card = (page, skill = basic) => center(page).getByRole('listitem').filter({ has: page.getByText(skill.summary, { exact: true }) });
  const detail = page => page.getByRole('dialog', { name: '技能详情' });
  const openDetails = (page, skill) => card(page, skill).getByRole('button', { name: '查看技能详情' }).click();
  const closeDetails = page => detail(page).getByRole('button', { name: '关闭技能详情' }).click();
  const openMaintenance = page => page.getByRole('button', { name: '维护管理', exact: true }).click();

  await member.page.getByRole('heading', { name: basic.displayName }).waitFor();
  const search = center(member.page).getByRole('search');
  const inputBounds = await search.getByRole('searchbox').boundingBox();
  const buttonBounds = await search.getByRole('button', { name: '搜索', exact: true }).boundingBox();
  assert.ok(inputBounds && buttonBounds);
  assert.ok(Math.abs(inputBounds.height - buttonBounds.height) <= 1, '搜索框和按钮应等高');
  assert.ok(Math.abs(inputBounds.y + inputBounds.height / 2 - buttonBounds.y - buttonBounds.height / 2) <= 1, '搜索框和按钮应垂直对齐');
  assert.equal(await member.page.getByRole('button', { name: '维护管理', exact: true }).count(), 0);
  await openDetails(member.page);
  await detail(member.page).getByText('逐项核对验收条件和签字人。').waitFor();
  await detail(member.page).getByText('check', { exact: true }).waitFor();
  assert.equal(await detail(member.page).getByText('delivery/check').count(), 0);
  assert.equal(await detail(member.page).getByRole('button', { name: '停用方法' }).count(), 0);
  assert.equal(await card(member.page).getByRole('button', { name: '在需求分析中使用' }).count(), 0);
  await detail(member.page).getByRole('button', { name: '收藏并启用' }).click();
  await detail(member.page).getByRole('button', { name: '取消收藏' }).waitFor();
  await closeDetails(member.page);
  await center(member.page).getByRole('status').filter({ hasText: '已收藏并启用办理方法。' }).waitFor();
  await card(approver.page).getByRole('button', { name: '收藏并启用：' + basic.displayName, exact: true }).waitFor();
  await member.page.getByRole('button', { name: '我的技能', exact: true }).click();
  await openDetails(member.page);
  await detail(member.page).getByRole('button', { name: '取消收藏' }).click();
  await member.page.getByText('还没有收藏办理方法。').waitFor();
  assert.equal(await detail(member.page).count(), 0);
  assert.equal(await member.page.evaluate(() => document.activeElement.id), 'skill-list-title');
  const pickerQueries = [];
  member.page.on('request', request => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/api/skill-center' && searchParams.has('favorite')) pickerQueries.push(searchParams);
  });
  await member.page.getByRole('region', { name: '近期使用' }).getByRole('listitem').filter({ hasText: '1.0.0' })
    .getByRole('link', { name: recent[0].title }).click();
  await member.page.waitForURL('**/#analysis/source-chat?turn=skill-reply');
  await member.page.getByRole('log', { name: '对话消息' }).locator('article:focus').getByText('已核对巡检验收条件。', { exact: true }).waitFor();
  await member.page.locator('article:focus').getByText('需求验收核对 · 1.0.0', { exact: true }).waitFor();
  await member.page.locator('#rna-message-new-version-reply').getByText('需求验收核对 · 2.0.0', { exact: true }).waitFor();
  assert.equal(await member.page.locator('#rna-message-last-reply').getByRole('list', { name: '本轮采用的办理方法' }).count(), 0);
  const composer = member.page.getByRole('textbox', { name: '需求或追问' });
  await composer.fill('补充实际验收记录');
  await member.page.locator('.rna-composer input[type="file"]').setInputFiles({ name: '核对原件.txt', mimeType: 'text/plain', buffer: Buffer.from('验收原件', 'utf8') });
  const browse = member.page.getByRole('button', { name: '找适用技能' });
  await browse.focus();
  await browse.press('Enter');
  const assistantFilter = member.page.getByLabel('适用助手');
  await assistantFilter.waitFor();
  assert.equal(await assistantFilter.inputValue(), 'analysis');
  await assistantFilter.selectOption('project-planning');
  await member.page.getByText('没有找到匹配的办理方法。').waitFor();
  await assistantFilter.selectOption('analysis');
  await card(member.page).getByRole('button', { name: '收藏并启用：' + basic.displayName }).click();
  await member.page.getByRole('button', { name: '返回原对话', exact: true }).click();
  await member.page.waitForURL(url => decodeURIComponent(url.hash) === '#analysis/source-chat?turn=skill-reply');
  assert.equal(await composer.inputValue(), '补充实际验收记录');
  await member.page.getByText('核对原件.txt', { exact: true }).waitFor();
  assert.equal(await browse.evaluate(element => element === document.activeElement), true);
  const turnPicker = member.page.getByRole('combobox', { name: '办理方法' });
  assert.equal(await turnPicker.inputValue(), '');
  await turnPicker.selectOption('none');
  assert.equal(await member.page.getByRole('button', { name: '发送', exact: true }).isEnabled(), true);
  await turnPicker.selectOption('14/delivery/check');
  assert.equal(await turnPicker.inputValue(), '14/delivery/check');
  assert.deepEqual(pickerQueries.map(params => [params.get('assistant'), params.get('view')]),
    [['analysis', 'picker'], ['analysis', 'picker']]);
  await openSidebarItem(member.page, '平台能力', 'Skill 中心');
  await member.page.getByRole('searchbox').fill('无匹配');
  await member.page.getByRole('button', { name: '搜索', exact: true }).click();
  await member.page.getByText('没有找到匹配的办理方法。').waitFor();
  await member.page.getByRole('button', { name: '清除搜索' }).click();
  await member.page.getByRole('button', { name: '下一页' }).click();
  await member.page.getByRole('heading', { name: extra.displayName }).waitFor();
  await member.page.getByRole('button', { name: '上一页' }).click();
  await member.page.getByRole('searchbox').fill(extra.displayName);
  await member.page.getByRole('button', { name: '搜索', exact: true }).click();
  await card(member.page, extra).getByRole('button', { name: '收藏并启用：' + extra.displayName }).click();
  await card(member.page, extra).getByRole('button', { name: '在需求分析中使用' }).click();
  const selected = member.page.getByRole('combobox', { name: '办理方法' });
  await selected.locator('option', { hasText: extra.displayName }).waitFor({ state: 'attached' });
  assert.equal(await selected.inputValue(), '35/delivery/last-method');

  await openMaintenance(approver.page);
  const queue = approver.page.getByRole('region', { name: '审核与发布' });
  const reviewFile = approver.page.getByRole('dialog', { name: '审核稿件' });
  const closeReview = () => reviewFile.getByRole('button', { name: '关闭审核稿件' }).click();
  const originalReview = queue.getByRole('listitem').filter({ has: approver.page.getByText('版本 1.0.0', { exact: true }) });
  await originalReview.getByRole('button', { name: '审阅技能' }).click();
  await reviewFile.getByText('核对该需求附件中的验收清单。').waitFor();
  await reviewFile.getByRole('button', { name: '通过并发布', exact: true }).click();
  await queue.getByText('已通过审核，等待维护人关联来源。', { exact: true }).waitFor();
  assert.equal(await originalReview.count(), 0);
  await queue.getByRole('button', { name: '已处理' }).click();
  await originalReview.getByText('待关联来源', { exact: true }).waitFor();
  await originalReview.getByRole('button', { name: '查看审核记录' }).click();
  await reviewFile.getByText('核对该需求附件中的验收清单。').waitFor();
  assert.equal(await reviewFile.getByRole('button', { name: '完成来源关联' }).count(), 0);
  await closeReview();
  assert.equal(fixture.sourceLinked(), false);
  await queue.getByRole('button', { name: '待我审核' }).click();

  await openSidebarItem(author.page, '研发交付', '需求管理');
  await author.page.getByRole('button', { name: '巡检验收需求', exact: true }).click();
  await author.page.getByRole('link', { name: '关联到 Skill 中心', exact: true }).click();
  await author.page.getByRole('button', { name: '查看来源需求', exact: true }).waitFor();
  await author.page.getByText('巡检验收需求', { exact: true }).waitFor();
  await author.page.getByRole('heading', { name: similar.displayName, exact: true }).waitFor();
  const approvedCandidate = center(author.page).getByRole('listitem').filter({
    has: author.page.getByRole('heading', { name: source.displayName, exact: true }),
  }).getByRole('button', { name: '查看技能详情' });
  await approvedCandidate.click();
  await detail(author.page).getByText('核对该需求附件中的验收清单。').waitFor();
  await detail(author.page).getByText(/1\.0\.0 关联到「巡检验收需求」/u).waitFor();
  await detail(author.page).getByRole('button', { name: '取消关联' }).click();
  assert.equal(fixture.sourceLinked(), false);
  await approvedCandidate.click();
  await detail(author.page).getByText('核对该需求附件中的验收清单。').waitFor();
  assert.equal(fixture.sourceLinked(), false);
  await detail(author.page).getByRole('button', { name: '确认关联' }).click();
  await author.page.getByRole('status').filter({ hasText: '关联到来源需求' }).waitFor();
  assert.equal(fixture.sourceLinked(), true);
  await author.page.getByText('导入 SKILL.md', { exact: true }).click();
  const markdown = author.page.getByLabel('或粘贴 SKILL.md 内容');
  async function saveDraft(version, body, receipt, attachFile = false) {
    const content = submission(version, body);
    if (attachFile) {
      await author.page.getByLabel('选择文件').setInputFiles({ name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from(content, 'utf8') });
    } else {
      await markdown.fill(content);
    }
    await author.page.getByRole('button', { name: '核对导入内容' }).click();
    await author.page.getByRole('heading', { name: preview.displayName }).waitFor();
    await author.page.getByRole('button', { name: '保存草稿' }).click();
    await author.page.getByText(receipt, { exact: true }).waitFor();
  }
  await saveDraft('2.1.0', '核对交付物与出处。', '已保存草稿，第 2 次修订。', true);
  await author.page.getByRole('button', { name: '保存草稿' }).click();
  await author.page.getByText('草稿内容一致，仍为第 2 次修订。').waitFor();
  const openDraft = async revision => {
    await author.page.getByRole('button', { name: '查看我的草稿' }).click();
    await author.page.getByRole('button', { name: preview.displayName + ' · 第 ' + revision + ' 次修订' }).click();
  };
  await openDraft(2);
  assert.match(await markdown.inputValue(), /核对交付物与出处/u);
  const submit = author.page.getByRole('button', { name: '提交审核', exact: true });
  await submit.click();
  const submissionRecord = author.page.getByRole('region', { name: '送审记录' });
  await submissionRecord.getByText('版本 2.1.0 · 待审核', { exact: true }).waitFor();
  assert.equal(await submit.isDisabled(), true);

  await queue.getByRole('button', { name: '刷新审核列表' }).click();
  assert.equal(await queue.getByRole('button', { name: '待我审核' }).getAttribute('aria-pressed'), 'true');
  const firstReview = queue.getByRole('listitem').filter({ has: approver.page.getByText('版本 2.1.0', { exact: true }) });
  await firstReview.getByRole('button', { name: '审阅技能' }).click();
  await reviewFile.getByText('核对交付物与出处。').waitFor();
  await closeReview();
  const otherReview = queue.getByRole('listitem').filter({ hasText: '并行待审稿' });
  await otherReview.getByRole('button', { name: '审阅技能' }).click();
  await reviewFile.getByRole('alert').waitFor();
  assert.match(await reviewFile.getByRole('alert').textContent(), /并行稿件暂时无法读取/u);
  assert.equal(await reviewFile.getByRole('button', { name: '通过并发布' }).count(), 0);
  await reviewFile.getByRole('button', { name: '重新读取稿件' }).click();
  await reviewFile.getByText('办理「并行待审稿」版本 3.0.0').waitFor();
  await closeReview();
  await firstReview.getByRole('button', { name: '审阅技能' }).click();
  await reviewFile.getByText('核对交付物与出处。').waitFor();
  assert.equal(await reviewFile.getByRole('button', { name: '退回修改' }).isDisabled(), true);
  await reviewFile.getByLabel('退回原因').fill('需补充通过条件');
  await reviewFile.getByRole('button', { name: '退回修改' }).click();
  await queue.getByText('已退回修改。', { exact: true }).waitFor();
  assert.equal(await firstReview.count(), 0);
  await queue.getByRole('button', { name: '已处理' }).click();
  await firstReview.getByText('已退回', { exact: true }).waitFor();
  await queue.getByRole('button', { name: '待我审核' }).click();
  await openDraft(2);
  await author.page.getByText('审核说明　需补充通过条件').waitFor();
  await saveDraft('2.1.1', '通过条件为原件签字齐全。', '已保存草稿，第 3 次修订。');
  await author.page.getByLabel('修订说明').fill('补充通过条件');
  await submit.click();
  await submissionRecord.getByText('版本 2.1.1 · 待审核', { exact: true }).waitFor();
  await queue.getByRole('button', { name: '刷新审核列表' }).click();
  const updatedReview = queue.getByRole('listitem').filter({ has: approver.page.getByText('版本 2.1.1', { exact: true }) });
  await updatedReview.getByRole('button', { name: '审阅技能' }).click();
  await reviewFile.getByText('通过条件为原件签字齐全。').waitFor();
  await reviewFile.getByText('修订说明 补充通过条件', { exact: true }).waitFor();
  await reviewFile.getByText(/上次退回（版本 2\.1\.0.+需补充通过条件/u).waitFor();
  const sourceRecordLink = reviewFile.getByRole('link', { name: '来源需求：巡检验收需求（新标签页）' });
  const openedSource = approver.page.waitForEvent('popup');
  await sourceRecordLink.click();
  const sourcePage = await openedSource;
  await sourcePage.getByRole('heading', { name: '巡检验收需求', exact: true }).waitFor();
  await sourcePage.close();
  await reviewFile.getByText('通过条件为原件签字齐全。').waitFor();
  await reviewFile.getByRole('button', { name: '通过并发布', exact: true }).click();
  await queue.getByText('已通过审核并发布。').waitFor();
  await openDraft(3);
  await submissionRecord.getByText('版本 2.1.1 · 已发布', { exact: true }).waitFor();

  await approver.page.getByRole('button', { name: '管理已发布技能', exact: true }).click();
  await card(approver.page, source).getByText('版本 2.1.1', { exact: true }).waitFor();
  await openDetails(approver.page);
  await detail(approver.page).getByLabel('办理原因（必填）').fill('客户已更新验收清单');
  await detail(approver.page).getByRole('button', { name: '停用方法' }).click();
  await detail(approver.page).getByText('已停用办理方法。').waitFor();
  assert.equal(await card(approver.page).getByRole('button', { name: '在需求分析中使用' }).count(), 0);
  await detail(approver.page).getByRole('button', { name: '恢复使用' }).click();
  await detail(approver.page).getByText('已恢复办理方法。').waitFor();
  await closeDetails(approver.page);

  await openDetails(approver.page, source);
  await detail(approver.page).getByText('2.1.1', { exact: true }).waitFor();
  fixture.advanceSourceVersion('2.2.0');
  await detail(approver.page).getByLabel('办理原因（必填）').fill('已核对此前版本');
  await detail(approver.page).getByRole('button', { name: '停用方法' }).click();
  await detail(approver.page).getByText(/已发布新版本 2\.2\.0/u).waitFor();
  assert.equal(await detail(approver.page).getByRole('button', { name: '停用方法' }).isDisabled(), true);
  await detail(approver.page).getByRole('button', { name: '重新读取详情' }).click();
  await detail(approver.page).getByText('2.2.0', { exact: true }).waitFor();
  await detail(approver.page).getByRole('button', { name: '停用方法' }).click();
  await detail(approver.page).getByText('已停用办理方法。').waitFor();
  fixture.advanceSourceVersion('2.3.0');
  await detail(approver.page).getByRole('button', { name: '恢复使用' }).click();
  await detail(approver.page).getByText(/已发布新版本 2\.3\.0/u).waitFor();
  await detail(approver.page).getByRole('button', { name: '重新读取详情' }).click();
  await detail(approver.page).getByRole('button', { name: '启用新版' }).click();
  await detail(approver.page).getByText('已启用新版办理方法。').waitFor();
  await closeDetails(approver.page);

  await openSidebarItem(member.page, '平台能力', 'Skill 中心');
  await card(member.page, source).getByRole('button', { name: '查看技能详情' }).waitFor();
  const firstCard = card(member.page), nextCard = card(member.page, source);
  const desktop = member.page.viewportSize();
  const firstDesktop = await firstCard.boundingBox(), nextDesktop = await nextCard.boundingBox();
  assert.equal(firstDesktop.y, nextDesktop.y, '桌面端的两张技能卡片应并排');
  assert.ok(nextDesktop.x >= firstDesktop.x + firstDesktop.width);
  const detailTrigger = firstCard.getByRole('button', { name: '查看技能详情' });
  await detailTrigger.focus();
  const positions = () => center(member.page).locator('.skill-cards > li').evaluateAll(items =>
    items.map(item => item.getBoundingClientRect().toJSON()));
  const initial = await positions();
  await detailTrigger.press('Enter');
  await detail(member.page).getByText('逐项核对验收条件和签字人。').waitFor();
  assert.ok(await detail(member.page).evaluate(dialog => dialog.matches(':modal')));
  assert.deepEqual(await positions(), initial, '显示详情时所有技能卡片都应保留原位');
  await member.page.keyboard.press('Escape');
  await detail(member.page).waitFor({ state: 'detached' });
  assert.ok(await detailTrigger.evaluate(node => node === document.activeElement));
  assert.deepEqual(await positions(), initial);
  await member.page.setViewportSize({ width: 390, height: 844 });
  const firstMobile = await firstCard.boundingBox(), nextMobile = await nextCard.boundingBox();
  assert.equal(firstMobile.x, nextMobile.x, '手机端的两张技能卡片应纵排');
  assert.ok(nextMobile.y >= firstMobile.y + firstMobile.height);
  await member.page.setViewportSize(desktop);
  fixture.setSourceReadable(false);
  await openDetails(member.page, source);
  await detail(member.page).getByText('当前账号无法查看此办理方法').waitFor();
  assert.equal(await detail(member.page).getByText('核对该需求附件中的验收清单。').count(), 0);
  await closeDetails(member.page);
  await member.page.getByRole('button', { name: '新手教程', exact: true }).click();
  const guide = member.page.getByRole('dialog').filter({ has: member.page.getByRole('button', { name: '跳过全部引导' }) });
  await guide.getByText('打开你的收藏和办理记录', { exact: true }).waitFor();
  await guide.getByRole('button', { name: '跳过', exact: true }).click();
  fixture.setSourceReadable(true);

  await openDetails(approver.page, source);
  await detail(approver.page).getByLabel('办理原因（必填）').fill('来源方法已由新版流程取代');
  await detail(approver.page).getByRole('button', { name: '停用方法' }).click();
  await detail(approver.page).getByRole('button', { name: '归档方法' }).click();
  await detail(approver.page).getByRole('button', { name: '确认归档' }).click();
  await detail(approver.page).getByText('已归档办理方法。').waitFor();
  assert.equal(await detail(approver.page).getByRole('button', { name: '恢复使用' }).count(), 0);
  await closeDetails(approver.page);
  await approver.page.getByRole('button', { name: '技能广场', exact: true }).click();
  await card(approver.page).getByRole('button', { name: '收藏并启用：' + basic.displayName, exact: true }).waitFor();
  assert.equal(await card(approver.page, source).count(), 0);
  await approver.page.reload();
  await openMaintenance(approver.page);
  await approver.page.getByRole('button', { name: '管理已发布技能', exact: true }).click();
  await card(approver.page, source).getByText('已归档', { exact: true }).waitFor();

  for (const { page, assertNoRegistryRequest } of [member, author, approver]) {
    assert.equal(await center(page).getByText(/SkillHub|个人令牌|关联账户/iu).count(), 0);
    assert.equal(await center(page).locator('a[target="_blank"], input[type="password"]').count(), 0);
    assert.equal(await page.getByRole('button', { name: '登录', exact: true }).count(), 0);
    assert.equal(page.context().pages().length, 1);
    assert.equal(new URL(page.url()).origin, origin);
    assertNoRegistryRequest();
    if (page === member.page) {
      await page.getByLabel('适用助手').selectOption('knowledge-search');
      await card(page, knowledge).getByRole('button', { name: '收藏并启用：' + knowledge.displayName }).click();
      await card(page, knowledge).getByRole('button', { name: '在查研发知识中使用' }).click();
      await page.waitForURL(url => decodeURIComponent(url.hash).startsWith('#assistant/knowledge/'));
      await page.getByRole('combobox', { name: '办理方法' }).locator('option:checked').filter({ hasText: knowledge.displayName }).waitFor({ state: 'attached' });
      await page.route('**/api/assistant/chat', route => route.fulfill({ status: 400, json: { error: '已核对发送请求' } }));
      await page.locator('.aw-composer textarea').fill('请对照两份关单规程。');
      const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/assistant/chat');
      await page.locator('.aw-send').click();
      const input = (await sent).postDataJSON();
      assert.equal(input.capabilityId, 'knowledge.search');
      assert.equal(input.skillMode, 'manual');
      assert.equal(input.sourceOnly, undefined);
      assert.ok(!input.contextId);
    }
    await page.close();
  }
});
