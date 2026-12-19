import { net, protocol } from 'electron';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appPaths } from './paths';
import { log } from './logger';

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
      const url = new URL(request.url);
      const folder = url.hostname === 'capture' ? appPaths().captures : null;
      if (!folder) return new Response('Not found', { status: 404 });
      const name = basename(decodeURIComponent(url.pathname));
      const file = join(folder, name);
      if (!existsSync(file)) return new Response('Not found', { status: 404 });
      if (!isInside(folder, file)) {
        log.warn('Refused to serve a file outside the capture folder', { file });
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(file).toString());
    } catch (error) {
      log.warn('snapleaf:// request failed', { error: String(error) });
      return new Response('Not found', { status: 404 });
    }
  });
}
