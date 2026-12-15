# Architecture

Snapleaf is a Tauri 2 application. Rust owns the desktop integration and the renderer is
the same React 19 + TypeScript application (Vite) that shipped with the Electron build.

```
Tauri host (Rust)                        renderer (React)
-----------------                        ----------------
tray / global hotkeys                    Home
settings store                           Overlay picker
capture service  ──── typed commands ───► Editor canvas
library / protocol                       Gallery
native recorder (WGC + WASAPI + MF)      Settings
OCR (Windows.Media.Ocr / Tesseract)      Live annotation
updates / installer handoff
print / clipboard / notifications
windows (home, gallery, editor, overlays)
```

The preload bridge was replaced by `src/renderer/src/lib/api.ts`. It exposes the same
`SnapleafApi` shape over Tauri commands and events, so pages do not branch on the runtime.
`window.snapleaf` is kept for diagnostics and E2E automation.

## Capture flow

1. The tray, a hotkey, or Home triggers `capture.startRegion`.
2. `CaptureService` hides visible windows, captures every display through `xcap`, and
   reuses or creates one always-on-top overlay per display. The overlay under the cursor
   is focused as soon as its image is ready; other displays join as they finish.
3. Each overlay receives its screenshot and settings in `capture:overlay-push`, draws the
   frozen desktop, dims outside the selection, and provides a magnifier with sampled color
   and physical dimensions. A **Screens** menu lists every monitor and preselects one for a
   full-screen capture.
4. After selection, a thin icon-only inline editor appears: rectangle/ellipse/lasso shape
   switching, a square tool rail, color/size popovers, undo/redo, eight resize handles,
   drag-to-move, and an action bar for Edit, Copy, Save, Print, Record, OCR, Redraw, Full
   screen and Close. Panes flip near screen edges.
5. Edit/Copy/Save/Print renders the annotated crop at native resolution and sends one PNG
   data URL to Rust. Ellipse/lasso selections clip the bitmap, leaving transparent pixels
   outside the shape. Edit flattens the result into the full editor.

## Text extraction flow

**Extract text** renders a clean crop from the original screenshot (annotations and cursor
excluded) and sends it once through IPC. `ocr.rs` writes a temporary PNG, invokes the local
engine, and deletes the file. Windows uses the `Windows.Media.Ocr` PowerShell/WinRT bridge
in `resources/ocr-windows.ps1`; macOS/Linux use a local `tesseract` CLI. Results return to
the overlay panel for editing, copying, or saving as UTF-8 text. No OCR request opens a
network connection. See [OCR.md](OCR.md).

## Global shortcuts and the tray

The default region-capture key is Print Screen. Windows 11 assigns that key to Snipping
Tool, so `system_hotkeys.rs` writes the per-user
`HKCU\Control Panel\Keyboard\PrintScreenKeyForSnippingEnabled` value to `0` while Snapleaf
owns an enabled bare PrintScreen shortcut. The original value is kept in
`system-hotkeys.json` and restored when the takeover setting is disabled. Windows may only
re-read the value at sign-in, so Snapleaf tells the user once.

`global-hotkey` registers bindings and forwards actions to the capture, full-screen, or live
annotation services. Settings suspends shortcuts while its recorder is listening. The tray
menu exposes capture, full-screen save, live annotation pause/resume, Gallery, Settings,
About, and Quit. Closing the last window keeps the process alive while the tray exists;
Quit sets a flag and exits the event loop.

## Recording flow

Recording uses the capture overlay that is already open. While recording, the overlay
clears its selection rectangle so the real desktop shows through, hides the marching border
and handles, and keeps painting annotations into the live hole. Other displays' frozen
overlays are hidden. The Hand tool toggles native click-through so the demonstrated app can
be used without the overlay stealing input.

`recording.rs` owns the session and `recording_win.rs` provides the Windows implementation:

- Windows Graphics Capture records the selected monitor at its native size.
- `windows-capture` crops to the selected region, resizes to the configured quality, flips
  the BGRA buffer for Media Foundation, and encodes H.264 + AAC into MP4.
- Microphone audio comes from `cpal`; system audio comes from WASAPI loopback. Both are
  resampled to 48 kHz stereo and mixed continuously. Pause clears buffered audio so resume
  never replays stale sound.
- Records stop through a control monitor thread that finalizes the encoder even when no new
  frames arrive.

The in-overlay dock changes from Record to timer/Pause/Mute/Stop, then Download, GIF,
Discard and Close. Pause/resume changes the video timeline and clears audio buffers; mute
writes silence instead of removing the audio track. GIF is generated locally from the
finished MP4. There is no separate recorder window. The WebM option falls back to MP4 on
this native pipeline and the dock reports the actual format. See [RECORDING.md](RECORDING.md).

## Full-page scrolling capture

The full-page dock uses the same transparent selection hole as recording. A renderer
`ScrollCaptureSession` asks Rust for cropped live frames of the selection, matches
overlapping rows, and appends only newly revealed rows to a capped canvas. On Windows,
`capture_start_auto_scroll` sends wheel events to the window under the pointer and stops
when the pointer leaves the selection. Finish opens the stitched PNG in the editor. See
[FULL-PAGE-CAPTURE.md](FULL-PAGE-CAPTURE.md).

## Live annotation flow

`live.rs` creates one transparent always-on-top Tauri window per display, so each layer uses
that display's own DPI. The renderer paints ink on a transparent canvas and UI affordances
(selection handles, magnifier lens) on a separate canvas that is never saved. Spotlight,
timer, countdown and toolbar are DOM layers. In Pointer mode, or while drawings are locked,
windows are click-through except over the toolbar or a prompt. The magnifier uses a native
crop from `annotate_magnifier_frame` only while selected.

Committed drawings are mirrored to Rust per display; a renderer crash, sleep/resume or
display-metrics change recreates the layer and restores the document. Closing applies the
configured clear / keep hidden / ask behavior. Save/Copy reads the display through the
capture service and composites the ink canvas. See [LIVE-ANNOTATION.md](LIVE-ANNOTATION.md).

## Editor flow

The editor loads images as **data URLs** from `editor_get_image`, not through the custom
protocol, so the canvas is never tainted. Annotations are a small typed model (path, shape,
text, numbered step, pixel patch). Undo/redo stores snapshots; erasing pushes the pre-erase
snapshot. The canvas shows a checkerboard behind transparent pixels. Composite/export
always renders at native image resolution; zoom is presentation only.

## Custom protocol

On Windows, `snapleaf://` is reached as `http://snapleaf.localhost/...`; on macOS/Linux it
is `snapleaf://localhost/...`. `protocol.rs` accepts both the path form
(`/capture/<file>`) and the original Electron host form (`snapleaf://capture/<file>`), and
serves only a basename inside `captures/` or `uploads/`. The renderer CSP allows the custom
scheme in both forms.

## Installer migration

`src-tauri/nsis/installer.nsi` is a patched copy of Tauri's NSIS template. The
previous Electron updater launches the downloaded setup with `CreateProcess`,
which cannot request elevation. The patched installer keeps an `asInvoker`
manifest and relaunches itself through `ExecShell "runas"` when it is not
administrator, so the same download works from the old updater and from the
new Tauri updater. `resources/installer.nsh` stops a running Snapleaf process
automatically (no close prompt), removes a legacy Electron install, removes its
root Start-menu shortcut, writes the `tools.snapleaf.app` AppUserModelID, keeps
an existing `tools.snapleaf.app` login item pointed at the new binary, and
preserves `%APPDATA%\Snapleaf` unless the user explicitly checks “delete app
data” in the uninstaller.

The installer is unattended-friendly: `/S` plus `/silent`, `/quiet` and `/qn`
skip every page, and both install and uninstall kill running Snapleaf processes
before touching files. `bundle.windows.webviewInstallMode` uses Tauri's
`offlineInstaller` with `silent: true`, so the setup embeds Microsoft's offline
WebView2 Evergreen installer and first-time installation needs no internet.

## Update checks

`updates.rs` fetches a JSON update feed on launch (or on demand), compares versions, and
keeps the last result in `update-state.json` for six hours. The renderer subscribes to
`updates:changed` and `updates:progress`; the card appears on Home, Gallery and Settings,
never on the capture overlay.

When a release carries a setup, **Update now** streams it to `%TEMP%\snapleaf-update` with
progress, verifies the optional SHA-256, and launches it through ShellExecute with the
`runas` verb and `/S /UPDATE /R` (so UAC elevates the per-machine installer, it runs
silently, and Snapleaf reopens afterwards). Only HTTPS GitHub release hosts or the
manifest's own origin are accepted, and only a file written to Snapleaf's own temp folder
can run. Portable
releases are revealed in Downloads, never executed. **Remind me later** stores a 24-hour
reminder; **Skip this version** stores the version. After a version change, a one-time
What's New card is built from the release feed or bundled `CHANGELOG.md`. See
[UPDATE-FEED.md](UPDATE-FEED.md).

## Storage

```
%APPDATA%\Snapleaf\
  settings.json      validated defaults + user options
  library.json       capture metadata
  system-hotkeys.json remembered pre-takeover Print Screen setting
  update-state.json  cached release + announcement state
  captures\          editor/imported images
  recordings\        native recordings before Save/Discard
  uploads\           backward-compatible folder for old records
  logs\              local log
```

The WebView2 profile is stored under `%LOCALAPPDATA%\tools.snapleaf.app`. Writes use a
temporary file + rename. Deleting a record verifies that the file lives under its library
directory before unlinking.

## Security boundaries

- `contextIsolation` is Tauri's only model; renderers only call the typed command surface.
- Navigation is limited to the local app origin, custom protocol, and data/blob URLs;
  external HTTP(S)/mailto links open in the system browser.
- Drag-and-drop and new-window creation are blocked by the window configuration.
- The custom protocol serves only basename lookups under `captures/` or `uploads/`.
- File deletion paths are checked against their owning directory.
- The update downloader accepts only HTTPS release hosts and verifies optional SHA-256.

## Testing

- Vitest: settings validation, filename tokens, geometry, URL classification, update
  manifests.
- Tauri E2E (`scripts/e2e.mjs`): launches a real Tauri/WebView2 instance with remote
  debugging, then drives the same DOM as a user: capture → inline tools → editor →
  clipboard/save/crop → gallery/settings → native MP4 recording with pause → OCR → What's
  New → diagnostics → update card with a local manifest.
- TypeScript strict typecheck for shared and renderer code.
- Rust `cargo check --release` for the desktop host.
