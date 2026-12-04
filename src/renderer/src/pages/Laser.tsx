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
  /** True while the mouse button is still held for this stroke. */
  active: boolean;
}

interface Config {
  color: string;
  width: number;
  fadeMs: number;
}

const DEFAULT_CONFIG: Config = { color: '#ff3b30', width: 4, fadeMs: 1500 };

/**
 * Transparent, click-through canvas that draws laser strokes. Each segment keeps
 * its own timestamp and fades to nothing over `fadeMs`. Nothing is painted
 * outside strokes, so the screen underneath looks unchanged.
 */
export function LaserPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const previousHtml = document.documentElement.style.background;
    const previousBody = document.body.style.background;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    return () => {
      document.documentElement.style.background = previousHtml;
      document.body.style.background = previousBody;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let config: Config = DEFAULT_CONFIG;
    let strokes: Stroke[] = [];
    let frame = 0;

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
      ctx.lineWidth = config.width;
      for (const stroke of strokes) {
        for (let index = 1; index < stroke.samples.length; index += 1) {
          const from = stroke.samples[index - 1];
          const to = stroke.samples[index];
          // The line stays solid and retracts from its tail: each sample expires
          // fadeMs after it was drawn, so the oldest part disappears first. Only
          // the last moments of a sample's life dim, so it does not pop out.
          const remaining = config.fadeMs - (now - to.t);
          const softEdge = Math.min(config.fadeMs * 0.25, 300);
          ctx.globalAlpha = Math.max(0, Math.min(1, remaining / softEdge));
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;

      if (strokes.length > 0) frame = window.requestAnimationFrame(paint);
    };

    const wake = () => {
      if (!frame) frame = window.requestAnimationFrame(paint);
    };

    let current: Stroke | null = null;

    const handle = (event: LaserEvent) => {
      switch (event.type) {
        case 'config':
          config = { color: event.color, width: event.width, fadeMs: Math.max(100, event.fadeMs) };
          break;
        case 'down':
          current = { samples: [{ x: event.x, y: event.y, t: performance.now() }], active: true };
          strokes.push(current);
          wake();
          break;
        case 'move':
          if (current) {
            const last = current.samples[current.samples.length - 1];
            if (last.x !== event.x || last.y !== event.y) {
              current.samples.push({ x: event.x, y: event.y, t: performance.now() });
              wake();
            }
          }
          break;
        case 'up':
          if (current) current.active = false;
          current = null;
          break;
        case 'clear':
          if (current) current.active = false;
          current = null;
          strokes = [];
          if (frame) window.cancelAnimationFrame(frame);
          frame = 0;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          break;
      }
    };

    const off = api.laser.onEvent(handle);
    return () => {
      off();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={canvasRef} className="laser-canvas" aria-hidden="true" />;
}
