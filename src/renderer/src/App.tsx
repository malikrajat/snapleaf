import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Toaster } from './components/Toaster';
import { UpdatePrompt } from './components/UpdatePrompt';
import { WhatsNewDialog } from './components/WhatsNewDialog';
import { ShortcutSheet } from './components/ShortcutSheet';
import { HomePage } from './pages/Home';
import { OverlayPage } from './pages/Overlay';
import { EditorPage } from './pages/Editor';
import { SettingsPage } from './pages/Settings';
import { GalleryPage } from './pages/Gallery';
import { LaserPage } from './pages/Laser';
import { AnnotatePausedPage } from './pages/AnnotatePaused';
import { AnnotateDragPage } from './pages/AnnotateDrag';
import { PrintPage } from './pages/Print';
import { api } from './lib/api';

// The live-annotation surface is code-split. Launching Snapleaf, taking a
// screenshot or opening Settings never downloads this chunk.
const LiveAnnotatePage = lazy(() =>
  import('./pages/LiveAnnotate').then((module) => ({ default: module.LiveAnnotatePage }))
);

interface Route {
  path: string;
  params: URLSearchParams;
}

function readRoute(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/home';
  const [path, query = ''] = raw.split('?');
  return { path: path || '/home', params: new URLSearchParams(query) };
}

const titles: Record<string, string> = {
  '/home': 'Snapleaf',
  '/overlay': 'Select area — Snapleaf',
  '/editor': 'Edit screenshot — Snapleaf',
  '/settings': 'Settings — Snapleaf',
  '/gallery': 'Gallery — Snapleaf',
  '/laser': 'Laser — Snapleaf',
  '/annotate': 'Live annotation — Snapleaf',
  '/annotate-paused': 'Live annotation paused — Snapleaf',
  '/annotate-drag': 'Move annotation — Snapleaf',
  '/print': 'Print screenshot — Snapleaf'
};

export default function App() {
  const [route, setRoute] = useState<Route>(readRoute);

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = titles[route.path] ?? 'Snapleaf';
    document.body.dataset.route = route.path.slice(1);
  }, [route.path]);

  // A renderer error is only useful to a support conversation if it reaches the
  // same local log the diagnostics report reads. These two listeners cover the
  // errors React's boundary cannot see.
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      api.app.log('error', `window error: ${event.message}`, {
        source: event.filename,
        line: event.lineno,
        column: event.colno,
        stack: event.error instanceof Error ? event.error.stack : undefined
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      api.app.log('error', `unhandled rejection: ${String(reason)}`, {
        stack: reason instanceof Error ? reason.stack : undefined
      });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  let page: ReactNode;
  switch (route.path) {
    case '/overlay':
      page = <OverlayPage />;
      break;
    case '/editor':
      page = <EditorPage captureId={route.params.get('captureId') ?? ''} />;
      break;
    case '/settings':
      page = <SettingsPage />;
      break;
    case '/gallery':
      page = <GalleryPage />;
      break;
    case '/laser':
      page = <LaserPage />;
      break;
    case '/annotate':
      page = (
        <Suspense fallback={null}>
          <LiveAnnotatePage />
        </Suspense>
      );
      break;
    case '/annotate-paused':
      page = <AnnotatePausedPage />;
      break;
    case '/annotate-drag':
      page = <AnnotateDragPage />;
      break;
    case '/print':
      page = <PrintPage />;
      break;
    case '/home':
    default:
      page = <HomePage />;
      break;
  }

  const captureSurface =
    route.path === '/overlay' ||
    route.path === '/laser' ||
    route.path === '/annotate' ||
    route.path === '/annotate-paused' ||
    route.path === '/annotate-drag' ||
    route.path === '/print';
  const promptSurface =
    route.path === '/home' || route.path === '/gallery' || route.path === '/settings';

  return (
    <ErrorBoundary>
      <Toaster />
      {page}
      {promptSurface ? <UpdatePrompt /> : null}
      {!captureSurface ? <WhatsNewDialog /> : null}
      {!captureSurface ? <ShortcutSheet /> : null}
    </ErrorBoundary>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    api.app.log('error', `react boundary: ${error.message}`, {
      stack: error.stack,
      componentStack: info.componentStack
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="fatal">
          <div className="fatal-card">
            <h1>Something went wrong</h1>
            <p>{this.state.error.message}</p>
            <button type="button" className="button primary" onClick={() => window.location.reload()}>
              Reload Snapleaf
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
