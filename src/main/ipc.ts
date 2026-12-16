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
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Settings } from '../shared/settings';
import { printImage } from './print';
import type {
  AppInfo,
  AutoScrollRequest,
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
  SaveRequest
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
import { appPaths } from './paths';
import { log } from './logger';

interface IpcDependencies {
  windows: WindowManager;
  settings: SettingsStore;
  capture: CaptureService;
  library: Library;
  updates: UpdateService;
  ocr: OcrService;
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

function handle(channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error(`IPC ${channel} failed`, { message, args: summarizeArgs(args) });
      throw new Error(message);
    }
  });
}

function summarizeArgs(args: unknown[]): unknown {
  return args.map((arg) => {
    if (typeof arg === 'string') return arg.length > 200 ? `${arg.slice(0, 60)}…(${arg.length})` : arg;
    if (arg instanceof ArrayBuffer) return `[ArrayBuffer ${arg.byteLength} bytes]`;
    if (ArrayBuffer.isView(arg)) return `[${arg.constructor.name} ${arg.byteLength} bytes]`;
    if (arg && typeof arg === 'object') {
      const record = arg as Record<string, unknown>;
      if (typeof record.dataUrl === 'string') {
        return { ...record, dataUrl: `[${record.dataUrl.slice(0, 30)}… ${record.dataUrl.length} chars]` };
      }
    }
    return arg;
  });
}

function validateDataUrl(value: unknown): string {
  if (typeof value !== 'string' || !/^data:image\/(?:png|jpeg);base64,/.test(value)) {
    throw new Error('Invalid image payload');
  }
  return value;
}

function validateId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(value)) throw new Error('Invalid id');
  return value;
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
      'support email: contact@rajatmalik.dev',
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
    if (typeof url !== 'string' || !/^(https?|mailto):/i.test(url)) throw new Error('Unsupported link');
    await shell.openExternal(url);
  });
  handle(IPC.appShowItem, (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path');
    if (existsSync(path) && !path.endsWith('\\') && !path.endsWith('/')) shell.showItemInFolder(path);
    else void shell.openPath(path);
  });
  handle(IPC.appOpenPath, async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path');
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
    if (level === 'error') log.error(`renderer: ${text}`, detail);
    else if (level === 'warn') log.warn(`renderer: ${text}`, detail);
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
    deps.broadcast(IPC.settingsChanged, next);
    return next;
  });
  handle(IPC.settingsReset, async () => {
    const previous = settings.get();
    const next = settings.reset();
    await deps.applySettings(next, previous);
    deps.broadcast(IPC.settingsChanged, next);
    return next;
  });

  handle(IPC.captureStartRegion, () => {
    // If a capture overlay is already recording, startRegion focuses that same
    // overlay instead of opening a second one.
    return capture.startRegion();
  });
  handle(IPC.captureStartFullscreen, (_event, action: unknown) => {
    if (deps.isRecordingActive()) throw new Error('Finish the recording first.');
    if (!['edit', 'copy', 'save', 'print'].includes(String(action))) throw new Error('Invalid capture action');
    return capture.startFullscreen(action as CaptureAction);
  });
  handle(IPC.captureOverlayInit, (event) => capture.getOverlayInit(event.sender.id));
  handle(IPC.captureOverlayReady, (event) => capture.markOverlayReady(event.sender.id));
  handle(IPC.captureConfirm, (event, payload: OverlayConfirm) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid capture payload');
    validateDataUrl(payload.dataUrl);
    if (!Number.isFinite(payload.displayId)) throw new Error('Invalid display');
    if (!Number.isFinite(payload.width) || !Number.isFinite(payload.height)) throw new Error('Invalid dimensions');
    if (!payload.selection || !Number.isFinite(payload.selection.x) || !Number.isFinite(payload.selection.y)) {
      throw new Error('Invalid selection');
    }
    return capture.confirm(event.sender.id, payload);
  });
  handle(IPC.captureCancel, (event) => capture.cancel(event.sender.id));
  handle(IPC.captureFocus, (event) => capture.focusOverlay(event.sender.id));
  handle(IPC.captureInteractive, (event, interactive: unknown) => {
    capture.setInteractive(event.sender.id, Boolean(interactive));
  });
  handle(IPC.captureRecordingMode, (event, active: unknown) => {
    capture.setRecordingMode(event.sender.id, Boolean(active));
  });
  handle(IPC.captureFrame, (event, request: CaptureFrameRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid frame request');
    if (!Number.isFinite(request.displayId)) throw new Error('Invalid display');
    if (!request.region || !Number.isFinite(request.region.width) || !Number.isFinite(request.region.height)) {
      throw new Error('Invalid frame region');
    }
    return capture.captureRegionFrame(event.sender.id, request);
  });
  handle(IPC.captureAutoScrollStart, (event, request: AutoScrollRequest) =>
    capture.startAutoScroll(event.sender.id, request)
  );
  handle(IPC.captureAutoScrollStop, (event) => capture.stopAutoScroll(event.sender.id));
  handle(IPC.captureSelectDisplay, (event, displayId: unknown, fullscreen: unknown) => {
    if (!Number.isFinite(displayId)) throw new Error('Invalid display');
    return capture.selectDisplay(event.sender.id, Number(displayId), fullscreen !== false);
  });

  handle(IPC.editorGetCapture, (_event, id: unknown) => library.getCapture(validateId(id)));
  handle(IPC.editorGetImage, (_event, id: unknown) => {
    const record = library.getCapture(validateId(id));
    if (!record) throw new Error('Screenshot not found');
    const image = nativeImage.createFromPath(record.path);
    if (image.isEmpty()) throw new Error('Screenshot could not be decoded');
    return image.toDataURL();
  });
  handle(IPC.editorSave, (event, request: SaveRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid save request');
    validateDataUrl(request.dataUrl);
    if (request.format !== 'png' && request.format !== 'jpeg') throw new Error('Invalid image format');
    return capture.saveDataUrl(
      request.dataUrl,
      request.format,
      Math.min(100, Math.max(30, Number(request.quality) || 90)),
      request.suggestedName,
      BrowserWindow.fromWebContents(event.sender)
    );
  });
  handle(IPC.editorCopy, async (_event, dataUrl: unknown) => {
    await capture.copyDataUrl(validateDataUrl(dataUrl), true);
  });
  handle(IPC.editorPrint, async (_event, dataUrl: unknown) => {
    await printImage(validateDataUrl(dataUrl));
  });
  handle(IPC.editorClose, (event) => BrowserWindow.fromWebContents(event.sender)?.close());

  handle(IPC.ocrLanguages, () => deps.ocr.languages());
  handle(IPC.ocrRecognize, (_event, request: OcrRecognizeRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid OCR request');
    const dataUrl = validateDataUrl(request.dataUrl);
    const language = request.language;
    if (language !== undefined && typeof language !== 'string') throw new Error('Invalid OCR language');
    if (typeof language === 'string' && language.length > 32) throw new Error('Invalid OCR language');
    return deps.ocr.recognize({ dataUrl, language: language || undefined });
  });
  handle(IPC.ocrCopyText, (_event, text: unknown) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('No text to copy');
    if (text.length > 4_000_000) throw new Error('The extracted text is too large to copy');
    deps.ocr.copyText(text);
  });
  handle(IPC.ocrSaveText, (event, request: OcrSaveRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid text save request');
    if (typeof request.text !== 'string' || !request.text.trim()) throw new Error('No text to save');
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
  });
  handle(IPC.ocrLanguageSettings, () => deps.ocr.openLanguageSettings());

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
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
        { name: 'All files', extensions: ['*'] }
      ]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const record = library.importImage(result.filePaths[0]);
    windows.showEditor(record.id);
    return record;
  });
  handle(IPC.libraryOpenCaptures, () => shell.openPath(appPaths().captures));

  handle(IPC.updateCheck, (_event, manual: unknown) => updates.check(Boolean(manual)));
  handle(IPC.updateStatus, () => updates.status());
  handle(IPC.updateDismiss, (_event, kind: unknown) => {
    if (kind !== 'later' && kind !== 'skip') throw new Error('Invalid update dismissal');
    return updates.dismiss(kind);
  });
  handle(IPC.updateOpen, () => updates.open());
  handle(IPC.updateInstall, () => updates.install());
  handle(IPC.updateDownload, () => updates.download());
  handle(IPC.updateCancel, () => updates.cancel());
  handle(IPC.updateCurrentProgress, () => updates.progress());
  handle(IPC.updateWhatsNew, () => updates.whatsNew());
  handle(IPC.updateMarkWhatsNewSeen, () => updates.markWhatsNewSeen());
  handle(IPC.updateNotes, (_event, version: unknown) =>
    updates.notes(typeof version === 'string' ? version : APP_VERSION)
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

  handle(IPC.annotateToggle, () => deps.liveAnnotate.toggle());
  handle(IPC.annotateStop, () => deps.liveAnnotate.stop());
  handle(IPC.annotateCloseDecision, (event, decision: unknown) => {
    if (decision !== 'clear' && decision !== 'keep' && decision !== 'cancel') {
      throw new Error('Invalid close decision');
    }
    deps.liveAnnotate.closeDecision(event.sender.id, decision);
  });
  handle(IPC.annotateGetInit, (event) => deps.liveAnnotate.getInit(event.sender.id));
  handle(IPC.annotateSelectTool, (event, tool: unknown) => {
    deps.liveAnnotate.selectTool(event.sender.id, tool);
  });
  handle(IPC.annotateMoveToolbar, (event, displayId: unknown) => {
    deps.liveAnnotate.moveToolbar(event.sender.id, displayId);
  });
  handle(IPC.annotateToolbarDragBegin, (event, drag: unknown) =>
    deps.liveAnnotate.beginToolbarDrag(event.sender.id, drag)
  );
  handle(IPC.annotateToolbarDragEnd, (event, drag: unknown) => {
    deps.liveAnnotate.endToolbarDrag(event.sender.id, drag);
  });
  handle(IPC.annotateResume, () => deps.liveAnnotate.resume());
  handle(IPC.annotateToolbarHover, (event, hover: unknown) => {
    deps.liveAnnotate.setToolbarHover(event.sender.id, hover);
  });
  handle(IPC.annotateHoldTool, (event, tool: unknown) => {
    deps.liveAnnotate.holdTool(event.sender.id, tool);
  });
  handle(IPC.annotateSetPaused, (event, paused: unknown) => {
    deps.liveAnnotate.setPaused(event.sender.id, Boolean(paused));
  });
  handle(IPC.annotateSetLocked, (event, locked: unknown) => {
    deps.liveAnnotate.setLocked(event.sender.id, Boolean(locked));
  });
  handle(IPC.annotateToggleSpotlight, (event) => deps.liveAnnotate.toggleSpotlight(event.sender.id));
  ipcMain.on(IPC.annotateDocument, (event, displayId: unknown, annotations: unknown) => {
    deps.liveAnnotate.setDocument(event.sender.id, displayId, annotations);
  });
  handle(IPC.annotateMagnifierSource, (event) => deps.liveAnnotate.magnifierSource(event.sender.id));
  handle(IPC.annotateSnapshotScreen, (event, point: unknown) => {
    const target =
      point &&
      typeof point === 'object' &&
      Number.isFinite((point as { x?: unknown }).x) &&
      Number.isFinite((point as { y?: unknown }).y)
        ? { x: Number((point as { x: number }).x), y: Number((point as { y: number }).y) }
        : undefined;
    return deps.liveAnnotate.snapshotScreen(event.sender.id, target);
  });
  handle(IPC.annotateSaveSnapshot, (event, request: LiveAnnotateSnapshotRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid snapshot request');
    validateDataUrl(request.dataUrl);
    return deps.liveAnnotate.saveSnapshot(event.sender.id, request);
  });
  handle(IPC.annotateSendToEditor, (event, request: LiveAnnotateSnapshotRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid snapshot request');
    validateDataUrl(request.dataUrl);
    return deps.liveAnnotate.sendToEditor(event.sender.id, request);
  });
  handle(IPC.annotatePrintSnapshot, (event, dataUrl: unknown) => {
    validateDataUrl(dataUrl);
    return deps.liveAnnotate.printSnapshot(event.sender.id, dataUrl);
  });
  handle(IPC.annotateCopySnapshot, async (event, dataUrl: unknown) => {
    await deps.liveAnnotate.copySnapshot(event.sender.id, dataUrl);
  });

  handle(IPC.recordingPermissions, async () => {
    const recording = await deps.getRecording();
    return recording.permissions();
  });
  handle(IPC.recordingRequestMicrophone, async (event) => {
    const recording = await deps.getRecording();
    return recording.requestMicrophoneAccess(event.sender.id);
  });
  handle(IPC.recordingMarkPermission, async (_event, kind: unknown, granted: unknown) => {
    if (kind !== 'microphone' && kind !== 'screen') throw new Error('Invalid permission');
    const recording = await deps.getRecording();
    recording.markPermission(kind, Boolean(granted));
  });
  handle(IPC.recordingOpenSettings, async (_event, kind: unknown) => {
    if (kind !== 'microphone' && kind !== 'screen' && kind !== 'system-audio') {
      throw new Error('Invalid permission target');
    }
    const recording = await deps.getRecording();
    return recording.openPrivacySettings(kind as RecordingPermissionKind);
  });
  handle(IPC.recordingBegin, async (event, request: RecordingStartRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid recording request');
    const recording = await deps.getRecording();
    return recording.begin(event.sender.id, request);
  });
  handle(IPC.recordingChunk, async (event, chunk: unknown) => {
    const recording = await deps.getRecording();
    return recording.appendChunk(event.sender.id, chunk);
  });
  handle(IPC.recordingFinish, async (event, request: RecordingFinishRequest) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid recording result');
    const recording = await deps.getRecording();
    return recording.finish(event.sender.id, request);
  });
  handle(IPC.recordingRead, async (event) => {
    const recording = await deps.getRecording();
    return recording.read(event.sender.id);
  });
  handle(IPC.recordingSave, async (event) => {
    const recording = await deps.getRecording();
    if (!recording.isActive()) throw new Error('No recording to save');
    return recording.save(event.sender.id);
  });
  handle(IPC.recordingSaveGif, async (event, data: unknown) => {
    const recording = await deps.getRecording();
    if (!recording.isActive()) throw new Error('No recording to save');
    return recording.saveGif(event.sender.id, data);
  });
  handle(IPC.recordingDiscard, async (event) => {
    const recording = await deps.getRecording();
    return recording.discard(event.sender.id);
  });

  handle(IPC.debugCaptureWindow, async (event, path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path');
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow() ?? windows.allWindows()[0];
    if (!win) throw new Error('No window to capture');
    const image = await win.webContents.capturePage();
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, image.toPNG());
    return target;
  });
}
