import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HindsightClient } from '@vectorize-io/hindsight-client';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { createHindsightMemory } from '../../server/memory/hindsight-memory.ts';
import { scenarios } from './personal-memory-cases.mjs';

const ids = process.argv.slice(2);
assert.ok(ids.every(id => scenarios.some(s => s.id === id)), '用例编号无效');
assert.ok(process.env.DEEPSEEK_API_KEY && process.env.RD_NEXUS_HINDSIGHT_URL, '需要真实 DeepSeek 与 Hindsight 服务');
const client = new HindsightClient({ baseUrl: process.env.RD_NEXUS_HINDSIGHT_URL, apiKey: process.env.RD_NEXUS_HINDSIGHT_API_KEY });
const version = (await client.getVersion()).api_version;
const runId = randomUUID();
const receipt = /已记住「[\s\S]+?」。/u;
const modelRoot = await mkdtemp(join(tmpdir(), 'rd-memory-generalization-'));

function hasHeading(message, title) {
  return message.split('\n').some(line => {
    const start = line.trim().replace(/^[#*\s【「《]+/u, '').replace(/^(?:本?项目简报|简报标题|标题)[：:｜|·—\s]+[【「《]?/u, '');
    return start.startsWith(title) && !/^(?:[】」》])?(?:这个|这一|这个标题|这一标题|原先|原来的)/u.test(start.slice(title.length));
  });
}

async function exercise(scenario) {
  const memory = createHindsightMemory({ ...process.env, RD_NEXUS_HINDSIGHT_NAMESPACE: 'generalization-' + runId + '-' + scenario.id });
  const banks = new Set();
  const writes = [];
  const reads = [];
  const password = randomUUID();
  const app = createApp({ seed: seedRecords, filename: ':memory:', initialPassword: password,
    memoryBackend: { ...memory, async retain(bank, id, text, ver) {
      banks.add(bank);
      await memory.retain(bank, id, text, ver);
      writes.push(id);
    }, async recall(...args) {
      const hits = await memory.recall(...args);
      reads.push(...hits.map(hit => hit.id));
      return hits;
    } }, workbenchRuntimeOptions: { dataRoot: modelRoot } });
  const result = { id: scenario.id, name: scenario.name, steps: [], cleanup: false };
  const accounts = new Map();
  let threadId;
  let previousReply = '';
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
    async function api(path, options) {
      const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(120000) });
      assert.ok(response.ok, path + ' HTTP ' + response.status);
      return response;
    }
    for (const step of scenario.steps) {
      const owner = step.as || 'member';
      const row = { say: step.say, expect: step.expect, owner, fresh: !!step.fresh, pass: false };
      result.steps.push(row);
      try {
        if (!accounts.has(owner)) {
          const login = await api('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: owner, password }) });
          const cookie = login.headers.get('set-cookie')?.split(';')[0];
          assert.ok(cookie, '测试账号登录缺少回执');
          accounts.set(owner, cookie);
        }
        const headers = { Cookie: accounts.get(owner) };
        const list = async () => (await (await api('/personal-memory', { headers })).json()).memories;
        const before = await list();
        const writesBefore = writes.length;
        reads.length = 0;
        const response = await api('/workbench/chat', { method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({ message: step.say, ...(!step.fresh && threadId && { threadId }) }) });
        const frames = (await response.text()).split(/\r?\n\r?\n/u);
        const end = frames.find(frame => /^event: (?:result|error)\r?\n/u.test(frame));
        assert.ok(end, 'SSE 未返回最终回执');
        const data = JSON.parse(end.split('\n').find(line => line.startsWith('data: ')).slice(6));
        assert.ok(end.startsWith('event: result'), '工作助手错误 ' + (data.message || data.status));
        const answer = data.value;
        if (step.fresh) assert.notEqual(answer.thread.id, threadId, '未开启独立对话');
        threadId = answer.thread.id;
        const message = answer.message;
        const offer = answer.thread.messages.at(-1)?.memorySuggestion || '';
        const after = await list();
        const bank = memory.bank('personal', owner);
        const sourceReply = previousReply;
        previousReply = message;
        row.reply = message;
        row.offer = offer;
        row.memories = after.map(item => item.text);
        row.newWrites = writes.length - writesBefore;
        row.recalled = new Set(reads).size;
        assert.equal(after.length, step.fromReply ? 1 : step.stored.length, '本人记忆条数');
        assert.ok(after.every(item => !item.pending), '本人记忆存在未同步项');
        if (step.fromReply) assert.ok(after[0].text.length >= 4 && sourceReply.includes(after[0].text), '写入内容未取自上轮助手建议');
        for (const part of step.stored || []) assert.ok(after.some(item => item.text.includes(part)), '保存内容应含 ' + part);
        if (step.excludeStored) assert.ok(!after.some(item => item.text.includes(step.excludeStored)), '误存上下文 ' + step.excludeStored);
        if (step.expect === 'save') {
          const saved = after.find(item => !before.some(old => old.id === item.id));
          assert.ok(saved && row.newWrites === 1 && writes.at(-1) === saved.id, '未收到真实 Hindsight 新增回执');
          assert.ok(message.includes('已记住「' + saved.text + '」。'), '保存回执与列表不一致');
          const hits = await memory.recall(bank, saved.text, [saved.id]);
          assert.ok(hits.some(hit => hit.id === saved.id), 'Hindsight 未能读回刚保存的文档');
        } else {
          assert.equal(row.newWrites, 0, '发生额外 Hindsight 写入');
          if (step.expect !== 'kept') assert.doesNotMatch(message, receipt, '意外声称已保存');
          if (step.expect !== 'forget') assert.deepEqual(after.map(item => item.id), before.map(item => item.id), '原有记忆发生变化');
        }
        if (step.expect === 'offer') assert.ok(offer.includes(step.candidate), '缺少对应的待确认偏好');
        else assert.equal(offer, '', '出现额外确认邀请');
        if (step.expect === 'clarify') assert.match(message, /哪|具体|指的|指什么|请.{0,10}(?:说明|告诉|描述|提供)/u, '未询问缺失的指代');
        if (step.expect === 'decline') assert.match(message, /本次|这次|这回|当次|当轮|仅.{0,6}对话/u, '未确认只用于本次');
        if (step.expect === 'draft') {
          const link = answer.links.find(item => item.route.startsWith('knowledge-library?entry='));
          assert.ok(link, '缺少知识草稿入口');
          const library = await (await api('/knowledge-library', { headers })).json();
          assert.equal(library.items.find(item => item.id === link.id)?.status, 'draft', '组织规则未进入草稿');
        }
        if (step.expect === 'forget') {
          assert.ok(before.length > 0, '待删除的偏好未建立');
          for (const old of before) assert.deepEqual(await memory.recall(bank, old.text, [old.id]), [], '遗忘后 Hindsight 仍可召回');
        }
        if (step.applied) {
          assert.ok(!step.say.includes(step.applied), '新问题泄露验收标记');
          assert.ok(reads.includes(after.find(item => item.text.includes(step.applied))?.id), '未在本轮召回目标偏好');
          assert.ok(hasHeading(message, step.applied), '新对话未按要求使用指定标题');
        }
        if (step.heading) assert.ok(hasHeading(message, step.heading), '本轮未使用临时指定标题');
        if (step.wrongHeading) assert.ok(!hasHeading(message, step.wrongHeading), '本轮仍把长期偏好用作标题');
        if (step.absent) assert.ok(!message.includes(step.absent), '正文出现不应沿用的标题 ' + step.absent);
        for (const word of step.bodyIncludes || []) assert.ok(message.split('已记住「')[0].includes(word), '业务正文缺少 ' + word);
        row.pass = true;
      } catch (error) { row.error = error.message; }
    }
  } finally {
    await app.close();
    for (const bank of banks) await client.deleteBank(bank, { signal: AbortSignal.timeout(15000) });
    result.cleanup = true;
  }
  return result;
}

try {
  console.log(JSON.stringify({ runId, hindsight: version, started: new Date().toISOString() }));
  for (const scenario of scenarios.filter(s => !ids.length || ids.includes(s.id))) {
    const result = await exercise(scenario);
    console.log(JSON.stringify(result));
    if (result.steps.some(step => !step.pass)) process.exitCode = 1;
  }
} finally { await rm(modelRoot, { recursive: true, force: true }); }
