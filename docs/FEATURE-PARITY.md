# Feature parity

Legend: **Done** = implemented and exercised; **Better** = implemented with a deliberate
UX/privacy improvement; **Partial** = present with a documented limitation; **Different** =
intentionally replaced; **Todo** = not implemented.

## Capture

| Feature | Lightshot | Snapleaf | Notes |
| --- | --- | --- | --- |
| Region selection | Done | **Better** | Rectangle, ellipse, or freehand lasso; a square icon-only shape strip above the selection, built from the same 20px parts as the tool rail and action bar, keeps the shape changeable after drawing; transparent pixels outside non-rectangular shapes; drag, size readout in the hint bar, eight square resize handles (four corners + four edges), drag-to-move hand tool, magnifier + pixel color, remembered region |
| Inline markup on selection | Done | **Better** | 20px icon-only square rail/action bar beside the selection, `#1E90FF` active states and branding, solid single-color annotations with no second outline, numbered steps, per-object eraser, color/size panels, undo/redo, smart edge flipping; markup tools are opt-in so the default drag moves the selection |
| Full-screen capture | Done | **Better** | The overlay's Screens menu lists every connected display and preselects the chosen monitor's full screen. The target gets a blue frame and Selected badge; other displays show Not selected with Use this display. Cursor display remains the default |
| Global PrintScreen | Done | **Better** | Takes the bare PrtSc key from Windows Snipping Tool through the per-user setting, restores it when disabled, and warns when Windows still owns it; Win-key shell shortcuts remain reserved |
| Multi-monitor | Done | **Better** | Per-display overlays, DPI-aware crops, and a Screens menu for choosing any connected display's full screen; dragging a selection across monitor boundaries composites each display's frozen screenshot into one output |
| Window-under-cursor detection | Basic | **Done** | Windows native window detection highlights the window under the pointer; click selects it, and Home has a one-click window picker powered by `desktopCapturer` |
| Keep last selection | Done | **Done** | Stored per display |
| Include cursor | Done | **Done** | Region captures draw the pointer; full-screen quick actions capture the real system cursor on Windows (when enabled) |
| Dim outside selection | Done | **Done** | Adjustable opacity |
| Magnifier | Done | **Better** | Shows physical coordinates and sampled color |
| Delay capture | Not present | **Better** | Home delay selector and tray submenu offer 3/5/10-second delays, plus an instant repeat-last-region trigger |
| Drag-and-drop / paste image | Open file only | **Better** | Open image, import an image from the clipboard into the editor/gallery, and paste (`Ctrl+V`) or drag/drop images onto the editor canvas as movable patches (also wired as the `clipboard` capture source) |
| Freeze-frame animation | Not present | **Better** | Overlay opens with a short freeze-frame settle animation; the frozen desktop is captured before the overlay is shown so open menus/transient UI are preserved |

## Editor

| Feature | Lightshot | Snapleaf | Notes |
| --- | --- | --- | --- |
| Pen | Done | **Done** | Smoothed freehand |
| Line | Done | **Done** | |
| Arrow | Done | **Done** | Filled arrowhead |
| Rectangle | Done | **Done** | |
| Circle/ellipse | Done | **Done** | |
| Marker/highlighter | Done | **Done** | Translucent, thicker stroke |
| Text | Done | **Done** | Inline textarea; commit with Ctrl+Enter or blur |
| Color picker | Done | **Better** | Swatches, custom color, recent default |
| Stroke size | Done | **Better** | Slider + number + bracket shortcuts |
| Undo | Done | **Done** | 40-step history |
| Redo | Not present | **Better** | Button + Ctrl+Shift+Z/Ctrl+Y |
| Blur | Done | **Better** | Pixelate or Gaussian blur redaction patch with adjustable strength; arbitrary rect |
| Crop | Not present | **Better** | Rectangle, ellipse or freehand lasso crop with preview, apply, and multi-step crop undo/redo |
| Zoom / fit | Not present | **Better** | Zoom controls; fit-to-window |
| Clear all markup | Not explicit | **Better** | Trash button with undo |
| Per-object eraser | Not present | **Better** | Removes one annotation or numbered step per click; undo restores only that removal |
| Step numbers/callouts | Not present | **Better** | Auto-numbered badges 1, 2, 3... in inline and full editor |
| Move/edit existing annotation | Not present | **Better** | Select tool selects any annotation with eight handles for move/resize plus Delete; undo/redo restores it |
| Shapes with fill | Not present | **Better** | Filled and dashed shapes, rounded rectangles, plus dim and spotlight overlays |
| Saved editor presets | Not present | **Better** | Built-in Teaching/Demo/Review presets plus save custom colour/width/font/redaction presets |
| Paste / drop image in editor | Not present | **Better** | `Ctrl+V` or drag/drop adds an image patch that can be selected, moved and resized |
| Inline vs full editor | Inline toolbar only | **Better** | Both: act inline immediately or press Edit for the full editor |
| Copy | Done | **Done** | PNG to clipboard (Electron 45 ClipboardItem); inline and editor |
| Save | Done | **Done** | PNG/JPEG, quality, filename pattern, folder; inline and editor, with a stable dialog parent so inline Save writes the file |
| Print | Done | **Done** | System print dialog from inline or editor |
> Historical comparison for the 5.x line. The local upload/share server and upload window were
> removed in 7.0; current builds are screenshot/recording/annotation tools with no sharing server.

## Sharing & local gallery

| Feature | Lightshot | Snapleaf | Notes |
| --- | --- | --- | --- |
| Upload service | prntscr.com | **Not offered** | Removed in 7.0; screenshots stay local |
| Short/direct links, QR share window | Done | **Not offered** | Removed with the local server |
| Social share targets | Done | **Different** | Copy the image to the clipboard and share manually |
| Upload expiration / one-time links / tokens | Done / Vendor | **Not planned** | No sharing server or remote storage |
| Gallery | Account gallery | **Better** | Local searchable gallery for captures; open, reveal, delete |
| Sign-in / account | Required for gallery | **Different** | No account; everything local |
| Delete capture | Vendor | **Done** | Deletes local file + record |
| Public cloud hosting | Vendor | **Not planned** | Local-only product; no reverse-proxy/tunnel feature |
| Gallery bulk export / storage cleanup | Vendor | **Better** | Multi-select captures and recordings; export selected files to a chosen folder, bulk delete, and clean up orphaned/old files and missing records |
| Recordings library | Vendor | **Better** | Recordings tab in the Gallery; finished recordings persist in a first-class library with trim, captions and timeline annotations |

## App, options, and platform

| Feature | Lightshot | Snapleaf | Notes |
| --- | --- | --- | --- |
| Tray app | Done | **Better** | Capture, delayed capture, repeat last region, full screen, gallery, settings, quit |
| Tray tooltip | Done | **Done** | Shows current hotkey |
| Global capture hotkey | Done | **Done** | PrintScreen default; recorder + conflict messages |
| Instant save fullscreen | Done | **Done** | Configurable, disabled by default |
| Notifications | Done | **Done** | Native notifications; toggle |
| Capture cursor | Done | **Partial** | Region only (see above) |
| PNG optimization | OptiPNG | **Better** | Built-in adaptive-filter + zlib level-9 recompressor keeping the smaller PNG, not an external OptiPNG/pngquant binary |
| Proxy | Done | **Done** | System/none/manual through the Electron session |
| Themes | Not present | **Better** | System/light/dark |
| Language selection | 54 locales | **Better** | Offline translation catalog with selector, RTL layout and CJK/Arabic font stacks; core shell localized, untranslated strings fall back to English |
| Launch at login | Not in UI | **Better** | Settings toggle; Windows/macOS login items and Linux XDG autostart |
| Portable mode | Not present | **Better** | `npm run dist:portable` Windows portable build; user data stays in a `SnapleafData` folder beside the executable |
| Recording effects | Not present | **Better** | Optional camera bubble, cursor emphasis ring, click highlights, trim and timeline caption/highlight annotations |
| Captions / transcription | Not present | **Better** | Optional local-only Whisper CLI transcription with an explicit language selector, editable captions and SRT export |
| Single instance | Done | **Done** | Second launch focuses the dashboard |
| Auto-update | Vendor updater | **Better** | On-launch manifest check, update card + one notification per version, Remind me later / Skip this version; downloads the matching installer in-app with progress, verifies SHA-256, starts the setup, and shows a one-time What's New card. Portable-only releases are downloaded, never run |
| Telemetry | Google Analytics | **Better** | None |
| Browser extension/plugin | Legacy NPAPI | **Different** | Standalone only |
| macOS/Linux | Lightshot has a Mac build | **Partial** | Electron code is cross-platform and installers build; capture/tray QA is still pending |

## UX improvements over Lightshot

1. A real dashboard with a giant capture action, recent work, and onboarding.
2. **Both workflows at once**: the familiar inline tool rail/action bar during selection,
   plus a roomy full editor when needed.
3. Labeled tools and visible keyboard shortcuts instead of tiny unlabeled toolbar glyphs.
4. Inline color/size popovers, eight selection resize handles, drag-to-move hand,
   undo/redo, numbered steps, a per-object eraser, and clear-all markup.
5. Redo, crop, zoom, clear-all markup, and pixelation as first-class tools.
6. Copy, save, or print locally — no upload/share window or QR step.
7. Searchable local gallery that refreshes live and keeps screenshots on this computer.
8. Human-readable hotkey errors and a shortcut recorder.
9. No account, no ads, no analytics, no vendor lock-in.
10. Everything is stored in a predictable per-user application data folder.
11. A `?` shortcut sheet, in-app updates with checksum verification and What's New,
    and a copyable local diagnostics report.

## Explicit non-goals

- Reproducing Lightshot's proprietary code, icons, skins, translations, or name.
- Providing a drop-in replacement for prntscr.com accounts or hosted links.
- Circumventing vendor licensing or automating the vendor's service.

The remaining **Todo** items are tracked in [ROADMAP.md](ROADMAP.md).
