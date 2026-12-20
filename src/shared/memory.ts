/**
 * Contracts shared by the main-process software garbage collector and the
 * renderer cleanup hooks.
 *
 * Snapleaf runs on Electron, so JavaScript heaps are collected by V8 and DOM /
 * canvas allocations by Blink. This layer deliberately does NOT try to replace
 * or force those collectors. It collects app-owned *external* resources:
 * hidden overlay renderers, stale temp files from recordings/OCR/updates,
 * transient renderer caches (finished GIF bytes, stitched canvases, revoked
 * object URLs) and stale permission bookkeeping. Every operation is safe to
 * repeat and never touches an in-flight recording, capture or unsaved drawing.
 */

export type MemoryCleanupLevel = 'normal' | 'pressure' | 'critical';

export interface MemoryCleanupRequest {
  reason: string;
  level: MemoryCleanupLevel;
  timestamp: number;
}

export interface MemoryProcessStats {
  rssBytes: number;
  heapTotalBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
}

export interface MemoryAppMetric {
  pid: number;
  type: string;
  name?: string;
  workingSetBytes: number;
  peakWorkingSetBytes: number;
  privateBytes: number;
}

export interface MemoryCollectionStats {
  at: number;
  reason: string;
  level: MemoryCleanupLevel;
  durationMs: number;
  /** Bytes of temp files removed and renderer caches released. */
  freedBytes: number;
  releasedOverlays: number;
  rendererCleanupSent: number;
  clearedHttpCache: boolean;
  memoryBeforeBytes: number;
  memoryAfterBytes: number;
}

export interface MemoryThresholds {
  pressureWorkingSetBytes: number;
  criticalWorkingSetBytes: number;
  pressureRssBytes: number;
  criticalRssBytes: number;
  /** Trigger pressure when free system RAM falls below this fraction. */
  lowSystemFreeRatio: number;
}

export interface MemorySystemStats {
  totalBytes: number;
  freeBytes: number;
  usedRatio: number;
}

export interface MemoryStats {
  timestamp: number;
  process: MemoryProcessStats;
  app: MemoryAppMetric[];
  totalWorkingSetBytes: number;
  system: MemorySystemStats;
  thresholds: MemoryThresholds;
  lastCollection: MemoryCollectionStats | null;
}

export const MEMORY_THRESHOLDS: MemoryThresholds = {
  pressureWorkingSetBytes: 900 * 1024 * 1024,
  criticalWorkingSetBytes: 1600 * 1024 * 1024,
  pressureRssBytes: 550 * 1024 * 1024,
  criticalRssBytes: 1000 * 1024 * 1024,
  lowSystemFreeRatio: 0.08
};

export interface MemoryPressureSample {
  totalWorkingSetBytes: number;
  mainRssBytes: number;
  systemFreeRatio: number;
}

/**
 * Pure pressure classification so the policy is testable and one place defines
 * when the software collector should wake up. Returns null while usage is
 * healthy. V8 and Blink still run on their own schedules; this only decides
 * when to release external resources.
 */
export function classifyMemoryPressure(
  sample: MemoryPressureSample,
  thresholds: MemoryThresholds = MEMORY_THRESHOLDS
): Exclude<MemoryCleanupLevel, 'normal'> | null {
  if (
    sample.totalWorkingSetBytes >= thresholds.criticalWorkingSetBytes ||
    sample.mainRssBytes >= thresholds.criticalRssBytes ||
    sample.systemFreeRatio <= thresholds.lowSystemFreeRatio / 2
  ) {
    return 'critical';
  }
  if (
    sample.totalWorkingSetBytes >= thresholds.pressureWorkingSetBytes ||
    sample.mainRssBytes >= thresholds.pressureRssBytes ||
    sample.systemFreeRatio <= thresholds.lowSystemFreeRatio
  ) {
    return 'pressure';
  }
  return null;
}

export function formatMemoryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}
