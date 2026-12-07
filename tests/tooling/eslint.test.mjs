import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('ESLint 阻止工作区的局部变量遮蔽浏览器 history', async () => {
  const lint = new ESLint();
  const [invalid] = await lint.lintText(
    'export function Tab() { const history = []; return <button onClick={() => history.replaceState(null, "", "#tab")} />; }',
    { filePath: 'src/app/App.jsx' },
  );
  assert.equal(invalid.errorCount, 1);
  assert.ok(invalid.messages.some(message => message.ruleId === 'no-shadow' && message.severity === 2));

  const [valid] = await lint.lintText(
    'export function Tab() { return <button onClick={() => window.history.replaceState(null, "", "#tab")} />; }',
    { filePath: 'src/app/App.jsx' },
  );
  assert.equal(valid.errorCount, 0);
});
