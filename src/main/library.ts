import { nativeImage } from 'electron';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  BulkDeleteResult,
  BulkExportResult,
  CaptureRecord,
  CaptureSource,
  GalleryData,
  RecordingRecord,
  StorageCleanupResult
} from '../shared/types';
import type { RecordingAudioSource } from '../shared/recording';
import { parseDataUrl } from './data-url';
import { appPaths } from './paths';
import { log } from './logger';

interface LibraryFile {
  version: number;
  captures: CaptureRecord[];
  recordings: RecordingRecord[];
}

const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
const MAX_RECORDING_LIBRARY_BYTES = 4 * 1024 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const RECORDING_EXTENSIONS = ['.mp4', '.webm'];
const CAPTURE_SOURCES: readonly CaptureSource[] = [
  'region',
  'fullscreen',
  'file',
  'clipboard',
  'annotation',
  'window'
];
const RECORDING_AUDIO_SOURCES: readonly RecordingAudioSource[] = [
  'none',
  'microphone',
  'system',
  'both'
];
const ID_PATTERN = /^[A-Za-z0-9_-]{4,80}$/;

function randomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

function canonicalPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return resolve(value);
  }
}

function isInside(parent: string, child: string): boolean {
  const root = canonicalPath(parent);
  const target = canonicalPath(child);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100_000
    ? Math.round(value)
    : null;
}

/**
 * Rebuilds a trustworthy record from disk. Anything with a path outside the
 * captures directory, a traversing file name or malformed metadata is dropped,
 * so a tampered library.json cannot point the editor or delete handler at an
 * arbitrary file.
 */
function sanitizeRecord(value: unknown): CaptureRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? raw.id : null;
  const filename = typeof raw.filename === 'string' ? raw.filename : '';
  if (!id || !filename || filename !== basename(filename)) return null;
  if (!SUPPORTED_EXTENSIONS.includes(extname(filename).toLowerCase())) return null;
  if (!filename.startsWith(`${id}.`)) return null;
  const folder = appPaths().captures;
  const path = join(folder, filename);
  if (!existsSync(path) || !statSync(path).isFile() || !isInside(folder, path)) return null;
  const width = positiveInt(raw.width);
  const height = positiveInt(raw.height);
  if (!width || !height) return null;
  const bytes =
    typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) && raw.bytes > 0
      ? Math.round(raw.bytes)
      : statSync(path).size;
  const createdAt =
    typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
      ? raw.createdAt
      : new Date().toISOString();
  const source = CAPTURE_SOURCES.includes(raw.source as CaptureSource)
    ? (raw.source as CaptureSource)
    : 'file';
  const displayLabel =
    typeof raw.displayLabel === 'string' ? raw.displayLabel.slice(0, 120) : undefined;
  return {
    id,
    filename,
    path,
    url: `snapleaf://capture/${encodeURIComponent(filename)}`,
    width,
    height,
    bytes,
    createdAt,
    source,
    ...(displayLabel ? { displayLabel } : {})
  };
}

function sanitizeRecording(value: unknown): RecordingRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? raw.id : null;
  const filename = typeof raw.filename === 'string' ? raw.filename : '';
  if (!id || !filename || filename !== basename(filename)) return null;
  const ext = extname(filename).toLowerCase();
  if (!RECORDING_EXTENSIONS.includes(ext)) return null;
  if (!filename.startsWith(`${id}.`)) return null;
  const folder = appPaths().recordings;
  const path = join(folder, filename);
  if (!existsSync(path) || !statSync(path).isFile() || !isInside(folder, path)) return null;
  const width = positiveInt(raw.width);
  const height = positiveInt(raw.height);
  if (!width || !height) return null;
  const format: RecordingRecord['format'] = ext === '.webm' ? 'webm' : 'mp4';
  const fps: RecordingRecord['fps'] = raw.fps === 60 ? 60 : 30;
  const durationMs =
    typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
      ? Math.round(raw.durationMs)
      : 0;
  const bytes =
    typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) && raw.bytes > 0
      ? Math.round(raw.bytes)
      : statSync(path).size;
  const createdAt =
    typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
      ? raw.createdAt
      : new Date().toISOString();
  const audioSource = RECORDING_AUDIO_SOURCES.includes(raw.audioSource as RecordingAudioSource)
    ? (raw.audioSource as RecordingAudioSource)
    : 'none';
  const savedPath =
    typeof raw.savedPath === 'string' && raw.savedPath.length <= 1024 ? raw.savedPath : undefined;
  return {
    id,
    filename,
    path,
    url: `snapleaf://recording/${encodeURIComponent(filename)}`,
    mimeType: format === 'webm' ? 'video/webm' : 'video/mp4',
    format,
    width,
    height,
    fps,
    durationMs,
    bytes,
    createdAt,
    hasAudio: raw.hasAudio === true,
    audioActive: raw.audioActive === true,
    audioSource,
    ...(savedPath ? { savedPath } : {})
  };
}

export class Library extends EventEmitter {
  private data: LibraryFile;

  constructor() {
    super();
    this.data = this.load();
    this.prune();
  }

  private load(): LibraryFile {
    try {
      const parsed = JSON.parse(readFileSync(appPaths().libraryFile, 'utf8')) as Partial<LibraryFile>;
      const rawCaptures = Array.isArray(parsed.captures) ? parsed.captures : [];
      const rawRecordings = Array.isArray(parsed.recordings) ? parsed.recordings : [];
      const captures = rawCaptures
        .map((entry) => sanitizeRecord(entry))
        .filter((record): record is CaptureRecord => record !== null);
      const recordings = rawRecordings
        .map((entry) => sanitizeRecording(entry))
        .filter((record): record is RecordingRecord => record !== null);
      return { version: 1, captures, recordings };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') log.warn('Could not read library index', { error: String(error) });
      return { version: 1, captures: [], recordings: [] };
    }
  }

  private persist(): void {
    const file = appPaths().libraryFile;
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(this.data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, file);
    } catch (error) {
      log.error('Could not persist library index', { error: String(error) });
    }
  }

  private prune(): void {
    const before =
      this.data.captures.length + this.data.recordings.length;
    this.data.captures = this.data.captures.filter(
      (record) => record.path === join(appPaths().captures, record.filename) && existsSync(record.path)
    );
    this.data.recordings = this.data.recordings.filter(
      (record) =>
        record.path === join(appPaths().recordings, record.filename) && existsSync(record.path)
    );
    if (this.data.captures.length + this.data.recordings.length !== before) this.persist();
  }

  list(): GalleryData {
    this.prune();
    return {
      captures: [...this.data.captures].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      recordings: [...this.data.recordings].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      )
    };
  }

  addCapture(dataUrl: string, source: CaptureSource, displayLabel?: string): CaptureRecord {
    const { buffer, mime } = parseDataUrl(dataUrl);
    const image = nativeImage.createFromBuffer(buffer);
    const size = image.getSize();
    if (!size.width || !size.height) throw new Error('Capture image could not be decoded');
    const id = randomId('cap');
    const extension = mime === 'image/jpeg' ? '.jpg' : '.png';
    const filename = `${id}${extension}`;
    const path = join(appPaths().captures, filename);
    writeFileSync(path, buffer);
    const record: CaptureRecord = {
      id,
      filename,
      path,
      url: `snapleaf://capture/${filename}`,
      width: size.width,
      height: size.height,
      bytes: buffer.byteLength,
      createdAt: new Date().toISOString(),
      source,
      displayLabel
    };
    this.data.captures.unshift(record);
    this.persist();
    this.emit('changed');
    return record;
  }

  importImage(sourcePath: string): CaptureRecord {
    if (typeof sourcePath !== 'string' || !sourcePath || !existsSync(sourcePath)) {
      throw new Error('Image not found');
    }
    const ext = extname(sourcePath).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.includes(ext)) throw new Error('Unsupported image type');
    const info = statSync(sourcePath);
    if (!info.isFile()) throw new Error('Unsupported image type');
    if (info.size <= 0 || info.size > MAX_IMPORT_BYTES) throw new Error('Image is too large');
    const buffer = readFileSync(sourcePath);
    const image = nativeImage.createFromBuffer(buffer);
    const size = image.getSize();
    if (!size.width || !size.height) throw new Error('Image could not be decoded');
    const id = randomId('img');
    const filename = `${id}${ext === '.jpeg' ? '.jpg' : ext}`;
    const path = join(appPaths().captures, filename);
    // Write the already-read/decoded bytes instead of re-reading the source,
    // removing a time-of-check/time-of-use swap window.
    writeFileSync(path, buffer);
    const record: CaptureRecord = {
      id,
      filename,
      path,
      url: `snapleaf://capture/${filename}`,
      width: size.width,
      height: size.height,
      bytes: buffer.byteLength,
      createdAt: new Date().toISOString(),
      source: 'file'
    };
    this.data.captures.unshift(record);
    this.persist();
    this.emit('changed');
    return record;
  }

  getCapture(id: string): CaptureRecord | null {
    return this.data.captures.find((record) => record.id === id) ?? null;
  }

  deleteCapture(id: string): boolean {
    const index = this.data.captures.findIndex((record) => record.id === id);
    if (index < 0) return false;
    const [record] = this.data.captures.splice(index, 1);
    this.removeFile(record.path, appPaths().captures);
    this.persist();
    this.emit('changed');
    return true;
  }

  addRecording(meta: {
    id: string;
    filename: string;
    width: number;
    height: number;
    fps: 30 | 60;
    durationMs: number;
    bytes?: number;
    createdAt?: string;
    hasAudio: boolean;
    audioActive: boolean;
    audioSource: RecordingAudioSource;
    savedPath?: string;
  }): RecordingRecord {
    const record = sanitizeRecording({ ...meta, version: 1 });
    if (!record) throw new Error('Recording file is missing or invalid');
    this.data.recordings = [
      record,
      ...this.data.recordings.filter((item) => item.id !== record.id)
    ];
    this.persist();
    this.emit('changed');
    return record;
  }

  addEditedRecording(
    data: Buffer,
    meta: {
      mimeType: string;
      width: number;
      height: number;
      fps: 30 | 60;
      durationMs: number;
      hasAudio: boolean;
      audioActive: boolean;
      audioSource: RecordingAudioSource;
      suggestedName?: string;
    }
  ): RecordingRecord {
    if (!Buffer.isBuffer(data) || data.byteLength <= 0) {
      throw new Error('The edited recording is empty');
    }
    if (data.byteLength > MAX_RECORDING_LIBRARY_BYTES) {
      throw new Error('The edited recording is too large for the library');
    }
    const mime = meta.mimeType.toLowerCase();
    let format: RecordingRecord['format'];
    if (mime.startsWith('video/mp4')) format = 'mp4';
    else if (mime.startsWith('video/webm')) format = 'webm';
    else throw new Error('Unsupported recording format');
    const id = randomId('rec');
    const filename = `${id}.${format}`;
    const path = join(appPaths().recordings, filename);
    writeFileSync(path, data);
    const record = sanitizeRecording({
      id,
      filename,
      path,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationMs: meta.durationMs,
      bytes: data.byteLength,
      createdAt: new Date().toISOString(),
      hasAudio: meta.hasAudio,
      audioActive: meta.audioActive,
      audioSource: meta.audioSource
    });
    if (!record) {
      try {
        unlinkSync(path);
      } catch {
        // Best effort cleanup.
      }
      throw new Error('The edited recording could not be added to the library');
    }
    this.data.recordings.unshift(record);
    this.persist();
    this.emit('changed');
    return record;
  }

  getRecording(id: string): RecordingRecord | null {
    return this.data.recordings.find((record) => record.id === id) ?? null;
  }

  updateRecordingSavedPath(id: string, savedPath: string): void {
    const record = this.data.recordings.find((item) => item.id === id);
    if (!record || record.savedPath === savedPath) return;
    record.savedPath = savedPath;
    this.persist();
  }

  recordingFilePaths(): ReadonlySet<string> {
    return new Set(this.data.recordings.map((record) => record.path));
  }

  deleteRecording(id: string): boolean {
    const index = this.data.recordings.findIndex((record) => record.id === id);
    if (index < 0) return false;
    const [record] = this.data.recordings.splice(index, 1);
    this.removeFile(record.path, appPaths().recordings);
    this.persist();
    this.emit('changed');
    return true;
  }

  bulkDelete(captureIds: readonly string[], recordingIds: readonly string[]): BulkDeleteResult {
    const captureSet = new Set(captureIds);
    const recordingSet = new Set(recordingIds);
    let deleted = 0;
    let freedBytes = 0;
    const removeRecord = (record: { path: string }, parent: string) => {
      try {
        if (existsSync(record.path)) freedBytes += statSync(record.path).size;
      } catch {
        // File size is best effort for the report.
      }
      this.removeFile(record.path, parent);
      deleted += 1;
    };
    const remainingCaptures: CaptureRecord[] = [];
    for (const record of this.data.captures) {
      if (captureSet.has(record.id)) removeRecord(record, appPaths().captures);
      else remainingCaptures.push(record);
    }
    const remainingRecordings: RecordingRecord[] = [];
    for (const record of this.data.recordings) {
      if (recordingSet.has(record.id)) removeRecord(record, appPaths().recordings);
      else remainingRecordings.push(record);
    }
    if (deleted > 0) {
      this.data.captures = remainingCaptures;
      this.data.recordings = remainingRecordings;
      this.persist();
      this.emit('changed');
    }
    return { deleted, freedBytes };
  }

  bulkExport(
    captureIds: readonly string[],
    recordingIds: readonly string[],
    directory: string
  ): BulkExportResult {
    let exported = 0;
    const copyOne = (record: { filename: string; path: string }, parent: string) => {
      if (!isInside(parent, record.path) || !existsSync(record.path)) return;
      let target = join(directory, record.filename);
      let counter = 2;
      while (existsSync(target) && counter < 10000) {
        const ext = extname(record.filename);
        target = join(directory, `${basename(record.filename, ext)} (${counter})${ext}`);
        counter += 1;
      }
      copyFileSync(record.path, target);
      exported += 1;
    };
    const captureSet = new Set(captureIds);
    const recordingSet = new Set(recordingIds);
    for (const record of this.data.captures) {
      if (captureSet.has(record.id)) copyOne(record, appPaths().captures);
    }
    for (const record of this.data.recordings) {
      if (recordingSet.has(record.id)) copyOne(record, appPaths().recordings);
    }
    return { canceled: false, directory, exported };
  }

  cleanupStorage(): StorageCleanupResult {
    const beforeRecords = this.data.captures.length + this.data.recordings.length;
    this.prune();
    const removedRecords = beforeRecords - (this.data.captures.length + this.data.recordings.length);
    const knownCaptures = new Set(this.data.captures.map((record) => record.filename));
    const knownRecordings = new Set(this.data.recordings.map((record) => record.filename));
    const now = Date.now();
    let removedOrphans = 0;
    let freedBytes = 0;
    const olderThanHour = (path: string) => {
      try {
        return now - statSync(path).mtimeMs > 60 * 60_000;
      } catch {
        return false;
      }
    };
    const scan = (folder: string, known: ReadonlySet<string>, extensions: readonly string[]) => {
      let names: string[] = [];
      try {
        names = readdirSync(folder);
      } catch {
        return;
      }
      for (const name of names) {
        if (known.has(name)) continue;
        const ext = extname(name).toLowerCase();
        if (!extensions.includes(ext)) continue;
        const path = join(folder, name);
        if (!isInside(folder, path) || !olderThanHour(path)) continue;
        try {
          const info = statSync(path);
          if (!info.isFile()) continue;
          unlinkSync(path);
          freedBytes += info.size;
          removedOrphans += 1;
        } catch (error) {
          log.warn('Could not remove orphan capture file', { path, error: String(error) });
        }
      }
    };
    const capturesFolder = appPaths().captures;
    const recordingsFolder = appPaths().recordings;
    scan(capturesFolder, knownCaptures, SUPPORTED_EXTENSIONS);
    scan(recordingsFolder, knownRecordings, RECORDING_EXTENSIONS);
    if (removedOrphans > 0) this.emit('changed');
    return { removedOrphans, freedBytes, removedRecords };
  }

  private removeFile(path: string, parent: string): void {
    if (!isInside(parent, path)) {
      log.warn('Refused to remove a file outside its library directory', { path });
      return;
    }
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch (error) {
      log.warn('Could not remove library file', { path, error: String(error) });
    }
  }
}
