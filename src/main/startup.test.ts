import { describe, expect, it } from 'vitest';
import { shouldStartHidden } from './startup';

describe('hidden launch detection', () => {
  it('honours --hidden on Windows and Linux', () => {
    expect(
      shouldStartHidden({
        argv: ['Snapleaf.exe', '--hidden'],
        platform: 'win32',
        startup: 'tray',
        openedAtLogin: false
      })
    ).toBe(true);
    expect(
      shouldStartHidden({
        argv: ['snapleaf'],
        platform: 'linux',
        startup: 'tray',
        openedAtLogin: false
      })
    ).toBe(false);
  });

  it('hides macOS login launches only when the tray startup mode is selected', () => {
    expect(
      shouldStartHidden({
        argv: ['Snapleaf'],
        platform: 'darwin',
        startup: 'tray',
        openedAtLogin: true
      })
    ).toBe(true);
    expect(
      shouldStartHidden({
        argv: ['Snapleaf'],
        platform: 'darwin',
        startup: 'window',
        openedAtLogin: true
      })
    ).toBe(false);
    expect(
      shouldStartHidden({
        argv: ['Snapleaf'],
        platform: 'darwin',
        startup: 'tray',
        openedAtLogin: false
      })
    ).toBe(false);
  });
});
