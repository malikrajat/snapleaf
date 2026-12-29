# Changelog

All notable changes to Snapleaf are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Snapleaf follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **Camera bubble recording permission.** The recording owner can request camera video
  while a session is starting/recording; previously only audio was allowed for the overlay
  and camera video was denied. Permission decisions are isolated in a tested policy module.
- **Stale settings across windows.** Every `SettingsStore` mutation now broadcasts
  `settings:changed`, fixing Home's “Repeat last region” staying disabled after a capture
  and preventing stale Settings windows from overwriting newer capture/recording fields.
- **Settings save race.** Settings saves are serialized and version-checked so an older
  in-flight response cannot overwrite edits made while it was pending.
- **Full-screen actions during a region capture** now close the existing selector session
  first instead of capturing the overlay and leaving a second session active.
- **Update deltas** are streamed under the 1 GB ceiling, capped by the declared output size,
  and written with the exclusive-create helper; reconstructing unbounded output is rejected.
- **PNG saving** runs optimization in a worker thread with bounded `inflateSync`, avoiding
  main-process freezes and decompression bombs.
- **E2E failures** now set a nonzero exit code when renderer errors are captured.
- **Multi-monitor fallback** matches display IDs/labels/sizes instead of silently using
  `sources[0]` for every monitor; ambiguous matches now fail explicitly.
- **macOS tray startup** detects `wasOpenedAtLogin` instead of relying on Windows-only
  login-item arguments.
- **IPC log privacy.** Failed IPC handlers log only redacted allowlisted metadata and byte
  counts, never OCR text, settings values, URLs or image payloads.
- **Local transcription cleanup.** Stale `snapleaf-whisper-*` temp directories are swept;
  zero-byte recordings and unbounded recording metadata are rejected before library add.
- **Recording editor export** tries WebAudio routing before element `captureStream` so
  export audio does not play through speakers where WebAudio can read the media.
- **`snapleaf://` byte ranges** handle suffix ranges (`bytes=-N`) correctly and avoid
  reading capture bodies for HEAD requests.
- **Accessibility:** primary button contrast now meets WCAG AA, modal dialogs trap/restore
  focus and handle Escape, icon/search controls have accessible names, and destructive
  confirmations use an accessible alert dialog instead of `window.confirm`.
- **E2E regressions:** added assertions for repeat-last-region unlocking without restart,
  camera-bubble fake-device permission (no warning), and accessible confirm cancel/Escape.
- **Live update integration test:** local HTTP loopback manifest + checksum + full
  download, and cached-installer delta reconstruction/launch path (spawn mocked), now
  covered by `src/main/updates.integration.test.ts`; loopback HTTP assets are allowed for
  same-origin dev feeds while packaged builds still require HTTPS.
- **Capture overlay shadow:** selected-display inset glow/target ring now uses a neutral
  shadow instead of a blue-tinted one. Packaged E2E starts from a clean profile.
- **Multi-monitor interaction release:** once a region/window/full-screen selection is made
  on one display (or chosen from the Screens menu), overlays on all other monitors are
  hidden and made click-through so their live desktops are visible and usable; clearing or
  redrawing the selection brings all overlays back. E2E asserts only one overlay stays
  visible after selecting a region on a multi-monitor setup.
- Dead code, unused imports/state and the last explicit `any` in the IPC wrapper were
  removed; TypeScript now enforces `noUnusedLocals`/`noUnusedParameters`.

### Changed

- Renderer routes are lazy-loaded per window; prewarmed overlays no longer download the
  editor, Settings, Gallery or live-annotation chunks. Renderer entry bundle dropped from
  ~1.17 MB to ~627 kB with per-route chunks.
- Duplicate reduced-motion CSS block removed; `capture-cursor.ps1` runs with `RemoteSigned`
  consistent with the OCR helper.
- CI now runs `security:fuzz`, `security:scan`, a full dependency audit and packaged fuse
  verification on Linux/macOS; release workflow validates tags, uses read-only permissions,
  and runs security preflight checks.
- `@electron/fuses` is a direct devDependency; `THIRD-PARTY.md` reflects actual
  dependencies (removed stale `qrcode`, added `uiohook-napi` and `@electron/fuses`).
- Updated Electron 45.4.1 → 45.8.2, Vite 8.3.8 → 8.4.6, Vitest 5.1.1 → 5.1.2,
  Playwright Core 1.65.1 → 1.66.1, lucide-react 1.78.0 → 1.96.0, @vitejs/plugin-react
  6.3.0 → 6.4.0 and @types patches; re-verified build, visual, load and E2E suites.

## [8.0.0] - 2026-12-26

### Added

- **Live annotation Phase 2 controls.** Pointer ring around the cursor, click
  effect styles (ring/ripple/dot), per-tool click highlight switches, dim presets
  (0/10/20/30%), toolbar on every monitor, automatic toolbar follow across displays,
  a labeled clickable undo history panel (`Ctrl+H`), remembered last-used tool and
  colors across sessions, auto-clear temporary drawings after a configurable idle
  time, clipboard + Gallery snapshot destination, recording integration for the
  live ink layer, full keyboard navigation (`F6`, arrows, `Enter`/`Space` and
  shortcuts), and a reduced-motion mode for click/laser/reaction animations.
- **Roadmap phase 3: editor, capture and platform workflow.** The full editor now
  supports selecting, moving, resizing and deleting existing annotations; filled and
  rounded shapes; dashed strokes; dim and spotlight overlays; pixelate/blur redaction
  with adjustable strength; rectangle/ellipse/lasso crop with undoable crop history;
  saved colour/width/font presets; and pasting (`Ctrl+V`) or drag-and-dropping images
  as movable patches. Capture adds a 3/5/10-second delay picker (Home and tray), a
  repeat-last-region action, and clipboard image import into the gallery. Linux now
  writes an XDG autostart entry when launch-at-login is enabled, and Settings copy is
  platform-aware on Windows, macOS and Linux.
- **Phase 3 completion across capture, recording, gallery, platform and quality.**
  Capture gains cross-monitor drag selection composited from frozen displays, a
  Windows one-click window picker and window-under-cursor detection, real system
  cursor capture for full-screen quick actions on Windows, and a freeze-frame overlay
  transition. Recording gains camera bubble, cursor emphasis, click highlights,
  post-recording trim, editable/local Whisper captions with explicit language and SRT
  export, timeline highlight annotations, a first-class Gallery Recordings tab and
  improved Linux PipeWire monitor-source detection. Gallery adds multi-select bulk
  export/delete and storage cleanup. Platform work adds portable builds/data mode,
  Windows signing + macOS notarization release workflow hooks, block-delta update
  patches, an offline localization catalog with RTL/CJK font stacks and core-shell
  translations. Quality adds opt-in local crash reports, 8K/long-gallery load tests,
  a high-contrast theme, focus-visible/reduced-motion accessibility CSS and expanded
  E2E recording-editor coverage.
- **Sponsor links and in-app support.** Added `.github/FUNDING.yml`, shared
  `SPONSOR_URL`, a Home footer sponsor button, Settings → About/Developer sponsor
  buttons, and matching README/DEVELOPER sponsor documentation.
- **Security and release verification tooling.** Added `npm run release:check`
  (production audit + typecheck + tests + build), `release:manifest` (SHA-256 update
  manifest generator), `security:scan` (native binary inventory + runtime audit),
  `security:fuzz` (deterministic input fuzzing for data URLs, manifests, captions,
  deltas and settings), `verify:packaged` (Electron fuse/resources verification),
  `test:load` (8K capture + long gallery load smoke test), `update:delta` (block-delta
  patch builder), explicit macOS hardened-runtime entitlements, and release workflow
  preflight, signing/notarization and manifest jobs.
- **Built-in PNG optimizer.** PNG saves now recompress with adaptive row filters and
  maximum zlib compression, keeping the smaller valid PNG instead of relying only on
  Chromium's re-encode. Covered by unit tests (`src/main/png-optimize.test.ts`).
- **Post-7.2 hardening and cleanup.** Updated `node-screenshots` to 0.2.10; removed
  dead 5.x upload/share CSS; refreshed `6-SERIES-VS-5.0.0`, `LIGHTSHOT-ANALYSIS`,
  `RECORDING`, `PRIVACY`, `FEATURE-PARITY`, `ROADMAP`, `ARCHITECTURE`, `TEST-REPORT`,
  `UPDATE-FEED`, `SECURITY-AUDIT` and README documentation; added `docs/RELEASE.md`
  and verification checks for sponsor buttons and release artifacts.
- **Major version 8.** Promoted the accumulated Phase 2/3 and security/release work
  to Snapleaf 8.0.0, including optional local Whisper captions, recordings library,
  portable mode, delta updates, localization foundations and the complete audit
  checklist.

## [7.2.0] - 2026-12-20

### Fixed

- Copying an annotated capture now closes the overlay automatically on displays
  whose Windows display ID is larger than `1e9`. Capture confirmation, frame
  capture, Auto-scroll and display selection now accept the full platform
  display ID range instead of rejecting valid monitors.
- The remembered last selection ("Keep selection") is no longer dropped on
  displays with large Windows display IDs.


## [7.1.0] - 2026-12-20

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


## [7.0.0] - 2026-12-20

### Added

- **Software-level garbage collection.** Snapleaf's app-level resource collector
  complements Chromium's V8/Blink garbage collectors without invoking or
  conflicting with them. It reclaims idle prewarmed overlay renderers, abandoned
  temp recording/OCR/update files, stale permission grants and recomputable
  renderer caches (finished GIF buffers, stitched scroll canvases), at startup,
  under memory pressure, and on demand from **Settings → Advanced → Memory &
  cleanup** with live memory stats.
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

### Changed

- The **pixel eraser** now uses a grid-with-X symbol instead of a slash, making
  it distinct from the line tool. The object eraser keeps the eraser symbol.
- Recording mute is now a labelled **Mute / Muted** control, available in the
  audio panel before recording starts and in the live dock. **Ctrl+M** toggles
  it while recording.
- Hardened renderer sandboxing, navigation locks, strict CSP, per-window IPC
  route authorization, path allowlists and Electron fuses in packaged builds.
- Diagnostics now include a memory summary and the last software cleanup result.

### Fixed

- Released scroll-capture canvases, finished-GIF caches and overlay references
  promptly instead of waiting for garbage collection timing.
- Stopped the laser key-state helper process when the laser is idle.
- Pruned stale display-capture and audio-probe permissions for closed windows.
- Capped live-annotation mirrored documents and recording/import/update payload
  sizes to prevent unbounded memory or disk use.
- Avoided an overlay-release race that could look like a capture failure.

### Security

- Removed the arbitrary-path debug capture IPC and disabled packaged test file
  hooks.
- Restricted `shell.openPath` / `showItemInFolder` to Snapleaf-owned paths.
- Required HTTPS update feeds in packaged builds and a verified SHA-256 checksum
  (re-checked before launch) for in-app installer execution; added exclusive
  temp-file creation, symlink rejection, installer extension allowlists and
  download size limits.
- Validated image data URLs, library metadata, OCR language tags, protocol
  filenames and IPC payloads; hardened logging against injection.
- Updated build-tooling transitive dependencies; `npm audit` reports zero
  vulnerabilities.

## [5.0.0] - 2026-12-10

### Added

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

[5.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v5.0.0
[4.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v4.0.0
[3.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0
[2.1.0]: https://github.com/malikrajat/snapleaf/releases/tag/v2.1.0
[2.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v2.0.0
[1.0.1]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.1
[1.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.0
