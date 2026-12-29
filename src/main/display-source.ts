export interface DisplaySourceCandidate {
  displayId: string;
  name: string;
  width: number;
  height: number;
}

export interface DisplayTarget {
  id: number;
  label?: string;
  width: number;
  height: number;
}

/**
 * Pick the desktopCapturer source that belongs to one Electron display.
 *
 * Exact display IDs win. A label is trusted only when it matches one source,
 * and a size match is used only when it is unique. Returning -1 is safer than
 * guessing sources[0], which silently duplicates the wrong monitor on
 * multi-monitor systems whose display IDs are unavailable or mismatched.
 */
export function pickDisplaySourceIndex(
  sources: readonly DisplaySourceCandidate[],
  target: DisplayTarget
): number {
  if (sources.length === 0) return -1;
  const targetId = String(target.id);
  const byId = sources.findIndex((source) => source.displayId === targetId);
  if (byId >= 0) return byId;

  const label = target.label?.trim();
  if (label) {
    const named = sources
      .map((source, index) => ({ source, index }))
      .filter(({ source }) => source.name.trim() === label);
    if (named.length === 1) return named[0].index;
  }

  if (sources.length === 1) return 0;

  const sized = sources
    .map((source, index) => ({ source, index }))
    .filter(
      ({ source }) =>
        source.width > 0 &&
        source.height > 0 &&
        Math.abs(source.width - target.width) <= 2 &&
        Math.abs(source.height - target.height) <= 2
    );
  if (sized.length === 1) return sized[0].index;
  return -1;
}
