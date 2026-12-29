# Privacy and security

## Default posture

Snapleaf 7 is a local-first Electron application. It does not contain analytics, advertising
SDKs, accounts, cloud uploads, a remote share service, or a built-in LAN file server. Screenshots,
recordings, OCR text, settings and logs stay under `%APPDATA%\Snapleaf` (or the folders you pick)
unless you explicitly open an external link, email diagnostics, or download an update.

> Note: older 5.x documentation described a local HTTP sharing server and `uploads/` folder.
> Those features are not part of the 7.0 codebase.

## What leaves the computer

- **Update checks (network):** on launch (when enabled) and when you press **Check now**, Snapleaf
  fetches a small JSON manifest over HTTPS. The default feed is the GitHub "latest release"
  endpoint; a custom feed URL is only accepted over HTTPS in packaged builds (plain HTTP is limited
  to a loopback test server in development). The request sends only a `User-Agent` with the app
  version and platform. It contains no screenshots, settings, identifiers or usage events. You can
  turn launch checks off in **Settings → Advanced → Application updates**.
- **Update downloads/installs (explicit action):** pressing Download/Update fetches the selected
  release asset over HTTPS from GitHub release hosts, `rajatmalik.dev`, or the same origin as the
  configured feed. Installers are only executed when the release manifest supplies a SHA-256
  digest, the downloaded bytes match it, and the path is inside Snapleaf's own temp update folder.
  The digest is checked again immediately before launch. Portable archives and `.deb`/`.rpm`
  packages are handed to the OS/opened, not silently run as an executable.
- **External links and email:** clicking a website link or **Email diagnostics** asks the operating
  system to open an `https`, `http` or `mailto` URL. Snapleaf validates the scheme before calling
  `shell.openExternal`.
- **OCR, recording and captions stay local:** Windows OCR uses the offline
  `Windows.Media.Ocr` engine through a bundled PowerShell script; macOS/Linux use a
  locally installed Tesseract. The crop is written to a per-run temp folder, processed
  locally, and deleted in a `finally` block. Recording chunks are written only under
  `%APPDATA%\Snapleaf\recordings`; finished recordings stay in the local recordings
  library until deleted or discarded. Optional caption transcription calls a
  user-installed local `whisper` CLI (or `SNAPLEAF_WHISPER_BIN`) and never uploads
  audio. The optional webcam bubble reads only the camera you grant in the OS.

There is no telemetry and no local HTTP server in 7.0.

## Data stored on disk

```
%APPDATA%\Snapleaf\
  settings.json         validated defaults + user options (mode 0600 where supported)
  library.json          capture metadata (paths re-validated against captures\ on load)
  system-hotkeys.json   remembered Print Screen override
  update-state.json     cached update check + seen-version bookkeeping
  captures\             editor/imported images (served only via snapleaf://capture/<file>)
  recordings\           local recordings library + temporary .part files until delete/discard
  update-cache\         last few completed installers for optional block-delta updates
  logs\snapleaf.log     local log (rotated at 2 MB; newlines/control chars sanitized)
  logs\crashes\         optional opt-in local JSON crash reports (never uploaded)
```

## Logs and diagnostics

The local log records startup, capture, save, recording, update and other local operation events.
It can include local file paths and local capture/recording URLs. It is never uploaded automatically.
If **Save opt-in local crash reports** is enabled, uncaught errors and process exits also write a
local JSON report under `logs\crashes`; nothing is sent off the computer.

**Copy diagnostics** / **Email diagnostics** are user-initiated. The report contains the build,
runtime versions, platform, app data/log folder paths, hotkey status, memory summary and the last
300 local log lines. It does **not** include screenshot bytes, OCR text or settings values. Email
diagnostics copies the report to your clipboard and opens your mail app; you still choose whether
to send it.

## Live annotation and magnifier

Opening live annotation does **not** read the screen. Only these actions read it:

- **Save**, **Copy**, **Print**, **Eyedropper** and **Send to editor** read the owning display once.
- The **magnifier** requests a live screen-preview stream only while that tool is selected. The
  permission is scoped to that annotation window and the stream stops when you switch tools or
  close/pause the layer. It is never recorded or uploaded.
- The **spotlight** asks Windows for the active application window's rectangle only; it does not
  read the title, contents or pixels.

## Memory management and cleanup

Two layers manage memory and never conflict:

1. **Built-in engine collectors** — Electron 45 runs V8 (JavaScript objects) and Blink/Oilpan
   (DOM, canvas, media and renderer memory). These collect automatically; Snapleaf does not invoke
   `global.gc` or force V8 collections.
2. **Snapleaf software collector** — a small main-process resource manager plus renderer hooks that
   releases app-owned external resources the engine collectors do not own: idle prewarmed capture
   overlay renderers, abandoned temp recording/OCR/Whisper/update files, stale permission grants for
   closed webContents, and recomputable renderer caches (finished GIF buffers, stitched scroll
   canvases).
   It runs at startup, periodically when memory crosses pressure thresholds, and on demand from
   **Settings → Advanced → Memory & cleanup**. It is idempotent, coalesces overlapping runs, and
   never deletes an active recording, update download, capture session, or live-annotation drawing.

## Security boundaries

- Every renderer runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`, `webviewTag: false` and
  `devTools` disabled in packaged builds. `app.enableSandbox()` applies this process-wide.
- Navigation is locked to Snapleaf's own renderer file (or the dev server in development only).
  Other `file://` URLs, remote pages and `<webview>` attachments are blocked. Only ordinary
  `http`/`https`/`mailto` links are opened in the system browser.
- IPC handlers verify the caller is the top-level frame of a Snapleaf renderer and enforce a
  per-window route allowlist (for example, recording session calls only come from the overlay;
  editor calls only from the editor). Sensitive payloads are size-bounded and validated.
- The preload exposes only the typed `window.snapleaf` bridge; there is no Node integration or
  remote module in renderers.
- The renderer CSP is `default-src 'none'` with scripts limited to `'self'`; there is no
  `unsafe-inline` script allowance and no remote connect source. `object-src`, `base-uri` and
  `form-action` are `'none'`; `style-src` allows inline style attributes for dynamic canvas and
  toolbar geometry. `frame-ancestors` is not effective in a `<meta>` CSP; embedding is blocked
  by the app's window/navigation locks and top-level-frame IPC verification.
- `shell.showItemInFolder` and `shell.openPath` accept only app-owned or Snapleaf-produced paths
  (remembered save-dialog results, captures, configured save folders and app data folders).
- The `snapleaf://` protocol serves only image files inside `captures/` and range-enabled
  recordings inside `recordings/`, rejects traversal and symlink escapes, validates HTTP
  method and extension, and sends `X-Content-Type-Options: nosniff`.
- Library records are rebuilt/validated from disk on load; a tampered `library.json` cannot point
  reading or deletion at arbitrary files. Imported images are read into memory once (after size
  and extension checks) and written from that buffer.
- Downloads reject untrusted hosts/schemes, use exclusive-create (`wx`) files in a Snapleaf temp
  folder, enforce a 1 GB ceiling, verify SHA-256 for installers, reject symlinks and re-verify the
  digest immediately before execution.
- Renderer permissions (camera, microphone, display capture) are denied by default. Audio probing
  is scoped to the capture overlay and Settings; display capture is scoped to the owning recording
  webContents, the live-annotation magnifier, or an explicit capture session. Camera video is
  granted only to the active recording owner while the optional camera bubble needs it.
- Electron fuses disable `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`/`NODE_EXTRA_CA_CERTS`, CLI inspect
  switches and non-ASAR app loading; cookie encryption and embedded ASAR integrity validation are
  enabled in packaged builds.
- Test/automation environment hooks (`SNAPLEAF_CAPTURE_PATH`, `SNAPLEAF_OPEN_IMAGE`,
  `SNAPLEAF_UPDATE_FEED`, etc.) are ignored in packaged builds.

## Dependencies

Run `npm audit --omit=dev` for the shipped runtime dependency set; it should report zero
vulnerabilities. Build tooling (electron-builder) is a dev dependency and is not included in the
installed app. A dependency review and the list of fixed findings are recorded in
[SECURITY-AUDIT.md](SECURITY-AUDIT.md).

## Release checklist for company distribution

1. Sign the Windows installer and app executables with the company code-signing certificate
   before distribution (`CSC_LINK` / `CSC_KEY_PASSWORD` or your signing pipeline).
2. Publish the update manifest over HTTPS and include a SHA-256 digest for every installer asset
   (`npm run release:manifest`).
3. Run `npm run release:check` (production audit, typecheck, tests and build) in CI and
   `npm run verify:packaged` / `npm run security:scan` for the release artifact.
4. Review [SECURITY-AUDIT.md](SECURITY-AUDIT.md) and re-run the listed verification steps for
   each release. See [RELEASE.md](RELEASE.md) for the full release procedure.
