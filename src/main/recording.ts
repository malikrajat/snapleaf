import {
  BrowserWindow,
  desktopCapturer,
  dialog,
  screen,
  session,
  shell,
  systemPreferences,
  webContents as electronWebContents
} from 'electron';
import { once } from 'node:events';
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
  type WriteStream
} from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type {
  MediaPermissionState,
  RecordingContainer,
  RecordingFileData,
  RecordingFinishRequest,
  RecordingInputEvent,
  RecordingOutput,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingRegion,
  RecordingResult,
  RecordingStartRequest,
  RecordingStarted,
  RecordingSystemAudioSupport
} from '../shared/recording';
import {
  GIF_MAX_SOURCE_BYTES,
  isValidRecordingRegion,
  recordingExtension,
  recordingFormatForMime
} from '../shared/recording';
import { IPC } from '../shared/types';
import { formatFilename } from '../shared/format';
import type { SettingsStore } from './settings-store';
import type { Library } from './library';
import { appPaths } from './paths';
import { log } from './logger';
import { isDisplayCaptureAllowed } from './media-access';
import { allowMediaPermissionCheck, allowMediaPermissionRequest } from './media-policy';
import { rememberRevealPath } from './path-access';
import { acquireGlobalInput, onGlobalMouse } from './global-input';

type Platform = 'win32' | 'darwin' | 'linux' | 'other';
/** Hard ceiling for one recording's temp file (about 2.5 hours at 60 fps). */
const MAX_RECORDING_BYTES = 8 * 1024 * 1024 * 1024;

interface RecordingServiceDeps {
  settings: SettingsStore;
  library: Library;
}

interface ActiveRecording {
  id: string;
  ownerWebContentsId: number;
  region: RecordingRegion;
  filePath: string;
  fileName: string;
  stream: WriteStream;
  bytes: number;
  phase: 'starting' | 'recording' | 'finished';
  mimeType: string;
  width: number;
  height: number;
  fps: 30 | 60;
  audioSource: RecordingStartRequest['audioSource'];
  output: RecordingOutput;
  durationMs: number;
  hasAudio: boolean;
  audioActive: boolean;
  format: RecordingContainer;
  savedPath?: string;
  finishing: boolean;
}

function platformName(): Platform {
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'linux') return 'linux';
  return 'other';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readPermission(type: 'microphone' | 'screen'): MediaPermissionState {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return 'unknown';
  try {
    return systemPreferences.getMediaAccessStatus(type);
  } catch (error) {
    log.warn('Could not read media access status', { type, error: String(error) });
    return 'unknown';
  }
}

let linuxMonitorCache: { at: number; available: boolean } | null = null;

/**
 * PipeWire exposes monitor sources through the PulseAudio compatibility layer
 * (`pactl`) or `wpctl`. Detecting one lets the Settings UI and permission report
 * say system audio is actually available instead of a permanent "limited".
 */
function linuxMonitorSourceAvailable(): boolean {
  if (linuxMonitorCache && Date.now() - linuxMonitorCache.at < 30_000) {
    return linuxMonitorCache.available;
  }
  let available = false;
  const probes: Array<[string, string[]]> = [
    ['pactl', ['list', 'short', 'sources']],
    ['wpctl', ['status']]
  ];
  for (const [command, args] of probes) {
    try {
      const result = spawnSync(command, args, {
        encoding: 'utf8',
        timeout: 900,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      if (result.status === 0 && /monitor|\.monitor|Monitor of/i.test(result.stdout ?? '')) {
        available = true;
        break;
      }
    } catch {
      // Try the next available tool.
    }
  }
  linuxMonitorCache = { at: Date.now(), available };
  return available;
}

function systemAudioSupport(): RecordingSystemAudioSupport {
  if (process.platform === 'win32') return 'supported';
  if (process.platform === 'darwin') {
    const [majorRaw, minorRaw] = process.getSystemVersion().split('.');
    const major = Number(majorRaw ?? '0');
    const minor = Number(minorRaw ?? '0');
    return major > 14 || (major === 14 && minor >= 2) ? 'supported' : 'limited';
  }
  if (process.platform === 'linux') return linuxMonitorSourceAvailable() ? 'supported' : 'limited';
  return 'unsupported';
}

function permissionGuidance(): Pick<
  RecordingPermissionReport,
  'microphoneNote' | 'screenNote' | 'systemAudioNote'
> {
  const platform = platformName();
  if (platform === 'win32') {
    return {
      microphoneNote:
        'Windows asks the first time Snapleaf uses your microphone. If it was blocked, re-enable it in Settings › Privacy & security › Microphone.',
      screenNote:
        'Windows does not require a per-app screen recording permission. Snapleaf records only the selected area.',
      systemAudioNote:
        'Windows system audio is captured through WASAPI loopback and may include every sound playing on the default output device.'
    };
  }
  if (platform === 'darwin') {
    return {
      microphoneNote:
        'macOS asks the first time Snapleaf uses your microphone. If it was denied, enable Snapleaf in System Settings › Privacy & Security › Microphone.',
      screenNote:
        'macOS requires Screen Recording permission. Enable Snapleaf in System Settings › Privacy & Security › Screen Recording, then relaunch if macOS asks.',
      systemAudioNote:
        'System audio uses ScreenCaptureKit loopback on macOS 14.2+. Conference speakers should be selected as the microphone input to avoid echo.'
    };
  }
  if (platform === 'linux') {
    return {
      microphoneNote:
        'Linux audio access is managed by PulseAudio or PipeWire. If capture fails, check that Snapleaf can access the input in your sound settings.',
      screenNote:
        'On Wayland, screen capture goes through the XDG desktop portal and PipeWire. Your desktop may show a source picker the first time.',
      systemAudioNote:
        'Linux system audio needs an exposed monitor source (PulseAudio/PipeWire). Pick a “Monitor of …” input if your desktop provides one.'
    };
  }
  return {
    microphoneNote: 'Microphone access is controlled by your operating system.',
    screenNote: 'Screen capture behaviour depends on your platform.',
    systemAudioNote: 'System audio capture is not supported on this platform.'
  };
}

function settingsUrl(kind: RecordingPermissionKind): string | null {
  const platform = platformName();
  if (platform === 'win32') {
    if (kind === 'microphone') return 'ms-settings:privacy-microphone';
    if (kind === 'system-audio') return 'ms-settings:sound';
    return 'ms-settings:privacy';
  }
  if (platform === 'darwin') {
    if (kind === 'microphone') {
      return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
    }
    if (kind === 'system-audio') {
      return 'x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture';
    }
    return 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
  }
  return null;
}

/**
 * Owns only the recording session and temp file. There are no recorder windows:
 * the renderer running inside the existing capture overlay starts the display
 * stream, encodes it, and displays the record/stop/download controls.
 */
export class RecordingService {
  private session: ActiveRecording | null = null;
  /** Overlay windows that may probe the microphone before a recording starts. */
  private mediaPermissionIds = new Set<number>();
  private releaseInput: (() => void) | null = null;
  private stopMouseInput: (() => void) | null = null;

  constructor(private readonly deps: RecordingServiceDeps) {
    this.installPermissionHandlers();
  }

  isActive(): boolean {
    return this.session !== null;
  }

  isRecording(): boolean {
    return this.session?.phase === 'recording' || this.session?.phase === 'starting';
  }

  /** Temp files the software collector must never delete while this session lives. */
  protectedPaths(): ReadonlySet<string> {
    const protectedPaths = new Set<string>();
    if (!this.session) return protectedPaths;
    protectedPaths.add(this.session.filePath);
    if (this.session.savedPath) protectedPaths.add(this.session.savedPath);
    return protectedPaths;
  }

  /** Drop remember-audio grants for overlay windows that have closed. */
  pruneMediaPermissions(validIds: ReadonlySet<number>): void {
    for (const id of [...this.mediaPermissionIds]) {
      if (!validIds.has(id)) this.mediaPermissionIds.delete(id);
    }
  }

  permissions(): RecordingPermissionReport {
    const settings = this.deps.settings.get();
    const osMicrophone = readPermission('microphone');
    // Windows/Electron can leave the OS status as not-determined even after a
    // successful probe; fall back to the remembered grant in that case.
    const microphone =
      (osMicrophone === 'unknown' || osMicrophone === 'not-determined') &&
      settings.recording.micPermissionGranted
        ? 'granted'
        : osMicrophone;
    return {
      platform: platformName(),
      microphone,
      screen: readPermission('screen'),
      systemAudio: systemAudioSupport(),
      ...permissionGuidance()
    };
  }

  async requestMicrophoneAccess(senderId?: number): Promise<MediaPermissionState> {
    // The in-overlay audio menu probes getUserMedia before a session exists so
    // device labels can be listed. Allow audio media for the requesting window
    // only; screen capture still needs an active recording owner.
    if (senderId !== undefined) this.mediaPermissionIds.add(senderId);
    if (process.platform !== 'darwin') return readPermission('microphone');
    const current = readPermission('microphone');
    if (current === 'granted' || current === 'restricted') return current;
    if (current === 'denied') return current;
    try {
      await systemPreferences.askForMediaAccess('microphone');
    } catch (error) {
      log.warn('Microphone permission prompt failed', { error: String(error) });
    }
    return readPermission('microphone');
  }

  markPermission(kind: 'microphone' | 'screen', granted: boolean): void {
    if (kind !== 'microphone' && kind !== 'screen') throw new Error('Unknown permission');
    const current = this.deps.settings.get();
    const key = kind === 'microphone' ? 'micPermissionGranted' : 'screenPermissionGranted';
    if (current.recording[key] === granted) return;
    this.deps.settings.update({
      ...current,
      recording: { ...current.recording, [key]: granted }
    });
  }

  async openPrivacySettings(kind: RecordingPermissionKind): Promise<boolean> {
    const url = settingsUrl(kind);
    if (!url) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch (error) {
      log.warn('Could not open OS privacy settings', { kind, error: String(error) });
      return false;
    }
  }

  async begin(senderId: number, request: RecordingStartRequest): Promise<RecordingStarted> {
    if (this.session) throw new Error('A recording is already active');
    if (!request || typeof request !== 'object') throw new Error('Invalid recording request');
    if (request.format !== 'mp4' && request.format !== 'webm') {
      throw new Error('Invalid recording format');
    }
    if (request.output !== 'video' && request.output !== 'gif') {
      throw new Error('Invalid recording output');
    }
    if (request.fps !== 30 && request.fps !== 60) throw new Error('Invalid frame rate');
    if (!['none', 'microphone', 'system', 'both'].includes(request.audioSource)) {
      throw new Error('Invalid audio source');
    }
    if (!request.region || typeof request.region !== 'object') {
      throw new Error('Invalid recording region');
    }
    if (
      !Number.isFinite(request.region.displayId) ||
      !Number.isFinite(request.region.x) ||
      !Number.isFinite(request.region.y) ||
      !Number.isFinite(request.region.width) ||
      !Number.isFinite(request.region.height)
    ) {
      throw new Error('Invalid recording region');
    }
    const microphoneId = typeof request.microphoneId === 'string' ? request.microphoneId.slice(0, 256) : '';
    const microphoneLabel = typeof request.microphoneLabel === 'string' ? request.microphoneLabel.slice(0, 160) : '';

    const display = screen.getAllDisplays().find((item) => item.id === request.region.displayId);
    if (!display) throw new Error('The selected display is no longer available');
    const width = Math.min(
      display.bounds.width,
      Math.max(32, Math.round(Number(request.region.width) || 0))
    );
    const height = Math.min(
      display.bounds.height,
      Math.max(32, Math.round(Number(request.region.height) || 0))
    );
    if (!isValidRecordingRegion({ width, height })) throw new Error('Choose a larger recording area');
    const region: RecordingRegion = {
      displayId: display.id,
      displayLabel: display.label || request.region.displayLabel || 'Display',
      scaleFactor: display.scaleFactor,
      x: clamp(Math.round(Number(request.region.x) || 0), 0, Math.max(0, display.bounds.width - width)),
      y: clamp(Math.round(Number(request.region.y) || 0), 0, Math.max(0, display.bounds.height - height)),
      width,
      height
    };

    const id = `rec_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const tempPath = join(appPaths().recordings, `${id}.part`);
    mkdirSync(appPaths().recordings, { recursive: true });
    const stream = createWriteStream(tempPath, { flags: 'wx' });
    stream.on('error', (error) => {
      log.error('Recording file write failed', { error: String(error) });
    });
    this.session = {
      id,
      ownerWebContentsId: senderId,
      region,
      filePath: tempPath,
      fileName: `${id}.${request.format}`,
      stream,
      bytes: 0,
      phase: 'starting',
      mimeType: '',
      width: 0,
      height: 0,
      fps: request.fps,
      audioSource: request.audioSource,
      output: request.output,
      durationMs: 0,
      hasAudio: false,
      audioActive: false,
      format: request.format,
      finishing: false
    };

    // Remember the last physical microphone and, when the user asked Snapleaf
    // to keep selections, the region this recording used. Format/quality/audio
    // source remain the Capture settings defaults.
    const current = this.deps.settings.get();
    const keepsSelection = current.capture.keepSelection;
    const lastRegion = keepsSelection
      ? {
          displayId: region.displayId,
          x: region.x,
          y: region.y,
          width: region.width,
          height: region.height
        }
      : current.capture.lastRegion;
    if (
      current.recording.micDeviceId !== microphoneId ||
      current.recording.micDeviceLabel !== microphoneLabel ||
      (keepsSelection &&
        (current.capture.lastRegion?.displayId !== region.displayId ||
          current.capture.lastRegion?.x !== region.x ||
          current.capture.lastRegion?.y !== region.y ||
          current.capture.lastRegion?.width !== region.width ||
          current.capture.lastRegion?.height !== region.height))
    ) {
      this.deps.settings.update({
        ...current,
        capture: { ...current.capture, lastRegion },
        recording: {
          ...current.recording,
          micDeviceId: microphoneId,
          micDeviceLabel: microphoneLabel
        }
      });
    }

    log.info('Recording started from capture overlay', {
      id,
      region,
      format: request.format,
      output: request.output,
      audio: request.audioSource
    });
    // Cursor emphasis and click highlights need global pointer events even when
    // the overlay is click-through over the app being recorded.
    if (current.recording.cursorEmphasis || current.recording.clickHighlights) {
      this.startPointerInput(senderId, display, region, current.recording.clickHighlights);
    }
    return { id };
  }

  private startPointerInput(
    senderId: number,
    display: Electron.Display,
    region: RecordingRegion,
    includeClicks: boolean
  ): void {
    this.stopPointerInput();
    const acquired = acquireGlobalInput();
    if (!acquired.ok) {
      log.warn('Recording pointer effects could not start the global input hook');
      return;
    }
    this.releaseInput = acquired.release;
    let lastMoveAt = 0;
    this.stopMouseInput = onGlobalMouse((_event, kind) => {
      const current = this.session;
      if (!current || current.ownerWebContentsId !== senderId) return;
      if (kind !== 'move' && !includeClicks) return;
      if (kind === 'move') {
        const now = performance.now();
        if (now - lastMoveAt < 16) return;
        lastMoveAt = now;
      }
      const point = screen.getCursorScreenPoint();
      const payload: RecordingInputEvent = {
        type: kind,
        x: point.x - (display.bounds.x + region.x),
        y: point.y - (display.bounds.y + region.y)
      };
      const contents = electronWebContents.fromId(senderId);
      if (contents && !contents.isDestroyed()) contents.send(IPC.recordingInput, payload);
    });
  }

  private stopPointerInput(): void {
    this.stopMouseInput?.();
    this.stopMouseInput = null;
    this.releaseInput?.();
    this.releaseInput = null;
  }

  async appendChunk(senderId: number, chunk: unknown): Promise<void> {
    const record = this.session;
    if (!record || record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (record.phase === 'finished') throw new Error('Recording is not accepting data');
    let buffer: Buffer | null = null;
    if (chunk instanceof ArrayBuffer) buffer = Buffer.from(chunk);
    else if (ArrayBuffer.isView(chunk)) {
      buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    if (!buffer || buffer.byteLength === 0) return;
    if (buffer.byteLength > 64 * 1024 * 1024) throw new Error('Recording chunk is too large');
    if (record.bytes + buffer.byteLength > MAX_RECORDING_BYTES) {
      throw new Error('The recording is too large. Stop it and start a new one.');
    }
    await new Promise<void>((resolve, reject) => {
      record.stream.write(buffer!, (error) => (error ? reject(error) : resolve()));
    });
    record.bytes += buffer.byteLength;
    if (record.phase === 'starting') record.phase = 'recording';
  }

  async finish(senderId: number, request: RecordingFinishRequest): Promise<RecordingResult> {
    const record = this.session;
    if (!record || record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (record.phase === 'finished') return this.toResult(record);
    if (record.finishing) throw new Error('The recording is already being finished');
    if (request.format !== 'mp4' && request.format !== 'webm') {
      throw new Error('Invalid recording format');
    }
    if (!/^video\/(mp4|webm)(;|$)/i.test(request.mimeType)) {
      throw new Error('Invalid recording codec');
    }
    if (recordingFormatForMime(request.mimeType) !== request.format) {
      throw new Error('Recording format does not match the codec');
    }
    record.finishing = true;
    await this.endStream(record);

    let bytes = 0;
    try {
      const info = statSync(record.filePath);
      if (!info.isFile() || info.size <= 0) {
        record.finishing = false;
        throw new Error('The recording did not contain any video data.');
      }
      bytes = info.size;
    } catch (error) {
      record.finishing = false;
      if (error instanceof Error && error.message.includes('did not contain')) throw error;
      throw new Error('The recording file is missing or empty.');
    }
    const format = recordingFormatForMime(request.mimeType);
    const finalName = `${record.id}.${recordingExtension(format)}`;
    const finalPath = join(appPaths().recordings, finalName);
    try {
      if (record.filePath !== finalPath) renameSync(record.filePath, finalPath);
      record.filePath = finalPath;
      record.fileName = finalName;
    } catch (error) {
      log.warn('Could not rename the temporary recording', { error: String(error) });
    }

    record.phase = 'finished';
    record.format = format;
    record.mimeType = request.mimeType;
    const requestedWidth = Number(request.width);
    const requestedHeight = Number(request.height);
    const requestedDuration = Number(request.durationMs);
    record.width = Number.isFinite(requestedWidth)
      ? clamp(Math.round(requestedWidth), 2, 100_000)
      : record.region.width;
    record.height = Number.isFinite(requestedHeight)
      ? clamp(Math.round(requestedHeight), 2, 100_000)
      : record.region.height;
    record.durationMs = Number.isFinite(requestedDuration)
      ? clamp(Math.round(requestedDuration), 0, 24 * 60 * 60 * 1000)
      : 0;
    record.fps = request.fps === 60 ? 60 : 30;
    record.hasAudio = Boolean(request.hasAudio);
    record.audioActive = Boolean(request.audioActive);
    record.bytes = bytes;
    record.finishing = false;

    const current = this.deps.settings.get();
    if (!current.recording.screenPermissionGranted) {
      this.deps.settings.update({
        ...current,
        recording: { ...current.recording, screenPermissionGranted: true }
      });
    }
    try {
      this.deps.library.addRecording({
        id: record.id,
        filename: record.fileName,
        width: record.width,
        height: record.height,
        fps: record.fps,
        durationMs: record.durationMs,
        bytes: record.bytes,
        hasAudio: record.hasAudio,
        audioActive: record.audioActive,
        audioSource: record.audioSource
      });
    } catch (error) {
      log.warn('Recording finished but could not be added to the library', {
        id: record.id,
        error: String(error)
      });
    }
    this.stopPointerInput();
    log.info('Recording finished', {
      id: record.id,
      bytes,
      width: record.width,
      height: record.height,
      durationMs: record.durationMs,
      format: record.format,
      audio: record.hasAudio
    });
    return this.toResult(record);
  }

  /** Read the finished video for the renderer-side GIF converter. */
  async read(senderId: number): Promise<RecordingFileData> {
    const record = this.session;
    if (!record || record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (record.phase !== 'finished') throw new Error('There is no finished recording to convert');
    const size = statSync(record.filePath).size;
    if (size <= 0) throw new Error('The recording file is empty');
    if (size > GIF_MAX_SOURCE_BYTES) {
      throw new Error(
        `This recording is too large for GIF conversion (${Math.round(size / 1024 / 1024)} MB). Download the video instead.`
      );
    }
    const content = await readFile(record.filePath);
    return {
      data: content.buffer.slice(
        content.byteOffset,
        content.byteOffset + content.byteLength
      ) as ArrayBuffer,
      mimeType: record.mimeType,
      fileName: record.fileName
    };
  }

  private saveCandidate(extension: 'mp4' | 'webm' | 'gif'): string {
    const settings = this.deps.settings.get();
    const directory = settings.recording.directory || appPaths().defaultRecordingDir;
    mkdirSync(directory, { recursive: true });
    const base = formatFilename(settings.save.filenamePattern);
    let candidate = join(directory, `${base}.${extension}`);
    let counter = 2;
    while (existsSync(candidate) && counter < 10000) {
      candidate = join(directory, `${base} (${counter}).${extension}`);
      counter += 1;
    }
    return candidate;
  }

  async save(senderId: number): Promise<{ canceled: boolean; path?: string }> {
    const record = this.session;
    if (!record || record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (record.phase !== 'finished') throw new Error('There is no finished recording to save');
    const ext = recordingExtension(record.format);
    const candidate = this.saveCandidate(ext);
    const contents = electronWebContents.fromId(record.ownerWebContentsId);
    const owner = contents ? BrowserWindow.fromWebContents(contents) : null;
    const options = {
      title: record.output === 'gif' ? 'Save original video' : 'Save recording',
      defaultPath: candidate,
      filters:
        record.format === 'mp4'
          ? [{ name: 'MP4 video', extensions: ['mp4'] }]
          : [{ name: 'WebM video', extensions: ['webm'] }]
    };
    const result = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    copyFileSync(record.filePath, result.filePath);
    rememberRevealPath(result.filePath);
    record.savedPath = result.filePath;
    this.deps.library.updateRecordingSavedPath(record.id, result.filePath);
    log.info('Recording saved', { path: result.filePath, bytes: record.bytes });
    return { canceled: false, path: result.filePath };
  }

  /** Save GIF bytes generated in the renderer from this session's video. */
  async saveGif(senderId: number, payload: unknown): Promise<{ canceled: boolean; path?: string }> {
    const record = this.session;
    if (!record || record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (record.phase !== 'finished') throw new Error('There is no finished recording to export');
    let bytes: Buffer | null = null;
    if (payload instanceof ArrayBuffer) bytes = Buffer.from(payload);
    else if (ArrayBuffer.isView(payload)) {
      bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    }
    if (!bytes || bytes.byteLength < 6) throw new Error('The GIF export is empty');
    if (bytes.byteLength > GIF_MAX_SOURCE_BYTES) throw new Error('The GIF export is too large to save');
    if (bytes.subarray(0, 6).toString('ascii') !== 'GIF89a' && bytes.subarray(0, 6).toString('ascii') !== 'GIF87a') {
      throw new Error('The GIF export is not a valid GIF file');
    }
    const candidate = this.saveCandidate('gif');
    const contents = electronWebContents.fromId(record.ownerWebContentsId);
    const owner = contents ? BrowserWindow.fromWebContents(contents) : null;
    const options = {
      title: 'Save animated GIF',
      defaultPath: candidate,
      filters: [{ name: 'Animated GIF', extensions: ['gif'] }]
    };
    const result = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    let filePath = result.filePath;
    if (!filePath.toLowerCase().endsWith('.gif')) {
      filePath = `${filePath}.gif`;
      // The save dialog checked the extension-less name, not the .gif we are
      // about to write. Do not silently replace an existing file.
      let counter = 2;
      while (existsSync(filePath) && counter < 10000) {
        filePath = `${result.filePath} (${counter}).gif`;
        counter += 1;
      }
    }
    await writeFile(filePath, bytes);
    rememberRevealPath(filePath);
    record.savedPath = filePath;
    this.deps.library.updateRecordingSavedPath(record.id, filePath);
    log.info('GIF saved', { path: filePath, bytes: bytes.byteLength });
    return { canceled: false, path: filePath };
  }

  async discard(senderId?: number): Promise<void> {
    const record = this.session;
    if (senderId !== undefined && record && record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (!record) return;
    this.stopPointerInput();
    await this.endStream(record);
    if (record.phase === 'finished') {
      // deleteRecording removes the library record and its file.
      try {
        this.deps.library.deleteRecording(record.id);
      } catch (error) {
        log.warn('Could not remove recording from library', { error: String(error) });
      }
    }
    if (existsSync(record.filePath)) {
      try {
        unlinkSync(record.filePath);
      } catch (error) {
        log.warn('Could not remove temporary recording', { error: String(error) });
      }
    }
    this.session = null;
    log.info('Recording discarded');
  }

  /**
   * Tear down the active overlay session without deleting a finished recording.
   * Finished recordings remain in the first-class Gallery library.
   */
  async detach(senderId?: number): Promise<void> {
    const record = this.session;
    if (senderId !== undefined && record && record.ownerWebContentsId !== senderId) {
      throw new Error('Recording window mismatch');
    }
    if (!record) return;
    this.stopPointerInput();
    await this.endStream(record);
    if (record.phase !== 'finished') {
      if (existsSync(record.filePath)) {
        try {
          unlinkSync(record.filePath);
        } catch {
          // Best effort for an in-progress teardown.
        }
      }
    }
    this.session = null;
  }

  dispose(): void {
    const record = this.session;
    this.mediaPermissionIds.clear();
    this.stopPointerInput();
    if (!record) return;
    try {
      record.stream.end();
      if (record.phase !== 'finished' && existsSync(record.filePath)) {
        unlinkSync(record.filePath);
      }
    } catch {
      // Best effort during quit.
    }
    this.session = null;
  }

  private async endStream(record: ActiveRecording): Promise<void> {
    if (!record.stream.writableEnded && !record.stream.destroyed) {
      record.stream.end();
      try {
        await once(record.stream, 'finish');
      } catch (error) {
        log.warn('Recording stream did not finish cleanly', { error: String(error) });
      }
    }
  }

  private toResult(record: ActiveRecording): RecordingResult {
    return {
      id: record.id,
      format: record.format,
      output: record.output,
      mimeType: record.mimeType,
      fileName: record.fileName,
      bytes: record.bytes,
      width: record.width,
      height: record.height,
      fps: record.fps,
      durationMs: record.durationMs,
      hasAudio: record.hasAudio,
      audioActive: record.audioActive,
      audioSource: record.audioSource,
      savedPath: record.savedPath
    };
  }

  private installPermissionHandlers(): void {
    const ses = session.defaultSession;
    const allowedAudio = (contentsId: number | null | undefined) =>
      Boolean(
        contentsId &&
          (contentsId === this.session?.ownerWebContentsId ||
            this.mediaPermissionIds.has(contentsId))
      );
    const allowedCapture = (contentsId: number | null | undefined) =>
      Boolean(
        (this.session && contentsId === this.session.ownerWebContentsId) ||
          isDisplayCaptureAllowed(contentsId)
      );
    // Camera video is requested while the session is starting (prepare), and the
    // same owner may still be recording. A finished session must not keep video
    // permission.
    const isRecordingOwner = (contentsId: number | null | undefined) =>
      Boolean(
        contentsId &&
          this.session &&
          contentsId === this.session.ownerWebContentsId &&
          (this.session.phase === 'starting' || this.session.phase === 'recording')
      );
    const mediaContext = (contentsId: number | null | undefined) => ({
      displayCaptureAllowed: isDisplayCaptureAllowed(contentsId),
      audioAllowed: allowedAudio(contentsId),
      recordingOwner: isRecordingOwner(contentsId)
    });

    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (permission === 'display-capture') return callback(allowedCapture(contents?.id));
      if (permission === 'media') {
        const mediaTypes = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
        return callback(allowMediaPermissionRequest(mediaTypes, mediaContext(contents?.id)));
      }
      callback(false);
    });
    ses.setPermissionCheckHandler((contents, permission, _origin, details) => {
      if (permission === 'display-capture') return allowedCapture(contents?.id);
      if (permission === 'media') {
        return allowMediaPermissionCheck(details.mediaType, mediaContext(contents?.id));
      }
      return false;
    });
    ses.setDisplayMediaRequestHandler(
      (request, callback) => {
        void this.handleDisplayMediaRequest(request)
          .then((streams) => callback(streams))
          .catch((error) => {
            log.warn('Display media request failed', { error: String(error) });
            callback(null);
          });
      },
      { useSystemPicker: false }
    );
  }

  private async handleDisplayMediaRequest(
    request: Electron.DisplayMediaRequestHandlerHandlerRequest
  ): Promise<Electron.Streams | null> {
    const record = this.session;
    if (!record) return null;
    const frameMatches =
      request.frame &&
      request.frame.frameTreeNodeId ===
        electronWebContents.fromId(record.ownerWebContentsId)?.mainFrame.frameTreeNodeId;
    if (!frameMatches) return null;
    const display =
      screen.getAllDisplays().find((item) => item.id === record.region.displayId) ??
      screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false
    });
    const source =
      sources.find((item) => item.display_id === String(display.id)) ??
      sources.find((item) => item.name === display.label) ??
      sources[0];
    if (!source) return null;
    const loopback = request.audioRequested && systemAudioSupport() !== 'unsupported';
    return {
      video: source,
      ...(loopback ? { audio: 'loopback' as const } : {})
    };
  }
}
