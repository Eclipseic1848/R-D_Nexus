import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { requestTiming } from './request-timing.ts';

const gzipBytes = promisify(gzip);
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
};
const compressible = new Set(['.html', '.js', '.css', '.svg']);
const documentPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export function setResponseSecurityHeaders(res: ServerResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
}

function encodingOf(accepted: string | undefined, text: boolean, size: number) {
  const weights = new Map((accepted ?? '').toLowerCase().split(',').map(entry => {
    const [coding, weight] = entry.split(';');
    const q = weight?.trim().match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u)?.[1];
    return [coding.trim(), weight === undefined ? 1 : Number(q ?? 0)] as const;
  }));
  const wildcard = weights.get('*');
  const gzipWeight = weights.get('gzip') ?? wildcard ?? 0;
  const identityWeight = weights.get('identity') ?? (wildcard === 0 ? 0 : undefined);
  if (text && gzipWeight > 0 && (size >= 1024 || identityWeight === 0)
    && (identityWeight === undefined || gzipWeight >= identityWeight)) return 'gzip';
  return identityWeight === 0 ? null : 'identity';
}

export async function sendWorkspaceJson(req: IncomingMessage, res: ServerResponse, json: string, elapsed: () => number,
  etag?: string, timing?: ReturnType<typeof requestTiming>) {
  const encoding = encodingOf(req.headers['accept-encoding'], true, Buffer.byteLength(json));
  if (!encoding) throw Object.assign(new Error('浏览器不支持此数据的传输格式'), { status: 406 });
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Cache-Control', etag ? 'private, no-cache' : 'no-store');
  if (etag) {
    res.setHeader('ETag', etag);
    const matches = (req.headers['if-none-match'] ?? '').split(',').map(tag => tag.trim().replace(/^W\//u, ''));
    if (matches.includes('*') || matches.includes(etag.slice(2))) {
      res.writeHead(304, { 'Server-Timing': `app;dur=${elapsed()}` });
      return res.end();
    }
  }
  const body = encoding === 'gzip' ? await gzipBytes(json, { level: 3 }) : Buffer.from(json);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length,
    'Server-Timing': timing?.header(encoding === 'gzip' ? 'gzip' : 'encode') ?? `app;dur=${elapsed()}`,
    ...(encoding === 'gzip' && { 'Content-Encoding': 'gzip' }) });
  res.end(body);
}

export async function serveStatic(req: IncomingMessage, res: ServerResponse, clientRoot: string, route: string) {
  let pathname: string;
  try { pathname = decodeURIComponent(route); } catch {
    throw Object.assign(new Error('访问地址编码无效，请从平台首页重新打开'), { status: 400 });
  }
  if (pathname.includes('\0')) {
    throw Object.assign(new Error('访问地址包含无效字符，请从平台首页重新打开'), { status: 400 });
  }
  const indexPath = resolve(clientRoot, 'index.html');
  let path = pathname === '/' ? indexPath : resolve(clientRoot, `.${pathname}`);
  if (path !== clientRoot && !path.startsWith(clientRoot + sep)) {
    throw Object.assign(new Error('路径不可访问'), { status: 403 });
  }
  const metadata = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  });
  if (!metadata?.isFile()) {
    const resource = pathname === '/assets' || pathname.startsWith('/assets/') || !!extname(pathname);
    if (resource || !req.headers.accept?.includes('text/html')) {
      throw Object.assign(new Error('请求的文件或页面不存在，请从平台首页重新打开'), { status: 404 });
    }
    path = indexPath;
  }
  const content = await readFile(path);
  const extension = extname(path);
  const text = compressible.has(extension);
  const encoding = encodingOf(req.headers['accept-encoding'], text, content.length);
  if (encoding === null) {
    throw Object.assign(new Error('浏览器不支持此资源的传输格式'), { status: 406 });
  }
  const body = encoding === 'gzip' ? await gzipBytes(content) : content;
  const revisionedAsset = extension !== '.html' && dirname(path) === resolve(clientRoot, 'assets')
    && /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/u.test(basename(path));
  res.writeHead(200, {
    'Content-Type': contentTypes[extension] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': revisionedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(extension === '.html' ? { 'Content-Security-Policy': documentPolicy } : {}),
    ...(text ? { Vary: 'Accept-Encoding' } : {}),
    ...(encoding === 'gzip' ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
