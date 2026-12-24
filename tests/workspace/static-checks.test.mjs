import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

test('静态检查覆盖服务端 TS 和前端 TSX、JSX 的 Hooks 依赖', async () => {
  const lint = new ESLint();
  const check = async (filePath, code, rule) => {
    const [result] = await lint.lintText(code, { filePath });
    assert.ok(result.messages.some(message => message.ruleId === rule), filePath);
  };
  await check('server/assistants/model-settings.ts', 'function value(): number { return 0; return 1; }', 'no-unreachable');
  for (const file of ['src/work-reports/WorkReport.tsx', 'src/app/App.jsx']) {
    await check(file, 'function Page({ id }) { useEffect(() => load(id), []); return <div />; }', 'react-hooks/exhaustive-deps');
  }
});
