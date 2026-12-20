import { app } from 'electron';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

let logFile = '';

function ensureLogFile(): string {
  if (logFile) return logFile;
  const dir = join(app.getPath('userData'), 'logs');
  mkdirSync(dir, { recursive: true });
  logFile = join(dir, 'snapleaf.log');
  return logFile;
}

function rotateIfNeeded(file: string): void {
  try {
    if (existsSync(file) && statSync(file).size > 2 * 1024 * 1024) {
      renameSync(file, `${file}.1`);
    }
  } catch {
    // Logging must never take down the app.
  }
}

function oneLine(value: string, max: number): string {
  const clean = value.replace(/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f]+/g, ' ');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function write(level: 'INFO' | 'WARN' | 'ERROR', message: string, meta?: unknown): void {
  const timestamp = new Date().toISOString();
  const safeMessage = oneLine(String(message), 4000);
  const detail = meta === undefined ? '' : ` ${oneLine(safeJson(meta), 8000)}`;
  const line = `[${timestamp}] [${level}] ${safeMessage}${detail}\n`;
  if (level === 'ERROR') console.error(line.trimEnd());
  else if (level === 'WARN') console.warn(line.trimEnd());
  else console.log(line.trimEnd());
  try {
    const file = ensureLogFile();
    rotateIfNeeded(file);
    appendFileSync(file, line, 'utf8');
  } catch {
    // Ignore filesystem failures in the logger.
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

export const log = {
  info: (message: string, meta?: unknown) => write('INFO', message, meta),
  warn: (message: string, meta?: unknown) => write('WARN', message, meta),
  error: (message: string, meta?: unknown) => write('ERROR', message, meta),
  file: () => ensureLogFile(),
  dir: () => dirname(ensureLogFile()),
  /**
   * The most recent log lines, oldest first.
   *
   * Diagnostics read this rather than the whole file: the log rotates at 2 MB,
   * and the first line of a long session is rarely the one that explains a
   * failure. A missing file is simply "(nothing recorded yet)".
   */
  recent: (count = 300): string[] => {
    try {
      const lines = readFileSync(ensureLogFile(), 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, Math.min(count, 2000)));
    } catch {
      return [];
    }
  }
};
