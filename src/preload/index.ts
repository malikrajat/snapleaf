import { contextBridge, ipcRenderer } from 'electron';
import type {
  AutoScrollEnded,
  AutoScrollRequest,
  BulkDeleteResult,
  BulkExportResult,
  CaptureAction,
  CaptureFrameRequest,
  DisplayInfo,
  HotkeyStatus,
  LaserEvent,
  LiveAnnotateCloseDecision,
  LiveAnnotateInit,
  LiveAnnotateMagnifierSource,
  LiveAnnotateSnapshotRequest,
  LiveAnnotateSnapshotResult,
  LiveAnnotateSnapshotScreen,
  LiveAnnotateState,
  LiveAnnotateToolbarDrag,
  LiveAnnotateToolbarDrop,
  NavigateMessage,
  OcrRecognizeRequest,
  OcrSaveRequest,
  OverlayConfirm,
  OverlayDisplayTarget,
  OverlayInit,
  RecordingSaveEditRequest,
  SaveRequest,
  SharedSelection,
  SnapleafApi,
  StorageCleanupResult,
  TranscriptionResult,
  UpdateCheckResult,
  UpdateDismissKind,
  UpdateProgress,
  WindowCaptureInfo
} from '../shared/types';
import type { LiveAnnotateTool, Settings } from '../shared/settings';
import type {
  RecordingFileData,
  RecordingFinishRequest,
  RecordingInputEvent,
  RecordingPermissionKind,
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
    startRegion: (delaySeconds = 0) =>
      ipcRenderer.invoke(IPC.captureStartRegion, delaySeconds),
    repeatLastRegion: () => ipcRenderer.invoke(IPC.captureRepeatRegion),
    startFullscreen: (action: CaptureAction) => ipcRenderer.invoke(IPC.captureStartFullscreen, action),
    listWindows: (): Promise<WindowCaptureInfo[]> => ipcRenderer.invoke(IPC.captureListWindows),
    captureWindow: (sourceId: string, action: CaptureAction = 'edit') =>
      ipcRenderer.invoke(IPC.captureWindow, sourceId, action),
    windowAtPoint: (point: { x: number; y: number }): Promise<WindowCaptureInfo | null> =>
      ipcRenderer.invoke(IPC.captureWindowAt, point),
    startSelectionDrag: () => void ipcRenderer.invoke(IPC.captureSelectionDragStart),
    stopSelectionDrag: () => void ipcRenderer.invoke(IPC.captureSelectionDragStop),
    onSelectionPointer: (callback: (point: { x: number; y: number }) => void) =>
      on(IPC.captureSelectionPointer, callback),
    shareSelection: (payload: SharedSelection | null) =>
      void ipcRenderer.invoke(IPC.captureShareSelection, payload),
    onSharedSelection: (callback: (payload: SharedSelection | null) => void) =>
      on(IPC.captureSharedSelection, callback),
    displayImage: (displayId: number): Promise<{ dataUrl: string; display: DisplayInfo }> =>
      ipcRenderer.invoke(IPC.captureDisplayImage, displayId),
    getOverlayInit: () => ipcRenderer.invoke(IPC.captureOverlayInit),
    onInit: (callback: (init: OverlayInit | null) => void) => on(IPC.captureOverlayPush, callback),
    onReset: (callback: () => void) => on(IPC.captureOverlayReset, () => callback()),
    selectDisplay: (displayId: number, fullscreen = true) =>
      ipcRenderer.invoke(IPC.captureSelectDisplay, displayId, fullscreen),
    onSelectDisplay: (callback: (target: OverlayDisplayTarget) => void) =>
      on(IPC.captureOverlaySelect, callback),
    overlayReady: () => ipcRenderer.invoke(IPC.captureOverlayReady),
    confirm: (payload: OverlayConfirm) => ipcRenderer.invoke(IPC.captureConfirm, payload),
    cancel: () => ipcRenderer.invoke(IPC.captureCancel),
    focus: () => void ipcRenderer.invoke(IPC.captureFocus),
    setInteractive: (interactive: boolean) => void ipcRenderer.invoke(IPC.captureInteractive, interactive),
    setDisplayIsolated: (isolated: boolean) => ipcRenderer.invoke(IPC.captureOverlayIsolate, isolated),
    setRecordingMode: (active: boolean) => void ipcRenderer.invoke(IPC.captureRecordingMode, active),
    setRecordingAnnotations: (active: boolean) =>
      void ipcRenderer.invoke(IPC.captureRecordingAnnotations, active),
    frame: (request: CaptureFrameRequest) => ipcRenderer.invoke(IPC.captureFrame, request),
    startAutoScroll: (request: AutoScrollRequest) =>
      ipcRenderer.invoke(IPC.captureAutoScrollStart, request),
    stopAutoScroll: () => ipcRenderer.invoke(IPC.captureAutoScrollStop),
    onAutoScrollEnded: (callback: (event: AutoScrollEnded) => void) =>
      on(IPC.captureAutoScrollEnded, callback)
  },
  editor: {
    getCapture: (id: string) => ipcRenderer.invoke(IPC.editorGetCapture, id),
    getImage: (id: string) => ipcRenderer.invoke(IPC.editorGetImage, id),
    readClipboardImage: () => ipcRenderer.invoke(IPC.editorClipboardImage),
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
    importClipboard: () => ipcRenderer.invoke(IPC.libraryImportClipboard),
    openRecording: (id: string) => ipcRenderer.invoke(IPC.libraryOpenRecording, id),
    deleteRecording: (id: string) => ipcRenderer.invoke(IPC.libraryDeleteRecording, id),
    saveRecordingEdit: (request: RecordingSaveEditRequest) =>
      ipcRenderer.invoke(IPC.librarySaveRecordingEdit, request),
    transcribeRecording: (id: string, language: string): Promise<TranscriptionResult> =>
      ipcRenderer.invoke(IPC.libraryTranscribeRecording, id, language),
    bulkExport: (request: { captureIds: string[]; recordingIds: string[] }): Promise<BulkExportResult> =>
      ipcRenderer.invoke(IPC.libraryBulkExport, request),
    bulkDelete: (request: { captureIds: string[]; recordingIds: string[] }): Promise<BulkDeleteResult> =>
      ipcRenderer.invoke(IPC.libraryBulkDelete, request),
    cleanup: (): Promise<StorageCleanupResult> => ipcRenderer.invoke(IPC.libraryCleanup),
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
  annotate: {
    toggle: () => ipcRenderer.invoke(IPC.annotateToggle),
    stop: () => ipcRenderer.invoke(IPC.annotateStop),
    getInit: () => ipcRenderer.invoke(IPC.annotateGetInit),
    onInit: (callback: (init: LiveAnnotateInit | null) => void) => on(IPC.annotateInit, callback),
    onState: (callback: (state: LiveAnnotateState) => void) => on(IPC.annotateState, callback),
    selectTool: (tool: LiveAnnotateTool) => ipcRenderer.invoke(IPC.annotateSelectTool, tool),
    rememberDefaults: (patch) => ipcRenderer.invoke(IPC.annotateRememberDefaults, patch),
    moveToolbar: (displayId: number) => ipcRenderer.invoke(IPC.annotateMoveToolbar, displayId),
    beginToolbarDrag: (drag: LiveAnnotateToolbarDrag): Promise<boolean> =>
      ipcRenderer.invoke(IPC.annotateToolbarDragBegin, drag),
    endToolbarDrag: (drag: { pointer: { x: number; y: number } }) =>
      ipcRenderer.invoke(IPC.annotateToolbarDragEnd, drag),
    onToolbarDrop: (callback: (drop: LiveAnnotateToolbarDrop) => void) =>
      on(IPC.annotateToolbarDrop, callback),
    resume: (): Promise<boolean> => ipcRenderer.invoke(IPC.annotateResume),
    setToolbarHover: (hover: boolean) =>
      void ipcRenderer.invoke(IPC.annotateToolbarHover, hover).catch(() => undefined),
    holdTool: (tool: LiveAnnotateTool | null) =>
      void ipcRenderer.invoke(IPC.annotateHoldTool, tool).catch(() => undefined),
    setPaused: (paused: boolean) =>
      void ipcRenderer.invoke(IPC.annotateSetPaused, paused).catch(() => undefined),
    setLocked: (locked: boolean) =>
      void ipcRenderer.invoke(IPC.annotateSetLocked, locked).catch(() => undefined),
    setDocument: (displayId: number, annotations: unknown[]) =>
      ipcRenderer.send(IPC.annotateDocument, displayId, annotations),
    toggleSpotlight: (): Promise<boolean> => ipcRenderer.invoke(IPC.annotateToggleSpotlight),
    onClosePrompt: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on(IPC.annotateClosePrompt, listener);
      return () => ipcRenderer.removeListener(IPC.annotateClosePrompt, listener);
    },
    closeDecision: (decision: LiveAnnotateCloseDecision) =>
      ipcRenderer.invoke(IPC.annotateCloseDecision, decision),
    magnifierSource: (): Promise<LiveAnnotateMagnifierSource> =>
      ipcRenderer.invoke(IPC.annotateMagnifierSource),
    snapshotScreen: (point?: { x: number; y: number }): Promise<LiveAnnotateSnapshotScreen> =>
      ipcRenderer.invoke(IPC.annotateSnapshotScreen, point),
    saveSnapshot: (request: LiveAnnotateSnapshotRequest): Promise<LiveAnnotateSnapshotResult> =>
      ipcRenderer.invoke(IPC.annotateSaveSnapshot, request),
    sendToEditor: (request: LiveAnnotateSnapshotRequest) =>
      ipcRenderer.invoke(IPC.annotateSendToEditor, request),
    printSnapshot: (dataUrl: string) => ipcRenderer.invoke(IPC.annotatePrintSnapshot, dataUrl),
    copySnapshot: (dataUrl: string) => ipcRenderer.invoke(IPC.annotateCopySnapshot, dataUrl)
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
    read: (): Promise<RecordingFileData> => ipcRenderer.invoke(IPC.recordingRead),
    save: () => ipcRenderer.invoke(IPC.recordingSave),
    saveGif: (data: ArrayBuffer) => ipcRenderer.invoke(IPC.recordingSaveGif, data),
    discard: () => ipcRenderer.invoke(IPC.recordingDiscard),
    detach: () => ipcRenderer.invoke(IPC.recordingDetach),
    onInput: (callback: (event: RecordingInputEvent) => void) =>
      on(IPC.recordingInput, callback)
  },
  memory: {
    stats: () => ipcRenderer.invoke(IPC.memoryStats),
    collect: () => ipcRenderer.invoke(IPC.memoryCollect),
    onCleanup: (callback) => on(IPC.memoryCleanup, callback)
  }
};

contextBridge.exposeInMainWorld('snapleaf', api);
