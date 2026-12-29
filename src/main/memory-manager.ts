import { app, session, webContents as electronWebContents, type BrowserWindow } from 'electron';
import { freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { IPC } from '../shared/types';
import {
  MEMORY_THRESHOLDS,
  classifyMemoryPressure,
  type MemoryAppMetric,
  type MemoryCleanupLevel,
  type MemoryCleanupRequest,
  type MemoryCollectionStats,
  type MemoryStats
} from '../shared/memory';
import { appPaths } from './paths';
import { log } from './logger';
import { pruneDisplayCapture } from './media-access';
import {
  UPDATE_TEMP_FOLDER,
  mergeSweepResults,
  sweepOcrTemp,
  sweepRecordings,
  sweepUpdateFolder,
  sweepWhisperTemp
} from './stale-files';

/** How often healthy memory is sampled. The timer never keeps Node alive. */
const CHECK_INTERVAL_MS = 60_000;
/** Minimum spacing between automatic pressure cleanups. */
const PRESSURE_COOLDOWN_MS = 2 * 60_000;
const CRITICAL_COOLDOWN_MS = 60_000;

export interface SoftwareGarbageCollectorDeps {
  windows: { allWindows(): BrowserWindow[] };
  /** Releases idle capture overlay renderers; returns how many were destroyed. */
  releaseIdleOverlays: () => number;
  isCapturing: () => boolean;
  /** Temp recording paths belonging to the live session. */
  activeRecordingPaths: () => ReadonlySet<string>;
  /** Finished recordings kept in the first-class library. */
  libraryRecordingPaths?: () => ReadonlySet<string>;
  /** Update files that are currently being downloaded or offered. */
  activeUpdatePaths: () => ReadonlySet<string>;
  /** Extra per-service pruning keyed by live webContents IDs. */
  pruneWebContents?: (validIds: ReadonlySet<number>) => void;
}

/**
 * Application-level ("software") garbage collector.
 *
 * Electron already has two managed collectors: V8 collects JavaScript objects
 * and Blink/Oilpan collects DOM and canvas objects. This class never invokes
 * `global.gc`, never forces a V8 heap collection, and never fights those
 * collectors. Instead it reclaims the external resources those collectors do
 * not own:
 *
 * - hidden, idle capture overlay renderer processes;
 * - abandoned temp files from recordings, OCR helpers and old installers;
 * - transient renderer caches (finished GIF bytes, stitched scroll canvases);
 * - stale permission bookkeeping for webContents that no longer exist.
 *
 * It is idempotent, coalesces overlapping runs, and never touches an active
 * capture, recording, update download or live-annotation document.
 */
export class SoftwareGarbageCollector {
  private timer: ReturnType<typeof setInterval> | null = null;
  private collecting: Promise<MemoryStats> | null = null;
  private lastCollection: MemoryCollectionStats | null = null;
  private lastPressureAt = 0;
  private disposed = false;

  constructor(private readonly deps: SoftwareGarbageCollectorDeps) {}

  start(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => this.tick(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Coalesces concurrent manual, startup and pressure cleanups. */
  collect(reason = 'manual', level: MemoryCleanupLevel = 'normal'): Promise<MemoryStats> {
    if (this.collecting) return this.collecting;
    const task = this.performCollection(reason, level).finally(() => {
      if (this.collecting === task) this.collecting = null;
    });
    this.collecting = task;
    return task;
  }

  stats(): MemoryStats {
    const usage = process.memoryUsage();
    const appMetrics: MemoryAppMetric[] = app.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      name: metric.name,
      workingSetBytes: Math.max(0, metric.memory.workingSetSize) * 1024,
      peakWorkingSetBytes: Math.max(0, metric.memory.peakWorkingSetSize) * 1024,
      privateBytes: Math.max(0, metric.memory.privateBytes ?? 0) * 1024
    }));
    const totalWorkingSetBytes = appMetrics.reduce((sum, metric) => sum + metric.workingSetBytes, 0);
    const totalBytes = totalmem();
    const freeBytes = freemem();
    return {
      timestamp: Date.now(),
      process: {
        rssBytes: usage.rss,
        heapTotalBytes: usage.heapTotal,
        heapUsedBytes: usage.heapUsed,
        externalBytes: usage.external,
        arrayBuffersBytes: usage.arrayBuffers
      },
      app: appMetrics,
      totalWorkingSetBytes,
      system: {
        totalBytes,
        freeBytes,
        usedRatio: totalBytes > 0 ? Math.max(0, Math.min(1, (totalBytes - freeBytes) / totalBytes)) : 0
      },
      thresholds: MEMORY_THRESHOLDS,
      lastCollection: this.lastCollection ? { ...this.lastCollection } : null
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    if (this.disposed || this.collecting) return;
    let stats: MemoryStats;
    try {
      stats = this.stats();
    } catch (error) {
      log.warn('Memory sample failed', { error: String(error) });
      return;
    }
    const pressure = classifyMemoryPressure({
      totalWorkingSetBytes: stats.totalWorkingSetBytes,
      mainRssBytes: stats.process.rssBytes,
      systemFreeRatio: stats.system.totalBytes > 0 ? stats.system.freeBytes / stats.system.totalBytes : 1
    });
    if (!pressure) return;
    const now = Date.now();
    const cooldown = pressure === 'critical' ? CRITICAL_COOLDOWN_MS : PRESSURE_COOLDOWN_MS;
    if (now - this.lastPressureAt < cooldown) return;
    this.lastPressureAt = now;
    void this.collect(`pressure:${pressure}`, pressure).catch((error) => {
      log.warn('Automatic memory cleanup failed', { error: String(error) });
    });
  }

  private async performCollection(
    reason: string,
    level: MemoryCleanupLevel
  ): Promise<MemoryStats> {
    const startedAt = Date.now();
    const before = process.memoryUsage().rss;
    const request: MemoryCleanupRequest = { reason, level, timestamp: startedAt };
    let rendererCleanupSent = 0;
    let releasedOverlays = 0;
    let freedBytes = 0;
    let clearedHttpCache = false;

    // 1. Ask renderer processes to drop app-owned transient caches. The hook is
    // synchronous per window and never touches React state that is on screen.
    if (reason !== 'startup') {
      for (const win of this.deps.windows.allWindows()) {
        if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
        win.webContents.send(IPC.memoryCleanup, request);
        rendererCleanupSent += 1;
      }
    }

    // 2. Release idle frozen-capture overlay renderers. Never while capturing,
    // and not during the startup sweep because those overlays were just prewarmed.
    if (reason !== 'startup' && !this.deps.isCapturing()) {
      try {
        releasedOverlays = this.deps.releaseIdleOverlays();
      } catch (error) {
        log.warn('Could not release idle overlay windows', { error: String(error) });
      }
    }

    // 3. Drop permission grants that belong to destroyed webContents.
    try {
      const validIds = new Set(electronWebContents.getAllWebContents().map((contents) => contents.id));
      pruneDisplayCapture(validIds);
      this.deps.pruneWebContents?.(validIds);
    } catch (error) {
      log.warn('Could not prune webContents permissions', { error: String(error) });
    }

    // 4. Reclaim stale temp files owned by this app.
    try {
      const paths = appPaths();
      const now = Date.now();
      const activePaths = this.deps.activeRecordingPaths();
      const libraryPaths = this.deps.libraryRecordingPaths?.() ?? new Set<string>();
      const protectedRecordings = new Set<string>([...activePaths, ...libraryPaths]);
      const tempAgeMs = reason === 'startup' ? 5 * 60_000 : 30 * 60_000;
      const sweep = mergeSweepResults(
        sweepOcrTemp({ maxAgeMs: tempAgeMs, now }),
        sweepWhisperTemp({ maxAgeMs: tempAgeMs, now }),
        sweepRecordings(paths.recordings, {
          maxAgeMs: 24 * 60 * 60_000,
          cleanPartFiles: true,
          keep: protectedRecordings,
          now
        }),
        sweepUpdateFolder(join(app.getPath('temp'), UPDATE_TEMP_FOLDER), {
          maxAgeMs: 7 * 24 * 60 * 60_000,
          keep: this.deps.activeUpdatePaths(),
          now
        })
      );
      freedBytes += sweep.freedBytes;
      if (sweep.errors.length) {
        log.warn('Some stale temp files could not be removed', {
          count: sweep.errors.length,
          errors: sweep.errors.slice(0, 3)
        });
      }
    } catch (error) {
      log.warn('Stale temp cleanup failed', { error: String(error) });
    }

    // 5. Under critical pressure also clear Chromium's HTTP cache. This does
    // not touch localStorage, IndexedDB, cookies or any V8 heap.
    if (level === 'critical') {
      try {
        await session.defaultSession.clearCache();
        clearedHttpCache = true;
      } catch (error) {
        log.warn('Could not clear the Chromium HTTP cache', { error: String(error) });
      }
    }

    const after = process.memoryUsage().rss;
    const stats = this.stats();
    const record: MemoryCollectionStats = {
      at: Date.now(),
      reason,
      level,
      durationMs: recordDuration(startedAt),
      freedBytes,
      releasedOverlays,
      rendererCleanupSent,
      clearedHttpCache,
      memoryBeforeBytes: before,
      memoryAfterBytes: after
    };
    this.lastCollection = record;
    stats.lastCollection = { ...record };
    stats.timestamp = record.at;

    if (reason !== 'startup' || freedBytes > 0 || releasedOverlays > 0) {
      log[level === 'critical' ? 'warn' : 'info']('Software memory cleanup completed', {
        reason,
        level,
        freedBytes,
        releasedOverlays,
        rendererCleanupSent,
        clearedHttpCache,
        durationMs: record.durationMs,
        ts: appMetricsWorkingSet(stats)
      });
    }
    return stats;
  }
}

function recordDuration(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

function appMetricsWorkingSet(stats: MemoryStats): string {
  return `${Math.round(stats.totalWorkingSetBytes / 1024 / 1024)}MB working set`;
}
