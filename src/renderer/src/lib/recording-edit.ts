import type {
  RecordingCaptionCue,
  RecordingContainer,
  RecordingFrameRate
} from '@shared/recording';
import { pickRecordingMime, recordingBitrate } from '@shared/recording';

export interface RecordingTimelineHighlight {
  id: string;
  startMs: number;
  endMs: number;
  /** Normalized 0..1 coordinates relative to the video frame. */
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface RecordingEditOptions {
  url: string;
  format: RecordingContainer;
  width: number;
  height: number;
  fps: RecordingFrameRate;
  hasAudio: boolean;
  durationMs: number;
  trimStartMs: number;
  trimEndMs: number;
  captions: RecordingCaptionCue[];
  highlights: RecordingTimelineHighlight[];
  signal?: AbortSignal;
  onProgress?: (ratio: number, status: string) => void;
}

export interface RecordingEditResult {
  data: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
  fps: RecordingFrameRate;
  durationMs: number;
  hasAudio: boolean;
}

function waitForEvent(target: EventTarget, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      target.removeEventListener(event, handler);
      if (error) reject(error);
      else resolve();
    };
    const handler = () => done();
    const timer = window.setTimeout(() => done(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    target.addEventListener(event, handler, { once: true });
  });
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !line) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}

function drawFrameOverlays(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeMs: number,
  captions: readonly RecordingCaptionCue[],
  highlights: readonly RecordingTimelineHighlight[]
): void {
  for (const highlight of highlights) {
    if (timeMs < highlight.startMs || timeMs > highlight.endMs) continue;
    const x = highlight.x * width;
    const y = highlight.y * height;
    const w = highlight.width * width;
    const h = highlight.height * height;
    ctx.save();
    ctx.fillStyle = `${highlight.color}22`;
    ctx.strokeStyle = highlight.color;
    ctx.lineWidth = Math.max(3, Math.round(width / 320));
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.max(6, width / 90));
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  const activeCaption = captions
    .filter((cue) => timeMs >= cue.startMs && timeMs <= cue.endMs)
    .map((cue) => cue.text)
    .join('\n')
    .trim();
  if (activeCaption) {
    const fontSize = Math.max(18, Math.round(height * 0.042));
    ctx.save();
    ctx.font = `700 ${fontSize}px system-ui, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    const maxWidth = width * 0.82;
    const lines = wrapLines(ctx, activeCaption, maxWidth);
    const lineHeight = fontSize * 1.3;
    const pad = Math.round(fontSize * 0.55);
    const textWidth = Math.min(
      maxWidth,
      Math.max(...lines.map((line) => ctx.measureText(line).width))
    );
    const boxHeight = lines.length * lineHeight + pad * 2;
    const boxX = (width - textWidth) / 2 - pad;
    const boxY = height - boxHeight - Math.round(height * 0.055);
    ctx.fillStyle = 'rgba(4, 8, 14, 0.78)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, textWidth + pad * 2, boxHeight, Math.round(fontSize * 0.35));
    ctx.fill();
    ctx.fillStyle = '#f7fbff';
    lines.forEach((line, index) => {
      ctx.fillText(line, width / 2, boxY + pad + index * lineHeight);
    });
    ctx.restore();
  }
}

export async function exportEditedRecording(
  options: RecordingEditOptions
): Promise<RecordingEditResult> {
  const startMs = Math.max(0, Math.min(options.trimStartMs, options.trimEndMs - 50));
  const endMs = Math.max(startMs + 50, Math.min(options.trimEndMs, options.durationMs || options.trimEndMs));
  const durationMs = Math.max(50, endMs - startMs);
  const video = document.createElement('video');
  video.muted = false;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = options.url;
  video.style.cssText =
    'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none;';
  document.body.appendChild(video);

  let audioContext: AudioContext | null = null;
  let recorder: MediaRecorder | null = null;
  let canvasStream: MediaStream | null = null;
  let audioStream: MediaStream | null = null;
  let frameId = 0;
  try {
    if (video.readyState < 1) await waitForEvent(video, 'loadedmetadata', 10_000);
    const width = Math.max(2, Math.round(options.width || video.videoWidth));
    const height = Math.max(2, Math.round(options.height || video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not create the recording editor canvas');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (video.readyState < 2) await waitForEvent(video, 'loadeddata', 8000).catch(() => undefined);
    const mimeType = pickRecordingMime(options.format, options.hasAudio, (type) =>
      MediaRecorder.isTypeSupported(type)
    );
    if (!mimeType) throw new Error('This system has no usable video encoder for exporting.');

    // Seeking first and waiting for the frame keeps the first output frame in sync.
    const seeked = waitForEvent(video, 'seeked', 5000);
    video.currentTime = startMs / 1000;
    await seeked.catch(() => undefined);

    const tracks: MediaStreamTrack[] = [];
    canvasStream = canvas.captureStream(options.fps);
    tracks.push(...canvasStream.getVideoTracks());
    if (options.hasAudio) {
      // Prefer routing the element through WebAudio: the source feeds only the
      // MediaStreamDestination, so the hidden export video cannot play aloud
      // through the speakers. Keep element captureStream as a fallback for
      // media origins WebAudio refuses to read.
      try {
        const Ctx = window.AudioContext;
        audioContext = new Ctx();
        await audioContext.resume();
        const source = audioContext.createMediaElementSource(video);
        const destination = audioContext.createMediaStreamDestination();
        source.connect(destination);
        audioStream = destination.stream;
        tracks.push(...destination.stream.getAudioTracks());
      } catch {
        try {
          const elementCapture = (
            video as HTMLVideoElement & { captureStream?: () => MediaStream }
          ).captureStream?.();
          const tracksFromElement = elementCapture?.getAudioTracks() ?? [];
          if (tracksFromElement.length) {
            audioStream = elementCapture ?? null;
            tracks.push(...tracksFromElement);
          }
        } catch {
          // Export video-only if audio capture is unavailable.
        }
      }
    }

    const output = new MediaStream(tracks);
    const chunks: Blob[] = [];
    recorder = new MediaRecorder(output, {
      mimeType,
      videoBitsPerSecond: recordingBitrate(width, height, options.fps),
      audioBitsPerSecond: 128_000
    });
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    });
    const stopped = new Promise<void>((resolve) => {
      recorder!.addEventListener('stop', () => resolve(), { once: true });
    });
    const drawFrame = () => {
      if (options.signal?.aborted) {
        try {
          if (recorder?.state !== 'inactive') recorder?.stop();
        } catch {
          // Ignore stop errors on cancel.
        }
        return;
      }
      const timeMs = video.currentTime * 1000;
      ctx.drawImage(video, 0, 0, width, height);
      drawFrameOverlays(ctx, width, height, timeMs, options.captions, options.highlights);
      const ratio = Math.max(0, Math.min(1, (timeMs - startMs) / durationMs));
      options.onProgress?.(ratio, 'Encoding edited recording…');
      if (timeMs >= endMs || video.ended) {
        video.pause();
        try {
          if (recorder?.state !== 'inactive') recorder?.stop();
        } catch {
          // The stop event below still resolves.
        }
        return;
      }
      frameId = requestAnimationFrame(drawFrame);
    };
    options.onProgress?.(0, 'Preparing edited recording…');
    recorder.start(500);
    try {
      await video.play();
    } catch {
      // Some codecs still advance time when captureStream drives playback.
    }
    drawFrame();
    if (options.signal) {
      const onAbort = () => {
        cancelAnimationFrame(frameId);
        try {
          if (recorder?.state !== 'inactive') recorder?.stop();
        } catch {
          // Ignore.
        }
      };
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    await Promise.race([
      stopped,
      new Promise<void>((resolve) => window.setTimeout(resolve, Math.max(4000, durationMs + 8000)))
    ]);
    cancelAnimationFrame(frameId);
    if (options.signal?.aborted) throw new Error('Recording export cancelled');
    if (!chunks.length) throw new Error('The edited recording produced no data');
    const blob = new Blob(chunks, { type: mimeType });
    // Wait for the media element audio graph to release the output track.
    const usedAudio = Boolean(audioStream?.getAudioTracks().length && options.hasAudio);
    return {
      data: await blob.arrayBuffer(),
      mimeType,
      width,
      height,
      fps: options.fps,
      durationMs,
      hasAudio: usedAudio
    };
  } finally {
    cancelAnimationFrame(frameId);
    for (const track of canvasStream?.getTracks() ?? []) track.stop();
    for (const track of audioStream?.getTracks() ?? []) track.stop();
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } catch {
      // Ignore.
    }
    video.pause();
    video.src = '';
    video.remove();
    if (audioContext) void audioContext.close().catch(() => undefined);
  }
}
