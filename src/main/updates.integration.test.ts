import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBlockDelta } from '../shared/delta';
import { createDefaultSettings, type Settings } from '../shared/settings';

const spawned = vi.hoisted(() => [] as Array<{ command: string; args: string[] }>);

process.env.SNAPLEAF_E2E = '1';

vi.mock('node:child_process', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class FakeChild extends Emitter {
    unref(): void {}
  }
  return {
    spawn: (command: string, args: string[]) => {
      spawned.push({ command, args });
      const child = new FakeChild();
      queueMicrotask(() => child.emit('spawn'));
      return child;
    }
  };
});

vi.mock('electron', async () => {
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePath = await import('node:path');
  const root =
    process.env.SNAPLEAF_UPDATE_TEST_ROOT ??
    (process.env.SNAPLEAF_UPDATE_TEST_ROOT = nodeFs.mkdtempSync(
      nodePath.join(nodeOs.tmpdir(), 'snapleaf-update-integration-')
    ));
  const app = {
    isPackaged: false,
    getVersion: () => '8.0.0',
    getPath: (name: string) => {
      const directory = nodePath.join(root, name);
      nodeFs.mkdirSync(directory, { recursive: true });
      return directory;
    },
    quit: () => undefined
  };
  class FakeNotification {
    static isSupported(): boolean {
      return false;
    }
    on(): this {
      return this;
    }
    show(): void {}
  }
  return {
    app,
    net: { fetch: (input: string, init?: RequestInit) => fetch(input, init) },
    Notification: FakeNotification,
    shell: {
      openExternal: async () => undefined,
      openPath: async () => '',
      showItemInFolder: () => undefined
    }
  };
});

type UpdateModule = typeof import('./updates');
type SettingsStoreType = import('./settings-store').SettingsStore;

let UpdateService: UpdateModule['UpdateService'];
let testRoot = '';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeSettingsStore(feedUrl: string): SettingsStoreType {
  let current: Settings = {
    ...createDefaultSettings(),
    updates: { ...createDefaultSettings().updates, feedUrl }
  };
  return {
    get: () => structuredClone(current),
    update: (next: Settings) => {
      current = structuredClone(next);
      return structuredClone(current);
    }
  } as unknown as SettingsStoreType;
}

beforeAll(async () => {
  ({ UpdateService } = await import('./updates'));
  testRoot = process.env.SNAPLEAF_UPDATE_TEST_ROOT!;
  if (!testRoot) throw new Error('Update test root was not initialised');
});

beforeEach(() => {
  spawned.length = 0;
  rmSync(join(testRoot, 'userData', 'update-cache'), { recursive: true, force: true });
  rmSync(join(testRoot, 'userData', 'update-state.json'), { force: true });
  rmSync(join(testRoot, 'temp', 'snapleaf-update'), { recursive: true, force: true });
  rmSync(join(testRoot, 'downloads'), { recursive: true, force: true });
});

afterAll(() => {
  delete process.env.SNAPLEAF_E2E;
  delete process.env.SNAPLEAF_UPDATE_TEST_ROOT;
  if (testRoot) rmSync(testRoot, { recursive: true, force: true });
});

describe('update download and delta integration', () => {
  it('downloads a portable/full asset over HTTP loopback and verifies its checksum', async () => {
    const bytes = Buffer.from('new-installer-bytes');
    const hits: Record<string, number> = {};
    const server = createServer((request, response) => {
      hits[request.url ?? ''] = (hits[request.url ?? ''] ?? 0) + 1;
      if (request.url === '/latest.json') {
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            version: '9.9.9',
            downloadUrl: `${base}/Snapleaf-9.9.9-portable.exe`,
            releaseUrl: `${base}/release`,
            notes: 'Test release',
            assets: [
              {
                name: 'Snapleaf-9.9.9-portable.exe',
                url: `${base}/Snapleaf-9.9.9-portable.exe`,
                size: bytes.length,
                sha256: sha256(bytes)
              }
            ]
          })
        );
        return;
      }
      if (request.url === '/Snapleaf-9.9.9-portable.exe') {
        response.end(bytes);
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const feedUrl = `http://127.0.0.1:${port}/latest.json`;
      const settings = makeSettingsStore(feedUrl);
      const service = new UpdateService({
        settings,
        windows: {} as never,
        iconPath: '',
        broadcast: () => undefined
      });
      try {
        const check = await service.check(true);
        expect(check.status).toBe('available');
        expect(check.downloadAsset?.name).toBe('Snapleaf-9.9.9-portable.exe');
        const progress = await service.download();
        expect(progress.state).toBe('downloaded');
        expect(progress.path).toBeTruthy();
        expect(readFileSync(progress.path!)).toEqual(bytes);
        expect(hits['/latest.json']).toBe(1);
        expect(hits['/Snapleaf-9.9.9-portable.exe']).toBe(1);
      } finally {
        service.dispose();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reconstructs and launches a delta update without downloading the full installer', async () => {
    const oldBytes = Buffer.alloc(64 * 1024 * 2, 7);
    const newBytes = Buffer.from(oldBytes);
    newBytes[100] = 99;
    newBytes.write('updated-installer-tail', newBytes.length - 64);
    const delta = createBlockDelta(oldBytes, newBytes);
    const hits: Record<string, number> = {};
    const server = createServer((request, response) => {
      hits[request.url ?? ''] = (hits[request.url ?? ''] ?? 0) + 1;
      if (request.url === '/latest.json') {
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            version: '9.9.9',
            downloadUrl: `${base}/Snapleaf-9.9.9-Setup.exe`,
            releaseUrl: `${base}/release`,
            notes: 'Delta release',
            assets: [
              {
                name: 'Snapleaf-9.9.9-Setup.exe',
                url: `${base}/Snapleaf-9.9.9-Setup.exe`,
                size: newBytes.length,
                sha256: sha256(newBytes)
              }
            ],
            deltas: [
              {
                fromVersion: '8.0.0',
                algorithm: 'block-delta-v1',
                url: `${base}/Snapleaf-8.0.0-to-9.9.9.sdelta`,
                size: delta.byteLength,
                sha256: sha256(delta)
              }
            ]
          })
        );
        return;
      }
      if (request.url === '/Snapleaf-8.0.0-to-9.9.9.sdelta') {
        response.end(Buffer.from(delta));
        return;
      }
      if (request.url === '/Snapleaf-9.9.9-Setup.exe') {
        response.end(newBytes);
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      // Seed the cached previous installer that the delta applies to.
      const cacheDir = join(testRoot, 'userData', 'update-cache');
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(cacheDir, '8.0.0-Snapleaf-9.9.9-Setup.exe'), oldBytes);

      const port = (server.address() as { port: number }).port;
      const feedUrl = `http://127.0.0.1:${port}/latest.json`;
      const settings = makeSettingsStore(feedUrl);
      const service = new UpdateService({
        settings,
        windows: {} as never,
        iconPath: '',
        broadcast: () => undefined
      });
      try {
        const check = await service.check(true);
        expect(check.status).toBe('available');
        expect(check.installAsset?.name).toBe('Snapleaf-9.9.9-Setup.exe');
        const progress = await service.install();
        expect(progress.state).toBe('started');
        expect(progress.path).toBeTruthy();
        expect(readFileSync(progress.path!)).toEqual(newBytes);
        expect(hits['/Snapleaf-8.0.0-to-9.9.9.sdelta']).toBe(1);
        expect(hits['/Snapleaf-9.9.9-Setup.exe'] ?? 0).toBe(0);
        expect(spawned).toHaveLength(1);
        expect(spawned[0].command).toBe(progress.path);
      } finally {
        service.dispose();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
