import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { UpdateInfo } from '../shared/types';
import { normalizeVersion } from '../shared/update';
import { appPaths } from './paths';
import { log } from './logger';

/**
 * Runtime bookkeeping for the update checker, kept apart from settings.json:
 * the last answer, the version already announced, and the version whose
 * "What's New" card has been seen. Reset-all-settings deliberately does not
 * erase it — it describes the installation, not a preference.
 */
export interface UpdateState {
  version: 1;
  feedUrl: string | null;
  checkedAt: number;
  release: UpdateInfo | null;
  announcedVersion: string | null;
  lastSeenVersion: string | null;
}

const EMPTY: UpdateState = {
  version: 1,
  feedUrl: null,
  checkedAt: 0,
  release: null,
  announcedVersion: null,
  lastSeenVersion: null
};

function asVersion(value: unknown): string | null {
  return typeof value === 'string' ? normalizeVersion(value) : null;
}

function asRelease(value: unknown): UpdateInfo | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!normalizeVersion(raw.version)) return null;
  if (!Array.isArray(raw.assets)) return null;
  return value as UpdateInfo;
}

function readState(): UpdateState {
  try {
    const raw: unknown = JSON.parse(readFileSync(appPaths().updateStateFile, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY };
    const record = raw as Record<string, unknown>;
    return {
      version: 1,
      feedUrl: typeof record.feedUrl === 'string' ? record.feedUrl : null,
      checkedAt:
        typeof record.checkedAt === 'number' && Number.isFinite(record.checkedAt)
          ? record.checkedAt
          : 0,
      release: asRelease(record.release),
      announcedVersion: asVersion(record.announcedVersion),
      lastSeenVersion: asVersion(record.lastSeenVersion)
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      log.warn('Could not read update state; starting fresh', { error: String(error) });
    }
    return { ...EMPTY };
  }
}

function writeState(state: UpdateState): void {
  const file = appPaths().updateStateFile;
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    log.warn('Could not persist update state', { error: String(error) });
  }
}

export function loadUpdateState(): UpdateState {
  return readState();
}

/** Merges a change into the stored state and returns the new value. */
export function saveUpdateState(change: Partial<Omit<UpdateState, 'version'>>): UpdateState {
  const next: UpdateState = { ...readState(), ...change, version: 1 };
  writeState(next);
  return next;
}
