import type { Settings } from '../shared/settings';
import { IPC } from '../shared/types';

interface SettingsChangeSource {
  on(event: 'changed', listener: (settings: Settings) => void): unknown;
}

/**
 * Forwards every SettingsStore mutation to all renderer windows, including
 * changes made by capture, recording and update services that do not go through
 * the settings IPC handler. Keeping this wiring in one place prevents windows
 * from holding stale settings or overwriting newer main-process state.
 */
export function forwardSettingsChanges(
  store: SettingsChangeSource,
  broadcast: (channel: string, payload: Settings) => void
): void {
  store.on('changed', (next) => {
    broadcast(IPC.settingsChanged, next);
  });
}
