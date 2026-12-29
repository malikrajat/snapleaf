import {
  uIOhook,
  type UiohookKeyboardEvent,
  type UiohookMouseEvent
} from 'uiohook-napi';

type KeyHandler = (event: UiohookKeyboardEvent, down: boolean) => void;
type MouseHandler = (event: UiohookMouseEvent, kind: 'move' | 'down' | 'up') => void;

const keyHandlers = new Set<KeyHandler>();
const mouseHandlers = new Set<MouseHandler>();
let bound = false;
let refs = 0;
let running = false;

function bind(): void {
  if (bound) return;
  bound = true;
  uIOhook.on('keydown', (event) => {
    for (const handler of keyHandlers) handler(event, true);
  });
  uIOhook.on('keyup', (event) => {
    for (const handler of keyHandlers) handler(event, false);
  });
  uIOhook.on('mousemove', (event) => {
    for (const handler of mouseHandlers) handler(event, 'move');
  });
  uIOhook.on('mousedown', (event) => {
    for (const handler of mouseHandlers) handler(event, 'down');
  });
  uIOhook.on('mouseup', (event) => {
    for (const handler of mouseHandlers) handler(event, 'up');
  });
}

export function onGlobalKey(handler: KeyHandler): () => void {
  bind();
  keyHandlers.add(handler);
  return () => {
    keyHandlers.delete(handler);
  };
}

export function onGlobalMouse(handler: MouseHandler): () => void {
  bind();
  mouseHandlers.add(handler);
  return () => {
    mouseHandlers.delete(handler);
  };
}

/**
 * Reference-counted uIOhook lifecycle shared by the laser pointer and the
 * recording cursor/click overlay. The native hook stops only when no feature
 * needs it anymore.
 */
export function acquireGlobalInput(): { ok: boolean; release: () => void } {
  bind();
  if (!running) {
    try {
      uIOhook.start();
      running = true;
    } catch {
      return { ok: false, release: () => undefined };
    }
  }
  refs += 1;
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      refs = Math.max(0, refs - 1);
      if (refs === 0 && running) {
        try {
          uIOhook.stop();
        } catch {
          // Best effort during teardown.
        }
        running = false;
      }
    }
  };
}
