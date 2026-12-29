import { posix } from 'node:path';

export type AutostartMode = 'off' | 'tray' | 'window';

/**
 * Build the XDG autostart desktop entry used on Linux. AppImage builds must
 * point at the AppImage file rather than the temporary mounted binary.
 */
export function buildLinuxAutostartEntry(execPath: string, mode: Exclude<AutostartMode, 'off'>): string {
  const escaped = execPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const args = mode === 'tray' ? ' --hidden' : '';
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Snapleaf',
    'Comment=Local-first screenshot and screen recording studio',
    `Exec="${escaped}"${args}`,
    'Terminal=false',
    'Categories=Graphics;Utility;',
    'X-GNOME-Autostart-enabled=true',
    ''
  ].join('\n');
}

export function linuxAutostartPath(homeDir: string): string {
  return posix.join(homeDir, '.config', 'autostart', 'snapleaf.desktop');
}
