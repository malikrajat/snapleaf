import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import {
  Camera,
  Check,
  Circle,
  Copy,
  Diamond,
  Eraser,
  Focus,
  Grid2X2X,
  GripVertical,
  Highlighter,
  History as HistoryIcon,
  LineSquiggle,
  ListOrdered,
  Loader2,
  Lock,
  LockOpen,
  Minimize2,
  Minus,
  Monitor,
  MousePointer2,
  MoveUpRight,
  Palette,
  PartyPopper,
  Pause,
  PenLine,
  Pipette,
  Play,
  Printer,
  Redo2,
  RotateCcw,
  Scan,
  Settings2,
  Smile,
  Sparkles,
  Spline,
  Square,
  SquareDashedMousePointer,
  SquarePen,
  StickyNote,
  Timer,
  Trash2,
  Triangle,
  Type,
  Undo2,
  X,
  ZoomIn
} from 'lucide-react';
import { formatLaserHotkey } from '@shared/laser';
import {
  COLOR_SWATCHES,
  LIVE_ANNOTATE_CLICK_EFFECTS,
  LIVE_ANNOTATE_DIM_PRESETS,
  LIVE_ANNOTATE_TOOLS,
  type LiveAnnotateClickEffect,
  type LiveAnnotateRememberPatch,
  type LiveAnnotateTool,
  type Settings
} from '@shared/settings';
import type {
  LiveAnnotateCloseDecision,
  LiveAnnotateInit,
  LiveAnnotateMagnifierSource,
  LiveAnnotateState,
  LiveAnnotateToolbarDrop,
  SelectionRect
} from '@shared/types';
import {
  annotationHit,
  contrastColor,
  drawAnnotation,
  nextStepNumber,
  uid,
  wrapText,
  type Annotation,
  type NoteAnnotation,
  type PathAnnotation,
  type ShapeAnnotation,
  type StepAnnotation,
  type TextAnnotation
} from '../lib/annotations';
import {
  annotationAtPoint,
  annotationBounds,
  cloneLiveAnnotations,
  estimateAnnotationBytes,
  isEraseMask,
  moveAnnotation,
  resizeAnnotation,
  scaleLiveAnnotations,
  type AnnotationBounds,
  type EraseMask,
  type LiveAnnotation
} from '../lib/live-annotations';
import { api, errorMessage } from '../lib/api';
import { formatAccelerator } from '../lib/hotkey';

interface LaserStroke {
  points: Array<{ x: number; y: number; t: number }>;
}

interface ClickRing {
  x: number;
  y: number;
  start: number;
  color: string;
  style: LiveAnnotateClickEffect;
}

interface HistorySummary {
  index: number;
  label: string;
}

interface HistorySnapshot {
  undo: HistorySummary[];
  redo: HistorySummary[];
}

interface Reaction {
  emoji: string;
  x: number;
  y: number;
  start: number;
}

interface TextDraft {
  x: number;
  y: number;
  value: string;
  kind: 'text' | 'note';
  width: number;
  height: number;
  id?: string;
  color?: string;
  textColor?: string;
  fontSize?: number;
  fontFamily?: string;
  bold?: boolean;
}

interface EditableInfo {
  id: string;
  type: 'text' | 'note';
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  textColor?: string;
  bold?: boolean;
}

interface NoteDraft {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  color: string;
  textColor: string;
  fontSize: number;
  fontFamily: string;
  bold: boolean;
}

interface SelectionBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface AnnotationEngine {
  undo(): void;
  redo(): void;
  clear(): void;
  reset(): void;
  load(annotations: LiveAnnotation[]): void;
  canUndo(): boolean;
  canRedo(): boolean;
  addText(x: number, y: number, text: string): void;
  addNote(draft: NoteDraft): void;
  updateAnnotation(id: string, text: string): void;
  addStep(x: number, y: number): void;
  deleteSelected(): void;
  clearSelection(): void;
  editableAt(x: number, y: number): EditableInfo | null;
  renderNow(): void;
  count(): number;
  history(): HistorySnapshot;
  undoTo(index: number): void;
  redoTo(index: number): void;
}

type TimerMode = 'stopwatch' | 'countdown';
type TimerStatus = 'idle' | 'running' | 'paused' | 'finished';

interface PresenterTimer {
  mode: TimerMode;
  status: TimerStatus;
  /** Time accumulated before the current run. */
  accumulatedMs: number;
  /** Date.now() when the current run began. */
  startedAt: number;
  countdownMs: number;
  visible: boolean;
}

interface ToolbarOffset {
  x: number;
  y: number;
}

interface LiveState {
  tool: LiveAnnotateTool;
  penColor: string;
  penWidth: number;
  highlighterColor: string;
  highlighterWidth: number;
  textSize: number;
  textBold: boolean;
  textBackground: boolean;
  textOutline: boolean;
  noteColor: string;
  shapeFill: boolean;
  shapeDashed: boolean;
  emoji: string;
  showClicks: boolean;
  clickEffect: LiveAnnotateClickEffect;
  clickEffectTools: LiveAnnotateTool[];
  showPointerRing: boolean;
  dimOpacity: number;
  autoClearSeconds: number;
  includeInRecording: boolean;
  reduceMotion: boolean;
  toolbarOnEveryMonitor: boolean;
  toolbarFollowMouse: boolean;
  fontFamily: string;
  laserMode: 'line' | 'dot' | 'comet';
  magnifierSize: number;
  magnifierZoom: number;
}

const LIVE_REMEMBER_MAP: Partial<Record<keyof LiveState, keyof LiveAnnotateRememberPatch>> = {
  tool: 'defaultTool',
  penColor: 'color',
  penWidth: 'width',
  highlighterColor: 'highlighterColor',
  highlighterWidth: 'highlighterWidth',
  textSize: 'textSize',
  textBold: 'textBold',
  textBackground: 'textBackground',
  textOutline: 'textOutline',
  noteColor: 'noteColor',
  shapeFill: 'shapeFill',
  shapeDashed: 'shapeDashed',
  emoji: 'emoji',
  showClicks: 'showClicks',
  clickEffect: 'clickEffect',
  clickEffectTools: 'clickEffectTools',
  showPointerRing: 'showPointerRing',
  dimOpacity: 'dimOpacity',
  autoClearSeconds: 'autoClearSeconds',
  includeInRecording: 'includeInRecording',
  reduceMotion: 'reduceMotion',
  toolbarOnEveryMonitor: 'toolbarOnEveryMonitor',
  toolbarFollowMouse: 'toolbarFollowMouse',
  laserMode: 'laserMode',
  magnifierSize: 'magnifierSize',
  magnifierZoom: 'magnifierZoom'
};

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function shapeToolLabel(tool: LiveAnnotateTool): string {
  switch (tool) {
    case 'line':
      return 'Line';
    case 'curve':
      return 'Curved line';
    case 'curvedArrow':
      return 'Curved arrow';
    case 'arrow':
      return 'Arrow';
    case 'rect':
      return 'Rectangle';
    case 'ellipse':
      return 'Ellipse';
    case 'triangle':
      return 'Triangle';
    case 'diamond':
      return 'Diamond';
    default:
      return 'Shape';
  }
}

type IconComponent = typeof MousePointer2;

const TOOL_GROUPS: Array<
  Array<{ id: LiveAnnotateTool; label: string; icon: IconComponent }>
> = [
  [
    { id: 'pointer', label: 'Pointer — clicks go to the app underneath', icon: MousePointer2 },
    { id: 'select', label: 'Select, move and resize drawings', icon: SquareDashedMousePointer },
    { id: 'magnifier', label: 'Magnifier lens', icon: ZoomIn }
  ],
  [
    { id: 'laser', label: 'Laser pointer', icon: Sparkles },
    { id: 'pen', label: 'Pen', icon: PenLine },
    { id: 'highlighter', label: 'Highlighter', icon: Highlighter },
    {
      id: 'pixelEraser',
      label: 'Pixel eraser — erase ink pixels under the cursor',
      icon: Grid2X2X
    },
    { id: 'eraser', label: 'Object eraser — delete one whole drawing', icon: Eraser }
  ],
  [
    { id: 'line', label: 'Straight line', icon: Minus },
    { id: 'curve', label: 'Curved line without an arrowhead', icon: LineSquiggle },
    { id: 'curvedArrow', label: 'Curved arrow', icon: Spline },
    { id: 'arrow', label: 'Arrow', icon: MoveUpRight },
    { id: 'rect', label: 'Rectangle', icon: Square },
    { id: 'ellipse', label: 'Ellipse', icon: Circle },
    { id: 'triangle', label: 'Triangle', icon: Triangle },
    { id: 'diamond', label: 'Diamond', icon: Diamond },
    { id: 'step', label: 'Numbered step', icon: ListOrdered }
  ],
  [
    { id: 'text', label: 'Text', icon: Type },
    { id: 'note', label: 'Sticky note / callout', icon: StickyNote },
    { id: 'emoji', label: 'Emoji stamp', icon: Smile },
    { id: 'reaction', label: 'Emoji reaction', icon: PartyPopper },
    { id: 'eyedropper', label: 'Eyedropper — pick a screen color', icon: Pipette }
  ]
];

// The old fixed letter map is replaced by settings.annotate.toolShortcuts.
const BASE_EMOJIS = [
  '👍', '👏', '❤️', '😂', '😮', '🎉', '✅', '❓', '🔥', '💡',
  '👌', '🙌', '🙏', '💯', '⭐', '🚀', '⚠️', '❌', '😀', '😍',
  '🤔', '👀', '💪', '🎯', '📌', '📎', '✨', '💬', '🫡', '🥳'
];

const RECENT_COLORS_KEY = 'snapleaf:annotate:recent-colors';
const CUSTOM_EMOJIS_KEY = 'snapleaf:annotate:custom-emojis';
const TOOLBAR_OFFSET_KEY = 'snapleaf:annotate:toolbar-offset:';

const MAX_UNDO_STEPS = 80;
const MAX_UNDO_BYTES = 24 * 1024 * 1024;

const DEFAULT_TIMER: PresenterTimer = {
  mode: 'stopwatch',
  status: 'idle',
  accumulatedMs: 0,
  startedAt: 0,
  countdownMs: 5 * 60_000,
  visible: false
};

function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function timerElapsed(timer: PresenterTimer, now: number): number {
  return timer.accumulatedMs + (timer.status === 'running' ? now - timer.startedAt : 0);
}

function timerRemaining(timer: PresenterTimer, now: number): number {
  return Math.max(0, timer.countdownMs - timerElapsed(timer, now));
}

function loadToolbarOffset(displayId: number, position: string): ToolbarOffset {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(`${TOOLBAR_OFFSET_KEY}${displayId}:${position}`) ?? 'null'
    ) as unknown;
    if (parsed && typeof parsed === 'object') {
      const value = parsed as Partial<ToolbarOffset>;
      if (Number.isFinite(value.x) && Number.isFinite(value.y)) {
        return { x: Number(value.x), y: Number(value.y) };
      }
    }
  } catch {
    // A missing or corrupt offset simply falls back to the configured position.
  }
  return { x: 0, y: 0 };
}

function storeToolbarOffset(
  displayId: number,
  position: string,
  offset: ToolbarOffset
): void {
  try {
    localStorage.setItem(
      `${TOOLBAR_OFFSET_KEY}${displayId}:${position}`,
      JSON.stringify(offset)
    );
  } catch {
    // Positioning is a convenience; storage failures are not fatal.
  }
}

function sameRect(left: SelectionRect | null, right: SelectionRect | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

const DEFAULT_LIVE_STATE: LiveState = {
  tool: 'pen',
  penColor: '#ff3b30',
  penWidth: 4,
  highlighterColor: '#ffd60a',
  highlighterWidth: 18,
  textSize: 28,
  textBold: false,
  textBackground: false,
  textOutline: false,
  noteColor: '#ffe680',
  shapeFill: false,
  shapeDashed: false,
  emoji: '👍',
  showClicks: true,
  clickEffect: 'ring',
  clickEffectTools: [...LIVE_ANNOTATE_TOOLS],
  showPointerRing: true,
  dimOpacity: 0,
  autoClearSeconds: 0,
  includeInRecording: false,
  reduceMotion: false,
  toolbarOnEveryMonitor: false,
  toolbarFollowMouse: false,
  fontFamily: 'system-ui, sans-serif',
  laserMode: 'line',
  magnifierSize: 120,
  magnifierZoom: 2.4
};

const LIVE_PRESETS: Array<{
  id: 'teaching' | 'demo' | 'review';
  label: string;
  description: string;
  tool: LiveAnnotateTool;
  patch: Partial<LiveState>;
}> = [
  {
    id: 'teaching',
    label: 'Teaching',
    description: 'Red pen, wide highlighter and click rings',
    tool: 'pen',
    patch: {
      penColor: '#ff3b30',
      penWidth: 5,
      highlighterColor: '#ffd60a',
      highlighterWidth: 24,
      textSize: 30,
      shapeFill: false,
      shapeDashed: false,
      showClicks: true,
      dimOpacity: 0
    }
  },
  {
    id: 'demo',
    label: 'Demo',
    description: 'Pointer-first, blue ink and quiet clicks',
    tool: 'pointer',
    patch: {
      penColor: '#007aff',
      penWidth: 4,
      highlighterColor: '#32ade6',
      highlighterWidth: 18,
      textSize: 28,
      shapeFill: false,
      shapeDashed: false,
      showClicks: true,
      dimOpacity: 0
    }
  },
  {
    id: 'review',
    label: 'Review',
    description: 'Orange arrow, dashed shapes and a light dim',
    tool: 'arrow',
    patch: {
      penColor: '#ff9500',
      penWidth: 4,
      highlighterColor: '#ffcc00',
      highlighterWidth: 16,
      textSize: 28,
      shapeFill: false,
      shapeDashed: true,
      showClicks: false,
      dimOpacity: 0.12
    }
  }
];

function loadStringList(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

function storeStringList(key: string, values: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(values.slice(0, 40)));
  } catch {
    // Storage is a convenience; the toolbar works without it.
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The snapshot image could not be decoded'));
    image.src = src;
  });
}

function pointerOverToolbar(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y);
  return Boolean(
    target &&
      target.closest(
        '.annotate-toolbar, .annotate-popover, .annotate-pill, .annotate-selection-bar, .annotate-timer-widget, .annotate-close-prompt, .annotate-drag-handle'
      )
  );
}

function liveStateFrom(init: LiveAnnotateInit): LiveState {
  const { settings, tool } = init;
  return {
    tool,
    penColor: settings.annotate.color,
    penWidth: settings.annotate.width,
    highlighterColor: settings.annotate.highlighterColor,
    highlighterWidth: settings.annotate.highlighterWidth,
    textSize: settings.annotate.textSize,
    textBold: settings.annotate.textBold,
    textBackground: settings.annotate.textBackground,
    textOutline: settings.annotate.textOutline,
    noteColor: settings.annotate.noteColor,
    shapeFill: settings.annotate.shapeFill,
    shapeDashed: settings.annotate.shapeDashed,
    emoji: settings.annotate.emoji,
    showClicks: settings.annotate.showClicks,
    clickEffect: settings.annotate.clickEffect,
    clickEffectTools: settings.annotate.clickEffectTools,
    showPointerRing: settings.annotate.showPointerRing,
    dimOpacity: settings.annotate.dimOpacity,
    autoClearSeconds: settings.annotate.autoClearSeconds,
    includeInRecording: settings.annotate.includeInRecording,
    reduceMotion: settings.annotate.reduceMotion,
    toolbarOnEveryMonitor: settings.annotate.toolbarOnEveryMonitor,
    toolbarFollowMouse: settings.annotate.toolbarFollowMouse,
    fontFamily: settings.editor.fontFamily,
    laserMode: settings.annotate.laserMode,
    magnifierSize: settings.annotate.magnifierSize,
    magnifierZoom: settings.annotate.magnifierZoom
  };
}

function liveSettingsKey(settings: Settings): string {
  return JSON.stringify({
    annotate: settings.annotate,
    laser: settings.laser,
    fontFamily: settings.editor.fontFamily
  });
}

function rgbToHex(data: Uint8ClampedArray): string {
  return `#${[data[0], data[1], data[2]]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

function curveControl(start: { x: number; y: number }, end: { x: number; y: number }) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.max(1, Math.hypot(dx, dy));
  const bow = Math.min(160, length * 0.22);
  return {
    x: (start.x + end.x) / 2 - (dy / length) * bow,
    y: (start.y + end.y) / 2 + (dx / length) * bow
  };
}

function isShapeTool(tool: LiveAnnotateTool): tool is ShapeAnnotation['shape'] {
  return (
    tool === 'line' ||
    tool === 'curve' ||
    tool === 'curvedArrow' ||
    tool === 'arrow' ||
    tool === 'rect' ||
    tool === 'ellipse' ||
    tool === 'triangle' ||
    tool === 'diamond'
  );
}

export function LiveAnnotatePage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const uiCanvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AnnotationEngine | null>(null);
  const chooseToolRef = useRef<(tool: LiveAnnotateTool) => void>(() => undefined);
  const saveRef = useRef<() => void>(() => undefined);
  const copyRef = useRef<() => void>(() => undefined);
  const editorRef = useRef<() => void>(() => undefined);
  const printRef = useRef<() => void>(() => undefined);
  const pickColorRef = useRef<(point: { x: number; y: number }) => void>(() => undefined);
  const areaCallbackRef = useRef<(rect: SelectionRect) => void>(() => undefined);
  const areaCancelRef = useRef<() => void>(() => undefined);
  const areaModeRef = useRef(false);
  const areaReturnToolRef = useRef<LiveAnnotateTool | null>(null);
  const toggleCollapsedRef = useRef<() => void>(() => undefined);
  const closePopoversRef = useRef<() => void>(() => undefined);
  const textDraftRef = useRef<TextDraft | null>(null);
  const textCancelRef = useRef(false);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const pointerInWindowRef = useRef(false);
  const strokeActiveRef = useRef(false);
  const hoverRef = useRef(false);
  const settingsRef = useRef<Settings | null>(null);
  const liveRef = useRef<LiveState>(DEFAULT_LIVE_STATE);
  const temporaryToolRef = useRef<LiveAnnotateTool | null>(null);
  const popoversRef = useRef({ palette: false, emoji: false, options: false, history: false });
  const busyRef = useRef(false);
  const collapsedRef = useRef(false);
  const recordingModeRef = useRef(false);
  const rememberTimerRef = useRef<number | null>(null);
  const rememberQueueRef = useRef<Record<string, unknown>>({});
  const toggleSpotlightRef = useRef<() => void>(() => undefined);
  const toggleTimerRef = useRef<() => void>(() => undefined);
  const beginAreaSaveRef = useRef<() => void>(() => undefined);
  const magnifierRef = useRef<{
    stream: MediaStream;
    video: HTMLVideoElement;
    source: LiveAnnotateMagnifierSource;
  } | null>(null);
  const expandTimerRef = useRef<number | null>(null);
  const documentRef = useRef<{
    displayId: number;
    annotations: LiveAnnotation[];
    sync: boolean;
  } | null>(null);
  const lockedRef = useRef(false);
  const closePromptRef = useRef(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    grab: { x: number; y: number };
    size: { width: number; height: number };
    collapsed: boolean;
    lastPointer: { x: number; y: number };
  } | null>(null);
  const pillDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    armed: boolean;
  } | null>(null);
  const suppressPillClickRef = useRef(false);

  const [init, setInit] = useState<LiveAnnotateInit | null>(null);
  const [active, setActive] = useState(false);
  const [toolbarDisplayId, setToolbarDisplayId] = useState<number | null>(null);
  const [live, setLive] = useState<LiveState>(DEFAULT_LIVE_STATE);
  const [temporaryTool, setTemporaryTool] = useState<LiveAnnotateTool | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recordingMode, setRecordingMode] = useState(false);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
  const [recentColors, setRecentColors] = useState<string[]>(() => [
    ...new Set(loadStringList(RECENT_COLORS_KEY))
  ]);
  const [customEmojis, setCustomEmojis] = useState<string[]>(() => [
    ...new Set(loadStringList(CUSTOM_EMOJIS_KEY))
  ]);
  const [customEmoji, setCustomEmoji] = useState('');
  const [locked, setLocked] = useState(false);
  const [paused, setPaused] = useState(false);
  const [spotlight, setSpotlight] = useState<SelectionRect | null>(null);
  const [closePromptOpen, setClosePromptOpen] = useState(false);
  const [areaMode, setAreaMode] = useState(false);
  const [areaSelection, setAreaSelection] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [toolbarOffset, setToolbarOffset] = useState<ToolbarOffset>({ x: 0, y: 0 });
  const [toolbarHovered, setToolbarHovered] = useState(false);
  const [toolbarUse, setToolbarUse] = useState(0);
  const [draggingToolbar, setDraggingToolbar] = useState(false);
  const [dropRequest, setDropRequest] = useState<LiveAnnotateToolbarDrop | null>(null);
  const [timerOpen, setTimerOpen] = useState(false);
  const [timer, setTimer] = useState<PresenterTimer>(DEFAULT_TIMER);
  const [timerNow, setTimerNow] = useState(() => Date.now());

  settingsRef.current = settings;
  textDraftRef.current = textDraft;
  liveRef.current = live;
  temporaryToolRef.current = temporaryTool;
  popoversRef.current = {
    palette: paletteOpen,
    emoji: emojiOpen,
    options: optionsOpen,
    history: historyOpen
  };
  busyRef.current = capturing;
  collapsedRef.current = collapsed;
  lockedRef.current = locked;
  closePromptRef.current = closePromptOpen;
  recordingModeRef.current = recordingMode;
  areaModeRef.current = areaMode;

  const scheduleRemember = useCallback((patch: Partial<LiveState>) => {
    const mapped: Record<string, unknown> = {};
    for (const [liveKey, settingKey] of Object.entries(LIVE_REMEMBER_MAP) as Array<
      [keyof LiveState, keyof LiveAnnotateRememberPatch]
    >) {
      if (liveKey in patch && patch[liveKey] !== undefined) {
        mapped[settingKey] = patch[liveKey];
      }
    }
    if (Object.keys(mapped).length === 0) return;
    rememberQueueRef.current = { ...rememberQueueRef.current, ...mapped };
    if (rememberTimerRef.current !== null) return;
    rememberTimerRef.current = window.setTimeout(() => {
      rememberTimerRef.current = null;
      const payload = rememberQueueRef.current as LiveAnnotateRememberPatch;
      rememberQueueRef.current = {};
      void api.annotate.rememberDefaults(payload).catch((reason) => {
        api.app.log('warn', 'Could not remember live annotation defaults', {
          error: errorMessage(reason)
        });
      });
    }, 250);
  }, []);

  useEffect(() => {
    return () => {
      if (rememberTimerRef.current !== null) {
        window.clearTimeout(rememberTimerRef.current);
        rememberTimerRef.current = null;
      }
    };
  }, []);

  const patchLive = useCallback(
    (patch: Partial<LiveState>) => {
      setLive((current) => ({ ...current, ...patch }));
      scheduleRemember(patch);
    },
    [scheduleRemember]
  );

  const addRecentColor = useCallback((color: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    setRecentColors((current) => {
      const next = [color.toLowerCase(), ...current.filter((item) => item !== color.toLowerCase())].slice(0, 12);
      storeStringList(RECENT_COLORS_KEY, next);
      return next;
    });
  }, []);

  const closePopovers = useCallback(() => {
    setPaletteOpen(false);
    setEmojiOpen(false);
    setOptionsOpen(false);
    setHistoryOpen(false);
    setTimerOpen(false);
  }, []);

  const toggleHistoryPanel = useCallback(() => {
    const opening = !popoversRef.current.history;
    closePopovers();
    if (opening) {
      setCollapsed(false);
      setHistoryOpen(true);
    }
  }, [closePopovers]);

  closePopoversRef.current = closePopovers;

  const clearExpandTimer = useCallback(() => {
    if (expandTimerRef.current) window.clearTimeout(expandTimerRef.current);
    expandTimerRef.current = null;
  }, []);

  const toggleCollapsed = useCallback(() => {
    clearExpandTimer();
    setCollapsed((value) => {
      if (!value) {
        closePopovers();
        setToolbarHovered(false);
      }
      return !value;
    });
  }, [clearExpandTimer, closePopovers]);

  toggleCollapsedRef.current = toggleCollapsed;

  const applyInit = useCallback((next: LiveAnnotateInit | null) => {
    if (!next) {
      engineRef.current?.reset();
      documentRef.current = null;
      setActive(false);
      setInit(null);
      setToolbarDisplayId(null);
      setTemporaryTool(null);
      textCancelRef.current = false;
      setTextDraft(null);
      setCapturing(false);
      setPaletteOpen(false);
      setEmojiOpen(false);
      setOptionsOpen(false);
      setHistoryOpen(false);
      setTimerOpen(false);
      setRecordingMode(false);
      setNotice(null);
      setSelectionBox(null);
      setSpotlight(null);
      setClosePromptOpen(false);
      setLocked(false);
      setPaused(false);
      pointerInWindowRef.current = false;
      setDraggingToolbar(false);
      dragRef.current = null;
      pillDragRef.current = null;
      suppressPillClickRef.current = false;
      setDropRequest(null);
      areaModeRef.current = false;
      areaReturnToolRef.current = null;
      setAreaMode(false);
      setAreaSelection(null);
      setTimer(DEFAULT_TIMER);
      setTimerNow(Date.now());
      return;
    }
    const raw = Array.isArray(next.document) ? (next.document as LiveAnnotation[]) : [];
    const localBounds: SelectionRect = {
      x: 0,
      y: 0,
      width: next.windowBounds.width,
      height: next.windowBounds.height
    };
    const scaled = Boolean(next.documentBounds && !sameRect(next.documentBounds, localBounds));
    const annotations = scaled && next.documentBounds
      ? scaleLiveAnnotations(raw, next.documentBounds, localBounds)
      : cloneLiveAnnotations(raw);
    documentRef.current = {
      displayId: next.display.id,
      annotations,
      sync: raw.length > 0 || scaled
    };
    engineRef.current?.load(annotations);
    if (engineRef.current && (raw.length > 0 || scaled)) {
      api.annotate.setDocument(next.display.id, annotations);
      documentRef.current.sync = false;
    }
    setInit(next);
    setActive(true);
    setToolbarDisplayId((current) =>
      next.toolbar ? next.display.id : current === next.display.id ? null : current
    );
    setSettings(next.settings);
    setLive(liveStateFrom(next));
    setTemporaryTool(null);
    textCancelRef.current = false;
    setTextDraft(null);
    setCapturing(false);
    setPaletteOpen(false);
    setEmojiOpen(false);
    setOptionsOpen(false);
    setHistoryOpen(false);
    setTimerOpen(false);
    setRecordingMode(false);
    setNotice(null);
    setSelectionBox(null);
    setLocked(next.locked);
    setClosePromptOpen(false);
    pointerInWindowRef.current = false;
    setToolbarHovered(false);
    setDraggingToolbar(false);
    dragRef.current = null;
    pillDragRef.current = null;
    suppressPillClickRef.current = false;
    if (next.fresh) setDropRequest(null);
    areaModeRef.current = false;
    areaReturnToolRef.current = null;
    setAreaMode(false);
    setAreaSelection(null);
    if (next.fresh) {
      setCollapsed(next.settings.annotate.startCollapsed);
      setToolbarOffset(
        loadToolbarOffset(next.display.id, next.settings.annotate.toolbarPosition)
      );
    }
    setHistoryVersion((value) => value + 1);
  }, []);

  const chooseTool = useCallback(
    (tool: LiveAnnotateTool) => {
      if (areaModeRef.current) {
        areaModeRef.current = false;
        areaReturnToolRef.current = null;
        setAreaMode(false);
        setAreaSelection(null);
      }
      setTemporaryTool(null);
      setToolbarUse((value) => value + 1);
      api.annotate.holdTool(null);
      patchLive({ tool });
      closePopovers();
      setSelectionBox(null);
      engineRef.current?.clearSelection();
      void api.annotate.selectTool(tool).catch((reason) => {
        setNotice({ text: errorMessage(reason), kind: 'error' });
      });
    },
    [closePopovers, patchLive]
  );

  chooseToolRef.current = chooseTool;

  const applyPreset = useCallback(
    (preset: (typeof LIVE_PRESETS)[number]) => {
      chooseTool(preset.tool);
      patchLive(preset.patch);
      setNotice({ text: `${preset.label} preset applied`, kind: 'success' });
    },
    [chooseTool, patchLive]
  );

  const commitText = useCallback(() => {
    const draft = textDraftRef.current;
    if (!draft) return;
    textCancelRef.current = false;
    textDraftRef.current = null;
    setTextDraft(null);
    const value = draft.value.trim();
    if (!value) return;
    if (draft.kind === 'text') {
      if (draft.id) engineRef.current?.updateAnnotation(draft.id, value);
      else engineRef.current?.addText(draft.x, draft.y, value);
    } else if (draft.id) {
      engineRef.current?.updateAnnotation(draft.id, value);
    } else {
      engineRef.current?.addNote({
        x: draft.x,
        y: draft.y,
        width: draft.width,
        height: draft.height,
        text: value,
        color: draft.color ?? liveRef.current.noteColor,
        textColor: draft.textColor ?? contrastColor(liveRef.current.noteColor),
        fontSize: draft.fontSize ?? Math.max(14, liveRef.current.textSize * 0.7),
        fontFamily: draft.fontFamily ?? liveRef.current.fontFamily,
        bold: draft.bold ?? liveRef.current.textBold
      });
    }
  }, []);

  const stopMagnifier = useCallback(() => {
    const current = magnifierRef.current;
    if (!current) return;
    magnifierRef.current = null;
    current.stream.getTracks().forEach((track) => track.stop());
    current.video.pause();
    current.video.srcObject = null;
    current.video.remove();
    engineRef.current?.renderNow();
  }, []);

  useEffect(() => {
    const effective = temporaryTool ?? live.tool;
    if (!active || paused || effective !== 'magnifier') {
      stopMagnifier();
      return;
    }
    let cancelled = false;
    const start = async () => {
      try {
        stopMagnifier();
        const source = await api.annotate.magnifierSource();
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.className = 'annotate-magnifier-video';
        document.body.appendChild(video);
        const constraints = {
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: source.sourceId,
              maxWidth: Math.round(source.display.bounds.width * source.display.scaleFactor),
              maxHeight: Math.round(source.display.bounds.height * source.display.scaleFactor)
            }
          }
        } as unknown as MediaStreamConstraints;
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        video.srcObject = stream;
        await video.play();
        if (cancelled || (temporaryToolRef.current ?? liveRef.current.tool) !== 'magnifier') {
          stream.getTracks().forEach((track) => track.stop());
          video.remove();
          return;
        }
        magnifierRef.current = { stream, video, source };
        engineRef.current?.renderNow();
      } catch (reason) {
        if (cancelled) return;
        setNotice({ text: `Magnifier could not start: ${errorMessage(reason)}`, kind: 'error' });
        chooseToolRef.current('pen');
      }
    };
    void start();
    return () => {
      cancelled = true;
      stopMagnifier();
    };
  }, [active, paused, live.tool, temporaryTool, stopMagnifier]);

  useEffect(() => clearExpandTimer, [clearExpandTimer]);

  const composeSnapshot = useCallback(async (crop?: SelectionRect) => {
    engineRef.current?.renderNow();
    const canvas = canvasRef.current;
    if (!canvas) throw new Error('The drawing layer is not ready');
    const layer = document.createElement('canvas');
    layer.width = canvas.width;
    layer.height = canvas.height;
    const layerCtx = layer.getContext('2d');
    if (!layerCtx) throw new Error('The drawing layer is not ready');
    layerCtx.drawImage(canvas, 0, 0);
    const shot = await api.annotate.snapshotScreen();
    if (liveRef.current.tool === 'pointer' || lockedRef.current) {
      const point = lastPointerRef.current;
      const inside = pointerOverToolbar(point.x, point.y);
      hoverRef.current = inside;
      api.annotate.setToolbarHover(inside);
    }
    const screen = await loadImage(shot.dataUrl);
    const output = document.createElement('canvas');
    output.width = screen.naturalWidth;
    output.height = screen.naturalHeight;
    const ctx = output.getContext('2d');
    if (!ctx) throw new Error('The snapshot could not be composed');
    ctx.drawImage(screen, 0, 0);
    const scaleX = layer.width / Math.max(1, window.innerWidth);
    const scaleY = layer.height / Math.max(1, window.innerHeight);
    const sourceX = Math.max(0, (shot.display.bounds.x - shot.windowBounds.x) * scaleX);
    const sourceY = Math.max(0, (shot.display.bounds.y - shot.windowBounds.y) * scaleY);
    const sourceWidth = Math.min(layer.width - sourceX, shot.display.bounds.width * scaleX);
    const sourceHeight = Math.min(layer.height - sourceY, shot.display.bounds.height * scaleY);
    if (sourceWidth > 0 && sourceHeight > 0) {
      ctx.drawImage(layer, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, output.width, output.height);
    }
    let result = output;
    if (crop) {
      const viewWidth = Math.max(1, window.innerWidth);
      const viewHeight = Math.max(1, window.innerHeight);
      const left = Math.min(Math.max(0, crop.x), viewWidth);
      const top = Math.min(Math.max(0, crop.y), viewHeight);
      const width = Math.max(1, Math.min(crop.width, viewWidth - left));
      const height = Math.max(1, Math.min(crop.height, viewHeight - top));
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = Math.max(1, Math.round((width / viewWidth) * output.width));
      cropCanvas.height = Math.max(1, Math.round((height / viewHeight) * output.height));
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) throw new Error('The snapshot could not be cropped');
      cropCtx.drawImage(
        output,
        (left / viewWidth) * output.width,
        (top / viewHeight) * output.height,
        (width / viewWidth) * output.width,
        (height / viewHeight) * output.height,
        0,
        0,
        cropCanvas.width,
        cropCanvas.height
      );
      result = cropCanvas;
    }
    return {
      dataUrl: result.toDataURL('image/png'),
      displayLabel: shot.display.label,
      shot
    };
  }, []);

  const saveSnapshot = useCallback(async (crop?: SelectionRect) => {
    if (busyRef.current || !active) return;
    busyRef.current = true;
    setCapturing(true);
    commitText();
    setNotice(null);
    try {
      const result = await composeSnapshot(crop);
      const saved = await api.annotate.saveSnapshot({
        dataUrl: result.dataUrl,
        displayLabel: result.displayLabel
      });
      if (saved.canceled) setNotice({ text: 'Save canceled', kind: 'error' });
      else if (saved.copied && saved.galleryRecordId) {
        setNotice({ text: crop ? 'Selected area copied and saved to Gallery' : 'Snapshot copied and added to Gallery', kind: 'success' });
      } else if (saved.copied) {
        setNotice({ text: crop ? 'Selected area copied to clipboard' : 'Snapshot copied to clipboard', kind: 'success' });
      } else if (saved.path) setNotice({ text: `Saved ${saved.path.split(/[\\/]/).pop() ?? 'image'}`, kind: 'success' });
      else if (saved.galleryRecordId) setNotice({ text: crop ? 'Selected area saved to Gallery' : 'Snapshot saved to Gallery', kind: 'success' });
      else setNotice({ text: crop ? 'Selected area saved' : 'Snapshot saved', kind: 'success' });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  }, [active, commitText, composeSnapshot]);

  const sendSnapshotToEditor = useCallback(async () => {
    if (busyRef.current || !active) return;
    busyRef.current = true;
    setCapturing(true);
    commitText();
    setNotice(null);
    try {
      const result = await composeSnapshot();
      await api.annotate.sendToEditor({
        dataUrl: result.dataUrl,
        displayLabel: result.displayLabel
      });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  }, [active, commitText, composeSnapshot]);

  const printSnapshot = useCallback(async () => {
    if (busyRef.current || !active) return;
    busyRef.current = true;
    setCapturing(true);
    commitText();
    setNotice(null);
    try {
      const result = await composeSnapshot();
      await api.annotate.printSnapshot(result.dataUrl);
      setNotice({ text: 'Print dialog closed', kind: 'success' });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  }, [active, commitText, composeSnapshot]);

  const copySnapshot = useCallback(async () => {
    if (busyRef.current || !active) return;
    busyRef.current = true;
    setCapturing(true);
    commitText();
    setNotice(null);
    try {
      const result = await composeSnapshot();
      await api.annotate.copySnapshot(result.dataUrl);
      setNotice({ text: 'Snapshot copied to clipboard', kind: 'success' });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  }, [active, commitText, composeSnapshot]);

  const pickColor = useCallback(async (point: { x: number; y: number }) => {
    if (busyRef.current || !active) return;
    busyRef.current = true;
    setCapturing(true);
    try {
      const shot = await api.annotate.snapshotScreen(point);
      const screen = await loadImage(shot.dataUrl);
      const scaleX = screen.naturalWidth / Math.max(1, shot.display.bounds.width);
      const scaleY = screen.naturalHeight / Math.max(1, shot.display.bounds.height);
      const sourceX = (point.x - (shot.display.bounds.x - shot.windowBounds.x)) * scaleX;
      const sourceY = (point.y - (shot.display.bounds.y - shot.windowBounds.y)) * scaleY;
      const sample = document.createElement('canvas');
      sample.width = 1;
      sample.height = 1;
      const ctx = sample.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('The color picker is not available');
      ctx.drawImage(screen, sourceX, sourceY, 1, 1, 0, 0, 1, 1);
      const color = rgbToHex(ctx.getImageData(0, 0, 1, 1).data);
      addRecentColor(color);
      setLive((current) => ({ ...current, penColor: color, tool: 'pen' }));
      scheduleRemember({ penColor: color, tool: 'pen' });
      void api.annotate.selectTool('pen');
      setNotice({ text: `Picked ${color.toUpperCase()}`, kind: 'success' });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  }, [active, addRecentColor, scheduleRemember]);

  const cancelAreaSelection = useCallback(() => {
    if (!areaModeRef.current) return;
    areaModeRef.current = false;
    setAreaMode(false);
    setAreaSelection(null);
    const previous = areaReturnToolRef.current;
    areaReturnToolRef.current = null;
    if (previous) chooseTool(previous);
    setNotice({ text: 'Area save canceled', kind: 'error' });
  }, [chooseTool]);

  const beginAreaSave = useCallback(() => {
    if (busyRef.current || !active) return;
    commitText();
    closePopovers();
    const previousTool = liveRef.current.tool;
    areaReturnToolRef.current = previousTool;
    if (lockedRef.current) {
      setLocked(false);
      void api.annotate.setLocked(false);
    }
    if (previousTool === 'pointer' || previousTool === 'magnifier') {
      chooseTool('pen');
    }
    areaModeRef.current = true;
    setAreaMode(true);
    setAreaSelection(null);
    setToolbarUse((value) => value + 1);
    setNotice({ text: 'Drag the area to save. Esc cancels.', kind: 'success' });
  }, [active, chooseTool, closePopovers, commitText]);

  beginAreaSaveRef.current = () => beginAreaSave();

  const finishAreaSelection = useCallback(
    (rect: SelectionRect) => {
      areaModeRef.current = false;
      setAreaMode(false);
      setAreaSelection(null);
      const previous = areaReturnToolRef.current;
      areaReturnToolRef.current = null;
      if (previous) chooseTool(previous);
      void saveSnapshot(rect);
    },
    [chooseTool, saveSnapshot]
  );

  saveRef.current = () => void saveSnapshot();
  copyRef.current = () => void copySnapshot();
  editorRef.current = () => void sendSnapshotToEditor();
  printRef.current = () => void printSnapshot();
  pickColorRef.current = (point) => void pickColor(point);
  areaCallbackRef.current = finishAreaSelection;
  areaCancelRef.current = cancelAreaSelection;

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!active || (live.tool !== 'pointer' && !locked)) return;
    const point = lastPointerRef.current;
    const inside = pointerOverToolbar(point.x, point.y);
    hoverRef.current = inside;
    api.annotate.setToolbarHover(inside);
  }, [active, live.tool, locked]);

  useEffect(() => {
    let alive = true;
    const offInit = api.annotate.onInit((next) => {
      if (alive) applyInit(next);
    });
    const offState = api.annotate.onState((next: LiveAnnotateState) => {
      if (!alive) return;
      setLocked(next.locked);
      setPaused(next.paused);
      setRecordingMode(next.recordingMode);
      if (next.recordingMode) {
        setPaletteOpen(false);
        setEmojiOpen(false);
        setOptionsOpen(false);
        setHistoryOpen(false);
        setTimerOpen(false);
        setAreaMode(false);
        setAreaSelection(null);
        setTextDraft(null);
      }
      setToolbarDisplayId(next.toolbarDisplayId);
      setSpotlight(next.spotlight);
      setClosePromptOpen(next.promptOpen);
      if (next.paused) {
        setTemporaryTool(null);
        setClosePromptOpen(false);
        setPaletteOpen(false);
        setEmojiOpen(false);
        setOptionsOpen(false);
        setHistoryOpen(false);
        setTimerOpen(false);
        areaModeRef.current = false;
        areaReturnToolRef.current = null;
        setAreaMode(false);
        setAreaSelection(null);
      }
      if (!next.active) {
        setActive(false);
        setTemporaryTool(null);
        setTextDraft(null);
        setCapturing(false);
        setPaletteOpen(false);
        setEmojiOpen(false);
        setOptionsOpen(false);
        setHistoryOpen(false);
        setTimerOpen(false);
        setSelectionBox(null);
        setClosePromptOpen(false);
        setSpotlight(null);
        areaModeRef.current = false;
        areaReturnToolRef.current = null;
        setAreaMode(false);
        setAreaSelection(null);
        return;
      }
      const previous = settingsRef.current;
      const changed = !previous || liveSettingsKey(previous) !== liveSettingsKey(next.settings);
      setSettings(next.settings);
      setLive((current) => ({
        ...current,
        tool: next.tool,
        ...(changed
          ? {
              penColor: next.settings.annotate.color,
              penWidth: next.settings.annotate.width,
              highlighterColor: next.settings.annotate.highlighterColor,
              highlighterWidth: next.settings.annotate.highlighterWidth,
              textSize: next.settings.annotate.textSize,
              textBold: next.settings.annotate.textBold,
              textBackground: next.settings.annotate.textBackground,
              textOutline: next.settings.annotate.textOutline,
              noteColor: next.settings.annotate.noteColor,
              shapeFill: next.settings.annotate.shapeFill,
              shapeDashed: next.settings.annotate.shapeDashed,
              emoji: next.settings.annotate.emoji,
              showClicks: next.settings.annotate.showClicks,
              clickEffect: next.settings.annotate.clickEffect,
              clickEffectTools: next.settings.annotate.clickEffectTools,
              showPointerRing: next.settings.annotate.showPointerRing,
              dimOpacity: next.settings.annotate.dimOpacity,
              autoClearSeconds: next.settings.annotate.autoClearSeconds,
              includeInRecording: next.settings.annotate.includeInRecording,
              reduceMotion: next.settings.annotate.reduceMotion,
              toolbarOnEveryMonitor: next.settings.annotate.toolbarOnEveryMonitor,
              toolbarFollowMouse: next.settings.annotate.toolbarFollowMouse,
              fontFamily: next.settings.editor.fontFamily,
              laserMode: next.settings.annotate.laserMode,
              magnifierSize: next.settings.annotate.magnifierSize,
              magnifierZoom: next.settings.annotate.magnifierZoom
            }
          : {})
      }));
    });
    const offPrompt = api.annotate.onClosePrompt(() => {
      if (!alive) return;
      setClosePromptOpen(true);
      setPaletteOpen(false);
      setEmojiOpen(false);
      setOptionsOpen(false);
      setHistoryOpen(false);
      setTimerOpen(false);
    });
    const offDrop = api.annotate.onToolbarDrop((drop) => {
      if (alive) setDropRequest(drop);
    });
    api.annotate
      .getInit()
      .then((next) => {
        if (alive) applyInit(next);
      })
      .catch((reason) => {
        if (alive) setNotice({ text: errorMessage(reason), kind: 'error' });
      });
    return () => {
      alive = false;
      offInit();
      offState();
      offPrompt();
      offDrop();
    };
  }, [applyInit]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const uiCanvas = uiCanvasRef.current;
    if (!canvas || !uiCanvas) return;
    const ctx = canvas.getContext('2d');
    const uiCtx = uiCanvas.getContext('2d');
    if (!ctx || !uiCtx) return;

    interface HistoryEntry {
      annotations: LiveAnnotation[];
      bytes: number;
      label: string;
    }

    let annotations: LiveAnnotation[] = [];
    let undoStack: HistoryEntry[] = [];
    let redoStack: HistoryEntry[] = [];
    let current: LiveAnnotation | null = null;
    let drawing = false;
    let erasing = false;
    let areaSelecting = false;
    let areaStart = { x: 0, y: 0 };
    let areaCurrent = { x: 0, y: 0 };
    let docDirty = false;
    let eraseBefore: LiveAnnotation[] | null = null;
    let erasePushed = false;
    let laser: LaserStroke[] = [];
    let rings: ClickRing[] = [];
    let reactions: Reaction[] = [];
    let frame = 0;
    let inkDirty = true;
    let selectedId: string | null = null;
    let selectionMode: 'move' | 'resize' | null = null;
    let selectionHandle = '';
    let selectionStart = { x: 0, y: 0 };
    let selectionOriginal: LiveAnnotation | null = null;
    let selectionOriginalBounds: AnnotationBounds | null = null;
    let selectionMoved = false;
    const inkCanvas = document.createElement('canvas');
    const inkCtx = inkCanvas.getContext('2d');
    if (!inkCtx) return;

    const bump = () => setHistoryVersion((value) => value + 1);
    const activeTool = (): LiveAnnotateTool =>
      temporaryToolRef.current ?? liveRef.current.tool;

    const trimHistory = (stack: HistoryEntry[]) => {
      let bytes = stack.reduce((total, entry) => total + entry.bytes, 0);
      while (
        stack.length > MAX_UNDO_STEPS ||
        (bytes > MAX_UNDO_BYTES && stack.length > 1)
      ) {
        bytes -= stack.shift()?.bytes ?? 0;
      }
    };

    const snapshotEntry = (source: LiveAnnotation[], label: string): HistoryEntry => {
      const copy = cloneLiveAnnotations(source);
      return { annotations: copy, bytes: estimateAnnotationBytes(copy), label };
    };

    const saveUndo = (label = 'Change') => {
      undoStack.push(snapshotEntry(annotations, label));
      trimHistory(undoStack);
      redoStack = [];
      bump();
    };

    const notifyDocument = () => {
      const document = documentRef.current;
      if (!document) return;
      docDirty = false;
      api.annotate.setDocument(document.displayId, annotations);
    };

    const setSelection = (id: string | null) => {
      selectedId = id;
      if (!id) {
        setSelectionBox(null);
        return;
      }
      const annotation = annotations.find((item) => item.id === id);
      if (!annotation || isEraseMask(annotation)) {
        selectedId = null;
        setSelectionBox(null);
        return;
      }
      const bounds = annotationBounds(annotation, ctx);
      setSelectionBox({ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height });
      wake();
    };

    const clearSelection = () => {
      selectedId = null;
      selectionMode = null;
      selectionHandle = '';
      selectionOriginal = null;
      selectionOriginalBounds = null;
      setSelectionBox(null);
      wake();
    };

    const resizeSurface = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(window.innerWidth * dpr));
      const height = Math.max(1, Math.round(window.innerHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        uiCanvas.width = width;
        uiCanvas.height = height;
        inkCanvas.width = width;
        inkCanvas.height = height;
        inkDirty = true;
      }
    };

    const drawInk = () => {
      const dpr = window.devicePixelRatio || 1;
      inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      inkCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (const annotation of annotations) {
        if (isEraseMask(annotation)) {
          if (annotation.points.length === 0) continue;
          inkCtx.save();
          inkCtx.globalCompositeOperation = 'destination-out';
          inkCtx.strokeStyle = '#000';
          inkCtx.fillStyle = '#000';
          inkCtx.lineWidth = annotation.radius * 2;
          inkCtx.lineCap = 'round';
          inkCtx.lineJoin = 'round';
          if (annotation.points.length === 1) {
            const point = annotation.points[0];
            inkCtx.beginPath();
            inkCtx.arc(point.x, point.y, annotation.radius, 0, Math.PI * 2);
            inkCtx.fill();
          } else {
            inkCtx.beginPath();
            inkCtx.moveTo(annotation.points[0].x, annotation.points[0].y);
            for (const point of annotation.points.slice(1)) inkCtx.lineTo(point.x, point.y);
            inkCtx.stroke();
          }
          inkCtx.restore();
        } else {
          drawAnnotation(inkCtx, annotation);
        }
      }
      inkDirty = false;
    };

    const drawShapeSelection = () => {
      if (recordingModeRef.current) return;
      if (activeTool() !== 'select') return;
      if (!selectedId) return;
      const annotation = annotations.find((item) => item.id === selectedId);
      if (!annotation || isEraseMask(annotation)) return;
      const bounds = annotationBounds(annotation, ctx);
      uiCtx.save();
      uiCtx.strokeStyle = '#1e90ff';
      uiCtx.lineWidth = 1.5;
      uiCtx.setLineDash([5, 4]);
      uiCtx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
      uiCtx.setLineDash([]);
      const handles = selectionHandles(bounds);
      for (const handle of handles) {
        uiCtx.fillStyle = '#ffffff';
        uiCtx.strokeStyle = '#1e90ff';
        uiCtx.lineWidth = 1.5;
        uiCtx.fillRect(handle.x - 4, handle.y - 4, 8, 8);
        uiCtx.strokeRect(handle.x - 4, handle.y - 4, 8, 8);
      }
      uiCtx.restore();
    };

    const drawMagnifier = () => {
      const magnifier = magnifierRef.current;
      if (!magnifier) return;
      const { video, source } = magnifier;
      const state = liveRef.current;
      const radius = Math.max(60, state.magnifierSize);
      const zoom = Math.max(1.5, state.magnifierZoom);
      const display = source.display;
      const bounds = source.windowBounds;
      const displayLeft = display.bounds.x - bounds.x;
      const displayTop = display.bounds.y - bounds.y;
      const displayWidth = display.bounds.width;
      const displayHeight = display.bounds.height;
      const cursor = lastPointerRef.current;
      const sourceRadius = radius / zoom;
      const sourceX = Math.min(
        Math.max(cursor.x, displayLeft + sourceRadius + 8),
        displayLeft + displayWidth - sourceRadius - 8
      );
      const sourceY = Math.min(
        Math.max(cursor.y, displayTop + sourceRadius + 8),
        displayTop + displayHeight - sourceRadius - 8
      );
      const margin = 16;
      const offset = radius + sourceRadius + 44;
      const preferredX = sourceX < displayLeft + displayWidth / 2 ? sourceX + offset : sourceX - offset;
      const lensX = Math.min(
        Math.max(preferredX, margin + radius),
        window.innerWidth - margin - radius
      );
      const lensY = Math.min(
        Math.max(sourceY, margin + radius),
        window.innerHeight - margin - radius
      );
      uiCtx.save();
      uiCtx.strokeStyle = 'rgba(30, 144, 255, 0.85)';
      uiCtx.lineWidth = 1.5;
      uiCtx.setLineDash([6, 5]);
      uiCtx.beginPath();
      uiCtx.moveTo(sourceX, sourceY);
      uiCtx.lineTo(lensX, lensY);
      uiCtx.stroke();
      uiCtx.setLineDash([]);
      uiCtx.beginPath();
      uiCtx.arc(sourceX, sourceY, Math.max(10, sourceRadius * 0.65), 0, Math.PI * 2);
      uiCtx.stroke();
      if (video.readyState >= 2) {
        const videoX = ((sourceX - displayLeft) / displayWidth) * video.videoWidth;
        const videoY = ((sourceY - displayTop) / displayHeight) * video.videoHeight;
        const videoRadius = (sourceRadius / displayWidth) * video.videoWidth;
        uiCtx.save();
        uiCtx.beginPath();
        uiCtx.arc(lensX, lensY, radius, 0, Math.PI * 2);
        uiCtx.clip();
        uiCtx.drawImage(
          video,
          videoX - videoRadius,
          videoY - videoRadius,
          videoRadius * 2,
          videoRadius * 2,
          lensX - radius,
          lensY - radius,
          radius * 2,
          radius * 2
        );
        uiCtx.restore();
      } else {
        uiCtx.beginPath();
        uiCtx.arc(lensX, lensY, radius, 0, Math.PI * 2);
        uiCtx.fillStyle = 'rgba(8, 12, 18, 0.78)';
        uiCtx.fill();
      }
      uiCtx.save();
      uiCtx.beginPath();
      uiCtx.arc(lensX, lensY, radius, 0, Math.PI * 2);
      uiCtx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      uiCtx.lineWidth = 3;
      uiCtx.stroke();
      uiCtx.strokeStyle = 'rgba(30, 144, 255, 0.9)';
      uiCtx.lineWidth = 1.5;
      uiCtx.beginPath();
      uiCtx.moveTo(lensX - 10, lensY);
      uiCtx.lineTo(lensX + 10, lensY);
      uiCtx.moveTo(lensX, lensY - 10);
      uiCtx.lineTo(lensX, lensY + 10);
      uiCtx.stroke();
      uiCtx.restore();
      uiCtx.restore();
    };

    const paint = () => {
      frame = 0;
      resizeSurface();
      if (inkDirty) drawInk();
      const dpr = window.devicePixelRatio || 1;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const now = performance.now();
      const state = liveRef.current;
      const reduceMotion = state.reduceMotion || prefersReducedMotion();
      const context = ctx as CanvasRenderingContext2D;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      if (state.dimOpacity > 0) {
        context.fillStyle = `rgba(4, 8, 12, ${state.dimOpacity})`;
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(inkCanvas, 0, 0, width, height);

      const fadeMs = Math.max(150, (settingsRef.current?.laser.fadeSeconds ?? 1.5) * 1000);
      const cutoff = now - fadeMs;
      for (const stroke of laser) {
        let expired = 0;
        while (expired < stroke.points.length && stroke.points[expired].t < cutoff) expired += 1;
        if (expired) stroke.points.splice(0, expired);
      }
      laser = laser.filter((stroke) => stroke.points.length > 0);
      const laserColor = settingsRef.current?.laser.color ?? '#ff3b30';
      const laserWidth = settingsRef.current?.laser.width ?? 4;
      const mode = settingsRef.current?.annotate.laserMode ?? 'line';
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.strokeStyle = laserColor;
      context.fillStyle = laserColor;
      for (const stroke of laser) {
        if (mode === 'dot') {
          for (const point of stroke.points) {
            const remaining = fadeMs - (now - point.t);
            context.globalAlpha = Math.max(0, Math.min(1, remaining / Math.min(fadeMs * 0.25, 300)));
            context.beginPath();
            context.arc(point.x, point.y, Math.max(2, laserWidth), 0, Math.PI * 2);
            context.fill();
          }
          continue;
        }
        for (let index = 1; index < stroke.points.length; index += 1) {
          const from = stroke.points[index - 1];
          const to = stroke.points[index];
          const remaining = Math.max(0, Math.min(1, (fadeMs - (now - to.t)) / Math.min(fadeMs * 0.25, 300)));
          context.globalAlpha = remaining;
          context.lineWidth =
            mode === 'comet' && !reduceMotion
              ? Math.max(1, laserWidth * (0.35 + remaining * 0.9))
              : laserWidth;
          context.beginPath();
          context.moveTo(from.x, from.y);
          context.lineTo(to.x, to.y);
          context.stroke();
        }
      }
      context.globalAlpha = 1;

      const ringLife = 650;
      rings = rings.filter((ring) => now - ring.start < ringLife);
      for (const ring of rings) {
        const progress = (now - ring.start) / ringLife;
        const alpha = Math.max(0, 1 - progress);
        context.globalAlpha = alpha;
        context.strokeStyle = ring.color;
        context.fillStyle = ring.color;
        if (ring.style === 'dot') {
          context.beginPath();
          context.arc(ring.x, ring.y, reduceMotion ? 4 : 5, 0, Math.PI * 2);
          context.fill();
        } else if (ring.style === 'ripple') {
          const grow = reduceMotion ? 0 : progress;
          context.lineWidth = 2.5;
          context.beginPath();
          context.arc(ring.x, ring.y, 10 + grow * 26, 0, Math.PI * 2);
          context.stroke();
          context.globalAlpha = alpha * 0.55;
          context.beginPath();
          context.arc(ring.x, ring.y, 6 + grow * 14, 0, Math.PI * 2);
          context.stroke();
        } else {
          context.lineWidth = 3;
          context.beginPath();
          context.arc(ring.x, ring.y, reduceMotion ? 14 : 10 + progress * 30, 0, Math.PI * 2);
          context.stroke();
        }
      }
      context.globalAlpha = 1;

      reactions = reactions.filter((reaction) => now - reaction.start < 1700);
      for (const reaction of reactions) {
        const progress = (now - reaction.start) / 1700;
        const grow = reduceMotion ? 1 : Math.min(1, progress * 3);
        const scale = reduceMotion
          ? 1
          : 0.7 + grow * 0.5 + Math.sin(Math.min(1, progress * 1.4) * Math.PI) * 0.18;
        const alpha = progress < 0.7 ? 1 : Math.max(0, (1 - progress) / 0.3);
        context.save();
        context.globalAlpha = alpha;
        context.font = `${Math.round(54 * scale)}px "Segoe UI Emoji", "Apple Color Emoji", system-ui, sans-serif`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(reaction.emoji, reaction.x, reaction.y - (reduceMotion ? 0 : progress * 70));
        context.restore();
      }

      uiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      uiCtx.clearRect(0, 0, width, height);
      if (!recordingModeRef.current) {
        drawShapeSelection();
        if (activeTool() === 'magnifier') drawMagnifier();
        if (state.showPointerRing && pointerInWindowRef.current) {
          const cursor = lastPointerRef.current;
          const radius = Math.max(12, Math.min(28, 8 + state.penWidth * 2));
          uiCtx.save();
          uiCtx.beginPath();
          uiCtx.arc(cursor.x, cursor.y, radius, 0, Math.PI * 2);
          uiCtx.lineWidth = 4;
          uiCtx.strokeStyle = 'rgba(6, 12, 20, 0.7)';
          uiCtx.stroke();
          uiCtx.beginPath();
          uiCtx.arc(cursor.x, cursor.y, radius, 0, Math.PI * 2);
          uiCtx.lineWidth = 2;
          uiCtx.strokeStyle = state.penColor;
          uiCtx.stroke();
          uiCtx.restore();
        }
      }

      if (laser.length > 0 || rings.length > 0 || reactions.length > 0 || activeTool() === 'magnifier') {
        frame = window.requestAnimationFrame(paint);
      }
    };

    const wake = () => {
      if (!frame) frame = window.requestAnimationFrame(paint);
    };

    const addRing = (x: number, y: number, tool: LiveAnnotateTool) => {
      const state = liveRef.current;
      if (!state.showClicks || !state.clickEffectTools.includes(tool)) return;
      rings.push({
        x,
        y,
        start: performance.now(),
        color: state.penColor,
        style: state.clickEffect
      });
    };

    const pointFrom = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });

    const areaRect = (): SelectionRect => {
      const x = Math.min(areaStart.x, areaCurrent.x);
      const y = Math.min(areaStart.y, areaCurrent.y);
      return {
        x,
        y,
        width: Math.abs(areaCurrent.x - areaStart.x),
        height: Math.abs(areaCurrent.y - areaStart.y)
      };
    };

    const updateAreaSelection = () => {
      const rect = areaRect();
      setAreaSelection({ left: rect.x, top: rect.y, width: rect.width, height: rect.height });
    };

    const pushPath = (point: { x: number; y: number }): PathAnnotation => {
      const state = liveRef.current;
      const highlighter = state.tool === 'highlighter';
      return {
        id: uid(),
        type: 'path',
        tool: highlighter ? 'marker' : 'pen',
        points: [point],
        color: highlighter ? state.highlighterColor : state.penColor,
        width: highlighter ? Math.max(1, state.highlighterWidth / 3.2) : state.penWidth,
        dashed: state.shapeDashed
      };
    };

    const pushShape = (point: { x: number; y: number }, tool: ShapeAnnotation['shape']): ShapeAnnotation => {
      const state = liveRef.current;
      const control =
        tool === 'curve' || tool === 'curvedArrow' ? curveControl(point, point) : undefined;
      return {
        id: uid(),
        type: 'shape',
        shape: tool,
        start: point,
        end: point,
        ...(control ? { control } : {}),
        color: state.penColor,
        width: state.penWidth,
        dashed: state.shapeDashed,
        fill: state.shapeFill
      };
    };

    const eraseAt = (point: { x: number; y: number }) => {
      let changed = false;
      for (let index = annotations.length - 1; index >= 0; index -= 1) {
        const annotation = annotations[index];
        if (isEraseMask(annotation)) continue;
        if (annotationHit(point, annotation, 12)) {
          annotations.splice(index, 1);
          changed = true;
        }
      }
      if (changed) {
        if (!erasePushed && eraseBefore) {
          undoStack.push({
            annotations: eraseBefore,
            bytes: estimateAnnotationBytes(eraseBefore),
            label: 'Erase drawing'
          });
          trimHistory(undoStack);
          redoStack = [];
          erasePushed = true;
          bump();
        }
        docDirty = true;
        inkDirty = true;
        if (selectedId && !annotations.some((item) => item.id === selectedId)) clearSelection();
        wake();
      }
    };

    const addStep = (x: number, y: number) => {
      const state = liveRef.current;
      saveUndo('Numbered step');
      const annotation: StepAnnotation = {
        id: uid(),
        type: 'step',
        x,
        y,
        number: nextStepNumber(
          annotations.filter((item): item is Annotation => !isEraseMask(item))
        ),
        color: state.penColor,
        radius: Math.max(14, state.penWidth * 4)
      };
      annotations.push(annotation);
      inkDirty = true;
      bump();
      notifyDocument();
      wake();
    };

    const addText = (x: number, y: number, text: string) => {
      const state = liveRef.current;
      saveUndo('Text');
      const annotation: TextAnnotation = {
        id: uid(),
        type: 'text',
        x,
        y,
        text,
        color: state.penColor,
        fontSize: state.textSize,
        fontFamily: state.fontFamily,
        bold: state.textBold,
        background: state.textBackground,
        outline: state.textOutline
      };
      annotations.push(annotation);
      inkDirty = true;
      bump();
      notifyDocument();
      wake();
    };

    const addNote = (draft: NoteDraft) => {
      saveUndo('Note');
      ctx.save();
      ctx.font = `${draft.bold ? '700' : '400'} ${draft.fontSize}px ${draft.fontFamily}`;
      const lines = wrapText(ctx, draft.text, Math.max(30, draft.width - 24));
      ctx.restore();
      const height = Math.max(120, lines.length * draft.fontSize * 1.25 + 24);
      const annotation: NoteAnnotation = {
        id: uid(),
        type: 'note',
        x: draft.x,
        y: draft.y,
        width: Math.max(180, draft.width),
        height,
        text: draft.text,
        color: draft.color,
        textColor: draft.textColor,
        fontSize: draft.fontSize,
        fontFamily: draft.fontFamily,
        bold: draft.bold,
        tail: { x: draft.x + 28, y: draft.y + height + 26 }
      };
      annotations.push(annotation);
      inkDirty = true;
      bump();
      notifyDocument();
      wake();
    };

    const updateAnnotation = (id: string, text: string) => {
      const annotation = annotations.find((item) => item.id === id);
      if (!annotation || isEraseMask(annotation)) return;
      if (annotation.type !== 'text' && annotation.type !== 'note') return;
      saveUndo('Edit text');
      annotation.text = text;
      if (annotation.type === 'note') {
        ctx.save();
        ctx.font = `${annotation.bold ? '700' : '400'} ${annotation.fontSize}px ${annotation.fontFamily}`;
        const lines = wrapText(ctx, text, Math.max(30, annotation.width - 24));
        ctx.restore();
        annotation.height = Math.max(annotation.height, lines.length * annotation.fontSize * 1.25 + 24);
      }
      inkDirty = true;
      if (selectedId === id) setSelection(id);
      bump();
      notifyDocument();
      wake();
    };

    const deleteSelected = () => {
      if (!selectedId) return;
      const index = annotations.findIndex((item) => item.id === selectedId);
      if (index < 0) return;
      saveUndo('Delete drawing');
      annotations.splice(index, 1);
      clearSelection();
      inkDirty = true;
      bump();
      notifyDocument();
      wake();
    };

    const editableAt = (x: number, y: number): EditableInfo | null => {
      const annotation = annotationAtPoint(annotations, { x, y }, ctx);
      if (!annotation || isEraseMask(annotation)) return null;
      if (annotation.type === 'note') {
        return {
          id: annotation.id,
          type: 'note',
          text: annotation.text,
          x: annotation.x,
          y: annotation.y,
          width: annotation.width,
          height: annotation.height,
          fontSize: annotation.fontSize,
          fontFamily: annotation.fontFamily,
          color: annotation.color,
          textColor: annotation.textColor,
          bold: annotation.bold
        };
      }
      if (annotation.type === 'text') {
        const bounds = annotationBounds(annotation, ctx);
        return {
          id: annotation.id,
          type: 'text',
          text: annotation.text,
          x: annotation.x,
          y: annotation.y,
          width: bounds.width,
          height: bounds.height,
          fontSize: annotation.fontSize,
          fontFamily: annotation.fontFamily,
          color: annotation.color,
          bold: annotation.bold
        };
      }
      return null;
    };

    const selectionHandles = (bounds: AnnotationBounds) => {
      const midX = bounds.x + bounds.width / 2;
      const midY = bounds.y + bounds.height / 2;
      return [
        { id: 'nw', x: bounds.x, y: bounds.y, cursor: 'nwse-resize' },
        { id: 'n', x: midX, y: bounds.y, cursor: 'ns-resize' },
        { id: 'ne', x: bounds.x + bounds.width, y: bounds.y, cursor: 'nesw-resize' },
        { id: 'e', x: bounds.x + bounds.width, y: midY, cursor: 'ew-resize' },
        { id: 'se', x: bounds.x + bounds.width, y: bounds.y + bounds.height, cursor: 'nwse-resize' },
        { id: 's', x: midX, y: bounds.y + bounds.height, cursor: 'ns-resize' },
        { id: 'sw', x: bounds.x, y: bounds.y + bounds.height, cursor: 'nesw-resize' },
        { id: 'w', x: bounds.x, y: midY, cursor: 'ew-resize' }
      ];
    };

    const handleAt = (point: { x: number; y: number }) => {
      if (!selectedId) return null;
      const annotation = annotations.find((item) => item.id === selectedId);
      if (!annotation || isEraseMask(annotation)) return null;
      const bounds = annotationBounds(annotation, ctx);
      return (
        selectionHandles(bounds).find(
          (handle) => Math.hypot(point.x - handle.x, point.y - handle.y) <= 8
        ) ?? null
      );
    };

    const startSelection = (point: { x: number; y: number }) => {
      const handle = handleAt(point);
      if (handle) {
        const annotation = annotations.find((item) => item.id === selectedId);
        if (!annotation || isEraseMask(annotation)) return;
        selectionMode = 'resize';
        selectionHandle = handle.id;
        selectionStart = point;
        selectionOriginal = structuredClone(annotation) as LiveAnnotation;
        selectionOriginalBounds = annotationBounds(annotation, ctx);
        selectionMoved = false;
        return;
      }
      const hit = annotationAtPoint(annotations, point, ctx);
      if (!hit) {
        clearSelection();
        return;
      }
      selectedId = hit.id;
      selectionMode = 'move';
      selectionStart = point;
      selectionOriginal = structuredClone(hit) as LiveAnnotation;
      selectionOriginalBounds = annotationBounds(hit, ctx);
      selectionMoved = false;
      setSelection(hit.id);
    };

    const updateSelectionDrag = (point: { x: number; y: number }) => {
      if (!selectionMode || !selectionOriginal || !selectionOriginalBounds || !selectedId) return;
      const distance = Math.hypot(point.x - selectionStart.x, point.y - selectionStart.y);
      if (!selectionMoved && distance < 1) return;
      if (!selectionMoved) {
        saveUndo(selectionMode === 'move' ? 'Move drawing' : 'Resize drawing');
        selectionMoved = true;
      }
      docDirty = true;
      const index = annotations.findIndex((item) => item.id === selectedId);
      if (index < 0) return;
      const next = structuredClone(selectionOriginal) as LiveAnnotation;
      if (selectionMode === 'move') {
        moveAnnotation(next, point.x - selectionStart.x, point.y - selectionStart.y);
      } else {
        const original = selectionOriginalBounds;
        let x = original.x;
        let y = original.y;
        let width = original.width;
        let height = original.height;
        if (selectionHandle.includes('w')) {
          x = Math.min(point.x, original.x + original.width - 12);
          width = original.x + original.width - x;
        }
        if (selectionHandle.includes('e')) width = Math.max(12, point.x - original.x);
        if (selectionHandle.includes('n')) {
          y = Math.min(point.y, original.y + original.height - 12);
          height = original.y + original.height - y;
        }
        if (selectionHandle.includes('s')) height = Math.max(12, point.y - original.y);
        resizeAnnotation(next, original, { x, y, width, height });
      }
      annotations[index] = next;
      inkDirty = true;
      setSelection(selectedId);
      wake();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || busyRef.current) return;
      if (areaModeRef.current) {
        event.preventDefault();
        closePopoversRef.current();
        const point = pointFrom(event);
        areaSelecting = true;
        areaStart = point;
        areaCurrent = point;
        updateAreaSelection();
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture is best effort; the canvas covers the window.
        }
        return;
      }
      if (lockedRef.current || closePromptRef.current) return;
      const state = liveRef.current;
      const tool = activeTool();
      if (tool === 'pointer' || tool === 'magnifier' || textDraftRef.current) return;
      closePopoversRef.current();
      setToolbarUse((value) => value + 1);
      event.preventDefault();
      strokeActiveRef.current = true;
      const point = pointFrom(event);
      if (
        tool !== 'select' &&
        tool !== 'eyedropper' &&
        tool !== 'reaction' &&
        tool !== 'eraser' &&
        tool !== 'pixelEraser'
      ) {
        addRing(point.x, point.y, tool);
      }

      if (tool === 'select') {
        startSelection(point);
        return;
      }
      if (tool === 'eyedropper') {
        pickColorRef.current(point);
        return;
      }
      if (tool === 'text') {
        textCancelRef.current = false;
        setTextDraft({
          x: point.x,
          y: point.y,
          value: '',
          kind: 'text',
          width: 320,
          height: 80,
          color: state.penColor,
          fontSize: state.textSize,
          fontFamily: state.fontFamily,
          bold: state.textBold
        });
        return;
      }
      if (tool === 'note') {
        textCancelRef.current = false;
        setTextDraft({
          x: point.x,
          y: point.y,
          value: '',
          kind: 'note',
          width: 280,
          height: 160,
          color: state.noteColor,
          textColor: contrastColor(state.noteColor),
          fontSize: Math.max(14, state.textSize * 0.7),
          fontFamily: state.fontFamily,
          bold: state.textBold
        });
        return;
      }
      if (tool === 'step') {
        addStep(point.x, point.y);
        return;
      }
      if (tool === 'emoji') {
        saveUndo('Emoji stamp');
        const fontSize = state.textSize * 1.8;
        annotations.push({
          id: uid(),
          type: 'text',
          x: point.x - fontSize * 0.4,
          y: point.y - fontSize * 0.4,
          text: state.emoji,
          color: state.penColor,
          fontSize,
          fontFamily: state.fontFamily
        });
        inkDirty = true;
        bump();
        notifyDocument();
        wake();
        return;
      }
      if (tool === 'reaction') {
        reactions.push({ emoji: state.emoji, x: point.x, y: point.y, start: performance.now() });
        wake();
        return;
      }
      if (tool === 'eraser') {
        eraseBefore = cloneLiveAnnotations(annotations);
        erasePushed = false;
        erasing = true;
        eraseAt(point);
        return;
      }
      if (tool === 'pixelEraser') {
        saveUndo('Pixel eraser');
        const mask: EraseMask = {
          id: uid(),
          type: 'erase',
          points: [point],
          radius: Math.max(8, state.penWidth * 2)
        };
        annotations.push(mask);
        current = mask;
        drawing = true;
        docDirty = true;
        inkDirty = true;
        wake();
        return;
      }
      if (tool === 'laser') {
        laser.push({ points: [{ ...point, t: performance.now() }] });
        drawing = true;
        wake();
        return;
      }
      if (tool === 'pen' || tool === 'highlighter') {
        saveUndo(tool === 'pen' ? 'Pen stroke' : 'Highlighter stroke');
        current = pushPath(point);
      } else if (isShapeTool(tool)) {
        saveUndo(shapeToolLabel(tool));
        current = pushShape(point, tool);
      } else {
        return;
      }
      annotations.push(current);
      drawing = true;
      docDirty = true;
      inkDirty = true;
      wake();
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best effort; the canvas covers the window.
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const point = pointFrom(event);
      lastPointerRef.current = point;
      if (areaSelecting) {
        areaCurrent = point;
        updateAreaSelection();
        return;
      }
      const tool = activeTool();
      if (tool === 'magnifier') {
        wake();
        return;
      }
      if (selectionMode) {
        updateSelectionDrag(point);
        return;
      }
      if (tool === 'select') {
        const handle = handleAt(point);
        canvas.style.cursor = handle?.cursor ?? 'default';
        return;
      }
      if (!drawing && !erasing) return;
      if (tool === 'laser') {
        const stroke = laser[laser.length - 1];
        if (stroke) {
          const last = stroke.points[stroke.points.length - 1];
          if (!last || last.x !== point.x || last.y !== point.y) {
            stroke.points.push({ ...point, t: performance.now() });
            wake();
          }
        }
        return;
      }
      if (tool === 'eraser') {
        eraseAt(point);
        return;
      }
      if (!current) return;
      if (isEraseMask(current)) {
        const last = current.points[current.points.length - 1];
        if (!last || last.x !== point.x || last.y !== point.y) {
          current.points.push(point);
          docDirty = true;
          inkDirty = true;
          wake();
        }
        return;
      }
      if (current.type === 'path') {
        const last = current.points[current.points.length - 1];
        if (!last || last.x !== point.x || last.y !== point.y) {
          current.points.push(point);
          inkDirty = true;
          wake();
        }
      } else if (current.type === 'shape') {
        current.end = point;
        if (current.shape === 'curve' || current.shape === 'curvedArrow') {
          current.control = curveControl(current.start, point);
        }
        inkDirty = true;
        wake();
      }
    };

    const finishStroke = () => {
      if (selectionMode) {
        selectionMode = null;
        selectionHandle = '';
        selectionOriginal = null;
        selectionOriginalBounds = null;
        if (selectedId) setSelection(selectedId);
      }
      strokeActiveRef.current = false;
      drawing = false;
      erasing = false;
      current = null;
      eraseBefore = null;
      erasePushed = false;
      if (docDirty) {
        notifyDocument();
        bump();
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (areaSelecting) {
        areaCurrent = pointFrom(event);
        const rect = areaRect();
        areaSelecting = false;
        setAreaSelection(null);
        if (rect.width >= 8 && rect.height >= 8) {
          areaCallbackRef.current(rect);
        } else {
          areaCancelRef.current();
        }
        return;
      }
      finishStroke();
    };

    const onPointerCancel = () => {
      if (areaSelecting) {
        areaSelecting = false;
        setAreaSelection(null);
        areaCancelRef.current();
        return;
      }
      finishStroke();
    };

    const onDblClick = (event: MouseEvent) => {
      const tool = activeTool();
      if (tool !== 'select' && tool !== 'note' && tool !== 'text') return;
      const info = editableAt(event.clientX, event.clientY);
      if (!info) return;
      event.preventDefault();
      textCancelRef.current = false;
      setTextDraft({
        x: info.x,
        y: info.y,
        value: info.text,
        kind: info.type,
        width: info.width,
        height: info.height,
        id: info.id,
        color: info.color,
        textColor: info.textColor,
        fontSize: info.fontSize,
        fontFamily: info.fontFamily,
        bold: info.bold
      });
    };

    const sendDocument = () => {
      notifyDocument();
    };

    const undo = () => {
      const previous = undoStack.pop();
      if (!previous) return;
      redoStack.push(snapshotEntry(annotations, previous.label));
      trimHistory(redoStack);
      annotations = previous.annotations;
      clearSelection();
      inkDirty = true;
      bump();
      sendDocument();
      wake();
    };

    const redo = () => {
      const next = redoStack.pop();
      if (!next) return;
      undoStack.push(snapshotEntry(annotations, next.label));
      trimHistory(undoStack);
      annotations = next.annotations;
      clearSelection();
      inkDirty = true;
      bump();
      sendDocument();
      wake();
    };

    const undoTo = (index: number) => {
      let guard = 0;
      while (undoStack.length > index && guard < MAX_UNDO_STEPS + 2) {
        undo();
        guard += 1;
      }
    };

    const redoTo = (index: number) => {
      let guard = 0;
      while (redoStack.length > index && guard < MAX_UNDO_STEPS + 2) {
        redo();
        guard += 1;
      }
    };

    const history = (): HistorySnapshot => ({
      undo: undoStack.map((entry, index) => ({ index, label: entry.label })).reverse(),
      redo: redoStack.map((entry, index) => ({ index, label: entry.label })).reverse()
    });

    const clear = () => {
      if (annotations.length === 0) return;
      saveUndo('Clear all');
      annotations = [];
      laser = [];
      rings = [];
      reactions = [];
      clearSelection();
      inkDirty = true;
      bump();
      sendDocument();
      wake();
    };

    const load = (next: LiveAnnotation[]) => {
      annotations = cloneLiveAnnotations(next);
      undoStack = [];
      redoStack = [];
      current = null;
      drawing = false;
      erasing = false;
      docDirty = false;
      eraseBefore = null;
      erasePushed = false;
      laser = [];
      rings = [];
      reactions = [];
      selectedId = null;
      selectionMode = null;
      selectionHandle = '';
      selectionOriginal = null;
      selectionOriginalBounds = null;
      setSelectionBox(null);
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      inkDirty = true;
      bump();
      wake();
    };

    const reset = () => {
      annotations = [];
      undoStack = [];
      redoStack = [];
      current = null;
      drawing = false;
      erasing = false;
      docDirty = false;
      laser = [];
      rings = [];
      reactions = [];
      selectedId = null;
      selectionMode = null;
      setSelectionBox(null);
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      resizeSurface();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      uiCtx.setTransform(1, 0, 0, 1, 0, 0);
      uiCtx.clearRect(0, 0, uiCanvas.width, uiCanvas.height);
      inkDirty = true;
      bump();
    };

    const engine: AnnotationEngine = {
      undo,
      redo,
      clear,
      reset,
      load,
      canUndo: () => undoStack.length > 0,
      canRedo: () => redoStack.length > 0,
      count: () => annotations.length,
      history,
      undoTo,
      redoTo,
      addText,
      addNote,
      updateAnnotation,
      addStep,
      deleteSelected,
      clearSelection,
      editableAt,
      renderNow: () => {
        if (frame) {
          window.cancelAnimationFrame(frame);
          frame = 0;
        }
        paint();
      }
    };
    engineRef.current = engine;
    const pendingDocument = documentRef.current;
    engine.load(pendingDocument?.annotations ?? []);
    if (pendingDocument?.sync) {
      api.annotate.setDocument(pendingDocument.displayId, pendingDocument.annotations);
    }
    setHistoryVersion((value) => value + 1);

    const onMouseMove = (event: MouseEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      pointerInWindowRef.current = true;
      if (liveRef.current.showPointerRing && !recordingModeRef.current) wake();
      if (liveRef.current.tool !== 'pointer' && !lockedRef.current) return;
      const inside = pointerOverToolbar(event.clientX, event.clientY);
      if (inside !== hoverRef.current) {
        hoverRef.current = inside;
        api.annotate.setToolbarHover(inside);
      }
    };

    const onMouseLeave = () => {
      pointerInWindowRef.current = false;
      if (liveRef.current.showPointerRing && !recordingModeRef.current) wake();
      if ((liveRef.current.tool !== 'pointer' && !lockedRef.current) || !hoverRef.current) return;
      hoverRef.current = false;
      api.annotate.setToolbarHover(false);
    };

    const swallow = (event: Event) => event.preventDefault();

    const focusToolbarControl = () => {
      const root = shellRef.current;
      if (!root) return;
      const selector = closePromptRef.current
        ? '.annotate-close-prompt button:not(:disabled)'
        : collapsedRef.current
          ? '.annotate-pill'
          : '.annotate-popover button:not(:disabled), .annotate-popover input:not(:disabled), .annotate-popover select:not(:disabled), .annotate-toolbar button:not(:disabled):not(.annotate-drag-handle)';
      const targetElement =
        root.querySelector<HTMLElement>(selector) ??
        root.querySelector<HTMLElement>('.annotate-toolbar button:not(:disabled), .annotate-pill');
      targetElement?.focus();
    };

    const moveControlFocus = (event: KeyboardEvent, backwards: boolean) => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return;
      const root = active.closest<HTMLElement>(
        '.annotate-toolbar, .annotate-popover, .annotate-pill, .annotate-timer-widget, .annotate-selection-bar, .annotate-close-prompt'
      );
      if (!root) return;
      const controls = [...root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
      )].filter((element) => element.offsetWidth > 0 || element.offsetHeight > 0);
      if (controls.length === 0) return;
      const currentIndex = Math.max(0, controls.indexOf(active));
      let nextIndex = currentIndex;
      if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = controls.length - 1;
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        nextIndex = (currentIndex + 1) % controls.length;
      } else {
        nextIndex = backwards
          ? (currentIndex - 1 + controls.length) % controls.length
          : (currentIndex + 1) % controls.length;
      }
      event.preventDefault();
      event.stopPropagation();
      controls[nextIndex]?.focus();
    };

    const clearHold = () => {
      if (areaSelecting) {
        areaSelecting = false;
        setAreaSelection(null);
        areaCancelRef.current();
      }
      const currentHeld = heldToolRef.current;
      if (!currentHeld) return;
      heldToolRef.current = null;
      heldCodeRef.current = '';
      setTemporaryTool(null);
      api.annotate.holdTool(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const key = event.key.toLowerCase();
      if (event.key === 'F6') {
        event.preventDefault();
        focusToolbarControl();
        return;
      }
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const controlRoot = activeElement?.closest<HTMLElement>(
        '.annotate-toolbar, .annotate-popover, .annotate-pill, .annotate-timer-widget, .annotate-selection-bar, .annotate-close-prompt'
      );
      if (
        controlRoot &&
        (event.key === 'ArrowRight' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowUp' ||
          event.key === 'Home' ||
          event.key === 'End')
      ) {
        const backwards = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
        moveControlFocus(event, backwards);
        return;
      }
      if (controlRoot && (event.key === 'Enter' || event.key === ' ')) {
        // Native button activation; do not treat Space as a hold-to-switch key
        // while the keyboard focus is on a toolbar or popover control.
        return;
      }
      if (closePromptRef.current) {
        if (event.key === 'Escape') {
          event.preventDefault();
          void api.annotate.closeDecision('cancel').catch(() => undefined);
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === 'h') {
        event.preventDefault();
        toggleHistoryPanel();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'f') {
        event.preventDefault();
        toggleSpotlightRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 't') {
        event.preventDefault();
        toggleTimerRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'a') {
        event.preventDefault();
        beginAreaSaveRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'p') {
        event.preventDefault();
        void api.annotate.setPaused(true);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'l') {
        event.preventDefault();
        void api.annotate.setLocked(!lockedRef.current);
        return;
      }
      if (lockedRef.current && (event.key === 'Delete' || event.key === 'Backspace')) {
        event.preventDefault();
        return;
      }
      if (
        lockedRef.current &&
        (event.ctrlKey || event.metaKey) &&
        (key === 'z' || key === 'y')
      ) {
        event.preventDefault();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'c') {
        event.preventDefault();
        copyRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 's') {
        event.preventDefault();
        saveRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'e') {
        event.preventDefault();
        editorRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === 'p') {
        event.preventDefault();
        printRef.current();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        toggleCollapsedRef.current();
        return;
      }
      if (event.key === 'Escape') {
        if (areaModeRef.current) {
          event.preventDefault();
          areaCancelRef.current();
          return;
        }
        if (closePromptRef.current) {
          event.preventDefault();
          void api.annotate.closeDecision('cancel').catch(() => undefined);
          return;
        }
        if (
          popoversRef.current.palette ||
          popoversRef.current.emoji ||
          popoversRef.current.options ||
          popoversRef.current.history
        ) {
          closePopoversRef.current();
          return;
        }
        if (textDraftRef.current) return;
        if (selectedId) {
          clearSelection();
          return;
        }
        event.preventDefault();
        void api.annotate.stop();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (selectedId) {
          deleteSelected();
        } else {
          clear();
          setNotice({ text: 'Drawings cleared', kind: 'success' });
        }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === '[' || event.key === ']') {
        event.preventDefault();
        const delta = event.key === ']' ? 1 : -1;
        setLive((state) => {
          const targetValue =
            state.tool === 'highlighter'
              ? Math.max(4, Math.min(60, state.highlighterWidth + delta * 2))
              : Math.max(1, Math.min(30, state.penWidth + delta));
          return state.tool === 'highlighter'
            ? { ...state, highlighterWidth: targetValue }
            : { ...state, penWidth: targetValue };
        });
        return;
      }
      const holdKeys = settingsRef.current?.annotate.holdKeys;
      if (holdKeys) {
        const holdTool: LiveAnnotateTool | null =
          event.code === holdKeys.pointer
            ? 'pointer'
            : event.code === holdKeys.laser
              ? 'laser'
              : event.code === holdKeys.eraser
                ? 'eraser'
                : null;
        if (holdTool) {
          event.preventDefault();
          if (heldToolRef.current === holdTool || drawing || erasing || selectionMode) return;
          heldToolRef.current = holdTool;
          heldCodeRef.current = event.code;
          setTemporaryTool(holdTool);
          api.annotate.holdTool(holdTool);
          return;
        }
      }
      const shortcuts = settingsRef.current?.annotate.toolShortcuts;
      const tool = shortcuts
        ? (Object.entries(shortcuts).find(([, code]) => code === event.code)?.[0] as
            | LiveAnnotateTool
            | undefined)
        : undefined;
      if (tool) {
        event.preventDefault();
        chooseToolRef.current(tool);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (heldToolRef.current && event.code === heldCodeRef.current) clearHold();
    };

    const heldToolRef = { current: null as LiveAnnotateTool | null };
    const heldCodeRef = { current: '' as string };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('dblclick', onDblClick);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseleave', onMouseLeave);
    document.addEventListener('mouseleave', onMouseLeave);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', clearHold);
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('dragstart', swallow, true);
    window.addEventListener('resize', wake);
    wake();

    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseleave', onMouseLeave);
      document.removeEventListener('mouseleave', onMouseLeave);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', clearHold);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('dragstart', swallow, true);
      window.removeEventListener('resize', wake);
      if (frame) window.cancelAnimationFrame(frame);
      if (engineRef.current === engine) engineRef.current = null;
      engine.reset();
    };
  }, [closePopovers, toggleHistoryPanel]);

  const shortcut = settings
    ? formatAccelerator(settings.hotkeys.annotate.accelerator)
    : 'Alt + Shift + A';
  const toolbarPosition = settings?.annotate.toolbarPosition ?? 'top';
  const effectiveTool = temporaryTool ?? live.tool;
  const toolShortcuts = settings?.annotate.toolShortcuts;
  const keyLabel = (tool: LiveAnnotateTool) =>
    toolShortcuts?.[tool] ? formatLaserHotkey([toolShortcuts[tool]]) : '';
  const holdKeys = settings?.annotate.holdKeys;
  const holdLabel = (code?: string) => (code ? formatLaserHotkey([code]) : '');

  const toolbarStyle = useMemo<CSSProperties | undefined>(() => {
    if (!init) return undefined;
    const display = init.display;
    const windowBounds = init.windowBounds;
    const work = display.workArea;
    const left = work.x - windowBounds.x;
    const top = work.y - windowBounds.y;
    if (toolbarPosition === 'bottom') {
      return {
        left: left + work.width / 2 + toolbarOffset.x,
        top: top + work.height - 18 + toolbarOffset.y,
        transform: 'translate(-50%, -100%)'
      };
    }
    if (toolbarPosition === 'left') {
      return {
        left: left + 18 + toolbarOffset.x,
        top: top + work.height / 2 + toolbarOffset.y,
        transform: 'translate(0, -50%)'
      };
    }
    if (toolbarPosition === 'right') {
      return {
        left: left + work.width - 18 + toolbarOffset.x,
        top: top + work.height / 2 + toolbarOffset.y,
        transform: 'translate(-100%, -50%)'
      };
    }
    return {
      left: left + work.width / 2 + toolbarOffset.x,
      top: top + 18 + toolbarOffset.y,
      transform: 'translate(-50%, 0)'
    };
  }, [init, toolbarPosition, toolbarOffset]);

  const spotlightStyle = useMemo<CSSProperties | undefined>(() => {
    if (!spotlight || !init) return undefined;
    const padding = 14;
    return {
      left: spotlight.x - init.windowBounds.x - padding,
      top: spotlight.y - init.windowBounds.y - padding,
      width: spotlight.width + padding * 2,
      height: spotlight.height + padding * 2
    };
  }, [spotlight, init]);

  const timerWidgetStyle = useMemo<CSSProperties | undefined>(() => {
    if (!init) return undefined;
    return {
      left: init.display.workArea.x - init.windowBounds.x + 18,
      top: init.display.workArea.y - init.windowBounds.y + 18
    };
  }, [init]);

  const historyButtons = useMemo(
    () => ({
      canUndo: engineRef.current?.canUndo() === true,
      canRedo: engineRef.current?.canRedo() === true
    }),
    [historyVersion]
  );
  const historyInfo = useMemo<HistorySnapshot>(
    () => engineRef.current?.history() ?? { undo: [], redo: [] },
    [historyVersion]
  );

  useEffect(() => {
    if (!active || paused) return;
    const seconds = live.autoClearSeconds;
    if (seconds <= 0) return;
    if ((engineRef.current?.count() ?? 0) === 0) return;
    const timer = window.setTimeout(() => {
      const engine = engineRef.current;
      if (!engine || engine.count() === 0) return;
      if (strokeActiveRef.current) return;
      engine.clear();
      setNotice({ text: `Drawings cleared after ${seconds}s`, kind: 'success' });
    }, seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [active, paused, live.autoClearSeconds, historyVersion]);

  useEffect(() => {
    engineRef.current?.renderNow();
  }, [
    live.showPointerRing,
    live.dimOpacity,
    live.clickEffect,
    live.clickEffectTools,
    live.reduceMotion
  ]);

  const toolbarScale = settings?.annotate.toolbarScale ?? 1;
  const toolbarOpacity = settings?.annotate.toolbarOpacity ?? 0.93;
  const compactToolbar = settings?.annotate.compactToolbar ?? false;
  const hideCursor = settings?.annotate.showSystemCursor === false;
  const highContrastToolbar = settings?.annotate.highContrastToolbar === true;
  const autoHideSeconds = settings?.annotate.autoHideToolbarSeconds ?? 0;
  const toolbarOnEveryMonitor =
    settings?.annotate.toolbarOnEveryMonitor ?? live.toolbarOnEveryMonitor;
  const isPrimaryToolbarWindow = Boolean(init && toolbarDisplayId === init.display.id);
  const isToolbarWindow = Boolean(
    init && (isPrimaryToolbarWindow || toolbarOnEveryMonitor)
  );
  const toolbarDisplays = init?.displays ?? [];
  const nextToolbarDisplay = useMemo(() => {
    if (!init || toolbarDisplays.length < 2) return null;
    const index = toolbarDisplays.findIndex((display) => display.id === init.display.id);
    return toolbarDisplays[(index + 1) % toolbarDisplays.length] ?? null;
  }, [init, toolbarDisplays]);
  const previousPositionRef = useRef<string | null>(null);

  const touchToolbar = () => {
    setToolbarUse((value) => value + 1);
    setToolbarHovered(true);
  };

  const toolbarHoverProps = {
    onPointerEnter: touchToolbar,
    onPointerLeave: () => setToolbarHovered(false)
  };

  const toggleLock = () => {
    touchToolbar();
    closePopovers();
    setLocked((value) => !value);
    void api.annotate.setLocked(!locked);
  };

  const pauseAnnotating = () => {
    closePopovers();
    void api.annotate.setPaused(true);
  };

  const moveToolbarTo = (displayId: number) => {
    if (!init || displayId === init.display.id) return;
    closePopovers();
    void api.annotate.moveToolbar(displayId).catch((reason) => {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    });
  };

  const toggleTimerPanel = () => {
    const opening = !timerOpen;
    closePopovers();
    touchToolbar();
    if (opening) setCollapsed(false);
    setTimerOpen(opening);
  };

  toggleTimerRef.current = toggleTimerPanel;

  const toggleTimerMode = (mode: TimerMode) => {
    setTimer((current) => ({
      ...current,
      mode,
      status: 'idle',
      accumulatedMs: 0,
      startedAt: 0,
      visible: false
    }));
    setTimerOpen(true);
  };

  const startTimer = () => {
    const now = Date.now();
    setTimer((current) => {
      if (current.status === 'running') return current;
      const restart =
        current.status === 'finished' ||
        (current.mode === 'countdown' && current.accumulatedMs >= current.countdownMs);
      return {
        ...current,
        status: 'running',
        accumulatedMs: restart ? 0 : current.accumulatedMs,
        startedAt: now,
        visible: true
      };
    });
    setTimerNow(now);
    setToolbarUse((value) => value + 1);
  };

  const pauseTimer = () => {
    const now = Date.now();
    setTimer((current) =>
      current.status === 'running'
        ? {
            ...current,
            status: 'paused',
            accumulatedMs: timerElapsed(current, now),
            startedAt: 0
          }
        : current
    );
  };

  const resetTimer = () => {
    setTimer((current) => ({
      ...current,
      status: 'idle',
      accumulatedMs: 0,
      startedAt: 0,
      visible: false
    }));
  };

  const setCountdownMs = (milliseconds: number) => {
    setTimer((current) => ({
      ...current,
      countdownMs: Math.max(1000, Math.min(180 * 60_000, Math.round(milliseconds))),
      status: 'idle',
      accumulatedMs: 0,
      startedAt: 0,
      visible: false
    }));
  };

  const toggleSpotlight = async () => {
    touchToolbar();
    closePopovers();
    try {
      const on = await api.annotate.toggleSpotlight();
      setNotice({ text: on ? 'Spotlight on' : 'Spotlight off', kind: 'success' });
    } catch (reason) {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    }
  };

  toggleSpotlightRef.current = () => void toggleSpotlight();

  const respondClose = (decision: LiveAnnotateCloseDecision) => {
    setClosePromptOpen(false);
    void api.annotate.closeDecision(decision).catch(() => undefined);
  };

  const globalPointer = (clientX: number, clientY: number) => ({
    x: (init?.windowBounds.x ?? 0) + clientX,
    y: (init?.windowBounds.y ?? 0) + clientY
  });

  const beginToolbarDragAt = (
    event: React.PointerEvent<HTMLElement>,
    dragCollapsed: boolean
  ): boolean => {
    const shell = shellRef.current;
    if (!shell || !init) return false;
    const surface =
      shell.querySelector<HTMLElement>('.annotate-toolbar, .annotate-pill') ?? shell;
    const rect = surface.getBoundingClientRect();
    const pointer = globalPointer(event.clientX, event.clientY);
    const grab = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const size = { width: rect.width, height: rect.height };
    const drag = {
      pointerId: event.pointerId,
      grab,
      size,
      collapsed: dragCollapsed,
      lastPointer: pointer
    };
    dragRef.current = drag;
    closePopovers();
    setDraggingToolbar(true);
    setToolbarUse((value) => value + 1);
    void api.annotate
      .beginToolbarDrag({ pointer, grab, size, collapsed: dragCollapsed })
      .then((started) => {
        if (started) return;
        if (dragRef.current === drag) dragRef.current = null;
        suppressPillClickRef.current = false;
        setDraggingToolbar(false);
        setNotice({ text: 'The toolbar could not be dragged.', kind: 'error' });
      })
      .catch((reason) => {
        if (dragRef.current === drag) dragRef.current = null;
        suppressPillClickRef.current = false;
        setDraggingToolbar(false);
        setNotice({ text: errorMessage(reason), kind: 'error' });
      });
    return true;
  };

  const finishToolbarDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setDraggingToolbar(false);
    const pointer =
      event.type === 'pointercancel' || event.type === 'lostpointercapture'
        ? drag.lastPointer
        : globalPointer(event.clientX, event.clientY);
    void api.annotate.endToolbarDrag({ pointer }).catch((reason) => {
      setNotice({ text: errorMessage(reason), kind: 'error' });
    });
  };

  const releasePointer = (event: React.PointerEvent<HTMLElement>) => {
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be released.
    }
  };

  const startToolbarDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!shellRef.current || !init) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    beginToolbarDragAt(event, false);
  };

  const moveToolbarDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (drag) drag.lastPointer = globalPointer(event.clientX, event.clientY);
  };

  const endToolbarDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    finishToolbarDrag(event);
    releasePointer(event);
  };

  const startPillDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!init || !shellRef.current) return;
    clearExpandTimer();
    event.currentTarget.setPointerCapture(event.pointerId);
    pillDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      armed: false
    };
  };

  const movePillDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const info = pillDragRef.current;
    if (!info) return;
    if (!info.armed) {
      if (Math.hypot(event.clientX - info.startX, event.clientY - info.startY) < 5) return;
      info.armed = true;
      suppressPillClickRef.current = true;
      if (!beginToolbarDragAt(event, true)) {
        info.armed = false;
        suppressPillClickRef.current = false;
      }
      return;
    }
    const drag = dragRef.current;
    if (drag) drag.lastPointer = globalPointer(event.clientX, event.clientY);
  };

  const endPillDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const info = pillDragRef.current;
    pillDragRef.current = null;
    if (info?.armed) finishToolbarDrag(event);
    releasePointer(event);
    if (!info?.armed) return;
    // A drag that ends away from the pill does not emit a click, so clear the
    // suppression without swallowing the next real click.
    window.setTimeout(() => {
      suppressPillClickRef.current = false;
    }, 80);
  };

  const timerElapsedMs = timerElapsed(timer, timerNow);
  const timerRemainingMs = timerRemaining(timer, timerNow);
  const timerDisplayMs = timer.mode === 'countdown' ? timerRemainingMs : timerElapsedMs;
  const timerRunning = timer.status === 'running';
  const timerFinished = timer.status === 'finished';
  const countdownMinutes = Math.floor(timer.countdownMs / 60_000);
  const countdownSeconds = Math.floor((timer.countdownMs % 60_000) / 1000);
  const timerVisible = timer.visible && (timerRunning || timer.status === 'paused' || timerFinished || timerElapsedMs > 0);
  const countdownVisible = timer.mode === 'countdown' && timerVisible;

  useEffect(() => {
    if (!active || paused || timer.status !== 'running') return;
    setTimerNow(Date.now());
    const id = window.setInterval(() => setTimerNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [active, paused, timer.status]);

  useEffect(() => {
    if (!active || paused || timer.mode !== 'countdown' || timer.status !== 'running') return;
    if (timerRemaining(timer, timerNow) > 0) return;
    setTimer((current) => ({
      ...current,
      status: 'finished',
      accumulatedMs: current.countdownMs,
      startedAt: 0
    }));
  }, [active, paused, timer, timerNow]);

  useEffect(() => {
    if (!active || !isToolbarWindow || collapsed || autoHideSeconds <= 0) return;
    if (
      toolbarHovered ||
      paletteOpen ||
      emojiOpen ||
      optionsOpen ||
      timerOpen ||
      textDraft ||
      closePromptOpen ||
      draggingToolbar
    ) {
      return;
    }
    const id = window.setTimeout(() => setCollapsed(true), autoHideSeconds * 1000);
    return () => window.clearTimeout(id);
  }, [
    active,
    isToolbarWindow,
    collapsed,
    autoHideSeconds,
    toolbarHovered,
    paletteOpen,
    emojiOpen,
    optionsOpen,
    timerOpen,
    textDraft,
    closePromptOpen,
    draggingToolbar,
    toolbarUse
  ]);

  useEffect(() => {
    const previous = previousPositionRef.current;
    previousPositionRef.current = toolbarPosition;
    if (previous === null || previous === toolbarPosition || !init) return;
    setToolbarOffset(loadToolbarOffset(init.display.id, toolbarPosition));
  }, [toolbarPosition, init]);

  useEffect(() => {
    const drop = dropRequest;
    if (!drop || !init || drop.displayId !== init.display.id || !isToolbarWindow) return;
    if (collapsed !== drop.collapsed) {
      setCollapsed(drop.collapsed);
      return;
    }
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    const apply = () => {
      if (cancelled) return;
      const rect = shellRef.current?.getBoundingClientRect();
      if (!rect) {
        if (attempts < 12) {
          attempts += 1;
          frame = window.requestAnimationFrame(apply);
        }
        return;
      }
      const dx = drop.left - rect.left;
      const dy = drop.top - rect.top;
      setToolbarOffset((current) => {
        const next = { x: current.x + dx, y: current.y + dy };
        storeToolbarOffset(drop.displayId, toolbarPosition, next);
        return next;
      });
      setDropRequest(null);
    };
    frame = window.requestAnimationFrame(apply);
    return () => {
      cancelled = true;
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [collapsed, dropRequest, init, isToolbarWindow, toolbarPosition]);

  useEffect(() => {
    const onResize = () => {
      window.requestAnimationFrame(() => {
        const rect = shellRef.current?.getBoundingClientRect();
        if (!rect) return;
        const dx =
          rect.left < 8
            ? 8 - rect.left
            : rect.right > window.innerWidth - 8
              ? window.innerWidth - 8 - rect.right
              : 0;
        const dy =
          rect.top < 8
            ? 8 - rect.top
            : rect.bottom > window.innerHeight - 8
              ? window.innerHeight - 8 - rect.bottom
              : 0;
        if (dx !== 0 || dy !== 0) {
          setToolbarOffset((current) => ({ x: current.x + dx, y: current.y + dy }));
        }
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // A pill dropped near an edge can grow into the full toolbar later; keep the
  // expanded toolbar inside the display instead of letting it run off screen.
  useEffect(() => {
    if (!active || !isToolbarWindow || collapsed || dropRequest || !init) return;
    let frame = window.requestAnimationFrame(() => {
      const rect = shellRef.current?.getBoundingClientRect();
      if (!rect) return;
      const dx =
        rect.left < 8
          ? 8 - rect.left
          : rect.right > window.innerWidth - 8
            ? window.innerWidth - 8 - rect.right
            : 0;
      const dy =
        rect.top < 8
          ? 8 - rect.top
          : rect.bottom > window.innerHeight - 8
            ? window.innerHeight - 8 - rect.bottom
            : 0;
      if (dx === 0 && dy === 0) return;
      setToolbarOffset((current) => {
        const next = { x: current.x + dx, y: current.y + dy };
        storeToolbarOffset(init.display.id, toolbarPosition, next);
        return next;
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, collapsed, dropRequest, init, isToolbarWindow, toolbarPosition]);

  const selectEmoji = (value: string) => {
    const nextTool: LiveAnnotateTool = live.tool === 'reaction' ? 'reaction' : 'emoji';
    patchLive({ emoji: value, tool: nextTool });
    setEmojiOpen(false);
    setTemporaryTool(null);
    void api.annotate.selectTool(nextTool);
  };

  const addCustomEmoji = () => {
    const value = customEmoji.trim();
    if (!value) return;
    setCustomEmojis((current) => {
      const next = [value, ...current.filter((item) => item !== value)].slice(0, 24);
      storeStringList(CUSTOM_EMOJIS_KEY, next);
      return next;
    });
    setCustomEmoji('');
    selectEmoji(value);
  };

  const onTextKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      textCancelRef.current = true;
      setTextDraft(null);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      textCancelRef.current = false;
      commitText();
    }
  };

  const onTextBlur = () => {
    if (textCancelRef.current) {
      textCancelRef.current = false;
      return;
    }
    commitText();
  };

  const closeAll = () => {
    closePopovers();
    void api.annotate.stop();
  };

  const openAppSettings = () => {
    closePopovers();
    void api.annotate.setPaused(true);
    api.app.openSettings();
  };

  const expandOnHover = () => {
    if (!collapsedRef.current) return;
    clearExpandTimer();
    expandTimerRef.current = window.setTimeout(() => {
      expandTimerRef.current = null;
      setCollapsed(false);
    }, 650);
  };

  const handlePillClick = () => {
    if (suppressPillClickRef.current) {
      suppressPillClickRef.current = false;
      return;
    }
    clearExpandTimer();
    setCollapsed(false);
  };

  const selectionBarStyle = selectionBox
    ? {
        left: Math.max(8, selectionBox.left),
        top: Math.max(8, selectionBox.top - 42)
      }
    : undefined;
  const noteTextarea = textDraft?.kind === 'note';

  return (
    <div
      className={`live-annotate-root ${live.tool === 'pointer' || locked ? 'is-pointer' : ''} ${
        hideCursor ? 'is-cursor-hidden' : ''
      } ${locked ? 'is-locked' : ''} ${areaMode ? 'is-area-mode' : ''} ${
        recordingMode ? 'is-recording' : ''
      }`}
      data-tool={effectiveTool}
      data-locked={locked}
      data-area-mode={areaMode}
      data-recording={recordingMode}
      data-show-cursor={!hideCursor}
      style={
        {
          '--annotate-scale': toolbarScale,
          '--annotate-opacity': toolbarOpacity
        } as CSSProperties
      }
    >
      {spotlightStyle && spotlight && !recordingMode ? (
        <div className="annotate-spotlight" aria-hidden="true">
          <div className="annotate-spotlight-hole" style={spotlightStyle} />
        </div>
      ) : null}
      <canvas ref={canvasRef} className="live-annotate-canvas" />
      <canvas ref={uiCanvasRef} className="live-annotate-ui-canvas" />
      {areaSelection && !recordingMode ? (
        <div
          className="annotate-area-selection"
          style={{
            left: areaSelection.left,
            top: areaSelection.top,
            width: areaSelection.width,
            height: areaSelection.height
          }}
        />
      ) : null}

      {active && init && isToolbarWindow && !recordingMode ? (
        <div
          ref={shellRef}
          className={`annotate-toolbar-shell ${compactToolbar ? 'is-compact' : ''} ${
            highContrastToolbar ? 'is-high-contrast' : ''
          } ${draggingToolbar ? 'is-dragging' : ''}`}
          style={toolbarStyle}
          data-placement={toolbarPosition}
        >
          {collapsed ? (
            <button
              type="button"
              className="annotate-pill"
              title="Drag to move between displays; click to expand (Tab)"
              aria-label="Show annotation toolbar"
              {...toolbarHoverProps}
              onPointerDown={startPillDrag}
              onPointerMove={movePillDrag}
              onPointerUp={endPillDrag}
              onPointerCancel={endPillDrag}
              onLostPointerCapture={(event) => {
                if (pillDragRef.current?.armed) {
                  pillDragRef.current = null;
                  finishToolbarDrag(event);
                }
              }}
              onMouseEnter={expandOnHover}
              onMouseLeave={clearExpandTimer}
              onClick={handlePillClick}
            >
              <Highlighter size={17} />
              <span>Annotate</span>
              <span className="annotate-pill-key">Tab</span>
            </button>
          ) : (
            <div
              className="annotate-toolbar"
              role="toolbar"
              aria-label="Live annotation tools"
              title={`Live annotation · ${shortcut} to close`}
              {...toolbarHoverProps}
            >
              <button
                type="button"
                className="annotate-tool annotate-drag-handle"
                title="Drag the toolbar to any position or display"
                aria-label="Drag the toolbar"
                onPointerDown={startToolbarDrag}
                onPointerMove={moveToolbarDrag}
                onPointerUp={endToolbarDrag}
                onPointerCancel={endToolbarDrag}
                onLostPointerCapture={(event) => {
                  if (dragRef.current?.pointerId === event.pointerId) {
                    finishToolbarDrag(event);
                  }
                }}
                onClick={(event) => event.preventDefault()}
              >
                <GripVertical size={16} />
              </button>
              {toolbarDisplays.length > 1 && nextToolbarDisplay && !toolbarOnEveryMonitor ? (
                <button
                  type="button"
                  className="annotate-tool"
                  title={`Move toolbar to ${nextToolbarDisplay.label}`}
                  aria-label={`Move toolbar to ${nextToolbarDisplay.label}`}
                  onClick={() => {
                    touchToolbar();
                    moveToolbarTo(nextToolbarDisplay.id);
                  }}
                >
                  <Monitor size={17} />
                </button>
              ) : null}
              <span className="annotate-divider" />
              {TOOL_GROUPS.map((group, groupIndex) => (
                <div className="annotate-group" key={`group-${groupIndex}`}>
                  {groupIndex > 0 ? <span className="annotate-divider" /> : null}
                  {group.map((item) => {
                    const Icon = item.icon;
                    const activeTool = effectiveTool === item.id;
                    const key = keyLabel(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`annotate-tool ${activeTool ? 'is-active' : ''}`}
                        title={`${item.label}${key ? ` (${key})` : ''}`}
                        aria-label={item.label}
                        aria-pressed={activeTool}
                        onClick={() => {
                          chooseTool(item.id);
                          if (item.id === 'emoji' || item.id === 'reaction') setEmojiOpen(true);
                        }}
                      >
                        <Icon size={18} />
                      </button>
                    );
                  })}
                </div>
              ))}

              <span className="annotate-divider" />
              <button
                type="button"
                className="annotate-tool"
                title="Undo (Ctrl+Z)"
                aria-label="Undo"
                disabled={!historyButtons.canUndo}
                onClick={() => engineRef.current?.undo()}
              >
                <Undo2 size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Redo (Ctrl+Shift+Z)"
                aria-label="Redo"
                disabled={!historyButtons.canRedo}
                onClick={() => engineRef.current?.redo()}
              >
                <Redo2 size={18} />
              </button>
              <button
                type="button"
                className={`annotate-tool ${historyOpen ? 'is-active' : ''}`}
                title="Undo history (Ctrl+H)"
                aria-label="Undo history"
                onClick={() => toggleHistoryPanel()}
              >
                <HistoryIcon size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Clear all drawings (Delete when nothing is selected)"
                aria-label="Clear all drawings"
                onClick={() => engineRef.current?.clear()}
              >
                <Trash2 size={18} />
              </button>

              <span className="annotate-divider" />
              <button
                type="button"
                className={`annotate-tool ${timerOpen || timerRunning ? 'is-active' : ''}`}
                title="On-screen timer / countdown (Ctrl+Shift+T)"
                aria-label="Timer and countdown"
                onClick={toggleTimerPanel}
              >
                <Timer size={18} />
              </button>
              <button
                type="button"
                className={`annotate-tool ${spotlight ? 'is-active' : ''}`}
                title="Spotlight around the active window (Ctrl+Shift+F)"
                aria-label="Toggle spotlight"
                onClick={() => void toggleSpotlight()}
              >
                <Focus size={18} />
              </button>
              <button
                type="button"
                className={`annotate-tool ${locked ? 'is-on' : ''}`}
                title={locked ? 'Unlock drawings (Ctrl+L)' : 'Lock drawings (Ctrl+L)'}
                aria-label={locked ? 'Unlock drawings' : 'Lock drawings'}
                aria-pressed={locked}
                onClick={toggleLock}
              >
                {locked ? <Lock size={18} /> : <LockOpen size={18} />}
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Pause annotation (Ctrl+Shift+P) — a resume card stays on screen"
                aria-label="Pause annotation"
                onClick={pauseAnnotating}
              >
                <Pause size={18} />
              </button>

              <span className="annotate-divider" />
              <button
                type="button"
                className={`annotate-tool annotate-color-button ${paletteOpen ? 'is-active' : ''}`}
                title="Color, size, fill and text style"
                aria-label="Color and size"
                onClick={() => {
                  touchToolbar();
                  setPaletteOpen((open) => !open);
                  setEmojiOpen(false);
                  setOptionsOpen(false);
                  setHistoryOpen(false);
                  setTimerOpen(false);
                }}
              >
                <Palette size={17} />
                <span className="annotate-color-dot" style={{ background: live.penColor }} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Save snapshot (Ctrl+S)"
                aria-label="Save snapshot"
                disabled={capturing}
                onClick={() => saveRef.current()}
              >
                {capturing ? <Loader2 size={18} className="spin" /> : <Camera size={18} />}
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Save selected area only"
                aria-label="Save selected area"
                disabled={capturing}
                onClick={beginAreaSave}
              >
                <Scan size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Copy snapshot (Ctrl+Shift+C)"
                aria-label="Copy snapshot"
                disabled={capturing}
                onClick={() => copyRef.current()}
              >
                <Copy size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Send snapshot to the full editor (Ctrl+E)"
                aria-label="Send snapshot to the full editor"
                disabled={capturing}
                onClick={() => editorRef.current()}
              >
                <SquarePen size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Print snapshot (Ctrl+P)"
                aria-label="Print snapshot"
                disabled={capturing}
                onClick={() => printRef.current()}
              >
                <Printer size={18} />
              </button>
              <button
                type="button"
                className={`annotate-tool ${optionsOpen ? 'is-active' : ''}`}
                title="Annotation options"
                aria-label="Annotation options"
                onClick={() => {
                  touchToolbar();
                  setOptionsOpen((open) => !open);
                  setPaletteOpen(false);
                  setEmojiOpen(false);
                  setHistoryOpen(false);
                  setTimerOpen(false);
                }}
              >
                <Settings2 size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool"
                title="Collapse toolbar (Tab)"
                aria-label="Collapse toolbar"
                onClick={toggleCollapsed}
              >
                <Minimize2 size={18} />
              </button>
              <button
                type="button"
                className="annotate-tool annotate-close"
                title="Close live annotation (Esc)"
                aria-label="Close live annotation"
                onClick={closeAll}
              >
                <X size={18} />
              </button>
            </div>
          )}

          {notice ? (
            <div className={`annotate-notice ${notice.kind}`} role="status">
              {notice.text}
            </div>
          ) : null}

          {!collapsed && paletteOpen ? (
            <div className="annotate-popover annotate-style-popover" {...toolbarHoverProps} onPointerDown={(event) => event.stopPropagation()}>
              <div className="annotate-popover-head">
                <strong>Pen color</strong>
                <span>{live.penWidth}px</span>
              </div>
              <div className="annotate-swatches">
                {COLOR_SWATCHES.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={live.penColor === color ? 'is-active' : ''}
                    style={{ background: color }}
                    title={color}
                    aria-label={`Use ${color}`}
                    onClick={() => {
                      patchLive({ penColor: color });
                      addRecentColor(color);
                    }}
                  />
                ))}
              </div>
              {recentColors.length > 0 ? (
                <>
                  <div className="annotate-popover-head">
                    <strong>Recent</strong>
                    <span>Session + saved</span>
                  </div>
                  <div className="annotate-swatches recent">
                    {recentColors.map((color) => (
                      <button
                        key={`recent-${color}`}
                        type="button"
                        style={{ background: color }}
                        title={color}
                        aria-label={`Use recent ${color}`}
                        onClick={() => patchLive({ penColor: color })}
                      />
                    ))}
                  </div>
                </>
              ) : null}
              <label className="annotate-range">
                <span>Stroke</span>
                <input
                  type="range"
                  min={1}
                  max={30}
                  value={live.penWidth}
                  onChange={(event) => patchLive({ penWidth: Number(event.target.value) })}
                />
                <b>{live.penWidth}px</b>
              </label>

              <div className="annotate-popover-head">
                <strong>Highlighter</strong>
                <span>{live.highlighterWidth}px</span>
              </div>
              <div className="annotate-swatches">
                {COLOR_SWATCHES.map((color) => (
                  <button
                    key={`hl-${color}`}
                    type="button"
                    className={live.highlighterColor === color ? 'is-active' : ''}
                    style={{ background: color }}
                    title={color}
                    aria-label={`Use highlighter ${color}`}
                    onClick={() => {
                      patchLive({ highlighterColor: color });
                      addRecentColor(color);
                    }}
                  />
                ))}
              </div>
              <label className="annotate-range">
                <span>Width</span>
                <input
                  type="range"
                  min={4}
                  max={60}
                  value={live.highlighterWidth}
                  onChange={(event) => patchLive({ highlighterWidth: Number(event.target.value) })}
                />
                <b>{live.highlighterWidth}px</b>
              </label>

              <div className="annotate-popover-head">
                <strong>Text & shapes</strong>
                <span>Live style</span>
              </div>
              <label className="annotate-range">
                <span>Text</span>
                <input
                  type="range"
                  min={10}
                  max={120}
                  value={live.textSize}
                  onChange={(event) => patchLive({ textSize: Number(event.target.value) })}
                />
                <b>{live.textSize}px</b>
              </label>
              <div className="annotate-style-grid">
                <label className="annotate-check">
                  <input
                    type="checkbox"
                    checked={live.shapeFill}
                    onChange={(event) => patchLive({ shapeFill: event.target.checked })}
                  />
                  <span>Fill shapes</span>
                </label>
                <label className="annotate-check">
                  <input
                    type="checkbox"
                    checked={live.shapeDashed}
                    onChange={(event) => patchLive({ shapeDashed: event.target.checked })}
                  />
                  <span>Dashed lines</span>
                </label>
                <label className="annotate-check">
                  <input
                    type="checkbox"
                    checked={live.textBold}
                    onChange={(event) => patchLive({ textBold: event.target.checked })}
                  />
                  <span>Bold text</span>
                </label>
                <label className="annotate-check">
                  <input
                    type="checkbox"
                    checked={live.textBackground}
                    onChange={(event) =>
                      patchLive({
                        textBackground: event.target.checked,
                        ...(event.target.checked ? { textOutline: false } : {})
                      })
                    }
                  />
                  <span>Text background</span>
                </label>
                <label className="annotate-check">
                  <input
                    type="checkbox"
                    checked={live.textOutline}
                    onChange={(event) =>
                      patchLive({
                        textOutline: event.target.checked,
                        ...(event.target.checked ? { textBackground: false } : {})
                      })
                    }
                  />
                  <span>Text outline</span>
                </label>
              </div>
            </div>
          ) : null}

          {!collapsed && historyOpen ? (
            <div
              className="annotate-popover annotate-history-popover"
              {...toolbarHoverProps}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <div className="annotate-popover-head">
                <strong>Undo history</strong>
                <span>
                  {historyInfo.undo.length} undo · {historyInfo.redo.length} redo
                </span>
              </div>
              {historyInfo.undo.length === 0 && historyInfo.redo.length === 0 ? (
                <div className="annotate-note">
                  No history yet. Drawings and style edits appear here as undoable steps.
                </div>
              ) : null}
              {historyInfo.undo.length > 0 ? (
                <>
                  <div className="annotate-history-label"><Undo2 size={12} /> Undo</div>
                  <div className="annotate-history-list">
                    {historyInfo.undo.map((item) => (
                      <button
                        key={`undo-${item.index}-${item.label}`}
                        type="button"
                        className="annotate-history-item"
                        title={`Undo to before: ${item.label}`}
                        onClick={() => engineRef.current?.undoTo(item.index)}
                      >
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              {historyInfo.redo.length > 0 ? (
                <>
                  <div className="annotate-history-label"><Redo2 size={12} /> Redo</div>
                  <div className="annotate-history-list">
                    {historyInfo.redo.map((item) => (
                      <button
                        key={`redo-${item.index}-${item.label}`}
                        type="button"
                        className="annotate-history-item"
                        title={`Redo: ${item.label}`}
                        onClick={() => engineRef.current?.redoTo(item.index)}
                      >
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          {!collapsed && emojiOpen ? (
            <div className="annotate-popover annotate-emoji-popover" {...toolbarHoverProps} onPointerDown={(event) => event.stopPropagation()}>
              <div className="annotate-popover-head">
                <strong>{live.tool === 'reaction' ? 'Reaction emoji' : 'Emoji stamp'}</strong>
                <span>Pick one</span>
              </div>
              <div className="annotate-emojis">
                {[...new Set([...BASE_EMOJIS, ...customEmojis])].map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={live.emoji === item ? 'is-active' : ''}
                    aria-label={`Use ${item}`}
                    onClick={() => selectEmoji(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
              <div className="annotate-custom-emoji">
                <input
                  type="text"
                  value={customEmoji}
                  maxLength={16}
                  placeholder="Add a custom emoji"
                  onChange={(event) => setCustomEmoji(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addCustomEmoji();
                    }
                  }}
                />
                <button type="button" className="annotate-small-button" onClick={addCustomEmoji}>
                  Add
                </button>
              </div>
            </div>
          ) : null}

          {!collapsed && optionsOpen ? (
            <div className="annotate-popover annotate-options-popover" {...toolbarHoverProps} onPointerDown={(event) => event.stopPropagation()}>
              <div className="annotate-popover-head">
                <strong>Options</strong>
                <span>Saved defaults</span>
              </div>
              {toolbarDisplays.length > 1 && !toolbarOnEveryMonitor ? (
                <>
                  <div className="annotate-popover-head">
                    <strong>Toolbar display</strong>
                    <span>{toolbarDisplays.length} connected</span>
                  </div>
                  <div className="annotate-displays">
                    {toolbarDisplays.map((display, index) => (
                      <button
                        key={display.id}
                        type="button"
                        className={`annotate-display-button ${
                          display.id === init?.display.id ? 'is-active' : ''
                        }`}
                        onClick={() => moveToolbarTo(display.id)}
                        title={`Move the toolbar to ${display.label}`}
                      >
                        <Monitor size={13} />
                        <span>{display.label || `Display ${index + 1}`}</span>
                        {display.primary ? <small>Primary</small> : null}
                        {display.id === init?.display.id ? <Check size={12} /> : null}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              {toolbarOnEveryMonitor ? (
                <div className="annotate-note">The toolbar is shown on every monitor.</div>
              ) : (
                <div className="annotate-note">
                  Drag the toolbar grip — or the collapsed Annotate pill — to any position,
                  including another display.
                </div>
              )}
              <div className="annotate-popover-head">
                <strong>Presets</strong>
                <span>Tool + style</span>
              </div>
              <div className="annotate-presets">
                {LIVE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="annotate-preset"
                    onClick={() => applyPreset(preset)}
                  >
                    <strong>{preset.label}</strong>
                    <span>{preset.description}</span>
                  </button>
                ))}
              </div>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.showClicks}
                  onChange={(event) => patchLive({ showClicks: event.target.checked })}
                />
                <span>Click highlight where you click</span>
              </label>
              <div className="annotate-segmented annotate-click-effect">
                {LIVE_ANNOTATE_CLICK_EFFECTS.map((effect) => (
                  <button
                    key={effect}
                    type="button"
                    className={live.clickEffect === effect ? 'is-active' : ''}
                    onClick={() => patchLive({ clickEffect: effect })}
                  >
                    {effect === 'ring' ? 'Ring' : effect === 'ripple' ? 'Ripple' : 'Dot'}
                  </button>
                ))}
              </div>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.showPointerRing}
                  onChange={(event) => patchLive({ showPointerRing: event.target.checked })}
                />
                <span>Pointer ring around the cursor</span>
              </label>
              <label className="annotate-range">
                <span>Dim screen</span>
                <input
                  type="range"
                  min={0}
                  max={60}
                  value={Math.round(live.dimOpacity * 100)}
                  onChange={(event) => patchLive({ dimOpacity: Number(event.target.value) / 100 })}
                />
                <b>{Math.round(live.dimOpacity * 100)}%</b>
              </label>
              <div className="annotate-dim-presets" role="group" aria-label="Screen dim presets">
                {LIVE_ANNOTATE_DIM_PRESETS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`annotate-small-button ${
                      Math.abs(live.dimOpacity - value) < 0.005 ? 'is-active' : ''
                    }`}
                    onClick={() => patchLive({ dimOpacity: value })}
                  >
                    {Math.round(value * 100)}%
                  </button>
                ))}
              </div>
              <label className="annotate-range">
                <span>Auto-clear</span>
                <input
                  type="range"
                  min={0}
                  max={300}
                  step={5}
                  value={Math.min(300, live.autoClearSeconds)}
                  onChange={(event) => patchLive({ autoClearSeconds: Number(event.target.value) })}
                />
                <b>{live.autoClearSeconds === 0 ? 'Off' : `${live.autoClearSeconds}s`}</b>
              </label>
              <label className="annotate-range">
                <span>Lens size</span>
                <input
                  type="range"
                  min={80}
                  max={220}
                  value={live.magnifierSize}
                  onChange={(event) => patchLive({ magnifierSize: Number(event.target.value) })}
                />
                <b>{live.magnifierSize}px</b>
              </label>
              <label className="annotate-range">
                <span>Lens zoom</span>
                <input
                  type="range"
                  min={1.5}
                  max={5}
                  step={0.1}
                  value={live.magnifierZoom}
                  onChange={(event) => patchLive({ magnifierZoom: Number(event.target.value) })}
                />
                <b>{live.magnifierZoom.toFixed(1)}×</b>
              </label>
              <div className="annotate-popover-head">
                <strong>Toolbar & recording</strong>
                <span>Saved</span>
              </div>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.toolbarOnEveryMonitor}
                  onChange={(event) =>
                    patchLive({ toolbarOnEveryMonitor: event.target.checked })
                  }
                />
                <span>Show the toolbar on every monitor</span>
              </label>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.toolbarFollowMouse}
                  disabled={live.toolbarOnEveryMonitor}
                  onChange={(event) => patchLive({ toolbarFollowMouse: event.target.checked })}
                />
                <span>Toolbar follows the mouse between monitors</span>
              </label>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.includeInRecording}
                  onChange={(event) => patchLive({ includeInRecording: event.target.checked })}
                />
                <span>Include live drawings in screen recordings</span>
              </label>
              <label className="annotate-check">
                <input
                  type="checkbox"
                  checked={live.reduceMotion}
                  onChange={(event) => patchLive({ reduceMotion: event.target.checked })}
                />
                <span>Reduce click, laser and reaction animations</span>
              </label>
              <div className="annotate-note">
                Hold <b>{holdLabel(holdKeys?.pointer)}</b> for the pointer,{' '}
                <b>{holdLabel(holdKeys?.laser)}</b> for the laser and{' '}
                <b>{holdLabel(holdKeys?.eraser)}</b> for the eraser. The screen stays live; the
                magnifier uses a live screen preview only while selected.
              </div>
              <div className="annotate-option-actions">
                <button type="button" className="annotate-small-button" onClick={openAppSettings}>
                  Open Snapleaf settings
                </button>
                <button
                  type="button"
                  className="annotate-small-button"
                  onClick={() => {
                    setEmojiOpen(true);
                    setOptionsOpen(false);
                  }}
                >
                  Emoji picks
                </button>
              </div>
            </div>
          ) : null}
          {!collapsed && timerOpen ? (
            <div
              className="annotate-popover annotate-timer-popover"
              {...toolbarHoverProps}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <div className="annotate-popover-head">
                <strong>Presenter timer</strong>
                <span>Not saved in snapshots</span>
              </div>
              <div className="annotate-segmented">
                <button
                  type="button"
                  className={timer.mode === 'stopwatch' ? 'is-active' : ''}
                  onClick={() => toggleTimerMode('stopwatch')}
                >
                  Stopwatch
                </button>
                <button
                  type="button"
                  className={timer.mode === 'countdown' ? 'is-active' : ''}
                  onClick={() => toggleTimerMode('countdown')}
                >
                  Countdown
                </button>
              </div>
              <div className={`annotate-timer-readout ${timerFinished ? 'is-finished' : ''}`}>
                {formatClock(timerDisplayMs)}
              </div>
              {timer.mode === 'countdown' ? (
                <>
                  <div className="annotate-timer-inputs">
                    <label>
                      <span>Minutes</span>
                      <input
                        type="number"
                        min={0}
                        max={180}
                        value={countdownMinutes}
                        disabled={timerRunning}
                        onChange={(event) =>
                          setCountdownMs(
                            Math.max(0, Number(event.target.value) || 0) * 60_000 +
                              countdownSeconds * 1000
                          )
                        }
                      />
                    </label>
                    <label>
                      <span>Seconds</span>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={countdownSeconds}
                        disabled={timerRunning}
                        onChange={(event) =>
                          setCountdownMs(
                            countdownMinutes * 60_000 +
                              Math.max(0, Math.min(59, Number(event.target.value) || 0)) * 1000
                          )
                        }
                      />
                    </label>
                  </div>
                  <div className="annotate-timer-presets">
                    {[1, 3, 5, 10, 15].map((minutes) => (
                      <button
                        key={minutes}
                        type="button"
                        className="annotate-small-button"
                        onClick={() => setCountdownMs(minutes * 60_000)}
                      >
                        {minutes} min
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              <div className="annotate-timer-controls">
                <button
                  type="button"
                  className="annotate-small-button primary"
                  onClick={timerRunning ? pauseTimer : startTimer}
                >
                  {timerRunning ? <Pause size={13} /> : <Play size={13} />}
                  {timerRunning ? 'Pause' : timer.status === 'paused' ? 'Resume' : 'Start'}
                </button>
                <button type="button" className="annotate-small-button" onClick={resetTimer}>
                  <RotateCcw size={13} />
                  Reset
                </button>
              </div>
              <div className="annotate-note">
                The timer floats above the screen and survives pause. A countdown also shows a large
                centre-screen display before you begin.
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {timerVisible && active && isPrimaryToolbarWindow && !recordingMode ? (
        <button
          type="button"
          className={`annotate-timer-widget ${timerFinished ? 'is-finished' : ''}`}
          style={timerWidgetStyle}
          {...toolbarHoverProps}
          title="Open the presenter timer"
          onClick={() => {
            setTimerOpen(true);
            setToolbarUse((value) => value + 1);
          }}
        >
          <Timer size={14} />
          <span>{timerFinished ? 'Time’s up' : formatClock(timerDisplayMs)}</span>
          <small>{timer.mode === 'countdown' ? 'Countdown' : 'Stopwatch'}</small>
        </button>
      ) : null}

      {countdownVisible && active && isPrimaryToolbarWindow && !recordingMode ? (
        <div className={`annotate-countdown ${timerFinished ? 'is-finished' : ''}`} aria-live="polite">
          <div>{timerFinished ? 'Time’s up' : formatClock(timerRemainingMs)}</div>
          <span>{timerFinished ? 'Countdown complete' : 'Countdown to start'}</span>
        </div>
      ) : null}

      {closePromptOpen && active && isPrimaryToolbarWindow && !recordingMode ? (
        <div
          className="annotate-close-prompt"
          role="dialog"
          aria-modal="true"
          aria-label="Close live annotation"
          {...toolbarHoverProps}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <strong>Close live annotation?</strong>
          <p>Choose what happens to the drawings on screen.</p>
          <div className="annotate-close-actions">
            <button
              type="button"
              className="annotate-close-clear"
              onClick={() => respondClose('clear')}
            >
              Clear drawings
            </button>
            <button
              type="button"
              className="annotate-close-keep"
              onClick={() => respondClose('keep')}
            >
              Keep hidden
            </button>
            <button type="button" onClick={() => respondClose('cancel')}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {selectionBox && live.tool === 'select' && !recordingMode ? (
        <div
          className="annotate-selection-bar"
          style={selectionBarStyle}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span>{Math.round(selectionBox.width)} × {Math.round(selectionBox.height)}</span>
          <button
            type="button"
            className="annotate-selection-delete"
            title="Delete selected drawing (Delete)"
            onClick={() => engineRef.current?.deleteSelected()}
          >
            <Trash2 size={14} /> Delete
          </button>
          <button
            type="button"
            className="annotate-selection-done"
            title="Deselect"
            onClick={() => {
              engineRef.current?.clearSelection();
              setSelectionBox(null);
            }}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}

      {textDraft && !recordingMode ? (
        <textarea
          className={`annotate-text-input ${noteTextarea ? 'is-note' : ''}`}
          style={{
            left: textDraft.x,
            top: textDraft.y,
            width: noteTextarea ? textDraft.width : undefined,
            height: noteTextarea ? textDraft.height : undefined,
            color: textDraft.textColor ?? live.penColor,
            fontSize: textDraft.fontSize ?? live.textSize,
            fontFamily: textDraft.fontFamily ?? live.fontFamily,
            fontWeight: textDraft.bold ? 700 : 400,
            background: noteTextarea ? (textDraft.color ?? live.noteColor) : undefined,
            borderColor: noteTextarea
              ? contrastColor(textDraft.color ?? live.noteColor)
              : (textDraft.color ?? live.penColor)
          }}
          value={textDraft.value}
          placeholder={noteTextarea ? 'Type a note…' : 'Type here…'}
          autoFocus
          spellCheck={false}
          rows={Math.max(1, textDraft.value.split('\n').length)}
          onChange={(event) => setTextDraft((draft) => (draft ? { ...draft, value: event.target.value } : draft))}
          onKeyDown={onTextKeyDown}
          onBlur={onTextBlur}
          onPointerDown={(event) => event.stopPropagation()}
        />
      ) : null}
    </div>
  );
}
