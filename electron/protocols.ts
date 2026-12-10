
// 自定义协议：
//   app://kb/…      打包后的界面文件（不使用 file://，以便 pdf.js 的 Worker 正常加载）
//   kbfile://kb/…   预览库内资料，按需读取并支持 Range

import fs from 'node:fs';
import path from 'node:path';
import { protocol } from 'electron';
import { pathFromPreviewUrl } from './core/paths';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.c': 'text/plain; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.cpp': 'text/plain; charset=utf-8',
  '.hpp': 'text/plain; charset=utf-8',
  '.java': 'text/plain; charset=utf-8',
  '.rs': 'text/plain; charset=utf-8',
  '.go': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.js.map': 'application/json; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.xml': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

export function mimeOf(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'kbfile', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

function notFound(): Response {
  return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });
}

export function registerAppProtocol(rendererDir: string, csp: string): void {
  const root = path.resolve(rendererDir);
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.resolve(root, '.' + rel);
    if (file !== root && !file.startsWith(root + path.sep)) return notFound();
    let body: Buffer;
    try {
      body = fs.readFileSync(file);
    } catch {
      return notFound();
    }
    // Electron 的 Response 接受 Buffer 与 Node 流，类型声明来自 DOM，需要显式转换。
    return new Response(body as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': mimeOf(file),
        'Content-Security-Policy': csp,
        'Cache-Control': 'no-cache',
      },
    });
  });
}

export function registerPreviewProtocol(isAllowed: (abs: string) => boolean): void {
  protocol.handle('kbfile', (request) => {
    // 界面在 app://kb 下，pdf.js 用 XHR 读取本协议：需要允许跨源，并应答预检。
    const cors: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match, If-Modified-Since',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const abs = pathFromPreviewUrl(request.url);
    if (!isAllowed(abs)) {
      return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...cors } });
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      return notFound();
    }
    if (!st.isFile()) return notFound();
    const type = mimeOf(abs);
    const range = request.headers.get('range');
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    if (match && (match[1] !== '' || match[2] !== '')) {
      let start = match[1] === '' ? st.size - Number(match[2]) : Number(match[1]);
      let end = match[1] !== '' && match[2] !== '' ? Number(match[2]) : st.size - 1;
      start = Math.max(0, start);
      end = Math.min(st.size - 1, end);
      if (start > end || start >= st.size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + st.size, ...cors } });
      }
      return new Response(fs.createReadStream(abs, { start, end }) as unknown as BodyInit, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size,
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
          ...cors,
        },
      });
    }
    return new Response(fs.createReadStream(abs) as unknown as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Length': String(st.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        ...cors,
      },
    });
  });
}
