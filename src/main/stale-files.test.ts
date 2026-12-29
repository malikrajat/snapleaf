import { describe, expect, it, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OCR_TEMP_PREFIX,
  WHISPER_TEMP_PREFIX,
  sweepOcrTemp,
  sweepRecordings,
  sweepUpdateFolder,
  sweepWhisperTemp
} from './stale-files';

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'snapleaf-gc-test-'));
  created.push(dir);
  return dir;
}

function age(path: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  utimesSync(path, when, when);
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('software garbage collector stale file sweeps', () => {
  it('removes only old snapleaf OCR temp directories', () => {
    const root = tempDir();
    const old = join(root, `${OCR_TEMP_PREFIX}old`);
    const fresh = join(root, `${OCR_TEMP_PREFIX}fresh`);
    const foreign = join(root, 'other-app-temp');
    mkdirSync(old);
    mkdirSync(fresh);
    mkdirSync(foreign);
    writeFileSync(join(old, 'capture.png'), Buffer.alloc(2048));
    age(old, 60 * 60_000);

    const result = sweepOcrTemp({ directory: root, maxAgeMs: 30 * 60_000 });
    expect(result.removed).toEqual([old]);
    expect(result.freedBytes).toBeGreaterThanOrEqual(2048);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(foreign)).toBe(true);
  });

  it('removes stale local-transcription temp directories', () => {
    const root = tempDir();
    const old = join(root, `${WHISPER_TEMP_PREFIX}old`);
    const fresh = join(root, `${WHISPER_TEMP_PREFIX}fresh`);
    const ocr = join(root, `${OCR_TEMP_PREFIX}not-whisper`);
    mkdirSync(old);
    mkdirSync(fresh);
    mkdirSync(ocr);
    writeFileSync(join(old, 'audio.wav'), Buffer.alloc(1024));
    age(old, 60 * 60_000);
    age(ocr, 60 * 60_000);

    const result = sweepWhisperTemp({ directory: root, maxAgeMs: 30 * 60_000 });
    expect(result.removed).toEqual([old]);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(ocr)).toBe(true);
  });

  it('keeps active recordings and removes abandoned .part files', () => {
    const root = tempDir();
    const active = join(root, 'rec_abc_abcdef.part');
    const abandoned = join(root, 'rec_def_123456.part');
    const finishedFresh = join(root, 'rec_ghi_abcdef.mp4');
    const finishedOld = join(root, 'rec_jkl_abcdef.webm');
    const unrelated = join(root, 'notes.txt');
    for (const file of [active, abandoned, finishedFresh, finishedOld, unrelated]) {
      writeFileSync(file, 'x'.repeat(100));
    }
    age(abandoned, 5 * 60_000);
    age(finishedOld, 2 * 24 * 60 * 60_000);

    const result = sweepRecordings(root, {
      maxAgeMs: 24 * 60 * 60_000,
      cleanPartFiles: true,
      keep: new Set([active])
    });
    expect(result.removed.sort()).toEqual([abandoned, finishedOld].sort());
    expect(existsSync(active)).toBe(true);
    expect(existsSync(finishedFresh)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('removes old update files but preserves an active download', () => {
    const root = tempDir();
    const oldInstaller = join(root, 'Snapleaf-1.0.0-Setup.exe');
    const active = join(root, 'Snapleaf-2.0.0-Setup.exe');
    const partial = join(root, 'Snapleaf-3.0.0-Setup.exe.crdownload');
    for (const file of [oldInstaller, active, partial]) writeFileSync(file, 'x'.repeat(64));
    age(oldInstaller, 8 * 24 * 60 * 60_000);
    age(partial, 5 * 60_000);

    const result = sweepUpdateFolder(root, {
      maxAgeMs: 7 * 24 * 60 * 60_000,
      keep: new Set([active])
    });
    expect(result.removed.sort()).toEqual([oldInstaller, partial].sort());
    expect(existsSync(active)).toBe(true);
  });
});
