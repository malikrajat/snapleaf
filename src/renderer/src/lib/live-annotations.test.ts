import { describe, expect, it } from 'vitest';
import type { NoteAnnotation, PathAnnotation, ShadeAnnotation, ShapeAnnotation } from './annotations';
import {
  annotationAtPoint,
  annotationBounds,
  cloneLiveAnnotations,
  estimateAnnotationBytes,
  moveAnnotation,
  resizeAnnotation,
  scaleLiveAnnotations,
  type EraseMask
} from './live-annotations';

const path: PathAnnotation = {
  id: 'p1',
  type: 'path',
  tool: 'pen',
  points: [
    { x: 10, y: 20 },
    { x: 110, y: 70 }
  ],
  color: '#ff3b30',
  width: 4
};

const shape: ShapeAnnotation = {
  id: 's1',
  type: 'shape',
  shape: 'curvedArrow',
  start: { x: 10, y: 10 },
  end: { x: 110, y: 10 },
  control: { x: 60, y: 60 },
  color: '#ff3b30',
  width: 4
};

const note: NoteAnnotation = {
  id: 'n1',
  type: 'note',
  x: 20,
  y: 30,
  width: 200,
  height: 120,
  text: 'Note',
  color: '#ffe680',
  textColor: '#111111',
  fontSize: 18,
  fontFamily: 'system-ui'
};

const mask: EraseMask = {
  id: 'e1',
  type: 'erase',
  points: [{ x: 10, y: 10 }],
  radius: 8
};

const shade: ShadeAnnotation = {
  id: 'sh1',
  type: 'shade',
  mode: 'spotlight',
  x: 20,
  y: 30,
  width: 100,
  height: 50,
  opacity: 0.55
};

describe('live annotation helpers', () => {
  it('computes bounds for paths, curved shapes and notes', () => {
    expect(annotationBounds(path)).toMatchObject({ x: 6, y: 16, width: 108, height: 58 });
    expect(annotationBounds(shape)).toMatchObject({ x: 6, y: 6, width: 108, height: 58 });
    expect(annotationBounds(note)).toEqual({ x: 20, y: 30, width: 200, height: 120 });
    expect(annotationBounds(mask)).toMatchObject({ x: 2, y: 2, width: 17, height: 17 });
  });

  it('moves and resizes a path and a note', () => {
    const moved = structuredClone(path);
    moveAnnotation(moved, 15, -5);
    expect(moved.points[0]).toEqual({ x: 25, y: 15 });

    const resized = structuredClone(path);
    resizeAnnotation(
      resized,
      { x: 10, y: 20, width: 100, height: 50 },
      { x: 0, y: 0, width: 200, height: 100 }
    );
    expect(resized.points[0]).toEqual({ x: 0, y: 0 });
    expect(resized.points[1]).toEqual({ x: 200, y: 100 });

    const movedNote = structuredClone(note);
    moveAnnotation(movedNote, 5, 6);
    expect({ x: movedNote.x, y: movedNote.y }).toEqual({ x: 25, y: 36 });
    resizeAnnotation(
      movedNote,
      { x: 25, y: 36, width: 200, height: 120 },
      { x: 25, y: 36, width: 400, height: 240 }
    );
    expect(movedNote.width).toBe(400);
    expect(movedNote.height).toBe(240);
  });

  it('finds the topmost non-erase annotation', () => {
    const found = annotationAtPoint([path, note, mask], { x: 40, y: 50 });
    expect(found?.id).toBe('n1');
    expect(annotationAtPoint([path], { x: 500, y: 500 })).toBeNull();
  });

  it('clones erase masks and annotations independently', () => {
    const clone = cloneLiveAnnotations([path, mask]);
    expect(clone).toHaveLength(2);
    expect(clone[0]).not.toBe(path);
    const clonedPath = clone[0] as PathAnnotation;
    clonedPath.points[0].x = 999;
    expect(path.points[0].x).toBe(10);
  });

  it('rescales drawings after a display-size change', () => {
    const scaled = scaleLiveAnnotations(
      [path, note, mask],
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 0, y: 0, width: 200, height: 50 }
    );
    const scaledPath = scaled[0] as PathAnnotation;
    expect(scaledPath.points[0]).toEqual({ x: 20, y: 10 });
    expect(scaledPath.points[1]).toEqual({ x: 220, y: 35 });
    expect(scaledPath.width).toBe(2);
    const scaledNote = scaled[1] as NoteAnnotation;
    expect(scaledNote.width).toBe(400);
    expect(scaledNote.height).toBe(60);
    expect(path.points[0]).toEqual({ x: 10, y: 20 });
  });

  it('relocates and rescales drawings across mixed-DPI display moves', () => {
    const moved = scaleLiveAnnotations(
      [path, note],
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 2048, height: 1152 }
    );
    const movedPath = moved[0] as PathAnnotation;
    expect(movedPath.points[0]).toEqual({ x: 1920 + 10 * (2048 / 1920), y: 20 * (1152 / 1080) });
    expect(movedPath.points[1]).toEqual({ x: 1920 + 110 * (2048 / 1920), y: 70 * (1152 / 1080) });
    expect(movedPath.width).toBeCloseTo(4 * Math.min(2048 / 1920, 1152 / 1080), 5);
    const movedNote = moved[1] as NoteAnnotation;
    expect(movedNote.x).toBeCloseTo(1920 + 20 * (2048 / 1920), 5);
    expect(movedNote.width).toBeCloseTo(200 * (2048 / 1920), 5);
    expect(movedNote.height).toBeCloseTo(120 * (1152 / 1080), 5);
  });

  it('estimates history size from points and text', () => {
    expect(estimateAnnotationBytes([path])).toBeGreaterThan(256);
    expect(estimateAnnotationBytes([note])).toBeGreaterThan(estimateAnnotationBytes([mask]));
  });

  it('moves, resizes and rescales dim and spotlight rectangles', () => {
    expect(annotationBounds(shade)).toEqual({ x: 20, y: 30, width: 100, height: 50 });
    const moved = structuredClone(shade);
    moveAnnotation(moved, 10, -5);
    expect({ x: moved.x, y: moved.y }).toEqual({ x: 30, y: 25 });
    resizeAnnotation(moved, { x: 30, y: 25, width: 100, height: 50 }, { x: 0, y: 0, width: 200, height: 100 });
    expect({ x: moved.x, y: moved.y, width: moved.width, height: moved.height }).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100
    });
    const scaled = scaleLiveAnnotations(
      [shade],
      { x: 0, y: 0, width: 100, height: 100 },
      { x: 100, y: 50, width: 200, height: 50 }
    )[0] as ShadeAnnotation;
    expect(scaled).toMatchObject({ x: 140, y: 65, width: 200, height: 25 });
  });
});
