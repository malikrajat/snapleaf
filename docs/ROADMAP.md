# Roadmap

These are the deliberate follow-ups after the verified 7.x core. Most of the former
Phase 3 roadmap shipped in the 7.2 development cycle:

- **Editor:** select/move/resize/delete annotations, filled/rounded/dashed shapes,
  dim/spotlight, pixelate/blur with adjustable strength, rectangle/ellipse/lasso crop
  with multi-step undo, saved presets, clipboard paste and drag/drop images.
- **Capture:** delayed capture (3/5/10 s), repeat last region, Windows window
  detection/one-click window capture and picker, real system cursor in full-screen
  quick actions (Windows), freeze-frame overlay transition, and cross-monitor drag
  selection with per-display frozen screenshots composited at capture time.
- **Recording:** post-recording trim and timeline annotations, local optional
  captions/transcription with explicit language, camera bubble, cursor emphasis,
  click highlights, a Gallery recordings tab backed by a first-class library, and
  improved Linux PipeWire monitor-source detection/capture.
- **Gallery:** multi-select, bulk export and delete, and orphan storage cleanup.
- **Platform:** portable Windows build/data mode, XDG autostart, signing/notarization
  CI pipeline, block-delta update support, localization framework with RTL/CJK fonts
  and core-shell translations.
- **Quality:** visual regression, mixed-DPI fixtures, load tests for 8K captures and
  long galleries, opt-in local crash reports, and high-contrast/accessibility work.

## Remaining follow-ups

### Editor

- Multi-select and rotation for existing annotations.

### Recording

- Richer speech-to-text integration when a user installs a local Whisper model;
  the built-in path stays optional and local-only.

### Platform & release operations

- Provision the signing certificate/repository secrets required to produce signed
  Windows builds and notarized macOS builds (`docs/SECURITY-AUDIT.md` release notes
  plus `.github/workflows/release.yml` are wired for `CSC_LINK`, `CSC_KEY_PASSWORD`,
  and Apple notarization credentials).
- Build SmartScreen reputation for the signed Windows installer over releases.
- Complete manual macOS/Linux capture/tray QA (CI builds and unit tests run on both
  platforms; GUI smoke coverage still runs on Windows).
- Publish signed manifests and optional block-delta patches generated with
  `scripts/make-delta.mjs` alongside each release.
- Community translations for the full UI beyond the localized core shell.

### Quality

- Manual QA for Windows-only Auto-scroll and Print Screen takeover on older builds.

## Non-goals

- Cloud upload/share server, QR share window, remote gallery accounts, link expiry
  or hosted public pages remain removed and not planned. Snapleaf is local-only.

## Known constraints

- PNG optimization uses a built-in adaptive-filter + zlib recompressor, not the
  external OptiPNG/pngquant binaries.
- English ships by default; additional locales use the offline translation catalog
  and fall back to English for untranslated strings.
- Windows is the primary automation target; macOS and Linux packages build from the
  same codebase and run the unit/typecheck/build CI jobs.
- Full-page Auto-scroll and Print Screen takeover are Windows-only.
- Optional local transcription requires a user-installed `whisper` CLI; no audio is
  uploaded by the app.
