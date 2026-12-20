import type { MemoryCleanupRequest } from '@shared/memory';
import { api } from './api';

/**
 * Renderer-side hooks for the main-process software garbage collector.
 *
 * Tasks must be synchronous, idempotent and must only drop caches that can be
 * recomputed (for example finished GIF bytes or stitched canvases). They must
 * never clear visible application state, unsaved annotations or an in-flight
 * recording. V8/Blink still own all JavaScript and DOM memory.
 */
export type MemoryCleanupTask = (request: MemoryCleanupRequest) => number | void;

const tasks = new Set<MemoryCleanupTask>();

export function registerMemoryCleanup(task: MemoryCleanupTask): () => void {
  tasks.add(task);
  return () => tasks.delete(task);
}

export function runMemoryCleanup(request: MemoryCleanupRequest): number {
  let freed = 0;
  for (const task of [...tasks]) {
    try {
      const amount = task(request);
      if (typeof amount === 'number' && Number.isFinite(amount) && amount > 0) freed += amount;
    } catch {
      // Cleanup must never break a window.
    }
  }
  return freed;
}

let installed = false;

/** Subscribes this renderer once to main-process cleanup requests. */
export function installRendererGc(): void {
  if (installed) return;
  installed = true;
  api.memory.onCleanup((request) => {
    runMemoryCleanup(request);
  });
}
