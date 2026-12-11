# Live Annotation — Improvement Checklist

Change `- [ ]` to `- [x]` when an item is done.

## Current baseline (done)

- [x] Transparent layer over the running screen — no screenshot or recording on start
- [x] Floating toolbar on the display under the mouse
- [x] Pointer tool with click-through to apps underneath
- [x] Pen, highlighter, laser, line, arrow, rectangle, ellipse, text, emoji, eraser
- [x] Undo, redo and clear
- [x] Color and size picker
- [x] Save snapshot to the Gallery on demand
- [x] Close behaviour — clear, keep hidden or ask
- [x] Start/close shortcut (`Alt + Shift + A` by default)
- [x] Settings → Live annotation section
- [x] Lazy-loaded main module and renderer page
- [x] Magnifier / zoom lens
- [x] Collapsible toolbar pill
- [x] Select, move, resize and delete a single drawing
- [x] Copy snapshot to the clipboard
- [x] Save to Gallery, the save folder, a file dialog, or both
- [x] Custom shortcut for every tool
- [x] Hold-to-temporarily-switch pointer, laser and eraser
- [x] Curved arrows, triangles and diamonds
- [x] Filled and dashed shapes
- [x] Numbered steps
- [x] Sticky notes / callout bubbles
- [x] Text background, outline and bold
- [x] Eyedropper
- [x] Recent colors
- [x] Laser dot mode and line/dot/comet trail styles
- [x] Emoji reactions that pop and fade
- [x] More emoji choices and custom emoji
- [x] Pixel eraser for a small part of a stroke

## Best first additions

- [x] **Spotlight mode** — darken the screen around the active application window
- [x] **Magnifier / zoom lens** — show a zoomed circle near the cursor for small details
- [x] **Collapse the toolbar** — hide the big toolbar behind a small pill; reopen by hover or shortcut
- [x] **Select and move drawings** — click a drawing to move, resize or delete just that item
- [x] **Copy snapshot** — add Copy to clipboard next to Save
- [x] **Save as file** — save to PNG/JPEG directly, or choose Gallery in Settings
- [x] **Custom tool shortcuts** — assign a key to every tool, not only start/close
- [x] **Hold-to-temporarily-switch** — hold a key to use pointer, laser or eraser without changing the selected tool

## Better drawing tools

- [x] Curved arrows
- [x] Triangle and diamond shapes
- [x] Filled or outlined shapes
- [x] Dashed lines
- [x] Numbered steps — 1, 2, 3 circles
- [x] Sticky notes / callout bubbles
- [x] Text background or outline for readability on any screen
- [x] Bold / normal text choice
- [x] Eyedropper — pick a color already on screen
- [x] Recent colors
- [x] Laser dot mode — a simple dot instead of a line
- [x] Laser trail styles
- [x] Emoji reactions that pop and fade — 👍 ❤️ 👏 🎉
- [x] More emoji choices / custom emoji
- [x] Pixel eraser — erase only a small part of a stroke

## Presenter features

- [ ] Pointer ring — show a circle around the system cursor
- [ ] Click effect styles — choose ring, ripple or dot
- [ ] Screen dim presets — 0%, 10%, 20%, 30%
- [x] On-screen timer / stopwatch
- [x] Countdown before presenting
- [x] Spotlight around the active window
- [x] Lock drawings — prevent accidental drawing while talking
- [x] Pause annotation mode — hide the layer for a moment without clearing it

## Toolbar improvements

- [x] Drag the toolbar anywhere
- [x] Remember toolbar position per monitor
- [ ] Toolbar on every monitor
- [ ] Toolbar follows the mouse to another monitor
- [x] Toolbar size and transparency controls
- [x] Auto-hide the toolbar after a few seconds
- [x] Compact mode — smaller icons and less space
- [ ] Undo history panel
- [x] Tool presets / profiles — Teaching, Demo, Review

## Settings improvements

- [ ] Remember last used color and tool
- [x] Choose what happens on close — clear, keep hidden, or ask
- [x] Keep drawings after a monitor change
- [x] Default snapshot destination — Gallery, save folder or file dialog
- [x] Default snapshot format — PNG or JPEG
- [ ] Auto-clear temporary drawings after a number of seconds
- [x] Show or hide the system cursor
- [ ] Turn off click highlight per tool
- [x] Start with the toolbar collapsed
- [x] Choose top, bottom, left or right toolbar position

## Reliability and performance

- [x] Fix mixed-DPI multi-monitor offset
- [x] Survive sleep/resume without losing drawings
- [x] Recover automatically if the overlay crashes
- [x] Lower CPU while idle
- [x] Cap undo memory during very long sessions
- [x] Preserve drawings when display settings change

## Integration ideas

- [ ] Use live annotations while recording — one toggle to include them in the recording
- [x] Send snapshot to the full editor
- [x] Print snapshot directly
- [x] Save selected area only
- [ ] Add snapshot to clipboard and Gallery at the same time

## Accessibility

- [x] Larger toolbar option — size slider from 80% to 150%
- [x] High-contrast toolbar
- [ ] Full keyboard-only control
- [x] Screen-reader labels for every tool — every toolbar action has an `aria-label`
- [ ] Reduced-motion mode for click and laser animations

## Recommended first five

- [x] Spotlight mode
- [x] Collapse / hide toolbar
- [x] Select, move and delete a single drawing
- [x] Copy snapshot to clipboard
- [x] Custom shortcuts for each tool
