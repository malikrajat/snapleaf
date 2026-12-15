import type {
  RecordingAudioSource,
  RecordingContainer,
  RecordingDisplayInfo,
  RecordingFinishRequest,
  RecordingFrameRate,
  RecordingQuality,
  RecordingRegion,
  RecordingSystemAudioSupport
} from '@shared/recording';
import { fitRecordingOutput, recordingBitrate } from '@shared/recording';
import { invoke } from '@tauri-apps/api/core';
import { api } from './api';

export type PipelineErrorKind = 'screen' | 'microphone' | 'unsupported' | 'device' | 'unknown';

export class RecordingPipelineError extends Error {
  constructor(
    public readonly kind: PipelineErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'RecordingPipelineError';
  }
}

export interface RecordingPipelineOptions {
  region: RecordingRegion;
  display: RecordingDisplayInfo;
  format: RecordingContainer;
  quality: RecordingQuality;
  fps: RecordingFrameRate;
  audioSource: RecordingAudioSource;
  microphoneId: string;
  microphoneLabel: string;
  systemAudio: RecordingSystemAudioSupport;
  platform: 'win32' | 'darwin' | 'linux' | 'other';
  onMicrophonePermission?(): Promise<void>;
  onWarning(message: string): void;
  onCaptureEnded(reason: string): void;
  onFailure(message: string): void;
  onTick(elapsedMs: number, level: number, bytes: number): void;
}

export interface PreparedRecording {
  actualFormat: RecordingContainer;
  mimeType: string;
  hasAudio: boolean;
  microphoneCaptured: boolean;
  systemCaptured: boolean;
  warnings: string[];
  width: number;
  height: number;
  fps: RecordingFrameRate;
}

interface NativePrepared {
  actualFormat: RecordingContainer;
  mimeType: string;
  hasAudio: boolean;
  microphoneCaptured: boolean;
  systemCaptured: boolean;
  warnings: string[];
  width: number;
  height: number;
  fps: RecordingFrameRate;
}

/**
 * The Tauri recorder owns capture and encoding in Rust. This class keeps the
 * exact lifecycle the overlay already expects and supplies the live-frame crop
 * used by the pixelate tool.
 */
export class RecordingPipeline {
  private state: 'idle' | 'preparing' | 'ready' | 'recording' | 'paused' | 'stopped' = 'idle';
  private startedAt = 0;
  private pausedAt: number | null = null;
  private totalPaused = 0;
  private timer: number | null = null;
  private frameTimer: number | null = null;
  private liveFrame: HTMLImageElement | null = null;
  private prepared: PreparedRecording | null = null;
  private failureSent = false;

  constructor(private readonly options: RecordingPipelineOptions) {}

  async prepare(): Promise<PreparedRecording> {
    if (this.state !== 'idle') throw new Error('The recorder is already prepared');
    this.state = 'preparing';
    try {
      const prepared = await invoke<NativePrepared>('recording_prepare');
      const result: PreparedRecording = {
        actualFormat: prepared.actualFormat,
        mimeType: prepared.mimeType,
        hasAudio: prepared.hasAudio,
        microphoneCaptured: prepared.microphoneCaptured,
        systemCaptured: prepared.systemCaptured,
        warnings: prepared.warnings,
        width: prepared.width,
        height: prepared.height,
        fps: prepared.fps
      };
      this.prepared = result;
      this.state = 'ready';
      return result;
    } catch (error) {
      this.state = 'idle';
      try {
        await api.recording.discard();
      } catch {
        // The overlay reports the original error.
      }
      throw new RecordingPipelineError('screen', error instanceof Error ? error.message : String(error));
    }
  }

  start(): void {
    if (this.state !== 'ready') throw new Error('The recorder is not ready');
    this.state = 'recording';
    this.startedAt = performance.now();
    this.pausedAt = null;
    this.totalPaused = 0;
    void invoke('recording_start').catch((error) => this.fail(error));
    this.startTicking();
    this.startLiveFrames();
  }

  pause(): boolean {
    if (this.state !== 'recording') return false;
    this.pausedAt = performance.now();
    this.state = 'paused';
    void invoke('recording_pause').catch((error) => this.fail(error));
    return true;
  }

  resume(): boolean {
    if (this.state !== 'paused') return false;
    if (this.pausedAt !== null) {
      this.totalPaused += performance.now() - this.pausedAt;
      this.pausedAt = null;
    }
    this.state = 'recording';
    void invoke('recording_resume').catch((error) => this.fail(error));
    return true;
  }

  setMuted(muted: boolean): void {
    void invoke('recording_mute', { muted }).catch(() => undefined);
  }

  isRecording(): boolean {
    return this.state === 'recording' || this.state === 'paused';
  }

  elapsedMs(): number {
    if (this.startedAt === 0) return 0;
    const now = this.pausedAt ?? performance.now();
    return Math.max(0, Math.round(now - this.startedAt - this.totalPaused));
  }

  async switchMicrophone(
    _deviceId?: string,
    label?: string
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.state !== 'recording' && this.state !== 'paused') {
      return { ok: true };
    }
    try {
      await invoke('recording_switch_microphone', { label: label ?? '' });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.onWarning(message);
      return { ok: false, error: message };
    }
  }

  createLivePatch(rect: { x: number; y: number; width: number; height: number }): string | null {
    const image = this.liveFrame;
    if (!image || !image.complete || image.naturalWidth === 0 || !this.isRecording()) return null;
    const region = this.options.region;
    const scaleX = image.naturalWidth / Math.max(1, region.width);
    const scaleY = image.naturalHeight / Math.max(1, region.height);
    const localX = Math.min(Math.max(rect.x - region.x, 0), region.width);
    const localY = Math.min(Math.max(rect.y - region.y, 0), region.height);
    const localWidth = Math.min(Math.max(rect.width, 1), region.width - localX);
    const localHeight = Math.min(Math.max(rect.height, 1), region.height - localY);
    const sx = Math.round(localX * scaleX);
    const sy = Math.round(localY * scaleY);
    const sw = Math.max(1, Math.round(localWidth * scaleX));
    const sh = Math.max(1, Math.round(localHeight * scaleY));

    const source = document.createElement('canvas');
    source.width = sw;
    source.height = sh;
    const sourceContext = source.getContext('2d');
    if (!sourceContext) return null;
    sourceContext.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);

    const block = Math.max(12, Math.round(Math.min(sw, sh) / 10));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.ceil(sw / block));
    small.height = Math.max(1, Math.ceil(sh / block));
    const smallContext = small.getContext('2d');
    if (!smallContext) return null;
    smallContext.imageSmoothingEnabled = true;
    smallContext.drawImage(source, 0, 0, small.width, small.height);

    const patch = document.createElement('canvas');
    patch.width = sw;
    patch.height = sh;
    const patchContext = patch.getContext('2d');
    if (!patchContext) return null;
    patchContext.imageSmoothingEnabled = false;
    patchContext.drawImage(small, 0, 0, small.width, small.height, 0, 0, sw, sh);
    return patch.toDataURL('image/png');
  }

  async stop(): Promise<RecordingFinishRequest> {
    const durationMs = this.elapsedMs();
    this.state = 'stopped';
    this.stopTicking();
    this.stopLiveFrames();
    const prepared = this.prepared;
    const hasAudio = prepared?.hasAudio ?? false;
    return {
      format: prepared?.actualFormat ?? 'mp4',
      mimeType: prepared?.mimeType ?? 'video/mp4',
      width: prepared?.width ?? 2,
      height: prepared?.height ?? 2,
      fps: this.options.fps,
      durationMs,
      hasAudio,
      audioActive: hasAudio,
      audioSource: this.options.audioSource
    };
  }

  async dispose(): Promise<void> {
    this.state = 'stopped';
    this.stopTicking();
    this.stopLiveFrames();
    try {
      await invoke('recording_discard');
    } catch {
      // Best effort teardown.
    }
  }

  private fail(error: unknown): void {
    if (this.failureSent) return;
    this.failureSent = true;
    this.options.onFailure(error instanceof Error ? error.message : String(error));
  }

  private startTicking(): void {
    this.stopTicking();
    this.timer = window.setInterval(() => {
      void invoke<{ level?: number; bytes?: number }>('recording_status')
        .then((status) => {
          this.options.onTick(
            this.elapsedMs(),
            typeof status?.level === 'number' ? status.level : 0,
            typeof status?.bytes === 'number' ? status.bytes : 0
          );
        })
        .catch(() => this.options.onTick(this.elapsedMs(), 0, 0));
    }, 250);
  }

  private stopTicking(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private startLiveFrames(): void {
    this.stopLiveFrames();
    const region = this.options.region;
    const fetchFrame = async () => {
      try {
        const frame = await api.capture.frame({
          displayId: region.displayId,
          region: { x: region.x, y: region.y, width: region.width, height: region.height }
        });
        const image = new Image();
        image.src = frame.dataUrl;
        await image.decode().catch(() => undefined);
        if (this.state === 'stopped') return;
        this.liveFrame = image;
      } catch {
        // A frame can be missed while the desktop is reconfiguring.
      }
    };
    void fetchFrame();
    this.frameTimer = window.setInterval(() => void fetchFrame(), 250);
  }

  private stopLiveFrames(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    this.liveFrame = null;
  }

  /** Kept for callers that still want a precomputed output size. */
  static outputSize(options: RecordingPipelineOptions): { width: number; height: number } {
    return fitRecordingOutput(options.region, options.display.scaleFactor, options.quality);
  }

  /** Kept for settings previews and tests. */
  static bitrate(width: number, height: number, fps: RecordingFrameRate): number {
    return recordingBitrate(width, height, fps);
  }
}
