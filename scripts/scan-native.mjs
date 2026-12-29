#!/usr/bin/env node
// Scans native runtime binaries and runs the production dependency audit.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve('.');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const deps = Object.keys(pkg.dependencies ?? {});
const nativeExtensions = new Set(['.node', '.dll', '.so', '.dylib', '.exe']);
const files = [];
const seenPaths = new Set();

function walk(directory) {
  let entries = [];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (![...nativeExtensions].some((extension) => lower.endsWith(extension))) continue;
    const relativePath = relative(root, full).replaceAll('\\', '/');
    if (seenPaths.has(relativePath)) continue;
    seenPaths.add(relativePath);
    const data = readFileSync(full);
    files.push({
      path: relativePath,
      bytes: data.byteLength,
      sha256: createHash('sha256').update(data).digest('hex')
    });
  }
}

async function latestVersion(name) {
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      headers: { Accept: 'application/json', 'User-Agent': `Snapleaf-scan/${pkg.version}` },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return typeof payload.version === 'string' ? payload.version : null;
  } catch {
    return null;
  }
}

const packages = [];
for (const name of deps) {
  const folder = join(root, 'node_modules', ...name.split('/'));
  let version = null;
  if (existsSync(join(folder, 'package.json'))) {
    try {
      version = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version ?? null;
    } catch {
      version = null;
    }
  }
  const before = files.length;
  if (existsSync(folder)) walk(folder);
  // Native modules often publish platform packages as sibling directories
  // (for example node-screenshots-win32-x64-msvc).
  try {
    for (const entry of readdirSync(join(root, 'node_modules'), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === name || entry.name.startsWith(`${name}-`)) {
        walk(join(root, 'node_modules', entry.name));
      }
    }
  } catch {
    // node_modules may be absent in unusual checkouts.
  }
  const latest = await latestVersion(name);
  packages.push({
    name,
    version,
    latest,
    outdated: Boolean(version && latest && version !== latest),
    nativeFiles: files.length - before
  });
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const auditRun = spawnSync(npm, ['audit', '--omit=dev', '--json'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 60_000
});
let audit = { vulnerabilities: null, error: null };
try {
  const parsed = JSON.parse(auditRun.stdout || '{}');
  audit = {
    vulnerabilities: parsed.metadata?.vulnerabilities ?? null,
    error: parsed.error ?? null
  };
} catch {
  audit = { vulnerabilities: null, error: auditRun.stderr?.trim() || 'npm audit did not return JSON' };
}

const report = {
  generatedAt: new Date().toISOString(),
  packages,
  nativeFiles: files,
  audit
};
const outDir = join(root, 'analysis');
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, 'native-scan.json');
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(`Native runtime files: ${files.length}`);
for (const entry of packages) {
  console.log(
    `  ${entry.name}@${entry.version ?? '?'} (latest ${entry.latest ?? 'unknown'}) — ${entry.nativeFiles} native file(s)${entry.outdated ? ' [update available]' : ''}`
  );
}
const severe =
  (audit.vulnerabilities?.high ?? 0) +
  (audit.vulnerabilities?.critical ?? 0) +
  (audit.vulnerabilities?.moderate ?? 0) +
  (audit.vulnerabilities?.low ?? 0);
console.log(`Production audit vulnerabilities: ${severe}`);
console.log(`Report: ${outPath}`);
if (audit.error || severe > 0) process.exit(1);
