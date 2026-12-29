#!/usr/bin/env node
// Builds a SHA-256 update manifest from release artifacts in dist/.
// Usage: node scripts/make-manifest.mjs --version 7.3.0 --dir dist
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const args = process.argv.slice(2);

function option(name, fallback = '') {
  const eq = args.find((item) => item.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function flag(name) {
  return args.includes(name);
}

const version = option('--version', pkg.version);
const dir = resolve(option('--dir', 'dist'));
const out = resolve(option('--out', join(dir, 'latest.json')));
const tag = `v${version}`;
const releaseUrl = option(
  '--release-url',
  `https://github.com/malikrajat/snapleaf/releases/tag/${tag}`
);
const baseUrl = option(
  '--base-url',
  `https://github.com/malikrajat/snapleaf/releases/download/${tag}`
).replace(/\/+$/, '');

let notes = option('--notes', '');
if (!notes) {
  const notesFile = option('--notes-file', 'CHANGELOG.md');
  if (existsSync(notesFile)) {
    const changelog = readFileSync(notesFile, 'utf8');
    const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`## \\[${escaped}\\][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[|$)`).exec(
      changelog
    );
    if (match) notes = match[1].trim();
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function inferPlatform(name) {
  if (/\.(exe|msi)$/i.test(name) || /win(?:dows|32|64)/i.test(name)) return 'windows';
  if (/\.(dmg|pkg)$/i.test(name) || /mac(?:os|intosh)?|darwin|osx|universal/i.test(name)) {
    return 'macos';
  }
  if (/\.(deb|rpm|appimage)$/i.test(name) || /linux|ubuntu|debian|fedora|appimage/i.test(name)) {
    return 'linux';
  }
  return 'unknown';
}

function inferKind(name, platform) {
  if (/portable/i.test(name)) return 'portable';
  const installer = {
    windows: /(?:setup\.exe|\.msi)$/i,
    macos: /\.(?:dmg|pkg)$/i,
    linux: /\.(?:appimage|deb|rpm)$/i,
    unknown: /\.(?:exe|msi|dmg|pkg|appimage|deb|rpm)$/i
  }[platform];
  if (installer.test(name)) return 'installer';
  if (/\.(?:zip|7z|tar\.gz)$/i.test(name)) return 'portable';
  return 'other';
}

const artifactExtensions = ['.exe', '.msi', '.dmg', '.pkg', '.appimage', '.deb', '.rpm', '.zip', '.7z', '.gz'];
const files = existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort()
  : [];

const assets = [];
const deltas = [];
for (const name of files) {
  if (name === 'latest.json' || /\.(?:blockmap|ya?ml|pdb|sdelta)$/i.test(name)) continue;
  if (!artifactExtensions.some((extension) => name.toLowerCase().endsWith(extension))) continue;
  const path = join(dir, name);
  const info = statSync(path);
  if (!info.isFile() || info.size === 0) continue;
  const digest = sha256(path);
  if (/\.sdelta$/i.test(name)) continue;
  const platform = inferPlatform(name);
  const kind = inferKind(name, platform);
  if (kind === 'other' && platform === 'unknown') continue;
  assets.push({
    name,
    url: `${baseUrl}/${encodeURIComponent(name)}`,
    size: info.size,
    sha256: digest,
    platform,
    kind
  });
}

for (const name of files) {
  if (!/\.sdelta$/i.test(name)) continue;
  const match = /Snapleaf-([0-9][0-9A-Za-z.-]*)-to-([0-9][0-9A-Za-z.-]*)\.sdelta$/i.exec(name);
  if (!match) continue;
  const path = join(dir, name);
  const info = statSync(path);
  deltas.push({
    fromVersion: match[1],
    url: `${baseUrl}/${encodeURIComponent(name)}`,
    sha256: sha256(path),
    size: info.size,
    algorithm: 'block-delta-v1'
  });
}

if (!assets.length) {
  console.error(`No release artifacts found in ${dir}`);
  process.exit(1);
}
for (const asset of assets) {
  if (!/^https:\/\//i.test(asset.url) && !flag('--allow-http')) {
    console.error(`Refusing to write a non-HTTPS asset URL for ${asset.name}`);
    process.exit(1);
  }
  if (!/^[0-9a-f]{64}$/.test(asset.sha256)) {
    console.error(`Missing SHA-256 for ${asset.name}`);
    process.exit(1);
  }
}

const manifest = {
  version,
  releaseUrl,
  downloadUrl: releaseUrl,
  notes,
  publishedAt: new Date().toISOString(),
  assets,
  ...(deltas.length ? { deltas } : {})
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Manifest written: ${out}`);
console.log(`Assets: ${assets.length}, deltas: ${deltas.length}`);
for (const asset of assets) {
  console.log(`  ${asset.platform}/${asset.kind} ${asset.name} (${asset.size} bytes)`);
}
void basename;
void extname;
