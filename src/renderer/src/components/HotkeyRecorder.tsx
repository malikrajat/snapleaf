import { useEffect, useRef, useState } from 'react';
import { Keyboard, X } from 'lucide-react';
import { api } from '../lib/api';
import { eventToAccelerator, formatAccelerator, isModifierOnly } from '../lib/hotkey';

export function HotkeyRecorder({
  value,
  onChange,
  disabled = false
}: {
  value: string;
  onChange: (accelerator: string) => void;
  disabled?: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState('');
  const suspended = useRef(false);
  const alive = useRef(true);
  const heldModifiers = useRef(new Set<string>());
  const finished = useRef(false);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (suspended.current) {
        suspended.current = false;
        void api.hotkeys.resume().catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (!recording) return;
    return () => {
      if (suspended.current) {
        suspended.current = false;
        void api.hotkeys.resume().catch(() => undefined);
      }
    };
  }, [recording]);

  useEffect(() => {
    if (!recording) return;

    const updatePreview = () => {
      const modifiers: string[] = [];
      if (heldModifiers.current.has('Control')) modifiers.push('Ctrl');
      if (heldModifiers.current.has('Alt')) modifiers.push('Alt');
      if (heldModifiers.current.has('Shift')) modifiers.push('Shift');
      if (heldModifiers.current.has('Meta')) modifiers.push('Win');
      setPreview(modifiers.length ? `${modifiers.join(' + ')} + …` : 'Press a shortcut…');
    };

    const finish = (accelerator: string) => {
      if (finished.current) return;
      finished.current = true;
      onChangeRef.current(accelerator);
      setRecording(false);
    };

    const cancel = () => {
      if (finished.current) return;
      finished.current = true;
      setRecording(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        cancel();
        return;
      }
      if (isModifierOnly(event)) {
        heldModifiers.current.add(event.key);
        updatePreview();
        return;
      }
      const accelerator = eventToAccelerator(event, heldModifiers.current);
      if (accelerator) finish(accelerator);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (isModifierOnly(event)) {
        heldModifiers.current.delete(event.key);
        updatePreview();
        return;
      }
      if (finished.current) return;
      // PrintScreen and a few other system keys only emit keyup on Windows, so
      // keydown alone would leave the recorder listening forever.
      const accelerator = eventToAccelerator(event, heldModifiers.current);
      if (!accelerator) return;
      event.preventDefault();
      event.stopPropagation();
      finish(accelerator);
    };

    // If the window loses focus while listening, no more key events can arrive.
    // Stop instead of leaving the recorder stuck and global shortcuts suspended.
    const onBlur = () => cancel();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [recording]);

  const startRecording = async () => {
    if (recording) {
      setRecording(false);
      return;
    }
    setPreview('');
    heldModifiers.current.clear();
    finished.current = false;
    try {
      // Free the current global shortcuts while listening so pressing (for
      // example) the existing PrintScreen shortcut reaches this window instead
      // of starting a capture.
      await api.hotkeys.suspend();
      suspended.current = true;
    } catch {
      // Still allow recording even if the suspend channel is unavailable.
    }
    if (alive.current) setRecording(true);
    else if (suspended.current) {
      suspended.current = false;
      void api.hotkeys.resume().catch(() => undefined);
    }
  };

  return (
    <div className={`hotkey-recorder ${recording ? 'is-recording' : ''}`}>
      <Keyboard size={15} />
      <kbd>{recording ? preview || 'Press a shortcut…' : formatAccelerator(value)}</kbd>
      <button
        type="button"
        className="mini-button"
        onClick={() => void startRecording()}
        title={recording ? 'Cancel shortcut recording' : 'Record a new shortcut'}
        disabled={disabled}
      >
        {recording ? 'Listening' : 'Change'}
      </button>
      {value ? (
        <button
          type="button"
          className="mini-icon"
          title="Clear shortcut"
          onClick={() => onChange('')}
          disabled={disabled}
        >
          <X size={13} />
        </button>
      ) : null}
    </div>
  );
}
