import type {
  UpdateAsset,
  UpdateAssetKind,
  UpdateDelta,
  UpdateInfo,
  UpdatePlatform
} from './types';

/**
 * The default feed is GitHub's "latest release" endpoint. The installers are
 * published there, so the advertised version and the downloadable files cannot
 * drift apart. A hand-written manifest or a GitHub releases list works too; the
 * parser accepts all three shapes.
 */
export const DEFAULT_UPDATE_FEED =
  'https://api.github.com/repos/malikrajat/snapleaf/releases/latest';

/**
 * The manifest URL shipped by earlier builds. Nothing was ever published at
 * this path, so it answered 404; saved settings that still contain it are moved
 * to the current default. A deliberately custom URL is left untouched.
 */
const RETIRED_UPDATE_FEEDS: readonly string[] = [
  'https://rajatmalik.dev/snapleaf/latest.json'
];

/** Maps a retired default feed to its replacement, keeping custom feeds. */
export function migrateUpdateFeed(value: string): string {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const path = url.pathname.replace(/\/+$/, '').toLowerCase();
    const retired = RETIRED_UPDATE_FEEDS.some((feed) => {
      const known = new URL(feed);
      return url.hostname.toLowerCase() === known.hostname && path === known.pathname;
    });
    if (retired) return DEFAULT_UPDATE_FEED;
  } catch {
    // Not a URL; the settings validator decides what to do with it.
  }
  return trimmed;
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function text(value: unknown, max = 4000): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function webUrl(value: unknown): string | null {
  const candidate = text(value, 2048);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function byteSize(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

// ─────────────────────────────────────────────────────────────────────────────
// Versions
// ─────────────────────────────────────────────────────────────────────────────

/** A version split into the parts that decide which one is newer. */
export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** Text after the first `-` (`beta.1`), or null for a release build. */
  prerelease: string | null;
  /** The version as it was given, trimmed. */
  raw: string;
}

/** `v` prefix optional, one to three numbers, optional pre-release and build. */
const VERSION_PATTERN =
  /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Splits `1.2.3-beta.1` into its parts, or returns null when it is not a version. */
export function parseVersion(value: string | null | undefined): ParsedVersion | null {
  if (!value) return null;
  const raw = value.trim();
  const match = VERSION_PATTERN.exec(raw);
  if (!match) return null;

  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease: match[4] ?? null,
    raw
  };
}

/** The version without its `v` prefix, or null when it is not a version. */
export function normalizeVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = parseVersion(value);
  return parsed ? parsed.raw.replace(/^v/i, '') : null;
}

/**
 * Orders two versions the way a user reads them: negative when `a` is older,
 * positive when `a` is newer, `0` when they are the same.
 *
 * A release outranks its own pre-releases, so `1.2.3` is newer than
 * `1.2.3-beta.1`. `null` means at least one side is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;

  for (const part of ['major', 'minor', 'patch'] as const) {
    if (left[part] !== right[part]) return left[part] < right[part] ? -1 : 1;
  }

  return comparePrerelease(left.prerelease, right.prerelease);
}

/** True when `candidate` is a version that is newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return (compareVersions(candidate, current) ?? 0) > 0;
}

function comparePrerelease(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  const left = a.split('.');
  const right = b.split('.');
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const one = left[index];
    const other = right[index];
    if (one === undefined) return -1;
    if (other === undefined) return 1;
    if (one === other) continue;

    const oneNumber = Number(one);
    const otherNumber = Number(other);
    const bothNumeric = !Number.isNaN(oneNumber) && !Number.isNaN(otherNumber);
    if (bothNumeric && oneNumber !== otherNumber) return oneNumber < otherNumber ? -1 : 1;
    if (bothNumeric) continue;

    return one < other ? -1 : 1;
  }

  return 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Release assets
// ─────────────────────────────────────────────────────────────────────────────

const PLATFORM_LABELS: Record<Exclude<UpdatePlatform, 'unknown'>, readonly RegExp[]> = {
  windows: [/\.(exe|msi)$/i, /win(?:dows|32|64)/i],
  macos: [/\.(dmg|pkg)$/i, /mac(?:os|intosh)?|darwin|osx|universal/i],
  linux: [/\.(deb|rpm|appimage)$/i, /linux|ubuntu|debian|fedora|appimage/i]
};

const INSTALLER_EXTENSIONS: Record<Exclude<UpdatePlatform, 'unknown'>, readonly RegExp[]> = {
  windows: [/setup\.exe$/i, /\.msi$/i, /installer\.exe$/i],
  macos: [/\.dmg$/i, /\.pkg$/i],
  linux: [/\.deb$/i, /\.rpm$/i, /\.appimage$/i]
};

const PORTABLE_EXTENSIONS: Record<Exclude<UpdatePlatform, 'unknown'>, readonly RegExp[]> = {
  windows: [/\.zip$/i, /\.7z$/i, /\.exe$/i],
  macos: [/\.zip$/i, /\.tar\.gz$/i, /-portable/i],
  linux: [/\.appimage$/i, /\.tar\.gz$/i, /\.zip$/i]
};

/** Maps Node's platform names and manifest spellings to the app's vocabulary. */
export function normalizePlatform(value: unknown): UpdatePlatform {
  if (typeof value !== 'string') return 'unknown';
  switch (value.trim().toLowerCase()) {
    case 'win':
    case 'win32':
    case 'win64':
    case 'windows':
      return 'windows';
    case 'mac':
    case 'macos':
    case 'mac os':
    case 'darwin':
    case 'osx':
      return 'macos';
    case 'linux':
    case 'unix':
      return 'linux';
    default:
      return 'unknown';
  }
}

/** Which platform a file name says it is for, or `unknown`. */
export function inferAssetPlatform(name: string): UpdatePlatform {
  if (PLATFORM_LABELS.windows.some((label) => label.test(name))) return 'windows';
  if (PLATFORM_LABELS.linux.some((label) => label.test(name))) return 'linux';
  if (PLATFORM_LABELS.macos.some((label) => label.test(name))) return 'macos';
  return 'unknown';
}

/** How a file name can be used on `platform`, or `other`. */
export function inferAssetKind(name: string, platform: UpdatePlatform): UpdateAssetKind {
  const target = platform === 'unknown' ? inferAssetPlatform(name) : platform;

  if (target === 'unknown') {
    if (/\.(exe|msi|dmg|pkg|deb|rpm|appimage)$/i.test(name)) return 'installer';
    if (/\.(zip|7z|tar\.gz)$/i.test(name)) return 'portable';
    return 'other';
  }

  if (INSTALLER_EXTENSIONS[target].some((pattern) => pattern.test(name))) return 'installer';
  if (PORTABLE_EXTENSIONS[target].some((pattern) => pattern.test(name))) return 'portable';
  return 'other';
}

function normalizeAssetKind(value: unknown): UpdateAssetKind | null {
  return value === 'installer' || value === 'portable' || value === 'other' ? value : null;
}

function normalizeSha(value: unknown): string | null {
  const candidate = text(value, 128)?.replace(/^sha256[:=]/i, '').trim().toLowerCase();
  return candidate && /^[0-9a-f]{64}$/.test(candidate) ? candidate : null;
}

function fileNameFromUrl(value: string): string | null {
  try {
    const path = new URL(value).pathname;
    const name = decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '');
    return name || null;
  } catch {
    return null;
  }
}

function assetOf(
  raw: UnknownRecord,
  index: number,
  fallbackName?: string
): UpdateAsset | null {
  const url = webUrl(
    raw.url ?? raw.downloadUrl ?? raw.download_url ?? raw.browser_download_url
  );
  if (!url) return null;

  const name = text(raw.name, 240) ?? fileNameFromUrl(url) ?? fallbackName ?? `Snapleaf-${index}`;
  const platform =
    normalizePlatform(raw.platform ?? raw.os ?? raw.target) !== 'unknown'
      ? normalizePlatform(raw.platform ?? raw.os ?? raw.target)
      : inferAssetPlatform(name);
  const kind =
    normalizeAssetKind(raw.kind ?? raw.type) ?? inferAssetKind(name, platform);

  return {
    name,
    url,
    size: byteSize(raw.size ?? raw.bytes),
    sha256: normalizeSha(raw.sha256 ?? raw.sha256sum ?? raw.digest ?? raw.checksum),
    platform,
    kind
  };
}

function assetsOf(value: unknown): UpdateAsset[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    const raw = record(entry);
    if (!raw) return [];
    const asset = assetOf(raw, index);
    return asset ? [asset] : [];
  });
}

function deltasOf(value: unknown): UpdateDelta[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const raw = record(entry);
    if (!raw) return [];
    const url = webUrl(raw.url ?? raw.downloadUrl ?? raw.download_url);
    const fromVersion =
      normalizeVersion(raw.fromVersion ?? raw.from ?? raw.version) ?? null;
    if (!url || !fromVersion) return [];
    const algorithm = raw.algorithm === undefined || raw.algorithm === 'block-delta-v1'
      ? 'block-delta-v1'
      : null;
    if (!algorithm) return [];
    return [
      {
        fromVersion,
        url,
        sha256: normalizeSha(raw.sha256 ?? raw.sha256sum ?? raw.digest ?? raw.checksum),
        size: byteSize(raw.size ?? raw.bytes),
        algorithm
      }
    ];
  });
}

function assetFits(asset: UpdateAsset, platform: Exclude<UpdatePlatform, 'unknown'>): boolean {
  if (asset.platform !== 'unknown' && asset.platform !== platform) return false;

  const inferred = inferAssetKind(asset.name, platform);
  if (inferred !== 'other') return true;

  // An explicit kind from a hand-written manifest is trusted only when the
  // asset is explicitly for this platform. An unlabelled file is judged by its
  // name, because handing Windows a `.zip` is not an update.
  return asset.platform === platform && asset.kind !== 'other';
}

function bestOf(
  assets: readonly UpdateAsset[],
  platform: Exclude<UpdatePlatform, 'unknown'>,
  want: 'installer' | 'portable',
  arch?: string
): UpdateAsset | null {
  const patterns =
    want === 'installer' ? INSTALLER_EXTENSIONS[platform] : PORTABLE_EXTENSIONS[platform];
  const labels = PLATFORM_LABELS[platform];

  let best: UpdateAsset | null = null;
  let bestScore = -1;

  for (const asset of assets) {
    if (!assetFits(asset, platform)) continue;

    const inferred = inferAssetKind(asset.name, platform);
    // The file name decides what can be run. An explicit `kind` is trusted only
    // when the name says nothing, so a manifest cannot call a `.zip` an
    // installer and have Windows answer with `os error 193`.
    const usable =
      inferred === want ||
      (inferred === 'other' && asset.kind === want && asset.platform === platform);
    if (!usable) continue;

    const index = patterns.findIndex((pattern) => pattern.test(asset.name));
    const named = labels.some((label) => label.test(asset.name));
    const score =
      (patterns.length - Math.max(index, 0)) * 100 +
      (named ? 10 : 0) +
      archScore(asset.name, arch);

    if (score > bestScore) {
      best = asset;
      bestScore = score;
    }
  }

  return best;
}

/** A tie-break when a release publishes more than one build of a kind. */
function archScore(name: string, arch?: string): number {
  // A macOS universal build is the best answer for either architecture.
  if (/universal/i.test(name)) return 4;

  const arm = /aarch64|arm64|armv7/i.test(name);
  const x64 = /x64|amd64|x86_64/i.test(name);
  const x86 = /x86|i686|i386|win32/i.test(name);

  if (!arch) {
    if (arm) return 0;
    if (x64) return 3;
    if (x86) return 1;
    return 2;
  }

  if (arch === 'arm64') return arm ? 3 : x64 || x86 ? 0 : 1;
  if (arch === 'ia32') return x86 ? 3 : arm || x64 ? 0 : 1;
  return x64 ? 3 : arm || x86 ? 0 : 1;
}

/**
 * The file an in-app update should fetch for `platform`, or null when the
 * release carries nothing the app can run as a setup. A portable archive is
 * deliberately not an installer: Windows answers it with `os error 193`.
 */
export function selectInstallAsset(
  assets: readonly UpdateAsset[],
  platform: UpdatePlatform,
  arch?: string
): UpdateAsset | null {
  if (platform === 'unknown' || assets.length === 0) return null;
  return bestOf(assets, platform, 'installer', arch);
}

/**
 * The best file for `platform`, installer first and portable second. This is
 * what a Download button uses when the app cannot install the release itself.
 */
export function selectDownloadAsset(
  assets: readonly UpdateAsset[],
  platform: UpdatePlatform,
  arch?: string
): UpdateAsset | null {
  if (platform === 'unknown' || assets.length === 0) return null;
  return (
    bestOf(assets, platform, 'installer', arch) ??
    bestOf(assets, platform, 'portable', arch)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Manifest parsing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Accepts:
 * - Snapleaf's own manifest: `{ version, downloadUrl, releaseUrl, notes, assets }`
 * - a GitHub `releases/latest` payload: `{ tag_name, html_url, body, assets }`
 * - a GitHub releases list: `[ { ... }, { ... } ]`
 *
 * The parser reduces all three to the fields the app shows. It never throws:
 * a malformed payload is null, and the caller says so.
 */
export function parseUpdateManifest(input: unknown, currentVersion: string): UpdateInfo | null {
  if (Array.isArray(input)) {
    const releases = input
      .map((entry) => parseRelease(entry, currentVersion))
      .filter((release): release is UpdateInfo => release !== null);
    return newestRelease(releases);
  }
  return parseRelease(input, currentVersion);
}

function parseRelease(input: unknown, currentVersion: string): UpdateInfo | null {
  const raw = record(input);
  if (!raw || raw.draft === true) return null;

  const version =
    normalizeVersion(raw.version) ??
    normalizeVersion(raw.tag_name) ??
    normalizeVersion(raw.tag) ??
    normalizeVersion(raw.name);
  if (!version) return null;

  const assets = assetsOf(raw.assets ?? raw.files);
  const releaseUrl =
    webUrl(raw.releaseUrl) ??
    webUrl(raw.html_url) ??
    webUrl(raw.url) ??
    webUrl(raw.downloadUrl) ??
    webUrl(raw.download_url) ??
    assets[0]?.url;
  if (!releaseUrl) return null;

  const primaryDownload =
    webUrl(raw.downloadUrl) ?? webUrl(raw.download_url) ?? assets[0]?.url ?? releaseUrl;

  if (assets.length === 0) {
    const name = fileNameFromUrl(primaryDownload) ?? `Snapleaf-${version}`;
    const platform = inferAssetPlatform(name);
    assets.push({
      name,
      url: primaryDownload,
      size: byteSize(raw.size),
      sha256: normalizeSha(raw.sha256 ?? raw.sha256sum ?? raw.digest ?? raw.checksum),
      platform,
      kind: inferAssetKind(name, platform)
    });
  }

  return {
    version,
    currentVersion,
    title: text(raw.title ?? raw.name, 200) ?? text(raw.tag_name, 120) ?? `Snapleaf ${version}`,
    downloadUrl: primaryDownload,
    releaseUrl,
    notes: text(raw.notes ?? raw.releaseNotes ?? raw.body ?? raw.summary) ?? '',
    publishedAt:
      text(raw.publishedAt ?? raw.published_at ?? raw.date, 80) ?? null,
    prerelease: raw.prerelease === true,
    assets,
    deltas: deltasOf(raw.deltas)
  };
}

/** The highest version in a list, ignoring unreadable entries. */
function newestRelease(releases: readonly UpdateInfo[]): UpdateInfo | null {
  let newest: UpdateInfo | null = null;
  for (const release of releases) {
    if (!newest || (compareVersions(release.version, newest.version) ?? 0) > 0) {
      newest = release;
    }
  }
  return newest;
}
