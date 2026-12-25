import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { createApp } from '../../server/index.mjs';
import { runCoreMindJson } from '../../server/assistants/coremind-runtime.mjs';
import nacl from 'tweetnacl';
import { DatabaseSync } from 'node:sqlite';
import { testScope } from '../../shared/assistants/model-settings.ts';
import { createModelSettings, selectedModel, selectedModelKey } from '../../server/assistants/model-settings.ts';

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
    return async (status, body, suffix = '', method = body ? 'PUT' : 'GET') => {
      const res = await fetch(base + '/model-settings' + suffix, { method,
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
    await request(403, { provider: 'qwen' }, '/test', 'POST');
    await request(403, undefined, '/transfer');
  }
  assert.deepEqual(await admin(200), { ...initial, configured: { deepseek: true, qwen: false } });
  assert.match((await admin(400, next)).error, /API Key/u);
  assert.ok((await admin(200, undefined, '/transfer')).publicKey);
  await admin(400, { provider: 'qwen', model: next.qwen, workspace: 'bad.host', revision: 0 }, '/test', 'POST');
  await admin(400, { provider: 'deepseek', model: initial.deepseek, workspace: '', revision: 0, apiKey: password }, '/test', 'POST');
  await admin(409, { ...next, receipts: { qwen: 'invalid' } });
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
  // 只更换型号，沿用现有百炼密钥和工作空间。验证真实 SDK 发往兼容端点的请求体。
  const key = config.run(() => selectedModelKey(selectedModel().apiKeyEnv));
  const model = 'qwen4-max';
  config.save({ ...next, revision: 1, qwen: model });
  const frame = { id: 'chat', model, choices: [{ index: 0, delta: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] };
  mock.get('https://ws-example.cn-beijing.maas.aliyuncs.com').intercept({
    path: '/compatible-mode/v1/chat/completions', method: 'POST', headers: { authorization: 'Bearer ' + key },
  }).reply(200, 'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  const sent = t.mock.method(globalThis, 'fetch');
  const max = await config.run(run);
  const payload = JSON.parse(sent.mock.calls[0].arguments[1].body);
  assert.equal(payload.model, model);
  assert.equal(payload.enable_thinking, false);
  assert.equal(max.runtime.model, model);
  assert.deepEqual(max.value, answer);
  mock.assertNoPendingInterceptors();
  config.save({ ...next, revision: 2, workspace: '' });
  assert.equal(config.run(selectedModel).baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
});

test('密钥留空沿用原值，测试不写库，回执绑定会话与型号，保存加密且对话中的密钥不变', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'model-credentials-'));
  const filename = join(dir, 'settings.sqlite');
  const db = new DatabaseSync(filename);
  const previous = getGlobalDispatcher(), mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await mock.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const old = randomBytes(18).toString('hex'), secret = randomBytes(24).toString('hex');
  configure(t, 'DEEPSEEK_API_KEY', old);
  const config = createModelSettings(db);
  const input = { provider: 'deepseek', model: initial.deepseek, revision: 0, workspace: '' };
  const client = nacl.box.keyPair(), nonce = nacl.randomBytes(nacl.box.nonceLength);
  const bytes = nacl.box(Buffer.from(JSON.stringify([testScope(input), secret])), nonce,
    Buffer.from(config.publicKey(), 'base64'), client.secretKey);
  const sealed = Buffer.concat([client.publicKey, nonce, bytes]).toString('base64');
  const endpoint = mock.get('https://api.deepseek.com');
  const request = key => endpoint.intercept({ path: '/chat/completions', method: 'POST', headers: { authorization: 'Bearer ' + key } });
  const ok = { choices: [{ message: { content: 'OK' } }] };
  request(old).reply(200, ok);
  assert.deepEqual(await config.test(input, 'a'), { verified: true });
  request(secret).reply(401, { message: secret });
  await assert.rejects(config.test({ ...input, sealed }, 'a'), e => e.status === 422 && !e.message.includes(secret));
  assert.equal(db.prepare('SELECT count(*) n FROM assistant_model_credentials').get().n, 0);
  await assert.rejects(config.test({ ...input, sealed, model: 'deepseek-v4-pro' }, 'a'), { status: 400 });
  request(secret).reply(307, '', { headers: { location: 'https://example.org/' } });
  await assert.rejects(config.test({ ...input, sealed }, 'a'), { status: 502 });
  request(secret).reply(200, { choices: [] });
  await assert.rejects(config.test({ ...input, sealed }, 'a'), { status: 422 });
  request(secret).reply(200, ok);
  const { receipt } = await config.test({ ...input, sealed }, 'a');
  assert.ok(receipt);
  const update = { ...initial, receipts: { deepseek: receipt } };
  assert.throws(() => config.save(update, 'b'), { status: 409 });
  assert.throws(() => config.save({ ...update, deepseek: 'deepseek-v4-pro' }, 'a'), { status: 409 });
  assert.throws(() => config.save({ ...update, receipts: { ...update.receipts, qwen: 'fake' } }, 'a'), { status: 409 });
  const read = () => selectedModelKey(selectedModel().apiKeyEnv);
  config.run(() => {
    assert.equal(read(), old);
    const saved = config.save(update, 'a');
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal(read(), old);
  });
  assert.equal(config.run(read), secret);
  assert.equal(process.env.DEEPSEEK_API_KEY, old);
  assert.throws(() => config.save(update, 'a'), { status: 409 });
  config.save({ ...initial, revision: 1 }, 'a');
  const reopened = new DatabaseSync(filename);
  try { assert.equal(createModelSettings(reopened).run(read), secret); } finally { reopened.close(); }
  assert.equal((await readFile(filename)).includes(secret), false);
  assert.equal((await readFile(filename + '.model-key')).length, 32);
  mock.assertNoPendingInterceptors();
});
