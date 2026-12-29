import {
  desktopCapturer,
  powerMonitor,
  screen,
  type BrowserWindow,
  type DesktopCapturerSource,
  type Display
} from 'electron';
import {
  LIVE_ANNOTATE_TOOLS,
  type LiveAnnotateTool,
  type Settings
} from '../shared/settings';
import {
  IPC,
  type DisplayInfo,
  type LiveAnnotateCloseDecision,
  type LiveAnnotateInit,
  type LiveAnnotateMagnifierSource,
  type LiveAnnotateSnapshotRequest,
  type LiveAnnotateSnapshotResult,
  type LiveAnnotateSnapshotScreen,
  type LiveAnnotateState,
  type LiveAnnotateToolbarDrag,
  type LiveAnnotateToolbarDrop,
  type SelectionRect
} from '../shared/types';
import type { Library } from './library';
import type { SettingsStore } from './settings-store';
import type { WindowManager } from './windows';
import { log } from './logger';
import { allowDisplayCapture, revokeDisplayCapture } from './media-access';
import { printImage } from './print';

export interface LiveAnnotationDeps {
  windows: WindowManager;
  settings: SettingsStore;
  library: Library;
  isCapturing: () => boolean;
  captureDisplay: (displayId: number) => Promise<{ dataUrl: string; display: DisplayInfo }>;
  copyDataUrl: (dataUrl: string, announce: boolean) => Promise<void>;
  saveDataUrl: (
    dataUrl: string,
    format: 'png' | 'jpeg',
    quality: number,
    suggestedName?: string,
    parent?: BrowserWindow | null
  ) => Promise<{ canceled: boolean; path?: string }>;
  saveDataUrlToFolder: (
    dataUrl: string,
    format: 'png' | 'jpeg',
    quality: number,
    suggestedName?: string
  ) => Promise<{ canceled: boolean; path?: string }>;
}

interface AnnotateEntry {
  win: BrowserWindow;
  webContentsId: number;
  display: DisplayInfo;
}

interface AnnotateDocument {
  annotations: unknown[];
  /** Window-local size the drawings were authored at. */
  bounds: SelectionRect;
  label: string;
}

/** Let the transparent windows leave the compositor before the screen is read. */
const SNAPSHOT_SETTLE_MS = 180;
/** Keep a single display document bounded during very long sessions. */
const MAX_DOCUMENT_ITEMS = 6000;
/** Serialized ceiling for one display document mirrored in main memory. */
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const SPOTLIGHT_FALLBACK_SCALE = 0.62;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toDisplayInfo(display: Display, displays: Display[]): DisplayInfo {
  return {
    id: display.id,
    label: display.label || `Display ${displays.findIndex((item) => item.id === display.id) + 1}`,
    primary: display.id === screen.getPrimaryDisplay().id,
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    scaleFactor: display.scaleFactor
  };
}

function sameBounds(left: SelectionRect, right: SelectionRect): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function asPoint(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  return Number.isFinite(record.x) && Number.isFinite(record.y)
    ? { x: Number(record.x), y: Number(record.y) }
    : null;
}

function asToolbarDrag(value: unknown): LiveAnnotateToolbarDrag | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const pointer = asPoint(record.pointer);
  const grab = asPoint(record.grab);
  const rawSize = record.size;
  if (!pointer || !grab || !rawSize || typeof rawSize !== 'object') return null;
  const size = rawSize as Record<string, unknown>;
  const width = Number(size.width);
  const height = Number(size.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < 1 || height < 1 || width > 10000 || height > 10000) return null;
  return {
    pointer,
    grab,
    size: { width, height },
    collapsed: Boolean(record.collapsed)
  };
}

function bounded(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function pickSource(
  sources: DesktopCapturerSource[],
  display: Display | DisplayInfo,
  displays: Display[]
): DesktopCapturerSource | undefined {
  const byId = sources.find((source) => source.display_id === String(display.id));
  if (byId) return byId;
  const byName = sources.find((source) => source.name === display.label);
  if (byName) return byName;
  const index = displays.findIndex((item) => item.id === display.id);
  return sources[index] ?? sources[0];
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

const FOREGROUND_WINDOW_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$code = @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class SnapleafForeground {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);',
  '  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);',
  '  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);',
  '  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);',
  '  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);',
  '  public static string Find(uint skipPid) {',
  '    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }',
  '    IntPtr found = IntPtr.Zero;',
  '    EnumWindows(delegate(IntPtr handle, IntPtr state) {',
  '      uint pid = 0;',
  '      GetWindowThreadProcessId(handle, out pid);',
  '      if (pid == 0 || pid == skipPid) return true;',
  '      if (!IsWindowVisible(handle) || IsIconic(handle)) return true;',
  '      int cloaked = 0;',
  '      DwmGetWindowAttribute(handle, 14, out cloaked, 4);',
  '      if (cloaked != 0) return true;',
  '      RECT rect;',
  '      if (!GetWindowRect(handle, out rect)) return true;',
  '      if (rect.Right - rect.Left < 80 || rect.Bottom - rect.Top < 60) return true;',
  '      found = handle;',
  '      return false;',
  '    }, IntPtr.Zero);',
  '    if (found == IntPtr.Zero) return "";',
  '    RECT result;',
  '    if (!GetWindowRect(found, out result)) return "";',
  '    return result.Left + "," + result.Top + "," + result.Right + "," + result.Bottom;',
  '  }',
  '}',
  '"@',
  'Add-Type -TypeDefinition $code',
  '[SnapleafForeground]::Find(SKIP_PID)'
].join('\n');

/**
 * Live annotation is a set of transparent layers over the running desktop, one
 * per display. It is deliberately separate from the capture overlays: starting
 * it never hides applications, reads the screen or allocates an image. Only an
 * explicit Save button performs a screen read.
 *
 * The class is dynamically imported on first use so launch, screenshots, the
 * editor and Settings never pay for it. Committed drawings are copied into the
 * main process so a renderer crash or a display change cannot lose them.
 */
export class LiveAnnotationService {
  private active = false;
  private paused = false;
  private locked = false;
  private promptOpen = false;
  private tool: LiveAnnotateTool = 'pen';
  private heldTool: LiveAnnotateTool | null = null;
  private hoveredToolbars = new Set<number>();
  private recordingMode = false;
  private followTimer: ReturnType<typeof setInterval> | null = null;
  private spotlight: SelectionRect | null = null;
  private toolbarDisplayId: number | null = null;
  private windows = new Map<number, AnnotateEntry>();
  private documents = new Map<number, AnnotateDocument>();
  private bound = new WeakSet<BrowserWindow>();
  private recovering = new Set<number>();
  private spotlightTimer: ReturnType<typeof setInterval> | null = null;
  private spotlightQueryFailed = false;
  private disposed = false;
  private documentSizeWarned = false;
  private drag:
    | {
        sourceDisplayId: number;
        grab: { x: number; y: number };
        size: { width: number; height: number };
        collapsed: boolean;
        timer: ReturnType<typeof setInterval> | null;
        safety: ReturnType<typeof setTimeout> | null;
      }
    | null = null;

  constructor(private readonly deps: LiveAnnotationDeps) {
    deps.windows.setAnnotateFailureHandler((displayId) => this.recoverDisplay(displayId));
    deps.windows.setAnnotatePauseCloseHandler(() => {
      if (this.paused && !this.disposed) this.requestStop();
    });
    powerMonitor.on('resume', this.onResume);
    powerMonitor.on('unlock-screen', this.onResume);
  }

  isActive(): boolean {
    return this.active;
  }

  isPaused(): boolean {
    return this.paused;
  }

  toggle(): boolean {
    if (this.disposed) return false;
    if (this.active) {
      if (this.paused) {
        this.resume();
        return true;
      }
      this.requestStop();
      return this.active;
    }
    return this.start();
  }

  start(): boolean {
    if (this.disposed) return false;
    const settings = this.deps.settings.get();
    if (!settings.annotate.enabled) {
      log.info('Live annotation is turned off in Settings');
      return false;
    }
    if (this.deps.isCapturing()) return false;

    const displays = screen.getAllDisplays();
    if (displays.length === 0) return false;
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.toolbarDisplayId = cursorDisplay.id;
    this.tool = settings.annotate.defaultTool;
    this.heldTool = null;
    this.hoveredToolbars.clear();
    this.recordingMode = false;
    this.promptOpen = false;
    this.paused = false;
    this.locked = false;
    this.spotlight = null;
    this.stopSpotlightRefresh();
    this.cancelToolbarDrag();
    this.deps.windows.hideAnnotatePause();
    this.migrateDocuments(displays);
    this.syncWindows(displays);
    this.active = true;

    this.showWindows(true);
    this.sendInits(true);
    this.sendState();
    this.syncInput(true);
    this.syncFollowTimer();
    log.info('Live annotation opened', {
      tool: this.tool,
      display: cursorDisplay.label,
      displays: displays.length
    });
    return true;
  }

  /** Force-close used by capture and app shutdown; never shows the ask prompt. */
  stop(): boolean {
    this.stopSpotlightRefresh();
    if (!this.active) return false;
    const behavior = this.deps.settings.get().annotate.closeBehavior;
    this.finishStop(behavior === 'clear' ? 'clear' : 'keep');
    return true;
  }

  /** User-initiated close. Honours the clear / hide / ask setting. */
  requestStop(): boolean {
    if (!this.active || this.disposed) return false;
    if (this.promptOpen) return false;
    const behavior = this.deps.settings.get().annotate.closeBehavior;
    if (this.paused) {
      this.finishStop(behavior === 'clear' ? 'clear' : 'keep');
      return true;
    }
    if (behavior === 'ask') {
      const entry = this.toolbarEntry();
      if (entry && !entry.win.webContents.isDestroyed()) {
        this.promptOpen = true;
        entry.win.webContents.send(IPC.annotateClosePrompt);
        this.sendState();
        this.syncInput(true);
        return false;
      }
      this.finishStop('keep');
      return true;
    }
    this.finishStop(behavior === 'clear' ? 'clear' : 'keep');
    return true;
  }

  closeDecision(senderId: number, decision: LiveAnnotateCloseDecision): void {
    if (!this.active || !this.promptOpen) return;
    if (!this.entryForSender(senderId)) return;
    if (decision === 'cancel') {
      this.promptOpen = false;
      this.sendState();
      this.syncInput(true);
      return;
    }
    if (decision !== 'clear' && decision !== 'keep') return;
    this.promptOpen = false;
    this.finishStop(decision);
  }

  pause(): boolean {
    if (!this.active || this.disposed) return false;
    if (this.paused) return true;
    this.paused = true;
    this.promptOpen = false;
    this.hoveredToolbars.clear();
    this.recordingMode = false;
    this.heldTool = null;
    this.stopFollowTimer();
    this.stopSpotlightRefresh();
    this.cancelToolbarDrag();
    this.hideWindows();
    this.deps.windows.showAnnotatePause(this.toolbarDisplayId);
    this.sendState();
    this.syncInput(false);
    log.info('Live annotation paused');
    return true;
  }

  resume(): boolean {
    if (!this.active || this.disposed) return false;
    if (!this.paused) return true;
    this.paused = false;
    this.hoveredToolbars.clear();
    this.deps.windows.hideAnnotatePause();
    const displays = screen.getAllDisplays();
    this.syncWindows(displays);
    this.showWindows(true);
    this.sendInits(false);
    this.sendState();
    this.syncInput(true);
    if (this.spotlight) this.startSpotlightRefresh();
    this.syncFollowTimer();
    log.info('Live annotation resumed');
    return true;
  }

  setPaused(senderId: number, paused: boolean): void {
    if (!this.entryForSender(senderId)) return;
    if (paused) this.pause();
    else this.resume();
  }

  setLocked(senderId: number, locked: boolean): void {
    const entry = this.entryForSender(senderId);
    if (!entry) return;
    const next = Boolean(locked);
    if (this.locked === next) return;
    this.locked = next;
    this.sendState();
    this.syncInput(!next && entry.display.id === this.toolbarDisplayId);
  }

  /** Settings can change while the layer is open; apply them in place. */
  apply(settings: Settings): void {
    if (!this.active) return;
    if (!settings.annotate.enabled) {
      this.stop();
      return;
    }
    if (!settings.annotate.includeInRecording && this.recordingMode) {
      this.recordingMode = false;
      this.hideWindows();
    }
    this.sendState();
    this.syncInput(false);
    this.syncFollowTimer();
  }

  /**
   * Started/stopped by the capture overlay while recording. When the user
   * enables "Include in recordings", the live ink layer stays visible above
   * the recording overlay with its toolbar/pointer UI hidden and input
   * pass-through so its strokes appear in the recorded desktop composition.
   */
  setRecordingMode(active: boolean): void {
    const settings = this.deps.settings.get().annotate;
    const next = Boolean(active) && settings.includeInRecording && this.active && !this.paused && !this.disposed;
    if (this.recordingMode === next) return;
    this.recordingMode = next;
    this.hoveredToolbars.clear();
    if (!this.active || this.paused) {
      this.sendState();
      return;
    }
    if (next) {
      this.cancelToolbarDrag();
      this.stopFollowTimer();
      this.sendState();
      for (const entry of this.windows.values()) {
        if (entry.win.isDestroyed()) continue;
        allowDisplayCapture(entry.win.webContents.id);
        entry.win.setAlwaysOnTop(true, 'screen-saver');
        entry.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        entry.win.showInactive();
      }
    } else {
      this.hideWindows();
      this.sendState();
      this.syncInput(false);
      this.syncFollowTimer();
      return;
    }
    this.syncInput(false);
  }

  /** Called before a frozen capture when the live layer is kept for recording. */
  prepareForCapture(): void {
    if (!this.active || this.disposed) return;
    this.cancelToolbarDrag();
    this.hoveredToolbars.clear();
    this.stopFollowTimer();
    this.recordingMode = false;
    this.sendState();
    this.syncInput(false);
  }

  /** Re-show the ink layer after a capture-overlay session finishes or cancels. */
  restoreAfterCapture(): void {
    if (!this.active || this.disposed || this.paused) return;
    this.recordingMode = false;
    this.hoveredToolbars.clear();
    const displays = screen.getAllDisplays();
    if (displays.length === 0) return;
    this.migrateDocuments(displays);
    this.syncWindows(displays);
    this.showWindows(false);
    this.sendState();
    this.syncInput(false);
    this.syncFollowTimer();
  }

  /** Rebuild transparent layers when the monitor layout or DPI changes. */
  refreshWindow(): void {
    if (!this.active || this.disposed) return;
    this.cancelToolbarDrag();
    const displays = screen.getAllDisplays();
    if (displays.length === 0) {
      this.stop();
      return;
    }
    this.migrateDocuments(displays);
    this.syncWindows(displays);
    if (!displays.some((display) => display.id === this.toolbarDisplayId)) {
      this.toolbarDisplayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    }
    // A spotlight is anchored to window geometry that just changed; clear it
    // rather than leaving a hole at the old coordinates.
    this.spotlight = null;
    this.stopSpotlightRefresh();
    this.hoveredToolbars.clear();
    this.heldTool = null;
    this.stopFollowTimer();
    if (!this.paused) this.showWindows(false);
    else this.deps.windows.showAnnotatePause(this.toolbarDisplayId);
    this.sendInits(false);
    this.sendState();
    this.syncInput(false);
    this.syncFollowTimer();
  }

  getInit(senderId: number): LiveAnnotateInit | null {
    if (!this.active || this.paused || this.disposed) return null;
    const entry = this.entryForSender(senderId);
    return entry ? this.buildInit(entry, true) : null;
  }

  selectTool(senderId: number, tool: unknown): void {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) return;
    if (!LIVE_ANNOTATE_TOOLS.includes(tool as LiveAnnotateTool)) return;
    this.tool = tool as LiveAnnotateTool;
    this.heldTool = null;
    this.sendState();
    this.syncInput(entry.display.id === this.toolbarDisplayId);
  }

  /** Relocate the floating toolbar without moving or scaling any drawings. */
  moveToolbar(senderId: number, displayId: unknown): void {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active || this.paused) return;
    if (entry.display.id !== this.toolbarDisplayId) return;
    if (typeof displayId !== 'number') return;
    const displays = screen.getAllDisplays();
    const target = displays.find((display) => display.id === displayId);
    if (!target || target.id === this.toolbarDisplayId || !this.windows.has(target.id)) return;
    this.cancelToolbarDrag();
    this.toolbarDisplayId = target.id;
    this.hoveredToolbars.clear();
    this.heldTool = null;
    this.sendState();
    this.syncInput(true);
    log.info('Live annotation toolbar moved', { display: target.label });
  }

  beginToolbarDrag(senderId: number, value: unknown): boolean {
    const entry = this.entryForSender(senderId);
    const drag = asToolbarDrag(value);
    if (!entry || !drag || !this.active || this.paused || this.recordingMode) return false;
    const everyMonitor = this.deps.settings.get().annotate.toolbarOnEveryMonitor;
    if (!everyMonitor && entry.display.id !== this.toolbarDisplayId) return false;
    this.cancelToolbarDrag();
    this.drag = {
      sourceDisplayId: entry.display.id,
      grab: drag.grab,
      size: drag.size,
      collapsed: drag.collapsed,
      timer: null,
      safety: null
    };
    this.deps.windows.showAnnotateDrag();
    this.deps.windows.moveAnnotateDrag(drag.pointer);
    this.syncInput(false);
    this.drag.timer = setInterval(() => {
      if (!this.drag) return;
      this.deps.windows.moveAnnotateDrag(screen.getCursorScreenPoint());
    }, 16);
    // If Chromium ever loses the pointer capture, do not leave a ghost stuck
    // on screen forever. The normal pointerup path clears this immediately.
    this.drag.safety = setTimeout(() => {
      if (this.drag) this.endToolbarDrag(senderId, { pointer: screen.getCursorScreenPoint() });
    }, 30_000);
    return true;
  }

  endToolbarDrag(_senderId: number, value: unknown): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.timer) clearInterval(drag.timer);
    if (drag.safety) clearTimeout(drag.safety);
    this.deps.windows.hideAnnotateDrag();
    if (!this.active || this.paused) return;

    const requested = value && typeof value === 'object'
      ? asPoint((value as { pointer?: unknown }).pointer)
      : null;
    const point = requested ?? screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    const entry = this.windows.get(display.id);
    if (!entry || entry.win.isDestroyed() || entry.win.webContents.isDestroyed()) return;

    const work = display.workArea;
    const bounds = display.bounds;
    const left = bounded(
      point.x - drag.grab.x - bounds.x,
      work.x - bounds.x + 8,
      work.x - bounds.x + work.width - drag.size.width - 8
    );
    const top = bounded(
      point.y - drag.grab.y - bounds.y,
      work.y - bounds.y + 8,
      work.y - bounds.y + work.height - drag.size.height - 8
    );

    if (display.id !== this.toolbarDisplayId) {
      this.toolbarDisplayId = display.id;
      this.hoveredToolbars.clear();
      this.heldTool = null;
      this.sendState();
    }
    const drop: LiveAnnotateToolbarDrop = {
      displayId: display.id,
      left: Math.round(left),
      top: Math.round(top),
      collapsed: drag.collapsed
    };
    entry.win.webContents.send(IPC.annotateToolbarDrop, drop);
    this.syncInput(true);
    log.info('Live annotation toolbar dropped', {
      display: display.label,
      left: drop.left,
      top: drop.top,
      collapsed: drop.collapsed
    });
  }

  cancelToolbarDrag(): void {
    const drag = this.drag;
    this.drag = null;
    if (drag?.timer) clearInterval(drag.timer);
    if (drag?.safety) clearTimeout(drag.safety);
    this.deps.windows.hideAnnotateDrag();
  }

  setToolbarHover(senderId: number, hover: unknown): void {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active || this.recordingMode) return;
    const settings = this.deps.settings.get().annotate;
    if (!settings.toolbarOnEveryMonitor && entry.display.id !== this.toolbarDisplayId) return;
    const next = Boolean(hover);
    if (next) this.hoveredToolbars.add(entry.display.id);
    else this.hoveredToolbars.delete(entry.display.id);
    this.syncInput(false);
  }

  /** Hold-to-temporarily-switch: changes only input behaviour, not the base tool. */
  holdTool(senderId: number, tool: unknown): void {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) return;
    if (tool !== null && !LIVE_ANNOTATE_TOOLS.includes(tool as LiveAnnotateTool)) return;
    this.heldTool = tool === null ? null : (tool as LiveAnnotateTool);
    const settings = this.deps.settings.get().annotate;
    this.syncInput(
      settings.toolbarOnEveryMonitor || entry.display.id === this.toolbarDisplayId
    );
  }

  /** Renderer-owned drawings are mirrored here for crash and display recovery. */
  setDocument(senderId: number, displayId: unknown, annotations: unknown): void {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) return;
    if (typeof displayId !== 'number' || !Number.isFinite(displayId)) return;
    if (entry.display.id !== displayId) return;
    if (!Array.isArray(annotations)) return;
    const safe = annotations.slice(-MAX_DOCUMENT_ITEMS);
    try {
      // Bound main-process memory even if a compromised renderer sends very
      // large stroke arrays. The renderer already trims its own history.
      if (JSON.stringify(safe).length > MAX_DOCUMENT_BYTES) {
        if (!this.documentSizeWarned) {
          this.documentSizeWarned = true;
          log.warn('Ignored an oversized live-annotation document', {
            displayId: entry.display.id,
            limitBytes: MAX_DOCUMENT_BYTES
          });
        }
        return;
      }
    } catch {
      return;
    }
    this.documents.set(entry.display.id, {
      annotations: safe,
      // Drawings are stored in window-local coordinates, so moving a display
      // to another position on the desktop never shifts them.
      bounds: { x: 0, y: 0, width: entry.display.bounds.width, height: entry.display.bounds.height },
      label: entry.display.label
    });
  }

  async toggleSpotlight(senderId: number): Promise<boolean> {
    if (!this.entryForSender(senderId) || !this.active) return false;
    if (this.spotlight) {
      this.spotlight = null;
      this.stopSpotlightRefresh();
      this.sendState();
      return false;
    }
    const entry = this.entryForSender(senderId);
    if (!entry) return false;
    this.spotlightQueryFailed = false;
    const activeWindow = await this.findActiveWindowRect();
    if (!this.active) return false;
    this.spotlight = activeWindow ?? this.fallbackSpotlight(entry.display);
    this.sendState();
    if (!this.paused) this.startSpotlightRefresh();
    return true;
  }

  async magnifierSource(senderId: number): Promise<LiveAnnotateMagnifierSource> {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) throw new Error('Live annotation is not open');
    const displays = screen.getAllDisplays();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false
    });
    const source = pickSource(sources, entry.display, displays);
    if (!source) throw new Error('The screen preview source was not available');
    return {
      sourceId: source.id,
      display: entry.display,
      windowBounds: { ...entry.display.bounds }
    };
  }

  /**
   * Hide one display's layer, read the live screen, then show it again. The
   * renderer composes the captured screen with its own transparent drawing
   * canvas, so the toolbar is never part of the saved image.
   */
  async snapshotScreen(
    senderId: number,
    _point?: { x: number; y: number }
  ): Promise<LiveAnnotateSnapshotScreen> {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) throw new Error('Live annotation is not open');
    const win = entry.win;
    const display = entry.display;
    const windowBounds = win.getBounds();
    win.hide();
    await delay(SNAPSHOT_SETTLE_MS);
    try {
      const capture = await this.deps.captureDisplay(display.id);
      return {
        dataUrl: capture.dataUrl,
        display: capture.display,
        windowBounds
      };
    } finally {
      if (this.active && !this.paused && !win.isDestroyed()) {
        this.showEntry(entry, false);
        this.syncInput(false);
      }
    }
  }

  async saveSnapshot(
    senderId: number,
    request: LiveAnnotateSnapshotRequest
  ): Promise<LiveAnnotateSnapshotResult> {
    const entry = this.entryForSender(senderId);
    if (!entry || !this.active) throw new Error('Live annotation is not open');
    if (!request || typeof request !== 'object') throw new Error('Invalid snapshot');
    if (typeof request.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg);base64,/.test(request.dataUrl)) {
      throw new Error('Invalid snapshot image');
    }
    const settings = this.deps.settings.get();
    const label = typeof request.displayLabel === 'string' ? request.displayLabel.slice(0, 120) : undefined;
    const destination = settings.annotate.snapshotDestination;
    let path: string | undefined;
    let galleryRecordId: string | undefined;
    let canceled = false;
    let copied = false;

    if (destination === 'folder') {
      const result = await this.deps.saveDataUrlToFolder(
        request.dataUrl,
        settings.annotate.snapshotFormat,
        settings.save.jpegQuality
      );
      if (result.canceled) canceled = true;
      else path = result.path;
    } else if (destination === 'file' || destination === 'both') {
      const result = await this.deps.saveDataUrl(
        request.dataUrl,
        settings.annotate.snapshotFormat,
        settings.save.jpegQuality,
        undefined,
        entry.win
      );
      if (result.canceled) canceled = true;
      else path = result.path;
    }
    if (destination === 'gallery' || destination === 'both' || destination === 'clipboard-gallery') {
      const record = this.deps.library.addCapture(request.dataUrl, 'annotation', label);
      galleryRecordId = record.id;
      canceled = false;
    }
    if (destination === 'clipboard' || destination === 'clipboard-gallery') {
      await this.deps.copyDataUrl(request.dataUrl, false);
      copied = true;
      canceled = false;
    }
    if (path) log.info('Live annotation snapshot saved', { path });
    if (galleryRecordId) log.info('Live annotation snapshot added to Gallery', { id: galleryRecordId });
    if (copied) log.info('Live annotation snapshot copied to clipboard');
    return { canceled, path, galleryRecordId, copied };
  }

  async copySnapshot(senderId: number, dataUrl: unknown): Promise<void> {
    if (!this.entryForSender(senderId) || !this.active) {
      throw new Error('Live annotation is not open');
    }
    if (typeof dataUrl !== 'string' || !/^data:image\/(?:png|jpeg);base64,/.test(dataUrl)) {
      throw new Error('Invalid snapshot image');
    }
    await this.deps.copyDataUrl(dataUrl, false);
  }

  /**
   * Add the composed snapshot to the Gallery and open it in the full editor.
   * The transparent presenter layers are closed first so they cannot sit over
   * the editor window.
   */
  async sendToEditor(senderId: number, request: LiveAnnotateSnapshotRequest): Promise<void> {
    if (!this.entryForSender(senderId) || !this.active) {
      throw new Error('Live annotation is not open');
    }
    if (!request || typeof request !== 'object') throw new Error('Invalid snapshot');
    if (typeof request.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg);base64,/.test(request.dataUrl)) {
      throw new Error('Invalid snapshot image');
    }
    const label = typeof request.displayLabel === 'string' ? request.displayLabel.slice(0, 120) : undefined;
    const record = this.deps.library.addCapture(request.dataUrl, 'annotation', label);
    this.stop();
    this.deps.windows.showEditor(record.id);
  }

  /** Hide the presenter layers while the system print dialog is open. */
  async printSnapshot(senderId: number, dataUrl: unknown): Promise<void> {
    if (!this.entryForSender(senderId) || !this.active) {
      throw new Error('Live annotation is not open');
    }
    if (typeof dataUrl !== 'string' || !/^data:image\/(?:png|jpeg);base64,/.test(dataUrl)) {
      throw new Error('Invalid snapshot image');
    }
    const shouldRestore = this.active && !this.paused;
    if (shouldRestore) this.hideWindows();
    try {
      await printImage(dataUrl);
    } finally {
      if (shouldRestore && this.active && !this.paused) {
        this.showWindows(false);
        this.syncInput(false);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.paused = false;
    this.stopSpotlightRefresh();
    this.cancelToolbarDrag();
    this.deps.windows.hideAnnotatePause();
    powerMonitor.removeListener('resume', this.onResume);
    powerMonitor.removeListener('unlock-screen', this.onResume);
    for (const entry of this.windows.values()) {
      revokeDisplayCapture(entry.webContentsId);
    }
    this.stopFollowTimer();
    this.hoveredToolbars.clear();
    this.recordingMode = false;
    this.windows.clear();
    this.documents.clear();
    this.deps.windows.destroyAnnotateWindows();
  }

  private readonly onResume = (): void => {
    if (!this.active || this.disposed) return;
    // Windows can drop always-on-top or the transparent surface across a
    // sleep. Give the compositor a moment, then re-assert and re-init.
    setTimeout(() => {
      if (!this.active || this.disposed) return;
      const displays = screen.getAllDisplays();
      if (displays.length === 0) return;
      this.cancelToolbarDrag();
      this.migrateDocuments(displays);
      this.syncWindows(displays);
      this.spotlight = null;
      this.stopSpotlightRefresh();
      this.heldTool = null;
      this.hoveredToolbars.clear();
      this.recordingMode = false;
      if (!this.paused) this.showWindows(false);
      else this.deps.windows.showAnnotatePause(this.toolbarDisplayId);
      this.sendInits(false);
      this.sendState();
      this.syncInput(false);
      this.syncFollowTimer();
      log.info('Live annotation reattached after resume');
    }, 700);
  };

  private finishStop(decision: 'clear' | 'keep'): void {
    if (decision === 'clear') this.documents.clear();
    this.stopSpotlightRefresh();
    this.cancelToolbarDrag();
    this.deps.windows.hideAnnotatePause();
    this.active = false;
    this.paused = false;
    this.locked = false;
    this.recordingMode = false;
    this.promptOpen = false;
    this.hoveredToolbars.clear();
    this.heldTool = null;
    this.spotlight = null;
    this.stopFollowTimer();
    for (const entry of this.windows.values()) {
      revokeDisplayCapture(entry.webContentsId);
      if (entry.win.isDestroyed()) continue;
      if (!entry.win.webContents.isDestroyed()) {
        if (decision === 'clear') entry.win.webContents.send(IPC.annotateInit, null);
        entry.win.webContents.send(IPC.annotateState, this.state());
      }
      entry.win.setIgnoreMouseEvents(true, { forward: true });
      entry.win.hide();
    }
    log.info('Live annotation closed', { decision });
  }

  private migrateDocuments(displays: Display[]): void {
    const currentIds = new Set(displays.map((display) => display.id));
    for (const display of displays) {
      if (this.documents.has(display.id)) continue;
      const orphan = [...this.documents.entries()].find(
        ([id, document]) => !currentIds.has(id) && document.label === display.label
      );
      if (!orphan) continue;
      this.documents.delete(orphan[0]);
      this.documents.set(display.id, orphan[1]);
    }
  }

  private syncWindows(displays: Display[]): void {
    const wanted = new Map(displays.map((display) => [display.id, display]));
    for (const [displayId, entry] of [...this.windows]) {
      if (wanted.has(displayId)) continue;
      this.windows.delete(displayId);
      this.hoveredToolbars.delete(displayId);
      revokeDisplayCapture(entry.webContentsId);
      if (!entry.win.isDestroyed()) entry.win.destroy();
    }
    for (const display of displays) {
      let entry = this.windows.get(display.id);
      if (!entry || entry.win.isDestroyed() || entry.win.webContents.isDestroyed()) {
        if (entry) {
          this.windows.delete(display.id);
          revokeDisplayCapture(entry.webContentsId);
          if (!entry.win.isDestroyed()) entry.win.destroy();
        }
        const win = this.deps.windows.ensureAnnotateWindow(display.id, display.bounds);
        entry = {
          win,
          webContentsId: win.webContents.id,
          display: toDisplayInfo(display, displays)
        };
        this.windows.set(display.id, entry);
        this.bindWindow(display.id, win);
        continue;
      }
      const current = entry.win.getBounds();
      if (!sameBounds(current, display.bounds)) entry.win.setBounds(display.bounds);
      entry.display = toDisplayInfo(display, displays);
    }
  }

  private bindWindow(displayId: number, win: BrowserWindow): void {
    if (this.bound.has(win)) return;
    this.bound.add(win);
    win.on('closed', () => {
      const entry = this.windows.get(displayId);
      const wasTracked = entry?.win === win;
      if (wasTracked && entry) {
        revokeDisplayCapture(entry.webContentsId);
        this.windows.delete(displayId);
        if (this.drag?.sourceDisplayId === displayId) this.cancelToolbarDrag();
      }
      if (
        wasTracked &&
        this.active &&
        !this.disposed &&
        screen.getAllDisplays().some((display) => display.id === displayId)
      ) {
        this.recoverDisplay(displayId);
      }
    });
  }

  private recoverDisplay(displayId: number): void {
    if (!this.active || this.disposed || this.recovering.has(displayId)) return;
    if (!screen.getAllDisplays().some((display) => display.id === displayId)) return;
    this.recovering.add(displayId);
    setTimeout(() => {
      this.recovering.delete(displayId);
      if (!this.active || this.disposed) return;
      const displays = screen.getAllDisplays();
      const display = displays.find((item) => item.id === displayId);
      if (!display) return;
      const existing = this.windows.get(displayId);
      if (
        existing &&
        !existing.win.isDestroyed() &&
        !existing.win.webContents.isDestroyed()
      ) {
        allowDisplayCapture(existing.win.webContents.id);
        if (!this.paused) this.showEntry(existing, false);
        existing.win.webContents.send(IPC.annotateInit, this.buildInit(existing, false));
        this.sendState();
        this.syncInput(false);
        return;
      }
      this.windows.delete(displayId);
      if (existing && !existing.win.isDestroyed()) existing.win.destroy();
      this.syncWindows(displays);
      const entry = this.windows.get(displayId);
      if (!entry) return;
      allowDisplayCapture(entry.win.webContents.id);
      if (!this.paused) this.showEntry(entry, false);
      entry.win.webContents.send(IPC.annotateInit, this.buildInit(entry, false));
      if (this.promptOpen && display.id === this.toolbarDisplayId) {
        entry.win.webContents.send(IPC.annotateClosePrompt);
      }
      this.sendState();
      this.syncInput(false);
      log.warn('Live annotation layer recovered');
    }, 220);
  }

  private toolbarEntry(): AnnotateEntry | null {
    if (this.toolbarDisplayId === null) return null;
    const entry = this.windows.get(this.toolbarDisplayId);
    return entry && !entry.win.isDestroyed() ? entry : null;
  }

  private entryForSender(senderId: number): AnnotateEntry | null {
    const win = this.windows.size > 0
      ? [...this.windows.values()].find(
          (entry) => !entry.win.isDestroyed() && entry.win.webContents.id === senderId
        )
      : undefined;
    return win ?? null;
  }

  private buildInit(entry: AnnotateEntry, fresh: boolean): LiveAnnotateInit {
    const document = this.documents.get(entry.display.id);
    const displays = screen.getAllDisplays();
    const settings = this.deps.settings.get();
    return {
      tool: this.tool,
      settings,
      display: entry.display,
      displays: displays.map((display) => toDisplayInfo(display, displays)),
      windowBounds: { ...entry.display.bounds },
      toolbar:
        settings.annotate.toolbarOnEveryMonitor || entry.display.id === this.toolbarDisplayId,
      fresh,
      document: document?.annotations ?? [],
      documentBounds: document
        ? { x: 0, y: 0, width: document.bounds.width, height: document.bounds.height }
        : null,
      locked: this.locked
    };
  }

  private showWindows(focus: boolean): void {
    for (const entry of this.windows.values()) this.showEntry(entry, focus);
  }

  private showEntry(entry: AnnotateEntry, focus: boolean): void {
    if (this.paused || entry.win.isDestroyed()) return;
    allowDisplayCapture(entry.win.webContents.id);
    entry.win.setAlwaysOnTop(true, 'screen-saver');
    entry.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const isPrimaryToolbar = entry.display.id === this.toolbarDisplayId;
    const effective = this.locked ? 'pointer' : (this.heldTool ?? this.tool);
    if (isPrimaryToolbar && focus && effective !== 'pointer' && !this.locked && !this.promptOpen) {
      entry.win.show();
      entry.win.focus();
      entry.win.webContents.focus();
    } else {
      entry.win.showInactive();
    }
  }

  private hideWindows(): void {
    for (const entry of this.windows.values()) {
      if (entry.win.isDestroyed()) continue;
      entry.win.setIgnoreMouseEvents(true, { forward: true });
      entry.win.hide();
    }
  }

  private sendInits(fresh: boolean): void {
    for (const entry of this.windows.values()) {
      if (entry.win.isDestroyed() || entry.win.webContents.isDestroyed()) continue;
      allowDisplayCapture(entry.win.webContents.id);
      entry.win.webContents.send(IPC.annotateInit, this.buildInit(entry, fresh));
    }
  }

  private sendState(): void {
    const state = this.state();
    for (const entry of this.windows.values()) {
      if (entry.win.isDestroyed() || entry.win.webContents.isDestroyed()) continue;
      entry.win.webContents.send(IPC.annotateState, state);
    }
  }

  private state(): LiveAnnotateState {
    return {
      active: this.active,
      paused: this.paused,
      locked: this.locked,
      tool: this.tool,
      settings: this.deps.settings.get(),
      toolbarDisplayId: this.toolbarDisplayId,
      spotlight: this.spotlight,
      promptOpen: this.promptOpen,
      recordingMode: this.recordingMode
    };
  }

  private syncInput(focus: boolean): void {
    const toolbarOnEveryMonitor = this.deps.settings.get().annotate.toolbarOnEveryMonitor;
    const effective = this.locked ? 'pointer' : (this.heldTool ?? this.tool);
    for (const [displayId, entry] of this.windows) {
      if (entry.win.isDestroyed()) continue;
      const isPrimaryToolbar = displayId === this.toolbarDisplayId;
      const isToolbar = toolbarOnEveryMonitor || isPrimaryToolbar;
      const draggingToolbar = this.drag?.sourceDisplayId === displayId;
      const interactiveToolbar =
        isToolbar &&
        (this.hoveredToolbars.has(displayId) || this.promptOpen || draggingToolbar);
      const ignore = this.recordingMode || (
        !this.active || this.paused || this.promptOpen
          ? !interactiveToolbar
          : effective === 'pointer' && !interactiveToolbar
      );
      entry.win.setIgnoreMouseEvents(ignore, { forward: !this.recordingMode });
      if (ignore && !draggingToolbar) {
        // Base Pointer mode hands focus back to the app underneath. A held
        // temporary pointer keeps focus so the key-up that releases it arrives.
        if (!this.heldTool) entry.win.blur();
      } else if (focus && isPrimaryToolbar) {
        entry.win.focus();
        entry.win.webContents.focus();
      }
    }
  }

  private syncFollowTimer(): void {
    const settings = this.deps.settings.get().annotate;
    if (
      !this.active ||
      this.paused ||
      this.disposed ||
      this.recordingMode ||
      !settings.toolbarFollowMouse ||
      settings.toolbarOnEveryMonitor
    ) {
      this.stopFollowTimer();
      return;
    }
    if (this.followTimer) return;
    this.followTimer = setInterval(() => this.followTick(), 250);
    (this.followTimer as { unref?: () => void }).unref?.();
  }

  private stopFollowTimer(): void {
    if (this.followTimer) clearInterval(this.followTimer);
    this.followTimer = null;
  }

  private followTick(): void {
    if (
      !this.active ||
      this.paused ||
      this.recordingMode ||
      this.disposed ||
      this.drag ||
      this.promptOpen
    ) {
      return;
    }
    const settings = this.deps.settings.get().annotate;
    if (!settings.toolbarFollowMouse || settings.toolbarOnEveryMonitor) {
      this.stopFollowTimer();
      return;
    }
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (!display || display.id === this.toolbarDisplayId || !this.windows.has(display.id)) return;
    this.toolbarDisplayId = display.id;
    this.hoveredToolbars.clear();
    this.heldTool = null;
    this.sendState();
    this.syncInput(false);
    log.info('Live annotation toolbar followed cursor', { display: display.label });
  }

  private fallbackSpotlight(display: DisplayInfo): SelectionRect {
    const width = Math.max(320, Math.round(display.workArea.width * SPOTLIGHT_FALLBACK_SCALE));
    const height = Math.max(240, Math.round(display.workArea.height * SPOTLIGHT_FALLBACK_SCALE));
    return {
      x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
      y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
      width,
      height
    };
  }

  private startSpotlightRefresh(): void {
    if (this.spotlightTimer) return;
    this.spotlightTimer = setInterval(() => {
      if (!this.active || this.paused || this.promptOpen || !this.spotlight || this.spotlightQueryFailed) return;
      void this.findActiveWindowRect().then((rect) => {
        if (!this.active || this.paused || !this.spotlight || !rect) return;
        if (sameBounds(rect, this.spotlight)) return;
        this.spotlight = rect;
        this.sendState();
      });
    }, 5000);
  }

  private stopSpotlightRefresh(): void {
    if (this.spotlightTimer) clearInterval(this.spotlightTimer);
    this.spotlightTimer = null;
  }

  /**
   * Topmost visible application window, skipping Snapleaf's own PID. Windows
   * exposes this through user32; other platforms fall back to a centred area.
   */
  private async findActiveWindowRect(): Promise<SelectionRect | null> {
    if (process.platform !== 'win32') {
      this.spotlightQueryFailed = true;
      return null;
    }
    try {
      const { execFile } = await import('node:child_process');
      const script = FOREGROUND_WINDOW_SCRIPT.replace('SKIP_PID', String(process.pid));
      const encoded = encodePowerShell(script);
      const output = await new Promise<string>((resolve, reject) => {
        execFile(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { windowsHide: true, timeout: 5000, maxBuffer: 4096 },
          (error, stdout) => {
            if (error) reject(error);
            else resolve(stdout.trim());
          }
        );
      });
      const parts = output.split(',').map((part) => Number(part));
      if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
      const topLeft = screen.screenToDipPoint({ x: parts[0], y: parts[1] });
      const bottomRight = screen.screenToDipPoint({ x: parts[2], y: parts[3] });
      const width = Math.round(bottomRight.x - topLeft.x);
      const height = Math.round(bottomRight.y - topLeft.y);
      if (width < 80 || height < 60) return null;
      return { x: Math.round(topLeft.x), y: Math.round(topLeft.y), width, height };
    } catch (error) {
      this.spotlightQueryFailed = true;
      log.warn('Could not read the active window for spotlight', { error: String(error) });
      return null;
    }
  }
}
