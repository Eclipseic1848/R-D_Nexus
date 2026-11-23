import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';

test('正式 HTTP 入口启用安全头，长缓存只用于存在的哈希资源并按客户端协商 gzip', async () => {
  const app = createApp({ filename: ':memory:', initialAdmin: { username: 'qa.admin', name: '管理员' }, initialPassword: randomBytes(18).toString('base64url') });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const read = (path, acceptEncoding, method = 'GET', accept) => new Promise((resolve, reject) => {
    const headers = { ...(acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {}), ...(accept ? { Accept: accept } : {}) };
    const pending = request(origin + path, { method, headers }, result => {
      const chunks = [];
      result.on('data', chunk => chunks.push(chunk));
      result.on('error', reject);
      result.on('end', () => resolve({ status: result.statusCode, headers: result.headers, body: Buffer.concat(chunks) }));
    });
    pending.on('error', reject);
    pending.end();
  });
  try {
    const page = await read('/');
    assert.equal(page.status, 200);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal(page.headers['referrer-policy'], 'same-origin');
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/u);
    assert.match(page.headers['content-security-policy'], /img-src 'self' data: blob:/u);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/u);
    assert.equal(page.headers['cache-control'], 'no-cache');

    const script = page.body.toString('utf8').match(/src="(\/assets\/[^"\s]+\.js)"/u)?.[1];
    assert.ok(script, 'HTML 入口应引用已构建的脚本');
    const identity = await read(script, 'gzip;q=0, *;q=1');
    const compressed = await read(script, 'gzip, deflate, br');
    assert.equal(identity.status, 200);
    assert.equal(compressed.status, 200);
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    for (const response of [identity, compressed]) {
      assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(response.headers.vary, 'Accept-Encoding');
      assert.equal(Number(response.headers['content-length']), response.body.length);
    }
    assert.ok(compressed.body.length < identity.body.length);
    assert.deepEqual(gunzipSync(compressed.body), identity.body);
    assert.equal((await read(script, 'gzip;q=0.5, identity;q=1')).headers['content-encoding'], undefined);
    assert.equal((await read(script, 'gzip;q=0, identity;q=0')).status, 406);

    const head = await read(script, 'gzip', 'HEAD');
    assert.equal(head.headers['content-encoding'], 'gzip');
    assert.equal(head.headers['content-length'], compressed.headers['content-length']);
    assert.equal(head.body.length, 0);

    const image = await read('/rd-center-mark.png', 'gzip');
    assert.equal(image.headers['content-encoding'], undefined);
    assert.equal(image.headers['cache-control'], 'no-cache');
    for (const path of ['/assets/absent-qw3aTy12.js', '/assets/absent', '/unavailable.png']) {
      const missing = await read(path, undefined, 'GET', 'text/html');
      assert.equal(missing.status, 404);
      assert.equal(missing.headers['cache-control'], 'no-store');
      assert.match(missing.headers['content-type'], /^application\/json/u);
    }
    assert.equal((await read('/navigation/entry', undefined, 'GET', 'application/json')).status, 404);
    const navigation = await read('/navigation/entry', undefined, 'GET', 'text/html');
    assert.equal(navigation.status, 200);
    assert.equal(navigation.headers['cache-control'], 'no-cache');
    assert.deepEqual(navigation.body, page.body);
    for (const path of ['/%E0%A4%A', '/%00']) {
      const malformed = await read(path);
      assert.equal(malformed.status, 400);
      assert.match(JSON.parse(malformed.body.toString('utf8')).error, /访问地址.*无效/u);
    }
    const session = await read('/api/session', 'gzip');
    assert.equal(session.headers['cache-control'], 'no-store');
    assert.equal(session.headers['content-encoding'], undefined);
  } finally {
    await app.close();
  }
});
