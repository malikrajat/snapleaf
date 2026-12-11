import { useEffect, useState } from 'react';
import { Pause, Play, X } from 'lucide-react';
import { api } from '../lib/api';
import { useSettings } from '../lib/hooks';
import { formatAccelerator } from '../lib/hotkey';

/**
 * A small always-on-top card shown while live annotation is paused. Pausing
 * hides every drawing layer, so without this card the session would look like
 * it vanished even though the drawings are still in memory.
 */
export function AnnotatePausedPage() {
  const { settings } = useSettings();
  const [leaving, setLeaving] = useState(false);
  const shortcut = settings
    ? formatAccelerator(settings.hotkeys.annotate.accelerator)
    : 'Alt + Shift + A';

  const resume = () => {
    if (leaving) return;
    setLeaving(true);
    void api.annotate
      .resume()
      .then((resumed) => {
        if (!resumed) setLeaving(false);
      })
      .catch(() => setLeaving(false));
  };

  const end = () => {
    if (leaving) return;
    setLeaving(true);
    void api.annotate
      .stop()
      .then((closed) => {
        if (!closed) setLeaving(false);
      })
      .catch(() => setLeaving(false));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        resume();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        end();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="annotate-paused-card" role="dialog" aria-label="Live annotation paused">
      <span className="annotate-paused-icon" aria-hidden="true">
        <Pause size={18} />
      </span>
      <div className="annotate-paused-copy">
        <strong>Live annotation paused</strong>
        <span>
          Your drawings are hidden, not deleted. Resume with the button or{' '}
          <kbd>{shortcut}</kbd>.
        </span>
      </div>
      <div className="annotate-paused-actions">
        <button
          type="button"
          className="annotate-paused-button primary"
          onClick={resume}
          disabled={leaving}
        >
          <Play size={13} />
          Resume
        </button>
        <button
          type="button"
          className="annotate-paused-button"
          onClick={end}
          disabled={leaving}
          title="End live annotation"
        >
          <X size={13} />
          End
        </button>
      </div>
    </div>
  );
}
