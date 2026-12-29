import type { LiveAnnotateRememberPatch, LiveAnnotateTool, Settings } from './settings';
import type { MemoryCleanupRequest, MemoryStats } from './memory';
import type {
  MediaPermissionState,
  RecordingAudioSource,
  RecordingCaptionCue,
  RecordingFileData,
  RecordingFinishRequest,
  RecordingInputEvent,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingResult,
  RecordingStartRequest,
  RecordingStarted
} from './recording';

export interface DisplayInfo {
  id: number;
  label: string;
  primary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CaptureAction = 'edit' | 'copy' | 'save' | 'print';
export type CaptureSource = 'region' | 'fullscreen' | 'file' | 'clipboard' | 'annotation' | 'window';

export interface OverlayInit {
  sessionId: string;
  display: DisplayInfo;
  displays: DisplayInfo[];
  fullscreenTargetId: number | null;
  imageDataUrl: string;
  settings: Settings;
  lastRegion: SelectionRect | null;
  cursor: { x: number; y: number };
}

export interface OverlayDisplayTarget {
  displayId: number;
  fullscreen: boolean;
}

export interface CaptureFrameRequest {
  displayId: number;
  region: SelectionRect;
}

export interface CaptureFrame {
  dataUrl: string;
  width: number;
  height: number;
}

export interface AutoScrollRequest {
  displayId: number;
  region: SelectionRect;
}

export interface AutoScrollResult {
  started: boolean;
  message?: string;
}

export interface AutoScrollEnded {
  reason: string;
}

export interface OverlayConfirm {
  sessionId: string;
  displayId: number;
  action: CaptureAction;
  width: number;
  height: number;
  dataUrl: string;
  selection: SelectionRect;
}

export interface WindowCaptureInfo {
  id: string;
  title: string;
  appName?: string;
  /** PNG thumbnail used by the window picker. */
  thumbnail?: string;
  /** Window bounds in virtual-desktop DIPs when native detection is available. */
  bounds?: SelectionRect;
  displayId?: number;
}

/** A cross-monitor selection relayed to the other display overlays. */
export interface SharedSelection {
  originDisplayId: number;
  /** Selection bounds in virtual-desktop device-independent pixels. */
  globalRect: SelectionRect;
  shape: 'rect' | 'ellipse';
  active: boolean;
}

export interface RecordingRecord {
  id: string;
  filename: string;
  path: string;
  url: string;
  mimeType: string;
  format: 'mp4' | 'webm';
  width: number;
  height: number;
  fps: 30 | 60;
  durationMs: number;
  bytes: number;
  createdAt: string;
  hasAudio: boolean;
  audioActive: boolean;
  audioSource: RecordingAudioSource;
  savedPath?: string;
}

export interface TranscriptionResult {
  available: boolean;
  language: string;
  cues: RecordingCaptionCue[];
  error?: string;
}

export interface RecordingSaveEditRequest {
  data: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
  fps: 30 | 60;
  durationMs: number;
  hasAudio: boolean;
  audioActive: boolean;
  audioSource: RecordingAudioSource;
  suggestedName?: string;
}

export interface BulkExportResult {
  canceled: boolean;
  directory?: string;
  exported: number;
}

export interface BulkDeleteResult {
  deleted: number;
  freedBytes: number;
}

export interface StorageCleanupResult {
  removedOrphans: number;
  freedBytes: number;
  removedRecords: number;
}

export interface CaptureRecord {
  id: string;
  filename: string;
  path: string;
  url: string;
  width: number;
  height: number;
  bytes: number;
  createdAt: string;
  source: CaptureSource;
  displayLabel?: string;
}

export interface GalleryData {
  captures: CaptureRecord[];
  recordings: RecordingRecord[];
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  platform: string;
  userData: string;
  capturesDir: string;
  logsDir: string;
}

export interface SaveRequest {
  dataUrl: string;
  format: 'png' | 'jpeg';
  quality: number;
  suggestedName?: string;
}

export interface SaveResult {
  canceled: boolean;
  path?: string;
}

export interface OcrLanguage {
  /** BCP-47 tag on Windows, ISO 639-2 code for a Tesseract install. */
  tag: string;
  name: string;
}

/**
 * The OCR engine available on this machine. Windows uses the built-in,
 * offline Media.Ocr engine; other platforms use a local Tesseract install.
 */
export interface OcrLanguageReport {
  platform: string;
  supported: boolean;
  languages: OcrLanguage[];
  defaultTag: string | null;
  note?: string;
}

export interface OcrRecognizeRequest {
  dataUrl: string;
  /** Omit to let the platform pick the user's default OCR language. */
  language?: string;
}

export interface OcrRecognizeResult {
  text: string;
  lines: string[];
  language: string;
  languageName: string;
}

export interface OcrSaveRequest {
  text: string;
  suggestedName?: string;
}

export interface HotkeyStatus {
  id: keyof Settings['hotkeys'];
  accelerator: string;
  enabled: boolean;
  registered: boolean;
  error?: string;
}

export interface NavigateMessage {
  route: string;
}

export type UpdateStatus =
  | 'available'
  | 'current'
  | 'ahead'
  | 'skipped'
  | 'reminded'
  | 'disabled'
  | 'error';
export type UpdateDismissKind = 'later' | 'skip';

/** The platforms Snapleaf publishes installers for. */
export type UpdatePlatform = 'windows' | 'macos' | 'linux' | 'unknown';

/**
 * How a release file can be used:
 * - `installer` — the system's own setup, which replaces the installed copy.
 * - `portable` — a build the user unpacks or runs beside the installed copy.
 * - `other` — a file for another platform, or one this build does not know.
 */
export type UpdateAssetKind = 'installer' | 'portable' | 'other';

/** One downloadable file attached to a release. */
export interface UpdateAsset {
  name: string;
  url: string;
  /** Size in bytes when the manifest or GitHub reports one. */
  size: number | null;
  /** Lower-case SHA-256 hex digest when the manifest reports one. */
  sha256: string | null;
  platform: UpdatePlatform;
  kind: UpdateAssetKind;
}

/** An optional binary patch from one version to this release. */
export interface UpdateDelta {
  fromVersion: string;
  url: string;
  sha256: string | null;
  size: number | null;
  algorithm: 'block-delta-v1';
}

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  /** Release title, or the tag when the release has no title. */
  title: string;
  /** The best general download link (an asset URL or the release page). */
  downloadUrl: string;
  /** The human-facing release page. */
  releaseUrl: string;
  notes: string;
  publishedAt: string | null;
  prerelease: boolean;
  assets: UpdateAsset[];
  deltas?: UpdateDelta[];
}

export interface UpdateCheckResult {
  status: UpdateStatus;
  currentVersion: string;
  checkedAt: number;
  platform: UpdatePlatform;
  /** The release being offered, when the status is available/skipped/reminded. */
  update?: UpdateInfo;
  /** The newest release that was read, even when this build is already on it. */
  release?: UpdateInfo;
  /** The installer this build can download and run itself, if one exists. */
  installAsset?: UpdateAsset | null;
  /** The best file for this machine even when it is not an installer. */
  downloadAsset?: UpdateAsset | null;
  error?: string;
}

/** How far the in-app update download/install has got. */
export type UpdateInstallState =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'started'
  | 'downloaded'
  | 'error';

export interface UpdateProgress {
  state: UpdateInstallState;
  received: number;
  total: number;
  percent: number;
  error?: string;
  /** What happens next, once an installer has been started. */
  note?: string;
  /** Where a downloaded portable build was written. */
  path?: string;
}

/** The "What's New" card shown once after the app version changes. */
export interface WhatsNewInfo {
  version: string;
  previousVersion: string | null;
  notes: string;
  publishedAt: string | null;
  releaseUrl: string;
}

/** Release notes for one version, from the feed or the bundled changelog. */
export interface ReleaseNotesInfo {
  version: string;
  notes: string;
  publishedAt: string | null;
  releaseUrl: string;
}

export interface CaptureSummary {
  id: string;
  url: string;
  width: number;
  height: number;
}

export interface WindowState {
  maximized: boolean;
}

/** Messages the main process sends to the laser overlay. Points are in the
 * overlay window's own coordinates, in device-independent pixels. */
export type LaserEvent =
  | { type: 'config'; color: string; width: number; fadeMs: number }
  | { type: 'down'; x: number; y: number }
  | { type: 'move'; x: number; y: number }
  | { type: 'up' }
  | { type: 'clear' };

/**
 * Everything a live-annotation surface needs to draw. The layer is transparent
 * and sits over the running desktop; no screenshot is involved. Bounds are in
 * device-independent pixels, matching DOM coordinates.
 */
export interface LiveAnnotateInit {
  tool: LiveAnnotateTool;
  settings: Settings;
  /** Display owned by this transparent window; the toolbar anchors here. */
  display: DisplayInfo;
  /** Every connected display, so the toolbar can move between screens. */
  displays: DisplayInfo[];
  /** Bounds of this transparent window (one per display). */
  windowBounds: SelectionRect;
  /** True only for the display that hosts the floating toolbar. */
  toolbar: boolean;
  /** A new open, rather than a display refresh or crash recovery. */
  fresh: boolean;
  /** Drawings restored from the main process, in this display's local coordinates. */
  document: unknown[];
  /** Local size the document was authored at; the renderer rescales after a display change. */
  documentBounds: SelectionRect | null;
  locked: boolean;
}

/** Tool or settings changed while the layer is open. */
export interface LiveAnnotateState {
  active: boolean;
  paused: boolean;
  locked: boolean;
  tool: LiveAnnotateTool;
  settings: Settings;
  /** Display that currently hosts the floating toolbar. */
  toolbarDisplayId: number | null;
  /** Spotlight hole in virtual-desktop DIPs, or null when it is off. */
  spotlight: SelectionRect | null;
  /** A close-behaviour prompt is waiting for an answer. */
  promptOpen: boolean;
  /** While recording, only ink is visible and every layer is click-through. */
  recordingMode: boolean;
}

export type LiveAnnotateCloseDecision = 'clear' | 'keep' | 'cancel';

/** Screen-space state captured when the user starts dragging the toolbar. */
export interface LiveAnnotateToolbarDrag {
  /** Pointer position on the virtual desktop, in DIPs. */
  pointer: { x: number; y: number };
  /** Where inside the toolbar the pointer grabbed it. */
  grab: { x: number; y: number };
  /** Current toolbar or pill footprint. */
  size: { width: number; height: number };
  /** Keep the pill collapsed after the drop. */
  collapsed: boolean;
}

/** Final position for a toolbar dropped on a display, in window-local DIPs. */
export interface LiveAnnotateToolbarDrop {
  displayId: number;
  left: number;
  top: number;
  collapsed: boolean;
}

/** A live screen read used only when the user presses Save. */
export interface LiveAnnotateSnapshotScreen {
  dataUrl: string;
  display: DisplayInfo;
  windowBounds: SelectionRect;
}

export interface LiveAnnotateSnapshotRequest {
  dataUrl: string;
  displayLabel?: string;
}

/** The capture source used by the live magnifier while it is switched on. */
export interface LiveAnnotateMagnifierSource {
  sourceId: string;
  display: DisplayInfo;
  windowBounds: SelectionRect;
}

export interface LiveAnnotateSnapshotResult {
  canceled: boolean;
  path?: string;
  galleryRecordId?: string;
  /** True when the snapshot was also placed on the clipboard. */
  copied?: boolean;
}

export interface SnapleafApi {
  app: {
    info(): Promise<AppInfo>;
    quit(): void;
    minimize(): void;
    maximize(): void;
    close(): void;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
    openPath(path: string): Promise<string>;
    openSettings(): void;
    openGallery(): void;
    chooseDirectory(): Promise<string | null>;
    /** A plain-text report with the environment and recent local log lines. */
    diagnostics(): Promise<string>;
    /** Copies the diagnostics report to the clipboard and returns it. */
    copyDiagnostics(): Promise<string>;
    /** Writes a renderer-side error or warning into the local log. */
    log(level: 'info' | 'warn' | 'error', message: string, meta?: unknown): void;
    onNavigate(callback: (message: NavigateMessage) => void): () => void;
  };
  settings: {
    get(): Promise<Settings>;
    update(settings: Settings): Promise<Settings>;
    reset(): Promise<Settings>;
    getHotkeyStatus(): Promise<HotkeyStatus[]>;
    onChanged(callback: (settings: Settings) => void): () => void;
    onHotkeyStatus(callback: (status: HotkeyStatus[]) => void): () => void;
  };
  capture: {
    /** Start the region selector; delaySeconds waits before taking the screen. */
    startRegion(delaySeconds?: number): Promise<void>;
    /** Instantly capture the last selected region again. */
    repeatLastRegion(): Promise<void>;
    startFullscreen(action: CaptureAction): Promise<void>;
    /** List capturable windows for the one-click window picker. */
    listWindows(): Promise<WindowCaptureInfo[]>;
    /** Capture a window source directly and route it through the usual action. */
    captureWindow(sourceId: string, action?: CaptureAction): Promise<void>;
    /** Native window bounds under a global DIP point (Windows). */
    windowAtPoint(point: { x: number; y: number }): Promise<WindowCaptureInfo | null>;
    /** Poll the global pointer while a selection is dragged across displays. */
    startSelectionDrag(): void;
    stopSelectionDrag(): void;
    onSelectionPointer(callback: (point: { x: number; y: number }) => void): () => void;
    shareSelection(payload: SharedSelection | null): void;
    onSharedSelection(callback: (payload: SharedSelection | null) => void): () => void;
    /** Frozen screenshot of another display in the active session. */
    displayImage(displayId: number): Promise<{ dataUrl: string; display: DisplayInfo }>;
    getOverlayInit(): Promise<OverlayInit | null>;
    onInit(callback: (init: OverlayInit | null) => void): () => void;
    /** Fired on every overlay when any monitor ends or cancels the session. */
    onReset(callback: () => void): () => void;
    selectDisplay(displayId: number, fullscreen?: boolean): Promise<void>;
    onSelectDisplay(callback: (target: OverlayDisplayTarget) => void): () => void;
    overlayReady(): void;
    confirm(payload: OverlayConfirm): Promise<void>;
    cancel(): Promise<void>;
    focus(): void;
    /** Toggle native click-through while recording inside the live overlay. */
    setInteractive(interactive: boolean): void;
    /** Freeze other monitors (click-through + hidden) once this display owns a selection. */
    setDisplayIsolated(isolated: boolean): Promise<void>;
    /** Hide the frozen overlays on other displays while recording one of them. */
    setRecordingMode(active: boolean): void;
    /** Show the live-annotation ink layer (without UI) during a recording. */
    setRecordingAnnotations(active: boolean): void;
    /** Read just the selected rectangle for stitched full-page capture. */
    frame(request: CaptureFrameRequest): Promise<CaptureFrame>;
    /** Send wheel events to the window under the pointer (Windows only). */
    startAutoScroll(request: AutoScrollRequest): Promise<AutoScrollResult>;
    stopAutoScroll(): Promise<void>;
    onAutoScrollEnded(callback: (event: AutoScrollEnded) => void): () => void;
  };
  editor: {
    getCapture(id: string): Promise<CaptureRecord | null>;
    getImage(id: string): Promise<string>;
    /** Read an image from the system clipboard for pasting into the editor. */
    readClipboardImage(): Promise<string | null>;
    save(request: SaveRequest): Promise<SaveResult>;
    copy(dataUrl: string): Promise<void>;
    print(dataUrl: string): Promise<void>;
    close(): void;
  };
  /** Offline text extraction from the selected capture area. */
  ocr: {
    languages(): Promise<OcrLanguageReport>;
    recognize(request: OcrRecognizeRequest): Promise<OcrRecognizeResult>;
    /** Copies edited text as plain text. */
    copyText(text: string): Promise<void>;
    /** Opens a Save dialog and writes a UTF-8 .txt file. */
    saveText(request: OcrSaveRequest): Promise<SaveResult>;
    /** Opens the OS language and OCR settings where supported. */
    openLanguageSettings(): Promise<boolean>;
  };
  library: {
    list(): Promise<GalleryData>;
    deleteCapture(id: string): Promise<void>;
    openCapture(id: string): Promise<void>;
    importImage(): Promise<CaptureRecord | null>;
    importClipboard(): Promise<CaptureRecord | null>;
    openRecording(id: string): Promise<void>;
    deleteRecording(id: string): Promise<void>;
    saveRecordingEdit(request: RecordingSaveEditRequest): Promise<RecordingRecord>;
    transcribeRecording(id: string, language: string): Promise<TranscriptionResult>;
    bulkExport(request: { captureIds: string[]; recordingIds: string[] }): Promise<BulkExportResult>;
    bulkDelete(request: { captureIds: string[]; recordingIds: string[] }): Promise<BulkDeleteResult>;
    cleanup(): Promise<StorageCleanupResult>;
    openCapturesFolder(): Promise<void>;
    onChanged(callback: () => void): () => void;
  };
  notifications: {
    show(title: string, body: string): void;
  };
  hotkeys: {
    suspend(): Promise<void>;
    resume(): Promise<HotkeyStatus[]>;
  };
  updates: {
    check(manual?: boolean): Promise<UpdateCheckResult>;
    status(): Promise<UpdateCheckResult>;
    dismiss(kind: UpdateDismissKind): Promise<UpdateCheckResult>;
    open(): Promise<void>;
    /** Downloads the installer and starts it, reporting progress as it goes. */
    install(): Promise<UpdateProgress>;
    /** Downloads this machine's file without running it (a portable build). */
    download(): Promise<UpdateProgress>;
    cancel(): Promise<UpdateProgress>;
    progress(): Promise<UpdateProgress>;
    /** The post-update card, or null when there is nothing new to show. */
    whatsNew(): Promise<WhatsNewInfo | null>;
    markWhatsNewSeen(): Promise<void>;
    /** Release notes for one version, falling back to the bundled changelog. */
    notes(version: string): Promise<ReleaseNotesInfo>;
    onChanged(callback: (result: UpdateCheckResult) => void): () => void;
    onProgress(callback: (progress: UpdateProgress) => void): () => void;
  };
  laser: {
    onEvent(callback: (event: LaserEvent) => void): () => void;
  };
  /**
   * A transparent layer over the live desktop. The module loads only when this
   * is used; the screen is never frozen or recorded by starting it.
   */
  annotate: {
    toggle(): Promise<boolean>;
    stop(): Promise<boolean>;
    getInit(): Promise<LiveAnnotateInit | null>;
    onInit(callback: (init: LiveAnnotateInit | null) => void): () => void;
    onState(callback: (state: LiveAnnotateState) => void): () => void;
    selectTool(tool: LiveAnnotateTool): Promise<void>;
    /** Persist last-used live annotation defaults across sessions. */
    rememberDefaults(patch: LiveAnnotateRememberPatch): Promise<Settings>;
    /** Move the floating toolbar to another connected display. */
    moveToolbar(displayId: number): Promise<void>;
    /** Start a drag that can cross display boundaries. */
    beginToolbarDrag(drag: LiveAnnotateToolbarDrag): Promise<boolean>;
    /** Finish the drag, placing the toolbar at the release point. */
    endToolbarDrag(drag: { pointer: { x: number; y: number } }): Promise<void>;
    /** The target window receives the final drop position. */
    onToolbarDrop(callback: (drop: LiveAnnotateToolbarDrop) => void): () => void;
    /** Resume a paused live-annotation session from the pause card. */
    resume(): Promise<boolean>;
    /** Keep input interactive while the Pointer tool is over the toolbar. */
    setToolbarHover(hover: boolean): void;
    /** Temporary hold-to-switch tool; null releases it. */
    holdTool(tool: LiveAnnotateTool | null): void;
    /** Hide every layer window without clearing the drawings. */
    setPaused(paused: boolean): void;
    /** Lock the ink layer so clicks pass through and drawings cannot change. */
    setLocked(locked: boolean): void;
    /** Persist this display's committed drawings for crash and display recovery. */
    setDocument(displayId: number, annotations: unknown[]): void;
    /** Toggle a spotlight around the active application window. */
    toggleSpotlight(): Promise<boolean>;
    /** The close-behaviour prompt is waiting for a decision. */
    onClosePrompt(callback: () => void): () => void;
    closeDecision(decision: LiveAnnotateCloseDecision): Promise<void>;
    /** Source for the live magnifier preview (only while it is enabled). */
    magnifierSource(): Promise<LiveAnnotateMagnifierSource>;
    /** Hides the layer briefly and reads the active display for Save/Copy. */
    snapshotScreen(point?: { x: number; y: number }): Promise<LiveAnnotateSnapshotScreen>;
    /** Saves according to the destination and format in Settings. */
    saveSnapshot(request: LiveAnnotateSnapshotRequest): Promise<LiveAnnotateSnapshotResult>;
    /** Adds the snapshot to the Gallery and opens it in the full editor. */
    sendToEditor(request: LiveAnnotateSnapshotRequest): Promise<void>;
    /** Opens the system print dialog for the composed snapshot. */
    printSnapshot(dataUrl: string): Promise<void>;
    /** Copies a composed screen + drawings image to the clipboard. */
    copySnapshot(dataUrl: string): Promise<void>;
  };
  /**
   * Recording runs inside the capture overlay. The main-process module is still
   * loaded on demand, so screenshots and app startup never pull it in.
   */
  recording: {
    permissions(): Promise<RecordingPermissionReport>;
    requestMicrophoneAccess(): Promise<MediaPermissionState>;
    markPermission(kind: 'microphone' | 'screen', granted: boolean): Promise<void>;
    openPrivacySettings(kind: RecordingPermissionKind): Promise<boolean>;
    begin(request: RecordingStartRequest): Promise<RecordingStarted>;
    appendChunk(chunk: ArrayBuffer): Promise<void>;
    finish(request: RecordingFinishRequest): Promise<RecordingResult>;
    /** Read the finished temp video for a renderer-side GIF conversion. */
    read(): Promise<RecordingFileData>;
    save(): Promise<SaveResult>;
    saveGif(data: ArrayBuffer): Promise<SaveResult>;
    discard(): Promise<void>;
    /** Release the overlay without deleting an already-finished library recording. */
    detach(): Promise<void>;
    /** Global pointer events forwarded to the recording renderer. */
    onInput(callback: (event: RecordingInputEvent) => void): () => void;
  };
  /** App-level (software) garbage collector for external resources and caches. */
  memory: {
    stats(): Promise<MemoryStats>;
    /** Runs a cleanup pass now and returns the fresh stats. */
    collect(): Promise<MemoryStats>;
    /** Renderer hook fired on automatic or manual cleanup. */
    onCleanup(callback: (request: MemoryCleanupRequest) => void): () => void;
  };
}

export const IPC = {
  appInfo: 'app:info',
  appQuit: 'app:quit',
  appMinimize: 'app:minimize',
  appMaximize: 'app:maximize',
  appClose: 'app:close',
  appOpenExternal: 'app:open-external',
  appShowItem: 'app:show-item',
  appOpenPath: 'app:open-path',
  appOpenSettings: 'app:open-settings',
  appOpenGallery: 'app:open-gallery',
  appChooseDirectory: 'app:choose-directory',
  appDiagnostics: 'app:diagnostics',
  appCopyDiagnostics: 'app:copy-diagnostics',
  appLog: 'app:log',
  appNavigate: 'app:navigate',

  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsReset: 'settings:reset',
  settingsChanged: 'settings:changed',
  hotkeyGet: 'hotkey:get',
  hotkeyStatus: 'hotkey:status',
  hotkeySuspend: 'hotkey:suspend',
  hotkeyResume: 'hotkey:resume',

  captureStartRegion: 'capture:start-region',
  captureRepeatRegion: 'capture:repeat-region',
  captureStartFullscreen: 'capture:start-fullscreen',
  captureListWindows: 'capture:list-windows',
  captureWindow: 'capture:capture-window',
  captureWindowAt: 'capture:window-at',
  captureSelectionDragStart: 'capture:selection-drag-start',
  captureSelectionDragStop: 'capture:selection-drag-stop',
  captureSelectionPointer: 'capture:selection-pointer',
  captureShareSelection: 'capture:share-selection',
  captureSharedSelection: 'capture:shared-selection',
  captureDisplayImage: 'capture:display-image',
  captureOverlayInit: 'capture:overlay-init',
  captureOverlayReady: 'capture:overlay-ready',
  captureOverlayPush: 'capture:overlay-push',
  captureOverlayReset: 'capture:overlay-reset',
  captureSelectDisplay: 'capture:select-display',
  captureOverlaySelect: 'capture:overlay-select',
  captureConfirm: 'capture:confirm',
  captureCancel: 'capture:cancel',
  captureFocus: 'capture:focus',
  captureInteractive: 'capture:interactive',
  captureOverlayIsolate: 'capture:overlay-isolate',
  captureRecordingMode: 'capture:recording-mode',
  captureRecordingAnnotations: 'capture:recording-annotations',
  captureFrame: 'capture:frame',
  captureAutoScrollStart: 'capture:auto-scroll-start',
  captureAutoScrollStop: 'capture:auto-scroll-stop',
  captureAutoScrollEnded: 'capture:auto-scroll-ended',

  editorGetCapture: 'editor:get-capture',
  editorGetImage: 'editor:get-image',
  editorClipboardImage: 'editor:clipboard-image',
  editorSave: 'editor:save',
  editorCopy: 'editor:copy',
  editorPrint: 'editor:print',
  editorClose: 'editor:close',

  ocrLanguages: 'ocr:languages',
  ocrRecognize: 'ocr:recognize',
  ocrCopyText: 'ocr:copy-text',
  ocrSaveText: 'ocr:save-text',
  ocrLanguageSettings: 'ocr:language-settings',

  libraryList: 'library:list',
  libraryDeleteCapture: 'library:delete-capture',
  libraryOpenCapture: 'library:open-capture',
  libraryImportImage: 'library:import-image',
  libraryImportClipboard: 'library:import-clipboard',
  libraryOpenRecording: 'library:open-recording',
  libraryDeleteRecording: 'library:delete-recording',
  librarySaveRecordingEdit: 'library:save-recording-edit',
  libraryTranscribeRecording: 'library:transcribe-recording',
  libraryBulkExport: 'library:bulk-export',
  libraryBulkDelete: 'library:bulk-delete',
  libraryCleanup: 'library:cleanup',
  libraryOpenCaptures: 'library:open-captures',
  libraryChanged: 'library:changed',

  notifyShow: 'notify:show',

  updateCheck: 'updates:check',
  updateStatus: 'updates:status',
  updateDismiss: 'updates:dismiss',
  updateOpen: 'updates:open',
  updateInstall: 'updates:install',
  updateDownload: 'updates:download',
  updateCancel: 'updates:cancel',
  updateProgress: 'updates:progress',
  updateCurrentProgress: 'updates:current-progress',
  updateWhatsNew: 'updates:whats-new',
  updateMarkWhatsNewSeen: 'updates:mark-whats-new-seen',
  updateNotes: 'updates:notes',
  updateChanged: 'updates:changed',

  laserEvent: 'laser:event',

  annotateToggle: 'annotate:toggle',
  annotateStop: 'annotate:stop',
  annotateGetInit: 'annotate:get-init',
  annotateInit: 'annotate:init',
  annotateState: 'annotate:state',
  annotateSelectTool: 'annotate:select-tool',
  annotateRememberDefaults: 'annotate:remember-defaults',
  annotateMoveToolbar: 'annotate:move-toolbar',
  annotateToolbarDragBegin: 'annotate:toolbar-drag-begin',
  annotateToolbarDragEnd: 'annotate:toolbar-drag-end',
  annotateToolbarDrop: 'annotate:toolbar-drop',
  annotateResume: 'annotate:resume',
  annotateToolbarHover: 'annotate:toolbar-hover',
  annotateHoldTool: 'annotate:hold-tool',
  annotateSetPaused: 'annotate:set-paused',
  annotateSetLocked: 'annotate:set-locked',
  annotateDocument: 'annotate:document',
  annotateToggleSpotlight: 'annotate:toggle-spotlight',
  annotateClosePrompt: 'annotate:close-prompt',
  annotateCloseDecision: 'annotate:close-decision',
  annotateMagnifierSource: 'annotate:magnifier-source',
  annotateSnapshotScreen: 'annotate:snapshot-screen',
  annotateSaveSnapshot: 'annotate:save-snapshot',
  annotateSendToEditor: 'annotate:send-to-editor',
  annotatePrintSnapshot: 'annotate:print-snapshot',
  annotateCopySnapshot: 'annotate:copy-snapshot',

  recordingPermissions: 'recording:permissions',
  recordingRequestMicrophone: 'recording:request-microphone',
  recordingMarkPermission: 'recording:mark-permission',
  recordingOpenSettings: 'recording:open-settings',
  recordingBegin: 'recording:begin',
  recordingChunk: 'recording:chunk',
  recordingFinish: 'recording:finish',
  recordingRead: 'recording:read',
  recordingSave: 'recording:save',
  recordingSaveGif: 'recording:save-gif',
  recordingDiscard: 'recording:discard',
  recordingDetach: 'recording:detach',
  recordingInput: 'recording:input',

  memoryStats: 'memory:stats',
  memoryCollect: 'memory:collect',
  memoryCleanup: 'memory:cleanup'
} as const;
