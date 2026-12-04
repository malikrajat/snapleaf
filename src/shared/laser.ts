/**
 * Keys that can be held to draw with the laser pointer. Only modifiers, function
 * keys, and Insert are offered: holding a letter or digit would draw whenever
 * the user types. `native` is a property name of `UiohookKey` in uiohook-napi.
 */
export interface LaserKeyOption {
  /** DOM KeyboardEvent.code, stored in settings. */
  code: string;
  label: string;
  native: string;
}

const FUNCTION_KEYS: LaserKeyOption[] = Array.from({ length: 12 }, (_, index) => ({
  code: `F${index + 1}`,
  label: `F${index + 1}`,
  native: `F${index + 1}`
}));

export const LASER_KEYS: readonly LaserKeyOption[] = [
  { code: 'ControlLeft', label: 'Left Ctrl', native: 'Ctrl' },
  { code: 'ControlRight', label: 'Right Ctrl', native: 'CtrlRight' },
  { code: 'ShiftLeft', label: 'Left Shift', native: 'Shift' },
  { code: 'ShiftRight', label: 'Right Shift', native: 'ShiftRight' },
  { code: 'AltLeft', label: 'Left Alt', native: 'Alt' },
  { code: 'AltRight', label: 'Right Alt', native: 'AltRight' },
  { code: 'Insert', label: 'Insert', native: 'Insert' },
  ...FUNCTION_KEYS
];

export const DEFAULT_LASER_KEY = 'ControlLeft';

export function laserKeyByCode(code: string): LaserKeyOption | undefined {
  return LASER_KEYS.find((option) => option.code === code);
}
