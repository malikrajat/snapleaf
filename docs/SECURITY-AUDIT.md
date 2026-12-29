# Security, privacy and memory audit (Snapleaf 8.0)

This document records the code-level security, privacy and memory-lifecycle review of the
Snapleaf 8.0 codebase, the changes made, and the checks to repeat before each company release.
It is an engineering audit, not a substitute for an independent penetration test or code-signing
ceremony.

## Runtime note (Rust vs Electron)

Snapleaf 7.0 is an **Electron 45 + React 19 + TypeScript** application. The earlier 6.x series was
a Tauri/Rust rewrite, but none of that Rust runtime is present in this repository. Its built-in
memory management is therefore:

- **V8** — collects JavaScript objects/heap;
- **Blink / Oilpan** — collects DOM, canvas, media and renderer allocations.

Snapleaf does not call `global.gc`, does not force V8 collections, and does not replace either
collector. The new software collector only releases Snapleaf-owned external resources and
recomputable caches, so the three layers cannot conflict.

## Memory leak and resource-lifecycle review

### Findings fixed

| Area | Issue found | Fix |
| --- | --- | --- |
| No app-level collector | Hidden overlay renderers, abandoned temp recordings/OCR folders/old installers, and transient renderer caches were only cleaned by ad-hoc timers or on graceful quit. | Added `SoftwareGarbageCollector` (`src/main/memory-manager.ts`), renderer cleanup registry (`src/renderer/src/lib/renderer-gc.ts`), pure stale-file sweeps (`src/main/stale-files.ts`), thresholds (`src/shared/memory.ts`), IPC (`memory:stats`/`collect`/`cleanup`) and a Settings → Advanced card. |
| Overlay session teardown | Finished-GIF byte cache and result refs were not cleared on unmount; GIF bytes could stay in memory for the life of the warm overlay. | Clear on unmount and via a GC hook that skips active exports; `pipelineRef` cleared after dispose. |
| Scroll capture | `ScrollCaptureSession.finish()`/`cancel()` kept multi-megabyte stitching canvases alive through the session reference; growth left old canvases to GC timing. | Added `releaseCanvases()` (zeroes dimensions and drops refs) on finish/cancel and releases the previous canvas after growth. |
| OCR temp folder | Crash during OCR left `snapleaf-ocr-*` directories forever. | Startup and periodic sweeps remove stale folders (age-gated, symlink-safe). |
| Recording temp files | Crash/quit could leave `.part` or finished temp videos under `recordings/`. | Startup/periodic sweeps remove abandoned `.part` files and finished files older than 24 h, always skipping paths protected by the live recording session. |
| Update temp files | Old installers accumulated in `%TEMP%\snapleaf-update`. | Seven-day sweep, skipping active/offered downloads (`UpdateService.protectedPaths()`). |
| Display-capture grants | `media-access.ts` kept webContents IDs forever after annotation windows closed. | Added `pruneDisplayCapture(validIds)` plus revocation on window close/destroy/dispose; GC prunes against live `webContents`. |
| Microphone probe grants | `RecordingService.mediaPermissionIds` grew for closed overlay/Settings windows. | Added `pruneMediaPermissions(validIds)` called by GC and cleared in `dispose()`. |
| Live-annotation mirror | `setDocument` capped item count but not serialized bytes from a compromised renderer. | Added an 8 MB serialized ceiling per display and finite display-ID validation. |
| Overlay release race | `releaseOverlays()` destroyed windows before clearing maps, which could trigger the overlay-failure handler during an intentional release. | Clears maps first, then destroys; returns the released count for stats. |
| Editor/overlay listeners | Reviewed all `useEffect` handlers, IPC subscriptions, pointer/keyboard/media listeners, RAF loops and timers. | Existing cleanup functions were verified; overlay unmount now also aborts GIF, clears caches/refs and cancels scroll/auto-scroll. |

### Behaviour guarantees

- Software cleanup never deletes active recording files, active update downloads, capture sessions
  or unsaved live-annotation drawings.
- Pressure cleanup coalesces overlapping calls and is rate-limited; the periodic timer is
  unref'd so it does not keep Node alive.
- Renderer cleanup hooks are synchronous, idempotent and only drop recomputable data.
- Disk bytes reclaimed, released overlays, renderer notifications, cache-clear state, timing and
  before/after RSS are reported in stats, logs and diagnostics.

## Security audit findings fixed

### Critical / high

| ID | Finding | Fix |
| --- | --- | --- |
| S1 | `updates.install()` could download and execute an installer with **no SHA-256 checksum** when the manifest omitted it. | Installer execution now refuses assets without a SHA-256 digest. Digest is verified after download and re-verified immediately before launch; download size is capped at 1 GB. |
| S2 | Update feed allowed plain HTTP in packaged builds; `SNAPLEAF_UPDATE_FEED` env override could redirect packaged updates. | Packaged builds require HTTPS feeds; HTTP is limited to a loopback test server in development. `SNAPLEAF_UPDATE_FEED` is ignored when packaged. `open()` validates URLs with the same allowlist. |
| S3 | IPC sender was not verified; any navigated local `file://` page or subframe with the preload could reach privileged APIs. | Added `isTrustedIpcSender` (top-level frame, exact app renderer file or dev origin) and per-route allowlists on sensitive IPC channels. Route checks use the renderer hash and are a confused-deputy guard, not a boundary against a compromised renderer; privileged APIs remain reachable only from trusted Snapleaf frames. |
| S4 | Navigation allowed any `file://` URL and any `DEV_URL` prefix; `ELECTRON_RENDERER_URL` was honored even in packaged builds. | Navigation/redirects are restricted to Snapleaf's own renderer document; `DEV_URL` is disabled when packaged; webview attachment is blocked. |
| S5 | `debug:capture-window` exposed arbitrary-path PNG writes from the renderer. | Removed the debug IPC handler, preload API, types and channel. Test file-capture env hooks (`SNAPLEAF_CAPTURE_PATH`, `SNAPLEAF_OPEN_IMAGE`, etc.) are disabled when packaged. |
| S6 | `app.openPath` / `app.showItemInFolder` accepted arbitrary paths, allowing a compromised renderer to open/execute local files. | `path-access.ts` restricts `openPath` to existing Snapleaf folders and `showItemInFolder` to app-owned folders, configured save/recording folders, or paths remembered from Snapleaf's own save operations. The non-existent-path `openPath` fallback was removed. |
| S7 | Renderers ran with `sandbox: false`. | All windows now use `sandbox: true` and `app.enableSandbox()`; webviews, worker/subframe node integration, insecure content and packaged devTools are disabled. |
| S8 | CSP allowed `'unsafe-inline'` scripts and broad `ws: http: https:` connections. | CSP meta tag is now `default-src 'none'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'` (inline style attributes remain for dynamic geometry), `img-src`/`media-src` limited to self/data/blob/`snapleaf:`, `connect-src 'self'`, and `object-src`/`base-uri`/`form-action` set to `'none'`. `frame-ancestors` is not supported in `<meta>` CSP; embedding is instead prevented by Electron window creation/navigation locks and the top-level-frame IPC check. |
| S9 | Updater download target opened with `'w'`, allowing a pre-created symlink/file in shared temp to be followed/overwritten; installer launch followed links. | Download uses exclusive `'wx'` create, checks containment, rejects symlinks, only cleans files it created, and validates installer extensions per platform. |
| S10 | Update prerequisite `app-builder-lib`/`cross-spawn`/`tar` dev-dependency advisories (`npm audit`). | Added pinned transitive overrides (see Dependency audit below) and verified the build. |

### Medium / hardening

| ID | Finding | Fix |
| --- | --- | --- |
| S11 | `shell.openExternal` accepted `http`/`mailto` strings without unified validation; window open/navigation callbacks opened unvalidated URLs. | Central `isSafeExternalUrl` (scheme, length, control characters) and `{ activate: false }` used everywhere external URLs are opened. |
| S12 | IPC payload limits were inconsistent; `parseDataUrl` accepted arbitrary MIME types and oversized base64. | Data URLs are restricted to PNG/JPEG, size-capped (64 MB decoded), base64-validated and checked against PNG/JPEG magic bytes. Overlay confirm/frame/autoscroll/OCR/recording payloads validate finite bounds, enums, IDs and lengths. |
| S13 | `library.ts` trusted `library.json` paths and used fixed `.tmp` files. | Records are rebuilt from disk on load with ID/filename/extension/path containment checks; imports are size/type bounded and written from the already-read buffer (fixes TOCTOU); temp writes use a per-PID name and mode `0600`. |
| S14 | `snapleaf://` served any existing file basename and lacked `nosniff`/explicit MIME. | Only image extensions inside `captures/` are served; traversal/symlink checks remain; GET/HEAD only; explicit image `Content-Type` and `X-Content-Type-Options: nosniff`. |
| S15 | OCR language input flowed to child processes without strict validation; Windows OCR result read had no size cap. | Language tags are validated (`[A-Za-z0-9_-]{1,35}`) for Windows/Tesseract; result reads are capped at 8 MB; PowerShell runs both packaged `.ps1` helpers (`ocr-windows.ps1`, `capture-cursor.ps1`) with `RemoteSigned` and uses encoded commands for static helpers. |
| S16 | Renderer log messages could inject newlines/control characters into the log file; log lines were unbounded. | Logger strips CR/LF/control characters and truncates message/meta lengths. |
| S17 | Recording requests lacked strict region/microphone validation and an overall temp-size ceiling. | Region numbers must be finite, microphone ID/label strings are length-bounded, chunks are capped at 64 MB each and 8 GB total. |
| S18 | Update downloads had no maximum size. | Full downloads and block-delta downloads are streamed with a 1 GB byte ceiling (declared Content-Length and observed bytes); delta reconstruction is capped by the declared installer size and written with the same exclusive-create helper. |
| S19 | Electron packaging lacked fuse hardening. | Enabled `runAsNode: false`, `enableCookieEncryption`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation`, `onlyLoadAppFromAsar` in `package.json`. |
| S20 | `changelog.ts` read `CHANGELOG.md` from the current working directory in packaged builds. | Working-directory fallback is development-only; packaged builds read only app resources. |
| S21 | `print.ts` auxiliary window lacked explicit navigation/window-open locks and hardened preferences. | Sandboxed, no webviews/devTools, window-open denied, navigation/redirects prevented. |
| S22 | `updates.open()` opened manifest links without URL allowlist checks. | Validated through the update URL policy before `shell.openExternal`. |
| S23 | Potential route confusion: recording/editor/annotate APIs were callable from every window. | Route allowlists restrict editor APIs to `/editor`, recording session APIs to `/overlay` (permission probes also `/settings`), live-annotation session APIs to `/annotate`, capture-session APIs to `/overlay`, and updates to prompt surfaces. |

### Privacy audit

- Confirmed no analytics, telemetry, accounts, ads, upload/share server, or hidden network calls in
  `src/main`, `src/preload`, `src/renderer` or `resources`.
- Only outbound network paths are update manifest/assets (documented, HTTPS in packaged builds)
  and user-initiated external links/mail.
- OCR, recording and optional local Whisper temp files are local and deleted; stale
  `snapleaf-ocr-*`/`snapleaf-whisper-*` folders are swept by the resource collector. Logs and
  diagnostics are local and user-exported; failed IPC calls log only redacted metadata and
  byte counts, never OCR text, settings values, URLs or image payloads.
- Updated `docs/PRIVACY.md` and `docs/ARCHITECTURE.md`, which still described the removed 5.x LAN
  sharing server and uploads folder.

## Dependency audit

- `npm audit --omit=dev` and `npm audit` both report **0 vulnerabilities** at the time of the
  last audit (runtime and development dependency trees).
- Dev-only build tooling (`electron-builder` and transitive packages) previously reported
  `cross-spawn` (critical), `tar` (high) and several moderate advisories. `package.json` overrides
  pin fixed versions (`cross-spawn@7.1.0`, `tar@8.1.10`, `glob@14.0.9`, `minimatch@11.0.19`,
  `semver@7.8.6`, `rimraf@6.1.5`, `@electron/asar@4.3.4`, `@electron/universal@3.0.6`,
  `electron-winstaller@5.4.4`). Dev dependencies are not shipped in the installer.
- Re-run `npm audit` before each release; if Electron or electron-builder publishes a newer
  security release, upgrade and re-test packaging.

## Residual risks and release requirements

1. **Code signing** — the repository cannot sign binaries without the company certificate. Sign
   the NSIS installer and executables (and notarize macOS builds) in the release pipeline.
2. **Update feed integrity** — installer execution requires a SHA-256 from the manifest; the
   manifest itself relies on HTTPS and the trust of the configured feed (GitHub or the company
   origin). Do not serve manifests over HTTP or from an untrusted origin.
3. **OS screen-capture permissions** — recording and live annotation intentionally request
   screen/microphone access from the OS; document this to users and company reviewers.
4. **Third-party native modules** — `node-screenshots` and `uiohook-napi` are native binaries
   unpacked from ASAR; scan them with the company's endpoint scanner and keep them updated.
5. **Independent testing** — commission a penetration test/fuzzing pass on IPC handlers and file
   parsers before external distribution if required by company policy.

## Verification commands

```bash
npm run typecheck
npm test
npm run build
npm run security:fuzz
npm run security:scan
npm audit --omit=dev
npm audit
```

Manual smoke checks (also automated in the audit pass):

- launch dev/unpacked build: Home loads, `window.snapleaf.memory.stats()` works, collect returns
  `lastCollection.reason === 'manual'`;
- renderer has `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`;
- `window.snapleaf.debug` is absent; calls from `/home` to `editor.*`/`recording.begin` are
  rejected by the route guard;
- `app.openPath`/`app.showItemInFolder` reject paths outside Snapleaf folders;
- `snapleaf://capture/<file>` returns an image with `nosniff`; non-image or traversing paths 404;
- packaged build takes only ASAR code (fuses) and still opens the Home/Editor flows (verified by
  launching `dist/win-unpacked/Snapleaf.exe` directly with a clean profile).
- Note for test automation: Playwright's `_electron.launch()` attaches through Node's inspector,
  which the production `enableNodeCliInspectArguments: false` fuse intentionally disables. Build
  a dedicated test artifact with
  `electron-builder --win --dir --publish never --config.electronFuses.enableNodeCliInspectArguments=true`
  before running `scripts/e2e-packaged.mjs`; never ship that test artifact.
