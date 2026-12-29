import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createDefaultSettings } from '../shared/settings';
import { IPC } from '../shared/types';
import { forwardSettingsChanges } from './settings-sync';

describe('settings change forwarding', () => {
  it('broadcasts every SettingsStore change once on the settings channel', () => {
    const store = new EventEmitter();
    const calls: Array<{ channel: string; payload: unknown }> = [];
    forwardSettingsChanges(store, (channel, payload) => calls.push({ channel, payload }));

    const next = createDefaultSettings();
    next.capture.lastRegion = {
      displayId: 7,
      x: 1,
      y: 2,
      width: 30,
      height: 40
    };
    store.emit('changed', next);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ channel: IPC.settingsChanged, payload: next });
  });
});
