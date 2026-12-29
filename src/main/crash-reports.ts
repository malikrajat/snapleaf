import { app } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appPaths } from './paths';
import { log } from './logger';

let enabled = false;
let installed = false;

export function configureCrashReports(next: boolean): void {
  enabled = Boolean(next);
}

export function crashReportsDir(): string {
  return join(appPaths().logs, 'crashes');
}

/** Local-only crash report writer; does nothing unless the user opted in. */
export function writeCrashReport(
  kind: 'main' | 'renderer' | 'process' | 'startup',
  message: string,
  meta?: unknown
): string | null {
  if (!enabled) return null;
  try {
    const dir = crashReportsDir();
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `crash-${stamp}-${kind}.json`);
    const safeMeta = (() => {
      try {
        return meta === undefined ? undefined : JSON.parse(JSON.stringify(meta));
      } catch {
        return String(meta);
      }
    })();
    writeFileSync(
      file,
      `${JSON.stringify(
        {
          when: new Date().toISOString(),
          kind,
          message: String(message).slice(0, 4000),
          version: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
          meta: safeMeta
        },
        null,
        2
      )}\n`,
      { encoding: 'utf8', mode: 0o600 }
    );
    return file;
  } catch (error) {
    log.warn('Could not write local crash report', { error: String(error) });
    return null;
  }
}

export function installCrashHandlers(): void {
  if (installed) return;
  installed = true;
  app.on('child-process-gone', (_event, details) => {
    writeCrashReport('process', `Child process gone: ${details.type}`, {
      reason: details.reason,
      exitCode: details.exitCode,
      serviceName: details.serviceName
    });
  });
}
