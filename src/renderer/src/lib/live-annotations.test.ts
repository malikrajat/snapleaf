import { describe, expect, it } from 'vitest';
import type { NoteAnnotation, PathAnnotation, ShapeAnnotation } from './annotations';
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

  it('estimates history size from points and text', () => {
    expect(estimateAnnotationBytes([path])).toBeGreaterThan(256);
    expect(estimateAnnotationBytes([note])).toBeGreaterThan(estimateAnnotationBytes([mask]));
  });
});
