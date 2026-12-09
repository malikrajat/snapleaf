import type { Settings } from './settings';
import type {
  MediaPermissionState,
  RecordingFinishRequest,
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
export type CaptureSource = 'region' | 'fullscreen' | 'file' | 'clipboard';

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

export interface OverlayConfirm {
  sessionId: string;
  displayId: number;
  action: CaptureAction;
  width: number;
  height: number;
  dataUrl: string;
  selection: SelectionRect;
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
    startRegion(): Promise<void>;
    startFullscreen(action: CaptureAction): Promise<void>;
    getOverlayInit(): Promise<OverlayInit | null>;
    onInit(callback: (init: OverlayInit | null) => void): () => void;
    selectDisplay(displayId: number, fullscreen?: boolean): Promise<void>;
    onSelectDisplay(callback: (target: OverlayDisplayTarget) => void): () => void;
    overlayReady(): void;
    confirm(payload: OverlayConfirm): Promise<void>;
    cancel(): Promise<void>;
    focus(): void;
    /** Toggle native click-through while recording inside the live overlay. */
    setInteractive(interactive: boolean): void;
    /** Hide the frozen overlays on other displays while recording one of them. */
    setRecordingMode(active: boolean): void;
  };
  editor: {
    getCapture(id: string): Promise<CaptureRecord | null>;
    getImage(id: string): Promise<string>;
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
    save(): Promise<SaveResult>;
    discard(): Promise<void>;
  };
  debug?: {
    captureWindow(path: string): Promise<void>;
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
  captureStartFullscreen: 'capture:start-fullscreen',
  captureOverlayInit: 'capture:overlay-init',
  captureOverlayReady: 'capture:overlay-ready',
  captureOverlayPush: 'capture:overlay-push',
  captureSelectDisplay: 'capture:select-display',
  captureOverlaySelect: 'capture:overlay-select',
  captureConfirm: 'capture:confirm',
  captureCancel: 'capture:cancel',
  captureFocus: 'capture:focus',
  captureInteractive: 'capture:interactive',
  captureRecordingMode: 'capture:recording-mode',

  editorGetCapture: 'editor:get-capture',
  editorGetImage: 'editor:get-image',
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

  recordingPermissions: 'recording:permissions',
  recordingRequestMicrophone: 'recording:request-microphone',
  recordingMarkPermission: 'recording:mark-permission',
  recordingOpenSettings: 'recording:open-settings',
  recordingBegin: 'recording:begin',
  recordingChunk: 'recording:chunk',
  recordingFinish: 'recording:finish',
  recordingSave: 'recording:save',
  recordingDiscard: 'recording:discard',

  debugCaptureWindow: 'debug:capture-window',
  debugOpenFixtureEditor: 'debug:open-fixture-editor'
} as const;
