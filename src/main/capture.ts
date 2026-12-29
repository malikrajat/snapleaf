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
import type { NativeImage } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import type { Monitor as NativeMonitor } from 'node-screenshots';
import {
  IPC,
  type AutoScrollRequest,
  type AutoScrollResult,
  type CaptureAction,
  type CaptureFrame,
  type CaptureFrameRequest,
  type DisplayInfo,
  type OverlayConfirm,
  type OverlayInit,
  type SelectionRect,
  type SharedSelection,
  type WindowCaptureInfo
} from '../shared/types';
import { extensionFor, formatFilename, sanitizeFilename } from '../shared/format';
import { parseDataUrl } from './data-url';
import { pickDisplaySourceIndex } from './display-source';
import type { SettingsStore } from './settings-store';
import type { WindowManager } from './windows';
import type { Library } from './library';
import { rememberRevealPath } from './path-access';
import { log } from './logger';
import { printImage } from './print';
import { optimizePngBufferAsync } from './png-optimize-async';
import {
  autoScrollSupported,
  startAutoScroll as startWheelHelper,
  stopAutoScroll as stopWheelHelper
} from './auto-scroll';

interface DisplayCapture {
  display: DisplayInfo;
  dataUrl: string;
  cursor: { x: number; y: number };
}

interface ActiveSession {
  id: string;
  hidden: BrowserWindow[];
  displays: Map<number, DisplayInfo>;
  captures: Map<number, DisplayCapture>;
  overlays: Map<number, BrowserWindow>;
  ready: Map<number, Promise<void>>;
  activeDisplayId: number;
  fullscreenTargetId: number | null;
  /** Once a selection belongs to one display, other overlays are hidden/click-through. */
  isolatedDisplayId: number | null;
  /** Display owning an in-progress recording; other overlays stay hidden. */
  recordingDisplayId: number | null;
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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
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
  private nativeScrollUnavailable = false;
  private preCapture: (() => void) | null = null;
  private postCapture: (() => void) | null = null;
  private autoScrollOwner: number | null = null;
  private autoScrollRegion: SelectionRect | null = null;
  private autoScrollDisplayId: number | null = null;
  private autoScrollWatch: ReturnType<typeof setTimeout> | null = null;
  private delayTimer: ReturnType<typeof setTimeout> | null = null;
  private selectionDragOwner: number | null = null;
  private selectionDragTimer: ReturnType<typeof setInterval> | null = null;
  private windowDetectionWarned = false;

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
  /** True while a region capture is open, scheduled or being prepared. */
  isCapturing(): boolean {
    return this.session !== null || this.busy || this.delayTimer !== null;
  }

  /** Stop another overlay (live annotation) before a frozen capture begins. */
  setPreCaptureHandler(handler: () => void): void {
    this.preCapture = handler;
  }

  /** Restore a kept live-annotation layer after capture windows are shown again. */
  setPostCaptureHandler(handler: () => void): void {
    this.postCapture = handler;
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

  /**
   * Used by the software garbage collector: release warm overlay renderers
   * only while no capture session is open. Returns the number destroyed.
   */
  releaseIdleResources(): number {
    if (this.session || this.busy) return 0;
    this.cancelOverlayRelease();
    const released = this.windows.releaseOverlays();
    if (this.prewarmPending) this.prewarmPending = false;
    return released;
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
   * Once a selection belongs to one display, every other monitor's overlay is
   * made click-through and hidden, releasing the live desktop there so the user
   * can see and interact with apps on those monitors while finishing the capture.
   */
  setDisplayIsolated(senderId: number, isolated: boolean): void {
    const session = this.session;
    if (!session || !this.pendingInits.has(senderId)) return;
    const init = this.pendingInits.get(senderId);
    if (!init) return;
    const displayId = init.display.id;
    if (isolated) {
      session.activeDisplayId = displayId;
      session.isolatedDisplayId = displayId;
    } else {
      // A different display may have replaced this one as the isolated target.
      if (session.isolatedDisplayId !== displayId) return;
      session.isolatedDisplayId = null;
    }
    this.applyOverlayAccess();
  }

  private applyOverlayAccess(): void {
    const session = this.session;
    if (!session) return;
    for (const [displayId, win] of session.overlays) {
      if (win.isDestroyed()) continue;
      if (session.recordingDisplayId !== null) {
        if (displayId === session.recordingDisplayId) continue;
        win.setIgnoreMouseEvents(true, { forward: true });
        if (win.isVisible()) win.hide();
        continue;
      }
      if (session.isolatedDisplayId !== null) {
        if (displayId === session.isolatedDisplayId) {
          win.setIgnoreMouseEvents(false);
          if (!win.isVisible()) win.showInactive();
        } else {
          win.setIgnoreMouseEvents(true, { forward: true });
          if (win.isVisible()) win.hide();
        }
        continue;
      }
      win.setIgnoreMouseEvents(false);
      if (!win.isVisible()) win.showInactive();
    }
  }

  /**
   * While one display is being recorded, the frozen screenshot overlays on the
   * other displays must not block them. Restore them only when no display is
   * isolated by an active selection.
   */
  setRecordingMode(senderId: number, active: boolean): void {
    const session = this.session;
    if (!session || !this.pendingInits.has(senderId)) return;
    const init = this.pendingInits.get(senderId);
    if (!init) return;
    if (active) {
      session.recordingDisplayId = init.display.id;
    } else if (session.recordingDisplayId === init.display.id) {
      session.recordingDisplayId = null;
    } else {
      return;
    }
    this.applyOverlayAccess();
  }

  /**
   * Read just the selected rectangle for full-page stitching. The overlay is
   * transparent inside the selection, so the capture sees the live app; the
   * image is cropped before it crosses IPC to keep scrolling light.
   */
  async captureRegionFrame(senderId: number, request: CaptureFrameRequest): Promise<CaptureFrame> {
    const session = this.session;
    const init = this.pendingInits.get(senderId);
    if (!session || !init) throw new Error('Capture session has expired');
    if (request.displayId !== init.display.id) throw new Error('Capture window mismatch');
    const display = screen.getAllDisplays().find((item) => item.id === request.displayId);
    if (!display) throw new Error('Unknown display');
    const region = request.region;
    if (!region || !Number.isFinite(region.x) || !Number.isFinite(region.y)) {
      throw new Error('Invalid capture frame region');
    }
    const native = process.platform === 'win32' ? loadNativeScreenshots() : null;
    if (native && !this.nativeScrollUnavailable) {
      try {
        const matches = matchNativeMonitors(screen.getAllDisplays(), native.Monitor.all());
        const monitor = matches?.get(display.id);
        if (!monitor) this.nativeScrollUnavailable = true;
        if (monitor) {
          const image = await monitor.captureImage();
          const ratioX = image.width / Math.max(1, display.bounds.width);
          const ratioY = image.height / Math.max(1, display.bounds.height);
          const x = clamp(Math.round(region.x * ratioX), 0, Math.max(0, image.width - 1));
          const y = clamp(Math.round(region.y * ratioY), 0, Math.max(0, image.height - 1));
          const width = clamp(Math.round(region.width * ratioX), 1, Math.max(1, image.width - x));
          const height = clamp(Math.round(region.height * ratioY), 1, Math.max(1, image.height - y));
          const cropped = await image.crop(x, y, width, height);
          const png = await cropped.toPng();
          return {
            dataUrl: `data:image/png;base64,${png.toString('base64')}`,
            width: cropped.width,
            height: cropped.height
          };
        }
      } catch (error) {
        log.warn('Native scroll frame failed; using desktopCapturer', { error: String(error) });
      }
    }

    const capture = await this.captureDisplay(display);
    const image = nativeImage.createFromDataURL(capture.dataUrl);
    if (image.isEmpty()) throw new Error('The display returned an empty frame');
    const size = image.getSize();
    const ratioX = size.width / Math.max(1, display.bounds.width);
    const ratioY = size.height / Math.max(1, display.bounds.height);
    const x = clamp(Math.round(region.x * ratioX), 0, Math.max(0, size.width - 1));
    const y = clamp(Math.round(region.y * ratioY), 0, Math.max(0, size.height - 1));
    const width = clamp(Math.round(region.width * ratioX), 1, Math.max(1, size.width - x));
    const height = clamp(Math.round(region.height * ratioY), 1, Math.max(1, size.height - y));
    const cropped = image.crop({ x, y, width, height });
    const croppedSize = cropped.getSize();
    return {
      dataUrl: cropped.toDataURL(),
      width: croppedSize.width,
      height: croppedSize.height
    };
  }

  async beginSelectionDrag(senderId: number): Promise<void> {
    if (!this.pendingInits.has(senderId)) return;
    this.endSelectionDrag();
    this.selectionDragOwner = senderId;
    const send = () => {
      if (this.selectionDragOwner !== senderId) return;
      const contents = electronWebContents.fromId(senderId);
      if (!contents || contents.isDestroyed()) {
        this.endSelectionDrag();
        return;
      }
      const point = screen.getCursorScreenPoint();
      contents.send(IPC.captureSelectionPointer, { x: point.x, y: point.y });
    };
    send();
    this.selectionDragTimer = setInterval(send, 24);
  }

  endSelectionDrag(senderId?: number): void {
    if (senderId !== undefined && this.selectionDragOwner !== senderId) return;
    if (this.selectionDragTimer) clearInterval(this.selectionDragTimer);
    this.selectionDragTimer = null;
    this.selectionDragOwner = null;
  }

  shareSelection(senderId: number, payload: SharedSelection | null): void {
    const session = this.session;
    if (!session || !this.pendingInits.has(senderId)) return;
    for (const [displayId, win] of session.overlays) {
      if (win.isDestroyed() || win.webContents.id === senderId) continue;
      win.webContents.send(IPC.captureSharedSelection, {
        ...(payload ?? { originDisplayId: displayId, globalRect: { x: 0, y: 0, width: 0, height: 0 }, shape: 'rect', active: false })
      });
    }
  }

  async displayImage(
    senderId: number,
    displayId: number
  ): Promise<{ dataUrl: string; display: DisplayInfo }> {
    const session = this.session;
    if (!session || !this.pendingInits.has(senderId)) {
      throw new Error('Capture session has expired');
    }
    const capture = session.captures.get(displayId);
    const display = session.displays.get(displayId);
    if (!capture || !display) throw new Error('Unknown display');
    return { dataUrl: capture.dataUrl, display };
  }

  async listWindows(): Promise<WindowCaptureInfo[]> {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 260, height: 146 },
        fetchWindowIcons: false
      });
      return sources
        .filter((source) => source.name.trim().length > 0)
        .slice(0, 120)
        .map((source) => ({
          id: source.id,
          title: source.name.trim().slice(0, 180),
          thumbnail: source.thumbnail.isEmpty() ? undefined : source.thumbnail.toDataURL()
        }));
    } catch (error) {
      log.warn('Could not list windows for capture', { error: String(error) });
      return [];
    }
  }

  async captureWindow(sourceId: string, action: CaptureAction = 'edit'): Promise<void> {
    if (this.busy) return;
    if (this.session) this.cancelSession('window-capture');
    this.clearScheduledCapture();
    this.preCapture?.();
    this.busy = true;
    const hidden = await this.windows.hideForCapture();
    await delay(CAPTURE_SETTLE_MS);
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    try {
      const physical = physicalSize(display);
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: Math.max(640, physical.width), height: Math.max(480, physical.height) },
        fetchWindowIcons: false
      });
      const source = sources.find((item) => item.id === sourceId);
      if (!source || source.thumbnail.isEmpty()) {
        throw new Error('The selected window is no longer available.');
      }
      const dataUrl = source.thumbnail.toDataURL();
      const displays = screen.getAllDisplays();
      const displayInfo = toDisplayInfo(
        display,
        displays.findIndex((item) => item.id === display.id)
      );
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
      await this.processCapture(
        dataUrl,
        displayInfo,
        action,
        { x: 0, y: 0, width: display.bounds.width, height: display.bounds.height },
        'window'
      );
    } catch (error) {
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
      await this.showError('Could not capture the window', describeError(error));
    } finally {
      this.busy = false;
    }
  }

  async windowAtPoint(point: { x: number; y: number }): Promise<WindowCaptureInfo | null> {
    if (process.platform !== 'win32') return null;
    const native = loadNativeScreenshots();
    if (!native) return null;
    try {
      const displays = screen.getAllDisplays();
      const monitors = native.Monitor.all();
      const matches = matchNativeMonitors(displays, monitors);
      if (!matches) return null;
      const windows = native.Window.all();
      for (const win of windows) {
        try {
          if (win.pid() === process.pid || win.isMinimized()) continue;
          const title = win.title().trim();
          if (!title) continue;
          const width = win.width();
          const height = win.height();
          if (width < 40 || height < 30) continue;
          const centerX = win.x() + width / 2;
          const centerY = win.y() + height / 2;
          let matchedDisplay: Electron.Display | undefined;
          let monitor: NativeMonitor | undefined;
          for (const [displayId, candidate] of matches) {
            if (
              centerX >= candidate.x() &&
              centerX <= candidate.x() + candidate.width() &&
              centerY >= candidate.y() &&
              centerY <= candidate.y() + candidate.height()
            ) {
              matchedDisplay = displays.find((display) => display.id === displayId);
              monitor = candidate;
              break;
            }
          }
          if (!matchedDisplay || !monitor) continue;
          const scale = matchedDisplay.scaleFactor || 1;
          const bounds = {
            x: matchedDisplay.bounds.x + (win.x() - monitor.x()) / scale,
            y: matchedDisplay.bounds.y + (win.y() - monitor.y()) / scale,
            width: width / scale,
            height: height / scale
          };
          if (
            point.x >= bounds.x &&
            point.x <= bounds.x + bounds.width &&
            point.y >= bounds.y &&
            point.y <= bounds.y + bounds.height
          ) {
            return {
              id: `window:${win.id()}`,
              title,
              appName: win.appName() || undefined,
              bounds,
              displayId: matchedDisplay.id
            };
          }
        } catch {
          // Ignore a window that disappeared while enumerating.
        }
      }
    } catch (error) {
      if (!this.windowDetectionWarned) {
        this.windowDetectionWarned = true;
        log.warn('Window detection is unavailable', { error: String(error) });
      }
    }
    return null;
  }

  /**
   * Optional automatic scrolling for full-page capture. A hidden PowerShell
   * helper sends wheel-down events to the window under the pointer; the
   * renderer samples and stitches frames in parallel.
   */
  async startAutoScroll(senderId: number, request: AutoScrollRequest): Promise<AutoScrollResult> {
    if (!autoScrollSupported()) {
      return { started: false, message: 'Automatic scrolling is available on Windows only.' };
    }
    const session = this.session;
    const init = this.pendingInits.get(senderId);
    if (!session || !init) throw new Error('Capture session has expired');
    if (!request || request.displayId !== init.display.id) throw new Error('Capture window mismatch');
    const display = session.displays.get(request.displayId) ?? init.display;
    const region = request.region;
    if (!region || region.width < 8 || region.height < 8) {
      return { started: false, message: 'Choose a wider area before starting Auto-scroll.' };
    }
    const point = screen.getCursorScreenPoint();
    const inside =
      point.x >= display.bounds.x + region.x &&
      point.x <= display.bounds.x + region.x + region.width &&
      point.y >= display.bounds.y + region.y &&
      point.y <= display.bounds.y + region.y + region.height;
    if (!inside) {
      return {
        started: false,
        message: 'Move the pointer inside the selected area, then press Auto-scroll again.'
      };
    }

    this.stopAutoScroll();
    this.autoScrollOwner = senderId;
    this.autoScrollRegion = { ...region };
    this.autoScrollDisplayId = display.id;
    const result = await startWheelHelper(() => {
      if (this.autoScrollOwner !== senderId) return;
      this.stopAutoScrollWatch();
      this.autoScrollOwner = null;
      const contents = electronWebContents.fromId(senderId);
      if (contents && !contents.isDestroyed()) {
        contents.send(IPC.captureAutoScrollEnded, {
          reason: 'Automatic scrolling stopped. Keep the pointer inside the selected area and try again.'
        });
      }
    });
    if (!result.started) {
      this.clearAutoScroll();
      return result;
    }
    this.watchAutoScroll(senderId);
    return result;
  }

  stopAutoScroll(senderId?: number): void {
    if (senderId !== undefined && this.autoScrollOwner !== null && this.autoScrollOwner !== senderId) {
      return;
    }
    this.clearAutoScroll();
  }

  private clearAutoScroll(): void {
    this.stopAutoScrollWatch();
    this.autoScrollOwner = null;
    this.autoScrollRegion = null;
    this.autoScrollDisplayId = null;
    stopWheelHelper();
  }

  private stopAutoScrollWatch(): void {
    if (this.autoScrollWatch !== null) {
      clearTimeout(this.autoScrollWatch);
      this.autoScrollWatch = null;
    }
  }

  /**
   * If the pointer leaves the selected window the wheel helper would scroll a
   * different app, so stop it and let the renderer explain what happened.
   */
  private watchAutoScroll(senderId: number): void {
    this.stopAutoScrollWatch();
    const tick = () => {
      if (this.autoScrollOwner !== senderId || !this.autoScrollRegion || this.autoScrollDisplayId === null) {
        return;
      }
      const display = screen.getAllDisplays().find((item) => item.id === this.autoScrollDisplayId);
      if (!display) {
        this.clearAutoScroll();
        return;
      }
      const point = screen.getCursorScreenPoint();
      const region = this.autoScrollRegion;
      const inside =
        point.x >= display.bounds.x + region.x &&
        point.x <= display.bounds.x + region.x + region.width &&
        point.y >= display.bounds.y + region.y &&
        point.y <= display.bounds.y + region.y + region.height;
      if (!inside) {
        this.clearAutoScroll();
        const contents = electronWebContents.fromId(senderId);
        if (contents && !contents.isDestroyed()) {
          contents.send(IPC.captureAutoScrollEnded, {
            reason: 'Auto-scroll stopped because the pointer left the selected area.'
          });
        }
        return;
      }
      this.autoScrollWatch = setTimeout(tick, 180);
    };
    this.autoScrollWatch = setTimeout(tick, 180);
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
    session.isolatedDisplayId = displayId;
    for (const win of session.overlays.values()) {
      if (win.isDestroyed()) continue;
      win.webContents.send(IPC.captureOverlaySelect, { displayId, fullscreen });
    }
    // Choosing a display from the Screens menu releases every other monitor.
    this.applyOverlayAccess();

    if (!target.isDestroyed()) {
      target.setIgnoreMouseEvents(false);
      target.show();
      target.focus();
      target.webContents.focus();
    }
  }

  async startRegion(delaySeconds = 0): Promise<void> {
    if (this.busy) return;
    if (delaySeconds > 0 && !this.session) {
      this.clearScheduledCapture();
      const seconds = Math.max(1, Math.round(delaySeconds));
      this.notify(
        `Capturing in ${seconds} second${seconds === 1 ? '' : 's'}`,
        'Switch to the window you want to capture.'
      );
      this.delayTimer = setTimeout(() => {
        this.delayTimer = null;
        void this.startRegion();
      }, seconds * 1000);
      return;
    }
    this.clearScheduledCapture();
    this.preCapture?.();
    if (this.session) {
      const active = this.session.overlays.get(this.session.activeDisplayId);
      active?.focus();
      return;
    }
    this.busy = true;
    this.cancelOverlayRelease();
    const started = performance.now();
    const hidden = await this.windows.hideForCapture();
    await delay(CAPTURE_SETTLE_MS);
    let captures: DisplayCapture[];
    try {
      captures = await this.captureAllDisplays();
    } catch (error) {
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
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
      captures: new Map(captures.map((capture) => [capture.display.id, capture])),
      overlays: new Map(),
      ready: new Map(),
      activeDisplayId: cursorDisplay.id,
      fullscreenTargetId: null,
      isolatedDisplayId: null,
      recordingDisplayId: null,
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
    if (activeId !== undefined) {
      session.activeDisplayId = activeId;
      await readyByDisplay.get(activeId);
    }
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
        if (win.isDestroyed()) return;
        // A selection may already have isolated one display while this overlay
        // was still decoding; keep released monitors hidden and click-through.
        if (session.isolatedDisplayId !== null || session.recordingDisplayId !== null) return;
        win.setIgnoreMouseEvents(false);
        win.showInactive();
      });
    }
  }

  /**
   * Instantly recapture the last selected region on its original display.
   * Copies to the clipboard when automatic copy-after-capture is enabled;
   * otherwise opens the cropped result in the editor.
   */
  async repeatLastRegion(): Promise<void> {
    if (this.busy) return;
    this.clearScheduledCapture();
    const settings = this.settings.get();
    const last = settings.capture.lastRegion;
    if (!last) {
      this.notify('No recent region', 'Capture a region once before repeating it.');
      return;
    }
    if (this.session) this.cancelSession('repeat-region');
    const displays = screen.getAllDisplays();
    const display = displays.find((item) => item.id === last.displayId);
    if (!display) {
      await this.showError('Could not repeat the last region', 'The display used for the last capture is no longer connected.');
      return;
    }
    this.busy = true;
    this.preCapture?.();
    const hidden = await this.windows.hideForCapture();
    await delay(CAPTURE_SETTLE_MS);
    try {
      const capture = await this.captureDisplay(display);
      const image = nativeImage.createFromDataURL(capture.dataUrl);
      if (image.isEmpty()) throw new Error('The display returned an empty frame');
      const size = image.getSize();
      const ratioX = size.width / Math.max(1, display.bounds.width);
      const ratioY = size.height / Math.max(1, display.bounds.height);
      const x = clamp(Math.round(last.x * ratioX), 0, Math.max(0, size.width - 1));
      const y = clamp(Math.round(last.y * ratioY), 0, Math.max(0, size.height - 1));
      const width = clamp(Math.round(last.width * ratioX), 1, Math.max(1, size.width - x));
      const height = clamp(Math.round(last.height * ratioY), 1, Math.max(1, size.height - y));
      const cropped = image.crop({ x, y, width, height });
      const dataUrl = cropped.toDataURL();
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
      await this.processCapture(
        dataUrl,
        capture.display,
        settings.capture.copyImageAfterCapture ? 'copy' : 'edit',
        { x: last.x, y: last.y, width: last.width, height: last.height },
        'region'
      );
    } catch (error) {
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
      await this.showError('Could not repeat the last region', describeError(error));
    } finally {
      this.busy = false;
    }
  }

  private clearScheduledCapture(): void {
    if (this.delayTimer) clearTimeout(this.delayTimer);
    this.delayTimer = null;
  }

  private async captureWithSystemCursor(display: Electron.Display): Promise<string | null> {
    if (process.platform !== 'win32') return null;
    const native = loadNativeScreenshots();
    if (!native) return null;
    try {
      const matches = matchNativeMonitors(screen.getAllDisplays(), native.Monitor.all());
      const monitor = matches?.get(display.id);
      if (!monitor) return null;
      const script = app.isPackaged
        ? join(process.resourcesPath, 'capture-cursor.ps1')
        : join(app.getAppPath(), 'resources', 'capture-cursor.ps1');
      if (!existsSync(script)) return null;
      const run = promisify(execFile);
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'RemoteSigned',
          '-File',
          script,
          '-X',
          String(monitor.x()),
          '-Y',
          String(monitor.y()),
          '-Width',
          String(monitor.width()),
          '-Height',
          String(monitor.height())
        ],
        { maxBuffer: 160 * 1024 * 1024, timeout: 8000, windowsHide: true }
      );
      const base64 = String(stdout).trim().split(/\s+/).pop() ?? '';
      if (base64.length < 64) return null;
      return `data:image/png;base64,${base64}`;
    } catch (error) {
      log.warn('System cursor capture failed; using the captured display without it', {
        error: String(error)
      });
      return null;
    }
  }

  async startFullscreen(action: CaptureAction): Promise<void> {
    if (this.busy) return;
    this.clearScheduledCapture();
    // A region selector may already be open. Close it before hiding windows so
    // the overlay never appears inside the full-screen capture and no second
    // session is left behind.
    if (this.session) this.cancelSession('fullscreen');
    this.preCapture?.();
    this.busy = true;
    let hidden: BrowserWindow[] = [];
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      this.windows.restoreAfterCapture(hidden);
      this.postCapture?.();
    };
    try {
      hidden = await this.windows.hideForCapture();
      await delay(CAPTURE_SETTLE_MS);
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const capture = await this.captureDisplay(display);
      let dataUrl = capture.dataUrl;
      if (this.settings.get().capture.includeCursor) {
        const withCursor = await this.captureWithSystemCursor(display);
        if (withCursor) dataUrl = withCursor;
      }
      restore();
      await this.processCapture(
        dataUrl,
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
      restore();
      await this.showError('Could not capture the screen', describeError(error));
    } finally {
      this.busy = false;
    }
  }

  async confirm(senderId: number, payload: OverlayConfirm): Promise<void> {
    const session = this.session;
    if (!session || session.id !== payload.sessionId) {
      log.warn('Ignoring stale capture confirmation and resetting overlays', {
        activeSession: session?.id ?? null,
        payloadSession: payload.sessionId,
        displayId: payload.displayId
      });
      this.cancelSession('stale-confirm');
      throw new Error('Capture session has expired');
    }
    const init = this.pendingInits.get(senderId);
    if (!init || init.display.id !== payload.displayId) {
      log.warn('Capture confirmation came from a mismatched overlay; resetting overlays', {
        sessionId: session.id,
        senderId,
        displayId: payload.displayId,
        expectedDisplayId: init?.display.id ?? null
      });
      this.cancelSession('confirm-mismatch');
      throw new Error('Capture window mismatch');
    }
    const display = session.displays.get(payload.displayId);
    if (!display) {
      log.warn('Capture confirmation referenced an unknown display; resetting overlays', {
        sessionId: session.id,
        displayId: payload.displayId
      });
      this.cancelSession('unknown-display');
      throw new Error('Unknown display');
    }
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
    if (senderId !== undefined && !this.pendingInits.has(senderId)) {
      log.info('Ignoring cancel from an old overlay and resetting the capture session', { senderId });
    }
    // Any overlay closing — even a stale one — must tear down the whole
    // session so no monitor can be left covered by a stuck overlay.
    this.cancelSession('cancelled');
  }

  private cancelSession(reason = 'cancelled'): void {
    this.clearAutoScroll();
    const session = this.session;
    if (session) {
      session.finishing = true;
      log.info('Capture session cancelled', { sessionId: session.id, reason });
    }
    this.session = null;
    this.endSelectionDrag();
    for (const id of [...this.pendingInits.keys()]) this.pendingInits.delete(id);
    for (const id of [...this.pendingReady.keys()]) this.pendingReady.delete(id);
    this.windows.hideOverlays();
    if (session) this.windows.restoreAfterCapture(session.hidden);
    this.postCapture?.();
    if (this.prewarmPending) this.prewarmOverlays();
    this.scheduleOverlayRelease();
  }

  private finishSession(): void {
    this.clearAutoScroll();
    const session = this.session;
    if (session) {
      session.finishing = true;
      log.info('Capture session finished', { sessionId: session.id });
    }
    this.session = null;
    this.endSelectionDrag();
    for (const id of [...this.pendingInits.keys()]) this.pendingInits.delete(id);
    for (const id of [...this.pendingReady.keys()]) this.pendingReady.delete(id);
    this.windows.hideOverlays();
    if (session) this.windows.restoreAfterCapture(session.hidden);
    this.postCapture?.();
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
    const sourceInfos = sources.map((source) => {
      const sourceSize = source.thumbnail.getSize();
      return {
        displayId: source.display_id,
        name: source.name,
        width: sourceSize.width,
        height: sourceSize.height
      };
    });
    const captures: DisplayCapture[] = [];
    for (let index = 0; index < displays.length; index += 1) {
      const display = displays[index];
      const expected = physical[index];
      const sourceIndex = pickDisplaySourceIndex(sourceInfos, {
        id: display.id,
        label: display.label,
        width: expected.width,
        height: expected.height
      });
      const source = sourceIndex >= 0 ? sources[sourceIndex] : undefined;
      if (source && aspectMatches(source.thumbnail.getSize(), expected)) {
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
    const sourceInfos = sources.map((source) => {
      const sourceSize = source.thumbnail.getSize();
      return {
        displayId: source.display_id,
        name: source.name,
        width: sourceSize.width,
        height: sourceSize.height
      };
    });
    const sourceIndex = pickDisplaySourceIndex(sourceInfos, {
      id: display.id,
      label: display.label,
      width: size.width,
      height: size.height
    });
    const source = sourceIndex >= 0 ? sources[sourceIndex] : undefined;
    if (!source || source.thumbnail.isEmpty()) {
      throw new Error(`No screen source matched display ${display.label}`);
    }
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
    source: 'region' | 'fullscreen' | 'window',
    dialogParent?: BrowserWindow | null
  ): Promise<void> {
    try {
      const current = this.settings.get();
      const insideDisplay =
        selection.x >= -0.5 &&
        selection.y >= -0.5 &&
        selection.x + selection.width <= display.bounds.width + 0.5 &&
        selection.y + selection.height <= display.bounds.height + 0.5;
      if (source === 'region' && current.capture.keepSelection && insideDisplay) {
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

  /**
   * Read one live display for an overlay that has already hidden itself. This
   * reuses the native Windows capture path, which is current immediately and
   * much faster than a desktopCapturer thumbnail refresh.
   */
  async captureDisplayDataUrl(displayId: number): Promise<{ dataUrl: string; display: DisplayInfo }> {
    const display =
      screen.getAllDisplays().find((item) => item.id === displayId) ??
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const capture = await this.captureDisplay(display);
    return { dataUrl: capture.dataUrl, display: capture.display };
  }

  async copyDataUrl(dataUrl: string, announce: boolean): Promise<void> {    const { buffer, mime } = parseDataUrl(dataUrl);
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) throw new Error('Image could not be decoded');
    await clipboard.write([
      new ClipboardItem({
        [mime]: new Blob([buffer], { type: mime })
      })
    ]);
    if (announce) this.notify('Screenshot copied', 'The image is on your clipboard.');
  }

  /**
   * Write an image straight into the configured save folder (Pictures/Snapleaf
   * by default) without opening a Save dialog. Used by live annotation's
   * "Save to folder" snapshot destination.
   */
  async saveDataUrlToFolder(
    dataUrl: string,
    format: 'png' | 'jpeg',
    quality: number,
    suggestedName?: string
  ): Promise<{ canceled: boolean; path?: string }> {
    const settings = this.settings.get();
    const { buffer } = parseDataUrl(dataUrl);
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) throw new Error('Image could not be decoded');
    let payload: Buffer;
    if (format === 'jpeg') {
      payload = image.toJPEG(Math.round(quality));
    } else {
      payload = settings.save.optimizePng ? await encodeOptimizedPng(image, buffer) : buffer;
    }
    const directory = settings.save.directory || join(app.getPath('pictures'), 'Snapleaf');
    mkdirSync(directory, { recursive: true });
    const base = sanitizeFilename(
      suggestedName || formatFilename(settings.save.filenamePattern)
    );
    const extension = extensionFor(format);
    let candidate = join(directory, `${base}.${extension}`);
    let counter = 2;
    while (existsSync(candidate) && counter < 10000) {
      candidate = join(directory, `${base} (${counter}).${extension}`);
      counter += 1;
    }
    writeFileSync(candidate, payload);
    rememberRevealPath(candidate);
    log.info('Image saved to folder', { path: candidate, bytes: payload.byteLength });
    return { canceled: false, path: candidate };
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
      payload = settings.save.optimizePng ? await encodeOptimizedPng(image, buffer) : buffer;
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
    rememberRevealPath(result.filePath);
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
    this.clearScheduledCapture();
    this.endSelectionDrag();
    this.clearAutoScroll();
    this.cancelSession();
  }
}

async function encodeOptimizedPng(image: NativeImage, buffer: Buffer): Promise<Buffer> {
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  return optimizePngBufferAsync(isPng ? buffer : image.toPNG());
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
