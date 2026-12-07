import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../../src/api/api.js';

test('工作区区分读取失败和结果未收到并保留业务错误', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  fetch.mock.mockImplementation(async () => new Response('<h1>Service unavailable</h1>', { status: 503 }));
  await assert.rejects(api('/session'), { status: 503, message: '暂时无法读取，请检查网络后重试。' });
  await assert.rejects(api('/records', {}), { status: 503, message: '暂未收到办理结果，请检查网络后重试。' });
  fetch.mock.mockImplementation(async () => Response.json({ error: '记录已更新', details: { code: 'record-version-conflict' } }, { status: 409 }));
  await assert.rejects(api('/records/Q', {}, 'PUT'), { status: 409, message: '记录已更新', details: { code: 'record-version-conflict' } });
  fetch.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(api('/records', {}), { message: '暂未收到办理结果，请检查网络后重试。' });
});
