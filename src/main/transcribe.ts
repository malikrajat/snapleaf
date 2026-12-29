import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSrtCaptions } from '../shared/recording';
import type { TranscriptionResult } from '../shared/types';
import type { Library } from './library';
import { log } from './logger';

const TRANSCRIBE_TIMEOUT_MS = 10 * 60_000;
const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?$/;

/**
 * Optional local-only transcription. It shells out to a user-installed
 * `whisper` CLI (or SNAPLEAF_WHISPER_BIN), never sends audio anywhere, and
 * leaves the core recorder completely language-agnostic.
 */
export function transcribeRecording(
  library: Library,
  id: string,
  language: string
): Promise<TranscriptionResult> {
  const cleanLanguage = language.trim();
  if (!LANGUAGE_PATTERN.test(cleanLanguage)) {
    return Promise.resolve({
      available: false,
      language: cleanLanguage,
      cues: [],
      error: 'Choose a valid caption language code.'
    });
  }
  const record = library.getRecording(id);
  if (!record) {
    return Promise.resolve({
      available: false,
      language: cleanLanguage,
      cues: [],
      error: 'The recording is no longer available.'
    });
  }
  const binary = process.env.SNAPLEAF_WHISPER_BIN || 'whisper';
  const model = process.env.SNAPLEAF_WHISPER_MODEL || 'base';
  const workDir = mkdtempSync(join(tmpdir(), 'snapleaf-whisper-'));
  const args = [
    record.path,
    '--language',
    cleanLanguage,
    '--model',
    model,
    '--output_format',
    'srt',
    '--output_dir',
    workDir
  ];
  return new Promise((resolve) => {
    let settled = false;
    let stderr = '';
    const finish = (result: TranscriptionResult) => {
      if (settled) return;
      settled = true;
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Best effort cleanup.
      }
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      finish({
        available: false,
        language: cleanLanguage,
        cues: [],
        error: `Local transcription could not start: ${error instanceof Error ? error.message : String(error)}`
      });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill errors.
      }
      finish({
        available: false,
        language: cleanLanguage,
        cues: [],
        error: 'Local transcription timed out. Try a shorter recording or a smaller Whisper model.'
      });
    }, TRANSCRIBE_TIMEOUT_MS);
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4000) stderr += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      const notFound = (error as NodeJS.ErrnoException).code === 'ENOENT';
      finish({
        available: !notFound,
        language: cleanLanguage,
        cues: [],
        error: notFound
          ? 'Optional local transcription needs a whisper CLI in PATH (or set SNAPLEAF_WHISPER_BIN). No audio leaves this computer.'
          : `Local transcription failed: ${error.message}`
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        log.warn('Local transcription failed', { code, stderr: stderr.slice(0, 500) });
        finish({
          available: true,
          language: cleanLanguage,
          cues: [],
          error: `Local transcription failed${stderr.trim() ? `: ${stderr.trim().split('\n').slice(-1)[0]}` : ` (exit ${code ?? 'unknown'})`}`
        });
        return;
      }
      try {
        const files = readdirSync(workDir).filter((name) => name.toLowerCase().endsWith('.srt'));
        if (!files.length) throw new Error('Whisper did not produce a subtitle file');
        const text = readFileSync(join(workDir, files[0]), 'utf8');
        finish({
          available: true,
          language: cleanLanguage,
          cues: parseSrtCaptions(text)
        });
      } catch (error) {
        finish({
          available: true,
          language: cleanLanguage,
          cues: [],
          error: `Could not read the transcript: ${error instanceof Error ? error.message : String(error)}`
        });
      }
    });
  });
}
