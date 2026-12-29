import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Circle,
  ClipboardPaste,
  Copy,
  Crop,
  Eraser,
  Focus,
  Highlighter,
  LayoutGrid,
  ListOrdered,
  Maximize,
  Minus,
  MousePointer2,
  PenLine,
  Printer,
  Redo2,
  Save,
  Square,
  SunDim,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import type { CaptureRecord } from '@shared/types';
import type {
  EditorPreset,
  EditorRedactionMode,
  Settings,
  ToolId
} from '@shared/settings';
import { COLOR_SWATCHES, FONT_STACKS } from '@shared/settings';
import { clamp, normalizeRect, type Point, type Rect } from '@shared/geometry';
import { api, errorMessage } from '../lib/api';
import { useSettings } from '../lib/hooks';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';
import { Spinner } from '../components/Spinner';
import {
  annotationHit,
  cloneAnnotation,
  drawAnnotation,
  nextStepNumber,
  uid,
  type Annotation,
  type PatchAnnotation,
  type TextAnnotation
} from '../lib/annotations';
import {
  annotationAtPoint,
  annotationBounds,
  moveAnnotation,
  resizeAnnotation
} from '../lib/live-annotations';

const TOOLS: Array<{ id: ToolId; label: string; icon: typeof PenLine; shortcut: string; hint: string }> = [
  { id: 'select', label: 'Select', icon: MousePointer2, shortcut: 'V', hint: 'Select, move or resize markup' },
  { id: 'pen', label: 'Pen', icon: PenLine, shortcut: 'P', hint: 'Draw freehand' },
  { id: 'line', label: 'Line', icon: Minus, shortcut: 'L', hint: 'Draw a straight line' },
  { id: 'arrow', label: 'Arrow', icon: ArrowUpRight, shortcut: 'A', hint: 'Point at something' },
  { id: 'rect', label: 'Box', icon: Square, shortcut: 'R', hint: 'Outline or fill a rectangle' },
  { id: 'ellipse', label: 'Circle', icon: Circle, shortcut: 'O', hint: 'Outline or fill an ellipse' },
  { id: 'marker', label: 'Marker', icon: Highlighter, shortcut: 'M', hint: 'Highlight with translucent ink' },
  { id: 'text', label: 'Text', icon: Type, shortcut: 'T', hint: 'Click to add a note' },
  { id: 'step', label: 'Step', icon: ListOrdered, shortcut: 'S', hint: 'Click to add a numbered step' },
  { id: 'blur', label: 'Pixelate', icon: LayoutGrid, shortcut: 'B', hint: 'Pixelate or blur sensitive details' },
  { id: 'dim', label: 'Dim', icon: SunDim, shortcut: 'D', hint: 'Darken a rectangle' },
  { id: 'spotlight', label: 'Spotlight', icon: Focus, shortcut: 'W', hint: 'Darken everything around a rectangle' },
  { id: 'eraser', label: 'Eraser', icon: Eraser, shortcut: 'E', hint: 'Erase individual markup' },
  { id: 'crop', label: 'Crop', icon: Crop, shortcut: 'C', hint: 'Trim the screenshot' }
];

type CropShape = 'rect' | 'ellipse' | 'lasso';
type SelectHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface CropSelection {
  shape: CropShape;
  rect: Rect;
  points: Point[];
}

interface EditorSnapshot {
  image: HTMLImageElement;
  annotations: Annotation[];
}

interface SelectDrag {
  kind: 'move' | 'resize';
  id: string;
  handle?: SelectHandle;
  start: Point;
  original: Annotation;
  originalBounds: Rect;
  originalAnnotations: Annotation[];
  image: HTMLImageElement;
  moved: boolean;
}

function textPlaceholder(settings: Settings | null): string {
  return settings?.editor.defaultTool === 'text' ? 'Click the image to type' : 'Pick a tool and draw on the screenshot';
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image could not be decoded'));
    image.src = dataUrl;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the dropped image'));
    reader.readAsDataURL(file);
  });
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(
    element &&
      (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable)
  );
}

function selectionHandlePoints(bounds: Rect): Array<{ id: SelectHandle; x: number; y: number }> {
  const left = bounds.x;
  const right = bounds.x + bounds.width;
  const top = bounds.y;
  const bottom = bounds.y + bounds.height;
  const midX = left + bounds.width / 2;
  const midY = top + bounds.height / 2;
  return [
    { id: 'nw', x: left, y: top },
    { id: 'n', x: midX, y: top },
    { id: 'ne', x: right, y: top },
    { id: 'e', x: right, y: midY },
    { id: 'se', x: right, y: bottom },
    { id: 's', x: midX, y: bottom },
    { id: 'sw', x: left, y: bottom },
    { id: 'w', x: left, y: midY }
  ];
}

function selectionHandleAt(point: Point, bounds: Rect, radius: number): SelectHandle | null {
  let found: SelectHandle | null = null;
  let best = radius;
  for (const handle of selectionHandlePoints(bounds)) {
    const distance = Math.hypot(point.x - handle.x, point.y - handle.y);
    if (distance <= best) {
      best = distance;
      found = handle.id;
    }
  }
  return found;
}

function resizeSelectionBounds(bounds: Rect, handle: SelectHandle, point: Point): Rect {
  let left = bounds.x;
  let top = bounds.y;
  let right = bounds.x + bounds.width;
  let bottom = bounds.y + bounds.height;
  if (handle.includes('w')) left = Math.min(point.x, right - 4);
  if (handle.includes('e')) right = Math.max(point.x, left + 4);
  if (handle.includes('n')) top = Math.min(point.y, bottom - 4);
  if (handle.includes('s')) bottom = Math.max(point.y, top + 4);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function traceCropShape(ctx: CanvasRenderingContext2D, selection: CropSelection): void {
  ctx.beginPath();
  const { rect, shape, points } = selection;
  if (shape === 'ellipse') {
    ctx.ellipse(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
      Math.max(0.5, rect.width / 2),
      Math.max(0.5, rect.height / 2),
      0,
      0,
      Math.PI * 2
    );
    return;
  }
  if (shape === 'lasso') {
    if (!points.length) return;
    ctx.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath();
    return;
  }
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
}

function cropBoundsFromPoints(points: Point[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(0, Math.max(...xs) - x), height: Math.max(0, Math.max(...ys) - y) };
}

export function EditorPage({ captureId }: { captureId: string }) {
  const { settings, update: updateSettings } = useSettings();
  const [record, setRecord] = useState<CaptureRecord | null>(null);
  const [baseImage, setBaseImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [past, setPast] = useState<EditorSnapshot[]>([]);
  const [future, setFuture] = useState<EditorSnapshot[]>([]);
  const [tool, setTool] = useState<ToolId>('pen');
  const [color, setColor] = useState('#ff3b30');
  const [stroke, setStroke] = useState(4);
  const [fontSize, setFontSize] = useState(24);
  const [fontFamily, setFontFamily] = useState('system-ui, sans-serif');
  const [shapeFill, setShapeFill] = useState(false);
  const [shapeRounded, setShapeRounded] = useState(false);
  const [shapeDashed, setShapeDashed] = useState(false);
  const [redactMode, setRedactMode] = useState<EditorRedactionMode>('pixelate');
  const [redactStrength, setRedactStrength] = useState(8);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [cropShape, setCropShape] = useState<CropShape>('rect');
  const [cropSel, setCropSel] = useState<CropSelection | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [textEditor, setTextEditor] = useState<{ x: number; y: number; value: string } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [busy, setBusy] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [pointer, setPointer] = useState<Point | null>(null);
  const [dropping, setDropping] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const dragStart = useRef<Point | null>(null);
  const erasing = useRef(false);
  const eraseSnapshot = useRef<Annotation[] | null>(null);
  const selectDrag = useRef<SelectDrag | null>(null);
  const originalBase = useRef<HTMLImageElement | null>(null);
  const dragDepth = useRef(0);
  const lastPasteAt = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textFocused = useRef(false);

  useEffect(() => {
    let alive = true;
    api.editor
      .getCapture(captureId)
      .then((value) => {
        if (!alive) return;
        if (!value) {
          setError('This screenshot is no longer available.');
          return;
        }
        setRecord(value);
        const img = new Image();
        img.onload = () => {
          if (!alive) return;
          originalBase.current = img;
          setBaseImage(img);
        };
        img.onerror = () => {
          if (alive) setError('The image could not be loaded.');
        };
        api.editor
          .getImage(value.id)
          .then((dataUrl) => {
            if (alive) img.src = dataUrl;
          })
          .catch((reason) => {
            if (alive) setError(errorMessage(reason));
          });
      })
      .catch((reason) => {
        if (alive) setError(errorMessage(reason));
      });
    return () => {
      alive = false;
    };
  }, [captureId]);

  useEffect(() => {
    if (!settings) return;
    setColor(settings.editor.defaultColor);
    setStroke(settings.editor.defaultWidth);
    setTool(settings.editor.defaultTool);
    setFontFamily(settings.editor.fontFamily);
  }, [
    settings?.editor.defaultColor,
    settings?.editor.defaultTool,
    settings?.editor.defaultWidth,
    settings?.editor.fontFamily
  ]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => {
      setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    });
    observer.observe(stage);
    setStageSize({ width: stage.clientWidth, height: stage.clientHeight });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!baseImage || !stageSize.width || !stageSize.height) return;
    const fit = Math.min((stageSize.width - 88) / baseImage.naturalWidth, (stageSize.height - 88) / baseImage.naturalHeight, 4);
    if (zoomMode === 'fit') setZoom(clamp(fit, 0.05, 4));
  }, [baseImage, stageSize, zoomMode]);

  useEffect(() => {
    if (textEditor && !textFocused.current) {
      textFocused.current = true;
      textareaRef.current?.focus();
      textareaRef.current?.select();
    } else if (!textEditor) {
      textFocused.current = false;
    }
  }, [textEditor]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !baseImage) return;
    const width = baseImage.naturalWidth;
    const height = baseImage.naturalHeight;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(baseImage, 0, 0);
    for (const annotation of annotations) drawAnnotation(ctx, annotation);
    if (draft) drawAnnotation(ctx, draft);

    if (selectedId && !cropSel) {
      const selected = annotations.find((annotation) => annotation.id === selectedId);
      if (selected) {
        const bounds = annotationBounds(selected, ctx);
        const pad = 1 / Math.max(zoom, 0.1);
        const handleSize = 8 / Math.max(zoom, 0.1);
        ctx.save();
        ctx.strokeStyle = '#1e90ff';
        ctx.lineWidth = 1.5 / Math.max(zoom, 0.1);
        ctx.setLineDash([5 / Math.max(zoom, 0.1), 4 / Math.max(zoom, 0.1)]);
        ctx.strokeRect(bounds.x - pad, bounds.y - pad, bounds.width + pad * 2, bounds.height + pad * 2);
        ctx.setLineDash([]);
        for (const handle of selectionHandlePoints(bounds)) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
          ctx.strokeRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
        }
        ctx.restore();
      }
    }

    if (cropSel) {
      const hasShape =
        cropSel.shape !== 'lasso' || cropSel.points.length >= 3;
      if (cropSel.rect.width > 0 && cropSel.rect.height > 0) {
        ctx.save();
        ctx.fillStyle = 'rgba(3, 7, 12, 0.62)';
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        if (cropSel.shape === 'rect') {
          ctx.rect(cropSel.rect.x, cropSel.rect.y, cropSel.rect.width, cropSel.rect.height);
        } else if (cropSel.shape === 'ellipse') {
          ctx.ellipse(
            cropSel.rect.x + cropSel.rect.width / 2,
            cropSel.rect.y + cropSel.rect.height / 2,
            Math.max(0.5, cropSel.rect.width / 2),
            Math.max(0.5, cropSel.rect.height / 2),
            0,
            0,
            Math.PI * 2
          );
        } else if (cropSel.points.length) {
          ctx.moveTo(cropSel.points[0].x, cropSel.points[0].y);
          for (const point of cropSel.points.slice(1)) ctx.lineTo(point.x, point.y);
          ctx.closePath();
        }
        ctx.fill('evenodd');
        if (hasShape) {
          traceCropShape(ctx, cropSel);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(1, 2 / Math.max(zoom, 0.1));
          ctx.setLineDash([8 / zoom, 6 / zoom]);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }, [annotations, baseImage, cropSel, draft, selectedId, zoom]);

  useEffect(() => {
    draw();
  }, [draw]);

  const composite = useCallback(
    (annotationsToDraw: Annotation[] = annotations): HTMLCanvasElement => {
      if (!baseImage) throw new Error('Image is not loaded');
      const canvas = document.createElement('canvas');
      canvas.width = baseImage.naturalWidth;
      canvas.height = baseImage.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is unavailable');
      ctx.drawImage(baseImage, 0, 0);
      for (const annotation of annotationsToDraw) drawAnnotation(ctx, annotation);
      return canvas;
    },
    [annotations, baseImage]
  );

  const pendingText = (): TextAnnotation | null => {
    if (!textEditor || !textEditor.value.trim()) return null;
    return {
      id: uid(),
      type: 'text',
      x: textEditor.x,
      y: textEditor.y,
      text: textEditor.value,
      color,
      fontSize,
      fontFamily
    };
  };

  const commit = useCallback(
    (annotation: Annotation) => {
      if (!baseImage) return;
      setPast((value) => [...value, { image: baseImage, annotations }].slice(-40));
      setFuture([]);
      setAnnotations((value) => [...value, annotation]);
      setDraft(null);
    },
    [annotations, baseImage]
  );

  const pointFromClient = (clientX: number, clientY: number): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas || !baseImage) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clamp(((clientX - rect.left) / rect.width) * baseImage.naturalWidth, 0, baseImage.naturalWidth),
      y: clamp(((clientY - rect.top) / rect.height) * baseImage.naturalHeight, 0, baseImage.naturalHeight)
    };
  };

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>): Point | null =>
    pointFromClient(event.clientX, event.clientY);

  const onCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool !== 'text') return;
    const point = pointFromClient(event.clientX, event.clientY);
    if (!point) return;
    // Wait for the click to finish before mounting the textarea; otherwise the
    // pointer-up would immediately blur the freshly focused text box.
    window.setTimeout(() => setTextEditor({ x: point.x, y: point.y, value: '' }), 0);
  };

  const eraseAt = (point: Point) => {
    if (!baseImage) return;
    const hits = annotations.filter((annotation) => annotationHit(point, annotation, 12));
    if (!hits.length) return;
    if (!eraseSnapshot.current) {
      eraseSnapshot.current = annotations;
      setPast((value) => [...value, { image: baseImage, annotations }].slice(-40));
      setFuture([]);
    }
    const ids = new Set(hits.map((annotation) => annotation.id));
    setAnnotations((value) => value.filter((annotation) => !ids.has(annotation.id)));
    if (selectedId && ids.has(selectedId)) setSelectedId(null);
  };

  const startSelectDrag = (
    kind: 'move' | 'resize',
    annotation: Annotation,
    bounds: Rect,
    start: Point,
    handle?: SelectHandle
  ) => {
    if (!baseImage) return;
    selectDrag.current = {
      kind,
      id: annotation.id,
      handle,
      start,
      original: cloneAnnotation(annotation),
      originalBounds: bounds,
      originalAnnotations: annotations,
      image: baseImage,
      moved: false
    };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!baseImage || event.button !== 0) return;
    const point = pointFromEvent(event);
    if (!point) return;
    if (tool === 'text') {
      setPointer(point);
      return;
    }
    if (tool === 'step') {
      setPointer(point);
      const radius = Math.max(11, Math.min(22, stroke * 3));
      const margin = radius + 3;
      const x =
        baseImage.naturalWidth > margin * 2
          ? clamp(point.x, margin, baseImage.naturalWidth - margin)
          : baseImage.naturalWidth / 2;
      const y =
        baseImage.naturalHeight > margin * 2
          ? clamp(point.y, margin, baseImage.naturalHeight - margin)
          : baseImage.naturalHeight / 2;
      commit({
        id: uid(),
        type: 'step',
        x,
        y,
        number: nextStepNumber(annotations),
        color,
        radius
      });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === 'select') {
      const ctx = canvasRef.current?.getContext('2d') ?? undefined;
      const selected = selectedId
        ? annotations.find((annotation) => annotation.id === selectedId)
        : undefined;
      if (selected) {
        const bounds = annotationBounds(selected, ctx);
        const handle = selectionHandleAt(point, bounds, 10 / Math.max(zoom, 0.1));
        if (handle) {
          startSelectDrag('resize', selected, bounds, point, handle);
          setPointer(point);
          return;
        }
      }
      const hit = annotationAtPoint(annotations, point, ctx);
      if (hit && hit.type !== 'erase') {
        const bounds = annotationBounds(hit, ctx);
        setSelectedId(hit.id);
        startSelectDrag('move', hit, bounds, point);
      } else {
        setSelectedId(null);
      }
      setPointer(point);
      return;
    }
    if (tool === 'eraser') {
      erasing.current = true;
      eraseSnapshot.current = null;
      eraseAt(point);
      return;
    }
    dragStart.current = point;
    setPointer(point);
    if (tool === 'crop') {
      if (cropShape === 'lasso') {
        setCropSel({
          shape: 'lasso',
          rect: { x: point.x, y: point.y, width: 0, height: 0 },
          points: [point]
        });
      } else {
        setCropSel({
          shape: cropShape,
          rect: { x: point.x, y: point.y, width: 0, height: 0 },
          points: []
        });
      }
      return;
    }
    if (tool === 'blur') {
      setDraft({
        id: uid(),
        type: 'shape',
        shape: 'rect',
        start: point,
        end: point,
        color: '#1e90ff',
        width: 2,
        dashed: true
      });
      return;
    }
    if (tool === 'dim' || tool === 'spotlight') {
      setDraft({
        id: uid(),
        type: 'shade',
        mode: tool === 'dim' ? 'dim' : 'spotlight',
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        opacity: 0.55
      });
      return;
    }
    if (tool === 'pen' || tool === 'marker') {
      setDraft({ id: uid(), type: 'path', tool, points: [point], color, width: stroke });
      return;
    }
    setDraft({
      id: uid(),
      type: 'shape',
      shape: tool,
      start: point,
      end: point,
      color,
      width: stroke,
      fill: shapeFill && (tool === 'rect' || tool === 'ellipse'),
      rounded: shapeRounded && tool === 'rect',
      dashed: shapeDashed
    });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointFromEvent(event);
    if (!point) return;
    setPointer(point);
    const selectionDrag = selectDrag.current;
    if (selectionDrag) {
      const dx = point.x - selectionDrag.start.x;
      const dy = point.y - selectionDrag.start.y;
      if (!selectionDrag.moved && Math.hypot(dx, dy) < 0.5) return;
      selectionDrag.moved = true;
      if (selectionDrag.kind === 'move') {
        const next = cloneAnnotation(selectionDrag.original);
        moveAnnotation(next, dx, dy);
        setAnnotations((value) =>
          value.map((annotation) => (annotation.id === selectionDrag.id ? next : annotation))
        );
      } else if (selectionDrag.handle) {
        const nextBounds = resizeSelectionBounds(
          selectionDrag.originalBounds,
          selectionDrag.handle,
          point
        );
        const next = cloneAnnotation(selectionDrag.original);
        resizeAnnotation(next, selectionDrag.originalBounds, nextBounds);
        setAnnotations((value) =>
          value.map((annotation) => (annotation.id === selectionDrag.id ? next : annotation))
        );
      }
      return;
    }
    if (erasing.current) {
      eraseAt(point);
      return;
    }
    const start = dragStart.current;
    if (!start) return;
    if (tool === 'crop') {
      if (cropShape === 'lasso') {
        setCropSel((value) => {
          if (!value || value.shape !== 'lasso') return value;
          const last = value.points[value.points.length - 1];
          if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1.5 / Math.max(zoom, 0.1)) {
            return value;
          }
          const points = [...value.points, point];
          return { ...value, points, rect: cropBoundsFromPoints(points) };
        });
      } else {
        const rect = normalizeRect(start, point);
        setCropSel((value) =>
          value ? { ...value, rect } : { shape: cropShape, rect, points: [] }
        );
      }
      return;
    }
    if (tool === 'dim' || tool === 'spotlight') {
      const rect = normalizeRect(start, point);
      setDraft((value) =>
        value && value.type === 'shade'
          ? { ...value, x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          : value
      );
      return;
    }
    if (tool === 'pen' || tool === 'marker') {
      setDraft((value) =>
        value && value.type === 'path' ? { ...value, points: [...value.points, point] } : value
      );
      return;
    }
    setDraft((value) =>
      value && value.type === 'shape' ? { ...value, end: point } : value
    );
  };

  const finishShape = async (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = dragStart.current;
    const point = pointFromEvent(event);
    dragStart.current = null;
    if (erasing.current) {
      erasing.current = false;
      eraseSnapshot.current = null;
      return;
    }
    if (!start || !point) return;
    if (tool === 'crop') {
      if (cropShape === 'lasso') {
        setCropSel((value) => {
          if (!value || value.shape !== 'lasso') return null;
          const rect = cropBoundsFromPoints(value.points);
          if (value.points.length < 3 || rect.width < 6 || rect.height < 6) return null;
          return { ...value, rect };
        });
      } else {
        const rect = normalizeRect(start, point);
        if (rect.width < 6 || rect.height < 6) setCropSel(null);
        else setCropSel({ shape: cropShape, rect, points: [] });
      }
      return;
    }
    if (tool === 'blur') {
      const rect = normalizeRect(start, point);
      setDraft(null);
      if (rect.width >= 6 && rect.height >= 6) {
        await applyRedaction(rect);
      }
      return;
    }
    if (tool === 'dim' || tool === 'spotlight') {
      const rect = normalizeRect(start, point);
      const pending = draft && draft.type === 'shade' ? draft : null;
      setDraft(null);
      if (!pending || rect.width < 6 || rect.height < 6) return;
      commit({
        ...pending,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height
      });
      return;
    }
    if (!draft) return;
    if (draft.type === 'path') {
      if (draft.points.length < 2) {
        setDraft(null);
        return;
      }
      const last = draft.points[draft.points.length - 1];
      const distance = Math.hypot(last.x - draft.points[0].x, last.y - draft.points[0].y);
      if (distance < 1.5 && draft.points.length < 4) {
        setDraft(null);
        return;
      }
      commit({ ...draft, points: [...draft.points, point] });
      return;
    }
    if (draft.type === 'shape') {
      const rect = normalizeRect(draft.start, point);
      if (Math.max(rect.width, rect.height) < 3) {
        setDraft(null);
        return;
      }
      commit({ ...draft, end: point });
    }
  };

  const onPointerUp = async (event: React.PointerEvent<HTMLCanvasElement>) => {
    const selectionDrag = selectDrag.current;
    if (selectionDrag) {
      selectDrag.current = null;
      if (selectionDrag.moved) {
        setPast((value) =>
          [...value, { image: selectionDrag.image, annotations: selectionDrag.originalAnnotations }].slice(-40)
        );
        setFuture([]);
      }
      return;
    }
    await finishShape(event);
  };

  const applyRedaction = async (rect: Rect): Promise<void> => {
    try {
      const source = composite();
      const minSide = Math.min(rect.width, rect.height);
      const patch = document.createElement('canvas');
      patch.width = Math.max(1, Math.round(rect.width));
      patch.height = Math.max(1, Math.round(rect.height));
      const patchCtx = patch.getContext('2d');
      if (!patchCtx) return;
      if (redactMode === 'blur') {
        const radius = Math.max(2, Math.round((minSide * redactStrength) / 100));
        const padding = Math.ceil(radius * 3);
        patchCtx.save();
        patchCtx.beginPath();
        patchCtx.rect(0, 0, patch.width, patch.height);
        patchCtx.clip();
        patchCtx.filter = `blur(${radius}px)`;
        patchCtx.drawImage(
          source,
          rect.x - padding,
          rect.y - padding,
          rect.width + padding * 2,
          rect.height + padding * 2,
          -padding,
          -padding,
          rect.width + padding * 2,
          rect.height + padding * 2
        );
        patchCtx.restore();
      } else {
        const block = Math.max(2, Math.round((minSide * redactStrength) / 100));
        const small = document.createElement('canvas');
        small.width = Math.max(1, Math.ceil(rect.width / block));
        small.height = Math.max(1, Math.ceil(rect.height / block));
        const smallCtx = small.getContext('2d');
        if (!smallCtx) return;
        smallCtx.imageSmoothingEnabled = true;
        smallCtx.drawImage(
          source,
          rect.x,
          rect.y,
          rect.width,
          rect.height,
          0,
          0,
          small.width,
          small.height
        );
        patchCtx.imageSmoothingEnabled = false;
        patchCtx.drawImage(small, 0, 0, small.width, small.height, 0, 0, patch.width, patch.height);
      }
      const dataUrl = patch.toDataURL('image/png');
      const image = await loadImageElement(dataUrl);
      commit({
        id: uid(),
        type: 'patch',
        x: rect.x,
        y: rect.y,
        width: patch.width,
        height: patch.height,
        image,
        dataUrl
      });
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const undo = () => {
    if (!past.length || !baseImage) return;
    const previous = past[past.length - 1];
    setPast((value) => value.slice(0, -1));
    setFuture((value) => [{ image: baseImage, annotations }, ...value].slice(0, 40));
    setBaseImage(previous.image);
    setAnnotations(previous.annotations);
    setSelectedId(null);
    setCropSel(null);
    setDraft(null);
    setTextEditor(null);
    selectDrag.current = null;
    if (previous.image !== baseImage) setZoomMode('fit');
  };

  const redo = () => {
    if (!future.length || !baseImage) return;
    const next = future[0];
    setFuture((value) => value.slice(1));
    setPast((value) => [...value, { image: baseImage, annotations }].slice(-40));
    setBaseImage(next.image);
    setAnnotations(next.annotations);
    setSelectedId(null);
    setCropSel(null);
    setDraft(null);
    setTextEditor(null);
    selectDrag.current = null;
    if (next.image !== baseImage) setZoomMode('fit');
  };

  const clearMarkup = () => {
    if (!annotations.length || !baseImage) return;
    setPast((value) => [...value, { image: baseImage, annotations }].slice(-40));
    setFuture([]);
    setAnnotations([]);
    setSelectedId(null);
  };

  const deleteSelected = () => {
    if (!selectedId || !baseImage) return;
    setPast((value) => [...value, { image: baseImage, annotations }].slice(-40));
    setFuture([]);
    setAnnotations((value) => value.filter((annotation) => annotation.id !== selectedId));
    setSelectedId(null);
  };

  const commitText = () => {
    if (!textEditor) return;
    const value = textEditor.value.trim();
    setTextEditor(null);
    if (!value) return;
    commit({
      id: uid(),
      type: 'text',
      x: textEditor.x,
      y: textEditor.y,
      text: textEditor.value,
      color,
      fontSize,
      fontFamily
    });
  };

  const addImagePatch = async (dataUrl: string, dropPoint?: Point) => {
    if (!baseImage) return;
    try {
      const image = await loadImageElement(dataUrl);
      const maxWidth = baseImage.naturalWidth * 0.65;
      const maxHeight = baseImage.naturalHeight * 0.65;
      const scale = Math.min(
        1,
        maxWidth / Math.max(1, image.naturalWidth),
        maxHeight / Math.max(1, image.naturalHeight)
      );
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const x = clamp(
        dropPoint ? dropPoint.x - width / 2 : (baseImage.naturalWidth - width) / 2,
        0,
        Math.max(0, baseImage.naturalWidth - width)
      );
      const y = clamp(
        dropPoint ? dropPoint.y - height / 2 : (baseImage.naturalHeight - height) / 2,
        0,
        Math.max(0, baseImage.naturalHeight - height)
      );
      const patch: PatchAnnotation = {
        id: uid(),
        type: 'patch',
        x,
        y,
        width,
        height,
        image,
        dataUrl
      };
      commit(patch);
      setTool('select');
      setSelectedId(patch.id);
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const pasteFromClipboard = async () => {
    if (!baseImage) return;
    const now = Date.now();
    if (now - lastPasteAt.current < 350) return;
    lastPasteAt.current = now;
    try {
      const dataUrl = await api.editor.readClipboardImage();
      if (!dataUrl) {
        toast('The clipboard does not contain an image', 'error');
        return;
      }
      await addImagePatch(dataUrl);
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const onDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDropping(false);
    const file = Array.from(event.dataTransfer.files).find((item) =>
      item.type.startsWith('image/')
    );
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      toast('The dropped image is too large', 'error');
      return;
    }
    const canvas = canvasRef.current;
    let dropPoint: Point | undefined;
    if (canvas) {
      const bounds = canvas.getBoundingClientRect();
      const inside =
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom;
      if (inside) dropPoint = pointFromClient(event.clientX, event.clientY) ?? undefined;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      await addImagePatch(dataUrl, dropPoint);
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const applyCrop = async () => {
    if (!cropSel || !baseImage) return;
    const bounds = cropSel.rect;
    if (bounds.width < 1 || bounds.height < 1) return;
    const extra = pendingText();
    const finalAnnotations = extra ? [...annotations, extra] : annotations;
    try {
      const source = composite(finalAnnotations);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bounds.width));
      canvas.height = Math.max(1, Math.round(bounds.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.translate(-bounds.x, -bounds.y);
      traceCropShape(ctx, { ...cropSel, rect: bounds });
      ctx.clip();
      ctx.drawImage(source, 0, 0);
      ctx.restore();
      const dataUrl = canvas.toDataURL('image/png');
      const image = await loadImageElement(dataUrl);
      setPast((value) =>
        [...value, { image: baseImage, annotations: finalAnnotations }].slice(-40)
      );
      setFuture([]);
      setBaseImage(image);
      setAnnotations([]);
      setCropSel(null);
      setSelectedId(null);
      setTextEditor(null);
      setDraft(null);
      selectDrag.current = null;
      setZoomMode('fit');
      toast('Crop applied', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const runAction = async (action: 'copy' | 'save' | 'print') => {
    if (!baseImage || busy) return;
    const extra = pendingText();
    if (extra) commitText();
    const finalAnnotations = extra ? [...annotations, extra] : annotations;
    const canvas = composite(finalAnnotations);
    const dataUrl = canvas.toDataURL('image/png');
    setBusy(action);
    try {
      if (action === 'copy') {
        await api.editor.copy(dataUrl);
        toast('Copied to clipboard', 'success');
      } else if (action === 'save') {
        const result = await api.editor.save({
          dataUrl,
          format: settings?.save.format ?? 'png',
          quality: settings?.save.jpegQuality ?? 90,
          suggestedName: record ? record.filename.replace(/\.[^.]+$/, '') : undefined
        });
        if (!result.canceled && result.path) {
          toast('Screenshot saved', 'success');
          if (settings?.save.openFolderAfterSave) await api.app.showItemInFolder(result.path);
        }
      } else {
        await api.editor.print(dataUrl);
      }
    } catch (reason) {
      toast(errorMessage(reason), 'error', 5000);
    } finally {
      setBusy(null);
    }
  };

  const applyPreset = (preset: EditorPreset) => {
    setColor(preset.color);
    setStroke(preset.width);
    setFontSize(preset.fontSize);
    setFontFamily(preset.fontFamily);
    setShapeFill(preset.fill);
    setShapeRounded(preset.rounded);
    setShapeDashed(preset.dashed);
    setRedactMode(preset.redactionMode);
    setRedactStrength(preset.redactionStrength);
  };

  const savePreset = async () => {
    if (!settings) return;
    const name = (presetName.trim() || `Preset ${settings.editor.presets.length + 1}`).slice(0, 40);
    const preset: EditorPreset = {
      id: `preset_${Date.now().toString(36)}`,
      name,
      color,
      width: stroke,
      fontSize,
      fontFamily,
      fill: shapeFill,
      rounded: shapeRounded,
      dashed: shapeDashed,
      redactionMode: redactMode,
      redactionStrength: redactStrength
    };
    const saved = await updateSettings({
      ...settings,
      editor: {
        ...settings.editor,
        presets: [...settings.editor.presets, preset].slice(-20)
      }
    });
    if (saved) {
      setPresetName('');
      setPresetOpen(false);
      toast(`Preset "${name}" saved`, 'success');
    } else {
      toast('Could not save the preset', 'error');
    }
  };

  const selectTool = (id: ToolId) => {
    if (textEditor) commitText();
    if (id !== 'select') {
      setSelectedId(null);
      selectDrag.current = null;
    }
    if (id !== 'crop') setCropSel(null);
    setTool(id);
  };

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      void pasteFromClipboard();
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseImage, annotations]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = isTypingTarget(target);
      if (typing) {
        if (event.key === 'Escape' && target?.tagName === 'TEXTAREA') {
          event.preventDefault();
          setTextEditor(null);
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          commitText();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (textEditor) setTextEditor(null);
        else if (cropSel) setCropSel(null);
        else if (selectedId) setSelectedId(null);
        else if (draft) setDraft(null);
        else api.editor.close();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedId) {
          event.preventDefault();
          deleteSelected();
          return;
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        void pasteFromClipboard();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        void runAction('copy');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void runAction('save');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        void runAction('print');
        return;
      }
      const found = TOOLS.find((item) => item.shortcut.toLowerCase() === event.key.toLowerCase());
      if (found && !event.ctrlKey && !event.metaKey && !event.altKey) {
        selectTool(found.id);
        return;
      }
      if (event.key === '[') {
        setStroke((value) => Math.max(1, value - 1));
      } else if (event.key === ']') {
        setStroke((value) => Math.min(40, value + 1));
      } else if (event.key === '0') {
        setZoomMode('fit');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    annotations,
    baseImage,
    busy,
    cropSel,
    draft,
    future,
    past,
    settings,
    textEditor,
    selectedId,
    color,
    fontSize,
    fontFamily,
    stroke,
    shapeFill,
    shapeRounded,
    shapeDashed,
    redactMode,
    redactStrength,
    zoom
  ]);

  if (error) {
    return (
      <div className="fatal">
        <div className="fatal-card">
          <h1>Screenshot unavailable</h1>
          <p>{error}</p>
          <button type="button" className="button primary" onClick={() => api.editor.close()}>
            Close
          </button>
        </div>
      </div>
    );
  }

  if (!record || !baseImage || !settings) {
    return (
      <div className="editor-loading">
        <Spinner label="Opening screenshot…" />
      </div>
    );
  }

  const scaledWidth = baseImage.naturalWidth * zoom;
  const scaledHeight = baseImage.naturalHeight * zoom;
  const activeTool = TOOLS.find((item) => item.id === tool);
  const dirty =
    annotations.length > 0 ||
    (originalBase.current !== null && originalBase.current !== baseImage);
  const isShapeOptionTool =
    tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse';
  const selectedPreset = settings.editor.presets.find((preset) =>
    preset.color === color &&
    preset.width === stroke &&
    preset.fontSize === fontSize &&
    preset.fontFamily === fontFamily &&
    preset.fill === shapeFill &&
    preset.rounded === shapeRounded &&
    preset.dashed === shapeDashed &&
    preset.redactionMode === redactMode &&
    preset.redactionStrength === redactStrength
  );

  return (
    <div
      className={`editor-shell${dropping ? ' is-dropping' : ''}`}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDropping(true);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropping(false);
      }}
      onDrop={(event) => void onDrop(event)}
    >
      <header className="editor-header">
        <div className="editor-title">
          <Logo size={24} />
          <div>
            <strong>{record.filename}</strong>
            <span>
              {baseImage.naturalWidth} × {baseImage.naturalHeight}
              {dirty ? <i className="dirty-dot" title="Unsaved changes" /> : null}
            </span>
          </div>
        </div>
        <div className="editor-actions">
          <button type="button" className="button ghost" onClick={() => void runAction('copy')} disabled={Boolean(busy)}>
            {busy === 'copy' ? <Spinner label="" /> : <Copy size={16} />}
            <span>Copy</span>
          </button>
          <button type="button" className="button primary" onClick={() => void runAction('save')} disabled={Boolean(busy)}>
            {busy === 'save' ? <Spinner label="" /> : <Save size={16} />}
            <span>Save</span>
          </button>
          <button type="button" className="icon-button" title="Print" aria-label="Print screenshot" onClick={() => void runAction('print')} disabled={Boolean(busy)}>
            <Printer size={17} />
          </button>
          <button type="button" className="icon-button" title="Close editor" aria-label="Close editor" onClick={() => api.editor.close()}>
            <X size={18} />
          </button>
        </div>
      </header>

      <div className="editor-toolbar">
        <div className="toolbar-group">
          <button type="button" className="icon-button" title="Undo (Ctrl+Z)" aria-label="Undo" onClick={undo} disabled={!past.length}>
            <Undo2 size={17} />
          </button>
          <button type="button" className="icon-button" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" onClick={redo} disabled={!future.length}>
            <Redo2 size={17} />
          </button>
          <button type="button" className="icon-button" title="Clear all markup" aria-label="Clear all markup" onClick={clearMarkup} disabled={!annotations.length}>
            <Trash2 size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Paste image from clipboard (Ctrl+V)"
            aria-label="Paste image"
            onClick={() => void pasteFromClipboard()}
          >
            <ClipboardPaste size={17} />
          </button>
        </div>
        <div className="toolbar-divider" />
        <div className="color-row" aria-label="Color">
          {COLOR_SWATCHES.slice(0, 9).map((swatch) => (
            <button
              key={swatch}
              type="button"
              className={`swatch ${color.toLowerCase() === swatch.toLowerCase() ? 'is-active' : ''}`}
              style={{ background: swatch }}
              title={swatch}
              aria-label={`Color ${swatch}`}
              onClick={() => setColor(swatch)}
            >
              {color.toLowerCase() === swatch.toLowerCase() ? <Check size={12} /> : null}
            </button>
          ))}
          <label className="custom-color" title="Custom color">
            <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
            <span style={{ background: color }} />
          </label>
        </div>
        <div className="toolbar-divider" />
        <label className="range-control">
          <span>Size</span>
          <input
            type="range"
            min={1}
            max={40}
            value={stroke}
            onChange={(event) => setStroke(Number(event.target.value))}
          />
          <b>{stroke}</b>
        </label>
        {tool === 'text' ? (
          <>
            <label className="range-control">
              <span>Text</span>
              <input
                type="range"
                min={10}
                max={96}
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
              />
              <b>{fontSize}</b>
            </label>
            <select
              className="compact-select"
              aria-label="Font family"
              value={fontFamily}
              onChange={(event) => setFontFamily(event.target.value)}
            >
              {FONT_STACKS.map((font) => (
                <option key={font.value} value={font.value}>
                  {font.label}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {isShapeOptionTool ? (
          <div className="toolbar-group">
            {tool === 'rect' ? (
              <button
                type="button"
                className={`mini-toggle ${shapeRounded ? 'is-active' : ''}`}
                aria-pressed={shapeRounded}
                onClick={() => setShapeRounded((value) => !value)}
              >
                Rounded
              </button>
            ) : null}
            {tool === 'rect' || tool === 'ellipse' ? (
              <button
                type="button"
                className={`mini-toggle ${shapeFill ? 'is-active' : ''}`}
                aria-pressed={shapeFill}
                onClick={() => setShapeFill((value) => !value)}
              >
                Fill
              </button>
            ) : null}
            <button
              type="button"
              className={`mini-toggle ${shapeDashed ? 'is-active' : ''}`}
              aria-pressed={shapeDashed}
              onClick={() => setShapeDashed((value) => !value)}
            >
              Dashed
            </button>
          </div>
        ) : null}
        {tool === 'blur' ? (
          <>
            <div className="segmented compact" aria-label="Redaction mode">
              <button
                type="button"
                className={redactMode === 'pixelate' ? 'active' : ''}
                onClick={() => setRedactMode('pixelate')}
              >
                Pixel
              </button>
              <button
                type="button"
                className={redactMode === 'blur' ? 'active' : ''}
                onClick={() => setRedactMode('blur')}
              >
                Blur
              </button>
            </div>
            <label className="range-control">
              <span>Strength</span>
              <input
                type="range"
                min={2}
                max={20}
                value={redactStrength}
                onChange={(event) => setRedactStrength(Number(event.target.value))}
              />
              <b>{redactStrength}</b>
            </label>
          </>
        ) : null}
        {tool === 'crop' ? (
          <div className="segmented compact" aria-label="Crop shape">
            {(
              [
                ['rect', 'Rectangle'],
                ['ellipse', 'Ellipse'],
                ['lasso', 'Lasso']
              ] as Array<[CropShape, string]>
            ).map(([shape, label]) => (
              <button
                key={shape}
                type="button"
                className={cropShape === shape ? 'active' : ''}
                onClick={() => {
                  setCropShape(shape);
                  setCropSel(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="preset-controls">
          <select
            className="compact-select"
            aria-label="Editor preset"
            value={selectedPreset?.id ?? ''}
            onChange={(event) => {
              const id = event.target.value;
              const preset = settings.editor.presets.find((item) => item.id === id);
              if (preset) applyPreset(preset);
            }}
          >
            <option value="">Presets…</option>
            {settings.editor.presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
          {presetOpen ? (
            <span className="preset-save">
              <input
                className="preset-name-input"
                aria-label="Preset name"
                placeholder="Preset name"
                value={presetName}
                onChange={(event) => setPresetName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void savePreset();
                  if (event.key === 'Escape') setPresetOpen(false);
                }}
              />
              <button type="button" className="mini-button" onClick={() => void savePreset()}>
                Save
              </button>
              <button type="button" className="mini-button" onClick={() => setPresetOpen(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="mini-button"
              title="Save the current colour, width, font and redaction settings as a preset"
              onClick={() => setPresetOpen(true)}
            >
              Save preset
            </button>
          )}
        </div>
        <div className="toolbar-spacer" />
        <div className="zoom-controls">
          <button type="button" className="icon-button" title="Zoom out" onClick={() => { setZoomMode('manual'); setZoom((value) => clamp(value - 0.1, 0.05, 4)); }}>
            <ZoomOut size={16} />
          </button>
          <button type="button" className="zoom-value" title="Fit to window" onClick={() => setZoomMode('fit')}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="icon-button" title="Zoom in" onClick={() => { setZoomMode('manual'); setZoom((value) => clamp(value + 0.1, 0.05, 4)); }}>
            <ZoomIn size={16} />
          </button>
          <button type="button" className="icon-button" title="Fit to window" onClick={() => setZoomMode('fit')}>
            <Maximize size={15} />
          </button>
        </div>
      </div>

      <div className="editor-main">
        <aside className="tool-rail" aria-label="Annotation tools">
          {TOOLS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`rail-tool ${tool === item.id ? 'is-active' : ''}`}
                onClick={() => selectTool(item.id)}
                title={`${item.label} (${item.shortcut}) — ${item.hint}`}
                aria-pressed={tool === item.id}
              >
                <Icon size={19} />
                {settings.editor.showLabels ? <span>{item.label}</span> : null}
              </button>
            );
          })}
        </aside>

        <div className="editor-stage-wrap">
          <div className="editor-stage" ref={stageRef}>
            <div className="canvas-space">
              <div className="canvas-layer" style={{ width: Math.max(1, scaledWidth), height: Math.max(1, scaledHeight) }}>
                <canvas
                  ref={canvasRef}
                  className={`editor-canvas tool-${tool}`}
                  style={{ width: Math.max(1, scaledWidth), height: Math.max(1, scaledHeight) }}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={(event) => void onPointerUp(event)}
                  onPointerCancel={() => {
                    dragStart.current = null;
                    erasing.current = false;
                    eraseSnapshot.current = null;
                    if (selectDrag.current?.moved) {
                      setAnnotations(selectDrag.current.originalAnnotations);
                    }
                    selectDrag.current = null;
                    setDraft(null);
                  }}
                  onClick={onCanvasClick}
                  onMouseLeave={() => setPointer(null)}
                />
                {textEditor ? (
                  <textarea
                    ref={textareaRef}
                    className="text-editor"
                    value={textEditor.value}
                    onChange={(event) => setTextEditor({ ...textEditor, value: event.target.value })}
                    onBlur={commitText}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        setTextEditor(null);
                      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        commitText();
                      }
                    }}
                    style={{
                      left: textEditor.x * zoom,
                      top: textEditor.y * zoom,
                      minWidth: Math.max(160, 220 * zoom),
                      fontSize: Math.max(12, fontSize * zoom),
                      fontFamily,
                      color,
                      caretColor: color,
                      lineHeight: 1.2
                    }}
                    spellCheck={false}
                    placeholder="Type here…"
                  />
                ) : null}
              </div>
            </div>
          </div>
          {dropping ? (
            <div className="editor-drop-overlay" aria-hidden="true">
              <ClipboardPaste size={24} />
              <span>Drop image to add it to this capture</span>
            </div>
          ) : null}
          {cropSel ? (
            <div className="crop-bar">
              <span>
                {Math.round(cropSel.rect.width)} × {Math.round(cropSel.rect.height)}
              </span>
              <button type="button" className="button ghost" onClick={() => setCropSel(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => void applyCrop()}
                disabled={cropSel.rect.width < 1 || cropSel.rect.height < 1}
              >
                <Crop size={15} /> Apply crop
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <footer className="editor-status">
        <span>
          {selectedId
            ? 'Markup selected — drag to move, handles to resize, Delete to remove'
            : activeTool?.hint ?? textPlaceholder(settings)}
        </span>
        <span className="status-spacer" />
        {pointer ? <span>{Math.round(pointer.x)}, {Math.round(pointer.y)} px</span> : null}
        <span>{annotations.length} markup{annotations.length === 1 ? '' : 's'}</span>
        {busy ? <span className="status-busy">Working…</span> : null}
      </footer>
    </div>
  );
}
