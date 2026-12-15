import { useEffect, useRef } from 'react';
import type { LaserEvent } from '@shared/types';
import { api } from '../lib/api';

interface Sample {
  x: number;
  y: number;
  t: number;
}

interface Stroke {
  samples: Sample[];
  /** True while this stroke is still being extended. */
  active: boolean;
}

interface Config {
  color: string;
  width: number;
  fadeMs: number;
}

const DEFAULT_CONFIG: Config = { color: '#ff3b30', width: 4, fadeMs: 1500 };

/**
 * Transparent laser canvas. The native window stays click-through, and stroke
 * points come from the global input hook in the main process, so the overlay
 * never blocks desktop input. This layer only owns the transparent rendering
 * surface; the window is shown while the chord is held and hidden on release.
 */
export function LaserPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previous = {
      html: html.style.background,
      body: body.style.background,
      select: body.style.userSelect,
      cursor: body.style.cursor
    };
    html.style.background = 'transparent';
    body.style.background = 'transparent';
    // Even though the canvas has nothing selectable, suppress selection and
    // dragging defaults so the overlay behaves like a pure drawing surface.
    body.style.userSelect = 'none';
    body.style.cursor = 'crosshair';
    return () => {
      html.style.background = previous.html;
      body.style.background = previous.body;
      body.style.userSelect = previous.select;
      body.style.cursor = previous.cursor;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let config: Config = DEFAULT_CONFIG;
    let strokes: Stroke[] = [];
    let current: Stroke | null = null;
    let frame = 0;

    const clearSurface = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const paint = (now: number) => {
      frame = 0;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cutoff = now - config.fadeMs;
      for (const stroke of strokes) {
        // Samples are chronological, so expired ones sit at the front.
        let expired = 0;
        while (expired < stroke.samples.length && stroke.samples[expired].t < cutoff) expired += 1;
        if (expired) stroke.samples.splice(0, expired);
      }
      strokes = strokes.filter((stroke) => stroke.active || stroke.samples.length > 1);

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = config.color;
      ctx.fillStyle = config.color;
      ctx.lineWidth = config.width;
      const softEdge = Math.min(config.fadeMs * 0.25, 300);
      for (const stroke of strokes) {
        if (!stroke.samples.length) continue;
        for (let index = 1; index < stroke.samples.length; index += 1) {
          const from = stroke.samples[index - 1];
          const to = stroke.samples[index];
          // The line stays solid and retracts from its tail: each sample expires
          // fadeMs after it was drawn, so the oldest part disappears first. Only
          // the last moments of a sample's life dim, so it does not pop out.
          const remaining = config.fadeMs - (now - to.t);
          ctx.globalAlpha = Math.max(0, Math.min(1, remaining / softEdge));
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
        }
        // Draw a dot for a single sample (initial press or stationary pointer)
        // so the laser is visible even before the first movement segment.
        if (stroke.samples.length === 1) {
          const sample = stroke.samples[0];
          const remaining = config.fadeMs - (now - sample.t);
          ctx.globalAlpha = Math.max(0, Math.min(1, remaining / softEdge));
          ctx.beginPath();
          ctx.arc(sample.x, sample.y, Math.max(1.5, config.width / 2), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      // Keep repainting only while there is a visible line. A stroke with no
      // samples paints nothing, so a stationary cursor does not keep the
      // animation loop alive; the next stroke event wakes it again.
      if (strokes.some((stroke) => stroke.samples.length > 1)) {
        frame = window.requestAnimationFrame(paint);
      }
    };

    const wake = () => {
      // Paint synchronously on every event as well as scheduling the fade
      // animation. BackgroundThrottlingPolicy::Disabled keeps the page awake,
      // but a native show bypasses tao's visibility cache and rAF can be
      // delayed; synchronous painting guarantees a visible laser immediately.
      if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      paint(performance.now());
    };

    const stopStroke = () => {
      if (current) current.active = false;
      current = null;
      wake();
    };

    // Claim every default mouse behavior while the overlay owns the pointer.
    // Stroke coordinates arrive from the global mouse hook in the main process,
    // so drawing never depends on this window receiving pointer events.
    const swallow = (event: Event) => event.preventDefault();
    const onWheel = (event: WheelEvent) => event.preventDefault();
    const onResize = () => wake();

    const handle = (event: LaserEvent) => {
      switch (event.type) {
        case 'config':
          config = { color: event.color, width: event.width, fadeMs: Math.max(100, event.fadeMs) };
          wake();
          break;
        case 'down':
          if (current) current.active = false;
          current = {
            samples: [{ x: event.x, y: event.y, t: performance.now() }],
            active: true
          };
          strokes.push(current);
          wake();
          break;
        case 'move':
          if (current) {
            const last = current.samples[current.samples.length - 1];
            if (!last || last.x !== event.x || last.y !== event.y) {
              current.samples.push({ x: event.x, y: event.y, t: performance.now() });
              wake();
            }
          }
          break;
        case 'up':
          stopStroke();
          break;
        case 'clear':
          stopStroke();
          strokes = [];
          if (frame) window.cancelAnimationFrame(frame);
          frame = 0;
          clearSurface();
          break;
      }
    };

    window.addEventListener('mousedown', swallow, true);
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('dragstart', swallow, true);
    window.addEventListener('selectstart', swallow, true);
    window.addEventListener('auxclick', swallow, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('resize', onResize);
    const off = api.laser.onEvent(handle);

    return () => {
      off();
      window.removeEventListener('mousedown', swallow, true);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('dragstart', swallow, true);
      window.removeEventListener('selectstart', swallow, true);
      window.removeEventListener('auxclick', swallow, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('resize', onResize);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={canvasRef} className="laser-canvas" aria-hidden="true" />;
}
