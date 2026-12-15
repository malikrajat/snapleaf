import { useEffect } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileArchive,
  Sparkles,
  X
} from 'lucide-react';
import type { UpdateProgress } from '@shared/types';
import { formatBytes, formatReleaseDate } from '@shared/release';
import { api } from '../lib/api';
import { useUpdates } from '../lib/hooks';
import { ReleaseNotes } from './ReleaseNotes';

/**
 * The update card.
 *
 * It is deliberately a card rather than a modal: it appears on Home, Gallery
 * and Settings, it never blocks a capture, and it can be waved away with
 * "Remind me later". Store MSIX builds do not show this card because Microsoft
 * Store handles updates. In standalone builds a Windows update package
 * downloads with a real progress bar and starts the update; a portable-only
 * release gets a Download button instead, because running a `.zip` is not an
 * update.
 */
export function UpdatePrompt() {
  const { result, progress, install, download, cancel, dismiss } = useUpdates(true);
  const update = result?.status === 'available' ? result.update : undefined;

  useEffect(() => {
    if (!update) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void dismiss('later');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [update, dismiss]);

  if (!update) return null;

  const installAsset = result?.installAsset ?? null;
  const downloadAsset = result?.downloadAsset ?? null;
  const busy =
    progress.state === 'downloading' ||
    progress.state === 'verifying' ||
    progress.state === 'installing';
  const done = progress.state === 'started' || progress.state === 'downloaded';
  const notes = update.notes.trim();

  return (
    <aside className="update-card" role="status" aria-live="polite" aria-labelledby="update-title">
      <div className="update-card-head">
        <span className="update-card-icon" aria-hidden="true">
          {done ? <CheckCircle2 size={20} /> : <Download size={20} />}
        </span>
        <div className="update-card-copy">
          <strong id="update-title">Snapleaf {update.version} is available</strong>
          <span className="update-card-version">
            You are using {update.currentVersion}
            {update.publishedAt ? ` · ${formatReleaseDate(update.publishedAt)}` : ''}
            {downloadAsset?.size ? ` · ${formatBytes(downloadAsset.size)}` : ''}
          </span>
        </div>
        <button
          type="button"
          className="update-card-close"
          aria-label="Close the update notice"
          title="Close — this notice comes back later. Use Skip to stop being asked about this version."
          onClick={() => void dismiss('later')}
        >
          <X size={15} />
        </button>
      </div>

      <p className="update-card-detail">
        {done
          ? progress.note ?? 'The update is on its way.'
          : installAsset
            ? 'Download and install it now — nothing on this machine is touched until you press Update.'
            : downloadAsset
              ? 'This release has no update package for your system. Download the portable build and unpack it.'
              : 'This release has no file for your system. The release page has every download.'}
      </p>

      {notes ? (
        <details className="update-card-notes">
          <summary>
            <Sparkles size={13} /> What&apos;s new in {update.version}
          </summary>
          <ReleaseNotes text={notes} compact />
        </details>
      ) : null}

      {progress.state !== 'idle' && progress.state !== 'error' ? (
        <UpdateMeter progress={progress} />
      ) : null}

      {progress.error ? (
        <p className="update-card-error" role="alert">
          <AlertCircle size={14} /> {progress.error}
        </p>
      ) : null}

      {progress.note && !done ? (
        <p className="update-card-note">{progress.note}</p>
      ) : null}

      <div className="update-card-actions">
        {busy ? (
          <button type="button" className="button" onClick={() => void cancel()}>
            {progress.state === 'downloading' ? 'Cancel' : 'Working…'}
          </button>
        ) : done ? (
          <>
            {progress.path ? (
              <button
                type="button"
                className="button primary"
                onClick={() => void api.app.showItemInFolder(progress.path ?? '')}
              >
                <FileArchive size={15} /> Show in folder
              </button>
            ) : null}
            <button type="button" className="button" onClick={() => void dismiss('later')}>
              Hide
            </button>
          </>
        ) : (
          <>
            {installAsset ? (
              <button type="button" className="button primary" onClick={() => void install()}>
                <Download size={15} /> Update now
              </button>
            ) : downloadAsset ? (
              <button type="button" className="button primary" onClick={() => void download()}>
                <Download size={15} /> Download
              </button>
            ) : (
              <button
                type="button"
                className="button primary"
                onClick={() => void api.app.openExternal(update.releaseUrl)}
              >
                <ExternalLink size={15} /> Release page
              </button>
            )}
            <button type="button" className="button" onClick={() => void dismiss('later')}>
              Remind me later
            </button>
            <button type="button" className="button ghost" onClick={() => void dismiss('skip')}>
              Skip this version
            </button>
          </>
        )}

        <button
          type="button"
          className="button ghost"
          onClick={() => void api.app.openExternal(update.releaseUrl)}
        >
          <ExternalLink size={14} /> Release notes
        </button>
      </div>
    </aside>
  );
}

function UpdateMeter({ progress }: { progress: UpdateProgress }) {
  const percent = progress.total > 0 ? Math.min(100, Math.max(0, progress.percent)) : 0;
  const size =
    progress.total > 0
      ? `${formatBytes(progress.received)} of ${formatBytes(progress.total)}`
      : formatBytes(progress.received);

  return (
    <div className={`update-meter is-${progress.state}`} aria-live="polite">
      <div className="update-meter-row">
        <span>
          {progress.state === 'downloading'
            ? `Downloading… ${percent}%`
            : progress.state === 'verifying'
              ? 'Checking the download…'
              : progress.state === 'installing'
                ? 'Starting the update…'
                : progress.state === 'started'
                  ? 'Update started'
                  : progress.state === 'downloaded'
                    ? 'Download complete'
                    : 'Preparing…'}
        </span>
        <span className="update-meter-bytes">{progress.state === 'downloading' ? size : ''}</span>
      </div>
      <span className="update-meter-track" aria-hidden="true">
        <span
          className="update-meter-fill"
          style={{ width: `${progress.state === 'downloading' ? percent : 100}%` }}
        />
      </span>
    </div>
  );
}
