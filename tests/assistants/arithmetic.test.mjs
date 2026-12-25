import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, arithmeticConflict, replyConflict } from '../../server/assistants/arithmetic.ts';

test('复合算式按优先级核算，支持小数、百分数、负数和千分位', () => {
  for (const [expression, result] of [
    ['1,234.5 × (1 − 20%) + 0.4', '988'], ['0.1 + 0.2', '0.3'], ['１２＋６＊２', '24'],
    ['-(15.5 + 2.5) / 4', '-4.5'], ['12 - (9 + 7)', '-4'], ['2.4 ÷ 12%', '20'],
    ['37.25 * 0', '0'], ['7 - -2', '9'], ['(100 - 20)%', '0.8'],
  ]) assert.equal(calculate(expression), result, expression);
  for (const invalid of ['', {}, 12, null, '1e3', '1/0', '1/(4-4)', '2(3)', '2+3人', '2 3', '2**8',
    '(1+2', '9)', '1 +', '2,5', '30%%', 'Math.max(1,2)', '1;process.exit(1)', '2'.repeat(513)]) {
    assert.equal(calculate(invalid), undefined);
  }
});

test('跨数值复算余量、分项合计和整数除法，保留正确负数及展示精度', () => {
  for (let i = 0; i < 60; i++) {
    const budget = 3 * i + 2;
    const used = i + 11;
    const valid = budget - used;
    const expression = budget + ' − ' + used;
    assert.equal(arithmeticConflict('可用：' + expression + ' ＝ ' + valid + ' 天。'), undefined);
    assert.ok(arithmeticConflict('差额：' + (valid + 3) + ' 天（' + expression + '）。'));
    assert.ok(arithmeticConflict('合计：8 + ' + expression + ' = ' + (valid + 5) + '。'));
  }
  for (const bad of ['**38 ÷ 4 ＝ 9.7**', '2 × (4+6) = 22', '2 = 1 + 4', '1/2 = 1',
    '占比：7 ÷ 10 = 60%', '（５＋３＝７）', '1. 0.7 - 0.7 = 0.1', '合计：40 − 36 ＋ 36 − 34 ＝ 10。']) {
    assert.ok(arithmeticConflict(bad), bad);
  }
  for (const good of ['- 36 − 34 = 2', '差额：36 - 38 = -2 小时', '37.5% = 3 ÷ 8', '1/3 = 33.33%', '1 ÷ 6 = 0.17',
    '0.1 + 0.2 = 0.3', '100 × 15% = 15', '数值：2,510 - 110 = 2,400 元。', '1/3 × 3 = 1', '3.25 × 1.25 = 4.06']) {
    assert.equal(arithmeticConflict(good), undefined, good);
  }
});

test('不把资料、代码、日期、批号、页码或不完整的混合单位当成独立算式', () => {
  for (const text of ['材料：“1+2=6”', '引用：1+2=6', '> 4+8=21', '示例 `2+3=4`', '```\n4+1=9\n```',
    '2026-12-23 = 2', '2 项（1-3），另有 10 − 8 = 2', '3 页（1/3）', '2026 年（1 + 2）',
    'A-42-11=9', '3小时 + 4 + 5 = 12', '4 + 5 >= 8', '8 × 2 ≈ 15', '1 × 2 = 未知',
    '5'.repeat(50000) + ' × 2 = 3']) assert.equal(arithmeticConflict(text), undefined, text.slice(0, 64));
});

test('对话、评估、问数、项目、文稿及日报说明复用同一校验，保留引文和业务字段', () => {
  const bad = '折后金额：120 × 0.75 = 95 元。';
  for (const value of [{ message: bad }, { reply: bad }, { answer: bad }, { summary: bad }, { description: bad },
    { progress: bad }, { note: bad }, { blockers: bad }, { analysis: { summary: bad } }, { sections: [{ body: bad }] },
    { rows: [{ text: bad }] }, { rows: [{ description: bad }] }]) {
    assert.equal(replyConflict(value), '120 * 0.75 = 90');
  }
  assert.equal(replyConflict({ sourceQuote: bad, rows: [{ description: bad, sourceQuote: bad }],
    evidence: [{ quote: bad }], cases: [{ expected: bad }], referenceIds: [bad], amount: 95 }), undefined);
});

test('逐项校验连等式和同一单位的前置结论，保留不同量纲与前后对比', () => {
  for (const [first, step, end] of [[12, '3 × 6 + 4 = 18 + 4', 22], [8.25, '1.5 × 2 + 4 = 3 + 4', 7]]) {
    const correct = step + ' = ' + end;
    assert.equal(arithmeticConflict('合计：' + correct + ' 千克。'), undefined);
    assert.equal(arithmeticConflict('合计：' + end + ' 千克 → ' + correct + ' 千克。'), undefined);
    assert.ok(arithmeticConflict('合计：**' + first + ' 千克** → ' + correct + ' 千克。'));
    assert.ok(arithmeticConflict('合计：' + step + ' = ' + (end + 1) + ' 千克。'));
  }
  assert.ok(arithmeticConflict('本期：3 × 8 = 11 + 12 = 24 万元。'));
  assert.ok(arithmeticConflict('2 + 7 ＝ 8 + 3'));
  assert.ok(arithmeticConflict('占比：60% → 3 ÷ 4 = 75%。'));
  assert.equal(arithmeticConflict('耗时：3 小时 → 3 × 180 = 540 元。'), undefined);
  assert.equal(arithmeticConflict('费用：3 元 → 3 ÷ 2 = 1.5 元/件。'), undefined);
  assert.equal(arithmeticConflict('调整前：3 小时 → 调整后：2 + 3 = 5 小时。'), undefined);
  assert.equal(arithmeticConflict('原预算：20 万元 → 30 万元。'), undefined);
  assert.equal(arithmeticConflict('分项：9 ÷ 10 = 0.9 = 90%'), undefined);
});
