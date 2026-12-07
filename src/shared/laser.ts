/**
 * Keys that can be part of the laser activation chord. `native` is a property
 * name of `UiohookKey` in uiohook-napi, and `code` is the DOM KeyboardEvent.code
 * stored in settings.
 *
 * The laser is held on by a chord rather than a single key, so letters and
 * digits are allowed as long as the chord also contains a safe key (a modifier,
 * a function key, or Insert). A chord is order-independent: Ctrl+Win+Z fires
 * whether Z is pressed before or after the modifiers.
 */
export interface LaserKeyOption {
  /** DOM KeyboardEvent.code stored in settings. */
  code: string;
  /** Human-readable name shown in the settings UI. */
  label: string;
  /** Property name of `UiohookKey` in uiohook-napi. */
  native: string;
}

export const MAX_LASER_HOTKEY_KEYS = 4;

const MODIFIER_KEYS: LaserKeyOption[] = [
  { code: 'ControlLeft', label: 'Ctrl', native: 'Ctrl' },
  { code: 'ControlRight', label: 'Right Ctrl', native: 'CtrlRight' },
  { code: 'ShiftLeft', label: 'Shift', native: 'Shift' },
  { code: 'ShiftRight', label: 'Right Shift', native: 'ShiftRight' },
  { code: 'AltLeft', label: 'Alt', native: 'Alt' },
  { code: 'AltRight', label: 'Right Alt', native: 'AltRight' },
  { code: 'MetaLeft', label: 'Win', native: 'Meta' },
  { code: 'MetaRight', label: 'Right Win', native: 'MetaRight' }
];

const FUNCTION_KEYS: LaserKeyOption[] = Array.from({ length: 24 }, (_, index) => ({
  code: `F${index + 1}`,
  label: `F${index + 1}`,
  native: `F${index + 1}`
}));

const LETTER_KEYS: LaserKeyOption[] = Array.from({ length: 26 }, (_, index) => {
  const letter = String.fromCharCode(65 + index);
  return { code: `Key${letter}`, label: letter, native: letter };
});

const DIGIT_KEYS: LaserKeyOption[] = Array.from({ length: 10 }, (_, index) => ({
  code: `Digit${index}`,
  label: String(index),
  native: String(index)
}));

const SPECIAL_KEYS: LaserKeyOption[] = [
  { code: 'Insert', label: 'Insert', native: 'Insert' },
  { code: 'Delete', label: 'Delete', native: 'Delete' },
  { code: 'Home', label: 'Home', native: 'Home' },
  { code: 'End', label: 'End', native: 'End' },
  { code: 'PageUp', label: 'Page Up', native: 'PageUp' },
  { code: 'PageDown', label: 'Page Down', native: 'PageDown' },
  { code: 'ArrowLeft', label: 'Left', native: 'ArrowLeft' },
  { code: 'ArrowUp', label: 'Up', native: 'ArrowUp' },
  { code: 'ArrowRight', label: 'Right', native: 'ArrowRight' },
  { code: 'ArrowDown', label: 'Down', native: 'ArrowDown' },
  { code: 'Space', label: 'Space', native: 'Space' },
  { code: 'Enter', label: 'Enter', native: 'Enter' },
  { code: 'Tab', label: 'Tab', native: 'Tab' },
  { code: 'Backquote', label: '`', native: 'Backquote' },
  { code: 'Minus', label: '-', native: 'Minus' },
  { code: 'Equal', label: '=', native: 'Equal' },
  { code: 'BracketLeft', label: '[', native: 'BracketLeft' },
  { code: 'BracketRight', label: ']', native: 'BracketRight' },
  { code: 'Backslash', label: '\\', native: 'Backslash' },
  { code: 'Semicolon', label: ';', native: 'Semicolon' },
  { code: 'Quote', label: "'", native: 'Quote' },
  { code: 'Comma', label: ',', native: 'Comma' },
  { code: 'Period', label: '.', native: 'Period' },
  { code: 'Slash', label: '/', native: 'Slash' }
];

export const LASER_KEYS: readonly LaserKeyOption[] = [
  ...MODIFIER_KEYS,
  ...FUNCTION_KEYS,
  ...LETTER_KEYS,
  ...DIGIT_KEYS,
  ...SPECIAL_KEYS
];

const KEYS_BY_CODE = new Map(LASER_KEYS.map((option) => [option.code, option]));

/**
 * Keys that are safe to use by themselves. A lone letter, digit, or punctuation
 * key would arm the laser while the user types, so those need a modifier.
 */
const SAFE_ALONE_CODES = new Set<string>([
  ...MODIFIER_KEYS.map((option) => option.code),
  ...FUNCTION_KEYS.map((option) => option.code),
  'Insert'
]);

export const DEFAULT_LASER_HOTKEY: readonly string[] = ['ControlLeft'];

export function laserKeyByCode(code: string): LaserKeyOption | undefined {
  return KEYS_BY_CODE.get(code);
}

/**
 * A valid chord has one to four distinct supported keys and at least one safe
 * key, which keeps an accidental keystroke from taking over the pointer.
 */
export function isValidLaserHotkey(codes: unknown): codes is string[] {
  if (!Array.isArray(codes) || codes.length === 0 || codes.length > MAX_LASER_HOTKEY_KEYS) return false;
  const seen = new Set<string>();
  let safe = false;
  for (const code of codes) {
    if (typeof code !== 'string' || seen.has(code) || !laserKeyByCode(code)) return false;
    seen.add(code);
    if (SAFE_ALONE_CODES.has(code)) safe = true;
  }
  return safe;
}

/** Put modifiers first, then keep the remaining keys in press order. */
export function sortLaserHotkey(codes: readonly string[]): string[] {
  const modifierRank = new Map(MODIFIER_KEYS.map((option, index) => [option.code, index]));
  return codes
    .map((code, index) => ({ code, index }))
    .sort((a, b) => {
      const rankA = modifierRank.get(a.code) ?? Number.MAX_SAFE_INTEGER;
      const rankB = modifierRank.get(b.code) ?? Number.MAX_SAFE_INTEGER;
      return rankA - rankB || a.index - b.index;
    })
    .map((entry) => entry.code);
}

/**
 * Validate a stored chord, migrating the old single-key `holdKey` value that
 * settings used before chords were supported. Invalid values fall back to the
 * default so the laser can never arm from a stray letter press.
 */
export function normalizeLaserHotkey(value: unknown): string[] {
  const raw = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const codes: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || codes.includes(item) || !laserKeyByCode(item)) continue;
    codes.push(item);
    if (codes.length === MAX_LASER_HOTKEY_KEYS) break;
  }
  const sorted = sortLaserHotkey(codes);
  return isValidLaserHotkey(sorted) ? sorted : [...DEFAULT_LASER_HOTKEY];
}

function displayLabel(option: LaserKeyOption): string {
  if (option.native !== 'Meta' && option.native !== 'MetaRight') return option.label;
  const navigatorLike = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  const isMac = /Mac/i.test(navigatorLike?.userAgent ?? '');
  return isMac ? (option.native === 'MetaRight' ? 'Right Cmd' : 'Cmd') : option.label;
}

export function formatLaserHotkey(codes: readonly string[]): string {
  return sortLaserHotkey(codes)
    .map((code) => {
      const option = laserKeyByCode(code);
      return option ? displayLabel(option) : code;
    })
    .join(' + ');
}
