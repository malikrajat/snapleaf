# Changelog

All notable changes to Snapleaf are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Snapleaf follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [6.0.0] - 2026-12-15

**Snapleaf 6 is a native rebuild of the app you already use: same interface and
workflow, now lighter, faster and quieter in the background.** The React UI,
routes, visual design and `%APPDATA%\Snapleaf` data are unchanged, but Electron
45, bundled Chromium and Node are gone. Snapleaf now runs on **Tauri 2 + system
WebView2 + Rust**, with screen capture, recording, OCR, hotkeys, live
annotation, tray, printing and updates handled by a native host.

Everything from Snapleaf 5 comes along — the Home dashboard, inline capture
overlay, studio editor, Gallery, Settings, live annotation and presenter tools,
full-page capture, GIF export, offline OCR, regional recording, hotkeys and
in-app updates. The difference is what sits underneath: no bundled browser
runtime, a much smaller install, less RAM and CPU use while capturing or idling
in the tray, and a native Rust path for the heavy work. This release is
intentionally numbered above the last Electron build (5.0.0) so existing
installations receive it through the normal update feed.

### Added

- **A native Windows recording engine.** Windows Graphics Capture, WASAPI
  loopback and Media Foundation now produce H.264/AAC MP4 directly, with
  microphone/system-audio mixing, 48 kHz stereo resampling, pause/resume,
  live level and byte telemetry, and GIF export from the finished recording.
  No browser MediaRecorder, no round trip through the UI process.
- **Native host services.** Screen capture, live annotation and laser,
  global hotkeys, the Print Screen takeover, tray, notifications, clipboard,
  print, OCR and updates now run in Rust instead of Electron's main process.
- **Migration for existing libraries.** Old `snapleaf://capture/...` records
  are normalized on load, and both that host form and
  `http://snapleaf.localhost/capture/...` resolve in the packaged app.
- **An update-safe installer path.** The NSIS setup detects the legacy
  Electron uninstall key, preserves `%APPDATA%\Snapleaf`, and can be launched
  by both the old Electron updater and the new in-app updater.
- **A silent, unattended installer.** The Windows setup accepts `/S`,
  `/silent`, `/quiet` and `/qn` for fully silent installs and uninstalls. It
  stops any running Snapleaf process automatically instead of showing a
  "close the app first" prompt, so Store validation, managed deployment and
  scripted installs need no user interaction. In-app updates run the setup
  silently as an update and reopen Snapleaf afterwards.
- **Offline WebView2 runtime.** The Windows setup embeds Microsoft's offline
  WebView2 Evergreen installer, so first-time installation works without an
  internet connection and without downloading a bootstrapper.
- **A release pipeline and version check.** GitHub Actions checks every versioned
  file, typechecks, runs the unit tests and Rust formatting, builds the Windows
  NSIS setup, and attaches it to the GitHub release for a `v*` tag.
  `npm run version:check` keeps `package.json`, both lock files, Cargo, Tauri
  and the release docs on the same number.
- **A code-signing runbook.** [docs/CODE-SIGNING.md](docs/CODE-SIGNING.md)
  explains the current SmartScreen warning, certificate and cloud-signing
  options, Tauri wiring, and the commands that verify a signed setup.

### Changed

- Desktop host: Electron 45 / Chromium / Node → **Tauri 2 + system WebView2 +
  Rust**.
- **The whole 5.0 feature set is preserved** — live annotation, presenter
  tools, full-page capture, GIF downloads, offline OCR, regional recording,
  the editor and local Gallery all work on the new native host.
- The Windows recorder writes MP4. The Settings **WebM** option records MP4 in
  this build and the dock reports the actual container; the old MediaRecorder
  path is gone.
- The installer is per-machine in `C:\Program Files\Snapleaf`, keeps the
  `tools.snapleaf.app` AppUserModelID, update feed and `%APPDATA%\Snapleaf`
  tree, and removes the previous Electron installation.
- Login startup keeps the existing `tools.snapleaf.app` Run value instead of
  creating a second entry.
- Packaging and platform commands now call `tauri build`; the Electron Vite
  config and `src/main` / `src/preload` trees are removed.
- The renderer keeps the same routes and look, including the Home dashboard,
  capture overlay, editor, Gallery, Settings and live-annotation surfaces.

### Fixed

- **Capture overlays never linger.** Confirm and cancel reset every overlay,
  stale decode callbacks cannot re-show a finished session, and native-shown
  windows hide reliably on Windows, so an old capture overlay no longer stays
  stuck or reappears over the desktop.
- **Home comes back.** Closing Home to the tray and reopening it, or launching
  Snapleaf a second time, now unminimizes/shows the existing window or
  recreates Home instead of leaving an invisible background process.
- **Print opens visibly.** The print window is shown and focused, and printing
  waits for the image to load instead of racing a blank page.
- **Old capture links load.** Both protocol forms work under the packaged CSP,
  and existing library entries keep their files and metadata.
- **Audio stays in sync.** Pause/resume clears stale audio buffers, system
  audio is matched to the selected display, and mute still produces a silent
  AAC track instead of dropping the audio stream.
- **Tray and windows follow the app.** Left-click tray behavior, tooltip
  status, theme changes, and capture hide/restore now use the native host.
- **Updates keep working behind proxies.** GitHub requests send a User-Agent,
  the configured proxy is respected, the downloaded setup is verified when a
  checksum is supplied, and the app exits cleanly after handing it off.
- **Update retries never overwrite a locked setup.** Each download in
  `%TEMP%\snapleaf-update` takes the first free file name (for example
  `Snapleaf-6.0.0-Setup (2).exe`) and waits out short Windows sharing locks, so
  a still-running or antivirus-scanned previous installer no longer fails with
  `EBUSY` / os error 32.
- **No duplicate startup entry.** The installer updates the legacy Run value
  instead of adding a second `Snapleaf` entry.

### Performance and footprint

- **Lightweight app, offline-first setup.** The Snapleaf payload itself is
  about 2.6 MB instead of a bundled Electron/Chromium runtime. The Windows
  setup carries Microsoft's offline WebView2 Evergreen installer so it works
  without internet and skips WebView2 when the machine already has it; the
  installed app and tray footprint stay lean because WebView2 is a shared
  system runtime rather than an Electron stack inside Snapleaf.
- **Lower memory use.** There is no Electron main process or bundled browser
  stack. The UI renders in the shared system WebView2 process, while capture,
  image encoding, OCR, recording, printing and updates stay in native Rust
  memory instead of crossing Node IPC.
- **Lower CPU use at idle.** Tray, hotkeys, windows and timers run in an
  event-driven native host with no Node event loop. Overlays are hidden/released
  after a capture, live-annotation animations stop when idle, and only visible
  effects schedule frames, so Snapleaf sits quietly in the tray.
- **Faster, more responsive capture and recording.** Capture, encoding, OCR and
  recording leave the WebView process and run in the Rust host. The Windows
  recorder encodes natively on its own capture/audio/encoder path, keeping the
  overlay and editor responsive while a recording runs.
- **Starts lighter, loads only what you use.** Snapleaf starts without booting
  Node or a bundled Chromium runtime. Recording, GIF, full-page capture,
  device-enumeration and live-annotation UI remain lazy renderer chunks, so only
  the code needed for the current action loads.
- **Smaller, safer updates.** Nothing downloads until you press **Update now** or
  **Download**; the installer is fetched with progress, verified against its
  SHA-256 when supplied, and retried under a fresh file name if Windows still
  holds the previous setup.

### Security

- The renderer can only navigate within the bundled Snapleaf routes; new
  windows and external navigation are denied.
- Update manifests are restricted to HTTP(S), in-app installers must be HTTPS
  on GitHub release hosts or the feed origin, SHA-256 is verified when
  supplied, and only a file written to Snapleaf's own temp folder is executed.
- There is no telemetry, analytics, account, upload server, or share link.

### Removed

- Electron 45, the preload bridge, `electron-vite`, `electron-builder`, and the
  old main/preload source trees.

### Upgrade notes

- 6.0.0 is a major release; captures, recordings, settings, hotkeys, gallery
  metadata, update state and the update feed are preserved.
- The installer self-elevates for the per-machine upgrade. The old Electron
  updater can still start the downloaded setup (asInvoker manifest + UAC
  relaunch). Running Snapleaf is closed automatically before files are copied.
- The Windows setup now bundles Microsoft's offline WebView2 Evergreen
  installer, so the setup is about 288 MB instead of about 2.6 MB; installing
  no longer needs internet access, and existing WebView2 installations are
  reused. The Snapleaf application payload itself stays about 2.6 MB.
- WebView2's per-profile UI cache (live-annotation toolbar offsets and recent
  color lists) starts fresh; app data is untouched.

## [5.0.0] - 2026-12-10

### Added

- **A visible pause card.** Pausing live annotation now leaves a small
  always-on-top card with **Resume** and **End** buttons and the current
  shortcut, so a paused session no longer looks lost. **Resume** keeps the
  drawing history; closing the card ends the session using the configured
  close behaviour.
- **Drag the annotation toolbar across monitors.** Drag the toolbar grip or the
  collapsed **Annotate** pill anywhere on the virtual desktop and release it at
  the exact spot you want, including on another display. A small drag pill
  follows the pointer across screens; drawings stay on their original displays.
  The monitor button and **Options → Toolbar display** remain available for
  one-click moves.
- **Curved line without an arrowhead.** A curved-line tool joins the straight
  line and curved arrow, so a smooth line no longer has to carry an arrow head.
- **Pause and resume screen recording.** The live recording dock pauses video
  and audio together, freezes the timer and leaves the paused period out of the
  file. Resume continues the same recording; disabled audio stays disabled.
- **GIF downloads.** Choose GIF as the recording format in Settings, or press
  GIF in the ready dock. The finished video is converted locally at 10 fps for
  up to 60 seconds (960 px wide, silent, looping) with progress and cancel.
  The original MP4/WebM remains downloadable from the same dock.
- **Full-page scrolling capture.** Select a page, press the scroll icon, and
  scroll manually or use Auto-scroll on Windows. Snapleaf matches overlapping
  rows and stitches one tall PNG that opens in the editor. See
  [docs/FULL-PAGE-CAPTURE.md](docs/FULL-PAGE-CAPTURE.md).
- **Mute records silence.** The mute button ramps the finished mix to zero
  instead of removing the audio track, so the saved file has a real silent
  audio track. With Mic + system selected, both sources are muted.
- **Live annotation over the running screen.** Press **Alt+Shift+A** to open a
  transparent floating toolbar without freezing, recording or capturing the
  desktop. Pointer mode lets clicks reach the app underneath while drawings stay
  visible. Closing clears the layer. The existing hold-to-laser shortcut still
  works when the layer is closed.
- **Full live drawing set:** select/move/resize/delete one drawing, pen,
  highlighter, pixel and object erasers, laser with line/dot/comet modes, line,
  curved arrow, arrow, rectangle, ellipse, triangle, diamond, numbered steps,
  text with bold/background/outline, sticky notes/callouts, emoji stamps,
  reactions and an eyedropper. Shape fill and dashed strokes are available from
  the style panel and Settings.
- **Live tools around the drawing:** a magnifier lens with a live screen preview
  only while selected, recent colors, a large/custom emoji picker, a collapsible
  toolbar pill, custom per-tool keys, hold-to-temporary pointer/laser/eraser keys,
  Copy snapshot, and Save to Gallery, a PNG/JPEG file, or both.
- **Settings → Live annotation** for the shortcut, default tool, every tool key,
  temporary hold keys, ink and highlighter colors, stroke sizes, text styles,
  note color, shape fill/dashes, emoji, toolbar position, click highlight,
  optional screen dim, magnifier size/zoom and snapshot destination/format.
- **Presenter tools.** A floating stopwatch or countdown (with a large
  countdown display), a spotlight around the active application window, lock
  drawings so clicks pass through, and pause the whole layer without clearing
  it. The system cursor can be hidden, and the timer/spotlight stay out of
  snapshots.
- **A customisable toolbar.** Drag it anywhere, choose top/bottom/left/right,
  scale it, change its transparency, enable compact mode, start collapsed, and
  auto-collapse to the pill after a configurable idle time. Toolbar position is
  remembered per display. Ready-made Teaching, Demo and Review presets switch
  the tool and drawing style in one click. High-contrast mode uses a solid black
  toolbar with yellow active tools.
- **Close behaviour and snapshot folder.** Closing can keep the drawings hidden
  for next time (default), clear them, or ask. Save can go straight to the
  Pictures/Snapleaf folder, open a file dialog, go to the Gallery or both; PNG
  remains the default format.
- **Snapshot handoff and area saves.** Send the screen + drawings straight to the
  full editor, open the system print dialog, or drag a rectangle with **Save
  area** to keep only that part of the composite.
- **DPI-correct, resilient layers.** Each display now has its own transparent
  layer, fixing mixed-DPI offsets. Committed drawings are mirrored in the main
  process so renderer crashes, sleep/resume and display resolution changes
  restore them instead of clearing the canvas. Undo history is capped by steps
  and memory, idle animation stops completely, and only visible dynamic effects
  schedule frames.
- The live annotation main module and renderer page are dynamic chunks loaded only
  on first use, then kept warm for instant reopening. See
  [docs/LIVE-ANNOTATION.md](docs/LIVE-ANNOTATION.md).

### Changed

- The **pixel eraser** now uses a grid-with-X symbol instead of a slash, making
  it distinct from the line tool. The object eraser keeps the eraser symbol.
- Recording mute is now a labelled **Mute / Muted** control, available in the
  audio panel before recording starts and in the live dock. **Ctrl+M** toggles
  it while recording.


## [4.0.0] - 2026-12-09

### Added

- **Offline text extraction in the capture overlay.** Select an area and press
  **Extract text** in the inline action bar. The editable result appears in the same
  overlay so spelling and line breaks can be corrected before copying or saving a
  UTF-8 `.txt` file. Uses the OCR engine built into Windows and its installed language
  packs, with a local Tesseract fallback on macOS/Linux; no image or text is uploaded.
- **Regional screen recording in the existing capture overlay.** Drag a rectangle, press
  Record in the same inline action bar, and record only that area. The selected area stays
  live, the existing annotation tools remain available, and the Hand tool makes the area
  click-through so the app underneath can be used normally. Stop reveals Download in the
  same overlay; no recorder window or preview page opens.
- **Live annotation capture.** Pen, line, arrow, box, circle, text, step, pixelate, eraser,
  colours, undo/redo and clear stay in the existing rail while the recording runs.
- **Lazy recording runtime.** The recorder, audio mixer and device enumeration are
  separate chunks loaded only when Record or the audio menu is used. Taking a screenshot
  or launching Snapleaf never asks for microphone/screen access.
- **MP4 by default, WebM fallback**, with quality (source/1080p/720p), frame rate (30/60),
  microphone/system audio, in-recording mute and microphone switching, and an in-place
  Download dock. Recordings are written to a temp file in one-second chunks so long
  sessions do not sit in renderer memory.
- Recording options now live in **Settings → Capture**: format, quality, fps, audio source,
  download folder, and read-only OS permission status with shortcuts to the platform
  privacy panes.

## [3.0.0] - 2026-12-08

### Added

- **In-app updates.** When a release carries an installer for this computer, the
  update card downloads it with a progress bar, verifies the release checksum, and
  starts the installer. A portable-only release is downloaded to the Downloads
  folder and revealed instead of being run.
- **What's New after an update.** The first launch on a new version shows a
  one-time release-notes card, built from this changelog or the release feed, so
  the features in a release are visible without opening a browser.
- **Keyboard shortcut sheet.** Press `?` anywhere outside a text field, or use the
  Shortcuts button, to see the global, selector, and editor bindings in one place.
  The global rows read the current Settings values.
- **Logs and diagnostics.** Settings → Advanced and About can copy a report with
  the build, platform, Electron version, hotkey state, and the last 300 local log
  lines. Renderer errors now reach the same log as main-process failures.
- **Release hub in About.** Current version, release notes, all releases,
  report-an-issue, source code, website, and author links.

### Changed

- The update checker caches a successful answer for six hours, remembers the
  announced and skipped version across launches, reports when this build is newer
  than the latest release, and compares semantic versions including pre-releases.
- The update card appears on Home, Gallery, and Settings instead of only Home, and
  stays out of the full-screen capture and laser overlays.
- The About page now carries the project and contact links that used to live only
  under Developer.
- `CHANGELOG.md` ships with the app so What's New works offline.

### Fixed

- An automatic update check that fails no longer replaces a good cached answer or
  shows a red error in Settings; a manual check still reports the diagnostic.
- Update notifications are shown once per version rather than on every launch.
- Portable archives are never handed to the operating system as installers.

## [2.1.0] - 2026-12-07

### Added

- The chosen display now gets a blue target frame and a **Selected for full screen**
  badge. Every other display shows **Not selected** with a one-click **Use this display**
  action, so the full-screen target is unambiguous across monitors.
- The **Screens** menu marks the current full-screen target and mutes the remaining
  displays, so the menu and the desktop always agree on which monitor will be captured.
- A persistent status pill keeps the selected display visible while the Screens menu is
  closed.

### Changed

- The full-screen target is now owned by the capture session and broadcast to every
  overlay, so changing displays updates all monitors in one step instead of only the
  display that was clicked.
- The laser overlay now uses a crosshair cursor and suppresses text selection, dragging,
  context menus, and wheel scrolling while its shortcut is held, so it behaves like a
  dedicated drawing surface.
- Laser settings now explain that the overlay claims the pointer only while the shortcut
  is held and hands control back on release.
- The README, architecture notes, and feature-parity table now document the multi-display
  target indicators.
- Bumped the application version to `2.1.0`. The value still comes from
  `package.json` and propagates to the UI, update checks, and packaged artifacts.

### Performance

- Laser rendering stops scheduling animation frames as soon as no visible line remains
  and wakes only on the next stroke, keeping idle CPU flat between drawings.
- The target frame, badges, and menu states are drawn with CSS only; switching the
  full-screen target does not trigger another desktop capture, image resize, or encoder
  pass.
- Display changes reach every overlay through a single broadcast, avoiding repeated
  window lookups and duplicate repaint work on multi-monitor systems.
- The shortcut recorder suspends global input handling only while it is listening, so
  normal Settings use keeps background hook work off.

### Fixed

- Full-screen selection is no longer ambiguous: monitors that are not the target clearly
  show **Not selected** instead of looking active.
- **Use this display** switches the captured monitor without reopening the Screens menu.
- The status pill and display menu no longer overlap, and the picker no longer reports the
  cursor display as the target when another monitor was chosen.
- Drawing with the laser no longer selects text, starts drags, opens context menus, or
  scrolls the app underneath.
- Releasing the laser shortcut during a stroke ends the line cleanly and returns mouse
  input immediately while the line fades out.

## [2.0.0] - 2026-12-07

### Added

- **macOS and Linux releases**: universal macOS DMG, Linux AppImage for x64 and arm64,
  RPM, and DEB packages, with the same capture, annotation, gallery, and laser features
  as Windows.
- A **Screens** menu in the capture overlay lists every connected display. Choosing one
  focuses that monitor and preselects its full screen, while the other overlays clear
  their selection, so full-screen capture works with any number of displays.
- The laser pointer can now be armed with a keyboard shortcut of up to four keys instead
  of a single hold key. Combinations are order-independent and support modifiers,
  F1–F24, letters, digits, navigation keys, and punctuation.
- The Settings shortcut recorder captures and validates whole combinations, shows the
  chord while it is entered, and rejects unsafe single letters or digits.
- Laser shortcuts can be changed without restarting Snapleaf, and existing single-key
  settings migrate automatically.

### Changed

- While the laser shortcut is held, the transparent overlay claims the pointer across
  every display so strokes work over any app. When the shortcut is released, the same
  layer becomes click-through again and normal clicks resume.
- Laser strokes are now driven by global mouse movement instead of requiring a drag, and
  a short pause separates consecutive trails into distinct strokes.
- The laser overlay is created at startup; arming it only toggles visibility and input
  capture, which keeps the first stroke immediate.
- Laser settings now describe the shortcut, the claimed-pointer behavior, and the safety
  rule that a combination must include a modifier, function key, or Insert.
- macOS builds keep the native input-hook prebuilds for both architectures, and Linux
  builds register the desktop entry consistently.
- Bumped the application version to `2.0.0`. The value still comes from
  `package.json` and propagates to the UI, update checks, and packaged artifacts.

### Performance

- Laser activation no longer rebuilds or reloads a window. The layer is created once and
  reused, so arming and releasing the shortcut avoids renderer startup and layout work.
- Global mouse-move handling exits immediately when the laser is not armed, and key
  auto-repeat is ignored, so the input hook stays nearly idle during normal computer use.
- Key lookup and chord validation use constant-time maps and a small fixed-size set,
  keeping the larger shortcut catalog responsive in Settings and in the input hook.
- The laser uses one overlay spanning all displays instead of one window per monitor,
  so memory use and hit-testing stay flat as more screens are connected.

### Fixed

- WSL users no longer hit a permission error while installing dependencies or building
  packages.
- Universal macOS builds no longer omit the input-hook native binary for one architecture.
- The laser layer is hidden before a capture, cannot block or reappear over the selector,
  and stays hidden after a capture restore until its shortcut is held again.
- Closing Settings while recording a shortcut no longer leaves global hotkeys or the
  laser suspended.
- Laser strokes are no longer lost when the focused app captures the mouse or Chromium
  drops pointer events.
- Full-screen display selection now clears the previous monitor's selection before
  preselecting the new one.
- Legacy single-key laser settings keep working after the upgrade to shortcut
  combinations.

## [1.0.1] - 2026-12-07

### Changed

- The application version now comes from `package.json` at build time and is injected
  into every process. The home screen, Settings, About, tray dialog, update checks, and
  packaged artifacts all report the same value, with no hardcoded fallback version.
- Region capture now reads the desktop through the native screen-capture binding on
  Windows instead of Electron's thumbnail pipeline, and shows the display under the
  cursor without waiting for every other monitor. Overlay windows stay warm longer and
  keep full renderer speed while hidden, so the selector appears in a fraction of a
  second instead of after a noticeable delay.

## [1.0.0] - 2026-12-04

The first stable release. This entry consolidates the complete development history
into a single version so every shipped feature is documented under `1.0.0`.

### Added

- Region capture with a multi-monitor aware selector, per-display DPI handling, and
  last-region memory.
- Full-display capture, capture from an existing image, and image import from disk.
- Inline annotation while the selector is still on screen, including pen, line, arrow,
  rectangle, ellipse, marker, text, auto-numbered steps, pixelate, and an
  individual-annotation eraser.
- Rectangle, ellipse, and freehand lasso selection shapes; ellipse and lasso captures
  preserve transparent pixels outside the shape.
- Selection editing with eight resize handles (corners and edge midpoints) and
  drag-to-move.
- Full editor with crop, zoom, fit-to-window, more annotation tools, undo/redo, and a
  checkerboard for transparent areas.
- Per-object eraser that removes only the chosen annotation; undo restores that single
  removal without rolling back unrelated markup.
- Copy the finished PNG, save as PNG/JPEG, and print from either the inline overlay or
  the full editor.
- Gallery for captures with search, open, reveal, and delete.
- Global hotkeys with an in-app recorder, conflict diagnostics, and optional takeover of
  the Windows Print Screen key.
- Tray app with quick capture actions and a Windows startup choice (off, tray, or open
  window).
- Themes (system/light/dark), JPEG quality, filename patterns, and a configurable save
  folder.
- On-launch update checks with an in-app prompt and Windows notification, including
  Download update, Remind me later, and Skip this version.
- Laser pointer overlay with a configurable global shortcut and an animated selection
  border.
- Prewarmed hidden overlay windows for faster repeat captures, with idle overlays released
  after a timeout.
- Configurable GitLab mirroring workflow.
- Read-only REA executable inspection helper (`npm run read:exe` and
  `npm run read:exe:deep`).
- Windows app identity registration: explicit AppUserModelID display name and icon, plus
  stale Start-menu shortcut cleanup during installation.
- Local-first storage under `%APPDATA%\Snapleaf` for captures, gallery metadata,
  preferences, and diagnostics logs.
- Unit tests for settings, filename tokens, geometry, URL classification, and update
  manifests, plus Electron end-to-end harnesses for development and packaged builds.

### Changed

- The inline shape switcher now matches the thin, icon-only, square tool rail and action
  bar instead of using a rounded, labeled pill.
- Inline Save passes the live capture overlay as the native dialog's parent window.
- Capture requests all displays in one desktop-capture call where possible.
- Development and preview builds use a separate AppUserModelID so they cannot collide
  with the installed app.
- Packaged builds ship the `.ico` as an extra resource, and the tray falls back to the PNG
  when the ICO cannot be loaded.
- Consolidated the project version to `1.0.0` across the package metadata, lockfile, and
  in-app About panel.

### Fixed

- Windows Start, search, and taskbar showing "Electron" or the default icon because a
  stale Start-menu shortcut claimed Snapleaf's AppUserModelID.
- Tray icon failing to render when the `.ico` file could not be loaded.
- End-to-end harness failures caused by an inherited `ELECTRON_RUN_AS_NODE` variable and
  single-instance lock contention with an installed copy.
- Inline pen freehand crashes, truncated inline text input, and inconsistent selection
  resize cursors.

### Removed

- The built-in LAN sharing/upload server, share pages, direct image links, QR codes,
  social/email share targets, share shortcuts, and shared-image gallery entries. Snapleaf
  is now fully local-first and uploads nothing.

### Security

- Context-isolated preload bridge with a narrow IPC surface.
- Permission requests are denied by default.
- Update manifests accept only `http` and `https` URLs.
- No telemetry, no account, and no silent downloads or installs.

[6.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v6.0.0
[5.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v5.0.0
[4.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v4.0.0
[3.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0
[2.1.0]: https://github.com/malikrajat/snapleaf/releases/tag/v2.1.0
[2.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v2.0.0
[1.0.1]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.1
[1.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.0
