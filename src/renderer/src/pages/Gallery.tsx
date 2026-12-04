import { useEffect, useMemo, useState } from 'react';
import { Camera, FolderOpen, Images, Loader2, RefreshCw, Search, Settings, Trash2 } from 'lucide-react';
import type { CaptureRecord, GalleryData } from '@shared/types';
import { formatBytes, formatRelativeTime } from '@shared/format';
import { api, errorMessage } from '../lib/api';
import { useAppInfo } from '../lib/hooks';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';

export function GalleryPage() {
  const info = useAppInfo();
  const [data, setData] = useState<GalleryData | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    api.library
      .list()
      .then((value) => {
        setData(value);
        setError(null);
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

  const deleteCapture = async (record: CaptureRecord) => {
    if (!window.confirm(`Delete ${record.filename}?`)) return;
    try {
      await api.library.deleteCapture(record.id);
      load();
      toast('Screenshot deleted', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  return (
    <div className="gallery-shell">
      <header className="page-header">
        <div className="page-heading">
          <Logo size={26} />
          <div>
            <h1>Gallery</h1>
            <p>{data ? `${data.captures.length} capture${data.captures.length === 1 ? '' : 's'}` : 'Loading your screenshots…'}</p>
          </div>
        </div>
        <div className="page-header-right">
          <button type="button" className="button ghost" onClick={() => void api.capture.startRegion()}>
            <Camera size={16} /> Capture
          </button>
          <button type="button" className="icon-button" title="Open captures folder" onClick={() => void api.library.openCapturesFolder()}>
            <FolderOpen size={17} />
          </button>
          <button type="button" className="icon-button" title="Settings" onClick={() => api.app.openSettings()}>
            <Settings size={17} />
          </button>
          <button type="button" className="icon-button" title="Close gallery" onClick={() => api.app.close()}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      <div className="gallery-toolbar">
        <div className="tabs">
          <button type="button" className="active">
            <Images size={15} /> Captures <span>{data?.captures.length ?? 0}</span>
          </button>
        </div>
        <div className="gallery-tools">
          <label className="search-field">
            <Search size={15} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search…" />
          </label>
          <button type="button" className="icon-button" title="Refresh" onClick={load}>
            <RefreshCw size={16} />
          </button>
        </div>
      </div>

      <main className="gallery-content">
        {loading ? (
          <div className="gallery-loading"><Loader2 size={22} className="spin" /> Loading gallery…</div>
        ) : error ? (
          <div className="empty-card gallery-empty"><p>{error}</p><button type="button" className="button" onClick={load}>Try again</button></div>
        ) : captures.length ? (
          <div className="media-grid">
            {captures.map((record) => (
              <article className="media-card" key={record.id}>
                <button type="button" className="media-thumb" onClick={() => void api.library.openCapture(record.id)}>
                  <img src={record.url} alt={record.filename} loading="lazy" />
                </button>
                <div className="media-meta">
                  <strong title={record.filename}>{record.filename}</strong>
                  <span>{record.width} × {record.height} · {formatBytes(record.bytes)} · {formatRelativeTime(record.createdAt)}</span>
                </div>
                <div className="media-actions">
                  <button type="button" className="mini-button" onClick={() => void api.library.openCapture(record.id)}>Edit</button>
                  <button type="button" className="mini-icon" title="Open folder" onClick={() => void api.app.showItemInFolder(record.path)}>
                    <FolderOpen size={14} />
                  </button>
                  <button type="button" className="mini-icon danger" title="Delete" onClick={() => void deleteCapture(record)}>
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
