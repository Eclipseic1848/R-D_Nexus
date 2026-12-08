import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAnalysisWorkspace } from '../../server/requirements/analysis-workspace.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { createApp } from '../../server/index.mjs';
import { generateProjectPlan } from '../../server/projects/project-planning.mjs';
import { createProjectPlanningWorkspace } from '../../server/projects/project-planning-workspace.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { openStore } from '../../server/storage/store.mjs';
import { readAssistantStream } from '../../src/assistants/assistant-stream.mjs';

test('需求分析和项目计划的追问仅携带已保存的业务历史', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'rd-business-session-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const store = openStore(':memory:', seedRecords);
  t.after(() => store.close());
  let wire, rejectResult = false, malformed = false, disconnect = false, refuse = false, providerError;
  let malformedRounds = 0;
  let resetNext = false, resetAfterText = false;
  const wireRequests = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    wire = JSON.parse(Buffer.concat(chunks).toString('utf8')).messages;
    wireRequests.push(JSON.stringify(wire));
    if (disconnect || resetNext) {
      resetNext = false;
      return req.socket.destroy();
    }
    if (providerError) {
      res.writeHead(providerError.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: providerError.message } }));
    }
    const title = JSON.stringify(wire).includes('请继续核对原先的交期') ? '确认交期' : '核对工单';
    const result = rejectResult ? { reply: '此回复未通过业务校验' }
      : { reply: '已核对', analysis: { requirements: [{ title, acceptanceCriteria: '能够查回原记录。' }] },
        plan: { tasks: [{ title, acceptanceCriteria: '能够查回原记录。' }], milestones: [] } };
    const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({
      id: 'fixture', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (resetAfterText) {
      res.write(frame({ role: 'assistant', content: '{"reply":["正在核对交付事项。"],' }, null));
      await new Promise(resolve => setTimeout(resolve, 120));
      return req.socket.destroy();
    }
    const invalid = malformed || malformedRounds > 0;
    malformedRounds = Math.max(0, malformedRounds - 1);
    res.end(frame({ role: 'assistant', content: invalid ? '缺少业务 JSON' : refuse ? '' : JSON.stringify(result) }, null)
      + frame({}, refuse ? 'content_filter' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { provider.closeAllConnections(); provider.close(resolve); }));
  const options = { dataRoot, baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: '' };
  const actor = { id: 'manager', role: 'manager' };
  const analysis = createAnalysisWorkspace(store, { retrieve: () => ({ skills: [], knowledge: [] }) });
  const planning = createProjectPlanningWorkspace({
    store, canRead: () => true, canWrite: () => true, digest: JSON.stringify,
    generate: request => generateProjectPlan(request, { run: args => runCoreMindJson(args, options) }),
  });

  for (const [name, chat] of [
    ['需求分析', (input, currentUser) => analysis.chat(actor, input, options, currentUser)],
    ['项目计划', (input, currentUser) => planning.chat(actor, 'PRJ-A', input, currentUser)],
  ]) {
    await t.test(name, async () => {
      const accepted = '需要交付工单核对清单';
      const discarded = '上轮未采纳的里程碑说明';
      const first = await chat({ message: accepted });
      rejectResult = true;
      try { await assert.rejects(chat({ threadId: first.id, message: discarded }), { status: 502 }); }
      finally { rejectResult = false; }
      const next = await chat({ threadId: first.id, message: '请继续核对原先的交期' });
      assert.equal(next.id, first.id);
      assert.equal(next.messages.length, 4);
      assert.match(next.messages[1].copyText, /核对工单[\s\S]*能够查回原记录。/u);
      assert.match(next.messages[3].copyText, /确认交期[\s\S]*能够查回原记录。/u);
      assert.doesNotMatch(next.messages[1].copyText, /确认交期/u);
      assert.doesNotMatch(next.messages[3].copyText, /核对工单/u);
      assert.deepEqual(next.messages.filter(turn => turn.role === 'user').map(turn => turn.content), [accepted, '请继续核对原先的交期']);
      assert.equal(JSON.stringify(wire).split(accepted).length - 1, 1);
      assert.doesNotMatch(JSON.stringify(wire), /上轮未采纳的里程碑说明|此回复未通过业务校验/u);
      assert.doesNotMatch(JSON.stringify(wire), /copyText/u);
      assert.equal(next.runtime.resumed, false);
      await assert.rejects(chat({ threadId: first.id, message: '本轮生成期间退出登录' }, () => null), { status: 401 });
      assert.deepEqual(store.thread(actor.id, first.id).messages, next.messages);
    });
  }
  await t.test('项目计划路由审计采用本轮实际运行回执', async subtest => {
    let failedRuntime;
    const app = createApp({ filename: ':memory:', seed: seedRecords,
      projectPlanningRuntimeOptions: { run: async args => {
        try { return await runCoreMindJson(args, options); }
        catch (error) { failedRuntime = error.runtime; throw error; }
      } } });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    subtest.after(() => app.close());
    const token = app.store.createSession(actor);
    const message = '请核对交付工单依据';
    const chat = (stream = false) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/project-planning/PRJ-A/chat', {
      method: 'POST', headers: { Cookie: 'rd_session=' + token, 'Content-Type': 'application/json',
        ...(stream && { Accept: 'text/event-stream' }) }, body: JSON.stringify({ message }),
    });
    const response = await chat();
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    const { version, model, runId } = body.thread.runtime;
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.equal(version, manifest.dependencies['coremind-ai']);
    assert.ok(runId);
    malformed = true;
    try { assert.equal((await chat()).status, 502); } finally { malformed = false; }
    const receipts = app.store.audits().filter(item => item.action === 'assistant.model.run' && item.subject === 'project-planning');
    assert.equal(receipts.length, 2);
    assert.ok(failedRuntime?.runId && failedRuntime.runId !== runId);
    for (const [result, id] of [['成功', runId], ['失败', failedRuntime.runId]]) {
      const receipt = receipts.find(item => item.result === result);
      assert.equal(receipt.actor, actor.id);
      assert.ok(receipt.detail.endsWith(`CoreMind ${version}，模型 ${model}，运行编号 ${id}`));
      assert.equal(receipt.detail.includes('失败分类 输出格式'), result === '失败');
      assert.match(receipt.detail, result === '失败'
        ? /首次：收到终稿\/终稿不可解析为对象，格式纠正：收到终稿\/终稿不可解析为对象/u
        : /首次：收到终稿\/对象已解析/u);
      assert.ok(!receipt.detail.includes(message));
    }
    malformedRounds = 1;
    const corrected = await chat();
    assert.equal(corrected.status, 200);
    const { thread: correctedThread } = await corrected.json();
    const correction = app.store.audits().find(item => item.action === 'assistant.model.run'
      && item.detail.includes(correctedThread.runtime.runId));
    assert.match(correction.detail, /首次：收到终稿\/终稿不可解析为对象，格式纠正：收到终稿\/对象已解析/u);
    assert.ok(correction.detail.includes('首次运行编号 ' + correctedThread.runtime.parseRounds[0].runId));
    refuse = true;
    let filtered;
    try { filtered = await chat(); } finally { refuse = false; }
    const refusal = app.store.audits().find(item => item.action === 'assistant.model.run' && item.detail.includes(failedRuntime.runId));
    assert.match(refusal.detail, /首次：无终稿\/供应商标记拒答/u);
    assert.equal(filtered.status, 502);
    assert.ok(!refusal.detail.includes('格式纠正') && !refusal.detail.includes(message));
    disconnect = true;
    try {
      const stream = await chat(true);
      assert.match(stream.headers.get('Content-Type'), /text\/event-stream/u);
      await assert.rejects(readAssistantStream(stream.body, {}), { status: 502 });
    } finally { disconnect = false; }
    const interrupted = app.store.audits().find(item => item.action === 'assistant.model.run' && item.detail.includes(failedRuntime.runId));
    assert.match(interrupted.detail, /失败分类 模型服务暂时异常/u);
    assert.match(interrupted.detail, /首次：无终稿\/供应商连接异常/u);
    assert.ok(!interrupted.detail.includes(message) && !/ECONNRESET|socket/iu.test(interrupted.detail));
    for (const [status, detail, expectedStatus] of [[503, 'upstream HTTP 401', 503], [429, 'rate limit', 503], [503, 'request timed out', 504]]) {
      providerError = { status, message: detail };
      try {
        const reply = await chat();
        assert.equal(reply.status, expectedStatus, JSON.stringify(await reply.json()));
      } finally { providerError = undefined; }
      const receipt = app.store.audits().find(item => item.action === 'assistant.model.run' && item.detail.includes(failedRuntime.runId));
      assert.ok(!receipt.detail.includes('模型服务暂时异常') && !receipt.detail.includes(detail));
    }

    let first;
    for (const text of ['准备项目交付清单', '请继续核对原先的交期']) {
      resetNext = true;
      const start = wireRequests.length;
      const continued = first && { threadId: first.id };
      const stream = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/project-planning/PRJ-A/chat', {
        method: 'POST', headers: { Cookie: 'rd_session=' + token, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ ...continued, message: text }),
      });
      const { thread } = await readAssistantStream(stream.body, {});
      const attempts = wireRequests.slice(start);
      assert.equal(attempts.length, 2);
      assert.equal(attempts[0], attempts[1]);
      assert.ok(attempts.every(payload => payload.split(text).length - 1 === 1));
      assert.equal(thread.messages.length, first ? 4 : 2);
      assert.equal(thread.runtime.resumed, false);
      assert.equal(thread.runtime.transportRetries, 1);
      first = thread;
    }

    const before = wireRequests.length;
    const threadCount = app.store.db.prepare('SELECT count(*) AS total FROM assistant_threads');
    const saved = threadCount.get().total;
    resetAfterText = true;
    try {
      const stream = await chat(true);
      await assert.rejects(readAssistantStream(stream.body, {}), { status: 502 });
      assert.equal(wireRequests.length - before, 1);
      assert.equal(threadCount.get().total, saved);
    } finally { resetAfterText = false; }
    const recovered = app.store.audits().filter(item => item.action === 'assistant.model.run'
      && item.detail.includes('连接中断后重试 1 次') && item.result === '成功');
    assert.equal(recovered.length, 2);
  });
});
