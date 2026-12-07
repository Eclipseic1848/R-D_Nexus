import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../../server/index.mjs';

test('正式 HTTP 入口接受已配置地址上的登录和业务请求', async () => {
  const credentials = { username: 'rd.owner', password: randomBytes(20).toString('base64url') };
  const publicOrigin = 'http://rd-nexus.intra:14188';
  const app = createApp({ filename: ':memory:', publicOrigin, initialPassword: credentials.password,
    initialAdmin: { username: credentials.username, name: '系统管理员' } });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    function send(path, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = request({
          host: '127.0.0.1', port: app.server.address().port, method: 'POST', path,
          headers: { Host: new URL(publicOrigin).host, Origin: publicOrigin, 'Content-Type': 'application/json', ...headers },
        }, response => {
          response.resume();
          response.on('end', () => resolve(response));
          response.on('error', reject);
        });
        req.on('error', reject);
        req.end(JSON.stringify(body));
      });
    }
    const login = await send('/api/login', credentials);
    assert.equal(login.statusCode, 200);
    const [cookie] = login.headers['set-cookie'];
    assert.match(cookie, /; HttpOnly; SameSite=Strict;/);
    const authenticated = { Cookie: cookie.split(';')[0] };
    const record = { type: 'Project', data: { nameZh: '巡检台账整理' } };
    assert.equal((await send('/api/records', record, authenticated)).statusCode, 201);
    assert.equal((await send('/api/records', record, { ...authenticated, Origin: 'http://other.intra' })).statusCode, 403);
  } finally { await app.close(); }
});
