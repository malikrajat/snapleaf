import type { Worker } from 'node:worker_threads';
import { log } from './logger';
import { optimizePngBuffer } from './png-optimize';
import createPngWorker from './png-optimize-worker?nodeWorker';

interface PendingJob {
  resolve: (output: Buffer) => void;
  reject: (error: Error) => void;
}

interface OptimizeResponse {
  id: number;
  ok: boolean;
  output?: Uint8Array;
  error?: string;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, PendingJob>();

function failAll(error: Error): void {
  for (const job of pending.values()) job.reject(error);
  pending.clear();
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const created = createPngWorker({});
  created.on('message', (message: OptimizeResponse) => {
    const job = pending.get(message.id);
    if (!job) return;
    pending.delete(message.id);
    if (!message.ok || !message.output) {
      job.reject(new Error(message.error || 'PNG optimizer worker failed'));
      return;
    }
    const bytes = message.output;
    job.resolve(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });
  created.on('error', (error) => {
    log.warn('PNG optimizer worker failed; using unoptimized image', {
      error: error instanceof Error ? error.message : String(error)
    });
    if (worker === created) worker = null;
    failAll(error instanceof Error ? error : new Error(String(error)));
  });
  created.on('exit', (code) => {
    if (worker === created) worker = null;
    if (code !== 0 || pending.size > 0) {
      failAll(new Error(`PNG optimizer worker exited with code ${code}`));
    }
  });
  created.unref?.();
  worker = created;
  return created;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function hasPngSignature(buffer: Buffer): boolean {
  if (buffer.length < PNG_SIGNATURE.length) return false;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (buffer[index] !== PNG_SIGNATURE[index]) return false;
  }
  return true;
}

/**
 * Run PNG optimization on a background worker so saving a large screenshot
 * never blocks the main process event loop. Any worker failure falls back to
 * leaving the original bytes untouched.
 */
export function optimizePngBufferAsync(input: Buffer): Promise<Buffer> {
  if (!hasPngSignature(input)) return Promise.resolve(input);
  let active: Worker;
  try {
    active = ensureWorker();
  } catch (error) {
    log.warn('PNG optimizer worker could not start; using unoptimized image', {
      error: error instanceof Error ? error.message : String(error)
    });
    return Promise.resolve(input);
  }
  const id = nextId;
  nextId += 1;
  return new Promise<Buffer>((resolve) => {
    pending.set(id, {
      resolve,
      reject: (error) => {
        log.warn('PNG optimization failed; keeping the original image', { error: error.message });
        resolve(input);
      }
    });
    try {
      // Send a copy so the caller's buffer stays untouched and can be retried.
      active.postMessage({ id, input: Buffer.from(input) });
    } catch (error) {
      pending.delete(id);
      log.warn('PNG optimizer worker message failed; keeping the original image', {
        error: error instanceof Error ? error.message : String(error)
      });
      resolve(input);
    }
  });
}

export function stopPngOptimizer(): void {
  const current = worker;
  worker = null;
  failAll(new Error('PNG optimizer stopped'));
  if (current) {
    void current.terminate().catch(() => undefined);
  }
}

/** Synchronous fallback kept for tests and non-Electron callers. */
export { optimizePngBuffer };
