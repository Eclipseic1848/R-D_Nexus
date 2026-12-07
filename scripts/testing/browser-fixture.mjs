import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const directory = resolve('verification/browser-runs');
mkdirSync(directory, { recursive: true });
const app = createApp({ filename: resolve(directory, `${Date.now()}.sqlite`), seed: seedRecords });
app.server.listen(4190, '127.0.0.1', () => console.log('浏览器验收环境：http://127.0.0.1:4190'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close());
