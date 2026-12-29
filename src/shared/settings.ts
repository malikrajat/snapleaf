import { DEFAULT_UPDATE_FEED, migrateUpdateFeed } from './update';
import { normalizeLanguage } from './i18n';
import { DEFAULT_LASER_HOTKEY, normalizeLaserHotkey } from './laser';
import { DEFAULT_RECORDING_SETTINGS, normalizeRecordingSettings, type RecordingSettings } from './recording';

export type ThemeMode = 'system' | 'light' | 'dark' | 'contrast';
/** off: not started with Windows; tray: started hidden in the notification area; window: started with the home window open. */
export type StartupMode = 'off' | 'tray' | 'window';
export const STARTUP_MODES: readonly StartupMode[] = ['off', 'tray', 'window'];
export type ImageFormat = 'png' | 'jpeg';
export type ToolId =
  | 'select'
  | 'pen'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'marker'
  | 'text'
  | 'step'
  | 'blur'
  | 'dim'
  | 'spotlight'
  | 'eraser'
  | 'crop';

export type EditorRedactionMode = 'pixelate' | 'blur';

/** A reusable colour, stroke, font and redaction profile for the full editor. */
export interface EditorPreset {
  id: string;
  name: string;
  color: string;
  width: number;
  fontSize: number;
  fontFamily: string;
  fill: boolean;
  rounded: boolean;
  dashed: boolean;
  redactionMode: EditorRedactionMode;
  redactionStrength: number;
}

/** Tools available in the transparent live-annotation layer. */
export type LiveAnnotateTool =
  | 'pointer'
  | 'select'
  | 'magnifier'
  | 'laser'
  | 'pen'
  | 'highlighter'
  | 'pixelEraser'
  | 'eraser'
  | 'line'
  | 'curve'
  | 'curvedArrow'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'text'
  | 'note'
  | 'step'
  | 'emoji'
  | 'reaction'
  | 'eyedropper';

export const LIVE_ANNOTATE_TOOLS: readonly LiveAnnotateTool[] = [
  'pointer',
  'select',
  'magnifier',
  'laser',
  'pen',
  'highlighter',
  'pixelEraser',
  'eraser',
  'line',
  'curve',
  'curvedArrow',
  'arrow',
  'rect',
  'ellipse',
  'triangle',
  'diamond',
  'text',
  'note',
  'step',
  'emoji',
  'reaction',
  'eyedropper'
];

export const LIVE_ANNOTATE_TOOL_LABELS: Record<LiveAnnotateTool, string> = {
  pointer: 'Pointer',
  select: 'Select and move',
  magnifier: 'Magnifier',
  laser: 'Laser pointer',
  pen: 'Pen',
  highlighter: 'Highlighter',
  pixelEraser: 'Pixel eraser',
  eraser: 'Object eraser',
  line: 'Line',
  curve: 'Curved line',
  curvedArrow: 'Curved arrow',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  triangle: 'Triangle',
  diamond: 'Diamond',
  text: 'Text',
  note: 'Sticky note / callout',
  step: 'Numbered step',
  emoji: 'Emoji stamp',
  reaction: 'Emoji reaction',
  eyedropper: 'Eyedropper'
};

/** DOM KeyboardEvent.code defaults; every one can be changed in Settings. */
export const DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS: Record<LiveAnnotateTool, string> = {
  pointer: 'KeyV',
  select: 'KeyS',
  magnifier: 'KeyG',
  laser: 'KeyK',
  pen: 'KeyP',
  highlighter: 'KeyH',
  pixelEraser: 'KeyQ',
  eraser: 'KeyE',
  line: 'KeyL',
  curve: 'KeyU',
  curvedArrow: 'KeyC',
  arrow: 'KeyA',
  rect: 'KeyR',
  ellipse: 'KeyO',
  triangle: 'KeyT',
  diamond: 'KeyD',
  text: 'KeyX',
  note: 'KeyN',
  step: 'Digit1',
  emoji: 'KeyM',
  reaction: 'KeyJ',
  eyedropper: 'KeyI'
};

export type LiveAnnotateHoldTool = 'pointer' | 'laser' | 'eraser';

export interface LiveAnnotateHoldKeys {
  pointer: string;
  laser: string;
  eraser: string;
}

export const DEFAULT_LIVE_ANNOTATE_HOLD_KEYS: LiveAnnotateHoldKeys = {
  pointer: 'Space',
  laser: 'Backquote',
  eraser: 'KeyZ'
};

export type LiveAnnotateToolbarPosition = 'top' | 'bottom' | 'left' | 'right';
export type LiveAnnotateLaserMode = 'line' | 'dot' | 'comet';
export const LIVE_ANNOTATE_CLICK_EFFECTS = ['ring', 'ripple', 'dot'] as const;
export type LiveAnnotateClickEffect = (typeof LIVE_ANNOTATE_CLICK_EFFECTS)[number];
export type LiveAnnotateSnapshotDestination =
  | 'gallery'
  | 'folder'
  | 'file'
  | 'both'
  | 'clipboard'
  | 'clipboard-gallery';
export type LiveAnnotateSnapshotFormat = 'png' | 'jpeg';
/** clear: drawings are discarded; hide: drawings come back next time; ask: show a choice. */
export type LiveAnnotateCloseBehavior = 'clear' | 'hide' | 'ask';
/** Screen dim quick presets (fractions of the 0-0.6 dim range). */
export const LIVE_ANNOTATE_DIM_PRESETS = [0, 0.1, 0.2, 0.3] as const;

export interface LiveAnnotateSettings {
  enabled: boolean;
  defaultTool: LiveAnnotateTool;
  toolShortcuts: Record<LiveAnnotateTool, string>;
  holdKeys: LiveAnnotateHoldKeys;
  /** Pen, line, arrow, rectangle, ellipse, text and click-ring colour. */
  color: string;
  width: number;
  highlighterColor: string;
  /** Rendered width of a highlighter stroke. */
  highlighterWidth: number;
  textSize: number;
  textBold: boolean;
  textBackground: boolean;
  textOutline: boolean;
  noteColor: string;
  shapeFill: boolean;
  shapeDashed: boolean;
  emoji: string;
  toolbarPosition: LiveAnnotateToolbarPosition;
  /** 0.8–1.5 scale for the floating toolbar, its pill and popovers. */
  toolbarScale: number;
  /** 0.35–1 opacity of the toolbar, pill and popovers. */
  toolbarOpacity: number;
  /** Collapse to the pill after this many idle seconds; 0 never auto-hides. */
  autoHideToolbarSeconds: number;
  compactToolbar: boolean;
  startCollapsed: boolean;
  showSystemCursor: boolean;
  showPointerRing: boolean;
  highContrastToolbar: boolean;
  showClicks: boolean;
  clickEffect: LiveAnnotateClickEffect;
  /** Tools that show the click highlight; omit a tool to disable it there. */
  clickEffectTools: LiveAnnotateTool[];
  /** 0 is fully transparent; 0.6 is a strong dim. */
  dimOpacity: number;
  /** How long after the last change drawings are cleared; 0 never clears. */
  autoClearSeconds: number;
  laserMode: LiveAnnotateLaserMode;
  magnifierSize: number;
  magnifierZoom: number;
  /** Show the floating toolbar on every connected display at once. */
  toolbarOnEveryMonitor: boolean;
  /** Move the floating toolbar to the display under the pointer automatically. */
  toolbarFollowMouse: boolean;
  /** Keep the live ink layer visible and captured while a screen recording runs. */
  includeInRecording: boolean;
  /** Reduce click, laser and reaction animations for motion-sensitive viewers. */
  reduceMotion: boolean;
  snapshotDestination: LiveAnnotateSnapshotDestination;
  snapshotFormat: LiveAnnotateSnapshotFormat;
  closeBehavior: LiveAnnotateCloseBehavior;
}

/** Settings the toolbar remembers from the last live session. */
export type LiveAnnotateRememberPatch = Partial<
  Pick<
    LiveAnnotateSettings,
    | 'defaultTool'
    | 'color'
    | 'width'
    | 'highlighterColor'
    | 'highlighterWidth'
    | 'textSize'
    | 'textBold'
    | 'textBackground'
    | 'textOutline'
    | 'noteColor'
    | 'shapeFill'
    | 'shapeDashed'
    | 'emoji'
    | 'showClicks'
    | 'clickEffect'
    | 'clickEffectTools'
    | 'dimOpacity'
    | 'autoClearSeconds'
    | 'laserMode'
    | 'magnifierSize'
    | 'magnifierZoom'
    | 'showPointerRing'
    | 'toolbarOnEveryMonitor'
    | 'toolbarFollowMouse'
    | 'includeInRecording'
    | 'reduceMotion'
  >
>;

export interface HotkeyBinding {
  enabled: boolean;
  accelerator: string;
}

export interface LastRegion {
  displayId: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  version: number;
  general: {
    theme: ThemeMode;
    language: string;
    /** How Snapleaf starts with Windows. */
    startup: StartupMode;
    notifications: boolean;
    singleClickTray: boolean;
    /** Write opt-in local crash reports when a renderer/main error occurs. */
    crashReports: boolean;
  };
  capture: {
    includeCursor: boolean;
    keepSelection: boolean;
    lastRegion: LastRegion | null;
    copyImageAfterCapture: boolean;
    playSound: boolean;
    dimOpacity: number;
    takeOverPrintScreen: boolean;
  };
  editor: {
    defaultTool: ToolId;
    defaultColor: string;
    defaultWidth: number;
    showLabels: boolean;
    fontFamily: string;
    presets: EditorPreset[];
  };
  save: {
    directory: string;
    filenamePattern: string;
    format: ImageFormat;
    jpegQuality: number;
    optimizePng: boolean;
    openFolderAfterSave: boolean;
  };
  hotkeys: {
    capture: HotkeyBinding;
    fullscreenSave: HotkeyBinding;
    quickCopy: HotkeyBinding;
    annotate: HotkeyBinding;
  };
  proxy: {
    mode: 'system' | 'none' | 'manual';
    server: string;
  };
  laser: {
    enabled: boolean;
    /** DOM KeyboardEvent.code values that must all be held to arm the laser. */
    hotkey: string[];
    color: string;
    width: number;
    /** Seconds before each stroke has fully faded out. */
    fadeSeconds: number;
  };
  annotate: LiveAnnotateSettings;
  recording: RecordingSettings;
  updates: {
    checkOnLaunch: boolean;
    feedUrl: string;
    skippedVersion: string | null;
    remindAfter: number | null;
  };
}

export const TOOL_IDS: ToolId[] = [
  'select',
  'pen',
  'line',
  'arrow',
  'rect',
  'ellipse',
  'marker',
  'text',
  'step',
  'blur',
  'dim',
  'spotlight',
  'eraser',
  'crop'
];

export const DEFAULT_EDITOR_PRESETS: readonly EditorPreset[] = [
  {
    id: 'preset_teaching',
    name: 'Teaching',
    color: '#ff3b30',
    width: 4,
    fontSize: 28,
    fontFamily: 'system-ui, sans-serif',
    fill: false,
    rounded: true,
    dashed: false,
    redactionMode: 'pixelate',
    redactionStrength: 8
  },
  {
    id: 'preset_demo',
    name: 'Demo',
    color: '#ffcc00',
    width: 6,
    fontSize: 32,
    fontFamily: 'system-ui, sans-serif',
    fill: true,
    rounded: true,
    dashed: false,
    redactionMode: 'blur',
    redactionStrength: 12
  },
  {
    id: 'preset_review',
    name: 'Review',
    color: '#007aff',
    width: 3,
    fontSize: 22,
    fontFamily: '"Segoe UI", sans-serif',
    fill: false,
    rounded: false,
    dashed: true,
    redactionMode: 'pixelate',
    redactionStrength: 6
  }
];

export const COLOR_SWATCHES = [
  '#ff3b30',
  '#ff9500',
  '#ffcc00',
  '#34c759',
  '#00c7be',
  '#32ade6',
  '#007aff',
  '#5856d6',
  '#af52de',
  '#ff2d55',
  '#ffffff',
  '#111111'
];

export const FONT_STACKS = [
  { label: 'System', value: 'system-ui, sans-serif' },
  { label: 'Segoe UI', value: '"Segoe UI", sans-serif' },
  { label: 'Arial', value: 'Arial, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Consolas', value: 'Consolas, monospace' }
];

export function createDefaultSettings(): Settings {
  return {
    version: 1,
    general: {
      theme: 'system',
      language: 'en',
      startup: 'tray',
      notifications: true,
      singleClickTray: true,
      crashReports: false
    },
    capture: {
      includeCursor: false,
      keepSelection: true,
      lastRegion: null,
      copyImageAfterCapture: false,
      playSound: false,
      dimOpacity: 0.58,
      takeOverPrintScreen: true
    },
    editor: {
      defaultTool: 'pen',
      defaultColor: '#ff3b30',
      defaultWidth: 4,
      showLabels: true,
      fontFamily: 'system-ui, sans-serif',
      presets: DEFAULT_EDITOR_PRESETS.map((preset) => ({ ...preset }))
    },
    save: {
      directory: '',
      filenamePattern: 'Snapleaf_{yyyy}-{MM}-{dd}_{HH}-{mm}-{ss}',
      format: 'png',
      jpegQuality: 90,
      optimizePng: true,
      openFolderAfterSave: false
    },
    hotkeys: {
      capture: { enabled: true, accelerator: 'PrintScreen' },
      fullscreenSave: { enabled: false, accelerator: 'Alt+Shift+PrintScreen' },
      quickCopy: { enabled: false, accelerator: 'Alt+Shift+C' },
      annotate: { enabled: true, accelerator: 'Alt+Shift+A' }
    },
    proxy: {
      mode: 'system',
      server: ''
    },
    laser: {
      enabled: true,
      hotkey: [...DEFAULT_LASER_HOTKEY],
      color: '#ff3b30',
      width: 4,
      fadeSeconds: 1.5
    },
    annotate: {
      enabled: true,
      defaultTool: 'pen',
      toolShortcuts: { ...DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS },
      holdKeys: { ...DEFAULT_LIVE_ANNOTATE_HOLD_KEYS },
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
    },
    recording: { ...DEFAULT_RECORDING_SETTINGS },
    updates: {
      checkOnLaunch: true,
      feedUrl: DEFAULT_UPDATE_FEED,
      skippedVersion: null,
      remindAfter: null
    }
  };
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asString(value: unknown, fallback: string, max = 2048): string {
  return typeof value === 'string' && value.length <= max ? value : fallback;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function asHexColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
}

function asToolList(value: unknown, fallback: readonly LiveAnnotateTool[]): LiveAnnotateTool[] {
  if (!Array.isArray(value)) return [...fallback];
  const allowed = new Set(
    value.filter(
      (item): item is LiveAnnotateTool =>
        typeof item === 'string' && LIVE_ANNOTATE_TOOLS.includes(item as LiveAnnotateTool)
    )
  );
  return LIVE_ANNOTATE_TOOLS.filter((tool) => allowed.has(tool));
}

function asEmoji(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 16
    ? value.trim()
    : fallback;
}

function asKeyCode(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^[A-Za-z0-9]{1,32}$/.test(trimmed) ? trimmed : fallback;
}

function asToolShortcuts(value: unknown): Record<LiveAnnotateTool, string> {
  const raw = asRecord(value);
  const used = new Set<string>();
  const shortcuts = {} as Record<LiveAnnotateTool, string>;
  const fallbackPool = [
    'KeyY', 'KeyU', 'KeyF', 'KeyW', 'KeyB', 'Digit2', 'Digit3', 'Digit4', 'Digit5',
    'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'F13', 'F14', 'F15', 'F16'
  ];
  for (const tool of LIVE_ANNOTATE_TOOLS) {
    let code = asKeyCode(raw[tool], DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS[tool]);
    if (used.has(code)) code = DEFAULT_LIVE_ANNOTATE_TOOL_SHORTCUTS[tool];
    if (used.has(code)) {
      code = fallbackPool.find((candidate) => !used.has(candidate)) ?? code;
    }
    used.add(code);
    shortcuts[tool] = code;
  }
  return shortcuts;
}

function asHoldKeys(value: unknown): LiveAnnotateHoldKeys {
  const raw = asRecord(value);
  const pointer = asKeyCode(raw.pointer, DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.pointer);
  let laser = asKeyCode(raw.laser, DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.laser);
  let eraser = asKeyCode(raw.eraser, DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.eraser);
  if (laser === pointer) laser = DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.laser;
  if (eraser === pointer || eraser === laser) eraser = DEFAULT_LIVE_ANNOTATE_HOLD_KEYS.eraser;
  return { pointer, laser, eraser };
}

function asEditorPresets(value: unknown, fallback: readonly EditorPreset[]): EditorPreset[] {
  if (!Array.isArray(value)) return fallback.map((preset) => ({ ...preset }));
  const used = new Set<string>();
  const presets: EditorPreset[] = [];
  for (const item of value.slice(0, 24)) {
    const raw = asRecord(item);
    const name = asString(raw.name, '', 40).trim();
    if (!name) continue;
    let id =
      typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(raw.id.trim())
        ? raw.id.trim()
        : `preset_${presets.length + 1}`;
    while (used.has(id)) id = `${id}_${presets.length + 1}`;
    used.add(id);
    presets.push({
      id,
      name,
      color: asHexColor(raw.color, '#ff3b30'),
      width: asNumber(raw.width, 4, 1, 40),
      fontSize: asNumber(raw.fontSize, 24, 8, 160),
      fontFamily: asString(raw.fontFamily, 'system-ui, sans-serif', 120).trim() || 'system-ui, sans-serif',
      fill: asBoolean(raw.fill, false),
      rounded: asBoolean(raw.rounded, false),
      dashed: asBoolean(raw.dashed, false),
      redactionMode: asEnum(raw.redactionMode, ['pixelate', 'blur'] as const, 'pixelate'),
      redactionStrength: asNumber(raw.redactionStrength, 8, 2, 20)
    });
  }
  return presets;
}

function asNullableVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(trimmed) ? trimmed.slice(0, 80) : null;
}

function asTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value > 0 && value < 4102444800000 ? Math.round(value) : null;
}

function asFeedUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024) return fallback;
  try {
    const parsed = new URL(migrateUpdateFeed(value));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

function asHotkey(value: unknown, fallback: HotkeyBinding): HotkeyBinding {
  const raw = asRecord(value);
  return {
    enabled: asBoolean(raw.enabled, fallback.enabled),
    accelerator: asString(raw.accelerator, fallback.accelerator, 120)
  };
}

function asLastRegion(value: unknown): LastRegion | null {
  if (!isRecord(value)) return null;
  const displayId = asNumber(
    value.displayId,
    Number.NaN,
    -Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER
  );
  const x = asNumber(value.x, Number.NaN, -1e6, 1e6);
  const y = asNumber(value.y, Number.NaN, -1e6, 1e6);
  const width = asNumber(value.width, Number.NaN, 1, 100000);
  const height = asNumber(value.height, Number.NaN, 1, 100000);
  if (![displayId, x, y, width, height].every(Number.isFinite)) return null;
  return { displayId: Math.round(displayId), x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Merge unknown persisted JSON into a complete, validated Settings object. */
export function normalizeSettings(input: unknown): Settings {
  const defaults = createDefaultSettings();
  const raw = asRecord(input);
  const general = asRecord(raw.general);
  const capture = asRecord(raw.capture);
  const editor = asRecord(raw.editor);
  const save = asRecord(raw.save);
  const hotkeys = asRecord(raw.hotkeys);
  const proxy = asRecord(raw.proxy);
  const laser = asRecord(raw.laser);
  const annotate = asRecord(raw.annotate);
  const recording = asRecord(raw.recording);
  const updates = asRecord(raw.updates);
  // Older settings stored a single hold key; accept it so upgrades keep working.
  const storedLaserHotkey = laser.hotkey !== undefined ? laser.hotkey : laser.holdKey;

  return {
    version: 1,
    general: {
      theme: asEnum(
        general.theme,
        ['system', 'light', 'dark', 'contrast'] as const,
        defaults.general.theme
      ),
      language: normalizeLanguage(general.language),
      startup: asEnum(general.startup, STARTUP_MODES, defaults.general.startup),
      notifications: asBoolean(general.notifications, defaults.general.notifications),
      singleClickTray: asBoolean(general.singleClickTray, defaults.general.singleClickTray),
      crashReports: asBoolean(general.crashReports, defaults.general.crashReports)
    },
    capture: {
      includeCursor: asBoolean(capture.includeCursor, defaults.capture.includeCursor),
      keepSelection: asBoolean(capture.keepSelection, defaults.capture.keepSelection),
      lastRegion: asLastRegion(capture.lastRegion),
      copyImageAfterCapture: asBoolean(capture.copyImageAfterCapture, defaults.capture.copyImageAfterCapture),
      playSound: asBoolean(capture.playSound, defaults.capture.playSound),
      dimOpacity: asNumber(capture.dimOpacity, defaults.capture.dimOpacity, 0.15, 0.9),
      takeOverPrintScreen: asBoolean(capture.takeOverPrintScreen, defaults.capture.takeOverPrintScreen)
    },
    editor: {
      defaultTool: asEnum(editor.defaultTool, TOOL_IDS, defaults.editor.defaultTool),
      defaultColor: asString(editor.defaultColor, defaults.editor.defaultColor, 32),
      defaultWidth: asNumber(editor.defaultWidth, defaults.editor.defaultWidth, 1, 40),
      showLabels: asBoolean(editor.showLabels, defaults.editor.showLabels),
      fontFamily: asString(editor.fontFamily, defaults.editor.fontFamily, 120),
      presets: asEditorPresets(editor.presets, defaults.editor.presets)
    },
    save: {
      directory: asString(save.directory, defaults.save.directory, 1024),
      filenamePattern: asString(save.filenamePattern, defaults.save.filenamePattern, 160),
      format: asEnum(save.format, ['png', 'jpeg'] as const, defaults.save.format),
      jpegQuality: asNumber(save.jpegQuality, defaults.save.jpegQuality, 30, 100),
      optimizePng: asBoolean(save.optimizePng, defaults.save.optimizePng),
      openFolderAfterSave: asBoolean(save.openFolderAfterSave, defaults.save.openFolderAfterSave)
    },
    hotkeys: {
      capture: asHotkey(hotkeys.capture, defaults.hotkeys.capture),
      fullscreenSave: asHotkey(hotkeys.fullscreenSave, defaults.hotkeys.fullscreenSave),
      quickCopy: asHotkey(hotkeys.quickCopy, defaults.hotkeys.quickCopy),
      annotate: asHotkey(hotkeys.annotate, defaults.hotkeys.annotate)
    },
    proxy: {
      mode: asEnum(proxy.mode, ['system', 'none', 'manual'] as const, defaults.proxy.mode),
      server: asString(proxy.server, defaults.proxy.server, 512)
    },
    laser: {
      enabled: asBoolean(laser.enabled, defaults.laser.enabled),
      hotkey: normalizeLaserHotkey(storedLaserHotkey),
      color: asHexColor(laser.color, defaults.laser.color),
      width: asNumber(laser.width, defaults.laser.width, 1, 30),
      fadeSeconds: asNumber(laser.fadeSeconds, defaults.laser.fadeSeconds, 0.2, 10)
    },
    annotate: {
      enabled: asBoolean(annotate.enabled, defaults.annotate.enabled),
      defaultTool: asEnum(annotate.defaultTool, LIVE_ANNOTATE_TOOLS, defaults.annotate.defaultTool),
      toolShortcuts: asToolShortcuts(annotate.toolShortcuts),
      holdKeys: asHoldKeys(annotate.holdKeys),
      color: asHexColor(annotate.color, defaults.annotate.color),
      width: asNumber(annotate.width, defaults.annotate.width, 1, 30),
      highlighterColor: asHexColor(annotate.highlighterColor, defaults.annotate.highlighterColor),
      highlighterWidth: asNumber(annotate.highlighterWidth, defaults.annotate.highlighterWidth, 4, 60),
      textSize: asNumber(annotate.textSize, defaults.annotate.textSize, 10, 120),
      textBold: asBoolean(annotate.textBold, defaults.annotate.textBold),
      textBackground: asBoolean(annotate.textBackground, defaults.annotate.textBackground),
      textOutline: asBoolean(annotate.textOutline, defaults.annotate.textOutline),
      noteColor: asHexColor(annotate.noteColor, defaults.annotate.noteColor),
      shapeFill: asBoolean(annotate.shapeFill, defaults.annotate.shapeFill),
      shapeDashed: asBoolean(annotate.shapeDashed, defaults.annotate.shapeDashed),
      emoji: asEmoji(annotate.emoji, defaults.annotate.emoji),
      toolbarPosition: asEnum(
        annotate.toolbarPosition,
        ['top', 'bottom', 'left', 'right'] as const,
        defaults.annotate.toolbarPosition
      ),
      toolbarScale: asNumber(annotate.toolbarScale, defaults.annotate.toolbarScale, 0.8, 1.5),
      toolbarOpacity: asNumber(annotate.toolbarOpacity, defaults.annotate.toolbarOpacity, 0.35, 1),
      autoHideToolbarSeconds: asNumber(
        annotate.autoHideToolbarSeconds,
        defaults.annotate.autoHideToolbarSeconds,
        0,
        30
      ),
      compactToolbar: asBoolean(annotate.compactToolbar, defaults.annotate.compactToolbar),
      startCollapsed: asBoolean(annotate.startCollapsed, defaults.annotate.startCollapsed),
      showSystemCursor: asBoolean(annotate.showSystemCursor, defaults.annotate.showSystemCursor),
      showPointerRing: asBoolean(annotate.showPointerRing, defaults.annotate.showPointerRing),
      highContrastToolbar: asBoolean(
        annotate.highContrastToolbar,
        defaults.annotate.highContrastToolbar
      ),
      showClicks: asBoolean(annotate.showClicks, defaults.annotate.showClicks),
      clickEffect: asEnum(
        annotate.clickEffect,
        LIVE_ANNOTATE_CLICK_EFFECTS,
        defaults.annotate.clickEffect
      ),
      clickEffectTools: asToolList(annotate.clickEffectTools, defaults.annotate.clickEffectTools),
      dimOpacity: asNumber(annotate.dimOpacity, defaults.annotate.dimOpacity, 0, 0.6),
      autoClearSeconds: asNumber(
        annotate.autoClearSeconds,
        defaults.annotate.autoClearSeconds,
        0,
        3600
      ),
      laserMode: asEnum(
        annotate.laserMode,
        ['line', 'dot', 'comet'] as const,
        defaults.annotate.laserMode
      ),
      magnifierSize: asNumber(annotate.magnifierSize, defaults.annotate.magnifierSize, 80, 220),
      magnifierZoom: asNumber(annotate.magnifierZoom, defaults.annotate.magnifierZoom, 1.5, 5),
      toolbarOnEveryMonitor: asBoolean(
        annotate.toolbarOnEveryMonitor,
        defaults.annotate.toolbarOnEveryMonitor
      ),
      toolbarFollowMouse: asBoolean(
        annotate.toolbarFollowMouse,
        defaults.annotate.toolbarFollowMouse
      ),
      includeInRecording: asBoolean(
        annotate.includeInRecording,
        defaults.annotate.includeInRecording
      ),
      reduceMotion: asBoolean(annotate.reduceMotion, defaults.annotate.reduceMotion),
      snapshotDestination: asEnum(
        annotate.snapshotDestination,
        ['gallery', 'folder', 'file', 'both', 'clipboard', 'clipboard-gallery'] as const,
        defaults.annotate.snapshotDestination
      ),
      snapshotFormat: asEnum(
        annotate.snapshotFormat,
        ['png', 'jpeg'] as const,
        defaults.annotate.snapshotFormat
      ),
      closeBehavior: asEnum(
        annotate.closeBehavior,
        ['clear', 'hide', 'ask'] as const,
        defaults.annotate.closeBehavior
      )
    },
    recording: normalizeRecordingSettings(recording),
    updates: {
      checkOnLaunch: asBoolean(updates.checkOnLaunch, defaults.updates.checkOnLaunch),
      feedUrl: asFeedUrl(updates.feedUrl, defaults.updates.feedUrl),
      skippedVersion: asNullableVersion(updates.skippedVersion),
      remindAfter: asTimestamp(updates.remindAfter)
    }
  };
}

export function hotkeySummary(settings: Settings): string {
  const binding = settings.hotkeys.capture;
  if (!binding.enabled) return 'No capture hotkey';
  return binding.accelerator.replace('CommandOrControl', 'Ctrl').replace('Control', 'Ctrl');
}

/** Electron only receives the bare Print Screen key as `PrintScreen`. */
export function isBarePrintScreen(accelerator: string): boolean {
  return accelerator.trim().replace(/\s+/g, '').toLowerCase() === 'printscreen';
}

/** Windows only reserves the unmodified Print Screen key for Snipping Tool. */
export function usesBarePrintScreen(settings: Settings): boolean {
  return Object.values(settings.hotkeys).some(
    (binding) => binding.enabled && isBarePrintScreen(binding.accelerator)
  );
}
