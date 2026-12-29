import type {
  RecordingAudioSource,
  RecordingCameraPosition,
  RecordingContainer,
  RecordingDisplayInfo,
  RecordingFinishRequest,
  RecordingFrameRate,
  RecordingInputEvent,
  RecordingQuality,
  RecordingRegion,
  RecordingSystemAudioSupport
} from '@shared/recording';
import {
  fitRecordingOutput,
  pickRecordingMime,
  recordingBitrate
} from '@shared/recording';
import { api } from './api';
import {
  listRecordingDevices,
  mediaDeviceErrorMessage,
  monitorDeviceFrom
} from './recording-devices';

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
  cameraBubble: boolean;
  cameraPosition: RecordingCameraPosition;
  cursorEmphasis: boolean;
  clickHighlights: boolean;
  /** Just-in-time macOS askForMediaAccess, called after the screen stream. */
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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getDisplayMediaError(error: unknown): RecordingPipelineError {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return new RecordingPipelineError(
        'screen',
        'Screen recording permission was denied. Allow Snapleaf in your operating system privacy settings, then try again.'
      );
    }
    if (error.name === 'AbortError') {
      return new RecordingPipelineError('screen', 'Screen sharing was cancelled before the recording began.');
    }
    if (error.name === 'NotFoundError') {
      return new RecordingPipelineError('screen', 'No screen source was available to record.');
    }
    if (error.name === 'NotReadableError') {
      return new RecordingPipelineError(
        'screen',
        'The screen could not be read. Close other screen-sharing apps and try again.'
      );
    }
  }
  return new RecordingPipelineError(
    'screen',
    error instanceof Error ? error.message : String(error)
  );
}

/**
 * Owns the MediaRecorder, the cropped canvas video track and the WebAudio mix.
 *
 * Swapping a microphone never touches the MediaRecorder: the recorder reads a
 * stable MediaStreamAudioDestinationNode, while the selected device feeds a
 * gain node. Disconnecting a conference headset therefore drops a source, not
 * the recording.
 */
export class RecordingPipeline {
  private displayStream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private cameraStream: MediaStream | null = null;
  private cameraVideo: HTMLVideoElement | null = null;
  private pointer: { x: number; y: number } | null = null;
  private clickPulses: Array<{ x: number; y: number; at: number }> = [];
  private canvas: HTMLCanvasElement | null = null;
  private canvasStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private mixDestination: MediaStreamAudioDestinationNode | null = null;
  private masterGain: GainNode | null = null;
  private micGain: GainNode | null = null;
  private micHighpass: BiquadFilterNode | null = null;
  private micCompressor: DynamicsCompressorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micStream: MediaStream | null = null;
  private systemGain: GainNode | null = null;
  private systemSource: MediaStreamAudioSourceNode | null = null;
  private systemStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private meterData: Uint8Array<ArrayBuffer> | null = null;
  private recorder: MediaRecorder | null = null;
  private outputStream: MediaStream | null = null;
  private animationFrame = 0;
  private tickTimer: number | null = null;
  private audioPauseGeneration = 0;
  private audioSuspendPromise: Promise<void> | null = null;
  private chunkQueue: Promise<void> = Promise.resolve();
  private startedAt: number | null = null;
  private pauseStartedAt: number | null = null;
  private totalPausedMs = 0;
  private sentBytes = 0;
  private level = 0;
  private stopping = false;
  private failureSent = false;
  private mimeType = '';
  private actualFormat: RecordingContainer = 'webm';
  private width = 2;
  private height = 2;
  private hasAudio = false;
  private microphoneCaptured = false;
  private systemCaptured = false;
  private state: 'idle' | 'preparing' | 'ready' | 'recording' | 'paused' | 'stopped' = 'idle';

  constructor(private readonly options: RecordingPipelineOptions) {}

  async prepare(): Promise<PreparedRecording> {
    if (this.state !== 'idle') throw new Error('The recorder is already prepared');
    this.state = 'preparing';
    const warnings: string[] = [];
    const warn = (message: string) => {
      if (!warnings.includes(message)) warnings.push(message);
      this.options.onWarning(message);
    };

    try {
      const wantsSystem =
        this.options.audioSource === 'system' || this.options.audioSource === 'both';
      const wantsMic =
        this.options.audioSource === 'microphone' || this.options.audioSource === 'both';
      const requestDisplayAudio =
        wantsSystem && this.options.systemAudio !== 'unsupported';

      const askForDisplay = (withAudio: boolean) =>
        navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: this.options.fps, max: this.options.fps }
          } as MediaTrackConstraints,
          audio: withAudio
        });
      try {
        this.displayStream = await askForDisplay(requestDisplayAudio);
      } catch (error) {
        const deniedOrCancelled =
          error instanceof DOMException &&
          ['NotAllowedError', 'SecurityError', 'AbortError'].includes(error.name);
        if (!requestDisplayAudio || deniedOrCancelled) {
          throw getDisplayMediaError(error);
        }
        // Some macOS/Windows builds reject a loopback audio request while
        // screen video itself is available. Retry video-only instead of
        // losing the whole recording.
        warn('System audio could not be attached to the screen stream. Retrying without it.');
        try {
          this.displayStream = await askForDisplay(false);
        } catch (retryError) {
          throw getDisplayMediaError(retryError);
        }
      }
      const videoTrack = this.displayStream.getVideoTracks()[0];
      if (!videoTrack) {
        throw new RecordingPipelineError('screen', 'The selected display did not return a video track.');
      }
      videoTrack.addEventListener('ended', () => {
        if (!this.stopping) this.options.onCaptureEnded('Screen sharing was stopped outside Snapleaf.');
      });

      this.video = document.createElement('video');
      this.video.muted = true;
      this.video.playsInline = true;
      this.video.autoplay = true;
      this.video.style.cssText =
        'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none;';
      this.video.srcObject = this.displayStream;
      document.body.appendChild(this.video);
      try {
        await this.video.play();
      } catch {
        // Some Chromium builds resolve play() only after metadata; the wait
        // below still obtains a frame.
      }
      await Promise.race([
        new Promise<void>((resolve) => {
          if (this.video && this.video.videoWidth > 0) resolve();
          else if (this.video) this.video.onloadedmetadata = () => resolve();
        }),
        delay(2500)
      ]);

      const sourceWidth =
        this.video.videoWidth ||
        Math.round(this.options.display.bounds.width * this.options.display.scaleFactor);
      const sourceHeight =
        this.video.videoHeight ||
        Math.round(this.options.display.bounds.height * this.options.display.scaleFactor);
      const ratioX = sourceWidth / Math.max(1, this.options.display.bounds.width);
      const ratioY = sourceHeight / Math.max(1, this.options.display.bounds.height);
      const region = this.options.region;
      const cropX = clamp(region.x * ratioX, 0, sourceWidth);
      const cropY = clamp(region.y * ratioY, 0, sourceHeight);
      const cropWidth = clamp(region.width * ratioX, 1, sourceWidth - cropX);
      const cropHeight = clamp(region.height * ratioY, 1, sourceHeight - cropY);
      const output = fitRecordingOutput(region, this.options.display.scaleFactor, this.options.quality);
      this.width = output.width;
      this.height = output.height;

      this.canvas = document.createElement('canvas');
      this.canvas.width = output.width;
      this.canvas.height = output.height;
      const context = this.canvas.getContext('2d', { alpha: false, desynchronized: true });
      if (!context) throw new RecordingPipelineError('unknown', 'Could not create the recording canvas.');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      if (this.options.cameraBubble) await this.setupCamera(warn);
      const drawFrame = () => {
        if (this.state === 'stopped' || !this.canvas || !this.video) return;
        try {
          context.drawImage(
            this.video,
            cropX,
            cropY,
            cropWidth,
            cropHeight,
            0,
            0,
            this.canvas.width,
            this.canvas.height
          );
          this.drawOverlays(context);
        } catch {
          // A transient frame may not be readable while the display stream
          // reconfigures; the next animation frame will try again.
        }
        this.animationFrame = requestAnimationFrame(drawFrame);
      };
      drawFrame();
      this.canvasStream = this.canvas.captureStream(this.options.fps);

      await this.setupAudio(wantsMic, wantsSystem, warn);
      // Keep a real (silent if necessary) audio track once the user asked for
      // audio. MediaRecorder cannot gain a track later, but a source can be
      // plugged into this track mid-recording when a conference mic appears.
      this.hasAudio = Boolean(
        this.audioContext &&
          this.mixDestination &&
          // Keep a silent placeholder only when a microphone may still be
          // plugged in. A system-audio-only failure should stay video-only.
          (wantsMic || this.microphoneCaptured || this.systemCaptured)
      );
      if (wantsMic && !this.microphoneCaptured) {
        warn('The microphone could not be opened. Recording continues; choose one from the audio menu.');
      }
      if (wantsSystem && !this.systemCaptured) {
        warn(
          this.options.platform === 'linux'
            ? 'System audio was not available. Linux needs a PulseAudio/PipeWire monitor input.'
            : 'System audio was not available. The recording continues without it.'
        );
      }
      if (!this.microphoneCaptured && !this.systemCaptured && this.options.audioSource !== 'none') {
        warn('No audio source is reaching the recording yet. Choose a microphone from the audio menu.');
      }

      let actualFormat = this.options.format;
      let mimeType = pickRecordingMime(actualFormat, this.hasAudio, (type) =>
        MediaRecorder.isTypeSupported(type)
      );
      if (!mimeType) {
        const alternative: RecordingContainer = actualFormat === 'mp4' ? 'webm' : 'mp4';
        const fallback = pickRecordingMime(alternative, this.hasAudio, (type) =>
          MediaRecorder.isTypeSupported(type)
        );
        if (fallback) {
          actualFormat = alternative;
          mimeType = fallback;
          warn(
            actualFormat === 'webm'
              ? 'MP4 encoding is not available on this system. Recording as WebM instead.'
              : 'WebM encoding is not available on this system. Recording as MP4 instead.'
          );
        }
      }
      if (!mimeType) {
        throw new RecordingPipelineError(
          'unsupported',
          'This system has no usable screen-recording encoder. Try WebM in Settings › Recording.'
        );
      }
      this.actualFormat = actualFormat;
      this.mimeType = mimeType;

      const tracks: MediaStreamTrack[] = [...this.canvasStream.getVideoTracks()];
      if (this.hasAudio && this.mixDestination) {
        tracks.push(...this.mixDestination.stream.getAudioTracks());
      }
      this.outputStream = new MediaStream(tracks);
      try {
        this.recorder = new MediaRecorder(this.outputStream, {
          mimeType,
          videoBitsPerSecond: recordingBitrate(output.width, output.height, this.options.fps),
          audioBitsPerSecond: 128_000
        });
      } catch (error) {
        throw new RecordingPipelineError(
          'unsupported',
          `The recorder could not start with this encoder: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      this.attachRecorderEvents();
      this.state = 'ready';
      return {
        actualFormat,
        mimeType,
        hasAudio: this.hasAudio,
        microphoneCaptured: this.microphoneCaptured,
        systemCaptured: this.systemCaptured,
        warnings,
        width: this.width,
        height: this.height,
        fps: this.options.fps
      };
    } catch (error) {
      await this.dispose();
      if (error instanceof RecordingPipelineError) throw error;
      throw new RecordingPipelineError(
        'unknown',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  /** Called after the countdown and after main has created the temp session. */
  start(): void {
    if (!this.recorder || this.state !== 'ready') throw new Error('The recorder is not ready');
    if (this.recorder.state !== 'inactive') throw new Error('The recorder is already running');
    this.state = 'recording';
    this.startedAt = performance.now();
    this.recorder.start(1000);
    this.tickTimer = window.setInterval(() => {
      this.readLevel();
      this.options.onTick(this.elapsedMs(), this.level, this.sentBytes);
    }, 250);
  }

  /**
   * Pause every track (video and audio) at once. MediaRecorder stops pulling
   * frames from the cropped canvas and the WebAudio mix, so a source that is
   * disabled or muted stays that way on resume. Returns false when the encoder
   * does not support pausing, letting the dock keep its real state.
   */
  pause(): boolean {
    if (!this.recorder || this.state !== 'recording') return false;
    try {
      this.recorder.pause();
      this.pauseStartedAt = performance.now();
      this.state = 'paused';
      this.level = 0;
      // Suspend the WebAudio graph while paused so buffered microphone/system
      // audio cannot leak into the resumed recording (6.x clears its native
      // audio queues at the same point).
      this.audioPauseGeneration += 1;
      const context = this.audioContext;
      if (context && typeof context.suspend === 'function') {
        try {
          const pending = context
            .suspend()
            .then(() => undefined)
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              api.app.log('warn', 'Could not suspend recording audio during pause', {
                error: message
              });
              this.options.onWarning(`Recording paused, but audio could not pause cleanly: ${message}`);
            });
          this.audioSuspendPromise = pending;
          void pending.finally(() => {
            if (this.audioSuspendPromise === pending) this.audioSuspendPromise = null;
          });
        } catch (error) {
          api.app.log('warn', 'Could not suspend recording audio during pause', {
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      api.app.log('warn', 'Could not pause recording', { error: message });
      this.options.onWarning(`Could not pause recording: ${message}`);
      return false;
    }
  }

  resume(): boolean {
    if (!this.recorder || this.state !== 'paused') return false;
    try {
      this.recorder.resume();
      if (this.pauseStartedAt !== null) {
        this.totalPausedMs += performance.now() - this.pauseStartedAt;
        this.pauseStartedAt = null;
      }
      this.state = 'recording';
      this.audioPauseGeneration += 1;
      const generation = this.audioPauseGeneration;
      const context = this.audioContext;
      if (context && typeof context.resume === 'function') {
        const resumeContext = () => {
          if (generation !== this.audioPauseGeneration || this.state === 'stopped' || !this.audioContext) {
            return;
          }
          if (context.state === 'suspended' || (context.state as string) === 'interrupted') {
            try {
              void context.resume().catch((error) => {
                const message = error instanceof Error ? error.message : String(error);
                api.app.log('warn', 'Could not resume recording audio', { error: message });
                this.options.onWarning(`Recording resumed, but audio could not resume: ${message}`);
              });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              api.app.log('warn', 'Could not resume recording audio', { error: message });
              this.options.onWarning(`Recording resumed, but audio could not resume: ${message}`);
            }
          }
        };
        const pending = this.audioSuspendPromise;
        if (pending) {
          void pending.then(resumeContext);
        } else {
          resumeContext();
        }
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      api.app.log('warn', 'Could not resume recording', { error: message });
      this.options.onWarning(`Could not resume recording: ${message}`);
      return false;
    }
  }

  /**
   * Mute the finished mix. The audio track and its timestamps stay in the
   * file, but every source is ramped to zero, so the saved recording contains
   * real silence rather than a missing track.
   */
  setMuted(muted: boolean): void {
    if (!this.audioContext || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, this.audioContext.currentTime, 0.015);
  }

  /** Global pointer and click events from the main process. */
  handleInput(event: RecordingInputEvent): void {
    const scaleX = this.canvas ? this.canvas.width / Math.max(1, this.options.region.width) : 1;
    const scaleY = this.canvas ? this.canvas.height / Math.max(1, this.options.region.height) : 1;
    const point = { x: event.x * scaleX, y: event.y * scaleY };
    this.pointer = point;
    if (event.type === 'down' && this.options.clickHighlights) {
      this.clickPulses.push({ x: point.x, y: point.y, at: performance.now() });
      if (this.clickPulses.length > 24) this.clickPulses.shift();
    }
  }

  private async setupCamera(warn: (message: string) => void): Promise<void> {
    try {
      this.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        },
        audio: false
      });
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = this.cameraStream;
      video.style.cssText =
        'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none;';
      document.body.appendChild(video);
      await video.play().catch(() => undefined);
      this.cameraVideo = video;
    } catch (error) {
      warn(`Camera bubble unavailable: ${mediaDeviceErrorMessage(error)}`);
      for (const track of this.cameraStream?.getTracks() ?? []) track.stop();
      this.cameraStream = null;
    }
  }

  private drawOverlays(ctx: CanvasRenderingContext2D): void {
    if (!this.canvas) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const now = performance.now();
    if (this.options.cursorEmphasis && this.pointer) {
      const { x, y } = this.pointer;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 19, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 214, 10, 0.22)';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffd60a';
      ctx.stroke();
      ctx.restore();
    }
    if (this.options.clickHighlights && this.clickPulses.length) {
      this.clickPulses = this.clickPulses.filter((pulse) => now - pulse.at < 480);
      for (const pulse of this.clickPulses) {
        const progress = Math.max(0, Math.min(1, (now - pulse.at) / 480));
        const radius = 10 + progress * 26;
        ctx.save();
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, radius, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(1.5, 5 * (1 - progress));
        ctx.strokeStyle = `rgba(255, 59, 48, ${0.9 * (1 - progress)})`;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 214, 10, ${0.65 * (1 - progress)})`;
        ctx.fill();
        ctx.restore();
      }
    }
    const camera = this.cameraVideo;
    if (this.options.cameraBubble && camera && camera.readyState >= 2 && camera.videoWidth > 0) {
      const size = Math.round(Math.max(96, Math.min(280, Math.min(width, height) * 0.24)));
      const margin = Math.round(Math.max(16, size * 0.1));
      const position = this.options.cameraPosition;
      const x = position === 'top-left' || position === 'bottom-left' ? margin : width - size - margin;
      const y = position === 'top-left' || position === 'top-right' ? margin : height - size - margin;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.save();
      ctx.clip();
      const sourceSize = Math.min(camera.videoWidth, camera.videoHeight);
      const sx = (camera.videoWidth - sourceSize) / 2;
      const sy = (camera.videoHeight - sourceSize) / 2;
      ctx.drawImage(camera, sx, sy, sourceSize, sourceSize, x, y, size, size);
      ctx.restore();
      ctx.lineWidth = Math.max(3, size * 0.025);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 18;
      ctx.stroke();
      ctx.restore();
    }
  }

  isRecording(): boolean {
    return this.state === 'recording' || this.state === 'paused';
  }

  /**
   * Grab the current live frame for the overlay's Pixelate tool and return a
   * pixelated PNG patch for the requested screen-space rectangle. The patch is
   * painted into the overlay and therefore into the encoded recording.
   */
  createLivePatch(rect: { x: number; y: number; width: number; height: number }): string | null {
    const canvas = this.canvas;
    if (!canvas || !this.isRecording()) return null;
    const region = this.options.region;
    const scaleX = canvas.width / region.width;
    const scaleY = canvas.height / region.height;
    const localX = clamp(rect.x - region.x, 0, region.width);
    const localY = clamp(rect.y - region.y, 0, region.height);
    const localWidth = clamp(rect.width, 1, region.width - localX);
    const localHeight = clamp(rect.height, 1, region.height - localY);
    const sx = Math.round(localX * scaleX);
    const sy = Math.round(localY * scaleY);
    const sw = Math.max(1, Math.round(localWidth * scaleX));
    const sh = Math.max(1, Math.round(localHeight * scaleY));

    const source = document.createElement('canvas');
    source.width = sw;
    source.height = sh;
    const sourceContext = source.getContext('2d');
    if (!sourceContext) return null;
    sourceContext.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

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

  elapsedMs(): number {
    if (this.startedAt === null) return 0;
    const now = this.pauseStartedAt ?? performance.now();
    return Math.max(0, Math.round(now - this.startedAt - this.totalPausedMs));
  }

  /**
   * Replace the microphone source inside the live mix. The MediaRecorder and
   * its audio track stay untouched, so a hot-plug or a disconnected conference
   * device cannot end the recording.
   */
  async switchMicrophone(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.audioContext || !this.mixDestination || !this.masterGain) {
      return {
        ok: false,
        error: 'This recording has no audio track. Choose an audio source before you start.'
      };
    }
    if (!this.micGain) {
      this.micGain = this.audioContext.createGain();
      this.connectMicChain(this.micGain, this.masterGain);
    }
    try {
      await this.attachMicrophone(deviceId);
      this.microphoneCaptured = true;
      this.hasAudio = true;
      return { ok: true };
    } catch (error) {
      this.releaseMicrophone();
      this.microphoneCaptured = false;
      const message = mediaDeviceErrorMessage(error);
      this.options.onWarning(`Microphone switch failed: ${message}`);
      return { ok: false, error: message };
    }
  }

  async stop(): Promise<RecordingFinishRequest> {
    const durationMs = this.elapsedMs();
    this.stopping = true;
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.state = 'stopped';

    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        recorder.addEventListener('stop', done, { once: true });
        try {
          recorder.stop();
        } catch {
          done();
        }
        window.setTimeout(done, 5000);
      });
    }
    await this.chunkQueue;
    this.stopTracks();
    return {
      format: this.actualFormat,
      mimeType: this.mimeType,
      width: this.width,
      height: this.height,
      fps: this.options.fps,
      durationMs,
      hasAudio: this.hasAudio,
      audioActive: this.microphoneCaptured || this.systemCaptured,
      audioSource: this.options.audioSource
    };
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore teardown errors.
      }
    }
    this.stopTracks();
    this.state = 'stopped';
  }

  private attachRecorderEvents(): void {
    const recorder = this.recorder;
    if (!recorder) return;
    recorder.addEventListener('dataavailable', (event) => {
      if (!event.data || event.data.size === 0) return;
      const blob = event.data;
      this.chunkQueue = this.chunkQueue
        .then(async () => {
          const buffer = await blob.arrayBuffer();
          this.sentBytes += buffer.byteLength;
          await api.recording.appendChunk(buffer);
        })
        .catch((error) => {
          if (this.failureSent) return;
          this.failureSent = true;
          this.options.onFailure(
            `The recording could not be written: ${error instanceof Error ? error.message : String(error)}`
          );
        });
    });
    recorder.addEventListener('error', (event) => {
      const error = (event as ErrorEvent).error;
      if (this.failureSent) return;
      this.failureSent = true;
      this.options.onFailure(
        `The encoder stopped unexpectedly: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    });
  }

  private async setupAudio(
    wantsMic: boolean,
    wantsSystem: boolean,
    warn: (message: string) => void
  ): Promise<void> {
    if (!wantsMic && !wantsSystem) return;
    const AudioContextClass = window.AudioContext;
    this.audioContext = new AudioContextClass({ latencyHint: 'interactive' });
    try {
      await this.audioContext.resume();
    } catch {
      // The context may start suspended until the recorder paints audio.
    }
    this.mixDestination = this.audioContext.createMediaStreamDestination();
    this.masterGain = this.audioContext.createGain();
    this.masterGain.gain.value = 1;
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.55;
    this.meterData = new Uint8Array(this.analyser.fftSize);
    this.masterGain.connect(this.mixDestination);
    this.masterGain.connect(this.analyser);

    if (wantsMic) {
      this.micGain = this.audioContext.createGain();
      this.micGain.gain.value = 1;
      this.connectMicChain(this.micGain, this.masterGain);
      try {
        await this.options.onMicrophonePermission?.().catch(() => undefined);
        await this.attachMicrophone(this.options.microphoneId);
        this.microphoneCaptured = true;
      } catch (error) {
        warn(`Microphone unavailable: ${mediaDeviceErrorMessage(error)}`);
      }
    }

    if (wantsSystem) {
      this.systemGain = this.audioContext.createGain();
      this.systemGain.gain.value = 1;
      this.systemGain.connect(this.masterGain);
      if (this.displayStream?.getAudioTracks().length) {
        try {
          const track = this.displayStream.getAudioTracks()[0];
          this.systemStream = new MediaStream([track]);
          this.systemSource = this.audioContext.createMediaStreamSource(this.systemStream);
          this.systemSource.connect(this.systemGain);
          this.systemCaptured = true;
        } catch (error) {
          warn(`System audio could not be mixed: ${mediaDeviceErrorMessage(error)}`);
        }
      } else if (this.options.platform === 'linux') {
        const devices = await listRecordingDevices();
        const monitor = monitorDeviceFrom(devices);
        if (monitor) {
          try {
            this.systemStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                deviceId: { exact: monitor.deviceId },
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
              },
              video: false
            });
            this.systemSource = this.audioContext.createMediaStreamSource(this.systemStream);
            this.systemSource.connect(this.systemGain);
            this.systemCaptured = true;
          } catch (error) {
            warn(`System audio monitor could not be opened: ${mediaDeviceErrorMessage(error)}`);
          }
        } else {
          warn(
            'No PulseAudio/PipeWire monitor input was found. Choose “Monitor of …” in Settings or record with the microphone instead.'
          );
        }
      } else if (this.options.systemAudio === 'unsupported') {
        warn('System audio capture is not supported on this platform.');
      }
    }
  }

  /**
   * Speech chain for varied laptop/conference inputs: remove low-frequency
   * rumble, then gently compress so a loud speaker or a quiet headset mic
   * still lands at a similar level. It is not language-specific.
   */
  private connectMicChain(gain: GainNode, master: GainNode): void {
    if (!this.audioContext) return;
    this.micHighpass = this.audioContext.createBiquadFilter();
    this.micHighpass.type = 'highpass';
    this.micHighpass.frequency.value = 80;
    this.micHighpass.Q.value = 0.7;
    this.micCompressor = this.audioContext.createDynamicsCompressor();
    this.micCompressor.threshold.value = -20;
    this.micCompressor.knee.value = 22;
    this.micCompressor.ratio.value = 4;
    this.micCompressor.attack.value = 0.004;
    this.micCompressor.release.value = 0.25;
    gain.connect(this.micHighpass);
    this.micHighpass.connect(this.micCompressor);
    this.micCompressor.connect(master);
  }

  private async attachMicrophone(deviceId: string): Promise<void> {
    if (!this.audioContext || !this.micGain) throw new Error('Audio graph is not ready');
    this.releaseMicrophone();
    const constraints: MediaTrackConstraints = {
      echoCancellation: this.options.audioSource === 'both' || this.systemCaptured,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: { ideal: 48000 }
    };
    if (deviceId) constraints.deviceId = { exact: deviceId };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
    } catch (error) {
      if (!deviceId) throw error;
      // A conference device may have been unplugged between enumeration and
      // selection. Fall back to the system default rather than failing the
      // recording.
      const { deviceId: _ignored, ...fallback } = constraints;
      void _ignored;
      stream = await navigator.mediaDevices.getUserMedia({ audio: fallback, video: false });
      this.options.onWarning('The selected microphone was unavailable; using the system default.');
    }
    this.micStream = stream;
    this.micSource = this.audioContext.createMediaStreamSource(stream);
    this.micSource.connect(this.micGain);
    const track = stream.getAudioTracks()[0];
    track?.addEventListener('ended', () => {
      this.microphoneCaptured = false;
      if (this.stopping || this.state === 'stopped') return;
      this.options.onWarning('The microphone disconnected. Recording continues; choose another input.');
    });
  }

  private releaseMicrophone(): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // Already disconnected.
      }
      this.micSource = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.micStream = null;
    }
  }

  private stopTracks(): void {
    this.releaseMicrophone();
    if (this.cameraStream) {
      for (const track of this.cameraStream.getTracks()) track.stop();
      this.cameraStream = null;
    }
    if (this.cameraVideo) {
      this.cameraVideo.pause();
      this.cameraVideo.srcObject = null;
      this.cameraVideo.remove();
      this.cameraVideo = null;
    }
    this.pointer = null;
    this.clickPulses = [];
    if (this.systemSource) {
      try {
        this.systemSource.disconnect();
      } catch {
        // Already disconnected.
      }
      this.systemSource = null;
    }
    if (this.systemStream) {
      for (const track of this.systemStream.getTracks()) track.stop();
      this.systemStream = null;
    }
    if (this.displayStream) {
      for (const track of this.displayStream.getTracks()) track.stop();
      this.displayStream = null;
    }
    if (this.canvasStream) {
      for (const track of this.canvasStream.getTracks()) track.stop();
      this.canvasStream = null;
    }
    if (this.outputStream) {
      for (const track of this.outputStream.getTracks()) track.stop();
      this.outputStream = null;
    }
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video.remove();
      this.video = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
      this.audioContext = null;
    }
    this.mixDestination = null;
    this.masterGain = null;
    this.micGain = null;
    this.micHighpass = null;
    this.micCompressor = null;
    this.systemGain = null;
    this.analyser = null;
    this.meterData = null;
    this.recorder = null;
  }

  private readLevel(): void {
    if (this.state === 'paused' || !this.analyser || !this.meterData) {
      this.level = 0;
      return;
    }
    this.analyser.getByteTimeDomainData(this.meterData);
    let sum = 0;
    for (let index = 0; index < this.meterData.length; index += 1) {
      const value = (this.meterData[index] - 128) / 128;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / this.meterData.length);
    const next = Math.min(1, rms / 0.28);
    this.level = this.level * 0.65 + next * 0.35;
  }
}
