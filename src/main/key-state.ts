import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { log } from './logger';

/**
 * Windows physical key-state helper for the laser watchdog.
 *
 * The global input hook can miss a key-up event when Windows removes or
 * restarts the low-level hook. This small hidden PowerShell process answers
 * `GetAsyncKeyState` checks so the laser layer can release itself even when the
 * hook never reports the release. It is only started while the laser is active
 * and is stopped with the service.
 */
const KEY_STATE_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SnapleafKeyState {
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);
  public static bool AllDown(string csv) {
    foreach (var part in csv.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) {
      int vk;
      if (!int.TryParse(part, out vk)) return false;
      if ((GetAsyncKeyState(vk) & 0x8000) == 0) return false;
    }
    return true;
  }
}
"@
[Console]::Out.WriteLine('SNAPLEAF_KEYSTATE_READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq 'QUIT') { break }
  try {
    if ([SnapleafKeyState]::AllDown($line)) {
      [Console]::Out.WriteLine('1')
    } else {
      [Console]::Out.WriteLine('0')
    }
  } catch {
    [Console]::Out.WriteLine('0')
  }
  [Console]::Out.Flush()
}
`;

const VIRTUAL_KEYS: Record<string, number> = {
  ControlLeft: 0xa2,
  ControlRight: 0xa3,
  ShiftLeft: 0xa0,
  ShiftRight: 0xa1,
  AltLeft: 0xa4,
  AltRight: 0xa5,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  Insert: 0x2d,
  Delete: 0x2e,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Space: 0x20,
  Enter: 0x0d,
  Tab: 0x09,
  Backquote: 0xc0,
  Minus: 0xbd,
  Equal: 0xbb,
  BracketLeft: 0xdb,
  BracketRight: 0xdd,
  Backslash: 0xdc,
  Semicolon: 0xba,
  Quote: 0xde,
  Comma: 0xbc,
  Period: 0xbe,
  Slash: 0xbf
};

/** Maps stored DOM key codes to Win32 virtual-key numbers. */
export function resolveVirtualKeys(codes: readonly string[]): number[] | null {
  if (codes.length === 0) return null;
  const keys: number[] = [];
  for (const code of codes) {
    let vk = VIRTUAL_KEYS[code];
    if (vk === undefined) {
      const functionKey = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
      if (functionKey) {
        vk = 0x70 + Number(functionKey[1]) - 1;
      } else if (/^Key[A-Z]$/.test(code)) {
        vk = code.charCodeAt(3);
      } else if (/^Digit[0-9]$/.test(code)) {
        vk = 0x30 + Number(code.slice(5));
      }
    }
    if (vk === undefined) return null;
    if (!keys.includes(vk)) keys.push(vk);
  }
  return keys.length > 0 ? keys : null;
}

function encodedCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export class WindowsKeyStateProbe {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<boolean> | null = null;
  private ready = false;
  private stopping = false;
  private pending: {
    resolve: (value: boolean | null) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  isReady(): boolean {
    return this.ready && this.child !== null;
  }

  async start(): Promise<boolean> {
    if (this.isReady()) return true;
    if (this.starting) return this.starting;
    this.stopping = false;
    this.starting = this.spawnHelper().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private spawnHelper(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-EncodedCommand',
            encodedCommand(KEY_STATE_SCRIPT)
          ],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
        ) as ChildProcessWithoutNullStreams;
      } catch (error) {
        log.warn('Laser key-state helper could not start', { error: String(error) });
        resolve(false);
        return;
      }
      this.child = child;
      timer = setTimeout(() => {
        log.warn('Laser key-state helper timed out while starting');
        this.stop();
        done(false);
      }, 6000);

      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        let newline = stdout.indexOf('\n');
        while (newline >= 0) {
          const line = stdout.slice(0, newline).trim();
          stdout = stdout.slice(newline + 1);
          if (line === 'SNAPLEAF_KEYSTATE_READY') {
            this.ready = true;
            done(true);
          } else if (this.pending) {
            const pending = this.pending;
            this.pending = null;
            clearTimeout(pending.timer);
            pending.resolve(line === '1');
          }
          newline = stdout.indexOf('\n');
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text && !/^#< CLIXML|<Objs /.test(text)) {
          log.warn('Laser key-state helper', { message: text.slice(0, 500) });
        }
      });
      child.on('error', (error) => {
        log.warn('Laser key-state helper could not start', { error: String(error) });
        if (this.child === child) {
          this.child = null;
          this.ready = false;
        }
        done(false);
      });
      child.on('exit', (code) => {
        if (this.child === child) {
          this.child = null;
          this.ready = false;
        }
        if (this.pending) {
          const pending = this.pending;
          this.pending = null;
          clearTimeout(pending.timer);
          pending.resolve(null);
        }
        if (!settled) done(false);
        if (code && code !== 0 && !this.stopping) {
          log.warn('Laser key-state helper exited', { code });
        }
      });
    });
  }

  async check(codes: readonly number[]): Promise<boolean | null> {
    if (!this.child || !this.ready || this.pending || codes.length === 0) return null;
    return new Promise<boolean | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending?.timer === timer) this.pending = null;
        resolve(null);
      }, 1200);
      this.pending = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        timer
      };
      try {
        this.child?.stdin.write(`${codes.join(',')}\n`);
      } catch (error) {
        const pending = this.pending;
        this.pending = null;
        if (pending) clearTimeout(pending.timer);
        log.warn('Laser key-state check failed', { error: String(error) });
        resolve(null);
      }
    });
  }

  stop(): void {
    this.stopping = true;
    if (this.pending) {
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (!child) return;
    try {
      child.stdin.write('QUIT\n');
      child.stdin.end();
    } catch {
      // The helper may already have exited.
    }
    const timer = setTimeout(() => {
      try {
        if (!child.killed) child.kill();
      } catch {
        // Ignore shutdown races.
      }
    }, 500);
    timer.unref?.();
  }
}
