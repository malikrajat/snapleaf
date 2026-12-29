import { describe, expect, it } from 'vitest';
import { buildLinuxAutostartEntry, linuxAutostartPath } from './autostart';

describe('Linux autostart', () => {
  it('writes the desktop entry under ~/.config/autostart', () => {
    expect(linuxAutostartPath('/home/rajat')).toBe('/home/rajat/.config/autostart/snapleaf.desktop');
  });

  it('starts in the tray with --hidden and quotes the executable', () => {
    const entry = buildLinuxAutostartEntry('/opt/Snapleaf "Pro"/snapleaf', 'tray');
    expect(entry).toContain('Exec="/opt/Snapleaf \\"Pro\\"/snapleaf" --hidden');
    expect(entry).toContain('X-GNOME-Autostart-enabled=true');
  });

  it('opens the window without --hidden when requested', () => {
    const entry = buildLinuxAutostartEntry('/usr/bin/snapleaf', 'window');
    expect(entry).toContain('Exec="/usr/bin/snapleaf"\n');
    expect(entry).not.toContain('--hidden');
  });
});
