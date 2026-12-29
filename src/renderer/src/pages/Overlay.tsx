import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Circle,
  CircleDot,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  FolderOpen,
  Hand,
  Highlighter,
  Lasso,
  LayoutGrid,
  ListOrdered,
  Loader2,
  Maximize2,
  Mic,
  Minus,
  Monitor,
  Palette,
  Pause,
  PenLine,
  Play,
  Printer,
  Redo2,
  RotateCcw,
  Save,
  ScanText,
  ScrollText,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import type {
  CaptureAction,
  DisplayInfo,
  OcrLanguageReport,
  OverlayInit,
  SelectionRect,
  SharedSelection,
  WindowCaptureInfo
} from '@shared/types';
import { COLOR_SWATCHES } from '@shared/settings';
import type {
  RecordingAudioSource,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingResult,
  RecordingRegion
} from '@shared/recording';
import {
  GIF_MAX_DURATION_MS,
  formatRecordingDuration,
  recordingContainerFor,
  recordingOutputFor
} from '@shared/recording';
import { formatBytes } from '@shared/format';
import { clamp } from '@shared/geometry';
import {
  annotationHit,
  contrastColor,
  drawAnnotation,
  nextStepNumber,
  normalizeRect,
  uid,
  type Annotation,
  type TextAnnotation
} from '../lib/annotations';
import { api, errorMessage } from '../lib/api';
import { registerMemoryCleanup } from '../lib/renderer-gc';
import type { RecordingPipeline } from '../lib/recording-pipeline';
import type { RecordingDeviceList } from '../lib/recording-devices';
import type { ScrollCaptureSession } from '../lib/scroll-capture';
import { Spinner } from '../components/Spinner';

interface Viewport {
  width: number;
  height: number;
  dpr: number;
}

type Point = { x: number; y: number };
type InlineTool = 'move' | 'pen' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'marker' | 'text' | 'step' | 'blur' | 'eraser';
type SelectionShape = 'rect' | 'ellipse' | 'lasso';
type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 'e' | 's' | 'w';
type Panel = 'color' | 'size' | null;
type RecordingPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping' | 'ready';
type ScrollPhase = 'idle' | 'capturing' | 'finishing';
type OcrPhase = 'recognizing' | 'ready' | 'error';

interface RecordingIssue {
  message: string;
  permission?: RecordingPermissionKind;
}

const AUDIO_SOURCE_LABELS: Record<RecordingAudioSource, string> = {
  none: 'No audio',
  microphone: 'Microphone',
  system: 'System audio',
  both: 'Mic + system'
};

const SELECTION_MODES: Array<{ id: SelectionShape; label: string; icon: typeof Square }> = [
  { id: 'rect', label: 'Rectangle selection', icon: Square },
  { id: 'ellipse', label: 'Ellipse selection', icon: Circle },
  { id: 'lasso', label: 'Freehand lasso selection', icon: Lasso }
];

/**
 * Keep display choices readable even when the OS reports the same generic
 * label, or a raw \\.\DISPLAYn name, for every monitor.
 */
function displayName(display: DisplayInfo, index: number): string {
  const fallback = `Display ${index + 1}`;
  const label = display.label?.trim();
  if (!label || label === fallback || /^\\\\\.\\DISPLAY\d+$/i.test(label)) return fallback;
  return `${fallback} - ${label}`;
}

function pointsBBox(points: Point[]): SelectionRect {
  if (!points.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, Math.max(...xs) - minX),
    height: Math.max(0, Math.max(...ys) - minY)
  };
}

function traceSelectionPath(
  ctx: CanvasRenderingContext2D,
  shape: SelectionShape,
  selection: SelectionRect,
  lassoPoints: Point[]
): void {
  ctx.beginPath();
  if (shape === 'rect') {
    ctx.rect(selection.x, selection.y, selection.width, selection.height);
  } else if (shape === 'ellipse') {
    ctx.ellipse(
      selection.x + selection.width / 2,
      selection.y + selection.height / 2,
      selection.width / 2,
      selection.height / 2,
      0,
      0,
      Math.PI * 2
    );
  } else if (lassoPoints.length > 2) {
    ctx.moveTo(lassoPoints[0].x, lassoPoints[0].y);
    for (let index = 1; index < lassoPoints.length; index += 1) {
      ctx.lineTo(lassoPoints[index].x, lassoPoints[index].y);
    }
    ctx.closePath();
  }
}

// Marching-ants border. The dash is 5px on and 4px off, so one cycle is 9px.
// The phase advances MARCH_SPEED px per second, which keeps the motion steady
// regardless of the display's refresh rate.
const MARCH_DASH: [number, number] = [5, 4];
const MARCH_PERIOD = MARCH_DASH[0] + MARCH_DASH[1];
const MARCH_SPEED = 28;

/** Positive when the polygon runs clockwise on screen (y grows downward). */
function signedArea(points: Point[]): number {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    sum += current.x * next.y - next.x * current.y;
  }
  return sum;
}

interface MarchInput {
  selection: SelectionRect | null;
  shape: SelectionShape;
  lassoPoints: Point[];
  recording: boolean;
}

interface ResizeState {
  handle: Handle;
  initial: SelectionRect;
}

interface MoveDragState {
  start: Point;
  initial: SelectionRect;
}

const INLINE_TOOLS: Array<{ id: InlineTool; label: string; icon: typeof PenLine; shortcut: string }> = [
  { id: 'move', label: 'Move', icon: Hand, shortcut: 'H' },
  { id: 'pen', label: 'Pen', icon: PenLine, shortcut: 'P' },
  { id: 'line', label: 'Line', icon: Minus, shortcut: 'L' },
  { id: 'arrow', label: 'Arrow', icon: ArrowUpRight, shortcut: 'A' },
  { id: 'rect', label: 'Box', icon: Square, shortcut: 'R' },
  { id: 'ellipse', label: 'Circle', icon: Circle, shortcut: 'O' },
  { id: 'marker', label: 'Marker', icon: Highlighter, shortcut: 'M' },
  { id: 'text', label: 'Text', icon: Type, shortcut: 'T' },
  { id: 'step', label: 'Step', icon: ListOrdered, shortcut: 'S' },
  { id: 'blur', label: 'Pixelate', icon: LayoutGrid, shortcut: 'B' },
  { id: 'eraser', label: 'Eraser', icon: Eraser, shortcut: 'E' }
];

/** Selection drag can extend past this display for cross-monitor capture. */
function relativeRectFree(start: Point, end: Point): SelectionRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y)
  };
}

function loadOverlayImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Another display image could not be loaded'));
    img.src = src;
  });
}

function clampToRect(point: Point, rect: SelectionRect): Point {
  return {
    x: clamp(point.x, rect.x, rect.x + rect.width),
    y: clamp(point.y, rect.y, rect.y + rect.height)
  };
}

function pointInRect(point: Point, rect: SelectionRect): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

function handlePoints(rect: SelectionRect): Array<{ id: Handle; point: Point }> {
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const middleX = left + rect.width / 2;
  const middleY = top + rect.height / 2;
  return [
    { id: 'nw', point: { x: left, y: top } },
    { id: 'ne', point: { x: right, y: top } },
    { id: 'sw', point: { x: left, y: bottom } },
    { id: 'se', point: { x: right, y: bottom } },
    { id: 'n', point: { x: middleX, y: top } },
    { id: 'e', point: { x: right, y: middleY } },
    { id: 's', point: { x: middleX, y: bottom } },
    { id: 'w', point: { x: left, y: middleY } }
  ];
}

function handleAt(point: Point, rect: SelectionRect, radius = 13): Handle | null {
  for (const handle of handlePoints(rect)) {
    if (Math.hypot(point.x - handle.point.x, point.y - handle.point.y) <= radius) return handle.id;
  }
  return null;
}

function cursorForHandle(handle: Handle): string {
  if (handle === 'nw' || handle === 'se') return 'nwse-resize';
  if (handle === 'ne' || handle === 'sw') return 'nesw-resize';
  if (handle === 'n' || handle === 's') return 'ns-resize';
  return 'ew-resize';
}

function resizeSelection(handle: Handle, initial: SelectionRect, target: Point, viewport: Viewport): SelectionRect {
  const min = 16;
  let left = initial.x;
  let top = initial.y;
  let right = initial.x + initial.width;
  let bottom = initial.y + initial.height;

  if (handle.includes('w')) left = clamp(target.x, 0, Math.max(0, right - min));
  if (handle.includes('e')) right = clamp(target.x, Math.min(left + min, viewport.width), viewport.width);
  if (handle.includes('n')) top = clamp(target.y, 0, Math.max(0, bottom - min));
  if (handle.includes('s')) bottom = clamp(target.y, Math.min(top + min, viewport.height), viewport.height);

  left = clamp(left, 0, Math.max(0, viewport.width - min));
  top = clamp(top, 0, Math.max(0, viewport.height - min));
  right = clamp(right, left + min, viewport.width);
  bottom = clamp(bottom, top + min, viewport.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function drawCursor(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 23);
  ctx.lineTo(5.5, 18);
  ctx.lineTo(9.5, 27);
  ctx.lineTo(13.5, 25.2);
  ctx.lineTo(9.5, 16.5);
  ctx.lineTo(16.5, 16.5);
  ctx.closePath();
  ctx.shadowColor = 'rgba(0,0,0,.45)';
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(0,0,0,.85)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}

/**
 * The overlay window is pre-created and reused across captures. The gate waits
 * for the main process to push a session into it, then mounts a fresh
 * OverlaySession keyed by the session id so no state leaks between captures.
 */
export function OverlayPage() {
  const [init, setInit] = useState<OverlayInit | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    const off = api.capture.onInit((value) => {
      if (alive) setInit(value);
    });
    const offReset = api.capture.onReset(() => {
      if (alive) setInit(null);
    });
    api.capture
      .getOverlayInit()
      .then((value) => {
        if (alive) setInit((current) => current ?? value);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
      off();
      offReset();
    };
  }, []);

  if (!ready || !init) return <div className="overlay-idle" aria-hidden="true" />;
  return <OverlaySession key={init.sessionId} initial={init} />;
}

function OverlaySession({ initial }: { initial: OverlayInit }) {
  const [init, setInit] = useState<OverlayInit | null>(initial);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1
  });
  const [cursor, setCursor] = useState({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [selectionMode, setSelectionMode] = useState<SelectionShape>('rect');
  const [selectionShape, setSelectionShape] = useState<SelectionShape>('rect');
  const [lassoPending, setLassoPending] = useState(false);
  const [lassoPoints, setLassoPoints] = useState<Point[]>([]);
  const [lassoDrawing, setLassoDrawing] = useState(false);
  const [selectionDrag, setSelectionDrag] = useState<{ start: Point } | null>(null);
  const [sharedSelection, setSharedSelection] = useState<SharedSelection | null>(null);
  const [hoverWindow, setHoverWindow] = useState<{
    title: string;
    appName?: string;
    rect: SelectionRect;
  } | null>(null);
  const [freezeIn, setFreezeIn] = useState(true);
  const [resize, setResize] = useState<ResizeState | null>(null);
  const [moveDrag, setMoveDrag] = useState<MoveDragState | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [past, setPast] = useState<Annotation[][]>([]);
  const [future, setFuture] = useState<Annotation[][]>([]);
  const [tool, setTool] = useState<InlineTool>('move');
  const [color, setColor] = useState('#ff3b30');
  const [stroke, setStroke] = useState(4);
  const [fontSize, setFontSize] = useState(24);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [textEditor, setTextEditor] = useState<{ x: number; y: number; value: string } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [screensOpen, setScreensOpen] = useState(false);
  const [fullscreenTargetId, setFullscreenTargetId] = useState<number | null>(
    initial.fullscreenTargetId
  );
  const [submitting, setSubmitting] = useState(false);
  const [recordPhase, setRecordPhase] = useState<RecordingPhase>('idle');
  const [recordResult, setRecordResult] = useState<RecordingResult | null>(null);
  const [recordIssue, setRecordIssue] = useState<RecordingIssue | null>(null);
  const [recordWarnings, setRecordWarnings] = useState<string[]>([]);
  const [recordNotice, setRecordNotice] = useState<string | null>(null);
  const [recordElapsed, setRecordElapsed] = useState(0);
  const [recordLevel, setRecordLevel] = useState(0);
  const [recordMuted, setRecordMuted] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordSavedPath, setRecordSavedPath] = useState<string | null>(null);
  const [recordGifProgress, setRecordGifProgress] = useState<number | null>(null);
  const [recordGifStatus, setRecordGifStatus] = useState<string | null>(null);
  const [scrollPhase, setScrollPhase] = useState<ScrollPhase>('idle');
  const [scrollAuto, setScrollAuto] = useState(false);
  const [scrollAutoStarting, setScrollAutoStarting] = useState(false);
  const [scrollFrames, setScrollFrames] = useState(0);
  const [scrollHeight, setScrollHeight] = useState(0);
  const [scrollStatus, setScrollStatus] = useState<string | null>(null);
  const [scrollIssue, setScrollIssue] = useState<string | null>(null);
  const [scrollBroken, setScrollBroken] = useState(false);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrPhase, setOcrPhase] = useState<OcrPhase>('recognizing');
  const [ocrText, setOcrText] = useState('');
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrNotice, setOcrNotice] = useState<string | null>(null);
  const [ocrLanguage, setOcrLanguage] = useState('');
  const [ocrLanguages, setOcrLanguages] = useState<OcrLanguageReport | null>(null);
  const [ocrActualLanguage, setOcrActualLanguage] = useState<{ tag: string; name: string } | null>(null);
  const [ocrSaving, setOcrSaving] = useState(false);
  const [ocrSavedPath, setOcrSavedPath] = useState<string | null>(null);
  const [ocrCopied, setOcrCopied] = useState(false);
  const [audioPanelOpen, setAudioPanelOpen] = useState(false);
  const [audioSource, setAudioSource] = useState<RecordingAudioSource>(
    initial.settings.recording.audioSource
  );
  const [micDeviceId, setMicDeviceId] = useState(initial.settings.recording.micDeviceId);
  const [micDeviceLabel, setMicDeviceLabel] = useState(
    initial.settings.recording.micDeviceLabel
  );
  const [devices, setDevices] = useState<RecordingDeviceList | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [permissionReport, setPermissionReport] = useState<RecordingPermissionReport | null>(
    null
  );
  const pipelineRef = useRef<RecordingPipeline | null>(null);
  const recordPhaseRef = useRef<RecordingPhase>('idle');
  const recordResultRef = useRef<RecordingResult | null>(null);
  const stopRecordingRef = useRef<(reason?: string) => void>(() => undefined);
  const recordGifAbortRef = useRef<AbortController | null>(null);
  const recordGifBytesRef = useRef<{ id: string; bytes: Uint8Array } | null>(null);
  const scrollRef = useRef<ScrollCaptureSession | null>(null);
  const scrollPhaseRef = useRef<ScrollPhase>('idle');
  const scrollAutoTokenRef = useRef(0);
  const scrollAutoTimerRef = useRef<number | null>(null);
  const ocrRunRef = useRef(0);
  const nativeInteractiveRef = useRef(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const marchCanvasRef = useRef<HTMLCanvasElement>(null);
  const marchInput = useRef<MarchInput>({ selection: null, shape: 'rect', lassoPoints: [], recording: false });
  const annotationStart = useRef<Point | null>(null);
  const erasing = useRef(false);
  const eraseSnapshot = useRef<Annotation[] | null>(null);
  const cancelTextRef = useRef(false);
  const textFocused = useRef(false);
  const readySent = useRef(false);
  const windowClickRef = useRef<{
    start: Point;
    rect: SelectionRect;
    pointerId: number;
  } | null>(null);
  const windowProbeRef = useRef({ at: 0, seq: 0 });

  recordPhaseRef.current = recordPhase;
  recordResultRef.current = recordResult;
  scrollPhaseRef.current = scrollPhase;

  const closeOcr = useCallback(() => {
    ocrRunRef.current += 1;
    setOcrOpen(false);
    setOcrPhase('recognizing');
    setOcrError(null);
    setOcrNotice(null);
    setOcrSaving(false);
    setOcrSavedPath(null);
    setOcrCopied(false);
    setOcrActualLanguage(null);
  }, []);

  const loadOcrLanguages = useCallback(async () => {
    try {
      const report = await api.ocr.languages();
      setOcrLanguages(report);
    } catch (error) {
      setOcrLanguages({
        platform: '',
        supported: false,
        languages: [],
        defaultTag: null,
        note: errorMessage(error)
      });
    }
  }, []);

  // Returning from Windows language settings should refresh the installed
  // OCR language list without closing the extracted text.
  useEffect(() => {
    if (!ocrOpen) return;
    const onFocus = () => void loadOcrLanguages();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadOcrLanguages, ocrOpen]);

  useEffect(() => {
    let alive = true;
    Promise.resolve(initial)
      .then((value) => {
        if (!alive) return;
        setInit(value);
        const editor = value.settings.editor;
        setColor(editor.defaultColor);
        setStroke(editor.defaultWidth);
        // The inline overlay starts with the hand so a new selection can be
        // repositioned immediately. Markup tools are opt-in from the rail.
        setTool('move');
        const img = new Image();
        img.onload = () => {
          if (!alive) return;
          setImage(img);
          if (value.lastRegion) {
            const rect = value.lastRegion;
            const x = clamp(rect.x, 0, Math.max(0, value.display.bounds.width - 1));
            const y = clamp(rect.y, 0, Math.max(0, value.display.bounds.height - 1));
            setSelection({
              x,
              y,
              width: clamp(rect.width, 1, value.display.bounds.width - x),
              height: clamp(rect.height, 1, value.display.bounds.height - y)
            });
            setSelectionShape('rect');
            setLassoPoints([]);
          }
        };
        img.onerror = () => setError('The captured image could not be loaded.');
        img.src = value.imageDataUrl;
      })
      .catch((reason) => setError(errorMessage(reason)));
    const onResize = () =>
      setViewport({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 });
    window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setFreezeIn(false), 220);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    return api.capture.onSharedSelection((payload) => {
      setSharedSelection(payload && payload.active ? payload : null);
    });
  }, []);

  useEffect(() => {
    return api.recording.onInput((event) => {
      pipelineRef.current?.handleInput(event);
    });
  }, []);

  useEffect(() => {
    marchInput.current = {
      ...marchInput.current,
      recording:
        recordPhase === 'recording' ||
        recordPhase === 'paused' ||
        recordPhase === 'stopping' ||
        scrollPhase === 'capturing' ||
        scrollPhase === 'finishing'
    };
  }, [recordPhase, scrollPhase]);

  const scaleX = image && viewport.width ? image.naturalWidth / viewport.width : 1;
  const scaleY = image && viewport.height ? image.naturalHeight / viewport.height : 1;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image || !init) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, 0, 0, width, height);
    ctx.fillStyle = `rgba(5, 8, 12, ${init.settings.capture.dimOpacity})`;
    ctx.fillRect(0, 0, width, height);

    if (
      sharedSelection &&
      init &&
      (!selection || selection.width <= 0 || selection.height <= 0) &&
      sharedSelection.active
    ) {
      const local = {
        x: sharedSelection.globalRect.x - init.display.bounds.x,
        y: sharedSelection.globalRect.y - init.display.bounds.y,
        width: sharedSelection.globalRect.width,
        height: sharedSelection.globalRect.height
      };
      if (local.x + local.width > 0 && local.y + local.height > 0 && local.x < width && local.y < height) {
        ctx.save();
        traceSelectionPath(ctx, sharedSelection.shape === 'ellipse' ? 'ellipse' : 'rect', local, []);
        ctx.clip();
        ctx.drawImage(image, 0, 0, width, height);
        ctx.restore();
        ctx.save();
        traceSelectionPath(ctx, sharedSelection.shape === 'ellipse' ? 'ellipse' : 'rect', local, []);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (!selection || selection.width <= 0 || selection.height <= 0) {
      if (hoverWindow) {
        const rect = hoverWindow.rect;
        ctx.save();
        ctx.fillStyle = 'rgba(30, 144, 255, 0.16)';
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
        ctx.strokeStyle = '#4aa8ff';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 5]);
        ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
        ctx.setLineDash([]);
        const label = hoverWindow.title;
        ctx.font = '600 12px system-ui, sans-serif';
        const textWidth = Math.min(rect.width - 12, ctx.measureText(label).width);
        const labelY = Math.max(6, rect.y - 26);
        ctx.fillStyle = 'rgba(8, 14, 22, 0.88)';
        ctx.fillRect(rect.x, labelY, Math.min(rect.width, textWidth + 20), 22);
        ctx.fillStyle = '#f4f7fb';
        ctx.fillText(label, rect.x + 10, labelY + 15, Math.max(20, rect.width - 20));
        ctx.restore();
      }
      return;
    }

    const liveScroll = scrollPhase === 'capturing' || scrollPhase === 'finishing';
    const liveRecording =
      recordPhase === 'recording' ||
      recordPhase === 'paused' ||
      recordPhase === 'stopping' ||
      liveScroll;
    if (liveRecording) {
      // Open a real transparent hole inside the selection so the desktop being
      // recorded shows through this same overlay. Markup is painted on top for
      // recording, but a full-page capture must see the page without overlay
      // ink repeating in every stitch. A rectangular hole is used for both.
      ctx.save();
      ctx.beginPath();
      ctx.rect(selection.x, selection.y, selection.width, selection.height);
      ctx.clip();
      ctx.clearRect(0, 0, width, height);
      if (!liveScroll) {
        for (const annotation of annotations) drawAnnotation(ctx, annotation);
        if (draft) drawAnnotation(ctx, draft);
      }
      ctx.restore();
      // No handles or marching border: they would be baked into the video.
      return;
    }

    const shape = lassoDrawing ? 'lasso' : selectionShape;
    const hasPath = shape !== 'lasso' || lassoPoints.length > 2;
    if (hasPath) {
      ctx.save();
      traceSelectionPath(ctx, shape, selection, lassoPoints);
      ctx.clip();
      ctx.drawImage(image, 0, 0, width, height);
      for (const annotation of annotations) drawAnnotation(ctx, annotation);
      if (draft) drawAnnotation(ctx, draft);
      ctx.restore();
      // The moving border is painted on marchCanvasRef every animation frame.
    }
    if (!lassoDrawing && selectionShape !== 'lasso') {
      // Four corner squares plus four edge-wall squares. The dark plate keeps
      // every square readable on both light and dark screenshots.
      const handle = 8;
      for (const { point: handlePoint } of handlePoints(selection)) {
        ctx.fillStyle = 'rgba(0,0,0,.75)';
        ctx.fillRect(handlePoint.x - handle / 2 - 2, handlePoint.y - handle / 2 - 2, handle + 4, handle + 4);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(handlePoint.x - handle / 2, handlePoint.y - handle / 2, handle, handle);
      }
    }
  }, [annotations, draft, hoverWindow, image, init, lassoDrawing, lassoPoints, recordPhase, scrollPhase, selection, selectionShape, sharedSelection]);

  useEffect(() => {
    draw();
  }, [draw, viewport]);

  useEffect(() => {
    if (!image || !init || readySent.current) return;
    draw();
    readySent.current = true;
    // Do not wait on requestAnimationFrame: the pre-warmed overlay is hidden
    // until this signal arrives, and Chromium does not run frames for hidden windows.
    void api.capture.overlayReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, init, draw]);

  useEffect(() => {
    marchInput.current = {
      ...marchInput.current,
      selection,
      shape: lassoDrawing ? 'lasso' : selectionShape,
      lassoPoints
    };
  }, [selection, selectionShape, lassoDrawing, lassoPoints]);

  // The border moves clockwise around whatever shape is on screen. Rectangles
  // and ellipses are traced clockwise, so dashes advance along the path. A
  // freehand lasso follows the order it was drawn, so its direction is flipped
  // when it runs counterclockwise. The loop stops while the window is hidden.
  useEffect(() => {
    const canvas = marchCanvasRef.current;
    if (!canvas || !init || !image) return;
    let frame = 0;
    let painted = false;
    const origin = performance.now();
    const paint = (now: number) => {
      frame = window.requestAnimationFrame(paint);
      const {
        selection: current,
        shape,
        lassoPoints: points,
        recording: recordingBorder
      } = marchInput.current;
      const hasPath = Boolean(
        current && current.width > 0 && current.height > 0 && (shape !== 'lasso' || points.length > 2)
      );
      if (!hasPath && !painted) return;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      painted = hasPath;
      if (!current || !hasPath) return;

      const phase = (((now - origin) / 1000) * MARCH_SPEED) % MARCH_PERIOD;
      const direction = shape === 'lasso' && signedArea(points) < 0 ? 1 : -1;
      ctx.setLineDash(MARCH_DASH);
      ctx.lineDashOffset = direction * phase;
      const trace = () => {
        ctx.beginPath();
        if (recordingBorder) {
          // Keep the animated boundary visible while recording, but draw it
          // just outside the crop so it never appears in the encoded video.
          const outset = 6;
          ctx.rect(
            current.x - outset,
            current.y - outset,
            current.width + outset * 2,
            current.height + outset * 2
          );
        } else {
          traceSelectionPath(ctx, shape, current, points);
        }
      };
      trace();
      ctx.strokeStyle = 'rgba(0,0,0,.72)';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      trace();
      ctx.strokeStyle = 'rgba(255,255,255,.98)';
      ctx.lineWidth = 2;
      ctx.stroke();
    };
    frame = window.requestAnimationFrame(paint);
    return () => window.cancelAnimationFrame(frame);
  }, [image, init]);

  useEffect(() => {
    if (textEditor && !textFocused.current) {
      textFocused.current = true;
      const element = document.querySelector<HTMLTextAreaElement>('.inline-text-editor');
      element?.focus();
      element?.select();
    } else if (!textEditor) {
      textFocused.current = false;
    }
  }, [textEditor]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>): Point => ({
    x: clamp(event.clientX, 0, window.innerWidth),
    y: clamp(event.clientY, 0, window.innerHeight)
  });

  const cursorStyle = useMemo(() => {
    if (recordPhase !== 'idle' || scrollPhase !== 'idle') {
      if (
        (recordPhase === 'recording' || recordPhase === 'paused') &&
        tool !== 'move' &&
        selection &&
        pointInRect(cursor, selection)
      ) {
        return tool === 'eraser' ? 'cell' : 'crosshair';
      }
      return 'default';
    }
    if (!selection) return 'crosshair';
    if (lassoPending) return 'crosshair';
    if (tool === 'eraser') return pointInRect(cursor, selection) ? 'cell' : 'default';
    if (selectionShape === 'lasso') return pointInRect(cursor, selection) ? 'crosshair' : 'default';
    const handle = handleAt(cursor, selection);
    if (handle) return cursorForHandle(handle);
    if (moveDrag) return 'grabbing';
    if (tool === 'move') return pointInRect(cursor, selection) ? 'grab' : 'default';
    return pointInRect(cursor, selection) ? 'crosshair' : 'default';
  }, [cursor, lassoPending, moveDrag, recordPhase, scrollPhase, selection, selectionShape, tool]);

  const eraseAt = (at: Point) => {
    if (!selection) return;
    const hits = annotations.filter((annotation) => annotationHit(at, annotation, 10));
    if (!hits.length) return;
    if (!eraseSnapshot.current) {
      eraseSnapshot.current = annotations;
      setPast((value) => [...value, annotations].slice(-40));
      setFuture([]);
    }
    const ids = new Set(hits.map((annotation) => annotation.id));
    setAnnotations((value) => value.filter((annotation) => !ids.has(annotation.id)));
  };

  const beginSelection = (p: Point, event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setScreensOpen(false);
    setTextEditor(null);
    setLassoPending(false);
    setAnnotations([]);
    setPast([]);
    setFuture([]);
    setDraft(null);
    setPanel(null);
    if (selectionMode === 'lasso') {
      setSelectionShape('lasso');
      setLassoPoints([p]);
      setLassoDrawing(true);
      setSelection({ x: p.x, y: p.y, width: 0, height: 0 });
      return;
    }
    setSelectionShape(selectionMode);
    setLassoPoints([]);
    windowClickRef.current = null;
    setHoverWindow(null);
    api.capture.shareSelection(null);
    setSelectionDrag({ start: p });
    setSelection({ x: p.x, y: p.y, width: 0, height: 0 });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (submitting || event.button !== 0 || scrollPhaseRef.current !== 'idle') return;
    const p = point(event);
    setCursor(p);
    setPanel(null);
    setScreensOpen(false);
    setAudioPanelOpen(false);
    if (ocrOpen) closeOcr();
    if (recordPhase !== 'idle') {
      // The selection is locked while recording. The hand tool is click-through
      // and never reaches this handler; drawing tools only affect annotations.
      if (
        recordPhase !== 'recording' ||
        !selection ||
        tool === 'move' ||
        !pointInRect(p, selection)
      ) {
        return;
      }
    } else {
      if (lassoPending) {
        beginSelection(p, event);
        return;
      }
      if (!selection || selection.width < 4 || selection.height < 4) {
        if (hoverWindow && selectionMode !== 'lasso') {
          event.currentTarget.setPointerCapture(event.pointerId);
          windowClickRef.current = { start: p, rect: hoverWindow.rect, pointerId: event.pointerId };
          return;
        }
        beginSelection(p, event);
        return;
      }

      const handle = selectionShape === 'lasso' ? null : handleAt(p, selection);
      if (handle) {
        event.currentTarget.setPointerCapture(event.pointerId);
        setResize({ handle, initial: selection });
        return;
      }

      if (!pointInRect(p, selection)) {
        // A remembered region can be tiny or stale. With no markup yet, dragging
        // outside it should start a fresh selection instead of doing nothing.
        if (!annotations.length) beginSelection(p, event);
        return;
      }
      if (tool === 'move') {
        event.currentTarget.setPointerCapture(event.pointerId);
        setMoveDrag({ start: p, initial: selection });
        return;
      }
    }
    if (tool === 'text') {
      setCursor(p);
      return;
    }
    if (tool === 'step') {
      const radius = Math.max(11, Math.min(18, stroke * 3));
      const margin = radius + 2;
      const x =
        selection.width > margin * 2
          ? clamp(p.x, selection.x + margin, selection.x + selection.width - margin)
          : selection.x + selection.width / 2;
      const y =
        selection.height > margin * 2
          ? clamp(p.y, selection.y + margin, selection.y + selection.height - margin)
          : selection.y + selection.height / 2;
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
    if (tool === 'eraser') {
      event.currentTarget.setPointerCapture(event.pointerId);
      erasing.current = true;
      eraseSnapshot.current = null;
      eraseAt(p);
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    const start = clampToRect(p, selection);
    annotationStart.current = start;
    if (tool === 'pen' || tool === 'marker') {
      setDraft({ id: uid(), type: 'path', tool, points: [start], color, width: stroke });
    } else if (tool === 'blur') {
      setDraft({
        id: uid(),
        type: 'shape',
        shape: 'rect',
        start,
        end: start,
        color: '#1e90ff',
        width: 2,
        dashed: true
      });
    } else {
      setDraft({ id: uid(), type: 'shape', shape: tool, start, end: start, color, width: stroke });
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const p = point(event);
    setCursor(p);
    const pendingWindow = windowClickRef.current;
    if (pendingWindow) {
      if (Math.hypot(p.x - pendingWindow.start.x, p.y - pendingWindow.start.y) > 4) {
        windowClickRef.current = null;
        beginSelection(pendingWindow.start, event);
        setSelection(relativeRectFree(pendingWindow.start, p));
      }
      return;
    }
    if (lassoDrawing) {
      if ((event.buttons & 1) === 0) return;
      const last = lassoPoints[lassoPoints.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 1.5) {
        const next = [...lassoPoints, p];
        setLassoPoints(next);
        setSelection(pointsBBox(next));
      }
      return;
    }
    if (selectionDrag) {
      const rect = relativeRectFree(selectionDrag.start, {
        x: event.clientX,
        y: event.clientY
      });
      setSelection(rect);
      if (init) {
        api.capture.shareSelection({
          originDisplayId: init.display.id,
          globalRect: {
            x: init.display.bounds.x + rect.x,
            y: init.display.bounds.y + rect.y,
            width: rect.width,
            height: rect.height
          },
          shape: selectionMode === 'ellipse' ? 'ellipse' : 'rect',
          active: true
        });
      }
      return;
    }
    if (recordPhase === 'idle' && scrollPhase === 'idle' && !selection && !lassoPending && init) {
      const probe = windowProbeRef.current;
      const now = performance.now();
      if (now - probe.at > 140) {
        probe.at = now;
        const seq = ++probe.seq;
        void api.capture
          .windowAtPoint({
            x: init.display.bounds.x + p.x,
            y: init.display.bounds.y + p.y
          })
          .then((info: WindowCaptureInfo | null) => {
            if (windowProbeRef.current.seq !== seq) return;
            if (!info?.bounds) {
              setHoverWindow(null);
              return;
            }
            setHoverWindow({
              title: info.title,
              appName: info.appName,
              rect: {
                x: info.bounds.x - init.display.bounds.x,
                y: info.bounds.y - init.display.bounds.y,
                width: info.bounds.width,
                height: info.bounds.height
              }
            });
          })
          .catch(() => undefined);
      }
    } else if (hoverWindow && selection) {
      setHoverWindow(null);
    }
    if (moveDrag) {
      const initial = moveDrag.initial;
      setSelection({
        x: clamp(initial.x + p.x - moveDrag.start.x, 0, Math.max(0, viewport.width - initial.width)),
        y: clamp(initial.y + p.y - moveDrag.start.y, 0, Math.max(0, viewport.height - initial.height)),
        width: initial.width,
        height: initial.height
      });
      return;
    }
    if (resize && selection) {
      setSelection(resizeSelection(resize.handle, resize.initial, p, viewport));
      return;
    }
    if (erasing.current) {
      eraseAt(p);
      return;
    }
    if (!annotationStart.current || !selection) return;
    const start = annotationStart.current;
    const current = clampToRect(p, selection);
    if (tool === 'pen' || tool === 'marker') {
      setDraft((value) =>
        value && value.type === 'path' ? { ...value, points: [...value.points, current] } : value
      );
      return;
    }
    setDraft((value) => (value && value.type === 'shape' ? { ...value, start, end: current } : value));
  };

  const finishPointerAt = async (clientX: number, clientY: number) => {
    const p = {
      x: clamp(clientX, 0, window.innerWidth),
      y: clamp(clientY, 0, window.innerHeight)
    };
    if (windowClickRef.current) {
      const pending = windowClickRef.current;
      windowClickRef.current = null;
      setHoverWindow(null);
      setSelection(pending.rect);
      setSelectionShape('rect');
      setSelectionMode('rect');
      setLassoPoints([]);
      setAnnotations([]);
      setPast([]);
      setFuture([]);
      setDraft(null);
      setPanel(null);
      setTool('move');
      return;
    }
    if (erasing.current) {
      erasing.current = false;
      eraseSnapshot.current = null;
      return;
    }
    if (lassoDrawing) {
      const next = [...lassoPoints, p];
      setLassoDrawing(false);
      setLassoPoints(next);
      const bbox = pointsBBox(next);
      if (next.length < 3 || bbox.width < 8 || bbox.height < 8) {
        setSelection(null);
        setLassoPoints([]);
      } else {
        setSelection(bbox);
        setSelectionShape('lasso');
        setTool('move');
        setPanel(null);
      }
      return;
    }
    if (selectionDrag) {
      api.capture.shareSelection(null);
      const end = { x: clientX, y: clientY };
      const rect = relativeRectFree(selectionDrag.start, end);
      setSelectionDrag(null);
      if (rect.width < 8 || rect.height < 8) setSelection(null);
      else {
        setSelection(rect);
        setSelectionShape(selectionMode);
        setTool('move');
        setPanel(null);
      }
      return;
    }
    if (moveDrag) {
      setMoveDrag(null);
      return;
    }
    if (resize) {
      setResize(null);
      return;
    }
    const start = annotationStart.current;
    annotationStart.current = null;
    if (!start || !selection || !draft) return;
    const current = clampToRect(p, selection);
    if (tool === 'blur') {
      const rect = normalizeRect(start, current);
      setDraft(null);
      if (rect.width >= 8 && rect.height >= 8) await applyPixelate(rect);
      return;
    }
    if (draft.type === 'path') {
      if (draft.points.length < 2) {
        setDraft(null);
        return;
      }
      commit({ ...draft, points: [...draft.points, current] });
      return;
    }
    if (draft.type === 'shape') {
      const rect = normalizeRect(draft.start, current);
      if (Math.max(rect.width, rect.height) < 3) {
        setDraft(null);
        return;
      }
      commit({ ...draft, end: current });
    }
  };

  useEffect(() => {
    const onPointerUp = (event: PointerEvent) => {
      if (
        selectionDrag ||
        resize ||
        moveDrag ||
        annotationStart.current ||
        erasing.current ||
        lassoDrawing ||
        windowClickRef.current
      ) {
        void finishPointerAt(event.clientX, event.clientY);
      }
    };
    window.addEventListener('pointerup', onPointerUp);
    return () => window.removeEventListener('pointerup', onPointerUp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionDrag, resize, moveDrag, draft, tool, selection, lassoDrawing, lassoPoints]);

  const commit = (annotation: Annotation) => {
    setPast((value) => [...value, annotations].slice(-40));
    setFuture([]);
    setAnnotations((value) => [...value, annotation]);
    setDraft(null);
  };

  const undo = () => {
    if (!past.length) return;
    const previous = past[past.length - 1];
    setPast((value) => value.slice(0, -1));
    setFuture((value) => [annotations, ...value]);
    setAnnotations(previous);
    setDraft(null);
  };

  const redo = () => {
    if (!future.length) return;
    const next = future[0];
    setFuture((value) => value.slice(1));
    setPast((value) => [...value, annotations]);
    setAnnotations(next);
    setDraft(null);
  };

  const clearMarkup = () => {
    if (!annotations.length) return;
    setPast((value) => [...value, annotations]);
    setFuture([]);
    setAnnotations([]);
    setDraft(null);
    setTextEditor(null);
  };

  const applyPixelate = async (rect: SelectionRect): Promise<void> => {
    if (recordPhaseRef.current === 'recording') {
      // Let React clear the dashed draft rectangle from the overlay before
      // grabbing the live frame; otherwise it would be baked into the patch.
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
      });
      const dataUrl = pipelineRef.current?.createLivePatch(rect);
      if (!dataUrl) {
        addRecordWarning('Live pixelate could not read the current frame. Try again.');
        return;
      }
      try {
        const patchImage = new Image();
        await new Promise<void>((resolve, reject) => {
          patchImage.onload = () => resolve();
          patchImage.onerror = () => reject(new Error('Could not create the live pixelated patch'));
          patchImage.src = dataUrl;
        });
        commit({
          id: uid(),
          type: 'patch',
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          image: patchImage,
          dataUrl
        });
      } catch (reason) {
        addRecordWarning(errorMessage(reason));
      }
      return;
    }
    if (!image) return;
    try {
      const source = document.createElement('canvas');
      source.width = image.naturalWidth;
      source.height = image.naturalHeight;
      const ctx = source.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(image, 0, 0);
      ctx.save();
      ctx.scale(image.naturalWidth / viewport.width, image.naturalHeight / viewport.height);
      for (const annotation of annotations) drawAnnotation(ctx, annotation);
      ctx.restore();
      const sx = image.naturalWidth / viewport.width;
      const sy = image.naturalHeight / viewport.height;
      const physical = {
        x: rect.x * sx,
        y: rect.y * sy,
        width: rect.width * sx,
        height: rect.height * sy
      };
      const block = Math.max(6, Math.round(Math.min(physical.width, physical.height) / 14));
      const small = document.createElement('canvas');
      small.width = Math.max(1, Math.ceil(physical.width / block));
      small.height = Math.max(1, Math.ceil(physical.height / block));
      const smallCtx = small.getContext('2d');
      if (!smallCtx) return;
      smallCtx.imageSmoothingEnabled = true;
      smallCtx.drawImage(source, physical.x, physical.y, physical.width, physical.height, 0, 0, small.width, small.height);
      const patch = document.createElement('canvas');
      patch.width = Math.max(1, Math.round(physical.width));
      patch.height = Math.max(1, Math.round(physical.height));
      const patchCtx = patch.getContext('2d');
      if (!patchCtx) return;
      patchCtx.imageSmoothingEnabled = false;
      patchCtx.drawImage(small, 0, 0, small.width, small.height, 0, 0, patch.width, patch.height);
      const dataUrl = patch.toDataURL('image/png');
      const patchImage = new Image();
      await new Promise<void>((resolve, reject) => {
        patchImage.onload = () => resolve();
        patchImage.onerror = () => reject(new Error('Could not create the pixelated patch'));
        patchImage.src = dataUrl;
      });
      commit({
        id: uid(),
        type: 'patch',
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        image: patchImage,
        dataUrl
      });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const pendingText = (): TextAnnotation | null => {
    if (!textEditor || !textEditor.value.trim() || !init) return null;
    return {
      id: uid(),
      type: 'text',
      x: textEditor.x,
      y: textEditor.y,
      text: textEditor.value,
      color,
      fontSize,
      fontFamily: init.settings.editor.fontFamily
    };
  };

  const commitText = () => {
    if (!textEditor) return;
    if (cancelTextRef.current) {
      cancelTextRef.current = false;
      setTextEditor(null);
      return;
    }
    const extra = pendingText();
    setTextEditor(null);
    if (extra) commit(extra);
  };

  const renderAnnotatedCrop = useCallback(
    async (
      extra?: Annotation,
      options?: { clean?: boolean }
    ): Promise<{ dataUrl: string; width: number; height: number }> => {
      if (!image || !selection) throw new Error('Select an area first');
      const scaleXRatio = image.naturalWidth / viewport.width;
      const scaleYRatio = image.naturalHeight / viewport.height;
      const outputWidth = Math.max(1, Math.round(selection.width * scaleXRatio));
      const outputHeight = Math.max(1, Math.round(selection.height * scaleYRatio));
      const crossesDisplays =
        selection.x < -0.5 ||
        selection.y < -0.5 ||
        selection.x + selection.width > viewport.width + 0.5 ||
        selection.y + selection.height > viewport.height + 0.5;
      if (crossesDisplays && init && selectionShape !== 'lasso') {
        const canvas = document.createElement('canvas');
        canvas.width = outputWidth;
        canvas.height = outputHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not prepare the image');
        ctx.imageSmoothingEnabled = true;
        if (options?.clean) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outputWidth, outputHeight);
        }
        const selectionGlobalX = init.display.bounds.x + selection.x;
        const selectionGlobalY = init.display.bounds.y + selection.y;
        const scaleXOut = outputWidth / selection.width;
        const scaleYOut = outputHeight / selection.height;
        ctx.save();
        if (selectionShape === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(outputWidth / 2, outputHeight / 2, outputWidth / 2, outputHeight / 2, 0, 0, Math.PI * 2);
          ctx.clip();
        }
        for (const display of init.displays) {
          const left = Math.max(selectionGlobalX, display.bounds.x);
          const top = Math.max(selectionGlobalY, display.bounds.y);
          const right = Math.min(selectionGlobalX + selection.width, display.bounds.x + display.bounds.width);
          const bottom = Math.min(selectionGlobalY + selection.height, display.bounds.y + display.bounds.height);
          if (right <= left || bottom <= top) continue;
          let sourceImage: HTMLImageElement = image;
          let sourceDisplay = display;
          if (display.id !== init.display.id) {
            const fetched = await api.capture.displayImage(display.id);
            sourceDisplay = fetched.display;
            sourceImage = await loadOverlayImage(fetched.dataUrl);
          }
          const sourceScaleX = sourceImage.naturalWidth / Math.max(1, sourceDisplay.bounds.width);
          const sourceScaleY = sourceImage.naturalHeight / Math.max(1, sourceDisplay.bounds.height);
          ctx.drawImage(
            sourceImage,
            (left - sourceDisplay.bounds.x) * sourceScaleX,
            (top - sourceDisplay.bounds.y) * sourceScaleY,
            (right - left) * sourceScaleX,
            (bottom - top) * sourceScaleY,
            (left - selectionGlobalX) * scaleXOut,
            (top - selectionGlobalY) * scaleYOut,
            (right - left) * scaleXOut,
            (bottom - top) * scaleYOut
          );
        }
        ctx.restore();
        if (!options?.clean) {
          ctx.save();
          if (selectionShape === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(outputWidth / 2, outputHeight / 2, outputWidth / 2, outputHeight / 2, 0, 0, Math.PI * 2);
            ctx.clip();
          }
          ctx.scale(scaleXOut, scaleYOut);
          ctx.translate(-selection.x, -selection.y);
          for (const annotation of annotations) drawAnnotation(ctx, annotation);
          if (extra) drawAnnotation(ctx, extra);
          ctx.restore();
        }
        if (!options?.clean && init.settings.capture.includeCursor) {
          const localX = (cursor.x - selection.x) * scaleXOut;
          const localY = (cursor.y - selection.y) * scaleYOut;
          if (localX >= 0 && localY >= 0 && localX < outputWidth && localY < outputHeight) {
            drawCursor(ctx, localX, localY, Math.max(1, scaleXOut));
          }
        }
        return { dataUrl: canvas.toDataURL('image/png'), width: outputWidth, height: outputHeight };
      }
      const canvas = document.createElement('canvas');
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not prepare the image');
      ctx.imageSmoothingEnabled = true;
      if (options?.clean) {
        // OCR reads the original pixels. A white base keeps transparent
        // ellipse/lasso crops from confusing the recognizer.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outputWidth, outputHeight);
      }
      ctx.save();
      if (selectionShape === 'ellipse') {
        ctx.beginPath();
        ctx.ellipse(outputWidth / 2, outputHeight / 2, outputWidth / 2, outputHeight / 2, 0, 0, Math.PI * 2);
        ctx.clip();
      } else if (selectionShape === 'lasso' && lassoPoints.length > 2) {
        const sx = outputWidth / selection.width;
        const sy = outputHeight / selection.height;
        ctx.beginPath();
        lassoPoints.forEach((item, index) => {
          const x = (item.x - selection.x) * sx;
          const y = (item.y - selection.y) * sy;
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.clip();
      }
      ctx.drawImage(
        image,
        selection.x * scaleXRatio,
        selection.y * scaleYRatio,
        selection.width * scaleXRatio,
        selection.height * scaleYRatio,
        0,
        0,
        outputWidth,
        outputHeight
      );
      ctx.scale(outputWidth / selection.width, outputHeight / selection.height);
      ctx.translate(-selection.x, -selection.y);
      if (!options?.clean) {
        for (const annotation of annotations) drawAnnotation(ctx, annotation);
        if (extra) drawAnnotation(ctx, extra);
      }
      ctx.restore();
      if (!options?.clean && init?.settings.capture.includeCursor) {
        const localX = (cursor.x - selection.x) * (outputWidth / selection.width);
        const localY = (cursor.y - selection.y) * (outputHeight / selection.height);
        if (localX >= 0 && localY >= 0 && localX < outputWidth && localY < outputHeight) {
          drawCursor(ctx, localX, localY, Math.max(1, outputWidth / selection.width));
        }
      }
      return { dataUrl: canvas.toDataURL('image/png'), width: outputWidth, height: outputHeight };
    },
    [annotations, cursor.x, cursor.y, image, init, lassoPoints, selection, selectionShape, viewport]
  );

  const runOcr = useCallback(
    async (language: string) => {
      if (!image || !selection || submitting) return;
      const runId = ocrRunRef.current + 1;
      ocrRunRef.current = runId;
      setOcrOpen(true);
      setOcrPhase('recognizing');
      setOcrError(null);
      setOcrNotice(null);
      setOcrSavedPath(null);
      setOcrCopied(false);
      try {
        const rendered = await renderAnnotatedCrop(undefined, { clean: true });
        const result = await api.ocr.recognize({
          dataUrl: rendered.dataUrl,
          language: language || undefined
        });
        if (ocrRunRef.current !== runId) return;
        setOcrText(result.text);
        setOcrActualLanguage({ tag: result.language, name: result.languageName });
        setOcrPhase('ready');
        if (!result.text.trim()) {
          setOcrNotice('No text found in this area. Try a larger or sharper selection, or pick another language.');
        }
      } catch (error) {
        if (ocrRunRef.current !== runId) return;
        setOcrPhase('error');
        setOcrError(errorMessage(error));
      }
    },
    [image, renderAnnotatedCrop, selection, submitting]
  );

  const openOcr = useCallback(() => {
    if (!selection) return;
    cancelTextRef.current = true;
    setTextEditor(null);
    setPanel(null);
    setAudioPanelOpen(false);
    setScreensOpen(false);
    setTool('move');
    setLassoPending(false);
    void loadOcrLanguages();
    void runOcr(ocrLanguage);
  }, [loadOcrLanguages, ocrLanguage, runOcr, selection]);

  const copyOcrText = useCallback(async () => {
    if (!ocrText.trim()) return;
    try {
      await api.ocr.copyText(ocrText);
      setOcrCopied(true);
      setOcrNotice(null);
      window.setTimeout(() => setOcrCopied(false), 1800);
    } catch (error) {
      setOcrNotice(errorMessage(error));
    }
  }, [ocrText]);

  const saveOcrText = useCallback(async () => {
    if (!ocrText.trim() || ocrSaving) return;
    setOcrSaving(true);
    setOcrNotice(null);
    try {
      const result = await api.ocr.saveText({ text: ocrText });
      if (!result.canceled && result.path) setOcrSavedPath(result.path);
    } catch (error) {
      setOcrNotice(errorMessage(error));
    } finally {
      setOcrSaving(false);
    }
  }, [ocrSaving, ocrText]);

  const openOcrLanguageSettings = useCallback(async () => {
    const opened = await api.ocr.openLanguageSettings().catch(() => false);
    if (!opened) {
      setOcrNotice('Open Windows Settings > Time & language > Language & region to add an OCR language.');
    }
  }, []);

  const confirmInline = useCallback(
    async (action: CaptureAction) => {
      if (!init || !image || !selection || submitting) return;
      setSubmitting(true);
      try {
        const extra = pendingText();
        const rendered = await renderAnnotatedCrop(extra ?? undefined);
        await api.capture.confirm({
          sessionId: init.sessionId,
          displayId: init.display.id,
          action,
          width: rendered.width,
          height: rendered.height,
          dataUrl: rendered.dataUrl,
          selection
        });
      } catch (reason) {
        setSubmitting(false);
        setError(errorMessage(reason));
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [color, fontSize, image, init, selection, submitting, renderAnnotatedCrop, textEditor]
  );

  const updateRecordPhase = useCallback((next: RecordingPhase) => {
    recordPhaseRef.current = next;
    setRecordPhase(next);
  }, []);

  const setNativeInteractive = useCallback((interactive: boolean) => {
    if (nativeInteractiveRef.current === interactive) return;
    nativeInteractiveRef.current = interactive;
    api.capture.setInteractive(interactive);
  }, []);

  const addRecordWarning = useCallback((message: string) => {
    setRecordWarnings((current) =>
      current.includes(message) ? current : [...current, message].slice(-4)
    );
  }, []);

  const nextPaint = () =>
    new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });

  const refreshAudioPanel = useCallback(
    async (allow = false) => {
      setDevicesLoading(true);
      setDeviceError(null);
      try {
        const [report, devicesModule] = await Promise.all([
          api.recording.permissions(),
          import('../lib/recording-devices')
        ]);
        setPermissionReport(report);
        if (allow) {
          await api.recording.requestMicrophoneAccess();
          await devicesModule.probeMicrophone();
          await api.recording.markPermission('microphone', true).catch((reason) => {
            api.app.log('warn', 'Could not save microphone permission state', {
              error: errorMessage(reason)
            });
          });
        }
        const list = await devicesModule.listRecordingDevices();
        setDevices(list);
        if (
          micDeviceId &&
          list.labelsVisible &&
          !list.inputs.some((device) => device.deviceId === micDeviceId)
        ) {
          setMicDeviceId('');
          setMicDeviceLabel('');
        }
      } catch (error) {
        const message = errorMessage(error);
        api.app.log('warn', allow ? 'Microphone access probe failed' : 'Could not list recording devices', {
          error: message
        });
        if (allow) {
          await api.recording.markPermission('microphone', false).catch(() => undefined);
        }
        setDeviceError(message);
      } finally {
        setDevicesLoading(false);
      }
    },
    [micDeviceId]
  );

  const toggleAudioPanel = useCallback(() => {
    setAudioPanelOpen((current) => {
      const next = !current;
      if (next) void refreshAudioPanel(false);
      return next;
    });
    setPanel(null);
  }, [refreshAudioPanel]);

  const allowAudioDevices = useCallback(() => {
    void refreshAudioPanel(true);
  }, [refreshAudioPanel]);

  const openRecordingPrivacy = useCallback(
    async (kind: RecordingPermissionKind) => {
      const opened = await api.recording.openPrivacySettings(kind).catch(() => false);
      if (!opened) {
        addRecordWarning(
          'Open your operating system sound and privacy settings manually, allow Snapleaf, then try again.'
        );
      }
    },
    [addRecordWarning]
  );

  const chooseMicDevice = useCallback(
    (deviceId: string) => {
      const device = devices?.inputs.find((item) => item.deviceId === deviceId);
      setMicDeviceId(deviceId);
      setMicDeviceLabel(device?.label ?? '');
      if (recordPhaseRef.current === 'recording' || recordPhaseRef.current === 'paused') {
        void pipelineRef.current?.switchMicrophone(deviceId).then((result) => {
          if (!result.ok) addRecordWarning(`Microphone switch failed: ${result.error ?? 'unknown error'}`);
        });
      }
    },
    [addRecordWarning, devices?.inputs]
  );

  const startRecording = useCallback(async () => {
    if (!selection || selection.width < 32 || selection.height < 32) {
      setRecordIssue({ message: 'Select an area first, then press Record.' });
      return;
    }
    if (recordPhaseRef.current !== 'idle' || scrollPhaseRef.current !== 'idle' || submitting) return;
    const recordingSettings = initial.settings.recording;
    const settings = recordingSettings;
    const container = recordingContainerFor(settings.format);
    const output = recordingOutputFor(settings.format);
    const region: RecordingRegion = {
      displayId: init?.display.id ?? initial.display.id,
      displayLabel: init?.display.label ?? initial.display.label,
      scaleFactor: init?.display.scaleFactor ?? initial.display.scaleFactor,
      x: Math.round(selection.x),
      y: Math.round(selection.y),
      width: Math.round(selection.width),
      height: Math.round(selection.height)
    };
    setAudioPanelOpen(false);
    setPanel(null);
    setScreensOpen(false);
    closeOcr();
    // Video tracks are rectangular; record the selection's bounding rectangle
    // even if the screenshot selection was an ellipse or lasso.
    setSelectionShape('rect');
    setLassoPoints([]);
    setLassoPending(false);
    setRecordIssue(null);
    setRecordWarnings([]);
    setRecordNotice(null);
    setRecordResult(null);
    recordResultRef.current = null;
    setRecordSavedPath(null);
    setRecordElapsed(0);
    setRecordLevel(0);
    setRecordGifProgress(null);
    setRecordGifStatus(null);
    recordGifAbortRef.current?.abort();
    recordGifAbortRef.current = null;
    recordGifBytesRef.current = null;
    updateRecordPhase('starting');
    setNativeInteractive(true);
    let begun = false;
    try {
      await api.recording.begin({
        region,
        format: container,
        output,
        fps: settings.fps,
        audioSource,
        microphoneId: micDeviceId,
        microphoneLabel: micDeviceLabel
      });
      begun = true;
      const [report, pipelineModule] = await Promise.all([
        api.recording.permissions(),
        import('../lib/recording-pipeline')
      ]);
      setPermissionReport(report);
      const pipeline = new pipelineModule.RecordingPipeline({
        region,
        display: init?.display ?? initial.display,
        format: container,
        quality: settings.quality,
        fps: settings.fps,
        audioSource,
        microphoneId: micDeviceId,
        microphoneLabel: micDeviceLabel,
        systemAudio: report.systemAudio,
        platform: report.platform,
        cameraBubble: recordingSettings.cameraBubble,
        cameraPosition: recordingSettings.cameraPosition,
        cursorEmphasis: recordingSettings.cursorEmphasis,
        clickHighlights: recordingSettings.clickHighlights,
        onMicrophonePermission: async () => {
          await api.recording.requestMicrophoneAccess();
        },
        onWarning: addRecordWarning,
        onCaptureEnded: (reason) => stopRecordingRef.current(reason),
        onFailure: (message) => {
          setRecordIssue({ message });
          stopRecordingRef.current();
        },
        onTick: (elapsedMs, level) => {
          setRecordElapsed(elapsedMs);
          setRecordLevel(level);
        }
      });
      pipelineRef.current = pipeline;
      const prepared = await pipeline.prepare();
      if (prepared.warnings.length) {
        prepared.warnings.forEach((warning) => addRecordWarning(warning));
      }
      await api.recording.markPermission('screen', true).catch(() => undefined);
      if (prepared.microphoneCaptured) {
        await api.recording.markPermission('microphone', true).catch(() => undefined);
      }
      if (recordMuted) pipeline.setMuted(true);
      api.capture.setRecordingMode(true);
      api.capture.setRecordingAnnotations(true);
      setTool('move');
      updateRecordPhase('recording');
      await nextPaint();
      // Let the transparent recording hole replace the frozen screenshot and
      // its handles before the encoder receives its first frame.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 150));
      pipeline.start();
    } catch (error) {
      const pipeline = pipelineRef.current;
      pipelineRef.current = null;
      await pipeline?.dispose();
      if (begun) {
        api.capture.setRecordingMode(false);
        api.capture.setRecordingAnnotations(false);
        await api.recording.discard().catch(() => undefined);
      }
      updateRecordPhase('idle');
      setNativeInteractive(true);
      setRecordIssue({
        message: errorMessage(error),
        permission: /permission|denied|notallowed|screen recording/i.test(errorMessage(error))
          ? 'screen'
          : undefined
      });
    }
  }, [
    addRecordWarning,
    audioSource,
    closeOcr,
    initial.display,
    initial.settings.recording,
    init?.display,
    micDeviceId,
    micDeviceLabel,
    recordMuted,
    selection,
    setNativeInteractive,
    submitting,
    updateRecordPhase
  ]);

  const toggleRecordMuted = useCallback(() => {
    setRecordMuted((current) => {
      const next = !current;
      pipelineRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const toggleRecordPause = useCallback(() => {
    const pipeline = pipelineRef.current;
    if (!pipeline) return;
    if (recordPhaseRef.current === 'paused') {
      if (pipeline.resume()) {
        updateRecordPhase('recording');
      } else {
        addRecordWarning('This recorder could not resume. Stop and start a new recording.');
      }
      return;
    }
    if (recordPhaseRef.current !== 'recording') return;
    if (pipeline.pause()) {
      setRecordLevel(0);
      updateRecordPhase('paused');
    } else {
      addRecordWarning('This recorder does not support pausing. Stop and start a new recording.');
    }
  }, [addRecordWarning, updateRecordPhase]);

  const stopRecording = useCallback(
    async (reason?: string) => {
      if (recordPhaseRef.current !== 'recording' && recordPhaseRef.current !== 'paused') return;
      updateRecordPhase('stopping');
      setAudioPanelOpen(false);
      setNativeInteractive(true);
      const pipeline = pipelineRef.current;
      if (!pipeline) {
        updateRecordPhase('idle');
        setRecordIssue({ message: 'The recording pipeline is no longer available.' });
        return;
      }
      try {
        const finishRequest = await pipeline.stop();
        pipelineRef.current = null;
        const result = await api.recording.finish(finishRequest);
        recordResultRef.current = result;
        setRecordResult(result);
        setRecordSavedPath(result.savedPath ?? null);
        setRecordNotice(reason ?? null);
        setRecordMuted(false);
        setRecordGifProgress(null);
        setRecordGifStatus(null);
        recordGifAbortRef.current?.abort();
        recordGifAbortRef.current = null;
        recordGifBytesRef.current = null;
        setTool('move');
        api.capture.setRecordingMode(false);
        api.capture.setRecordingAnnotations(false);
        updateRecordPhase('ready');
        if (finishRequest.audioActive) {
          await api.recording.markPermission('microphone', true).catch(() => undefined);
        }
      } catch (error) {
        pipelineRef.current = null;
        await api.recording.discard().catch(() => undefined);
        api.capture.setRecordingMode(false);
        api.capture.setRecordingAnnotations(false);
        updateRecordPhase('idle');
        setRecordIssue({ message: errorMessage(error) });
      }
    },
    [setNativeInteractive, updateRecordPhase]
  );

  stopRecordingRef.current = (reason?: string) => {
    void stopRecording(reason);
  };

  const downloadRecording = useCallback(async () => {
    if (!recordResultRef.current || recordSaving) return;
    setRecordSaving(true);
    try {
      const result = await api.recording.save();
      if (!result.canceled && result.path) {
        setRecordSavedPath(result.path);
        setRecordResult((current) =>
          current ? { ...current, savedPath: result.path } : current
        );
      }
    } catch (error) {
      setRecordIssue({ message: errorMessage(error) });
    } finally {
      setRecordSaving(false);
    }
  }, [recordSaving]);

  /**
   * Convert the finished video to a silent animated GIF in the renderer, then
   * ask main for a Save dialog. The converted bytes are cached so Download
   * again does not re-encode a one-minute recording.
   */
  const downloadGif = useCallback(async () => {
    const result = recordResultRef.current;
    if (!result || recordSaving) return;
    setRecordIssue(null);
    if (result.durationMs > GIF_MAX_DURATION_MS) {
      addRecordWarning('GIF includes only the first 60 seconds of this recording.');
    }
    setRecordSaving(true);
    const controller = new AbortController();
    recordGifAbortRef.current = controller;
    setRecordGifProgress(0);
    setRecordGifStatus('Preparing the GIF…');
    try {
      let bytes =
        recordGifBytesRef.current?.id === result.id ? recordGifBytesRef.current.bytes : null;
      if (!bytes) {
        const file = await api.recording.read();
        const { convertRecordingToGif } = await import('../lib/gif-export');
        const converted = await convertRecordingToGif({
          file,
          durationMs: result.durationMs,
          width: result.width,
          height: result.height,
          signal: controller.signal,
          onProgress: (progress) => setRecordGifProgress(progress),
          onStatus: (status) => setRecordGifStatus(status)
        });
        bytes = converted.bytes;
        recordGifBytesRef.current = { id: result.id, bytes };
      }
      if (controller.signal.aborted) return;
      setRecordGifStatus('Choose where to save the GIF…');
      const saved = await api.recording.saveGif(bytes.slice().buffer);
      if (!saved.canceled && saved.path) {
        setRecordSavedPath(saved.path);
        setRecordResult((current) =>
          current ? { ...current, savedPath: saved.path } : current
        );
      }
    } catch (error) {
      if ((error as { name?: string })?.name !== 'GifExportCancelled') {
        setRecordIssue({ message: errorMessage(error) });
      }
    } finally {
      setRecordSaving(false);
      setRecordGifProgress(null);
      setRecordGifStatus(null);
      if (recordGifAbortRef.current === controller) recordGifAbortRef.current = null;
    }
  }, [addRecordWarning, recordSaving]);

  const discardFinishedRecording = useCallback(async () => {
    recordGifAbortRef.current?.abort();
    recordGifAbortRef.current = null;
    recordGifBytesRef.current = null;
    setRecordGifProgress(null);
    setRecordGifStatus(null);
    await api.recording.discard().catch(() => undefined);
    recordResultRef.current = null;
    setRecordResult(null);
    setRecordSavedPath(null);
    setRecordWarnings([]);
    setRecordNotice(null);
    setRecordIssue(null);
    setRecordMuted(false);
    api.capture.setRecordingMode(false);
    api.capture.setRecordingAnnotations(false);
    updateRecordPhase('idle');
    setNativeInteractive(true);
  }, [setNativeInteractive, updateRecordPhase]);

  const updateScrollPhase = useCallback((next: ScrollPhase) => {
    scrollPhaseRef.current = next;
    setScrollPhase(next);
  }, []);

  const startScrollCapture = useCallback(async () => {
    if (!init || !selection || selection.width < 32 || selection.height < 32) {
      setScrollIssue('Select a larger area before starting a full-page capture.');
      return;
    }
    if (recordPhaseRef.current !== 'idle' || scrollPhaseRef.current !== 'idle' || submitting) return;
    setAudioPanelOpen(false);
    setPanel(null);
    setScreensOpen(false);
    setTextEditor(null);
    closeOcr();
    scrollAutoTokenRef.current += 1;
    if (scrollAutoTimerRef.current !== null) {
      window.clearTimeout(scrollAutoTimerRef.current);
      scrollAutoTimerRef.current = null;
    }
    setScrollAutoStarting(false);
    setScrollIssue(null);
    setScrollBroken(false);
    setRecordIssue(null);
    setRecordWarnings([]);
    setRecordNotice(null);
    setScrollFrames(0);
    setScrollHeight(0);
    setScrollAuto(false);
    setScrollStatus('Preparing full-page capture…');
    setTool('move');
    updateScrollPhase('capturing');
    api.capture.setRecordingMode(true);
    setNativeInteractive(false);
    try {
      await nextPaint();
      await new Promise<void>((resolve) => window.setTimeout(resolve, 80));
      const module = await import('../lib/scroll-capture');
      if ((scrollPhaseRef.current as ScrollPhase) !== 'capturing') return;
      const session = new module.ScrollCaptureSession({
        displayId: init.display.id,
        region: {
          x: Math.round(selection.x),
          y: Math.round(selection.y),
          width: Math.round(selection.width),
          height: Math.round(selection.height)
        },
        onProgress: (progress) => {
          setScrollFrames(progress.frames);
          setScrollHeight(progress.height);
          setScrollStatus(progress.status);
        },
        onError: (message) => {
          setScrollIssue(message);
          setScrollStatus(null);
          setScrollBroken(true);
        }
      });
      scrollRef.current = session;
      session.start();
    } catch (error) {
      setScrollIssue(errorMessage(error));
      setScrollStatus(null);
      api.capture.setRecordingMode(false);
      setNativeInteractive(true);
    }
  }, [closeOcr, init, nextPaint, selection, setNativeInteractive, submitting, updateScrollPhase]);

  const cancelAutoScrollCountdown = useCallback(() => {
    scrollAutoTokenRef.current += 1;
    if (scrollAutoTimerRef.current !== null) {
      window.clearTimeout(scrollAutoTimerRef.current);
      scrollAutoTimerRef.current = null;
    }
    setScrollAutoStarting(false);
  }, []);

  const startScrollAuto = useCallback(() => {
    if (!init || !selection || scrollPhaseRef.current !== 'capturing' || scrollAuto) return;
    cancelAutoScrollCountdown();
    setScrollIssue(null);
    setScrollAutoStarting(true);
    setScrollStatus('Move the pointer into the selected page. Auto-scroll starts in 3 seconds…');
    const token = scrollAutoTokenRef.current;
    scrollAutoTimerRef.current = window.setTimeout(() => {
      scrollAutoTimerRef.current = null;
      if (scrollAutoTokenRef.current !== token || scrollPhaseRef.current !== 'capturing') {
        setScrollAutoStarting(false);
        return;
      }
      void (async () => {
        try {
          const result = await api.capture.startAutoScroll({
            displayId: init.display.id,
            region: {
              x: Math.round(selection.x),
              y: Math.round(selection.y),
              width: Math.round(selection.width),
              height: Math.round(selection.height)
            }
          });
          if (scrollAutoTokenRef.current !== token) {
            await api.capture.stopAutoScroll().catch(() => undefined);
            return;
          }
          if (result.started) {
            setScrollAuto(true);
            setScrollStatus(
              'Auto-scrolling. Keep the pointer inside the selection. Press Finish when the page ends.'
            );
          } else {
            setScrollIssue(result.message ?? 'Automatic scrolling could not start.');
            setScrollStatus(null);
          }
        } catch (error) {
          setScrollIssue(errorMessage(error));
          setScrollStatus(null);
        } finally {
          setScrollAutoStarting(false);
        }
      })();
    }, 3000);
  }, [cancelAutoScrollCountdown, init, scrollAuto, selection]);

  const stopScrollAuto = useCallback(async () => {
    cancelAutoScrollCountdown();
    await api.capture.stopAutoScroll().catch(() => undefined);
    setScrollAuto(false);
    setScrollStatus('Auto-scroll stopped. Keep scrolling manually or press Finish.');
  }, [cancelAutoScrollCountdown]);

  const finishScrollCapture = useCallback(async () => {
    const session = scrollRef.current;
    if (!session || scrollPhaseRef.current === 'finishing' || !init || !selection) return;
    updateScrollPhase('finishing');
    setScrollIssue(null);
    setScrollStatus('Stitching the full page…');
    cancelAutoScrollCountdown();
    await api.capture.stopAutoScroll().catch(() => undefined);
    setScrollAuto(false);
    try {
      const image = await session.finish();
      await api.capture.confirm({
        sessionId: init.sessionId,
        displayId: init.display.id,
        action: 'edit',
        width: image.width,
        height: image.height,
        dataUrl: image.dataUrl,
        selection
      });
      scrollRef.current = null;
    } catch (error) {
      setScrollIssue(errorMessage(error));
      setScrollStatus(null);
      setScrollBroken(true);
      updateScrollPhase('capturing');
    }
  }, [cancelAutoScrollCountdown, init, selection, updateScrollPhase]);

  const cancelScrollCapture = useCallback(async () => {
    if (scrollPhaseRef.current === 'finishing') return;
    const session = scrollRef.current;
    scrollRef.current = null;
    cancelAutoScrollCountdown();
    updateScrollPhase('idle');
    setScrollAuto(false);
    setScrollFrames(0);
    setScrollHeight(0);
    setScrollStatus(null);
    setScrollIssue(null);
    setScrollBroken(false);
    await api.capture.stopAutoScroll().catch(() => undefined);
    if (session) await session.cancel().catch(() => undefined);
    api.capture.setRecordingMode(false);
    setNativeInteractive(true);
  }, [cancelAutoScrollCountdown, setNativeInteractive, updateScrollPhase]);

  useEffect(() => {
    const off = api.capture.onAutoScrollEnded((event) => {
      setScrollAuto(false);
      setScrollStatus(event.reason);
    });
    return off;
  }, []);

  const cancel = useCallback(() => {
    closeOcr();
    api.capture.shareSelection(null);
    if (scrollPhaseRef.current !== 'idle') {
      // The full-page dock handles its own cancel path; do not tear down the
      // whole capture when the user closes a running stitch.
      return;
    }
    if (recordPhaseRef.current === 'recording' || recordPhaseRef.current === 'paused') {
      stopRecordingRef.current();
      return;
    }
    if (recordPhaseRef.current === 'starting' || recordPhaseRef.current === 'stopping') {
      return;
    }
    if (recordPhaseRef.current === 'ready' || recordResultRef.current) {
      void api.recording.discard().catch(() => undefined);
    }
    void api.capture.cancel();
  }, [closeOcr]);

  const redraw = () => {
    closeOcr();
    api.capture.shareSelection(null);
    setSelection(null);
    setSelectionDrag(null);
    setResize(null);
    setMoveDrag(null);
    setLassoDrawing(false);
    setLassoPending(false);
    setLassoPoints([]);
    setAnnotations([]);
    setPast([]);
    setFuture([]);
    setDraft(null);
    setTextEditor(null);
    setPanel(null);
    windowClickRef.current = null;
    setHoverWindow(null);
    annotationStart.current = null;
  };

  const applyFullSelection = useCallback(() => {
    closeOcr();
    setSelection({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    setSelectionShape('rect');
    setTool('move');
    setLassoPoints([]);
    setLassoDrawing(false);
    setLassoPending(false);
    setPanel(null);
    setScreensOpen(false);
    setTextEditor(null);
  }, [closeOcr, viewport.height, viewport.width]);

  const selectFull = useCallback(() => {
    applyFullSelection();
    if (init) {
      void api.capture.selectDisplay(init.display.id, true).catch(() => undefined);
    }
  }, [applyFullSelection, init]);

  // A finished (or in-progress) selection belongs to this display. Release all
  // other monitors so they show the live desktop and accept input again; clear
  // the isolation again if the selection is removed/redrawn.
  const selectionOwnsDisplay = Boolean(
    selection && selection.width >= 8 && selection.height >= 8
  );
  useEffect(() => {
    void api.capture.setDisplayIsolated(selectionOwnsDisplay).catch(() => undefined);
  }, [selectionOwnsDisplay]);

  useEffect(() => {
    const off = api.capture.onSelectDisplay((target) => {
      setFullscreenTargetId(target.fullscreen ? target.displayId : null);
      if (target.displayId === init?.display.id) {
        if (target.fullscreen) applyFullSelection();
        else setScreensOpen(false);
        return;
      }
      if (!target.fullscreen) return;
      // Another display is the full-screen target now, so this overlay must
      // not keep a second active selection or hidden markup around.
      closeOcr();
      setSelection(null);
      setSelectionDrag(null);
      setResize(null);
      setMoveDrag(null);
      setLassoDrawing(false);
      setLassoPending(false);
      setLassoPoints([]);
      setAnnotations([]);
      setPast([]);
      setFuture([]);
      setDraft(null);
      setTextEditor(null);
      setPanel(null);
      setScreensOpen(false);
      annotationStart.current = null;
      erasing.current = false;
      eraseSnapshot.current = null;
    });
    return off;
  }, [applyFullSelection, closeOcr, init?.display.id]);

  const chooseSelectionShape = (shape: SelectionShape) => {
    closeOcr();
    setPanel(null);
    if (shape === 'lasso') {
      setSelectionMode('lasso');
      setLassoPoints([]);
      if (selection) {
        // Keep the current selection visible. The next drag replaces it with a
        // freehand shape, which avoids wiping a rectangle on a single tap.
        setLassoPending(true);
        return;
      }
      setLassoPending(false);
      setSelectionShape('lasso');
      return;
    }
    setLassoPending(false);
    setSelectionMode(shape);
    setSelectionShape(shape);
    setLassoPoints([]);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
      if (typing) {
        if (event.key === 'Escape' && target?.tagName === 'TEXTAREA') {
          event.preventDefault();
          if (target.classList.contains('ocr-text')) {
            closeOcr();
          } else {
            cancelTextRef.current = true;
            setTextEditor(null);
          }
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          commitText();
        }
        return;
      }
      if (scrollPhase !== 'idle') {
        if (event.key === 'Escape' && scrollPhase !== 'finishing') {
          event.preventDefault();
          void cancelScrollCapture();
        }
        return;
      }
      if (recordPhase === 'recording' || recordPhase === 'paused') {
        if (event.key === 'Escape') {
          event.preventDefault();
          stopRecordingRef.current();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'm') {
          event.preventDefault();
          toggleRecordMuted();
          return;
        }
        if (
          event.key === 'Enter' ||
          (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey) ||
          ((event.ctrlKey || event.metaKey) && ['c', 's', 'p'].includes(event.key.toLowerCase()))
        ) {
          event.preventDefault();
          return;
        }
      } else if (recordPhase !== 'idle') {
        if (event.key === 'Escape' && recordPhase === 'ready') {
          event.preventDefault();
          void discardFinishedRecording();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (screensOpen) {
          setScreensOpen(false);
        } else if (textEditor) {
          cancelTextRef.current = true;
          setTextEditor(null);
        } else if (lassoPending) {
          setLassoPending(false);
        } else if (panel) setPanel(null);
        else if (ocrOpen) closeOcr();
        else if (moveDrag) {
          setSelection(moveDrag.initial);
          setMoveDrag(null);
        } else if (selectionDrag) {
          setSelectionDrag(null);
          setSelection(null);
        } else if (draft) {
          setDraft(null);
          annotationStart.current = null;
        } else {
          cancel();
        }
        return;
      }
      if (!selection) {
        const modeKey = event.key.toLowerCase();
        if (modeKey === 'r' || modeKey === 'o' || modeKey === 'l') {
          event.preventDefault();
          setSelectionMode(modeKey === 'r' ? 'rect' : modeKey === 'o' ? 'ellipse' : 'lasso');
          setLassoPoints([]);
          return;
        }
      }
      if (event.key === 'Enter' && !submitting) {
        event.preventDefault();
        if (!selection) selectFull();
        else void confirmInline('edit');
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
        void confirmInline('copy');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void confirmInline('save');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        void confirmInline('print');
        return;
      }
      const found = INLINE_TOOLS.find((item) => item.shortcut.toLowerCase() === event.key.toLowerCase());
      if (found && !event.ctrlKey && !event.metaKey && !event.altKey) {
        setTool(found.id);
        setLassoPending(false);
        setPanel(null);
        return;
      }
      if (event.key === 'f' && !event.ctrlKey && !event.metaKey) {
        selectFull();
        return;
      }
      if (event.key === '[') {
        setStroke((value) => Math.max(1, value - 1));
      } else if (event.key === ']') {
        setStroke((value) => Math.min(40, value + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotations, cancelScrollCapture, closeOcr, discardFinishedRecording, draft, lassoPending, moveDrag, ocrOpen, panel, past, future, recordPhase, scrollPhase, screensOpen, submitting, textEditor, selection, tool, color, stroke, fontSize, viewport, toggleRecordMuted]);

  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.addEventListener) return;
    let timer: number | null = null;
    const onDeviceChange = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        timer = null;
        try {
          const devicesModule = await import('../lib/recording-devices');
          const list = await devicesModule.listRecordingDevices();
          setDevices(list);
          if (
            micDeviceId &&
            list.labelsVisible &&
            !list.inputs.some((device) => device.deviceId === micDeviceId)
          ) {
            setMicDeviceId('');
            setMicDeviceLabel('');
            if (recordPhaseRef.current === 'recording' || recordPhaseRef.current === 'paused') {
              const result = await pipelineRef.current?.switchMicrophone('');
              addRecordWarning(
                result?.ok
                  ? 'The selected microphone disconnected. Using the system default.'
                  : `The selected microphone disconnected. ${result?.error ?? ''}`
              );
            }
          }
        } catch {
          // Device refresh is best effort.
        }
      }, 350);
    };
    media.addEventListener('devicechange', onDeviceChange);
    return () => {
      media.removeEventListener('devicechange', onDeviceChange);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [addRecordWarning, micDeviceId]);

  useEffect(() => {
    if (scrollPhase === 'capturing' || scrollPhase === 'finishing') {
      // The page should receive scrolling and clicks everywhere; only the
      // full-page dock becomes interactive when the pointer reaches it.
      const onMove = (event: MouseEvent) => {
        const target = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
        setNativeInteractive(Boolean(target?.closest('[data-overlay-control]')));
      };
      window.addEventListener('mousemove', onMove);
      return () => window.removeEventListener('mousemove', onMove);
    }
    if (recordPhase !== 'recording' && recordPhase !== 'paused') {
      setNativeInteractive(true);
      return;
    }
    if (tool !== 'move' || audioPanelOpen || panel) {
      setNativeInteractive(true);
      return;
    }
    const onMove = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
      const overControl = Boolean(target?.closest('[data-overlay-control]'));
      const insideSelection = Boolean(
        selection && pointInRect({ x: event.clientX, y: event.clientY }, selection)
      );
      setNativeInteractive(overControl || !insideSelection);
    };
    setNativeInteractive(true);
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [audioPanelOpen, panel, recordPhase, scrollPhase, selection, setNativeInteractive, tool]);

  // Software GC hook: drop recomputable finished-GIF bytes while an overlay is
  // idle. Active GIF exports, recordings and stitched captures are untouched.
  useEffect(
    () =>
      registerMemoryCleanup(() => {
        const cached = recordGifBytesRef.current;
        if (!cached || recordGifAbortRef.current) return 0;
        recordGifBytesRef.current = null;
        return cached.bytes.byteLength;
      }),
    []
  );

  useEffect(() => {
    return () => {
      const hadRecording = recordPhaseRef.current !== 'idle' || Boolean(recordResultRef.current);
      api.capture.shareSelection(null);
      nativeInteractiveRef.current = true;
      api.capture.setInteractive(true);
      recordGifAbortRef.current?.abort();
      recordGifAbortRef.current = null;
      recordGifBytesRef.current = null;
      recordResultRef.current = null;
      scrollAutoTokenRef.current += 1;
      if (scrollAutoTimerRef.current !== null) {
        window.clearTimeout(scrollAutoTimerRef.current);
        scrollAutoTimerRef.current = null;
      }
      void api.capture.stopAutoScroll().catch(() => undefined);
      void scrollRef.current?.cancel().catch(() => undefined);
      scrollRef.current = null;
      void pipelineRef.current?.dispose();
      pipelineRef.current = null;
      if (hadRecording) {
        api.capture.setRecordingAnnotations(false);
        // Keep a finished library recording on normal unmount; explicit
        // Discard still deletes it through recording.discard().
        void api.recording.detach().catch(() => undefined);
      }
    };
  }, []);

  if (error && !init) {
    return (
      <div className="overlay-error">
        <div className="overlay-error-card">
          <h2>Capture unavailable</h2>
          <p>{error}</p>
          <button type="button" className="button primary" onClick={cancel}>
            Close
          </button>
        </div>
      </div>
    );
  }

  if (!init || !image) {
    return (
      <div className="overlay-loading">
        <Spinner label="Preparing capture…" />
      </div>
    );
  }

  const hasSelection = Boolean(selection && selection.width >= 8 && selection.height >= 8);
  const showInline = hasSelection && !selectionDrag && !lassoDrawing;
  const settingsFormatLabel = `${initial.settings.recording.format.toUpperCase()} · ${AUDIO_SOURCE_LABELS[audioSource]}`;
  const activeToolLabel = INLINE_TOOLS.find((item) => item.id === tool)?.label ?? 'Tool';
  const RAIL_W = 20;
  const RAIL_H = 322;
  // Leave the animated recording border (drawn 6px outside the crop) visible
  // between the selection and the tool rail while recording.
  const RAIL_GAP = recordPhase === 'idle' && scrollPhase === 'idle' ? 4 : 12;
  const BAR_W = 222;
  const BAR_H = 20;
  const BAR_GAP = 4;
  const OCR_DOCK_W = Math.min(460, Math.max(320, viewport.width - 24));
  const OCR_DOCK_H = 248;
  const RECORDING_DOCK_W = Math.min(430, Math.max(320, viewport.width - 24));
  const RECORDING_DOCK_H = 52;
  const AUDIO_PANEL_W = 248;
  const AUDIO_PANEL_H = 252;
  const SHAPE_W = 60;
  const SHAPE_H = 20;
  // The shape strip sits a full grab radius above the top edge so reaching for
  // the north-west handle never lands on a shape button instead.
  const SHAPE_GAP = 14;
  const visibleSelectionLeft = selection ? clamp(selection.x, 0, viewport.width) : 0;
  const visibleSelectionTop = selection ? clamp(selection.y, 0, viewport.height) : 0;
  const selectionRight = selection
    ? clamp(selection.x + selection.width, 0, viewport.width)
    : 0;
  const selectionBottom = selection
    ? clamp(selection.y + selection.height, 0, viewport.height)
    : 0;

  let railLeft = 0;
  let railTop = 0;
  let actionLeft = 0;
  let actionTop = 0;
  let recordingDockLeft = 8;
  let recordingDockTop = 8;
  let ocrDockLeft = 8;
  let ocrDockTop = 8;
  let audioPanelLeft = 8;
  let audioPanelTop = 8;
  let shapeBarLeft = 12;
  let shapeBarTop = 12;
  if (selection) {
    // Prefer touching the right edge; flip left when the display runs out. The
    // small gap keeps the middle-right resize handle clickable.
    railLeft = selectionRight + RAIL_GAP;
    if (railLeft + RAIL_W > viewport.width) railLeft = visibleSelectionLeft - RAIL_W - RAIL_GAP;
    if (railLeft < 0) railLeft = Math.max(0, selectionRight - RAIL_W - RAIL_GAP);

    // Prefer touching the top edge; settle upward when the selection is low.
    railTop = visibleSelectionTop;
    if (railTop + RAIL_H > viewport.height) railTop = Math.max(0, selectionBottom - RAIL_H);

    // Prefer touching the bottom edge, then the top edge, then inside. The gap
    // keeps the middle-bottom resize handle clickable.
    actionTop = selectionBottom + BAR_GAP;
    if (actionTop + BAR_H > viewport.height) actionTop = visibleSelectionTop - BAR_H - BAR_GAP;
    if (actionTop < 0) actionTop = Math.max(0, selectionBottom - BAR_H - BAR_GAP);

    // Right-align under the selection; keep it on screen.
    actionLeft = selectionRight - BAR_W;
    if (actionLeft < 0) actionLeft = 0;
    if (actionLeft + BAR_W > viewport.width) actionLeft = viewport.width - BAR_W;

    // The shape switcher uses the same square, icon-only strip as the rail and
    // the action bar. Keep its left edge on the selection's left edge so the
    // strip still reads as attached to the box.
    shapeBarLeft = clamp(visibleSelectionLeft, 0, Math.max(0, viewport.width - SHAPE_W));
    shapeBarTop =
      visibleSelectionTop >= SHAPE_H + SHAPE_GAP + 8
        ? visibleSelectionTop - SHAPE_H - SHAPE_GAP
        : Math.min(visibleSelectionTop + SHAPE_GAP, Math.max(0, viewport.height - SHAPE_H));

    recordingDockLeft = clamp(
      selectionRight - RECORDING_DOCK_W,
      8,
      Math.max(8, viewport.width - RECORDING_DOCK_W - 8)
    );
    recordingDockTop = selectionBottom + 8;
    if (recordingDockTop + RECORDING_DOCK_H > viewport.height - 8) {
      recordingDockTop = visibleSelectionTop - RECORDING_DOCK_H - 8;
    }
    if (recordingDockTop < 8) {
      recordingDockTop = clamp(
        selectionBottom - RECORDING_DOCK_H - 8,
        8,
        Math.max(8, viewport.height - RECORDING_DOCK_H - 8)
      );
    }

    ocrDockLeft = clamp(
      selectionRight - OCR_DOCK_W,
      8,
      Math.max(8, viewport.width - OCR_DOCK_W - 8)
    );
    ocrDockTop = selectionBottom + 8;
    if (ocrDockTop + OCR_DOCK_H > viewport.height - 8) {
      ocrDockTop = visibleSelectionTop - OCR_DOCK_H - 8;
    }
    if (ocrDockTop < 8) {
      ocrDockTop = clamp(
        selectionBottom - OCR_DOCK_H - 8,
        8,
        Math.max(8, viewport.height - OCR_DOCK_H - 8)
      );
    }

    audioPanelLeft = clamp(
      recordingDockLeft - AUDIO_PANEL_W + 34,
      8,
      Math.max(8, viewport.width - AUDIO_PANEL_W - 8)
    );
    audioPanelTop =
      recordingDockTop > viewport.height / 2
        ? recordingDockTop - AUDIO_PANEL_H - 8
        : recordingDockTop + RECORDING_DOCK_H + 8;
    audioPanelTop = clamp(audioPanelTop, 8, Math.max(8, viewport.height - AUDIO_PANEL_H - 8));
  }

  const panelLeft = clamp(
    railLeft >= 206 ? railLeft - 206 : railLeft + RAIL_W,
    0,
    Math.max(0, viewport.width - 206)
  );
  const panelTop = clamp(railTop + 14, 0, Math.max(0, viewport.height - 190));
  const currentDisplayIndex = Math.max(
    0,
    init.displays.findIndex((display) => display.id === init.display.id)
  );
  const currentDisplayName = displayName(init.display, currentDisplayIndex);
  const hasFullscreenTarget = fullscreenTargetId !== null;
  const isFullscreenTarget = fullscreenTargetId === init.display.id;
  const ocrLanguageControl = (
    <label className="ocr-language">
      <span>Language</span>
      <select
        value={ocrLanguage}
        onChange={(event) => setOcrLanguage(event.target.value)}
        title="The language the offline OCR engine should read"
      >
        <option value="">
          System default{ocrLanguages?.defaultTag ? ` (${ocrLanguages.defaultTag})` : ''}
        </option>
        {(ocrLanguages?.languages ?? []).map((language) => (
          <option key={language.tag} value={language.tag}>
            {language.name} ({language.tag})
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div
      className={`capture-overlay ${freezeIn ? 'is-freezing' : ''}`}
      onMouseEnter={() => {
        if (recordPhase === 'idle' && scrollPhase === 'idle') api.capture.focus();
      }}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('textarea, input, select')) return;
        event.preventDefault();
      }}
    >
      <canvas
        ref={canvasRef}
        className="capture-canvas"
        style={{ cursor: cursorStyle }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerCancel={() => {
          if (moveDrag) setSelection(moveDrag.initial);
          if (selectionDrag) api.capture.shareSelection(null);
          windowClickRef.current = null;
          setSelectionDrag(null);
          setResize(null);
          setMoveDrag(null);
          setLassoDrawing(false);
          setDraft(null);
          annotationStart.current = null;
          erasing.current = false;
          eraseSnapshot.current = null;
        }}
        onDoubleClick={() => {
          if (recordPhase === 'idle' && scrollPhase === 'idle' && !selection) selectFull();
        }}
        onClick={(event) => {
          if (
            scrollPhase !== 'idle' ||
            (recordPhase !== 'idle' && recordPhase !== 'recording') ||
            tool !== 'text' ||
            !selection ||
            submitting
          ) {
            return;
          }
          const p = { x: clamp(event.clientX, 0, viewport.width), y: clamp(event.clientY, 0, viewport.height) };
          if (!pointInRect(p, selection)) return;
          const point = clampToRect(p, selection);
          cancelTextRef.current = false;
          window.setTimeout(() => setTextEditor({ x: point.x, y: point.y, value: '' }), 0);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (recordPhase === 'recording' || recordPhase === 'paused') stopRecordingRef.current();
          else if (recordPhase === 'idle' && !selection) cancel();
        }}
        onMouseLeave={() => setCursor({ x: -100, y: -100 })}
      />
      <canvas ref={marchCanvasRef} className="capture-march-canvas" aria-hidden="true" />

      {hasFullscreenTarget && recordPhase === 'idle' && scrollPhase === 'idle' ? (
        <div
          className={`capture-target-frame ${isFullscreenTarget ? 'is-selected' : 'is-unselected'}`}
          aria-hidden="true"
        />
      ) : null}

      {recordPhase === 'idle' && scrollPhase === 'idle' ? (
      <div className="display-picker" data-overlay-control>
        <button
          type="button"
          className={`display-picker-trigger ${screensOpen ? 'is-open' : ''} ${
            isFullscreenTarget ? 'is-target' : hasFullscreenTarget ? 'is-muted' : ''
          }`}
          onClick={() => setScreensOpen((value) => !value)}
          aria-haspopup="menu"
          aria-expanded={screensOpen}
          aria-label="Choose display for full-screen capture"
          title="Choose a display for full-screen capture"
        >
          <Monitor size={14} />
          <span className="display-picker-name">{currentDisplayName}</span>
          {init.display.primary ? <span className="display-primary">Primary</span> : null}
          <ChevronDown size={13} />
        </button>
        {screensOpen ? (
          <div className="display-menu" role="menu" aria-label="Capture full screen from display">
            <div className="display-menu-head">Full screen from</div>
            {init.displays.map((display, index) => {
              const current = display.id === fullscreenTargetId;
              const name = displayName(display, index);
              return (
                <button
                  key={display.id}
                  type="button"
                  role="menuitem"
                  className={`display-menu-item ${current ? 'is-current' : ''}`}
                  onClick={() => {
                    setScreensOpen(false);
                    void api.capture.selectDisplay(display.id, true).catch(() => undefined);
                  }}
                  aria-label={`Capture ${name} full screen${display.primary ? ' (primary)' : ''}`}
                >
                  <Monitor size={14} />
                  <span className="display-menu-name">{name}</span>
                  {display.primary ? <span className="display-primary">Primary</span> : null}
                  <span className="display-menu-size">
                    {display.bounds.width} × {display.bounds.height}
                  </span>
                  {current ? <Check size={13} /> : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      ) : null}

      {hasFullscreenTarget && !screensOpen && recordPhase === 'idle' && scrollPhase === 'idle' ? (
        <div
          className={`capture-target-status ${isFullscreenTarget ? 'is-selected' : 'is-unselected'}`}
          role="status"
        >
          {isFullscreenTarget ? <Check size={14} /> : <Circle size={14} />}
          <span>{isFullscreenTarget ? 'Selected for full screen' : 'Not selected'}</span>
          {!isFullscreenTarget ? (
            <button type="button" className="capture-target-use" onClick={selectFull}>
              Use this display
            </button>
          ) : null}
        </div>
      ) : null}

      {!selectionDrag && !lassoDrawing && recordPhase === 'idle' && scrollPhase === 'idle' ? (
        <div
          className={`selection-shapebar ${selection ? 'is-attached' : 'is-idle'}`}
          style={selection ? { left: shapeBarLeft, top: shapeBarTop } : undefined}
          role="group"
          aria-label="Selection shape"
          data-overlay-control
        >
          {SELECTION_MODES.map((mode) => {
            const Icon = mode.icon;
            const activeShape = lassoPending ? 'lasso' : selection ? selectionShape : selectionMode;
            const active = activeShape === mode.id;
            const shortcut = mode.id === 'rect' ? 'R' : mode.id === 'ellipse' ? 'O' : 'L';
            return (
              <button
                key={mode.id}
                type="button"
                className={`selection-shape-button ${active ? 'is-active' : ''}`}
                title={
                  selection
                    ? mode.id === 'lasso'
                      ? lassoPending
                        ? 'Drag on the image to draw the freehand replacement'
                        : `${mode.label} — drag to replace this selection`
                      : mode.label
                    : `${mode.label} (${shortcut})`
                }
                aria-label={mode.label}
                aria-pressed={active}
                onClick={() => chooseSelectionShape(mode.id)}
              >
                <Icon size={13} />
              </button>
            );
          })}
        </div>
      ) : null}

      {recordPhase === 'idle' && scrollPhase === 'idle' ? (
      <div className="capture-hint">
        {lassoPending ? (
          <>
            <span>Drag to replace with a freehand selection</span>
            <span className="hint-dot" />
            <span><kbd>Esc</kbd> keep the current shape</span>
          </>
        ) : hasSelection && selection ? (
          <>
            <span className="hint-size">
              {Math.round(selection.width * scaleX)} × {Math.round(selection.height * scaleY)}
            </span>
            <span className="hint-dot" />
            <span>Drag to move · Record below · draw beside</span>
            <span className="hint-dot" />
            <span><kbd>Enter</kbd> full editor</span>
            <span className="hint-dot" />
            <span><kbd>Ctrl</kbd>+<kbd>C</kbd> copy</span>
            <span className="hint-dot" />
            <span><kbd>Esc</kbd> close</span>
          </>
        ) : (
          <>
            <span>
              {selectionMode === 'lasso'
                ? 'Drag to draw a freehand selection'
                : selectionMode === 'ellipse'
                  ? 'Drag to select a circle or ellipse'
                  : 'Drag to select'}
            </span>
            <span className="hint-dot" />
            <span><kbd>Enter</kbd> full screen</span>
            <span className="hint-dot" />
            <span><kbd>Esc</kbd> cancel</span>
          </>
        )}
      </div>
      ) : null}

      {showInline && selection ? (
        <>
          {scrollPhase === 'idle' &&
          (recordPhase === 'idle' || recordPhase === 'recording' || recordPhase === 'paused') ? (
          <div
            className="inline-rail"
            style={{ left: railLeft, top: railTop }}
            data-markup-count={annotations.length}
            data-overlay-control
            onClick={() => setLassoPending(false)}
          >
            {INLINE_TOOLS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`inline-tool ${tool === item.id ? 'is-active' : ''}`}
                  title={
                    (recordPhase === 'recording' || recordPhase === 'paused') && item.id === 'move'
                      ? 'Interact with the app (click-through)'
                      : item.id === 'blur' && recordPhase === 'recording'
                        ? 'Pixelate the current live frame'
                        : `${item.label} (${item.shortcut})`
                  }
                  aria-label={item.label}
                  aria-pressed={tool === item.id}
                  onClick={() => {
                    setTool(item.id);
                    setLassoPending(false);
                    setPanel(null);
                  }}
                >
                  <Icon size={16} />
                </button>
              );
            })}
            <div className="inline-divider" />
            <button type="button" className="inline-tool" title="Undo (Ctrl+Z)" aria-label="Undo" onClick={undo} disabled={!past.length}>
              <Undo2 size={15} />
            </button>
            <button type="button" className="inline-tool" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" onClick={redo} disabled={!future.length}>
              <Redo2 size={15} />
            </button>
            <button type="button" className="inline-tool" title="Clear all markup" aria-label="Clear all markup" onClick={clearMarkup} disabled={!annotations.length}>
              <Trash2 size={15} />
            </button>
            <div className="inline-divider" />
            <button
              type="button"
              className={`inline-tool ${panel === 'color' ? 'is-active' : ''}`}
              title="Color"
              aria-label="Color"
              onClick={() => setPanel(panel === 'color' ? null : 'color')}
            >
              <span className="inline-color-dot" style={{ background: color }} />
            </button>
            <button
              type="button"
              className={`inline-tool ${panel === 'size' ? 'is-active' : ''}`}
              title={`Stroke ${stroke}px, text ${fontSize}px`}
              aria-label="Stroke and text size"
              onClick={() => setPanel(panel === 'size' ? null : 'size')}
            >
              <SlidersHorizontal size={15} />
            </button>
          </div>
          ) : null}

          {recordPhase === 'idle' && scrollPhase === 'idle' && !scrollIssue && !recordIssue && !ocrOpen ? (
            <div className="inline-actionbar" style={{ left: actionLeft, top: actionTop }} data-overlay-control>
              <button
                type="button"
                className="inline-action record"
                onClick={() => void startRecording()}
                disabled={submitting}
                title={`Record selected area (${settingsFormatLabel})`}
                aria-label="Record"
              >
                <CircleDot size={16} />
              </button>
              <button
                type="button"
                className={`inline-action ${audioPanelOpen ? 'is-active' : ''}`}
                onClick={toggleAudioPanel}
                title={`Recording audio: ${AUDIO_SOURCE_LABELS[audioSource]} — source, device and mute`}
                aria-label="Recording audio options"
              >
                <Mic size={16} />
              </button>
              <button
                type="button"
                className="inline-action"
                onClick={() => void startScrollCapture()}
                disabled={submitting}
                title="Capture a long scrolling page and stitch it"
                aria-label="Full-page capture"
              >
                <ScrollText size={16} />
              </button>
              <div className="inline-action-divider" />
              <button type="button" className="inline-action" onClick={() => void confirmInline('edit')} disabled={submitting} title="Open the full editor with this crop" aria-label="Edit">
                <ExternalLink size={16} />
              </button>
              <button type="button" className="inline-action" onClick={openOcr} disabled={submitting} title="Extract text from this area (OCR, offline)" aria-label="Extract text">
                <ScanText size={16} />
              </button>
              <button type="button" className="inline-action" onClick={() => void confirmInline('copy')} disabled={submitting} title="Copy annotated image" aria-label="Copy">
                <Copy size={16} />
              </button>
              <button type="button" className="inline-action" onClick={() => void confirmInline('save')} disabled={submitting} title="Save annotated image" aria-label="Save">
                <Save size={16} />
              </button>
              <button type="button" className="inline-action" onClick={() => void confirmInline('print')} disabled={submitting} title="Print annotated image" aria-label="Print">
                <Printer size={16} />
              </button>
              <div className="inline-action-divider" />
              <button type="button" className="inline-action" title="Redraw selection (clears markup)" aria-label="Redraw" onClick={redraw}>
                <RotateCcw size={16} />
              </button>
              <button type="button" className="inline-action" title="Use the full screen" aria-label="Full screen" onClick={selectFull}>
                <Maximize2 size={16} />
              </button>
              <button type="button" className="inline-action" title="Cancel capture" aria-label="Close" onClick={cancel}>
                <X size={17} />
              </button>
            </div>
          ) : null}

          {ocrOpen && scrollPhase === 'idle' && recordPhase === 'idle' && selection ? (
            <div
              className={`ocr-dock ${ocrPhase === 'error' ? 'is-error' : ''}`}
              style={{
                left: ocrDockLeft,
                top: ocrDockTop,
                width: OCR_DOCK_W,
                maxHeight: Math.max(120, viewport.height - ocrDockTop - 8)
              }}
              data-overlay-control
            >
              <div className="ocr-dock-head">
                <span className="ocr-dock-icon"><ScanText size={15} /></span>
                <div className="ocr-dock-title">
                  <strong>Extract text</strong>
                  <span
                    title={
                      ocrPhase === 'recognizing'
                        ? 'Reading the original pixels in the selected area'
                        : ocrActualLanguage
                          ? `${ocrActualLanguage.name} (${ocrActualLanguage.tag})`
                          : 'Offline OCR'
                    }
                  >
                    {ocrPhase === 'recognizing'
                      ? 'Reading the selected area…'
                      : ocrActualLanguage
                        ? `${ocrActualLanguage.name} · on this computer`
                        : 'Offline OCR'}
                  </span>
                </div>
                <button
                  type="button"
                  className="recording-dock-icon-button"
                  title="Close text extraction"
                  onClick={closeOcr}
                >
                  <X size={14} />
                </button>
              </div>

              {ocrPhase === 'recognizing' ? (
                <div className="ocr-dock-progress">
                  <Loader2 size={18} className="spin" />
                  <div>
                    <strong>Reading text…</strong>
                    <span>The text engine is part of this computer. Nothing leaves it.</span>
                  </div>
                </div>
              ) : ocrPhase === 'error' ? (
                <>
                  <div className="ocr-dock-error">
                    <AlertTriangle size={17} />
                    <div>
                      <strong>Text could not be extracted</strong>
                      <span>{ocrError || 'The OCR engine did not return a result.'}</span>
                    </div>
                  </div>
                  <div className="ocr-dock-tools">
                    {ocrLanguageControl}
                    <button
                      type="button"
                      className="recording-dock-button"
                      onClick={() => void runOcr(ocrLanguage)}
                    >
                      Try again
                    </button>
                    {ocrLanguages?.platform === 'win32' ? (
                      <button
                        type="button"
                        className="ocr-link"
                        onClick={() => void openOcrLanguageSettings()}
                        title="Add more OCR languages in Windows settings"
                      >
                        More languages
                      </button>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <textarea
                    className="ocr-text"
                    value={ocrText}
                    onChange={(event) => {
                      setOcrText(event.target.value);
                      setOcrNotice(null);
                      setOcrSavedPath(null);
                      setOcrCopied(false);
                    }}
                    placeholder="The extracted text appears here. Edit it before copying or saving."
                    lang={ocrLanguage || undefined}
                    aria-label="Extracted text"
                  />
                  {ocrNotice ? <span className="ocr-dock-note">{ocrNotice}</span> : null}
                  <div className="ocr-dock-tools">
                    {ocrLanguageControl}
                    <button
                      type="button"
                      className="ocr-tool-button"
                      onClick={() => void runOcr(ocrLanguage)}
                      title="Extract again with the chosen language"
                      aria-label="Extract again"
                    >
                      <RotateCcw size={13} />
                    </button>
                    {ocrLanguages?.platform === 'win32' ? (
                      <button
                        type="button"
                        className="ocr-link"
                        onClick={() => void openOcrLanguageSettings()}
                        title="Add more OCR languages in Windows settings"
                      >
                        More languages
                      </button>
                    ) : null}
                    <span className="ocr-count">
                      {ocrText
                        ? `${ocrText.length.toLocaleString()} chars · ${ocrText.split('\n').length} lines`
                        : 'No text'}
                    </span>
                  </div>
                  {!ocrLanguages?.supported && ocrLanguages?.note ? (
                    <span className="ocr-dock-note">{ocrLanguages.note}</span>
                  ) : null}
                  <div className="ocr-dock-actions">
                    {ocrSavedPath ? (
                      <button
                        type="button"
                        className="recording-dock-icon-button"
                        title="Show saved text file"
                        onClick={() => void api.app.showItemInFolder(ocrSavedPath)}
                      >
                        <FolderOpen size={14} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="recording-dock-button"
                      onClick={() => void saveOcrText()}
                      disabled={!ocrText.trim() || ocrSaving}
                    >
                      {ocrSaving ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                      Download .txt
                    </button>
                    <button
                      type="button"
                      className="recording-dock-button primary"
                      onClick={() => void copyOcrText()}
                      disabled={!ocrText.trim()}
                      title="Copy text to the clipboard"
                    >
                      {ocrCopied ? <Check size={14} /> : <Copy size={14} />}
                      {ocrCopied ? 'Copied' : 'Copy text'}
                    </button>
                  </div>
                  {ocrSavedPath ? <span className="ocr-saved-path" title={ocrSavedPath}>{ocrSavedPath}</span> : null}
                </>
              )}
            </div>
          ) : null}

          {recordPhase !== 'idle' || recordIssue ? (
            <div
              className={`recording-dock ${recordPhase === 'recording' || recordPhase === 'paused' ? 'is-live' : ''} ${recordPhase === 'ready' ? 'is-ready' : ''} ${recordIssue && recordPhase === 'idle' ? 'is-error' : ''}`}
              style={{
                left: recordingDockLeft,
                top: recordingDockTop,
                width: RECORDING_DOCK_W
              }}
              data-overlay-control
            >
              {recordIssue && recordPhase === 'idle' ? (
                <>
                  <span className="recording-dock-icon is-error"><AlertTriangle size={16} /></span>
                  <div className="recording-dock-copy">
                    <strong>Recording could not start</strong>
                    <span title={recordIssue.message}>{recordIssue.message}</span>
                  </div>
                  <div className="recording-dock-actions">
                    {recordIssue.permission ? (
                      <button
                        type="button"
                        className="recording-dock-button"
                        onClick={() => void openRecordingPrivacy(recordIssue.permission!)}
                      >
                        OS settings
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="recording-dock-button"
                      onClick={() => setRecordIssue(null)}
                    >
                      Dismiss
                    </button>
                  </div>
                </>
              ) : recordPhase === 'starting' || recordPhase === 'stopping' ? (
                <>
                  <span className="recording-dock-icon"><Loader2 size={16} className="spin" /></span>
                  <div className="recording-dock-copy">
                    <strong>
                      {recordPhase === 'starting' ? 'Preparing recording…' : 'Finishing recording…'}
                    </strong>
                    <span>
                      {recordPhase === 'starting'
                        ? 'The system may ask for screen or microphone access.'
                        : 'Writing the last frames to disk.'}
                    </span>
                  </div>
                </>
              ) : recordPhase === 'recording' || recordPhase === 'paused' ? (
                <>
                  <span className={`recording-dock-dot ${recordPhase === 'paused' ? 'is-paused' : ''}`} />
                  <div className="recording-dock-copy">
                    <strong>
                      {recordPhase === 'paused' ? 'Paused' : 'Recording'}{' '}
                      <time>{formatRecordingDuration(recordElapsed)}</time>
                    </strong>
                    <span className="recording-dock-subline">
                      {recordPhase === 'paused'
                        ? 'Audio and video are paused. Resume continues the same file.'
                        : `${AUDIO_SOURCE_LABELS[audioSource]}${recordMuted ? ' · Muted (recording silence)' : ''}`}
                      {recordWarnings.length
                        ? ` · ${recordWarnings[recordWarnings.length - 1]}`
                        : recordPhase === 'paused'
                          ? ''
                          : tool === 'move'
                            ? ' · Hand interacts · pick a tool to draw'
                            : ` · ${activeToolLabel} active · Hand to interact`}
                    </span>
                    {recordPhase === 'recording' ? (
                      <span className="recording-dock-meter" aria-hidden="true">
                        <i style={{ width: `${Math.round(recordLevel * 100)}%` }} />
                      </span>
                    ) : null}
                  </div>
                  <div className="recording-dock-actions">
                    <button
                      type="button"
                      className={`recording-dock-icon-button ${audioPanelOpen ? 'is-on' : ''}`}
                      title="Audio source and microphone"
                      onClick={toggleAudioPanel}
                    >
                      <Mic size={14} />
                    </button>
                    <button
                      type="button"
                      className={`recording-dock-button ${recordMuted ? 'is-on' : ''}`}
                      title={
                        recordMuted
                          ? 'Unmute recording audio (Ctrl+M)'
                          : 'Mute recording audio — the track records silence (Ctrl+M)'
                      }
                      aria-label={recordMuted ? 'Unmute recording audio' : 'Mute recording audio'}
                      aria-pressed={recordMuted}
                      onClick={toggleRecordMuted}
                      disabled={audioSource === 'none'}
                    >
                      {recordMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                      {recordMuted ? 'Muted' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      className={`recording-dock-icon-button ${recordPhase === 'paused' ? 'is-on' : ''}`}
                      title={recordPhase === 'paused' ? 'Resume recording' : 'Pause recording'}
                      aria-label={recordPhase === 'paused' ? 'Resume recording' : 'Pause recording'}
                      onClick={toggleRecordPause}
                    >
                      {recordPhase === 'paused' ? <Play size={14} /> : <Pause size={14} />}
                    </button>
                    <button
                      type="button"
                      className="recording-dock-stop"
                      onClick={() => stopRecordingRef.current()}
                    >
                      <Square size={12} fill="currentColor" /> Stop
                    </button>
                  </div>
                </>
              ) : recordResult ? (
                <>
                  <span className="recording-dock-icon is-ready"><Check size={16} /></span>
                  <div className="recording-dock-copy">
                    <strong>
                      Recording ready
                      <span className="recording-dock-format">
                        {recordResult.output === 'gif'
                          ? 'GIF'
                          : recordResult.format.toUpperCase()}{' '}
                        · {formatRecordingDuration(recordResult.durationMs)} · {formatBytes(recordResult.bytes)}
                        {' · '}
                        {recordResult.hasAudio
                          ? `${AUDIO_SOURCE_LABELS[recordResult.audioSource]}${recordResult.audioActive ? '' : ' (no input)'}`
                          : 'Video only'}
                      </span>
                    </strong>
                    <span title={recordWarnings.join('\n')}>
                      {recordGifProgress !== null
                        ? `${recordGifStatus ?? 'Converting GIF…'} ${Math.round(recordGifProgress * 100)}%`
                        : recordIssue?.message ||
                          recordNotice ||
                          recordWarnings[recordWarnings.length - 1] ||
                          (recordSavedPath ? 'Saved to disk.' : 'Download the recording or discard it.')}
                    </span>
                    {recordGifProgress !== null ? (
                      <span className="recording-dock-meter" aria-hidden="true">
                        <i style={{ width: `${Math.round(recordGifProgress * 100)}%` }} />
                      </span>
                    ) : null}
                  </div>
                  <div className="recording-dock-actions">
                    {recordSavedPath ? (
                      <button
                        type="button"
                        className="recording-dock-icon-button"
                        title="Show saved file"
                        onClick={() => void api.app.showItemInFolder(recordSavedPath)}
                      >
                        <FolderOpen size={14} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="recording-dock-button"
                      title="Open trim, captions and timeline annotations"
                      onClick={() => void api.library.openRecording(recordResult.id)}
                      disabled={recordGifProgress !== null}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="recording-dock-button"
                      onClick={() => void discardFinishedRecording()}
                      disabled={recordGifProgress !== null}
                    >
                      Discard
                    </button>
                    {recordResult.output === 'gif' ? (
                      <button
                        type="button"
                        className="recording-dock-button"
                        title={`Download the original ${recordResult.format.toUpperCase()} file instead`}
                        onClick={() => void downloadRecording()}
                        disabled={recordSaving}
                      >
                        <Download size={13} />
                        {recordResult.format.toUpperCase()}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="recording-dock-button"
                        title="Download as a silent animated GIF (up to 60 seconds)"
                        onClick={() => void downloadGif()}
                        disabled={recordSaving}
                      >
                        <Download size={13} />
                        GIF
                      </button>
                    )}
                    <button
                      type="button"
                      className="recording-dock-button primary"
                      onClick={() =>
                        recordResult.output === 'gif' ? void downloadGif() : void downloadRecording()
                      }
                      disabled={recordSaving}
                    >
                      {recordSaving ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                      {recordSavedPath
                        ? 'Download again'
                        : recordResult.output === 'gif'
                          ? 'Download GIF'
                          : `Download ${recordResult.format.toUpperCase()}`}
                    </button>
                    <button
                      type="button"
                      className="recording-dock-icon-button"
                      title={
                        recordGifProgress !== null
                          ? 'Cancel GIF conversion'
                          : 'Close without keeping the temp file'
                      }
                      onClick={() => {
                        if (recordGifProgress !== null) {
                          recordGifAbortRef.current?.abort();
                          return;
                        }
                        cancel();
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          {scrollPhase !== 'idle' || scrollIssue ? (
            <div
              className={`recording-dock scroll-dock ${scrollIssue ? 'is-error' : 'is-live'} ${scrollPhase === 'finishing' ? 'is-ready' : ''}`}
              style={{
                left: recordingDockLeft,
                top: recordingDockTop,
                width: RECORDING_DOCK_W
              }}
              data-overlay-control
            >
              <span className="recording-dock-icon">
                {scrollPhase === 'finishing' ? (
                  <Loader2 size={16} className="spin" />
                ) : (
                  <ScrollText size={16} />
                )}
              </span>
              <div className="recording-dock-copy">
                <strong>
                  {scrollPhase === 'finishing'
                    ? 'Stitching full page…'
                    : scrollAuto
                      ? 'Full-page capture · auto-scrolling'
                      : 'Full-page capture'}
                  {scrollFrames > 0 ? <span className="recording-dock-format">{scrollFrames} frames · {Math.round(scrollHeight)} px</span> : null}
                </strong>
                <span title={scrollStatus ?? undefined}>
                  {scrollIssue ||
                    scrollStatus ||
                    'Scroll inside the selection. Snapleaf stitches only the new parts of the page.'}
                </span>
              </div>
              <div className="recording-dock-actions">
                {scrollAuto ? (
                  <button type="button" className="recording-dock-button" onClick={() => void stopScrollAuto()}>
                    Stop auto
                  </button>
                ) : scrollPhase === 'capturing' && !scrollBroken && scrollFrames > 0 ? (
                  (permissionReport?.platform ?? (navigator.userAgent.includes('Windows') ? 'win32' : '')) ===
                  'win32' ? (
                    <button
                      type="button"
                      className="recording-dock-button"
                      onClick={() => startScrollAuto()}
                      disabled={scrollAutoStarting}
                      title="Move the pointer into the page after clicking; scrolling starts in three seconds"
                    >
                      {scrollAutoStarting ? 'Starting…' : 'Auto-scroll'}
                    </button>
                  ) : null
                ) : null}
                <button
                  type="button"
                  className="recording-dock-button primary"
                  onClick={() => void finishScrollCapture()}
                  disabled={scrollPhase === 'finishing' || scrollFrames === 0}
                >
                  {scrollPhase === 'finishing' ? (
                    <Loader2 size={14} className="spin" />
                  ) : (
                    <Check size={14} />
                  )}
                  Finish
                </button>
                <button
                  type="button"
                  className="recording-dock-icon-button"
                  title="Cancel full-page capture"
                  onClick={() => void cancelScrollCapture()}
                  disabled={scrollPhase === 'finishing'}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
          ) : null}

          {audioPanelOpen ? (
            <div
              className="recording-audio-panel"
              style={{
                left: audioPanelLeft,
                top: audioPanelTop,
                width: AUDIO_PANEL_W,
                maxHeight: AUDIO_PANEL_H
              }}
              data-overlay-control
            >
              <div className="recording-audio-head">
                <Mic size={14} />
                <strong>Recording audio</strong>
                <button
                  type="button"
                  className="recording-dock-icon-button"
                  title="Close audio options"
                  onClick={() => setAudioPanelOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
              <label className="recording-audio-field">
                <span>Source</span>
                <select
                  value={audioSource}
                  onChange={(event) => setAudioSource(event.target.value as RecordingAudioSource)}
                  disabled={recordPhase !== 'idle'}
                >
                  <option value="none">No audio</option>
                  <option value="microphone">Microphone</option>
                  <option value="system" disabled={permissionReport?.systemAudio === 'unsupported'}>
                    System audio
                  </option>
                  <option value="both" disabled={permissionReport?.systemAudio === 'unsupported'}>
                    Microphone + system audio
                  </option>
                </select>
              </label>
              <label className="recording-audio-field">
                <span>Recording audio</span>
                <button
                  type="button"
                  className={`recording-audio-mute ${recordMuted ? 'is-on' : ''}`}
                  aria-pressed={recordMuted}
                  disabled={audioSource === 'none'}
                  onClick={toggleRecordMuted}
                >
                  {recordMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                  {recordMuted ? 'Muted — the file records silence' : 'Mute recording audio'}
                </button>
              </label>
              <label className="recording-audio-field">
                <span>Microphone</span>
                <select
                  value={micDeviceId}
                  onChange={(event) => chooseMicDevice(event.target.value)}
                  disabled={
                    (audioSource !== 'microphone' && audioSource !== 'both') ||
                    recordPhase === 'starting' ||
                    recordPhase === 'stopping' ||
                    recordPhase === 'ready'
                  }
                >
                  <option value="">System default</option>
                  {(devices?.inputs ?? [])
                    .filter((device) => device.deviceId !== 'default')
                    .map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>{device.label}</option>
                    ))}
                </select>
              </label>
              {devicesLoading ? (
                <span className="recording-audio-status"><Loader2 size={12} className="spin" /> Looking for audio devices…</span>
              ) : devices && !devices.labelsVisible && (audioSource === 'microphone' || audioSource === 'both') ? (
                <button type="button" className="recording-audio-allow" onClick={allowAudioDevices}>
                  <Mic size={12} /> Allow microphone and list devices
                </button>
              ) : null}
              {deviceError ? (
                <span className="recording-audio-error"><AlertTriangle size={12} /> {deviceError}</span>
              ) : null}
              {permissionReport?.microphone === 'denied' ? (
                <button
                  type="button"
                  className="recording-audio-allow"
                  onClick={() => void openRecordingPrivacy('microphone')}
                >
                  Microphone blocked · open OS settings
                </button>
              ) : null}
              <span className="recording-audio-note">
                {permissionReport?.systemAudioNote ??
                  'Hand interacts with the app below. Pick a drawing tool to annotate while recording.'}
              </span>
            </div>
          ) : null}

          {panel && scrollPhase === 'idle' && (recordPhase === 'idle' || recordPhase === 'recording' || recordPhase === 'paused') ? (
            <div className="inline-popover" style={{ left: panelLeft, top: panelTop }} data-overlay-control>
              <div className="inline-popover-head">
                {panel === 'color' ? <Palette size={14} /> : <SlidersHorizontal size={14} />}
                <button type="button" className="inline-icon" onClick={() => setPanel(null)} title="Close panel" aria-label="Close panel">
                  <X size={14} />
                </button>
              </div>
              {panel === 'color' ? (
                <>
                  <div className="inline-swatches">
                    {COLOR_SWATCHES.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        className={`inline-swatch ${color.toLowerCase() === swatch.toLowerCase() ? 'is-active' : ''}`}
                        style={{ background: swatch }}
                        title={swatch}
                        aria-label={`Color ${swatch}`}
                        onClick={() => {
                          setColor(swatch);
                          setPanel(null);
                        }}
                      >
                        {color.toLowerCase() === swatch.toLowerCase() ? (
                          <Check size={11} color={contrastColor(swatch)} />
                        ) : null}
                      </button>
                    ))}
                  </div>
                  <label className="inline-custom-color" title="Custom color">
                    <input type="color" value={color} onChange={(event) => setColor(event.target.value)} aria-label="Custom color" />
                  </label>
                </>
              ) : (
                <>
                  <label className="inline-panel-range" title={`Stroke ${stroke}px`}>
                    <PenLine size={14} />
                    <input type="range" min={1} max={40} value={stroke} onChange={(event) => setStroke(Number(event.target.value))} aria-label="Stroke size" />
                  </label>
                  <label className="inline-panel-range" title={`Text ${fontSize}px`}>
                    <Type size={14} />
                    <input type="range" min={10} max={96} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} aria-label="Text size" />
                  </label>
                </>
              )}
            </div>
          ) : null}

          {textEditor ? (
            <textarea
              className="inline-text-editor"
              data-overlay-control
              value={textEditor.value}
              onChange={(event) => setTextEditor({ ...textEditor, value: event.target.value })}
              onBlur={commitText}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelTextRef.current = true;
                  setTextEditor(null);
                } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  commitText();
                }
              }}
              style={{
                left: textEditor.x,
                top: textEditor.y,
                fontSize: Math.max(12, fontSize),
                fontFamily: init.settings.editor.fontFamily,
                color,
                caretColor: color
              }}
              placeholder="Type here…"
              spellCheck={false}
            />
          ) : null}
        </>
      ) : null}

      {selectionDrag && image ? <Magnifier image={image} cursor={cursor} viewport={viewport} /> : null}

      {submitting ? (
        <div className="overlay-busy">
          <Spinner label="Working…" />
        </div>
      ) : null}

      {error ? (
        <div className="overlay-error-bar" role="alert">
          {error}
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Magnifier({ image, cursor, viewport }: { image: HTMLImageElement; cursor: { x: number; y: number }; viewport: Viewport }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scaleX = image.naturalWidth / viewport.width;
  const scaleY = image.naturalHeight / viewport.height;
  const color = useMemo(() => {
    try {
      const sample = document.createElement('canvas');
      sample.width = 1;
      sample.height = 1;
      const ctx = sample.getContext('2d');
      if (!ctx) return '';
      const sx = clamp(Math.round(cursor.x * scaleX), 0, image.naturalWidth - 1);
      const sy = clamp(Math.round(cursor.y * scaleY), 0, image.naturalHeight - 1);
      ctx.drawImage(image, sx, sy, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
    } catch {
      return '';
    }
  }, [cursor.x, cursor.y, image, scaleX, scaleY]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const size = 132;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b0f14';
    ctx.fillRect(0, 0, size, size);
    const source = 19;
    const sx = clamp(cursor.x * scaleX - (source * scaleX) / 2, 0, Math.max(0, image.naturalWidth - source * scaleX));
    const sy = clamp(cursor.y * scaleY - (source * scaleY) / 2, 0, Math.max(0, image.naturalHeight - source * scaleY));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, sx, sy, source * scaleX, source * scaleY, 0, 0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 2, 0, Math.PI * 2);
    ctx.fill();
  }, [cursor.x, cursor.y, image, scaleX, scaleY]);

  const width = 148;
  const height = 178;
  const left = cursor.x + 26 + width > viewport.width ? cursor.x - width - 26 : cursor.x + 26;
  const top = cursor.y + 26 + height > viewport.height ? cursor.y - height - 26 : cursor.y + 26;

  return (
    <div className="magnifier" style={{ left: Math.max(10, left), top: Math.max(10, top) }}>
      <canvas ref={ref} style={{ width: 132, height: 132 }} />
      <div className="magnifier-meta">
        <span>{Math.round(cursor.x * scaleX)}, {Math.round(cursor.y * scaleY)}</span>
        <span className="magnifier-color">
          <i style={{ background: color || '#000' }} />
          {color}
        </span>
      </div>
    </div>
  );
}
