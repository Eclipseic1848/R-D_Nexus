import { access } from 'node:fs/promises';
import test from 'node:test';

test('构建生成 Sites 发布所需的三个文件', async () => {
  await access(new URL('../../dist/client/index.html', import.meta.url));
  await access(new URL('../../dist/server/index.js', import.meta.url));
  await access(new URL('../../dist/.openai/hosting.json', import.meta.url));
});
