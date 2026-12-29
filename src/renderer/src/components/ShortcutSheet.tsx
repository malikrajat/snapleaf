import { useEffect, useState, type ReactNode } from 'react';
import { Highlighter, Keyboard, MousePointer2, PenLine, X } from 'lucide-react';
import type { HotkeyBinding } from '@shared/settings';
import { formatLaserHotkey } from '@shared/laser';
import { api } from '../lib/api';
import { useSettings } from '../lib/hooks';
import { formatAccelerator } from '../lib/hotkey';
import { useModalFocus } from '../lib/use-modal-focus';

/** Opens the sheet from a button as well as from the `?` key. */
export function requestShortcutSheet(): void {
  window.dispatchEvent(new Event('snapleaf:shortcuts'));
}

interface Shortcut {
  keys: string;
  label: string;
}

interface ShortcutSection {
  title: string;
  hint: string;
  icon: ReactNode;
  rows: Shortcut[];
}

/**
 * The keyboard cheat sheet, opened with `?` anywhere outside a text field.
 *
 * Settings can change the global bindings, so the rows read them from the
 * current settings rather than printing the defaults. The editor and selector
 * shortcuts are fixed today and come from the same `TOOLS`/`INLINE_TOOLS`
 * tables the pages use.
 */
export function ShortcutSheet() {
  const { settings } = useSettings();
  const [open, setOpen] = useState(false);
  const dialogRef = useModalFocus<HTMLElement>(open, () => setOpen(false));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
      );

      if (open) {
        if (event.key === 'Escape' || event.key === '?') {
          event.preventDefault();
          setOpen(false);
        }
        // The sheet is modal: a tool letter must not reach the editor behind it.
        event.stopPropagation();
        return;
      }

      if (typing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === '?' || (event.key === '/' && event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(true);
      }
    };

    const onRequest = () => setOpen(true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('snapleaf:shortcuts', onRequest);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('snapleaf:shortcuts', onRequest);
    };
  }, [open]);

  if (!open) return null;

  const binding = (value: HotkeyBinding | undefined, fallback: string): string =>
    !value ? fallback : value.enabled ? formatAccelerator(value.accelerator) : 'Off';

  const sections: ShortcutSection[] = [
    {
      title: 'Global',
      hint: 'These work while another app is focused.',
      icon: <Keyboard size={15} />,
      rows: [
        { keys: binding(settings?.hotkeys.capture, 'PrtSc'), label: 'Capture a region' },
        {
          keys: binding(settings?.hotkeys.fullscreenSave, 'Alt + Shift + PrtSc'),
          label: 'Full screen and save'
        },
        {
          keys: binding(settings?.hotkeys.quickCopy, 'Alt + Shift + C'),
          label: 'Full screen and copy'
        },
        {
          keys: binding(settings?.hotkeys.annotate, 'Alt + Shift + A'),
          label: 'Open or close live annotation'
        },
        {
          keys:
            settings && !settings.laser.enabled
              ? 'Off'
              : formatLaserHotkey(settings?.laser.hotkey ?? ['ControlLeft']),
          label: 'Hold to draw a laser line'
        },
        { keys: '?', label: 'Open this shortcut sheet' },
        { keys: 'Esc', label: 'Close a dialog or overlay' }
      ]
    },
    {
      title: 'Selecting and marking up',
      hint: 'The overlay stays open while you annotate.',
      icon: <MousePointer2 size={15} />,
      rows: [
        { keys: 'R / O / L', label: 'Rectangle, ellipse, or freehand lasso before dragging' },
        { keys: 'H', label: 'Move the selection' },
        { keys: 'P / L / A', label: 'Pen, line, arrow' },
        { keys: 'R / O / M', label: 'Box, circle, marker' },
        { keys: 'T / S / B / E', label: 'Text, numbered step, pixelate, eraser' },
        { keys: 'F', label: 'Select the whole display' },
        { keys: 'Enter', label: 'Edit the selection' },
        { keys: 'Ctrl + C / S / P', label: 'Copy, save, print' },
        { keys: 'Ctrl + Z / Ctrl + Shift + Z', label: 'Undo, redo' },
        { keys: '[ / ]', label: 'Thinner or thicker stroke' },
        { keys: 'Esc', label: 'Cancel the current step' }
      ]
    },
    {
      title: 'Live annotation',
      hint: 'The screen stays live behind the transparent toolbar.',
      icon: <Highlighter size={15} />,
      rows: [
        { keys: 'Custom', label: 'Every tool key is set in Settings → Live annotation' },
        {
          keys: settings?.annotate.holdKeys
            ? [
                formatLaserHotkey([settings.annotate.holdKeys.pointer]),
                formatLaserHotkey([settings.annotate.holdKeys.laser]),
                formatLaserHotkey([settings.annotate.holdKeys.eraser])
              ].join(' / ')
            : 'Space / ` / Z',
          label: 'Hold for pointer, laser or eraser'
        },
        { keys: 'F6, then arrows / Enter', label: 'Focus and operate the toolbar or a popover' },
        { keys: 'Tab', label: 'Collapse or expand the toolbar' },
        { keys: 'Ctrl + L', label: 'Lock or unlock drawings (click-through)' },
        { keys: 'Ctrl + Shift + P', label: 'Pause without clearing' },
        { keys: 'Ctrl + H', label: 'Toggle the undo history panel' },
        { keys: 'Ctrl + Shift + F', label: 'Toggle spotlight around the active window' },
        { keys: 'Ctrl + Shift + T', label: 'Open or close the presenter timer' },
        { keys: 'Ctrl + Shift + A', label: 'Save a selected area' },
        { keys: '[ / ]', label: 'Thinner or thicker stroke' },
        { keys: 'Ctrl + Z / Ctrl + Shift + Z', label: 'Undo, redo' },
        { keys: 'Ctrl + S', label: 'Save a snapshot' },
        { keys: 'Ctrl + E', label: 'Send a snapshot to the full editor' },
        { keys: 'Ctrl + P', label: 'Print a snapshot' },
        { keys: 'Ctrl + Shift + C', label: 'Copy a snapshot to the clipboard' },
        { keys: 'Delete', label: 'Delete the selected drawing, or clear all when nothing is selected' },
        { keys: 'Esc', label: 'Deselect, cancel, or close the layer' }
      ]
    },
    {
      title: 'Full editor',
      hint: 'Crop, zoom, and a larger canvas.',
      icon: <PenLine size={15} />,
      rows: [
        { keys: 'P L A R O M T S B E C', label: 'Pen, line, arrow, box, circle, marker, text, step, pixelate, eraser, crop' },
        { keys: 'Ctrl + C / S / P', label: 'Copy, save, print' },
        { keys: 'Ctrl + Z / Ctrl + Shift + Z', label: 'Undo, redo' },
        { keys: 'Ctrl + Y', label: 'Redo' },
        { keys: '[ / ]', label: 'Thinner or thicker stroke' },
        { keys: '0', label: 'Fit the screenshot to the window' },
        { keys: 'Esc', label: 'Close the editor' }
      ]
    }
  ];

  return (
    <div className="shortcut-backdrop" role="presentation" onClick={() => setOpen(false)}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="shortcut-head">
          <div>
            <span className="eyebrow">
              <Keyboard size={13} /> Keyboard
            </span>
            <h2 id="shortcut-title">Shortcuts</h2>
            <p>Press <kbd>?</kbd> anywhere outside a text field to open this sheet.</p>
          </div>
          <button
            type="button"
            className="shortcut-close"
            aria-label="Close the shortcut sheet"
            onClick={() => setOpen(false)}
          >
            <X size={16} />
          </button>
        </header>

        <div className="shortcut-body">
          {sections.map((section) => (
            <section className="shortcut-section" key={section.title}>
              <div className="shortcut-section-head">
                <span className="shortcut-section-icon">{section.icon}</span>
                <div>
                  <h3>{section.title}</h3>
                  <p>{section.hint}</p>
                </div>
              </div>
              <div className="shortcut-rows">
                {section.rows.map((row) => (
                  <div className="shortcut-row" key={`${section.title}-${row.label}`}>
                    <span>{row.label}</span>
                    <kbd>{row.keys}</kbd>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>

        <footer className="shortcut-foot">
          <span>Change the global bindings in Settings → Shortcuts.</span>
          <button
            type="button"
            className="button ghost"
            onClick={() => {
              setOpen(false);
              api.app.openSettings();
            }}
          >
            <Keyboard size={14} /> Open Settings
          </button>
        </footer>
      </section>
    </div>
  );
}
