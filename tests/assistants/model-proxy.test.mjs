import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

test('加载研枢入口后保留显式代理，并直接访问 NO_PROXY 指定的本机接口', async t => {
  const direct = createServer((req, res) => res.end('direct'));
  const destinations = [];
  const proxy = createServer((req, res) => {
    destinations.push(req.url);
    res.end('proxy');
  });
  for (const server of [direct, proxy]) {
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    t.after(() => new Promise(done => server.close(done)));
  }
  const port = direct.address().port;
  const proxyUrl = 'http://127.0.0.1:' + proxy.address().port;
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const program = `import './scripts/agent-eval/live.mjs';
    for (const host of ['localhost', '127.0.0.1']) {
      const response = await fetch('http://' + host + ':${port}/', { signal: AbortSignal.timeout(3000) });
      console.log(await response.text());
    }`;
  const env = { ...process.env, HTTP_PROXY: proxyUrl, NO_PROXY: '127.0.0.1' };
  for (const key of ['http_proxy', 'https_proxy', 'no_proxy', 'HTTPS_PROXY', 'NODE_OPTIONS']) delete env[key];
  const run = promisify(execFile);
  const enabled = await run(process.execPath, ['--input-type=module', '--eval', program],
    { cwd, env: { ...env, NODE_USE_ENV_PROXY: '1' }, timeout: 10000 });
  assert.equal(enabled.stdout.trim().replaceAll('\r', ''), 'proxy\ndirect');
  assert.deepEqual(destinations, ['http://localhost:' + port + '/']);
  const disabled = await run(process.execPath, ['--input-type=module', '--eval', program],
    { cwd, env: { ...env, NODE_USE_ENV_PROXY: '0' }, timeout: 10000 });
  assert.equal(disabled.stdout.trim().replaceAll('\r', ''), 'direct\ndirect');
  assert.equal(destinations.length, 1);
});
