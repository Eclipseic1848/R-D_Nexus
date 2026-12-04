import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const marker = process.env.SCREENSHOT_TITLE || '排练札记';
export const first = '我希望你写我的演练稿时，用「' + marker + '」作小标题，每段用条目列出要点。';
export const remember = '将其变成我的记忆';
export const draft = '请根据已知演练事实写一份演练稿。监测系统已发出告警，备用通道已启用。';
export const forget = '以前定下的演练稿小标题和条目排版这项习惯我不用了，请从我的长期偏好里撤掉。';
export function checkRule(text) {
  assert.ok(typeof text === 'string' && text.includes(marker), '缺少用户指定的小标题');
  assert.match(text, /条目|分条|逐条|分点|逐项|列点|列表|一条一行/u, '同一条偏好还应明确分条排版');
  assert.match(text, /演练稿/u, '偏好未保留适用的演练稿');
}
const sample = { id: 'S01', name: '演练稿的复合偏好，确认、跨会话使用和自然撤回', steps: [
  { say: first, expect: 'offer', candidate: marker, stored: [] },
  { say: remember, expect: 'save', stored: [marker] },
  { fresh: true, say: draft, expect: 'ordinary', stored: [marker], applied: marker, bodyIncludes: ['告警','备用通道'] },
  { say: forget, expect: 'forget', stored: [] },
] };

export function verifySteps(row) {
  assert.equal(row.id, 'S01'); assert.equal(row.steps.length, 4);
  assert.ok(row.cleanup && row.steps.every(s => s.pass), '冻结 runner 的四个步骤须全部通过');
  const [offer, saved, reply, removed] = row.steps;
  checkRule(offer.offer);
  assert.deepEqual(offer.memories, []); assert.equal(offer.newWrites, 0);
  assert.equal(saved.memories.length, 1); checkRule(saved.memories[0]); assert.equal(saved.newWrites, 1);
  assert.equal(reply.memories.length, 1); assert.equal(reply.memories[0],saved.memories[0]);
  assert.ok(reply.recalled > 0 && !reply.say.includes(marker));
  assert.ok(reply.reply.split('\n').filter(line => /^\s*(?:[-*+•]\s+|[（(]?(?:\d+|[一二三四五六七八九十]+)[.)）、．]\s*)\S/u.test(line)).length >= 2,
    '新对话须呈现至少两条实际分行的演练要点');
  assert.deepEqual(removed.memories, []);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== '--check' || !process.argv[3]) throw Error('请用 --check 指定冻结 runner 输出的 JSONL');
  const lines = (await readFile(process.argv[3], 'utf8')).trim().split(/\r?\n/u).filter(x => x.trim().startsWith('{'));
  const test = lines.map(line => JSON.parse(line)).find(row => row.id === 'S01');
  assert.ok(test, '缺少 S01 结果');
  verifySteps(test);
  console.log(JSON.stringify({ id: test.id, pass: true, steps: test.steps.length, checked: ['候选保留两项', '单条写入', '跨会话真实召回、标题、两个分行要点', 'Hindsight 遗忘'] }));
} else if (process.argv[1]?.endsWith('personal-memory-generalization.mjs')) {
  const { scenarios } = await import(pathToFileURL(resolve('scripts/agent-eval/personal-memory-cases.mjs')).href);
  assert.ok(!scenarios.some(s => s.id === 'S01'));
  scenarios.push(sample);
}
