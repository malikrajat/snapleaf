# Snapleaf 6.x → 5.0.0 deep port-back checklist

Deep code comparison of `5.0.0` against the full 6 series (`6.0.0` + `6.1.0`) in this workspace, excluding the packaging/Store/Rust/WebView rewrite as requested. Every code area was checked, including one-line label changes.

| Branch | Tip | Relationship |
| --- | --- | --- |
| `5.0.0` | `bab0d85` | Baseline Electron 45 build |
| `6.0.0` | `bb667ef` | `5.0.0` + 5 commits (Tauri/Rust migration `e7a6af9`, overlay cleanup `c1fdfe1`, update retry fix `9cf5052`, unused-helper cleanup `cf54a9c`, offline WebView2/silent updates `bb667ef`) |
| `6.1.0` | `01e84ba` | `6.0.0` + 1 commit (Store/MSIX/Windows packaging, Store-aware updates/startup, laser pointer fixes) |

**Excluded from this checklist (as requested):** Microsoft Store/MSIX, NSIS/EXE/MSI/portable packaging, silent installer, offline WebView2, Tauri/Rust host rewrite, WebView2/CSP/custom-protocol plumbing, CI/release pipeline, version-bump tooling, icons/Tauri config/Cargo.
**Included:** every user-visible fix, behavior change, validation change, and label/wording change that can be reproduced in 5.0.0's Electron/TypeScript code.

**Legend:** `- [x]` = verified implemented/decided in the current Electron codebase; tags show where it appeared: **`[6.0.0]`** (also in 6.1.0), **`[6.1.0]`** (6.1.0 only), **`[6.0.0 → 6.1.0]`**. Priority: **P1** user-visible bug/fix, **P2** minor hardening/behavior parity, **P3** label/copy or optional.

> **7.x status:** Every port-back item below is implemented or explicitly decided.
> Accepted differences: Auto-scroll keeps the PowerShell wheel helper with its 300-wheel
> safety stop; PrintScreen takeover keeps the build-aware Windows `unset` check;
> recording warnings keep the clearer current copy (including real WebM support). The
> remaining P3 wording notes document parity labels or intentional 7.x wording.

## Audit scope / what was compared

- All `5.0.0` `src/main/*.ts`, `src/preload/*.ts`, `src/shared/*.ts`, `src/renderer/src/**` against all `6.x` `src-tauri/src/*.rs`, `src/renderer/src/**`, `src/shared/**`, plus every commit diff between 6.0.0 and 6.1.0.
- **Renderer/shared result:** only 14 files differ between `5.0.0` and `6.1.0`: `src/renderer/index.html`, `App.tsx`, `components/UpdatePrompt.tsx`, `lib/api.ts`, `lib/recording-pipeline.ts`, `pages/AnnotateDrag.tsx` (new), `pages/Laser.tsx`, `pages/LiveAnnotate.tsx`, `pages/Overlay.tsx`, `pages/Print.tsx` (new), `pages/Settings.tsx`, `styles.css`, `shared/recording.ts`, `shared/types.ts`. Every other renderer/shared UI file is byte-identical, so there are no hidden label changes elsewhere.
- **Behavior/docs result:** changelog claims were verified against both codebases. Several listed 6.0.0 "fixes" were introduced by the Tauri port itself (or already existed in 5.0.0); those are recorded in the verified/no-action and do-not-copy sections below.

---

## P1 — User-visible fixes to port into 5.0.0

- [x] **[P1] [6.0.0] Show and focus the print window; wait for image load; close on `afterprint`/fallback.**
  - 6.x: `src-tauri/src/print.rs` + `src/renderer/src/pages/Print.tsx` create a visible/focused `Print screenshot` window, wait for the image `load`, call `window.print()`, close on `afterprint`, and have a 60s fallback close. `print_image` returns after opening the window; `live.rs` hides/restores live layers around it.
  - 5.0.0 gap: `src/main/print.ts` creates `new BrowserWindow({ show: false })`, never shows/focuses it, and calls `webContents.print` on the hidden window. It already waits for image load via `executeJavaScript`, so the missing part is the **visible/focused window + lifecycle** (not the image wait). Print from overlay/live annotation also blocks session teardown until the dialog closes (`await printImage`), unlike 6's non-blocking print window.
  - Port: show/focus the print window before printing (or replicate the `/print` page), keep the load wait, close on print completion/`afterprint` with a timeout, and decide whether print should return before the dialog closes.

- [x] **[P1] [6.0.0] Update installer retries with a fresh filename and waits out Windows file locks.**
  - 6.x: `src-tauri/src/updates.rs` uses `unique_path()` for **both** install and portable/download targets (e.g. `Snapleaf-...-Setup (2).exe`), retries file creation up to 5 times on Windows sharing violations (os error 32/33, backoff 120 ms × attempt), and reports `Windows is still using a previous update installer. Close any open Snapleaf setup window and try again.` if still locked.
  - 5.0.0 gap: `src/main/updates.ts` `performDownload()` uses `uniquePath()` only for non-install downloads; install target is fixed `join(targetDir, sanitizeFileName(asset.name))`, and `downloadFile()` calls `open(target, 'w')` with no retry/lock handling. Retrying while an old setup is running/locked fails instead of using `(2).exe`.
  - Port: use `uniquePath(targetDir, sanitizeFileName(asset.name))` for install too; wrap `open(target, 'w')` with sharing-violation retries/backoff (Windows `EBUSY`/`EPERM`/`EACCES`, os error 32/33) and the 6.x message.

- [x] **[P1] [6.0.0] Capture cleanup: stale/expired confirm and cancel must tear down the whole overlay session.**
  - 6.x (commit `c1fdfe1`): `src-tauri/src/capture.rs` cancels the whole session when `confirm` sees an expired/missing session; `cancel()` ignores the sender and always tears down every overlay; session teardown emits `capture:overlay-reset` to all overlays and resets/hides them; stale decode callbacks cannot re-show a finished session.
  - 5.0.0 gaps in `src/main/capture.ts`:
    1. `confirm(senderId, payload)` validates session/init **before** the `try/finally`; an expired session or mismatched window throws and never calls `finishSession()`/`cancelSession()`, leaving the session/overlays alive.
    2. `cancel(senderId)` returns early when `senderId` is not in `pendingInits`; a cancel from a stale overlay is ignored instead of clearing the active session.
    3. `cancelSession()`/`finishSession()` return early if `this.session` is already null, so stale overlays are not hidden/reset in that case.
  - 5.0.0 already has the stale-show guard (`if (this.session?.id !== sessionId) return`) before showing overlays, and `hideOverlays()` broadcasts `captureOverlayPush: null` to all overlays (which sets `init` null via `onInit`). Port the three cleanup gaps above. Optional parity: add the explicit `captureOverlayReset` IPC event + `api.capture.onReset` listener (`shared/types.ts`, `api.ts`, `Overlay.tsx`) even though 5's push-null path already resets in the common case.

- [x] **[P1] [6.1.0] Laser pointer: send `down` at chord activation so it appears immediately at the current cursor.**
  - 6.x: `src-tauri/src/laser.rs` `handle_key` emits `{type:"down", x:start.0, y:start.1}` at activation and sets `drawing=true`; stationary chord press draws a dot immediately.
  - 5.0.0 gap: `src/main/laser.ts` `activate()` sets `drawing=false` and emits nothing; `handleMouseMove()` emits the first `down` only after the pointer moves.
  - Port: in `LaserService.activate()` send a `down` event at `localPoint(win)` and set `drawing=true`/`lastMoveAt=now`.

- [x] **[P1] [6.1.0] Laser renderer: draw an initial/single-sample dot and skip empty strokes.**
  - 6.x: `src/renderer/src/pages/Laser.tsx` sets `ctx.fillStyle = config.color`, skips `!stroke.samples.length`, and draws an `arc`/`fill` dot when `stroke.samples.length === 1` (using `max(1.5, width/2)` radius and the fade alpha); `styles.css` `.laser-canvas` uses `pointer-events: none`.
  - 5.0.0 gap: `Laser.tsx` only draws segments from index 1 and filters `active || samples.length > 1`; a single-sample stroke is invisible. `styles.css` uses `pointer-events: auto`.
  - Port the dot rendering and empty-sample guard to 5.0.0 `Laser.tsx`. Only change `pointer-events` if you also make the native laser window click-through (next item); keep 5's swallow listeners if the window still captures input, otherwise clicks pass through via native ignore only.

- [x] **[P1] [6.1.0] Laser renderer: paint synchronously on event and guard move against a missing last sample.**
  - 6.x: `Laser.tsx` `wake()` cancels the pending rAF and calls `paint(performance.now())` synchronously (while still using rAF only for fade animation); `move` uses `if (!last || last.x !== event.x || last.y !== event.y)`.
  - 5.0.0 gap: `wake()` only schedules `requestAnimationFrame`; no `!last` guard.
  - Port: cancel/skip pending rAF and paint synchronously in `wake()`; add the `!last` guard.

- [x] **[P1] [6.1.0] Laser window stays click-through while active; never traps the desktop.**
  - 6.x: `laser.rs` keeps `window.set_ignore_cursor_events(true)` at all times (removed `setLaserInputCaptured(true)` while chord is held); `Laser.tsx` + CSS make the canvas non-interactive; comments explain the laser is drawn from the global hook so it never needs pointer input.
  - 5.0.0 gap: `src/main/laser.ts` `activate()`/`refreshWindow()` call `windows.setLaserInputCaptured(true)` (sets `ignoreMouseEvents(false)`), so while the chord is held the transparent window claims every click/drag and can trap input if deactivation fails. `Windows.ts` `setLaserInputCaptured` and the security/swallow listeners exist for that model.
  - Port decision: to match 6.1, stop toggling `setLaserInputCaptured(true)` (keep laser click-through always), change `Laser.tsx` CSS to `pointer-events: none`, and update the 5.0.0 comment about "first click claimed by overlay". This is a behavior change: clicks pass to the app underneath while the chord is held, which is what 6.1.0 intentionally does.

- [x] **[P1] [6.1.0] Laser: add a missed-keyup watchdog so a stuck chord cannot leave the laser active.**
  - 6.x: `laser.rs` spawns a watchdog every 80 ms checking `GetAsyncKeyState` for every code in the chord (`vk_for_code` map covering Ctrl/Shift/Alt/Meta/F1–F12/nav/letters/digits/etc.); if active and physically not down, calls `deactivate(true)`.
  - 5.0.0 gap: `src/main/laser.ts` relies only on `uIOhook` keydown/keyup; no watchdog. A missed keyup (hook removed, focus/session issue) leaves `active=true` and, in 5's current model, the overlay claiming input.
  - Port: add an equivalent Windows physical-key check for the configured chord (same keycode map as `shared/laser.ts`) every ~80 ms while active; deactivate/clear/hide on mismatch. With the click-through change above, this also prevents any stuck visible overlay. If native FFI is undesirable in 5, at minimum add a safety timer/clear when the chord keyup is not observed; a native key-state helper is the full 6.1 parity.

- [x] **[P1] [6.1.0] Laser: clear and hide immediately on suspend/stop (and decide release fade behavior).**
  - 6.x: `LaserService.suspend()` and `stop()`/`deactivate()` emit `clear`, set ignore-cursor true and hide via native `hide_window` immediately. 5.0.0 `LaserService.suspend()` calls `deactivate()`, which sends `up`, lets the trail fade for `fadeSeconds + 200 ms` and only then hides; `stop()` hides immediately.
  - Port: on `suspend()` clear/hide immediately like 6.1 (shortcut recorder should not leave a fading overlay). Decide separately whether key-release should hide immediately (6.1) or keep 5.0's fade-out (`scheduleHide`); fading after release is intentional in 5.0 and may be preferable — see "Do not copy blindly" below.

- [x] **[P1] [6.0.0] Reuse an existing editor window for the same capture id instead of opening duplicates.**
  - 6.x: `src-tauri/src/windowing.rs` `show_editor()` builds label `editor-{capture_id}`; if it exists, shows/focuses and returns it.
  - 5.0.0 gap: `src/main/windows.ts` `showEditor(captureId)` always constructs a new `BrowserWindow`, stores it in `editors` keyed by window id, and never checks for an existing editor for that capture. Opening the same capture from Gallery/Home twice creates two editor windows.
  - Port: keep a `captureId → BrowserWindow` lookup or label/window map; show/focus existing editor if present, otherwise create.

- [x] **[P1] [6.0.0] Windows microphone access check actually probes the device and persists the grant.**
  - 6.x: `src-tauri/src/recording.rs` `request_microphone_access()` on Windows starts `AudioCapture::start("microphone","")` for ~150 ms, checks `mic_active`, stops it, sets `recording.micPermissionGranted=true` when captured, and returns `granted`/`denied`; `permissions()` derives mic state from that saved value. Used by Settings "Check access" and Overlay.
  - 5.0.0 gap: `src/main/recording.ts` `requestMicrophoneAccess()` on non-macOS simply returns `systemPreferences.getMediaAccessStatus('microphone')` and never opens a device. Overlay `allowAudioDevices` separately calls `probeMicrophone()` (so that path works), but Settings `checkMicrophoneAccess` does not — on Windows it may report a status without triggering/verifying the actual microphone consent. `permissions()` reads OS status only.
  - Port: in 5.0.0 Settings check (and/or a main-process probe), call the existing renderer `probeMicrophone()` from `recording-devices.ts` after `requestMicrophoneAccess()`, catch denial, call `markPermission('microphone', true/false)`, and if needed let 5's `permissions()`/UI reflect the persisted grant when Windows OS status is indeterminate. Keep 5's macOS `askForMediaAccess` path.

- [x] **[P1] [6.0.0] Recording pause/resume: verify/clear stale audio; 6 clears native audio buffers on both pause and resume.**
  - 6.x: `src-tauri/src/recording.rs` `pause()` and `resume()` call `session.audio.clear()`; `recording_win.rs` also clears captured audio every frame while paused so no buffered sound leaks into the resumed file. 6's changelog lists "Pause/resume clears stale audio buffers" as a fix.
  - 5.0.0 gap/risk: `src/renderer/src/lib/recording-pipeline.ts` `pause()` only calls `this.recorder.pause()`; the WebAudio graph (`AudioContext`, mix destination, mic/system sources) keeps running, and `resume()` only calls `recorder.resume()`. 5.0.0 may be fine in practice, but it does not have the explicit clear-from-6.0.0.
  - Port/verify: reproduce pause → long wait → resume with mic/system audio in 5.0.0. If any stale/overlapping audio or drift appears, clear or suspend the WebAudio graph on pause (`audioContext.suspend()`/disconnect-and-reset input nodes or rebuild mix) and resume/reconnect on resume; keep 5's existing Mute gain-ramp silent-track behavior (already in 5.0.0).

---

## P2 — Minor fixes / behavior parity to port or evaluate

- [x] **[P2] [6.0.0] Send an explicit Snapleaf `User-Agent` on update requests.**
  - 6.x: `src-tauri/src/updates.rs` builds the HTTP client with `USER_AGENT = "Snapleaf/<version> (Windows)"`.
  - 5.0.0 gap: `src/main/updates.ts` `net.fetch` only sends `Accept` headers in both check and download; it relies on Electron's default UA. Add `User-Agent: Snapleaf/${APP_VERSION} (${process.platform})` (or 6's exact Windows string on win32) to both fetches for parity/reliability with GitHub/proxies.

- [x] **[P2] [6.0.0] Treat whitespace-only save/recording directories as empty and fall back to defaults.**
  - 6.x: `src-tauri/src/settings.rs` `complete()` checks `trim().is_empty()` for `save.directory` and `recording.directory` and replaces with default paths.
  - 5.0.0 gap: `src/main/settings-store.ts` `load()/update()/reset()` only check `if (!settings.save.directory)` / `!settings.recording.directory`; a value like `"   "` is truthy and stays as an invalid path. Port the trim check.

- [x] **[P2] [6.0.0] Wait until hidden windows actually leave the screen before taking a capture.**
  - 6.x: `src-tauri/src/windowing.rs` `hide_for_capture()` calls `hide()` on every normal window and loops up to 20 × 10 ms checking native `IsWindowVisible` before returning; only windows that were visible are restored.
  - 5.0.0 gap: `src/main/windows.ts` `hideForCapture()` hides visible windows but `CaptureService.startRegion()/startFullscreen()` only waits a fixed `CAPTURE_SETTLE_MS = 80` ms. If Snapleaf's own window/tray surface ghost-appears in captures on slow systems, port the visibility wait loop in 5.0.0 before `captureAllDisplays()/captureDisplay()` (using Electron `win.isVisible()`).

- [x] **[P2] [6.0.0] Auto-scroll wheel injection no longer needs PowerShell; pointer-leave stop is faster.**
  - 6.x: `src-tauri/src/capture.rs` `start_auto_scroll()` sends wheel via Win32 `SendInput` directly in a Rust thread, checks pointer every ~180 ms, sends wheel every 520 ms, and has no PowerShell startup dependency/10 s readiness wait. 5.0.0 `src/main/auto-scroll.ts` spawns hidden PowerShell (`mouse_event`), waits up to 10 s for `SNAPLEAF_READY`, checks pointer at 1200 ms then every 400 ms, and has a 300-wheel (~156 s) auto-stop.
  - Port option: to match 6's reliability, replace the PowerShell helper in 5 with an equivalent native input helper/FFI (Node cannot call Win32 `SendInput` directly without a native addon). **Keep 5's 300-iteration safety stop** (6 dropped a built-in cap) and keep 5's explicit startup error message. If avoiding a native dependency, keep PowerShell but reduce pointer-poll delay and consider the remaining behavior difference accepted.

- [x] **[P2] [6.0.0] Canonicalize filesystem paths before containment checks for library deletion/protocol lookups.**
  - 6.x: `src-tauri/src/library.rs` and `protocol.rs` use `canonicalize()` on both parent and child before `starts_with` containment; 5.0.0 `src/main/library.ts` `isInside()` and `protocol.ts` use lexical `resolve()`/basename logic. Port canonicalization for defense-in-depth against symlink/junction paths (low risk today because records are app-generated, but it is a real difference).

- [x] **[P2] [6.0.0] Hotkey validation/duplicate handling: normalize whitespace and report specific parse errors.**
  - 6.x: `src-tauri/src/hotkeys.rs` normalizes duplicate accelerator comparison (`to_ascii_lowercase().replace(' ', "")`) and has explicit parse messages: `Choose a shortcut`, `Choose a key for this shortcut`, `This shortcut has more than one key`, `Unsupported key: {name}`, `Unsupported function key`, `This shortcut could not be registered: {error}`.
  - 5.0.0 gap: `src/main/hotkeys.ts` compares `accel.toLowerCase()` without stripping spaces, and Electron registration returns false → always `This shortcut is already used by another app`; thrown errors become `String(error)`. Optional: normalize duplicate keys ignoring spaces, and validate/report malformed accelerators before/after `globalShortcut.register` for closer UX. Low priority because Electron owns accelerator parsing.

- [x] **[P2] [6.0.0] Decide whether to adopt 6's `PrintScreenKeyForSnippingEnabled` missing-value behavior.**
  - 6.x: `src-tauri/src/system_hotkeys.rs` treats an **unset** registry value as Windows/Snipping-Tool-owned on every Windows version (`current == Snipping || current == Unset`) and immediately writes `Classic` when takeover is enabled.
  - 5.0.0: `src/main/system-hotkeys.ts` only treats `unset` as Snipping-owned when Windows build ≥ 22621 (`snippingToolOwnsPrintScreenByDefault()`); older Windows 10/early 11 behavior is different. Decide the policy; generally keep 5's build-aware check unless dropping older Windows support, or adopt 6's simplification if that matches your target OS matrix.

- [x] **[P2] [6.0.0] Keep/align recording warning copy from 6's Overlay/native layers (optional).**
  - 6.x (`Overlay.tsx` + `recording.rs`): adds/normalizes warnings:
    - `<CONTAINER> is not available in this build; recording as <ACTUAL>.` (format fallback; 6 always falls back to MP4)
    - `The microphone did not deliver audio; the recording will be silent.`
    - `System audio did not start; the recording will be silent.`
  - 5.0.0 already emits equivalent warnings from `src/renderer/src/lib/recording-pipeline.ts`:
    - `The microphone could not be opened. Recording continues; choose one from the audio menu.`
    - `System audio was not available. The recording continues without it.` (Linux variant is longer)
    - `No audio source is reaching the recording yet. Choose a microphone from the audio menu.`
    - `MP4 encoding is not available on this system. Recording as WebM instead.` / WebM variant.
  - No functional gap; only align wording if you want identical text to 6. Avoid copying the MP4-only fallback message since 5 supports real WebM.

---

## P3 — Labels and wording changes found (checklist)

- [x] **[P3] [6.0.0] Settings → About label: `Electron` → `Runtime`.**
  - 6.x `src/renderer/src/pages/Settings.tsx`: `<dt>Electron</dt>` became `<dt>Runtime</dt>` while still displaying `info?.electron` (in 6 that value is `"Tauri 2"`).
  - 5.0.0 equivalent still `<dt>Electron</dt>` with `info?.electron` (Electron version). If you want the 6 label in 5, change the label to `Runtime`; the value remains Electron's version. This is the only About label change.

- [x] **[P3] [6.0.0] Settings diagnostics note wording: do NOT copy literally.**
  - 6.x changed `Diagnostics name the build, platform, Electron version...` → `...Tauri runtime...`. In 5.0.0 it would be wrong to say Tauri; keep `Electron version`, or use a generic `runtime version` if you rename the About label above.

- [x] **[P3] [6.1.0] UpdatePrompt wording: "no installer" → "no update package".**
  - 6.x `src/renderer/src/components/UpdatePrompt.tsx`: `This release has no installer for your system. Download the portable build and unpack it.` → `This release has no update package for your system. Download the portable build and unpack it.`
  - 5.0.0 still uses the old string. Optional copy change; in 5 (Electron NSIS) "installer" is still accurate unless you want wording parity.

- [x] **[P3] [6.1.0] Update progress wording: "Starting the installer…" / "Installer started" → "Starting the update…" / "Update started".**
  - Appears in both `src/renderer/src/components/UpdatePrompt.tsx` (`UpdateMeter`) and `src/renderer/src/pages/Settings.tsx` (`UpdateStatus`) in 6.1.0. 5.0.0 has the old strings in both files. Copy only if you want exact wording parity.

- [x] **[P3] [6.1.0] Laser renderer CSS: `.laser-canvas { pointer-events: none; }`.**
  - 5.0.0 `src/renderer/src/styles.css` has `pointer-events: auto`. This is part of the click-through laser fix in P1 above; only apply with that change.

- [x] **[P3] [6.0.0] Optional explicit capture overlay reset event.**
  - 6.x adds `captureOverlayReset: 'capture:overlay-reset'` to `IPC` and `api.capture.onReset()`; `Overlay.tsx` sets `init` to null on reset. 5.0.0 already resets because `windows.hideOverlays()` sends `captureOverlayPush: null` to every overlay. Add the separate event only as cleaner parity with 6's cleanup fix; not required for the common path.

---

## Verified already present in 5.0.0 (no port needed)

- [x] Home/tray/single-instance behavior: `showHome()` restores minimized, shows and focuses; second-instance/activate calls `showHome()`; closed Home is recreated (`src/main/index.ts`, `windows.ts`). 6.0.0's "Home comes back" fix was a Tauri migration regression fix, not missing in 5.0.0.
- [x] Tray behavior: left-click toggle respects `singleClickTray`, double-click captures, tooltip shows `Snapleaf — press <hotkey> to capture`/`hotkey not set`, menu items/labels, About dialog, and capture hide/restore (`src/main/tray.ts` vs `tray.rs`). No menu/label changes in 6.
- [x] Capture stale-decode show guard: 5.0.0 `startRegion()` checks `this.session?.id !== sessionId` before showing active/other overlays (the non-cleanup part of `c1fdfe1` is already there; the cleanup gaps are the P1 item above).
- [x] `hideOverlays()` resets every overlay via `captureOverlayPush: null` and resets click-through, matching 6's overall reset outcome for the normal path.
- [x] Print image-load wait: 5.0.0 `src/main/print.ts` already waits for `document.images[0].complete`/`onload` before `webContents.print`; only the hidden-window/visibility lifecycle needs the P1 fix.
- [x] Update proxy support: 5.0.0 `applyProxy()` configures Electron `session.defaultSession.setProxy` for system/none/manual and `net.fetch` uses that session; 6.0.0's proxy fix was restoring behavior after the Tauri port.
- [x] Update security/download checks in 5.0.0: HTTPS + GitHub/rajatmalik.dev/feed-origin allowlist, redirect URL re-check, content-length/size check, empty-file check, SHA-256 verification, cancellation, unique filename for portable downloads, progress, What's New/Remind/Skip notifications. (Only install unique/lock retry and explicit UA are P1/P2 above.)
- [x] Update notification detail: 5.0.0 includes the portable/downloadable body (`Open Snapleaf to download the portable build.`), notification icon, and click-to-show-home; 6.0.0's `updates.rs`/`notify.rs` lost the portable body and icon/click extras — **keep 5's behavior**, do not copy.
- [x] Audio pause/resume/mute basics in 5.0.0: `RecordingPipeline.pause()/resume()` pause/resume MediaRecorder together, `setMuted()` ramps master gain to 0 leaving a silent audio track, mic/system mixing, system audio source picked for selected display, GIF export, `recording.ts` session ownership/chunk-size/finish validation. (Only the P1 stale-buffer verification/hardening and P1 mic Check-access probe are gaps.)
- [x] Live annotation renderer/backend parity: 5.0.0 has `setToolbarHover` (DOM hover), live magnifier screen stream (`magnifierSource`), display recovery `migrateDocuments`, `recoverDisplay`, `onResume` sleep/unlock reattach, pause card, close prompt, snapshots, spotlight polling, document mirroring. 6.0.0's `magnifierFrame` polling image and `setToolbarBounds`/`poll_toolbar_hover` are Tauri/WebView2 adaptations because pointer forwarding differs; 5.0.0 already has working equivalents — no port needed.
- [x] `AnnotateDrag` pill: 6.0.0 `pages/AnnotateDrag.tsx` renders the exact same markup/styles/text (`Move annotation`) that 5.0.0 already embeds in `src/main/windows.ts` `ANNOTATE_DRAG_HTML`; no functional difference.
- [x] Old capture links: 5.0.0 already serves `snapleaf://capture/...` via `protocol.ts` and libraries store that URL; 6.0.0's `http://snapleaf.localhost/...` + library URL normalization is Windows/WebView2-specific only — do not change 5's URL scheme.
- [x] Recording settings normalization, path/saving collision loops, GIF output limits/extension handling, OCR language/recognize/save/copy logic, logger rotation/300-line diagnostics, tray About text, live annotation close/pause/restore logic, and system PrintScreen takeover basic flow are already present in 5.0.0 (only the specific differences listed above remain).

---

## Do NOT copy from 6 (regressions or Tauri/WebView-specific)

- 6's Windows recorder writes MP4 only; Settings **WebM** option records MP4 and native recording is Windows-only. Keep 5.0.0's real MP4/WebM `MediaRecorder` path and macOS/Linux support.
- 6's `updates.rs` `is_allowed_url` compares only host (not origin/port) for the feed URL; 5's `isAllowedUrl` requires HTTPS + same origin as feed plus trusted hosts — keep 5's stricter check.
- 6's `updates.rs` `notes()` changelog fallback constructs `releases/tag/v{APP_VERSION}` instead of the requested `wanted` version (visible in 6 code as a likely bug); keep 5's `v${wanted}` behavior.
- 6's update notification drops the portable-build body branch and icon/click extras in places; 5 already has richer notification behavior.
- 6's `settings.rs` deep-merges arbitrary JSON into defaults without 5's `normalizeSettings()` validation/clamping; keep 5's validator. (Only port the whitespace-directory trim from P2.)
- 6's OCR command/backend no longer enforces 5's 4,000,000-character copy/save limits (`ocr.ts`/`ipc.ts` in 5); keep 5's limits.
- 6's `recording.rs` `permissions()` hardcodes `screen: "granted"` and derives mic state only from saved settings; keep 5's OS-status reads (while adding the P1 active Windows probe).
- 6's `open_privacy_settings` returns false on non-Windows; 5 supports macOS privacy URLs; keep 5.
- 6's `app_show_item` always calls `reveal_in_folder`; 5 handles directories vs files correctly; keep 5.
- 6's native auto-scroll has no equivalent of 5's 300-wheel/156 s safety stop; if porting native input, keep a safety cap.
- 6's laser `deactivate()` clears the trail and hides immediately on key release; 5 fades the trail for `fadeSeconds` then hides. This is a behavior change, not clearly a fix — keep 5's fade unless you intentionally want 6's immediate hide.
- 6's `library.rs` rewrites stored URLs to `http://snapleaf.localhost/capture/...`; WebView2-only, keep `snapleaf://`.
- 6's Tauri/WebView2 host items (CSP `ipc:`/`snapleaf.localhost`, `hide_window` native ShowWindow, `print` token job, `magnifierFrame`, `setToolbarBounds`, `package.rs` identity, Store `status:'store'`, MSIX/NSIS/MSI/portable/silent/offline WebView2, CI/version scripts, Cargo/Tauri config/icons) are excluded by request.
- `Settings.tsx` "Updates from Microsoft Store" UI/`status:'store'`/`UpdatePrompt` Store comment and `shared/types.ts` `UpdateStatus = 'store'` — Store-only; skip.
- `Settings.tsx` "Tauri runtime" diagnostics note — do not copy literally; 5 uses Electron.
