import { describe, expect, it } from 'vitest';
import { parseDataUrl } from './data-url';
import { applyBlockDelta } from '../shared/delta';
import { normalizeRecordingSettings, parseSrtCaptions } from '../shared/recording';
import { normalizeSettings, TOOL_IDS } from '../shared/settings';
import { parseUpdateManifest } from '../shared/update';

function makeGenerator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomString(next: () => number, maxLength = 96): string {
  const alphabet =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<>/\\:;[]{}()\'" \t\n\r\u0000\u001fé中العربية😀';
  const length = Math.floor(next() * maxLength);
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out += alphabet[Math.floor(next() * alphabet.length)];
  }
  return out;
}

function randomValue(next: () => number, depth = 0): unknown {
  const pick = Math.floor(next() * (depth > 2 ? 5 : 8));
  if (pick === 0) return null;
  if (pick === 1) return next() > 0.5;
  if (pick === 2) return (next() - 0.5) * 1e9;
  if (pick === 3) return randomString(next, 40);
  if (pick === 4) return undefined;
  if (pick === 5) {
    const array = [];
    for (let index = 0; index < Math.floor(next() * 5); index += 1) {
      array.push(randomValue(next, depth + 1));
    }
    return array;
  }
  if (pick === 6) {
    return {
      version: randomValue(next, depth + 1),
      url: randomString(next, 60),
      name: randomString(next, 30)
    };
  }
  const object: Record<string, unknown> = {};
  for (let index = 0; index < Math.floor(next() * 5); index += 1) {
    object[randomString(next, 12)] = randomValue(next, depth + 1);
  }
  return object;
}

describe('security input fuzzing', () => {
  it('keeps data URL parsing bounded for arbitrary payloads', () => {
    const next = makeGenerator(0x5a17c0de);
    for (let index = 0; index < 400; index += 1) {
      const payload =
        index % 3 === 0
          ? `data:image/${next() > 0.5 ? 'png' : 'jpeg'};base64,${randomString(next, 200)}`
          : randomString(next, 200);
      try {
        const parsed = parseDataUrl(payload);
        expect(['image/png', 'image/jpeg']).toContain(parsed.mime);
        expect(parsed.buffer.byteLength).toBeGreaterThan(0);
        expect(parsed.buffer.byteLength).toBeLessThanOrEqual(64 * 1024 * 1024);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });

  it('never crashes or returns malformed releases for arbitrary update feeds', () => {
    const next = makeGenerator(0x1234abcd);
    for (let index = 0; index < 300; index += 1) {
      const release = parseUpdateManifest(randomValue(next), '7.2.0');
      if (!release) continue;
      expect(typeof release.version).toBe('string');
      expect(typeof release.downloadUrl).toBe('string');
      expect(Array.isArray(release.assets)).toBe(true);
      for (const asset of release.assets) {
        expect(typeof asset.url).toBe('string');
        expect(asset.url.startsWith('http')).toBe(true);
        if (asset.sha256 !== undefined) {
          expect(asset.sha256 === null || /^[0-9a-f]{64}$/.test(asset.sha256)).toBe(true);
        }
      }
    }
  });

  it('bounds parsed caption cues from arbitrary subtitle text', () => {
    const next = makeGenerator(0x0badf00d);
    for (let index = 0; index < 300; index += 1) {
      const cues = parseSrtCaptions(randomString(next, 600));
      expect(Array.isArray(cues)).toBe(true);
      for (const cue of cues) {
        expect(Number.isFinite(cue.startMs)).toBe(true);
        expect(Number.isFinite(cue.endMs)).toBe(true);
        expect(cue.endMs).toBeGreaterThan(cue.startMs);
        expect(cue.text.length).toBeGreaterThan(0);
      }
    }
  });

  it('rejects corrupt delta patches with controlled errors', () => {
    const next = makeGenerator(0x7777aaaa);
    const oldData = new Uint8Array(128).map((_, i) => i);
    for (let index = 0; index < 300; index += 1) {
      const bytes = new Uint8Array(Math.floor(next() * 160));
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(next() * 256);
      if (index % 2 === 0 && bytes.length >= 4) {
        bytes[0] = 0x53;
        bytes[1] = 0x4c;
        bytes[2] = 0x44;
        bytes[3] = 0x31;
      }
      try {
        const result = applyBlockDelta(oldData, bytes);
        expect(result).toBeInstanceOf(Uint8Array);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });

  it('normalizes arbitrary settings JSON into a valid typed object', () => {
    const next = makeGenerator(0xfeedbeef);
    for (let index = 0; index < 200; index += 1) {
      const settings = normalizeSettings(randomValue(next));
      expect(['system', 'light', 'dark', 'contrast']).toContain(settings.general.theme);
      expect(['off', 'tray', 'window']).toContain(settings.general.startup);
      expect(typeof settings.general.crashReports).toBe('boolean');
      expect(TOOL_IDS).toContain(settings.editor.defaultTool);
      expect(settings.editor.defaultWidth).toBeGreaterThanOrEqual(1);
      expect(settings.editor.defaultWidth).toBeLessThanOrEqual(40);
      const recording = normalizeRecordingSettings(randomValue(next));
      expect(recording.cameraPosition).toMatch(/^(top-left|top-right|bottom-left|bottom-right)$/);
      expect(typeof recording.captionLanguage).toBe('string');
    }
  });
});
