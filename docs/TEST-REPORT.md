# Test report

Date: 2026-12-13
Runtime: Tauri 2.11.6 + WebView2 (Windows 11), Rust 1.85+
App version: 6.0.0

## Automated checks

| Check | Result |
| --- | --- |
| `npm run version:check` | pass (9 files agree on 6.0.0) |
| `npm run typecheck` | pass |
| `npm test` | 10 files, 63 tests pass |
| `cargo fmt --check` | pass |
| `cargo check --release` | pass (no warnings) |
| `npm run dist:win` | pass; `Snapleaf_6.0.0_x64-setup.exe` produced (~288 MB, offline WebView2 embedded, silent flags and auto-stop macro included) |
| Debug Tauri E2E (`node scripts/e2e.mjs`) | pass |
| Packaged release E2E (`node scripts/e2e-packaged.mjs`) | pass against the 6.0.0 release exe, including an old `snapleaf://` library record through the packaged protocol |
| GitHub Actions CI | workflow added; installer/signing jobs not executed in this local session |

The E2E harness launches a real Tauri/WebView2 window with remote debugging and
drives the production React routes. It covers:

- upgrade profile → What's New card → shortcut sheet → diagnostics;
- full-screen copy to the Windows clipboard;
- region capture, rectangle/ellipse/lasso shape bar, pen/text/steps, undo;
- editor open, arrow/text markup, clipboard copy, PNG save, crop;
- Gallery and Settings windows, dark theme, hotkey recorder suspend/resume;
- a real global hotkey (`Alt+Shift+K`) opening the selector;
- native H.264/AAC MP4 recording with pause/resume, `ftyp`/`mvhd` validation,
  and a system-audio variant containing an `mp4a` track;
- Windows.Media.Ocr language discovery and recognition of a generated
  high-contrast “SNAPLEAF 123” image;
- live annotation open/close;
- update check against a local JSON manifest and “Remind me later” persistence;
- closing the last normal window while the tray keeps the process alive;
- a second launch handing off to the running instance and recreating Home.

Screenshots, the MP4 files and the E2E logs are written to `analysis/` (ignored
by git).

## Manual checks still recommended before release

- Stage the installer with `npm run installer:stage` before running it locally.
  Running the setup directly from this low-integrity workspace can fail with
  NSIS “Error writing temporary file” because the setup inherits a Low integrity
  label and cannot write under `%TEMP%`.
- Run the NSIS installer on a machine with the old Electron build and confirm:
  Program Files app replacement, Start-menu/taskbar icon, preserved
  `%APPDATA%\Snapleaf` data, one Add/Remove Programs entry, and working login
  startup.
- Test microphone speech, mute/unmute mid-recording, and a real second monitor
  at a different DPI.
- Test Windows notifications and the tray menu with the packaged build.
- Test print from the inline and editor surfaces on a machine with a printer.
- Build/run the macOS and Linux bundles on their native hosts; native recording
  is intentionally Windows-only.

## Build notes

`cargo check` and the release build pass with no warnings. Unused helpers and
parity shims from the Electron migration were removed, and the Win32 unsafe-block
warnings are fixed. The app deliberately keeps `debug = 0` in development
profiles so the bundled MSVC toolchain can compile `ring` without the D8050
debug-record failure.
