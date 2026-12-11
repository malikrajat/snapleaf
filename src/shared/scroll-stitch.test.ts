import { describe, expect, it } from 'vitest';
import { findVerticalScroll } from './scroll-stitch';

const WIDTH = 160;
const HEIGHT = 500;

function pixel(documentRow: number, x: number): [number, number, number] {
  const seed = documentRow * 2654435761 + x * 40503;
  return [(seed >>> 8) & 0xff, (seed >>> 16) & 0xff, (seed >>> 24) & 0xff];
}

function frame(scroll: number, headerRows = 0): Uint8ClampedArray {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    const documentRow = y < headerRows ? y : y + scroll;
    for (let x = 0; x < WIDTH; x += 1) {
      const [r, g, b] = pixel(documentRow, x);
      const index = (y * WIDTH + x) * 4;
      data[index] = r;
      data[index + 1] = g;
      data[index + 2] = b;
      data[index + 3] = 255;
    }
  }
  return data;
}

describe('findVerticalScroll', () => {
  it('reports zero for an unchanged frame', () => {
    const first = frame(0);
    expect(findVerticalScroll(first, frame(0), WIDTH, HEIGHT)).toBe(0);
  });

  it('finds a normal scroll offset', () => {
    expect(findVerticalScroll(frame(0), frame(42), WIDTH, HEIGHT)).toBe(42);
    expect(findVerticalScroll(frame(120), frame(220), WIDTH, HEIGHT)).toBe(100);
  });

  it('ignores a sticky header above the matching bands', () => {
    expect(findVerticalScroll(frame(0, 24), frame(55, 24), WIDTH, HEIGHT)).toBe(55);
  });

  it('rejects frames with too little overlap to stitch safely', () => {
    expect(findVerticalScroll(frame(0), frame(HEIGHT), WIDTH, HEIGHT)).toBeNull();
  });

  it('tolerates a few moving pixels in an otherwise static frame', () => {
    const first = frame(0);
    const next = frame(40);
    for (let index = 0; index < 4000; index += 4) {
      next[index] = 255 - next[index];
    }
    expect(findVerticalScroll(first, next, WIDTH, HEIGHT)).toBe(40);
  });
});
