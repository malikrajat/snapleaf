# Architecture

Snapleaf uses Electron 45, React 19, TypeScript, and electron-vite.

```
main process                      preload                 renderer
------------                      -------                 --------
tray / shortcuts                  contextBridge           Home
settings store                    typed IPC API           Overlay picker
capture service  ───────────────►                         Editor canvas
recording service (lazy chunk)                            Gallery
ocr service (Windows Media.Ocr / Tesseract)               Settings
library (local captures)                                  Gallery
software memory collector                                 Recording runs inside
custom snapleaf:// protocol                               the capture overlay
print / save / clipboard                                  the capture overlay
```

Recording is not a route or a second window. The main-process
`RecordingService` and the renderer `RecordingPipeline`/device modules are
imported dynamically only when Record or the audio menu is used. Renderer routes
(`Home`, `Overlay`, `Editor`, `Settings`, `Gallery`, `RecordingEditor`, `Laser`,
`AnnotatePaused`, `LiveAnnotate`) are lazy-loaded too, so a window only downloads
the surface it renders. See [RECORDING.md](RECORDING.md).

## Capture flow

1. The tray, hotkey, or Home triggers `capture.startRegion`.
2. Main hides its visible windows and captures each display at its physical size. On
   Windows the `node-screenshots`/xcap binding reads the desktop natively in roughly a
   tenth of a second; if it is unavailable or the display list cannot be matched safely,
   the service falls back to one `desktopCapturer` request for every screen. It then
   reuses or creates one always-on-top overlay per display, shows the display under the
   cursor as soon as its image is decoded, and lets the other displays join as they finish
   instead of waiting for the slowest monitor.
3. Each overlay fetches its screenshot through IPC, draws the frozen desktop, dims outside
   the selection, and provides a magnifier with sampled color and physical dimensions.
   Initially every display is covered so the user can choose any monitor. As soon as one
   display owns a selection (drawn region, window, full screen, or restored last region),
   the other displays' overlays become hidden and click-through, releasing their live
   desktops and input; clearing/redrawing the selection restores them. The same isolation
   applies when a **Screens** menu choice switches to another display: the chosen overlay
   is focused and preselects full screen and all other monitors are released. The target
   overlay gets a blue frame and **Selected for full screen** badge.
   A labeled **Select** bar switches the selection between rectangle, ellipse, and freehand
   lasso (`R`/`O`/`L`). It stays attached above the finished selection: rectangle and ellipse
   reshape the current box in place, while freehand starts a fresh lasso redraw.
4. After selection, a **thin icon-only inline editor** appears: a square tool rail beside
   the selection edge, color/size popovers, undo/redo, eight resize handles (four corners
   and four edge midpoints), and a compact action bar attached to the selection. The
   default Move tool grabs the selection for dragging; markup tools are opt-in from the
   rail. Both panes flip to the opposite side or above/below when the selection nears a
   screen edge. Annotations are stored in display CSS coordinates and clipped to the
   selection. They render as solid single-color strokes with no secondary outline.
   Numbered steps are ordinary annotations with a stable sequence number; the eraser
   removes only annotations whose geometry is hit.
5. Inline Edit, Copy, Save, or Print renders the annotated crop at native
   resolution and sends one PNG data URL to main. Ellipse/lasso selections clip the bitmap,
   leaving transparent pixels outside the shape. Redraw starts a fresh selection.
   Selecting **Edit** opens the full editor with the flattened result.

## Text extraction flow

The **Extract text** button in the inline action bar renders a clean crop from the
original screenshot (annotations and the cursor are excluded), sends the PNG once
through IPC, and leaves the overlay in place. `OcrService` writes the crop to a
temporary folder, invokes the local OCR engine, and deletes the file. On Windows
the engine is `Windows.Media.Ocr` reached through a small PowerShell/WinRT bridge
shipped in `resources/ocr-windows.ps1`; on macOS/Linux it is a local `tesseract`
CLI. Languages come from the installed Windows OCR packs or Tesseract data. The
result is returned to the same overlay in an editable panel with **Copy text**
and **Download .txt** actions. No OCR request opens a network connection. See
[OCR.md](OCR.md).

## Global shortcuts

The default region-capture key is Print Screen. Windows 11 assigns that same key to
Snipping Tool by default, and `globalShortcut.register('PrintScreen')` can report success
while Windows still consumes the key. To make the default reliable, `SystemHotkeyManager`
writes the per-user `HKCU\Control Panel\Keyboard\PrintScreenKeyForSnippingEnabled` value to
`0` while Snapleaf owns an enabled bare PrintScreen shortcut. The original value is kept in
`system-hotkeys.json` and restored when the takeover setting is turned off or no shortcut
uses bare PrintScreen anymore. The value stays `0` when Snapleaf exits because Windows may
only re-read it at sign-in; a one-time sign-out or restart is required after the first
change.

This takeover is limited to the documented Print Screen setting. Shell-owned combinations
such as Win+Shift+S are reserved before application hotkeys are dispatched and cannot be
registered by Electron; Snapleaf reports a registration error for those and asks the user
to choose another combination.

## Recording flow

Recording uses the capture overlay that is already open. The overlay window is
transparent; while recording, Snapleaf clears the selection rectangle in the
canvas so the real desktop shows through, hides the marching border and handles,
and keeps painting annotations into that live hole. The inline rail remains
available, and the Hand tool toggles native click-through so the demonstrated
app can be used without the overlay stealing input.

A dynamic `RecordingPipeline` in the overlay calls `getDisplayMedia` (served the
chosen display by `setDisplayMediaRequestHandler`), crops the selection on a
canvas at real DPI, and mixes microphone/loopback audio through WebAudio.
MediaRecorder chunks are appended to a temp file once per second. The in-overlay
dock changes from Record to the live timer/Pause/Stop controls; after Stop it
shows Download, GIF, Discard and Close. Pause calls `MediaRecorder.pause()` so
video and audio stop at the same point; mute is a gain ramp on the mixed track,
not a removed track. GIF is not a MediaRecorder container: the finished temp
video is read back into the renderer, sampled at 10 fps through a hidden video
canvas and encoded with the lazy `gif-export` chunk. There is no preview window
and no `snapleaf://` recording route. Other displays' frozen overlays are hidden
while one display records. Permissions are read lazily and requested only on
Record. See [RECORDING.md](RECORDING.md).

## Full-page scrolling capture

The full-page dock uses the same transparent selection hole as recording. A
dynamic `ScrollCaptureSession` asks main for cropped live frames of just the
selection, matches overlapping row signatures from `shared/scroll-stitch`, and
appends only the newly revealed rows to a capped canvas. Main captures through
the existing native/desktopCapturer path, so no new screen permission is
required. On Windows, `auto-scroll.ts` can run a hidden PowerShell helper that
sends wheel events to the window under the pointer; main stops it if the pointer
leaves the selection. Finish opens the stitched PNG in the normal editor. See
[FULL-PAGE-CAPTURE.md](FULL-PAGE-CAPTURE.md).

## Live annotation flow

`LiveAnnotationService` is dynamically imported from main the first time the
shortcut is used. It creates one transparent always-on-top window per display,
so each layer uses that display's own DPI instead of a single compositor-scaled
surface. The renderer paints ink on a transparent canvas and UI affordances
(selection handles, magnifier lens, pointer ring) on a second canvas that is
never saved. Tools can show a toolbar on every display or move it to the cursor's
display automatically; the clickable undo history panel, auto-clear timer,
remembered defaults, clipboard+Gallery snapshots, reduced-motion rendering and
recording ink-layer integration are documented in
[LIVE-ANNOTATION.md](LIVE-ANNOTATION.md).
Spotlight, timer, countdown and toolbar are DOM layers, so they are not captured
either. The desktop underneath keeps running. In Pointer mode, or while the
drawings are locked, windows are click-through except while the pointer is over
the toolbar or a prompt. Drawing tools take input back. A selection tool moves,
resizes and deletes one annotation; the object eraser removes whole items and the
pixel eraser writes destination-out masks into the ink layer. Notes, new shapes,
text styles and steps extend the shared annotation model.

The layer sends tool/config/hold updates through typed IPC, and its renderer route
is a separate `React.lazy` chunk. Committed drawings are mirrored to the main
process per display; a renderer crash, sleep/resume or display metrics change
recreates the layer and restores that document. Undo snapshots are capped by both
count and estimated bytes. The magnifier uses a screen-preview permission scoped
to the annotation webContents in `media-access.ts`; the stream starts only while
the magnifier tool is selected. Closing applies the configured clear / keep
hidden / ask behaviour; keeping hidden leaves the warm windows and documents
intact. Save/Copy hide one layer for a moment, read that display through the same
native capture service as screenshots, and the renderer composites that screen
with its ink canvas. Save follows the destination and format in Settings
(Gallery, Pictures/Snapleaf, a file dialog, or file + Gallery) and stores Gallery
captures as the `annotation` source. See [LIVE-ANNOTATION.md](LIVE-ANNOTATION.md).

## Editor flow

The editor loads images as **data URLs** via IPC, not through the custom protocol, so the
canvas is not tainted and can be exported. Annotations are a small typed model
(path, shape, text, numbered step, pixel patch). A redo/undo history stores annotation
snapshots; erasing pushes the pre-erase snapshot, so undo restores just the removed item.
The canvas shows a checkerboard behind transparent pixels from ellipse/lasso captures.
Composite/export always renders at native image resolution; zoom is presentation only.

## Update checks

`UpdateService` runs in the main process so it can use `net.fetch` through the configured
proxy, survive window closes, and post a native notification. It fetches a JSON update
feed on launch (and on manual request), compares the advertised version with `APP_VERSION`
(injected from `package.json` at build time), and keeps the last result in
`update-state.json` for six hours. The renderer subscribes to `updates:changed` and
`updates:progress`; the card appears on Home, Gallery, and Settings, while the capture
overlay stays clear.

When the release carries a setup for this machine, **Update now** streams it to
`%TEMP%\snapleaf-update` with byte progress, verifies the required SHA-256, and starts the
installer; Windows quits behind it so files can be replaced. Optional block-delta patches
are streamed under the same 1 GB ceiling, capped by the declared output size, and written
with the same exclusive-create helper as full downloads before the reconstructed installer
is verified and launched. Only HTTPS GitHub release hosts or the manifest's own origin are
accepted, and only a file written by Snapleaf to its own temp folder can be run.
Portable-only releases go to Downloads and are revealed, never executed. **Remind me
later** stores a 24-hour reminder and **Skip this version** stores the version in settings.
After the version changes, a one-time What's New card is built from the release feed or the
bundled `CHANGELOG.md`. See [UPDATE-FEED.md](UPDATE-FEED.md).

## Storage

```
%APPDATA%\Snapleaf\
  settings.json      validated defaults + user options
  library.json       capture metadata (re-validated against captures\ on load)
  system-hotkeys.json remembered pre-takeover Print Screen setting
  update-state.json  cached release + seen-version bookkeeping
  captures\          editor/imported images
  recordings\        temporary recording chunks, deleted after save/discard
                     (GIF is generated from this file and saved as a .gif)
  logs\              local log (rotated at 2 MB)
```

Writes use a temporary file + rename. Deleting a record verifies that the file lives under
its owning library directory before unlinking.

## Software memory management

Electron's V8 and Blink/Oilpan collectors own JavaScript, DOM, canvas and media memory and run
on their own schedules. `src/main/memory-manager.ts` adds a complementary app-level collector
for external resources the engines do not manage:

- asks renderer windows (via `memory:cleanup`) to drop recomputable caches registered through
  `src/renderer/src/lib/renderer-gc.ts` (for example finished GIF bytes);
- releases idle prewarmed overlay renderers when no capture is active;
- removes abandoned temp recordings, `snapleaf-ocr-*` and `snapleaf-whisper-*` folders and
  old update downloads (`src/main/stale-files.ts`), never touching paths protected by
  active services;
- prunes permission grants for destroyed webContents;
- clears Chromium's HTTP cache only under critical pressure.

It runs at startup, samples memory every 60 s (unref'd timer), triggers on pressure thresholds
from `src/shared/memory.ts`, coalesces concurrent runs, and can be triggered from
**Settings → Advanced → Memory & cleanup** or `window.snapleaf.memory.collect()`. It never invokes
`global.gc`, never fights V8/Blink, and never clears active recordings, captures, updates or live
annotation documents.

There is no local HTTP sharing server or upload directory in 7.0.

## Security boundaries

- Renderers run sandboxed (`sandbox: true`, `app.enableSandbox()`) with `contextIsolation: true`,
  `nodeIntegration: false`, no webviews, and devTools off in packaged builds.
- Navigation is locked to Snapleaf's own renderer document (or the dev server in development);
  external `http`/`https`/`mailto` links open in the system browser after scheme validation.
- IPC handlers validate the top-level sender frame; sensitive channels use route allowlists, and
  payloads are size-bounded and type-checked (`src/main/ipc.ts`, `src/main/windows.ts`). Route
  checks are confused-deputy guards derived from the renderer hash, not a boundary against a
  compromised renderer. Failed IPC logging records only redacted metadata/byte counts.
- Renderer web permissions are denied by default; audio/display capture grants are scoped to the
  owning overlay/Settings/annotation webContents. Camera video (`getUserMedia`) is granted only
  while that webContents owns an active recording session (camera bubble), while the live
  annotation magnifier keeps its display-capture video grant.
- Settings mutations are centralized: `SettingsStore` change events are forwarded to every window
  as `settings:changed`, including capture `lastRegion`, recording device/permission hints and
  update dismissals. PNG optimization runs in a worker thread with bounded decompression.
- `snapleaf://` serves only validated image filenames inside `captures/`, checks real paths, and
  sends `nosniff` plus an explicit image `Content-Type`.
- File reveal/open APIs accept only app-owned or Snapleaf-produced paths (`path-access.ts`).
- Library metadata is sanitized against the captures directory; imports are size-bounded and
  written from the already-decoded buffer.
- Updates require HTTPS (except loopback in development), trusted hosts, exclusive temp files,
  SHA-256 digests for installers (re-checked before launch) and installer-extension allowlists.
- Packaged builds enable Electron fuses (no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no inspect
  flags, ASAR-only app loading, embedded ASAR integrity, encrypted cookies).
- See [SECURITY-AUDIT.md](SECURITY-AUDIT.md) and [PRIVACY.md](PRIVACY.md) for the full audit record.

## Testing

- Vitest (24 files, 114 tests): settings validation (including editor presets,
  high-contrast theme, crash-report opt-in and language), filename tokens, geometry,
  multi-monitor/mixed-DPI fixtures, live annotations (including dim/spotlight
  transforms), Linux XDG autostart, block-delta update patches and output caps, live
  update download/delta integration (HTTP loopback manifest, checksum, cached-installer
  reconstruction and launch), caption SRT parsing, recording effects, PNG optimization
  safety, recording, scroll stitching, stale-file cleanup (OCR and Whisper temp), memory,
  laser shortcuts, hotkey parsing, version/update manifests, media permission policy,
  settings-change forwarding, display-source matching, hidden-login startup, HTTP byte
  ranges, IPC log redaction, and security fuzz cases.
- Visual regression (`npm run test:visual`): deterministic fixture surfaces rendered
  with the real renderer stylesheet against committed baselines in
  `tests/visual/baselines/` (overlay, OCR, recording, editor, Settings, live annotation).
- Playwright Electron E2E (`npm run test:e2e`): real rectangle/ellipse/lasso capture →
  numbered steps → per-step eraser/undo → editor → arrow/text/pixelate → select/delete,
  spotlight and blur redaction → crop undo/redo → clipboard image →
  OCR extract/close → full-page entry/cancel → recording pause/resume/mute/stop/download →
  recording editor trim/caption/export → live annotation draw/pause/resume/close →
  What's New → shortcut sheet → diagnostics → Settings/Developer references → update
  card with a local manifest.
- Load test (`npm run test:load`): seeds an 8K capture plus 600 captures and 120
  recordings, measures Gallery/Editor load times and memory with zero renderer errors.
- Packaged E2E (`npm run build:test` then `npm run test:e2e:packaged`): unpacked build
  with the inspect fuse temporarily enabled for Playwright; never ship that artifact.
  Both E2E scripts now exit nonzero when `pageerror`/console errors are captured.
- CI (`.github/workflows/ci.yml`) runs typecheck, unit tests, build, `security:fuzz`,
  `security:scan`, full dependency audit, visual regression, Electron E2E, load test,
  packaged verification (`verify:packaged --allow-inspect`), packaged test-artifact job
  (starting from a clean profile so stale update state cannot block navigation) and
  Linux/macOS build+unit+`verify:packaged` jobs.
- Release workflow (`.github/workflows/release.yml`) validates the release tag against
  `package.json`, runs `release:check`, `security:fuzz` and `security:scan` preflight,
  builds signed Windows/notarized macOS/Linux packages when signing secrets are
  configured, verifies packaged fuses/resources, and builds the SHA-256 update manifest
  artifact from an env-passed tag; publication remains an operator step documented in
  `docs/RELEASE.md`.
- TypeScript strict typecheck (including `noUnusedLocals`/`noUnusedParameters`) for main,
  preload, shared and renderer.
