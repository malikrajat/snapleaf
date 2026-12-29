import { describe, expect, it } from 'vitest';
import {
  createDefaultSettings,
  DEFAULT_LIVE_ANNOTATE_HOLD_KEYS,
  DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS,
  isBarePrintScreen,
  LIVE_ANNOTATE_TOOLS,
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

  it('validates live annotation settings', () => {
    const defaults = normalizeSettings({});
    expect(defaults.annotate).toEqual({
      enabled: true,
      defaultTool: 'pen',
      toolShortcuts: DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS,
      holdKeys: DEFAULT_LIVE_ANNOTATE_HOLD_KEYS,
      color: '#ff3b30',
      width: 4,
      highlighterColor: '#ffd60a',
      highlighterWidth: 18,
      textSize: 28,
      textBold: false,
      textBackground: false,
      textOutline: false,
      noteColor: '#ffe680',
      shapeFill: false,
      shapeDashed: false,
      emoji: '👍',
      toolbarPosition: 'top',
      toolbarScale: 1,
      toolbarOpacity: 0.93,
      autoHideToolbarSeconds: 0,
      compactToolbar: false,
      startCollapsed: false,
      showSystemCursor: true,
      showPointerRing: true,
      highContrastToolbar: false,
      showClicks: true,
      clickEffect: 'ring',
      clickEffectTools: [...LIVE_ANNOTATE_TOOLS],
      dimOpacity: 0,
      autoClearSeconds: 0,
      laserMode: 'line',
      magnifierSize: 120,
      magnifierZoom: 2.4,
      toolbarOnEveryMonitor: false,
      toolbarFollowMouse: false,
      includeInRecording: false,
      reduceMotion: false,
      snapshotDestination: 'folder',
      snapshotFormat: 'png',
      closeBehavior: 'hide'
    });
    expect(defaults.hotkeys.annotate).toEqual({ enabled: true, accelerator: 'Alt+Shift+A' });

    const bad = normalizeSettings({
      annotate: {
        defaultTool: 'nope',
        color: 'red',
        width: 999,
        highlighterColor: 'yellow',
        highlighterWidth: 1,
        textSize: 999,
        emoji: '',
        toolbarPosition: 'diagonal',
        toolbarScale: 9,
        toolbarOpacity: -1,
        autoHideToolbarSeconds: 99,
        dimOpacity: 5,
        clickEffect: 'laser',
        clickEffectTools: ['pen', 'not-a-tool', 42],
        autoClearSeconds: 99999,
        showPointerRing: 'yes',
        toolbarOnEveryMonitor: 'yes',
        toolbarFollowMouse: 1,
        includeInRecording: null,
        reduceMotion: 'no'
      },
      hotkeys: { annotate: { enabled: false, accelerator: 'F9' } }
    });
    expect(bad.annotate.defaultTool).toBe('pen');
    expect(bad.annotate.color).toBe('#ff3b30');
    expect(bad.annotate.width).toBe(30);
    expect(bad.annotate.highlighterColor).toBe('#ffd60a');
    expect(bad.annotate.highlighterWidth).toBe(4);
    expect(bad.annotate.textSize).toBe(120);
    expect(bad.annotate.emoji).toBe('👍');
    expect(bad.annotate.toolbarPosition).toBe('top');
    expect(bad.annotate.toolbarScale).toBe(1.5);
    expect(bad.annotate.toolbarOpacity).toBe(0.35);
    expect(bad.annotate.autoHideToolbarSeconds).toBe(30);
    expect(bad.annotate.dimOpacity).toBe(0.6);
    expect(bad.annotate.clickEffect).toBe('ring');
    expect(bad.annotate.clickEffectTools).toEqual(['pen']);
    expect(bad.annotate.autoClearSeconds).toBe(3600);
    expect(bad.annotate.showPointerRing).toBe(true);
    expect(bad.annotate.toolbarOnEveryMonitor).toBe(false);
    expect(bad.annotate.toolbarFollowMouse).toBe(false);
    expect(bad.annotate.includeInRecording).toBe(false);
    expect(bad.annotate.reduceMotion).toBe(false);
    expect(bad.hotkeys.annotate).toEqual({ enabled: false, accelerator: 'F9' });

    const phase2 = normalizeSettings({
      annotate: {
        clickEffect: 'ripple',
        clickEffectTools: ['pen', 'step', 'pen', 'bogus'],
        showPointerRing: false,
        autoClearSeconds: 45,
        toolbarOnEveryMonitor: true,
        toolbarFollowMouse: true,
        includeInRecording: true,
        reduceMotion: true,
        snapshotDestination: 'clipboard-gallery'
      }
    });
    expect(phase2.annotate.clickEffect).toBe('ripple');
    expect(phase2.annotate.clickEffectTools).toEqual(['pen', 'step']);
    expect(phase2.annotate.showPointerRing).toBe(false);
    expect(phase2.annotate.autoClearSeconds).toBe(45);
    expect(phase2.annotate.toolbarOnEveryMonitor).toBe(true);
    expect(phase2.annotate.toolbarFollowMouse).toBe(true);
    expect(phase2.annotate.includeInRecording).toBe(true);
    expect(phase2.annotate.reduceMotion).toBe(true);
    expect(phase2.annotate.snapshotDestination).toBe('clipboard-gallery');
    expect(normalizeSettings({ annotate: { snapshotDestination: 'clipboard' } }).annotate.snapshotDestination).toBe('clipboard');
    // An empty tool list is valid and disables every click effect.
    expect(normalizeSettings({ annotate: { clickEffectTools: [] } }).annotate.clickEffectTools).toEqual([]);
    // A non-array falls back to every tool.
    expect(normalizeSettings({ annotate: { clickEffectTools: 'pen' } }).annotate.clickEffectTools).toEqual([...LIVE_ANNOTATE_TOOLS]);

    expect(normalizeSettings({ annotate: { toolbarPosition: 'bottom' } }).annotate.toolbarPosition).toBe('bottom');
    expect(normalizeSettings({ annotate: { toolbarPosition: 'left' } }).annotate.toolbarPosition).toBe('left');
    expect(normalizeSettings({ annotate: { toolbarPosition: 'right' } }).annotate.toolbarPosition).toBe('right');
    expect(normalizeSettings({ annotate: { highContrastToolbar: true } }).annotate.highContrastToolbar).toBe(true);
    expect(normalizeSettings({ annotate: { closeBehavior: 'ask' } }).annotate.closeBehavior).toBe('ask');
    expect(normalizeSettings({ annotate: { closeBehavior: 'keep' } }).annotate.closeBehavior).toBe('hide');

    const keys = normalizeSettings({
      annotate: {
        toolShortcuts: { pen: 'KeyA', arrow: 'KeyA', magnifier: '' },
        holdKeys: { pointer: 'Space', laser: 'Space', eraser: 'KeyZ' },
        laserMode: 'sparkle',
        magnifierSize: 999,
        magnifierZoom: 0.5,
        snapshotDestination: 'cloud',
        snapshotFormat: 'webp'
      }
    });
    expect(keys.annotate.toolShortcuts.pen).toBe('KeyA');
    expect(keys.annotate.toolShortcuts.arrow).not.toBe('KeyA');
    expect(keys.annotate.toolShortcuts.magnifier).toBe(DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS.magnifier);
    expect(keys.annotate.holdKeys.pointer).toBe('Space');
    expect(keys.annotate.holdKeys.laser).toBe(DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.laser);
    expect(keys.annotate.laserMode).toBe('line');
    expect(keys.annotate.magnifierSize).toBe(220);
    expect(keys.annotate.magnifierZoom).toBe(1.5);
    expect(keys.annotate.snapshotDestination).toBe('folder');
    expect(keys.annotate.snapshotFormat).toBe('png');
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
    expect(normalizeSettings({ general: { theme: 'contrast', crashReports: true, language: 'ar' } }).general).toMatchObject({
      theme: 'contrast',
      crashReports: true,
      language: 'ar'
    });
    expect(normalizeSettings({ general: { language: 'not-a-locale' } }).general.language).toBe('en');
    expect(normalizeSettings({ general: { crashReports: 'yes' } }).general.crashReports).toBe(false);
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
    // Windows display IDs commonly exceed 1e9; the saved selection must still survive.
    const largeDisplayId = normalizeSettings({
      capture: {
        lastRegion: { displayId: 1254146396, x: 10, y: 20, width: 300, height: 200 }
      }
    });
    expect(largeDisplayId.capture.lastRegion).toEqual({
      displayId: 1254146396,
      x: 10,
      y: 20,
      width: 300,
      height: 200
    });
    const invalid = normalizeSettings({ capture: { lastRegion: { x: 'nope' } } });
    expect(invalid.capture.lastRegion).toBeNull();
  });

  it('validates saved editor presets', () => {
    const defaults = normalizeSettings({});
    expect(defaults.editor.presets.map((preset) => preset.name)).toEqual([
      'Teaching',
      'Demo',
      'Review'
    ]);
    const custom = normalizeSettings({
      editor: {
        presets: [
          {
            id: 'custom_1',
            name: '  Deep blur  ',
            color: '#00FF00',
            width: 99,
            fontSize: 999,
            fontFamily: 'Georgia, serif',
            fill: true,
            rounded: true,
            dashed: 1,
            redactionMode: 'blur',
            redactionStrength: 99
          },
          { id: 'custom_1', name: 'Duplicate id' },
          { name: '' },
          'not-an-object'
        ]
      }
    });
    expect(custom.editor.presets).toHaveLength(2);
    expect(custom.editor.presets[0]).toMatchObject({
      id: 'custom_1',
      name: 'Deep blur',
      color: '#00ff00',
      width: 40,
      fontSize: 160,
      fontFamily: 'Georgia, serif',
      fill: true,
      rounded: true,
      dashed: false,
      redactionMode: 'blur',
      redactionStrength: 20
    });
    expect(custom.editor.presets[1].id).not.toBe('custom_1');
    expect(custom.editor.presets[1].redactionMode).toBe('pixelate');
    // An explicitly empty preset list is kept so users can remove every preset.
    expect(normalizeSettings({ editor: { presets: [] } }).editor.presets).toEqual([]);
  });

  it('returns a fresh default object', () => {
    const a = createDefaultSettings();
    const b = createDefaultSettings();
    a.general.theme = 'dark';
    expect(b.general.theme).toBe('system');
  });
});
