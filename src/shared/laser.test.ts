import { describe, expect, it } from 'vitest';
import {
  formatLaserHotkey,
  isValidLaserHotkey,
  normalizeLaserHotkey,
  sortLaserHotkey
} from './laser';

describe('laser hotkeys', () => {
  it('accepts multi-key chords with a safe key', () => {
    expect(isValidLaserHotkey(['ControlLeft', 'MetaLeft', 'KeyZ'])).toBe(true);
    expect(isValidLaserHotkey(['ShiftLeft', 'KeyZ'])).toBe(true);
    expect(isValidLaserHotkey(['F8'])).toBe(true);
    expect(isValidLaserHotkey(['ControlLeft'])).toBe(true);
  });

  it('rejects chords that could fire while typing', () => {
    expect(isValidLaserHotkey([])).toBe(false);
    expect(isValidLaserHotkey(['KeyZ'])).toBe(false);
    expect(isValidLaserHotkey(['KeyZ', 'KeyX'])).toBe(false);
    expect(isValidLaserHotkey(['ControlLeft', 'ControlLeft'])).toBe(false);
    expect(isValidLaserHotkey(['ControlLeft', 'NotAKey'])).toBe(false);
    expect(isValidLaserHotkey(['ControlLeft', 'ShiftLeft', 'AltLeft', 'MetaLeft', 'KeyZ'])).toBe(false);
  });

  it('normalizes stored values and falls back to the default', () => {
    expect(normalizeLaserHotkey(undefined)).toEqual(['ControlLeft']);
    expect(normalizeLaserHotkey('F8')).toEqual(['F8']);
    expect(normalizeLaserHotkey(['KeyA'])).toEqual(['ControlLeft']);
    expect(normalizeLaserHotkey(['KeyZ', 'MetaLeft', 'ControlLeft'])).toEqual([
      'ControlLeft',
      'MetaLeft',
      'KeyZ'
    ]);
  });

  it('orders modifiers before the main key and formats labels', () => {
    expect(sortLaserHotkey(['KeyZ', 'MetaLeft', 'ControlLeft'])).toEqual([
      'ControlLeft',
      'MetaLeft',
      'KeyZ'
    ]);
    expect(formatLaserHotkey(['KeyZ', 'MetaLeft', 'ControlLeft'])).toBe('Ctrl + Win + Z');
    expect(formatLaserHotkey(['F8'])).toBe('F8');
  });
});
