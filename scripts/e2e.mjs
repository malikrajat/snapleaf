import { _electron as electron } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve('.');
const out = path.join(root, 'analysis');
fs.mkdirSync(out, { recursive: true });
const userDataDir = path.join(out, 'e2e-user-data');
fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
// Represent an installation that is upgrading from the previous release, so the
// one-time What's New card is exercised rather than a first-run profile.
fs.writeFileSync(
  path.join(userDataDir, 'update-state.json'),
  JSON.stringify(
    {
      version: 1,
      feedUrl: null,
      checkedAt: 0,
      release: null,
      announcedVersion: null,
      lastSeenVersion: '2.1.0'
    },
    null,
    2
  )
);
const errors = [];
const logs = [];
let updateFeedServer = null;

function watch(page, label) {
  page.on('pageerror', (error) => {
    errors.push(`[${label}] ${error.stack || error.message}`);
  });
  page.on('console', (message) => {
    logs.push(`[${label}] ${message.type()}: ${message.text()}`);
    if (message.type() === 'error') errors.push(`[${label}] console: ${message.text()}`);
  });
}

async function waitForWindow(app, part, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const found = app.windows().find((page) => page.url().includes(part));
    if (found) return found;
    await delay(120);
  }
  throw new Error(`Timed out waiting for window containing ${part}. Open: ${app.windows().map((p) => p.url()).join(', ')}`);
}

async function markupCount(page) {
  const text = await page.locator('.editor-status').textContent();
  const match = /(\d+) markup/.exec(text ?? '');
  if (!match) throw new Error(`Could not read markup count: ${text}`);
  return Number(match[1]);
}

async function selectionBounds(page) {
  const rail = await page.locator('.inline-rail').boundingBox();
  const bar = await page.locator('.inline-actionbar').boundingBox();
  const shape = await page.locator('.selection-shapebar').boundingBox();
  if (!rail || !bar || !shape) throw new Error('Selection toolbars are missing');
  return {
    left: shape.x,
    top: rail.y,
    right: rail.x - 4,
    bottom: bar.y - 4
  };
}

async function canvasCursor(page) {
  return page.locator('canvas.capture-canvas').evaluate((canvas) => getComputedStyle(canvas).cursor);
}

async function countVisibleWindows(app, hashFragment) {
  return app.evaluate(({ BrowserWindow }, fragment) => {
    return BrowserWindow.getAllWindows().filter((win) => {
      if (win.isDestroyed() || !win.isVisible()) return false;
      try {
        const url = new URL(win.webContents.getURL());
        return url.hash.split('?')[0] === fragment;
      } catch {
        return false;
      }
    }).length;
  }, hashFragment);
}

async function waitForCondition(check, timeout = 15000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await check()) return;
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function dragMouse(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
  await delay(200);
}

async function canvasAlphaCheck(page, label) {
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.editor-canvas');
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return {
      width: canvas.width,
      height: canvas.height,
      corner: ctx.getImageData(2, 2, 1, 1).data[3],
      center: ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data[3]
    };
  });
  console.log(`${label}_ALPHA`, JSON.stringify(result));
  if (!result || result.corner !== 0 || result.center !== 255) {
    throw new Error(`${label} capture did not preserve a transparent, custom-shaped crop: ${JSON.stringify(result)}`);
  }
}

// An IDE or agent shell can export ELECTRON_RUN_AS_NODE, which makes the
// Electron binary run as plain Node and exit before a debugger port appears.
const childEnv = { ...process.env, SNAPLEAF_E2E: '1' };
delete childEnv.ELECTRON_RUN_AS_NODE;

const app = await electron.launch({
  args: [
    '.',
    `--user-data-dir=${userDataDir}`,
    '--use-fake-device-for-media-stream'
  ],
  cwd: root,
  env: childEnv
});
app.process().stdout?.on('data', (data) => logs.push(`[main] ${data.toString().trim()}`));
app.process().stderr?.on('data', (data) => logs.push(`[main:err] ${data.toString().trim()}`));

try {
  let home = app.windows().find((page) => page.url().includes('#/home')) ?? null;
  for (let index = 0; index < 120 && !home; index += 1) {
    await delay(150);
    home = app.windows().find((page) => page.url().includes('#/home')) ?? null;
  }
  if (!home) throw new Error(`Home window did not open: ${app.windows().map((page) => page.url()).join(', ')}`);
  watch(home, 'home');
  await home.waitForLoadState('domcontentloaded');
  await home.waitForSelector('text=Capture it. Mark it. Keep it.', { timeout: 15000 });

  // Upgrade path: the previous version is in update-state, so the What's New
  // card must appear once with the current changelog.
  await home.waitForSelector('.whats-new-dialog', { timeout: 15000 });
  const whatsNewTitle = await home.locator('#whats-new-title').textContent();
  console.log('WHATS_NEW', whatsNewTitle);
  const whatsNewNotes = await home.locator('.whats-new-body').textContent();
  const packageVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!whatsNewTitle?.includes(packageVersion)) {
    throw new Error(`What's New title did not name ${packageVersion}: ${whatsNewTitle}`);
  }
  if (!whatsNewNotes || whatsNewNotes.trim().length < 20) {
    throw new Error(`What's New notes were empty: ${whatsNewNotes?.slice(0, 200)}`);
  }
  await home.screenshot({ path: path.join(out, 'e2e-whats-new.png') });
  await home.getByRole('button', { name: 'Done', exact: true }).click();
  await home.waitForSelector('.whats-new-dialog', { state: 'detached', timeout: 5000 });

  await delay(500);
  await home.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      capture: { ...settings.capture, lastRegion: null },
      hotkeys: {
        ...settings.hotkeys,
        capture: { enabled: true, accelerator: 'PrintScreen' }
      }
    });
  });
  await delay(300);
  await home.screenshot({ path: path.join(out, 'e2e-home.png') });
  const homeSponsorButtons = await home.locator('.home-footer .sponsor-button').count();
  console.log('HOME_SPONSOR', homeSponsorButtons);
  if (homeSponsorButtons < 1) throw new Error('Home footer sponsor button is missing');

  // Shortcut sheet: `?` opens it, Escape closes it, and it must not let the
  // keypress leak into the page.
  await home.keyboard.press('?');
  await home.waitForSelector('.shortcut-sheet', { timeout: 5000 });
  console.log('SHORTCUT_SHEET', await home.locator('#shortcut-title').textContent());
  await home.screenshot({ path: path.join(out, 'e2e-shortcuts.png') });
  await home.keyboard.press('Escape');
  await home.waitForSelector('.shortcut-sheet', { state: 'detached', timeout: 5000 });

  // Diagnostics: the report is generated in main and must name the build and
  // include the recent log section.
  const diagnostics = await home.evaluate(() => window.snapleaf.app.copyDiagnostics());
  if (!diagnostics.includes('Snapleaf diagnostics') || !diagnostics.includes('version:')) {
    throw new Error(`Diagnostics report is incomplete: ${diagnostics.slice(0, 200)}`);
  }
  console.log('DIAGNOSTICS_BYTES', diagnostics.length);

  await home.click('button:has-text("Capture a region")');
  const overlay = await waitForWindow(app, 'overlay');
  watch(overlay, 'overlay');
  await overlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(700);

  await overlay.mouse.move(380, 360);
  await overlay.mouse.down();
  for (let index = 1; index <= 12; index += 1) {
    await overlay.mouse.move(380 + index * 55, 360 + index * 28);
    await delay(18);
  }
  await overlay.mouse.up();
  await delay(500);
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-selection.png') });
  console.log('INLINE_RAIL', await overlay.locator('.inline-rail').isVisible());
  const overlayIsolation = await app.evaluate(({ BrowserWindow }) => {
    const overlays = BrowserWindow.getAllWindows().filter(
      (win) => !win.isDestroyed() && win.webContents.getURL().includes('#/overlay')
    );
    return {
      total: overlays.length,
      visible: overlays.filter((win) => win.isVisible()).length,
      visibleUrls: overlays
        .filter((win) => win.isVisible())
        .map((win) => win.webContents.getURL())
    };
  });
  console.log('OVERLAY_ISOLATION', JSON.stringify(overlayIsolation));
  if (overlayIsolation.total > 1 && overlayIsolation.visible !== 1) {
    throw new Error(
      `Other monitors were not released after selecting a region: ${JSON.stringify(overlayIsolation)}`
    );
  }

  // The shape switcher must stay visible after the first rectangle and reshape
  // the existing box in place. Freehand needs a drag, so it waits for one and
  // Escape must leave the current selection untouched.
  const shapeBar = overlay.locator('.selection-shapebar');
  console.log('SHAPE_BAR_AFTER_SELECT', await shapeBar.isVisible());
  if (!(await shapeBar.isVisible())) throw new Error('Selection shape bar disappeared after drawing');

  // The shape switcher must be the same square, icon-only, 20px strip as the
  // tool rail and action bar, and it must carry no text labels.
  const shapeMetrics = await overlay.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    };
    const bar = document.querySelector('.selection-shapebar');
    return {
      bar: box('.selection-shapebar'),
      button: box('.selection-shape-button'),
      tool: box('.inline-tool'),
      action: box('.inline-action'),
      text: (bar?.textContent ?? '').trim(),
      labels: [...document.querySelectorAll('.selection-shape-button')].length
    };
  });
  console.log('SHAPE_BAR_METRICS', JSON.stringify(shapeMetrics));
  if (!shapeMetrics.bar || !shapeMetrics.button) throw new Error('Shape switcher is missing');
  if (shapeMetrics.labels !== 3) throw new Error(`Expected 3 shape buttons, found ${shapeMetrics.labels}`);
  if (shapeMetrics.text !== '') throw new Error(`Shape switcher still shows text: ${JSON.stringify(shapeMetrics.text)}`);
  if (shapeMetrics.button.h !== 20 || shapeMetrics.button.w !== 20) {
    throw new Error(`Shape buttons are ${shapeMetrics.button.w}x${shapeMetrics.button.h}, expected 20x20`);
  }
  if (shapeMetrics.bar.h !== 20) throw new Error(`Shape switcher is ${shapeMetrics.bar.h}px tall, expected 20px`);
  if (shapeMetrics.tool && shapeMetrics.button.h !== shapeMetrics.tool.h) {
    throw new Error('Shape buttons are taller than the tool rail buttons');
  }
  if (shapeMetrics.action && shapeMetrics.button.h !== shapeMetrics.action.h) {
    throw new Error('Shape buttons are taller than the action bar buttons');
  }
  const activeShapeName = () =>
    overlay.locator('.selection-shape-button[aria-pressed="true"]').getAttribute('aria-label');

  await overlay.getByRole('button', { name: 'Ellipse selection', exact: true }).click();
  await delay(250);
  const ellipseShape = await activeShapeName();
  console.log('SHAPE_BAR_ELLIPSE', JSON.stringify(ellipseShape));
  if (ellipseShape !== 'Ellipse selection') throw new Error('Circle selection did not activate');
  await overlay.getByRole('button', { name: 'Rectangle selection', exact: true }).click();
  await delay(250);
  await overlay.getByRole('button', { name: 'Freehand lasso selection', exact: true }).click();
  await delay(200);
  const pendingHint = await overlay.locator('.capture-hint').textContent();
  console.log('SHAPE_BAR_PENDING_HINT', JSON.stringify(pendingHint));
  if (!pendingHint?.includes('freehand')) throw new Error('Freehand selection did not explain the next drag');
  await overlay.keyboard.press('Escape');
  await delay(250);
  const restoredShape = await activeShapeName();
  console.log('SHAPE_BAR_RESTORED', JSON.stringify(restoredShape));
  if (restoredShape !== 'Rectangle selection') throw new Error('Escape did not keep the rectangle selection');
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-shapebar.png') });

  // A single click with Pen used to crash on a one-point path. Exercise both
  // the dot and a real freehand stroke.
  await overlay.getByRole('button', { name: 'Pen', exact: true }).click();
  await overlay.mouse.click(500, 450);
  await delay(200);
  await overlay.mouse.move(480, 470);
  await overlay.mouse.down();
  for (let index = 1; index <= 10; index += 1) {
    await overlay.mouse.move(480 + index * 7, 470 + Math.sin(index) * 18);
    await delay(15);
  }
  await overlay.mouse.up();
  await delay(300);
  await overlay.getByRole('button', { name: 'Clear all markup', exact: true }).click();
  await delay(250);
  await overlay.getByRole('button', { name: 'Undo', exact: true }).click();
  await delay(300);
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-pen.png') });

  await overlay.getByRole('button', { name: 'Arrow', exact: true }).click();
  await delay(200);
  await overlay.mouse.move(470, 450);
  await overlay.mouse.down();
  await overlay.mouse.move(760, 540, { steps: 10 });
  await overlay.mouse.up();
  await delay(500);

  await overlay.getByRole('button', { name: 'Text', exact: true }).click();
  await overlay.mouse.click(600, 500);
  await overlay.waitForSelector('textarea.inline-text-editor', { timeout: 5000 });
  const inlineText = overlay.locator('textarea.inline-text-editor');
  await inlineText.click();
  await inlineText.pressSequentially('Inline note', { delay: 25 });
  const inlineValue = await inlineText.inputValue();
  console.log('INLINE_TEXT', JSON.stringify(inlineValue));
  if (inlineValue !== 'Inline note') throw new Error(`Inline text was truncated: ${inlineValue}`);
  await overlay.keyboard.press('Control+Enter');
  await delay(400);

  await overlay.getByRole('button', { name: 'Box', exact: true }).click();
  await overlay.mouse.move(500, 480);
  await overlay.mouse.down();
  await overlay.mouse.move(720, 600, { steps: 8 });
  await overlay.mouse.up();
  await delay(300);
  await overlay.getByRole('button', { name: 'Line', exact: true }).click();
  await overlay.mouse.move(700, 460);
  await overlay.mouse.down();
  await overlay.mouse.move(860, 610, { steps: 8 });
  await overlay.mouse.up();
  await delay(300);
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-dotted.png') });

  await overlay.getByRole('button', { name: 'Pixelate', exact: true }).click();
  await overlay.mouse.move(500, 430);
  await overlay.mouse.down();
  await overlay.mouse.move(650, 500, { steps: 8 });
  await overlay.mouse.up();
  await delay(600);
  await overlay.getByRole('button', { name: 'Undo', exact: true }).click();
  await delay(400);

  // Inline numbered steps: add two, erase only step 1, then undo it.
  const inlineCount = () => overlay.locator('.inline-rail').getAttribute('data-markup-count');
  const inlineStart = Number(await inlineCount());
  await overlay.getByRole('button', { name: 'Step', exact: true }).click();
  await overlay.mouse.click(940, 620);
  await delay(200);
  await overlay.mouse.click(1000, 640);
  await delay(300);
  const inlineAdded = Number(await inlineCount());
  console.log('INLINE_STEP_COUNT', inlineStart, inlineAdded);
  if (inlineAdded !== inlineStart + 2) throw new Error(`Inline step tool did not add two steps: ${inlineStart} -> ${inlineAdded}`);
  await overlay.getByRole('button', { name: 'Eraser', exact: true }).click();
  await overlay.mouse.click(940, 620);
  await delay(300);
  const inlineErased = Number(await inlineCount());
  console.log('INLINE_STEP_ERASE', inlineErased);
  if (inlineErased !== inlineAdded - 1) throw new Error(`Inline eraser did not remove one step: ${inlineAdded} -> ${inlineErased}`);
  await overlay.getByRole('button', { name: 'Undo', exact: true }).click();
  await delay(300);
  const inlineRestored = Number(await inlineCount());
  console.log('INLINE_STEP_UNDO', inlineRestored);
  if (inlineRestored !== inlineAdded) throw new Error(`Inline undo did not restore the step: ${inlineErased} -> ${inlineRestored}`);

  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-annotated.png') });
  console.log('INLINE_ACTIONS', await overlay.locator('.inline-actionbar').isVisible());

  await overlay.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = await waitForWindow(app, 'editor');
  watch(editor, 'editor');
  await editor.waitForSelector('canvas.editor-canvas', { timeout: 15000 });
  await delay(1200);
  await editor.screenshot({ path: path.join(out, 'e2e-editor.png') });

  const canvas = editor.locator('canvas.editor-canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas has no bounding box');

  // Single-point Pen click in the full editor (the old crash path).
  await editor.getByRole('button', { name: /^Pen$/ }).click();
  await editor.mouse.click(box.x + box.width * 0.42, box.y + box.height * 0.42);
  await delay(300);

  await editor.getByRole('button', { name: /Arrow/ }).click();
  await delay(300);
  console.log('TOOL_ARROW_CLASS', await canvas.getAttribute('class'));
  await editor.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
  await editor.mouse.down();
  for (let index = 1; index <= 12; index += 1) {
    await editor.mouse.move(box.x + box.width * (0.25 + index * 0.03), box.y + box.height * (0.3 + index * 0.015));
    await delay(25);
  }
  await editor.mouse.up();
  await delay(600);
  console.log('STATUS_ARROW', await editor.locator('.editor-status').textContent());
  await editor.screenshot({ path: path.join(out, 'e2e-editor-arrow.png') });

  await editor.getByRole('button', { name: /^Text$/ }).click();
  await delay(400);
  console.log('TOOL_TEXT_CLASS', await canvas.getAttribute('class'));
  const textBox = await canvas.boundingBox();
  if (!textBox) throw new Error('Canvas lost its bounding box');
  console.log('TEXT_BOX', JSON.stringify(textBox));
  await editor.mouse.click(textBox.x + textBox.width * 0.35, textBox.y + textBox.height * 0.62);
  await editor.waitForSelector('textarea.text-editor', { timeout: 5000 });
  const editorText = editor.locator('textarea.text-editor');
  await editorText.click();
  await editorText.pressSequentially('Looks good!', { delay: 20 });
  const editorValue = await editorText.inputValue();
  console.log('EDITOR_TEXT', JSON.stringify(editorValue));
  if (editorValue !== 'Looks good!') throw new Error(`Editor text was truncated: ${editorValue}`);
  await editor.keyboard.press('Control+Enter');
  await delay(400);
  console.log('STATUS_TEXT', await editor.locator('.editor-status').textContent());

  // Numbered steps are independent annotations. Place two, erase the first,
  // then undo: the second step and all earlier markup must survive.
  const beforeSteps = await markupCount(editor);
  await editor.getByRole('button', { name: /^Step$/ }).click();
  await delay(200);
  const stepBox = await canvas.boundingBox();
  if (!stepBox) throw new Error('Canvas lost its bounding box');
  const stepOne = { x: stepBox.x + stepBox.width * 0.2, y: stepBox.y + stepBox.height * 0.2 };
  await editor.mouse.click(stepOne.x, stepOne.y);
  await delay(250);
  await editor.mouse.click(stepBox.x + stepBox.width * 0.78, stepBox.y + stepBox.height * 0.2);
  await delay(250);
  const addedSteps = await markupCount(editor);
  console.log('STEP_COUNT', beforeSteps, addedSteps);
  if (addedSteps !== beforeSteps + 2) throw new Error(`Step tool did not add two steps: ${beforeSteps} -> ${addedSteps}`);
  await editor.screenshot({ path: path.join(out, 'e2e-editor-steps.png') });

  await editor.getByRole('button', { name: /^Eraser$/ }).click();
  await editor.mouse.click(stepOne.x, stepOne.y);
  await delay(300);
  const erasedStep = await markupCount(editor);
  console.log('STEP_ERASE', erasedStep);
  if (erasedStep !== beforeSteps + 1) throw new Error(`Eraser did not remove one step: ${addedSteps} -> ${erasedStep}`);
  await editor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(300);
  const restoredStep = await markupCount(editor);
  console.log('STEP_UNDO', restoredStep);
  if (restoredStep !== addedSteps) throw new Error(`Undo did not restore the erased step: ${erasedStep} -> ${restoredStep}`);

  await editor.getByRole('button', { name: /Pixelate/ }).click();
  await delay(300);
  const pixelBox = await canvas.boundingBox();
  if (!pixelBox) throw new Error('Canvas lost its bounding box');
  await editor.mouse.move(pixelBox.x + pixelBox.width * 0.55, pixelBox.y + pixelBox.height * 0.45);
  await editor.mouse.down();
  await editor.mouse.move(pixelBox.x + pixelBox.width * 0.72, pixelBox.y + pixelBox.height * 0.6, { steps: 8 });
  await editor.mouse.up();
  await delay(600);
  await editor.screenshot({ path: path.join(out, 'e2e-editor-annotated.png') });

  await editor.getByRole('button', { name: /^Eraser$/ }).click();
  await delay(200);
  const beforeTextErase = await markupCount(editor);
  await editor.mouse.click(textBox.x + textBox.width * 0.35, textBox.y + textBox.height * 0.62);
  await delay(400);
  const erasedText = await markupCount(editor);
  console.log('ERASE_STATUS', beforeTextErase, erasedText);
  if (erasedText !== beforeTextErase - 1) throw new Error(`Eraser did not remove exactly one annotation: ${beforeTextErase} -> ${erasedText}`);
  await editor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(300);
  const restoredText = await markupCount(editor);
  console.log('UNDO_ERASE_STATUS', restoredText);
  if (restoredText !== beforeTextErase) throw new Error(`Undo did not restore the erased annotation: ${erasedText} -> ${restoredText}`);

  // Phase 3 editor checks: spotlight overlay, select/delete/undo, and blur redaction.
  const beforeSpot = await markupCount(editor);
  await editor.getByRole('button', { name: /^Spotlight$/ }).click();
  await delay(200);
  const spotBox = await canvas.boundingBox();
  if (!spotBox) throw new Error('Canvas lost its bounding box');
  await editor.mouse.move(spotBox.x + spotBox.width * 0.08, spotBox.y + spotBox.height * 0.08);
  await editor.mouse.down();
  await editor.mouse.move(spotBox.x + spotBox.width * 0.2, spotBox.y + spotBox.height * 0.2, { steps: 5 });
  await editor.mouse.up();
  await delay(300);
  const afterSpot = await markupCount(editor);
  console.log('EDITOR_SPOTLIGHT', beforeSpot, afterSpot);
  if (afterSpot !== beforeSpot + 1) throw new Error(`Spotlight did not add one overlay: ${beforeSpot} -> ${afterSpot}`);
  await editor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(250);

  await editor.getByRole('button', { name: /^Select$/ }).click();
  await delay(150);
  const beforeSelectDelete = await markupCount(editor);
  await editor.mouse.click(stepBox.x + stepBox.width * 0.78, stepBox.y + stepBox.height * 0.2);
  await delay(250);
  const selectStatus = await editor.locator('.editor-status').textContent();
  console.log('EDITOR_SELECT_STATUS', selectStatus);
  if (!selectStatus?.toLowerCase().includes('markup selected')) {
    throw new Error(`Select tool did not select an existing annotation: ${selectStatus}`);
  }
  await editor.keyboard.press('Delete');
  await delay(250);
  const afterSelectDelete = await markupCount(editor);
  console.log('EDITOR_SELECT_DELETE', beforeSelectDelete, afterSelectDelete);
  if (afterSelectDelete !== beforeSelectDelete - 1) {
    throw new Error(`Selected annotation was not deleted: ${beforeSelectDelete} -> ${afterSelectDelete}`);
  }
  await editor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(250);

  await editor.getByRole('button', { name: /Pixelate/ }).click();
  await delay(150);
  await editor.getByRole('button', { name: 'Blur', exact: true }).click();
  await delay(100);
  const beforeBlur = await markupCount(editor);
  const blurBox = await canvas.boundingBox();
  if (!blurBox) throw new Error('Canvas lost its bounding box');
  await editor.mouse.move(blurBox.x + blurBox.width * 0.07, blurBox.y + blurBox.height * 0.75);
  await editor.mouse.down();
  await editor.mouse.move(blurBox.x + blurBox.width * 0.17, blurBox.y + blurBox.height * 0.88, { steps: 5 });
  await editor.mouse.up();
  await delay(600);
  const afterBlur = await markupCount(editor);
  console.log('EDITOR_BLUR', beforeBlur, afterBlur);
  if (afterBlur !== beforeBlur + 1) throw new Error(`Blur redaction did not add one patch: ${beforeBlur} -> ${afterBlur}`);
  await editor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(250);

  const undo = editor.getByRole('button', { name: /Undo/ }).first();
  await undo.click();
  await delay(250);
  const redo = editor.getByRole('button', { name: /Redo/ }).first();
  await redo.click();
  await delay(250);

  const savePath = path.join(out, 'e2e-save.png');
  fs.rmSync(savePath, { force: true });
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
  }, savePath);
  await editor.getByRole('button', { name: /^Save$/ }).click();
  await delay(1200);
  console.log('SAVE_OK', fs.existsSync(savePath), fs.existsSync(savePath) ? fs.statSync(savePath).size : 0);

  await editor.getByRole('button', { name: /^Copy$/ }).click();
  await delay(700);
  const clipboardTypes = await app.evaluate(async ({ clipboard }) =>
    (await clipboard.read()).flatMap((item) => item.types)
  );
  console.log('CLIPBOARD_TYPES', JSON.stringify(clipboardTypes));

  await editor.close();
  await delay(500);

  await app.evaluate(({ BrowserWindow }) => {
    const homeWindow = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('#/home')
    );
    if (homeWindow) {
      homeWindow.show();
      homeWindow.focus();
    }
  });
  const homeAgain = app.windows().find((page) => page.url().includes('#/home'));
  if (!homeAgain) throw new Error('Home window disappeared after closing the editor');
  // The capture wrote capture.lastRegion in the main process. Home must have
  // received the settings broadcast and unlocked "Repeat last region" without
  // needing a restart or reopening Home.
  const repeatRegionState = await homeAgain.evaluate(async () => {
    const current = await window.snapleaf.settings.get();
    const button = [...document.querySelectorAll('button.quick-card')].find((item) =>
      (item.textContent ?? '').includes('Repeat last region')
    );
    return {
      lastRegion: current.capture.lastRegion,
      disabled: button instanceof HTMLButtonElement ? button.disabled : null
    };
  });
  console.log('REPEAT_REGION_READY', JSON.stringify(repeatRegionState));
  if (!repeatRegionState.lastRegion || repeatRegionState.disabled !== false) {
    throw new Error(
      `Repeat last region was not unlocked after capture: ${JSON.stringify(repeatRegionState)}`
    );
  }
  await homeAgain.click('button:has-text("Gallery")');
  const gallery = await waitForWindow(app, 'gallery');
  watch(gallery, 'gallery');
  await gallery.waitForLoadState('domcontentloaded');
  await delay(800);
  await gallery.screenshot({ path: path.join(out, 'e2e-gallery.png') });
  // Destructive actions use an accessible alertdialog with Escape-to-cancel
  // instead of window.confirm; verify the cancel path without deleting.
  const deleteCaptureButton = gallery.getByRole('button', { name: /^Delete / }).first();
  await deleteCaptureButton.click();
  await gallery.waitForSelector('.confirm-dialog[role="alertdialog"]', { timeout: 5000 });
  const confirmDialogTitle = await gallery.locator('.confirm-dialog h2').textContent();
  await gallery.keyboard.press('Escape');
  await gallery.waitForSelector('.confirm-dialog', { state: 'detached', timeout: 5000 });
  console.log('CONFIRM_DIALOG', JSON.stringify({ title: confirmDialogTitle, canceledWithEscape: true }));
  await gallery.close();
  await delay(300);

  await homeAgain.click('button:has-text("Settings")');
  const settings = await waitForWindow(app, 'settings');
  watch(settings, 'settings');
  await settings.waitForLoadState('domcontentloaded');
  await delay(600);
  await settings.screenshot({ path: path.join(out, 'e2e-settings.png') });
  await settings.getByRole('button', { name: /Dark/ }).click();
  await delay(1100);
  const theme = await settings.evaluate(async () => (await window.snapleaf.settings.get()).general.theme);
  console.log('THEME_PERSISTED', theme);
  await settings.getByRole('button', { name: /Live annotation/ }).click();
  await delay(400);
  const liveSettingsUi = await settings.evaluate(() => {
    const text = document.body.textContent ?? '';
    return {
      clickTools: document.querySelectorAll('.click-tool-item').length,
      hasPointerRing: text.includes('Pointer ring around the cursor'),
      hasClickEffect: text.includes('Click effect style'),
      hasRecordingToggle: text.includes('Include live drawings in screen recordings'),
      hasReduceMotion: text.includes('Reduce click, laser and reaction animations'),
      hasEveryMonitor: text.includes('Show the toolbar on every monitor'),
      hasClipboardGallery: [...document.querySelectorAll('option')].some(
        (option) => option.value === 'clipboard-gallery'
      )
    };
  });
  console.log('LIVE_SETTINGS_UI', JSON.stringify(liveSettingsUi));
  if (liveSettingsUi.clickTools < 10) throw new Error('Settings did not render the per-tool click highlight grid');
  if (
    !liveSettingsUi.hasPointerRing ||
    !liveSettingsUi.hasClickEffect ||
    !liveSettingsUi.hasRecordingToggle ||
    !liveSettingsUi.hasReduceMotion ||
    !liveSettingsUi.hasEveryMonitor ||
    !liveSettingsUi.hasClipboardGallery
  ) {
    throw new Error('Settings is missing Phase 2 live-annotation controls');
  }
  await settings.getByRole('button', { name: /Shortcuts/ }).click();
  await delay(500);
  await settings.evaluate(async () => {
    const current = await window.snapleaf.settings.get();
    if (current.hotkeys.capture.accelerator !== 'PrintScreen' || !current.hotkeys.capture.enabled) {
      await window.snapleaf.settings.update({
        ...current,
        hotkeys: {
          ...current.hotkeys,
          capture: { enabled: true, accelerator: 'PrintScreen' }
        }
      });
    }
  });
  await delay(500);
  const captureHotkeyRow = settings.locator('.hotkey-row').first();
  await captureHotkeyRow.getByRole('button', { name: 'Change', exact: true }).click();
  await delay(350);
  const listeningText = await captureHotkeyRow.locator('kbd').textContent();
  console.log('HOTKEY_LISTENING', JSON.stringify(listeningText));
  if (!listeningText?.includes('Press a shortcut')) throw new Error(`Shortcut recorder did not start: ${listeningText}`);
  await settings.keyboard.press('PrintScreen');
  await delay(650);
  const recordedHotkey = await captureHotkeyRow.locator('kbd').textContent();
  console.log('HOTKEY_RECORDED', JSON.stringify(recordedHotkey));
  if (!recordedHotkey?.includes('PrtSc')) throw new Error(`PrintScreen was not recorded: ${recordedHotkey}`);
  // Overlay windows are pre-created hidden, so only a visible one means a capture started.
  const captureVisible = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((win) => win.isVisible() && win.webContents.getURL().includes('overlay'))
  );
  if (captureVisible) {
    throw new Error('Recording PrintScreen started a capture instead of reaching the recorder');
  }
  await captureHotkeyRow.getByRole('button', { name: 'Change', exact: true }).click();
  await delay(350);
  await settings.keyboard.down('Shift');
  await delay(150);
  const modifierPreview = await captureHotkeyRow.locator('kbd').textContent();
  console.log('HOTKEY_PREVIEW', JSON.stringify(modifierPreview));
  if (!modifierPreview?.includes('Shift')) throw new Error('Modifier preview did not update');
  await settings.keyboard.up('Shift');
  await settings.keyboard.press('Escape');
  await delay(300);
  await settings.screenshot({ path: path.join(out, 'e2e-settings-shortcuts.png') });
  await settings.getByRole('button', { name: /^Developer$/ }).click();
  await delay(500);
  const developerSection = {
    name: await settings.locator('.developer-profile h2').textContent(),
    references: await settings.locator('.reference-card').count(),
    services: await settings.locator('.developer-service').count(),
    sponsors: await settings.locator('.sponsor-button').count()
  };
  console.log('DEVELOPER_SECTION', JSON.stringify(developerSection));
  if (developerSection.sponsors < 1) {
    throw new Error('Settings → Developer sponsor button is missing');
  }
  await settings.screenshot({ path: path.join(out, 'e2e-settings-developer.png') });
  await settings.getByRole('button', { name: /^Advanced$/ }).click();
  await delay(500);
  await settings.screenshot({ path: path.join(out, 'e2e-settings-advanced.png') });
  await settings.getByRole('button', { name: /General/ }).click();
  await delay(300);
  await settings.getByRole('button', { name: /System/ }).click();
  await delay(900);
  await settings.close();
  await delay(300);

  await homeAgain.locator('.recent-card').first().click();
  const cropEditor = await waitForWindow(app, 'editor');
  watch(cropEditor, 'crop-editor');
  await cropEditor.waitForSelector('canvas.editor-canvas', { timeout: 15000 });
  await delay(1000);
  const beforeDimensions = await cropEditor.locator('.editor-title span').first().textContent();
  await cropEditor.getByRole('button', { name: /^Crop$/ }).click();
  await delay(250);
  const cropCanvas = cropEditor.locator('canvas.editor-canvas');
  const cropBox = await cropCanvas.boundingBox();
  if (!cropBox) throw new Error('Crop canvas has no bounding box');
  await cropEditor.mouse.move(cropBox.x + cropBox.width * 0.18, cropBox.y + cropBox.height * 0.18);
  await cropEditor.mouse.down();
  await cropEditor.mouse.move(cropBox.x + cropBox.width * 0.82, cropBox.y + cropBox.height * 0.82, { steps: 8 });
  await cropEditor.mouse.up();
  await delay(500);
  await cropEditor.getByRole('button', { name: /Apply crop/ }).click();
  await delay(900);
  const afterDimensions = await cropEditor.locator('.editor-title span').first().textContent();
  console.log('CROP_DIMENSIONS', JSON.stringify({ before: beforeDimensions, after: afterDimensions }));
  await cropEditor.screenshot({ path: path.join(out, 'e2e-crop.png') });
  await cropEditor.getByRole('button', { name: /Undo/ }).first().click();
  await delay(600);
  const restoredCropDimensions = await cropEditor.locator('.editor-title span').first().textContent();
  console.log('CROP_UNDO', restoredCropDimensions);
  if (restoredCropDimensions !== beforeDimensions) {
    throw new Error(`Undo did not restore the crop: ${beforeDimensions} -> ${afterDimensions} -> ${restoredCropDimensions}`);
  }
  await cropEditor.getByRole('button', { name: /Redo/ }).first().click();
  await delay(600);
  const redoneCropDimensions = await cropEditor.locator('.editor-title span').first().textContent();
  if (redoneCropDimensions !== afterDimensions) {
    throw new Error(`Redo did not reapply the crop: ${afterDimensions} -> ${redoneCropDimensions}`);
  }
  await cropEditor.close();
  await delay(300);

  // OCR, full-page capture and regional recording live inside the same overlay.
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      capture: { ...settings.capture, lastRegion: null },
      recording: {
        ...settings.recording,
        format: 'mp4',
        quality: '720p',
        fps: 30,
        audioSource: 'microphone',
        cameraBubble: true
      }
    });
  });
  await homeAgain.click('button:has-text("Capture a region")');
  const featureOverlay = await waitForWindow(app, 'overlay');
  watch(featureOverlay, 'features-overlay');
  await featureOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(600);
  await featureOverlay.mouse.move(350, 380);
  await featureOverlay.mouse.down();
  await featureOverlay.mouse.move(950, 690, { steps: 10 });
  await featureOverlay.mouse.up();
  await delay(500);
  console.log('FEATURE_ACTIONBAR', await featureOverlay.locator('.inline-actionbar').isVisible());

  // Offline OCR reads the original crop. Hosts without an OCR engine still
  // resolve to the error state, so either ready text or a visible error passes.
  await featureOverlay.getByRole('button', { name: 'Extract text', exact: true }).click();
  await featureOverlay.waitForSelector('.ocr-dock', { timeout: 10000 });
  await featureOverlay.waitForFunction(
    () => {
      const dock = document.querySelector('.ocr-dock');
      if (!dock) return false;
      return Boolean(dock.querySelector('textarea.ocr-text')) || dock.classList.contains('is-error');
    },
    null,
    { timeout: 45000 }
  );
  const ocrState = await featureOverlay.evaluate(() => {
    const dock = document.querySelector('.ocr-dock');
    const textarea = dock?.querySelector('textarea.ocr-text');
    return {
      state: textarea ? 'ready' : dock?.classList.contains('is-error') ? 'error' : 'loading',
      textLength: textarea instanceof HTMLTextAreaElement ? textarea.value.length : 0,
      language: document.querySelector('.ocr-language select')?.value ?? ''
    };
  });
  console.log('OCR_STATE', JSON.stringify(ocrState));
  await featureOverlay.screenshot({ path: path.join(out, 'e2e-ocr.png') });
  await featureOverlay.getByTitle('Close text extraction').click();
  await featureOverlay.waitForSelector('.ocr-dock', { state: 'detached', timeout: 5000 });
  await delay(250);

  // Full-page capture entry and cancel from the inline action bar.
  await featureOverlay.getByRole('button', { name: 'Full-page capture', exact: true }).click();
  await featureOverlay.waitForSelector('.scroll-dock', { timeout: 10000 });
  const fullPageState = await featureOverlay.evaluate(() => ({
    text: document.querySelector('.scroll-dock')?.textContent ?? '',
    finishDisabled: document.querySelector('.scroll-dock .primary')?.hasAttribute('disabled') ?? true
  }));
  console.log('FULL_PAGE_STATE', JSON.stringify(fullPageState));
  if (!fullPageState.text.includes('Full-page capture')) {
    throw new Error(`Full-page dock did not open correctly: ${fullPageState.text}`);
  }
  await featureOverlay.screenshot({ path: path.join(out, 'e2e-full-page.png') });
  await featureOverlay.getByTitle('Cancel full-page capture').click();
  await featureOverlay.waitForSelector('.scroll-dock', { state: 'detached', timeout: 5000 });
  await delay(300);

  // Regional recording with the fake media device: pause, resume, mute,
  // unmute, stop, and save through a stubbed native save dialog.
  await featureOverlay.getByRole('button', { name: 'Record', exact: true }).click();
  await featureOverlay.waitForSelector('.recording-dock.is-live', { timeout: 30000 });
  await featureOverlay.waitForSelector('.recording-dock-stop', { timeout: 10000 });
  await delay(1200);
  const recordingLiveText = await featureOverlay.locator('.recording-dock').textContent();
  console.log('RECORDING_LIVE', JSON.stringify(await featureOverlay.locator('.recording-dock-copy').textContent()));
  console.log('CAMERA_BUBBLE_WARNING', JSON.stringify(recordingLiveText?.includes('Camera bubble unavailable') ?? false));
  if (recordingLiveText?.includes('Camera bubble unavailable')) {
    throw new Error(`Camera bubble was rejected during recording: ${recordingLiveText}`);
  }
  await featureOverlay.getByRole('button', { name: 'Pause recording', exact: true }).click();
  await featureOverlay.waitForFunction(
    () => (document.querySelector('.recording-dock-copy strong')?.textContent ?? '').includes('Paused'),
    null,
    { timeout: 5000 }
  );
  await delay(600);
  await featureOverlay.getByRole('button', { name: 'Resume recording', exact: true }).click();
  await featureOverlay.waitForFunction(
    () => (document.querySelector('.recording-dock-copy strong')?.textContent ?? '').includes('Recording'),
    null,
    { timeout: 5000 }
  );
  await delay(600);
  const muteButton = featureOverlay.locator('.recording-dock.is-live .recording-dock-button[aria-pressed]');
  const muteEnabled = await muteButton.isEnabled();
  if (muteEnabled) {
    await muteButton.click();
    await featureOverlay.waitForFunction(
      () => document.querySelector('.recording-dock.is-live .recording-dock-button[aria-pressed]')?.getAttribute('aria-pressed') === 'true',
      null,
      { timeout: 3000 }
    );
    await delay(400);
    await featureOverlay.getByRole('button', { name: 'Unmute recording audio', exact: true }).click();
    await delay(300);
  }
  console.log('RECORDING_MUTE', JSON.stringify({ muteEnabled }));
  await featureOverlay.locator('.recording-dock-stop').click();
  await featureOverlay.waitForSelector('.recording-dock.is-ready', { timeout: 30000 });
  await delay(400);
  const readyDock = await featureOverlay.locator('.recording-dock.is-ready').textContent();
  console.log('RECORDING_READY', JSON.stringify(readyDock));
  if (!readyDock?.includes('Recording ready')) {
    throw new Error(`Recording did not reach the ready dock: ${readyDock}`);
  }
  if (readyDock?.includes('Camera bubble unavailable')) {
    throw new Error(`Camera bubble warning persisted after recording: ${readyDock}`);
  }
  for (const extension of ['.mp4', '.webm', '.gif']) {
    fs.rmSync(path.join(out, `e2e-recording${extension}`), { force: true });
  }
  await app.evaluate(({ dialog }, base) => {
    dialog.showSaveDialog = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      const extension = String(options?.defaultPath || '').toLowerCase().endsWith('.webm') ? '.webm' : '.mp4';
      globalThis.__recordingSaveHadParent = Boolean(args.length > 1 && args[0] && args[0].webContents);
      globalThis.__recordingSavePath = `${base}${extension}`;
      return { canceled: false, filePath: globalThis.__recordingSavePath };
    };
  }, path.join(out, 'e2e-recording'));
  await featureOverlay.locator('.recording-dock.is-ready .recording-dock-button.primary').click();
  await featureOverlay.waitForFunction(
    () => (document.querySelector('.recording-dock.is-ready .recording-dock-button.primary')?.textContent ?? '').includes('Download again'),
    null,
    { timeout: 15000 }
  );
  const savedRecording = await app.evaluate(() => ({
    path: globalThis.__recordingSavePath,
    hadParent: globalThis.__recordingSaveHadParent
  }));
  const recordingSaved = Boolean(savedRecording.path && fs.existsSync(savedRecording.path) && fs.statSync(savedRecording.path).size > 0);
  console.log('RECORDING_SAVED', JSON.stringify({
    ...savedRecording,
    saved: recordingSaved,
    bytes: recordingSaved ? fs.statSync(savedRecording.path).size : 0
  }));
  if (!recordingSaved) throw new Error('Recording Download did not write a non-empty file');
  if (!savedRecording.hadParent) throw new Error('Recording save dialog did not get the overlay as parent');
  await featureOverlay.screenshot({ path: path.join(out, 'e2e-recording-ready.png') });
  await featureOverlay.getByRole('button', { name: 'Edit', exact: true }).click();
  const recordingEditor = await waitForWindow(app, '#/recording');
  watch(recordingEditor, 'recording-editor');
  await recordingEditor.waitForSelector('.recording-editor-shell', { timeout: 10000 });
  await delay(300);
  const recordingEditorUi = await recordingEditor.evaluate(() => ({
    trim: Boolean(document.querySelector('.recording-trim-bar')),
    language: document.querySelector('select[aria-label="Caption language"]')?.value ?? '',
    hasTranscriptButton: (document.body.textContent ?? '').includes('Transcribe locally')
  }));
  console.log('RECORDING_EDITOR_UI', JSON.stringify(recordingEditorUi));
  if (!recordingEditorUi.trim || !recordingEditorUi.language || !recordingEditorUi.hasTranscriptButton) {
    throw new Error(`Recording editor UI is incomplete: ${JSON.stringify(recordingEditorUi)}`);
  }
  await recordingEditor.locator('input[placeholder^="Add caption"]').fill('Local caption');
  await recordingEditor.getByRole('button', { name: 'Add', exact: true }).click();
  await delay(200);
  if ((await recordingEditor.locator('.recording-cue-item').count()) < 1) {
    throw new Error('Recording editor did not add a caption cue');
  }
  await recordingEditor.getByRole('button', { name: /Export edited copy/ }).click();
  await recordingEditor.waitForFunction(
    () => (document.querySelector('.recording-footer-note')?.textContent ?? '').includes('Edited recording added'),
    null,
    { timeout: 45000 }
  );
  console.log('RECORDING_EDIT_EXPORT', await recordingEditor.locator('.recording-footer-note').textContent());
  await recordingEditor.close();
  await delay(300);
  await featureOverlay.getByTitle('Close without keeping the temp file').click();
  await featureOverlay.waitForSelector('.recording-dock', { state: 'detached', timeout: 10000 });
  await delay(400);

  // Live annotation: open, draw, pause/resume card, and close (clear mode).
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, enabled: true, defaultTool: 'pen', closeBehavior: 'clear' }
    });
  });
  await delay(300);
  const liveOpened = await homeAgain.evaluate(() => window.snapleaf.annotate.toggle());
  console.log('LIVE_TOGGLE', JSON.stringify(liveOpened));
  if (!liveOpened) throw new Error('Live annotation did not open');
  let annotatePage = null;
  for (let index = 0; index < 120 && !annotatePage; index += 1) {
    for (const page of app.windows()) {
      const url = page.url();
      if (url.includes('annotate-paused') || !url.includes('/annotate')) continue;
      try {
        if (await page.locator('.annotate-toolbar-shell').count()) {
          annotatePage = page;
          break;
        }
      } catch {
        // The warm layer may still be navigating; retry on the next tick.
      }
    }
    if (!annotatePage) await delay(150);
  }
  if (!annotatePage) throw new Error('Live annotation toolbar window did not appear');
  watch(annotatePage, 'live-annotate');
  await annotatePage.waitForSelector('.annotate-toolbar-shell', { timeout: 10000 });
  await annotatePage.bringToFront();
  await delay(500);
  const liveToolLabels = await annotatePage.evaluate(() =>
    [...document.querySelectorAll('.annotate-tool')].map((button) => button.getAttribute('aria-label') ?? '')
  );
  console.log('LIVE_TOOLS', JSON.stringify({
    count: liveToolLabels.length,
    missingLabels: liveToolLabels.filter((label) => !label)
  }));
  if (liveToolLabels.length < 10) throw new Error(`Live annotation toolbar has too few tools: ${liveToolLabels.length}`);
  if (liveToolLabels.some((label) => !label)) throw new Error('Live annotation has an unlabeled tool button');
  console.log('LIVE_STATE', JSON.stringify(await annotatePage.evaluate(() => {
    const root = document.querySelector('.live-annotate-root');
    const canvas = document.querySelector('.live-annotate-canvas');
    const rect = canvas?.getBoundingClientRect();
    return {
      tool: root?.getAttribute('data-tool'),
      locked: root?.getAttribute('data-locked'),
      canvas: rect ? { width: rect.width, height: rect.height } : null
    };
  })));
  const liveUndo = annotatePage.getByRole('button', { name: 'Undo', exact: true });
  const undoBeforeDraw = await liveUndo.isDisabled();
  await annotatePage.mouse.move(320, 300);
  await annotatePage.mouse.down();
  await annotatePage.mouse.move(460, 360, { steps: 8 });
  await annotatePage.mouse.move(520, 330, { steps: 4 });
  await annotatePage.mouse.up();
  await delay(450);
  const undoAfterDraw = await liveUndo.isDisabled();
  console.log('LIVE_DRAW', JSON.stringify({ undoDisabledBefore: undoBeforeDraw, undoDisabledAfter: undoAfterDraw }));
  if (!undoBeforeDraw || undoAfterDraw) throw new Error('Live annotation pen stroke did not reach undo history');
  await annotatePage.screenshot({ path: path.join(out, 'e2e-live-annotate.png') });

  // Keyboard-only focus and roving toolbar navigation (F6 + arrows).
  await annotatePage.keyboard.press('F6');
  await delay(150);
  const firstFocused = await annotatePage.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute('aria-label') ?? '' : ''
  );
  await annotatePage.keyboard.press('ArrowRight');
  await delay(150);
  const secondFocused = await annotatePage.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute('aria-label') ?? '' : ''
  );
  console.log('LIVE_KEYBOARD_FOCUS', JSON.stringify({ firstFocused, secondFocused }));
  if (!firstFocused || !secondFocused || firstFocused === secondFocused) {
    throw new Error('Live annotation keyboard focus navigation did not move between toolbar controls');
  }

  // Persistent pointer ring is painted on the UI canvas around the cursor.
  await annotatePage.mouse.move(600, 380);
  await delay(220);
  const ringPixels = await annotatePage.evaluate(() => {
    const canvas = document.querySelector('canvas.live-annotate-ui-canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return -1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return -1;
    const dpr = window.devicePixelRatio || 1;
    const cx = Math.round(600 * dpr);
    const cy = Math.round(380 * dpr);
    const radius = Math.round(34 * dpr);
    const left = Math.max(0, cx - radius);
    const top = Math.max(0, cy - radius);
    const width = Math.max(1, Math.min(canvas.width - left, radius * 2));
    const height = Math.max(1, Math.min(canvas.height - top, radius * 2));
    const data = ctx.getImageData(left, top, width, height).data;
    let count = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 0) count += 1;
    }
    return count;
  });
  console.log('LIVE_POINTER_RING_PIXELS', ringPixels);
  if (ringPixels <= 0) throw new Error('Pointer ring did not draw on the live annotation UI canvas');

  // Undo history panel: Ctrl+H, labeled step, click undo and redo items.
  await annotatePage.keyboard.press('Control+H');
  await annotatePage.waitForSelector('.annotate-history-popover', { timeout: 5000 });
  const liveHistoryLabels = await annotatePage.locator('.annotate-history-item').allTextContents();
  console.log('LIVE_HISTORY', JSON.stringify(liveHistoryLabels));
  if (!liveHistoryLabels.some((label) => label.includes('Pen stroke'))) {
    throw new Error(`Undo history did not label the pen stroke: ${JSON.stringify(liveHistoryLabels)}`);
  }
  await annotatePage.locator('.annotate-history-item').first().click();
  await delay(350);
  const liveHistoryUndoDoc = await annotatePage.evaluate(async () => {
    const init = await window.snapleaf.annotate.getInit();
    return Array.isArray(init?.document) ? init.document.length : -1;
  });
  console.log('LIVE_HISTORY_UNDO_DOC', liveHistoryUndoDoc);
  if (liveHistoryUndoDoc !== 0) throw new Error('Clicking an undo history item did not undo the stroke');
  const liveRedoLabels = await annotatePage.locator('.annotate-history-item').allTextContents();
  console.log('LIVE_HISTORY_REDO', JSON.stringify(liveRedoLabels));
  if (!liveRedoLabels.some((label) => label.includes('Pen stroke'))) {
    throw new Error(`Undo history did not offer the stroke for redo: ${JSON.stringify(liveRedoLabels)}`);
  }
  await annotatePage.locator('.annotate-history-item').first().click();
  await delay(350);
  const liveHistoryRedoDoc = await annotatePage.evaluate(async () => {
    const init = await window.snapleaf.annotate.getInit();
    return Array.isArray(init?.document) ? init.document.length : -1;
  });
  console.log('LIVE_HISTORY_REDO_DOC', liveHistoryRedoDoc);
  if (liveHistoryRedoDoc < 1) throw new Error('Clicking a redo history item did not restore the stroke');
  await annotatePage.keyboard.press('Escape');
  await annotatePage.waitForSelector('.annotate-history-popover', { state: 'detached', timeout: 5000 });

  // Auto-clear temporary drawings after the configured idle window.
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, autoClearSeconds: 1 }
    });
  });
  await delay(1700);
  const autoClearedDoc = await annotatePage.evaluate(async () => {
    const init = await window.snapleaf.annotate.getInit();
    return Array.isArray(init?.document) ? init.document.length : -1;
  });
  console.log('LIVE_AUTO_CLEAR_DOC', autoClearedDoc);
  if (autoClearedDoc !== 0) throw new Error('Auto-clear did not clear the temporary drawing');
  await annotatePage.keyboard.press('Control+Z');
  await delay(350);
  const autoClearUndoDoc = await annotatePage.evaluate(async () => {
    const init = await window.snapleaf.annotate.getInit();
    return Array.isArray(init?.document) ? init.document.length : -1;
  });
  console.log('LIVE_AUTO_CLEAR_UNDO_DOC', autoClearUndoDoc);
  if (autoClearUndoDoc < 1) throw new Error('Undo did not restore an auto-cleared drawing');
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, autoClearSeconds: 0 }
    });
  });
  await delay(350);

  // Toolbar on every monitor (when the test host has multiple displays).
  const displayCount = await app.evaluate(({ screen }) => screen.getAllDisplays().length);
  const countAnnotateToolbars = async () => {
    let count = 0;
    for (const page of app.windows()) {
      if (!page.url().includes('/annotate') || page.url().includes('annotate-paused')) continue;
      try {
        if ((await page.locator('.annotate-toolbar-shell').count()) > 0) count += 1;
      } catch {
        // A warming window may not have a document yet.
      }
    }
    return count;
  };
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, toolbarOnEveryMonitor: true }
    });
  });
  await delay(550);
  const everyMonitorToolbars = await countAnnotateToolbars();
  console.log('LIVE_TOOLBARS_EVERY_MONITOR', JSON.stringify({ displayCount, toolbars: everyMonitorToolbars }));
  if (everyMonitorToolbars < displayCount) {
    throw new Error(`Expected a toolbar per display (${displayCount}), found ${everyMonitorToolbars}`);
  }
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, toolbarOnEveryMonitor: false }
    });
  });
  await delay(400);
  const singleToolbarCount = await countAnnotateToolbars();
  console.log('LIVE_TOOLBARS_SINGLE', singleToolbarCount);
  if (singleToolbarCount !== 1) throw new Error(`Expected one toolbar after disabling every-monitor, found ${singleToolbarCount}`);

  // Last-used tool and color are remembered across sessions.
  await annotatePage.getByRole('button', { name: 'Highlighter', exact: true }).click();
  await annotatePage.getByRole('button', { name: 'Color and size', exact: true }).click();
  await annotatePage.getByRole('button', { name: 'Use #007aff', exact: true }).click();
  await delay(700);
  const rememberedDefaults = await homeAgain.evaluate(async () => {
    const current = (await window.snapleaf.settings.get()).annotate;
    return { defaultTool: current.defaultTool, color: current.color };
  });
  console.log('LIVE_REMEMBERED_DEFAULTS', JSON.stringify(rememberedDefaults));
  if (rememberedDefaults.defaultTool !== 'highlighter' || rememberedDefaults.color !== '#007aff') {
    throw new Error(`Live annotation did not remember last tool/color: ${JSON.stringify(rememberedDefaults)}`);
  }
  await annotatePage.getByRole('button', { name: 'Pen', exact: true }).click();
  await annotatePage.getByRole('button', { name: 'Color and size', exact: true }).click();
  await annotatePage.getByRole('button', { name: 'Use #ff3b30', exact: true }).click();
  await delay(500);

  // Copy + Gallery destination in one Save action.
  const libraryBefore = await homeAgain.evaluate(async () => (await window.snapleaf.library.list()).captures.length);
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, snapshotDestination: 'clipboard-gallery' }
    });
  });
  await delay(350);
  await annotatePage.getByRole('button', { name: 'Save snapshot', exact: true }).click();
  await annotatePage.waitForSelector('.annotate-notice', { timeout: 10000 });
  const saveNotice = await annotatePage.locator('.annotate-notice').textContent();
  const saveResult = await homeAgain.evaluate(async () => {
    const library = await window.snapleaf.library.list();
    return { captures: library.captures.length };
  });
  const clipboardTypes2 = await app.evaluate(async ({ clipboard }) =>
    (await clipboard.read()).flatMap((item) => item.types)
  );
  console.log('LIVE_SAVE_CLIPBOARD_GALLERY', JSON.stringify({
    notice: saveNotice,
    capturesBefore: libraryBefore,
    capturesAfter: saveResult.captures,
    clipboardTypes: clipboardTypes2
  }));
  if (!saveNotice?.toLowerCase().includes('gallery') || !saveNotice.toLowerCase().includes('copied')) {
    throw new Error(`Clipboard + Gallery save notice was not shown: ${saveNotice}`);
  }
  if (saveResult.captures <= libraryBefore) throw new Error('Clipboard + Gallery save did not add a Gallery capture');
  if (!clipboardTypes2.includes('image/png')) throw new Error('Clipboard + Gallery save did not copy the snapshot');
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, snapshotDestination: 'folder' }
    });
  });
  await delay(300);

  // Include live drawings in a screen recording: hidden during normal capture,
  // restored as click-through ink-only layers while recording, then restored.
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, includeInRecording: true },
      recording: { ...settings.recording, audioSource: 'none' },
      capture: { ...settings.capture, lastRegion: null }
    });
  });
  await delay(350);
  await homeAgain.evaluate(() => window.snapleaf.capture.startRegion());
  const liveCaptureOverlay = await waitForWindow(app, 'overlay');
  watch(liveCaptureOverlay, 'live-recording-overlay');
  await liveCaptureOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(600);
  const liveHiddenForSelector = await countVisibleWindows(app, '#/annotate');
  console.log('LIVE_CAPTURE_HIDDEN', liveHiddenForSelector);
  if (liveHiddenForSelector !== 0) throw new Error('Live annotation stayed visible over the capture selector');
  await liveCaptureOverlay.bringToFront();
  await delay(150);
  await liveCaptureOverlay.mouse.move(350, 380);
  await liveCaptureOverlay.mouse.down();
  await liveCaptureOverlay.mouse.move(950, 690, { steps: 10 });
  await liveCaptureOverlay.mouse.up();
  await delay(400);
  console.log('LIVE_CAPTURE_BEFORE_RECORD', JSON.stringify(await liveCaptureOverlay.evaluate(() => ({
    actionbar: Boolean(document.querySelector('.inline-actionbar')),
    recordButtons: document.querySelectorAll('[aria-label="Record"]').length,
    hint: document.querySelector('.capture-hint')?.textContent ?? '',
    hash: location.hash
  }))));
  await liveCaptureOverlay.getByRole('button', { name: 'Record', exact: true }).click();
  try {
    await liveCaptureOverlay.waitForSelector('.recording-dock.is-live', { timeout: 20000 });
  } catch (error) {
    const debug = await liveCaptureOverlay.evaluate(() => ({
      docks: [...document.querySelectorAll('.recording-dock')].map((dock) => ({
        className: dock.className,
        text: (dock.textContent ?? '').slice(0, 300)
      })),
      actionbar: Boolean(document.querySelector('.inline-actionbar')),
      recordButtons: document.querySelectorAll('[aria-label="Record"]').length,
      url: location.hash
    }));
    console.log('LIVE_RECORDING_DEBUG', JSON.stringify(debug));
    throw error;
  }
  await waitForCondition(
    async () => (await countVisibleWindows(app, '#/annotate')) > 0,
    10000,
    'live ink layer visible during recording'
  );
  await delay(500);
  const recordingModeData = await annotatePage.evaluate(() => ({
    recording: document.querySelector('.live-annotate-root')?.getAttribute('data-recording') ?? '',
    toolbars: document.querySelectorAll('.annotate-toolbar-shell').length,
    uiDisplay: (() => {
      const canvas = document.querySelector('.live-annotate-ui-canvas');
      return canvas ? getComputedStyle(canvas).display : '';
    })()
  }));
  console.log('LIVE_RECORDING_MODE', JSON.stringify(recordingModeData));
  if (recordingModeData.recording !== 'true') throw new Error('Live annotation did not enter recording mode');
  if (recordingModeData.toolbars !== 0) throw new Error('Live annotation toolbar was still rendered during recording');
  if (recordingModeData.uiDisplay !== 'none') throw new Error('Live annotation UI canvas was still visible during recording');
  await liveCaptureOverlay.locator('.recording-dock-stop').click();
  await liveCaptureOverlay.waitForSelector('.recording-dock.is-ready', { timeout: 30000 });
  await liveCaptureOverlay.getByTitle('Close without keeping the temp file').click();
  await liveCaptureOverlay.waitForSelector('.recording-dock', { state: 'detached', timeout: 10000 });
  await waitForCondition(
    async () =>
      (await countVisibleWindows(app, '#/overlay')) === 0 &&
      (await countVisibleWindows(app, '#/annotate')) > 0,
    10000,
    'live annotation restored after capture'
  );
  await delay(450);
  const afterCaptureData = await annotatePage.evaluate(() => ({
    recording: document.querySelector('.live-annotate-root')?.getAttribute('data-recording') ?? '',
    toolbars: document.querySelectorAll('.annotate-toolbar-shell').length
  }));
  console.log('LIVE_AFTER_CAPTURE', JSON.stringify(afterCaptureData));
  if (afterCaptureData.recording !== 'false') throw new Error('Live annotation stayed in recording mode after capture');
  if (afterCaptureData.toolbars < 1) throw new Error('Live annotation toolbar did not return after capture');
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      annotate: { ...settings.annotate, includeInRecording: false }
    });
  });
  await delay(350);

  await annotatePage.getByRole('button', { name: 'Pause annotation', exact: true }).click();
  await waitForCondition(
    async () => (await countVisibleWindows(app, '#/annotate-paused')) > 0,
    10000,
    'live annotation pause card'
  );
  const pausedPage = app.windows().find((page) => page.url().includes('annotate-paused')) ?? null;
  if (!pausedPage) throw new Error('Live annotation pause page was not found');
  watch(pausedPage, 'live-annotate-paused');
  await pausedPage.waitForSelector('.annotate-paused-card', { timeout: 5000 });
  console.log('LIVE_PAUSED', await pausedPage.locator('.annotate-paused-copy strong').textContent());
  await pausedPage.screenshot({ path: path.join(out, 'e2e-live-paused.png') });
  await pausedPage.getByRole('button', { name: 'Resume', exact: true }).click();
  await waitForCondition(
    async () =>
      (await countVisibleWindows(app, '#/annotate')) > 0 &&
      (await countVisibleWindows(app, '#/annotate-paused')) === 0,
    10000,
    'live annotation resume'
  );
  await delay(400);
  const resumedDocumentCount = await annotatePage.evaluate(async () => {
    const init = await window.snapleaf.annotate.getInit();
    return Array.isArray(init?.document) ? init.document.length : 0;
  });
  console.log('LIVE_RESUMED_DOCUMENT', resumedDocumentCount);
  if (resumedDocumentCount < 1) throw new Error('Live annotation resume lost the drawing');
  await annotatePage.getByRole('button', { name: 'Close live annotation', exact: true }).click();
  await waitForCondition(
    async () =>
      (await countVisibleWindows(app, '#/annotate')) === 0 &&
      (await countVisibleWindows(app, '#/annotate-paused')) === 0,
    10000,
    'live annotation close'
  );
  console.log('LIVE_CLOSED', true);
  await delay(300);

  await homeAgain.click('button:has-text("Capture a region")');
  const overlay3 = await waitForWindow(app, 'overlay');
  watch(overlay3, 'edge-overlay');
  await overlay3.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(500);
  const edgeViewport = await overlay3.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const edgeStart = { x: edgeViewport.width - 620, y: edgeViewport.height - 380 };
  const edgeEnd = { x: edgeViewport.width - 10, y: edgeViewport.height - 10 };
  await overlay3.mouse.move(edgeStart.x, edgeStart.y);
  await overlay3.mouse.down();
  await overlay3.mouse.move(edgeEnd.x, edgeEnd.y, { steps: 8 });
  await overlay3.mouse.up();
  await delay(500);
  const edgeLayout = {
    rail: await overlay3.locator('.inline-rail').boundingBox(),
    bar: await overlay3.locator('.inline-actionbar').boundingBox(),
    viewport: edgeViewport,
    selectionEnd: edgeEnd
  };
  console.log('EDGE_LAYOUT', JSON.stringify(edgeLayout));
  if (!edgeLayout.rail || !edgeLayout.bar) throw new Error('Edge toolbars are missing');
  if (edgeLayout.rail.y + edgeLayout.rail.height > edgeLayout.viewport.height) throw new Error('Tool rail overflows the display');
  if (edgeLayout.bar.y + edgeLayout.bar.height > edgeLayout.viewport.height) throw new Error('Action bar overflows the display');
  if (edgeLayout.rail.x + edgeLayout.rail.width > edgeLayout.viewport.width) throw new Error('Tool rail overflows the display horizontally');
  if (edgeLayout.rail.x >= edgeStart.x) throw new Error('Tool rail did not flip to the left near the right edge');
  if (edgeLayout.bar.y >= edgeStart.y) throw new Error('Action bar did not flip above near the bottom edge');
  await overlay3.screenshot({ path: path.join(out, 'e2e-overlay-edge.png') });
  try {
    await overlay3.keyboard.press('Escape');
  } catch {
    // The overlay is expected to close as soon as Escape is handled.
  }
  await delay(300);

  // Dedicated session for selection editing: every handle, drag-to-move, and
  // inline Save. Keeping this separate avoids disturbing the markup flows.
  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({ ...settings, capture: { ...settings.capture, lastRegion: null } });
  });
  await homeAgain.click('button:has-text("Capture a region")');
  const adjustOverlay = await waitForWindow(app, 'overlay');
  watch(adjustOverlay, 'adjust-overlay');
  await adjustOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(500);
  await dragMouse(adjustOverlay, { x: 320, y: 300 }, { x: 1000, y: 660 }, 10);

  let bounds = await selectionBounds(adjustOverlay);
  const midX = (bounds.left + bounds.right) / 2;
  const midY = (bounds.top + bounds.bottom) / 2;
  const handleChecks = [
    { id: 'nw', x: bounds.left, y: bounds.top, cursor: 'nwse-resize' },
    { id: 'ne', x: bounds.right, y: bounds.top, cursor: 'nesw-resize' },
    { id: 'sw', x: bounds.left, y: bounds.bottom, cursor: 'nesw-resize' },
    { id: 'se', x: bounds.right, y: bounds.bottom, cursor: 'nwse-resize' },
    { id: 'n', x: midX, y: bounds.top, cursor: 'ns-resize' },
    { id: 'e', x: bounds.right, y: midY, cursor: 'ew-resize' },
    { id: 's', x: midX, y: bounds.bottom, cursor: 'ns-resize' },
    { id: 'w', x: bounds.left, y: midY, cursor: 'ew-resize' }
  ];
  for (const handle of handleChecks) {
    await adjustOverlay.mouse.move(handle.x, handle.y);
    await delay(60);
    const actual = await canvasCursor(adjustOverlay);
    console.log(`HANDLE_CURSOR_${handle.id.toUpperCase()}`, actual);
    if (actual !== handle.cursor) throw new Error(`${handle.id} handle cursor was ${actual}, expected ${handle.cursor}`);
  }

  const beforeMove = bounds;
  await dragMouse(
    adjustOverlay,
    { x: (beforeMove.left + beforeMove.right) / 2, y: (beforeMove.top + beforeMove.bottom) / 2 },
    { x: (beforeMove.left + beforeMove.right) / 2 + 60, y: (beforeMove.top + beforeMove.bottom) / 2 + 40 },
    10
  );
  bounds = await selectionBounds(adjustOverlay);
  console.log('SELECTION_MOVE', JSON.stringify({ dx: bounds.left - beforeMove.left, dy: bounds.top - beforeMove.top }));
  if (Math.abs(bounds.left - beforeMove.left - 60) > 2 || Math.abs(bounds.top - beforeMove.top - 40) > 2) {
    throw new Error('Dragging inside the selection did not move it');
  }

  let before = bounds;
  await dragMouse(adjustOverlay, { x: before.right, y: (before.top + before.bottom) / 2 }, { x: before.right + 70, y: (before.top + before.bottom) / 2 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_E', JSON.stringify({ before: before.right, after: bounds.right }));
  if (bounds.right - before.right < 60) throw new Error('East edge handle did not widen the selection');

  before = bounds;
  await dragMouse(adjustOverlay, { x: before.left, y: (before.top + before.bottom) / 2 }, { x: before.left + 50, y: (before.top + before.bottom) / 2 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_W', JSON.stringify({ before: before.left, after: bounds.left }));
  if (bounds.left - before.left < 40) throw new Error('West edge handle did not narrow the selection');

  before = bounds;
  await dragMouse(adjustOverlay, { x: (before.left + before.right) / 2, y: before.bottom }, { x: (before.left + before.right) / 2, y: before.bottom + 45 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_S', JSON.stringify({ before: before.bottom, after: bounds.bottom }));
  if (bounds.bottom - before.bottom < 35) throw new Error('South edge handle did not increase the height');

  before = bounds;
  await dragMouse(adjustOverlay, { x: (before.left + before.right) / 2, y: before.top }, { x: (before.left + before.right) / 2, y: before.top + 35 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_N', JSON.stringify({ before: before.top, after: bounds.top }));
  if (bounds.top - before.top < 25) throw new Error('North edge handle did not reduce the height');

  before = bounds;
  await dragMouse(adjustOverlay, { x: before.right, y: before.bottom }, { x: before.right + 40, y: before.bottom + 30 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_SE', JSON.stringify({ right: [before.right, bounds.right], bottom: [before.bottom, bounds.bottom] }));
  if (bounds.right - before.right < 30 || bounds.bottom - before.bottom < 20) {
    throw new Error('South-east corner handle did not resize both dimensions');
  }

  before = bounds;
  await dragMouse(adjustOverlay, { x: before.left, y: before.top }, { x: before.left + 30, y: before.top + 25 });
  bounds = await selectionBounds(adjustOverlay);
  console.log('RESIZE_NW', JSON.stringify({ left: [before.left, bounds.left], top: [before.top, bounds.top] }));
  if (bounds.left - before.left < 20 || bounds.top - before.top < 15) {
    throw new Error('North-west corner handle did not resize both dimensions');
  }
  await adjustOverlay.screenshot({ path: path.join(out, 'e2e-overlay-resize-move.png') });

  const inlineSavePath = path.join(out, 'e2e-inline-save.png');
  fs.rmSync(inlineSavePath, { force: true });
  await app.evaluate(({ dialog }, target) => {
    globalThis.__inlineSaveDialogHadParent = false;
    dialog.showSaveDialog = async (...args) => {
      globalThis.__inlineSaveDialogHadParent = Boolean(args[0] && args[0].webContents);
      return { canceled: false, filePath: target };
    };
  }, inlineSavePath);
  await adjustOverlay.getByRole('button', { name: 'Save', exact: true }).click();
  await delay(1500);
  const inlineSaved = fs.existsSync(inlineSavePath);
  console.log('INLINE_SAVE', JSON.stringify({
    saved: inlineSaved,
    bytes: inlineSaved ? fs.statSync(inlineSavePath).size : 0,
    dialogParent: await app.evaluate(() => globalThis.__inlineSaveDialogHadParent === true)
  }));
  if (!inlineSaved) throw new Error('Inline Save did not write the screenshot');
  if (!(await app.evaluate(() => globalThis.__inlineSaveDialogHadParent === true))) {
    throw new Error('Inline Save did not pass a live parent window to the dialog');
  }

  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({ ...settings, capture: { ...settings.capture, lastRegion: null } });
  });
  await homeAgain.click('button:has-text("Capture a region")');
  const ellipseOverlay = await waitForWindow(app, 'overlay');
  watch(ellipseOverlay, 'ellipse-overlay');
  await ellipseOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(500);
  await ellipseOverlay.screenshot({ path: path.join(out, 'e2e-selection-modebar.png') });
  await ellipseOverlay.getByRole('button', { name: 'Ellipse selection', exact: true }).click();
  await ellipseOverlay.mouse.move(450, 380);
  await ellipseOverlay.mouse.down();
  await ellipseOverlay.mouse.move(980, 720, { steps: 10 });
  await ellipseOverlay.mouse.up();
  await delay(500);
  console.log('ELLIPSE_RAIL', await ellipseOverlay.locator('.inline-rail').isVisible());
  await ellipseOverlay.screenshot({ path: path.join(out, 'e2e-overlay-ellipse.png') });
  await ellipseOverlay.getByRole('button', { name: 'Edit', exact: true }).click();
  const ellipseEditor = await waitForWindow(app, 'editor');
  watch(ellipseEditor, 'ellipse-editor');
  await ellipseEditor.waitForSelector('canvas.editor-canvas', { timeout: 15000 });
  await delay(800);
  console.log('ELLIPSE_EDITOR', await ellipseEditor.locator('.editor-title span').first().textContent());
  await canvasAlphaCheck(ellipseEditor, 'ELLIPSE');
  await ellipseEditor.screenshot({ path: path.join(out, 'e2e-ellipse-editor.png') });
  await ellipseEditor.close();
  await delay(400);

  await homeAgain.evaluate(async () => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({ ...settings, capture: { ...settings.capture, lastRegion: null } });
  });
  await homeAgain.click('button:has-text("Capture a region")');
  const lassoOverlay = await waitForWindow(app, 'overlay');
  watch(lassoOverlay, 'lasso-overlay');
  await lassoOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(500);
  await lassoOverlay.getByRole('button', { name: 'Freehand lasso selection', exact: true }).click();
  await lassoOverlay.mouse.move(520, 400);
  await lassoOverlay.mouse.down();
  const lassoPath = [
    [820, 420],
    [920, 620],
    [780, 760],
    [560, 680],
    [480, 500],
    [520, 400]
  ];
  for (const [x, y] of lassoPath) {
    await lassoOverlay.mouse.move(x, y, { steps: 4 });
    await delay(30);
  }
  await lassoOverlay.mouse.up();
  await delay(500);
  console.log('LASSO_RAIL', await lassoOverlay.locator('.inline-rail').isVisible());
  await lassoOverlay.screenshot({ path: path.join(out, 'e2e-overlay-lasso.png') });
  await lassoOverlay.getByRole('button', { name: 'Edit', exact: true }).click();
  const lassoEditor = await waitForWindow(app, 'editor');
  watch(lassoEditor, 'lasso-editor');
  await lassoEditor.waitForSelector('canvas.editor-canvas', { timeout: 15000 });
  await delay(800);
  await canvasAlphaCheck(lassoEditor, 'LASSO');
  await lassoEditor.screenshot({ path: path.join(out, 'e2e-lasso-editor.png') });
  await lassoEditor.close();
  await delay(400);

  // Update flow: a local manifest advertises 9.9.9. Reloading Home exercises the
  // same on-load check the app uses, then covers "Remind me later" and "Skip".
  updateFeedServer = createServer((request, response) => {
    if (request.url === '/latest.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          version: '9.9.9',
          downloadUrl: 'https://rajatmalik.dev/',
          releaseUrl: 'https://rajatmalik.dev/',
          notes: 'Automated update prompt test.',
          publishedAt: '2026-11-23T00:00:00Z'
        })
      );
      return;
    }
    response.writeHead(404);
    response.end('Not found');
  });
  await new Promise((resolve) => updateFeedServer.listen(0, '127.0.0.1', resolve));
  const updateAddress = updateFeedServer.address();
  if (!updateAddress || typeof updateAddress === 'string') throw new Error('Update test server did not bind');
  const updateFeedUrl = `http://127.0.0.1:${updateAddress.port}/latest.json`;

  await homeAgain.bringToFront();
  await homeAgain.evaluate(async ({ feedUrl }) => {
    const settings = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...settings,
      updates: {
        ...settings.updates,
        checkOnLaunch: true,
        feedUrl,
        skippedVersion: null,
        remindAfter: null
      }
    });
  }, { feedUrl: updateFeedUrl });
  await homeAgain.reload({ waitUntil: 'domcontentloaded' });
  await homeAgain.waitForSelector('text=Capture it. Mark it. Keep it.', { timeout: 15000 });
  await homeAgain.waitForSelector('.update-card', { timeout: 15000 });
  await delay(350);
  console.log('UPDATE_DIALOG', JSON.stringify(await homeAgain.locator('#update-title').textContent()));
  await homeAgain.screenshot({ path: path.join(out, 'e2e-update-prompt.png') });
  await homeAgain.getByRole('button', { name: 'Remind me later', exact: true }).click();
  await delay(500);
  const reminded = await homeAgain.evaluate(async () => (await window.snapleaf.settings.get()).updates);
  console.log('UPDATE_REMIND', JSON.stringify(reminded));
  if (!reminded.remindAfter || reminded.remindAfter <= Date.now()) {
    throw new Error('Remind me later did not persist a future reminder');
  }

  await homeAgain.evaluate(() => window.snapleaf.updates.check(true));
  await homeAgain.waitForSelector('.update-card', { timeout: 10000 });
  await homeAgain.getByRole('button', { name: 'Skip this version', exact: true }).click();
  await delay(500);
  const skipped = await homeAgain.evaluate(async () => (await window.snapleaf.settings.get()).updates);
  console.log('UPDATE_SKIP', JSON.stringify(skipped));
  if (skipped.skippedVersion !== '9.9.9') {
    throw new Error(`Skip this version was not persisted: ${JSON.stringify(skipped)}`);
  }
} finally {
  if (updateFeedServer) await new Promise((resolve) => updateFeedServer.close(resolve));
  await app.close();
  fs.writeFileSync(path.join(out, 'e2e-errors.txt'), errors.join('\n\n') || 'No renderer errors');
  fs.writeFileSync(path.join(out, 'e2e-logs.txt'), logs.join('\n'));
  console.log('ERRORS', errors.length);
  for (const error of errors) console.log(error);
  console.log('LOGS', logs.length);
}

if (errors.length > 0) {
  console.error(`E2E failed with ${errors.length} renderer error${errors.length === 1 ? '' : 's'}`);
  process.exitCode = 1;
}
