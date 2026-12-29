import { net, protocol } from 'electron';
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { appPaths } from './paths';
import { parseByteRange } from './byte-range';
import { log } from './logger';

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif'
};
const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

function canonicalPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return resolve(value);
  }
}

function isInside(parent: string, child: string): boolean {
  const root = canonicalPath(parent);
  const target = canonicalPath(child);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'snapleaf',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true
      }
    }
  ]);
}

export function registerSnapleafProtocol(): void {
  protocol.handle('snapleaf', async (request) => {
    try {
      const method = request.method.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const url = new URL(request.url);
      const decoded = decodeURIComponent(url.pathname);
      const name = basename(decoded);
      if (!name || name !== decoded.replace(/^\/+/, '')) {
        return new Response('Not found', { status: 404 });
      }
      if (url.hostname === 'capture') {
        if (!/^[A-Za-z0-9_-]{4,120}\.(?:png|jpe?g|webp|bmp|gif)$/i.test(name)) {
          return new Response('Not found', { status: 404 });
        }
        const folder = appPaths().captures;
        const file = join(folder, name);
        if (!existsSync(file) || !statSync(file).isFile()) {
          return new Response('Not found', { status: 404 });
        }
        if (!isInside(folder, file)) {
          log.warn('Refused to serve a file outside the capture folder', { file });
          return new Response('Not found', { status: 404 });
        }
        const contentType = IMAGE_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
        if (method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store'
            }
          });
        }
        const upstream = await net.fetch(pathToFileURL(file).toString());
        if (!upstream.ok || !upstream.body) return new Response('Not found', { status: 404 });
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store'
          }
        });
      }
      if (url.hostname === 'recording') {
        if (!/^[A-Za-z0-9_-]{4,120}\.(?:mp4|webm)$/i.test(name)) {
          return new Response('Not found', { status: 404 });
        }
        const folder = appPaths().recordings;
        const file = join(folder, name);
        if (!existsSync(file) || !statSync(file).isFile() || !isInside(folder, file)) {
          return new Response('Not found', { status: 404 });
        }
        const stats = statSync(file);
        const contentType = VIDEO_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
        const headers: Record<string, string> = {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        };
        const range = parseByteRange(request.headers.get('range'), stats.size);
        if (range === 'invalid') {
          return new Response('Range not satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${stats.size}` }
          });
        }
        let start = 0;
        let end = Math.max(0, stats.size - 1);
        let status = 200;
        if (range) {
          start = range.start;
          end = range.end;
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${stats.size}`;
        }
        const length = Math.max(0, end - start + 1);
        headers['Content-Length'] = String(length);
        if (method === 'HEAD') return new Response(null, { status, headers });
        const stream = createReadStream(file, { start, end });
        return new Response(Readable.toWeb(stream) as ReadableStream, { status, headers });
      }
      return new Response('Not found', { status: 404 });
    } catch (error) {
      log.warn('snapleaf:// request failed', { error: String(error) });
      return new Response('Not found', { status: 404 });
    }
  });
}
