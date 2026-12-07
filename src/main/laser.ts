import { screen, type BrowserWindow } from 'electron';
import { uIOhook, UiohookKey, type UiohookKeyboardEvent, type UiohookMouseEvent } from 'uiohook-napi';
import { laserKeyByCode } from '../shared/laser';
import type { Settings } from '../shared/settings';
import { IPC, type LaserEvent } from '../shared/types';
import type { WindowManager } from './windows';
import { log } from './logger';

type LaserSettings = Settings['laser'];

/** Extra time after the fade so the last segment is fully transparent before hiding. */
const HIDE_GRACE_MS = 200;
/** A pause longer than this separates two laser trails instead of joining them. */
const STROKE_GAP_MS = 450;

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
 * claims the mouse over every display and left-button drags leave a temporary
 * line. While the chord is released the same window is click-through, so normal
 * clicks and text selection continue to work in the app underneath.
 *
 * Activation uses global low-level keyboard hooks, so it works regardless of
 * which app has focus. The window is created and rendered at startup; arming
 * only toggles hit testing and visibility, which keeps the transition immediate.
 */
export class LaserService {
  private started = false;
  private suspended = false;
  private hotkey: number[] = [];
  private config: LaserSettings | null = null;
  private active = false;
  /** The chord went down during a region capture, so this press is ignored. */
  private blocked = false;
  private pressed = new Set<number>();
  private drawing = false;
  private lastMoveAt = 0;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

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
    if (this.active && !sameHotkey(this.hotkey, nextHotkey)) this.deactivate();
    this.hotkey = nextHotkey;
    if (!this.started) {
      try {
        uIOhook.start();
        this.started = true;
      } catch (error) {
        this.hotkey = [];
        log.error('Laser pointer could not start input hooks', { error: String(error) });
        return;
      }
    }
    // Create the window ahead of time so the first stroke is never lost while it loads.
    this.windows.ensureLaser(allDisplaysBounds());
    if (this.active) this.sendConfig(this.windows.getLaser());
  }

  /** Call after display changes so the laser window keeps covering every screen. */
  refreshWindow(): void {
    if (this.hotkey.length === 0) return;
    const win = this.windows.ensureLaser(allDisplaysBounds());
    if (!this.active) return;
    // The window may have been replaced, so re-arm the fresh one.
    this.drawing = false;
    this.lastMoveAt = 0;
    this.send(win, { type: 'clear' });
    this.sendConfig(win);
    this.windows.setLaserInputCaptured(true);
    win.showInactive();
  }

  /** Pause activation while a shortcut recorder is capturing keys. */
  suspend(): void {
    this.suspended = true;
    this.pressed.clear();
    this.blocked = false;
    this.deactivate();
  }

  resume(): void {
    this.suspended = false;
    this.pressed.clear();
    this.blocked = false;
  }

  stop(): void {
    this.deactivate();
    if (this.started) {
      try {
        uIOhook.stop();
      } catch (error) {
        log.warn('Laser pointer hooks did not stop cleanly', { error: String(error) });
      }
      this.started = false;
    }
    this.hotkey = [];
    this.pressed.clear();
    this.blocked = false;
    this.clearHideTimer();
    this.hideWindow();
  }

  dispose(): void {
    this.stop();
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

    // Releasing any key in the chord immediately gives the mouse back.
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
    this.drawing = false;
    this.lastMoveAt = 0;
    this.send(win, { type: 'clear' });
    this.sendConfig(win);
    // Stop passing clicks through before the layer appears, so the first click
    // is claimed by the overlay and cannot select text in the app underneath.
    this.windows.setLaserInputCaptured(true);
    win.showInactive();
  }

  private deactivate(): void {
    if (!this.active) return;
    this.active = false;
    this.drawing = false;
    this.lastMoveAt = 0;
    const win = this.windows.getLaser();
    if (win) {
      // End any in-progress stroke and let normal input through immediately,
      // even while the remaining line fades out.
      this.send(win, { type: 'up' });
      this.windows.setLaserInputCaptured(false);
    }
    this.scheduleHide();
  }

  private hideWindow(): void {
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
