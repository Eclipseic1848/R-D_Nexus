import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const python = script => ['-E', '-P', '-X', 'utf8', fileURLToPath(new URL(script, import.meta.url))];
const types = new Set(['docx', 'xlsx', 'pdf', 'pptx']);
const allowed = new Set(['path', 'systemroot', 'windir', 'appdata', 'userprofile', 'homedrive', 'homepath', 'home']);

// 仅接收业务服务整理的评估快照。文档内容经标准输入传递，不进入命令行、日志或临时文件。
export async function renderOffice({ format, title, summary, requirements, options = {} }) {
  if (!types.has(format)) throw Object.assign(new Error('请选择 Word、Excel、PDF 或 PPT 格式。'), { status: 400 });
  if (!Array.isArray(requirements) || !requirements.length
      || requirements.some(item => typeof item?.title !== 'string' || !item.title.trim())) {
    throw Object.assign(new Error('请先完成需求评估，再生成文件。'), { status: 400 });
  }
  const input = JSON.stringify({ format, title, summary, requirements, options });
  const result = await run('python', python('./office.py'), input);
  if (format === 'docx' || format === 'xlsx') return result;
  const renderer = fileURLToPath(new URL('./fixed-layout.mjs', import.meta.url));
  return run(process.execPath, [renderer], JSON.stringify({ format, sections: JSON.parse(result) }));
}

export async function previewOffice(format, content) {
  if (!types.has(format)) throw Object.assign(new Error('暂不支持该格式的在线预览。'), { status: 400 });
  return JSON.parse(await run('python', [...python('./preview.py'), format], content, true));
}

function run(command, args, input, preview = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      timeout: 12_000, maxBuffer: (preview ? 16 : 4) * 1024 * 1024, env, windowsHide: true, encoding: 'buffer',
    }, (error, bytes) => {
      if (error || !bytes.length) {
        reject(Object.assign(new Error(preview ? '预览暂时不可用，请下载文件查看。' : '文件生成失败，请稍后重试。'), { status: 503 }));
      } else resolve(bytes);
    });
    // 子进程提前结束时由上方回调统一报告失败。
    child.stdin.on('error', () => {});
    child.stdin.end(input, 'utf8');
  });
}
