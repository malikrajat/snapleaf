import { describe, expect, it } from 'vitest';
import { parseByteRange } from './byte-range';

describe('HTTP byte range parsing', () => {
  it('parses normal, open-ended and suffix ranges', () => {
    expect(parseByteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99, partial: true });
    expect(parseByteRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999, partial: true });
    expect(parseByteRange('bytes=-200', 1000)).toEqual({ start: 800, end: 999, partial: true });
    expect(parseByteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999, partial: true });
  });

  it('clamps the end and rejects unsatisfiable ranges', () => {
    expect(parseByteRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999, partial: true });
    expect(parseByteRange('bytes=1000-1001', 1000)).toBe('invalid');
    expect(parseByteRange('bytes=900-800', 1000)).toBe('invalid');
    expect(parseByteRange('bytes=-0', 1000)).toBe('invalid');
    expect(parseByteRange('bytes=-', 1000)).toBe('invalid');
    expect(parseByteRange('bytes=0-0', 0)).toBe('invalid');
  });

  it('ignores absent or unsupported range headers', () => {
    expect(parseByteRange(null, 1000)).toBeNull();
    expect(parseByteRange('items=0-10', 1000)).toBeNull();
    expect(parseByteRange('bytes=0-1,4-5', 1000)).toBeNull();
  });
});
