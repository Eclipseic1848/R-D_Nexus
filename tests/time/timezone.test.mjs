import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateText, shanghaiDate, shanghaiDateTime, shanghaiInstant } from '../../src/api/api.js';
import { shanghaiDate as businessDate } from '../../shared/time/time.mjs';

test('页面与业务服务在上海零点切换日期', () => {
  const before = '2026-11-18T15:59:59.000Z';
  const midnight = '2026-11-18T16:00:00.123Z';
  assert.equal(shanghaiDate(before), '2026-11-18');
  assert.equal(businessDate(before), '2026-11-18');
  assert.equal(shanghaiDate(midnight), '2026-11-19');
  assert.equal(businessDate(midnight), '2026-11-19');
  assert.equal(dateText(midnight), '2026-11-19 00:00:00');
  assert.equal(dateText('2026-11-18'), '2026-11-18');
});

test('时间输入以上海时间往返并保留原有时点', () => {
  const instant = '2026-11-18T16:30:45.123Z';
  const input = shanghaiDateTime(instant);
  assert.equal(input, '2026-11-19T00:30:45.123');
  assert.equal(shanghaiInstant(input), instant);
  assert.equal(shanghaiInstant('2026-11-19T00:30'), '2026-11-18T16:30:00.000Z');
});
