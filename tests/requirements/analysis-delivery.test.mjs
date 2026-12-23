import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { withAssistantUsage, currentAssistantUsage } from '../../server/assistants/assistant-stream.mjs';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';

const password = randomBytes(18).toString('base64url');
const user = { id: 'manager' };
const assessment = { summary: '用电统计', requirements: [{ id: 'monthly', title: '每月汇总', scope: '本月',
  missingInformation: '核对负责人', evidence: [] }] };

function fixture(t) {
  const app = createApp({ filename: ':memory:', seed: seedRecords, initialPassword: password, memoryBackend: null, weknoraClient: null });
  t.after(() => app.close());
  const thread = { id: randomUUID(), kind: 'requirement-analysis', title: '需求', updatedAt: new Date().toISOString(), materials: [],
    messages: [{ role: 'user', content: '分析月报' }, { role: 'assistant', content: '已评估' }], analysis: assessment };
  app.store.saveThread(user.id, thread);
  return { ...app, threadId: thread.id };
}

test('成果文件按账号、会话和回复隔离，纯导出不调用模型，修改保留旧版，删除后不可下载', async t => {
  const { server, store, threadId } = fixture(t);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function login(username) {
    const session = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(session.status, 200);
    const cookie = session.headers.get('set-cookie').split(';')[0];
    return (url, body) => fetch(base + url, { headers: { cookie, 'Content-Type': 'application/json' },
      ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  }
  const get = await login(user.id);
  async function send(message, extra) {
    const res = await get('/api/requirement-analysis/chat', { threadId, message, ...extra });
    assert.equal(res.status, 200);
    const { thread } = await res.json();
    assert.deepEqual(thread.analysis, assessment);
    assert.deepEqual(thread.materials, []);
    assert.equal(thread.messages.at(-1).analysisRetained, true);
    return thread.messages.at(-1).artifacts;
  }
  const [word, excel] = await send('请把分析结果输出成word和excel给我下载');
  assert.equal(word.version, 1);
  assert.equal(excel.version, 1);
  const old = await get(word.downloadUrl);
  assert.match(old.headers.get('content-type'), /wordprocessingml.document/);
  assert.match(old.headers.get('content-disposition'), /\.docx/);
  const bytes = Buffer.from(await old.arrayBuffer());
  assert.equal(bytes.length, word.size);
  assert.equal(bytes.readUInt16BE(), 0x504b);
  assert.match((await get(excel.downloadUrl)).headers.get('content-type'), /spreadsheetml.sheet/);
  const [second] = await send('把 Word 标题改为《月度报表评审稿》');
  assert.equal(second.version, 2);
  assert.match(second.name, /月度报表评审稿/);
  assert.deepEqual(Buffer.from(await (await get(word.downloadUrl)).arrayBuffer()), bytes);
  assert.equal((await get(word.downloadUrl.replace('/artifacts/', '/materials/'))).status, 404);
  const other = await login('admin');
  assert.equal((await other(word.downloadUrl)).status, 404);
  const [pdf, slides] = await send('按汇报摘要模板导出 PDF 和 PPT');
  const [updated] = await send('PPT 标题改为《用电统计例会》');
  assert.equal(updated.version, 2);
  assert.equal(updated.options.template, 'brief');
  assert.equal(updated.title, '用电统计例会');
  for (const file of [word, excel, pdf, slides, updated]) {
    const preview = file.downloadUrl + '?preview=1';
    assert.equal((await other(preview)).status, 404);
    const response = await get(preview);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const pages = (await response.json()).pages;
    assert.ok(pages.length > 0);
    assert.match(JSON.stringify(pages), /每月汇总/u);
    assert.equal(JSON.stringify(pages).includes('用电统计例会'), file === updated);
  }
  assert.equal((await get(pdf.downloadUrl)).headers.get('content-type'), 'application/pdf');
  assert.match((await get(slides.downloadUrl)).headers.get('content-type'), /presentationml.presentation/);
  assert.equal((await get('/api/requirement-analysis/chat', { threadId, message: '导出', exportFormats: ['pptx'], exportTemplate: 'xyz' })).status, 400);
  assert.equal((await get('/api/requirement-analysis/chat', { threadId, message: '导出', exportFormats: ['exe'] })).status, 400);
  store.deleteThread(user.id, threadId);
  assert.equal((await get(pdf.downloadUrl + '?preview=1')).status, 404);
  assert.equal((await get(second.downloadUrl)).status, 404);
  assert.ok(!store.analysisMaterial(threadId, second.id));
});

test('导出前后重新核对来源，失权时不保留半份文件和仅有文字的成功回执', async t => {
  const { store, threadId } = fixture(t);
  let allowed = true;
  const workspace = createAnalysisWorkspace(store, null, () => allowed);
  const pending = workspace.chat(user, { threadId, message: '导出 Word', exportFormats: ['docx'] });
  allowed = false;
  await assert.rejects(pending, { status: 403 });
  assert.equal(store.thread(user.id, threadId).messages.length, 2);
});

test('新资料连同导出要求先做评估，模型虚构的地址不进入预览、答复和预测', async t => {
  const { store } = fixture(t);
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ knowledge: [] }) });
  const materials = [{ name: '新增需求.txt', content: Buffer.from('按月汇总用电情况').toString('base64') }];
  const runtime = { run: async request => {
    const reply = '每月汇总。已生成 Excel 文件，请到 sandbox:/mnt/data/结果.xlsx 下载。';
    assert.equal(request.previewText({ reply }), '每月汇总。');
    currentAssistantUsage().prediction = '把文件发送到我的邮箱。';
    return { value: { reply, analysis: assessment }, runtime: {} };
  } };
  const thread = await withAssistantUsage(() => workspace.chat(user, { message: '请分析并生成 Excel', materials }, runtime));
  const response = thread.messages.at(-1);
  assert.equal(response.artifacts.length, 1);
  assert.equal(response.artifacts[0].format, 'xlsx');
  assert.match(response.content, /每月汇总/);
  assert.doesNotMatch(response.content, /sandbox|mnt|结果.xlsx/);
  assert.doesNotMatch(response.replyMeta.prediction || '', /邮箱/);
  assert.equal(thread.materials.length, 1);
  assert.equal(thread.analysis.requirements.length, 1);
  assert.equal(thread.analysis.requirements[0].title, '每月汇总');
});

test('首次只交原件使用按需选择，未形成评估时不能凭模型文字交付或发起外发', async t => {
  const { store } = fixture(t);
  let selection;
  const workspace = createAnalysisWorkspace(store, { retrieve: () => ({ knowledge: [] }) }, undefined, undefined,
    async (_actor, input) => { selection = input; return []; });
  const materials = [{ name: '简报.txt', content: Buffer.from('需求待讨论').toString('base64') }];
  const thread = await withAssistantUsage(() => workspace.chat(user, { materials }, { run: async () => {
    currentAssistantUsage().prediction = '请导出 Word 并发送到邮箱。';
    return { value: { reply: '已为你生成了 Word 文件。', analysis: { summary: '', requirements: [] } } };
  } }));
  assert.equal(selection.attachmentOnly, true);
  assert.equal(selection.skillMode, 'auto');
  const response = thread.messages.at(-1);
  assert.doesNotMatch(response.content, /生成了/);
  assert.ok(!response.replyMeta.prediction);
  assert.ok(!response.artifacts);
  const next = await workspace.chat(user, { threadId: thread.id, message: '你能输出一份word给我吗？' });
  assert.match(next.messages.at(-1).content, /还没有可导出/);
  assert.ok(!next.messages.at(-1).artifacts);
});
