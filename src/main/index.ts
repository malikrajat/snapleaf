import { app, Menu, nativeTheme, Notification, screen, session } from 'electron';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HotkeyStatus } from '../shared/types';
import type { Settings as SettingsType } from '../shared/settings';
import { IPC } from '../shared/types';
import { APP_VERSION } from '../shared/version';
import { SettingsStore } from './settings-store';
import { forwardSettingsChanges } from './settings-sync';
import { Library } from './library';
import { WindowManager } from './windows';
import { CaptureService } from './capture';
import { HotkeyManager } from './hotkeys';
import { LaserService } from './laser';
import { SystemHotkeyManager } from './system-hotkeys';
import { TrayManager } from './tray';
import { UpdateService } from './updates';
import { OcrService } from './ocr';
import { registerIpc } from './ipc';
import { registerPrivilegedSchemes, registerSnapleafProtocol } from './protocol';
import { log } from './logger';
import { isDisplayCaptureAllowed } from './media-access';
import { SoftwareGarbageCollector } from './memory-manager';
import type { RecordingService } from './recording';
import type { LiveAnnotationService } from './live-annotate';
import { buildLinuxAutostartEntry, linuxAutostartPath } from './autostart';
import { configureCrashReports, installCrashHandlers, writeCrashReport } from './crash-reports';
import { stopPngOptimizer } from './png-optimize-async';
import { shouldStartHidden } from './startup';

app.setName('Snapleaf');
// Portable builds store settings, captures and recordings beside the executable
// instead of under the per-user application-data folder.
const portableDir =
  process.env.PORTABLE_EXECUTABLE_DIR ||
  (process.argv.includes('--portable') ? dirname(process.execPath) : '');
if (portableDir) {
  try {
    app.setPath('userData', join(portableDir, 'SnapleafData'));
  } catch {
    // Fall back to the normal user-data location if the folder is read-only.
  }
}
// Sandbox every renderer process at the Chromium level as well as setting
// webPreferences.sandbox on each window (defence in depth).
app.enableSandbox();
// Keep dev/preview shortcuts from claiming the installed app's identity. A stray
// Start-menu shortcut with the same AppUserModelID makes Windows show "Electron"
// and the default icon instead of Snapleaf.
const appUserModelId = app.isPackaged ? 'tools.snapleaf.app' : 'tools.snapleaf.app.dev';
registerPrivilegedSchemes();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let windows: WindowManager | null = null;
  let capture: CaptureService | null = null;
  let hotkeys: HotkeyManager | null = null;
  let laser: LaserService | null = null;
  let systemHotkeys: SystemHotkeyManager | null = null;
  let tray: TrayManager | null = null;
  let updates: UpdateService | null = null;
  let memoryGc: SoftwareGarbageCollector | null = null;
  let recording: RecordingService | null = null;
  let loadingRecording: Promise<RecordingService> | null = null;
  let liveAnnotate: LiveAnnotationService | null = null;
  let loadingLiveAnnotate: Promise<LiveAnnotationService> | null = null;
  let quitting = false;

  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(app.getAppPath(), 'resources', 'icon.png');
  // Windows taskbar and title bars read a multi-size .ico far more sharply than a PNG.
  const windowIconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.ico')
    : join(app.getAppPath(), 'resources', 'icon.ico');

  function broadcast(channel: string, payload: unknown): void {
    for (const win of windows?.allWindows() ?? []) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  async function applyProxy(next: SettingsType): Promise<void> {
    const mode =
      next.proxy.mode === 'system' ? 'system' : next.proxy.mode === 'none' ? 'direct' : 'fixed_servers';
    try {
      await session.defaultSession.setProxy({
        mode,
        proxyRules: mode === 'fixed_servers' ? next.proxy.server || 'http://127.0.0.1:8080' : undefined,
        proxyBypassRules: '<local>'
      });
    } catch (error) {
      log.warn('Could not apply proxy settings', { error: String(error) });
    }
  }

  function applyLoginItem(next: SettingsType): void {
    if (!app.isPackaged) return;
    try {
      if (process.platform === 'linux') {
        const file = linuxAutostartPath(app.getPath('home'));
        if (next.general.startup === 'off') {
          if (existsSync(file)) unlinkSync(file);
        } else {
          mkdirSync(dirname(file), { recursive: true });
          const execPath = process.env.APPIMAGE || process.execPath;
          writeFileSync(file, buildLinuxAutostartEntry(execPath, next.general.startup), {
            encoding: 'utf8',
            mode: 0o644
          });
        }
        return;
      }
      // "tray" starts hidden in the notification area; "window" opens the home window.
      if (process.platform === 'darwin') {
        // macOS login items do not accept custom arguments; the bootstrap reads
        // wasOpenedAtLogin and keeps a tray-mode launch hidden instead.
        app.setLoginItemSettings({ openAtLogin: next.general.startup !== 'off' });
        return;
      }
      app.setLoginItemSettings({
        openAtLogin: next.general.startup !== 'off',
        path: process.execPath,
        args: next.general.startup === 'tray' ? ['--hidden'] : []
      });
    } catch (error) {
      log.warn('Could not update launch-at-login', { error: String(error) });
    }
  }

  async function applySettings(next: SettingsType, _previous: SettingsType): Promise<HotkeyStatus[]> {
    nativeTheme.themeSource = next.general.theme === 'contrast' ? 'dark' : next.general.theme;
    configureCrashReports(next.general.crashReports);
    applyLoginItem(next);
    laser?.apply(next.laser);
    liveAnnotate?.apply(next);
    await applyProxy(next);
    if (!hotkeys) return [];
    const systemState = systemHotkeys?.sync(next);
    const statuses = hotkeys.apply(
      systemState
        ? {
            systemOwnsPrintScreen: systemState.systemOwnsPrintScreen,
            printScreenTakeover: systemState.takeover
          }
        : {}
    );
    tray?.refresh(statuses);
    broadcast(IPC.hotkeyStatus, statuses);
    return statuses;
  }

  async function bootstrap(): Promise<void> {
    Menu.setApplicationMenu(null);
    app.setAppUserModelId(appUserModelId);
    registerSnapleafProtocol();
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (!isDisplayCaptureAllowed(contents?.id)) return callback(false);
      if (permission === 'display-capture') return callback(true);
      if (permission === 'media') {
        const mediaTypes = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [];
        return callback(mediaTypes.length > 0 && mediaTypes.every((type) => type === 'video'));
      }
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      if (!isDisplayCaptureAllowed(contents?.id)) return false;
      if (permission === 'display-capture') return true;
      if (permission === 'media') return details.mediaType === 'video';
      return false;
    });

    const settingsStore = new SettingsStore();
    // Every mutation (including capture/recording/update services) reaches all
    // open windows, so none keeps a stale settings copy.
    forwardSettingsChanges(settingsStore, broadcast);
    configureCrashReports(settingsStore.get().general.crashReports);
    installCrashHandlers();
    const libraryStore = new Library();
    const windowManager = new WindowManager(windowIconPath);
    windows = windowManager;
    libraryStore.on('changed', () => broadcast(IPC.libraryChanged, {}));
    const captureService = new CaptureService(windowManager, settingsStore, libraryStore, iconPath);
    capture = captureService;
    // Live annotation is a transparent layer over the live desktop. Both its
    // main module and renderer chunk are loaded only on first use, so startup,
    // screenshots, the editor and Settings do not carry it.
    const loadLiveAnnotate = async (): Promise<LiveAnnotationService> => {
      if (liveAnnotate) return liveAnnotate;
      if (!loadingLiveAnnotate) {
        loadingLiveAnnotate = import('./live-annotate')
          .then(({ LiveAnnotationService }) => {
            liveAnnotate = new LiveAnnotationService({
              windows: windowManager,
              settings: settingsStore,
              library: libraryStore,
              isCapturing: () => captureService.isCapturing(),
              captureDisplay: (displayId) => captureService.captureDisplayDataUrl(displayId),
              copyDataUrl: (dataUrl, announce) => captureService.copyDataUrl(dataUrl, announce),
              saveDataUrl: (dataUrl, format, quality, suggestedName, parent) =>
                captureService.saveDataUrl(dataUrl, format, quality, suggestedName, parent),
              saveDataUrlToFolder: (dataUrl, format, quality, suggestedName) =>
                captureService.saveDataUrlToFolder(dataUrl, format, quality, suggestedName)
            });
            return liveAnnotate;
          })
          .catch((error) => {
            loadingLiveAnnotate = null;
            throw error;
          });
      }
      return loadingLiveAnnotate;
    };
    const toggleLiveAnnotate = async (): Promise<boolean> => {
      try {
        const service = await loadLiveAnnotate();
        return service.toggle();
      } catch (error) {
        log.error('Live annotation could not start', { error: String(error) });
        return false;
      }
    };
    // Starting a frozen screenshot hides the live layer so the selector stays
    // clean. When "Include in recordings" is on, keep the active session and
    // let the recording overlay show its ink layer back on top while recording.
    captureService.setPreCaptureHandler(() => {
      const settings = settingsStore.get();
      if (
        settings.annotate.includeInRecording &&
        liveAnnotate?.isActive() &&
        !liveAnnotate.isPaused()
      ) {
        liveAnnotate.prepareForCapture();
        return;
      }
      liveAnnotate?.stop();
    });
    captureService.setPostCaptureHandler(() => {
      liveAnnotate?.restoreAfterCapture();
    });
    // Region recording is code-split and instantiated on demand. Starting the
    // app, taking a screenshot or opening Settings never loads this module and
    // never asks for the microphone or screen.
    const loadRecording = async (): Promise<RecordingService> => {
      if (recording) return recording;
      if (!loadingRecording) {
        loadingRecording = import('./recording')
          .then(({ RecordingService }) => {
            recording = new RecordingService({ settings: settingsStore, library: libraryStore });
            return recording;
          })
          .catch((error) => {
            loadingRecording = null;
            throw error;
          });
      }
      return loadingRecording;
    };
    const recordingActive = () => recording?.isActive() ?? false;
    const guardRecording = (action: () => void) => {
      if (recordingActive()) {
        log.info('Ignored screenshot shortcut while recording');
        return;
      }
      action();
    };
    const systemHotkeyManager = new SystemHotkeyManager();
    systemHotkeys = systemHotkeyManager;
    const updateService = new UpdateService({
      settings: settingsStore,
      windows: windowManager,
      iconPath,
      broadcast
    });
    updates = updateService;
    const ocrService = new OcrService(settingsStore);
    const garbageCollector = new SoftwareGarbageCollector({
      windows: windowManager,
      releaseIdleOverlays: () => captureService.releaseIdleResources(),
      isCapturing: () => captureService.isCapturing(),
      activeRecordingPaths: () => recording?.protectedPaths() ?? new Set<string>(),
      libraryRecordingPaths: () => libraryStore.recordingFilePaths(),
      activeUpdatePaths: () => updateService.protectedPaths(),
      pruneWebContents: (validIds) => recording?.pruneMediaPermissions(validIds)
    });
    memoryGc = garbageCollector;
    garbageCollector.start();

    const hotkeyManager = new HotkeyManager(
      settingsStore,
      {
        capture: () => void captureService.startRegion(),
        fullscreenSave: () => guardRecording(() => void captureService.startFullscreen('save')),
        quickCopy: () => guardRecording(() => void captureService.startFullscreen('copy')),
        annotate: () => void toggleLiveAnnotate()
      },
      (statuses) => {
        tray?.refresh(statuses);
        broadcast(IPC.hotkeyStatus, statuses);
      }
    );
    hotkeys = hotkeyManager;
    const laserService = new LaserService(
      windowManager,
      () => captureService.isCapturing() || (liveAnnotate?.isActive() ?? false)
    );
    laser = laserService;

    registerIpc({
      windows: windowManager,
      settings: settingsStore,
      capture: captureService,
      library: libraryStore,
      updates: updateService,
      ocr: ocrService,
      memory: garbageCollector,
      iconPath,
      applySettings,
      getHotkeyStatuses: () => hotkeyManager.getStatuses(),
      suspendHotkeys: () => {
        laserService.suspend();
        hotkeyManager.suspend();
      },
      getRecording: loadRecording,
      isRecordingActive: recordingActive,
      liveAnnotate: {
        toggle: toggleLiveAnnotate,
        stop: () => liveAnnotate?.requestStop() ?? false,
        closeDecision: (senderId, decision) => liveAnnotate?.closeDecision(senderId, decision),
        pause: () => liveAnnotate?.pause() ?? false,
        resume: () => liveAnnotate?.resume() ?? false,
        getInit: (senderId) => liveAnnotate?.getInit(senderId) ?? null,
        selectTool: (senderId, tool) => liveAnnotate?.selectTool(senderId, tool),
        moveToolbar: (senderId, displayId) => liveAnnotate?.moveToolbar(senderId, displayId),
        beginToolbarDrag: (senderId, drag) => liveAnnotate?.beginToolbarDrag(senderId, drag) ?? false,
        endToolbarDrag: (senderId, drag) => liveAnnotate?.endToolbarDrag(senderId, drag),
        setToolbarHover: (senderId, hover) => liveAnnotate?.setToolbarHover(senderId, hover),
        holdTool: (senderId, tool) => liveAnnotate?.holdTool(senderId, tool),
        setPaused: (senderId, paused) => liveAnnotate?.setPaused(senderId, paused),
        setLocked: (senderId, locked) => liveAnnotate?.setLocked(senderId, locked),
        setDocument: (senderId, displayId, annotations) =>
          liveAnnotate?.setDocument(senderId, displayId, annotations),
        setRecordingMode: (active) => liveAnnotate?.setRecordingMode(active),
        toggleSpotlight: (senderId) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.toggleSpotlight(senderId);
        },
        magnifierSource: (senderId) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.magnifierSource(senderId);
        },
        snapshotScreen: (senderId) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.snapshotScreen(senderId);
        },
        saveSnapshot: (senderId, request) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.saveSnapshot(senderId, request);
        },
        sendToEditor: (senderId, request) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.sendToEditor(senderId, request);
        },
        printSnapshot: (senderId, dataUrl) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.printSnapshot(senderId, dataUrl);
        },
        copySnapshot: (senderId, dataUrl) => {
          if (!liveAnnotate) throw new Error('Live annotation is not open');
          return liveAnnotate.copySnapshot(senderId, dataUrl);
        }
      },
      resumeHotkeys: () => {
        laserService.resume();
        const state = systemHotkeyManager.sync(settingsStore.get());
        const nextStatuses = hotkeyManager.resume({
          systemOwnsPrintScreen: state.systemOwnsPrintScreen,
          printScreenTakeover: state.takeover
        });
        tray?.refresh(nextStatuses);
        broadcast(IPC.hotkeyStatus, nextStatuses);
        return nextStatuses;
      },
      broadcast
    });

    const trayManager = new TrayManager(windowIconPath, windowManager, settingsStore, {
      startRegion: (delaySeconds = 0) => void captureService.startRegion(delaySeconds),
      repeatLastRegion: () => guardRecording(() => void captureService.repeatLastRegion()),
      startFullscreen: (action) => guardRecording(() => void captureService.startFullscreen(action)),
      toggleAnnotate: () => void toggleLiveAnnotate(),
      pauseAnnotate: () => void liveAnnotate?.pause(),
      resumeAnnotate: () => void liveAnnotate?.resume(),
      openGallery: () => windowManager.showGallery(),
      openSettings: () => windowManager.showSettings(),
      quit: () => app.quit()
    });
    tray = trayManager;
    trayManager.create();

    const theme = settingsStore.get().general.theme;
    nativeTheme.themeSource = theme === 'contrast' ? 'dark' : theme;
    await applyProxy(settingsStore.get());
    applyLoginItem(settingsStore.get());
    const systemState = systemHotkeyManager.sync(settingsStore.get());
    const statuses = hotkeyManager.apply({
      systemOwnsPrintScreen: systemState.systemOwnsPrintScreen,
      printScreenTakeover: systemState.takeover
    });
    trayManager.refresh(statuses);
    laserService.apply(settingsStore.get().laser);

    if (
      systemState.changed &&
      settingsStore.get().general.notifications &&
      Notification.isSupported()
    ) {
      new Notification({
        title: 'PrintScreen is now Snapleaf’s key',
        body: 'Sign out or restart Windows once so PrtSc opens Snapleaf instead of Snipping Tool.',
        icon: iconPath
      }).show();
    }

    let openedAtLogin = false;
    if (process.platform === 'darwin') {
      try {
        openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin === true;
      } catch (error) {
        log.warn('Could not read the macOS login item state', { error: String(error) });
      }
    }
    const hiddenLaunch = shouldStartHidden({
      argv: process.argv,
      platform: process.platform,
      startup: settingsStore.get().general.startup,
      openedAtLogin
    });
    // Automated UI capture hooks are development-only; a packaged install must
    // never write arbitrary files or open arbitrary images from env variables.
    const capturePath = app.isPackaged ? undefined : process.env.SNAPLEAF_CAPTURE_PATH;
    const shouldStayHidden = hiddenLaunch && trayManager.isReady();
    if (capturePath) {
      let target = windowManager.showHome();
      if (process.env.SNAPLEAF_OPEN_SETTINGS === '1') target = windowManager.showSettings();
      if (process.env.SNAPLEAF_OPEN_GALLERY === '1') target = windowManager.showGallery();
      if (process.env.SNAPLEAF_OPEN_IMAGE) {
        try {
          const imported = libraryStore.importImage(process.env.SNAPLEAF_OPEN_IMAGE);
          target = windowManager.showEditor(imported.id);
        } catch (error) {
          log.error('Could not open fixture image', { error: String(error) });
        }
      }
      setTimeout(async () => {
        try {
          const image = await target.webContents.capturePage();
          mkdirSync(dirname(capturePath), { recursive: true });
          writeFileSync(capturePath, image.toPNG());
          log.info('Captured UI preview', { path: capturePath });
        } catch (error) {
          log.error('Could not capture UI preview', { error: String(error) });
        } finally {
          if (process.env.SNAPLEAF_CAPTURE_QUIT === '1') app.quit();
        }
      }, 2600);
    } else if (!shouldStayHidden) {
      windowManager.showHome();
    }

    // Created after the visible windows so startup order is unchanged. Keeps one
    // hidden overlay per display ready so a capture shows instantly.
    captureService.prewarmOverlays();
    // Reclaim abandoned temp recordings, OCR folders and old installers from a
    // previous crash/session. Runs in the background and never touches active work.
    void garbageCollector.collect('startup', 'normal').catch((error) => {
      log.warn('Startup memory cleanup failed', { error: String(error) });
    });
    const resyncOverlays = () => {
      captureService.prewarmOverlays();
      laserService.refreshWindow();
      liveAnnotate?.refreshWindow();
    };
    screen.on('display-added', resyncOverlays);
    screen.on('display-removed', resyncOverlays);
    screen.on('display-metrics-changed', resyncOverlays);

    log.info('Snapleaf started', {
      version: APP_VERSION,
      electron: process.versions.electron,
      hotkeys: statuses
    });

    setTimeout(() => void updateService.check(false), 2200);

    if (!app.isPackaged && process.env.SNAPLEAF_TEST_REGION === '1') {
      setTimeout(() => void captureService.startRegion(), 1400);
    }
  }

  app.on('second-instance', () => {
    windows?.showHome();
  });

  app.on('activate', () => {
    windows?.showHome();
  });

  app.on('window-all-closed', () => {
    if (!tray?.isReady()) app.quit();
  });

  app.on('before-quit', () => {
    if (quitting) return;
    quitting = true;
    try {
      stopPngOptimizer();
      memoryGc?.dispose();
      updates?.dispose();
      recording?.dispose();
      capture?.dispose();
      hotkeys?.dispose();
      laser?.dispose();
      liveAnnotate?.dispose();
      tray?.destroy();
      windows?.closeAll();
    } catch (error) {
      log.warn('Cleanup during quit failed', { error: String(error) });
    }
  });

  process.on('uncaughtException', (error) => {
    log.error('Uncaught exception', { message: error.message, stack: error.stack });
    writeCrashReport('main', error.message, { stack: error.stack });
  });
  process.on('unhandledRejection', (reason) => {
    log.error('Unhandled rejection', { reason: String(reason) });
    writeCrashReport('main', `Unhandled rejection: ${String(reason)}`, {
      stack: reason instanceof Error ? reason.stack : undefined
    });
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((error) => {
      log.error('Startup failed', { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
      app.quit();
    });
}
