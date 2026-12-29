import { constants, deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
/** Upper bound for the decompressed pixel stream accepted from one PNG. */
const MAX_RAW_BYTES = 512 * 1024 * 1024;

interface PngChunk {
  type: string;
  data: Buffer;
  raw: Buffer;
}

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

function readChunks(png: Buffer): PngChunk[] | null {
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    if (offset + 12 + length > png.length) return null;
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + length);
    const raw = png.subarray(offset, offset + 12 + length);
    chunks.push({ type, data, raw });
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  return chunks.length ? chunks : null;
}

function buildChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return up;
  return upLeft;
}

function unfilterRows(
  inflated: Uint8Array,
  width: number,
  height: number,
  channels: number
): Uint8Array | null {
  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  if (inflated.length < stride * height) return null;
  const output = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row += 1) {
    const filter = inflated[row * stride];
    const source = inflated.subarray(row * stride + 1, row * stride + stride);
    const target = output.subarray(row * rowBytes, (row + 1) * rowBytes);
    const previous = row > 0 ? output.subarray((row - 1) * rowBytes, row * rowBytes) : null;
    if (filter > 4) return null;
    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= channels ? target[index - channels] : 0;
      const up = previous ? previous[index] : 0;
      const upLeft = previous && index >= channels ? previous[index - channels] : 0;
      let value = source[index];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) value += paeth(left, up, upLeft);
      target[index] = value & 0xff;
    }
  }
  return output;
}

function filterRows(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: number,
  mode: 'adaptive' | 0 | 1 | 2 | 3 | 4
): Buffer {
  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  const output = Buffer.alloc(stride * height);
  const candidates = [0, 1, 2, 3, 4];
  for (let row = 0; row < height; row += 1) {
    const source = pixels.subarray(row * rowBytes, (row + 1) * rowBytes);
    const previous = row > 0 ? pixels.subarray((row - 1) * rowBytes, row * rowBytes) : null;
    const chosen =
      mode === 'adaptive' ? candidates : [mode];
    let bestFilter = chosen[0];
    let bestBytes: Buffer | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const filter of chosen) {
      const filtered = Buffer.alloc(rowBytes);
      let score = 0;
      for (let index = 0; index < rowBytes; index += 1) {
        const left = index >= channels ? source[index - channels] : 0;
        const up = previous ? previous[index] : 0;
        const upLeft = previous && index >= channels ? previous[index - channels] : 0;
        let predictor = 0;
        if (filter === 1) predictor = left;
        else if (filter === 2) predictor = up;
        else if (filter === 3) predictor = Math.floor((left + up) / 2);
        else if (filter === 4) predictor = paeth(left, up, upLeft);
        const value = (source[index] - predictor) & 0xff;
        filtered[index] = value;
        score += value < 128 ? value : 256 - value;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        bestBytes = filtered;
      }
    }
    const rowOffset = row * stride;
    output[rowOffset] = bestFilter;
    bestBytes?.copy(output, rowOffset + 1);
  }
  return output;
}

/**
 * Recompress an 8-bit non-interlaced PNG using adaptive PNG row filters and the
 * strongest zlib setting, keeping the smaller result. Unsupported PNG variants
 * are returned unchanged, so this is always safe for app saves.
 */
export function optimizePngBuffer(input: Buffer): Buffer {
  try {
    const chunks = readChunks(input);
    if (!chunks) return input;
    const ihdr = chunks.find((chunk) => chunk.type === 'IHDR');
    if (!ihdr || ihdr.data.length !== 13) return input;
    const width = ihdr.data.readUInt32BE(0);
    const height = ihdr.data.readUInt32BE(4);
    const bitDepth = ihdr.data[8];
    const colorType = ihdr.data[9];
    const compression = ihdr.data[10];
    const filterMethod = ihdr.data[11];
    const interlace = ihdr.data[12];
    const channels = CHANNELS[colorType];
    if (
      !channels ||
      bitDepth !== 8 ||
      compression !== 0 ||
      filterMethod !== 0 ||
      interlace !== 0 ||
      !width ||
      !height ||
      width * height > 100_000_000
    ) {
      return input;
    }
    const rowBytes = width * channels;
    const expectedInflatedBytes = (rowBytes + 1) * height;
    if (
      !Number.isSafeInteger(expectedInflatedBytes) ||
      expectedInflatedBytes <= 0 ||
      expectedInflatedBytes > MAX_RAW_BYTES
    ) {
      return input;
    }
    const idatChunks = chunks.filter((chunk) => chunk.type === 'IDAT');
    if (!idatChunks.length) return input;
    const compressed = Buffer.concat(idatChunks.map((chunk) => chunk.data));
    // Never decompress past the IHDR-declared image stream: a small crafted
    // PNG must not be able to expand into unbounded memory.
    const inflated = inflateSync(compressed, { maxOutputLength: expectedInflatedBytes });
    const pixels = unfilterRows(inflated, width, height, channels);
    if (!pixels) return input;

    let bestIdat: Buffer | null = null;
    const level = width * height > 4_000_000 ? 7 : 9;
    const filtered = filterRows(pixels, width, height, channels, 'adaptive');
    for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED]) {
      const candidate = deflateSync(filtered, {
        level,
        memLevel: 9,
        strategy
      });
      if (!bestIdat || candidate.length < bestIdat.length) bestIdat = candidate;
    }
    if (!bestIdat) return input;

    const parts: Buffer[] = [PNG_SIGNATURE];
    let idatWritten = false;
    for (const chunk of chunks) {
      if (chunk.type === 'IDAT') {
        if (!idatWritten) {
          parts.push(buildChunk('IDAT', bestIdat));
          idatWritten = true;
        }
        continue;
      }
      // Rebuild with valid CRCs for every preserved chunk.
      parts.push(buildChunk(chunk.type, chunk.data));
    }
    const candidateOutput = Buffer.concat(parts);
    return candidateOutput.length < input.length ? candidateOutput : input;
  } catch {
    return input;
  }
}

