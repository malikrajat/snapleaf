#!/usr/bin/env node
// Creates a block-copy delta patch (SLD1 format) between two release files.
// Usage: node scripts/make-delta.mjs <old-file> <new-file> <output.sdelta>
import { readFileSync, writeFileSync, statSync } from 'node:fs';

const BLOCK_SIZE = 64 * 1024;
const MAGIC = Buffer.from('SLD1', 'ascii');

function fnv1a(bytes, start, length) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < length; index += 1) {
    hash ^= bytes[start + index];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function sameBytes(a, aStart, b, bStart, length) {
  for (let index = 0; index < length; index += 1) {
    if (a[aStart + index] !== b[bStart + index]) return false;
  }
  return true;
}

const [oldPath, newPath, outPath] = process.argv.slice(2);
if (!oldPath || !newPath || !outPath) {
  console.error('Usage: node scripts/make-delta.mjs <old-file> <new-file> <output.sdelta>');
  process.exit(2);
}

const oldData = readFileSync(oldPath);
const newData = readFileSync(newPath);
const table = new Map();
for (let offset = 0; offset + BLOCK_SIZE <= oldData.length; offset += BLOCK_SIZE) {
  const hash = fnv1a(oldData, offset, BLOCK_SIZE);
  const list = table.get(hash);
  if (list) list.push(offset);
  else table.set(hash, [offset]);
}

const chunks = [MAGIC];
let index = 0;
while (index < newData.length) {
  const length = Math.min(BLOCK_SIZE, newData.length - index);
  let matched = -1;
  if (length === BLOCK_SIZE) {
    const hash = fnv1a(newData, index, length);
    for (const candidate of table.get(hash) ?? []) {
      if (sameBytes(oldData, candidate, newData, index, length)) {
        matched = candidate;
        break;
      }
    }
  }
  if (matched >= 0) {
    const record = Buffer.allocUnsafe(9);
    record[0] = 0;
    record.writeUInt32BE(matched, 1);
    record.writeUInt32BE(length, 5);
    chunks.push(record);
  } else {
    const header = Buffer.allocUnsafe(5);
    header[0] = 1;
    header.writeUInt32BE(length, 1);
    chunks.push(header, newData.subarray(index, index + length));
  }
  index += length;
}

const output = Buffer.concat(chunks);
writeFileSync(outPath, output);
const savings = newData.length > 0 ? Math.round((1 - output.length / newData.length) * 100) : 0;
console.log(
  `Delta written: ${outPath} (${output.length} bytes vs ${statSync(newPath).size} bytes, ${savings}% smaller)`
);
