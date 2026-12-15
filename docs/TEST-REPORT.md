# Test report

Date: 2026-12-15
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
| `npm run dist:win` | pass; produced `Snapleaf_6.0.0_x64-setup.exe` (287.9 MB, offline WebView2), `Snapleaf_6.0.0_x64_en-US.msi` (285.3 MB, offline WebView2), `Snapleaf_6.0.0.0_x64.msix` (3.1 MB, MakeAppx validation passed) and `Snapleaf_6.0.0_x64-portable.zip` (2.9 MB) |
| `npm run dist:msix` | pass; `Snapleaf_6.0.0.0_x64.msix` (~3.1 MB, 12 payload files, SHA-256 `b6ed114c78ed63f6c58967737208c4adeccbde4f94cc825a5356e3ad6e3e93de`) |
| Rust unit tests (`cargo test --lib`) | 3 passed (package identity, update path collisions, update filename sanitisation) |
| Debug Tauri E2E (`node scripts/e2e.mjs`) | pass (before MSIX packaging changes) |
| Packaged release E2E (`node scripts/e2e-packaged.mjs`) | pass against the 6.0.0 release exe, including an old `snapleaf://` library record through the packaged protocol |
| GitHub Actions CI | workflow updated to build/upload EXE, MSI, MSIX and portable ZIP on `windows-latest`; not executed in this local session |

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

- Copy the three Partner Center **Product identity** values into
  `src-tauri/msix/msix.config.json` (or the `SNAPLEAF_MSIX_*` environment
  variables) before building the Store submission package, then rebuild with
  `npm run dist:msix` and confirm `msix-build.json` and AppxManifest.xml match.
- Test local direct installs from `npm run dist:win` without a certificate:
  run `Snapleaf_6.0.0_x64-setup.exe` (and silent `/S`), run the MSI or
  `msiexec /i`, and extract/run the portable ZIP. Verify start menu/taskbar
  entries, preserved `%APPDATA%\Snapleaf` data, login startup, tray, global
  hotkeys, capture/editor/Gallery, recording, OCR and print.
- Test local MSIX sideload with `npm run msix:dev` (creates/trusts a development
  cert matching `Identity/Publisher`, signs and installs the MSIX, avoiding
  `0x800B010A`); verify the Start tile and `Snapleaf.exe` execution alias, then
  run the Windows App Certification Kit.
- Complete the Partner Center restricted-capability justification for
  `runFullTrust` and `unvirtualizedResources` from `store/listing.json`.
- Upload real current-build 1366×768+ screenshots and finish the age-rating
  questionnaire (all content categories negative → Everyone / 3+).
- Confirm developer/creator, website, support and privacy-policy metadata in
  the Store listing match `store/listing.json` and `docs/MICROSOFT-STORE.md`.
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
