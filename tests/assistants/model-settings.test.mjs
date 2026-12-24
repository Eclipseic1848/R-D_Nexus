import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { createApp } from '../../server/index.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import { createModelSettings, selectedModel } from '../../server/assistants/model-settings.ts';

const initial = { revision: 0, active: 'deepseek', deepseek: 'deepseek-flash', qwen: 'qwen-plus', workspace: '' };
const next = { ...initial, active: 'qwen', workspace: 'ws-example' };

function configure(t, name, value) {
  const before = process.env[name];
  t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
}

test('模型配置仅对指定管理员开放，切换校验服务端密钥、型号、空间与并发版本，保存不泄露凭据', async t => {
  const password = randomBytes(20).toString('hex');
  configure(t, 'DASHSCOPE_API_KEY');
  configure(t, 'DEEPSEEK_API_KEY', password);
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'admin' }, seed: () => [], initialPassword: password });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  async function client(username) {
    const login = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const Cookie = login.headers.get('set-cookie').split(';')[0];
    return async (status, body) => {
      const res = await fetch(base + '/model-settings', { method: body ? 'PUT' : 'GET',
        headers: { Cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const text = await res.text();
      assert.equal(text.includes(password), false);
      assert.equal(res.status, status, text);
      return JSON.parse(text);
    };
  }
  const admin = await client('admin');
  app.store.db.prepare("UPDATE users SET role='admin' WHERE username='manager'").run();
  for (const actor of ['member', 'manager']) {
    const request = await client(actor);
    await request(403);
    await request(403, next);
  }
  assert.deepEqual(await admin(200), { ...initial, configured: { deepseek: true, qwen: false } });
  assert.match((await admin(400, next)).error, /DASHSCOPE_API_KEY/u);
  process.env.DASHSCOPE_API_KEY = password;
  for (const invalid of [{ active: 'other' }, { qwen: 'unknown' }, { deepseek: 'qwen-plus' },
    { apiKey: password }, { workspace: 'bad.host/' }, { workspace: 'bad@host' }, { workspace: 'bad\n' }])
    await admin(400, { ...next, ...invalid });
  const saved = await admin(200, next);
  assert.equal(saved.revision, 1);
  assert.equal(saved.active, 'qwen');
  await admin(409, initial);
  assert.deepEqual(await admin(200), saved);
  const logs = app.store.db.prepare("SELECT * FROM audit WHERE action='assistant.model.configure'").all();
  assert.equal(logs.length, 1);
  assert.equal(JSON.stringify(logs).includes(password), false);
  assert.equal((await admin(200, { ...initial, revision: 1 })).active, 'deepseek');
});

test('DeepSeek 与百炼按同一请求快照路由，切换不串密钥，真实 SDK 能读取两种流式回执', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'model-settings-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const app = createApp({ filename: ':memory:', seed: () => [], initialPassword: randomBytes(16).toString('hex') });
  t.after(() => app.store.close());
  const config = createModelSettings(app.store.db);
  const previous = getGlobalDispatcher(), mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => { setGlobalDispatcher(previous); await mock.close(); });
  const answer = { message: '已核对本轮业务。' };
  for (const [host, path, env, model] of [
    ['api.deepseek.com', '/chat/completions', 'DEEPSEEK_API_KEY', initial.deepseek],
    ['ws-example.cn-beijing.maas.aliyuncs.com', '/compatible-mode/v1/chat/completions', 'DASHSCOPE_API_KEY', next.qwen],
  ]) {
    const secret = randomBytes(12).toString('hex');
    configure(t, env, secret);
    const frame = JSON.stringify({ id: 'chat', model, choices: [{ index: 0, delta: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] });
    mock.get('https://' + host).intercept({ path, method: 'POST', headers: { authorization: 'Bearer ' + secret } }).reply(200, 'data: ' + frame + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
  }
  const run = () => runCoreMindJson({ assistantId: 'wence', input: {}, systemPrompt: '按要求核对并返回结果。' }, { dataRoot });
  const ready = Promise.withResolvers();
  const first = config.run(async () => {
    assert.equal(selectedModel().model, initial.deepseek);
    await ready.promise;
    return run();
  });
  config.save(next);
  ready.resolve();
  const second = config.run(run);
  for (const [index, result] of (await Promise.all([first, second])).entries()) {
    assert.deepEqual(result.value, answer);
    assert.equal(result.runtime.model, index ? next.qwen : initial.deepseek);
  }
  mock.assertNoPendingInterceptors();
  assert.equal(createModelSettings(app.store.db).run(selectedModel).model, next.qwen);
  config.save({ ...next, revision: 1, workspace: '' });
  assert.equal(config.run(selectedModel).baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
});
