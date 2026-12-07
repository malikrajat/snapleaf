import { describe, expect, it } from 'vitest';
import { eventToAccelerator, isModifierOnly } from './hotkey';

function keyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...overrides
  } as KeyboardEvent;
}

describe('eventToAccelerator', () => {
  it('combines PrintScreen with modifiers tracked from earlier keydowns', () => {
    const event = keyEvent({ key: 'PrintScreen', code: 'PrintScreen' });
    expect(eventToAccelerator(event, new Set(['Control']))).toBe('Control+PrintScreen');
    expect(eventToAccelerator(event, new Set(['Control', 'Alt']))).toBe('Control+Alt+PrintScreen');
  });

  it('uses modifier flags on the event when they are present', () => {
    const event = keyEvent({ key: 'PrintScreen', code: 'PrintScreen', altKey: true });
    expect(eventToAccelerator(event, new Set(['Control']))).toBe('Control+Alt+PrintScreen');
  });

  it('recognizes PrintScreen from its physical code or legacy key name', () => {
    expect(eventToAccelerator(keyEvent({ key: 'Unidentified', code: 'PrintScreen' }))).toBe(
      'PrintScreen'
    );
    expect(eventToAccelerator(keyEvent({ key: 'Snapshot' }))).toBe('PrintScreen');
    expect(eventToAccelerator(keyEvent({ key: 'Print' }))).toBe('PrintScreen');
  });

  it('does not turn a modifier press or release into a shortcut', () => {
    expect(eventToAccelerator(keyEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull();
    expect(eventToAccelerator(keyEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
    expect(isModifierOnly(keyEvent({ key: 'Alt', code: 'AltLeft' }))).toBe(true);
    expect(isModifierOnly(keyEvent({ key: 'PrintScreen', code: 'PrintScreen' }))).toBe(false);
  });

  it('uses physical codes for navigation keys so every layout can record them', () => {
    expect(
      eventToAccelerator(keyEvent({ key: 'Unidentified', code: 'PageUp', ctrlKey: true }))
    ).toBe('Control+PageUp');
    expect(eventToAccelerator(keyEvent({ key: 'Unidentified', code: 'Home' }))).toBe('Home');
    expect(eventToAccelerator(keyEvent({ key: 'Unidentified', code: 'PageDown' }))).toBe('PageDown');
    expect(eventToAccelerator(keyEvent({ key: 'Unidentified', code: 'End' }))).toBe('End');
  });

  it('keeps mapping letters, digits, function keys, and escape', () => {
    expect(eventToAccelerator(keyEvent({ key: 'a', code: 'KeyA', ctrlKey: true }))).toBe('Control+A');
    expect(eventToAccelerator(keyEvent({ key: '5', code: 'Digit5', shiftKey: true }))).toBe('Shift+5');
    expect(eventToAccelerator(keyEvent({ key: 'F12', code: 'F12' }))).toBe('F12');
    expect(eventToAccelerator(keyEvent({ key: 'Escape', code: 'Escape' }))).toBeNull();
  });
});
