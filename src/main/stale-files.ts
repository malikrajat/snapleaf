import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * Pure filesystem helpers used by the software garbage collector. They are
 * intentionally free of Electron imports so they can be unit-tested directly.
 *
 * Safety rules:
 * - only names matching the app's own generated patterns are considered;
 * - symlinks are never followed or removed;
 * - active paths supplied by the recording/update services are always skipped;
 * - every deletion is best-effort and reports bytes reclaimed.
 */

export interface StaleSweepOptions {
  /** Absolute paths that must not be deleted (active sessions/downloads). */
  keep?: ReadonlySet<string>;
  /** Files/directories younger than this are left alone. */
  maxAgeMs: number;
  now?: number;
}

export interface StaleSweepResult {
  removed: string[];
  freedBytes: number;
  errors: string[];
}

export const OCR_TEMP_PREFIX = 'snapleaf-ocr-';
export const WHISPER_TEMP_PREFIX = 'snapleaf-whisper-';
export const UPDATE_TEMP_FOLDER = 'snapleaf-update';
export const RECORDING_FILE_PATTERN = /^rec_[a-z0-9]+_[0-9a-f]{6}\.(?:part|mp4|webm|gif)$/i;

function ageMs(path: string, now: number): number | null {
  try {
    return now - lstatSync(path).mtimeMs;
  } catch {
    return null;
  }
}

function normalizeForCompare(value: string): string {
  const resolved = resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isKept(path: string, keep: ReadonlySet<string> | undefined): boolean {
  if (!keep || keep.size === 0) return false;
  const target = normalizeForCompare(path);
  for (const item of keep) {
    if (normalizeForCompare(item) === target) return true;
  }
  return false;
}

function removeOne(path: string, result: StaleSweepResult): void {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    const bytes = info.isDirectory() ? directoryBytes(path) : info.size;
    rmSync(path, { recursive: info.isDirectory(), force: true });
    result.removed.push(path);
    result.freedBytes += bytes;
  } catch (error) {
    result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function directoryBytes(directory: string): number {
  let total = 0;
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const child = join(directory, entry.name);
      try {
        const info = lstatSync(child);
        total += info.isDirectory() ? directoryBytes(child) : info.size;
      } catch {
        // A file that disappeared while scanning adds nothing.
      }
    }
  } catch {
    // Best effort.
  }
  return total;
}

function sweepTempDirectories(
  prefixes: readonly string[],
  options: StaleSweepOptions & { directory?: string }
): StaleSweepResult {
  const root = options.directory ?? tmpdir();
  const now = options.now ?? Date.now();
  const result: StaleSweepResult = { removed: [], freedBytes: 0, errors: [] };
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch (error) {
    result.errors.push(`${root}: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of entries) {
    if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
    const path = join(root, name);
    if (isKept(path, options.keep)) continue;
    try {
      const info = lstatSync(path);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      const age = ageMs(path, now);
      if (age === null || age < options.maxAgeMs) continue;
      removeOne(path, result);
    } catch (error) {
      result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** Removes stale OCR working directories created under the OS temp folder. */
export function sweepOcrTemp(
  options: StaleSweepOptions & { directory?: string } = { maxAgeMs: 30 * 60_000 }
): StaleSweepResult {
  return sweepTempDirectories([OCR_TEMP_PREFIX], options);
}

/** Removes stale local transcription working directories left by a crash. */
export function sweepWhisperTemp(
  options: StaleSweepOptions & { directory?: string } = { maxAgeMs: 30 * 60_000 }
): StaleSweepResult {
  return sweepTempDirectories([WHISPER_TEMP_PREFIX], options);
}

/**
 * Removes abandoned recording temp files. A `.part` file left by a crash is
 * always stale on startup; finished files are kept for a day so a user who is
 * still on the save screen does not lose their recording.
 */
export function sweepRecordings(
  directory: string,
  options: StaleSweepOptions & { cleanPartFiles?: boolean } = {
    maxAgeMs: 24 * 60 * 60_000,
    cleanPartFiles: true
  }
): StaleSweepResult {
  const result: StaleSweepResult = { removed: [], freedBytes: 0, errors: [] };
  if (!existsSync(directory)) return result;
  const now = options.now ?? Date.now();
  let entries: string[] = [];
  try {
    entries = readdirSync(directory);
  } catch (error) {
    result.errors.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of entries) {
    if (!RECORDING_FILE_PATTERN.test(name)) continue;
    const path = join(directory, name);
    if (isKept(path, options.keep)) continue;
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      const minAge = options.cleanPartFiles && name.toLowerCase().endsWith('.part') ? 0 : options.maxAgeMs;
      const age = ageMs(path, now);
      if (age === null || age < minAge) continue;
      removeOne(path, result);
    } catch (error) {
      result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** Removes old downloaded installers/portable archives from the update folder. */
export function sweepUpdateFolder(
  directory: string,
  options: StaleSweepOptions = { maxAgeMs: 7 * 24 * 60 * 60_000 }
): StaleSweepResult {
  const result: StaleSweepResult = { removed: [], freedBytes: 0, errors: [] };
  if (!existsSync(directory)) return result;
  const now = options.now ?? Date.now();
  let entries: string[] = [];
  try {
    entries = readdirSync(directory);
  } catch (error) {
    result.errors.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of entries) {
    const path = join(directory, name);
    if (isKept(path, options.keep)) continue;
    try {
      const info = lstatSync(path);
      if (info.isSymbolicLink()) continue;
      const age = ageMs(path, now);
      if (age === null) continue;
      // Partial downloads are abandoned once old; use a short grace period so
      // an active rename is never interrupted.
      const minAge = /\.(?:part|crdownload)$/i.test(name) ? 60_000 : options.maxAgeMs;
      if (age < minAge) continue;
      removeOne(path, result);
    } catch (error) {
      result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

export function mergeSweepResults(...results: StaleSweepResult[]): StaleSweepResult {
  return results.reduce<StaleSweepResult>(
    (merged, result) => ({
      removed: [...merged.removed, ...result.removed],
      freedBytes: merged.freedBytes + result.freedBytes,
      errors: [...merged.errors, ...result.errors]
    }),
    { removed: [], freedBytes: 0, errors: [] }
  );
}
