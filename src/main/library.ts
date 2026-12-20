import { nativeImage } from 'electron';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { CaptureRecord, CaptureSource, GalleryData } from '../shared/types';
import { parseDataUrl } from './data-url';
import { appPaths } from './paths';
import { log } from './logger';

interface LibraryFile {
  version: number;
  captures: CaptureRecord[];
}

const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const CAPTURE_SOURCES: readonly CaptureSource[] = [
  'region',
  'fullscreen',
  'file',
  'clipboard',
  'annotation'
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
      const captures = rawCaptures
        .map((entry) => sanitizeRecord(entry))
        .filter((record): record is CaptureRecord => record !== null);
      return { version: 1, captures };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') log.warn('Could not read library index', { error: String(error) });
      return { version: 1, captures: [] };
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
    const before = this.data.captures.length;
    this.data.captures = this.data.captures.filter(
      (record) => record.path === join(appPaths().captures, record.filename) && existsSync(record.path)
    );
    if (this.data.captures.length !== before) this.persist();
  }

  list(): GalleryData {
    this.prune();
    return {
      captures: [...this.data.captures].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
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
