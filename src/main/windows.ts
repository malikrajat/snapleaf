import { app, BrowserWindow, shell, screen } from 'electron';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC, type DisplayInfo } from '../shared/types';
import { log } from './logger';
import { writeCrashReport } from './crash-reports';

function overlayKey(display: DisplayInfo): string {
  const { x, y, width, height } = display.bounds;
  return `${x},${y},${width},${height},${display.scaleFactor}`;
}

/**
 * Chromium's native Windows occlusion tracker treats an interactive topmost
 * window as fully opaque and suspends painting of Chromium apps underneath it
 * (videos freeze, animations stop). A layered window with alpha below 255 is
 * excluded from that calculation, so keep the live-annotation layer at
 * 254/255: visually unchanged, but the screen underneath keeps running.
 */
function markOverlayNonOccluding(win: BrowserWindow): void {
  if (process.platform === 'win32' && !win.isDestroyed()) {
    win.setOpacity(254 / 255);
  }
}

const PRELOAD = join(__dirname, '../preload/index.js');
const RENDERER_HTML = join(__dirname, '../renderer/index.html');
// A packaged build must never load a remote development URL from the environment.
const DEV_URL = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];

function comparablePath(value: string): string {
  const resolved = resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Only ordinary web/mail links may leave the app for the system browser. */
export function isSafeExternalUrl(value: string): boolean {
  if (typeof value !== 'string' || !value || value.length > 2048) return false;
  if (/[\u0000-\u001f]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol === 'mailto:') return true;
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** True only for Snapleaf's own renderer document (file build or dev server). */
export function isAppRendererUrl(value: string): boolean {
  if (typeof value !== 'string' || !value || value.length > 8192) return false;
  try {
    const parsed = new URL(value);
    if (DEV_URL) {
      const dev = new URL(DEV_URL);
      return parsed.origin === dev.origin;
    }
    if (parsed.protocol !== 'file:' || parsed.host || parsed.search) return false;
    return comparablePath(fileURLToPath(parsed)) === comparablePath(RENDERER_HTML);
  } catch {
    return false;
  }
}

/**
 * Every IPC handler checks that the sender is the top-level frame of a
 * Snapleaf renderer. This blocks local file navigation, injected iframes and
 * auxiliary windows from reaching the privileged preload API.
 */
export function isTrustedIpcSender(
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent
): boolean {
  try {
    const contents = event.sender;
    if (!contents || contents.isDestroyed()) return false;
    const frame = event.senderFrame;
    const main = contents.mainFrame;
    if (!frame || !main) return false;
    if (frame.parent !== null) return false;
    if (
      frame.frameTreeNodeId !== main.frameTreeNodeId ||
      frame.processId !== main.processId ||
      frame.routingId !== main.routingId
    ) {
      return false;
    }
    return isAppRendererUrl(frame.url);
  } catch {
    return false;
  }
}

/** Route hash of the calling renderer, used for per-window IPC authorization. */
export function senderRoute(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): string {
  try {
    const url = new URL(event.senderFrame?.url ?? '');
    const raw = (url.hash.replace(/^#/, '') || '/home').split('?')[0];
    return raw || '/home';
  } catch {
    return '';
  }
}

const ANNOTATE_DRAG_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; }
      body { display: flex; align-items: center; justify-content: center; pointer-events: none; }
      .pill {
        display: inline-flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px;
        color: #f4f7fb; font: 600 12px system-ui, -apple-system, "Segoe UI", sans-serif;
        background: rgba(18, 20, 24, 0.9); border: 1px dashed rgba(98, 183, 255, 0.9);
        border-radius: 999px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(14px);
      }
      svg { flex: 0 0 auto; color: #9ed1ff; }
    </style>
  </head>
  <body>
    <div class="pill">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m9 11-6 6v3h9l3-3" />
        <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
      </svg>
      <span>Move annotation</span>
    </div>
  </body>
</html>`;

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
      // All renderers run sandboxed. The preload only uses contextBridge and
      // ipcRenderer, both available inside Chromium's sandbox.
      sandbox: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      allowRunningInsecureContent: false,
      safeDialogs: true,
      devTools: !app.isPackaged,
      spellcheck: false,
      webSecurity: true,
      // Pre-warmed overlay windows stay hidden until a capture is ready. Keep
      // their renderer at full speed so decoding the screenshot never waits on
      // Chromium's hidden-page throttling.
      ...(overlay ? { backgroundThrottling: false } : {})
    }
  };
}

export function lockNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url, { activate: false });
    return { action: 'deny' };
  });
  const guard = (event: Electron.Event, url: string) => {
    if (isAppRendererUrl(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url, { activate: false });
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

export class WindowManager {
  private home: BrowserWindow | null = null;
  private settings: BrowserWindow | null = null;
  private gallery: BrowserWindow | null = null;
  private editors = new Map<string, BrowserWindow>();
  private recordingEditors = new Map<string, BrowserWindow>();
  private overlays = new Map<number, BrowserWindow>();
  private overlayKeys = new Map<number, string>();
  private overlayFailure: (() => void) | null = null;
  private laser: BrowserWindow | null = null;
  private annotates = new Map<number, BrowserWindow>();
  private annotateFailure: ((displayId: number) => void) | null = null;
  private annotatePause: BrowserWindow | null = null;
  private annotatePauseClosed: (() => void) | null = null;
  private annotatePauseClosing = false;
  private annotateDrag: BrowserWindow | null = null;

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
      writeCrashReport('renderer', `Renderer exited: ${details.reason}`, {
        exitCode: details.exitCode,
        url: win.webContents.getURL()
      });
      for (const [displayId, annotate] of this.annotates) {
        if (annotate === win) {
          this.annotates.delete(displayId);
          this.annotateFailure?.(displayId);
          break;
        }
      }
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
    const existing = this.editors.get(captureId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return existing;
    }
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
    this.editors.set(captureId, win);
    win.on('closed', () => {
      if (this.editors.get(captureId) === win) this.editors.delete(captureId);
    });
    return win;
  }

  showRecordingEditor(recordingId: string): BrowserWindow {
    const existing = this.recordingEditors.get(recordingId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return existing;
    }
    const area = screen.getPrimaryDisplay().workAreaSize;
    const width = Math.min(1280, Math.max(860, Math.round(area.width * 0.82)));
    const height = Math.min(860, Math.max(600, Math.round(area.height * 0.84)));
    const win = this.create(`/recording?recordingId=${encodeURIComponent(recordingId)}`, {
      width,
      height,
      minWidth: 780,
      minHeight: 560,
      center: true
    }, 'normal');
    this.recordingEditors.set(recordingId, win);
    win.on('closed', () => {
      if (this.recordingEditors.get(recordingId) === win) this.recordingEditors.delete(recordingId);
    });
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
      // Send both the legacy push-null reset and the explicit reset event so
      // an overlay from an old session cannot keep stale UI or handlers.
      win.webContents.send(IPC.captureOverlayPush, null);
      win.webContents.send(IPC.captureOverlayReset, {});
      // A recording leaves overlays click-through; reset before the window is
      // reused for the next screenshot.
      win.setIgnoreMouseEvents(false);
      win.hide();
    }
  }

  /** Destroy every overlay window so its renderer process and memory are released. */
  releaseOverlays(): number {
    const wins = [...this.overlays.values()];
    // Clear the maps first so the closed handlers treat this as an intentional
    // release rather than an unexpected overlay failure that cancels a capture.
    this.overlays.clear();
    this.overlayKeys.clear();
    let released = 0;
    for (const win of wins) {
      if (!win.isDestroyed()) {
        win.destroy();
        released += 1;
      }
    }
    return released;
  }

  async hideForCapture(): Promise<BrowserWindow[]> {
    const visible: BrowserWindow[] = [];
    // The laser layer is not part of allWindows(): it must not be restored after
    // a capture. It is still click-through and explicitly hidden so it can
    // never sit above the capture overlay.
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
    // Wait until Windows actually stops compositing the hidden windows; a fixed
    // delay alone can leave a ghost of Snapleaf in the screenshot on slow systems.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (visible.every((win) => win.isDestroyed() || !win.isVisible())) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    const stillVisible = visible.filter((win) => !win.isDestroyed() && win.isVisible());
    if (stillVisible.length) {
      log.warn('Some Snapleaf windows were still visible before capture', {
        count: stillVisible.length
      });
    }
    return visible;
  }

  restoreAfterCapture(windows: BrowserWindow[]): void {
    for (const win of windows) {
      if (!win.isDestroyed()) win.show();
    }
  }

  /** Called when a live-annotation window's renderer exits unexpectedly. */
  setAnnotateFailureHandler(handler: (displayId: number) => void): void {
    this.annotateFailure = handler;
  }

  /** Called when the user closes the paused-annotation card directly. */
  setAnnotatePauseCloseHandler(handler: () => void): void {
    this.annotatePauseClosed = handler;
  }

  /**
   * A small always-on-top card that makes a paused session visible and
   * resumable. Pausing used to hide every layer with no remaining UI, which
   * made the session look lost even though the drawings were still kept.
   */
  showAnnotatePause(displayId: number | null = null): void {
    const displays = screen.getAllDisplays();
    const target =
      (displayId !== null ? displays.find((display) => display.id === displayId) : undefined) ??
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(460, Math.max(320, target.workArea.width - 24));
    const height = 104;
    const bounds = {
      x: Math.round(target.workArea.x + (target.workArea.width - width) / 2),
      y: Math.round(target.workArea.y + 24),
      width,
      height
    };
    const existing = this.annotatePause;
    if (existing && !existing.isDestroyed()) {
      existing.setBounds(bounds);
      if (!existing.isVisible()) existing.show();
      existing.focus();
      return;
    }
    const win = this.create('/annotate-paused', {
      ...bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      thickFrame: false,
      title: 'Snapleaf annotation paused',
      focusable: true
    }, 'overlay', false);
    this.annotatePause = win;
    let shown = false;
    let fallback: ReturnType<typeof setTimeout> | null = null;
    const reveal = () => {
      if (shown || win.isDestroyed()) return;
      shown = true;
      if (fallback) clearTimeout(fallback);
      win.show();
      win.focus();
    };
    fallback = setTimeout(reveal, 1500);
    win.once('ready-to-show', reveal);
    win.webContents.once('did-finish-load', reveal);
    win.on('closed', () => {
      if (fallback) clearTimeout(fallback);
      fallback = null;
      if (this.annotatePause === win) this.annotatePause = null;
      const wasProgrammatic = this.annotatePauseClosing;
      this.annotatePauseClosing = false;
      if (!wasProgrammatic) this.annotatePauseClosed?.();
    });
  }

  hideAnnotatePause(): void {
    const win = this.annotatePause;
    this.annotatePause = null;
    if (!win || win.isDestroyed()) return;
    this.annotatePauseClosing = true;
    win.destroy();
  }

  /**
   * A tiny click-through pill that follows the global pointer during a
   * cross-display toolbar drag. The real toolbar is hidden until drop, so this
   * is the only visible drag feedback while the cursor is on another monitor.
   */
  showAnnotateDrag(): void {
    const existing = this.annotateDrag;
    if (existing && !existing.isDestroyed()) {
      existing.showInactive();
      return;
    }
    const win = new BrowserWindow({
      width: 188,
      height: 42,
      show: false,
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
      focusable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    this.annotateDrag = win;
    lockNavigation(win);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true);
    let shown = false;
    const reveal = () => {
      if (shown || win.isDestroyed()) return;
      shown = true;
      win.showInactive();
    };
    win.once('ready-to-show', reveal);
    win.webContents.once('did-finish-load', reveal);
    const fallback = setTimeout(reveal, 400);
    win.on('closed', () => {
      clearTimeout(fallback);
      if (this.annotateDrag === win) this.annotateDrag = null;
    });
    void win
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(ANNOTATE_DRAG_HTML)}`)
      .catch((error) => log.warn('Annotation drag ghost failed to load', { error: String(error) }));
  }

  moveAnnotateDrag(point: { x: number; y: number }): void {
    const win = this.annotateDrag;
    if (!win || win.isDestroyed()) return;
    const display = screen.getDisplayNearestPoint(point);
    const work = display.workArea;
    const bounds = win.getBounds();
    const x = Math.min(
      Math.max(point.x - Math.round(bounds.width / 2), work.x + 8),
      Math.max(work.x + 8, work.x + work.width - bounds.width - 8)
    );
    const y = Math.min(
      Math.max(point.y - Math.round(bounds.height / 2), work.y + 8),
      Math.max(work.y + 8, work.y + work.height - bounds.height - 8)
    );
    if (bounds.x !== x || bounds.y !== y) {
      win.setBounds({ x, y, width: bounds.width, height: bounds.height });
    }
  }

  hideAnnotateDrag(): void {
    const win = this.annotateDrag;
    this.annotateDrag = null;
    if (win && !win.isDestroyed()) win.destroy();
  }

  allWindows(): BrowserWindow[] {
    return [
      this.home,
      this.settings,
      this.gallery,
      ...this.editors.values(),
      ...this.recordingEditors.values(),
      ...this.overlays.values(),
      ...this.annotates.values()
    ].filter((win): win is BrowserWindow => Boolean(win && !win.isDestroyed()));
  }

  /**
   * The laser window is a transparent layer over every display. It is always
   * click-through: stroke points come from the global input hook, so the window
   * never needs to claim the pointer or block the desktop underneath. It is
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

  /** Keep the laser layer click-through; retained for explicit safety resets. */
  setLaserInputCaptured(captured: boolean): void {
    const win = this.getLaser();
    if (win) win.setIgnoreMouseEvents(!captured);
  }

  /**
   * Each display gets its own transparent live-annotation window. One window
   * per display is what keeps pointer coordinates exact when monitors use
   * different scale factors; a single window spanning mixed-DPI displays is
   * scaled by the compositor and drifts on the secondary screens.
   */
  ensureAnnotateWindow(displayId: number, bounds: Electron.Rectangle): BrowserWindow {
    const current = this.annotates.get(displayId);
    if (current && !current.isDestroyed() && current.webContents.isDestroyed()) {
      this.annotates.delete(displayId);
      current.destroy();
    }
    const reusable = this.annotates.get(displayId);
    if (reusable && !reusable.isDestroyed()) {
      const existing = reusable.getBounds();
      if (
        existing.x !== bounds.x ||
        existing.y !== bounds.y ||
        existing.width !== bounds.width ||
        existing.height !== bounds.height
      ) {
        reusable.setBounds(bounds);
      }
      markOverlayNonOccluding(reusable);
      return reusable;
    }
    const win = this.create('/annotate', {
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
      roundedCorners: false,
      thickFrame: false,
      title: 'Snapleaf live annotation',
      focusable: true
    }, 'overlay', false);
    win.setBounds(bounds);
    win.setIgnoreMouseEvents(true, { forward: true });
    markOverlayNonOccluding(win);
    this.annotates.set(displayId, win);
    win.on('closed', () => {
      if (this.annotates.get(displayId) === win) this.annotates.delete(displayId);
    });
    return win;
  }

  getAnnotateWindow(displayId: number): BrowserWindow | null {
    const win = this.annotates.get(displayId);
    return win && !win.isDestroyed() ? win : null;
  }

  getAnnotateWindows(): BrowserWindow[] {
    return [...this.annotates.values()].filter((win) => !win.isDestroyed());
  }

  destroyAnnotateWindow(displayId?: number): void {
    if (displayId === undefined) {
      this.destroyAnnotateWindows();
      return;
    }
    const win = this.annotates.get(displayId);
    this.annotates.delete(displayId);
    if (win && !win.isDestroyed()) win.destroy();
  }

  destroyAnnotateWindows(): void {
    for (const win of [...this.annotates.values()]) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.annotates.clear();
  }

  closeAll(): void {
    for (const win of this.allWindows()) {
      if (!win.isDestroyed()) win.destroy();
    }
    if (this.laser && !this.laser.isDestroyed()) this.laser.destroy();
    this.laser = null;
    this.annotatePauseClosing = true;
    if (this.annotatePause && !this.annotatePause.isDestroyed()) this.annotatePause.destroy();
    this.annotatePause = null;
    if (this.annotateDrag && !this.annotateDrag.isDestroyed()) this.annotateDrag.destroy();
    this.annotateDrag = null;
    this.destroyAnnotateWindows();
    this.overlays.clear();
    this.editors.clear();
    this.recordingEditors.clear();
  }
}
