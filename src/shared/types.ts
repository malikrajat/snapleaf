import type { Settings } from './settings';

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

export type UpdateStatus = 'available' | 'current' | 'skipped' | 'reminded' | 'disabled' | 'error';
export type UpdateDismissKind = 'later' | 'skip';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  downloadUrl: string;
  releaseUrl: string;
  notes: string;
  publishedAt: string | null;
}

export interface UpdateCheckResult {
  status: UpdateStatus;
  currentVersion: string;
  checkedAt: number;
  update?: UpdateInfo;
  error?: string;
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
  };
  editor: {
    getCapture(id: string): Promise<CaptureRecord | null>;
    getImage(id: string): Promise<string>;
    save(request: SaveRequest): Promise<SaveResult>;
    copy(dataUrl: string): Promise<void>;
    print(dataUrl: string): Promise<void>;
    close(): void;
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
    onChanged(callback: (result: UpdateCheckResult) => void): () => void;
  };
  laser: {
    onEvent(callback: (event: LaserEvent) => void): () => void;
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

  editorGetCapture: 'editor:get-capture',
  editorGetImage: 'editor:get-image',
  editorSave: 'editor:save',
  editorCopy: 'editor:copy',
  editorPrint: 'editor:print',
  editorClose: 'editor:close',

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
  updateChanged: 'updates:changed',

  laserEvent: 'laser:event',

  debugCaptureWindow: 'debug:capture-window',
  debugOpenFixtureEditor: 'debug:open-fixture-editor'
} as const;
