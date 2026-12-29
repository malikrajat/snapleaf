export interface ByteRange {
  start: number;
  end: number;
  partial: boolean;
}

/**
 * Parse a single `Range: bytes=...` header for a file of `size` bytes.
 * Returns null when the header is absent or not a single byte range (callers
 * serve the whole resource), or 'invalid' when the range is unsatisfiable.
 */
export function parseByteRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  if (!match[1] && !match[2]) return 'invalid';
  if (!Number.isFinite(size) || size < 0) return 'invalid';
  if (size === 0) return 'invalid';

  let start: number;
  let end: number;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'invalid';
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid';
    if (start >= size) return 'invalid';
    end = Math.min(end, size - 1);
    if (end < start) return 'invalid';
  }
  return { start, end, partial: true };
}
