import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  shell
} from 'electron';
import type { Settings } from '../shared/settings';
import type { MemoryStats } from '../shared/memory';
import { printImage } from './print';
import type {
  AppInfo,
  AutoScrollRequest,
  BulkDeleteResult,
  CaptureAction,
  CaptureFrameRequest,
  HotkeyStatus,
  LiveAnnotateCloseDecision,
  LiveAnnotateInit,
  LiveAnnotateMagnifierSource,
  LiveAnnotateSnapshotRequest,
  LiveAnnotateSnapshotResult,
  LiveAnnotateSnapshotScreen,
  OcrRecognizeRequest,
  OcrSaveRequest,
  OverlayConfirm,
  RecordingSaveEditRequest,
  SaveRequest,
  SharedSelection,
  StorageCleanupResult
} from '../shared/types';
import type {
  RecordingFinishRequest,
  RecordingPermissionKind,
  RecordingStartRequest
} from '../shared/recording';
import { IPC } from '../shared/types';
import { APP_VERSION } from '../shared/version';
import type { SettingsStore } from './settings-store';
import type { WindowManager } from './windows';
import type { CaptureService } from './capture';
import type { Library } from './library';
import type { UpdateService } from './updates';
import type { RecordingService } from './recording';
import type { OcrService } from './ocr';
import { transcribeRecording } from './transcribe';
import { writeCrashReport } from './crash-reports';
import { isOpenPathAllowed, isRevealPathAllowed } from './path-access';
import { summarizeIpcArgs } from './log-redaction';
import { isSafeExternalUrl, isTrustedIpcSender, senderRoute } from './windows';
import { appPaths } from './paths';
import { log } from './logger';

interface IpcDependencies {
  windows: WindowManager;
  settings: SettingsStore;
  capture: CaptureService;
  library: Library;
  updates: UpdateService;
  ocr: OcrService;
  memory: {
    stats(): MemoryStats;
    collect(reason?: string, level?: 'normal' | 'pressure' | 'critical'): Promise<MemoryStats>;
  };
  iconPath: string;
  applySettings: (next: Settings, previous: Settings) => Promise<HotkeyStatus[]>;
  getHotkeyStatuses: () => HotkeyStatus[];
  suspendHotkeys: () => void;
  resumeHotkeys: () => HotkeyStatus[];
  broadcast: (channel: string, payload: unknown) => void;
  /** Loads the recording module on first use; it is not part of startup. */
  getRecording: () => Promise<RecordingService>;
  isRecordingActive: () => boolean;
  /** Lazily loaded live-annotation layer over the running desktop. */
  liveAnnotate: {
    toggle: () => Promise<boolean>;
    stop: () => boolean;
    closeDecision: (senderId: number, decision: LiveAnnotateCloseDecision) => void;
    pause: () => boolean;
    resume: () => boolean;
    getInit: (senderId: number) => LiveAnnotateInit | null;
    selectTool: (senderId: number, tool: unknown) => void;
    moveToolbar: (senderId: number, displayId: unknown) => void;
    beginToolbarDrag: (senderId: number, drag: unknown) => boolean;
    endToolbarDrag: (senderId: number, drag: unknown) => void;
    setToolbarHover: (senderId: number, hover: unknown) => void;
    holdTool: (senderId: number, tool: unknown) => void;
    setPaused: (senderId: number, paused: boolean) => void;
    setLocked: (senderId: number, locked: boolean) => void;
    setDocument: (senderId: number, displayId: unknown, annotations: unknown) => void;
    setRecordingMode: (active: boolean) => void;
    toggleSpotlight: (senderId: number) => Promise<boolean>;
    magnifierSource: (senderId: number) => Promise<LiveAnnotateMagnifierSource>;
    snapshotScreen: (
      senderId: number,
      point?: { x: number; y: number }
    ) => Promise<LiveAnnotateSnapshotScreen>;
    saveSnapshot: (
      senderId: number,
      request: LiveAnnotateSnapshotRequest
    ) => Promise<LiveAnnotateSnapshotResult>;
    sendToEditor: (senderId: number, request: LiveAnnotateSnapshotRequest) => Promise<void>;
    printSnapshot: (senderId: number, dataUrl: unknown) => Promise<void>;
    copySnapshot: (senderId: number, dataUrl: unknown) => Promise<void>;
  };
}

const OVERLAY_ROUTES = ['/overlay'] as const;
const EDITOR_ROUTES = ['/editor'] as const;
const RECORDING_EDITOR_ROUTES = ['/recording'] as const;
const ANNOTATE_ROUTES = ['/annotate'] as const;
const ANNOTATE_CONTROL_ROUTES = ['/annotate', '/annotate-paused'] as const;
const RECORDING_PERMISSION_ROUTES = ['/overlay', '/settings'] as const;
const CAPTURE_ENTRY_ROUTES = ['/home', '/gallery', '/settings'] as const;
const UPDATE_ROUTES = ['/home', '/gallery', '/settings'] as const;
const OCR_ROUTES = ['/overlay', '/editor', '/recording'] as const;

const MAX_IMAGE_DATA_URL_CHARS = 100 * 1024 * 1024;

interface HandleOptions {
  /** Only these renderer hash routes may call the channel. */
  routes?: readonly string[];
}

function handle<Args extends unknown[]>(
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: Args) => unknown,
  options: HandleOptions = {}
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      if (!isTrustedIpcSender(event)) {
        throw new Error('Unauthorized window');
      }
      if (options.routes && !options.routes.includes(senderRoute(event))) {
        throw new Error('This action is not available from this window');
      }
      return await fn(event, ...(args as Args));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error(`IPC ${channel} failed`, { message, args: summarizeIpcArgs(args) });
      throw new Error(message);
    }
  });
}

function validateDataUrl(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_IMAGE_DATA_URL_CHARS ||
    !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)
  ) {
    throw new Error('Invalid image payload');
  }
  return value;
}

/** Read the first image on the system clipboard through Electron's async Clipboard API. */
async function clipboardImageDataUrl(): Promise<string | null> {
  try {
    const items = await clipboard.read();
    for (const item of items) {
      const type = item.types.find((candidate) => candidate.toLowerCase().startsWith('image/'));
      if (!type) continue;
      const value = await item.getType(type);
      if (!value || typeof (value as Blob).arrayBuffer !== 'function') continue;
      const blob = value as Blob;
      if (blob.size <= 0 || blob.size > MAX_IMAGE_DATA_URL_CHARS) continue;
      const buffer = Buffer.from(await blob.arrayBuffer());
      const image = nativeImage.createFromBuffer(buffer);
      if (!image.isEmpty()) return image.toDataURL();
    }
  } catch (error) {
    log.warn('Could not read an image from the clipboard', { error: String(error) });
  }
  return null;
}

function validateId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(value)) throw new Error('Invalid id');
  return value;
}

function validateIdList(value: unknown, max = 2000): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid id list');
  const ids = value.slice(0, max).map(validateId);
  return [...new Set(ids)];
}

function byteBuffer(value: unknown, maxBytes: number): Buffer | null {
  if (value instanceof ArrayBuffer) {
    if (value.byteLength <= 0 || value.byteLength > maxBytes) return null;
    return Buffer.from(value);
  }
  if (ArrayBuffer.isView(value)) {
    if (value.byteLength <= 0 || value.byteLength > maxBytes) return null;
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function finiteNumber(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

/**
 * Electron display IDs are platform-defined integers and on Windows are often
 * larger than 1e9, so only require a finite number and match it against the
 * current session/display list instead of applying an arbitrary cap.
 */
function displayIdNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Invalid display');
  }
  return value;
}

function validateSelection(value: unknown): { x: number; y: number; width: number; height: number } {
  if (!value || typeof value !== 'object') throw new Error('Invalid selection');
  const raw = value as Record<string, unknown>;
  return {
    x: finiteNumber(raw.x, -1e6, 1e6, 'selection'),
    y: finiteNumber(raw.y, -1e6, 1e6, 'selection'),
    width: finiteNumber(raw.width, 0.01, 1e6, 'selection'),
    height: finiteNumber(raw.height, 0.01, 1e6, 'selection')
  };
}

function validateRegion(value: unknown, minSize = 0): { x: number; y: number; width: number; height: number } {
  if (!value || typeof value !== 'object') throw new Error('Invalid region');
  const raw = value as Record<string, unknown>;
  return {
    x: finiteNumber(raw.x, -1e6, 1e6, 'frame region'),
    y: finiteNumber(raw.y, -1e6, 1e6, 'frame region'),
    width: finiteNumber(raw.width, minSize, 1e6, 'frame region'),
    height: finiteNumber(raw.height, minSize, 1e6, 'frame region')
  };
}

function mb(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

export function registerIpc(deps: IpcDependencies): void {
  const { windows, settings, capture, library, updates, iconPath } = deps;

  /**
   * The answer to "what should I send when Snapleaf misbehaves?" — the build,
   * the environment, the hotkey state and the last 300 local log lines, in one
   * paste. It deliberately contains no capture image data or settings values.
   */
  function diagnosticsReport(): string {
    const info = appPaths();
    const hotkeys = deps.getHotkeyStatuses();
    const lines = log.recent(300);
    const memory = deps.memory.stats();
    const lastCleanup = memory.lastCollection
      ? `${memory.lastCollection.reason}/${memory.lastCollection.level}, ${mb(memory.lastCollection.freedBytes)} temp files, ${memory.lastCollection.releasedOverlays} overlays`
      : 'not run yet';
    return [
      'Snapleaf diagnostics',
      `when: ${new Date().toISOString()}`,
      `version: ${APP_VERSION}`,
      `electron: ${process.versions.electron}`,
      `platform: ${process.platform} ${process.arch}`,
      `node: ${process.versions.node}`,
      `chrome: ${process.versions.chrome}`,
      `data folder: ${info.userData}`,
      `captures folder: ${info.captures}`,
      `logs folder: ${info.logs}`,
      `log file: ${log.file()}`,
      `support email: contact@rajatmalik.dev`,
      `memory: working set ${mb(memory.totalWorkingSetBytes)} · main rss ${mb(memory.process.rssBytes)} · heap ${mb(memory.process.heapUsedBytes)}`,
      `last memory cleanup: ${lastCleanup}`,
      '',
      'hotkeys:',
      ...(hotkeys.length
        ? hotkeys.map(
            (status) =>
              `  ${status.id}: ${status.accelerator} · enabled=${status.enabled} · registered=${status.registered}${
                status.error ? ` · ${status.error}` : ''
              }`
          )
        : ['  (none reported yet)']),
      '',
      `recent log lines (${lines.length}):`,
      ...(lines.length ? lines : ['(nothing recorded yet)']),
      ''
    ].join('\n');
  }

  handle(IPC.appInfo, (): AppInfo => ({
    name: 'Snapleaf',
    version: APP_VERSION,
    electron: process.versions.electron,
    platform: process.platform,
    userData: appPaths().userData,
    capturesDir: appPaths().captures,
    logsDir: appPaths().logs
  }));
  handle(IPC.appQuit, () => app.quit());
  handle(IPC.appMinimize, (event) => BrowserWindow.fromWebContents(event.sender)?.minimize());
  handle(IPC.appMaximize, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  handle(IPC.appClose, (event) => BrowserWindow.fromWebContents(event.sender)?.close());
  handle(IPC.appOpenExternal, async (_event, url: unknown) => {
    if (typeof url !== 'string' || url.length > 2048 || !isSafeExternalUrl(url)) {
      throw new Error('Unsupported link');
    }
    await shell.openExternal(url, { activate: false });
  });
  handle(IPC.appShowItem, (_event, path: unknown) => {
    const current = settings.get();
    if (!isRevealPathAllowed(path, [current.save.directory, current.recording.directory])) {
      throw new Error('Path is outside Snapleaf folders');
    }
    shell.showItemInFolder(path);
  });
  handle(IPC.appOpenPath, async (_event, path: unknown) => {
    if (!isOpenPathAllowed(path)) throw new Error('Path is not a Snapleaf folder');
    return shell.openPath(path);
  });
  handle(IPC.appOpenSettings, () => {
    windows.showSettings();
  });
  handle(IPC.appOpenGallery, () => {
    windows.showGallery();
  });
  handle(IPC.appChooseDirectory, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a folder',
      properties: ['openDirectory', 'createDirectory']
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle(IPC.appDiagnostics, () => diagnosticsReport());
  handle(IPC.appCopyDiagnostics, () => {
    const report = diagnosticsReport();
    clipboard.writeText(report);
    return report;
  });
  handle(IPC.appLog, (_event, level: unknown, message: unknown, meta: unknown) => {
    const text = typeof message === 'string' ? message.slice(0, 2000) : String(message).slice(0, 2000);
    const detail = meta && typeof meta === 'object' ? meta : undefined;
    if (level === 'error') {
      log.error(`renderer: ${text}`, detail);
      writeCrashReport('renderer', text, detail);
    } else if (level === 'warn') log.warn(`renderer: ${text}`, detail);
    else log.info(`renderer: ${text}`, detail);
  });

  handle(IPC.settingsGet, () => settings.get());
  handle(IPC.hotkeyGet, () => deps.getHotkeyStatuses());
  handle(IPC.hotkeySuspend, () => deps.suspendHotkeys());
  handle(IPC.hotkeyResume, () => deps.resumeHotkeys());
  handle(IPC.settingsUpdate, async (_event, raw: unknown) => {
    const previous = settings.get();
    const next = settings.update(raw);
    await deps.applySettings(next, previous);
    return next;
  });
  handle(IPC.settingsReset, async () => {
    const previous = settings.get();
    const next = settings.reset();
    await deps.applySettings(next, previous);
    return next;
  });

  handle(
    IPC.captureStartRegion,
    (_event, delay: unknown) => {
      let seconds = 0;
      if (typeof delay === 'number' && Number.isFinite(delay)) {
        seconds = Math.min(10, Math.max(0, Math.round(delay)));
      }
      // If a capture overlay is already recording, startRegion focuses that same
      // overlay instead of opening a second one.
      return capture.startRegion(seconds);
    },
    { routes: CAPTURE_ENTRY_ROUTES }
  );
  handle(
    IPC.captureRepeatRegion,
    () => {
      if (deps.isRecordingActive()) throw new Error('Finish the recording first.');
      return capture.repeatLastRegion();
    },
    { routes: CAPTURE_ENTRY_ROUTES }
  );
  handle(
    IPC.captureStartFullscreen,
    (_event, action: unknown) => {
      if (deps.isRecordingActive()) throw new Error('Finish the recording first.');
      if (!['edit', 'copy', 'save', 'print'].includes(String(action))) throw new Error('Invalid capture action');
      return capture.startFullscreen(action as CaptureAction);
    },
    { routes: CAPTURE_ENTRY_ROUTES }
  );
  handle(IPC.captureOverlayInit, (event) => capture.getOverlayInit(event.sender.id), {
    routes: OVERLAY_ROUTES
  });
  handle(IPC.captureOverlayReady, (event) => capture.markOverlayReady(event.sender.id), {
    routes: OVERLAY_ROUTES
  });
  handle(
    IPC.captureConfirm,
    (event, payload: unknown) => {
      if (!payload || typeof payload !== 'object') throw new Error('Invalid capture payload');
      const raw = payload as Record<string, unknown>;
      if (typeof raw.sessionId !== 'string' || raw.sessionId.length < 1 || raw.sessionId.length > 100) {
        throw new Error('Invalid capture session');
      }
      if (!['edit', 'copy', 'save', 'print'].includes(String(raw.action))) {
        throw new Error('Invalid capture action');
      }
      const dataUrl = validateDataUrl(raw.dataUrl);
      const displayId = displayIdNumber(raw.displayId);
      const width = finiteNumber(raw.width, 1, 100_000, 'dimensions');
      const height = finiteNumber(raw.height, 1, 100_000, 'dimensions');
      const selection = validateSelection(raw.selection);
      const confirm: OverlayConfirm = {
        sessionId: raw.sessionId,
        displayId,
        action: raw.action as CaptureAction,
        width,
        height,
        dataUrl,
        selection
      };
      return capture.confirm(event.sender.id, confirm);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(IPC.captureCancel, (event) => capture.cancel(event.sender.id), {
    routes: OVERLAY_ROUTES
  });
  handle(IPC.captureFocus, (event) => capture.focusOverlay(event.sender.id), {
    routes: OVERLAY_ROUTES
  });
  handle(
    IPC.captureInteractive,
    (event, interactive: unknown) => {
      capture.setInteractive(event.sender.id, Boolean(interactive));
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureOverlayIsolate,
    (event, isolated: unknown) => {
      capture.setDisplayIsolated(event.sender.id, Boolean(isolated));
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureRecordingMode,
    (event, active: unknown) => {
      capture.setRecordingMode(event.sender.id, Boolean(active));
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureRecordingAnnotations,
    (_event, active: unknown) => {
      deps.liveAnnotate.setRecordingMode(Boolean(active));
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureFrame,
    (event, request: unknown) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid frame request');
      const raw = request as Record<string, unknown>;
      const displayId = displayIdNumber(raw.displayId);
      const region = validateRegion(raw.region, 1);
      const frameRequest: CaptureFrameRequest = { displayId, region };
      return capture.captureRegionFrame(event.sender.id, frameRequest);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureAutoScrollStart,
    (event, request: unknown) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid auto-scroll request');
      const raw = request as Record<string, unknown>;
      const displayId = displayIdNumber(raw.displayId);
      const region = validateRegion(raw.region, 1);
      const autoScroll: AutoScrollRequest = { displayId, region };
      return capture.startAutoScroll(event.sender.id, autoScroll);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(IPC.captureAutoScrollStop, (event) => capture.stopAutoScroll(event.sender.id), {
    routes: OVERLAY_ROUTES
  });
  handle(
    IPC.captureSelectDisplay,
    (event, displayId: unknown, fullscreen: unknown) => {
      return capture.selectDisplay(event.sender.id, displayIdNumber(displayId), fullscreen !== false);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(IPC.captureListWindows, () => capture.listWindows(), {
    routes: CAPTURE_ENTRY_ROUTES
  });
  handle(
    IPC.captureWindow,
    (_event, sourceId: unknown, action: unknown) => {
      if (typeof sourceId !== 'string' || sourceId.length < 1 || sourceId.length > 512) {
        throw new Error('Invalid window source');
      }
      if (action !== undefined && !['edit', 'copy', 'save', 'print'].includes(String(action))) {
        throw new Error('Invalid capture action');
      }
      if (deps.isRecordingActive()) throw new Error('Finish the recording first.');
      return capture.captureWindow(sourceId, (action as CaptureAction | undefined) ?? 'edit');
    },
    { routes: CAPTURE_ENTRY_ROUTES }
  );
  handle(
    IPC.captureWindowAt,
    (_event, point: unknown) => {
      if (!point || typeof point !== 'object') throw new Error('Invalid pointer');
      const raw = point as Record<string, unknown>;
      return capture.windowAtPoint({
        x: finiteNumber(raw.x, -1e6, 1e6, 'pointer'),
        y: finiteNumber(raw.y, -1e6, 1e6, 'pointer')
      });
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureSelectionDragStart,
    (event) => capture.beginSelectionDrag(event.sender.id),
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureSelectionDragStop,
    (event) => capture.endSelectionDrag(event.sender.id),
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureShareSelection,
    (event, payload: unknown) => {
      if (payload === null || payload === undefined) {
        capture.shareSelection(event.sender.id, null);
        return;
      }
      if (typeof payload !== 'object') throw new Error('Invalid shared selection');
      const raw = payload as Record<string, unknown>;
      const rect = validateSelection(raw.globalRect);
      if (raw.shape !== 'rect' && raw.shape !== 'ellipse') throw new Error('Invalid selection shape');
      const shared: SharedSelection = {
        originDisplayId: displayIdNumber(raw.originDisplayId),
        globalRect: rect,
        shape: raw.shape,
        active: raw.active !== false
      };
      capture.shareSelection(event.sender.id, shared);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.captureDisplayImage,
    (event, displayId: unknown) => capture.displayImage(event.sender.id, displayIdNumber(displayId)),
    { routes: OVERLAY_ROUTES }
  );

  handle(
    IPC.editorGetCapture,
    (_event, id: unknown) => library.getCapture(validateId(id)),
    { routes: EDITOR_ROUTES }
  );
  handle(
    IPC.editorGetImage,
    (_event, id: unknown) => {
      const record = library.getCapture(validateId(id));
      if (!record) throw new Error('Screenshot not found');
      const image = nativeImage.createFromPath(record.path);
      if (image.isEmpty()) throw new Error('Screenshot could not be decoded');
      return image.toDataURL();
    },
    { routes: EDITOR_ROUTES }
  );
  handle(IPC.editorClipboardImage, () => clipboardImageDataUrl(), {
    routes: EDITOR_ROUTES
  });
  handle(
    IPC.editorSave,
    (event, request: SaveRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid save request');
      const dataUrl = validateDataUrl(request.dataUrl);
      if (request.format !== 'png' && request.format !== 'jpeg') throw new Error('Invalid image format');
      return capture.saveDataUrl(
        dataUrl,
        request.format,
        Math.min(100, Math.max(30, Number(request.quality) || 90)),
        typeof request.suggestedName === 'string' ? request.suggestedName.slice(0, 160) : undefined,
        BrowserWindow.fromWebContents(event.sender)
      );
    },
    { routes: EDITOR_ROUTES }
  );
  handle(
    IPC.editorCopy,
    async (_event, dataUrl: unknown) => {
      await capture.copyDataUrl(validateDataUrl(dataUrl), true);
    },
    { routes: EDITOR_ROUTES }
  );
  handle(
    IPC.editorPrint,
    async (_event, dataUrl: unknown) => {
      await printImage(validateDataUrl(dataUrl));
    },
    { routes: EDITOR_ROUTES }
  );
  handle(
    IPC.editorClose,
    (event) => BrowserWindow.fromWebContents(event.sender)?.close(),
    { routes: EDITOR_ROUTES }
  );

  handle(IPC.ocrLanguages, () => deps.ocr.languages(), { routes: OCR_ROUTES });
  handle(
    IPC.ocrRecognize,
    (_event, request: OcrRecognizeRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid OCR request');
      const dataUrl = validateDataUrl(request.dataUrl);
      const language = request.language;
      if (language !== undefined && typeof language !== 'string') throw new Error('Invalid OCR language');
      if (typeof language === 'string' && !/^[A-Za-z0-9_-]{1,35}$/.test(language.trim())) {
        throw new Error('Invalid OCR language');
      }
      return deps.ocr.recognize({ dataUrl, language: language || undefined });
    },
    { routes: OCR_ROUTES }
  );
  handle(
    IPC.ocrCopyText,
    (_event, text: unknown) => {
      if (typeof text !== 'string' || !text.trim()) throw new Error('No text to copy');
      if (text.length > 4_000_000) throw new Error('The extracted text is too large to copy');
      deps.ocr.copyText(text);
    },
    { routes: OCR_ROUTES }
  );
  handle(
    IPC.ocrSaveText,
    (event, request: OcrSaveRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid text save request');
      if (typeof request.text !== 'string' || !request.text.trim()) throw new Error('No text to save');
      if (request.text.length > 4_000_000) throw new Error('The extracted text is too large to save');
      if (request.suggestedName !== undefined && typeof request.suggestedName !== 'string') {
        throw new Error('Invalid file name');
      }
      return deps.ocr.saveText(
        {
          text: request.text,
          suggestedName: request.suggestedName?.slice(0, 160)
        },
        BrowserWindow.fromWebContents(event.sender)
      );
    },
    { routes: OCR_ROUTES }
  );
  handle(IPC.ocrLanguageSettings, () => deps.ocr.openLanguageSettings(), {
    routes: OCR_ROUTES
  });

  handle(IPC.libraryList, () => library.list());
  handle(IPC.libraryDeleteCapture, (_event, id: unknown) => library.deleteCapture(validateId(id)));
  handle(IPC.libraryOpenCapture, (_event, id: unknown) => {
    const record = library.getCapture(validateId(id));
    if (!record) throw new Error('Screenshot not found');
    windows.showEditor(record.id);
  });
  handle(IPC.libraryImportImage, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Open an image',
      properties: ['openFile'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }
      ]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const record = library.importImage(result.filePaths[0]);
    windows.showEditor(record.id);
    return record;
  });
  handle(
    IPC.libraryImportClipboard,
    async () => {
      const dataUrl = await clipboardImageDataUrl();
      if (!dataUrl) return null;
      const record = library.addCapture(dataUrl, 'clipboard');
      windows.showEditor(record.id);
      return record;
    },
    { routes: CAPTURE_ENTRY_ROUTES }
  );
  handle(
    IPC.libraryOpenRecording,
    (_event, id: unknown) => {
      const record = library.getRecording(validateId(id));
      if (!record) throw new Error('Recording not found');
      windows.showRecordingEditor(record.id);
    },
    { routes: ['/home', '/gallery', '/recording', '/overlay'] }
  );
  handle(
    IPC.libraryDeleteRecording,
    (_event, id: unknown) => {
      library.deleteRecording(validateId(id));
    },
    { routes: ['/home', '/gallery', '/recording'] }
  );
  handle(
    IPC.librarySaveRecordingEdit,
    (_event, raw: unknown) => {
      if (!raw || typeof raw !== 'object') throw new Error('Invalid recording export');
      const request = raw as Partial<RecordingSaveEditRequest>;
      const buffer = byteBuffer(request.data, 4 * 1024 * 1024 * 1024);
      if (!buffer) throw new Error('Invalid recording export data');
      if (typeof request.mimeType !== 'string' || request.mimeType.length > 80) {
        throw new Error('Invalid recording format');
      }
      const width = finiteNumber(request.width, 2, 100_000, 'width');
      const height = finiteNumber(request.height, 2, 100_000, 'height');
      const durationMs = finiteNumber(request.durationMs, 0, 24 * 60 * 60 * 1000, 'duration');
      const fps = request.fps === 60 ? 60 : 30;
      if (!['none', 'microphone', 'system', 'both'].includes(String(request.audioSource))) {
        throw new Error('Invalid audio source');
      }
      return library.addEditedRecording(buffer, {
        mimeType: request.mimeType,
        width: Math.round(width),
        height: Math.round(height),
        fps,
        durationMs: Math.round(durationMs),
        hasAudio: request.hasAudio === true,
        audioActive: request.audioActive === true,
        audioSource: request.audioSource as RecordingSaveEditRequest['audioSource'],
        suggestedName: typeof request.suggestedName === 'string' ? request.suggestedName.slice(0, 160) : undefined
      });
    },
    { routes: RECORDING_EDITOR_ROUTES }
  );
  handle(
    IPC.libraryTranscribeRecording,
    (_event, id: unknown, language: unknown) => {
      const clean = validateId(id);
      if (typeof language !== 'string' || language.length > 24) throw new Error('Invalid language');
      return transcribeRecording(library, clean, language);
    },
    { routes: RECORDING_EDITOR_ROUTES }
  );
  handle(
    IPC.libraryBulkExport,
    async (event, raw: unknown) => {
      if (!raw || typeof raw !== 'object') throw new Error('Invalid export request');
      const request = raw as Record<string, unknown>;
      const captureIds = validateIdList(request.captureIds);
      const recordingIds = validateIdList(request.recordingIds);
      if (!captureIds.length && !recordingIds.length) {
        return { canceled: true, exported: 0 };
      }
      const parent = BrowserWindow.fromWebContents(event.sender);
      const options: Electron.OpenDialogOptions = {
        title: 'Export selected items',
        properties: ['openDirectory', 'createDirectory']
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) {
        return { canceled: true, exported: 0 };
      }
      const exported = library.bulkExport(captureIds, recordingIds, result.filePaths[0]);
      return exported;
    },
    { routes: ['/home', '/gallery'] }
  );
  handle(
    IPC.libraryBulkDelete,
    (_event, raw: unknown): BulkDeleteResult => {
      if (!raw || typeof raw !== 'object') throw new Error('Invalid delete request');
      const request = raw as Record<string, unknown>;
      return library.bulkDelete(validateIdList(request.captureIds), validateIdList(request.recordingIds));
    },
    { routes: ['/home', '/gallery'] }
  );
  handle(
    IPC.libraryCleanup,
    (): StorageCleanupResult => library.cleanupStorage(),
    { routes: ['/home', '/gallery'] }
  );
  handle(IPC.libraryOpenCaptures, () => shell.openPath(appPaths().captures));

  handle(IPC.updateCheck, (_event, manual: unknown) => updates.check(Boolean(manual)), {
    routes: UPDATE_ROUTES
  });
  handle(IPC.updateStatus, () => updates.status(), { routes: UPDATE_ROUTES });
  handle(
    IPC.updateDismiss,
    (_event, kind: unknown) => {
      if (kind !== 'later' && kind !== 'skip') throw new Error('Invalid update dismissal');
      return updates.dismiss(kind);
    },
    { routes: UPDATE_ROUTES }
  );
  handle(IPC.updateOpen, () => updates.open(), { routes: UPDATE_ROUTES });
  handle(IPC.updateInstall, () => updates.install(), { routes: UPDATE_ROUTES });
  handle(IPC.updateDownload, () => updates.download(), { routes: UPDATE_ROUTES });
  handle(IPC.updateCancel, () => updates.cancel(), { routes: UPDATE_ROUTES });
  handle(IPC.updateCurrentProgress, () => updates.progress(), { routes: UPDATE_ROUTES });
  handle(IPC.updateWhatsNew, () => updates.whatsNew(), { routes: UPDATE_ROUTES });
  handle(IPC.updateMarkWhatsNewSeen, () => updates.markWhatsNewSeen(), { routes: UPDATE_ROUTES });
  handle(
    IPC.updateNotes,
    (_event, version: unknown) =>
      updates.notes(typeof version === 'string' ? version.slice(0, 80) : APP_VERSION),
    { routes: UPDATE_ROUTES }
  );

  handle(IPC.notifyShow, (_event, title: unknown, body: unknown) => {
    if (!settings.get().general.notifications || !Notification.isSupported()) return;
    const notification = new Notification({
      title: String(title).slice(0, 120),
      body: String(body).slice(0, 600),
      icon: iconPath
    });
    notification.show();
  });

  handle(IPC.annotateToggle, () => deps.liveAnnotate.toggle(), {
    routes: ['/home', '/settings']
  });
  handle(IPC.annotateStop, () => deps.liveAnnotate.stop(), {
    routes: ANNOTATE_CONTROL_ROUTES
  });
  handle(IPC.annotateResume, () => deps.liveAnnotate.resume(), {
    routes: ANNOTATE_CONTROL_ROUTES
  });
  handle(
    IPC.annotateCloseDecision,
    (event, decision: unknown) => {
      if (decision !== 'clear' && decision !== 'keep' && decision !== 'cancel') {
        throw new Error('Invalid close decision');
      }
      deps.liveAnnotate.closeDecision(event.sender.id, decision);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(IPC.annotateGetInit, (event) => deps.liveAnnotate.getInit(event.sender.id), {
    routes: ANNOTATE_ROUTES
  });
  handle(
    IPC.annotateSelectTool,
    (event, tool: unknown) => {
      deps.liveAnnotate.selectTool(event.sender.id, tool);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateRememberDefaults,
    async (_event, patch: unknown) => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('Invalid live annotation defaults');
      }
      const raw = patch as Record<string, unknown>;
      const allowed = [
        'defaultTool',
        'color',
        'width',
        'highlighterColor',
        'highlighterWidth',
        'textSize',
        'textBold',
        'textBackground',
        'textOutline',
        'noteColor',
        'shapeFill',
        'shapeDashed',
        'emoji',
        'showClicks',
        'clickEffect',
        'clickEffectTools',
        'dimOpacity',
        'autoClearSeconds',
        'laserMode',
        'magnifierSize',
        'magnifierZoom',
        'showPointerRing',
        'toolbarOnEveryMonitor',
        'toolbarFollowMouse',
        'includeInRecording',
        'reduceMotion'
      ];
      const clean: Record<string, unknown> = {};
      for (const key of allowed) {
        if (key in raw) clean[key] = raw[key];
      }
      if (Object.keys(clean).length === 0) return settings.get();
      const previous = settings.get();
      const next = settings.update({
        ...previous,
        annotate: { ...previous.annotate, ...clean }
      });
      await deps.applySettings(next, previous);
      return next;
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateMoveToolbar,
    (event, displayId: unknown) => {
      deps.liveAnnotate.moveToolbar(event.sender.id, displayId);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateToolbarDragBegin,
    (event, drag: unknown) => deps.liveAnnotate.beginToolbarDrag(event.sender.id, drag),
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateToolbarDragEnd,
    (event, drag: unknown) => {
      deps.liveAnnotate.endToolbarDrag(event.sender.id, drag);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateToolbarHover,
    (event, hover: unknown) => {
      deps.liveAnnotate.setToolbarHover(event.sender.id, hover);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateHoldTool,
    (event, tool: unknown) => {
      deps.liveAnnotate.holdTool(event.sender.id, tool);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateSetPaused,
    (event, paused: unknown) => {
      deps.liveAnnotate.setPaused(event.sender.id, Boolean(paused));
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateSetLocked,
    (event, locked: unknown) => {
      deps.liveAnnotate.setLocked(event.sender.id, Boolean(locked));
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(IPC.annotateToggleSpotlight, (event) => deps.liveAnnotate.toggleSpotlight(event.sender.id), {
    routes: ANNOTATE_ROUTES
  });
  ipcMain.on(IPC.annotateDocument, (event, displayId: unknown, annotations: unknown) => {
    if (!isTrustedIpcSender(event) || senderRoute(event) !== '/annotate') return;
    if (typeof displayId !== 'number' || !Number.isFinite(displayId)) return;
    deps.liveAnnotate.setDocument(event.sender.id, displayId, annotations);
  });
  handle(IPC.annotateMagnifierSource, (event) => deps.liveAnnotate.magnifierSource(event.sender.id), {
    routes: ANNOTATE_ROUTES
  });
  handle(
    IPC.annotateSnapshotScreen,
    (event, point: unknown) => {
      const target =
        point &&
        typeof point === 'object' &&
        Number.isFinite((point as { x?: unknown }).x) &&
        Number.isFinite((point as { y?: unknown }).y)
          ? { x: Number((point as { x: number }).x), y: Number((point as { y: number }).y) }
          : undefined;
      return deps.liveAnnotate.snapshotScreen(event.sender.id, target);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateSaveSnapshot,
    (event, request: LiveAnnotateSnapshotRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid snapshot request');
      if (request.displayLabel !== undefined && typeof request.displayLabel !== 'string') {
        throw new Error('Invalid snapshot request');
      }
      validateDataUrl(request.dataUrl);
      return deps.liveAnnotate.saveSnapshot(event.sender.id, request);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateSendToEditor,
    (event, request: LiveAnnotateSnapshotRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid snapshot request');
      if (request.displayLabel !== undefined && typeof request.displayLabel !== 'string') {
        throw new Error('Invalid snapshot request');
      }
      validateDataUrl(request.dataUrl);
      return deps.liveAnnotate.sendToEditor(event.sender.id, request);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotatePrintSnapshot,
    (event, dataUrl: unknown) => {
      validateDataUrl(dataUrl);
      return deps.liveAnnotate.printSnapshot(event.sender.id, dataUrl);
    },
    { routes: ANNOTATE_ROUTES }
  );
  handle(
    IPC.annotateCopySnapshot,
    async (event, dataUrl: unknown) => {
      validateDataUrl(dataUrl);
      await deps.liveAnnotate.copySnapshot(event.sender.id, dataUrl);
    },
    { routes: ANNOTATE_ROUTES }
  );

  handle(
    IPC.recordingPermissions,
    async () => {
      const recording = await deps.getRecording();
      return recording.permissions();
    },
    { routes: RECORDING_PERMISSION_ROUTES }
  );
  handle(
    IPC.recordingRequestMicrophone,
    async (event) => {
      const recording = await deps.getRecording();
      return recording.requestMicrophoneAccess(event.sender.id);
    },
    { routes: RECORDING_PERMISSION_ROUTES }
  );
  handle(
    IPC.recordingMarkPermission,
    async (_event, kind: unknown, granted: unknown) => {
      if (kind !== 'microphone' && kind !== 'screen') throw new Error('Invalid permission');
      const recording = await deps.getRecording();
      recording.markPermission(kind, Boolean(granted));
    },
    { routes: RECORDING_PERMISSION_ROUTES }
  );
  handle(
    IPC.recordingOpenSettings,
    async (_event, kind: unknown) => {
      if (kind !== 'microphone' && kind !== 'screen' && kind !== 'system-audio') {
        throw new Error('Invalid permission target');
      }
      const recording = await deps.getRecording();
      return recording.openPrivacySettings(kind as RecordingPermissionKind);
    },
    { routes: RECORDING_PERMISSION_ROUTES }
  );
  handle(
    IPC.recordingBegin,
    async (event, request: RecordingStartRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid recording request');
      const recording = await deps.getRecording();
      return recording.begin(event.sender.id, request);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingChunk,
    async (event, chunk: unknown) => {
      const recording = await deps.getRecording();
      return recording.appendChunk(event.sender.id, chunk);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingFinish,
    async (event, request: RecordingFinishRequest) => {
      if (!request || typeof request !== 'object') throw new Error('Invalid recording result');
      const recording = await deps.getRecording();
      return recording.finish(event.sender.id, request);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingRead,
    async (event) => {
      const recording = await deps.getRecording();
      return recording.read(event.sender.id);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingSave,
    async (event) => {
      const recording = await deps.getRecording();
      if (!recording.isActive()) throw new Error('No recording to save');
      return recording.save(event.sender.id);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingSaveGif,
    async (event, data: unknown) => {
      const recording = await deps.getRecording();
      if (!recording.isActive()) throw new Error('No recording to save');
      return recording.saveGif(event.sender.id, data);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingDiscard,
    async (event) => {
      const recording = await deps.getRecording();
      return recording.discard(event.sender.id);
    },
    { routes: OVERLAY_ROUTES }
  );
  handle(
    IPC.recordingDetach,
    async (event) => {
      const recording = await deps.getRecording();
      return recording.detach(event.sender.id);
    },
    { routes: OVERLAY_ROUTES }
  );

  handle(IPC.memoryStats, () => deps.memory.stats());
  handle(IPC.memoryCollect, () => deps.memory.collect('manual', 'normal'));
}
