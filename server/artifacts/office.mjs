import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const writer = fileURLToPath(new URL('./office.py', import.meta.url));
const allowed = new Set(['path', 'systemroot', 'windir', 'appdata', 'userprofile', 'homedrive', 'homepath', 'home']);

// 仅接收业务服务整理的评估快照。文档内容经标准输入传递，不进入命令行、日志或临时文件。
export async function renderOffice({ format, title, summary, requirements, options = {} }) {
  if (!['docx', 'xlsx'].includes(format)) throw Object.assign(new Error('请选择 Word 或 Excel 格式。'), { status: 400 });
  if (!Array.isArray(requirements) || !requirements.length
      || requirements.some(item => typeof item?.title !== 'string' || !item.title.trim())) {
    throw Object.assign(new Error('请先完成需求评估，再生成文件。'), { status: 400 });
  }
  const input = JSON.stringify({ format, title, summary, requirements, options });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
  return new Promise((resolve, reject) => {
    const child = execFile('python', ['-E', '-P', '-X', 'utf8', writer], {
      timeout: 12_000, maxBuffer: 4 * 1024 * 1024, env, windowsHide: true, encoding: 'buffer',
    }, (error, bytes) => {
      if (error || !bytes.length) {
        reject(Object.assign(new Error('文件生成失败，请稍后重试。'), { status: 503 }));
      } else resolve(bytes);
    });
    // 子进程提前结束时由上方回调统一报告失败。
    child.stdin.on('error', () => {});
    child.stdin.end(input, 'utf8');
  });
}
