#!/usr/bin/env node
// Lightweight load smoke test: seeds a long gallery (captures + recordings) and
// opens an 8K capture in the full editor, then prints timings and memory.
import { _electron as electron } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('.');
const out = path.join(root, 'analysis');
fs.mkdirSync(out, { recursive: true });
const userDataDir = path.join(out, 'load-user-data');
fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(path.join(userDataDir, 'captures'), { recursive: true });
fs.mkdirSync(path.join(userDataDir, 'recordings'), { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}
function makePng(width, height, gradient = false) {
  const rowLength = 1 + width * 3;
  const raw = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowLength;
    raw[row] = 0;
    const base = gradient ? Math.floor((y / Math.max(1, height - 1)) * 180) : (y * 17) % 240;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      raw[offset] = (x * 31 + base) & 0xff;
      raw[offset + 1] = (base + 70) & 0xff;
      raw[offset + 2] = (255 - base) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const captureDir = path.join(userDataDir, 'captures');
const recordingDir = path.join(userDataDir, 'recordings');
const tiny = makePng(32, 20);
const now = Date.now();
const captures = [];
for (let index = 0; index < 600; index += 1) {
  const id = `loadcap_${String(index).padStart(4, '0')}`;
  const filename = `${id}.png`;
  fs.writeFileSync(path.join(captureDir, filename), tiny);
  captures.push({
    id,
    filename,
    width: 32,
    height: 20,
    bytes: tiny.length,
    createdAt: new Date(now - index * 60_000).toISOString(),
    source: 'region'
  });
}
const big = makePng(7680, 4320, true);
const bigId = 'load8k_0001';
fs.writeFileSync(path.join(captureDir, `${bigId}.png`), big);
captures.unshift({
  id: bigId,
  filename: `${bigId}.png`,
  width: 7680,
  height: 4320,
  bytes: big.length,
  createdAt: new Date(now).toISOString(),
  source: 'region'
});
const recordings = [];
for (let index = 0; index < 120; index += 1) {
  const id = `loadrec_${String(index).padStart(4, '0')}`;
  const filename = `${id}.webm`;
  const payload = Buffer.alloc(4096, index % 251);
  fs.writeFileSync(path.join(recordingDir, filename), payload);
  recordings.push({
    id,
    filename,
    width: 1280,
    height: 720,
    fps: 30,
    durationMs: 12_000 + index * 100,
    bytes: payload.length,
    createdAt: new Date(now - index * 60_000).toISOString(),
    hasAudio: false,
    audioActive: false,
    audioSource: 'none'
  });
}
fs.writeFileSync(
  path.join(userDataDir, 'library.json'),
  JSON.stringify({ version: 1, captures, recordings }, null, 2)
);

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(userDataDir, 'update-state.json'),
  JSON.stringify({
    version: 1,
    feedUrl: null,
    checkedAt: 0,
    release: null,
    announcedVersion: pkg.version,
    lastSeenVersion: pkg.version
  })
);

const errors = [];
const env = { ...process.env, SNAPLEAF_E2E: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: ['.', `--user-data-dir=${userDataDir}`],
  cwd: root,
  env
});

try {
  let home = null;
  for (let index = 0; index < 120 && !home; index += 1) {
    home = app.windows().find((page) => page.url().includes('#/home')) ?? null;
    if (!home) await delay(150);
  }
  if (!home) throw new Error('Home window did not open');
  home.on('pageerror', (error) => errors.push(`home: ${error.message}`));
  await home.waitForSelector('text=Capture it. Mark it. Keep it.', { timeout: 15000 });

  const galleryStart = Date.now();
  await home.evaluate(() => window.snapleaf.app.openGallery());
  let gallery = null;
  for (let index = 0; index < 150 && !gallery; index += 1) {
    gallery = app.windows().find((page) => page.url().includes('#/gallery')) ?? null;
    if (!gallery) await delay(100);
  }
  if (!gallery) throw new Error('Gallery window did not open');
  gallery.on('pageerror', (error) => errors.push(`gallery: ${error.message}`));
  await gallery.waitForSelector('.media-card', { timeout: 30000 });
  const galleryMs = Date.now() - galleryStart;
  const galleryText = await gallery.locator('.page-heading p').textContent();
  const galleryCards = await gallery.locator('.media-card').count();
  await gallery.getByRole('button', { name: /Recordings/ }).click();
  await delay(300);
  const recordingCards = await gallery.locator('.media-card').count();

  const editorStart = Date.now();
  await gallery.evaluate(() => window.snapleaf.library.openCapture('load8k_0001'));
  let editor = null;
  for (let index = 0; index < 200 && !editor; index += 1) {
    editor = app.windows().find((page) => page.url().includes('#/editor')) ?? null;
    if (!editor) await delay(100);
  }
  if (!editor) throw new Error('Editor window did not open');
  editor.on('pageerror', (error) => errors.push(`editor: ${error.message}`));
  await editor.waitForSelector('canvas.editor-canvas', { timeout: 45000 });
  await editor.waitForFunction(
    () => {
      const canvas = document.querySelector('canvas.editor-canvas');
      return Boolean(canvas && canvas.width === 7680 && canvas.height === 4320);
    },
    null,
    { timeout: 45000 }
  );
  const editorMs = Date.now() - editorStart;
  const mainMemory = await app.evaluate(() => process.memoryUsage().rss);
  const rendererMemory = await editor.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  const result = {
    camera: { galleryMs, editorMs, galleryCards, recordingCards, mainRssMB: Math.round(mainMemory / 1024 / 1024), rendererHeapMB: Math.round(rendererMemory / 1024 / 1024) },
    galleryText,
    imageBytes: big.length,
    errors
  };
  fs.writeFileSync(path.join(out, 'load-test.json'), JSON.stringify(result, null, 2));
  console.log('LOAD_TEST', JSON.stringify(result));
  if (errors.length) throw new Error(`Renderer errors during load test: ${errors.join('; ')}`);
  if (galleryMs > 30_000) throw new Error(`Gallery load was too slow: ${galleryMs}ms`);
  if (editorMs > 45_000) throw new Error(`8K editor load was too slow: ${editorMs}ms`);
} finally {
  await app.close().catch(() => undefined);
}
