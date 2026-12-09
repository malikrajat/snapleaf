import { contextBridge, ipcRenderer } from 'electron';
import type {
  CaptureAction,
  HotkeyStatus,
  LaserEvent,
  NavigateMessage,
  OcrRecognizeRequest,
  OcrSaveRequest,
  OverlayConfirm,
  OverlayDisplayTarget,
  OverlayInit,
  SaveRequest,
  SnapleafApi,
  UpdateCheckResult,
  UpdateDismissKind,
  UpdateProgress,
} from '../shared/types';
import type { Settings } from '../shared/settings';
import type {
  MediaPermissionState,
  RecordingFinishRequest,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingResult,
  RecordingStartRequest,
  RecordingStarted
} from '../shared/recording';
import { IPC } from '../shared/types';

function on<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: SnapleafApi = {
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
    quit: () => void ipcRenderer.invoke(IPC.appQuit),
    minimize: () => void ipcRenderer.invoke(IPC.appMinimize),
    maximize: () => void ipcRenderer.invoke(IPC.appMaximize),
    close: () => void ipcRenderer.invoke(IPC.appClose),
    openExternal: (url: string) => ipcRenderer.invoke(IPC.appOpenExternal, url),
    showItemInFolder: (path: string) => ipcRenderer.invoke(IPC.appShowItem, path),
    openPath: (path: string) => ipcRenderer.invoke(IPC.appOpenPath, path),
    openSettings: () => void ipcRenderer.invoke(IPC.appOpenSettings),
    openGallery: () => void ipcRenderer.invoke(IPC.appOpenGallery),
    chooseDirectory: () => ipcRenderer.invoke(IPC.appChooseDirectory),
    diagnostics: () => ipcRenderer.invoke(IPC.appDiagnostics),
    copyDiagnostics: () => ipcRenderer.invoke(IPC.appCopyDiagnostics),
    log: (level, message, meta) => void ipcRenderer.invoke(IPC.appLog, level, message, meta),
    onNavigate: (callback: (message: NavigateMessage) => void) => on(IPC.appNavigate, callback)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (settings: Settings) => ipcRenderer.invoke(IPC.settingsUpdate, settings),
    reset: () => ipcRenderer.invoke(IPC.settingsReset),
    getHotkeyStatus: () => ipcRenderer.invoke(IPC.hotkeyGet),
    onChanged: (callback: (settings: Settings) => void) => on(IPC.settingsChanged, callback),
    onHotkeyStatus: (callback: (status: HotkeyStatus[]) => void) => on(IPC.hotkeyStatus, callback)
  },
  capture: {
    startRegion: () => ipcRenderer.invoke(IPC.captureStartRegion),
    startFullscreen: (action: CaptureAction) => ipcRenderer.invoke(IPC.captureStartFullscreen, action),
    getOverlayInit: () => ipcRenderer.invoke(IPC.captureOverlayInit),
    onInit: (callback: (init: OverlayInit | null) => void) => on(IPC.captureOverlayPush, callback),
    selectDisplay: (displayId: number, fullscreen = true) =>
      ipcRenderer.invoke(IPC.captureSelectDisplay, displayId, fullscreen),
    onSelectDisplay: (callback: (target: OverlayDisplayTarget) => void) =>
      on(IPC.captureOverlaySelect, callback),
    overlayReady: () => ipcRenderer.invoke(IPC.captureOverlayReady),
    confirm: (payload: OverlayConfirm) => ipcRenderer.invoke(IPC.captureConfirm, payload),
    cancel: () => ipcRenderer.invoke(IPC.captureCancel),
    focus: () => void ipcRenderer.invoke(IPC.captureFocus),
    setInteractive: (interactive: boolean) => void ipcRenderer.invoke(IPC.captureInteractive, interactive),
    setRecordingMode: (active: boolean) => void ipcRenderer.invoke(IPC.captureRecordingMode, active)
  },
  editor: {
    getCapture: (id: string) => ipcRenderer.invoke(IPC.editorGetCapture, id),
    getImage: (id: string) => ipcRenderer.invoke(IPC.editorGetImage, id),
    save: (request: SaveRequest) => ipcRenderer.invoke(IPC.editorSave, request),
    copy: (dataUrl: string) => ipcRenderer.invoke(IPC.editorCopy, dataUrl),
    print: (dataUrl: string) => ipcRenderer.invoke(IPC.editorPrint, dataUrl),
    close: () => void ipcRenderer.invoke(IPC.editorClose)
  },
  ocr: {
    languages: () => ipcRenderer.invoke(IPC.ocrLanguages),
    recognize: (request: OcrRecognizeRequest) => ipcRenderer.invoke(IPC.ocrRecognize, request),
    copyText: (text: string) => ipcRenderer.invoke(IPC.ocrCopyText, text),
    saveText: (request: OcrSaveRequest) => ipcRenderer.invoke(IPC.ocrSaveText, request),
    openLanguageSettings: () => ipcRenderer.invoke(IPC.ocrLanguageSettings)
  },
  library: {
    list: () => ipcRenderer.invoke(IPC.libraryList),
    deleteCapture: (id: string) => ipcRenderer.invoke(IPC.libraryDeleteCapture, id),
    openCapture: (id: string) => ipcRenderer.invoke(IPC.libraryOpenCapture, id),
    importImage: () => ipcRenderer.invoke(IPC.libraryImportImage),
    openCapturesFolder: () => ipcRenderer.invoke(IPC.libraryOpenCaptures),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.libraryChanged, listener);
      return () => ipcRenderer.removeListener(IPC.libraryChanged, listener);
    }
  },
  notifications: {
    show: (title: string, body: string) => void ipcRenderer.invoke(IPC.notifyShow, title, body)
  },
  hotkeys: {
    suspend: () => ipcRenderer.invoke(IPC.hotkeySuspend),
    resume: () => ipcRenderer.invoke(IPC.hotkeyResume)
  },
  updates: {
    check: (manual = false) => ipcRenderer.invoke(IPC.updateCheck, manual),
    status: () => ipcRenderer.invoke(IPC.updateStatus),
    dismiss: (kind: UpdateDismissKind) => ipcRenderer.invoke(IPC.updateDismiss, kind),
    open: () => ipcRenderer.invoke(IPC.updateOpen),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    download: () => ipcRenderer.invoke(IPC.updateDownload),
    cancel: () => ipcRenderer.invoke(IPC.updateCancel),
    progress: () => ipcRenderer.invoke(IPC.updateCurrentProgress),
    whatsNew: () => ipcRenderer.invoke(IPC.updateWhatsNew),
    markWhatsNewSeen: () => ipcRenderer.invoke(IPC.updateMarkWhatsNewSeen),
    notes: (version: string) => ipcRenderer.invoke(IPC.updateNotes, version),
    onChanged: (callback: (result: UpdateCheckResult) => void) => on(IPC.updateChanged, callback),
    onProgress: (callback: (progress: UpdateProgress) => void) => on(IPC.updateProgress, callback)
  },
  laser: {
    onEvent: (callback: (event: LaserEvent) => void) => on(IPC.laserEvent, callback)
  },
  recording: {
    permissions: () => ipcRenderer.invoke(IPC.recordingPermissions),
    requestMicrophoneAccess: () => ipcRenderer.invoke(IPC.recordingRequestMicrophone),
    markPermission: (kind: 'microphone' | 'screen', granted: boolean) =>
      ipcRenderer.invoke(IPC.recordingMarkPermission, kind, granted),
    openPrivacySettings: (kind: RecordingPermissionKind) =>
      ipcRenderer.invoke(IPC.recordingOpenSettings, kind),
    begin: (request: RecordingStartRequest): Promise<RecordingStarted> =>
      ipcRenderer.invoke(IPC.recordingBegin, request),
    appendChunk: (chunk: ArrayBuffer) => ipcRenderer.invoke(IPC.recordingChunk, chunk),
    finish: (request: RecordingFinishRequest): Promise<RecordingResult> =>
      ipcRenderer.invoke(IPC.recordingFinish, request),
    save: () => ipcRenderer.invoke(IPC.recordingSave),
    discard: () => ipcRenderer.invoke(IPC.recordingDiscard)
  },
  debug: {
    captureWindow: (path: string) => ipcRenderer.invoke(IPC.debugCaptureWindow, path)
  }
};

contextBridge.exposeInMainWorld('snapleaf', api);
