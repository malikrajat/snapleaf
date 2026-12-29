import { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckSquare,
  Download,
  Film,
  FolderOpen,
  Images,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  Trash2
} from 'lucide-react';
import type { CaptureRecord, GalleryData, RecordingRecord } from '@shared/types';
import { formatBytes, formatRelativeTime } from '@shared/format';
import { formatRecordingDuration } from '@shared/recording';
import { translate } from '@shared/i18n';
import { api, errorMessage } from '../lib/api';
import { useAppInfo, useSettings } from '../lib/hooks';
import { useConfirm } from '../lib/use-confirm';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';

type GalleryTab = 'captures' | 'recordings';

export function GalleryPage() {
  const info = useAppInfo();
  const { settings } = useSettings();
  const language = settings?.general.language ?? 'en';
  const t = (key: string, fallback: string) => translate(language, key, fallback);
  const [data, setData] = useState<GalleryData | null>(null);
  const [tab, setTab] = useState<GalleryTab>('captures');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCaptures, setSelectedCaptures] = useState<Set<string>>(new Set());
  const [selectedRecordings, setSelectedRecordings] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  const load = () => {
    setLoading(true);
    api.library
      .list()
      .then((value) => {
        setData(value);
        setError(null);
        setSelectedCaptures((current) => {
          const ids = new Set(value.captures.map((item) => item.id));
          return new Set([...current].filter((id) => ids.has(id)));
        });
        setSelectedRecordings((current) => {
          const ids = new Set(value.recordings.map((item) => item.id));
          return new Set([...current].filter((id) => ids.has(id)));
        });
      })
      .catch((reason) => setError(errorMessage(reason)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    window.addEventListener('focus', load);
    const unsubscribe = api.library.onChanged(load);
    return () => {
      window.removeEventListener('focus', load);
      unsubscribe();
    };
  }, []);

  const captures = useMemo(() => {
    const items = data?.captures ?? [];
    const term = query.trim().toLowerCase();
    return term ? items.filter((item) => item.filename.toLowerCase().includes(term)) : items;
  }, [data?.captures, query]);

  const recordings = useMemo(() => {
    const items = data?.recordings ?? [];
    const term = query.trim().toLowerCase();
    return term ? items.filter((item) => item.filename.toLowerCase().includes(term)) : items;
  }, [data?.recordings, query]);

  const deleteCapture = async (record: CaptureRecord) => {
    if (
      !(await confirm({
        title: 'Delete screenshot?',
        message: `Delete ${record.filename}? This removes the file from the gallery and disk.`,
        confirmLabel: 'Delete',
        danger: true
      }))
    ) {
      return;
    }
    try {
      await api.library.deleteCapture(record.id);
      load();
      toast('Screenshot deleted', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const deleteRecording = async (record: RecordingRecord) => {
    if (
      !(await confirm({
        title: 'Delete recording?',
        message: `Delete ${record.filename}? This removes the recording from the library and disk.`,
        confirmLabel: 'Delete',
        danger: true
      }))
    ) {
      return;
    }
    try {
      await api.library.deleteRecording(record.id);
      load();
      toast('Recording deleted', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const toggleCapture = (id: string) => {
    setSelectedCaptures((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleRecording = (id: string) => {
    setSelectedRecordings((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visibleCaptures = captures;
  const visibleRecordings = recordings;
  const allVisibleSelected =
    tab === 'captures'
      ? visibleCaptures.length > 0 && visibleCaptures.every((item) => selectedCaptures.has(item.id))
      : visibleRecordings.length > 0 &&
        visibleRecordings.every((item) => selectedRecordings.has(item.id));
  const selectedCount =
    tab === 'captures' ? selectedCaptures.size : selectedRecordings.size;

  const toggleSelectAll = () => {
    if (tab === 'captures') {
      setSelectedCaptures((current) => {
        if (allVisibleSelected) {
          const next = new Set(current);
          for (const item of visibleCaptures) next.delete(item.id);
          return next;
        }
        return new Set([...current, ...visibleCaptures.map((item) => item.id)]);
      });
    } else {
      setSelectedRecordings((current) => {
        if (allVisibleSelected) {
          const next = new Set(current);
          for (const item of visibleRecordings) next.delete(item.id);
          return next;
        }
        return new Set([...current, ...visibleRecordings.map((item) => item.id)]);
      });
    }
  };

  const bulkExport = async () => {
    if (!selectedCaptures.size && !selectedRecordings.size) return;
    setBusy('export');
    try {
      const result = await api.library.bulkExport({
        captureIds: [...selectedCaptures],
        recordingIds: [...selectedRecordings]
      });
      if (!result.canceled) {
        toast(`Exported ${result.exported} item${result.exported === 1 ? '' : 's'}`, 'success');
      }
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    } finally {
      setBusy(null);
    }
  };

  const bulkDelete = async () => {
    const total = selectedCaptures.size + selectedRecordings.size;
    if (!total) return;
    if (
      !(await confirm({
        title: 'Delete selected items?',
        message: `Delete ${total} selected item${total === 1 ? '' : 's'}? This removes the files from the library and disk.`,
        confirmLabel: 'Delete',
        danger: true
      }))
    ) {
      return;
    }
    setBusy('delete');
    try {
      const result = await api.library.bulkDelete({
        captureIds: [...selectedCaptures],
        recordingIds: [...selectedRecordings]
      });
      setSelectedCaptures(new Set());
      setSelectedRecordings(new Set());
      toast(`Deleted ${result.deleted} item${result.deleted === 1 ? '' : 's'}`, 'success');
      load();
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    } finally {
      setBusy(null);
    }
  };

  const cleanupStorage = async () => {
    setBusy('cleanup');
    try {
      const result = await api.library.cleanup();
      toast(
        result.removedOrphans || result.removedRecords
          ? `Cleaned up ${result.removedOrphans} orphan file${result.removedOrphans === 1 ? '' : 's'} and ${result.removedRecords} missing record${result.removedRecords === 1 ? '' : 's'} (${formatBytes(result.freedBytes)})`
          : 'Gallery storage is already clean',
        'success'
      );
      load();
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    } finally {
      setBusy(null);
    }
  };

  const captureCount = data?.captures.length ?? 0;
  const recordingCount = data?.recordings.length ?? 0;
  const totalBytes =
    (data?.captures.reduce((sum, item) => sum + item.bytes, 0) ?? 0) +
    (data?.recordings.reduce((sum, item) => sum + item.bytes, 0) ?? 0);

  return (
    <div className="gallery-shell">
      {confirmDialog}
      <header className="page-header">
        <div className="page-heading">
          <Logo size={26} />
          <div>
            <h1>{t('gallery.title', 'Gallery')}</h1>
            <p>
              {data
                ? `${captureCount} capture${captureCount === 1 ? '' : 's'} · ${recordingCount} recording${recordingCount === 1 ? '' : 's'} · ${formatBytes(totalBytes)}`
                : 'Loading your library…'}
            </p>
          </div>
        </div>
        <div className="page-header-right">
          <button type="button" className="button ghost" onClick={() => void api.capture.startRegion()}>
            <Camera size={16} /> Capture
          </button>
          <button type="button" className="icon-button" title="Open captures folder" aria-label="Open captures folder" onClick={() => void api.library.openCapturesFolder()}>
            <FolderOpen size={17} />
          </button>
          <button type="button" className="icon-button" title="Settings" aria-label="Open settings" onClick={() => api.app.openSettings()}>
            <Settings size={17} />
          </button>
          <button type="button" className="icon-button" title="Close gallery" aria-label="Close gallery" onClick={() => api.app.close()}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      <div className="gallery-toolbar">
        <div className="tabs">
          <button
            type="button"
            className={tab === 'captures' ? 'active' : ''}
            onClick={() => setTab('captures')}
          >
            <Images size={15} /> {t('gallery.captures', 'Captures')} <span>{captureCount}</span>
          </button>
          <button
            type="button"
            className={tab === 'recordings' ? 'active' : ''}
            onClick={() => setTab('recordings')}
          >
            <Film size={15} /> {t('gallery.recordings', 'Recordings')} <span>{recordingCount}</span>
          </button>
        </div>
        <div className="gallery-tools">
          <label className="search-field">
            <Search size={15} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('gallery.search', 'Search…')}
              aria-label={t('gallery.search', 'Search gallery')}
            />
          </label>
          <button
            type="button"
            className="icon-button"
            title="Select all visible"
            aria-label={allVisibleSelected ? 'Clear selection' : 'Select all visible'}
            onClick={toggleSelectAll}
          >
            {allVisibleSelected ? <CheckSquare size={16} /> : <Square size={16} />}
          </button>
          <button
            type="button"
            className="icon-button"
            title="Clean up storage"
            aria-label="Clean up storage"
            onClick={() => void cleanupStorage()}
            disabled={busy !== null}
          >
            {busy === 'cleanup' ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
          </button>
          <button type="button" className="icon-button" title="Refresh" aria-label="Refresh gallery" onClick={load}>
            <RefreshCw size={16} />
          </button>
        </div>
      </div>

      {selectedCaptures.size + selectedRecordings.size > 0 ? (
        <div className="gallery-selection-bar">
          <span>{selectedCaptures.size + selectedRecordings.size} selected</span>
          <button type="button" className="mini-button" onClick={() => void bulkExport()} disabled={busy !== null}>
            {busy === 'export' ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
            {t('gallery.exportSelected', 'Export selected')}
          </button>
          <button type="button" className="mini-button danger" onClick={() => void bulkDelete()} disabled={busy !== null}>
            {busy === 'delete' ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
            {t('gallery.deleteSelected', 'Delete selected')}
          </button>
          <span className="gallery-selection-count">
            {selectedCount} in this tab
          </span>
        </div>
      ) : null}

      <main className="gallery-content">
        {loading ? (
          <div className="gallery-loading"><Loader2 size={22} className="spin" /> Loading gallery…</div>
        ) : error ? (
          <div className="empty-card gallery-empty"><p>{error}</p><button type="button" className="button" onClick={load}>Try again</button></div>
        ) : tab === 'captures' ? (
          captures.length ? (
            <div className="media-grid">
              {captures.map((record) => (
                <article className={`media-card ${selectedCaptures.has(record.id) ? 'is-selected' : ''}`} key={record.id}>
                  <button type="button" className="media-thumb" onClick={() => void api.library.openCapture(record.id)}>
                    <img src={record.url} alt={record.filename} loading="lazy" />
                  </button>
                  <label className="media-select" title="Select capture">
                    <input
                      type="checkbox"
                      checked={selectedCaptures.has(record.id)}
                      onChange={() => toggleCapture(record.id)}
                      aria-label={`Select ${record.filename}`}
                    />
                  </label>
                  <div className="media-meta">
                    <strong title={record.filename}>{record.filename}</strong>
                    <span>{record.width} × {record.height} · {formatBytes(record.bytes)} · {formatRelativeTime(record.createdAt)}</span>
                  </div>
                  <div className="media-actions">
                    <button type="button" className="mini-button" onClick={() => void api.library.openCapture(record.id)}>Edit</button>
                    <button type="button" className="mini-icon" title="Open folder" aria-label={`Open folder for ${record.filename}`} onClick={() => void api.app.showItemInFolder(record.path)}>
                      <FolderOpen size={14} />
                    </button>
                    <button type="button" className="mini-icon danger" title="Delete" aria-label={`Delete ${record.filename}`} onClick={() => void deleteCapture(record)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="empty-card gallery-empty">
              <span className="empty-icon"><Camera size={22} /></span>
              <div><strong>No captures yet</strong><p>Capture a region or open an image to fill the gallery.</p></div>
              <button type="button" className="button primary" onClick={() => void api.capture.startRegion()}>Capture now</button>
            </div>
          )
        ) : recordings.length ? (
          <div className="media-grid">
            {recordings.map((record) => (
              <article className={`media-card ${selectedRecordings.has(record.id) ? 'is-selected' : ''}`} key={record.id}>
                <button type="button" className="media-thumb media-video-thumb" onClick={() => void api.library.openRecording(record.id)}>
                  <video src={record.url} preload="metadata" muted playsInline />
                  <span className="media-video-play">▶</span>
                  <span className="media-video-badge">{record.format.toUpperCase()}</span>
                </button>
                <label className="media-select" title="Select recording">
                  <input
                    type="checkbox"
                    checked={selectedRecordings.has(record.id)}
                    onChange={() => toggleRecording(record.id)}
                    aria-label={`Select ${record.filename}`}
                  />
                </label>
                <div className="media-meta">
                  <strong title={record.filename}>{record.filename}</strong>
                  <span>
                    {record.width} × {record.height} · {formatRecordingDuration(record.durationMs)} · {formatBytes(record.bytes)} · {formatRelativeTime(record.createdAt)}
                  </span>
                </div>
                <div className="media-actions">
                  <button type="button" className="mini-button" onClick={() => void api.library.openRecording(record.id)}>Trim &amp; annotate</button>
                  <button type="button" className="mini-icon" title="Open folder" aria-label={`Open folder for ${record.filename}`} onClick={() => void api.app.showItemInFolder(record.path)}>
                    <FolderOpen size={14} />
                  </button>
                  <button type="button" className="mini-icon danger" title="Delete" aria-label={`Delete ${record.filename}`} onClick={() => void deleteRecording(record)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-card gallery-empty">
            <span className="empty-icon"><Film size={22} /></span>
            <div><strong>No recordings yet</strong><p>Record a region in the capture overlay; finished recordings stay in this library.</p></div>
            <button type="button" className="button primary" onClick={() => void api.capture.startRegion()}>Capture now</button>
          </div>
        )}
      </main>

      <footer className="gallery-footer">
        <span>{info?.capturesDir}</span>
        <button type="button" className="mini-button" onClick={() => void api.library.openCapturesFolder()}>
          <FolderOpen size={13} /> Captures folder
        </button>
      </footer>
    </div>
  );
}
