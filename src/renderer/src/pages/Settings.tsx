import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Check,
  ClipboardCopy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe2,
  Heart,
  Highlighter,
  Info,
  Keyboard,
  Laptop,
  Loader2,
  Mail,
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
  ReleaseNotesInfo,
  UpdateCheckResult,
  UpdateProgress
} from '@shared/types';
import type { MemoryStats } from '@shared/memory';
import type {
  RecordingAudioSource,
  RecordingPermissionKind,
  RecordingPermissionReport,
  RecordingQuality
} from '@shared/recording';
import type { LiveAnnotateTool, Settings, ToolId } from '@shared/settings';
import {
  FONT_STACKS,
  LIVE_ANNOTATE_CLICK_EFFECTS,
  LIVE_ANNOTATE_DIM_PRESETS,
  LIVE_ANNOTATE_TOOL_LABELS,
  LIVE_ANNOTATE_TOOLS,
  TOOL_IDS,
  usesBarePrintScreen
} from '@shared/settings';
import { formatBytes, formatReleaseDate } from '@shared/release';
import {
  formatLaserHotkey,
  isValidLaserHotkey,
  laserKeyByCode,
  MAX_LASER_HOTKEY_KEYS,
  sortLaserHotkey
} from '@shared/laser';
import { formatFilename } from '@shared/format';
import { SPONSOR_URL } from '@shared/links';
import { translate } from '@shared/i18n';
import { APP_VERSION } from '@shared/version';
import { api, errorMessage } from '../lib/api';
import { useAppInfo, useHotkeyStatus, useSettings, useUpdates } from '../lib/hooks';
import { useConfirm } from '../lib/use-confirm';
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
  | 'annotate'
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
  { id: 'annotate', label: 'Live annotation', icon: Highlighter },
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

const SUPPORT_EMAIL = 'contact@rajatmalik.dev';

const PROJECT_LINKS = [
  { label: 'Snapleaf website', href: 'https://snapleaf.rajatmalik.dev/' },
  { label: 'All releases', href: 'https://github.com/malikrajat/snapleaf/releases' },
  { label: 'Report an issue', href: 'https://github.com/malikrajat/snapleaf/issues/new' },
  { label: 'Email support', href: `mailto:${SUPPORT_EMAIL}` },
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
  select: 'Select and move',
  pen: 'Pen',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Circle',
  marker: 'Marker',
  text: 'Text',
  step: 'Numbered step',
  blur: 'Pixelate / blur',
  dim: 'Dim area',
  spotlight: 'Spotlight',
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
  const isWindows = !info || info.platform === 'win32';
  const platformName =
    info?.platform === 'darwin' ? 'macOS' : info?.platform === 'linux' ? 'Linux' : 'Windows';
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
  const [memoryStats, setMemoryStats] = useState<MemoryStats | null>(null);
  const [cleaningMemory, setCleaningMemory] = useState(false);
  const editVersionRef = useRef(0);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const draftRef = useRef<Settings | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  draftRef.current = draft;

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
    if (section !== 'advanced') return;
    let alive = true;
    api.memory
      .stats()
      .then((value) => {
        if (alive) setMemoryStats(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [section]);

  const persistSettings = useCallback((snapshot: Settings) => {
    const task = saveQueueRef.current
      .catch(() => undefined)
      .then(() => api.settings.update(snapshot));
    saveQueueRef.current = task.catch(() => undefined);
    return task;
  }, []);

  useEffect(() => {
    if (!draft || !dirty) return;
    const version = editVersionRef.current;
    const snapshot = draft;
    const timer = window.setTimeout(async () => {
      setSaving(true);
      try {
        const saved = await persistSettings(snapshot);
        // Only apply the response when no newer local edit happened while it
        // was in flight; otherwise the newer draft remains dirty and its own
        // debounced save will persist it next.
        if (editVersionRef.current === version) {
          setDraft(saved);
          setSettings(saved);
          setDirty(false);
          setSaveError(null);
          setSavedAt(Date.now());
        }
      } catch (reason) {
        setSaveError(errorMessage(reason));
      } finally {
        setSaving(false);
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [draft, dirty, persistSettings, setSettings]);

  const patch = <
    K extends
      | 'general'
      | 'capture'
      | 'editor'
      | 'save'
      | 'hotkeys'
      | 'proxy'
      | 'laser'
      | 'annotate'
      | 'recording'
      | 'updates'
  >(
    key: K,
    value: Partial<Settings[K]>
  ) => {
    editVersionRef.current += 1;
    setDraft((current) => (current ? ({ ...current, [key]: { ...current[key], ...value } } as Settings) : current));
    setDirty(true);
  };

  const checkNow = async () => {
    if (!draft) return;
    try {
      if (dirty) {
        const version = editVersionRef.current;
        const saved = await persistSettings(draftRef.current ?? draft);
        if (editVersionRef.current === version) {
          setDraft(saved);
          setSettings(saved);
          setDirty(false);
        }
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

  const collectMemory = async () => {
    if (cleaningMemory) return;
    setCleaningMemory(true);
    try {
      const next = await api.memory.collect();
      setMemoryStats(next);
      const reclaimed = next.lastCollection?.freedBytes ?? 0;
      toast(
        reclaimed > 0
          ? `Memory cleanup finished — ${formatBytes(reclaimed)} of temporary files reclaimed.`
          : 'Memory cleanup finished.',
        'success'
      );
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    } finally {
      setCleaningMemory(false);
    }
  };

  const copyDiagnostics = async () => {
    try {
      await api.app.copyDiagnostics();
      toast('Diagnostics copied to the clipboard', 'success');
    } catch (reason) {
      const message = errorMessage(reason);
      api.app.log('warn', 'Could not copy diagnostics', { error: message });
      toast(message, 'error');
    }
  };

  const emailDiagnostics = async () => {
    let report = '';
    try {
      report = await api.app.copyDiagnostics();
    } catch (reason) {
      const message = errorMessage(reason);
      api.app.log('warn', 'Could not copy diagnostics for email', { error: message });
      toast(`Could not prepare diagnostics: ${message}`, 'error');
      return;
    }
    const summary = report.split('\n').slice(0, 12).join('\n');
    const subject = `Snapleaf ${APP_VERSION} issue report`;
    const body = [
      'Hi Rajat,',
      '',
      'I found an issue in Snapleaf:',
      '',
      '',
      'Steps to reproduce:',
      '1. ',
      '2. ',
      '',
      'Diagnostics summary:',
      summary,
      '',
      'I copied the full diagnostics report (including recent logs) to my clipboard and will paste it below.',
      ''
    ].join('\n');
    const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    try {
      await api.app.openExternal(url);
      toast('Diagnostics copied. Paste them into the email with Ctrl+V.', 'success');
    } catch (reason) {
      const message = errorMessage(reason);
      api.app.log('warn', 'Could not open the default email app', { error: message });
      toast(
        `Diagnostics copied. Email them to ${SUPPORT_EMAIL} (could not open your mail app: ${message}).`,
        'info'
      );
    }
  };

  const openDeveloperLink = (href: string) => {
    void api.app.openExternal(href);
  };

  const startAnnotating = async () => {
    if (!draft) return;
    try {
      if (dirty) {
        const version = editVersionRef.current;
        const saved = await persistSettings(draftRef.current ?? draft);
        if (editVersionRef.current === version) {
          setDraft(saved);
          setSettings(saved);
          setDirty(false);
        }
      }
      const active = await api.annotate.toggle();
      if (!active) toast('Turn on live annotation first.', 'info');
    } catch (reason) {
      toast(errorMessage(reason), 'error');
    }
  };

  const changeToolShortcut = (tool: LiveAnnotateTool, code: string) => {
    if (!draft) return;
    const shortcuts = { ...draft.annotate.toolShortcuts };
    const conflict = (Object.keys(shortcuts) as LiveAnnotateTool[]).find(
      (key) => key !== tool && shortcuts[key] === code
    );
    if (conflict) shortcuts[conflict] = shortcuts[tool];
    shortcuts[tool] = code;
    patch('annotate', { toolShortcuts: shortcuts });
  };

  const changeHoldKey = (kind: 'pointer' | 'laser' | 'eraser', code: string) => {
    if (!draft) return;
    const keys = { ...draft.annotate.holdKeys };
    const conflict = (Object.keys(keys) as Array<keyof typeof keys>).find(
      (key) => key !== kind && keys[key] === code
    );
    if (conflict) keys[conflict] = keys[kind];
    keys[kind] = code;
    patch('annotate', { holdKeys: keys });
  };

  const toggleClickEffectTool = (tool: LiveAnnotateTool, enabled: boolean) => {
    if (!draft) return;
    const next = new Set(draft.annotate.clickEffectTools);
    if (enabled) next.add(tool);
    else next.delete(tool);
    patch('annotate', {
      clickEffectTools: LIVE_ANNOTATE_TOOLS.filter((item) => next.has(item))
    });
  };

  const reset = async () => {
    if (
      !(await confirm({
        title: 'Reset settings?',
        message: 'Reset all Snapleaf settings to their defaults?',
        confirmLabel: 'Reset',
        danger: true
      }))
    ) {
      return;
    }
    try {
      editVersionRef.current += 1;
      const task = saveQueueRef.current
        .catch(() => undefined)
        .then(() => api.settings.reset());
      saveQueueRef.current = task.catch(() => undefined);
      const next = await task;
      setDraft(next);
      setSettings(next);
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
      if (state === 'denied' || state === 'restricted') {
        await api.recording.markPermission('microphone', false).catch(() => undefined);
        setRecordingReportNonce((value) => value + 1);
        toast('Microphone access is blocked by the operating system. Open OS settings to allow Snapleaf.', 'error');
        return;
      }
      // Verify the actual device with a short getUserMedia probe, matching the
      // overlay's "Allow microphone" flow and the Windows permission check in 6.x.
      try {
        const { probeMicrophone } = await import('../lib/recording-devices');
        await probeMicrophone();
        await api.recording.markPermission('microphone', true).catch((reason) => {
          api.app.log('warn', 'Could not save microphone permission state', {
            error: errorMessage(reason)
          });
        });
        setRecordingReportNonce((value) => value + 1);
        toast('Microphone is working and access is allowed', 'success');
      } catch (probeError) {
        const message = errorMessage(probeError);
        api.app.log('warn', 'Microphone access check failed', { error: message });
        await api.recording.markPermission('microphone', false).catch(() => undefined);
        setRecordingReportNonce((value) => value + 1);
        const blocked = /notallowed|not allowed|permission|denied/i.test(message);
        toast(
          blocked
            ? 'Microphone access is blocked. Open OS settings to allow Snapleaf.'
            : `Microphone could not be opened: ${message}`,
          'error'
        );
      }
    } catch (reason) {
      const message = errorMessage(reason);
      api.app.log('warn', 'Microphone permission check failed', { error: message });
      toast(message, 'error');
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
  const language = draft?.general.language ?? settings?.general.language ?? 'en';
  const t = (key: string, fallback: string) => translate(language, key, fallback);
  const ActiveIcon = active.icon;
  const printScreenBound = usesBarePrintScreen(draft);
  const annotateStatus = hotkeyStatuses.find((item) => item.id === 'annotate');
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
      {confirmDialog}
      <header className="page-header">
        <div className="page-heading">
          <Logo size={26} />
          <div>
            <h1>{t('settings.title', 'Settings')}</h1>
            <p>Make Snapleaf behave exactly how you work.</p>
          </div>
        </div>
        <div className="page-header-right">
          {status}
          <button type="button" className="icon-button" title="Close settings" aria-label="Close settings" onClick={() => api.app.close()}>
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
                {t(`settings.${item.id}`, item.label)}
              </button>
            );
          })}
          <div className="settings-nav-footer">Snapleaf v{APP_VERSION}</div>
        </aside>

        <main className="settings-content">
          <div className="settings-section-heading">
            <ActiveIcon size={20} />
            <div>
              <h2>{t(`settings.${active.id}`, active.label)}</h2>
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
                    <span className="field-help">Follow the system or lock a light, dark or high-contrast theme.</span>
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
                    <button type="button" className={draft.general.theme === 'contrast' ? 'active' : ''} onClick={() => patch('general', { theme: 'contrast' })}>
                      <Shield size={15} /> High contrast
                    </button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Language</span>
                    <span className="field-help">
                      Interface language and direction. Arabic switches the layout to RTL; CJK fonts
                      are included in the app font stacks.
                    </span>
                  </div>
                  <select
                    value={draft.general.language}
                    onChange={(event) => patch('general', { language: event.target.value })}
                    aria-label="Interface language"
                  >
                    <option value="en">English</option>
                    <option value="hi">हिन्दी (Hindi)</option>
                    <option value="es">Español (Spanish)</option>
                    <option value="fr">Français (French)</option>
                    <option value="ar">العربية (Arabic, RTL)</option>
                    <option value="zh">中文 (Chinese)</option>
                    <option value="ja">日本語 (Japanese)</option>
                  </select>
                </div>
              </div>

              <div className="settings-card">
                <h3>Startup & tray</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Start with {platformName}</span>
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
                <Switch
                  checked={draft.general.crashReports}
                  onChange={(value) => patch('general', { crashReports: value })}
                  label="Save opt-in local crash reports"
                  description="Writes renderer and main-process error reports under the local logs folder. Off by default; nothing is uploaded."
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
                  description="Uses the system notification sound."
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
                      MP4 is the default. If the platform has no MP4 encoder, the recorder falls back to WebM and says so in the overlay. GIF records a normal video first and converts it when you download.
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
                    <button
                      type="button"
                      className={draft.recording.format === 'gif' ? 'active' : ''}
                      onClick={() => patch('recording', { format: 'gif' })}
                    >
                      GIF
                    </button>
                  </div>
                </div>
                {draft.recording.format === 'gif' ? (
                  <div className="settings-note">
                    <Info size={14} />
                    GIF downloads are silent, loop forever, sample at 10 fps and keep at most the first 60
                    seconds at up to 960 px wide. Short, focused recordings look best.
                  </div>
                ) : null}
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
                <Switch
                  checked={draft.recording.cameraBubble}
                  onChange={(value) => patch('recording', { cameraBubble: value })}
                  label="Camera bubble in recordings"
                  description="Uses the default webcam and draws a circular bubble in a corner of the recorded video."
                />
                {draft.recording.cameraBubble ? (
                  <div className="field-row">
                    <div>
                      <span className="field-label">Camera bubble position</span>
                      <span className="field-help">Corner used when the bubble is drawn.</span>
                    </div>
                    <select
                      value={draft.recording.cameraPosition}
                      onChange={(event) =>
                        patch('recording', {
                          cameraPosition: event.target.value as Settings['recording']['cameraPosition']
                        })
                      }
                    >
                      <option value="top-left">Top left</option>
                      <option value="top-right">Top right</option>
                      <option value="bottom-left">Bottom left</option>
                      <option value="bottom-right">Bottom right</option>
                    </select>
                  </div>
                ) : null}
                <Switch
                  checked={draft.recording.cursorEmphasis}
                  onChange={(value) => patch('recording', { cursorEmphasis: value })}
                  label="Cursor emphasis ring"
                  description="Draws a bright ring around the pointer in the recorded video, even while the overlay is click-through."
                />
                <Switch
                  checked={draft.recording.clickHighlights}
                  onChange={(value) => patch('recording', { clickHighlights: value })}
                  label="Click highlights"
                  description="Flashes a pulsing ring where you click while recording. Needs the global input hook."
                />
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
                  Chunks are written to a temporary file while you record. Finished recordings stay in the
                  Gallery library (with trim, captions and timeline annotations) until you delete or discard
                  them. Nothing leaves this computer.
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
                  {TOOL_IDS.filter((tool) => !['crop', 'select', 'dim', 'spotlight'].includes(tool)).map((tool) => (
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
                    <code title={draft.save.directory}>
                      {draft.save.directory || 'Pictures\\Snapleaf (default)'}
                    </code>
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
                  description="Recompresses with adaptive PNG row filters and maximum zlib compression."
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
              {isWindows ? (
                <>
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
                </>
              ) : (
                <p className="settings-note">
                  <Info size={14} />
                  Global shortcuts use the operating system&apos;s permission prompts on {platformName}.
                </p>
              )}
              <p className="settings-note">
                <Info size={14} />
                The live annotation shortcut, drawing defaults and pointer behaviour are in
                Settings → Live annotation.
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

           {section === 'annotate' ? (
            <>
              <div className="settings-card">
                <h3>Live annotation</h3>
                <p className="settings-note">
                  <Info size={14} />
                  This is a transparent layer over the running screen, not a screenshot. The screen
                  stays live and nothing is recorded. Starting it does not read your screen; Save,
                  Copy and the eyedropper read it only when you use them.
                </p>
                <Switch
                  checked={draft.annotate.enabled}
                  onChange={(value) => {
                    patch('annotate', { enabled: value });
                    patch('hotkeys', {
                      annotate: { ...draft.hotkeys.annotate, enabled: value }
                    });
                  }}
                  label="Enable live annotation"
                  description="Adds a floating toolbar with pen, laser, shapes, text, emoji, undo and save."
                />
                <div className="hotkey-row">
                  <div className="hotkey-copy">
                    <span className="field-label">Start / close shortcut</span>
                    <span className="field-help">
                      Press once to open the toolbar. Press it again to close; the close behaviour
                      below decides whether drawings are kept.
                    </span>
                    {draft.hotkeys.annotate.enabled && annotateStatus && !annotateStatus.registered ? (
                      <span className="hotkey-error">
                        <AlertCircle size={13} /> {annotateStatus.error || 'Not registered'}
                      </span>
                    ) : null}
                  </div>
                  <Switch
                    checked={draft.hotkeys.annotate.enabled}
                    onChange={(value) =>
                      patch('hotkeys', { annotate: { ...draft.hotkeys.annotate, enabled: value } })
                    }
                    label="Enabled"
                  />
                  <HotkeyRecorder
                    value={draft.hotkeys.annotate.accelerator}
                    onChange={(accelerator) =>
                      patch('hotkeys', { annotate: { ...draft.hotkeys.annotate, accelerator } })
                    }
                    disabled={!draft.hotkeys.annotate.enabled}
                  />
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="button primary"
                    disabled={!draft.annotate.enabled}
                    onClick={() => void startAnnotating()}
                  >
                    <Highlighter size={15} /> Start annotating
                  </button>
                  <span className="settings-note" style={{ margin: 0 }}>
                    <kbd>{formatAccelerator(draft.hotkeys.annotate.accelerator)}</kbd> anywhere
                  </span>
                </div>
              </div>

              <div className="settings-card">
                <h3>Starting tools</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Default tool</span>
                    <span className="field-help">The toolbar starts with this tool selected.</span>
                  </div>
                  <select
                    value={draft.annotate.defaultTool}
                    onChange={(event) =>
                      patch('annotate', { defaultTool: event.target.value as LiveAnnotateTool })
                    }
                  >
                    {(LIVE_ANNOTATE_TOOLS.map((tool) => tool)).map((tool) => (
                      <option key={tool} value={tool}>
                        {LIVE_ANNOTATE_TOOL_LABELS[tool]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Ink color</span>
                    <span className="field-help">Pen, lines, shapes, text and click rings.</span>
                  </div>
                  <label className="color-field">
                    <input
                      type="color"
                      value={draft.annotate.color}
                      onChange={(event) => patch('annotate', { color: event.target.value })}
                    />
                    <span style={{ background: draft.annotate.color }} />
                    <code>{draft.annotate.color.toUpperCase()}</code>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Stroke size</span>
                    <span className="field-help">Pen and shape thickness.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={1}
                      max={30}
                      value={draft.annotate.width}
                      onChange={(event) => patch('annotate', { width: Number(event.target.value) })}
                    />
                    <b>{draft.annotate.width}px</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Highlighter color</span>
                    <span className="field-help">Wide, semi-transparent marker.</span>
                  </div>
                  <label className="color-field">
                    <input
                      type="color"
                      value={draft.annotate.highlighterColor}
                      onChange={(event) => patch('annotate', { highlighterColor: event.target.value })}
                    />
                    <span style={{ background: draft.annotate.highlighterColor }} />
                    <code>{draft.annotate.highlighterColor.toUpperCase()}</code>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Highlighter width</span>
                    <span className="field-help">How wide the marker stroke looks.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={4}
                      max={60}
                      value={draft.annotate.highlighterWidth}
                      onChange={(event) => patch('annotate', { highlighterWidth: Number(event.target.value) })}
                    />
                    <b>{draft.annotate.highlighterWidth}px</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Text size</span>
                    <span className="field-help">Starting size for typed notes and emoji stamps.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={10}
                      max={120}
                      value={draft.annotate.textSize}
                      onChange={(event) => patch('annotate', { textSize: Number(event.target.value) })}
                    />
                    <b>{draft.annotate.textSize}px</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Note color</span>
                    <span className="field-help">Background for sticky notes and callouts.</span>
                  </div>
                  <label className="color-field">
                    <input
                      type="color"
                      value={draft.annotate.noteColor}
                      onChange={(event) => patch('annotate', { noteColor: event.target.value })}
                    />
                    <span style={{ background: draft.annotate.noteColor }} />
                    <code>{draft.annotate.noteColor.toUpperCase()}</code>
                  </label>
                </div>
                <Switch
                  checked={draft.annotate.textBold}
                  onChange={(value) => patch('annotate', { textBold: value })}
                  label="Bold text by default"
                  description="Can still be changed from the toolbar style panel."
                />
                <Switch
                  checked={draft.annotate.textBackground}
                  onChange={(value) =>
                    patch('annotate', {
                      textBackground: value,
                      ...(value ? { textOutline: false } : {})
                    })
                  }
                  label="Text background"
                  description="Draws a colored block behind text so it stays readable on any screen."
                />
                <Switch
                  checked={draft.annotate.textOutline}
                  onChange={(value) =>
                    patch('annotate', {
                      textOutline: value,
                      ...(value ? { textBackground: false } : {})
                    })
                  }
                  label="Text outline"
                  description="Adds a contrasting outline around each letter."
                />
                <Switch
                  checked={draft.annotate.shapeFill}
                  onChange={(value) => patch('annotate', { shapeFill: value })}
                  label="Fill shapes by default"
                  description="Rectangle, ellipse, triangle and diamond get a soft fill."
                />
                <Switch
                  checked={draft.annotate.shapeDashed}
                  onChange={(value) => patch('annotate', { shapeDashed: value })}
                  label="Dashed lines by default"
                  description="Applies to freehand and shape strokes."
                />
                <div className="field-row">
                  <div>
                    <span className="field-label">Laser style</span>
                    <span className="field-help">Line, dots or a tapered comet trail.</span>
                  </div>
                  <select
                    value={draft.annotate.laserMode}
                    onChange={(event) =>
                      patch('annotate', {
                        laserMode: event.target.value as Settings['annotate']['laserMode']
                      })
                    }
                  >
                    <option value="line">Line</option>
                    <option value="dot">Dots</option>
                    <option value="comet">Comet</option>
                  </select>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Magnifier lens size</span>
                    <span className="field-help">Radius of the circle shown beside the cursor.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={80}
                      max={220}
                      value={draft.annotate.magnifierSize}
                      onChange={(event) => patch('annotate', { magnifierSize: Number(event.target.value) })}
                    />
                    <b>{draft.annotate.magnifierSize}px</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Magnifier zoom</span>
                    <span className="field-help">How much the lens enlarges the screen.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={1.5}
                      max={5}
                      step={0.1}
                      value={draft.annotate.magnifierZoom}
                      onChange={(event) => patch('annotate', { magnifierZoom: Number(event.target.value) })}
                    />
                    <b>{draft.annotate.magnifierZoom.toFixed(1)}×</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Emoji stamp</span>
                    <span className="field-help">The emoji placed by the stamp and reaction tools.</span>
                  </div>
                  <input
                    className="text-input annotate-emoji-input"
                    value={draft.annotate.emoji}
                    maxLength={16}
                    onChange={(event) => patch('annotate', { emoji: event.target.value })}
                    aria-label="Emoji stamp"
                  />
                </div>
                <p className="settings-note">
                  <Info size={14} />
                  The laser tool inside the toolbar uses the color, thickness and fade time from
                  Settings → Laser. The stand-alone hold-to-laser shortcut also stays available while
                  live annotation is closed. The magnifier previews the screen only while that tool is
                  selected; it is not recorded.
                </p>
              </div>

              <div className="settings-card">
                <h3>Tool shortcuts</h3>
                <p className="settings-note">
                  <Info size={14} />
                  Each tool can have its own single key. These work while the live toolbar has focus.
                  Choosing a key already in use swaps the two tools. Use a different key from the
                  temporary hold keys below.
                </p>
                <div className="tool-key-grid">
                  {LIVE_ANNOTATE_TOOLS.map((tool) => (
                    <div className="tool-key-row" key={tool}>
                      <span>{LIVE_ANNOTATE_TOOL_LABELS[tool]}</span>
                      <KeyCodePicker
                        value={draft.annotate.toolShortcuts[tool]}
                        onChange={(code) => changeToolShortcut(tool, code)}
                        allowModifier={false}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="settings-card">
                <h3>Hold for a temporary tool</h3>
                <p className="settings-note">
                  <Info size={14} />
                  Hold one key to use the pointer, laser or eraser without changing the tool selected
                  in the toolbar. Release it to return to the previous tool. The pointer hold keeps
                  the toolbar focused so clicks can still pass through.
                </p>
                <div className="field-row">
                  <div>
                    <span className="field-label">Temporary pointer</span>
                    <span className="field-help">Default: Space.</span>
                  </div>
                  <KeyCodePicker
                    value={draft.annotate.holdKeys.pointer}
                    onChange={(code) => changeHoldKey('pointer', code)}
                    allowModifier
                  />
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Temporary laser</span>
                    <span className="field-help">Default: backquote (`).</span>
                  </div>
                  <KeyCodePicker
                    value={draft.annotate.holdKeys.laser}
                    onChange={(code) => changeHoldKey('laser', code)}
                    allowModifier
                  />
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Temporary eraser</span>
                    <span className="field-help">Default: Z.</span>
                  </div>
                  <KeyCodePicker
                    value={draft.annotate.holdKeys.eraser}
                    onChange={(code) => changeHoldKey('eraser', code)}
                    allowModifier
                  />
                </div>
              </div>

              <div className="settings-card">
                <h3>Snapshot destination</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">When Save is pressed</span>
                    <span className="field-help">
                      Copy always goes to the clipboard without opening a dialog.
                    </span>
                  </div>
                  <select
                    value={draft.annotate.snapshotDestination}
                    onChange={(event) =>
                      patch('annotate', {
                        snapshotDestination: event.target
                          .value as Settings['annotate']['snapshotDestination']
                      })
                    }
                  >
                    <option value="gallery">Add to Gallery</option>
                    <option value="folder">Save straight to the save folder</option>
                    <option value="file">Ask where to save</option>
                    <option value="both">Ask where to save + Gallery</option>
                    <option value="clipboard">Copy to clipboard</option>
                    <option value="clipboard-gallery">Copy to clipboard + Gallery</option>
                  </select>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">File format</span>
                    <span className="field-help">
                      Folder saves use the folder and filename pattern from Settings → Saving
                      (Pictures\Snapleaf by default).
                    </span>
                  </div>
                  <select
                    value={draft.annotate.snapshotFormat}
                    onChange={(event) =>
                      patch('annotate', {
                        snapshotFormat: event.target.value as Settings['annotate']['snapshotFormat']
                      })
                    }
                  >
                    <option value="png">PNG</option>
                    <option value="jpeg">JPEG</option>
                  </select>
                </div>
              </div>

              <div className="settings-card">
                <h3>Screen & toolbar</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Toolbar position</span>
                    <span className="field-help">
                      It appears on the monitor where you start, and can be dragged anywhere.
                    </span>
                  </div>
                  <div className="segmented">
                    <button
                      type="button"
                      className={draft.annotate.toolbarPosition === 'top' ? 'active' : ''}
                      onClick={() => patch('annotate', { toolbarPosition: 'top' })}
                    >
                      Top
                    </button>
                    <button
                      type="button"
                      className={draft.annotate.toolbarPosition === 'bottom' ? 'active' : ''}
                      onClick={() => patch('annotate', { toolbarPosition: 'bottom' })}
                    >
                      Bottom
                    </button>
                    <button
                      type="button"
                      className={draft.annotate.toolbarPosition === 'left' ? 'active' : ''}
                      onClick={() => patch('annotate', { toolbarPosition: 'left' })}
                    >
                      Left
                    </button>
                    <button
                      type="button"
                      className={draft.annotate.toolbarPosition === 'right' ? 'active' : ''}
                      onClick={() => patch('annotate', { toolbarPosition: 'right' })}
                    >
                      Right
                    </button>
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Toolbar size</span>
                    <span className="field-help">Scale the toolbar, pill and popovers.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={80}
                      max={150}
                      value={Math.round(draft.annotate.toolbarScale * 100)}
                      onChange={(event) =>
                        patch('annotate', { toolbarScale: Number(event.target.value) / 100 })
                      }
                    />
                    <b>{Math.round(draft.annotate.toolbarScale * 100)}%</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Toolbar opacity</span>
                    <span className="field-help">Lower values let more of the screen show through.</span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={35}
                      max={100}
                      value={Math.round(draft.annotate.toolbarOpacity * 100)}
                      onChange={(event) =>
                        patch('annotate', { toolbarOpacity: Number(event.target.value) / 100 })
                      }
                    />
                    <b>{Math.round(draft.annotate.toolbarOpacity * 100)}%</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Auto-hide the toolbar</span>
                    <span className="field-help">
                      Collapse to the small Annotate pill after this much idle time. 0 keeps it open.
                    </span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={0}
                      max={30}
                      value={draft.annotate.autoHideToolbarSeconds}
                      onChange={(event) =>
                        patch('annotate', {
                          autoHideToolbarSeconds: Number(event.target.value)
                        })
                      }
                    />
                    <b>
                      {draft.annotate.autoHideToolbarSeconds === 0
                        ? 'Never'
                        : `${draft.annotate.autoHideToolbarSeconds}s`}
                    </b>
                  </label>
                </div>
                <Switch
                  checked={draft.annotate.compactToolbar}
                  onChange={(value) => patch('annotate', { compactToolbar: value })}
                  label="Compact mode"
                  description="Smaller icons and tighter spacing when the toolbar needs to stay out of the way."
                />
                <Switch
                  checked={draft.annotate.startCollapsed}
                  onChange={(value) => patch('annotate', { startCollapsed: value })}
                  label="Start with the toolbar collapsed"
                  description="Open with the Annotate pill, then click it or press Tab to expand."
                />
                <Switch
                  checked={draft.annotate.showSystemCursor}
                  onChange={(value) => patch('annotate', { showSystemCursor: value })}
                  label="Show the system cursor"
                  description="Turn off for a clean presentation pointer while drawing."
                />
                <Switch
                  checked={draft.annotate.showPointerRing}
                  onChange={(value) => patch('annotate', { showPointerRing: value })}
                  label="Pointer ring around the cursor"
                  description="Draws a persistent contrast ring around the live system pointer."
                />
                <Switch
                  checked={draft.annotate.highContrastToolbar}
                  onChange={(value) => patch('annotate', { highContrastToolbar: value })}
                  label="High-contrast toolbar"
                  description="Solid black toolbar, white borders and yellow active tools for bright or busy screens."
                />
                <Switch
                  checked={draft.annotate.showClicks}
                  onChange={(value) => patch('annotate', { showClicks: value })}
                  label="Show a click highlight where you click"
                  description="A short expanding effect, useful while presenting."
                />
                <div className="field-row">
                  <div>
                    <span className="field-label">Click effect style</span>
                    <span className="field-help">Choose a ring, ripple or dot click effect.</span>
                  </div>
                  <select
                    value={draft.annotate.clickEffect}
                    onChange={(event) =>
                      patch('annotate', {
                        clickEffect: event.target.value as Settings['annotate']['clickEffect']
                      })
                    }
                  >
                    {LIVE_ANNOTATE_CLICK_EFFECTS.map((effect) => (
                      <option key={effect} value={effect}>
                        {effect === 'ring' ? 'Ring' : effect === 'ripple' ? 'Ripple' : 'Dot'}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="click-tool-grid">
                  <div className="click-tool-grid-head">
                    <span className="field-label">Click highlight per tool</span>
                    <span className="field-help">
                      Uncheck a tool to stop showing the click effect for it.
                    </span>
                  </div>
                  {LIVE_ANNOTATE_TOOLS.map((tool) => (
                    <label className="click-tool-item" key={tool}>
                      <input
                        type="checkbox"
                        checked={draft.annotate.clickEffectTools.includes(tool)}
                        onChange={(event) => toggleClickEffectTool(tool, event.target.checked)}
                      />
                      <span>{LIVE_ANNOTATE_TOOL_LABELS[tool]}</span>
                    </label>
                  ))}
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Dim the screen</span>
                    <span className="field-help">
                      Optional. 0% is fully transparent; the app underneath always stays live.
                    </span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={0}
                      max={60}
                      value={Math.round(draft.annotate.dimOpacity * 100)}
                      onChange={(event) => patch('annotate', { dimOpacity: Number(event.target.value) / 100 })}
                    />
                    <b>{Math.round(draft.annotate.dimOpacity * 100)}%</b>
                  </label>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Dim presets</span>
                    <span className="field-help">Quick levels: off, light, medium and strong.</span>
                  </div>
                  <div className="segmented">
                    {LIVE_ANNOTATE_DIM_PRESETS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={Math.abs(draft.annotate.dimOpacity - value) < 0.005 ? 'active' : ''}
                        onClick={() => patch('annotate', { dimOpacity: value })}
                      >
                        {Math.round(value * 100)}%
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-row">
                  <div>
                    <span className="field-label">Auto-clear temporary drawings</span>
                    <span className="field-help">
                      Clear the drawings after this many idle seconds. 0 keeps them until you clear them.
                    </span>
                  </div>
                  <label className="range-control wide">
                    <input
                      type="range"
                      min={0}
                      max={300}
                      step={5}
                      value={Math.min(300, draft.annotate.autoClearSeconds)}
                      onChange={(event) =>
                        patch('annotate', { autoClearSeconds: Number(event.target.value) })
                      }
                    />
                    <b>
                      {draft.annotate.autoClearSeconds === 0
                        ? 'Never'
                        : `${draft.annotate.autoClearSeconds}s`}
                    </b>
                  </label>
                </div>
                <Switch
                  checked={draft.annotate.toolbarOnEveryMonitor}
                  onChange={(value) => patch('annotate', { toolbarOnEveryMonitor: value })}
                  label="Show the toolbar on every monitor"
                  description="Each connected display gets its own floating toolbar."
                />
                <Switch
                  checked={draft.annotate.toolbarFollowMouse}
                  disabled={draft.annotate.toolbarOnEveryMonitor}
                  onChange={(value) => patch('annotate', { toolbarFollowMouse: value })}
                  label="Toolbar follows the mouse between monitors"
                  description="Moves the floating toolbar to the display under the pointer automatically."
                />
                <Switch
                  checked={draft.annotate.includeInRecording}
                  onChange={(value) => patch('annotate', { includeInRecording: value })}
                  label="Include live drawings in screen recordings"
                  description="Keeps the ink layer visible above the recording overlay; only the drawings are captured."
                />
                <Switch
                  checked={draft.annotate.reduceMotion}
                  onChange={(value) => patch('annotate', { reduceMotion: value })}
                  label="Reduce click, laser and reaction animations"
                  description="Uses static click effects and calmer laser trails for motion-sensitive viewers."
                />
                <p className="settings-note">
                  <Info size={14} />
                  Use the Pointer tool, or the lock button in the toolbar, to click links and apps
                  underneath while your drawings stay visible. The pause button hides every layer
                  without clearing it; press the start shortcut again to resume. Spotlight follows
                  the active window on Windows; other platforms use a centred area. Spotlight and the
                  timer are presentation aids and are not written into snapshots.
                </p>
              </div>

              <div className="settings-card">
                <h3>When closing</h3>
                <div className="field-row">
                  <div>
                    <span className="field-label">Close behaviour</span>
                    <span className="field-help">
                      Applies to the close button, Escape and the start/close shortcut.
                    </span>
                  </div>
                  <select
                    value={draft.annotate.closeBehavior}
                    onChange={(event) =>
                      patch('annotate', {
                        closeBehavior: event.target
                          .value as Settings['annotate']['closeBehavior']
                      })
                    }
                  >
                    <option value="hide">Keep drawings hidden</option>
                    <option value="clear">Clear drawings</option>
                    <option value="ask">Ask every time</option>
                  </select>
                </div>
                <p className="settings-note">
                  <Info size={14} />
                  “Keep drawings hidden” preserves the ink for the next time you start live
                  annotation. A new display layout or a renderer crash also restores the drawings
                  instead of clearing them.
                </p>
              </div>
            </>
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
                  description="Shows an in-app prompt and a system notification when a newer version is published."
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
                <h3>Memory &amp; cleanup</h3>
                <p className="settings-note">
                  <Info size={14} />
                  JavaScript and page memory is collected automatically by Chromium&apos;s V8 and
                  Blink engines. Snapleaf&apos;s software collector complements them by releasing
                  idle overlay renderers, temporary recording/OCR files, finished GIF buffers and
                  stale previews without interrupting active work.
                </p>
                <div className="path-list">
                  <div>
                    <span>App working set</span>
                    <code>{memoryStats ? formatBytes(memoryStats.totalWorkingSetBytes) : 'Measuring…'}</code>
                  </div>
                  <div>
                    <span>Main process</span>
                    <code>
                      {memoryStats
                        ? `${formatBytes(memoryStats.process.rssBytes)} RSS · ${formatBytes(memoryStats.process.heapUsedBytes)} heap`
                        : '—'}
                    </code>
                  </div>
                  <div>
                    <span>System RAM free</span>
                    <code>
                      {memoryStats
                        ? `${formatBytes(memoryStats.system.freeBytes)} of ${formatBytes(memoryStats.system.totalBytes)}`
                        : '—'}
                    </code>
                  </div>
                  <div>
                    <span>Last cleanup</span>
                    <code>
                      {memoryStats?.lastCollection
                        ? `${new Date(memoryStats.lastCollection.at).toLocaleTimeString()} · ${memoryStats.lastCollection.reason} · ${formatBytes(memoryStats.lastCollection.freedBytes)} temp files`
                        : 'Not run yet'}
                    </code>
                  </div>
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => void collectMemory()}
                    disabled={cleaningMemory}
                  >
                    <Trash2 size={15} /> {cleaningMemory ? 'Cleaning…' : 'Clean up now'}
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() => void api.memory.stats().then(setMemoryStats).catch(() => undefined)}
                  >
                    <RefreshCw size={15} /> Refresh
                  </button>
                </div>
              </div>

              <div className="settings-card">
                <h3>Files & diagnostics</h3>
                <p className="settings-note">
                  <Info size={14} />
                  Diagnostics name the build, platform, runtime version, hotkey state and the last
                  300 local log lines. No screenshot or image data is included. Copy them or
                  email them to support with one click.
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
                  <button type="button" className="button ghost" onClick={() => void emailDiagnostics()}>
                    <Mail size={15} /> Email diagnostics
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
                  <button
                    type="button"
                    className="sponsor-button"
                    onClick={() => openDeveloperLink(SPONSOR_URL)}
                  >
                    <Heart size={15} fill="currentColor" /> Sponsor on GitHub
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
                <div><dt>Runtime</dt><dd>{info?.electron ?? '—'}</dd></div>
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

              <div className="about-sponsor">
                <div>
                  <strong>Support Snapleaf</strong>
                  <span>Free and MIT-licensed. If it saves you time, sponsor development on GitHub.</span>
                </div>
                <button
                  type="button"
                  className="sponsor-button"
                  onClick={() => openDeveloperLink(SPONSOR_URL)}
                >
                  <Heart size={15} fill="currentColor" /> Sponsor on GitHub
                </button>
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
                  <button type="button" className="button ghost" onClick={() => void emailDiagnostics()}>
                    <Mail size={15} /> Email diagnostics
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
 * Records a single DOM KeyboardEvent.code for a live-annotation tool or a
 * temporary hold key. Choosing a code already in use is handled by the caller.
 */
function KeyCodePicker({
  value,
  onChange,
  allowModifier
}: {
  value: string;
  onChange: (code: string) => void;
  allowModifier: boolean;
}) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suspended = useRef(false);
  const alive = useRef(true);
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
    if (!listening) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setListening(false);
        setError(null);
        return;
      }
      if (event.code === 'Tab') {
        setError('Tab is used to collapse the live toolbar.');
        return;
      }
      const modifier =
        event.code.startsWith('Shift') ||
        event.code.startsWith('Control') ||
        event.code.startsWith('Alt') ||
        event.code.startsWith('Meta');
      if (modifier && !allowModifier) {
        setError('Choose a letter, number, function key, or punctuation key.');
        return;
      }
      setListening(false);
      setError(null);
      onChangeRef.current(event.code);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [allowModifier, listening]);

  useEffect(() => {
    if (!listening) {
      if (suspended.current) {
        suspended.current = false;
        void api.hotkeys.resume().catch(() => undefined);
      }
      return;
    }
    return () => {
      if (suspended.current) {
        suspended.current = false;
        void api.hotkeys.resume().catch(() => undefined);
      }
    };
  }, [listening]);

  const toggle = async () => {
    if (listening) {
      setListening(false);
      setError(null);
      return;
    }
    setError(null);
    try {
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
    <div className="keycode-picker">
      <button
        type="button"
        className={`button ${listening ? 'primary' : ''}`}
        onClick={() => void toggle()}
      >
        {listening ? 'Press a key…' : formatLaserHotkey([value])}
      </button>
      {error ? (
        <span className="hotkey-error">
          <AlertCircle size={13} /> {error}
        </span>
      ) : null}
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
    case 'annotate': return 'A transparent presenter toolbar over the live screen, with timer, spotlight, lock and pause.';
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
                        ? 'Starting the update…'
                        : progress.state === 'started'
                          ? 'Update started'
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
