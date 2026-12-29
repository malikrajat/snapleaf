/**
 * Small block-copy binary delta format used for optional in-app delta updates.
 *
 * Layout: `SLD1` magic followed by records until the end of the patch:
 * - opcode 0 (copy from old): uint32BE offset, uint32BE length
 * - opcode 1 (literal): uint32BE length, followed by `length` bytes
 */
const MAGIC = [0x53, 0x4c, 0x44, 0x31];
const BLOCK_SIZE = 64 * 1024;

function fnv1a(bytes: Uint8Array, start: number, length: number): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < length; index += 1) {
    hash ^= bytes[start + index];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function sameBytes(a: Uint8Array, aStart: number, b: Uint8Array, bStart: number, length: number): boolean {
  if (length < 0 || aStart + length > a.length || bStart + length > b.length) return false;
  for (let index = 0; index < length; index += 1) {
    if (a[aStart + index] !== b[bStart + index]) return false;
  }
  return true;
}

export function createBlockDelta(oldData: Uint8Array, newData: Uint8Array): Uint8Array {
  const table = new Map<number, number[]>();
  for (let offset = 0; offset + BLOCK_SIZE <= oldData.length; offset += BLOCK_SIZE) {
    const hash = fnv1a(oldData, offset, BLOCK_SIZE);
    const list = table.get(hash);
    if (list) list.push(offset);
    else table.set(hash, [offset]);
  }
  const chunks: Uint8Array[] = [new Uint8Array(MAGIC)];
  let total = MAGIC.length;
  const cursor = () => total;
  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    total += bytes.length;
  };
  const writeCopy = (offset: number, length: number) => {
    const record = new Uint8Array(9);
    record[0] = 0;
    new DataView(record.buffer).setUint32(1, offset, false);
    new DataView(record.buffer).setUint32(5, length, false);
    push(record);
  };
  const writeLiteral = (start: number, length: number) => {
    const header = new Uint8Array(5);
    header[0] = 1;
    new DataView(header.buffer).setUint32(1, length, false);
    push(header);
    push(newData.slice(start, start + length));
  };
  let index = 0;
  while (index < newData.length) {
    const length = Math.min(BLOCK_SIZE, newData.length - index);
    let matched = -1;
    if (length === BLOCK_SIZE) {
      const hash = fnv1a(newData, index, length);
      const candidates = table.get(hash);
      if (candidates) {
        for (const candidate of candidates) {
          if (sameBytes(oldData, candidate, newData, index, length)) {
            matched = candidate;
            break;
          }
        }
      }
    }
    if (matched >= 0) {
      writeCopy(matched, length);
    } else {
      writeLiteral(index, length);
    }
    index += length;
  }
  void cursor;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

export function applyBlockDelta(
  oldData: Uint8Array,
  delta: Uint8Array,
  options: { maxOutputBytes?: number } = {}
): Uint8Array {
  if (
    delta.length < MAGIC.length ||
    delta[0] !== MAGIC[0] ||
    delta[1] !== MAGIC[1] ||
    delta[2] !== MAGIC[2] ||
    delta[3] !== MAGIC[3]
  ) {
    throw new Error('Not a Snapleaf delta update');
  }
  const maxOutputBytes = options.maxOutputBytes;
  if (
    maxOutputBytes !== undefined &&
    (typeof maxOutputBytes !== 'number' || !Number.isFinite(maxOutputBytes) || maxOutputBytes < 0)
  ) {
    throw new Error('Invalid delta output limit');
  }
  const view = new DataView(delta.buffer, delta.byteOffset, delta.byteLength);
  const outputChunks: Uint8Array[] = [];
  let outputLength = 0;
  let offset = MAGIC.length;
  const addOutputLength = (length: number) => {
    outputLength += length;
    if (maxOutputBytes !== undefined && outputLength > maxOutputBytes) {
      throw new Error('Delta output exceeds the allowed size');
    }
  };
  while (offset < delta.length) {
    const opcode = delta[offset];
    offset += 1;
    if (opcode === 0) {
      if (offset + 8 > delta.length) throw new Error('Truncated delta copy record');
      const oldOffset = view.getUint32(offset, false);
      const length = view.getUint32(offset + 4, false);
      offset += 8;
      if (oldOffset + length > oldData.length) throw new Error('Delta copy exceeds old file');
      addOutputLength(length);
      const copy = oldData.slice(oldOffset, oldOffset + length);
      outputChunks.push(copy);
    } else if (opcode === 1) {
      if (offset + 4 > delta.length) throw new Error('Truncated delta literal record');
      const length = view.getUint32(offset, false);
      offset += 4;
      if (offset + length > delta.length) throw new Error('Delta literal exceeds patch');
      addOutputLength(length);
      outputChunks.push(delta.slice(offset, offset + length));
      offset += length;
    } else {
      throw new Error('Unknown delta opcode');
    }
  }
  const output = new Uint8Array(outputLength);
  let position = 0;
  for (const chunk of outputChunks) {
    output.set(chunk, position);
    position += chunk.length;
  }
  return output;
}
