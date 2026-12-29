# Release procedure

This project stays local-first; releases are built and signed in CI or on a matching
platform, and the update feed is plain HTTPS JSON with SHA-256 digests.

## Required secrets (for signed builds)

Configure these repository secrets for `.github/workflows/release.yml`:

| Secret | Use |
| --- | --- |
| `WINDOWS_CSC_LINK`, `WINDOWS_CSC_KEY_PASSWORD` | Windows Authenticode certificate (base64 PFX or file URL, and password) |
| `MACOS_CSC_LINK`, `MACOS_CSC_KEY_PASSWORD` | macOS Developer ID signing certificate |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Apple notarization credentials (electron-builder automatically notarizes when present) |

Without these secrets, local `dist:*` builds still work but remain unsigned and
macOS builds are not notarized. SmartScreen reputation is earned by publishing
signed installers consistently over time.

## Preflight

```powershell
npm run release:check        # npm audit --audit-level=high (all deps), typecheck, unit tests, build
npm run security:fuzz        # deterministic parser/IPC-input fuzzing
npm run security:scan        # native binary inventory + runtime audit (analysis/native-scan.json)
```

The release workflow runs tag validation (the tag/input must match `package.json`
version), `release:check`, `security:fuzz` and `security:scan` in its preflight job.
Workflow permissions are read-only (`contents: read`); publish artifacts and
`latest.json` from the workflow artifacts to the HTTPS release host as a separate
operator step. Branch/tag protection and signing secrets remain external setup.

`security:scan` lists versions and SHA-256 hashes for native runtime modules
(`node-screenshots`, `uiohook-napi` and platform packages). Update them deliberately
and rerun the test suite and packaged verification afterwards.

## Build and verify

Run on the matching OS:

```powershell
npm run dist:win             # NSIS setup in dist/
npm run dist:portable        # portable exe in dist/
npm run dist:mac             # universal DMG on macOS
npm run dist:linux:all       # AppImage + RPM + DEB on Linux
```

After building the unpacked app (or `npm run build:test` for the Playwright artifact),
verify the Electron fuse wire and bundled resources:

```powershell
npm run verify:packaged                    # production build: inspect fuse must be disabled
npm run verify:packaged -- --allow-inspect # test-only build: inspect fuse may be enabled
```

Expected production fuses: `RunAsNode` disabled, `EnableNodeOptionsEnvironmentVariable`
disabled, `EnableNodeCliInspectArguments` disabled, cookie encryption and embedded
ASAR integrity + `OnlyLoadAppFromAsar` enabled. The check also verifies `app.asar`,
`ocr-windows.ps1`, `capture-cursor.ps1`, `icon.png` and `CHANGELOG.md` in the
packaged resources folder.

## Update manifest and deltas

Build the SHA-256 manifest from the artifacts collected into `dist/`:

```powershell
npm run release:manifest -- --version 7.3.0 --dir dist `
  --base-url https://github.com/malikrajat/snapleaf/releases/download/v7.3.0
```

The release workflow runs this after the Windows/macOS/Linux build jobs and uploads
`latest.json` as a workflow artifact (the tag is passed through an environment variable
and validated against `package.json` in preflight). Every installer asset includes a
`sha256`; the app refuses to execute an installer without a matching digest.

Optional block-delta patches (`block-delta-v1`) can be generated from a previous
installer and included in `deltas`:

```powershell
npm run update:delta -- Snapleaf-7.1.0-Setup.exe Snapleaf-7.3.0-Setup.exe `
  dist/Snapleaf-7.1.0-to-7.3.0.sdelta
npm run release:manifest -- --version 7.3.0 --dir dist `
  --base-url https://github.com/malikrajat/snapleaf/releases/download/v7.3.0
```

Publish the artifacts, optional `.sdelta` files and `latest.json` at an HTTPS URL
(the default feed is GitHub's latest-release endpoint). Include per-platform assets
and keep the feed URL allowlisted by the app (`github.com`, `rajatmalik.dev`, or the
manifest's own HTTPS origin).

## Security checklist

- [ ] `npm run release:check` passed on the release commit.
- [ ] `npm run verify:packaged` passed on the shipped production artifact (no `--allow-inspect`).
- [ ] `npm run security:scan` shows no production audit vulnerabilities; review native package updates.
- [ ] Installer/portable/DMG/Linux artifacts have SHA-256 digests in `latest.json`.
- [ ] Signing and macOS notarization succeeded in the release workflow logs.
- [ ] Independent penetration test/fuzzing review if required by company policy.
