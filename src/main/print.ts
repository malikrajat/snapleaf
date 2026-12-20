import { BrowserWindow } from 'electron';
import { log } from './logger';

const IMAGE_LOAD_TIMEOUT_MS = 10_000;
const PRINT_DIALOG_TIMEOUT_MS = 60_000;

function waitForImage(win: BrowserWindow): Promise<boolean> {
  return win.webContents
    .executeJavaScript(
      `new Promise((resolve) => {
        const image = document.images[0];
        if (!image || image.complete) {
          resolve(Boolean(image && image.naturalWidth > 0));
          return;
        }
        const timer = setTimeout(() => resolve(false), ${IMAGE_LOAD_TIMEOUT_MS});
        image.onload = () => { clearTimeout(timer); resolve(true); };
        image.onerror = () => { clearTimeout(timer); resolve(false); };
      })`
    )
    .then((value) => Boolean(value))
    .catch((error) => {
      log.warn('Could not verify the print image', { error: String(error) });
      return false;
    });
}

export async function printImage(dataUrl: string): Promise<void> {
  const html = `<!doctype html><html><head><meta charset="utf-8"/>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"/>
  <title>Print screenshot</title>
  <style>@page{margin:10mm}html,body{margin:0;padding:0}body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100vh;object-fit:contain}</style>
  </head><body><img src="${dataUrl}" alt="Screenshot"/></body></html>`;
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    title: 'Print screenshot',
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      devTools: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const loaded = await waitForImage(win);
    if (!loaded) {
      throw new Error('The print image could not be loaded. Try capturing the screenshot again.');
    }
    if (win.isDestroyed()) return;

    // Open a visible, focused window before the system print dialog so the
    // dialog has a clear owner instead of racing a hidden blank page.
    win.show();
    win.focus();
    win.setMenuBarVisibility(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 80));

    await new Promise<void>((resolve, reject) => {
      if (win.isDestroyed()) {
        resolve();
        return;
      }
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        log.warn('Print dialog timed out; closing the print window', {
          timeoutMs: PRINT_DIALOG_TIMEOUT_MS
        });
        finish();
      }, PRINT_DIALOG_TIMEOUT_MS);
      win.once('closed', () => finish());
      try {
        win.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
          if (!success && reason) {
            log.warn('Print was not completed', { reason });
          } else if (success) {
            log.info('Print started');
          }
          finish();
        });
      } catch (error) {
        finish(error);
      }
    });
  } catch (error) {
    log.error('Print failed', {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    });
    throw error;
  } finally {
    if (!win.isDestroyed()) win.close();
  }
}
