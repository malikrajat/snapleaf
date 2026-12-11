import { spawn, type ChildProcess } from 'node:child_process';
import { log } from './logger';

/**
 * Windows-only wheel injector for full-page capture.
 *
 * Electron can synthesize input only for its own webContents, so a page in
 * another browser/app needs a small OS-level helper. A long-lived hidden
 * PowerShell process speaks directly to user32!mouse_event. It is started only
 * after the user presses Auto-scroll, and is killed with the capture session.
 */
const WHEEL_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SnapleafWheel {
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  public static void Down() { mouse_event(0x0800, 0, 0, -120, UIntPtr.Zero); }
}
"@
[Console]::Out.WriteLine('SNAPLEAF_READY')
[Console]::Out.Flush()
# Safety stop: never leave a wheel injector running if the app crashes.
for ($i = 0; $i -lt 300; $i++) {
  [SnapleafWheel]::Down()
  Start-Sleep -Milliseconds 520
}
`;

let helper: ChildProcess | null = null;
let helperEnded: (() => void) | null = null;
let starting = false;

function encodedCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function autoScrollSupported(): boolean {
  return process.platform === 'win32';
}

export function isAutoScrollRunning(): boolean {
  return helper !== null;
}

export async function startAutoScroll(onEnded?: () => void): Promise<{ started: boolean; message?: string }> {
  if (!autoScrollSupported()) {
    return { started: false, message: 'Automatic scrolling is available on Windows only.' };
  }
  if (helper || starting) return { started: true };
  starting = true;
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        encodedCommand(WHEEL_SCRIPT)
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    helper = child;
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text && !/^#< CLIXML|<Objs /.test(text)) {
        log.warn('Auto-scroll helper', { message: text.slice(0, 500) });
      }
    });
    child.on('exit', (code) => {
      if (helper === child) helper = null;
      const ended = helperEnded;
      helperEnded = null;
      if (code && code !== 0) log.warn('Auto-scroll helper exited', { code });
      ended?.();
    });
    child.on('error', (error) => {
      log.warn('Auto-scroll helper could not start', { error: String(error) });
    });

    const ready = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => done(false), 10000);
      child.stdout?.on('data', (chunk: Buffer) => {
        if (chunk.toString('utf8').includes('SNAPLEAF_READY')) done(true);
      });
      child.once('exit', () => done(false));
      child.once('error', () => done(false));
    });
    if (!ready) {
      stopAutoScroll();
      return {
        started: false,
        message:
          'Automatic scrolling could not start. Check that PowerShell is available, or scroll the page manually.'
      };
    }
    // Only report an unexpected end once startup has actually succeeded; a
    // PowerShell failure while compiling Add-Type must not look like a stop.
    helperEnded = onEnded ?? null;
    log.info('Auto-scroll helper started');
    return { started: true };
  } catch (error) {
    stopAutoScroll();
    return {
      started: false,
      message: `Automatic scrolling could not start: ${error instanceof Error ? error.message : String(error)}`
    };
  } finally {
    starting = false;
  }
}

export function stopAutoScroll(): void {
  const child = helper;
  helper = null;
  helperEnded = null;
  if (!child) return;
  try {
    child.kill();
  } catch (error) {
    log.warn('Could not stop the auto-scroll helper', { error: String(error) });
  }
  log.info('Auto-scroll helper stopped');
}
