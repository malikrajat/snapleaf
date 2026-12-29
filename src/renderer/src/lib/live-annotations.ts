import { cloneAnnotation } from './annotations';
import type {
  Annotation,
  NoteAnnotation,
  PathAnnotation,
  ShapeAnnotation,
  StepAnnotation,
  TextAnnotation
} from './annotations';

/** A raster-style eraser stroke kept on the live ink layer. */
export interface EraseMask {
  id: string;
  type: 'erase';
  points: Array<{ x: number; y: number }>;
  radius: number;
}

export type LiveAnnotation = Annotation | EraseMask;

export interface AnnotationBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function isEraseMask(annotation: LiveAnnotation): annotation is EraseMask {
  return annotation.type === 'erase';
}

export function cloneLiveAnnotations(annotations: LiveAnnotation[]): LiveAnnotation[] {
  return annotations.map((annotation) =>
    isEraseMask(annotation)
      ? { ...annotation, points: annotation.points.map((point) => ({ ...point })) }
      : cloneAnnotation(annotation)
  );
}

/**
 * Move drawings from one display geometry to another. Used after a resolution
 * or scale-factor change so a presentation survives without clearing the ink.
 */
export function scaleLiveAnnotations(
  annotations: LiveAnnotation[],
  from: AnnotationBounds,
  to: AnnotationBounds
): LiveAnnotation[] {
  const sx = from.width > 0 ? to.width / from.width : 1;
  const sy = from.height > 0 ? to.height / from.height : 1;
  const stroke = Math.max(0.25, Math.min(sx, sy));
  const point = (value: { x: number; y: number }) => ({
    x: to.x + (value.x - from.x) * sx,
    y: to.y + (value.y - from.y) * sy
  });
  const clone = cloneLiveAnnotations(annotations);
  for (const annotation of clone) {
    if (annotation.type === 'path' || annotation.type === 'erase') {
      for (const item of annotation.points) {
        const next = point(item);
        item.x = next.x;
        item.y = next.y;
      }
      if (annotation.type === 'path') annotation.width = Math.max(1, annotation.width * stroke);
      else annotation.radius = Math.max(2, annotation.radius * stroke);
      continue;
    }
    if (annotation.type === 'shape') {
      annotation.start = point(annotation.start);
      annotation.end = point(annotation.end);
      if (annotation.control) annotation.control = point(annotation.control);
      annotation.width = Math.max(1, annotation.width * stroke);
      continue;
    }
    if (annotation.type === 'step') {
      const next = point({ x: annotation.x, y: annotation.y });
      annotation.x = next.x;
      annotation.y = next.y;
      annotation.radius = Math.max(8, annotation.radius * stroke);
      continue;
    }
    if (annotation.type === 'note') {
      const next = point({ x: annotation.x, y: annotation.y });
      annotation.x = next.x;
      annotation.y = next.y;
      annotation.width = Math.max(60, annotation.width * sx);
      annotation.height = Math.max(40, annotation.height * sy);
      annotation.fontSize = Math.max(8, annotation.fontSize * stroke);
      if (annotation.tail) annotation.tail = point(annotation.tail);
      continue;
    }
    if (annotation.type === 'text') {
      const next = point({ x: annotation.x, y: annotation.y });
      annotation.x = next.x;
      annotation.y = next.y;
      annotation.fontSize = Math.max(8, annotation.fontSize * stroke);
      continue;
    }
    if (annotation.type === 'patch') {
      const next = point({ x: annotation.x, y: annotation.y });
      annotation.x = next.x;
      annotation.y = next.y;
      annotation.width = Math.max(1, annotation.width * sx);
      annotation.height = Math.max(1, annotation.height * sy);
      continue;
    }
    if (annotation.type === 'shade') {
      const next = point({ x: annotation.x, y: annotation.y });
      annotation.x = next.x;
      annotation.y = next.y;
      annotation.width = Math.max(1, annotation.width * sx);
      annotation.height = Math.max(1, annotation.height * sy);
    }
  }
  return clone;
}

/**
 * Cheap approximation used to cap undo history without serialising every
 * snapshot. A single long freehand stroke is dominated by its point list.
 */
export function estimateAnnotationBytes(annotations: LiveAnnotation[]): number {
  let bytes = 256;
  for (const annotation of annotations) {
    if (annotation.type === 'path' || annotation.type === 'erase') {
      bytes += 96 + annotation.points.length * 16;
    } else if (annotation.type === 'shape') {
      bytes += 160;
    } else if (annotation.type === 'step') {
      bytes += 96;
    } else if (annotation.type === 'note') {
      bytes += 224 + annotation.text.length * 2;
    } else if (annotation.type === 'text') {
      bytes += 160 + annotation.text.length * 2;
    } else if (annotation.type === 'patch') {
      bytes += 192 + annotation.dataUrl.length;
    } else if (annotation.type === 'shade') {
      bytes += 96;
    }
  }
  return bytes;
}

function padded(bounds: AnnotationBounds, padding: number): AnnotationBounds {
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: Math.max(1, bounds.width + padding * 2),
    height: Math.max(1, bounds.height + padding * 2)
  };
}

function pointsBounds(points: Array<{ x: number; y: number }>): AnnotationBounds {
  if (points.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y) };
}

export function annotationBounds(
  annotation: LiveAnnotation,
  measure?: CanvasRenderingContext2D
): AnnotationBounds {
  if (annotation.type === 'path') {
    return padded(pointsBounds(annotation.points), annotation.tool === 'marker' ? annotation.width * 1.6 : annotation.width);
  }
  if (annotation.type === 'shape') {
    const points = [annotation.start, annotation.end, ...(annotation.control ? [annotation.control] : [])];
    return padded(pointsBounds(points), annotation.width);
  }
  if (annotation.type === 'step') {
    return {
      x: annotation.x - annotation.radius,
      y: annotation.y - annotation.radius,
      width: annotation.radius * 2,
      height: annotation.radius * 2
    };
  }
  if (annotation.type === 'note') {
    return { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
  }
  if (annotation.type === 'text') {
    const lines = annotation.text.split('\n');
    let width = Math.max(1, ...lines.map((line) => line.length)) * annotation.fontSize * 0.62;
    if (measure) {
      measure.save();
      measure.font = `${annotation.bold ? '700' : '400'} ${annotation.fontSize}px ${annotation.fontFamily}`;
      width = Math.max(1, ...lines.map((line) => measure.measureText(line).width));
      measure.restore();
    }
    return {
      x: annotation.x,
      y: annotation.y,
      width,
      height: Math.max(annotation.fontSize, lines.length * annotation.fontSize * 1.2)
    };
  }
  if (annotation.type === 'patch') {
    return { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
  }
  if (annotation.type === 'shade') {
    return { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
  }
  if (isEraseMask(annotation)) {
    return padded(pointsBounds(annotation.points), annotation.radius);
  }
  return { x: 0, y: 0, width: 1, height: 1 };
}

function mapPoint(
  point: { x: number; y: number },
  from: AnnotationBounds,
  to: AnnotationBounds
): { x: number; y: number } {
  const nx = from.width > 0 ? (point.x - from.x) / from.width : 0;
  const ny = from.height > 0 ? (point.y - from.y) / from.height : 0;
  return { x: to.x + nx * to.width, y: to.y + ny * to.height };
}

export function moveAnnotation(annotation: LiveAnnotation, dx: number, dy: number): void {
  if (annotation.type === 'path' || annotation.type === 'erase') {
    for (const point of annotation.points) {
      point.x += dx;
      point.y += dy;
    }
    return;
  }
  if (annotation.type === 'shape') {
    annotation.start.x += dx;
    annotation.start.y += dy;
    annotation.end.x += dx;
    annotation.end.y += dy;
    if (annotation.control) {
      annotation.control.x += dx;
      annotation.control.y += dy;
    }
    return;
  }
  if (annotation.type === 'patch' || annotation.type === 'shade') {
    annotation.x += dx;
    annotation.y += dy;
    return;
  }
  if (annotation.type === 'note' && annotation.tail) {
    annotation.tail.x += dx;
    annotation.tail.y += dy;
  }
  annotation.x += dx;
  annotation.y += dy;
}

export function resizeAnnotation(
  annotation: LiveAnnotation,
  from: AnnotationBounds,
  to: AnnotationBounds
): void {
  if (annotation.type === 'path' || annotation.type === 'erase') {
    for (const point of annotation.points) {
      const next = mapPoint(point, from, to);
      point.x = next.x;
      point.y = next.y;
    }
    if (annotation.type === 'erase') {
      const scale = Math.min(
        from.width > 0 ? to.width / from.width : 1,
        from.height > 0 ? to.height / from.height : 1
      );
      annotation.radius = Math.max(2, annotation.radius * scale);
    }
    return;
  }
  if (annotation.type === 'shape') {
    annotation.start = mapPoint(annotation.start, from, to);
    annotation.end = mapPoint(annotation.end, from, to);
    if (annotation.control) annotation.control = mapPoint(annotation.control, from, to);
    return;
  }
  if (annotation.type === 'step') {
    const center = mapPoint({ x: annotation.x, y: annotation.y }, from, to);
    annotation.x = center.x;
    annotation.y = center.y;
    annotation.radius = Math.max(8, Math.min(to.width, to.height) / 2);
    return;
  }
  if (annotation.type === 'note' || annotation.type === 'text' || annotation.type === 'patch' || annotation.type === 'shade') {
    const origin = mapPoint(
      { x: annotation.x, y: annotation.y },
      from,
      to
    );
    const scaleY = from.height > 0 ? to.height / from.height : 1;
    if (annotation.type === 'note') {
      annotation.x = origin.x;
      annotation.y = origin.y;
      annotation.width = Math.max(80, (annotation.width / Math.max(1, from.width)) * to.width);
      annotation.height = Math.max(60, (annotation.height / Math.max(1, from.height)) * to.height);
    } else if (annotation.type === 'text') {
      annotation.x = origin.x;
      annotation.y = origin.y;
      annotation.fontSize = Math.max(10, Math.min(160, annotation.fontSize * scaleY));
    } else {
      annotation.x = origin.x;
      annotation.y = origin.y;
      annotation.width = Math.max(1, (annotation.width / Math.max(1, from.width)) * to.width);
      annotation.height = Math.max(1, (annotation.height / Math.max(1, from.height)) * to.height);
    }
  }
}

export function annotationAtPoint(
  annotations: LiveAnnotation[],
  point: { x: number; y: number },
  measure?: CanvasRenderingContext2D
): LiveAnnotation | null {
  for (let index = annotations.length - 1; index >= 0; index -= 1) {
    const annotation = annotations[index];
    if (isEraseMask(annotation)) continue;
    const bounds = annotationBounds(annotation, measure);
    if (
      point.x >= bounds.x - 4 &&
      point.x <= bounds.x + bounds.width + 4 &&
      point.y >= bounds.y - 4 &&
      point.y <= bounds.y + bounds.height + 4
    ) {
      return annotation;
    }
  }
  return null;
}

export function isNoteAnnotation(annotation: LiveAnnotation | null): annotation is NoteAnnotation {
  return annotation?.type === 'note';
}

export function isTextAnnotation(annotation: LiveAnnotation | null): annotation is TextAnnotation {
  return annotation?.type === 'text';
}

export function isPathAnnotation(annotation: LiveAnnotation | null): annotation is PathAnnotation {
  return annotation?.type === 'path';
}

export function isShapeAnnotation(annotation: LiveAnnotation | null): annotation is ShapeAnnotation {
  return annotation?.type === 'shape';
}

export function isStepAnnotation(annotation: LiveAnnotation | null): annotation is StepAnnotation {
  return annotation?.type === 'step';
}
