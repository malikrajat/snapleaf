import { app } from 'electron';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { appPaths } from './paths';

/**
 * Central path allowlists for IPC handlers that hand paths to the operating
 * system (`shell.showItemInFolder`, `shell.openPath`). Renderer input is never
 * trusted directly: only app-owned folders, configured save/recording folders
 * and paths produced by Snapleaf's own save dialogs may be revealed.
 */
const revealedPaths = new Set<string>();
const MAX_REMEMBERED_PATHS = 200;

function canonical(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return resolve(value);
  }
}

function pathKey(value: string): string {
  const normalized = canonical(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isInsidePath(parent: string, child: string): boolean {
  const root = canonical(parent);
  const target = canonical(child);
  const left = process.platform === 'win32' ? root.toLowerCase() : root;
  const right = process.platform === 'win32' ? target.toLowerCase() : target;
  return right === left || right.startsWith(left.endsWith(sep) ? left : `${left}${sep}`);
}

export function isValidAbsolutePathInput(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.includes('\0') &&
    isAbsolute(value)
  );
}

/** Remember a path that Snapleaf itself produced via a save dialog/export. */
export function rememberRevealPath(path: string | null | undefined): void {
  if (typeof path !== 'string' || !path) return;
  const key = pathKey(path);
  if (revealedPaths.has(key)) {
    revealedPaths.delete(key);
  }
  revealedPaths.add(key);
  while (revealedPaths.size > MAX_REMEMBERED_PATHS) {
    const oldest = revealedPaths.values().next().value;
    if (oldest === undefined) break;
    revealedPaths.delete(oldest);
  }
}

export function isRevealPathAllowed(path: unknown, extraRoots: readonly string[] = []): path is string {
  if (!isValidAbsolutePathInput(path) || !existsSync(path)) return false;
  const key = pathKey(path);
  if (revealedPaths.has(key)) return true;
  const roots = [
    appPaths().userData,
    appPaths().captures,
    appPaths().recordings,
    app.getPath('downloads'),
    resolve(app.getPath('temp'), 'snapleaf-update'),
    ...extraRoots.filter((root) => typeof root === 'string' && root.trim())
  ];
  return roots.some((root) => isInsidePath(root, path));
}

/** `app.openPath` is only used for opening one of Snapleaf's own folders. */
export function isOpenPathAllowed(path: unknown): path is string {
  if (!isValidAbsolutePathInput(path) || !existsSync(path)) return false;
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  const paths = appPaths();
  const key = pathKey(path);
  return [
    paths.userData,
    paths.captures,
    paths.recordings,
    paths.logs,
    paths.defaultSaveDir,
    paths.defaultRecordingDir
  ].some((candidate) => key === pathKey(candidate));
}
