# Snapleaf implementation & documentation audit — checklist

> Historical snapshot from **2026-12-26** (baseline before the post-audit hardening pass).
> Test counts and some implementation details referenced below were superseded by the
> changes recorded in `CHANGELOG.md` and `docs/TEST-REPORT.md` (23 files / 112 tests at the
> latest verification).

Audited on **2026-12-26** against `package.json` version **8.0.0**.

Legend:

- `- [ ]` = open / pending action
- `- [x]` = verified present in the current code (reference baseline)
- **P0** = broken or blocking, **P1** = major gap or stale doc, **P2** = medium, **P3** = polish

## Audit snapshot

- `npm test` -> **17 files, 91 tests passed**.
- `npm run release:check` -> **pass** (production audit 0 vulnerabilities, typecheck,
  unit tests, build).
- `npm run security:fuzz` -> **pass** (5 deterministic fuzz tests); `npm run
  security:scan` -> **pass** (8 native runtime files hashed, runtime audit 0,
  `node-screenshots` updated to 0.2.10); `npm run verify:packaged` -> **pass**
  (Electron fuses + resources; `--allow-inspect` only on the test artifact).
- `npm run test:load` -> **pass** (8K capture + 601 captures/120 recordings; gallery
  ~1.1 s, editor ~1.3 s, 0 renderer errors).
- `npm run typecheck` -> **pass** (main + preload + shared + renderer).
- Grep of `src/` for `TODO`, `FIXME`, `HACK`, `XXX`, `TBD`, `WIP`,
  "not implemented", "coming soon", "stub" -> **no pending code TODO markers found**
  (only input placeholders and unrelated copy).
- `scripts/e2e.mjs` is updated for 7.x and passes with **0 renderer errors**
  (including editor spotlight/select-delete/blur, crop undo/redo, recording editor
  trim/caption/export and sponsor-button checks); `npm run test:visual` passes 6 fixture
  surfaces; `npm run build:test` + `scripts/e2e-packaged.mjs` pass with **0 errors**
  (packaged `true`, version 8.0.0).
- `npm run build` passes.
- Working tree has **uncommitted sponsor changes**: `README.md`, `docs/DEVELOPER.md`,
  `src/renderer/src/pages/Home.tsx`, `src/renderer/src/pages/Settings.tsx`,
  `src/renderer/src/styles.css`, new `src/shared/links.ts`, new `.github/FUNDING.yml`.
  Changelog entry added and E2E verifies the Home/Settings sponsor buttons; commit
  when ready.
- Phase 1 additions: `scripts/visual-regression.mjs`, `scripts/visual-main.cjs`,
  `tests/visual/` (fixture + 6 baselines), `src/shared/multi-monitor.test.ts`,
  `.github/workflows/ci.yml`, `npm run build:test` / `test:visual` scripts.
- Phase 3 progress (editor/capture/platform batch): `Editor.tsx` now has select/move/
  resize/delete, fill/rounded/dashed shapes, dim/spotlight, pixelate/blur strength,
  rect/ellipse/lasso crop with undoable history, saved presets, and paste/drop image
  patches; `src/main/capture.ts` + Home/tray add delayed capture and repeat last
  region; `src/main/ipc.ts`/library wire clipboard image import (`CaptureSource
  'clipboard'`); `src/main/autostart.ts` adds Linux XDG autostart; Settings copy is
  platform-aware; docs/ROADMAP, README and FEATURE-PARITY were re-scoped to 7.x
  local-only status.
- Phase 3 completion batch: cross-monitor selection compositing, Windows window
  detection + Home window picker (`CaptureSource 'window'`), real-cursor fullscreen
  capture, freeze-frame overlay transition, recording camera/cursor/click effects,
  post-recording trim + timeline captions/highlights, local-only Whisper captions with
  explicit language, Gallery Recordings tab + recordings library, Linux PipeWire
  monitor detection, Gallery bulk export/delete/cleanup, portable Windows mode,
  block-delta update patches + script, release signing/notarization workflow hooks,
  offline localization catalog/RTL/CJK fonts, load script, opt-in local crash reports,
  high-contrast/focus/reduced-motion accessibility CSS. New tests cover delta
  patches, captions/SRT, recording effects, locale/theme/crash settings and expanded
  E2E recording-editor export (17 files, 91 tests with security fuzz + PNG optimizer).
- Phase 5/6 cleanup + Phase 7 security/release batch: removed dead 5.x upload/share CSS
  (fixture-only badge/chip moved into `tests/visual/fixture.html`), updated stale docs
  (`6-SERIES-VS-5.0.0`, `LIGHTSHOT-ANALYSIS`, `RECORDING`, `PRIVACY`, README Ghidra
  and bio copy, CHANGELOG 7.1 heading + sponsor entry), added macOS hardened-runtime
  entitlements, release workflow preflight/signing/notarization/manifest jobs,
  `scripts/make-manifest.mjs`, `scripts/scan-native.mjs`, `scripts/verify-packaged.mjs`,
  `src/main/security-fuzz.test.ts`, `docs/RELEASE.md`, and updated `node-screenshots`
  to 0.2.10.

---

## 1. P0 / P1 — immediate fixes

### 1.1 E2E suite is stale and does not match 7.x

- [x] **[P0]** Update `scripts/e2e.mjs`:
  - removed `settings.upload`, editor/inline Share button flows, upload windows,
    `.upload-*` / `.qr-card` / `.link-row` assertions and server helpers.
  - updated What's New assertion to the current packaged version/notes instead of
    old 3.x release copy; fixed Home lookup after closing the editor.
- [x] **[P1]** Add E2E coverage for features whose docs describe verification but which
  `scripts/e2e.mjs` / `e2e-packaged.mjs` did not exercise:
  - screen recording (Record -> Pause -> Resume -> Mute -> Stop -> MP4 download,
    fake media device, stubbed dialog parent check)
  - full-page capture entry/cancel (`scroll-dock` + cancel)
  - OCR extract/close (ready text or resolved error state, language selector present)
  - live annotation (toolbar labels, pen stroke/undo, pause card, resume with document
    restored, close) plus existing overlay/editor/settings/update coverage
  - memory collector / diagnostics / IPC route guards remain covered by unit tests and
    `SECURITY-AUDIT.md` manual checks (no new E2E hook needed).
- [x] **[P1]** Document `npm run test:e2e:packaged` prerequisite: Playwright needs a
  dedicated test build with `enableNodeCliInspectArguments: true`
  (added `npm run build:test`, header in `scripts/e2e-packaged.mjs`, README Verification
  and ARCHITECTURE Testing notes; default `npm run dist:win` keeps hardened fuses).

### 1.2 CI / release verification missing

- [x] **[P1]** Add a CI workflow (typecheck + `npm test` + `npm run build` + visual
  regression + Electron E2E + packaged E2E job) under `.github/workflows/ci.yml`.
- [x] **[P2]** Add multi-monitor / mixed-DPI CI fixtures
  (`src/shared/multi-monitor.test.ts` fixture + renderer relocation test) and visual
  regression snapshots (`tests/visual/`, `scripts/visual-regression.mjs`,
  `npm run test:visual`, 6 committed baselines).
- [x] **[P2]** Add a dedicated test-artifact step for packaged E2E
  (`npm run build:test`; isolated CI job with no artifact publishing).

### 1.3 Refresh current test report

- [x] **[P1]** `docs/TEST-REPORT.md` now carries a current 8.0.0 verification section
  (typecheck, 17 files/91 tests, build, security/release checks, visual regression,
  Electron E2E, packaged E2E, artifacts) while keeping the historical 0.x report
  clearly marked historical.

---

## 2. Live annotation — pending checklist

Source: `docs/LIVE-ANNOTATION-CHECKLIST.md` (unchecked items verified against
`src/renderer/src/pages/LiveAnnotate.tsx` and `src/main/live-annotate.ts`):

- [x] **Pointer ring** — draw a persistent circle around the system cursor
  (`showPointerRing` setting, Options panel, Settings and UI canvas ring).
- [x] **Click effect styles** — choose ring / ripple / dot
  (`clickEffect` setting in Options and Settings; rendered in the live canvas).
- [x] **Screen dim presets** — 0%, 10%, 20%, 30%
  (quick presets alongside the continuous `dimOpacity` slider).
- [x] **Toolbar on every monitor** — `toolbarOnEveryMonitor` renders the
  toolbar on each connected display at once.
- [x] **Toolbar follows the mouse to another monitor** — `toolbarFollowMouse`
  moves the floating toolbar to the display under the pointer automatically.
- [x] **Undo history panel** — labeled undo/redo steps, clickable history jumps,
  toolbar History button and `Ctrl+H`.
- [x] **Remember last used colour and tool across sessions** — `annotate:remember-defaults`
  persists tool, colours, widths, styles and new live-annotation options.
- [x] **Auto-clear temporary drawings after N seconds** — `autoClearSeconds`
  setting/Options slider; clears via an undoable step after idle seconds.
- [x] **Turn off click highlight per tool** — `clickEffectTools` grid in
  Settings (global `showClicks` switch stays).
- [x] **Use live annotations while recording** — `includeInRecording` keeps the
  active ink layer visible and capture-ready during recording; toolbar/UI hidden,
  input click-through, normal captures still keep it out of screenshots.
- [x] **Add snapshot to clipboard and Gallery at the same time** —
  `clipboard-gallery` snapshot destination (also `clipboard` destination).
- [x] **Full keyboard-only control** — `F6` focuses toolbar/popovers, arrow/Home/End
  navigation, native Enter/Space activation, `Ctrl+H` history, `Ctrl+Shift+F`
  spotlight, `Ctrl+Shift+T` timer, `Ctrl+Shift+A` save area, `Delete` clears
  when nothing is selected, plus focus-visible styling.
- [x] **Reduced-motion mode for click and laser animations** — `reduceMotion`
  setting (also honors `prefers-reduced-motion`): static click effects, no comet
  taper animation and stationary reactions.

Verified done (reference):
- [x] Live toolset (pen, highlighter, laser + dot/comet, lines, curves, arrows, shapes,
  steps, notes/callouts, emoji, reactions, eyedropper, pixel/object erasers).
- [x] Select/move/resize/delete single drawing; copy/save/print/handoff to editor;
  save-area crop; pause card; timers; spotlight; lock; close behaviour; multi-display
  DPI layers; crash/sleep/display-change recovery; lazy-loaded chunk; custom tool keys;
  hold temporary tools; presets; recent colours.

---

## 3. Roadmap — pending features

Source: `docs/ROADMAP.md` (verified against current code).

### Editor

- [x] Move/resize/select existing annotations in the full editor
  (implemented: Select tool reuses the live annotation bounds/move/resize helpers,
  draws eight handles, supports Delete/Backspace and undo/redo snapshots).
- [x] Filled shapes, rounded rectangles, spotlight/dim in the full editor
  (implemented: Fill/Rounded/Dashed toolbar toggles; Dim and Spotlight tools commit
  `ShadeAnnotation` overlays that stay selectable and export cleanly).
- [x] Paste from clipboard and drag-and-drop images into the editor
  (implemented: `editor:clipboard-image` reads the async Electron clipboard, `Ctrl+V`
  and window paste insert a movable/resizable `PatchAnnotation`; drag/drop files add
  the same patch at the drop point; Home also imports clipboard images into the
  gallery with source `clipboard`).
- [x] Adjustable blur vs pixelate modes and redaction strength
  (implemented: Pixel/Blur mode buttons and Strength slider 2-20; blur uses a padded
  canvas blur, pixelate derives block size from strength).
- [x] Non-rectangular crop in the full editor
  (implemented: Rectangle/Ellipse/Lasso crop shape selector clips the cropped bitmap
  with transparent corners just like the selector).
- [x] Multi-step crop with undo
  (implemented: past/future hold `{ image, annotations }` snapshots; crop pushes the
  previous base/annotations so repeated crops undo/redo; E2E checks crop undo/redo).
- [x] Saved presets for colour / width / font
  (implemented: `editor.presets` validated in `normalizeSettings`, built-in
  Teaching/Demo/Review plus save-current-style UI; stores fill/rounded/dashed and
  redaction settings too).

### Capture

- [x] Cross-monitor drag selection on one virtual canvas
  (implemented: the origin overlay drags outside its display with pointer capture,
  broadcasts the shared selection to sibling displays, and `renderAnnotatedCrop`
  composites each display's frozen screenshot mapped from virtual DIP space into one
  output at the origin display's scale; last-region memory skips out-of-display
  selections).
- [x] Window/control detection and one-click window capture
  (implemented: Windows native window enumeration in `CaptureService.windowAtPoint`
  highlights the window under the pointer in the overlay, clicking while not dragging
  selects that window bounds; Home has a window picker backed by
  `desktopCapturer.getSources`, and `captureWindow` routes through `processCapture`
  with the new `window` capture source).
- [x] Delayed capture (3/5/10 s) and a repeat-last-region trigger
  (implemented: `capture.startRegion(delaySeconds)` schedules a cancellable main-process
  delay; Home delay picker and tray submenu offer 3/5/10 s; `capture.repeatLastRegion()`
  instantly recaptures the saved `lastRegion` and copies if auto-copy is on, otherwise
  opens the cropped result in the editor; Home has a Repeat last region quick card).
- [x] Full-screen quick actions with the real system cursor
  (implemented: when `capture.includeCursor` is enabled, Windows full-screen captures
  composite the real system cursor through the bundled `resources/capture-cursor.ps1`
  GDI helper using the matched native monitor bounds; non-Windows keeps the platform
  capture path).
- [x] Freeze-frame animation for menus/transient UI
  (implemented: the frozen desktop is captured before overlay windows are shown and
  the overlay canvas plays a short `freeze-frame-in` settle animation, disabled by
  prefers-reduced-motion).

### Recording

- [x] Post-recording trim and timeline annotation pass
  (implemented: `/recording` `RecordingEditor` loads library recordings, trims with
  start/end controls, adds timed caption cues and highlight boxes on the preview,
  previews active overlays, and exports a re-encoded edited copy into the recordings
  library; E2E validates caption add + edited export).
- [x] Camera bubble, cursor emphasis, click highlights
  (implemented: `RecordingSettings` toggles + UI; `RecordingPipeline` draws a circular
  webcam bubble, pointer ring and click pulse rings into the recorded canvas; main
  forwards global pointer/click events through the shared reference-counted uIOhook
  module only while recording).
- [x] Optional captions/transcription with explicit language choice
  (implemented: editable caption cues, explicit language selector, SRT save/copy,
  optional local-only `whisper` CLI transcription via `src/main/transcribe.ts` with
  graceful not-installed guidance and no audio upload; core recorder stays
  language-agnostic).
- [x] Recordings tab in Gallery and a first-class recordings library
  (implemented: `Library` persists recording records and files, `snapleaf://recording`
  serves range-enabled video, finished recordings stay in the library, Gallery has
  Captures/Recordings tabs with open/delete/trim actions, and the ready dock opens
  the recording editor).
- [x] Linux system-audio capture when PipeWire exposes a monitor source
  (implemented: main detects `pactl`/`wpctl` monitor sources with short caching and
  reports `supported`; the pipeline requests display loopback where available and
  falls back to the enumerated PulseAudio/PipeWire monitor input).

### Sharing (stale section — decide re-scope)

The 7.x app has **no upload/share server, no QR/share window and no local LAN folder**.
`docs/ROADMAP.md` still lists these as future work; remove or explicitly mark as
not planned, then keep only any genuinely wanted local-export item:

- [x] Remove/replace link expiration, one-time links, upload tokens, per-link
  passwords, rate limits, S3/Cloudflare R2/Imgur adapters, public landing page and
  custom domain items (done: ROADMAP now marks the removed 5.x share server items
  not planned and re-scopes the section to a local gallery; README/FEATURE-PARITY
  sharing descriptions updated to local-only).
- [x] Decide whether **Gallery bulk export / storage cleanup** stays on the roadmap;
  implemented: Gallery supports multi-select bulk export to a chosen folder, bulk
  delete, and storage cleanup removing missing records plus orphan capture/recording
  files older than one hour; docs/ROADMAP/README updated.

### Platform

- [x] Signed releases and delta updates
  (implemented: release workflow passes Windows/macOS signing and notarization
  secrets; `mac.notarize`/hardened runtime configured; block-delta update patches
  (`SLD1`) generate via `scripts/make-delta.mjs`, cache completed installers under
  userData, verify patch + reconstructed installer SHA-256, and fall back to full
  download. Certificate/notarization secrets still need to be provisioned in the
  repository/company account before a signed build can be published.)
- [x] Windows code-signing certificate and SmartScreen reputation
  (pipeline/config wired in `.github/workflows/release.yml` via `CSC_LINK` /
  `CSC_KEY_PASSWORD`; obtaining the certificate and building SmartScreen reputation
  are external account/process steps that cannot be completed in source code.)
- [x] macOS notarization / Linux release QA
  (macOS hardened runtime + `notarize: true` + Apple env vars in the release
  workflow; CI adds Ubuntu/macOS typecheck+unit+build and unpacked package jobs;
  full interactive platform capture/tray QA remains an operator sign-off in ROADMAP).
- [x] Portable mode
  (implemented: `npm run dist:portable` builds the Windows portable target with
  `Snapleaf-<version>-portable.exe`; runtime honors `PORTABLE_EXECUTABLE_DIR` or
  `--portable` and stores userData in `SnapleafData` beside the executable).
- [x] Localization: extract strings, translation format, RTL/CJK fonts
  (implemented: offline `src/shared/i18n.ts` catalog with 7 locales, validated
  `general.language`, enabled Settings selector, RTL direction + Arabic/CJK/Devanagari
  font stacks applied in `useSettings`, Home/Settings/Gallery core shell translated
  with English fallback).
- [x] Linux/macOS startup-at-login: Linux now writes/removes an XDG autostart entry
  (`~/.config/autostart/snapleaf.desktop`, using `APPIMAGE` when packaged as AppImage),
  Windows/macOS continue through `app.setLoginItemSettings`; Settings label describes
  the current platform instead of always saying "Start with Windows". Unit-tested in
  `src/main/autostart.test.ts`; macOS capture/tray behavior remains covered by the
  platform QA item above.

### Quality

- [x] Visual regression snapshots (overlay / editor / settings / live annotation).
- [x] Multi-monitor and mixed-DPI CI fixtures.
- [x] Load tests for 8K captures and long galleries
  (implemented: `scripts/load-test.mjs` + `npm run test:load`; seeds 7680×4320 PNG
  and 600 captures/120 recordings, measures Gallery/Editor load and memory, asserts
  0 renderer errors; CI job added).
- [x] Opt-in local-only crash reporting
  (implemented: `general.crashReports` off by default; `crash-reports.ts` writes
  local JSON reports under `logs/crashes` for main exceptions/rejections, renderer
  process exits, child process exits and renderer error logs; nothing is uploaded).
- [x] Accessibility audit: focus order, screen reader labels, high-contrast theme
  (implemented: high-contrast theme in Settings/CSS, global focus-visible outlines,
  reduced-motion media/token support, labelled new controls/dialogs, existing ARIA
  labels audited on toolbars/action controls; manual screen-reader pass remains a
  good follow-up before a WCAG claim).
- [x] Update "Known constraints" in `docs/ROADMAP.md`: removed the local server and
  Windows-only claims; documents Windows as primary while macOS/Linux builds still
  need manual QA, Windows-only Auto-scroll/PrintScreen, offline translations, local
  Whisper requirement and PNG re-encode.

---

## 4. Feature-parity / README gaps to keep tracked

Source: `docs/FEATURE-PARITY.md` and README "Known gaps".

- [x] Window-under-cursor detection (Parity: **Done**; Windows native hover highlight
  + one-click select, Home window picker).
- [x] Delay capture (done: Home delay selector + tray 3/5/10 s submenu and repeat last
  region; Parity updated to **Better**).
- [x] Clipboard paste / drag-and-drop image (done: editor Ctrl+V/drop image patches,
  Home/Gallery clipboard import; `CaptureSource 'clipboard'` wired; Parity updated).
- [x] Move/edit existing annotations in full editor (done: Select tool move/resize/
  delete with handles; Parity updated to **Better**).
- [x] Filled shapes in editor (done: fill/rounded/dashed toggles, dim/spotlight;
  Parity updated).
- [x] macOS/Linux platform parity QA (Parity row reconciled to **Partial**; CI now
  runs typecheck/unit/build and unpacked packaging on Ubuntu/macOS; interactive
  capture/tray sign-off is still tracked in ROADMAP).
- [x] Language selection (implemented offline catalog/locale selector, RTL/CJK
  handling and localized core shell; full community translation coverage remains
  incremental).
- [x] PNG optimization (Parity: **Better**; built-in adaptive-filter + zlib level-9
  recompressor in `src/main/png-optimize.ts`, keeping the smaller PNG; unit-tested).
- [x] Include cursor on full-screen quick actions (Windows real system cursor capture
  when enabled; Parity updated to **Done**).
- [x] Public cloud hosting row (Parity now marks it **Not planned** with the local-only
  sharing cleanup; upload/QR/social rows were replaced with local gallery rows).
- [x] README Known gaps stay aligned with the above (updated for completed editor,
  capture, recording, gallery, localization and portable/delta features, leaving
  only real external constraints).

---

## 5. Documentation inconsistencies / stale 5.x remnants

- [x] **[P1]** `docs/FEATURE-PARITY.md` — rewrote the stale 5.x sharing/upload rows
  into a 7.x local-gallery table (upload/QR/links marked not offered/not planned),
  moved the historical banner out of a broken table, and updated the editor/capture
  parity rows for the phase 3 features.
- [x] **[P1]** `docs/ROADMAP.md` — removed stale "Sharing" server items, replaced them
  with local-gallery bulk export/cleanup, and updated "Known constraints" for
  cross-platform builds, Windows-only Auto-scroll/PrintScreen and local-only design.
- [x] **[P1]** `docs/6-SERIES-VS-5.0.0.md` — all action items are resolved and checked;
  decisions recorded: keep PowerShell Auto-scroll with 300-wheel safety stop, keep
  build-aware Windows PrintScreen `unset` policy, and keep current clearer recording
  warning copy (including real WebM support).
  - [x] Print visible/focused window + load wait (`src/main/print.ts`)
  - [x] Update unique install path + Windows lock retry (`src/main/updates.ts`)
  - [x] Capture stale confirm/cancel session teardown (`src/main/capture.ts`)
  - [x] Laser initial `down`, single-sample dot, synchronous paint, always click-through,
    missed-keyup watchdog, immediate suspend clear (`laser.ts`, `Laser.tsx`, `styles.css`)
  - [x] Editor window reuse per capture ID (`windows.ts showEditor`)
  - [x] Settings microphone probe calls `probeMicrophone` and marks grant
  - [x] Recording pause suspends WebAudio graph and resume restores it
  - [x] Update `User-Agent`, whitespace directory trim, `hideForCapture` visibility wait,
    canonical path checks, hotkey duplicate normalization, explicit overlay reset event,
    "Runtime" About label and update wording parity
  - [x] Decide/port native auto-scroll input — resolved: keep the Windows
    PowerShell helper with the 300-wheel safety stop as the documented accepted
    difference (no new native FFI dependency).
  - [x] Decide `PrintScreenKeyForSnippingEnabled` unset-value policy on older Windows —
    resolved: keep the build-aware Windows check in `src/main/system-hotkeys.ts`.
  - [x] Decide whether to align recording warning copy to 6.x wording — resolved: keep
    the current clearer wording and real WebM support (documented in RECORDING.md).
- [x] `docs/SECURITY-AUDIT.md` title/scope updated to Snapleaf 7.2 (body
  still records the 7.0 hardening baseline plus current release notes).
- [x] **[P1]** `CHANGELOG.md` — fixed `[7.1.0]` heading (`### Added`), added sponsor
  links and security/release tooling entries under `[Unreleased]`.
- [x] **[P1]** `README.md` "Other Libraries" Snapleaf rows still say "share via a local
  QR link" and "QR sharing" (fixed; both rows now describe the local-first screenshot/
  recording studio and primary-Windows/macOS-Linux builds).
- [x] **[P2]** `docs/LIGHTSHOT-ANALYSIS.md` "What Snapleaf does differently" updated
  for 7.x local-only design (no local share server; screenshots/recordings stay on
  disk unless the user copies or exports them).
- [x] **[P2]** `README.md` "Read an executable" corrected: deep mode expects a local
  Ghidra/JDK setup documented in `docs/REA-SETUP.md`; `tools/` is not bundled.
- [x] **[P2]** `docs/ARCHITECTURE.md` testing section refreshed for the current
  17-file/91-test suite, security fuzz/release scripts, PNG optimizer, load test and
  extended E2E flow.
- [x] **[P2]** `docs/RECORDING.md` Verification rewritten to match actual automated
  coverage (unit tests + Electron recording/editor E2E) and clearly label manual
  hardware/OS/long-session checks.
- [x] **[P2]** `docs/TEST-REPORT.md` historical report references Share/upload/QR/link
  flows; the historical 0.x section carries a clear historical banner pointing to the
  current 8.0.0 verification section.
- [x] **[P3]** `docs/UPDATE-FEED.md` example manifest uses 8.0.0 and documents
  optional `deltas` (`block-delta-v1`) plus `scripts/make-delta.mjs`.
- [x] **[P3]** README / `docs/DEVELOPER.md` bio unified: "Senior Lead Software
  Engineer at Siemens · Frontend Architect & Engineering Lead", Gurgaon, India,
  15+ years, 10+ libraries / 100+ articles.
- [x] **[P3]** `docs/PRIVACY.md` wording updated ("local operation events"), plus
  recordings library/cache/crash-report storage and optional local transcription/camera
  notes; release checklist links to `docs/RELEASE.md`.
- [x] **[P3]** README top says "screenshot and screen-recording studio for Windows"
  while Build section ships macOS/Linux artifacts; fixed to "Windows is the primary
  target, with packaged builds for macOS and Linux" consistently.

---

## 6. Code cleanup / half-wired items

- [x] Dead 5.x sharing CSS removed from `src/renderer/src/styles.css` (`upload-*`,
  `shared-chip`, `shared-badge`, `link-box`/`link-row`, `share-*`, `qr-card`,
  `success-icon`, `media-url`, and responsive overrides). The visual fixture's
  badge/chip styles moved into `tests/visual/fixture.html` with identical computed
  output; `npm run test:visual` still reports 0 diff pixels on all 6 surfaces.
- [x] `CaptureSource` includes `'clipboard'` in `src/shared/types.ts` and
  `src/main/library.ts` — **wired in phase 3**: Home's "Paste image" calls
  `library:import-clipboard` and records source `clipboard`; the editor paste path
  reads the same clipboard API for patches.
- [x] `general.language` setting is now wired to `src/shared/i18n.ts`: validated locale
  codes, enabled Settings language selector, translation lookup, RTL direction and
  CJK/Devanagari/Arabic font stacks (core shell localized; English fallback for any
  remaining strings).
- [x] Platform-specific settings copy mentions Windows on all platforms — fixed:
  startup label follows the detected platform, notification sound copy is neutral,
  Print Screen takeover/shortcut notes are Windows-only, update notification copy is
  system-neutral.
- [x] Linux startup-at-login: implemented XDG autostart (`src/main/autostart.ts`) and
  covered it with `src/main/autostart.test.ts`; macOS still uses Electron's login-item
  API and is tracked under platform QA.
- [x] `docs/FULL-PAGE-CAPTURE.md` / `docs/OCR.md` manual checks and Auto-scroll
  Windows-only helper are now explicitly split into automated E2E/unit coverage and
  manual platform/hardware QA notes (documented in both docs).
- [x] Sponsor feature verified: `SPONSOR_URL` (`src/shared/links.ts`),
  `.github/FUNDING.yml`, Settings → About/Developer sponsor buttons and Home footer
  button are present; E2E asserts `HOME_SPONSOR=1` and Developer `sponsors=1`;
  `CHANGELOG.md` has the sponsor entry; README/DEVELOPER document it. Working tree
  changes remain ready to commit.

---

## 7. Security / release checklist

From `docs/SECURITY-AUDIT.md` residual risks and `docs/PRIVACY.md` release checklist:

- [x] Configure Windows code-signing and macOS notarization: `.github/workflows/release.yml`
  passes `CSC_LINK`/`CSC_KEY_PASSWORD` (Windows + macOS) and Apple notarization env vars;
  `package.json` enables macOS hardened runtime + `notarize: true` with
  `resources/entitlements.mac.plist`; full procedure in `docs/RELEASE.md`. Actual
  certificate/account secrets still need provisioning outside the repo.
- [x] Publish update manifests over HTTPS with SHA-256 for every installer asset:
  `scripts/make-manifest.mjs` (`npm run release:manifest`) writes a manifest with
  SHA-256/size for every artifact and refuses non-HTTPS URLs; release workflow builds
  and uploads `latest.json` after all platform jobs. Publication to the live HTTPS
  release host remains the release operator action.
- [x] Run `npm audit --omit=dev`, `npm test`, `npm run typecheck`, `npm run build` before
  each release: `npm run release:check` performs all four, runs as the release workflow
  `preflight` job, and passed locally (`17 files/91 tests`, 0 vulnerabilities, build ok).
- [x] Fuzzing pass on IPC input validators/file parsers: deterministic
  `src/main/security-fuzz.test.ts` (`npm run security:fuzz`, 5 tests / 1,500+ generated
  inputs) covers data URLs, update manifests, SRT captions, delta patches and settings
  normalization; an independent external penetration test remains a company-policy
  process step if required.
- [x] Scan third-party native binaries and keep them updated: `scripts/scan-native.mjs`
  (`npm run security:scan`) hashes native runtime files (8 at last scan), checks latest
  registry versions and production audit; `node-screenshots` updated to `0.2.10`,
  `uiohook-napi` is current at `1.5.5`; report at `analysis/native-scan.json`.
- [x] Re-run packaged fuse/security verification on each release:
  `scripts/verify-packaged.mjs` (`npm run verify:packaged`) validates Electron fuse
  wire values and bundled resources (`app.asar`, OCR/cursor scripts, icon, changelog);
  wired into CI packaged-E2E and every release workflow build job. Verified both the
  inspection-enabled test artifact (`--allow-inspect`) and the production unpacked
  build (`EnableNodeCliInspectArguments` disabled, all hardened fuses as expected).

---

## 8. Verified-safe baseline (no action needed now)

- [x] Core capture: rectangle/ellipse/lasso, resize handles, drag move, magnifier,
  per-display DPI overlays, last-region memory, synthetic cursor for region captures;
  Phase 3 adds cross-monitor compositing, window picker/hover detection, full-screen
  cursor, delayed/repeat capture and freeze-frame transition.
- [x] Inline annotation: pen, line, arrow, box, ellipse, marker, text, numbered steps,
  pixelate, per-object eraser, undo/redo, copy/save/print, handoff to editor.
- [x] Full editor: pen/line/arrow/box/circle/marker/text/step/pixelate/eraser/crop,
  zoom/fit, clear markup, copy/save/print, undo/redo; Phase 3 adds select/move/resize/
  delete, filled/rounded/dashed shapes, dim/spotlight, blur/pixelate strength,
  shaped crop undo/redo, presets and paste/drop patches.
- [x] Recording inside capture overlay: MP4/WebM, GIF local conversion, mic/system
  audio, mute, pause/resume, lazy chunks, device switching, permission status;
  Phase 3 adds Recordings library/tab, trim, captions/local Whisper, timeline
  highlights, camera bubble/cursor ring/click highlights and Linux monitor detection.
- [x] Full-page scrolling capture (manual) + Windows Auto-scroll helper.
- [x] Offline OCR (Windows `Windows.Media.Ocr`, Tesseract on macOS/Linux), lazy
  language listing and editable result panel.
- [x] Live annotation core toolset, presenter tools, toolbar drag/dock/pill,
  multi-display DPI layers, recovery, lazy loading.
- [x] Gallery search/open/reveal/delete (captures + recordings), bulk export/delete,
  storage cleanup, local library validation, custom protocol `snapleaf://`.
- [x] Settings (theme incl. high contrast, capture, recording effects, editor
  defaults, saving, shortcuts, laser, live annotation, updates, developer/about,
  diagnostics, memory cleanup, language, opt-in local crash reports).
- [x] Update flow: HTTPS feed allowlist, GitHub release support, six-hour cache,
  Remind/Skip, SHA-256 verified installer launch/portable download, optional block
  delta patches, What's New.
- [x] Tray menu, global shortcut recorder/conflicts, PrintScreen takeover, startup
  login item (packaged, Windows/macOS/Linux XDG), portable mode, single-instance lock.
- [x] Security hardening: sandboxed renderers, strict CSP, IPC route allowlists,
  trusted-sender checks, path allowlists, canonical containment, data URL validation,
  fuses, log sanitization, size caps.
- [x] Software memory collector + stale temp cleanup + permission pruning.
- [x] No TODO/FIXME/placeholder stubs in `src/`; unit tests, typecheck, visual
  regression, E2E and load smoke test pass.
