import { BrowserWindow, shell, screen } from 'electron';
import { join } from 'node:path';
import { IPC, type DisplayInfo } from '../shared/types';
import { log } from './logger';

function overlayKey(display: DisplayInfo): string {
  const { x, y, width, height } = display.bounds;
  return `${x},${y},${width},${height},${display.scaleFactor}`;
}

const PRELOAD = join(__dirname, '../preload/index.js');
const RENDERER_HTML = join(__dirname, '../renderer/index.html');
const DEV_URL = process.env['ELECTRON_RENDERER_URL'];

function rendererUrl(route: string): string {
  if (DEV_URL) return `${DEV_URL.replace(/\/$/, '')}/#${route}`;
  return `file://${RENDERER_HTML.replaceAll('\\', '/')}#${route}`;
}

function load(win: BrowserWindow, route: string): void {
  if (DEV_URL) {
    void win.loadURL(rendererUrl(route));
  } else {
    void win.loadFile(RENDERER_HTML, { hash: route });
  }
}

function commonOptions(icon: string, overlay = false): Electron.BrowserWindowConstructorOptions {
  return {
    show: false,
    backgroundColor: '#0f1216',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webSecurity: true,
      // Pre-warmed overlay windows stay hidden until a capture is ready. Keep
      // their renderer at full speed so decoding the screenshot never waits on
      // Chromium's hidden-page throttling.
      ...(overlay ? { backgroundThrottling: false } : {})
    }
  };
}

function lockNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current && !url.startsWith('file://') && !url.startsWith(DEV_URL ?? 'http://localhost')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
}

export class WindowManager {
  private home: BrowserWindow | null = null;
  private settings: BrowserWindow | null = null;
  private gallery: BrowserWindow | null = null;
  private editors = new Map<number, BrowserWindow>();
  private overlays = new Map<number, BrowserWindow>();
  private overlayKeys = new Map<number, string>();
  private overlayFailure: (() => void) | null = null;
  private laser: BrowserWindow | null = null;

  constructor(private readonly icon: string) {}

  private create(
    route: string,
    options: Electron.BrowserWindowConstructorOptions,
    kind: 'normal' | 'overlay',
    autoShow = kind === 'normal'
  ): BrowserWindow {
    const win = new BrowserWindow({
      ...commonOptions(this.icon, kind === 'overlay'),
      ...options
    });
    lockNavigation(win);
    if (kind === 'overlay') {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setMenuBarVisibility(false);
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    win.webContents.on('did-fail-load', (_event, code, description, url) => {
      log.error('Window failed to load', { code, description, url });
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      log.error('Window renderer exited', { reason: details.reason, exitCode: details.exitCode });
    });
    if (autoShow) {
      win.once('ready-to-show', () => {
        if (!win.isDestroyed() && !win.isVisible()) win.show();
      });
    }
    load(win, route);
    return win;
  }

  showHome(show = true): BrowserWindow {
    if (this.home && !this.home.isDestroyed()) {
      if (show) {
        if (this.home.isMinimized()) this.home.restore();
        this.home.show();
        this.home.focus();
      }
      return this.home;
    }
    const win = this.create('/home', {
      width: 1180,
      height: 780,
      minWidth: 780,
      minHeight: 580,
      center: true
    }, 'normal', show);
    win.on('closed', () => {
      this.home = null;
    });
    this.home = win;
    return win;
  }

  toggleHome(): void {
    if (this.home && !this.home.isDestroyed() && this.home.isVisible()) {
      this.home.hide();
    } else {
      this.showHome();
    }
  }

  showSettings(): BrowserWindow {
    if (this.settings && !this.settings.isDestroyed()) {
      this.settings.show();
      this.settings.focus();
      return this.settings;
    }
    const win = this.create('/settings', {
      width: 960,
      height: 760,
      minWidth: 780,
      minHeight: 600,
      center: true
    }, 'normal');
    win.on('closed', () => {
      this.settings = null;
    });
    this.settings = win;
    return win;
  }

  showGallery(): BrowserWindow {
    if (this.gallery && !this.gallery.isDestroyed()) {
      this.gallery.show();
      this.gallery.focus();
      return this.gallery;
    }
    const win = this.create('/gallery', {
      width: 1160,
      height: 800,
      minWidth: 820,
      minHeight: 620,
      center: true
    }, 'normal');
    win.on('closed', () => {
      this.gallery = null;
    });
    this.gallery = win;
    return win;
  }


  showEditor(captureId: string): BrowserWindow {
    const area = screen.getPrimaryDisplay().workAreaSize;
    const width = Math.min(1380, Math.max(900, Math.round(area.width * 0.86)));
    const height = Math.min(940, Math.max(640, Math.round(area.height * 0.88)));
    const win = this.create(`/editor?captureId=${encodeURIComponent(captureId)}`, {
      width,
      height,
      minWidth: 860,
      minHeight: 580,
      center: true
    }, 'normal');
    this.editors.set(win.id, win);
    win.on('closed', () => this.editors.delete(win.id));
    return win;
  }

  /** Called when an overlay fails to load or is closed unexpectedly. */
  setOverlayFailureHandler(handler: () => void): void {
    this.overlayFailure = handler;
  }

  /**
   * Keep one hidden overlay per display ready so a capture only has to push
   * its image in and show the window. Windows for displays that disappeared
   * or changed geometry are destroyed. Do not call while a capture is active.
   */
  syncOverlays(displays: DisplayInfo[]): void {
    const wanted = new Map(displays.map((display) => [display.id, display]));
    for (const [id, win] of [...this.overlays]) {
      const display = wanted.get(id);
      if (!display || this.overlayKeys.get(id) !== overlayKey(display)) {
        this.overlays.delete(id);
        this.overlayKeys.delete(id);
        if (!win.isDestroyed()) win.destroy();
      }
    }
    for (const display of displays) this.createOverlay(display);
  }

  createOverlay(display: DisplayInfo): BrowserWindow {
    const existing = this.overlays.get(display.id);
    if (existing && !existing.isDestroyed()) return existing;
    const win = this.create(`/overlay?display=${display.id}`, {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      // Transparent so region recording can open a live desktop hole inside
      // the frozen screenshot while keeping the same overlay and controls.
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      title: 'Snapleaf capture',
      focusable: true
    }, 'overlay', false);
    win.setBounds(display.bounds);
    this.overlays.set(display.id, win);
    this.overlayKeys.set(display.id, overlayKey(display));
    win.webContents.on('did-fail-load', () => this.overlayFailure?.());
    win.on('closed', () => {
      if (this.overlays.get(display.id) === win) {
        this.overlays.delete(display.id);
        this.overlayKeys.delete(display.id);
        this.overlayFailure?.();
      }
    });
    return win;
  }

  getOverlay(displayId: number): BrowserWindow | undefined {
    const win = this.overlays.get(displayId);
    return win && !win.isDestroyed() ? win : undefined;
  }

  /** Hide every overlay and clear its session; the windows stay warm for next time. */
  hideOverlays(): void {
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue;
      win.webContents.send(IPC.captureOverlayPush, null);
      // A recording leaves overlays click-through; reset before the window is
      // reused for the next screenshot.
      win.setIgnoreMouseEvents(false);
      win.hide();
    }
  }

  /** Destroy every overlay window so its renderer process and memory are released. */
  releaseOverlays(): void {
    for (const win of [...this.overlays.values()]) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.overlays.clear();
    this.overlayKeys.clear();
  }

  hideForCapture(): BrowserWindow[] {
    const visible: BrowserWindow[] = [];
    // The laser layer is not part of allWindows(): it must not be restored after
    // a capture. But if it is armed it sits above everything and claims input,
    // so hide it explicitly before any capture overlay is shown.
    if (this.laser && !this.laser.isDestroyed()) {
      this.laser.webContents.send(IPC.laserEvent, { type: 'clear' });
      this.laser.setIgnoreMouseEvents(true);
      this.laser.hide();
    }
    const overlayIds = new Set([...this.overlays.values()].map((win) => win.id));
    for (const win of this.allWindows()) {
      if (!win.isDestroyed() && win.isVisible() && !overlayIds.has(win.id)) {
        visible.push(win);
        win.hide();
      }
    }
    return visible;
  }

  restoreAfterCapture(windows: BrowserWindow[]): void {
    for (const win of windows) {
      if (!win.isDestroyed()) win.show();
    }
  }

  allWindows(): BrowserWindow[] {
    return [
      this.home,
      this.settings,
      this.gallery,
      ...this.editors.values(),
      ...this.overlays.values()
    ].filter((win): win is BrowserWindow => Boolean(win && !win.isDestroyed()));
  }

  /**
   * The laser window is a transparent layer over every display. It starts
   * click-through; the laser service turns pass-through off while its chord is
   * held so the layer claims mouse input instead of the app underneath. It is
   * deliberately not in allWindows(): capture hides and restores that list, and
   * the laser must never be shown again by a capture restore.
   */
  ensureLaser(bounds: Electron.Rectangle): BrowserWindow {
    const current = this.laser;
    if (current && !current.isDestroyed()) {
      const existing = current.getBounds();
      if (
        existing.x === bounds.x &&
        existing.y === bounds.y &&
        existing.width === bounds.width &&
        existing.height === bounds.height
      ) {
        return current;
      }
      current.destroy();
    }
    const win = this.create('/laser', {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      title: 'Snapleaf laser',
      focusable: false
    }, 'overlay', false);
    win.setBounds(bounds);
    win.setIgnoreMouseEvents(true);
    this.laser = win;
    win.on('closed', () => {
      if (this.laser === win) this.laser = null;
    });
    return win;
  }

  getLaser(): BrowserWindow | null {
    return this.laser && !this.laser.isDestroyed() ? this.laser : null;
  }

  /** Toggle whether the laser layer receives mouse input or passes it through. */
  setLaserInputCaptured(captured: boolean): void {
    const win = this.getLaser();
    if (win) win.setIgnoreMouseEvents(!captured);
  }

  closeAll(): void {
    for (const win of this.allWindows()) {
      if (!win.isDestroyed()) win.destroy();
    }
    if (this.laser && !this.laser.isDestroyed()) this.laser.destroy();
    this.laser = null;
    this.overlays.clear();
    this.editors.clear();
  }
}
