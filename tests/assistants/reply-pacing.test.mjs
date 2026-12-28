import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplyPacer } from '../../src/assistants/reply-pacing.ts';

// 使用手动推进的浏览器帧，避免测试结果依赖 CI 主机速度。
function player(t) {
  let now = 100, next = 0;
  const frames = new Map();
  const motion = Object.assign(new EventTarget(), { matches: false });
  const page = Object.assign(new EventTarget(), { hidden: false });
  const browser = {
    window: { matchMedia: () => motion }, document: page,
    requestAnimationFrame(callback) { frames.set(++next, callback); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  Object.assign(globalThis, browser);
  t.after(() => { for (const key of Object.keys(browser)) delete globalThis[key]; });
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  function withoutPaint(ms) {
    now += ms;
    t.mock.timers.tick(ms);
  }
  function tick(ms = 24) {
    now += ms;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(now);
  }
  return { output: createReplyPacer(), tick, withoutPaint, frames, page, motion };
}

test('终稿已到但可见窗口不再绘制，第一帧前或输出中途停止都能结束', async t => {
  const { output, tick, withoutPaint, frames } = player(t);
  const answer = '本轮已核对完整资料。'.repeat(60);
  for (const painted of [false, true]) {
    output.push(answer);
    if (painted) tick();
    const pending = output.complete(answer);
    assert.ok(output.finishing);
    withoutPaint(500);
    assert.equal(output.read(), answer);
    assert.equal(output.finishing, false);
    assert.equal(frames.size, 0);
    await pending;
    output.reset();
  }
});

test('正常播放不被计时器截断，终稿前停帧不能提前完成，离开后旧计时器不影响新一轮', async t => {
  const { output, tick, withoutPaint } = player(t);
  const answer = '还有一段需要逐步阅读的答复。'.repeat(40);
  output.push('初稿');
  withoutPaint(900);
  assert.equal(output.finishing, false);
  const pending = output.complete(answer);
  for (let i = 0; i < 30; i++) {
    tick(16);
    withoutPaint(16);
  }
  assert.ok(output.finishing && output.read().length > 0 && output.read().length < answer.length);
  output.reset();
  await pending;
  output.push('新一轮还在接收'.repeat(50));
  tick();
  withoutPaint(2000);
  assert.equal(output.read(), '新');
  const abandoned = output.complete();
  output.dispose();
  await abandoned;
  withoutPaint(2000);
  assert.equal(output.read(), '新');
});

test('终稿与预览相同且标签已被隐藏时，不等延后的可见性事件', async t => {
  const { output, page, frames } = player(t);
  output.push('材料核对完成');
  page.hidden = true;
  const done = output.complete('材料核对完成');
  assert.equal(output.read(), '材料核对完成');
  assert.equal(frames.size, 0);
  await done;
});

test('同包终稿从首字开始，表情和组合字符不拆开，长答复按时收尾', async t => {
  const { output, tick, frames } = player(t);
  output.push('进');
  output.push('度👩‍💻e\u0301');
  tick();
  assert.equal(output.read(), '进');
  tick();
  tick();
  assert.equal(output.read(), '进度👩‍💻');
  const answer = '进度👩‍💻e\u0301' + '核对回执'.repeat(2000);
  const end = output.complete(answer);
  tick();
  assert.ok(output.read().startsWith('进度👩‍💻e\u0301'));
  assert.ok(output.read().length < answer.length);
  tick(426);
  assert.ok(output.read().length < answer.length / 2);
  tick(4400);
  await end;
  assert.equal(output.read(), answer);
  assert.equal(frames.size, 0);
});

test('需求分析整包到达时，510 字正文逐步显示，终稿不会挤在半秒内播完', async t => {
  const { output, tick, frames } = player(t);
  const answer = '请核对本轮的验收口径'.repeat(51);
  output.push(answer);
  const done = output.complete(answer);
  for (let i = 1; i <= 12; i++) {
    tick(16);
    assert.equal(output.read(), answer.slice(0, i));
  }
  for (let i = 0; i < 120; i++) tick(16);
  assert.ok(output.read().length > 100 && output.read().length < 350);
  for (let i = 0; i < 180; i++) tick(16);
  assert.equal(frames.size, 0);
  await done;
  assert.equal(output.read(), answer);
});

test('核准正文与已显示内容不同，撤回不一致的文字后仍分帧显示', async t => {
  const { output, tick } = player(t);
  output.push('本轮有三项');
  output.flush();
  const done = output.complete('本轮共有九项需求');
  assert.equal(output.read(), '本轮');
  tick();
  assert.equal(output.read(), '本轮共');
  output.flush();
  await done;
  assert.equal(output.read(), '本轮共有九项需求');
});

test('撤回清空预览和待显示文字，停止后旧队列不能继续更新', t => {
  const { output, tick, frames } = player(t);
  output.push('已撤回的原件内容');
  tick();
  output.reset();
  assert.equal(output.read(), '');
  output.push('新答复');
  tick();
  output.dispose();
  tick(500);
  assert.equal(output.read(), '新');
  assert.equal(frames.size, 0);
});

test('按核准内容替换未显示的后缀，关闭动效、离开标签或停止收尾时立即完成', async t => {
  const { output, tick, page, motion, frames } = player(t);
  output.push('现有资料待复查');
  tick();
  const done = output.complete('现已确认');
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  await done;
  assert.equal(output.read(), '现已确认');
  output.reset();
  page.hidden = false;
  motion.matches = true;
  await output.complete('直接显示');
  assert.equal(output.read(), '直接显示');
  output.reset();
  motion.matches = false;
  const final = output.complete('仅收到最终答复');
  assert.ok(output.finishing);
  output.flush();
  await final;
  assert.equal(output.read(), '仅收到最终答复');
  assert.equal(frames.size, 0);
});
