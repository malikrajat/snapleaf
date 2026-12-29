import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { optimizePngBuffer } from './png-optimize';

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function makePng(width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      raw[offset] = 10 + ((x + y) % 200);
      raw[offset + 1] = 30 + ((x * 2) % 180);
      raw[offset + 2] = 60 + ((y * 3) % 150);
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
    chunk('IDAT', deflateSync(raw, { level: 0 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function idat(png: Buffer): Buffer {
  let offset = 8;
  const parts: Buffer[] = [];
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') parts.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return inflateSync(Buffer.concat(parts));
}

describe('PNG optimizer', () => {
  it('recompresses unfiltered PNG rows and keeps valid image data', () => {
    const source = makePng(64, 48);
    const optimized = optimizePngBuffer(source);
    expect(optimized.length).toBeLessThan(source.length);
    expect(optimized.subarray(0, 8)).toEqual(source.subarray(0, 8));
    const rows = idat(optimized);
    expect(rows.length).toBe((64 * 3 + 1) * 48);
  });

  it('returns non-PNG or unsupported input unchanged', () => {
    const text = Buffer.from('not a png');
    expect(optimizePngBuffer(text)).toBe(text);
    const tiny = makePng(2, 2);
    const optimized = optimizePngBuffer(tiny);
    expect(optimized.subarray(0, 8)).toEqual(tiny.subarray(0, 8));
  });

  it('rejects compressed streams that expand beyond the declared image size', () => {
    // IHDR declares an 8x8 RGB image (200 bytes of filtered rows), while the
    // IDAT stream expands to 1 MB. The optimizer must return the original PNG.
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(8, 0);
    ihdr.writeUInt32BE(8, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Buffer.alloc(1024 * 1024), { level: 9 })),
      chunk('IEND', Buffer.alloc(0))
    ]);
    expect(optimizePngBuffer(bomb)).toBe(bomb);
  });

  it('skips dimensions whose raw stream would exceed the safety ceiling', () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(60_000, 0);
    ihdr.writeUInt32BE(60_000, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const huge = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Buffer.alloc(4))),
      chunk('IEND', Buffer.alloc(0))
    ]);
    expect(optimizePngBuffer(huge)).toBe(huge);
  });
});
