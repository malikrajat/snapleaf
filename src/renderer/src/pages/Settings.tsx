import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Check,
  ClipboardCopy,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe2,
  Images,
  Info,
  Keyboard,
  Laptop,
  Loader2,
  MapPin,
  Moon,
  Palette,
  Quote,
  RefreshCw,
  Save,
  Settings2,
  Shield,
  Sparkles,
  SlidersHorizontal,
  Sun,
  Trash2,
  User,
  Users
} from 'lucide-react';
import type {
  HotkeyStatus,
  ReleaseNotesInfo,
  UpdateCheckResult,
  UpdateProgress
} from '@shared/types';
import type {
  RecordingAudioSource,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingQuality
} from '@shared/recording';
import type { Settings, ToolId } from '@shared/settings';
import { FONT_STACKS, TOOL_IDS, usesBarePrintScreen } from '@shared/settings';
import { formatBytes, formatReleaseDate } from '@shared/release';
import {
  formatLaserHotkey,
  isValidLaserHotkey,
  laserKeyByCode,
  MAX_LASER_HOTKEY_KEYS,
  sortLaserHotkey
} from '@shared/laser';
import { formatFilename } from '@shared/format';
import { APP_VERSION } from '@shared/version';
import { api, errorMessage } from '../lib/api';
import { useAppInfo, useHotkeyStatus, useSettings, useUpdates } from '../lib/hooks';
import { formatAccelerator } from '../lib/hotkey';
import { toast } from '../lib/toast';
import { Logo } from '../components/Logo';
import { HotkeyRecorder } from '../components/HotkeyRecorder';
import { ReleaseNotes } from '../components/ReleaseNotes';
import { requestShortcutSheet } from '../components/ShortcutSheet';
import { Switch } from '../components/Switch';

type Section =
  | 'general'
  | 'capture'
  | 'editor'
  | 'saving'
  | 'shortcuts'
  | 'laser'
  | 'advanced'
  | 'developer'
  | 'about';

const SECTIONS: Array<{ id: Section; label: string; icon: typeof Settings2 }> = [
  { id: 'general', label: 'General', icon: Settings2 },
  { id: 'capture', label: 'Capture', icon: SlidersHorizontal },
  { id: 'editor', label: 'Editor', icon: Palette },
  { id: 'saving', label: 'Saving', icon: Save },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'laser', label: 'Laser', icon: Sparkles },
  { id: 'advanced', label: 'Advanced', icon: Shield },
  { id: 'developer', label: 'Developer', icon: User },
  { id: 'about', label: 'About', icon: Info }
];

const DEVELOPER_LINKS = [
  { label: 'Portfolio', href: 'https://rajatmalik.dev/' },
  { label: 'Contact / hire', href: 'https://rajatmalik.dev/#contact' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/errajatmalik/' },
  { label: 'GitHub', href: 'https://github.com/malikrajat' },
  { label: 'Medium', href: 'https://medium.com/@codewithrajat' },
  { label: 'Resume PDF', href: 'https://rajatmalik.dev/assets/Rajat-JS-React-Angular.pdf' }
];

const PROJECT_LINKS = [
  { label: 'Snapleaf website', href: 'https://snapleaf.rajatmalik.dev/' },
  { label: 'All releases', href: 'https://github.com/malikrajat/snapleaf/releases' },
  { label: 'Report an issue', href: 'https://github.com/malikrajat/snapleaf/issues/new' },
  { label: 'Source code', href: 'https://github.com/malikrajat/snapleaf' }
];

const DEVELOPER_SERVICES = [
  {
    title: 'Frontend architecture',
    copy: 'Platform and module boundaries that let teams ship independently.'
  },
  {
    title: 'Web performance',
    copy: 'Core Web Vitals, profiling, and rendering strategy with measurable outcomes.'
  },
  {
    title: 'Design systems',
    copy: 'Accessible component foundations and governance that stay maintainable.'
  },
  {
    title: 'Modernization',
    copy: 'Legacy Angular and React applications moved forward without stalling delivery.'
  }
];

const DEVELOPER_REFERENCES = [
  {
    name: 'Thomas Kocher',
    role: 'Product Manager',
    quote:
      'What truly sets Rajat apart is his innovative problem-solving mindset. He consistently brings fresh perspectives and stays calm and dependable even in challenging circumstances.'
  },
  {
    name: 'Suraj Vernekar',
    role: 'Product Owner',
    quote:
      'Rajat excels as lead, architect, and developer while meeting tight deadlines. His leadership significantly boosted the team’s productivity and kept everyone on track.'
  },
  {
    name: 'Pankaj Arora',
    role: 'Product Manager',
    quote:
      'Rajat was one of my star performers. His agility and speed helped us deliver significant work ahead of time, leaving room to improve overall quality.'
  },
  {
    name: 'Ruchika Mahajan',
    role: 'Project Manager',
    quote:
      'Rajat was an invaluable asset and a top performer. It was an absolute pleasure managing someone with his dedication, energy, and commitment.'
  }
];

const TOOL_LABELS: Record<ToolId, string> = {
  pen: 'Pen',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Circle',
  marker: 'Marker',
  text: 'Text',
  step: 'Numbered step',
  blur: 'Pixelate',
  eraser: 'Eraser',
  crop: 'Crop'
};

const HOTKEY_ROWS: Array<{ id: keyof Settings['hotkeys']; label: string; description: string }> = [
  { id: 'capture', label: 'Capture region', description: 'Open the region selector.' },
  { id: 'fullscreenSave', label: 'Save full screen', description: 'Grab the current display and open the save dialog.' },
  { id: 'quickCopy', label: 'Copy full screen', description: 'Grab the current display and copy it to the clipboard.' }
];

export function SettingsPage() {
  const { settings, setSettings } = useSettings();
  const info = useAppInfo();
  const hotkeyStatuses = useHotkeyStatus();
  const {
    result: updateResult,
    progress: updateProgress,
    checking: checkingUpdates,
    check: checkForUpdates,
    dismiss: dismissUpdate,
    install: installUpdate,
    download: downloadUpdate,
    cancel: cancelUpdate
  } = useUpdates(false);
  const [section, setSection] = useState<Section>('general');
  const [draft, setDraft] = useState<Settings | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [currentNotes, setCurrentNotes] = useState<ReleaseNotesInfo | null>(null);
  const [recordingReport, setRecordingReport] = useState<RecordingPermissionReport | null>(null);
  const [recordingReportError, setRecordingReportError] = useState<string | null>(null);
  const [recordingReportNonce, setRecordingReportNonce] = useState(0);

  useEffect(() => {
    if (settings && !dirty) setDraft(settings);
  }, [settings, dirty]);

  useEffect(() => {
    let alive = true;
    api.updates
      .notes(APP_VERSION)
      .then((value) => {
        if (alive) setCurrentNotes(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [updateResult?.release?.version]);

  useEffect(() => {
    if (section !== 'capture') return;
    let alive = true;
    setRecordingReportError(null);
    api.recording
      .permissions()
      .then((report) => {
        if (alive) setRecordingReport(report);
      })
      .catch((reason) => {
        if (alive) setRecordingReportError(errorMessage(reason));
      });
    return () => {
      alive = false;
    };
  }, [section, recordingReportNonce]);

  useEffect(() => {
    if (!draft || !dirty) return;
    const timer = window.setTimeout(async () => {
      setSaving(true);
      try {
        const saved = await api.settings.update(draft);
        setDraft(saved);
        setSettings(saved);
        setDirty(false);
        setSaveError(null);
        setSavedAt(Date.now());
      } catch (reason) {
        setSaveError(errorMessage(reason));
      } finally {
        setSaving(false);
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [draft, dirty, setSettings]);

  const patch = <
    K extends
      | 'general'
      | 'capture'
      | 'editor'
      | 'save'
      | 'hotkeys'
      | 'proxy'
      | 'laser'
      | 'recording'
      | 'updates'
  >(
    key: K,
    value: Partial<Settings[K]>
  ) => {
    setDraft((current) => (current ? ({ ...current, [key]: { ...current[key], ...value } } as Settings) : current));
    setDirty(true);
  };

  const checkNow = async () => {
    if (!draft) return;
    try {
      if (dirty) {
        const saved = await api.settings.update(draft);
        setDraft(saved);
        setSettings(saved);
        setDirty(false);
      }
      await checkForUpdates(true);
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const dismissUpdateKind = async (kind: 'later' | 'skip') => {
    try {
      await dismissUpdate(kind);
      toast(kind === 'skip' ? 'Version skipped' : 'We will remind you later', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const installNow = async () => {
    try {
      const value = await installUpdate();
      if (value.state === 'error') toast(value.error ?? 'The update could not be installed.', 'error');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const downloadNow = async () => {
    try {
      const value = await downloadUpdate();
      if (value.state === 'error') toast(value.error ?? 'The update could not be downloaded.', 'error');
      else if (value.state === 'downloaded') toast('Download complete', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const cancelDownload = async () => {
    try {
      await cancelUpdate();
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const copyDiagnostics = async () => {
    try {
      await api.app.copyDiagnostics();
      toast('Diagnostics copied to the clipboard', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const openDeveloperLink = (href: string) => {
    void api.app.openExternal(href);
  };

  const reset = async () => {
    if (!window.confirm('Reset all Snapleaf settings to their defaults?')) return;
    try {
      const next = await api.settings.reset();
      setDraft(next);
      setDirty(false);
      setSaveError(null);
      toast('Settings reset', 'success');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const browse = async () => {
    const directory = await api.app.chooseDirectory();
    if (directory) patch('save', { directory });
  };

  const browseRecording = async () => {
    const directory = await api.app.chooseDirectory();
    if (directory) patch('recording', { directory });
  };

  const openRecordingPrivacy = async (kind: RecordingPermissionKind) => {
    const opened = await api.recording.openPrivacySettings(kind).catch(() => false);
    if (!opened) {
      toast('Open your system sound and privacy settings manually to allow Snapleaf.', 'info');
    }
  };

  const checkMicrophoneAccess = async () => {
    try {
      const state = await api.recording.requestMicrophoneAccess();
      setRecordingReportNonce((value) => value + 1);
      if (state === 'granted') toast('Microphone access is allowed', 'success');
      else if (state === 'denied' || state === 'restricted') {
        toast('Microphone access is blocked by the operating system.', 'error');
      } else {
        toast('The operating system will ask the first time you record audio.', 'info');
      }
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  if (!draft) {
    return (
      <div className="settings-loading">
        <Loader2 size={22} className="spin" />
        <span>Loading settings…</span>
      </div>
    );
  }

  const active = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0];
  const ActiveIcon = active.icon;
  const printScreenBound = usesBarePrintScreen(draft);
  const status = saveError ? (
    <span className="save-status error"><AlertCircle size={14} /> {saveError}</span>
  ) : saving ? (
    <span className="save-status"><Loader2 size={14} className="spin" /> Saving…</span>
  ) : dirty ? (
    <span className="save-status">Unsaved changes</span>
  ) : savedAt ? (
    <span className="save-status ok"><Check size={14} /> Saved</span>
  ) : (
    <span className="save-status">Changes save automatically</span>
  );

  return (
    <div className="settings-shell">
      <header className="page-header">
        <div className="page-heading">
          <Logo size={26} />
          <div>
            <h1>Settings</h1>
            <p>Make Snapleaf behave exactly how you work.</p>
          </div>
        </div>
        <div className="page-header-right">
          {status}
          <button type="button" className="icon-button" title="Close settings" onClick={() => api.app.close()}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      <div className="settings-layout">
        <aside className="settings-nav">
          {SECTIONS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item ${section === item.id ? 'is-active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}
          <div className="settings-nav-footer">Snapleaf v{APP_VERSION}</div>
        </aside>

        <main className="settings-content">
          <div className="settings-section-heading">
            <ActiveIcon size={20} />
            <div>
              <h2>{active.label}</h2>
              <p>{sectionDescription(section)}</p>
            </div>
          </div>

          {section === 'general' ? (
            <>
              <div className="settings-card">
                <h3>Appearance</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Theme</span>
                    <span className="field-help">Follow Windows or lock a theme.</span>
                  </div>
                  <div className="segmented">
                    <button type="button" className={draft.general.theme === 'system' ? 'active' : ''} onClick={() => patch('general', { theme: 'system' })}>
                      <Laptop size={15} /> System
                    </button>
                    <button type="button" className={draft.general.theme === 'light' ? 'active' : ''} onClick={() => patch('general', { theme: 'light' })}>
                      <Sun size={15} /> Light
                    </button>
                    <button type="button" className={draft.general.theme === 'dark' ? 'active' : ''} onClick={() => patch('general', { theme: 'dark' })}>
                      <Moon size={15} /> Dark
                    </button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Language</span>
                    <span className="field-help">English ships today. The language layer is ready for community translations.</span>
                  </div>
                  <select value="en" disabled title="Additional translations are on the roadmap">
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              <div className="settings-card">
                <h3>Startup & tray</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Start with Windows</span>
                    <span className="field-help">
                      Snapleaf starts when you sign in. Tray keeps the capture shortcuts ready without a window.
                      Applies in the installed app.
                    </span>
                  </div>
                  <div className="segmented">
                    <button type="button" className={draft.general.startup === 'off' ? 'active' : ''} onClick={() => patch('general', { startup: 'off' })}>
                      Off
                    </button>
                    <button type="button" className={draft.general.startup === 'tray' ? 'active' : ''} onClick={() => patch('general', { startup: 'tray' })}>
                      Tray
                    </button>
                    <button type="button" className={draft.general.startup === 'window' ? 'active' : ''} onClick={() => patch('general', { startup: 'window' })}>
                      Open window
                    </button>
                  </div>
                </div>
                <Switch
                  checked={draft.general.singleClickTray}
                  onChange={(value) => patch('general', { singleClickTray: value })}
                  label="Single-click tray opens the dashboard"
                  description="Turn off if you prefer the tray menu on left click."
                />
                <Switch
                  checked={draft.general.notifications}
                  onChange={(value) => patch('general', { notifications: value })}
                  label="Show native notifications"
                  description="Copy and save confirmations."
                />
              </div>
            </>
          ) : null}

          {section === 'capture' ? (
            <>
              <div className="settings-card">
                <h3>Selection & cursor</h3>
                <Switch
                  checked={draft.capture.keepSelection}
                  onChange={(value) => patch('capture', { keepSelection: value })}
                  label="Remember the last selected area"
                  description="Prefill the previous selection on the same display."
                />
                <Switch
                  checked={draft.capture.includeCursor}
                  onChange={(value) => patch('capture', { includeCursor: value })}
                  label="Include the mouse cursor"
                  description="Draws the pointer into region captures. Full-screen quick actions may omit it."
                />
                <Switch
                  checked={draft.capture.copyImageAfterCapture}
                  onChange={(value) => patch('capture', { copyImageAfterCapture: value })}
                  label="Copy every edited capture to the clipboard"
                  description="Useful when you almost always paste the result next."
                />
                <Switch
                  checked={draft.capture.playSound}
                  onChange={(value) => patch('capture', { playSound: value })}
                  label="Play a sound with notifications"
                  description="Uses the Windows notification sound."
                />
                <div className="field-row">
                  <div>
                    <span className="field-label">Dim outside the selection</span>
                    <span className="field-help">Darken the rest of the screen while selecting.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={15}
                      max={90}
                      value={Math.round(draft.capture.dimOpacity * 100)}
                      onChange={(event) => patch('capture', { dimOpacity: Number(event.target.value) / 100 })}
                    />
                    <b>{Math.round(draft.capture.dimOpacity * 100)}%</b>
                  </label>
                </div>
              </div>

              <div className="settings-card">
                <h3>Recording video</h3>
                <p className="settings-note">
                  <Info size={14} />
                  Recording starts from the same capture overlay: draw a box, then press Record in the
                  inline action bar. The selected area stays live while the existing annotation tools
                  remain available.
                </p>
                <div className="field-row">
                  <div>
                    <span className="field-label">Default format</span>
                    <span className="field-help">
                      MP4 is the default. If the platform has no MP4 encoder, the recorder falls back to WebM and says so in the overlay.
                    </span>
                  </div>
                  <div className="segmented">
                    <button
                      type="button"
                      className={draft.recording.format === 'mp4' ? 'active' : ''}
                      onClick={() => patch('recording', { format: 'mp4' })}
                    >
                      MP4
                    </button>
                    <button
                      type="button"
                      className={draft.recording.format === 'webm' ? 'active' : ''}
                      onClick={() => patch('recording', { format: 'webm' })}
                    >
                      WebM
                    </button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Quality</span>
                    <span className="field-help">Screen text stays crisp at 1080p; source keeps the full panel resolution.</span>
                  </div>
                  <select
                    value={draft.recording.quality}
                    onChange={(event) => patch('recording', { quality: event.target.value as RecordingQuality })}
                  >
                    <option value="source">Source resolution</option>
                    <option value="1080p">Up to 1080p</option>
                    <option value="720p">Up to 720p</option>
                  </select>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Frame rate</span>
                    <span className="field-help">30 fps is smoother for laptops; 60 fps suits fast UI demos.</span>
                  </div>
                  <select
                    value={draft.recording.fps}
                    onChange={(event) => patch('recording', { fps: Number(event.target.value) === 60 ? 60 : 30 })}
                  >
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </div>
                <div className="preview-line">
                  Example: <code>{formatFilename(draft.save.filenamePattern)}.{draft.recording.format}</code>
                </div>
              </div>

              <div className="settings-card">
                <h3>Recording audio</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Default audio source</span>
                    <span className="field-help">
                      Start with this source. You can change it from the audio menu in the capture overlay without leaving the screen.
                    </span>
                  </div>
                  <select
                    value={draft.recording.audioSource}
                    onChange={(event) => patch('recording', { audioSource: event.target.value as RecordingAudioSource })}
                  >
                    <option value="none">No audio</option>
                    <option value="microphone">Microphone</option>
                    <option value="system" disabled={recordingReport?.systemAudio === 'unsupported'}>System audio</option>
                    <option value="both" disabled={recordingReport?.systemAudio === 'unsupported'}>
                      Microphone + system audio
                    </option>
                  </select>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Microphone</span>
                    <span className="field-help">
                      {draft.recording.micDeviceLabel
                        ? `Last used: ${draft.recording.micDeviceLabel}. `
                        : 'System default. '}
                      Choose a different device from the capture overlay audio menu.
                    </span>
                  </div>
                  <span className="recording-source-pill">{draft.recording.micDeviceLabel || 'System default'}</span>
                </div>
                <div className="settings-note">
                  <Info size={14} />
                  Recording captures full-band speech with echo cancellation and automatic gain. It does not run speech
                  recognition, so Indian English, Hindi, mixed-language speech and other accents need no prompt or
                  language switch.
                </div>

                <div className="permission-block">
                  <div className="permission-row">
                    <div>
                      <span className="field-label">Microphone permission</span>
                      <span className="field-help">{recordingReport?.microphoneNote ?? 'Checking your operating system…'}</span>
                    </div>
                    <span className={`permission-status ${recordingReport?.microphone ?? 'unknown'}`}>
                      {recordingReport?.microphone ?? 'unknown'}
                    </span>
                    <div className="permission-actions">
                      <button type="button" className="mini-button" onClick={() => void checkMicrophoneAccess()}>
                        Check access
                      </button>
                      <button type="button" className="mini-button" onClick={() => void openRecordingPrivacy('microphone')}>
                        Open settings
                      </button>
                    </div>
                  </div>
                  <div className="permission-row">
                    <div>
                      <span className="field-label">Screen recording permission</span>
                      <span className="field-help">{recordingReport?.screenNote ?? 'Checking your operating system…'}</span>
                    </div>
                    <span className={`permission-status ${recordingReport?.screen ?? 'unknown'}`}>
                      {recordingReport?.screen ?? 'unknown'}
                    </span>
                    <div className="permission-actions">
                      <button
                        type="button"
                        className="mini-button"
                        onClick={() => setRecordingReportNonce((value) => value + 1)}
                      >
                        Refresh
                      </button>
                      <button type="button" className="mini-button" onClick={() => void openRecordingPrivacy('screen')}>
                        Open settings
                      </button>
                    </div>
                  </div>
                  <div className="permission-row">
                    <div>
                      <span className="field-label">System audio</span>
                      <span className="field-help">{recordingReport?.systemAudioNote ?? 'Checking your operating system…'}</span>
                    </div>
                    <span className={`permission-status ${recordingReport?.systemAudio === 'supported' ? 'granted' : 'unknown'}`}>
                      {recordingReport?.systemAudio ?? 'unknown'}
                    </span>
                    <div className="permission-actions">
                      <button type="button" className="mini-button" onClick={() => void openRecordingPrivacy('system-audio')}>
                        Sound settings
                      </button>
                    </div>
                  </div>
                </div>
                {recordingReportError ? (
                  <div className="settings-note">
                    <AlertCircle size={14} /> {recordingReportError}
                  </div>
                ) : null}
                <div className="settings-note">
                  <Info size={14} />
                  Microphone access is requested only when you press Record, open the capture audio menu, or tap Check
                  access - never at install or app launch. Screen consent is tied to the capture you start. A successful
                  grant is remembered here, while the operating system remains the source of truth.
                </div>
              </div>

              <div className="settings-card">
                <h3>Recording files</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Download folder</span>
                    <span className="field-help">Default folder for the Download button in the capture overlay.</span>
                  </div>
                  <div className="path-field">
                    <code title={draft.recording.directory}>{draft.recording.directory}</code>
                    <button type="button" className="mini-button" onClick={() => void browseRecording()}>Browse</button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Filename pattern</span>
                    <span className="field-help">Shared with screenshots. Tokens: {'{yyyy} {MM} {dd} {HH} {mm} {ss} {counter}'}</span>
                  </div>
                  <code className="recording-pattern">{draft.save.filenamePattern}</code>
                </div>
                <div className="settings-note">
                  <Info size={14} />
                  Chunks are written to a temporary file while you record. Closing the capture overlay without downloading
                  deletes the unsaved recording. Nothing leaves this computer.
                </div>
              </div>
            </>
          ) : null}

          {section === 'editor' ? (
            <div className="settings-card">
              <h3>New captures</h3>
              <div className="field-row">
                <div>
                  <span className="field-label">Default tool</span>
                  <span className="field-help">The tool selected when the editor opens.</span>
                </div>
                <select value={draft.editor.defaultTool} onChange={(event) => patch('editor', { defaultTool: event.target.value as ToolId })}>
                  {TOOL_IDS.filter((tool) => tool !== 'crop').map((tool) => (
                    <option key={tool} value={tool}>{TOOL_LABELS[tool]}</option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Default color</span>
                  <span className="field-help">Used for new pen, shape, and text markup.</span>
                </div>
                <label className="color-field">
                  <input type="color" value={draft.editor.defaultColor} onChange={(event) => patch('editor', { defaultColor: event.target.value })} />
                  <span style={{ background: draft.editor.defaultColor }} />
                  <code>{draft.editor.defaultColor.toUpperCase()}</code>
                </label>
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Default stroke size</span>
                  <span className="field-help">Measured in screenshot pixels.</span>
                </div>
                <label className="range-control wide">
                  <input
                    type="range"
                    min={1}
                    max={40}
                    value={draft.editor.defaultWidth}
                    onChange={(event) => patch('editor', { defaultWidth: Number(event.target.value) })}
                  />
                  <b>{draft.editor.defaultWidth}</b>
                </label>
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Text font</span>
                  <span className="field-help">Used by the text tool.</span>
                </div>
                <select value={draft.editor.fontFamily} onChange={(event) => patch('editor', { fontFamily: event.target.value })}>
                  {FONT_STACKS.map((font) => (
                    <option key={font.value} value={font.value}>{font.label}</option>
                  ))}
                </select>
              </div>
              <Switch
                checked={draft.editor.showLabels}
                onChange={(value) => patch('editor', { showLabels: value })}
                label="Show tool names in the editor rail"
                description="Turn off for a compact icon-only toolbar."
              />
            </div>
          ) : null}

          {section === 'saving' ? (
            <>
              <div className="settings-card">
                <h3>Where files go</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Save folder</span>
                    <span className="field-help">Default location for Save.</span>
                  </div>
                  <div className="path-field">
                    <code title={draft.save.directory}>{draft.save.directory}</code>
                    <button type="button" className="mini-button" onClick={() => void browse()}>Browse</button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Filename pattern</span>
                    <span className="field-help">Tokens: {'{yyyy} {MM} {dd} {HH} {mm} {ss} {counter}'}</span>
                  </div>
                  <input
                    className="text-input"
                    value={draft.save.filenamePattern}
                    onChange={(event) => patch('save', { filenamePattern: event.target.value })}
                    spellCheck={false}
                  />
                </div>
                <div className="preview-line">Preview: <code>{formatFilename(draft.save.filenamePattern)}.{draft.save.format === 'jpeg' ? 'jpg' : 'png'}</code></div>
              </div>
              <div className="settings-card">
                <h3>Format</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Image format</span>
                    <span className="field-help">PNG is lossless; JPEG is smaller.</span>
                  </div>
                  <select value={draft.save.format} onChange={(event) => patch('save', { format: event.target.value as 'png' | 'jpeg' })}>
                    <option value="png">PNG</option>
                    <option value="jpeg">JPEG</option>
                  </select>
                </div>
                {draft.save.format === 'jpeg' ? (
                  <div className="field-row">
                    <div>
                      <span className="field-label">JPEG quality</span>
                      <span className="field-help">Higher is sharper and larger.</span>
                    </div>
                    <label className="range-control wide">
                      <input type="range" min={30} max={100} value={draft.save.jpegQuality} onChange={(event) => patch('save', { jpegQuality: Number(event.target.value) })} />
                      <b>{draft.save.jpegQuality}</b>
                    </label>
                  </div>
                ) : null}
                <Switch
                  checked={draft.save.optimizePng}
                  onChange={(value) => patch('save', { optimizePng: value })}
                  label="Optimize PNG on save"
                  description="Re-encodes the PNG through Chromium's encoder."
                />
                <Switch
                  checked={draft.save.openFolderAfterSave}
                  onChange={(value) => patch('save', { openFolderAfterSave: value })}
                  label="Show the saved file in Explorer"
                  description="Opens the containing folder after a successful save."
                />
              </div>
            </>
          ) : null}

          {section === 'shortcuts' ? (
            <div className="settings-card">
              <h3>Global shortcuts</h3>
              <p className="settings-note">
                <Info size={14} />
                Shortcuts work while Snapleaf is in the tray. If another app owns a combination, choose a different one.
                While a shortcut is being recorded, Snapleaf pauses its global shortcuts so the key combination reaches
                this window.
              </p>
              {HOTKEY_ROWS.map((row) => {
                const binding = draft.hotkeys[row.id];
                const status = hotkeyStatuses.find((item) => item.id === row.id);
                return (
                  <div className="hotkey-row" key={row.id}>
                    <div className="hotkey-copy">
                      <span className="field-label">{row.label}</span>
                      <span className="field-help">{row.description}</span>
                      {binding.enabled && status && !status.registered ? (
                        <span className="hotkey-error"><AlertCircle size={13} /> {status.error || 'Not registered'}</span>
                      ) : null}
                    </div>
                    <Switch
                      checked={binding.enabled}
                      onChange={(value) => patch('hotkeys', { [row.id]: { ...binding, enabled: value } })}
                      label="Enabled"
                    />
                    <HotkeyRecorder
                      value={binding.accelerator}
                      onChange={(accelerator) => patch('hotkeys', { [row.id]: { ...binding, accelerator } })}
                      disabled={!binding.enabled}
                    />
                  </div>
                );
              })}
              <div className="hotkey-current">
                Current capture shortcut: <kbd>{formatAccelerator(draft.hotkeys.capture.accelerator)}</kbd>
              </div>
              <div className="inline-actions">
                <button type="button" className="button ghost" onClick={requestShortcutSheet}>
                  <Keyboard size={15} /> Open the shortcut sheet
                </button>
              </div>
              <Switch
                checked={draft.capture.takeOverPrintScreen}
                onChange={(value) => patch('capture', { takeOverPrintScreen: value })}
                label="Take over the Windows Print Screen key"
                description={
                  printScreenBound
                    ? 'Turns off the Windows Snipping Tool binding for PrtSc while this is enabled. Sign out or restart once after the first change; Windows re-reads the key at sign-in. Turning this off restores the previous Windows setting.'
                    : 'Assign PrintScreen to a shortcut above to use this. Other Windows shortcuts such as Win+Shift+S stay reserved by Windows.'
                }
                disabled={!printScreenBound}
              />
              <p className="settings-note">
                <Info size={14} />
                Windows owns some combinations permanently (Win+Shift+S, Win+G, and similar). No app
                can register those through the normal global-shortcut API, so use a Ctrl, Alt, or
                Shift combination for a guaranteed capture key.
              </p>
            </div>
          ) : null}

          {section === 'laser' ? (
            <div className="settings-card">
              <h3>Laser pointer</h3>
              <p className="settings-note">
                <Info size={14} />
                Hold the shortcut below and move the mouse to draw a temporary line over any app. While the shortcut
                is held, the overlay claims mouse input so clicks cannot select text or activate anything underneath.
                Release the shortcut to hand control back.
              </p>
              <Switch
                checked={draft.laser.enabled}
                onChange={(value) => patch('laser', { enabled: value })}
                label="Enable the laser pointer"
                description="Snapleaf watches only the activation shortcut below. It does not record other keystrokes."
              />
              <div className="field-row">
                <div>
                  <span className="field-label">Hold to draw</span>
                  <span className="field-help">
                    Hold the combination and move the mouse to draw; dragging also works. Release the whole combination
                    to stop.
                  </span>
                </div>
                <LaserHotkeyPicker
                  value={draft.laser.hotkey}
                  onChange={(hotkey) => patch('laser', { hotkey })}
                  disabled={!draft.laser.enabled}
                />
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Color</span>
                  <span className="field-help">Stroke color of the laser line.</span>
                </div>
                <input
                  type="color"
                  value={draft.laser.color}
                  onChange={(event) => patch('laser', { color: event.target.value })}
                  aria-label="Laser color"
                />
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Thickness</span>
                  <span className="field-help">Width of the line in pixels.</span>
                </div>
                <label className="range-control wide">
                  <input
                    type="range"
                    min={1}
                    max={30}
                    value={draft.laser.width}
                    onChange={(event) => patch('laser', { width: Number(event.target.value) })}
                    aria-label="Laser thickness"
                  />
                  <b>{draft.laser.width}px</b>
                </label>
              </div>
              <div className="field-row">
                <div>
                  <span className="field-label">Fade after</span>
                  <span className="field-help">How long a drawn line stays on screen before it disappears.</span>
                </div>
                <label className="range-control wide">
                  <input
                    type="range"
                    min={0.2}
                    max={10}
                    step={0.1}
                    value={draft.laser.fadeSeconds}
                    onChange={(event) => patch('laser', { fadeSeconds: Number(event.target.value) })}
                    aria-label="Fade time in seconds"
                  />
                  <b>{draft.laser.fadeSeconds.toFixed(1)} s</b>
                </label>
              </div>
            </div>
          ) : null}

          {section === 'advanced' ? (
            <>
              <div className="settings-card">
                <h3>Proxy</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Connection mode</span>
                    <span className="field-help">Applies to external web requests.</span>
                  </div>
                  <select value={draft.proxy.mode} onChange={(event) => patch('proxy', { mode: event.target.value as Settings['proxy']['mode'] })}>
                    <option value="system">Use system proxy</option>
                    <option value="none">Direct connection</option>
                    <option value="manual">Manual proxy</option>
                  </select>
                </div>
                {draft.proxy.mode === 'manual' ? (
                  <div className="field-row">
                    <div>
                      <span className="field-label">HTTP(S) proxy</span>
                      <span className="field-help">For example http://127.0.0.1:8080</span>
                    </div>
                    <input
                      className="text-input"
                      value={draft.proxy.server}
                      onChange={(event) => patch('proxy', { server: event.target.value })}
                      spellCheck={false}
                    />
                  </div>
                ) : null}
              </div>

              <div className="settings-card">
                <h3>Application updates</h3>
                <Switch
                  checked={draft.updates.checkOnLaunch}
                  onChange={(value) => patch('updates', { checkOnLaunch: value })}
                  label="Check for updates when Snapleaf starts"
                  description="Shows an in-app prompt and a Windows notification when a newer version is published."
                />
                <div className="field-row">
                  <div>
                    <span className="field-label">Update manifest URL</span>
                    <span className="field-help">
                      A small JSON file with the latest version and download link. The default is the project&apos;s latest GitHub release.
                    </span>
                  </div>
                  <input
                    className="text-input"
                    value={draft.updates.feedUrl}
                    onChange={(event) => patch('updates', { feedUrl: event.target.value })}
                    spellCheck={false}
                  />
                </div>
                <div className="inline-actions">
                  <button type="button" className="button ghost" onClick={() => void checkNow()} disabled={checkingUpdates}>
                    <RefreshCw size={15} className={checkingUpdates ? 'spin' : ''} />
                    {checkingUpdates ? 'Checking…' : 'Check now'}
                  </button>
                </div>
                <UpdateStatus
                  result={updateResult}
                  progress={updateProgress}
                  onDismiss={dismissUpdateKind}
                  onInstall={installNow}
                  onDownload={downloadNow}
                  onCancel={cancelDownload}
                />
                <p className="settings-note">
                  <Info size={14} />
                  The manifest format, in-app install and checksum fields are documented in
                  docs/UPDATE-FEED.md.
                </p>
              </div>

              <div className="settings-card">
                <h3>Files & diagnostics</h3>
                <p className="settings-note">
                  <Info size={14} />
                  Diagnostics name the build, platform, Electron version, hotkey state and the last
                  300 local log lines. No screenshot or image data is included.
                </p>
                <div className="path-list">
                  <div><span>Data folder</span><code>{info?.userData}</code><button type="button" className="mini-button" onClick={() => void api.app.openPath(info?.userData ?? '')}>Open</button></div>
                  <div><span>Captures</span><code>{info?.capturesDir}</code><button type="button" className="mini-button" onClick={() => void api.library.openCapturesFolder()}>Open</button></div>
                  <div><span>Logs</span><code>{info?.logsDir}</code><button type="button" className="mini-button" onClick={() => void api.app.openPath(info?.logsDir ?? '')}>Open</button></div>
                </div>
                <div className="inline-actions">
                  <button type="button" className="button ghost" onClick={() => void copyDiagnostics()}>
                    <ClipboardCopy size={15} /> Copy diagnostics
                  </button>
                  <button type="button" className="button ghost" onClick={() => void reset()}>
                    <RefreshCw size={15} /> Reset all settings
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {section === 'developer' ? (
            <>
              <div className="settings-card developer-profile-card">
                <div className="developer-profile">
                  <div className="developer-avatar" aria-hidden="true">RM</div>
                  <div className="developer-profile-copy">
                    <span className="developer-availability">
                      <span className="developer-availability-dot" /> Available for senior / lead frontend roles
                    </span>
                    <h2>Rajat Malik</h2>
                    <p className="developer-role">
                      Senior Lead Software Engineer at Siemens · Frontend Architect &amp; Engineering Lead
                    </p>
                    <p className="developer-meta">
                      <MapPin size={14} /> Gurgaon, Haryana, India · 15+ years shipping digital products
                    </p>
                  </div>
                </div>
                <p className="about-copy">
                  I turn complex enterprise problems into fast, accessible products people actually enjoy
                  using — and I lead the teams that ship them. My work focuses on frontend architecture,
                  performance, design systems, accessibility, testing, and Angular/React modernization.
                </p>
                <div className="developer-actions">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => openDeveloperLink('https://rajatmalik.dev/#contact')}
                  >
                    <Briefcase size={16} /> Hire me
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => openDeveloperLink('https://rajatmalik.dev/')}
                  >
                    <Globe2 size={16} /> Portfolio
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => openDeveloperLink('https://rajatmalik.dev/assets/Rajat-JS-React-Angular.pdf')}
                  >
                    <FileText size={16} /> Resume
                  </button>
                </div>
                <div className="developer-linkbar">
                  {DEVELOPER_LINKS.map((link) => (
                    <button
                      key={link.label}
                      type="button"
                      className="developer-link"
                      onClick={() => openDeveloperLink(link.href)}
                    >
                      {link.label} <ExternalLink size={12} />
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-card">
                <h3>References</h3>
                <p className="developer-lede">
                  Feedback from engineering managers, product owners, and project managers I have worked with.
                  Full recommendations are published on my portfolio.
                </p>
                <div className="reference-grid">
                  {DEVELOPER_REFERENCES.map((reference) => (
                    <blockquote className="reference-card" key={reference.name}>
                      <Quote size={16} />
                      <p>“{reference.quote}”</p>
                      <footer>
                        <strong>{reference.name}</strong>
                        <span>{reference.role}</span>
                      </footer>
                    </blockquote>
                  ))}
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => openDeveloperLink('https://rajatmalik.dev/#testimonials')}
                  >
                    <Users size={15} /> Read all references
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => openDeveloperLink('https://rajatmalik.dev/#contact')}
                  >
                    <ExternalLink size={15} /> Discuss an opportunity
                  </button>
                </div>
              </div>

              <div className="settings-card">
                <h3>How I can help</h3>
                <div className="developer-service-grid">
                  {DEVELOPER_SERVICES.map((service) => (
                    <div className="developer-service" key={service.title}>
                      <strong>{service.title}</strong>
                      <span>{service.copy}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          {section === 'about' ? (
            <div className="settings-card about-card">
              <div className="about-brand">
                <Logo size={54} />
                <div>
                  <h2>Snapleaf</h2>
                  <p>Capture. Mark up. Keep. A local-first screenshot studio.</p>
                </div>
              </div>
              <dl className="about-grid">
                <div><dt>Version</dt><dd>{APP_VERSION}</dd></div>
                <div><dt>Electron</dt><dd>{info?.electron ?? '—'}</dd></div>
                <div><dt>Platform</dt><dd>{info?.platform ?? '—'}</dd></div>
              </dl>
              <p className="about-copy">
                Snapleaf is an original, clean-room implementation inspired by the workflow of classic
                screenshot tools. It does not ship Lightshot code, icons, or branding. Feature research was
                performed on a locally installed copy using REA with Ghidra.
              </p>
              <p className="about-copy">
                Your screenshots and edits stay on this computer. Nothing is uploaded.
              </p>
              <div className="about-badges">
                <span><Shield size={14} /> Local-first</span>
                <span><Check size={14} /> No telemetry</span>
                <span><Keyboard size={14} /> Keyboard friendly</span>
              </div>

              <div className="about-project-links">
                {PROJECT_LINKS.map((link) => (
                  <button
                    key={link.label}
                    type="button"
                    className="developer-link"
                    onClick={() => openDeveloperLink(link.href)}
                  >
                    {link.label} <ExternalLink size={12} />
                  </button>
                ))}
              </div>
              <span className="about-links-label">Author and contact</span>
              <div className="about-project-links">
                {DEVELOPER_LINKS.map((link) => (
                  <button
                    key={link.label}
                    type="button"
                    className="developer-link"
                    onClick={() => openDeveloperLink(link.href)}
                  >
                    {link.label} <ExternalLink size={12} />
                  </button>
                ))}
              </div>

              <div className="about-release">
                <div className="about-release-head">
                  <strong>What&apos;s new in Snapleaf {APP_VERSION}</strong>
                  <span>
                    {currentNotes?.publishedAt
                      ? formatReleaseDate(currentNotes.publishedAt)
                      : 'Release notes'}
                  </span>
                </div>
                {currentNotes?.notes ? (
                  <details className="about-release-details">
                    <summary>Read the release notes</summary>
                    <ReleaseNotes text={currentNotes.notes} />
                  </details>
                ) : (
                  <p className="about-copy">
                    The release notes are published with every GitHub release.
                  </p>
                )}
                <div className="inline-actions">
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => openDeveloperLink(currentNotes?.releaseUrl ?? PROJECT_LINKS[1].href)}
                  >
                    <FileText size={15} /> Release notes
                  </button>
                  <button type="button" className="button ghost" onClick={requestShortcutSheet}>
                    <Keyboard size={15} /> Keyboard shortcuts
                  </button>
                  <button type="button" className="button ghost" onClick={() => void copyDiagnostics()}>
                    <ClipboardCopy size={15} /> Copy diagnostics
                  </button>
                </div>
              </div>

              <div className="about-update">
                <div>
                  <strong>Application updates</strong>
                  <span>{updateSummary(updateResult)}</span>
                </div>
                <button type="button" className="button ghost" onClick={() => setSection('advanced')}>
                  <Download size={15} /> Update settings
                </button>
              </div>

              <div className="about-developer">
                <div>
                  <strong>Designed and built by Rajat Malik</strong>
                  <span>Senior frontend architect and engineering lead — open to new work.</span>
                </div>
                <button type="button" className="button ghost" onClick={() => setSection('developer')}>
                  <User size={15} /> Developer &amp; references
                </button>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}

/**
 * Records the chord that arms the laser. The whole combination must be held at
 * once; releasing every key saves it. Escape cancels. While listening, global
 * capture shortcuts and the laser itself are suspended so the keys can be read.
 */
function LaserHotkeyPicker({
  value,
  onChange,
  disabled
}: {
  value: string[];
  onChange: (hotkey: string[]) => void;
  disabled: boolean;
}) {
  const [listening, setListening] = useState(false);
  const [candidate, setCandidate] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const pressed = useRef<string[]>([]);
  const candidateRef = useRef<string[]>([]);
  const onChangeRef = useRef(onChange);
  const suspended = useRef(false);
  const alive = useRef(true);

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
    if (!listening) return;
    return () => {
      if (suspended.current) {
        suspended.current = false;
        void api.hotkeys.resume().catch(() => undefined);
      }
    };
  }, [listening]);

  useEffect(() => {
    if (!listening) return;

    pressed.current = [];
    candidateRef.current = [];
    setCandidate([]);
    setError(null);

    const cancel = () => {
      setListening(false);
      setError(null);
    };

    const finish = () => {
      const chord = candidateRef.current;
      if (chord.length === 0) return;
      if (!isValidLaserHotkey(chord)) {
        setError('Add Ctrl, Shift, Alt, Win, or a function key to the combination.');
        candidateRef.current = [];
        setCandidate([]);
        return;
      }
      setListening(false);
      setError(null);
      onChangeRef.current(chord);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') {
        cancel();
        return;
      }
      if (event.repeat) return;
      if (!laserKeyByCode(event.code)) {
        setError('That key cannot be used. Try Ctrl, Shift, Alt, Win, letters, numbers, or function keys.');
        return;
      }
      if (!pressed.current.includes(event.code)) pressed.current.push(event.code);
      if (pressed.current.length > MAX_LASER_HOTKEY_KEYS) {
        setError(`Use at most ${MAX_LASER_HOTKEY_KEYS} keys.`);
        return;
      }
      const next = sortLaserHotkey(pressed.current);
      candidateRef.current = next;
      setCandidate(next);
      setError(null);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (pressed.current.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      pressed.current = pressed.current.filter((code) => code !== event.code);
      if (pressed.current.length === 0) finish();
    };

    // If the window loses focus no more key events can arrive; stop listening.
    const onBlur = () => cancel();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [listening]);

  const toggleListening = async () => {
    if (listening) {
      setListening(false);
      return;
    }
    setError(null);
    setCandidate([]);
    candidateRef.current = [];
    pressed.current = [];
    try {
      // The laser and capture shortcuts are suspended while recording so the
      // chord being entered cannot fire an action.
      await api.hotkeys.suspend();
      suspended.current = true;
    } catch {
      // Recording still works if the suspend channel is unavailable.
    }
    if (alive.current) setListening(true);
    else if (suspended.current) {
      suspended.current = false;
      void api.hotkeys.resume().catch(() => undefined);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
      <button
        type="button"
        className={`button ${listening ? 'primary' : ''}`}
        disabled={disabled}
        onClick={() => void toggleListening()}
      >
        {listening
          ? candidate.length > 0
            ? `${formatLaserHotkey(candidate)} — release to save`
            : 'Press a combination…'
          : formatLaserHotkey(value)}
      </button>
      {error ? (
        <span className="hotkey-error">
          <AlertCircle size={13} /> {error}
        </span>
      ) : null}
    </div>
  );
}

function sectionDescription(section: Section): string {
  switch (section) {
    case 'general': return 'Startup, appearance, and day-to-day behavior.';
    case 'capture': return 'Screenshot and screen-recording behavior, audio, permissions, and files.';
    case 'editor': return 'Defaults for new annotations.';
    case 'saving': return 'Where and how screenshots are written to disk.';
    case 'shortcuts': return 'System-wide capture shortcuts.';
    case 'laser': return 'Draw temporary lines and claim the pointer with a held shortcut.';
    case 'advanced': return 'Proxy, updates, storage, and diagnostics.';
    case 'developer': return 'About the developer, services, and client references.';
    case 'about': return 'Version and project details.';
  }
}

function UpdateStatus({
  result,
  progress,
  onDismiss,
  onInstall,
  onDownload,
  onCancel
}: {
  result: UpdateCheckResult | null;
  progress: UpdateProgress;
  onDismiss: (kind: 'later' | 'skip') => Promise<void>;
  onInstall: () => Promise<void>;
  onDownload: () => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  if (!result || result.checkedAt === 0) {
    return <p className="update-check-status">Not checked yet.</p>;
  }
  const checked = new Date(result.checkedAt).toLocaleString();
  if (result.status === 'error') {
    return (
      <div className="update-check-result is-error">
        <AlertCircle size={15} />
        <div>
          <strong>Could not check for updates</strong>
          <span>{result.error ?? 'Unknown error.'}</span>
          <small>Last attempt {checked}</small>
        </div>
      </div>
    );
  }
  if (result.status === 'available' && result.update) {
    const update = result.update;
    const busy =
      progress.state === 'downloading' ||
      progress.state === 'verifying' ||
      progress.state === 'installing';
    const started = progress.state === 'started';
    const downloaded = progress.state === 'downloaded';
    const asset = result.installAsset ?? result.downloadAsset;

    return (
      <div className="update-check-result is-available">
        <Download size={16} />
        <div>
          <strong>Snapleaf {update.version} is available</strong>
          <span>
            You are on {result.currentVersion}
            {update.publishedAt ? ` · published ${formatReleaseDate(update.publishedAt)}` : ''}
            {asset?.size ? ` · ${formatBytes(asset.size)}` : ''}
          </span>

          {update.notes ? (
            <details className="settings-release-notes">
              <summary>What&apos;s new in {update.version}</summary>
              <ReleaseNotes text={update.notes} />
            </details>
          ) : null}

          {progress.state !== 'idle' && progress.state !== 'error' ? (
            <div className={`update-meter is-${progress.state}`}>
              <div className="update-meter-row">
                <span>
                  {progress.state === 'downloading'
                    ? `Downloading… ${progress.percent}%`
                    : progress.state === 'verifying'
                      ? 'Checking the download…'
                      : progress.state === 'installing'
                        ? 'Starting the installer…'
                        : progress.state === 'started'
                          ? 'Installer started'
                          : progress.state === 'downloaded'
                            ? 'Download complete'
                            : 'Update'}
                </span>
                <span className="update-meter-bytes">
                  {progress.state === 'downloading' && progress.total > 0
                    ? `${formatBytes(progress.received)} of ${formatBytes(progress.total)}`
                    : ''}
                </span>
              </div>
              <span className="update-meter-track" aria-hidden="true">
                <span
                  className="update-meter-fill"
                  style={{
                    width: `${progress.state === 'downloading' ? progress.percent : 100}%`
                  }}
                />
              </span>
            </div>
          ) : null}

          {progress.error ? (
            <span className="update-progress-error">{progress.error}</span>
          ) : null}
          {progress.note ? <small>{progress.note}</small> : null}

          <div className="inline-actions">
            {busy ? (
              <button
                type="button"
                className="button"
                onClick={() => void onCancel()}
                disabled={progress.state !== 'downloading'}
              >
                {progress.state === 'downloading' ? 'Cancel download' : 'Working…'}
              </button>
            ) : started ? (
              <button type="button" className="button ghost" onClick={() => void onDismiss('later')}>
                Hide
              </button>
            ) : downloaded ? (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => void api.app.showItemInFolder(progress.path ?? '')}
                >
                  <FolderOpen size={14} /> Show in folder
                </button>
                <button type="button" className="button ghost" onClick={() => void onDismiss('later')}>
                  Hide
                </button>
              </>
            ) : (
              <>
                {result.installAsset ? (
                  <button type="button" className="button primary" onClick={() => void onInstall()}>
                    <Download size={14} /> Update now
                  </button>
                ) : result.downloadAsset ? (
                  <button type="button" className="button primary" onClick={() => void onDownload()}>
                    <Download size={14} /> Download
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => void api.app.openExternal(update.releaseUrl)}
                  >
                    <ExternalLink size={14} /> Release page
                  </button>
                )}
                <button type="button" className="button ghost" onClick={() => void onDismiss('later')}>
                  Remind me later
                </button>
                <button type="button" className="button ghost" onClick={() => void onDismiss('skip')}>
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
          <small>Last checked {checked}</small>
        </div>
      </div>
    );
  }
  const messages: Record<Exclude<UpdateCheckResult['status'], 'error'>, string> = {
    available: 'An update is available.',
    current: `Snapleaf ${result.currentVersion} is up to date.`,
    ahead: `This build (${result.currentVersion}) is newer than the latest published release.`,
    skipped: 'This version is skipped. Future versions will still be offered.',
    reminded: 'A reminder is scheduled for later.',
    disabled: 'Automatic update checks are turned off.'
  };
  return (
    <p className={`update-check-status is-${result.status}`}>
      <Check size={14} /> {messages[result.status]} <small>Last checked {checked}</small>
    </p>
  );
}

function updateSummary(result: UpdateCheckResult | null): string {
  if (!result || result.checkedAt === 0) return 'Not checked yet.';
  switch (result.status) {
    case 'available':
      return `Snapleaf ${result.update?.version ?? ''} is available.`;
    case 'current':
      return `Snapleaf ${result.currentVersion} is up to date.`;
    case 'ahead':
      return `This build (${result.currentVersion}) is newer than the latest release.`;
    case 'skipped':
      return 'This version is skipped; future releases will still be offered.';
    case 'reminded':
      return 'A reminder is scheduled for later.';
    case 'disabled':
      return 'Automatic update checks are off.';
    case 'error':
      return result.error ?? 'The update check could not answer.';
  }
}
