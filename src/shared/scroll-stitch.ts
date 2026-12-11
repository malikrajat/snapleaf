/**
 * Pure vertical-overlap detection for full-page scrolling capture.
 *
 * Frames are RGBA pixels at the stitched output size. Row signatures are
 * sampled across the middle of the page (away from scrollbars), then a few
 * horizontal bands are matched at each candidate scroll offset. Bands below
 * the top avoid sticky browser headers and fixed title bars.
 */

const SIGNATURE_COLUMNS = 24;
const SCROLL_MIN_OVERLAP = 80;

function rowSignatures(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  columns: number
): Uint8Array {
  const margin = Math.min(Math.max(1, Math.round(width * 0.08)), Math.max(0, width - 1));
  const usable = Math.max(1, width - margin * 2);
  const step = usable / Math.max(1, columns - 1);
  const signatures = new Uint8Array(height * columns * 3);
  let out = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let column = 0; column < columns; column += 1) {
      const x = Math.min(width - 1, Math.round(margin + column * step));
      const index = row + x * 4;
      signatures[out] = rgba[index];
      signatures[out + 1] = rgba[index + 1];
      signatures[out + 2] = rgba[index + 2];
      out += 3;
    }
  }
  return signatures;
}

function stripScore(
  previous: Uint8Array,
  next: Uint8Array,
  columns: number,
  height: number,
  top: number,
  rows: number,
  shift: number
): number | null {
  if (shift < 0) return null;
  if (top + rows > height || top + shift + rows > height) return null;
  let total = 0;
  let samples = 0;
  for (let y = top; y < top + rows; y += 1) {
    const nextBase = y * columns * 3;
    const previousBase = (y + shift) * columns * 3;
    for (let index = 0; index < columns * 3; index += 1) {
      total += Math.abs(next[nextBase + index] - previous[previousBase + index]);
      samples += 1;
    }
  }
  return samples ? total / samples : null;
}

/** Find how many pixels the page moved between two frames, or null. */
export function findVerticalScroll(
  previous: Uint8ClampedArray,
  next: Uint8ClampedArray,
  width: number,
  height: number
): number | null {
  if (
    width < 8 ||
    height < 32 ||
    previous.length !== width * height * 4 ||
    next.length !== width * height * 4
  ) {
    return null;
  }
  const previousSignatures = rowSignatures(previous, width, height, SIGNATURE_COLUMNS);
  const nextSignatures = rowSignatures(next, width, height, SIGNATURE_COLUMNS);
  const stripRows = Math.max(10, Math.round(height * 0.045));
  const strips = [0.24, 0.42, 0.6]
    .map((fraction) => Math.round(height * fraction))
    .filter((top) => top + stripRows < height);
  if (!strips.length) return null;

  const scoreFor = (shift: number): number | null => {
    let total = 0;
    let count = 0;
    for (const top of strips) {
      const score = stripScore(
        previousSignatures,
        nextSignatures,
        SIGNATURE_COLUMNS,
        height,
        top,
        stripRows,
        shift
      );
      if (score !== null) {
        total += score;
        count += 1;
      }
    }
    return count ? total / count : null;
  };

  // Zero movement is cheap to check and common while the page is idle.
  const stillScore = scoreFor(0);
  if (stillScore !== null && stillScore <= 1.5) return 0;

  const minOverlap = Math.max(SCROLL_MIN_OVERLAP, Math.round(height * 0.08));
  const maxShift = height - minOverlap;
  let bestShift = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let shift = 1; shift <= maxShift; shift += 1) {
    const score = scoreFor(shift);
    if (score === null) continue;
    // A blank or repeating page can match several offsets; prefer the largest
    // good overlap so we do not append tiny slivers.
    if (score < bestScore - 0.5 || (score <= bestScore + 0.1 && shift > bestShift)) {
      bestScore = score;
      bestShift = shift;
    }
  }
  if (!bestShift || bestScore > 10) return null;
  return bestShift;
}
