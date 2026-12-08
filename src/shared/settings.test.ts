import { describe, expect, it } from 'vitest';
import {
  createDefaultSettings,
  isBarePrintScreen,
  normalizeSettings,
  usesBarePrintScreen
} from './settings';
import { DEFAULT_UPDATE_FEED } from './update';

describe('normalizeSettings', () => {
  it('fills missing values from defaults', () => {
    const settings = normalizeSettings({});
    expect(settings.general.theme).toBe('system');
    expect(settings.general.startup).toBe('tray');
    expect(settings.hotkeys.capture.accelerator).toBe('PrintScreen');
    expect(settings.capture.takeOverPrintScreen).toBe(true);
  });

  it('preserves an explicit PrintScreen takeover choice', () => {
    expect(normalizeSettings({ capture: { takeOverPrintScreen: false } }).capture.takeOverPrintScreen).toBe(false);
    expect(normalizeSettings({ capture: { takeOverPrintScreen: true } }).capture.takeOverPrintScreen).toBe(true);
    expect(normalizeSettings({ capture: { takeOverPrintScreen: 'yes' } }).capture.takeOverPrintScreen).toBe(true);
  });

  it('detects which shortcuts compete for the bare Print Screen key', () => {
    const settings = createDefaultSettings();
    expect(isBarePrintScreen('PrintScreen')).toBe(true);
    expect(isBarePrintScreen(' print screen ')).toBe(true);
    expect(isBarePrintScreen('Control+PrintScreen')).toBe(false);
    expect(usesBarePrintScreen(settings)).toBe(true);

    settings.hotkeys.capture = { enabled: false, accelerator: 'PrintScreen' };
    expect(usesBarePrintScreen(settings)).toBe(false);

    settings.hotkeys.capture = { enabled: true, accelerator: 'Alt+Shift+PrintScreen' };
    expect(usesBarePrintScreen(settings)).toBe(false);
  });

  it('validates laser pointer settings', () => {
    const defaults = normalizeSettings({});
    expect(defaults.laser).toEqual({
      enabled: true,
      hotkey: ['ControlLeft'],
      color: '#ff3b30',
      width: 4,
      fadeSeconds: 1.5
    });

    const bad = normalizeSettings({ laser: { hotkey: ['KeyA'], color: 'red', width: 500, fadeSeconds: 0 } });
    expect(bad.laser.hotkey).toEqual(['ControlLeft']);
    expect(bad.laser.color).toBe('#ff3b30');
    expect(bad.laser.width).toBe(30);
    expect(bad.laser.fadeSeconds).toBe(0.2);

    expect(normalizeSettings({ laser: { hotkey: ['KeyZ', 'MetaLeft', 'ControlLeft'], color: '#00FF00' } }).laser).toMatchObject({
      hotkey: ['ControlLeft', 'MetaLeft', 'KeyZ'],
      color: '#00ff00'
    });
  });

  it('migrates the legacy single laser hold key', () => {
    expect(normalizeSettings({ laser: { holdKey: 'F8' } }).laser.hotkey).toEqual(['F8']);
    expect(normalizeSettings({ laser: { holdKey: 'KeyA' } }).laser.hotkey).toEqual(['ControlLeft']);
  });

  it('upgrades the retired default update feed without touching a custom one', () => {
    expect(
      normalizeSettings({
        updates: { feedUrl: 'https://rajatmalik.dev/snapleaf/latest.json' }
      }).updates.feedUrl
    ).toBe(DEFAULT_UPDATE_FEED);

    const custom = 'https://updates.example.com/latest.json';
    expect(normalizeSettings({ updates: { feedUrl: custom } }).updates.feedUrl).toBe(custom);
  });

  it('clamps numeric fields and rejects bad enums', () => {
    const settings = normalizeSettings({
      save: { jpegQuality: -10 },
      general: { theme: 'neon', startup: 'always' }
    });
    expect(settings.save.jpegQuality).toBe(30);
    expect(settings.general.theme).toBe('system');
    expect(settings.general.startup).toBe('tray');
  });

  it('keeps the chosen Windows startup mode', () => {
    expect(normalizeSettings({ general: { startup: 'off' } }).general.startup).toBe('off');
    expect(normalizeSettings({ general: { startup: 'window' } }).general.startup).toBe('window');
  });

  it('validates the stored selection', () => {
    const valid = normalizeSettings({
      capture: { lastRegion: { displayId: 2, x: 10, y: 20, width: 300, height: 200 } }
    });
    expect(valid.capture.lastRegion).toEqual({ displayId: 2, x: 10, y: 20, width: 300, height: 200 });
    const invalid = normalizeSettings({ capture: { lastRegion: { x: 'nope' } } });
    expect(invalid.capture.lastRegion).toBeNull();
  });

  it('returns a fresh default object', () => {
    const a = createDefaultSettings();
    const b = createDefaultSettings();
    a.general.theme = 'dark';
    expect(b.general.theme).toBe('system');
  });
});
