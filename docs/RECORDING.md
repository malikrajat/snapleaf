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
   **Download MP4**, a **GIF** download, and a Discard/Close control. There is no
   preview window and no second screen.

Settings for recording live in **Settings → Capture** next to the existing
capture options.

## Native pipeline

The recorder is implemented in Rust, not by a hidden browser recorder:

```
Tauri host
  RecordingService (lazy)
    - starts the capture overlay session and validates the owner window
    - Windows Graphics Capture monitor item → crop → BGRA frame
    - Media Foundation H.264 encoder + AAC encoder → MP4 (<id>.part)
    - monitor thread finalizes the encoder when Stop is pressed
    - save: native Save dialog + copy
    - discard: delete the temporary recording
  AudioCapture
    - cpal microphone + optional WASAPI loopback
    - linear resampler and stereo mixer at 48 kHz
    - clears buffers on pause/resume so audio never lags the video

renderer (OverlaySession)
  existing capture image + selection + annotations
    - transparent hole inside the selection so the desktop is live
    - in-place recording dock: timer, level, mute, mic, pause, Stop
    - ready dock: format, duration, size, Download, GIF, Discard, Close
```

The native encoder writes MP4. The Settings **WebM** option records MP4 in this
build and the dock warns that the container fell back. The file name, MIME type
and result use the actual format returned by `recording_prepare`.

## Lazy loading

- `src-tauri/src/recording.rs` and `recording_win.rs` are part of the desktop
  host; the expensive capture APIs start only after Record.
- `src/renderer/src/lib/recording-pipeline.ts` and
  `recording-devices.ts` are dynamic imports triggered by Record / the audio
  menu. Their build chunks are separate.
- GIF conversion is a separate lazy `gif-export-*.js` chunk.
- Full-page capture has its own lazy `scroll-capture-*.js` chunk.
- No permission is touched at launch, install, editor or settings time.
  Microphone access is requested on Record or when the audio menu probes a
  device.

## IPC surface

| Command | Purpose |
| --- | --- |
| `recording_permissions` | Read-only OS status; never prompts |
| `recording_request_microphone` | Open and briefly sample the default input to trigger/verify Windows consent |
| `recording_mark_permission` | Persist a successful grant |
| `recording_open_privacy` | Open the matching OS privacy/sound pane |
| `recording_begin` | Validate display/region and create the session and temp file |
| `recording_prepare` | Start the native capture/encoder and return actual format/size |
| `recording_start` | Start writing frames |
| `recording_pause` / `recording_resume` | Pause/resume video and clear buffered audio |
| `recording_mute` | Write silence without deleting the audio track |
| `recording_switch_microphone` | Restart the mic source inside the live mix |
| `recording_finish` | Stop, finalize the encoder, rename the file, return metadata |
| `recording_status` | Live level and byte telemetry for the dock |
| `recording_read` | Hand the finished video to the renderer for GIF conversion |
| `recording_save` | Save dialog + copy the original MP4 |
| `recording_save_gif` | Validate and save GIF bytes produced by the renderer |
| `recording_discard` | Delete the temporary recording |

All commands validate that the sender owns the active session before touching a
file.

## Permissions

| Platform | Microphone | Screen | System audio |
| --- | --- | --- | --- |
| Windows 10/11 | Windows privacy prompt on first cpal stream; deep link `ms-settings:privacy-microphone`. Status is advisory. | No per-app permission; Snapleaf records only the selected rectangle. | WASAPI loopback of the default render device; follows the default output. |
| macOS | `askForMediaAccess`, TCC prompt, `NSMicrophoneUsageDescription`. | TCC Screen Recording; `NSScreenCaptureUsageDescription`. | Declared in Info.plist; native recording is Windows-only in this build. |
| Linux | PulseAudio/PipeWire through cpal. | X11/portal screenshot capture. | Best effort through loopback; native recording is Windows-only in this build. |

Rules:

1. Nothing is requested at install or app start-up.
2. A denial is non-blocking: the video still records and the dock shows a
   warning and an OS settings action.
3. Success is remembered in recording settings; the OS remains authoritative.

## Pause, resume and mute

Pause stops sending frames and clears buffered audio. The elapsed timer freezes
and the output omits the paused period. Resume continues the same encoder and
the same file:

- Audio disabled: video alone continues.
- Muted: the mute gain stays in effect after resume; a real silent audio track
  remains.
- A microphone switch while paused reconnects the new source before resume.
- Stop works from either recording or paused state.

## Audio

Microphone and loopback sources are captured at their native sample rates, then
linearly resampled to 48 kHz stereo. When both sources are selected they are
mixed; when only one is selected it is passed through. Buffered audio is capped
to two seconds and cleared on pause/resume, preventing old sound from leaking
into the resumed file. The muted path writes zero samples instead of removing
the track.

## Verification

- Unit tests cover recording settings normalization, container mapping, output
  sizing, bitrate bounds, GIF sizing and vertical-scroll overlap detection.
- Tauri E2E records a region with no audio, pauses/resumes, stops, saves an MP4,
  parses `ftyp`/`mvhd`, and confirms the duration excludes the paused period.
- A second E2E recording selects system audio and confirms the MP4 contains an
  AAC (`mp4a`) track even when the desktop is quiet.
- OCR, live annotation and update tests run in the same overlay session and
  verify no recorder preview window or upload step is introduced.
- Manual audio check: record speech with microphone, mute for several seconds,
  unmute, and inspect the file to confirm the muted section is silent while the
  track remains.
