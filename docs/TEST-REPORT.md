# Test report — Snapleaf

## Post-audit hardening verification (8.0.0 worktree, 2026-12-27)

Environment: Windows 11 x64; Node.js 27.0.0-alpha.0.4.0; npm 12.2.3; Electron 45.8.2;
Vite 8.4.6; Vitest 5.1.2; Playwright Core 1.66.1; lucide-react 1.96.0.

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (strict + unused checks) | `npm run typecheck` | Pass |
| Unit tests | `npm test` | Pass — 24 files, 114 tests |
| Production build | `npm run build` | Pass — route-level renderer chunks (main entry 647.69 kB, Overlay 142.19 kB, Settings 161.72 kB, LiveAnnotate 153.14 kB, etc.) and PNG optimizer worker chunk emitted |
| Security fuzz | `npm run security:fuzz` | Pass — 5 tests |
| Release preflight | `npm run release:check` | Pass — dependency audit 0 vulnerabilities, typecheck, 24 file/114 test suite, build |
| Dependency audit | `npm audit --omit=dev`; `npm audit` | Pass — 0 vulnerabilities |
| Packaged verification | `npm run verify:packaged` | Pass — rebuilt `dist/win-unpacked` with Electron 45.8.2: production fuses (`EnableNodeCliInspectArguments` disabled) and resources verified; test artifact verified with `--allow-inspect` |
| Packaged E2E | `npm run build:test`; `npm run test:e2e:packaged` | Pass — 0 errors, version 8.0.0, packaged `true`; script now cleans `analysis/test-appdata` per run to avoid stale What's New state blocking navigation |
| Windows artifacts | `npm run dist:win`; `npm run dist:portable` | Rebuilt with Electron 45.8.2 — `dist/win-unpacked/Snapleaf.exe`, `dist/Snapleaf-8.0.0-Setup.exe` (+ blockmap), `dist/Snapleaf-8.0.0-portable.exe`; unsigned (no certificate configured) |
| Visual regression | `npm run test:visual` | Pass — 6 surfaces; editor 0.837% pixel delta (under 3% threshold) after primary-button contrast darkening, other surfaces 0 diff |
| Load test | `npm run test:load` | Pass — 601 captures / 120 recordings; gallery ~0.82 s, editor ~1.42 s, main RSS 284 MB, renderer heap 10 MB, 0 errors |
| Electron E2E | `npm run test:e2e` | Pass — 0 renderer errors; exits nonzero on renderer errors; covers multi-monitor overlay release (3 overlays → 1 visible after selection), lazy routes, repeat-last-region unlock, camera-bubble fake-device permission, accessible confirm dialog cancel/Escape, settings auto-save, recording export, live annotation, update card |
| Native binary scan | `npm run security:scan` | Pass — 8 native runtime files hashed; 0 production audit findings; all runtime dependencies current (lucide-react 1.96.0, node-screenshots 0.2.10, uiohook-napi 1.5.5) |

Additional unit coverage added during hardening: media permission policy
(`src/main/media-policy.test.ts`), settings change forwarding (`settings-sync.test.ts`),
IPC log redaction (`log-redaction.test.ts`), display-source matching
(`display-source.test.ts`), macOS/Windows/Linux hidden-launch detection
(`startup.test.ts`), HTTP byte ranges (`byte-range.test.ts`), PNG expansion/output
bounds (`png-optimize.test.ts`), Whisper temp sweeps (`stale-files.test.ts`), and
delta output ceilings (`delta.test.ts`).

Dependency maintenance in this pass: Electron 45.4.1 → 45.8.2, Vite 8.3.8 → 8.4.6,
Vitest 5.1.1 → 5.1.2, Playwright Core 1.65.1 → 1.66.1, lucide-react 1.78.0 → 1.96.0,
@vitejs/plugin-react 6.3.0 → 6.4.0, @types/node/@types/react patch updates, and direct
@electron/fuses 1.8.0 devDependency.

Remaining validation gaps: installers are unsigned/not notarized until signing secrets are
provisioned; macOS/Linux runtime QA requires platform runners; the live update integration
test covers HTTP loopback download/delta policy and mocked process launch but not a real
signed remote release or OS installer execution.

## Baseline verification before post-audit hardening (8.0.0, 2026-12-26)

Environment:

- Windows 11 x64
- Node.js 27.0.0-alpha.0.4.0 (package requires >=22.23.4), npm 12.2.3
- Electron 45.4.1
- Vitest 5.1.1, Playwright Core 1.65.1

| Check | Command | Result |
| --- | --- | --- |
| TypeScript | `npm run typecheck` | Pass (node + web projects) |
| Unit tests | `npm test` | Pass — 17 files, 91 tests |
| Production build | `npm run build` | Pass |
| Release preflight | `npm run release:check` | Pass — production audit 0 vulnerabilities, typecheck, 17 file/91 test suite, build |
| Security fuzz | `npm run security:fuzz` | Pass — 5 deterministic fuzz tests (data URLs, feeds, SRT, deltas, settings) |
| Native scan | `npm run security:scan` | Pass — 8 native runtime files hashed; node-screenshots 0.2.10 current; runtime audit 0 |
| Packaged verification | `npm run verify:packaged` | Pass — production fuses verified (`EnableNodeCliInspectArguments` disabled); test artifact verified with `--allow-inspect`; bundled resources present |
| Visual regression | `npm run test:visual` | Pass — 6 surfaces, 0 diff pixels |
| Load test | `npm run test:load` | Pass — 8K capture + 601 captures/120 recordings; gallery ~1.1s, editor ~1.3s |
| Electron E2E | `node scripts/e2e.mjs` | Pass — 0 renderer errors (incl. recording editor export) |
| Packaged E2E | `npm run build:test` then `node scripts/e2e-packaged.mjs` | Pass — 0 errors, version 8.0.0, packaged `true` |

Coverage added for this release verification:

- Unit fixtures cover mixed-DPI multi-monitor display geometry, large Windows
  display IDs, recording output sizing across 100/125/150/200% scales, GIF bounds,
  live-annotation relocation/rescaling between displays, Linux XDG autostart entries,
  editor preset normalization, dim/spotlight annotation transforms, block-delta
  patches, caption SRT parsing and recording effect settings. The security fuzz suite
  (`src/main/security-fuzz.test.ts`) throws deterministic malformed inputs at data
  URLs, update feeds, captions, delta patches and settings normalization; the PNG
  optimizer test verifies adaptive recompression and fallback behaviour.
- `scripts/load-test.mjs` seeds an 8K capture, 600 small captures and 120 recordings,
  then measures Gallery and Editor load times and memory with zero renderer errors.
- E2E covers the recording Editor window (trim/caption UI and edited-copy export to
  the recordings library), Home/Developer sponsor buttons, and the recording
  pause/mute/download flow.
- Release/security scripts cover `make-manifest` (SHA-256 manifest with optional
  block-delta entries), `scan-native` (native binary inventory + runtime audit),
  `verify-packaged` (Electron fuses and bundled resources), and `release:check`.
- Visual regression snapshots use `tests/visual/fixture.html` with the real
  `src/renderer/src/styles.css`; baselines cover overlay, OCR dock, recording docks
  (live + ready), full editor, Settings (including sponsor card), and live annotation
  toolbar.
- Live annotation: open, tool labels, pen stroke/undo, keyboard focus/navigation,
  pointer-ring canvas pixels, clickable undo history items, auto-clear + undo,
  per-monitor toolbars, remembered defaults, clipboard+Gallery snapshot, recording
  integration (hidden in selector, ink-only click-through during recording, restored
  after capture), pause card, resume with document restored, close.
- `scripts/e2e.mjs` updated for 7.x: rectangle/ellipse/lasso capture, inline
  markup/text/steps/eraser/undo, editor tools (select/delete, spotlight, blur
  redaction, crop undo/redo), copy/save, OCR extract/close, full-page
  capture entry/cancel, regional recording (fake media device) with
  pause/resume/mute/stop/Download MP4, live annotation Phase 2 features, edge layout,
  all resize handles/move/inline save with dialog parent, ellipse/lasso transparency,
  Settings/Developer, and the local update card.
- Packaged E2E ran against a dedicated test artifact built with
  `enableNodeCliInspectArguments=true`; never ship or publish that artifact.

Artifacts: `analysis/` (ignored by git; includes `e2e-*.png`,
`e2e-recording.mp4`, `visual/*.png`, `e2e-errors.txt`, `e2e-logs.txt`).

## Historical report — Snapleaf 0.1.0

> Historical report for the 0.x line. The local upload/share server described below was removed
> in 7.0; see [SECURITY-AUDIT.md](SECURITY-AUDIT.md) for the current verification results.

Date: 2026-11-23

## Environment

- Windows 11 x64
- Node.js 24.15.0, npm 11.12.1
- Electron 45.4.1
- REA 6.7.0 + Ghidra 12.1.4 / JDK 21 (analysis environment, not a runtime dependency)
- Lightshot 5.5.0.7 was closed during the clean capture test and restarted afterward.

## Static checks

| Check | Result |
| --- | --- |
| `npm run typecheck` | Pass (main, preload, shared, renderer) |
| `npm test` | 4 files, 18 tests pass |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm run build` | Pass |
| `npm run dist` | Pass; NSIS installer produced |

## End-to-end (development build)

`node scripts/e2e.mjs` — 0 renderer errors.

Verified:

- Home dashboard renders.
- Region capture overlay opens with the hint, selection size, eight square resize handles,
  a default Move hand, and the inline tool rail plus bottom action bar.
- Rectangle, ellipse, and freehand-lasso selection modes all open the inline editor.
- Inline arrow, Pen (single click and freehand drag), text, numbered steps, pixelate,
  per-object eraser, Clear all markup, and undo work while the selector is still on screen.
- Inline numbered steps: added 2 (markup count 5 → 7), erased only step 1 (→ 6), then
  undo restored it (→ 7) without disturbing the other step or earlier markup.
- Full editor numbered steps: added 2 (2 → 4 markups), erased one (→ 3), undo restored it
  (→ 4). Erasing the text annotation likewise removed exactly one item (5 → 4).
- Inline text accepts a multi-character string without losing focus or truncating
  (`"Inline note"`); the full editor does the same (`"Looks good!"`).
- Inline **Share** uploads the annotated crop and opens the share window directly.
- Inline **Edit** carries the marked-up crop into the full editor, which then adds further
  markup, saves, copies, and shares.
- Edge layout test: near the bottom-right corner the tool rail flips left and the action
  bar flips above, with both fitting inside the display.
- Selection editing: all four corners and all four edge midpoints expose the matching
  resize cursor; dragging inside the selection moves it (verified 60×40px); east/west
  edges resize width, north/south edges resize height, and corners resize both axes.
- Inline Save writes the annotated crop to the chosen file and passes the live capture
  overlay as the native dialog's parent window.
- Toolbar is 20px thin, icon-only, square, with 4px visual gaps and no outer padding.
- Active tool, primary action, active swatch ring, app mark, icon, and theme accents render
  in `#1E90FF`; no green brand/accent colors remain.
- Pen, text, box, line, ellipse, and arrow annotations are solid single-color strokes with
  no white/dark outline or halo; the on-screen selection border remains a dotted UI pair.
- Inline **Edit** hands the flattened marked-up crop to the full editor at native resolution.
- Ellipse capture (530×340) and lasso capture (440×360) preserve transparency: sampled
  corner alpha is 0 and centre alpha is 255 in the full editor.
- Full editor shows a checkerboard behind those transparent corners; arrow, text, steps,
  and pixelate annotations render; markup count reaches 5.
- Undo and redo work, including undoing an individual eraser removal.
- Save writes a PNG through the native save flow.
- Copy places `image/png` on the clipboard.
- Share stores the upload and opens the share window.
- Share page contains Open Graph metadata and a working gallery HTML page.
- Direct link and page link copy to the clipboard.
- Theme changes persist through settings auto-save.
- Shortcut/status UI renders correctly.
- Shortcut recorder: pressing Change enters listening mode, suspends Snapleaf's global
  shortcuts, records PrintScreen as `PrtSc` without opening a capture overlay, previews
  modifier-only input as `Shift + …`, and Escape cancels cleanly.
- Developer section renders developer profile, 4 services, and 4 references from product
  managers/product owner/project manager.
- Update flow against a local manifest advertising `9.9.9`: on-load prompt opens with
  Download / Remind me later / Skip this version; Remind stores a future timestamp; manual
  re-check shows the prompt again; Skip persists `9.9.9`.
- Crop applies and changes the dimensions (660×336 → 422×215 in the run).
- Gallery renders captures and shared links; footer path switches by tab.

Artifacts: `analysis/e2e-*.png` (local only, git-ignored).

## End-to-end (packaged build)

`node scripts/e2e-packaged.mjs` — 0 renderer errors.

Verified from `dist/win-unpacked/Snapleaf.exe`:

- App launches as `Snapleaf`, version `0.2.0`, packaged `true`.
- asar/preload/renderer paths work.
- The packaged `updates.status()` API reports current version `0.2.0`.
- The packaged Developer section renders the profile and references.
- The packaged shortcut recorder records PrintScreen without starting a capture.
- Capture overlay opens.
- Inline Pen freehand drag works without the previous one-point crash.
- Inline text accepts the full `"Packaged note"` string.
- Inline numbered steps: added 2 (markup count 2 → 4), erased one (→ 3), undo restored
  it (→ 4).
- Editor opens with the marked-up captured image, including both numbered steps.
- No renderer console errors.
- Packaged app icon, window icon, and tray icon use the blue Snapleaf mark.

## Re-verification of the installed 0.2.x builds (2026-11-24)

The reports above describe the 0.1.0 build. The selection-editing work (eight resize
handles, drag-to-move hand, stable dialog parent for inline Save) landed afterwards, so
the 0.2.0 installer was rebuilt, installed over `C:\Program Files\Snapleaf`, and verified
against the installed executable rather than the repo build:

- `npm run typecheck` and `npm run build` clean; `npm test` 18/18 passing.
- `node scripts/e2e.mjs` — 0 errors. All eight handle cursors match
  (`nw/ne/sw/se` diagonal, `n/s` vertical, `e/w` horizontal), dragging inside the
  selection moves it by the exact delta, east/west walls resize width, north/south walls
  resize height, corners resize both axes, and inline Save writes the crop with a live
  dialog parent.
- `node scripts/e2e-packaged.mjs` — 0 errors, reports version `0.2.0`, packaged `true`.
- Installed app (`C:\Program Files\Snapleaf\Snapleaf.exe`, version `0.2.0`) re-checked
  directly: eight handle cursors confirmed, drag-to-move `+60/+40 px`, right wall
  680 → 750 px wide, bottom wall 360 → 405 px tall, Save button wrote a 79,639-byte PNG,
  0 renderer errors.

### Toolbar consistency pass (0.2.1)

The top-left selection switcher was a rounded, padded pill with a "Select" caption and
text labels ("Rectangle", "Circle", "Freehand") plus a size badge, so it did not match the
icon-only rail and action bar. It is now the same square 20px strip: three 20×20 icon
buttons, square corners, `#EEF1F4` surface, `#1E90FF` active square, no text. The size
readout moved into the centre hint pill.

Asserted in `scripts/e2e.mjs` (fails the suite on regression): 3 shape buttons, each
20×20, strip 20px tall, empty `textContent`, square corners, and button heights equal to
both `.inline-tool` and `.inline-action`. Verified again against the installed 0.2.1
executable — strip `60×20` at the selection's left edge, 3 buttons of `20×20`, no text,
`border-radius: 0`, `rgb(238, 241, 244)`, with the eight handle cursors, `+60/+40 px`
drag-to-move, 680 → 750 px wall resize, and a 73,373-byte Save still passing.

Both e2e harnesses now drop an inherited `ELECTRON_RUN_AS_NODE` before launching Electron
(IDE and agent shells export it, which makes the binary run as plain Node and exit), and
the packaged harness passes its own `--user-data-dir` so a running installed copy cannot
hold the single-instance lock.

## Installer

`dist/Snapleaf-0.2.1-Setup.exe`

SHA-256:

```
771AB21046D946B53F98A9236A27D4CDD0B88BB054D6296F6C2E5FC038551CE7
```

Size: 124,142,881 bytes (approximately 124 MB). Unsigned; Windows SmartScreen may warn
until a code-signing certificate is configured.

Earlier builds, both superseded: `dist/Snapleaf-0.2.0-Setup.exe` (SHA-256
`3756673D98625D659A73949C20124FF5D4D7EF8C74ACDF82202FBE0F3C0A8040`) and
`dist/Snapleaf-0.1.0-Setup.exe` (SHA-256
`F1A774997ABE21396636964CCD307CAB33690E4082705EBFCAE76A9FF5DE3B93`).

## Caveats not covered by automation

- Native print dialog and actual printer output.
- Tray menu interactions.
- Windows Firewall prompts for LAN sharing.
- Mixed-DPI / cross-monitor selection.
- Pasting or dragging images into the editor (not implemented).
- Full-screen quick actions with the synthetic cursor (known gap).
