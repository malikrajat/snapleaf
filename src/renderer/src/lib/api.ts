import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AppInfo,
  AutoScrollEnded,
  AutoScrollRequest,
  AutoScrollResult,
  CaptureAction,
  CaptureFrame,
  CaptureFrameRequest,
  CaptureRecord,
  GalleryData,
  HotkeyStatus,
  LaserEvent,
  LiveAnnotateCloseDecision,
  LiveAnnotateInit,
  LiveAnnotateMagnifierFrame,
  LiveAnnotateSnapshotRequest,
  LiveAnnotateSnapshotResult,
  LiveAnnotateSnapshotScreen,
  LiveAnnotateState,
  LiveAnnotateToolbarDrag,
  LiveAnnotateToolbarDrop,
  NavigateMessage,
  OcrLanguageReport,
  OcrRecognizeRequest,
  OcrRecognizeResult,
  OcrSaveRequest,
  OverlayConfirm,
  OverlayDisplayTarget,
  OverlayInit,
  SaveRequest,
  SaveResult,
  SnapleafApi,
  UpdateCheckResult,
  UpdateDismissKind,
  UpdateProgress,
  WhatsNewInfo
} from '@shared/types';
import type { LiveAnnotateTool, Settings } from '@shared/settings';
import type {
  MediaPermissionState,
  RecordingFileData,
  RecordingFinishRequest,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingResult,
  RecordingStartRequest,
  RecordingStarted
} from '@shared/recording';

/**
 * Tauri replacement for the Electron preload bridge. The public shape is
 * identical to `window.snapleaf`, so the React application does not know that
 * the backend changed.
 */
function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  let unlisten: UnlistenFn | null = null;
  let disposed = false;
  void listen<T>(channel, (event) => callback(event.payload))
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

function toBytes(value: number[] | ArrayBuffer | Uint8Array): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  if (value instanceof Uint8Array) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  }
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) bytes[index] = value[index];
  return bytes.buffer;
}

export const api: SnapleafApi = {
  app: {
    info: () => invoke<AppInfo>('app_info'),
    quit: () => void invoke('app_quit'),
    minimize: () => void invoke('app_minimize'),
    maximize: () => void invoke('app_maximize'),
    close: () => void invoke('app_close'),
    openExternal: (url: string) => invoke('app_open_external', { url }),
    showItemInFolder: (path: string) => invoke('app_show_item', { path }),
    openPath: (path: string) => invoke('app_open_path', { path }),
    openSettings: () => void invoke('app_open_settings'),
    openGallery: () => void invoke('app_open_gallery'),
    chooseDirectory: () => invoke<string | null>('app_choose_directory'),
    diagnostics: () => invoke<string>('app_diagnostics'),
    copyDiagnostics: () => invoke<string>('app_copy_diagnostics'),
    log: (level, message, meta) => void invoke('app_log', { level, message, meta }),
    onNavigate: (callback: (message: NavigateMessage) => void) => subscribe('app:navigate', callback)
  },
  settings: {
    get: () => invoke<Settings>('settings_get'),
    update: (settings: Settings) => invoke<Settings>('settings_update', { value: settings }),
    reset: () => invoke<Settings>('settings_reset'),
    getHotkeyStatus: () => invoke<HotkeyStatus[]>('hotkey_get'),
    onChanged: (callback) => subscribe('settings:changed', callback),
    onHotkeyStatus: (callback) => subscribe('hotkey:status', callback)
  },
  capture: {
    startRegion: () => invoke('capture_start_region'),
    startFullscreen: (action: CaptureAction) => invoke('capture_start_fullscreen', { action }),
    getOverlayInit: () => invoke<OverlayInit | null>('capture_get_overlay_init'),
    onInit: (callback) => subscribe('capture:overlay-push', callback),
    onReset: (callback) => subscribe('capture:overlay-reset', () => callback()),
    selectDisplay: (displayId: number, fullscreen = true) =>
      invoke('capture_select_display', { displayId, fullscreen }),
    onSelectDisplay: (callback: (target: OverlayDisplayTarget) => void) =>
      subscribe('capture:overlay-select', callback),
    overlayReady: () => void invoke('capture_overlay_ready'),
    confirm: (payload: OverlayConfirm) => invoke('capture_confirm', { payload }),
    cancel: () => invoke('capture_cancel'),
    focus: () => void invoke('capture_focus'),
    setInteractive: (interactive: boolean) => void invoke('capture_set_interactive', { interactive }),
    setRecordingMode: (active: boolean) => void invoke('capture_set_recording_mode', { active }),
    frame: (request: CaptureFrameRequest) => invoke<CaptureFrame>('capture_frame', { request }),
    startAutoScroll: (request: AutoScrollRequest) =>
      invoke<AutoScrollResult>('capture_start_auto_scroll', { request }),
    stopAutoScroll: () => invoke('capture_stop_auto_scroll'),
    onAutoScrollEnded: (callback: (event: AutoScrollEnded) => void) =>
      subscribe('capture:auto-scroll-ended', callback)
  },
  editor: {
    getCapture: (id: string) => invoke<CaptureRecord | null>('editor_get_capture', { id }),
    getImage: (id: string) => invoke<string>('editor_get_image', { id }),
    save: (request: SaveRequest) => invoke<SaveResult>('editor_save', { request }),
    copy: (dataUrl: string) => invoke('editor_copy', { dataUrl }),
    print: (dataUrl: string) => invoke('editor_print', { dataUrl }),
    close: () => void invoke('editor_close')
  },
  ocr: {
    languages: () => invoke<OcrLanguageReport>('ocr_languages'),
    recognize: (request: OcrRecognizeRequest) =>
      invoke<OcrRecognizeResult>('ocr_recognize', { request }),
    copyText: (text: string) => invoke('ocr_copy_text', { text }),
    saveText: (request: OcrSaveRequest) => invoke<SaveResult>('ocr_save_text', { request }),
    openLanguageSettings: () => invoke<boolean>('ocr_language_settings')
  },
  library: {
    list: () => invoke<GalleryData>('library_list'),
    deleteCapture: (id: string) => invoke<boolean>('library_delete_capture', { id }).then(() => undefined),
    openCapture: (id: string) => invoke('library_open_capture', { id }),
    importImage: () => invoke<CaptureRecord | null>('library_import_image'),
    openCapturesFolder: () => invoke('library_open_captures'),
    onChanged: (callback: () => void) => subscribe('library:changed', callback)
  },
  notifications: {
    show: (title: string, body: string) => void invoke('notify_show', { title, body })
  },
  hotkeys: {
    suspend: () => invoke('hotkey_suspend'),
    resume: () => invoke<HotkeyStatus[]>('hotkey_resume')
  },
  updates: {
    check: (manual = false) => invoke<UpdateCheckResult>('update_check', { manual }),
    status: () => invoke<UpdateCheckResult>('update_status'),
    dismiss: (kind: UpdateDismissKind) => invoke<UpdateCheckResult>('update_dismiss', { kind }),
    open: () => invoke('update_open'),
    install: () => invoke<UpdateProgress>('update_install'),
    download: () => invoke<UpdateProgress>('update_download'),
    cancel: () => invoke<UpdateProgress>('update_cancel'),
    progress: () => invoke<UpdateProgress>('update_progress'),
    whatsNew: () => invoke<WhatsNewInfo | null>('update_whats_new'),
    markWhatsNewSeen: () => invoke('update_mark_whats_new_seen'),
    notes: (version: string) => invoke('update_notes', { version }),
    onChanged: (callback) => subscribe('updates:changed', callback),
    onProgress: (callback) => subscribe('updates:progress', callback)
  },
  laser: {
    onEvent: (callback: (event: LaserEvent) => void) => subscribe('laser:event', callback)
  },
  annotate: {
    toggle: () => invoke<boolean>('annotate_toggle'),
    stop: () => invoke<boolean>('annotate_stop'),
    getInit: () => invoke<LiveAnnotateInit | null>('annotate_get_init'),
    onInit: (callback) => subscribe('annotate:init', callback),
    onState: (callback) => subscribe('annotate:state', callback),
    selectTool: (tool: LiveAnnotateTool) => invoke('annotate_select_tool', { tool }),
    moveToolbar: (displayId: number) => invoke('annotate_move_toolbar', { displayId }),
    beginToolbarDrag: (drag: LiveAnnotateToolbarDrag) =>
      invoke<boolean>('annotate_begin_toolbar_drag', { drag }),
    endToolbarDrag: (drag: { pointer: { x: number; y: number } }) =>
      invoke('annotate_end_toolbar_drag', { drag }),
    onToolbarDrop: (callback: (drop: LiveAnnotateToolbarDrop) => void) =>
      subscribe('annotate:toolbar-drop', callback),
    resume: () => invoke<boolean>('annotate_resume'),
    setToolbarHover: (hover: boolean) => void invoke('annotate_set_toolbar_hover', { hover }),
    setToolbarBounds: (bounds, collapsed) =>
      void invoke('annotate_set_toolbar_bounds', { bounds, collapsed }),
    holdTool: (tool: LiveAnnotateTool | null) => void invoke('annotate_hold_tool', { tool }),
    setPaused: (paused: boolean) => void invoke('annotate_set_paused', { paused }),
    setLocked: (locked: boolean) => void invoke('annotate_set_locked', { locked }),
    setDocument: (displayId: number, annotations: unknown[]) =>
      void invoke('annotate_set_document', { displayId, annotations }),
    toggleSpotlight: () => invoke<boolean>('annotate_toggle_spotlight'),
    onClosePrompt: (callback: () => void) => subscribe('annotate:close-prompt', callback),
    closeDecision: (decision: LiveAnnotateCloseDecision) =>
      invoke('annotate_close_decision', { decision }),
    magnifierFrame: (point?: { x: number; y: number }) =>
      invoke<LiveAnnotateMagnifierFrame>('annotate_magnifier_frame', { point }),
    snapshotScreen: (point?: { x: number; y: number }) =>
      invoke<LiveAnnotateSnapshotScreen>('annotate_snapshot_screen', { point }),
    saveSnapshot: (request: LiveAnnotateSnapshotRequest) =>
      invoke<LiveAnnotateSnapshotResult>('annotate_save_snapshot', { request }),
    sendToEditor: (request: LiveAnnotateSnapshotRequest) =>
      invoke('annotate_send_to_editor', { request }),
    printSnapshot: (dataUrl: string) => invoke('annotate_print_snapshot', { dataUrl }),
    copySnapshot: (dataUrl: string) => invoke('annotate_copy_snapshot', { dataUrl })
  },
  recording: {
    permissions: () => invoke<RecordingPermissionReport>('recording_permissions'),
    requestMicrophoneAccess: () =>
      invoke<MediaPermissionState>('recording_request_microphone'),
    markPermission: (kind: 'microphone' | 'screen', granted: boolean) =>
      invoke('recording_mark_permission', { kind, granted }),
    openPrivacySettings: (kind: RecordingPermissionKind) =>
      invoke<boolean>('recording_open_privacy', { kind }),
    begin: (request: RecordingStartRequest) =>
      invoke<RecordingStarted>('recording_begin', { request }),
    appendChunk: () => Promise.resolve(),
    finish: (request: RecordingFinishRequest) =>
      invoke<RecordingResult>('recording_finish', { request }),
    read: () =>
      invoke<{ data: number[]; mimeType: string; fileName: string }>('recording_read').then(
        (file): RecordingFileData => ({
          data: toBytes(file.data),
          mimeType: file.mimeType,
          fileName: file.fileName
        })
      ),
    save: () => invoke<SaveResult>('recording_save'),
    saveGif: (data: ArrayBuffer) =>
      invoke<SaveResult>('recording_save_gif', { data: Array.from(new Uint8Array(data)) }),
    discard: () => invoke('recording_discard')
  },
  debug: {
    captureWindow: (path: string) => invoke('debug_capture_window', { path })
  }
};

export const tauriApi = api;

// Keep the preload-shaped global available for diagnostics, automation and
// existing support tooling. The React app imports `api` directly.
if (typeof window !== 'undefined') {
  window.snapleaf = api;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.replace(/^Error: /, '');
  if (typeof error === 'string') return error;
  return String(error);
}

export function openExternal(url: string): void {
  void api.app.openExternal(url);
}

export function isMac(): boolean {
  return navigator.userAgent.toLowerCase().includes('mac');
}
