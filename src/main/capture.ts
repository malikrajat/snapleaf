import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  nativeImage,
  Notification,
  screen,
  shell,
  webContents as electronWebContents
} from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Monitor as NativeMonitor } from 'node-screenshots';
import {
  IPC,
  type CaptureAction,
  type CaptureRecord,
  type DisplayInfo,
  type OverlayConfirm,
  type OverlayInit,
  type SelectionRect
} from '../shared/types';
import type { Settings } from '../shared/settings';
import { extensionFor, formatFilename, sanitizeFilename } from '../shared/format';
import { parseDataUrl } from './data-url';
import type { SettingsStore } from './settings-store';
import type { WindowManager } from './windows';
import type { Library } from './library';
import { log } from './logger';
import { printImage } from './print';

interface DisplayCapture {
  display: DisplayInfo;
  dataUrl: string;
  cursor: { x: number; y: number };
}

interface ActiveSession {
  id: string;
  hidden: BrowserWindow[];
  displays: Map<number, DisplayInfo>;
  overlays: Map<number, BrowserWindow>;
  ready: Map<number, Promise<void>>;
  activeDisplayId: number;
  fullscreenTargetId: number | null;
  finishing: boolean;
}

/** Time for hidden windows to leave the compositor before the screen is read. */
const CAPTURE_SETTLE_MS = 80;
/** Upper bound on waiting for an overlay to decode its image before showing anyway. */
const OVERLAY_READY_TIMEOUT_MS = 2500;
/** Overlay windows stay warm this long after the last capture, then free their memory. */
const OVERLAY_IDLE_RELEASE_MS = 2 * 60_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type NativeScreenshots = typeof import('node-screenshots');
let nativeScreenshots: NativeScreenshots | null | undefined;

/**
 * xcap reads the desktop through the native Windows capture path in a few
 * milliseconds. Electron's desktopCapturer waits for a thumbnail refresh,
 * which costs about a second before the selector can appear.
 */
function loadNativeScreenshots(): NativeScreenshots | null {
  if (nativeScreenshots !== undefined) return nativeScreenshots;
  try {
    nativeScreenshots = require('node-screenshots') as NativeScreenshots;
  } catch (error) {
    nativeScreenshots = null;
    log.warn('Native screen capture module could not load; using desktopCapturer', {
      error: String(error)
    });
  }
  return nativeScreenshots;
}

/**
 * Match Electron displays to native monitors by size and relative order.
 * Anything unusual (rotation, mixed-DPI ambiguity, a size mismatch) falls
 * back to desktopCapturer instead of risking the wrong screen in an overlay.
 */
function matchNativeMonitors(
  displays: Electron.Display[],
  monitors: NativeMonitor[]
): Map<number, NativeMonitor> | null {
  if (!displays.length || displays.length !== monitors.length) return null;
  if (monitors.some((monitor) => monitor.rotation() !== 0)) return null;
  const sortedDisplays = [...displays].sort(
    (left, right) => left.bounds.x - right.bounds.x || left.bounds.y - right.bounds.y
  );
  const sortedMonitors = [...monitors].sort(
    (left, right) => left.x() - right.x() || left.y() - right.y()
  );
  const matches = new Map<number, NativeMonitor>();
  for (let index = 0; index < sortedDisplays.length; index += 1) {
    const display = sortedDisplays[index];
    const monitor = sortedMonitors[index];
    const expected = physicalSize(display);
    if (
      Math.abs(monitor.width() - expected.width) > 2 ||
      Math.abs(monitor.height() - expected.height) > 2
    ) {
      return null;
    }
    matches.set(display.id, monitor);
  }
  return matches;
}

function windowFromSender(senderId: number): BrowserWindow | null {
  const contents = electronWebContents.fromId(senderId);
  const win = contents ? BrowserWindow.fromWebContents(contents) : null;
  return win && !win.isDestroyed() ? win : null;
}

function toDisplayInfo(display: Electron.Display, index: number): DisplayInfo {
  return {
    id: display.id,
    label: display.label || `Display ${index + 1}`,
    primary: display.id === screen.getPrimaryDisplay().id,
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    scaleFactor: display.scaleFactor
  };
}

export class CaptureService {
  private session: ActiveSession | null = null;
  private pendingInits = new Map<number, OverlayInit>();
  private pendingReady = new Map<number, () => void>();
  private busy = false;
  private prewarmPending = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeCaptureUnavailable = false;
  private nativeCaptureWarning: string | null = null;
  private lastCaptureSource: 'native' | 'desktopCapturer' = 'desktopCapturer';

  constructor(
    private readonly windows: WindowManager,
    private readonly settings: SettingsStore,
    private readonly library: Library,
    private readonly iconPath: string
  ) {
    this.windows.setOverlayFailureHandler(() => this.cancelSession());
    // Load the native binding before the first hotkey so the capture itself is
    // the only work left on the critical path.
    if (process.platform === 'win32') loadNativeScreenshots();
  }

  /**
   * Create or refresh the hidden overlay windows for the connected displays so
   * the next capture can show one immediately. Deferred while a capture runs.
   */
  /** True while a region capture is open or being prepared. */
  isCapturing(): boolean {
    return this.session !== null || this.busy;
  }

  prewarmOverlays(): void {
    if (this.session || this.busy) {
      this.prewarmPending = true;
      return;
    }
    this.prewarmPending = false;
    const displays = screen.getAllDisplays().map((display, index) => toDisplayInfo(display, index));
    this.windows.syncOverlays(displays);
    this.scheduleOverlayRelease();
  }

  /** Free overlay renderers once no capture has happened for a while. */
  private scheduleOverlayRelease(): void {
    this.cancelOverlayRelease();
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (!this.session && !this.busy) this.windows.releaseOverlays();
    }, OVERLAY_IDLE_RELEASE_MS);
  }

  private cancelOverlayRelease(): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  /** Returns the session pushed to this overlay window, or null when it is idle. */
  getOverlayInit(senderId: number): OverlayInit | null {
    return this.pendingInits.get(senderId) ?? null;
  }

  markOverlayReady(senderId: number): void {
    const resolve = this.pendingReady.get(senderId);
    this.pendingReady.delete(senderId);
    resolve?.();
  }

  focusOverlay(senderId: number): void {
    const win = windowFromSender(senderId);
    if (win) {
      win.focus();
      win.webContents.focus();
    }
  }

  /**
   * While a recording is live the overlay becomes click-through inside the
   * selected area so the user can operate the app being recorded, while its
   * inline controls remain interactive.
   */
  setInteractive(senderId: number, interactive: boolean): void {
    if (!this.pendingInits.has(senderId)) return;
    const win = windowFromSender(senderId);
    if (win) win.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  /**
   * While one display is being recorded, the frozen screenshot overlays on the
   * other displays must not block them. Restore them if recording fails before
   * it starts.
   */
  setRecordingMode(senderId: number, active: boolean): void {
    const session = this.session;
    if (!session || !this.pendingInits.has(senderId)) return;
    const source = windowFromSender(senderId);
    if (!source) return;
    for (const win of session.overlays.values()) {
      if (win === source || win.isDestroyed()) continue;
      if (active) win.hide();
      else if (!win.isVisible()) win.showInactive();
    }
  }

  /**
   * Focus another display's overlay and, by default, preselect its full screen.
   * Every overlay is told which display won so only one selection stays active.
   */
  async selectDisplay(senderId: number, displayId: number, fullscreen = true): Promise<void> {
    const session = this.session;
    if (!session) throw new Error('Capture session has expired');
    if (!this.pendingInits.has(senderId)) throw new Error('Capture window mismatch');
    const target = session.overlays.get(displayId);
    if (!target || target.isDestroyed()) throw new Error('Unknown display');

    const ready = session.ready.get(displayId);
    if (ready) await ready;
    if (this.session?.id !== session.id) return;

    session.activeDisplayId = displayId;
    session.fullscreenTargetId = fullscreen ? displayId : null;
    for (const win of session.overlays.values()) {
      if (win.isDestroyed()) continue;
      win.webContents.send(IPC.captureOverlaySelect, { displayId, fullscreen });
    }

    if (!target.isDestroyed()) {
      target.setIgnoreMouseEvents(false);
      target.show();
      target.focus();
      target.webContents.focus();
    }
  }

  async startRegion(): Promise<void> {
    if (this.busy) return;
    if (this.session) {
      const active = this.session.overlays.get(this.session.activeDisplayId);
      active?.focus();
      return;
    }
    this.busy = true;
    this.cancelOverlayRelease();
    const started = performance.now();
    const hidden = this.windows.hideForCapture();
    await delay(CAPTURE_SETTLE_MS);
    let captures: DisplayCapture[];
    try {
      captures = await this.captureAllDisplays();
    } catch (error) {
      this.windows.restoreAfterCapture(hidden);
      await this.showError('Could not capture the screen', describeError(error));
      this.busy = false;
      return;
    }
    const capturedAt = performance.now();

    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const sessionId = `cap_${Date.now().toString(36)}`;
    const session: ActiveSession = {
      id: sessionId,
      hidden,
      displays: new Map(captures.map((capture) => [capture.display.id, capture.display])),
      overlays: new Map(),
      ready: new Map(),
      activeDisplayId: cursorDisplay.id,
      fullscreenTargetId: null,
      finishing: false
    };
    this.session = session;
    const settings = this.settings.get();
    const displays = [...session.displays.values()].sort(
      (left, right) =>
        Number(right.primary) - Number(left.primary) ||
        left.bounds.x - right.bounds.x ||
        left.bounds.y - right.bounds.y
    );
    const readyByDisplay = new Map<number, Promise<void>>();

    for (const capture of captures) {
      const win = this.windows.createOverlay(capture.display);
      const webContentsId = win.webContents.id;
      session.overlays.set(capture.display.id, win);
      const init: OverlayInit = {
        sessionId,
        display: capture.display,
        displays,
        fullscreenTargetId: session.fullscreenTargetId,
        imageDataUrl: capture.dataUrl,
        settings,
        lastRegion:
          settings.capture.keepSelection &&
          settings.capture.lastRegion &&
          settings.capture.lastRegion.displayId === capture.display.id
            ? {
                x: settings.capture.lastRegion.x,
                y: settings.capture.lastRegion.y,
                width: settings.capture.lastRegion.width,
                height: settings.capture.lastRegion.height
              }
            : null,
        cursor: capture.cursor
      };
      this.pendingInits.set(webContentsId, init);
      readyByDisplay.set(
        capture.display.id,
        Promise.race([
          new Promise<void>((resolve) => {
            this.pendingReady.set(webContentsId, resolve);
          }),
          delay(OVERLAY_READY_TIMEOUT_MS)
        ])
      );
      // The overlay gate also pulls the session on mount, so a push that lands
      // before the renderer subscribes is not lost.
      win.webContents.send(IPC.captureOverlayPush, init);
    }
    session.ready = readyByDisplay;

    // Show the display under the cursor as soon as its image is ready. Waiting
    // for every monitor made the first overlay as slow as the slowest one.
    const activeId = readyByDisplay.has(session.activeDisplayId)
      ? session.activeDisplayId
      : captures[0]?.display.id;
    if (activeId !== undefined) await readyByDisplay.get(activeId);
    if (this.session?.id !== sessionId) {
      this.busy = false;
      return;
    }
    log.info('Capture overlay ready', {
      captureMs: Math.round(capturedAt - started),
      overlayMs: Math.round(performance.now() - capturedAt),
      source: this.lastCaptureSource
    });

    const active = session.overlays.get(session.activeDisplayId) ?? [...session.overlays.values()][0];
    if (active && !active.isDestroyed()) {
      active.setIgnoreMouseEvents(false);
      active.show();
      active.focus();
      active.webContents.focus();
    }
    this.busy = false;

    // Other displays join the frozen desktop as their images finish decoding.
    for (const [displayId, ready] of readyByDisplay) {
      const win = session.overlays.get(displayId);
      if (!win || win === active) continue;
      void ready.then(() => {
        if (this.session?.id !== sessionId) return;
        if (!win.isDestroyed()) win.showInactive();
      });
    }
  }

  async startFullscreen(action: CaptureAction): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const hidden = this.windows.hideForCapture();
    await delay(CAPTURE_SETTLE_MS);
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    try {
      const capture = await this.captureDisplay(display);
      this.windows.restoreAfterCapture(hidden);
      await this.processCapture(
        capture.dataUrl,
        capture.display,
        action,
        {
          x: 0,
          y: 0,
          width: capture.display.bounds.width,
          height: capture.display.bounds.height
        },
        'fullscreen'
      );
    } catch (error) {
      this.windows.restoreAfterCapture(hidden);
      await this.showError('Could not capture the screen', describeError(error));
    } finally {
      this.busy = false;
    }
  }

  async confirm(senderId: number, payload: OverlayConfirm): Promise<void> {
    const session = this.session;
    if (!session || session.id !== payload.sessionId) throw new Error('Capture session has expired');
    const init = this.pendingInits.get(senderId);
    if (!init || init.display.id !== payload.displayId) throw new Error('Capture window mismatch');
    const display = session.displays.get(payload.displayId);
    if (!display) throw new Error('Unknown display');
    const dialogParent = windowFromSender(senderId);
    try {
      // Keep the overlay alive until the action finishes. In particular, the
      // Save dialog needs a stable parent window while it writes the file.
      await this.processCapture(payload.dataUrl, display, payload.action, payload.selection, 'region', dialogParent);
    } finally {
      this.finishSession();
    }
  }

  cancel(senderId?: number): void {
    if (senderId !== undefined) {
      const init = this.pendingInits.get(senderId);
      if (!init) return;
    }
    this.cancelSession();
  }

  private cancelSession(): void {
    const session = this.session;
    if (!session) return;
    session.finishing = true;
    this.windows.hideOverlays();
    this.session = null;
    this.windows.restoreAfterCapture(session.hidden);
    for (const id of [...this.pendingInits.keys()]) this.pendingInits.delete(id);
    for (const id of [...this.pendingReady.keys()]) this.pendingReady.delete(id);
    if (this.prewarmPending) this.prewarmOverlays();
    this.scheduleOverlayRelease();
  }

  private finishSession(): void {
    const session = this.session;
    if (!session) return;
    session.finishing = true;
    this.windows.hideOverlays();
    this.session = null;
    this.windows.restoreAfterCapture(session.hidden);
    for (const id of [...this.pendingInits.keys()]) this.pendingInits.delete(id);
    for (const id of [...this.pendingReady.keys()]) this.pendingReady.delete(id);
    if (this.prewarmPending) this.prewarmOverlays();
    this.scheduleOverlayRelease();
  }

  private warnNativeCapture(reason: string): void {
    if (this.nativeCaptureWarning === reason) return;
    this.nativeCaptureWarning = reason;
    log.warn('Native screen capture failed; using desktopCapturer', { reason });
  }

  private async captureNative(
    displays: Electron.Display[],
    allDisplays: Electron.Display[] = displays
  ): Promise<DisplayCapture[] | null> {
    if (process.platform !== 'win32' || this.nativeCaptureUnavailable) return null;
    const native = loadNativeScreenshots();
    if (!native) {
      this.nativeCaptureUnavailable = true;
      return null;
    }
    try {
      const monitors = native.Monitor.all();
      const matches = matchNativeMonitors(allDisplays, monitors);
      if (!matches) {
        this.warnNativeCapture('Displays did not match the native monitor list');
        return null;
      }
      const captures = await Promise.all(
        displays.map(async (display) => {
          const monitor = matches.get(display.id);
          if (!monitor) throw new Error('Display did not match a native monitor');
          const image = await monitor.captureImage();
          const expected = physicalSize(display);
          if (
            Math.abs(image.width - expected.width) > 2 ||
            Math.abs(image.height - expected.height) > 2
          ) {
            throw new Error(`Native capture size ${image.width}x${image.height} did not match the display`);
          }
          const png = await image.toPng();
          return toDisplayCaptureFromDataUrl(
            display,
            `data:image/png;base64,${png.toString('base64')}`
          );
        })
      );
      this.nativeCaptureWarning = null;
      this.lastCaptureSource = 'native';
      return captures;
    } catch (error) {
      this.warnNativeCapture(describeError(error));
      return null;
    }
  }

  private async captureAllDisplays(): Promise<DisplayCapture[]> {
    const displays = screen.getAllDisplays();
    const native = await this.captureNative(displays);
    if (native) return native;
    this.lastCaptureSource = 'desktopCapturer';
    const physical = displays.map(physicalSize);
    // One call returns every screen. Each desktopCapturer call re-reads all
    // screens, so calling it once per display multiplied the cost.
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.max(...physical.map((size) => size.width)),
        height: Math.max(...physical.map((size) => size.height))
      },
      fetchWindowIcons: false
    });
    if (!sources.length) throw new Error('No screen sources were returned');
    const captures: DisplayCapture[] = [];
    for (let index = 0; index < displays.length; index += 1) {
      const display = displays[index];
      const source = pickSource(sources, display);
      if (source && aspectMatches(source.thumbnail.getSize(), physical[index])) {
        captures.push(toDisplayCapture(display, source.thumbnail));
      } else {
        // The shared thumbnail did not map cleanly onto this display; capture it alone.
        captures.push(await this.captureDisplay(display));
      }
    }
    return captures;
  }

  private async captureDisplay(display: Electron.Display): Promise<DisplayCapture> {
    const native = await this.captureNative([display], screen.getAllDisplays());
    if (native) return native[0];
    const size = physicalSize(display);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: size,
      fetchWindowIcons: false
    });
    if (!sources.length) throw new Error('No screen sources were returned');
    const source = pickSource(sources, display);
    if (!source || source.thumbnail.isEmpty()) throw new Error(`Display ${display.label} returned an empty image`);
    const actual = source.thumbnail.getSize();
    if (actual.width < size.width * 0.75 || actual.height < size.height * 0.75) {
      log.warn('Screen capture is lower resolution than requested', {
        display: display.label,
        requested: size,
        actual
      });
    }
    return toDisplayCapture(display, source.thumbnail);
  }

  private async processCapture(
    dataUrl: string,
    display: DisplayInfo,
    action: CaptureAction,
    selection: SelectionRect,
    source: 'region' | 'fullscreen',
    dialogParent?: BrowserWindow | null
  ): Promise<void> {
    try {
      const current = this.settings.get();
      if (source === 'region' && current.capture.keepSelection) {
        this.settings.update({
          ...current,
          capture: {
            ...current.capture,
            lastRegion: {
              displayId: display.id,
              x: Math.round(selection.x),
              y: Math.round(selection.y),
              width: Math.max(1, Math.round(selection.width)),
              height: Math.max(1, Math.round(selection.height))
            }
          }
        });
      }

      if (action === 'edit') {
        const record = this.library.addCapture(dataUrl, source, display.label);
        if (current.capture.copyImageAfterCapture) await this.copyDataUrl(dataUrl, false);
        this.windows.showEditor(record.id);
        return;
      }
      if (action === 'copy') {
        await this.copyDataUrl(dataUrl, true);
        return;
      }
      if (action === 'save') {
        const result = await this.saveDataUrl(dataUrl, current.save.format, current.save.jpegQuality, undefined, dialogParent);
        if (!result.canceled && result.path) {
          this.notify('Screenshot saved', result.path, () => shell.showItemInFolder(result.path!));
          if (current.save.openFolderAfterSave) shell.showItemInFolder(result.path);
        }
        return;
      }
      if (action === 'print') {
        await printImage(dataUrl);
      }
    } catch (error) {
      log.error('Capture action failed', { action, error: String(error) });
      await this.showError('Could not finish the screenshot', describeError(error));
    }
  }

  async copyDataUrl(dataUrl: string, announce: boolean): Promise<void> {
    const { buffer, mime } = parseDataUrl(dataUrl);
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) throw new Error('Image could not be decoded');
    await clipboard.write([
      new ClipboardItem({
        [mime]: new Blob([buffer], { type: mime })
      })
    ]);
    if (announce) this.notify('Screenshot copied', 'The image is on your clipboard.');
  }

  async saveDataUrl(
    dataUrl: string,
    format: 'png' | 'jpeg',
    quality: number,
    suggestedName?: string,
    parent?: BrowserWindow | null
  ): Promise<{ canceled: boolean; path?: string }> {
    const settings = this.settings.get();
    const { buffer } = parseDataUrl(dataUrl);
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) throw new Error('Image could not be decoded');
    let payload: Buffer;
    if (format === 'jpeg') {
      payload = image.toJPEG(Math.round(quality));
    } else {
      payload = settings.save.optimizePng ? image.toPNG() : buffer;
    }
    const directory = settings.save.directory || join(app.getPath('pictures'), 'Snapleaf');
    mkdirSync(directory, { recursive: true });
    const base = sanitizeFilename(suggestedName || formatFilename(settings.save.filenamePattern));
    const extension = extensionFor(format);
    let candidate = join(directory, `${base}.${extension}`);
    let counter = 2;
    while (existsSync(candidate) && counter < 10000) {
      candidate = join(directory, `${base} (${counter}).${extension}`);
      counter += 1;
    }
    const dialogOwner =
      parent && !parent.isDestroyed() ? parent : BrowserWindow.getFocusedWindow();
    const options = {
      title: 'Save screenshot',
      defaultPath: candidate,
      filters:
        format === 'jpeg'
          ? [{ name: 'JPEG image', extensions: ['jpg', 'jpeg'] }]
          : [{ name: 'PNG image', extensions: ['png'] }]
    };
    const result = dialogOwner
      ? await dialog.showSaveDialog(dialogOwner, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    writeFileSync(result.filePath, payload);
    log.info('Screenshot saved', { path: result.filePath, bytes: payload.byteLength });
    return { canceled: false, path: result.filePath };
  }

  private notify(title: string, body: string, onClick?: () => void): void {
    const settings = this.settings.get();
    if (!settings.general.notifications || !Notification.isSupported()) return;
    try {
      const notification = new Notification({ title, body, icon: this.iconPath, silent: !settings.capture.playSound });
      if (onClick) notification.on('click', onClick);
      notification.show();
    } catch (error) {
      log.warn('Notification failed', { error: String(error) });
    }
  }

  private async showError(message: string, detail: string): Promise<void> {
    await dialog.showMessageBox({
      type: 'error',
      title: 'Snapleaf',
      message,
      detail,
      buttons: ['OK']
    });
  }

  dispose(): void {
    this.cancelOverlayRelease();
    this.cancelSession();
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function physicalSize(display: Electron.Display): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(display.bounds.width * display.scaleFactor)),
    height: Math.max(1, Math.round(display.bounds.height * display.scaleFactor))
  };
}

function pickSource(
  sources: Electron.DesktopCapturerSource[],
  display: Electron.Display
): Electron.DesktopCapturerSource | undefined {
  return (
    sources.find((candidate) => candidate.display_id === String(display.id)) ??
    sources.find((candidate) => candidate.name === display.label) ??
    sources[0]
  );
}

function aspectMatches(actual: { width: number; height: number }, expected: { width: number; height: number }): boolean {
  if (!actual.width || !actual.height) return false;
  return Math.abs(actual.width / actual.height - expected.width / expected.height) < 0.01;
}

function toDisplayCapture(display: Electron.Display, thumbnail: Electron.NativeImage): DisplayCapture {
  if (thumbnail.isEmpty()) throw new Error(`Display ${display.label} returned an empty image`);
  return toDisplayCaptureFromDataUrl(display, thumbnail.toDataURL());
}

function toDisplayCaptureFromDataUrl(display: Electron.Display, dataUrl: string): DisplayCapture {
  const cursor = screen.getCursorScreenPoint();
  const info = toDisplayInfo(display, screen.getAllDisplays().findIndex((item) => item.id === display.id));
  return {
    display: info,
    dataUrl,
    cursor: { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y }
  };
}
