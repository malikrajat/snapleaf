/**
 * Recording contracts shared by the main process, preload and renderer.
 *
 * Recording is driven from the existing capture overlay: the user selects a
 * region, then uses the same inline action bar to record, stop and download.
 * There is no separate recorder window, session picker or preview page.
 */

/**
 * What the user chooses to download. GIF is an export of a normal video
 * recording, so `RecordingContainer` is the actual encoder container.
 */
export type RecordingFormat = 'mp4' | 'webm' | 'gif';
export const RECORDING_FORMATS: readonly RecordingFormat[] = ['mp4', 'webm', 'gif'];
export const DEFAULT_RECORDING_FORMAT: RecordingFormat = 'mp4';

export type RecordingContainer = 'mp4' | 'webm';
export const RECORDING_CONTAINERS: readonly RecordingContainer[] = ['mp4', 'webm'];

/** GIF records through MP4 first, then converts on download. */
export function recordingContainerFor(format: RecordingFormat): RecordingContainer {
  return format === 'webm' ? 'webm' : 'mp4';
}

export type RecordingOutput = 'video' | 'gif';
export const RECORDING_OUTPUTS: readonly RecordingOutput[] = ['video', 'gif'];

export function recordingOutputFor(format: RecordingFormat): RecordingOutput {
  return format === 'gif' ? 'gif' : 'video';
}

export type RecordingAudioSource = 'none' | 'microphone' | 'system' | 'both';
export const RECORDING_AUDIO_SOURCES: readonly RecordingAudioSource[] = [
  'none',
  'microphone',
  'system',
  'both'
];

export type RecordingQuality = 'source' | '1080p' | '720p';
export const RECORDING_QUALITIES: readonly RecordingQuality[] = ['source', '1080p', '720p'];

export type RecordingFrameRate = 30 | 60;
export const RECORDING_FRAME_RATES: readonly RecordingFrameRate[] = [30, 60];

export type RecordingSystemAudioSupport = 'supported' | 'limited' | 'unsupported';
export type RecordingCameraPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export const RECORDING_CAMERA_POSITIONS: readonly RecordingCameraPosition[] = [
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right'
];

export interface RecordingCaptionCue {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface RecordingInputEvent {
  type: 'move' | 'down' | 'up';
  /** Pointer position in region CSS pixels (may be outside the region). */
  x: number;
  y: number;
}

export interface RecordingRegion {
  displayId: number;
  displayLabel: string;
  scaleFactor: number;
  /** Region origin and size in display CSS pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RecordingSettings {
  format: RecordingFormat;
  quality: RecordingQuality;
  fps: RecordingFrameRate;
  /** Which sources feed the mixed audio track. */
  audioSource: RecordingAudioSource;
  /** Stable Chromium device id from enumerateDevices. */
  micDeviceId: string;
  micDeviceLabel: string;
  /** Empty means the platform's Videos/Snapleaf folder. */
  directory: string;
  /** Draw a webcam bubble in the corner of the recorded video. */
  cameraBubble: boolean;
  cameraPosition: RecordingCameraPosition;
  /** Draw an emphasis ring around the pointer while recording. */
  cursorEmphasis: boolean;
  /** Flash a highlight where the user clicks while recording. */
  clickHighlights: boolean;
  /** Explicit language code used by optional local caption transcription. */
  captionLanguage: string;
  /** Persisted hints; the OS remains the source of truth. */
  micPermissionGranted: boolean;
  screenPermissionGranted: boolean;
}

export const DEFAULT_RECORDING_SETTINGS: RecordingSettings = {
  format: DEFAULT_RECORDING_FORMAT,
  quality: 'source',
  fps: 30,
  // Audio is part of the one-click Record flow, but the permission prompt is
  // still deferred until Record is pressed.
  audioSource: 'microphone',
  micDeviceId: '',
  micDeviceLabel: '',
  directory: '',
  cameraBubble: false,
  cameraPosition: 'bottom-right',
  cursorEmphasis: false,
  clickHighlights: false,
  captionLanguage: 'en',
  micPermissionGranted: false,
  screenPermissionGranted: false
};

export type MediaPermissionState =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown';

export type RecordingPermissionKind = 'microphone' | 'screen' | 'system-audio';

export interface RecordingPermissionReport {
  platform: 'win32' | 'darwin' | 'linux' | 'other';
  microphone: MediaPermissionState;
  screen: MediaPermissionState;
  systemAudio: RecordingSystemAudioSupport;
  microphoneNote: string;
  screenNote: string;
  systemAudioNote: string;
}

export interface RecordingDisplayInfo {
  id: number;
  label: string;
  primary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export type RecordDeviceKind = 'audioinput' | 'audiooutput';

export interface RecordAudioDevice {
  deviceId: string;
  label: string;
  kind: RecordDeviceKind;
  isDefault: boolean;
}

export interface RecordingStartRequest {
  region: RecordingRegion;
  /** The actual MediaRecorder container, never GIF. */
  format: RecordingContainer;
  /** What the ready dock offers first: the video or a converted GIF. */
  output: RecordingOutput;
  fps: RecordingFrameRate;
  audioSource: RecordingAudioSource;
  microphoneId: string;
  microphoneLabel: string;
}

export interface RecordingStarted {
  id: string;
}

export interface RecordingFinishRequest {
  format: RecordingContainer;
  mimeType: string;
  width: number;
  height: number;
  fps: RecordingFrameRate;
  durationMs: number;
  /** An audio track is present in the container. */
  hasAudio: boolean;
  /** At least one real source (mic/system) is feeding that track. */
  audioActive: boolean;
  audioSource: RecordingAudioSource;
}

export interface RecordingResult extends RecordingStarted {
  format: RecordingContainer;
  output: RecordingOutput;
  mimeType: string;
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  fps: RecordingFrameRate;
  durationMs: number;
  hasAudio: boolean;
  audioActive: boolean;
  audioSource: RecordingAudioSource;
  savedPath?: string;
}

/** The finished temp video, handed to the renderer only for GIF conversion. */
export interface RecordingFileData {
  data: ArrayBuffer;
  mimeType: string;
  fileName: string;
}

const MP4_VIDEO = ['avc1.640028', 'avc1.42E01E', 'avc1'];
const WEBM_VIDEO = ['vp9', 'vp8'];
const MP4_AUDIO = 'mp4a.40.2';
const WEBM_AUDIO = 'opus';

/**
 * MIME candidates in preference order. Audio codecs are omitted when the
 * recording has no audio track because some MediaRecorder implementations
 * reject a video-only stream described with an audio codec.
 */
export function recordingMimeCandidates(
  format: RecordingContainer,
  hasAudio: boolean
): string[] {
  if (format === 'mp4') {
    const candidates = MP4_VIDEO.map((video) =>
      hasAudio ? `video/mp4;codecs="${video},${MP4_AUDIO}"` : `video/mp4;codecs="${video}"`
    );
    candidates.push('video/mp4');
    return candidates;
  }
  const candidates = WEBM_VIDEO.map((video) =>
    hasAudio ? `video/webm;codecs=${video},${WEBM_AUDIO}` : `video/webm;codecs=${video}`
  );
  candidates.push('video/webm');
  return candidates;
}

/** Pick the first MIME type the browser can actually record. */
export function pickRecordingMime(
  format: RecordingContainer,
  hasAudio: boolean,
  isSupported: (mimeType: string) => boolean
): string | null {
  return recordingMimeCandidates(format, hasAudio).find((mimeType) => isSupported(mimeType)) ?? null;
}

export function recordingExtension(format: RecordingContainer): 'mp4' | 'webm' {
  return format;
}

export function recordingFormatForMime(mimeType: string): RecordingContainer {
  return mimeType.toLowerCase().startsWith('video/mp4') ? 'mp4' : 'webm';
}

export function recordingBitrate(
  width: number,
  height: number,
  fps: RecordingFrameRate
): number {
  const pixels = Math.max(1, width * height);
  // Screen content compresses far better than camera footage.
  const perFrame = Math.round(pixels * (fps === 60 ? 0.1 : 0.14));
  return Math.min(40_000_000, Math.max(2_500_000, perFrame * fps));
}

/** Output canvas size for the selected quality, never upscaling the source. */
export function fitRecordingOutput(
  region: { width: number; height: number },
  scaleFactor: number,
  quality: RecordingQuality
): { width: number; height: number } {
  const physicalWidth = Math.max(2, Math.round(region.width * scaleFactor));
  const physicalHeight = Math.max(2, Math.round(region.height * scaleFactor));
  const limit =
    quality === '1080p' ? 1920 : quality === '720p' ? 1280 : Number.POSITIVE_INFINITY;
  const longest = Math.max(physicalWidth, physicalHeight);
  const scale = Math.min(1, limit / longest);
  return {
    width: Math.max(2, Math.round((physicalWidth * scale) / 2) * 2),
    height: Math.max(2, Math.round((physicalHeight * scale) / 2) * 2)
  };
}

/** GIF export defaults: silent, ten frames a second, at most one minute/960 px. */
export const GIF_MAX_DURATION_MS = 60_000;
export const GIF_FPS = 10;
export const GIF_MAX_WIDTH = 960;
/** Refuse absurd conversions before they exhaust renderer/main memory. */
export const GIF_MAX_BYTES = 256 * 1024 * 1024;
export const GIF_MAX_SOURCE_BYTES = 512 * 1024 * 1024;

/** Even-sized output that keeps the recording's aspect ratio, never upscaled. */
export function fitGifOutput(
  width: number,
  height: number,
  maxWidth = GIF_MAX_WIDTH
): { width: number; height: number; scale: number } {
  const sourceWidth = Math.max(1, Math.round(width));
  const sourceHeight = Math.max(1, Math.round(height));
  const scale = Math.min(1, maxWidth / sourceWidth);
  return {
    width: Math.max(2, Math.round((sourceWidth * scale) / 2) * 2),
    height: Math.max(2, Math.round((sourceHeight * scale) / 2) * 2),
    scale
  };
}

/** Number of 10 fps samples for a recording, capped at one minute. */
export function gifFrameCount(durationMs: number, fps = GIF_FPS): number {
  const bounded = Math.min(GIF_MAX_DURATION_MS, Math.max(0, durationMs));
  return Math.max(1, Math.min(Math.ceil((bounded / 1000) * fps), fps * 60));
}

export function formatRecordingDuration(durationMs: number): string {
  const total = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asString(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' && value.length <= max ? value : fallback;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Merge unknown persisted JSON into a complete, validated recording block. */
export function normalizeRecordingSettings(input: unknown): RecordingSettings {
  const raw = isRecord(input) ? input : {};
  const defaults = DEFAULT_RECORDING_SETTINGS;
  return {
    format: asEnum(raw.format, RECORDING_FORMATS, defaults.format),
    quality: asEnum(raw.quality, RECORDING_QUALITIES, defaults.quality),
    fps: raw.fps === 60 ? 60 : 30,
    audioSource: asEnum(raw.audioSource, RECORDING_AUDIO_SOURCES, defaults.audioSource),
    micDeviceId: asString(raw.micDeviceId, defaults.micDeviceId, 512),
    micDeviceLabel: asString(raw.micDeviceLabel, defaults.micDeviceLabel, 200),
    directory: asString(raw.directory, defaults.directory, 1024),
    cameraBubble: asBoolean(raw.cameraBubble, defaults.cameraBubble),
    cameraPosition: asEnum(
      raw.cameraPosition,
      RECORDING_CAMERA_POSITIONS,
      defaults.cameraPosition
    ),
    cursorEmphasis: asBoolean(raw.cursorEmphasis, defaults.cursorEmphasis),
    clickHighlights: asBoolean(raw.clickHighlights, defaults.clickHighlights),
    captionLanguage: asString(raw.captionLanguage, defaults.captionLanguage, 24) || defaults.captionLanguage,
    micPermissionGranted: asBoolean(raw.micPermissionGranted, defaults.micPermissionGranted),
    screenPermissionGranted: asBoolean(raw.screenPermissionGranted, defaults.screenPermissionGranted)
  };
}

export function isValidRecordingRegion(region: {
  width: number;
  height: number;
}): boolean {
  return (
    Number.isFinite(region.width) &&
    Number.isFinite(region.height) &&
    region.width >= 32 &&
    region.height >= 32 &&
    region.width <= 100000 &&
    region.height <= 100000
  );
}

/** Friendly name for Chromium's generic default/communications entries. */
export function audioDeviceLabel(label: string, fallback: string): string {
  const trimmed = label.trim();
  if (!trimmed) return fallback;
  if (/^default$/i.test(trimmed)) return `System default — ${fallback}`;
  if (/^communications$/i.test(trimmed)) return `Communications — ${fallback}`;
  return trimmed;
}

/** Parse an SRT subtitle file into timed caption cues. */
export function parseSrtCaptions(input: string): RecordingCaptionCue[] {
  const blocks = input.replace(/\r/g, '').trim().split(/\n{2,}/);
  const cues: RecordingCaptionCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length < 2) continue;
    const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
    if (timeLineIndex < 0) continue;
    const match = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/.exec(
      lines[timeLineIndex]
    );
    if (!match) continue;
    const toMs = (h: string, m: string, s: string, ms: string) =>
      ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
    const startMs = toMs(match[1], match[2], match[3], match[4]);
    const endMs = toMs(match[5], match[6], match[7], match[8]);
    const text = lines
      .slice(timeLineIndex + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!text || endMs <= startMs) continue;
    cues.push({ id: `cue_${cues.length + 1}`, startMs, endMs, text });
  }
  return cues;
}

/** Render caption cues as SRT text for export/share. */
export function formatSrtCaptions(cues: readonly RecordingCaptionCue[]): string {
  const stamp = (ms: number) => {
    const value = Math.max(0, Math.round(ms));
    const hours = Math.floor(value / 3_600_000);
    const minutes = Math.floor((value % 3_600_000) / 60_000);
    const seconds = Math.floor((value % 60_000) / 1000);
    const millis = value % 1000;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
  };
  return cues
    .slice()
    .sort((a, b) => a.startMs - b.startMs)
    .map((cue, index) => `${index + 1}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${cue.text}\n`)
    .join('\n');
}
