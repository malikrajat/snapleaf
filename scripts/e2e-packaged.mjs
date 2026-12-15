import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const root = path.resolve('.');
const expectedVersion = JSON.parse(
  fs.readFileSync(path.join(root, 'package.json'), 'utf8')
).version;
const out = path.join(root, 'analysis');
fs.mkdirSync(out, { recursive: true });

const candidates = [
  process.env.SNAPLEAF_E2E_EXE,
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Snapleaf', 'Snapleaf.exe'),
  path.join(root, 'src-tauri', 'target', 'release', 'snapleaf.exe')
].filter(Boolean);
const appExe = candidates.find((candidate) => fs.existsSync(candidate));
if (!appExe) {
  throw new Error(
    'No packaged Snapleaf executable found. Build the MSIX package or release executable, or set SNAPLEAF_E2E_EXE.'
  );
}
const dataDir = path.join(os.tmpdir(), 'snapleaf-e2e-packaged');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  JSON.stringify(
    {
      general: { startup: 'off', notifications: false },
      updates: { checkOnLaunch: false, feedUrl: '' },
      capture: { keepSelection: false, lastRegion: null },
      recording: { audioSource: 'none' }
    },
    null,
    2
  )
);
// Seed a record using the old Electron `snapleaf://capture/...` URL. Loading
// it through the packaged app exercises both the library schema migration and
// the Windows `snapleaf.localhost` protocol/CSP path.
const capturesDir = path.join(dataDir, 'captures');
fs.mkdirSync(capturesDir, { recursive: true });
const compatPng = path.join(capturesDir, 'compat.png');
fs.copyFileSync(path.join(root, 'resources', 'icon.png'), compatPng);
fs.writeFileSync(
  path.join(dataDir, 'library.json'),
  JSON.stringify(
    {
      version: 1,
      captures: [
        {
          id: 'compat_image',
          filename: 'compat.png',
          path: compatPng,
          url: 'snapleaf://capture/compat.png',
          width: 512,
          height: 512,
          bytes: fs.statSync(compatPng).size,
          createdAt: '2025-01-01T00:00:00.000Z',
          source: 'file'
        }
      ]
    },
    null,
    2
  )
);

const errors = [];
const logs = [];
let app = null;
let browser = null;

function watch(page, label) {
  page.on('pageerror', (error) => errors.push(`[${label}] ${error.stack || error.message}`));
  page.on('console', (message) => {
    logs.push(`[${label}] ${message.type()}: ${message.text()}`);
    if (message.type() === 'error') errors.push(`[${label}] console: ${message.text()}`);
  });
}

async function waitFor(check, timeout = 30000, label = 'condition') {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

async function waitForPage(part, timeout = 30000) {
  return waitFor(
    () => browser.contexts()[0].pages().find((page) => page.url().includes(part)),
    timeout,
    `window containing ${part}`
  );
}

async function waitForOverlay(session) {
  return waitFor(
    async () => {
      for (const page of browser.contexts()[0].pages()) {
        if (!page.url().includes('#/overlay')) continue;
        const init = await page.evaluate(() => window.snapleaf.capture.getOverlayInit()).catch(() => null);
        if (init && (!session || init.sessionId !== session)) return { page, init };
      }
      return null;
    },
    30000,
    'capture overlay'
  );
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

try {
  // A running copy would intercept the single-instance handshake and leave this
  // test attached to the user's profile instead of the test profile.
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Get-Process Snapleaf -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${appExe.replaceAll("'", "''")}' } | Stop-Process -Force; exit 0`
    ],
    { stdio: 'ignore' }
  );
  await delay(600);

  app = spawn(appExe, [], {
    cwd: path.dirname(appExe),
    env: {
      ...process.env,
      SNAPLEAF_E2E: '1',
      SNAPLEAF_USER_DATA: dataDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222'
    },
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
  await home.waitForSelector('text=Capture it. Mark it. Keep it.', { timeout: 20000 });
  const info = await home.evaluate(() => window.snapleaf.app.info());
  console.log('PACKAGED_INFO', JSON.stringify(info));
  if (info.version !== expectedVersion) throw new Error(`Unexpected version: ${info.version}`);
  if (!String(info.userData).toLowerCase().includes('snapleaf-e2e-packaged')) {
    throw new Error(`Packaged app ignored the isolated user data folder: ${info.userData}`);
  }
  await home.waitForFunction(
    () => {
      const image = [...document.images].find((item) => item.src.includes('compat.png'));
      return Boolean(image && image.complete && image.naturalWidth > 0);
    },
    { timeout: 15000 }
  );
  const compat = await home.evaluate(async () => {
    const image = [...document.images].find((item) => item.src.includes('compat.png'));
    return image ? { width: image.naturalWidth, height: image.naturalHeight, src: image.src } : null;
  });
  console.log('COMPAT_LIBRARY_IMAGE', JSON.stringify(compat));
  if (!compat || compat.width !== 512 || compat.height !== 512) {
    throw new Error(`Existing library image did not load through the packaged protocol: ${JSON.stringify(compat)}`);
  }

  const start = Date.now();
  await home.evaluate(() => window.snapleaf.capture.startFullscreen('copy'));
  console.log('PACKAGED_FULLSCREEN_MS', Date.now() - start);
  await delay(600);
  const clip = clipboardImage();
  console.log('PACKAGED_CLIPBOARD', clip);
  if (!/^\d+x\d+$/.test(clip)) throw new Error(`Full-screen copy did not reach the clipboard: ${clip}`);

  await home.evaluate(() => window.snapleaf.capture.startRegion());
  const { page: overlay, init } = await waitForOverlay();
  watch(overlay, 'overlay');
  await overlay.waitForSelector('canvas.capture-canvas', { timeout: 20000 });
  await overlay.mouse.move(220, 220);
  await overlay.mouse.down();
  await overlay.mouse.move(820, 620, { steps: 10 });
  await overlay.mouse.up();
  await delay(300);
  await overlay.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = await waitForPage('#/editor', 30000);
  watch(editor, 'editor');
  await editor.waitForSelector('canvas.editor-canvas', { timeout: 20000 });
  console.log('PACKAGED_EDITOR', (await editor.locator('.editor-title').textContent())?.trim());
  await editor.close();
  await delay(300);

  if (errors.length) throw new Error(`Renderer errors:\n${errors.join('\n')}`);
  fs.writeFileSync(path.join(out, 'e2e-packaged.log'), `${logs.join('\n')}\n`, 'utf8');
  console.log('PACKAGED_E2E_OK', init.display.label);
} catch (error) {
  fs.writeFileSync(path.join(out, 'e2e-packaged.log'), `${logs.join('\n')}\n`, 'utf8');
  console.error('PACKAGED_E2E_FAILED', error.stack || error);
  process.exitCode = 1;
} finally {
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
}
