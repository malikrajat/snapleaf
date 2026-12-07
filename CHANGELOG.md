# Changelog

All notable changes to Snapleaf are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Snapleaf follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-07

### Added

- A **Screens** menu in the capture overlay lists every connected display. Choosing one
  focuses that monitor and preselects its full screen, while the other overlays clear
  their selection, so full-screen capture works with any number of displays.

### Changed

- Bumped the application version to `2.0.0`. The value still comes from
  `package.json` and propagates to the UI, update checks, and packaged artifacts.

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

[2.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v2.0.0
[1.0.1]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.1
[1.0.0]: https://github.com/malikrajat/snapleaf/releases/tag/v1.0.0
