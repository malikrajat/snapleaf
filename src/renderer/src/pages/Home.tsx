import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  FolderOpen,
  Heart,
  Highlighter,
  Images,
  ImagePlus,
  Keyboard,
  RotateCcw,
  Save,
  Monitor,
  Settings,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import type { GalleryData, WindowCaptureInfo } from '@shared/types';
import { formatBytes, formatRelativeTime } from '@shared/format';
import { SPONSOR_URL } from '@shared/links';
import { translate } from '@shared/i18n';
import { APP_VERSION } from '@shared/version';
import { api } from '../lib/api';
import { useHotkeyStatus, useSettings } from '../lib/hooks';
import { formatAccelerator } from '../lib/hotkey';
import { useModalFocus } from '../lib/use-modal-focus';
import { requestShortcutSheet } from '../components/ShortcutSheet';
import { Wordmark } from '../components/Logo';
import { Spinner } from '../components/Spinner';

export function HomePage() {
  const { settings } = useSettings();
  const statuses = useHotkeyStatus();
  const [library, setLibrary] = useState<GalleryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [delay, setDelay] = useState(0);
  const [windowPickerOpen, setWindowPickerOpen] = useState(false);
  const [windows, setWindows] = useState<WindowCaptureInfo[]>([]);
  const [windowsLoading, setWindowsLoading] = useState(false);
  const windowPickerRef = useModalFocus<HTMLDivElement>(windowPickerOpen, () =>
    setWindowPickerOpen(false)
  );
  const language = settings?.general.language ?? 'en';
  const t = (key: string, fallback: string) => translate(language, key, fallback);

  const load = () => {
    api.library
      .list()
      .then(setLibrary)
      .catch(() => undefined)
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

  const captureStatus = statuses.find((status) => status.id === 'capture');
  const hotkey = settings ? formatAccelerator(settings.hotkeys.capture.accelerator) : 'PrtSc';
  const annotateHotkey = settings ? formatAccelerator(settings.hotkeys.annotate.accelerator) : 'Alt + Shift + A';
  const hotkeyEnabled = settings?.hotkeys.capture.enabled;
  const hotkeyBroken = Boolean(settings?.hotkeys.capture.enabled && captureStatus && !captureStatus.registered);
  const recent = library?.captures.slice(0, 6) ?? [];

  const startRegion = async () => {
    setStarting(true);
    try {
      await api.capture.startRegion(delay);
    } finally {
      setStarting(false);
    }
  };

  const repeatLastRegion = async () => {
    try {
      await api.capture.repeatLastRegion();
    } catch {
      // Main shows an explanatory dialog when the previous display is gone.
    }
  };

  const pasteImage = async () => {
    try {
      await api.library.importClipboard();
    } catch {
      // An empty clipboard simply does nothing.
    }
  };

  const openWindowPicker = async () => {
    setWindowPickerOpen(true);
    setWindowsLoading(true);
    try {
      const list = await api.capture.listWindows();
      setWindows(list);
    } catch {
      setWindows([]);
    } finally {
      setWindowsLoading(false);
    }
  };

  const captureWindow = async (windowId: string) => {
    setWindowPickerOpen(false);
    try {
      await api.capture.captureWindow(windowId, 'edit');
    } catch {
      // Main reports a missing window with a dialog.
    }
  };

  const startAnnotate = async () => {
    try {
      await api.annotate.toggle();
    } catch {
      // Settings carries the detailed shortcut and feature state.
    }
  };

  return (
    <div className="home-shell">
      <header className="home-topbar">
        <Wordmark />
        <div className="home-top-actions">
          <button
            type="button"
            className="button ghost"
            title="Keyboard shortcuts (?)"
            onClick={requestShortcutSheet}
          >
            <Keyboard size={16} /> {t('home.shortcuts', 'Shortcuts')}
          </button>
          <button type="button" className="button ghost" onClick={() => api.app.openGallery()}>
            <Images size={16} /> {t('home.gallery', 'Gallery')}
          </button>
          <button type="button" className="button ghost" onClick={() => api.app.openSettings()}>
            <Settings size={16} /> {t('home.settings', 'Settings')}
          </button>
        </div>
      </header>

      <main className="home-main">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><Sparkles size={14} /> {t('home.eyebrow', 'Screenshots and recordings that stay out of your way')}</div>
            <h1>{t('home.headline', 'Capture it. Mark it. Keep it.')}</h1>
            <p>
              Select any part of your screen, add clear annotations in seconds, then copy, save, or
              record it with voice and live drawing. Everything stays on this computer — no account,
              no upload.
            </p>
            <div className="hero-actions">
              <button type="button" className="button primary large" onClick={() => void startRegion()} disabled={starting}>
                {starting ? <Spinner label="" /> : <Camera size={19} />}
                {t('home.captureRegion', 'Capture a region')}
                <kbd>{hotkey}</kbd>
              </button>
              <label className="delay-picker" title="Wait before taking the screenshot">
                <Clock size={15} />
                <select
                  aria-label="Capture delay"
                  value={delay}
                  onChange={(event) => setDelay(Number(event.target.value))}
                >
                  <option value={0}>{t('home.noDelay', 'No delay')}</option>
                  <option value={3}>3 s</option>
                  <option value={5}>5 s</option>
                  <option value={10}>10 s</option>
                </select>
              </label>
              <button type="button" className="button large" onClick={() => void api.capture.startFullscreen('edit')}>
                <Monitor size={18} />
                {t('home.fullScreen', 'Full screen')}
              </button>
              <button
                type="button"
                className="button large"
                onClick={() => void startAnnotate()}
                disabled={settings?.annotate.enabled === false}
              >
                <Highlighter size={18} />
                {t('home.annotateLive', 'Annotate live')}
                <kbd>{annotateHotkey}</kbd>
              </button>
            </div>
            {hotkeyBroken ? (
              <button type="button" className="inline-warning" onClick={() => api.app.openSettings()}>
                <Keyboard size={15} />
                {captureStatus?.error || 'Your capture shortcut is not registered.'} Fix it
                <ArrowRight size={14} />
              </button>
            ) : null}
            {hotkeyEnabled === false ? (
              <button type="button" className="inline-note" onClick={() => api.app.openSettings()}>
                <Keyboard size={15} />
                Capture shortcut is off. Set one in Settings.
                <ArrowRight size={14} />
              </button>
            ) : null}
            <div className="trust-row">
              <span><ShieldCheck size={15} /> Private by default</span>
              <span><CheckCircle2 size={15} /> No account needed</span>
              <span><FolderOpen size={15} /> Your files, your folder</span>
            </div>
          </div>

          <div className="hero-visual" aria-hidden="true">
            <div className="mock-window">
              <div className="mock-titlebar">
                <i /><i /><i />
                <span>Project overview</span>
              </div>
              <div className="mock-body">
                <div className="mock-sidebar">
                  <span className="mock-pill active" />
                  <span className="mock-pill" />
                  <span className="mock-pill short" />
                  <span className="mock-pill" />
                </div>
                <div className="mock-content">
                  <div className="mock-heading" />
                  <div className="mock-chart">
                    <span style={{ height: '35%' }} />
                    <span style={{ height: '58%' }} />
                    <span style={{ height: '44%' }} />
                    <span style={{ height: '76%' }} />
                    <span style={{ height: '62%' }} />
                    <span style={{ height: '88%' }} />
                  </div>
                  <div className="mock-row"><i /><b /></div>
                  <div className="mock-row"><i /><b /></div>
                </div>
              </div>
              <div className="mock-selection">
                <span className="mock-size">684 × 392</span>
              </div>
              <div className="mock-arrow" />
              <div className="mock-note">Explain it clearly</div>
              <div className="mock-toolbar">
                <span><Camera size={15} /></span>
                <span className="active"><Sparkles size={14} /></span>
                <span><Save size={14} /></span>
              </div>
            </div>
            <div className="hero-glow" />
          </div>
        </section>

        <section className="quick-grid">
          <button type="button" className="quick-card" onClick={() => void startRegion()}>
            <span className="quick-icon"><Camera size={20} /></span>
            <strong>Capture region</strong>
            <span>Drag any area of your screen{delay ? ` after ${delay} seconds` : ''}</span>
            <kbd>{hotkey}</kbd>
          </button>
          <button type="button" className="quick-card" onClick={() => void api.capture.startFullscreen('edit')}>
            <span className="quick-icon"><Monitor size={20} /></span>
            <strong>{t('home.fullScreen', 'Full screen')}</strong>
            <span>Grab the display under your cursor</span>
          </button>
          <button type="button" className="quick-card" onClick={() => void openWindowPicker()}>
            <span className="quick-icon"><Monitor size={20} /></span>
            <strong>Capture window</strong>
            <span>Pick any open window</span>
          </button>
          <button type="button" className="quick-card" onClick={() => void api.library.importImage()}>
            <span className="quick-icon"><ImagePlus size={20} /></span>
            <strong>{t('home.openImage', 'Open an image')}</strong>
            <span>Annotate an existing screenshot</span>
          </button>
          <button type="button" className="quick-card" onClick={() => void pasteImage()}>
            <span className="quick-icon"><ClipboardPaste size={20} /></span>
            <strong>{t('home.pasteImage', 'Paste image')}</strong>
            <span>Open an image from your clipboard</span>
          </button>
          <button
            type="button"
            className="quick-card"
            onClick={() => void repeatLastRegion()}
            disabled={!settings?.capture.lastRegion}
            title={settings?.capture.lastRegion ? 'Repeat the last region immediately' : 'Capture a region first'}
          >
            <span className="quick-icon"><RotateCcw size={20} /></span>
            <strong>{t('home.repeatRegion', 'Repeat last region')}</strong>
            <span>
              {settings?.capture.lastRegion
                ? 'Recapture the previous area'
                : 'No previous region yet'}
            </span>
          </button>
          <button type="button" className="quick-card" onClick={() => api.app.openGallery()}>
            <span className="quick-icon"><Images size={20} /></span>
            <strong>{t('home.gallery', 'Gallery')}</strong>
            <span>Recent captures</span>
          </button>
        </section>

        {windowPickerOpen ? (
          <div
            className="window-picker-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Choose a window to capture"
            onClick={(event) => {
              if (event.target === event.currentTarget) setWindowPickerOpen(false);
            }}
          >
            <div
              className="window-picker-card"
              ref={windowPickerRef}
              tabIndex={-1}
              role="document"
            >
              <div className="window-picker-head">
                <div>
                  <strong>Capture a window</strong>
                  <span>Choose an open window to capture directly into the editor.</span>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  title="Close"
                  aria-label="Close window picker"
                  onClick={() => setWindowPickerOpen(false)}
                >
                  ×
                </button>
              </div>
              {windowsLoading ? (
                <div className="window-picker-empty"><Spinner label="Listing windows…" /></div>
              ) : windows.length ? (
                <div className="window-picker-grid">
                  {windows.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="window-picker-item"
                      onClick={() => void captureWindow(item.id)}
                    >
                      {item.thumbnail ? <img src={item.thumbnail} alt="" /> : <div className="window-picker-noimg" />}
                      <span title={item.title}>{item.title}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="window-picker-empty">
                  No capturable windows were found. Some protected or minimized windows cannot be captured.
                </div>
              )}
            </div>
          </div>
        ) : null}

        <section className="recent-section">
          <div className="section-heading">
            <div>
              <h2>{t('home.recentCaptures', 'Recent captures')}</h2>
              <p>Editor screenshots and imported images stay on this computer.</p>
            </div>
            {recent.length ? (
              <button type="button" className="button ghost" onClick={() => api.app.openGallery()}>
                View all <ArrowRight size={15} />
              </button>
            ) : null}
          </div>
          {loading ? (
            <div className="recent-grid">
              <div className="skeleton recent-skeleton" />
              <div className="skeleton recent-skeleton" />
              <div className="skeleton recent-skeleton" />
            </div>
          ) : recent.length ? (
            <div className="recent-grid">
              {recent.map((record) => (
                <button
                  key={record.id}
                  type="button"
                  className="recent-card"
                  onClick={() => void api.library.openCapture(record.id)}
                >
                  <img src={record.url} alt="" loading="lazy" />
                  <span className="recent-meta">
                    <strong>{record.filename}</strong>
                    <span>{record.width} × {record.height} · {formatBytes(record.bytes)} · {formatRelativeTime(record.createdAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-card">
              <span className="empty-icon"><Camera size={22} /></span>
              <div>
                <strong>Your captures will show up here</strong>
                <p>Press {hotkey} or use “Capture a region” to make your first screenshot.</p>
              </div>
            </div>
          )}
        </section>

        <section className="how-section">
          <h2>Three steps, no friction</h2>
          <div className="how-grid">
            <div><span>1</span><strong>Capture</strong><p>Press {hotkey}, drag a box, and the overlay gets out of the way.</p></div>
            <div><span>2</span><strong>Mark up</strong><p>Pen, arrows, boxes, text, highlights, and pixelate — with undo and redo.</p></div>
            <div><span>3</span><strong>Keep</strong><p>Copy, save, or print the result. Everything is kept in the local gallery.</p></div>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <span>
          Snapleaf v{APP_VERSION} · Built by{' '}
          <button type="button" className="footer-link" onClick={() => void api.app.openExternal('https://rajatmalik.dev/')}>
            Rajat Malik
          </button>{' '}
          ·{' '}
          <button type="button" className="footer-link" onClick={() => void api.app.openExternal('https://rajatmalik.dev/#contact')}>
            Hire me
          </button>
        </span>
        <button
          type="button"
          className="sponsor-button compact"
          title="Sponsor Snapleaf on GitHub"
          onClick={() => void api.app.openExternal(SPONSOR_URL)}
        >
          <Heart size={13} fill="currentColor" /> Sponsor
        </button>
      </footer>
    </div>
  );
}
