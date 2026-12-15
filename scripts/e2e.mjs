import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const root = path.resolve('.');
const out = path.join(root, 'analysis');
fs.mkdirSync(out, { recursive: true });

const dataDir = path.join(os.tmpdir(), 'snapleaf-e2e-data');
const appDir = path.join(os.tmpdir(), 'snapleaf-e2e-app');
const debugExe = path.join(root, 'src-tauri', 'target', 'debug', 'snapleaf.exe');
const appExe = path.join(appDir, 'snapleaf.exe');
const savePath = path.join(out, 'e2e-save.png');
const inlineSavePath = path.join(out, 'e2e-inline-save.png');
const videoPath = path.join(out, 'e2e-recording.mp4');
const gifPath = path.join(out, 'e2e-recording.gif');
const ocrPath = path.join(out, 'e2e-ocr.txt');

for (const item of [dataDir, appDir]) fs.rmSync(item, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(appDir, { recursive: true });
for (const item of [savePath, inlineSavePath, videoPath, gifPath, ocrPath]) fs.rmSync(item, { force: true });
fs.copyFileSync(debugExe, appExe);

fs.writeFileSync(
  path.join(dataDir, 'update-state.json'),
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
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify(
    {
      general: { theme: 'system', startup: 'off', notifications: false, singleClickTray: true },
      proxy: { mode: 'none', server: '' },
      updates: { checkOnLaunch: false, feedUrl: '' },
      capture: { keepSelection: false, lastRegion: null, copyImageAfterCapture: false },
      save: { format: 'png', optimizePng: false },
      recording: { format: 'mp4', fps: 30, quality: 'source', audioSource: 'none' },
      hotkeys: {
        capture: { enabled: false, accelerator: 'PrintScreen' },
        fullscreenSave: { enabled: false, accelerator: 'Alt+Shift+PrintScreen' },
        quickCopy: { enabled: false, accelerator: 'Alt+Shift+C' },
        annotate: { enabled: false, accelerator: 'Alt+Shift+A' }
      }
    },
    null,
    2
  )
);

const errors = [];
const logs = [];
let updateFeedServer = null;
let vite = null;
let app = null;
let appEnv = null;
let browser = null;

function watch(page, label) {
  page.on('pageerror', (error) => errors.push(`[${label}] ${error.stack || error.message}`));
  page.on('console', (message) => {
    logs.push(`[${label}] ${message.type()}: ${message.text()}`);
    if (message.type() === 'error') errors.push(`[${label}] console: ${message.text()}`);
  });
}

async function waitFor(check, timeout = 20000, label = 'condition') {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

async function waitForPage(part, timeout = 20000, exclude = []) {
  return waitFor(
    () => {
      const pages = browser.contexts()[0].pages();
      return pages.find(
        (page) => page.url().includes(part) && !exclude.some((value) => page.url().includes(value))
      );
    },
    timeout,
    `window containing ${part}`
  );
}

async function waitForOverlay(session, timeout = 20000) {
  return waitFor(
    async () => {
      for (const page of browser.contexts()[0].pages()) {
        if (!page.url().includes('#/overlay')) continue;
        const init = await page.evaluate(() => window.snapleaf.capture.getOverlayInit()).catch(() => null);
        if (init && (!session || init.sessionId !== session)) return { page, init };
      }
      return null;
    },
    timeout,
    'capture overlay'
  );
}

async function clickFully(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  await locator.click();
}

function pressAltShiftK() {
  const script = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SnapleafKeys { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); public static void Press() { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x10, 0, 0, UIntPtr.Zero); keybd_event(0x4B, 0, 0, UIntPtr.Zero); keybd_event(0x4B, 0, 2, UIntPtr.Zero); keybd_event(0x10, 0, 2, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); } }'",
    '[SnapleafKeys]::Press()'
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8' });
}

function clipboardImage() {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$image = [System.Windows.Forms.Clipboard]::GetImage()',
    'if ($image) { Write-Output "$($image.Width)x$($image.Height)" } else { Write-Output "EMPTY" }'
  ].join('; ');
  return execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
    encoding: 'utf8'
  }).trim();
}

async function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function ensureVite() {
  try {
    const response = await fetch('http://localhost:1420/');
    if (response.ok) return;
  } catch {
    // Start it below.
  }
  vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')], {
    cwd: root,
    env: { ...process.env, SNAPLEAF_E2E: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  vite.stdout?.on('data', (data) => logs.push(`[vite] ${data.toString().trim()}`));
  vite.stderr?.on('data', (data) => logs.push(`[vite:err] ${data.toString().trim()}`));
  await waitFor(
    async () => {
      try {
        const response = await fetch('http://localhost:1420/');
        return response.ok;
      } catch {
        return false;
      }
    },
    30000,
    'Vite dev server'
  );
}

async function launchApp() {
  appEnv = {
    ...process.env,
    SNAPLEAF_E2E: '1',
    SNAPLEAF_USER_DATA: dataDir,
    SNAPLEAF_RESOURCES_DIR: path.join(root, 'resources'),
    SNAPLEAF_E2E_SAVE_PATH: savePath,
    SNAPLEAF_E2E_VIDEO_PATH: videoPath,
    SNAPLEAF_E2E_GIF_PATH: gifPath,
    SNAPLEAF_E2E_OCR_PATH: ocrPath,
    SNAPLEAF_E2E_DIRECTORY: out,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222'
  };
  app = spawn(appExe, [], {
    cwd: root,
    env: appEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  app.stdout?.on('data', (data) => logs.push(`[app] ${data.toString().trim()}`));
  app.stderr?.on('data', (data) => logs.push(`[app:err] ${data.toString().trim()}`));
  await waitFor(
    async () => {
      if (app.exitCode !== null) throw new Error(`Snapleaf exited with ${app.exitCode}`);
      try {
        const response = await fetch('http://127.0.0.1:9222/json/version');
        return response.ok;
      } catch {
        return false;
      }
    },
    30000,
    'WebView2 debug endpoint'
  );
  browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const home = await waitForPage('#/home', 30000);
  watch(home, 'home');
  await home.waitForSelector('text=Capture it. Mark it. Keep it.', { timeout: 15000 });
  return home;
}

async function run() {
  await ensureVite();
  const home = await launchApp();

  // Upgrade profile: the one-time What's New card must render the current
  // changelog and then disappear.
  await home.waitForSelector('.whats-new-dialog', { timeout: 20000 });
  const whatsNewNotes = await home.locator('.whats-new-body').textContent();
  console.log('WHATS_NEW', (await home.locator('#whats-new-title').textContent())?.trim());
  if (!whatsNewNotes?.includes('Tauri release')) {
    throw new Error(`What's New notes did not include the current release: ${whatsNewNotes?.slice(0, 200)}`);
  }
  await home.screenshot({ path: path.join(out, 'e2e-whats-new.png') });
  await home.getByRole('button', { name: 'Done', exact: true }).click();
  await home.waitForSelector('.whats-new-dialog', { state: 'detached', timeout: 8000 });

  await home.keyboard.press('?');
  await home.waitForSelector('.shortcut-sheet', { timeout: 8000 });
  console.log('SHORTCUT_SHEET', (await home.locator('#shortcut-title').textContent())?.trim());
  await home.screenshot({ path: path.join(out, 'e2e-shortcuts.png') });
  await home.keyboard.press('Escape');
  await home.waitForSelector('.shortcut-sheet', { state: 'detached', timeout: 8000 });

  const diagnostics = await home.evaluate(() => window.snapleaf.app.copyDiagnostics());
  if (!diagnostics.includes('Snapleaf diagnostics') || !diagnostics.includes('runtime: Tauri 2')) {
    throw new Error(`Diagnostics report is incomplete: ${diagnostics.slice(0, 300)}`);
  }
  console.log('DIAGNOSTICS_BYTES', diagnostics.length);
  await home.screenshot({ path: path.join(out, 'e2e-home.png') });

  await home.evaluate(() => window.snapleaf.capture.startFullscreen('copy'));
  await delay(500);
  const fullscreenClipboard = clipboardImage();
  console.log('FULLSCREEN_CLIPBOARD', fullscreenClipboard);
  if (!/^\d+x\d+$/.test(fullscreenClipboard)) {
    throw new Error(`Full-screen copy did not reach the clipboard: ${fullscreenClipboard}`);
  }

  // A clean region capture: drag a rectangle, exercise the inline tools, then
  // open the full editor.
  await clickFully(home, home.getByRole('button', { name: /Capture a region/ }));
  const { page: overlay, init } = await waitForOverlay();
  watch(overlay, 'overlay');
  await overlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(300);
  await overlay.mouse.move(260, 240);
  await overlay.mouse.down();
  await overlay.mouse.move(980, 700, { steps: 12 });
  await overlay.mouse.up();
  await delay(450);
  if (!(await overlay.locator('.inline-rail').isVisible())) throw new Error('Inline tool rail did not appear');
  if (!(await overlay.locator('.inline-actionbar').isVisible())) throw new Error('Inline action bar did not appear');
  if (!(await overlay.locator('.selection-shapebar').isVisible())) throw new Error('Shape bar did not appear');
  console.log('OVERLAY_INIT', init.display.label, JSON.stringify(init.display.bounds));
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-selection.png') });

  const shapeMetrics = await overlay.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    };
    return {
      bar: box('.selection-shapebar'),
      button: box('.selection-shape-button'),
      tool: box('.inline-tool'),
      action: box('.inline-action'),
      text: (document.querySelector('.selection-shapebar')?.textContent ?? '').trim(),
      labels: document.querySelectorAll('.selection-shape-button').length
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
  await delay(200);
  if ((await activeShapeName()) !== 'Ellipse selection') throw new Error('Ellipse selection did not activate');
  await overlay.getByRole('button', { name: 'Rectangle selection', exact: true }).click();
  await delay(150);
  await overlay.getByRole('button', { name: 'Freehand lasso selection', exact: true }).click();
  await delay(150);
  if (!(await overlay.locator('.capture-hint').textContent())?.includes('freehand')) {
    throw new Error('Freehand selection did not explain the next drag');
  }
  await overlay.keyboard.press('Escape');
  await delay(150);
  if ((await activeShapeName()) !== 'Rectangle selection') throw new Error('Escape did not restore the rectangle');

  await overlay.getByRole('button', { name: 'Pen', exact: true }).click();
  await overlay.mouse.click(500, 450);
  await delay(150);
  await overlay.mouse.move(480, 470);
  await overlay.mouse.down();
  for (let index = 1; index <= 10; index += 1) {
    await overlay.mouse.move(480 + index * 7, 470 + Math.sin(index) * 18);
    await delay(15);
  }
  await overlay.mouse.up();
  await delay(200);
  await overlay.getByRole('button', { name: 'Clear all markup', exact: true }).click();
  await delay(150);
  await overlay.getByRole('button', { name: 'Undo', exact: true }).click();
  await delay(200);

  await overlay.getByRole('button', { name: 'Arrow', exact: true }).click();
  await overlay.mouse.move(470, 450);
  await overlay.mouse.down();
  await overlay.mouse.move(760, 540, { steps: 10 });
  await overlay.mouse.up();
  await delay(350);

  await overlay.getByRole('button', { name: 'Text', exact: true }).click();
  await overlay.mouse.click(620, 520);
  await overlay.waitForSelector('textarea.inline-text-editor', { timeout: 5000 });
  const inlineText = overlay.locator('textarea.inline-text-editor');
  await inlineText.click();
  await inlineText.pressSequentially('Inline note', { delay: 20 });
  if ((await inlineText.inputValue()) !== 'Inline note') throw new Error('Inline text was truncated');
  await overlay.keyboard.press('Control+Enter');
  await delay(300);

  const inlineCount = () => overlay.locator('.inline-rail').getAttribute('data-markup-count');
  await overlay.getByRole('button', { name: 'Step', exact: true }).click();
  await overlay.mouse.click(940, 620);
  await delay(150);
  await overlay.mouse.click(1000, 640);
  await delay(200);
  const inlineAdded = Number(await inlineCount());
  console.log('INLINE_STEP_COUNT', inlineAdded);
  if (!(inlineAdded >= 4)) throw new Error(`Inline step/markup counters did not advance: ${inlineAdded}`);
  await overlay.screenshot({ path: path.join(out, 'e2e-overlay-annotated.png') });
  if (!(await overlay.locator('.inline-actionbar').isVisible())) throw new Error('Inline actions disappeared');

  console.log('CONFIRM_TARGET', overlay.url(), init.sessionId, init.display.id);
  await overlay.getByRole('button', { name: 'Edit', exact: true }).click();
  let editor;
  try {
    editor = await waitForPage('#/editor', 20000, ['cap_mxhod8h6']);
  } catch (error) {
    console.log('EDITOR_WAIT_PAGES', browser.contexts()[0].pages().map((page) => page.url()).join('\n'));
    console.log(
      'OVERLAY_ERROR',
      await overlay.locator('.overlay-error-bar').textContent().catch(() => '(none)')
    );
    throw error;
  }
  watch(editor, 'editor');
  await editor.waitForSelector('canvas.editor-canvas', { timeout: 20000 });
  await delay(500);
  console.log('EDITOR_TITLE', (await editor.locator('.editor-title').textContent())?.trim());
  await editor.screenshot({ path: path.join(out, 'e2e-editor.png') });

  const canvas = editor.locator('canvas.editor-canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Editor canvas has no bounding box');
  await editor.getByRole('button', { name: /^Pen$/ }).click();
  await editor.mouse.click(box.x + box.width * 0.42, box.y + box.height * 0.42);
  await delay(200);
  await editor.getByRole('button', { name: /Arrow/ }).click();
  await editor.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
  await editor.mouse.down();
  await editor.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.48, { steps: 10 });
  await editor.mouse.up();
  await delay(300);
  await editor.getByRole('button', { name: /^Text$/ }).click();
  await editor.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.62);
  await editor.waitForSelector('textarea.text-editor', { timeout: 5000 });
  const editorText = editor.locator('textarea.text-editor');
  await editorText.click();
  await editorText.pressSequentially('Looks good!', { delay: 15 });
  await editor.keyboard.press('Control+Enter');
  await delay(300);
  const status = (await editor.locator('.editor-status').textContent()) ?? '';
  console.log('EDITOR_STATUS', status.trim());
  if (!/\d+ markup/.test(status)) throw new Error(`Editor markup status is missing: ${status}`);

  await editor.getByRole('button', { name: /^Copy$/ }).click();
  await delay(700);
  const clipboard = clipboardImage();
  console.log('CLIPBOARD_IMAGE', clipboard);
  if (!/^\d+x\d+$/.test(clipboard)) throw new Error(`Clipboard image was not available: ${clipboard}`);

  await editor.getByRole('button', { name: /^Save$/ }).click();
  await delay(1000);
  if (!fs.existsSync(savePath)) throw new Error('Editor Save did not write the PNG');
  const savedBytes = fs.readFileSync(savePath);
  if (savedBytes.subarray(1, 4).toString() !== 'PNG') throw new Error('Saved file is not a PNG');
  console.log('SAVE_OK', savedBytes.length);

  await editor.getByRole('button', { name: /^Crop$/ }).click();
  await delay(200);
  const cropBox = await canvas.boundingBox();
  if (!cropBox) throw new Error('Crop canvas lost its bounding box');
  await editor.mouse.move(cropBox.x + cropBox.width * 0.18, cropBox.y + cropBox.height * 0.18);
  await editor.mouse.down();
  await editor.mouse.move(cropBox.x + cropBox.width * 0.82, cropBox.y + cropBox.height * 0.82, { steps: 10 });
  await editor.mouse.up();
  await delay(250);
  await editor.getByRole('button', { name: /Apply crop/ }).click();
  await delay(500);
  console.log('CROP_DIMENSIONS', (await editor.locator('.editor-title span').first().textContent())?.trim());
  await editor.close();
  await delay(300);

  // Gallery and Settings windows are real Tauri windows and must recreate
  // cleanly after closing.
  await home.evaluate(async () => {
    const current = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...current,
      hotkeys: {
        ...current.hotkeys,
        capture: { enabled: true, accelerator: 'Alt+Shift+K' }
      }
    });
  });
  await clickFully(home, home.getByRole('button', { name: /^Gallery$/ }).first());
  const gallery = await waitForPage('#/gallery', 12000);
  watch(gallery, 'gallery');
  await gallery.waitForSelector('.media-card', { timeout: 12000 });
  await gallery.screenshot({ path: path.join(out, 'e2e-gallery.png') });
  await gallery.close();
  await delay(250);

  await clickFully(home, home.getByRole('button', { name: /^Settings$/ }).first());
  const settings = await waitForPage('#/settings', 12000);
  watch(settings, 'settings');
  await settings.waitForLoadState('domcontentloaded');
  await delay(400);
  await settings.screenshot({ path: path.join(out, 'e2e-settings.png') });
  await settings.getByRole('button', { name: /Dark/ }).first().click();
  await delay(500);
  const theme = await settings.evaluate(async () => (await window.snapleaf.settings.get()).general.theme);
  console.log('THEME_PERSISTED', theme);
  if (theme !== 'dark') throw new Error(`Theme was not persisted: ${theme}`);
  await settings.getByRole('button', { name: /Shortcuts/ }).click();
  await delay(400);
  const hotkeyRow = settings.locator('.hotkey-row').first();
  await hotkeyRow.getByRole('button', { name: 'Change', exact: true }).click();
  await delay(250);
  const listening = await hotkeyRow.locator('kbd').textContent();
  if (!listening?.includes('Press a shortcut')) throw new Error(`Shortcut recorder did not start: ${listening}`);
  await settings.keyboard.press('Escape');
  await delay(200);
  await settings.close();
  await delay(250);

  // The global shortcut must still open the selector after the recorder has
  // resumed it (the test enabled Alt+Shift+K above).
  pressAltShiftK();
  const hotkeyOverlay = await waitForOverlay(undefined, 15000);
  console.log('HOTKEY_OVERLAY', hotkeyOverlay.init.display.label);
  await hotkeyOverlay.page.evaluate(() => window.snapleaf.capture.cancel());
  await delay(300);

  // Native recording with no audio. This exercises WGC + Media Foundation,
  // pause/resume, pause-safe audio clearing, and the MP4 finalizer.
  await home.evaluate(async () => {
    const current = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...current,
      recording: { ...current.recording, format: 'mp4', fps: 30, quality: 'source', audioSource: 'none' },
      capture: { ...current.capture, lastRegion: null }
    });
  });
  await clickFully(home, home.getByRole('button', { name: /Capture a region/ }));
  const { page: recordOverlay } = await waitForOverlay();
  watch(recordOverlay, 'record-overlay');
  await recordOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(250);
  await recordOverlay.mouse.move(300, 300);
  await recordOverlay.mouse.down();
  await recordOverlay.mouse.move(860, 680, { steps: 10 });
  await recordOverlay.mouse.up();
  await delay(350);
  await recordOverlay.getByRole('button', { name: 'Record', exact: true }).click();
  await recordOverlay.waitForSelector('.recording-dock.is-live', { timeout: 25000 });
  console.log('RECORD_LIVE', (await recordOverlay.locator('.recording-dock-copy strong').textContent())?.trim());
  await delay(1000);
  await recordOverlay.getByRole('button', { name: 'Pause recording', exact: true }).click();
  await delay(700);
  await recordOverlay.getByRole('button', { name: 'Resume recording', exact: true }).click();
  await delay(1100);
  await recordOverlay.locator('.recording-dock-stop').click();
  await recordOverlay.waitForSelector('.recording-dock.is-ready', { timeout: 40000 });
  console.log('RECORD_READY', (await recordOverlay.locator('.recording-dock-copy strong').textContent())?.trim());
  const videoSave = await recordOverlay.evaluate(() => window.snapleaf.recording.save());
  console.log('RECORD_SAVE', JSON.stringify(videoSave));
  if (!fs.existsSync(videoPath)) throw new Error('Recording Save did not write the MP4');
  const videoBytes = fs.readFileSync(videoPath);
  if (videoBytes.length < 1000) throw new Error(`Recording file is too small: ${videoBytes.length}`);
  if (videoBytes.subarray(4, 8).toString() !== 'ftyp') throw new Error('Recording is not an MP4 file');
  const mvhd = videoBytes.indexOf(Buffer.from('mvhd'));
  if (mvhd < 0) throw new Error('Recording MP4 has no movie header');
  let videoSeconds = 0;
  if (videoBytes[mvhd + 4] === 0) {
    const scale = videoBytes.readUInt32BE(mvhd + 16);
    const duration = videoBytes.readUInt32BE(mvhd + 20);
    videoSeconds = scale ? duration / scale : 0;
  } else {
    const scale = videoBytes.readUInt32BE(mvhd + 24);
    const duration = Number(videoBytes.readBigUInt64BE(mvhd + 28));
    videoSeconds = scale ? duration / scale : 0;
  }
  console.log('RECORD_BYTES', videoBytes.length, 'SECONDS', videoSeconds.toFixed(2));
  if (videoSeconds < 1.2 || videoSeconds > 4) {
    throw new Error(`Recording duration was ${videoSeconds.toFixed(2)}s; expected the pause to be excluded`);
  }
  await recordOverlay.screenshot({ path: path.join(out, 'e2e-recording-ready.png') });
  await recordOverlay.getByRole('button', { name: 'GIF', exact: true }).click();
  await waitFor(() => fs.existsSync(gifPath), 45000, 'GIF export');
  const gifBytes = fs.readFileSync(gifPath);
  console.log('RECORD_GIF', gifBytes.length, gifBytes.subarray(0, 3).toString());
  if (gifBytes.subarray(0, 3).toString() !== 'GIF') throw new Error('GIF export did not write a GIF file');
  await recordOverlay.evaluate(async () => {
    await window.snapleaf.recording.discard();
    await window.snapleaf.capture.cancel();
  });
  await delay(300);

  // System-audio loopback: the MP4 must gain an AAC track even if the desktop
  // is currently quiet. Read the bytes directly so the video-only artifact is
  // preserved separately.
  await home.evaluate(async () => {
    const current = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...current,
      recording: { ...current.recording, audioSource: 'system' },
      capture: { ...current.capture, lastRegion: null }
    });
  });
  await clickFully(home, home.getByRole('button', { name: /Capture a region/ }));
  const { page: audioOverlay } = await waitForOverlay();
  watch(audioOverlay, 'audio-overlay');
  await audioOverlay.waitForSelector('canvas.capture-canvas', { timeout: 15000 });
  await delay(250);
  await audioOverlay.mouse.move(300, 300);
  await audioOverlay.mouse.down();
  await audioOverlay.mouse.move(700, 560, { steps: 8 });
  await audioOverlay.mouse.up();
  await delay(300);
  await audioOverlay.getByRole('button', { name: 'Record', exact: true }).click();
  await audioOverlay.waitForSelector('.recording-dock.is-live', { timeout: 25000 });
  await delay(1400);
  await audioOverlay.locator('.recording-dock-stop').click();
  await audioOverlay.waitForSelector('.recording-dock.is-ready', { timeout: 40000 });
  const audioBytes = await audioOverlay.evaluate(async () => {
    const file = await window.snapleaf.recording.read();
    return {
      mimeType: file.mimeType,
      fileName: file.fileName,
      data: Array.from(new Uint8Array(file.data))
    };
  });
  const audioVideoPath = path.join(out, 'e2e-recording-system-audio.mp4');
  fs.writeFileSync(audioVideoPath, Buffer.from(audioBytes.data));
  const audioVideo = fs.readFileSync(audioVideoPath);
  console.log('RECORD_AUDIO', audioBytes.fileName, audioVideo.length, audioVideo.includes(Buffer.from('mp4a')));
  if (!audioVideo.includes(Buffer.from('mp4a'))) {
    throw new Error('System-audio recording did not contain an AAC track');
  }
  await audioOverlay.evaluate(async () => {
    await window.snapleaf.recording.discard();
    await window.snapleaf.capture.cancel();
  });
  await delay(250);

  // OCR is local Windows.Media.Ocr. Generate a high-contrast test image so the
  // helper has something deterministic to read.
  const ocr = await home.evaluate(async () => {
    const languages = await window.snapleaf.ocr.languages();
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 260;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 96px Arial';
    ctx.fillText('SNAPLEAF 123', 24, 150);
    const result = await window.snapleaf.ocr.recognize({
      dataUrl: canvas.toDataURL('image/png'),
      language: ''
    });
    return { languages, result };
  });
  console.log('OCR_LANGUAGES', ocr.languages.languages.length, ocr.languages.supported);
  console.log('OCR_TEXT', JSON.stringify(ocr.result.text.slice(0, 120)));
  if (!ocr.languages.supported) throw new Error('Windows OCR is not available');
  if (!ocr.languages.languages.length) throw new Error('Windows OCR reported no languages');
  if (!ocr.result.text.trim()) throw new Error('Windows OCR returned no text for a high-contrast image');
  await home.evaluate(async () => {
    await window.snapleaf.ocr.saveText({ text: 'e2e OCR', suggestedName: 'e2e-ocr' });
  });
  if (!fs.existsSync(ocrPath)) throw new Error('OCR Save did not write the text file');

  // Live annotation is a separate always-on-top layer. Verify it opens with
  // its toolbar and shuts down through the same global service.
  await home.evaluate(() => window.snapleaf.annotate.toggle());
  const live = await waitForPage('#/annotate', 20000);
  watch(live, 'live-annotate');
  await live.waitForSelector('.live-annotate-root', { timeout: 20000 });
  await delay(500);
  await live.screenshot({ path: path.join(out, 'e2e-live-annotate.png') });
  console.log('LIVE_ANNOTATE', await live.locator('.live-annotate-root').getAttribute('class'));
  await home.evaluate(() => window.snapleaf.annotate.stop());
  await delay(600);

  // Local update manifest: the home prompt must show the newer version and
  // persist the skipped/reminded state without contacting the network.
  updateFeedServer = createServer((request, response) => {
    if (request.url === '/latest.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          version: '9.9.9',
          title: 'Snapleaf 9.9.9',
          notes: 'Automated update prompt test.',
          releaseUrl: 'https://github.com/malikrajat/snapleaf/releases/tag/v9.9.9',
          downloadUrl: 'https://github.com/malikrajat/snapleaf/releases/download/v9.9.9/Snapleaf-9.9.9-Setup.exe',
          assets: [
            {
              name: 'Snapleaf-9.9.9-Setup.exe',
              url: 'https://github.com/malikrajat/snapleaf/releases/download/v9.9.9/Snapleaf-9.9.9-Setup.exe',
              platform: 'windows',
              kind: 'installer'
            }
          ]
        })
      );
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise((resolve) => updateFeedServer.listen(0, '127.0.0.1', resolve));
  const updateAddress = updateFeedServer.address();
  if (!updateAddress || typeof updateAddress === 'string') throw new Error('Update test server did not bind');
  const updateFeedUrl = `http://127.0.0.1:${updateAddress.port}/latest.json`;
  await home.evaluate(async (feedUrl) => {
    const current = await window.snapleaf.settings.get();
    await window.snapleaf.settings.update({
      ...current,
      updates: {
        ...current.updates,
        checkOnLaunch: true,
        feedUrl,
        skippedVersion: null,
        remindAfter: 0
      }
    });
  }, updateFeedUrl);
  const updateResult = await home.evaluate(() => window.snapleaf.updates.check(true));
  console.log('UPDATE_RESULT', JSON.stringify({ status: updateResult.status, version: updateResult.update?.version }));
  if (updateResult.status !== 'available' || updateResult.update?.version !== '9.9.9') {
    throw new Error(`Update check did not advertise the local release: ${JSON.stringify(updateResult)}`);
  }
  await home.waitForSelector('.update-card', { timeout: 12000 });
  await home.screenshot({ path: path.join(out, 'e2e-update-prompt.png') });
  await home.getByRole('button', { name: /Remind me later/ }).click();
  await delay(400);
  const reminded = await home.evaluate(async () => (await window.snapleaf.settings.get()).updates);
  if (!reminded.remindAfter) throw new Error('Later did not persist a reminder');
  console.log('UPDATE_REMINDED', reminded.remindAfter);

  // The process must stay alive after the last normal window is closed while
  // the tray still exists.
  await home.evaluate(() => window.snapleaf.app.close());
  await waitFor(
    () => !browser.contexts()[0].pages().includes(home),
    8000,
    'home window to close'
  );
  if (app.exitCode !== null) throw new Error(`Snapleaf exited unexpectedly with ${app.exitCode}`);

  // A second launch must hand off to the tray-resident first instance and let
  // its background callback recreate the home window.
  const second = spawn(appExe, ['--hidden'], {
    cwd: root,
    env: appEnv,
    stdio: 'ignore',
    windowsHide: true
  });
  await delay(1200);
  if (second.exitCode === null) {
    second.kill();
    throw new Error('The second instance did not exit');
  }
  await waitForPage('#/home', 15000);
  console.log('SINGLE_INSTANCE_OK');

  if (errors.length) throw new Error(`Renderer errors:\n${errors.join('\n')}`);
  fs.writeFileSync(path.join(out, 'e2e.log'), `${logs.join('\n')}\n`, 'utf8');
  console.log('E2E_OK', logs.length, 'log lines');
}

try {
  await run();
} catch (error) {
  fs.writeFileSync(path.join(out, 'e2e.log'), `${logs.join('\n')}\n`, 'utf8');
  console.error('E2E_FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
  try {
    if (updateFeedServer) await new Promise((resolve) => updateFeedServer.close(resolve));
  } catch {
    // Best effort.
  }
  try {
    if (browser) await browser.close();
  } catch {
    // Best effort.
  }
  try {
    if (app && app.exitCode === null) app.kill();
  } catch {
    // Best effort.
  }
  try {
    if (vite && vite.exitCode === null) vite.kill();
  } catch {
    // Best effort.
  }
}
