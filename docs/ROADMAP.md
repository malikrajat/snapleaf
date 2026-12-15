# Roadmap

These are the deliberate follow-ups after the verified 1.0.0 core.

## Editor

- Move/resize/select existing annotations (append + erase/undo today).
- Filled shapes, rounded rectangles, spotlight/dim.
- Paste from clipboard and drag-and-drop images into the editor.
- Adjustable blur vs pixelate modes; redaction strength.
- Non-rectangular crop in the full editor (capture supports ellipse/lasso).
- Multi-step crop with undo.
- Saved presets for color/width/font.

## Capture

- Cross-monitor drag selection on a single virtual canvas.
- Window/control detection and one-click window capture.
- Delayed capture (3/5/10 seconds) and repeat-last-region.
- Full-screen quick actions with the real system cursor (region captures already draw one).
- Freeze-frame animation for selecting menus and transient UI.

## Recording

- Post-recording trim and a timeline annotation pass (live annotation ships first).
- Camera bubble, cursor emphasis, and click highlights.
- Optional captions/transcription with an explicit language choice; the core recorder
  stays language-agnostic and never sends audio to a model.
- Recordings tab in the gallery and a first-class recordings library.
- Linux system-audio capture when the desktop exposes a PipeWire monitor source.

## Sharing

The 6.0 build is local-only. Sharing is a future feature, not a hidden server:

- Link expiration and one-time links.
- Upload tokens, per-link passwords, and rate limits.
- Optional S3/Cloudflare R2/Imgur adapters with explicit user configuration.
- Public landing page and custom domain support.
- Gallery bulk export and storage cleanup.

## Platform

- Signed releases and delta updates (in-app download and install already exist).
- Code-signing certificate and SmartScreen reputation.
- macOS and Linux capture/tray QA.
- Portable mode.
- Localization: extract strings, ship a translation format, add RTL and CJK fonts.

## Quality

- Visual regression snapshots for overlay, editor and gallery pages.
- Multi-monitor and mixed-DPI CI fixtures.
- Load tests for large 8K captures and long galleries.
- Crash reporting that is opt-in and local-only.
- Accessibility audit (focus order, screen reader labels, high-contrast theme).

## Known constraints

- Native recording is Windows-only in this build (WGC + WASAPI + Media Foundation).
- PNG optimization is a native codec re-encode, not OptiPNG/pngquant.
- Only English is shipped.
- The Windows build is the verified target; macOS/Linux hosts are kept buildable with
  graceful fallbacks for recording.
