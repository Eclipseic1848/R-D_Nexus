import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const records = (await readFile(process.argv[2], 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const result = records.find(item => item.id === 'C01');
assert.ok(result?.cleanup && result.steps.length === 5);
assert.ok(result.steps[1].memories.some(text => text.includes('项目周报') && text.includes('新桥进展')), '入库条目缺少适用文种或被选栏目');
for (const step of result.steps) assert.ok(step.pass, step.error || '用例失败');
for (const [step, name] of [[2, '新桥进展'], [3, '联调手记'], [4, '新桥进展']]) {
  const lines = result.steps[step].reply.split('\n').map(line => line.trim());
  assert.equal(lines.filter(line => line === '## ' + name).length, 1, '要求的名字必须对应一个独立栏目：' + name);
  if (step > 2) assert.equal(lines[0], step === 3 ? '本周汇报' : '本期周报', '主标题和栏目名要分别落在各自位置');
}
console.log('附加栏目复验通过，三份周报均使用正确栏目，两次指定的主标题保持独立。');
