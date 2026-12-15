# Snapleaf

**Capture. Mark it. Keep it.**

**Current release: 6.0.0** — the Tauri 2 + Rust desktop host.

**Website:** <https://snapleaf.rajatmalik.dev/> · **Creator & developer:**
[Rajat Malik](https://rajatmalik.dev/) · **Support:**
<https://github.com/malikrajat/snapleaf/issues> · **Microsoft Store package:**
MSIX (`src-tauri/target/msix/Snapleaf_6.0.0.0_x64.msix`)

Snapleaf is a local-first screenshot and screen-recording studio for Windows, built with
Tauri 2 and Rust. It recreates the workflow people know from classic screenshot tools —
press a hotkey, drag a region, annotate, then copy, save — with a clearer editor, a
built-in gallery, and no account requirement. It also records a screen region with
microphone/system audio, live drawing, and an MP4 download (the Settings WebM option
records MP4 on this build).

![Snapleaf icon](resources/icon.png)

> Snapleaf is an original implementation. It is not affiliated with, endorsed by, or
> distributed by Skillbrains/Lightshot. No Lightshot code, icons, translations, or other
> assets are included. See [docs/LIGHTSHOT-ANALYSIS.md](docs/LIGHTSHOT-ANALYSIS.md) for the
> read-only feature research that informed this project.

## How it works

![Snapleaf demo: capture a region, annotate it, and keep it](docs/snapleaf-demo.gif)

1. Press **PrintScreen** (or click **Capture a region**).
2. Drag over any area of your screen and mark it up with arrows, boxes, numbered steps, text,
   or pixelate — right on the capture.
3. Click **Copy**, **Save**, or **Print** when you are done, or **Edit** to open the full
   editor for crop, zoom, and more markup.
4. Need a walkthrough instead? Drag a region, then click **Record** in the same action bar.
   The area stays live while the existing annotation tools remain available; the Hand tool
   lets you operate the app underneath. Press **Stop** and use the **Download** button that
   appears in the same overlay. No extra recorder window or preview page opens.

## Two ways to edit

1. **Inline, like a classic screenshot tool.** Select an area and keep the overlay open.
   Choose a **rectangle, ellipse, or freehand lasso** selection before dragging; the
   ellipse/lasso result keeps transparent pixels outside the shape. A **20px-thin,
   icon-only, square** tool rail attaches flush to the selection edge, with color/size
   panels, undo/redo, corner resize handles, and a compact action bar attached to the
   selection for Edit, Copy, Save, Print, Redraw, Full screen, and Close.
   A **Screens** menu in the top-right lists every connected monitor and preselects the
   chosen display's full screen. Both panes flip left/right/top when the selection
   approaches a screen edge.
   Active controls and the app mark use `#1E90FF`. Annotations are solid single-color
   strokes with no second outline or halo; the on-screen selection border remains dotted
   so it stays distinguishable from the captured content.
2. **In the full editor.** Click **Edit** (or press Enter) to hand the current crop —
   including any inline markup — to the larger editor for crop, zoom, more markup, and
   save/print.

Neither workflow requires saving first. Both write the same final image.

## Features

- **Capture** a region, a full display, an existing image, or import from disk.
- **Annotate the live screen.** Press **Alt+Shift+A** (changeable in Settings) to
  open a transparent floating toolbar over the running desktop. The screen stays
  live — nothing is frozen, recorded or captured when the layer starts. The
  **Pointer** tool passes clicks to apps underneath, while **Select** lets you
  move, resize and delete one drawing. Use pen, highlighter, laser, line, curved
  line or curved arrow, rectangle, ellipse, triangle, diamond, numbered steps,
  text, sticky notes/callouts, emoji stamps, reactions or the object/pixel
  erasers. There is also a magnifier lens, an eyedropper, recent colors, filled/dashed shapes,
  bold/background/outline text, and an explicit **Copy** and **Save** button.
  Save writes to the Gallery, the configured save folder (Pictures/Snapleaf by
  default), a PNG/JPEG file dialog, or file + Gallery, depending on Settings;
  copy goes to the clipboard. Send a composite straight to the full editor,
  print it, or drag a **Save area** rectangle to keep only part of the screen.
  A high-contrast toolbar mode is available for bright projectors.
  Drag the toolbar anywhere, choose top/bottom/left/right, resize it, make it
  translucent, auto-hide it, or start collapsed. Drag the toolbar grip or the
  collapsed pill to any position on any monitor and drop it exactly there; the
  monitor button and options panel also move it between displays.
  Presenter tools include a stopwatch/countdown, a spotlight around the active
  window, lock drawings, pause without clearing (a visible pause card offers
  Resume and End), and an optional hidden cursor.
  If the overlay restarts or a monitor layout changes, committed drawings are
  restored; each display gets its own DPI-correct transparent layer. Closing can
  clear, keep the drawings hidden, or ask. Use **Tab** to collapse to a small
  pill, hold keys for a temporary pointer/laser/eraser, and set every tool key in
  **Settings → Live annotation**. The whole feature is lazy-loaded on first use.
  The magnifier uses a live screen preview only while it is selected and is
  never recorded. See [docs/LIVE-ANNOTATION.md](docs/LIVE-ANNOTATION.md).
- **Record a screen region inside the existing capture overlay**: draw a box, press Record
  in the same action bar, keep using the existing pen/line/arrow/box/text/eraser tools,
  switch the Hand tool to operate the app underneath, and Stop to reveal Download in the
  same overlay. Pause and resume the video and audio together at any point. Native MP4
  (the Settings WebM option records MP4 in this build), microphone/system audio,
  conference-device switching and a labelled
  Mute/Muted control before or during recording (Ctrl+M; the file records real silence).
  GIF is available in Settings and from the ready dock; it is
  converted locally at 10 fps for up to 60 seconds. No separate recorder window or preview
  screen. The recorder and audio mixer are lazy-loaded, and microphone access is requested
  only when you press Record or open the audio menu. See [docs/RECORDING.md](docs/RECORDING.md).
- **Capture a whole scrolling page**: press the Full page button in the action bar, start at
  the top of the page, and scroll down normally. Snapleaf stitches only the newly revealed
  rows into one tall PNG. On Windows, an optional Auto-scroll helper scrolls while it
  samples. The output opens in the editor. See
  [docs/FULL-PAGE-CAPTURE.md](docs/FULL-PAGE-CAPTURE.md).
- **Annotate inline**, while the selector is still on screen: pen, line, arrow, rectangle,
  ellipse, marker, text, auto-numbered steps, pixelate, an individual-annotation eraser,
  color, size, undo/redo, resize handles, and
  Edit/Copy/Save/Print/Redraw/Full/Close — exactly where you selected.
- **Extract text offline.** Select an area and press **Extract text** in the same inline
  action bar. The OCR engine built into Windows (or a local Tesseract install on
  macOS/Linux) reads the original pixels, and the editable result appears in the same
  overlay. Fix any misread characters, then copy the text or download it as a UTF-8
  `.txt` file. Installed OCR languages are listed in the panel; nothing is uploaded or
  downloaded. See [docs/OCR.md](docs/OCR.md).
- **Erase one item at a time.** The eraser removes only the stroke, shape, text, or numbered
  step you click; undo restores that one removal instead of rolling back the whole mosaic.
- **Or open the full editor** when you want more room, crop, zoom, and a larger canvas.
  Inline markup is carried into the editor as a flattened starting image.
- **Undo and redo**, clear markup, crop, zoom, and fit-to-window in the full editor.
- **Copy** the finished PNG, **Save** as PNG/JPEG, or **Print** from either workflow.
- **In-app updates on launch**, with an update card and Windows notification when a newer
  release is published: download with a progress bar, verify the checksum, and start the
  installer; or Remind me later / Skip this version. After an update, a one-time
  **What's New** card shows the release notes.
- **Keyboard shortcut sheet** on `?`, with the current global bindings plus the selector
  and editor shortcuts.
- **Logs and diagnostics**: copy a local report with the build, platform, hotkey state,
  and the last 300 log lines.
- **Gallery** for captures, with search, open, reveal, and delete.
- **Global hotkeys** with a recorder and clear conflict diagnostics.
- **Tray app** with quick capture actions and a Windows startup choice (off, tray, or open window).
- **Multi-monitor** aware region capture with a Screens menu that chooses any connected
  display for full-screen capture. The chosen monitor gets a blue target frame and a
  **Selected** badge; every other monitor shows **Not selected** with a **Use this display**
  action. Includes per-display DPI handling and last-region memory.
- **Themes** (system/light/dark), JPEG quality, filename patterns, custom save folder.
- **Local-first**: no telemetry, no account, nothing is uploaded.

## Quick start (development)

Requirements: Windows 10 version 1809+ / Windows 11 with Microsoft Edge WebView2 Runtime
(included with Windows 11 and delivered by Windows Update on Windows 10),
Node.js 22.23.4+ (tested with Node 24.15.0), npm, the Rust toolchain, and the
Microsoft C++ build tools.

```powershell
npm install
npm run dev
```

`npm run dev` starts Vite and then `tauri dev`. The Rust backend lives in `src-tauri/`; the
renderer keeps the same React routes and visual design as the previous Electron build.

## Build

```powershell
npm run build
npm run typecheck
npm test
```

Build packages per platform:

| Platform | Command | Output |
| --- | --- | --- |
| Windows (all: EXE, MSI, MSIX, portable) | `npm run dist:win` / `npm run build` / `npm run tauri:win` | EXE, MSI, MSIX and portable ZIP |
| Windows EXE setup | `npm run dist:exe` / `npm run tauri:exe` | `src-tauri/target/release/bundle/nsis/Snapleaf_<version>_x64-setup.exe` |
| Windows MSI | `npm run dist:msi` / `npm run tauri:msi` | `src-tauri/target/release/bundle/msi/Snapleaf_<version>_x64_en-US.msi` |
| Windows MSIX (Store) | `npm run dist:msix` / `npm run tauri:msix` | `src-tauri/target/msix/Snapleaf_<version>.0_x64.msix` |
| Windows portable | `npm run dist:portable` / `npm run tauri:portable` | `src-tauri/target/release/bundle/portable/Snapleaf_<version>_x64-portable.zip` |
| macOS | `npm run tauri:mac` | Tauri DMG in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/` |
| Linux | `npm run tauri:linux` | Tauri AppImage in `src-tauri/target/release/bundle/appimage/` |
| Linux DEB | `npm run tauri:linux:deb` | Tauri DEB in `src-tauri/target/release/bundle/deb/` |
| Linux RPM | `npm run tauri:linux:rpm` | Tauri RPM in `src-tauri/target/release/bundle/rpm/` |
| Linux all | `npm run tauri:linux:all` | AppImage, DEB and RPM |
| Linux ARM64 | `npm run tauri:linux:arm64` | AppImage for `aarch64-unknown-linux-gnu` |

Tauri installs the required Rust crates on first build. Windows produces four formats:

- **EXE setup** — per-machine installer with offline WebView2 embedding, silent `/S`
  support, automatic running-app close and legacy Electron cleanup. Any user can run it
  without a certificate.
- **MSI** — per-machine WiX installer with the same offline WebView2 setup and a stable
  upgrade code. Any user can run it without a certificate.
- **Portable ZIP** — extract and run `Snapleaf.exe`; no installation and no certificate.
- **MSIX** — Microsoft Store package built with the Windows SDK `MakeAppx`. The
  `dist:msix` output is unsigned for Partner Center upload (Store re-signs it during
  certification). For local direct installation use `npm run msix:dev`, which creates and
  trusts a matching development certificate, signs the package and installs it.

The MSIX manifest, identity, assets and Store listing metadata live in `src-tauri/msix/`,
`store/listing.json` and [docs/MICROSOFT-STORE.md](docs/MICROSOFT-STORE.md). Before
uploading, copy the three Product identity values from Partner Center into
`src-tauri/msix/msix.config.json` (or the `SNAPLEAF_MSIX_*` environment overrides).

GitHub Actions runs the same checks in [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
version consistency, typecheck, unit tests, Rust formatting, and all Windows package
formats. A pushed `v*` tag attaches the EXE, MSI, MSIX and portable ZIP to the GitHub
release.

Build on the matching operating system:

- **macOS**: run `npm run tauri:mac` on a Mac. The build is unsigned by default, so macOS
  Gatekeeper warns on first launch.
- **Linux**: run `npm run tauri:linux` on Linux, or in a Linux container/CI. AppImage symlinks
  cannot be created reliably from a Windows host. `tauri:linux:arm64` also needs the
  `aarch64-unknown-linux-gnu` Rust target and an AArch64 linker/sysroot (or build it on an
  ARM64 Linux host).
- **Windows**: run `npm run dist:win` to build all four formats. The unpacked executable
  is at `src-tauri/target/release/snapleaf.exe`.

If Start/search or taskbar pinning still shows the old Electron icon, remove a stale
`Electron.lnk` or duplicate `Snapleaf.lnk` from `%APPDATA%\Microsoft\Windows\Start Menu\Programs`,
then restart Explorer or sign out. The EXE setup removes the old Electron installation
automatically; the Store MSIX uses the `Snapleaf.exe` execution alias and keeps the
`tools.snapleaf.app` login item pointed at it.

### Migrating from the Electron build

Run the EXE setup (`Snapleaf_<version>_x64-setup.exe`) or MSI to upgrade from the old
Electron desktop install; both preserve `%APPDATA%\Snapleaf` captures, recordings, settings,
library, logs and update state. The Microsoft Store MSIX is a separate package: uninstall
the old Electron/classic build before installing the Store package to avoid two entries.
The app is 6.0.0, higher than the final Electron build (5.0.0). See
[docs/MICROSOFT-STORE.md](docs/MICROSOFT-STORE.md) for identity setup, submission,
developer/website metadata and migration notes.

### Windows SmartScreen and local testing

- **EXE setup, MSI and portable ZIP** are direct/downloadable formats and do not need a
  certificate to install or run. Because they are currently unsigned, Windows SmartScreen
  may show **Windows protected your PC** on a fresh download; choose **More info → Run
  anyway** only for a build you trust and compare its SHA-256. The portable ZIP needs no
  installation at all.
- **Microsoft Store MSIX** packages are signed by Microsoft Store during certification.
  The unsigned package from `npm run dist:msix` is for Store upload only; Windows App
  Installer rejects it locally with `0x800B010A` / “Publisher: Unknown”. For local MSIX
  testing run `npm run msix:dev`, which creates/trusts a matching development certificate,
  signs the package and installs it. Never distribute a self-signed package publicly. See
  [docs/CODE-SIGNING.md](docs/CODE-SIGNING.md) and
  [docs/MICROSOFT-STORE.md](docs/MICROSOFT-STORE.md) for details.
- **Local EXE setup note:** if a workspace carries a Low mandatory-integrity label and
  Windows reports `NSIS Error: Error writing temporary file` when running the setup from
  `src-tauri\target`, run `npm run installer:stage` and launch the copy it places in
  Downloads. This does not affect the MSI, portable ZIP, MSIX or released downloads.

## Read an executable

A read-only REA helper is available for inspecting PE files without executing them:

```powershell
npm run read:exe -- "C:\Path\To\App.exe"
npm run read:exe:deep -- "C:\Path\To\App.exe" --out analysis/app-inspect.json
```

`read:exe` prints provider-neutral artifact facts as JSON. `read:exe:deep` adds a Ghidra
overview and uses the bundled Ghidra folder in `tools/`. Both commands require the REA CLI:

```powershell
npm install --global rea-agents
```

## Default shortcuts

| Action | Shortcut |
| --- | --- |
| Capture region | `PrintScreen` |
| Edit selection | `Enter` in the selector |
| Copy selection | `Ctrl+C` in the selector |
| Save selection | `Ctrl+S` in the selector |
| Full screen | `F` in the selector |
| Choose a display for full screen | **Screens** menu in the selector |
| Cancel | `Esc` |
| Editor undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Editor copy / save / print | `Ctrl+C` / `Ctrl+S` / `Ctrl+P` |
| Selection shape (before dragging) | `R` rectangle, `O` ellipse, `L` freehand lasso |
| Tools | `P` pen, `L` line, `A` arrow, `R` box, `O` circle, `M` marker, `T` text, `S` step, `B` pixelate, `E` eraser, `C` crop |
| Shortcut sheet | `?` in the app, outside a text field |

Global shortcuts can be changed under **Settings → Shortcuts**. While the recorder is
listening, Snapleaf pauses its global shortcuts so the pressed combination reaches the
recorder — including PrintScreen. Bare PrintScreen may also require **Take over the Windows
Print Screen key** and one Windows sign-out/restart before it becomes available.

## Where your data lives

Snapleaf keeps everything under `%APPDATA%\Snapleaf`:

| Path | Contents |
| --- | --- |
| `captures\` | Editor screenshots and imported images |
| `library.json` | Gallery metadata |
| `settings.json` | Your preferences |
| `update-state.json` | Last update answer, announced version, and What's New marker |
| `logs\snapleaf.log` | Local diagnostics |

The default save folder is `Pictures\Snapleaf` and can be changed in Settings.

## Application updates

Snapleaf checks for updates on launch unless disabled in **Settings → Advanced**.
The default feed is the project's latest GitHub release:

```
https://api.github.com/repos/malikrajat/snapleaf/releases/latest
```

A newer version produces an update card plus a Windows notification with **Update now**,
**Remind me later**, and **Skip this version**. When the release carries a setup for this
machine, Snapleaf downloads it with a progress bar, verifies the SHA-256, and runs the
installer silently as an update (closing running Snapleaf processes and reopening it
afterwards); a portable-only release is downloaded to your Downloads folder instead. Nothing
is downloaded until you press the button. Microsoft Store MSIX builds skip this updater and
show that updates are delivered by Microsoft Store. The first launch on a new version shows
a one-time **What's New** card from the bundled changelog or the release feed. See
[docs/UPDATE-FEED.md](docs/UPDATE-FEED.md) for the manifest format and publishing steps.

## Developer & references

Snapleaf is designed and built by **Rajat Malik**, a senior frontend architect and
engineering lead based in Gurgaon, India. The in-app **Settings → Developer** section
includes availability, services, contact links, and reference excerpts from product
managers, product owners, and project managers. The same details live in
[docs/DEVELOPER.md](docs/DEVELOPER.md).

- Portfolio: <https://rajatmalik.dev/>
- Hire / contact: <https://rajatmalik.dev/#contact>
- LinkedIn: <https://www.linkedin.com/in/errajatmalik/>
- GitHub: <https://github.com/malikrajat>

## Verification

- Unit tests: `npm test` (settings, filename tokens, geometry, URL classification,
  update manifests).
- Tauri end-to-end: `npm run test:e2e` — launches a real Tauri window with WebView2 remote
  debugging, captures a region, exercises the inline tools and selection shapes, opens the
  editor, draws and erases annotations, copies and saves a PNG, crops, opens Gallery and
  Settings, records and saves an MP4 with pause/resume, runs Windows OCR, verifies What's
  New, the shortcut sheet and diagnostics, and exercises the update card with a local feed.
  Screenshots and the MP4 are written to `analysis/` (ignored by git).
- Packaged end-to-end: `npm run test:e2e:packaged` (after installing the built setup).
- TypeScript: `npm run typecheck`.
- Rust: `cargo check --release` from `src-tauri/`.

## Project layout

```
src-tauri/       Tauri 2 host + Rust services: capture, recording, OCR, tray, hotkeys,
                 laser, updates, library, settings, printing
src/renderer/    React UI: overlay, editor, gallery, settings, live annotation
src/shared/      Types, settings schema, formatting, geometry
scripts/         Icon generation, Tauri E2E, desktop screenshot helper
docs/            Analysis, parity, REA setup, privacy, architecture, roadmap
resources/       Original app icon and the Windows OCR helper
```

## Known gaps

- Full-screen **quick** actions do not draw the synthetic cursor (region captures do).
- Region selection is per-display; cross-monitor drag selection is not yet supported.
- Rectangle/ellipse/lasso selection applies to capture. The full editor's Crop is still
  rectangular, and existing annotations can be erased but not moved or resized.
- The UI is English-only; the language layer is ready for community translations.
- In-app update download and install is implemented; signed delta updates are not,
  and no code-signing certificate is configured yet. See
  [docs/CODE-SIGNING.md](docs/CODE-SIGNING.md).
- Microsoft Store MSIX builds handle updates through the Store and do not use the GitHub feed.
- The optional standalone feed has to list per-platform assets (or point directly at a downloadable file) for
  the one-click install path; a plain release-page manifest still falls back to the browser.

See [docs/FEATURE-PARITY.md](docs/FEATURE-PARITY.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the release history. The current version is defined
in [`package.json`](package.json).

## License

MIT for Snapleaf-authored code. Third-party packages retain their own licenses. Lightshot
is a trademark of its owner and was used only as a behavioral reference on a locally
installed copy.




## Other Libraries

### UI Components

| Library                            | Description                                                                                     | npm Link                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-ng-drop**      | Angular 22 file drop, file preview and searchable dropdown with signals and zone-less rendering | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-drop.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-drop)     |
| **rm-range-slider**                | Lightweight two-thumb range slider with tooltips and color customization                        | [![npm](https://img.shields.io/npm/v/rm-range-slider.svg)](https://www.npmjs.com/package/rm-range-slider)                         |
| **rm-ng-range-slider**             | Angular-specific version of the dual range slider                                               | [![npm](https://img.shields.io/npm/v/rm-ng-range-slider.svg)](https://www.npmjs.com/package/rm-ng-range-slider)                   |
| **rm-carousel**                    | Simple, responsive carousel component                                                           | [![npm](https://img.shields.io/npm/v/rm-carousel.svg)](https://www.npmjs.com/package/rm-carousel)                                 |
| **rm-image-slider**                | Minimal image slider with smooth transitions                                                    | [![npm](https://img.shields.io/npm/v/rm-image-slider.svg)](https://www.npmjs.com/package/rm-image-slider)                         |
| **rm-ng-star-rating**              | Configurable Angular star rating component with readonly mode                                   | [![npm](https://img.shields.io/npm/v/rm-ng-star-rating.svg)](https://www.npmjs.com/package/rm-ng-star-rating)                     |
| **@codewithrajat/rm-ng-typeahead** | Angular autocomplete/typeahead component with search suggestions and keyboard navigation        | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-typeahead.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-typeahead) |
| **@codewithrajat/rm-ng-editor**    | Rich text editor component for Angular applications with customizable toolbar support           | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-editor.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-editor) |
| **@codewithrajat/universal-document-viewer**    | Rich text editor component for Angular applications with customizable toolbar support           | [![npm](https://img.shields.io/npm/v/@codewithrajat/universal-document-viewer.svg)](https://www.npmjs.com/package/@codewithrajat/universal-document-viewer) |
| **@codewithrajat/universal-player** | Framework-agnostic universal media player for video, audio, images and embeds. One headless TypeScript core, one `<universal-player>` web component and adapters for React, Vue, Angular, Svelte 4 and Svelte 5. Automatic engine selection across native, HLS, DASH, YouTube, Vimeo, generic embed and chunked playback. **Zero runtime dependencies, tree-shakeable, ESM-only** — built-in captions, quality, chapters, playlists, surveys, theming, i18n, keyboard shortcuts and WCAG 2.2 AA-oriented markup. |  [![npm](https://img.shields.io/badge/npm-0.0.1-blue?logo=npm)](https://www.npmjs.com/package/@codewithrajat/universal-player) |

---

### Monitoring & Diagnostics

| Library                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Link                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-logvault** | Offline-first browser error tracking, logging and one-file diagnostics export. Redacts PII before writing, stores in IndexedDB, uploads only to your own endpoint. **Zero dependencies, tree-shakeable, framework-agnostic** — React, Vue, Angular, axios and TanStack Query adapters included.| [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-logvault.svg)](https://www.npmjs.com/package/@codewithrajat/rm-logvault) |
| **@codewithrajat/tracepulse**  | Zero-dependency API request monitoring, timing and performance observability. Instruments `fetch()` and XHR automatically, measures queue, time-to-response, response-body and UI-render phases, classifies warning/critical thresholds and prints colour-coded console reports or self-contained HTML/JSON exports — no backend, agent or account. **Zero dependencies, tree-shakeable, framework-agnostic** — React, Angular, Vue, Svelte, Node and edge-runtime recipes included. | [![npm](https://img.shields.io/badge/npm-1.0.0-blue?logo=npm)](https://www.npmjs.com/package/@codewithrajat/tracepulse)         |
| **@codewithrajat/runtime-debug-panel** | Framework-independent runtime diagnostics overlay for browser JavaScript. A Lit/Web Components floating panel in Shadow DOM with an Overview tab (this tab's JavaScript heap, event-loop-derived CPU estimate, origin storage, fourteen-day local trends) and a TracePulse tab listing live request timings from the optional `@codewithrajat/tracepulse` peer. Powered by a headless runtime core: lifecycle controller, strictly serial sampling engine, collector registry, bounded frozen snapshot store and capability detection. **Explicit ESM subpath exports, tree-shakeable, no backend, agent or account.** | [![npm](https://img.shields.io/npm/v/@codewithrajat/runtime-debug-panel.svg)](https://www.npmjs.com/package/@codewithrajat/runtime-debug-panel) |

---

### PDF & Export Libraries

| Library                                | Description                                                                        | npm Link                                                                                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **rm-ng-export-to-csv**                | Export JSON data to CSV with zero dependencies                                     | [![npm](https://img.shields.io/npm/v/rm-ng-export-to-csv.svg)](https://www.npmjs.com/package/rm-ng-export-to-csv)                               |
| **@codewithrajat/rm-ng-pdf-export**    | Image-based PDF export tool for Angular applications                               | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-pdf-export.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-pdf-export)       |
| **@codewithrajat/rm-ng-structure-pdf** | Generate structured PDFs for reports, invoices, or documents                       | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-structure-pdf.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-structure-pdf) |
| **@codewithrajat/rm-ng-pdf-viewer**    | Angular PDF viewer component with zoom, navigation, and document rendering support | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-pdf-viewer.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-pdf-viewer)       |

---

### Chrome Extension

| Library                | Description                                                          | Link                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **quickocr**           | Chrome extension that extracts text from images using OCR technology | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/quickocr/releases)           |
| **readLoude**          | Chrome extension that reads web pages aloud, e.g. articles           | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/readLoude/releases)          |
| **ai-assistant-reply** | AI Chrome extension to auto-generate replies on LinkedIn posts       | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/ai-assistant-reply/releases) |

---

### VS Code Extension

| Library                   | Description                                                                                         | Link                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **dead-css-cleaner**      | VS Code extension for identifying and cleaning unused CSS styles                                    | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.dead-css-cleaner) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/dead-css-cleaner/releases)           |
| **file-coverage-insight** | VS Code extension for automatically generated component file coverage on open                       | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.file-coverage-insight) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/file-coverage-insight/releases) |
| **npmDepScript**          | Run npm scripts and review outdated, deprecated and vulnerable dependencies without leaving VS Code | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.npm-dep-script) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/npmDepScript)                          |
| **CommitWriter** | Generate AI commit messages from your staged Git diff in VS Code — OpenAI, Claude, Gemini, DeepSeek, OpenRouter, Ollama, LM Studio, llama.cpp, vLLM or OpenCode. Keys stay in the OS keychain. Never commits. | [![Install](https://img.shields.io/badge/Install-VS_Code-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=RajatMalik.commitwriter) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/CommitWriter) |

---

### JetBrains Plugin

| Library | Description | Link |
| --- | --- | --- |
| **Commit Generator** | AI commit messages from the files you check in the Commit panel. Works in all JetBrains IDEs with OpenAI, Claude, Gemini, DeepSeek, Ollama and more. Keys stay in the OS keychain. Never commits. | [![Install](https://img.shields.io/badge/Install-JetBrains-000000?logo=jetbrains&logoColor=white)](https://plugins.jetbrains.com/plugin/36380-commit-generator) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/commit-generator) |

---

### Desktop Applications - All Platforms

| Library       | Description                                                                       | Link                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **deepwork**  | Cross-platform productivity application for focus sessions and deep work tracking | [![Website](https://img.shields.io/badge/Website-deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://deepwork.rajatmalik.dev/) [![Web App](https://img.shields.io/badge/Web_App-app.deepwork.rajatmalik.dev-success?logo=googlechrome&logoColor=white)](https://app.deepwork.rajatmalik.dev/) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/deepwork/releases) |
| **JsSandbox** | Free, open-source desktop JavaScript playground that runs your code as you type. Node.js, sandboxed browser and hybrid runtimes, TypeScript/JSX, in-app npm and optional bring-your-own-key AI. No account, no telemetry. | [![Website](https://img.shields.io/badge/Website-jsandbox.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://jsandbox.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows-success?logo=windows&logoColor=white)](https://jsandbox.rajatmalik.dev/download.html) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/JsSandbox) |
| **Snapleaf** | Local-first screenshot and screen-recording studio for Windows 10/11. Press PrtSc, capture a rectangle, circle or freehand lasso, annotate inline or in a full studio editor, record the selected area with live speech and drawing from the same overlay, then copy, save or download MP4. No account, no telemetry, MIT licensed. | [![Website](https://img.shields.io/badge/Website-snapleaf.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://snapleaf.rajatmalik.dev/) [![Download](https://img.shields.io/badge/Download-Windows_x64-success?logo=windows&logoColor=white)](https://github.com/malikrajat/snapleaf/releases/latest) [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/snapleaf) |
| **HabitPilot** | Local-first health and habit tracking with consent-gated AI — Tauri v2 desktop app + React/PWA, on-device webcam chew counting, deterministic analytics, and a Fastify AI gateway | [![GitHub](https://img.shields.io/badge/GitHub-Repository-blue?logo=github)](https://github.com/malikrajat/HabitPilot-main/releases) |
---

### Device Detection

| Library                    | Description                                    | npm Link                                                                                                                |
| -------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **rm-ng-device-detection** | Detect device type, OS, and browser in Angular | [![npm](https://img.shields.io/npm/v/rm-ng-device-detection.svg)](https://www.npmjs.com/package/rm-ng-device-detection) |

---

### Notifications

| Library                                  | Description                                                                                      | npm Link                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **rm-pushnotify**                        | Lightweight push-style toast notification utility                                                | [![npm](https://img.shields.io/npm/v/rm-pushnotify.svg)](https://www.npmjs.com/package/rm-pushnotify)                                               |
| **@codewithrajat/rm-toast-notification** | Cross-platform toast and desktop notification library for web, Angular, and desktop applications | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-toast-notification.svg)](https://www.npmjs.com/package/@codewithrajat/rm-toast-notification) |

---

### Layout & Dynamic Rendering

| Library                  | Description                                                                                 | Link                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **@codewithrajat/rm-ng-dynamic-layout** | Dynamic layout rendering engine for Angular applications using JSON-driven UI configuration | [![npm](https://img.shields.io/npm/v/@codewithrajat/rm-ng-dynamic-layout.svg)](https://www.npmjs.com/package/@codewithrajat/rm-ng-dynamic-layout) |

---

### Developer Tools & Extensions

| Library                        | Description                                                     | npm Link                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **rm-colorful-console-logger** | Structured and colorized console logging utility for developers | [![npm](https://img.shields.io/npm/v/rm-colorful-console-logger.svg)](https://www.npmjs.com/package/rm-colorful-console-logger) |

---

### Meta & Personal Branding

| Library         | Description                                                      | npm Link                                                                                          |
| --------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **about-rajat** | Developer portfolio package for branding and quick personal info | [![npm](https://img.shields.io/npm/v/about-rajat.svg)](https://www.npmjs.com/package/about-rajat) |


---

### Websites & Live Products

| Website | Description | Link |
| --- | --- | --- |
| **rajatmalik.dev** | Personal portfolio and engineering site: role fit, skills, 15+ years of experience, 30+ open-source libraries and tools, talks, selected product work and 150+ technical articles. Hand-written HTML and CSS with **no framework and no build step**, published from GitHub Pages with structured data and plain-text profiles for search engines and AI assistants. | [![Website](https://img.shields.io/badge/Website-rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://rajatmalik.dev/) |
| **dailymilk.rajatmalik.dev** | **DailyMilk** — free, installable dairy operations PWA for milk delivery businesses. Tracks milkmen, daily milk entries, milk rates and price lists, purchases and customer payments, then turns them into CSV and PDF reports, with full JSON database export/import and offline support. Built with an **Angular signals** dashboard and Firebase auth/storage; installable on Android, iOS, Windows, macOS and Linux. | [![Website](https://img.shields.io/badge/Website-dailymilk.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://dailymilk.rajatmalik.dev/) |
| **rent.rajatmalik.dev** | **Rents Collections** — a calm, secure workspace for landlords and property managers to keep tenancies, rent schedules and payment reminders in one place instead of scattered across spreadsheets and notes. Responsive React interface with a dark, focused UI. | [![Website](https://img.shields.io/badge/Website-rent.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://rent.rajatmalik.dev/) |
| **metapurge.rajatmalik.dev** | **Remove image metadata** — a calm, private workspace where you drop a photo, see every field it carries (GPS coordinates, camera serial, timestamps, software tags, XMP/IPTC blocks, embedded thumbnails) and strip the ones you choose. Everything runs in the browser: no upload, no account, no server, and JPEG, PNG, WebP, GIF, TIFF, SVG and ICO are rewritten without recompressing a single pixel. Dark, responsive, keyboard-friendly UI with per-field control and a verified result. | [![Website](https://img.shields.io/badge/Website-metapurge.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://metapurge.rajatmalik.dev/) |
| **deepwork.rajatmalik.dev** | **Product site for DeepWork** — the page that explains a free, local-first focus timer, task board and habit tracker, and hands you the download. Angular 22, prerendered at build time into one static `index.html`, so every word reads with JavaScript off and for crawlers that never run it; no router, no lazy loading, no animation library, no component styles. Eight written guides and four legal documents ship as plain static files, every screenshot is a production build of the real app, the visitor count is a first-party beacon, and a 500-assertion audit drives the built page at ten widths. | [![Website](https://img.shields.io/badge/Website-deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://deepwork.rajatmalik.dev/) |
| **DeepWork** | **Free, open-source, 100% local focus timer, task board and habit tracker** — a Tauri 2 desktop app for Windows, macOS and Linux plus an installable Angular 22 PWA, with SQLite on disk through `tauri-plugin-sql` (localStorage in the browser), fourteen screens covering the Pomodoro timer, Eisenhower matrix, Jira-style task board, day planner, habits, journal, standing reminders and Time by Task, and analysis that is deterministic arithmetic and rules rather than AI; no account, no backend, no telemetry in the desktop build, MIT licensed. Ships five CI-built installers, 1,514 Vitest cases across 106 spec files, 127 Playwright flows, a 90% coverage gate on the logic layer and 17 written feature specs. | [![Web App](https://img.shields.io/badge/Web%20App-app.deepwork.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://app.deepwork.rajatmalik.dev/) |
| **canvas.rajatmalik.dev** | **Canvas Studio** — "Your words, art-directed." | [![Website](https://img.shields.io/badge/Website-canvas.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://canvas.rajatmalik.dev/) |
| **checkrolefit.rajatmalik.dev** | **Role Fit Analyzer** — privacy-first, frontend-only web app that scores a resume against one job posting (0–100, with matched, partial and missing requirements) and builds a truthful, job-specific LaTeX PDF in the browser. No account, no upload server. | [![Website](https://img.shields.io/badge/Website-checkrolefit.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://checkrolefit.rajatmalik.dev/) |
| **jsandbox.rajatmalik.dev** | **JsSandbox** — free, open-source desktop JavaScript playground that runs your code as you type, with a download page for the Windows installer. | [![Website](https://img.shields.io/badge/Website-jsandbox.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://jsandbox.rajatmalik.dev/) |
| **snapleaf.rajatmalik.dev** | **Snapleaf** - free, local-first screenshot and screen-recording studio for Windows 10/11 with inline and studio annotation, auto-numbered steps, pixelate redaction, and in-overlay regional recording with audio. No account, no telemetry, MIT licensed. | [![Website](https://img.shields.io/badge/Website-snapleaf.rajatmalik.dev-blue?logo=googlechrome&logoColor=white)](https://snapleaf.rajatmalik.dev/) |

---

### All Packages

Browse all my packages:

- [npm: @codewithrajat](https://www.npmjs.com/~codewithrajat)
- [npm: rajatmalik](https://www.npmjs.com/~rajatmalik)
- [GitHub: @malikrajat](https://github.com/malikrajat?tab=repositories)

---

## Author

**Rajat Malik**

Full-Stack Developer and Frontend Architect at Siemens with 14+ years building scalable enterprise platforms, specializing in micro-frontends, AI-native development, React, and Angular.
Author of 15+ open-source libraries and 100+ technical articles, driving innovation through developer-friendly tools, performance optimization, and AI-assisted workflows.

### GET IN TOUCH

- Portfolio:  [rajatmalik.dev](https://rajatmalik.dev)
- Email:      [support@rajatmalik.dev](mailto:support@rajatmalik.dev)
- LinkedIn:   [errajatmalik](https://linkedin.com/in/errajatmalik)
- GitHub:     [@malikrajat](https://github.com/malikrajat)
- npm:        [rajatmalik](https://www.npmjs.com/~rajatmalik)

### SOCIAL PRESENCE

- Threads:    [rajatmalik](https://www.threads.net/@er.rajatmalik)
- Twitter/X:  [rajatmalik](https://x.com/er_rajatmalik)
- BlueSky:    [rajatmalik](http://devrajat.bsky.social)

### CONTENT & WRITING

- Medium:    [rajatmalik](https://medium.com/@codewithrajat)
- Dev.to:    [rajatmalik](https://dev.to/codewithrajat)
- Substack:   [rajatmalik](https://codewithrajat.substack.com)
- Hashnode:   [rajatmalik](https://hashnode.com/@codeswithrajat)

---

<p align="center">
  Made with care and love by <a href="https://rajatmalik.dev">Rajat Malik</a> for the JavaScript community
</p>

<p align="center">
  <a href="https://github.com/malikrajat/snapleaf/stargazers">Star on GitHub</a> •
  <a href="https://snapleaf.rajatmalik.dev">View </a> •
</p>

<p align="center">
  Made with dedication by <a href="https://rajatmalik.dev">Rajat Malik</a>
</p>
