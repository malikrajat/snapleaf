#!/usr/bin/env node
// Verifies packaged Electron fuses and bundled security resources.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fusesModule from '@electron/fuses';

const { getCurrentFuseWire, FuseV1Options } = fusesModule;
// @electron/fuses only exports the fuse wire API and option map; the wire
// state bytes are stable constants: 48 disable, 49 enable, 114 removed, 144 inherit.
const FuseState = { DISABLE: 48, ENABLE: 49, REMOVED: 114, INHERIT: 144 };

const args = process.argv.slice(2);
const allowInspect = args.includes('--allow-inspect');
const root = resolve('.');

function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : '';
}

function pickExecutable() {
  const explicit = option('--exe');
  if (explicit) return resolve(explicit);
  const candidates =
    process.platform === 'win32'
      ? ['dist/win-unpacked/Snapleaf.exe']
      : process.platform === 'darwin'
        ? [
            'dist/mac-universal/Snapleaf.app/Contents/MacOS/Snapleaf',
            'dist/mac-arm64/Snapleaf.app/Contents/MacOS/Snapleaf',
            'dist/mac/Snapleaf.app/Contents/MacOS/Snapleaf'
          ]
        : ['dist/linux-unpacked/snapleaf', 'dist/linux-unpacked/Snapleaf'];
  return candidates.map((candidate) => join(root, candidate)).find((candidate) => existsSync(candidate));
}

const exe = pickExecutable();
if (!exe) {
  console.error('No packaged executable found. Run `npm run build:test` or a dist build first.');
  process.exit(1);
}

let wire;
try {
  wire = await getCurrentFuseWire(exe);
} catch (error) {
  console.error(`Could not read Electron fuses from ${exe}: ${String(error)}`);
  process.exit(1);
}

const expectations = [
  ['RunAsNode', FuseV1Options.RunAsNode, FuseState.DISABLE, false],
  ['EnableCookieEncryption', FuseV1Options.EnableCookieEncryption, FuseState.ENABLE, false],
  [
    'EnableNodeOptionsEnvironmentVariable',
    FuseV1Options.EnableNodeOptionsEnvironmentVariable,
    FuseState.DISABLE,
    false
  ],
  [
    'EnableNodeCliInspectArguments',
    FuseV1Options.EnableNodeCliInspectArguments,
    FuseState.DISABLE,
    allowInspect
  ],
  [
    'EnableEmbeddedAsarIntegrityValidation',
    FuseV1Options.EnableEmbeddedAsarIntegrityValidation,
    FuseState.ENABLE,
    false
  ],
  ['OnlyLoadAppFromAsar', FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE, false]
];

const errors = [];
const fuses = {};
for (const [name, index, expected, alternative] of expectations) {
  const actual = wire[index];
  fuses[name] = actual;
  // The inspect fuse may be ENABLE only for the dedicated test artifact; every
  // other fuse must match exactly. Keep the boolean grouping explicit so the
  // allow-inspect flag cannot accept an unknown fuse value.
  const ok = actual === expected || (alternative && actual === FuseState.ENABLE);
  if (!ok) {
    errors.push(
      `${name} is ${actual}; expected ${expected}${allowInspect && name === 'EnableNodeCliInspectArguments' ? ' (or ENABLE for test build)' : ''}`
    );
  }
}

const resourcesDir = exe.replaceAll('\\', '/').includes('.app/Contents/MacOS/')
  ? join(exe, '..', '..', 'Resources')
  : join(exe, '..', 'resources');
const resourceErrors = [];
if (!existsSync(resourcesDir)) {
  resourceErrors.push(`Missing resources folder: ${resourcesDir}`);
} else {
  for (const required of ['app.asar', 'ocr-windows.ps1', 'capture-cursor.ps1', 'icon.png', 'CHANGELOG.md']) {
    const path = join(resourcesDir, required);
    if (!existsSync(path) || statSync(path).size === 0) {
      resourceErrors.push(`Missing or empty packaged resource: ${required}`);
    }
  }
  const asar = join(resourcesDir, 'app.asar');
  if (existsSync(asar)) {
    const bytes = readFileSync(asar);
    if (bytes.byteLength < 1024) resourceErrors.push('app.asar is unexpectedly small');
  }
}

const report = {
  executable: exe,
  fuses,
  resources: resourcesDir,
  allowInspect,
  errors: [...errors, ...resourceErrors]
};
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) {
  for (const error of report.errors) console.error(`ERROR: ${error}`);
  process.exit(1);
}
