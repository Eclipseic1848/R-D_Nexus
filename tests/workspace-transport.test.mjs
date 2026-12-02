import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../server/index.mjs';

test('登录后一次读取压缩的工作区，个人数据不缓存，业务字典可单独校验版本', async t => {
  const password = randomBytes(16).toString('hex');
  const app = createApp({ filename: ':memory:', seed: () => [], initialPassword: password });
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  t.after(() => { app.server.closeAllConnections(); return app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  const login = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'member', password }) });
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const read = (path, headers) => fetch(base + path, { headers: { Cookie, ...headers } });
  const boot = await read('/state?includeCatalog=1', { 'Accept-Encoding': 'gzip' });
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get('content-encoding'), 'gzip');
  assert.equal(boot.headers.get('cache-control'), 'no-store');
  const { catalog, ...state } = await boot.json();
  assert.equal(state.user.id, 'member');
  assert.equal(catalog.version, state.catalogVersion);
  assert.deepEqual(state, await (await read('/state', { 'Accept-Encoding': 'identity' })).json());
  const { audit, ...withoutAudit } = state;
  assert.ok(Array.isArray(audit));
  assert.deepEqual(withoutAudit, await (await read('/state?includeAudit=0')).json());
  const dictionary = await read('/catalog', { 'Accept-Encoding': 'identity' });
  assert.deepEqual(catalog, await dictionary.json());
  assert.equal(dictionary.headers.get('vary'), 'Accept-Encoding');
  assert.equal(dictionary.headers.get('cache-control'), 'private, no-cache');
  const condition = { 'If-None-Match': dictionary.headers.get('etag') };
  assert.equal((await read('/catalog', condition)).status, 304);
  assert.equal((await fetch(base + '/catalog', { headers: condition })).status, 401);
  assert.equal((await fetch(base + '/state?includeCatalog=1')).status, 401);
});
