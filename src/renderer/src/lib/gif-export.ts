import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import type { RecordingFileData } from '@shared/recording';
import {
  GIF_FPS,
  GIF_MAX_BYTES,
  GIF_MAX_DURATION_MS,
  fitGifOutput,
  gifFrameCount
} from '@shared/recording';

export class GifExportCancelled extends Error {
  constructor() {
    super('GIF export cancelled');
    this.name = 'GifExportCancelled';
  }
}

export class GifExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GifExportError';
  }
}

export interface GifExportOptions {
  file: RecordingFileData;
  durationMs: number;
  width: number;
  height: number;
  onProgress?(progress: number): void;
  onStatus?(status: string): void;
  signal?: AbortSignal;
}

export interface GifExportResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  frames: number;
  durationMs: number;
}

const FRAME_MS = 1000 / GIF_FPS;
const SAMPLE_STRIDE = 4 * 8;

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new GifExportCancelled();
}

function waitForEvent(target: EventTarget, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      if (error) reject(error);
      else resolve();
    };
    const onEvent = () => done();
    const timer = window.setTimeout(
      () => done(new GifExportError(`The recording did not respond while waiting for ${event}.`)),
      timeoutMs
    );
    target.addEventListener(event, onEvent, { once: true });
  });
}

async function waitForFrame(video: HTMLVideoElement): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof video.requestVideoFrameCallback === 'function') {
      const id = video.requestVideoFrameCallback(() => done());
      window.setTimeout(() => {
        try {
          video.cancelVideoFrameCallback(id);
        } catch {
          // The callback may already have fired.
        }
        done();
      }, 180);
    } else {
      window.requestAnimationFrame(() => done());
      window.setTimeout(done, 80);
    }
  });
}

async function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  if (!Number.isFinite(time) || time < 0) throw new GifExportError('The recording duration is invalid.');
  if (Math.abs(video.currentTime - time) < 0.002 && video.readyState >= 2) {
    await waitForFrame(video);
    return;
  }
  const seeked = waitForEvent(video, 'seeked', 5000);
  try {
    video.currentTime = time;
  } catch (error) {
    void seeked.catch(() => undefined);
    throw new GifExportError(
      `This recording could not be read for GIF export: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  await seeked;
  await waitForFrame(video);
}

/**
 * MediaRecorder WebM files often have no duration metadata. A very large seek
 * forces Chromium to scan the clusters and publish a real duration.
 */
async function ensureDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  try {
    const changed = waitForEvent(video, 'durationchange', 2500).catch(() => undefined);
    video.currentTime = 1e7;
    await Promise.race([changed, waitForEvent(video, 'timeupdate', 1200).catch(() => undefined)]);
    video.currentTime = 0;
    await waitForEvent(video, 'seeked', 1500).catch(() => undefined);
  } catch {
    // The recording can still be sampled by its known duration below.
  }
  return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
}

function framesAreSimilar(left: Uint8ClampedArray, right: Uint8ClampedArray): boolean {
  if (left.length !== right.length) return false;
  let samples = 0;
  let changed = 0;
  for (let index = 0; index < left.length; index += SAMPLE_STRIDE) {
    const delta =
      Math.abs(left[index] - right[index]) +
      Math.abs(left[index + 1] - right[index + 1]) +
      Math.abs(left[index + 2] - right[index + 2]);
    if (delta > 18) changed += 1;
    samples += 1;
  }
  return samples > 0 && changed / samples < 0.003;
}

/**
 * Decode the finished video, sample it at ten frames a second and write a
 * looping GIF. Identical frames extend the previous frame's delay, which keeps
 * static screen recordings small. Audio is intentionally dropped: GIF has no
 * audio track.
 */
export async function convertRecordingToGif(options: GifExportOptions): Promise<GifExportResult> {
  const { file, signal } = options;
  checkAbort(signal);
  const blob = new Blob([file.data], { type: file.mimeType || 'video/mp4' });
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  video.style.cssText =
    'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none;';
  document.body.appendChild(video);

  try {
    options.onStatus?.('Reading the recording…');
    if (video.readyState < 1) {
      await waitForEvent(video, 'loadedmetadata', 8000);
    }
    if (video.readyState < 2) {
      await waitForEvent(video, 'loadeddata', 8000).catch(() => undefined);
    }
    checkAbort(signal);

    const detectedDuration = await ensureDuration(video);
    const requestedDuration = Number.isFinite(options.durationMs) && options.durationMs > 0
      ? options.durationMs
      : detectedDuration * 1000;
    const durationMs = Math.min(
      GIF_MAX_DURATION_MS,
      Math.max(1, requestedDuration || detectedDuration * 1000)
    );
    const sourceWidth = video.videoWidth || options.width;
    const sourceHeight = video.videoHeight || options.height;
    if (!sourceWidth || !sourceHeight) {
      throw new GifExportError('The recording did not expose a video frame for GIF export.');
    }
    const output = fitGifOutput(sourceWidth, sourceHeight);
    const frames = gifFrameCount(durationMs);
    const frameDelay = Math.max(20, Math.round(durationMs / frames));

    const canvas = document.createElement('canvas');
    canvas.width = output.width;
    canvas.height = output.height;
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new GifExportError('The GIF canvas could not be created.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';

    const gif = GIFEncoder();
    let pending: Uint8ClampedArray | null = null;
    let pendingDelay = frameDelay;
    let writtenFrames = 0;
    const writePending = () => {
      if (!pending) return;
      checkAbort(signal);
      const palette = quantize(pending, 256);
      const index = applyPalette(pending, palette);
      gif.writeFrame(index, output.width, output.height, {
        palette,
        delay: Math.min(60_000, Math.max(20, pendingDelay))
      });
      writtenFrames += 1;
      pending = null;
      if (gif.bytesView().length > GIF_MAX_BYTES) {
        throw new GifExportError(
          'The GIF grew too large. Try a shorter recording or record with a smaller area.'
        );
      }
    };

    options.onStatus?.('Encoding GIF…');
    for (let frame = 0; frame < frames; frame += 1) {
      checkAbort(signal);
      const time = frames === 1
        ? 0
        : Math.min(Math.max(0, durationMs / 1000 - 0.001), frame / GIF_FPS);
      await seekTo(video, time);
      checkAbort(signal);
      context.drawImage(video, 0, 0, output.width, output.height);
      const data = context.getImageData(0, 0, output.width, output.height).data;
      if (pending && framesAreSimilar(pending, data)) {
        pendingDelay = Math.min(60_000, pendingDelay + frameDelay);
      } else {
        writePending();
        pending = new Uint8ClampedArray(data);
        pendingDelay = frameDelay;
      }
      options.onProgress?.((frame + 1) / frames);
      // Let the overlay repaint so the progress percentage is visible.
      if (frame % 4 === 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }
    writePending();
    checkAbort(signal);
    options.onStatus?.('Finishing GIF…');
    gif.finish();
    const bytes = gif.bytes();
    if (bytes.byteLength > GIF_MAX_BYTES) {
      throw new GifExportError(
        'The GIF grew too large. Try a shorter recording or record with a smaller area.'
      );
    }
    if (writtenFrames === 0) throw new GifExportError('No frames could be read from this recording.');
    return {
      bytes,
      width: output.width,
      height: output.height,
      frames: writtenFrames,
      durationMs
    };
  } catch (error) {
    if (error instanceof GifExportCancelled) throw error;
    if (error instanceof GifExportError) throw error;
    throw new GifExportError(
      `The GIF could not be created: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
  }
}
