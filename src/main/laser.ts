import { screen, type BrowserWindow } from 'electron';
import { uIOhook, UiohookKey, type UiohookKeyboardEvent, type UiohookMouseEvent } from 'uiohook-napi';
import { laserKeyByCode } from '../shared/laser';
import type { Settings } from '../shared/settings';
import { IPC, type LaserEvent } from '../shared/types';
import type { WindowManager } from './windows';
import { log } from './logger';
import { WindowsKeyStateProbe, resolveVirtualKeys } from './key-state';

type LaserSettings = Settings['laser'];

/** Extra time after the fade so the last segment is fully transparent before hiding. */
const HIDE_GRACE_MS = 200;
/** A pause longer than this separates two laser trails instead of joining them. */
const STROKE_GAP_MS = 450;
/** Check the physical chord while active so a missed key-up cannot leave a stuck overlay. */
const WATCHDOG_INTERVAL_MS = 80;

/** One rectangle covering every display, in device-independent pixels. */
function allDisplaysBounds(): Electron.Rectangle {
  const bounds = screen.getAllDisplays().map((display) => display.bounds);
  const left = Math.min(...bounds.map((item) => item.x));
  const top = Math.min(...bounds.map((item) => item.y));
  const right = Math.max(...bounds.map((item) => item.x + item.width));
  const bottom = Math.max(...bounds.map((item) => item.y + item.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Map a stored DOM key chord to the native keycodes uiohook reports. */
function resolveNativeHotkey(codes: readonly string[]): number[] | null {
  const keys: number[] = [];
  for (const code of codes) {
    const option = laserKeyByCode(code);
    const keycode = option
      ? (UiohookKey as Record<string, number | undefined>)[option.native]
      : undefined;
    if (typeof keycode !== 'number') return null;
    if (!keys.includes(keycode)) keys.push(keycode);
  }
  return keys.length > 0 ? keys : null;
}

function sameHotkey(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((key) => b.includes(key));
}

/**
 * Laser pointer: while the configured chord is held, a transparent overlay
 * paints temporary strokes over every display. The overlay window is always
 * click-through; stroke points come from the global input hook, so the layer
 * never claims or blocks the mouse in the app underneath.
 *
 * Activation uses global low-level keyboard hooks, so it works regardless of
 * which app has focus. The window is created and rendered at startup; arming
 * only toggles visibility, which keeps the transition immediate.
 */
export class LaserService {
  private started = false;
  private suspended = false;
  private hotkey: number[] = [];
  private hotkeyCodes: string[] = [];
  private virtualKeys: number[] = [];
  private config: LaserSettings | null = null;
  private active = false;
  /** The chord went down during a region capture, so this press is ignored. */
  private blocked = false;
  private pressed = new Set<number>();
  private drawing = false;
  private lastMoveAt = 0;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private probe: WindowsKeyStateProbe | null = null;
  private probeStarting = false;
  private probeUnavailable = false;
  private probeWarned = false;
  private probePending = false;

  constructor(
    private readonly windows: WindowManager,
    private readonly isCapturing: () => boolean
  ) {
    uIOhook.on('keydown', (event) => this.handleKey(event, true));
    uIOhook.on('keyup', (event) => this.handleKey(event, false));
    // Drawing uses the same global hook as activation so it still works when
    // the focused window has captured the mouse or Chromium drops pointer
    // events. Coordinates are converted to the overlay's local space here.
    uIOhook.on('mousemove', (event) => this.handleMouseMove(event));
  }

  apply(laser: LaserSettings): void {
    const nextHotkey = laser.enabled ? resolveNativeHotkey(laser.hotkey) : null;
    this.config = laser;
    if (!nextHotkey) {
      this.stop();
      return;
    }
    if (this.active && !sameHotkey(this.hotkey, nextHotkey)) {
      this.deactivate({ immediate: true, clearPressed: true });
    }
    this.hotkey = nextHotkey;
    this.hotkeyCodes = laser.hotkey.filter((code) => Boolean(laserKeyByCode(code)));
    this.virtualKeys = resolveVirtualKeys(this.hotkeyCodes) ?? [];
    if (!this.started) {
      try {
        uIOhook.start();
        this.started = true;
      } catch (error) {
        this.hotkey = [];
        this.hotkeyCodes = [];
        this.virtualKeys = [];
        log.error('Laser pointer could not start input hooks', { error: String(error) });
        return;
      }
    }
    this.startWatchdog();
    // Create the window ahead of time so the first stroke is never lost while it loads.
    const win = this.windows.ensureLaser(allDisplaysBounds());
    if (this.active) this.sendConfig(win);
  }

  /** Call after display changes so the laser window keeps covering every screen. */
  refreshWindow(): void {
    if (this.hotkey.length === 0) return;
    const win = this.windows.ensureLaser(allDisplaysBounds());
    if (!this.active) return;
    // The window may have been replaced, so re-arm the fresh one.
    this.clearHideTimer();
    this.drawing = true;
    this.lastMoveAt = performance.now();
    this.send(win, { type: 'clear' });
    this.sendConfig(win);
    this.windows.setLaserInputCaptured(false);
    win.showInactive();
    this.send(win, { type: 'down', ...this.localPoint(win) });
  }

  /** Pause activation while a shortcut recorder is capturing keys. */
  suspend(): void {
    this.suspended = true;
    this.pressed.clear();
    this.blocked = false;
    this.deactivate({ immediate: true, clearPressed: true });
    this.hideWindow();
  }

  resume(): void {
    this.suspended = false;
    this.pressed.clear();
    this.blocked = false;
  }

  stop(): void {
    this.clearHideTimer();
    this.active = false;
    this.drawing = false;
    this.lastMoveAt = 0;
    this.hotkey = [];
    this.hotkeyCodes = [];
    this.virtualKeys = [];
    this.pressed.clear();
    this.blocked = false;
    this.stopWatchdog();
    this.probeUnavailable = false;
    this.probeWarned = false;
    this.hideWindow();
    if (this.started) {
      try {
        uIOhook.stop();
      } catch (error) {
        log.warn('Laser pointer hooks did not stop cleanly', { error: String(error) });
      }
      this.started = false;
    }
  }

  dispose(): void {
    this.stop();
  }

  private startWatchdog(): void {
    if (this.watchdog || process.platform !== 'win32') return;
    this.watchdog = setInterval(() => {
      void this.watchdogTick();
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopProbe(): void {
    this.probe?.stop();
    this.probe = null;
    this.probeStarting = false;
    this.probePending = false;
  }

  private stopWatchdog(): void {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.stopProbe();
    this.probeUnavailable = false;
    this.probeWarned = false;
  }

  private async watchdogTick(): Promise<void> {
    if (
      process.platform !== 'win32' ||
      !this.active ||
      this.suspended ||
      this.virtualKeys.length === 0 ||
      this.probeUnavailable
    ) {
      return;
    }
    if (!this.probe) this.probe = new WindowsKeyStateProbe();
    if (!this.probe.isReady()) {
      if (this.probeStarting) return;
      this.probeStarting = true;
      try {
        const ok = await this.probe.start();
        if (!ok) {
          this.probeUnavailable = true;
          if (!this.probeWarned) {
            this.probeWarned = true;
            log.warn('Laser key watchdog is unavailable; relying on input-hook release', {
              reason: 'physical key-state helper could not start'
            });
          }
        }
      } catch (error) {
        this.probeUnavailable = true;
        if (!this.probeWarned) {
          this.probeWarned = true;
          log.warn('Laser key watchdog failed', { error: String(error) });
        }
      } finally {
        this.probeStarting = false;
      }
      return;
    }
    if (this.probePending) return;
    this.probePending = true;
    try {
      const down = await this.probe.check(this.virtualKeys);
      if (down === false && this.active && !this.suspended) {
        log.warn('Laser pointer chord is no longer physically down; releasing overlay', {
          codes: [...this.hotkeyCodes]
        });
        this.deactivate({ immediate: true, clearPressed: true });
      }
    } catch (error) {
      log.warn('Laser key watchdog check failed', { error: String(error) });
    } finally {
      this.probePending = false;
    }
  }

  private handleKey(event: UiohookKeyboardEvent, down: boolean): void {
    if (this.suspended || this.hotkey.length === 0) return;
    if (down) {
      this.pressed.add(event.keycode);
    } else {
      this.pressed.delete(event.keycode);
    }

    const chordDown = this.hotkey.every((key) => this.pressed.has(key));
    if (down) {
      if (!chordDown) {
        this.blocked = false;
        return;
      }
      // Key auto-repeat keeps sending keydown; only the first one arms.
      if (this.active || this.blocked) return;
      if (this.isCapturing()) {
        this.blocked = true;
        return;
      }
      this.activate();
      return;
    }

    // Releasing any key in the chord immediately ends the active stroke; the
    // trail fades out and the click-through window hides after the fade.
    if (this.active && !chordDown) this.deactivate();
    if (!chordDown) this.blocked = false;
  }

  private handleMouseMove(_event: UiohookMouseEvent): void {
    if (!this.active || this.suspended) return;
    const win = this.windows.getLaser();
    if (!win || !win.isVisible()) return;

    const now = performance.now();
    if (this.drawing && now - this.lastMoveAt > STROKE_GAP_MS) {
      this.send(win, { type: 'up' });
      this.drawing = false;
    }

    const point = this.localPoint(win);
    if (!this.drawing) {
      this.drawing = true;
      this.send(win, { type: 'down', ...point });
    } else {
      this.send(win, { type: 'move', ...point });
    }
    this.lastMoveAt = now;
  }

  private activate(): void {
    const config = this.config;
    if (!config) return;
    const win = this.windows.ensureLaser(allDisplaysBounds());
    this.clearHideTimer();
    this.active = true;
    this.drawing = true;
    this.lastMoveAt = performance.now();
    this.send(win, { type: 'clear' });
    this.sendConfig(win);
    // The laser is rendered from the global input hook; keep the window
    // click-through at all times so it can never trap desktop input.
    this.windows.setLaserInputCaptured(false);
    win.showInactive();
    // Show a dot immediately when the chord is pressed, even before movement.
    this.send(win, { type: 'down', ...this.localPoint(win) });
  }

  private deactivate(options: { immediate?: boolean; clearPressed?: boolean } = {}): void {
    if (!this.active) {
      if (options.immediate) this.hideWindow();
      return;
    }
    this.active = false;
    this.drawing = false;
    this.lastMoveAt = 0;
    // Release the PowerShell key-state helper as soon as the laser is idle; it
    // is respawned lazily on the next activation if the hook misses a release.
    this.stopProbe();
    if (options.clearPressed) this.pressed.clear();
    const win = this.windows.getLaser();
    if (win) {
      // End any in-progress stroke and let normal input through immediately,
      // even while the remaining line fades out.
      this.send(win, { type: 'up' });
      this.windows.setLaserInputCaptured(false);
    }
    if (options.immediate) {
      this.hideWindow();
      return;
    }
    this.scheduleHide();
  }

  private hideWindow(): void {
    this.clearHideTimer();
    this.drawing = false;
    this.lastMoveAt = 0;
    const win = this.windows.getLaser();
    if (!win) return;
    this.send(win, { type: 'clear' });
    this.windows.setLaserInputCaptured(false);
    win.hide();
  }

  private sendConfig(win: BrowserWindow | null): void {
    const config = this.config;
    if (!win || !config) return;
    this.send(win, {
      type: 'config',
      color: config.color,
      width: config.width,
      fadeMs: config.fadeSeconds * 1000
    });
  }

  private scheduleHide(): void {
    this.clearHideTimer();
    const delay = (this.config?.fadeSeconds ?? 0) * 1000 + HIDE_GRACE_MS;
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.hideWindow();
    }, delay);
  }

  private clearHideTimer(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private localPoint(win: BrowserWindow): { x: number; y: number } {
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    return { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  }

  private send(win: BrowserWindow, event: LaserEvent): void {
    if (!win.isDestroyed()) win.webContents.send(IPC.laserEvent, event);
  }
}
