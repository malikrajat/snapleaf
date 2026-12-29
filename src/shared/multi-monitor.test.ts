import { describe, expect, it } from 'vitest';
import { fitGifOutput, fitRecordingOutput } from './recording';
import { normalizeSettings } from './settings';

/**
 * Mixed-DPI multi-monitor fixture used by the pure geometry/settings checks.
 * Bounds are Electron DIP screen coordinates; scaleFactor converts a display
 * region from CSS pixels to physical pixels for recording/stitching.
 */
const DISPLAY_FIXTURE = [
  {
    id: 261170548,
    label: 'Primary 1920x1080 @100%',
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
    region: { x: 120, y: 140, width: 640, height: 360 }
  },
  {
    id: 1254146396,
    label: 'Secondary 2560x1440 @125%',
    bounds: { x: 1920, y: 0, width: 2048, height: 1152 },
    scaleFactor: 1.25,
    region: { x: 200, y: 160, width: 800, height: 400 }
  },
  {
    id: 2147483649,
    label: 'Left 3840x2160 @200%',
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    scaleFactor: 2,
    region: { x: 50, y: 60, width: 700, height: 400 }
  },
  {
    id: 3923156487,
    label: 'Laptop 2732x1536 @150%',
    bounds: { x: -1366, y: 0, width: 910, height: 512 },
    scaleFactor: 1.5,
    region: { x: 33, y: 44, width: 500, height: 280 }
  }
] as const;

describe('multi-monitor mixed-DPI fixtures', () => {
  it('computes physical recording sizes per display scale factor', () => {
    const expected = [
      { width: 640, height: 360 },
      { width: 1000, height: 500 },
      { width: 1400, height: 800 },
      { width: 750, height: 420 }
    ];
    DISPLAY_FIXTURE.forEach((display, index) => {
      const output = fitRecordingOutput(display.region, display.scaleFactor, 'source');
      expect(output).toEqual(expected[index]);
      expect(output.width % 2).toBe(0);
      expect(output.height % 2).toBe(0);
    });
  });

  it('caps quality without upscaling mixed-DPI regions', () => {
    const capped = DISPLAY_FIXTURE.map((display) =>
      fitRecordingOutput(display.region, display.scaleFactor, '720p')
    );
    expect(capped[0]).toEqual({ width: 640, height: 360 });
    expect(capped[1]).toEqual({ width: 1000, height: 500 });
    expect(Math.max(capped[2].width, capped[2].height)).toBe(1280);
    expect(capped[2].height).toBe(732);
    expect(capped[3]).toEqual({ width: 750, height: 420 });
  });

  it('fits GIF output per display region without exceeding 960 px', () => {
    for (const display of DISPLAY_FIXTURE) {
      const physical = fitRecordingOutput(display.region, display.scaleFactor, 'source');
      const gif = fitGifOutput(physical.width, physical.height);
      expect(gif.width).toBeLessThanOrEqual(960);
      expect(gif.width % 2).toBe(0);
      expect(gif.height % 2).toBe(0);
    }
    expect(fitGifOutput(1400, 800)).toEqual({ width: 960, height: 548, scale: 960 / 1400 });
  });

  it('preserves large Windows display IDs and negative origins in saved regions', () => {
    for (const display of DISPLAY_FIXTURE) {
      const saved = normalizeSettings({
        capture: {
          lastRegion: {
            displayId: display.id,
            x: display.region.x,
            y: display.region.y,
            width: display.region.width,
            height: display.region.height
          }
        }
      });
      expect(saved.capture.lastRegion).toEqual({
        displayId: display.id,
        x: display.region.x,
        y: display.region.y,
        width: display.region.width,
        height: display.region.height
      });
    }
    const negative = normalizeSettings({
      capture: {
        lastRegion: {
          displayId: DISPLAY_FIXTURE[2].id,
          x: -1200,
          y: -40,
          width: 300,
          height: 200
        }
      }
    });
    expect(negative.capture.lastRegion?.x).toBe(-1200);
    expect(negative.capture.lastRegion?.y).toBe(-40);
  });
});
