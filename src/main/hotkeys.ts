import { globalShortcut } from 'electron';
import type { HotkeyStatus } from '../shared/types';
import { isBarePrintScreen, type Settings } from '../shared/settings';
import type { SettingsStore } from './settings-store';
import { log } from './logger';

type HotkeyId = keyof Settings['hotkeys'];
type Action = () => void;

export interface HotkeyApplyContext {
  /** The registry still says Windows Snipping Tool owns a bare Print Screen press. */
  systemOwnsPrintScreen?: boolean;
  /** The user asked Snapleaf to take the key over, so the error can explain a restart. */
  printScreenTakeover?: boolean;
}

const LABELS: Record<HotkeyId, string> = {
  capture: 'Capture region',
  fullscreenSave: 'Save full screen',
  quickCopy: 'Copy full screen',
  annotate: 'Live annotation'
};

const MODIFIER_TOKENS = new Set([
  'command',
  'cmd',
  'control',
  'ctrl',
  'commandorcontrol',
  'cmdorctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta'
]);

const NAMED_KEYS = new Set([
  'plus',
  'space',
  'spacebar',
  'tab',
  'capslock',
  'numlock',
  'scrolllock',
  'backspace',
  'delete',
  'del',
  'insert',
  'ins',
  'return',
  'enter',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'escape',
  'esc',
  'volumeup',
  'volumedown',
  'volumemute',
  'medianexttrack',
  'mediaprevioustrack',
  'mediastop',
  'mediaplaypause',
  'printscreen',
  'prtsc',
  'snapshot',
  'num0',
  'num1',
  'num2',
  'num3',
  'num4',
  'num5',
  'num6',
  'num7',
  'num8',
  'num9',
  'numdec',
  'numadd',
  'numsub',
  'nummult',
  'numdiv',
  'numlock'
]);

function normalizeAcceleratorForDuplicateCheck(accelerator: string): string {
  return accelerator.toLowerCase().replace(/\s+/g, '');
}

function isKnownKeyToken(token: string): boolean {
  if (token.length === 1) return true;
  const lower = token.toLowerCase();
  if (NAMED_KEYS.has(lower)) return true;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return true;
  return false;
}

/**
 * Returns a friendly validation message before Electron tries to register an
 * accelerator. Structural mistakes are common while typing a shortcut and are
 * otherwise reported as a generic "already used" error.
 */
function validateAccelerator(accelerator: string): string | null {
  const parts = accelerator
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return 'Choose a shortcut';
  let keyCount = 0;
  for (const part of parts) {
    if (MODIFIER_TOKENS.has(part.toLowerCase())) continue;
    keyCount += 1;
    if (!isKnownKeyToken(part)) return `Unsupported key: ${part}`;
  }
  if (keyCount === 0) return 'Choose a key for this shortcut';
  if (keyCount > 1) return 'This shortcut has more than one key';
  return null;
}

export class HotkeyManager {
  private statuses: HotkeyStatus[] = [];
  private suspended = false;

  constructor(
    private readonly settings: SettingsStore,
    private readonly actions: Record<HotkeyId, Action>,
    private readonly onChange: (statuses: HotkeyStatus[]) => void
  ) {}

  apply(context: HotkeyApplyContext = {}): HotkeyStatus[] {
    // Settings auto-saves can land while the recorder is listening. Do not
    // take the keys back until the recorder explicitly resumes.
    if (this.suspended) return this.getStatuses();
    globalShortcut.unregisterAll();
    const settings = this.settings.get();
    const used = new Map<string, HotkeyId>();
    const statuses: HotkeyStatus[] = [];

    for (const id of Object.keys(settings.hotkeys) as HotkeyId[]) {
      const binding = settings.hotkeys[id];
      const accel = binding.accelerator.trim();
      if (!binding.enabled) {
        statuses.push({ id, accelerator: accel, enabled: false, registered: false });
        continue;
      }
      if (!accel) {
        statuses.push({ id, accelerator: accel, enabled: true, registered: false, error: 'Choose a shortcut' });
        continue;
      }
      const validationError = validateAccelerator(accel);
      if (validationError) {
        statuses.push({
          id,
          accelerator: accel,
          enabled: true,
          registered: false,
          error: validationError
        });
        continue;
      }
      const usedKey = normalizeAcceleratorForDuplicateCheck(accel);
      if (isBarePrintScreen(accel) && context.systemOwnsPrintScreen) {
        used.set(usedKey, id);
        statuses.push({
          id,
          accelerator: accel,
          enabled: true,
          registered: false,
          error: context.printScreenTakeover
            ? 'Windows still owns PrintScreen. Sign out or restart once after enabling the takeover.'
            : 'Windows is using PrintScreen for Snipping Tool. Enable “Take over Print Screen” or choose another shortcut.'
        });
        continue;
      }
      const other = used.get(usedKey);
      if (other) {
        statuses.push({
          id,
          accelerator: accel,
          enabled: true,
          registered: false,
          error: `Also assigned to ${LABELS[other]}`
        });
        continue;
      }
      try {
        const registered = globalShortcut.register(accel, this.actions[id]);
        if (registered) {
          used.set(usedKey, id);
          statuses.push({ id, accelerator: accel, enabled: true, registered: true });
        } else {
          statuses.push({
            id,
            accelerator: accel,
            enabled: true,
            registered: false,
            error: 'This shortcut is already used by another app'
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        statuses.push({
          id,
          accelerator: accel,
          enabled: true,
          registered: false,
          error: `This shortcut could not be registered: ${message}`
        });
      }
    }

    this.statuses = statuses;
    for (const status of statuses) {
      if (status.enabled && !status.registered) {
        log.warn('Hotkey was not registered', status);
      }
    }
    this.onChange(statuses);
    return statuses;
  }

  getStatuses(): HotkeyStatus[] {
    return [...this.statuses];
  }

  /** Temporarily release every global shortcut while the recorder listens. */
  suspend(): void {
    this.suspended = true;
    globalShortcut.unregisterAll();
  }

  resume(context: HotkeyApplyContext = {}): HotkeyStatus[] {
    this.suspended = false;
    return this.apply(context);
  }

  dispose(): void {
    globalShortcut.unregisterAll();
  }
}
