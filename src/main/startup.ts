export type StartupChoice = 'off' | 'tray' | 'window';

/**
 * True when the initial Home window should stay hidden.
 *
 * Windows and Linux pass `--hidden` to the executable from the login item.
 * macOS login items ignore custom arguments, so detect a login launch via
 * `wasOpenedAtLogin` and honour the saved "tray" startup choice there.
 */
export function shouldStartHidden(options: {
  argv: readonly string[];
  platform: NodeJS.Platform;
  startup: StartupChoice;
  openedAtLogin: boolean;
}): boolean {
  if (options.argv.includes('--hidden')) return true;
  return (
    options.platform === 'darwin' &&
    options.openedAtLogin &&
    options.startup === 'tray'
  );
}
