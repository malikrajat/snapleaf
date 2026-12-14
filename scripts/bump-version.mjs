#!/usr/bin/env node
/**
 * Moves Snapleaf's version from one number to the next in every file that
 * spells the *current* release out.
 *
 * The version is owned by package.json, but several build systems and docs
 * carry their own copy: package-lock.json, tauri.conf.json, Cargo.toml,
 * Cargo.lock, README.md, the update-feed example and the test report. Nothing
 * reads the others, so they only agree when something makes them agree.
 *
 * Historical versions are deliberately untouched: CHANGELOG.md records the
 * past, and the README's final Electron version is an upgrade fact. The
 * changelog entry for a new version is written by hand.
 *
 * Usage:
 *
 *   node scripts/bump-version.mjs 6.1.0   # set every current-version file
 *   node scripts/bump-version.mjs --check # fail unless they all agree
 *
 * `npm run version:bump -- 6.1.0` and `npm run version:check` are the same
 * two commands.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^\d+\.\d+\.\d+$/;

const targets = [
  {
    file: 'package.json',
    read: (source) => [JSON.parse(source).version],
    write: (source, from, to) =>
      source.replace(`"version": "${from}"`, `"version": "${to}"`)
  },
  {
    file: 'package-lock.json',
    // The root entry and packages[""] are npm's copies. Match the indentation
    // so a dependency whose version happens to match cannot be changed.
    read: (source) => {
      const lock = JSON.parse(source);
      return [lock.version, lock.packages[''].version];
    },
    write: (source, from, to) =>
      source
        .replace(`\n  "version": "${from}",`, `\n  "version": "${to}",`)
        .replace(`\n      "version": "${from}",`, `\n      "version": "${to}",`)
  },
  {
    file: 'src-tauri/Cargo.toml',
    read: (source) => [source.match(/^version = "([^"]+)"/m)[1]],
    write: (source, from, to) =>
      source.replace(`version = "${from}"`, `version = "${to}"`)
  },
  {
    file: 'src-tauri/Cargo.lock',
    // Only the snapleaf crate's block. The line ending is preserved because a
    // Windows checkout may hand this script CRLF.
    read: (source) => [
      source.match(/name = "snapleaf"\r?\nversion = "([^"]+)"/)[1]
    ],
    write: (source, from, to) =>
      source.replace(
        /(name = "snapleaf"\r?\nversion = ")([^"]+)(")/,
        (_match, head, _version, tail) => `${head}${to}${tail}`
      )
  },
  {
    file: 'src-tauri/tauri.conf.json',
    read: (source) => [JSON.parse(source).version],
    write: (source, from, to) =>
      source.replace(`"version": "${from}"`, `"version": "${to}"`)
  },
  {
    file: 'README.md',
    // Two current-release spots. The final Electron 5.0.0 mention is history
    // and is not matched.
    read: (source) => [
      source.match(/\*\*Current release: (\d+\.\d+\.\d+)\*\*/)?.[1],
      source.match(/This release is (\d+\.\d+\.\d+)/)?.[1]
    ].filter(Boolean),
    write: (source, from, to) => source.replaceAll(from, to)
  },
  {
    file: 'docs/UPDATE-FEED.md',
    read: (source) => [
      ...source.matchAll(/"version": "(\d+\.\d+\.\d+)"/g),
      ...source.matchAll(/Snapleaf_(\d+\.\d+\.\d+)_/g)
    ].map((match) => match[1]),
    write: (source, from, to) => source.replaceAll(from, to)
  },
  {
    file: 'docs/TEST-REPORT.md',
    read: (source) => [
      source.match(/App version: (\d+\.\d+\.\d+)/)?.[1],
      source.match(/Snapleaf_(\d+\.\d+\.\d+)_x64-setup\.exe/)?.[1],
      source.match(/the (\d+\.\d+\.\d+) release exe/)?.[1]
    ].filter(Boolean),
    write: (source, from, to) => source.replaceAll(from, to)
  },
  {
    file: 'docs/CODE-SIGNING.md',
    read: (source) => [
      ...source.matchAll(/Snapleaf_(\d+\.\d+\.\d+)[_.]/g),
      ...source.matchAll(/The (\d+\.\d+\.\d+) setup is unsigned/g)
    ].map((match) => match[1]),
    write: (source, from, to) => source.replaceAll(from, to)
  }
];

function load() {
  return targets.map((target) => ({
    target,
    path: join(ROOT, target.file),
    source: readFileSync(join(ROOT, target.file), 'utf8')
  }));
}

function agreedVersion(files) {
  const claims = files.map(({ target, source }) => ({
    file: target.file,
    versions: [...new Set(target.read(source))]
  }));
  const found = new Set(claims.flatMap((claim) => claim.versions));

  if (found.size === 1 && claims.every((claim) => claim.versions.length === 1)) {
    return claims[0].versions[0];
  }

  console.error('The version is not the same everywhere:\n');
  for (const { file, versions } of claims) {
    console.error(`  ${file.padEnd(46)} ${versions.join(', ') || '(none found)'}`);
  }
  console.error('\nSettle on one number by hand, then run this again.');
  return null;
}

function check() {
  const files = load();
  const version = agreedVersion(files);
  if (version === null) return 1;
  console.log(`Every versioned file agrees: ${version} (${files.length} files checked).`);
  return 0;
}

function bump(next) {
  if (!SEMVER.test(next)) {
    console.error(`"${next}" is not a version of the form major.minor.patch.`);
    return 1;
  }

  const files = load();
  const current = agreedVersion(files);
  if (current === null) return 1;

  if (current === next) {
    console.log(`Already at ${next} - nothing to do.`);
    return 0;
  }

  for (const { target, path, source } of files) {
    const updated = target.write(source, current, next);
    if (updated === source) {
      console.error(`  ! ${target.file} (no ${current} found to replace)`);
      return 1;
    }
    writeFileSync(path, updated);
    console.log(`  + ${target.file}`);
  }

  console.log(`\n${current} -> ${next}. Add the changelog entry and push the tag.`);
  return 0;
}

const argument = process.argv[2];

if (argument === '--help' || argument === '-h') {
  console.log('Usage: node scripts/bump-version.mjs <major.minor.patch> | --check');
  process.exit(0);
}

process.exit(!argument || argument === '--check' ? check() : bump(argument));
