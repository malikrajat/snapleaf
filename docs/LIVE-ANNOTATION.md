# Live annotation over the running screen

Live annotation is the transparent layer you use while presenting, teaching or
demoing. It behaves like the annotation bar in a meeting app:

- The screen underneath stays live. There is no frozen screenshot, no hidden
  windows and no recording when the layer opens.
- A floating toolbar appears on the display where you started. Drag its grip, or
  the collapsed **Annotate** pill, to any position on any connected display and
  release it there; the drawings stay put. The monitor button moves it to the
  next display, and the options panel can move it directly.
- The **Pointer** tool passes clicks through to the app underneath. Your drawings
  stay visible, so you can open menus, type in another app and then pick a pen to
  mark something again.
- **Select** lets you move, resize or delete one drawing without clearing the rest.
- Closing follows **Settings → Live annotation → When closing**: keep the
  drawings hidden for next time (default), clear them, or ask each time.

- The default shortcut is **Alt+Shift+A**. Change it, choose a default tool and set
  colors, styles, tool keys, toolbar position, click highlight, optional dim,
  magnifier size and snapshot destination in **Settings → Live annotation**.

New in Phase 2:

- **Pointer ring** — persistent contrast ring around the system pointer (`showPointerRing`).
- **Click effect styles** — ring, ripple or dot; per-tool click highlight switches
  in Settings (`clickEffect`, `clickEffectTools`) with the global `showClicks` switch.
- **Dim presets** — 0%, 10%, 20%, 30% quick buttons beside the dim slider.
- **Toolbar on every monitor** — `toolbarOnEveryMonitor` shows a toolbar on each
  display; `toolbarFollowMouse` moves the primary toolbar to the display under the
  pointer automatically.
- **Undo history panel** — every change gets a label (Pen stroke, Step, Move drawing,
  Clear all, ...). Open it from the History toolbar button or `Ctrl+H`; click any
  step to undo/redo to that point.
- **Remembered defaults** — last-used tool, colors, widths, fills, dim/click options,
  recording and motion toggles are saved back into Settings automatically.
- **Auto-clear** — `autoClearSeconds` clears temporary drawings after the configured
  idle time via an undoable Clear-all step; 0 keeps drawings until you clear them.
- **Recording integration** — `includeInRecording` keeps the live ink layer visible
  during a screen recording (toolbar, selection bar and pointer UI hidden, input
  click-through) so the drawings are captured in the recording. Normal captures still
  hide the live layer and restore it after the capture overlay closes.
- **Clipboard + Gallery snapshot** — the Save destination list adds **Copy to
  clipboard** and **Copy to clipboard + Gallery** in addition to Gallery/folder/file.
- **Keyboard-only control** — `F6` focuses the toolbar (or the open popover), arrows /
  Home / End move focus, Enter/Space activate, and shortcuts cover history, spotlight,
  timer, save-area, lock, pause, tools, stroke size and clearing:
  - `Ctrl+H` history panel
  - `Ctrl+Shift+F` spotlight
  - `Ctrl+Shift+T` timer
  - `Ctrl+Shift+A` save selected area
  - `Delete` deletes the selected drawing, or clears all drawings when nothing is selected
  - `F6` then arrows/Enter operate the toolbar and popovers without a mouse
- **Reduced motion** — `reduceMotion` (and the OS `prefers-reduced-motion` preference)
  uses static click effects, calmer laser strokes and stationary reactions.

Each display gets its own transparent layer, anchored to that display's own DPI.
That keeps pointer coordinates exact on mixed-scaling multi-monitor setups and
lets a display resolution change restore the drawings instead of clearing them.

The existing hold-to-laser shortcut on the Laser settings page keeps working when
live annotation is closed.

## Tools

Every tool key can be changed in Settings. The defaults are:

| Tool | Default key | Notes |
| --- | --- | --- |
| Pointer | `V` | Clicks go to the app underneath |
| Select | `S` | Click a drawing to move it; drag a handle to resize; Delete removes it |
| Magnifier | `G` | A live zoom lens beside the cursor |
| Laser | `K` | Uses the color, thickness and fade from Laser settings |
| Pen | `P` | Smooth freehand |
| Highlighter | `H` | Wide, translucent stroke |
| Pixel eraser | `Q` | Erases ink pixels under the cursor; grid-with-X icon |
| Object eraser | `E` | Removes a whole drawing or numbered step; eraser icon |
| Line | `L` | Straight; can be dashed |
| Curved line | `U` | Smooth bow-shaped line with no arrowhead |
| Curved arrow | `C` | A bow-shaped arrow |
| Arrow | `A` | Straight arrow with a filled head |
| Rectangle | `R` | Can be filled and/or dashed |
| Ellipse | `O` | Can be filled and/or dashed |
| Triangle | `T` | Can be filled and/or dashed |
| Diamond | `D` | Can be filled and/or dashed |
| Text | `X` | Bold, background and outline options |
| Sticky note / callout | `N` | Type into a colored note with an optional tail |
| Numbered step | `1` | Auto-numbered circle |
| Emoji stamp | `M` | Persistent emoji |
| Emoji reaction | `J` | Pops up and fades away |
| Eyedropper | `I` | Picks a color from the screen |

## Hold for a temporary tool

Hold a key to switch tools without changing the selected toolbar tool:

| Hold | Default | What happens |
| --- | --- | --- |
| Temporary pointer | `Space` | Move the cursor and click apps underneath |
| Temporary laser | Backquote key | Draw a quick laser trail |
| Temporary eraser | `Z` | Erase while the key is held |

Release the key to return to the previous tool. These keys are configurable in
Settings → Live annotation.

## Toolbar

- Drag the grip at the left of the toolbar to move it anywhere on the display,
  or across display boundaries. A small **Move annotation** pill follows the
  pointer during the drag and the toolbar drops where you release it. The
  position is remembered per display.
- The collapsed **Annotate** pill is draggable too: drag it to move, click it to
  expand. A drag does not accidentally expand the pill.
- With more than one monitor, the monitor button moves the toolbar to the next
  display. **Options → Toolbar display** lists every screen and moves the
  toolbar directly. Only the controls move; drawings stay on their displays.
- **Tab** or the collapse button hides the toolbar behind a small **Annotate**
  pill. Click the pill or press Tab to bring it back. Hovering the pill also
  expands it after a short delay.
- The toolbar can sit at the top, bottom, left or right; left and right turn it
  into a vertical rail. It can start collapsed and/or compact, and size and
  transparency are adjustable in Settings. A high-contrast mode uses a solid
  black toolbar with yellow active tools. An optional auto-hide timer collapses
  it to the pill after a few idle seconds.
- The style panel has colors, recent colors, stroke width, highlighter width,
  text size, fill shapes, dashed lines, bold text, text background and text
  outline.
- **Presets** in the options panel switch the tool and styling in one click:
  Teaching (red pen, wide highlighter, click rings), Demo (pointer-first, blue
  ink) and Review (orange arrow, dashed shapes, light dim).
- **Copy** puts the screen + drawings on the clipboard immediately.
- **Save** follows Settings → Live annotation → Snapshot destination:
  Gallery, the save folder (Pictures/Snapleaf by default), a file dialog, or
  file + Gallery.
- **Save area** switches to a crosshair: drag the region to keep and only that
  part of the screen + ink is saved. Esc cancels.
- **Editor** adds the snapshot to the Gallery and opens it in the full editor.
- **Print** opens the system print dialog. The annotation layers hide while the
  dialog is open and return afterwards.
- Undo, redo and clear are in the toolbar. Delete removes only the selected item.
  Undo history is capped by both step count and memory so very long sessions stay
  predictable.

## Presenter tools

- **Timer** opens a stopwatch or countdown. The floating clock stays on screen
  while you present, survives pause, and is never written into a snapshot.
- A countdown also shows a large centre-screen number before you begin.
- **Spotlight** darkens the desktop around the active application window and
  follows it when you switch apps on Windows. On macOS/Linux it centres the
  spotlight on the active display. Toggle it again to return to the full screen.
- **Lock drawings** makes the layer click-through so you can operate the app
  underneath without drawing by accident. The lock button or **Ctrl+L** toggles
  it.
- **Pause** hides every layer without clearing the drawings and leaves a small
  **Live annotation paused** card on screen. Press **Resume** on that card, use
  the start/close shortcut again, or use the tray menu. **End** on the card
  closes the session.
- **Ctrl+Shift+P** also pauses from the overlay.
- The system cursor can be hidden while drawing on the layer for a cleaner
  presentation.

## Drawing details

- **Curved lines** bow between the drag start and end without an arrowhead.
- **Curved arrows** use the same bow and add a filled arrow head.
- **Triangle and diamond** are in the shape group.
- **Fill shapes** draws a soft color fill plus the outline.
- **Dashed lines** applies to shapes and freehand strokes.
- **Numbered steps** keep stable numbers. Erasing step 1 leaves 2, 3, 4 untouched.
- **Sticky notes and callouts** open a text box where you click. Double-click an
  existing note with Select to edit its text.
- **Text background** uses the chosen color behind contrasting text. **Text
  outline** adds a contrasting edge around the letters. **Bold** is independent.
- **Eyedropper** hides the layer for a moment, reads the screen once, and applies
  the color under the cursor. It switches back to the pen.
- **Recent colors** are kept in the local renderer storage.
- **Emoji reactions** pop, rise and fade. **Emoji stamps** stay until erased or
  undone. The picker has a large set and accepts a custom emoji.
- **Pixel eraser** punches small holes in the ink layer without deleting a whole
  shape or note.
- **Laser styles**: line, dots or a tapered comet trail. The Laser settings still
  control the color, thickness and fade time.

## Magnifier

The magnifier uses a live screen preview stream only while the magnifier tool is
selected. It shows a circular lens beside the cursor and a small target ring at
the source point. The lens is not recorded and is not part of a snapshot. The
preview stops as soon as you switch tools or close the layer.

On macOS the first use can ask for Screen Recording permission. On other
platforms it uses the same screen-capture permission as the rest of Snapleaf.

## Save and copy are explicit

Starting the layer does not read the screen. These actions read it once:

1. **Save** or **Copy** hides the transparent layer for a moment.
2. The display that owns the toolbar is read.
3. The renderer draws its transparent annotation canvas over that screen image.
4. Save writes the result according to Settings; Copy puts it on the clipboard.

The toolbar, selection handles, spotlight, timer and magnifier lens are not
included in the saved image. Only the screen + ink + dim + transient click
effects are saved. Folder saves use the folder and filename pattern from
Settings → Saving (Pictures/Snapleaf by default); gallery captures are stored as
the `annotation` source.

The eyedropper also reads the display once, but only to sample a single pixel.

## Lazy loading

Live annotation is not part of startup or screenshots:

- `src/main/live-annotate.ts` is dynamically imported the first time the feature
  is opened. The build emits it as `out/main/live-annotate-*.js`.
- The renderer page is a `React.lazy` route, emitted as
  `out/renderer/assets/LiveAnnotate-*.js`.
- Once loaded, the windows stay warm for the rest of the session. Keeping the
  drawings on close hides the windows without destroying them.
- If a layer renderer exits unexpectedly, the main process recreates it and
  restores that display's committed drawings. Sleep/resume re-asserts the
  always-on-top layers and re-sends the drawings. Display add/remove/metrics
  changes rescale the affected display's drawings instead of clearing them.
- Starting a normal region or full-screen capture stops the live layer first, so
  a screenshot never inherits the toolbar.

## Limits

- Save exports the display that owns the toolbar, not every monitor stitched into
  one image. Draw across monitors for presentation, but choose the display you
  want to save.
- The magnifier samples the display where it started; moving the cursor to a
  different monitor keeps the lens on the original display.
- The screen stays live, so drawing over rapidly changing video shows the video
  moving underneath the ink.
