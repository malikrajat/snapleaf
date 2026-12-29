# Regional screen recording inside the capture overlay

Recording is not a separate mode, window, preview or screen. It lives in the
same capture overlay Snapleaf already opens for a screenshot:

1. Press the capture key (or **Capture a region**).
2. Drag a rectangle.
3. Use the same inline action bar: **Record**, audio options, Edit, Copy, Save,
   Print, Redraw, Full screen, Close.
4. Recording starts immediately in that rectangle. The tool rail stays usable,
   so the presenter can draw on the live area while the screen keeps recording.
   The Hand tool makes the inside click-through so the app being demonstrated
   can be used normally.
5. Press **Stop** in the in-overlay recording dock. The same dock then shows
   **Download MP4** (or WebM), a **GIF** download, and a Discard/Close control.
   There is no preview window and no second screen.

Settings for recording live in **Settings → Capture** next to the existing
capture options. They are not a separate settings section.

## Lazy loading

Recording still costs nothing during screenshots or app startup:

- `src/main/recording.ts` is dynamically imported the first time the overlay
  opens the audio menu or presses Record.
- `src/renderer/src/lib/recording-pipeline.ts` and
  `src/renderer/src/lib/recording-devices.ts` are dynamic imports triggered by
  Record / the audio menu.
- Their build chunks are separate (`recording-*.js`,
  `recording-pipeline-*.js`, `recording-devices-*.js`, plus `gif-export-*.js`
  only when a GIF is downloaded). Taking a screenshot, opening the
  editor/gallery/settings or launching Snapleaf does not load them.
- Full-page capture has its own lazy `scroll-capture-*.js` chunk and the pure
  `shared/scroll-stitch` matcher.
- No permission is touched at launch, install, editor or settings time. Starting
  a capture is itself the user-initiated screen read (on macOS this is where
  Screen Recording consent can appear); microphone consent is deferred until
  Record or the audio menu is used.

## Process and data flow

```
main
  RecordingService (lazy)
    - permission read/request helpers + OS deep links
    - setDisplayMediaRequestHandler for the active recording display
    - temp file (<id>.part) written in one-second chunks
    - finish: validates codec and renames to <id>.mp4/.webm
    - save: native Save dialog + copy
    - discard: delete temp file

preload
  typed window.snapleaf.recording API

renderer (OverlaySession)
  existing capture image + selection + annotations
    - dynamic RecordingPipeline: getDisplayMedia, crop, WebAudio mix,
      MediaRecorder and chunk upload
    - transparent hole inside the selection so the desktop is live
    - dynamic device enumeration in the audio popover
    - in-place recording dock: timer, level, mute, mic, Stop
    - ready dock: format, duration, size, Download, Discard, Close
```

### IPC surface

| Channel | Purpose |
| --- | --- |
| `capture:interactive` | Toggle native click-through for the overlay |
| `capture:recording-mode` | Hide the frozen overlays on other displays while one records |
| `recording:permissions` | Read-only OS status; never prompts |
| `recording:request-microphone` | Just-in-time macOS ask API; Windows/Linux defer to getUserMedia |
| `recording:mark-permission` | Persist a successful grant |
| `recording:open-settings` | Open the matching OS privacy/sound pane |
| `recording:begin` | Validate display/region, create the temp file and arm the display handler |
| `recording:chunk` | Append one MediaRecorder blob to the temp file |
| `recording:finish` | Close the stream, validate actual codec and finalize the file |
| `recording:read` | Hand the finished temp video to the renderer for GIF conversion |
| `recording:save` | Save dialog + copy the original MP4/WebM |
| `recording:save-gif` | Validate and save GIF bytes produced by the renderer |
| `recording:discard` | Delete the temp recording |

All handlers validate that the sender owns the active recording session before
touching a file.

## Permissions

| Platform | Microphone | Screen | System audio |
| --- | --- | --- | --- |
| Windows 10/11 | Windows privacy prompt on first `getUserMedia`; deep link `ms-settings:privacy-microphone`. Status is advisory. | No per-app permission; Snapleaf records only the selected rectangle. | WASAPI loopback through `setDisplayMediaRequestHandler`; follows the default output. |
| macOS 14.2+ | `askForMediaAccess`, TCC prompt, `NSMicrophoneUsageDescription`. Deep link `Privacy_Microphone`. | TCC Screen Recording; `getMediaAccessStatus('screen')`; first `getDisplayMedia` triggers consent. Deep link `Privacy_ScreenCapture`; relaunch may be required after granting. | ScreenCaptureKit loopback; `NSAudioCaptureUsageDescription` is packaged. macOS 13 reports limited support. |
| Linux | No uniform app permission; PulseAudio/PipeWire. | XDG portal/PipeWire on Wayland; X11 otherwise. The desktop may show its own source picker. | Best effort from a `Monitor of …`/Stereo Mix input. Warns when unavailable. |

Permission rules:

1. Nothing is requested at install or app start-up.
2. Reading status with `getMediaAccessStatus` never prompts.
3. The screen consent is tied to the capture surface the user invoked (on
   macOS the existing screenshot read can ask for Screen Recording). Microphone
   consent is deferred: macOS uses `askForMediaAccess`; the actual media request
   starts when Record or the audio menu probes a device.
4. Denial is non-blocking. A screen denial leaves the capture overlay open with
   an inline error dock and an **OS settings** button. A mic denial continues
   the recording video-only (or silent) with a warning and a live audio menu.
5. Success is remembered in the recording settings; the OS remains
   authoritative.

## Pause and resume

The live recording dock has a pause button beside Stop. It pauses the
`MediaRecorder`, so both the cropped video track and the mixed audio track stop
being sampled at the same instant. The elapsed timer freezes, the level meter
stops, and the output file omits the paused period. Resume continues the same
file and the same tracks:

- If audio was disabled for this recording, there is no audio track to resume;
  only video continues.
- If the recording was muted, the mute gain is still in effect after resume.
- Changing a microphone while paused reconnects it inside the same mix; it is
  heard when recording resumes.
- Pause is encoder-level, not a screenshot freeze: the desktop stays live, but
  nothing between pause and resume is written. Stop works from either state.

## Audio

```
microphone ─ mic gain ─ 80Hz high-pass ─ compressor ─┐
                                                    ├─ master ─ MediaStreamDestination ─ MediaRecorder
system loopback track ─ system gain ────────────────┘
or Linux monitor input
```

- Sources: No audio, Microphone, System audio, Mic + system.
- The default comes from **Settings → Capture → Recording audio** and can be
  changed from the in-overlay audio menu without leaving the overlay.
- The audio menu enumerates inputs lazily. Labels become readable after the
  first permission grant; an inline **Allow microphone and list devices**
  action performs that just-in-time probe.
- Changing the microphone during recording reconnects the WebAudio source
  inside the same mix destination. MediaRecorder, the video track and the file
  are untouched. Unplugging a conference device falls back to the system
  default or silence with a warning.
- Mute is a gain ramp to zero on the finished mix. The audio track stays in the
  file and records genuine silence rather than being removed. With Mic + system
  selected, the button mutes both sources. The audio panel has a labelled
  **Mute recording audio** control before and during recording; the live dock
  shows **Mute / Muted**, and **Ctrl+M** toggles it while recording.
  Bluetooth/conference headsets, laptop arrays and external mics are ordinary
  Chromium devices.
- Speech is full-band 48 kHz with echo cancellation, noise suppression, AGC,
  high-pass and gentle compression. There is no speech recognition, language
  model or prompt; Indian English, Hindi, mixed-language speech and other
  accents use the same pipeline.

## Video/container

- `getDisplayMedia` is served the selected display by the main-process handler.
- A hidden canvas crops the exact rectangle using the captured video/display
  ratio, so mixed DPI and 125%/150%/200% scaling crop correctly.
- Quality (`source`/1080p/720p) and frame rate (30/60) come from Settings.
- MIME negotiation prefers MP4 H.264 + AAC, then falls back to WebM VP9/VP8 +
  Opus. The overlay reports the actual container; the download uses it.
- One-second chunks go to a `.part` temp file, preventing renderer memory
  growth. Finish renames it to `.mp4` or `.webm`; Download copies it to the
  configured folder (Videos/Snapleaf by default).
- Closing the overlay or pressing Discard deletes the temp file. A saved copy
  remains on disk.

## GIF export

GIF is not a `MediaRecorder` container, so Snapleaf records the normal MP4 (or
WebM fallback) video first and converts it on demand:

- **Settings → Capture → Recording video → Default format** can be MP4, WebM or
  GIF. Choosing GIF still records MP4 internally, then the green Download
  button saves a `.gif`.
- The ready dock always offers both: the primary Download follows the selected
  format, and the secondary button downloads the other form (GIF from a video,
  or the original video from a GIF recording).
- Conversion runs locally in the renderer: the finished temp file is decoded,
  sampled at 10 fps, reduced to a 256-colour palette and written with `gifenc`.
  Audio is dropped because GIF has no audio track.
- Limits: the first 60 seconds, at most 960 px wide. Identical frames extend the
  previous frame's delay, so static screen content does not multiply the file.
  The conversion has a progress bar and can be cancelled; converted bytes are
  cached for Download again.
- A recording over the source-size guard is rejected with a suggestion to
  download the video instead.

## Live overlay and annotation capture

The capture overlay window is created transparent. While recording (and when
**Settings → Live annotation → Include live drawings in screen recordings** is on
for an active live-annotation layer, its ink layer is shown click-through above the
overlay with its toolbar/UI hidden so only the drawings are captured; normal captures
hide it and restore it when the overlay closes):

- The screenshot image and dim are still painted outside the selection.
- Inside the selection, the canvas is cleared so the real desktop shows through
  the transparent window.
- The animated dashed boundary is drawn just outside the crop. It stays visible
  to the presenter but is not part of the encoded video; resize handles stay
  hidden during recording.
- Existing annotations are painted into that hole. Because they are part of the
  visible desktop composition, they appear in the recording exactly as drawn.
- The existing rail is still available: pen, line, arrow, box, circle, marker,
  text, step, pixelate, eraser, colours, width, undo/redo/clear. During recording
  Pixelate reads the current live frame from the capture pipeline and paints an
  opaque pixelated patch into the hole, so passwords and other sensitive fields
  can be redacted while the recording continues. The patch is applied from that
  point forward; content shown in earlier frames is not retroactively erased, so
  apply it before revealing the sensitive field.
- Ellipse/lasso selections record their rectangular bounding box, because the
  video track is rectangular. The live hole makes that rectangle explicit.
- The Hand tool becomes **Interact**: native click-through is enabled inside the
  selection, so the user can operate the app being recorded. Hover over any
  overlay control re-enables input only for that control. Picking a drawing tool
  makes the overlay interactive again for drawing.
- Escape stops an active recording; the ready dock then shows Download.
- Other displays' frozen overlays are hidden during a recording so they do not
  block those screens.

The recording itself is cropped to the selection, so the rail/dock outside the
selection are not in the video. Full-screen selections can include controls;
this is the known limitation of using one real overlay window.

## Error states

| Situation | Behaviour |
| --- | --- |
| Screen permission denied | Error dock, OS settings link; overlay stays open. |
| Mic denied | Recording continues with a warning and silent/no-audio result; audio menu can retry. |
| Device busy | Warning; another input can be selected while recording. |
| Device unplugged | Device-change listener falls back to default or silence; recording continues. |
| No MP4 encoder | Falls back to WebM and reports it in the dock/result. |
| Encoder/disk failure | Stops the pipeline, discards the broken temp file and shows the reason in the error dock. |
| Screen share ends externally | Pipeline stops up to that point and opens the ready/download dock with a notice. |
| Overlay closed while recording | Recording is stopped/discarded during overlay teardown; no orphan window remains. |
| Full-screen region | Native click-through still works; the rail/dock may be captured because the crop is the whole screen. |

## Settings

- **Settings → Capture** now contains the screenshot options plus recording
  video, audio, permission status and output-folder cards.
- Format default is MP4; WebM and GIF are available. Quality, fps, audio source,
  download folder and last microphone are stored there.
- Permission rows show current OS state and open the matching privacy/sound
  pane. The Check access button is the only path that may prompt from Settings.

## Verification

Automated coverage:

- Unit tests (`npm test`) cover recording settings normalization (including camera/cursor/click
  effects and caption language), caption language defaults, SRT parsing/formatting, MIME
  preference/fallback, container mapping, output sizing, bitrate bounds, and GIF sizing/sampling.
- Electron E2E (`npm run test:e2e`) drives the real capture overlay with a fake media device:
  Record → Pause → Resume → Mute/Unmute → Stop → ready dock → Download MP4 through a stubbed
  native save dialog with the overlay as dialog parent. It also opens the Recording Editor,
  verifies the trim/language controls, adds a caption cue, exports an edited copy into the
  recordings library, and closes/discards the ready session.
- Visual regression covers the live recording dock and ready dock fixtures; the load test seeds
  recordings in the Gallery library and verifies the Recordings tab/list.

Manual checks (still recommended because they depend on hardware, OS permissions or long runs):

- Pause/resume: record with microphone + system audio, pause for several seconds, resume, and
  listen to confirm no stale buffered audio and that duration excludes the paused period.
- Mute: record speech, mute for several seconds, unmute, then confirm the muted section is
  silent while the audio track remains.
- Inspect an MP4 from a live region recording to confirm the transparent selection hole records
  the live desktop (not a black box), live annotation ink appears, and the animated dashed
  boundary outside the crop is absent.
- Exercise camera bubble, cursor emphasis and click highlights visually in a short recording
  (webcam permission and global input hook).
- Platform checks: macOS permission relaunch, Linux Wayland portal and PipeWire monitor-source
  audio, full-screen recording controls visibility, and long-session disk throughput.
