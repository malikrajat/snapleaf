const SPECIAL: Record<string, string | null> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Escape: null,
  Esc: null,
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  PrintScreen: 'PrintScreen',
  Pause: 'Pause',
  ScrollLock: 'ScrollLock',
  CapsLock: 'CapsLock',
  ContextMenu: 'Menu',
  '+': 'Plus',
  '-': '-',
  '=': '=',
  ',': ',',
  '.': '.',
  '/': '/',
  ';': ';',
  "'": "'",
  '[': '[',
  ']': ']',
  '\\': '\\',
  '`': '`'
};

/**
 * Physical key codes for keys whose DOM `key` can be missing, localized, or
 * inconsistent between keydown and keyup.
 */
const SPECIAL_CODES: Record<string, string | null> = {
  Escape: null,
  PrintScreen: 'PrintScreen',
  Pause: 'Pause',
  ScrollLock: 'ScrollLock',
  ContextMenu: 'Menu',
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Return',
  NumpadEnter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec'
};

const MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta']);

/**
 * Build an Electron accelerator from a key event.
 *
 * Modifiers already held when the event arrives can be passed in separately:
 * Windows does not send a keydown for PrintScreen (only keyup), and the
 * modifier flags on that keyup are not reliable if the user releases Ctrl or
 * Alt before letting go of PrintScreen.
 */
export function eventToAccelerator(
  event: KeyboardEvent,
  heldModifiers: ReadonlySet<string> = new Set()
): string | null {
  if (event.key === 'Escape') return null;
  const parts: string[] = [];
  if (event.ctrlKey || heldModifiers.has('Control')) parts.push('Control');
  if (event.altKey || heldModifiers.has('Alt')) parts.push('Alt');
  if (event.shiftKey || heldModifiers.has('Shift')) parts.push('Shift');
  if (event.metaKey || heldModifiers.has('Meta')) parts.push('Super');

  let key: string | null = null;
  if (
    event.code === 'PrintScreen' ||
    event.key === 'PrintScreen' ||
    event.key === 'Snapshot' ||
    event.key === 'Print'
  ) {
    // Chromium on Windows reports PrintScreen on keyup only. `Snapshot` and
    // `Print` are legacy DOM names used on some platforms and layouts.
    key = 'PrintScreen';
  } else if (event.code.startsWith('Key')) key = event.code.slice(3);
  else if (event.code.startsWith('Digit')) key = event.code.slice(5);
  else if (event.code.startsWith('Numpad') && /^[0-9]$/.test(event.code.slice(6))) key = `num${event.code.slice(6)}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key)) key = event.key;
  else if (event.code in SPECIAL_CODES) key = SPECIAL_CODES[event.code];
  else if (event.key in SPECIAL) key = SPECIAL[event.key];
  else if (event.key.length === 1) key = event.key.toUpperCase();

  if (!key || MODIFIERS.has(event.key)) return null;
  parts.push(key);
  return parts.join('+');
}

export function formatAccelerator(accelerator: string): string {
  if (!accelerator) return 'Not set';
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'Control') return 'Ctrl';
      if (part === 'Command' || part === 'Super') return 'Win';
      if (part === 'PrintScreen') return 'PrtSc';
      if (part === 'Return') return 'Enter';
      return part;
    })
    .join(' + ');
}

export function isModifierOnly(event: KeyboardEvent): boolean {
  return MODIFIERS.has(event.key);
}
