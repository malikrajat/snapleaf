import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  Download,
  FolderOpen,
  Highlighter,
  Languages,
  Loader2,
  Pause,
  Play,
  Save,
  Scissors,
  Trash2,
  X
} from 'lucide-react';
import type { RecordingRecord } from '@shared/types';
import type { RecordingCaptionCue } from '@shared/recording';
import { formatSrtCaptions } from '@shared/recording';
import { formatBytes, formatRelativeTime } from '@shared/format';
import { api, errorMessage } from '../lib/api';
import { useSettings } from '../lib/hooks';
import { useConfirm } from '../lib/use-confirm';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';
import { Spinner } from '../components/Spinner';
import {
  exportEditedRecording,
  type RecordingTimelineHighlight
} from '../lib/recording-edit';

const CAPTION_LANGUAGES: Array<{ code: string; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ar', label: 'Arabic' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' }
];

function timeToMs(value: string): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
}

export function RecordingEditorPage({ recordingId }: { recordingId: string }) {
  const { settings } = useSettings();
  const [record, setRecord] = useState<RecordingRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [trimStartMs, setTrimStartMs] = useState(0);
  const [trimEndMs, setTrimEndMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [captions, setCaptions] = useState<RecordingCaptionCue[]>([]);
  const [highlights, setHighlights] = useState<RecordingTimelineHighlight[]>([]);
  const [language, setLanguage] = useState('en');
  const [transcribing, setTranscribing] = useState(false);
  const [captionText, setCaptionText] = useState('');
  const [transcribeNote, setTranscribeNote] = useState<string | null>(null);
  const [highlightMode, setHighlightMode] = useState(false);
  const [drawing, setDrawing] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const durationInitialized = useRef(false);
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => {
    let alive = true;
    api.library
      .list()
      .then((data) => {
        if (!alive) return;
        const found = data.recordings.find((item) => item.id === recordingId) ?? null;
        if (!found) {
          setError('This recording is no longer available.');
        } else {
          setRecord(found);
          setDurationMs(found.durationMs);
        }
      })
      .catch((reason) => {
        if (alive) setError(errorMessage(reason));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [recordingId]);

  useEffect(() => {
    if (settings?.recording.captionLanguage) {
      setLanguage(settings.recording.captionLanguage);
    }
  }, [settings?.recording.captionLanguage]);

  const relativeTime = (timeMs: number) => {
    const seconds = Math.max(0, timeMs) / 1000;
    return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.currentTime * 1000 < trimStartMs || video.currentTime * 1000 >= trimEndMs) {
        video.currentTime = trimStartMs / 1000;
      }
      void video.play();
    } else {
      video.pause();
    }
  };

  const seek = (ms: number) => {
    const video = videoRef.current;
    const target = Math.max(0, Math.min(durationMs, ms));
    setCurrentMs(target);
    if (video) video.currentTime = target / 1000;
  };

  const addCaption = () => {
    const text = captionText.trim();
    if (!text) return;
    const startMs = Math.max(trimStartMs, Math.min(currentMs, Math.max(trimStartMs, trimEndMs - 500)));
    const endMs = Math.min(Math.max(trimEndMs, startMs + 500), startMs + 3000);
    setCaptions((items) => [
      ...items,
      { id: `cue_${Date.now().toString(36)}`, startMs, endMs, text }
    ]);
    setCaptionText('');
  };

  const transcribe = async () => {
    if (!record || transcribing) return;
    setTranscribing(true);
    setTranscribeNote(null);
    try {
      const result = await api.library.transcribeRecording(record.id, language);
      if (result.cues.length) {
        setCaptions(result.cues);
        setTranscribeNote(`Added ${result.cues.length} local caption cue${result.cues.length === 1 ? '' : 's'} (${result.language}).`);
      } else {
        setTranscribeNote(result.error || 'No speech was found in this recording.');
      }
    } catch (reason) {
      setTranscribeNote(errorMessage(reason));
    } finally {
      setTranscribing(false);
    }
  };

  const downloadSrt = async () => {
    if (!captions.length) return;
    try {
      const result = await api.ocr.saveText({
        text: formatSrtCaptions(captions),
        suggestedName: record?.filename.replace(/\.[^.]+$/, '')
      });
      if (!result.canceled && result.path) {
        setTranscribeNote(`Captions saved to ${result.path}`);
      }
    } catch (reason) {
      setTranscribeNote(errorMessage(reason));
    }
  };

  const normalizedPoint = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = wrapRect();
    if (!rect) return null;
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    };
  };

  const wrapRect = () => wrapperRef.current?.getBoundingClientRect() ?? null;

  const addHighlight = (x: number, y: number, width: number, height: number) => {
    if (width < 0.01 || height < 0.01) return;
    const startMs = Math.max(trimStartMs, Math.min(currentMs, Math.max(trimStartMs, trimEndMs - 500)));
    const endMs = Math.min(Math.max(trimEndMs, startMs + 500), startMs + 3000);
    setHighlights((items) => [
      ...items,
      {
        id: `hl_${Date.now().toString(36)}`,
        startMs,
        endMs,
        x,
        y,
        width,
        height,
        color: '#ffd60a'
      }
    ]);
    setHighlightMode(false);
  };

  const exportEdit = async () => {
    if (!record || exporting) return;
    if (trimEndMs - trimStartMs < 200) {
      setNote('Choose a trim range of at least 0.2 seconds.');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setExporting(true);
    setExportProgress(0);
    setExportStatus('Preparing edited recording…');
    setNote(null);
    try {
      const result = await exportEditedRecording({
        url: record.url,
        format: record.format,
        width: record.width,
        height: record.height,
        fps: record.fps,
        hasAudio: record.hasAudio,
        durationMs,
        trimStartMs,
        trimEndMs,
        captions,
        highlights,
        signal: controller.signal,
        onProgress: (ratio, status) => {
          setExportProgress(ratio);
          setExportStatus(status);
        }
      });
      setExportStatus('Adding edited recording to Gallery…');
      const saved = await api.library.saveRecordingEdit({
        data: result.data,
        mimeType: result.mimeType,
        width: result.width,
        height: result.height,
        fps: result.fps,
        durationMs: result.durationMs,
        hasAudio: result.hasAudio,
        audioActive: result.hasAudio,
        audioSource: record.audioSource,
        suggestedName: record.filename.replace(/\.[^.]+$/, '')
      });
      setNote(`Edited recording added to Gallery: ${saved.filename}`);
      toast('Edited recording saved to Gallery', 'success');
    } catch (reason) {
      if ((reason as { name?: string })?.name === 'AbortError' || /cancelled/i.test(errorMessage(reason))) {
        setNote('Export cancelled.');
      } else {
        setNote(errorMessage(reason));
      }
    } finally {
      setExporting(false);
      setExportStatus(null);
      abortRef.current = null;
    }
  };

  const deleteRecording = async () => {
    if (!record) return;
    if (
      !(await confirm({
        title: 'Delete recording?',
        message: `Delete ${record.filename}? This removes the recording and its edited copies from the library and disk.`,
        confirmLabel: 'Delete',
        danger: true
      }))
    ) {
      return;
    }
    try {
      await api.library.deleteRecording(record.id);
      toast('Recording deleted', 'success');
      api.app.close();
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const activeCaptions = useMemo(
    () => captions.filter((cue) => currentMs >= cue.startMs && currentMs <= cue.endMs),
    [captions, currentMs]
  );
  const activeHighlights = useMemo(
    () => highlights.filter((item) => currentMs >= item.startMs && currentMs <= item.endMs),
    [highlights, currentMs]
  );

  if (loading) {
    return (
      <div className="editor-loading">
        <Spinner label="Opening recording…" />
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="fatal">
        <div className="fatal-card">
          <h1>Recording unavailable</h1>
          <p>{error || 'This recording was not found.'}</p>
          <button type="button" className="button primary" onClick={() => api.app.close()}>
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="recording-editor-shell">
      {confirmDialog}
      <header className="editor-header">
        <div className="editor-title">
          <Logo size={24} />
          <div>
            <strong>{record.filename}</strong>
            <span>
              {record.width} × {record.height} · {formatBytes(record.bytes)} ·{' '}
              {formatRelativeTime(record.createdAt)}
            </span>
          </div>
        </div>
        <div className="editor-actions">
          <button type="button" className="button ghost" onClick={() => void api.app.showItemInFolder(record.path)}>
            <FolderOpen size={16} /> Folder
          </button>
          <button type="button" className="button ghost" onClick={() => void deleteRecording()}>
            <Trash2 size={16} /> Delete
          </button>
          <button type="button" className="icon-button" title="Close" aria-label="Close recording editor" onClick={() => api.app.close()}>
            <X size={18} />
          </button>
        </div>
      </header>

      <main className="recording-editor-main">
        <section className="recording-stage-card">
          <div
            className={`recording-video-wrap ${highlightMode ? 'is-drawing' : ''}`}
            ref={wrapperRef}
            onPointerDown={(event) => {
              if (!highlightMode) return;
              const point = normalizedPoint(event);
              if (!point) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              setDrawing({ x0: point.x, y0: point.y, x1: point.x, y1: point.y });
            }}
            onPointerMove={(event) => {
              if (!drawing) return;
              const point = normalizedPoint(event);
              if (!point) return;
              setDrawing({ ...drawing, x1: point.x, y1: point.y });
            }}
            onPointerUp={() => {
              if (!drawing) return;
              const x = Math.min(drawing.x0, drawing.x1);
              const y = Math.min(drawing.y0, drawing.y1);
              const width = Math.abs(drawing.x1 - drawing.x0);
              const height = Math.abs(drawing.y1 - drawing.y0);
              setDrawing(null);
              addHighlight(x, y, width, height);
            }}
          >
            <video
              ref={videoRef}
              src={record.url}
              preload="metadata"
              playsInline
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                const detected = Math.round((Number.isFinite(video.duration) ? video.duration : 0) * 1000);
                const nextDuration = detected > 0 ? detected : record.durationMs;
                setDurationMs(nextDuration);
                if (!durationInitialized.current) {
                  durationInitialized.current = true;
                  setTrimEndMs(nextDuration);
                }
              }}
              onTimeUpdate={(event) => {
                const time = Math.round(event.currentTarget.currentTime * 1000);
                setCurrentMs(time);
                if (time >= trimEndMs && !event.currentTarget.paused) {
                  event.currentTarget.pause();
                }
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
            />
            <div className="recording-preview-overlays" aria-hidden="true">
              {activeHighlights.map((highlight) => (
                <span
                  key={highlight.id}
                  className="recording-preview-highlight"
                  style={{
                    left: `${highlight.x * 100}%`,
                    top: `${highlight.y * 100}%`,
                    width: `${highlight.width * 100}%`,
                    height: `${highlight.height * 100}%`,
                    borderColor: highlight.color
                  }}
                />
              ))}
              {drawing ? (
                <span
                  className="recording-preview-highlight"
                  style={{
                    left: `${Math.min(drawing.x0, drawing.x1) * 100}%`,
                    top: `${Math.min(drawing.y0, drawing.y1) * 100}%`,
                    width: `${Math.abs(drawing.x1 - drawing.x0) * 100}%`,
                    height: `${Math.abs(drawing.y1 - drawing.y0) * 100}%`,
                    borderColor: '#ffd60a'
                  }}
                />
              ) : null}
              {activeCaptions.length ? (
                <div className="recording-preview-caption">
                  {activeCaptions.map((cue) => (
                    <span key={cue.id}>{cue.text}</span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="recording-player-controls">
            <button type="button" className="button primary" onClick={togglePlay} disabled={exporting}>
              {playing ? <Pause size={16} /> : <Play size={16} />}
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" className="button ghost" onClick={() => seek(currentMs - 1000)} disabled={exporting}>
              −1s
            </button>
            <input
              className="recording-scrubber"
              type="range"
              min={0}
              max={Math.max(0, durationMs)}
              step={50}
              value={Math.min(currentMs, durationMs)}
              onChange={(event) => seek(Number(event.target.value))}
              aria-label="Recording playhead"
            />
            <button type="button" className="button ghost" onClick={() => seek(currentMs + 1000)} disabled={exporting}>
              +1s
            </button>
            <span className="recording-time">
              {relativeTime(currentMs)} / {relativeTime(durationMs)}
            </span>
          </div>

          <div className="recording-trim-bar">
            <span className="recording-section-label"><Scissors size={14} /> Trim</span>
            <label>
              Start
              <input
                type="range"
                min={0}
                max={Math.max(0, durationMs)}
                step={50}
                value={Math.min(trimStartMs, Math.max(0, trimEndMs - 200))}
                onChange={(event) =>
                  setTrimStartMs(Math.min(Number(event.target.value), Math.max(0, trimEndMs - 200)))
                }
                disabled={exporting}
              />
              <b>{relativeTime(trimStartMs)}</b>
            </label>
            <label>
              End
              <input
                type="range"
                min={0}
                max={Math.max(0, durationMs)}
                step={50}
                value={trimEndMs}
                onChange={(event) =>
                  setTrimEndMs(Math.max(Number(event.target.value), trimStartMs + 200))
                }
                disabled={exporting}
              />
              <b>{relativeTime(trimEndMs)}</b>
            </label>
            <button
              type="button"
              className="mini-button"
              onClick={() => {
                setTrimStartMs(0);
                setTrimEndMs(durationMs);
              }}
              disabled={exporting}
            >
              Reset trim
            </button>
          </div>
        </section>

        <aside className="recording-side-panel">
          <section className="recording-panel-card">
            <h3><Captions size={15} /> Captions &amp; transcription</h3>
            <p className="recording-panel-help">
              Captions burn into the exported copy. Transcription is optional and runs locally with a
              user-installed <code>whisper</code> CLI; no audio leaves this computer.
            </p>
            <div className="recording-language-row">
              <label>
                <Languages size={14} />
                <select
                  value={language}
                  onChange={(event) => setLanguage(event.target.value)}
                  aria-label="Caption language"
                  disabled={transcribing}
                >
                  {CAPTION_LANGUAGES.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label} ({item.code})
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="mini-button"
                onClick={() => void transcribe()}
                disabled={transcribing}
              >
                {transcribing ? <Loader2 size={13} className="spin" /> : <SparklesGlyph />}
                Transcribe locally
              </button>
            </div>
            {transcribeNote ? <p className="recording-panel-note">{transcribeNote}</p> : null}
            <div className="recording-caption-add">
              <input
                type="text"
                value={captionText}
                placeholder="Add caption at the playhead…"
                onChange={(event) => setCaptionText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') addCaption();
                }}
              />
              <button type="button" className="mini-button" onClick={addCaption} disabled={!captionText.trim()}>
                Add
              </button>
            </div>
            <div className="recording-cue-list">
              {captions.map((cue) => (
                <div className="recording-cue-item" key={cue.id}>
                  <div className="recording-cue-times">
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={(cue.startMs / 1000).toFixed(1)}
                      onChange={(event) =>
                        setCaptions((items) =>
                          items.map((item) =>
                            item.id === cue.id
                              ? { ...item, startMs: timeToMs(event.target.value) }
                              : item
                          )
                        )
                      }
                      aria-label="Caption start"
                    />
                    <span>→</span>
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={(cue.endMs / 1000).toFixed(1)}
                      onChange={(event) =>
                        setCaptions((items) =>
                          items.map((item) =>
                            item.id === cue.id
                              ? { ...item, endMs: timeToMs(event.target.value) }
                              : item
                          )
                        )
                      }
                      aria-label="Caption end"
                    />
                    <button
                      type="button"
                      className="mini-icon danger"
                      title="Delete caption"
                      aria-label="Delete caption"
                      onClick={() => setCaptions((items) => items.filter((item) => item.id !== cue.id))}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={cue.text}
                    onChange={(event) =>
                      setCaptions((items) =>
                        items.map((item) =>
                          item.id === cue.id ? { ...item, text: event.target.value } : item
                        )
                      )
                    }
                    aria-label="Caption text"
                  />
                </div>
              ))}
              {!captions.length ? <p className="recording-panel-empty">No captions yet.</p> : null}
            </div>
            <div className="recording-panel-actions">
              <button type="button" className="mini-button" onClick={() => void downloadSrt()} disabled={!captions.length}>
                <Download size={13} /> Save SRT
              </button>
            </div>
          </section>

          <section className="recording-panel-card">
            <h3><Highlighter size={15} /> Timeline annotations</h3>
            <p className="recording-panel-help">
              Draw a highlight box on the preview; it is visible for three seconds from the playhead
              and burns into the exported copy.
            </p>
            <button
              type="button"
              className={`button ${highlightMode ? 'primary' : 'ghost'}`}
              onClick={() => setHighlightMode((value) => !value)}
              disabled={exporting}
            >
              <Highlighter size={14} /> {highlightMode ? 'Drag on preview…' : 'Add highlight box'}
            </button>
            <div className="recording-cue-list">
              {highlights.map((highlight) => (
                <div className="recording-cue-item" key={highlight.id}>
                  <div className="recording-cue-times">
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={(highlight.startMs / 1000).toFixed(1)}
                      onChange={(event) =>
                        setHighlights((items) =>
                          items.map((item) =>
                            item.id === highlight.id
                              ? { ...item, startMs: timeToMs(event.target.value) }
                              : item
                          )
                        )
                      }
                      aria-label="Highlight start"
                    />
                    <span>→</span>
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={(highlight.endMs / 1000).toFixed(1)}
                      onChange={(event) =>
                        setHighlights((items) =>
                          items.map((item) =>
                            item.id === highlight.id
                              ? { ...item, endMs: timeToMs(event.target.value) }
                              : item
                          )
                        )
                      }
                      aria-label="Highlight end"
                    />
                    <input
                      type="color"
                      value={highlight.color}
                      onChange={(event) =>
                        setHighlights((items) =>
                          items.map((item) =>
                            item.id === highlight.id ? { ...item, color: event.target.value } : item
                          )
                        )
                      }
                      aria-label="Highlight color"
                    />
                    <button
                      type="button"
                      className="mini-icon danger"
                      title="Delete highlight"
                      aria-label="Delete highlight"
                      onClick={() =>
                        setHighlights((items) => items.filter((item) => item.id !== highlight.id))
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
              {!highlights.length ? <p className="recording-panel-empty">No timeline highlights yet.</p> : null}
            </div>
          </section>
        </aside>
      </main>

      <footer className="recording-editor-footer">
        <span className="recording-footer-note">{note || exportStatus || 'Trim and annotate a non-destructive copy.'}</span>
        {exporting ? (
          <span className="recording-export-meter" aria-label="Export progress">
            <i style={{ width: `${Math.round(exportProgress * 100)}%` }} />
          </span>
        ) : null}
        {exporting ? (
          <button type="button" className="button ghost" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        ) : null}
        <button
          type="button"
          className="button primary"
          onClick={() => void exportEdit()}
          disabled={exporting || trimEndMs - trimStartMs < 200}
        >
          {exporting ? <Loader2 size={15} className="spin" /> : <Save size={15} />}
          {exporting ? 'Exporting…' : 'Export edited copy'}
        </button>
      </footer>
    </div>
  );
}

function SparklesGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
    </svg>
  );
}
