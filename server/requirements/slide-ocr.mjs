// 单独进程离线识别，父进程限制运行时间，不向外部服务发送图片。
import { createWorker, OEM, PSM } from 'tesseract.js';

const input = [];
for await (const part of process.stdin) input.push(part);
const images = JSON.parse(Buffer.concat(input).toString('utf8'));
const worker = await createWorker('chi_sim+eng', OEM.LSTM_ONLY, {
  langPath: process.argv[2], cacheMethod: 'none', errorHandler: () => {},
});
try {
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  for (const [key, encoded] of Object.entries(images)) {
    try {
      const { data } = await worker.recognize(Buffer.from(encoded, 'base64'));
      const text = data.text.replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '').trim();
      if (data.confidence >= 55 && (text.match(/[\p{L}\p{N}]/gu)?.length >= 3 || /\p{Script=Han}{2}/u.test(text))) {
        process.stdout.write(JSON.stringify({ key, text }) + '\n');
      }
    } catch { /* 未能辨认的图在页级记录中标为待核对。 */ }
  }
} finally {
  await worker.terminate();
}
