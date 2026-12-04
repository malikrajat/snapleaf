import { screen, type BrowserWindow } from 'electron';
import { uIOhook, UiohookKey, type UiohookKeyboardEvent, type UiohookMouseEvent } from 'uiohook-napi';
import { laserKeyByCode } from '../shared/laser';
import type { Settings } from '../shared/settings';
import { IPC, type LaserEvent } from '../shared/types';
import type { WindowManager } from './windows';
import { log } from './logger';

type LaserSettings = Settings['laser'];

const LEFT_BUTTON = 1;
/** Extra time after the fade so the last segment is fully transparent before hiding. */
const HIDE_GRACE_MS = 200;

/** One rectangle covering every display, in device-independent pixels. */
function allDisplaysBounds(): Electron.Rectangle {
  const bounds = screen.getAllDisplays().map((display) => display.bounds);
  const left = Math.min(...bounds.map((item) => item.x));
  const top = Math.min(...bounds.map((item) => item.y));
  const right = Math.max(...bounds.map((item) => item.x + item.width));
  const bottom = Math.max(...bounds.map((item) => item.y + item.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Laser pointer: while the hold key is down, left-button drags leave a temporary
 * line on screen. The laser window is transparent and click-through, so nothing
 * is dimmed and clicks still reach the app underneath. Drawing is driven by
 * global input hooks, which is why the trail works over any app.
 */
export class LaserService {
  private started = false;
  private keycode: number | null = null;
  private config: LaserSettings | null = null;
  private held = false;
  private drawing = false;
  /** The key went down during a region capture, so this press is ignored. */
  private blocked = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly windows: WindowManager,
    private readonly isCapturing: () => boolean
  ) {
    uIOhook.on('keydown', (event) => this.handleKey(event, true));
    uIOhook.on('keyup', (event) => this.handleKey(event, false));
    uIOhook.on('mousedown', (event) => this.handleMouse(event, 'down'));
    uIOhook.on('mousemove', (event) => this.handleMouse(event, 'move'));
    uIOhook.on('mouseup', (event) => this.handleMouse(event, 'up'));
  }

  apply(laser: LaserSettings): void {
    this.config = laser;
    const option = laserKeyByCode(laser.holdKey);
    const code = option ? (UiohookKey as Record<string, number>)[option.native] : undefined;
    this.keycode = laser.enabled && typeof code === 'number' ? code : null;
    if (this.keycode === null) {
      this.stop();
      return;
    }
    if (!this.started) {
      try {
        uIOhook.start();
        this.started = true;
      } catch (error) {
        this.keycode = null;
        log.error('Laser pointer could not start input hooks', { error: String(error) });
        return;
      }
    }
    // Create the window ahead of time so the first stroke is never lost while it loads.
    this.windows.ensureLaser(allDisplaysBounds());
  }

  /** Call after display changes so the laser window keeps covering every screen. */
  refreshWindow(): void {
    if (this.keycode !== null) this.windows.ensureLaser(allDisplaysBounds());
  }

  stop(): void {
    if (this.started) {
      try {
        uIOhook.stop();
      } catch (error) {
        log.warn('Laser pointer hooks did not stop cleanly', { error: String(error) });
      }
      this.started = false;
    }
    this.held = false;
    this.drawing = false;
    this.blocked = false;
    this.clearHideTimer();
    this.hideWindow();
  }

  private hideWindow(): void {
    const win = this.windows.getLaser();
    if (!win) return;
    this.send(win, { type: 'clear' });
    win.hide();
  }

  dispose(): void {
    this.stop();
  }

  private handleKey(event: UiohookKeyboardEvent, down: boolean): void {
    if (this.keycode === null || this.config === null || event.keycode !== this.keycode) return;
    if (down) {
      // Holding a key auto-repeats keydown events; only the first one starts a stroke session.
      if (this.held) return;
      this.held = true;
      this.blocked = this.isCapturing();
      if (this.blocked) return;
      this.clearHideTimer();
      const win = this.windows.ensureLaser(allDisplaysBounds());
      const config = this.config;
      this.send(win, { type: 'clear' });
      this.send(win, { type: 'config', color: config.color, width: config.width, fadeMs: config.fadeSeconds * 1000 });
      win.showInactive();
      return;
    }
    if (!this.held) return;
    this.held = false;
    if (this.drawing) this.finishStroke();
    if (!this.blocked) this.scheduleHide();
    this.blocked = false;
  }

  private handleMouse(event: UiohookMouseEvent, kind: 'down' | 'move' | 'up'): void {
    if (!this.held || this.blocked) return;
    const win = this.windows.getLaser();
    if (!win) return;
    if (kind === 'down') {
      if (event.button !== LEFT_BUTTON) return;
      this.drawing = true;
      this.send(win, { type: 'down', ...this.localPoint(win) });
    } else if (kind === 'move') {
      if (this.drawing) this.send(win, { type: 'move', ...this.localPoint(win) });
    } else if (event.button === LEFT_BUTTON && this.drawing) {
      this.finishStroke();
    }
  }

  private finishStroke(): void {
    this.drawing = false;
    const win = this.windows.getLaser();
    if (win) this.send(win, { type: 'up' });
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
