import { useEffect } from 'react';
import { ExternalLink, Sparkles, X } from 'lucide-react';
import { formatReleaseDate } from '@shared/release';
import { APP_VERSION } from '@shared/version';
import { api } from '../lib/api';
import { useWhatsNew } from '../lib/hooks';
import { Logo } from './Logo';
import { ReleaseNotes } from './ReleaseNotes';

/**
 * The once-per-version "What's New" card.
 *
 * It is shown after the app has been updated, not on a fresh install: the
 * previous version is remembered by the update state, so a first run has
 * nothing to compare against. The notes come from the release feed when it
 * describes the running version, and from the bundled CHANGELOG.md otherwise,
 * so the card still works offline.
 */
export function WhatsNewDialog() {
  const { info, dismiss } = useWhatsNew();

  useEffect(() => {
    if (!info) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [info, dismiss]);

  if (!info) return null;

  return (
    <div
      className="whats-new-backdrop"
      onClick={() => void dismiss()}
      role="presentation"
    >
      <section
        className="whats-new-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="whats-new-head">
          <div className="whats-new-mark">
            <Logo size={38} />
            <span className="whats-new-spark" aria-hidden="true">
              <Sparkles size={13} />
            </span>
          </div>
          <div className="whats-new-heading">
            <span className="eyebrow">
              <Sparkles size={13} /> What&apos;s new
            </span>
            <h2 id="whats-new-title">Snapleaf {info.version} is here</h2>
            <p>
              {info.previousVersion
                ? `You came from ${info.previousVersion}. Here is what changed.`
                : 'Here is what changed in this release.'}
              {info.publishedAt ? ` Published ${formatReleaseDate(info.publishedAt)}.` : ''}
            </p>
          </div>
          <button
            type="button"
            className="whats-new-close"
            aria-label="Close What's New"
            onClick={() => void dismiss()}
          >
            <X size={16} />
          </button>
        </header>

        <div className="whats-new-body">
          {info.notes.trim() ? (
            <ReleaseNotes text={info.notes} />
          ) : (
            <p className="whats-new-empty">
              Snapleaf {APP_VERSION} is installed. The release notes for this version are not
              available offline; open the release page to read them.
            </p>
          )}
        </div>

        <footer className="whats-new-actions">
          <button
            type="button"
            className="button primary"
            onClick={() => void dismiss()}
          >
            Done
          </button>
          <button
            type="button"
            className="button ghost"
            onClick={() => void api.app.openExternal(info.releaseUrl)}
          >
            <ExternalLink size={14} /> Read the full release notes
          </button>
        </footer>
      </section>
    </div>
  );
}
