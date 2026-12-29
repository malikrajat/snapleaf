import { app, net, Notification, shell } from 'electron';
import { spawn } from 'node:child_process';
import { appPaths } from './paths';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync
} from 'node:fs';
import { open, readFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import type {
  ReleaseNotesInfo,
  UpdateAsset,
  UpdateCheckResult,
  UpdateDismissKind,
  UpdateInfo,
  UpdatePlatform,
  UpdateProgress,
  UpdateStatus,
  WhatsNewInfo
} from '../shared/types';
import { IPC } from '../shared/types';
import { APP_VERSION } from '../shared/version';
import {
  compareVersions,
  normalizePlatform,
  normalizeVersion,
  parseUpdateManifest,
  selectDownloadAsset,
  selectInstallAsset
} from '../shared/update';
import { changelogEntry } from './changelog';
import { applyBlockDelta } from '../shared/delta';
import { log } from './logger';
import type { SettingsStore } from './settings-store';
import { loadUpdateState, saveUpdateState } from './update-state';
import { rememberRevealPath } from './path-access';
import type { WindowManager } from './windows';

/** How long a successful check is trusted before asking again. */
const CACHE_MS = 6 * 60 * 60 * 1000;
/** How long "Remind me later" hides the card. */
const REMIND_MS = 24 * 60 * 60 * 1000;
/** A request that never answers must not leave the card spinning forever. */
const REQUEST_TIMEOUT_MS = 10_000;
/** How often a download reports its progress. */
const PROGRESS_STEP_MS = 120;
/** How long the window stays up after the installer starts. */
const QUIT_BEHIND_INSTALLER_MS = 2_200;
/** The folder under the system temp directory where installers wait. */
const UPDATE_FOLDER = 'snapleaf-update';
const RELEASES_URL = 'https://github.com/malikrajat/snapleaf/releases';
/** Hard ceiling for an update download so a bad server cannot fill the disk. */
const MAX_UPDATE_BYTES = 1024 * 1024 * 1024;

interface UpdateServiceOptions {
  settings: SettingsStore;
  windows: WindowManager;
  iconPath: string;
  broadcast: (channel: string, payload: unknown) => void;
}

/** Thrown when the user presses Cancel, so it is not reported as a failure. */
class DownloadCancelled extends Error {}

/**
 * Answers "is there a newer Snapleaf?" and, when the release carries a setup
 * for this machine, downloads and starts it.
 *
 * The check itself only reads the manifest. Installing is explicit: nothing is
 * fetched until the user presses Update, because an installer is a large file
 * and an action on their machine. The renderer receives both the check result
 * (`updates:changed`) and the download progress (`updates:progress`).
 */
export class UpdateService {
  private lastResult: UpdateCheckResult | null = null;
  private lastFeedUrl: string | null = null;
  private checking: Promise<UpdateCheckResult> | null = null;
  private readonly platform: UpdatePlatform = normalizePlatform(process.platform);

  private downloadController: AbortController | null = null;
  private downloadGeneration = 0;
  private activeDownloadTarget: string | null = null;
  private cancelRequested = false;
  private lastProgressAt = 0;
  private progressState: UpdateProgress = {
    state: 'idle',
    received: 0,
    total: 0,
    percent: 0
  };

  constructor(private readonly deps: UpdateServiceOptions) {
    this.hydrate();
  }

  /** The last answer, or a quiet default before the first request. */
  status(): UpdateCheckResult {
    if (this.lastResult) return this.lastResult;
    const preferences = this.deps.settings.get().updates;
    return {
      status: preferences.checkOnLaunch ? 'current' : 'disabled',
      currentVersion: APP_VERSION,
      checkedAt: 0,
      platform: this.platform,
      installAsset: null,
      downloadAsset: null
    };
  }

  /** The current download/install state, for a window opened mid-download. */
  progress(): UpdateProgress {
    return { ...this.progressState };
  }

  async check(manual = false): Promise<UpdateCheckResult> {
    if (this.checking) return this.checking;
    const task = this.performCheck(manual).finally(() => {
      this.checking = null;
    });
    this.checking = task;
    return task;
  }

  /** Opens the fallback page: the release page, or the best file. */
  async open(): Promise<void> {
    const url =
      this.lastResult?.downloadAsset?.url ??
      this.lastResult?.update?.downloadUrl ??
      this.lastResult?.update?.releaseUrl;
    if (!url || !this.isAllowedUrl(url)) {
      log.warn('Refused to open an untrusted update link');
      return;
    }
    await shell.openExternal(url, { activate: false });
  }

  /**
   * Downloads the installer for this machine and starts it.
   *
   * A release with only a portable build is downloaded and shown in its folder
   * instead of being run: handing Windows a `.zip` is `os error 193`, not an
   * update.
   */
  async install(): Promise<UpdateProgress> {
    if (this.isBusy()) return this.progress();

    const installAsset = this.lastResult?.installAsset;
    if (!installAsset) {
      const fallback = this.lastResult?.downloadAsset;
      if (fallback) return this.performDownload(fallback, false);
      return this.failProgress(
        'This release has no installer for this computer. Open the release page to download it.'
      );
    }

    return this.performDownload(installAsset, true);
  }

  /** Downloads this machine's file without running it. */
  async download(): Promise<UpdateProgress> {
    if (this.isBusy()) return this.progress();
    const asset = this.lastResult?.downloadAsset;
    if (!asset) {
      return this.failProgress('This release has no file for this computer.');
    }
    return this.performDownload(asset, false);
  }

  /** Files the software collector must leave alone (active or offered downloads). */
  protectedPaths(): ReadonlySet<string> {
    const paths = new Set<string>();
    if (this.activeDownloadTarget) paths.add(this.activeDownloadTarget);
    if (this.progressState.path) paths.add(this.progressState.path);
    return paths;
  }

  /** Abort any in-flight check/download when the app is quitting. */
  dispose(): void {
    this.downloadController?.abort();
    this.downloadController = null;
  }

  /** Stops a download in flight and removes the partial file. */
  async cancel(): Promise<UpdateProgress> {
    this.cancelRequested = true;
    this.downloadController?.abort();
    this.setProgress({
      state: 'idle',
      received: 0,
      total: 0,
      percent: 0,
      error: undefined,
      note: 'Update download cancelled.'
    });
    return this.progress();
  }

  /**
   * "Remind me later" snoozes this version; "Skip this version" ends the
   * conversation about it for good. A newer release is a new question.
   */
  dismiss(kind: UpdateDismissKind): UpdateCheckResult {
    const previous = this.deps.settings.get();
    const offered = this.lastResult;
    const update = offered?.update;
    if (!offered || !update) return this.status();

    this.cancelIfBusy();
    const next = {
      ...previous,
      updates: {
        ...previous.updates,
        skippedVersion: kind === 'skip' ? update.version : null,
        remindAfter: kind === 'later' ? Date.now() + REMIND_MS : null
      }
    };
    this.deps.settings.update(next);

    const result: UpdateCheckResult = {
      ...offered,
      status: kind === 'skip' ? 'skipped' : 'reminded',
      checkedAt: Date.now(),
      currentVersion: APP_VERSION,
      platform: this.platform,
      update
    };
    this.lastResult = result;
    this.publish(result);
    return result;
  }

  /**
   * The one-time "What's New" card, or null when this version has been seen.
   *
   * A fresh install has no previous version and is not shown a changelog for a
   * version it never used: the first call records the running version and
   * returns null. The card belongs to the launch *after* an upgrade.
   */
  whatsNew(): WhatsNewInfo | null {
    const state = loadUpdateState();
    if (state.lastSeenVersion === null) {
      // A profile with a gallery index is an existing installation upgrading
      // into the first build that knows about update-state. A truly fresh
      // profile has no library file yet, so it is not shown a changelog for a
      // version it never used.
      const upgrading = existsSync(appPaths().libraryFile);
      saveUpdateState({ lastSeenVersion: APP_VERSION });
      if (!upgrading) return null;
    }
    if (state.lastSeenVersion === APP_VERSION) return null;

    const notes = this.notes(APP_VERSION);
    return {
      version: APP_VERSION,
      previousVersion: state.lastSeenVersion,
      notes: notes.notes,
      publishedAt: notes.publishedAt,
      releaseUrl: notes.releaseUrl
    };
  }

  /** Records that the post-update card has been read. */
  markWhatsNewSeen(): void {
    saveUpdateState({ lastSeenVersion: APP_VERSION });
  }

  /** Release notes for one version, from the feed or the bundled changelog. */
  notes(version: string): ReleaseNotesInfo {
    const wanted = normalizeVersion(version) ?? APP_VERSION;
    const release = this.lastResult?.release;
    if (release && release.version === wanted && release.notes.trim()) {
      return {
        version: wanted,
        notes: release.notes,
        publishedAt: release.publishedAt,
        releaseUrl: release.releaseUrl
      };
    }

    const entry = changelogEntry(wanted);
    if (entry) {
      return {
        version: wanted,
        notes: entry.notes,
        publishedAt: entry.date ?? release?.publishedAt ?? null,
        releaseUrl: release?.releaseUrl ?? `${RELEASES_URL}/tag/v${wanted}`
      };
    }

    return {
      version: wanted,
      notes: release?.notes ?? '',
      publishedAt: release?.publishedAt ?? null,
      releaseUrl: release?.releaseUrl ?? RELEASES_URL
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Checking
  // ───────────────────────────────────────────────────────────────────────────

  private hydrate(): void {
    const preferences = this.deps.settings.get().updates;
    const state = loadUpdateState();
    this.lastFeedUrl = state.feedUrl;
    if (!preferences.checkOnLaunch || !state.release || state.feedUrl !== preferences.feedUrl) {
      return;
    }
    this.lastResult = this.resultFor(state.release, state.checkedAt, false);
  }

  private async performCheck(manual: boolean): Promise<UpdateCheckResult> {
    const currentVersion = APP_VERSION;
    const preferences = this.deps.settings.get().updates;
    if (!manual && !preferences.checkOnLaunch) {
      return this.finish({
        status: 'disabled',
        currentVersion,
        checkedAt: Date.now(),
        platform: this.platform,
        installAsset: null,
        downloadAsset: null
      });
    }

    // The env override is a development/test hook only; packaged builds read
    // the saved setting and require HTTPS.
    const envFeed = app.isPackaged ? undefined : process.env.SNAPLEAF_UPDATE_FEED?.trim();
    const feedUrl = envFeed || preferences.feedUrl.trim();
    if (!isAllowedFeedUrl(feedUrl)) {
      return this.fail(
        'The update manifest URL must use https:// (http://127.0.0.1 is allowed only in development).',
        manual
      );
    }

    if (feedUrl !== this.lastFeedUrl) {
      this.lastFeedUrl = feedUrl;
      this.lastResult = null;
      saveUpdateState({ feedUrl, release: null, checkedAt: 0 });
    }

    if (
      !manual &&
      this.lastResult &&
      this.lastResult.status !== 'error' &&
      Date.now() - this.lastResult.checkedAt < CACHE_MS
    ) {
      if (this.lastResult.status === 'available' && this.lastResult.update) {
        this.notify(this.lastResult.update);
      }
      return this.lastResult;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await net.fetch(feedUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': updateUserAgent()
        },
        signal: controller.signal,
        cache: 'no-store'
      });
    } catch (error) {
      clearTimeout(timeout);
      log.warn('Update check failed', { error: String(error) });
      return this.fail('Could not reach the update server.', manual);
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      return this.fail(`The update server returned HTTP ${response.status}.`, manual);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return this.fail('The update manifest is not valid JSON.', manual);
    }

    const release = parseUpdateManifest(payload, currentVersion);
    if (!release) {
      return this.fail(
        'The update manifest is missing a version or download URL.',
        manual
      );
    }

    const result = this.resultFor(release, Date.now(), manual);
    if (this.lastResult?.update?.version !== release.version) this.resetProgress();
    this.lastResult = result;
    saveUpdateState({ feedUrl, checkedAt: result.checkedAt, release });
    this.publish(result);
    if (!manual && result.status === 'available') this.notify(release);
    log.info('Update check completed', {
      running: APP_VERSION,
      latest: release.version,
      status: result.status,
      install: result.installAsset?.name ?? null
    });
    return result;
  }

  /** Turns a release and the current preferences into the result the UI sees. */
  private resultFor(
    release: UpdateInfo,
    checkedAt: number,
    manual: boolean
  ): UpdateCheckResult {
    const preferences = this.deps.settings.get().updates;
    const comparison = compareVersions(release.version, APP_VERSION);
    let status: UpdateStatus;
    let error: string | undefined;

    if (comparison === null) {
      status = 'error';
      error = `The release tag "${release.version}" is not a version this build can compare against.`;
    } else if (comparison > 0) {
      if (!manual && preferences.skippedVersion === release.version) status = 'skipped';
      else if (!manual && preferences.remindAfter && preferences.remindAfter > Date.now()) {
        status = 'reminded';
      } else status = 'available';
    } else if (comparison === 0) {
      status = 'current';
    } else {
      status = 'ahead';
    }

    const offered = comparison !== null && comparison > 0;
    return {
      status,
      currentVersion: APP_VERSION,
      checkedAt,
      platform: this.platform,
      release,
      update: offered ? release : undefined,
      installAsset: offered
        ? selectInstallAsset(release.assets, this.platform, process.arch)
        : null,
      downloadAsset: offered
        ? selectDownloadAsset(release.assets, this.platform, process.arch)
        : null,
      error
    };
  }

  /** A failure the user can act on, shown only when they asked for it. */
  private fail(message: string, manual: boolean): UpdateCheckResult {
    log.warn('Update check could not answer', { message });
    const cached = loadUpdateState().release;
    const result: UpdateCheckResult = {
      status: 'error',
      currentVersion: APP_VERSION,
      checkedAt: Date.now(),
      platform: this.platform,
      release: cached ?? this.lastResult?.release,
      update: undefined,
      installAsset: null,
      downloadAsset: null,
      error: message
    };
    if (manual) {
      this.lastResult = result;
      this.publish(result);
      return result;
    }

    // An automatic failure must not replace a good answer already on screen,
    // or turn the launch check into a red error in Settings. The next manual
    // check will surface the diagnostic.
    if (this.lastResult) return this.lastResult;
    // With no earlier answer, record the failure so Settings can show that the
    // launch check ran and why it failed. The Home card renders only an
    // available update, so this stays out of the user's way.
    this.lastResult = result;
    this.publish(result);
    return result;
  }

  private finish(result: UpdateCheckResult): UpdateCheckResult {
    this.lastResult = result;
    this.publish(result);
    return result;
  }

  private publish(result: UpdateCheckResult): void {
    this.deps.broadcast(IPC.updateChanged, result);
  }

  private notify(update: UpdateInfo): void {
    if (process.env.SNAPLEAF_E2E === '1') return;
    if (!this.deps.settings.get().general.notifications) return;
    if (!Notification.isSupported()) return;

    const state = loadUpdateState();
    if (state.announcedVersion === update.version) return;

    try {
      const installable = Boolean(this.lastResult?.installAsset);
      const downloadable = Boolean(this.lastResult?.downloadAsset);
      const notification = new Notification({
        title: `Snapleaf ${update.version} is available`,
        body: installable
          ? 'Open Snapleaf to download and install it.'
          : downloadable
            ? 'Open Snapleaf to download the portable build.'
            : 'Open Snapleaf to get it from the release page.',
        icon: this.deps.iconPath
      });
      notification.on('click', () => {
        this.deps.windows.showHome();
        if (this.lastResult) this.publish(this.lastResult);
      });
      notification.show();
      saveUpdateState({ announcedVersion: update.version });
    } catch (error) {
      log.warn('Could not show update notification', { error: String(error) });
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Downloading and installing
  // ───────────────────────────────────────────────────────────────────────────

  private isBusy(): boolean {
    return (
      this.progressState.state === 'downloading' ||
      this.progressState.state === 'verifying' ||
      this.progressState.state === 'installing'
    );
  }

  private resetProgress(): void {
    this.progressState = {
      state: 'idle',
      received: 0,
      total: 0,
      percent: 0
    };
    this.deps.broadcast(IPC.updateProgress, this.progressState);
  }

  private cancelIfBusy(): void {
    if (!this.isBusy()) return;
    this.cancelRequested = true;
    this.downloadController?.abort();
  }

  private async performDownload(
    asset: UpdateAsset,
    install: boolean
  ): Promise<UpdateProgress> {
    if (!this.isAllowedUrl(asset.url)) {
      return this.failProgress(
        'The update download link is not from a trusted HTTPS host. Open the release page instead.'
      );
    }
    if (install && !asset.sha256) {
      return this.failProgress(
        'This release does not include a SHA-256 checksum, so Snapleaf will not run it automatically. Download the file or open the release page instead.'
      );
    }

    this.cancelRequested = false;
    const generation = ++this.downloadGeneration;
    const targetDir = install
      ? join(app.getPath('temp'), UPDATE_FOLDER)
      : app.getPath('downloads');
    // Never overwrite an existing (possibly still-locked) installer or download.
    // Each retry gets a fresh name such as `Snapleaf-6.0.0-Setup (2).exe`.
    const target = uniquePath(targetDir, sanitizeFileName(asset.name));
    if (!isInside(targetDir, target)) {
      return this.failProgress('The update file name was not valid.');
    }
    let createdTarget = false;
    this.activeDownloadTarget = target;

    this.setProgress({
      state: 'downloading',
      received: 0,
      total: asset.size ?? 0,
      percent: 0,
      error: undefined,
      note: undefined,
      path: undefined
    });

    try {
      let deltaApplied = false;
      if (install) {
        try {
          deltaApplied = await this.tryDeltaDownload(asset, target, () => {
            createdTarget = true;
          });
        } catch (error) {
          if (error instanceof DownloadCancelled || this.cancelRequested) throw error;
          log.warn('Delta update attempt failed; using the full installer', {
            error: String(error)
          });
        }
      }
      if (!deltaApplied) {
        if (createdTarget) {
          try {
            rmSync(target, { force: true });
          } catch {
            // Ignore cleanup failures before the full download.
          }
          createdTarget = false;
        }
        await this.downloadFile(asset, target, () => {
          createdTarget = true;
        });
      }

      if (!install) {
        rememberRevealPath(target);
        this.setProgress({
          state: 'downloaded',
          received: asset.size ?? this.progressState.received,
          total: asset.size ?? this.progressState.total,
          percent: 100,
          path: target,
          note: 'The download is complete. The file is selected in your Downloads folder.'
        });
        shell.showItemInFolder(target);
        return this.progress();
      }

      this.setProgress({
        state: 'verifying',
        received: asset.size ?? this.progressState.received,
        total: asset.size ?? this.progressState.total,
        percent: 100,
        note: asset.sha256 ? 'Checking the download against the release checksum…' : 'Checking the download…'
      });
      if (asset.sha256 && (await sha256Of(target)) !== asset.sha256) {
        throw new Error(
          'The downloaded installer did not match the release checksum, so it was not run.'
        );
      }
      await this.cacheInstaller(target, asset);

      this.setProgress({
        state: 'installing',
        received: asset.size ?? this.progressState.received,
        total: asset.size ?? this.progressState.total,
        percent: 100,
        note: 'Starting the installer…'
      });
      await this.launchInstaller(target, asset);
      return this.progress();
    } catch (error) {
      // A newer download or a cancel has taken over; this attempt must not
      // delete its file or overwrite its progress.
      if (generation !== this.downloadGeneration) return this.progress();

      if (createdTarget) {
        try {
          rmSync(target, { force: true });
        } catch {
          // A file that cannot be removed costs nothing else.
        }
      }

      if (error instanceof DownloadCancelled || this.cancelRequested) {
        this.setProgress({
          state: 'idle',
          received: 0,
          total: 0,
          percent: 0,
          error: undefined,
          note: 'Update download cancelled.'
        });
        return this.progress();
      }

      const message =
        error instanceof Error && error.message
          ? error.message
          : 'The update could not be downloaded. Open the release page instead.';
      log.warn('Update download failed', {
        message,
        asset: asset.name,
        install
      });
      return this.failProgress(message);
    } finally {
      if (generation === this.downloadGeneration) {
        this.downloadController = null;
        this.activeDownloadTarget = null;
      }
    }
  }

  private updateCacheDir(): string {
    return join(appPaths().userData, 'update-cache');
  }

  private cachedInstallerPath(): string | null {
    const dir = this.updateCacheDir();
    if (!existsSync(dir)) return null;
    try {
      const names = readdirSync(dir)
        .filter(
          (name) =>
            name.startsWith(`${APP_VERSION}-`) &&
            /\.(?:exe|msi|dmg|pkg|appimage)$/i.test(name)
        )
        .map((name) => {
          const path = join(dir, name);
          try {
            return { path, mtime: statSync(path).mtimeMs };
          } catch {
            return { path, mtime: 0 };
          }
        })
        .sort((a, b) => b.mtime - a.mtime);
      return names[0]?.path ?? null;
    } catch {
      return null;
    }
  }

  private async cacheInstaller(path: string, asset: UpdateAsset): Promise<void> {
    const targetVersion = this.lastResult?.update?.version;
    if (!targetVersion) return;
    try {
      const dir = this.updateCacheDir();
      mkdirSync(dir, { recursive: true });
      const destination = join(dir, `${targetVersion}-${sanitizeFileName(asset.name)}`);
      if (!existsSync(destination)) copyFileSync(path, destination);
      const entries = readdirSync(dir)
        .map((name) => {
          const full = join(dir, name);
          try {
            return { full, mtime: statSync(full).mtimeMs };
          } catch {
            return { full, mtime: 0 };
          }
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const entry of entries.slice(3)) {
        try {
          rmSync(entry.full, { force: true });
        } catch {
          // Best effort cache trimming.
        }
      }
    } catch (error) {
      log.warn('Could not cache installer for future delta updates', { error: String(error) });
    }
  }

  private async tryDeltaDownload(
    asset: UpdateAsset,
    target: string,
    onOpened: () => void
  ): Promise<boolean> {
    const update = this.lastResult?.update;
    const delta = update?.deltas?.find(
      (item) => item.fromVersion === APP_VERSION && item.algorithm === 'block-delta-v1'
    );
    if (!update || !delta || !this.isAllowedUrl(delta.url) || !delta.sha256) return false;
    if (delta.size && delta.size > MAX_UPDATE_BYTES) return false;
    const cached = this.cachedInstallerPath();
    if (!cached) return false;
    let cachedSize = 0;
    try {
      const info = statSync(cached);
      if (!info.isFile() || info.size <= 0 || info.size > MAX_UPDATE_BYTES) return false;
      cachedSize = info.size;
    } catch {
      return false;
    }
    if (!asset.sha256) return false;
    const controller = new AbortController();
    this.downloadController = controller;
    this.setProgress({
      state: 'downloading',
      received: 0,
      total: delta.size ?? 0,
      percent: 0,
      note: 'Downloading delta update…'
    });
    try {
      const response = await net.fetch(delta.url, {
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': updateUserAgent()
        },
        signal: controller.signal,
        cache: 'no-store'
      });
      if (!response.ok) throw new Error(`Delta server returned HTTP ${response.status}`);
      if (response.url && !this.isAllowedUrl(response.url)) {
        throw new Error('The delta download redirected to an untrusted host');
      }
      if (!response.body) throw new Error('The delta server sent an empty response');
      const declaredLength = Number(response.headers.get('content-length') ?? 0) || 0;
      if (declaredLength > MAX_UPDATE_BYTES) {
        throw new Error('The delta download is larger than Snapleaf allows');
      }
      // Stream with a hard byte ceiling instead of trusting the server's body
      // to fit in memory before checking its size.
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted || this.cancelRequested) throw new DownloadCancelled();
        received += value.byteLength;
        if (received > MAX_UPDATE_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw new Error('The delta download is larger than Snapleaf allows');
        }
        chunks.push(value);
      }
      const deltaBytes = Buffer.concat(chunks, received);
      if (deltaBytes.byteLength <= 0 || deltaBytes.byteLength > MAX_UPDATE_BYTES) {
        throw new Error('The delta download size is invalid');
      }
      if (sha256Buffer(deltaBytes) !== delta.sha256) {
        throw new Error('The delta patch did not match its checksum');
      }
      this.setProgress({
        state: 'verifying',
        received: deltaBytes.byteLength,
        total: delta.size ?? deltaBytes.byteLength,
        percent: 100,
        note: 'Applying delta update and checking checksum…'
      });
      const oldBytes = new Uint8Array(await readFile(cached));
      if (oldBytes.byteLength !== cachedSize) {
        throw new Error('The cached installer changed while preparing the delta');
      }
      const maxOutputBytes =
        asset.size && asset.size > 0 ? Math.min(asset.size, MAX_UPDATE_BYTES) : MAX_UPDATE_BYTES;
      const nextBytes = applyBlockDelta(oldBytes, new Uint8Array(deltaBytes), {
        maxOutputBytes
      });
      if (asset.size && nextBytes.byteLength !== asset.size) {
        throw new Error('The reconstructed installer size does not match the release');
      }
      if (sha256Buffer(Buffer.from(nextBytes)) !== asset.sha256) {
        throw new Error('The reconstructed installer did not match the release checksum');
      }
      mkdirSync(dirname(target), { recursive: true });
      const handle = await openDownloadFile(target);
      onOpened();
      try {
        await handle.writeFile(nextBytes);
      } finally {
        await handle.close().catch(() => undefined);
      }
      this.setProgress({
        state: 'downloading',
        received: nextBytes.byteLength,
        total: nextBytes.byteLength,
        percent: 100
      });
      log.info('Delta update applied', {
        from: APP_VERSION,
        to: update.version,
        deltaBytes: deltaBytes.byteLength,
        installerBytes: nextBytes.byteLength
      });
      return true;
    } catch (error) {
      if (error instanceof DownloadCancelled || this.cancelRequested) throw error;
      log.warn('Delta update failed; falling back to full download', {
        error: error instanceof Error ? error.message : String(error)
      });
      return false;
    } finally {
      if (this.downloadController === controller) this.downloadController = null;
    }
  }

  private async downloadFile(
    asset: UpdateAsset,
    target: string,
    onOpened?: () => void
  ): Promise<void> {
    const controller = new AbortController();
    this.downloadController = controller;

    const response = await net.fetch(asset.url, {
      headers: {
        Accept: 'application/octet-stream',
        'User-Agent': updateUserAgent()
      },
      signal: controller.signal,
      cache: 'no-store'
    });
    if (!response.ok) {
      throw new Error(`The update server returned HTTP ${response.status}.`);
    }
    if (response.url && !this.isAllowedUrl(response.url)) {
      throw new Error('The update download redirected to an untrusted host.');
    }
    if (!response.body) {
      throw new Error('The update server sent an empty response.');
    }

    const headerLength = Number(response.headers.get('content-length') ?? 0) || 0;
    const total = headerLength || asset.size || 0;
    if (total > MAX_UPDATE_BYTES) {
      throw new Error('The update download is larger than Snapleaf allows.');
    }
    mkdirSync(dirname(target), { recursive: true });

    let handle: FileHandle;
    try {
      handle = await openDownloadFile(target);
      onOpened?.();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log.warn('Could not open the update download file', { target, error: detail });
      if (isSharingViolation(error)) {
        throw new Error(
          process.platform === 'win32'
            ? 'Windows is still using a previous update installer. Close any open Snapleaf setup window and try again.'
            : 'A previous update file is still in use. Close any open Snapleaf setup window and try again.'
        );
      }
      throw error;
    }
    const reader = response.body.getReader();
    let received = 0;
    this.lastProgressAt = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted || this.cancelRequested) throw new DownloadCancelled();

        received += value.length;
        if (received > MAX_UPDATE_BYTES) {
          throw new Error('The update download is larger than Snapleaf allows.');
        }
        await handle.write(value);

        const now = Date.now();
        if (now - this.lastProgressAt >= PROGRESS_STEP_MS || (total > 0 && received >= total)) {
          this.lastProgressAt = now;
          this.setProgress({
            state: 'downloading',
            received,
            total,
            percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0
          });
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
    }

    if (controller.signal.aborted) throw new DownloadCancelled();
    if (received === 0) throw new Error('The update download was empty.');
    if (asset.size && received !== asset.size) {
      throw new Error(
        `The update download is incomplete (${received} of ${asset.size} bytes).`
      );
    }

    this.setProgress({
      state: 'downloading',
      received,
      total: total || received,
      percent: 100
    });
    this.lastProgressAt = 0;

    if (asset.sha256) {
      const digest = await sha256Of(target);
      if (digest !== asset.sha256) {
        throw new Error(
          'The downloaded installer did not match the release checksum, so it was not run.'
        );
      }
    }
  }

  private async launchInstaller(path: string, asset: UpdateAsset): Promise<void> {
    if (!asset.sha256) {
      throw new Error('Refusing to run an update without a verified SHA-256 checksum.');
    }
    const updateRoot = join(app.getPath('temp'), UPDATE_FOLDER);
    if (!isInside(updateRoot, path)) {
      throw new Error('Refusing to run a file outside the update folder.');
    }
    if (!existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isFile()) {
      throw new Error('The downloaded installer is missing.');
    }
    if (!isInside(updateRoot, realpathSync(path))) {
      throw new Error('Refusing to run a linked file outside the update folder.');
    }
    // Re-check immediately before execution to close the window between the
    // download-time verification and launching the file.
    if ((await sha256Of(path)) !== asset.sha256) {
      throw new Error('The downloaded installer changed after verification, so it was not run.');
    }
    const name = asset.name.toLowerCase();

    if (process.platform === 'win32') {
      if (name.endsWith('.msi')) {
        const failure = await shell.openPath(path);
        if (failure) throw new Error(failure);
      } else if (name.endsWith('.exe')) {
        await spawnDetached(path, []);
      } else {
        throw new Error('This update file is not a Windows installer.');
      }
      this.setProgress({
        state: 'started',
        received: asset.size ?? this.progressState.received,
        total: asset.size ?? this.progressState.total,
        percent: 100,
        path,
        note: 'The Snapleaf installer is running. Snapleaf will close so it can replace the app.'
      });
      if (process.env.SNAPLEAF_E2E !== '1') {
        setTimeout(() => app.quit(), QUIT_BEHIND_INSTALLER_MS);
      }
      return;
    }

    if (process.platform === 'darwin') {
      if (!name.endsWith('.dmg') && !name.endsWith('.pkg')) {
        throw new Error('This update file is not a macOS installer.');
      }
      const failure = await shell.openPath(path);
      if (failure) throw new Error(failure);
      this.setProgress({
        state: 'started',
        received: asset.size ?? 0,
        total: asset.size ?? 0,
        percent: 100,
        path,
        note: 'The disk image is open. Drag Snapleaf into Applications, then open it again.'
      });
      return;
    }

    if (name.endsWith('.appimage')) {
      chmodSync(path, 0o755);
      await spawnDetached('sh', ['-c', 'sleep 2; exec "$1"', 'snapleaf-update', path]);
      this.setProgress({
        state: 'started',
        received: asset.size ?? 0,
        total: asset.size ?? 0,
        percent: 100,
        path,
        note: 'The new AppImage is starting. Snapleaf will close first.'
      });
      if (process.env.SNAPLEAF_E2E !== '1') {
        setTimeout(() => app.quit(), QUIT_BEHIND_INSTALLER_MS);
      }
      return;
    }

    if (!name.endsWith('.deb') && !name.endsWith('.rpm')) {
      throw new Error('This update file is not a Linux package.');
    }
    const failure = await shell.openPath(path);
    if (failure) throw new Error(failure);
    this.setProgress({
      state: 'started',
      received: asset.size ?? 0,
      total: asset.size ?? 0,
      percent: 100,
      path,
      note: 'Your software installer is opening. Follow it through, then open Snapleaf again.'
    });
  }

  private setProgress(change: Partial<UpdateProgress>): void {
    this.progressState = {
      ...this.progressState,
      ...change,
      error: change.error,
      note: change.note
    };
    this.deps.broadcast(IPC.updateProgress, this.progressState);
  }

  private failProgress(message: string): UpdateProgress {
    this.setProgress({
      state: 'error',
      received: 0,
      total: 0,
      percent: 0,
      error: message,
      note: undefined
    });
    return this.progress();
  }

  /**
   * True when the URL is HTTPS and either GitHub's release infrastructure or
   * the same origin as the manifest. A tampered check cannot talk the app into
   * downloading an arbitrary executable.
   */
  private isAllowedUrl(value: string): boolean {
    try {
      const url = new URL(value);
      const localDevHttp =
        !app.isPackaged && url.protocol === 'http:' && isLocalTestHost(url);
      if (url.protocol !== 'https:' && !localDevHttp) return false;
      if (url.username || url.password) return false;
      if (!url.hostname) return false;

      const host = url.hostname.toLowerCase();
      if (
        host === 'github.com' ||
        host === 'api.github.com' ||
        host.endsWith('.githubusercontent.com') ||
        host === 'rajatmalik.dev' ||
        host.endsWith('.rajatmalik.dev')
      ) {
        return true;
      }

      const feed = this.lastFeedUrl ?? this.deps.settings.get().updates.feedUrl;
      try {
        if (!isAllowedFeedUrl(feed)) return false;
        const feedUrl = new URL(feed);
        return feedUrl.origin === url.origin;
      } catch {
        return false;
      }
    } catch {
      return false;
    }
  }
}

function isLocalTestHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
}

function isAllowedFeedUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return Boolean(url.hostname);
    if (url.protocol !== 'http:') return false;
    // Plain HTTP manifest feeds are a development/test convenience for a local
    // loopback server only; packaged builds and remote feeds require HTTPS.
    return !app.isPackaged && isLocalTestHost(url);
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// File helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Identifies this app and platform to GitHub and custom update feeds. */
function updateUserAgent(): string {
  const platform =
    process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  return `Snapleaf/${APP_VERSION} (${platform})`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSharingViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as NodeJS.ErrnoException & { errno?: number };
  return (
    candidate.code === 'EBUSY' ||
    candidate.code === 'EPERM' ||
    candidate.code === 'EACCES' ||
    candidate.errno === 32 ||
    candidate.errno === 33
  );
}

/** Opens a download target, waiting briefly for Windows antivirus/file locks. */
async function openDownloadFile(target: string): Promise<FileHandle> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= 5; attempt += 1) {
    try {
      // 'wx' refuses to follow a pre-existing symlink/file in the shared temp
      // folder, preventing a local file-overwrite race.
      return await open(target, 'wx');
    } catch (error) {
      lastError = error;
      if (attempt < 5 && isSharingViolation(error)) {
        log.warn('Update file is busy; retrying', { target, attempt: attempt + 1 });
        await delay(120 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/** Strips path separators and characters Windows cannot store in a name. */
function sanitizeFileName(value: string): string {
  const name = basename(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 140);

  return name || `Snapleaf-update-${Date.now()}.bin`;
}

/** `dir/name` if free, otherwise `dir/name (2).ext`. */
function uniquePath(dir: string, name: string): string {
  const first = join(dir, name);
  if (!existsSync(first)) return first;

  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let index = 2; index < 100; index += 1) {
    const candidate = join(dir, `${stem} (${index})${extension}`);
    if (!existsSync(candidate)) return candidate;
  }
  return join(dir, `${stem}-${Date.now()}${extension}`);
}

/** True when `path` resolves inside `dir` (canonicalised when it exists). */
function isInside(dir: string, path: string): boolean {
  const canonical = (value: string): string => {
    try {
      return realpathSync(value);
    } catch {
      return resolve(value);
    }
  };
  const root = canonical(dir);
  const target = canonical(path);
  return target === root || target.startsWith(`${root}${sep}`);
}

/** Lower-case SHA-256 of a buffer. */
function sha256Buffer(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Lower-case SHA-256 of a file. */
async function sha256Of(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/** Starts a process without tying it to this app's lifetime. */
async function spawnDetached(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolveSpawn, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolveSpawn();
    });
  });
}
