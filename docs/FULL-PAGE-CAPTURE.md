# Full-page scrolling capture

Long pages are captured from the same region selector. Draw a rectangle around
the visible page, then press the **Full page** button (the scroll icon beside
Record) in the inline action bar.

## Manual scrolling

The selector opens a transparent live hole over the page and samples only that
rectangle while you scroll. Start at the top of the page; Snapleaf appends the
new rows revealed by scrolling down. It matches horizontal bands below the
browser chrome, so sticky headers and fixed footers do not break the alignment.
Press **Finish** when the whole page is captured; the stitched PNG opens in the
full editor.

- Scroll slowly enough that at least ~8% of the previous view remains visible.
  If a jump is too large to match, the dock asks for a slower scroll instead of
  appending a misaligned frame.
- Wait for the frame counter to advance before making the next large scroll.
- Sticky footers, cookie bars and video/GIF content can repeat. Snapleaf hides
  its own markup while stitching, but it cannot remove fixed content inside the
  page itself.
- The matcher follows vertical scrolling. Do not scroll sideways while a
  full-page capture is running; select a region that fits the page width.
- Output is capped at 1600 px wide and 24,000 px tall. Reaching the cap keeps
  the captured part and says so in the dock.

## Auto-scroll (Windows)

On Windows the dock offers **Auto-scroll**. Click it, then move the pointer
inside the selected page within three seconds. A hidden PowerShell helper sends
standard wheel-down events to the window under the pointer while the renderer
samples and stitches frames. If the page does not move, click it once so it is
the active window, then start Auto-scroll again. Keep the pointer inside; if it
leaves the selection the helper stops so it cannot scroll a different app. The
helper is killed when the capture is cancelled, finished, or the overlay closes,
and also stops itself after about two and a half minutes as a safety limit.

Auto-scroll is intentionally Windows-only because Electron can synthesize input
only for its own windows. macOS and Linux still support manual scroll-and-stitch.

## What is not captured

- Snapleaf's own rail, action bar and full-page dock are drawn outside the
  selected rectangle and are not part of the output. A full-screen selection can
  still overlap the dock; use a slightly smaller region or the manual scroll
  path in that case.
- Earlier annotation markup is hidden during the stitch because it would repeat
  in every frame. Annotate the stitched result in the editor.
- The output is a single PNG in the Gallery, not a video. Screen recording and
  full-page capture are separate actions.

## Verification

- Automated unit tests cover zero movement, normal offsets, sticky headers, too-large
  jumps, and small animated pixels in `src/shared/scroll-stitch.test.ts`.
- Electron E2E (`npm run test:e2e`) opens the Full-page capture entry from the inline
  action bar, verifies the scroll dock/Finish state, and cancels cleanly. Auto-scroll
  itself remains a Windows-only manual QA item because it sends real wheel input.
- Manual check: open a long article, select the content width, press Full page,
  scroll through the article, press Finish, and confirm the editor image has no
  duplicated or missing sections.
- Manual Auto-scroll check (Windows): press Auto-scroll, move the pointer into the
  page, and confirm the page advances while the frame/height counters grow. Keep this
  on the release QA checklist; the PowerShell helper is intentionally Windows-only.
