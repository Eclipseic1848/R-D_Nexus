import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApp } from '../server/index.mjs';

const [mode, directory, restore, ...extra] = process.argv.slice(2);
if (mode !== '--work' || !directory || (restore !== undefined && restore !== '--restore-hindsight') || extra.length) {
  throw new Error('用法：node scripts/sync-hindsight-memory.mjs --work <工作库目录> [--restore-hindsight]');
}
if (!process.env.RD_NEXUS_HINDSIGHT_URL?.trim()) throw new Error('请配置 RD_NEXUS_HINDSIGHT_URL 并核对目标记忆服务。');

const filename = resolve(directory, 'work.sqlite');
const work = await stat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; });
if (!work?.isFile()) throw new Error('所选目录缺少现有工作库 work.sqlite。');

const app = createApp({ filename });
try {
  const { personal, shared } = await app.syncMemory({ force: restore === '--restore-hindsight' });
  console.log(JSON.stringify({ personal, shared }));
} finally {
  await app.close();
}
