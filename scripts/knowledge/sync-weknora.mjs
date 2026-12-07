import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';

const [mode, directory, verify, ...extra] = process.argv.slice(2);
if (mode !== '--work' || !directory || (verify !== undefined && verify !== '--verify') || extra.length) {
  throw new Error('用法：node scripts/knowledge/sync-weknora.mjs --work <工作库目录> [--verify]');
}
if (!process.env.RD_NEXUS_WEKNORA_URL?.trim()) throw new Error('请先配置并核对目标 WeKnora 服务');

const filename = resolve(directory, 'work.sqlite');
const work = await stat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; });
if (!work?.isFile()) throw new Error('所选目录缺少现有工作库 work.sqlite');
const app = createApp({ filename });
try {
  const result = await app.syncKnowledge({ verify: verify === '--verify' });
  console.log(JSON.stringify(result));
  if (result.failed) process.exitCode = 1;
} finally {
  await app.close();
}
